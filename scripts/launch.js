#!/usr/bin/env node
/**
 * Electron 启动器。
 *
 * 存在的理由（按发现顺序）：
 *
 * 1. ELECTRON_RUN_AS_NODE=1
 *    某些环境（包括 DSH 的终端沙箱）会把该变量注入子进程，
 *    Electron 会退化成一个普通 Node 进程，`require('electron').app` 为 undefined。
 *
 * 2. Chromium 沙箱（Windows 特有）
 *    在受限的完整性级别下，Chromium 无法创建自己的渲染进程沙箱，
 *    进程会以 STATUS_BREAKPOINT（0x80000003，十进制 2147483651）或
 *    0xC0000005 的访问冲突直接退出，而且**没有任何错误输出**。
 *    加 --no-sandbox 即可启动。
 *
 * 关于 --no-sandbox 的安全性：它关闭的是 Chromium 渲染进程的 OS 级沙箱。
 * 本应用加载的是本地打包好的页面（contextIsolation 开启、nodeIntegration 关闭、
 * CSP 限制为 self），不加载任何远程内容，风险可控。
 * 能用沙箱的环境会自动优先尝试带沙箱启动。
 */
const { spawn, spawnSync } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');

const electronBin = require('electron'); // 返回可执行文件路径
const projectRoot = path.resolve(__dirname, '..');

if (!fs.existsSync(electronBin)) {
  console.error(`找不到 Electron 二进制: ${electronBin}`);
  console.error('试试重新安装: npm install electron --force');
  process.exit(1);
}

const env = { ...process.env };
// 关键：去掉这个变量，否则 Electron 退化成一个普通 Node 进程
delete env.ELECTRON_RUN_AS_NODE;

const userArgs = process.argv.slice(2);

/** 先探测这个环境能不能用 Chromium 沙箱跑起来。 */
function sandboxWorks() {
  try {
    const r = spawnSync(electronBin, ['--version'], {
      env,
      timeout: 15000,
      encoding: 'utf8',
      windowsHide: true,
    });
    return r.status === 0 && /\d+\.\d+\.\d+/.test(r.stdout || '');
  } catch {
    return false;
  }
}

const extra = [];
if (!sandboxWorks()) {
  console.log('[launch] 当前环境无法启用 Chromium 沙箱，使用 --no-sandbox 启动');
  extra.push('--no-sandbox');
}

const args = [projectRoot, ...extra, ...userArgs];
const child = spawn(electronBin, args, {
  cwd: projectRoot,
  env,
  stdio: 'inherit',
  windowsHide: false,
});

child.on('error', (err) => {
  console.error('启动 Electron 失败:', err.message);
  process.exit(1);
});

child.on('exit', (code, signal) => {
  if (signal) {
    console.error(`Electron 被信号终止: ${signal}`);
    process.exit(1);
  }

  if (code !== 0 && code != null) {
    const unsigned = code >>> 0;
    const hex = '0x' + unsigned.toString(16).toUpperCase();

    if (hex === '0x80000003' || hex === '0xC0000005') {
      console.error(`\nElectron 异常退出 (${hex})。这通常是 Chromium 沙箱在当前环境下无法启动。`);
      console.error('已自动尝试 --no-sandbox，仍然失败的话可以用浏览器模式：');
      console.error('  node host.js   然后打开 http://127.0.0.1:5280/live.html');
    } else {
      console.error(`Electron 退出码 ${code} (${hex})`);
      console.error('可以改用浏览器模式: node host.js，然后打开 http://127.0.0.1:5280/live.html');
    }
  }

  process.exit(code ?? 0);
});
