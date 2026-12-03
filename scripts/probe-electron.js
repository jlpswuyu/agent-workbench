/**
 * 在 Electron 主进程里实测 opencode，把每一步结果写到文件。
 * 用 scripts/run-probe.js 启动。
 */
const { app } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { spawn } = require('node:child_process');

const OUT = path.join(__dirname, '..', 'electron-probe.txt');
const lines = [];
const log = (...a) => lines.push(a.map(String).join(' '));

function flush() {
  try {
    fs.writeFileSync(OUT, lines.join('\n'), 'utf8');
  } catch {
    /* ignore */
  }
}

app.whenReady().then(async () => {
  log('=== Electron 主进程 ===');
  log('electron    :', process.versions.electron);
  log('node        :', process.versions.node);
  log('HOME        :', process.env.HOME || '(未设置)');
  log('USERPROFILE :', process.env.USERPROFILE || '(未设置)');
  log('APPDATA     :', process.env.APPDATA || '(未设置)');
  log('ComSpec     :', process.env.ComSpec || '(未设置)');
  log('PATH 长度   :', (process.env.PATH || '').length);
  log('');

  // 加载应用的适配器
  const distDir = path.join(__dirname, '..', 'dist', 'main');
  let allAdapters;
  try {
    allAdapters = require(path.join(distDir, 'adapters', 'index.js')).allAdapters;
    log('适配器加载成功');
  } catch (e) {
    log('适配器加载失败:', e.message);
    flush();
    app.quit();
    return;
  }

  // 1) 通过适配器（应用的正常路径）
  log('\n=== 通过适配器 ===');
  for (const a of allAdapters()) {
    const det = await a.detect();
    log(`-- ${a.kind}  available=${det.available}`);
    log('   path   :', det.path);
    log('   version:', det.version);
    if (det.error) log('   error  :', det.error.replace(/\n/g, ' | ').slice(0, 300));
    if (det.available) {
      const t0 = Date.now();
      try {
        const r = typeof a.listModelsDetailed === 'function'
          ? await a.listModelsDetailed()
          : { models: await a.listModels() };
        log('   models :', r.models.length, `(${Date.now() - t0}ms)`);
        if (r.error) log('   modelErr:', r.error.replace(/\n/g, ' | ').slice(0, 400));
      } catch (e) {
        log('   models 抛错:', e.message.replace(/\n/g, ' | ').slice(0, 400));
      }
    }
  }

  // 2) 裸跑 opencode models，看原始输出
  log('\n=== 裸跑 opencode models（原始输出）===');
  await new Promise((resolve) => {
    const exe = 'C:\\Users\\wuyu\\AppData\\Roaming\\npm\\opencode.cmd';
    const child = spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', exe, 'models'], {
      windowsHide: true,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined, NODE_OPTIONS: undefined },
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('close', (code) => {
      log('exit    :', code);
      log('stdout  :', out.split('\n').filter(Boolean).length, '行');
      log('前3行   :', JSON.stringify(out.split('\n').filter(Boolean).slice(0, 3)));
      log('stderr  :', JSON.stringify(err.replace(/\x1b\[[0-9;]*m/g, '').slice(0, 600)));
      resolve();
    });
    child.on('error', (e) => {
      log('spawn 错误:', e.message);
      resolve();
    });
    try { child.stdin.end(); } catch { /* ignore */ }
    setTimeout(() => { try { child.kill(); } catch { /* ignore */ } log('超时'); resolve(); }, 60000);
  });

  flush();
  app.quit();
});

app.on('window-all-closed', () => app.quit());
