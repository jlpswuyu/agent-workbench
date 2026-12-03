#!/usr/bin/env node
/**
 * 开发模式启动器：等 Vite 开发服务器就绪后再启动 Electron。
 *
 * 两件事：
 *  1. 设置 VITE_DEV_SERVER_URL —— 在 Windows 上 `VAR=x node ...` 这种写法
 *     在 npm 的 cmd shell 里不生效，所以放在 Node 里设。
 *  2. 轮询等待 Vite 起来 —— concurrently 是并行启动的，Electron 很可能
 *     先于 Vite 就绪，直接连会显示 chrome-error://。
 */
const { spawn } = require('node:child_process');
const path = require('node:path');
const http = require('node:http');

const DEV_URL = process.env.VITE_DEV_SERVER_URL || 'http://localhost:5273';
const MAX_WAIT_MS = 60000;
const INTERVAL_MS = 500;

function probe() {
  return new Promise((resolve) => {
    const url = new URL(DEV_URL);
    const req = http.get(
      { hostname: url.hostname, port: url.port, path: '/', timeout: 1500 },
      (res) => {
        res.resume();
        resolve(res.statusCode != null && res.statusCode < 500);
      }
    );
    req.on('error', () => resolve(false));
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
  });
}

async function waitForVite() {
  const start = Date.now();
  process.stdout.write('[dev] 等待 Vite 开发服务器');
  while (Date.now() - start < MAX_WAIT_MS) {
    if (await probe()) {
      console.log(' 就绪');
      return true;
    }
    process.stdout.write('.');
    await new Promise((r) => setTimeout(r, INTERVAL_MS));
  }
  console.log(' 超时');
  return false;
}

async function main() {
  const ok = await waitForVite();
  if (!ok) {
    console.error(`[dev] ${MAX_WAIT_MS / 1000}s 内 Vite 没有起来 (${DEV_URL})，放弃启动 Electron`);
    console.error('[dev] 检查 dev:renderer 是否有报错，或者直接跑 npm start 用生产构建');
    process.exit(1);
  }

  const env = { ...process.env, VITE_DEV_SERVER_URL: DEV_URL };
  const child = spawn(process.execPath, [path.join(__dirname, 'launch.js'), ...process.argv.slice(2)], {
    env,
    stdio: 'inherit',
    cwd: path.resolve(__dirname, '..'),
  });

  child.on('exit', (code) => process.exit(code ?? 0));
}

void main();
