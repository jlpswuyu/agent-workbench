/**
 * 在 Electron 主进程里跑一次诊断，把结果写到文件。
 * 用法：electron scripts/probe-electron.js（由 diagnose-electron.js 调用）
 */
const { app } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');

app.whenReady().then(async () => {
  const lines = [];
  const log = (...a) => lines.push(a.map(String).join(' '));

  log('=== Electron 主进程环境 ===');
  log('platform   :', process.platform, process.arch);
  log('electron   :', process.versions.electron);
  log('node       :', process.versions.node);
  log('HOME       :', process.env.HOME || '(未设置)');
  log('USERPROFILE:', process.env.USERPROFILE || '(未设置)');
  log('APPDATA    :', process.env.APPDATA || '(未设置)');
  log('COMPUTERNAME:', process.env.COMPUTERNAME || '(未设置)');
  log('ComSpec    :', process.env.ComSpec || '(未设置)');
  log('PATH 长度  :', (process.env.PATH || '').length);
  log('PATH 前 3 项:', (process.env.PATH || '').split(';').slice(0, 3).join(' | '));
  log('os.homedir():', os.homedir());
  log('');

  // 加载编译后的适配器
  const distDir = path.join(__dirname, '..', 'dist', 'main');
  log('=== 适配器 ===');
  let allAdapters;
  try {
    allAdapters = require(path.join(distDir, 'adapters', 'index.js')).allAdapters;
  } catch (e) {
    log('加载适配器失败:', e.message);
    fs.writeFileSync(path.join(__dirname, '..', 'electron-probe.txt'), lines.join('\n'), 'utf8');
    app.quit();
    return;
  }

  for (const a of allAdapters()) {
    log(`\n── ${a.kind}`);
    const det = await a.detect();
    log('   available:', det.available);
    log('   path     :', det.path);
    log('   version  :', det.version);
    if (det.error) log('   error    :', det.error);

    if (det.available) {
      const started = Date.now();
      try {
        if (typeof a.listModelsDetailed === 'function') {
          const r = await a.listModelsDetailed();
          log('   models   :', r.models.length, `(${Date.now() - started}ms)`);
          if (r.error) log('   modelErr :', r.error);
        } else {
          const m = await a.listModels();
          log('   models   :', m.length, `(${Date.now() - started}ms)`);
        }
      } catch (e) {
        log('   models 抛错:', e.message);
      }
    }
  }

  fs.writeFileSync(path.join(__dirname, '..', 'electron-probe.txt'), lines.join('\n'), 'utf8');
  app.quit();
});

app.on('window-all-closed', () => app.quit());
