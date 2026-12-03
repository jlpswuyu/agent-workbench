#!/usr/bin/env node
/** 启动 Electron 跑诊断脚本，等它写出结果。 */
const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');

const electronBin = require('electron');
const root = path.resolve(__dirname, '..');
const outFile = path.join(root, 'electron-probe.txt');

// 删掉上次的结果，避免看到旧数据
try {
  fs.rmSync(outFile, { force: true });
} catch {
  /* ignore */
}

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;

const child = spawn(electronBin, ['--no-sandbox', path.join(__dirname, 'probe-electron.js')], {
  cwd: root,
  env,
  stdio: 'inherit',
  windowsHide: true,
});

const timer = setTimeout(() => {
  console.error('诊断超时（120s），强行结束');
  try {
    child.kill();
  } catch {
    /* ignore */
  }
}, 120000);

child.on('exit', (code) => {
  clearTimeout(timer);
  if (fs.existsSync(outFile)) {
    console.log('\n================ 诊断结果 ================\n');
    console.log(fs.readFileSync(outFile, 'utf8'));
  } else {
    console.error(`没有生成结果文件。Electron 退出码: ${code}`);
    console.error('这说明 Electron 连启动都失败，属于环境问题而非 opencode 的问题。');
  }
});
