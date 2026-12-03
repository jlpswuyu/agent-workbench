/**
 * 无头宿主：不启动 Electron 窗口，但跑**同一套主进程逻辑**
 * （TaskScheduler + TaskStore + 适配器），用 HTTP + SSE 代替 IPC。
 *
 * 用途：在跑不了图形界面的环境里，验证真实的调度、持久化、状态流转。
 * 浏览器打开 http://localhost:5280 就是真实界面，只是传输层从 IPC 换成了 HTTP。
 */
const http = require('node:http');
const path = require('node:path');
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');

const { TaskScheduler } = require('./dist/main/core/scheduler.js');
const { TaskStore } = require('./dist/main/core/store.js');
const { ConfigStore } = require('./dist/main/core/config.js');
const { allAdapters, getAdapter } = require('./dist/main/adapters/index.js');
const { isGitRepo, currentBranch } = require('./dist/main/core/git.js');

const PORT = Number(process.env.PORT || 5280);
const DATA_DIR = process.env.WB_DATA_DIR || path.join(__dirname, '.wb-runtime');
const PREVIEW_DIR = path.join(__dirname, 'dist', 'preview');

// ---------- 准备测试项目 ----------
const REPO = process.env.WB_REPO || path.join(__dirname, '..', '.wb-live-repo');

function ensureRepo() {
  if (process.env.WB_SKIP_REPO === '1' && fs.existsSync(REPO)) return;
  if (fs.existsSync(REPO)) return; // 保留上次的状态，用于演示「重启恢复」
  fs.mkdirSync(REPO, { recursive: true });
  const git = (...a) => execFileSync('git', a, { cwd: REPO, encoding: 'utf8', stdio: 'pipe' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'live@test.local');
  git('config', 'user.name', 'Live Test');
  fs.writeFileSync(
    path.join(REPO, 'math_utils.py'),
    "def add(a, b):\n    return a + b\n\n\ndef mul(a, b):\n    return a * b\n"
  );
  fs.writeFileSync(path.join(REPO, 'README.md'), '# live repo\n\n用于实际测试。\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'initial');
}

// ---------- 服务 ----------
const clients = new Set();
function broadcast(channel, payload) {
  const msg = `data: ${JSON.stringify({ channel, payload })}\n\n`;
  for (const res of clients) res.write(msg);
}

let scheduler;
let config;
const modelCache = new Map();

const routes = {
  'projects:list': async () => {
    const cfg = await config.load();
    const out = [];
    for (const p of cfg.projectPaths) {
      const git = await isGitRepo(p);
      out.push({
        id: p,
        name: path.basename(p),
        path: p,
        isGit: git,
        currentBranch: git ? await currentBranch(p) : undefined,
      });
    }
    return out;
  },
  'projects:add': async (p) => {
    const cfg = await config.load();
    const resolved = path.resolve(p);
    if (!cfg.projectPaths.includes(resolved)) {
      await config.update({ projectPaths: [...cfg.projectPaths, resolved] });
    }
    const git = await isGitRepo(resolved);
    return {
      id: resolved,
      name: path.basename(resolved),
      path: resolved,
      isGit: git,
      currentBranch: git ? await currentBranch(resolved) : undefined,
    };
  },
  'projects:remove': async (p) => {
    const cfg = await config.load();
    await config.update({ projectPaths: cfg.projectPaths.filter((x) => x !== p) });
  },
  'dialog:pickDirectory': async () => null,
  'agents:detect': async () => {
    return Promise.all(
      allAdapters().map(async (a) => {
        const det = await a.detect();
        let models = [];
        if (det.available) {
          if (modelCache.has(a.kind)) models = modelCache.get(a.kind);
          else {
            models = await a.listModels().catch(() => []);
            modelCache.set(a.kind, models);
          }
        }
        return { kind: a.kind, ...det, models };
      })
    );
  },
  'agents:refreshModels': async (kind) => {
    const m = await getAdapter(kind).listModels().catch(() => []);
    modelCache.set(kind, m);
    return m;
  },
  'tasks:list': async () => scheduler.list(),
  'tasks:create': async (input) => scheduler.create(input),
  'tasks:cancel': async (id) => scheduler.cancel(id),
  'tasks:remove': async (id) => scheduler.remove(id),
  'tasks:events': async (id) => scheduler.getEventsWithHistory(id),
  'tasks:diff': async (id) => scheduler.getDiff(id),
  'tasks:merge': async (id) => scheduler.merge(id),
  'shell:openPath': async () => {},
};

async function main() {
  ensureRepo();

  config = new ConfigStore(DATA_DIR);
  const cfg = await config.load();
  if (!cfg.projectPaths.includes(REPO)) {
    await config.update({ projectPaths: [...cfg.projectPaths, REPO] });
  }

  const store = new TaskStore(DATA_DIR);
  scheduler = new TaskScheduler({ store });

  // 与主进程完全一致的事件转发
  scheduler.on('task-update', (t) => broadcast('task:update', t));
  scheduler.on('agent-event', (e) => broadcast('agent:event', e));
  scheduler.on('task-removed', (id) => broadcast('task:removed', id));

  const restored = await scheduler.hydrate();
  console.log(
    `[host] 恢复 ${restored.restored} 个任务，其中 ${restored.interrupted} 个已中断`
  );

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, `http://localhost:${PORT}`);

    // SSE
    if (url.pathname === '/events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });
      res.write(': connected\n\n');
      clients.add(res);
      req.on('close', () => clients.delete(res));
      return;
    }

    // IPC 调用
    if (url.pathname.startsWith('/ipc/')) {
      const channel = decodeURIComponent(url.pathname.slice('/ipc/'.length));
      const handler = routes[channel];
      if (!handler) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: `unknown channel ${channel}` }));
        return;
      }
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', async () => {
        try {
          const args = body ? JSON.parse(body) : [];
          const result = await handler(...args);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, result }));
        } catch (e) {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: e.message }));
        }
      });
      return;
    }

    // 静态文件
    let file = url.pathname === '/' ? '/preview.html' : url.pathname;
    const abs = path.join(PREVIEW_DIR, file);
    if (!abs.startsWith(PREVIEW_DIR) || !fs.existsSync(abs)) {
      res.writeHead(404);
      res.end('not found');
      return;
    }
    const ext = path.extname(abs);
    const types = {
      '.html': 'text/html; charset=utf-8',
      '.js': 'text/javascript',
      '.css': 'text/css',
      '.json': 'application/json',
      '.svg': 'image/svg+xml',
    };
    res.writeHead(200, {
      'Content-Type': types[ext] || 'application/octet-stream',
      // 开发预览时禁用缓存，重建后刷新就能看到新代码
      'Cache-Control': 'no-store, no-cache, must-revalidate',
    });
    fs.createReadStream(abs).pipe(res);
  });

  server.listen(PORT, '127.0.0.1', () => {
    console.log(`[host] 就绪 http://127.0.0.1:${PORT}`);
    console.log(`[host] 数据目录 ${DATA_DIR}`);
    console.log(`[host] 测试项目 ${REPO}`);
  });

  process.on('SIGINT', async () => {
    console.log('\n[host] 退出，不等任务…');
    process.exit(0);
  });
}

main().catch((e) => {
  console.error('[host] 启动失败', e);
  process.exit(1);
});
