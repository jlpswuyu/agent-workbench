/**
 * HTTP 版 workbench API：把 IPC 调用换成 fetch。
 * 接口签名与 preload 暴露的 WorkbenchApi 完全一致。
 *
 * 传输用轮询 + SSE 混合：
 *  - SSE 负责实时推事件，但浏览器会把未结束的 SSE 视为「页面仍在加载」，
 *    拖住 load 事件。所以 SSE 在 DOMContentLoaded 之后才连，不阻塞首屏。
 *  - 断线时退回轮询，保证数据不会停更。
 */
async function call(channel, ...args) {
  const res = await fetch(`/ipc/${encodeURIComponent(channel)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(args),
  });
  const json = await res.json();
  if (!json.ok) throw new Error(json.error || `call ${channel} failed`);
  return json.result;
}

const emitter = new EventTarget();

const api = {
  listProjects: () => call('projects:list'),
  addProject: (p) => call('projects:add', p),
  removeProject: (p) => call('projects:remove', p),
  pickDirectory: async () => call('dialog:pickDirectory'),

  detectAgents: () => call('agents:detect'),
  refreshModels: (k) => call('agents:refreshModels', k),

  listTasks: () => call('tasks:list'),
  createTask: (i) => call('tasks:create', i),
  cancelTask: (id) => call('tasks:cancel', id),
  removeTask: (id) => call('tasks:remove', id),
  getEvents: (id) => call('tasks:events', id),
  getDiff: (id) => call('tasks:diff', id),
  mergeTask: (id) => call('tasks:merge', id),
  openPath: (p) => call('shell:openPath', p),

  onTaskUpdate(cb) {
    const h = (e) => cb(e.detail);
    emitter.addEventListener('task:update', h);
    return () => emitter.removeEventListener('task:update', h);
  },
  onAgentEvent(cb) {
    const h = (e) => cb(e.detail);
    emitter.addEventListener('agent:event', h);
    return () => emitter.removeEventListener('agent:event', h);
  },
};

window.workbench = api;

// ---- 实时通道 ----
// 不用 SSE：浏览器把一个永不结束的 SSE 响应视为「页面仍在加载」，
// 会让 load 事件一直不触发，页面的其它脚本也跟着卡住。
// 这里用 600ms 短轮询，够实时，也不会挡住任何东西。
let lastTaskSig = '';
let lastEventCount = {};

async function poll() {
  try {
    const tasks = await call('tasks:list');
    const sig = tasks.map((t) => `${t.id}:${t.status}:${t.usage.outputTokens}`).join(',');
    if (sig !== lastTaskSig) {
      lastTaskSig = sig;
      for (const t of tasks) {
        emitter.dispatchEvent(new CustomEvent('task:update', { detail: t }));
      }
    }

    // 拉取正在运行的任务的新事件
    for (const t of tasks) {
      if (t.status !== 'running' && t.status !== 'preparing') continue;
      const evs = await call('tasks:events', t.id);
      const prev = lastEventCount[t.id] ?? 0;
      if (evs.length > prev) {
        for (const ev of evs.slice(prev)) {
          emitter.dispatchEvent(new CustomEvent('agent:event', { detail: ev }));
        }
        lastEventCount[t.id] = evs.length;
      }
    }
  } catch {
    // 宿主暂时不可达，下一轮再说
  }
}

setTimeout(() => {
  void poll();
  setInterval(() => void poll(), 600);
}, 0);
