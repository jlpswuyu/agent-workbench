#!/usr/bin/env node
/**
 * 一键诊断：把应用在真实 Electron 环境里遇到的 opencode 问题抓出来。
 *
 * 用法（在项目目录）：
 *   npm run diagnose
 *
 * 它会：
 *   1. 在普通 Node 里跑一遍（对照组）
 *   2. 在 Electron 主进程里跑一遍（问题环境）
 *   3. 对比两者的差异，输出到 terminal
 */
const { spawn, spawnSync } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');

const root = path.resolve(__dirname, '..');
const OC = 'C:\\Users\\wuyu\\AppData\\Roaming\\npm\\opencode.cmd';
const LOG = 'C:\\Users\\wuyu\\.local\\share\\opencode\\log\\opencode.log';

function logMtime() {
  try {
    return fs.statSync(LOG).mtime.toISOString();
  } catch {
    return '(不存在)';
  }
}

function runInNode(label) {
  console.log(`\n──── ${label}（普通 Node）────`);
  const before = logMtime();
  console.log('日志修改时间(前):', before);

  const r = spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', OC, 'models'], {
    encoding: 'utf8',
    timeout: 60000,
    windowsHide: true,
  });
  const out = (r.stdout || '').split('\n').filter((l) => l.includes('/'));
  const err = (r.stderr || '').replace(/\x1b\[[0-9;]*m/g, '').trim();

  console.log('exit     :', r.status);
  console.log('模型数   :', out.length);
  if (err) console.log('stderr   :', err.slice(0, 300));
  console.log('日志修改时间(后):', logMtime());
}

function findElectron() {
  try {
    return require('electron');
  } catch {
    return null;
  }
}

function runInElectron() {
  const electronBin = findElectron();
  if (!electronBin) {
    console.log('\n找不到 Electron');
    return;
  }

  const script = path.join(__dirname, '.diag-electron.js');
  fs.writeFileSync(
    script,
    `
const { app } = require('electron');
const path = require('node:path');
const fsc = require('node:fs');
const { spawnSync } = require('node:child_process');

app.whenReady().then(() => {
  const OC = 'C:\\\\Users\\\\wuyu\\\\AppData\\\\Roaming\\\\npm\\\\opencode.cmd';
  const LOG = 'C:\\\\Users\\\\wuyu\\\\.local\\\\share\\\\opencode\\\\log\\\\opencode.log';
  const mt = () => { try { return fsc.statSync(LOG).mtime.toISOString(); } catch { return '(不存在)'; } };

  console.log('HOME       :', process.env.HOME || '(空)');
  console.log('USERPROFILE:', process.env.USERPROFILE || '(空)');
  console.log('日志修改时间(前):', mt());

  const r = spawnSync(process.env.ComSpec || 'cmd.exe', ['/d','/s','/c', OC, 'models'], {
    encoding: 'utf8',
    timeout: 60000,
    windowsHide: true,
    env: { ...process.env },
  });
  const out = (r.stdout || '').split('\\n').filter(l => l.includes('/'));
  const err = (r.stderr || '').replace(/\\x1b\\[[0-9;]*m/g, '').trim();
  console.log('exit     :', r.status);
  console.log('模型数   :', out.length);
  if (err) console.log('stderr   :', err.slice(0, 400));
  console.log('日志修改时间(后):', mt());
  app.quit();
});
app.on('window-all-closed', () => app.quit());
`,
    'utf8'
  );

  console.log('\n──── Electron 主进程 ────');
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;

  const r = spawnSync(electronBin, ['--no-sandbox', script], {
    env,
    encoding: 'utf8',
    timeout: 90000,
    windowsHide: true,
  });

  if (r.stdout) console.log(r.stdout.trim());
  if (r.stderr) {
    const clean = r.stderr
      .split('\n')
      .filter((l) => !/cache|Cache|Network|GPU|gpu|Vulkan|disk_cache|simple_backend|sandbox/i.test(l))
      .join('\n')
      .trim();
    if (clean) console.log('[stderr]', clean.slice(0, 800));
  }
  if (r.status !== 0) console.log('Electron 退出码:', r.status);

  try {
    fs.rmSync(script, { force: true });
  } catch {
    /* ignore */
  }
}

console.log('================ opencode 诊断 ================');
console.log('日志文件:', LOG);
runInNode('对照组');
runInElectron();
console.log('\n================ 对比上面两段 ================');
console.log('如果 Node 正常而 Electron 报错，差异就在环境；把完整输出发出来即可。');
