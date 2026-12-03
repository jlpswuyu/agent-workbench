#!/usr/bin/env node
/**
 * Electron 启动器。
 *
 * 存在的理由：有些环境（包括 DSH 的终端沙箱）会把 ELECTRON_RUN_AS_NODE=1
 * 注入到子进程环境里，这会让 electron.exe 以纯 Node 模式运行，
 * `require('electron').app` 变成 undefined，应用直接崩在启动阶段。
 *
 * 这里 spawn 之前把这个变量摘掉，并给出清晰的错误提示。
 */
const { spawn } = require('node:child_process');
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

const args = [projectRoot, ...process.argv.slice(2)];
const child = spawn(electronBin, args, {
  cwd: projectRoot,
  env,
  stdio: 'inherit',
  windowsHide: false,
});

child.on('error', (err) => {
  console.error('启动 Electron 失败:', err.message);
  console.error('\n如果提示无法执行，说明这个环境没有图形会话。');
  console.error('可以改用浏览器预览界面: npm run preview，然后打开 dist/preview/preview.html');
  process.exit(1);
});

child.on('exit', (code, signal) => {
  if (signal) {
    console.error(`Electron 被信号终止: ${signal}`);
    process.exit(1);
  }
  if (code !== 0 && code != null) {
    console.error(`Electron 退出码 ${code}`);
    console.error('如果退出码是负的大数（如 -1073741819），通常是缺少图形界面或被安全软件拦截。');
    console.error('可以改用浏览器预览界面: npm run preview，然后打开 dist/preview/preview.html');
  }
  process.exit(code ?? 0);
});
