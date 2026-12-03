import { app, BrowserWindow, ipcMain, dialog, shell } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import type {
  AgentInfo,
  AgentKind,
  CreateTaskInput,
  ModelOption,
  Project,
} from '../shared/types';
import { TaskScheduler } from './core/scheduler';
import { ConfigStore } from './core/config';
import { TaskStore } from './core/store';
import { allAdapters, getAdapter } from './adapters';
import { isGitRepo, currentBranch } from './core/git';

/**
 * 只有在明确设置 VITE_DEV_SERVER_URL 时才走开发服务器（npm run dev 会设）。
 * 默认（npm start）加载打包好的本地文件。
 */
const DEV_URL = process.env.VITE_DEV_SERVER_URL || undefined;
const DEV_ENABLED = Boolean(DEV_URL);

let mainWindow: BrowserWindow | null = null;
let scheduler: TaskScheduler;
let config: ConfigStore;

// 模型探测结果缓存：CLI 调用较慢，没必要每帧都跑
const modelCache = new Map<AgentKind, ModelOption[]>();

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1000,
    minHeight: 640,
    backgroundColor: '#0d1117',
    title: 'Agent Workbench',
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  // 注意：不能用 `!app.isPackaged` 判断是否走开发服务器。
  // `npm start` 是生产构建，但此时 app.isPackaged 仍是 false，
  // 会去连一个没启动的 Vite 服务器，结果窗口显示 chrome-error://。
  // 正确的信号是「主进程有没有被要求连开发服务器」，由 npm run dev 设置。
  if (DEV_URL) {
    void mainWindow.loadURL(DEV_URL);
    mainWindow.webContents.openDevTools({ mode: 'detach' });
  } else {
    const indexHtml = path.join(__dirname, '../renderer/index.html');
    if (!fs.existsSync(indexHtml)) {
      dialog.showErrorBox(
        '前端资源缺失',
        `找不到 ${indexHtml}\n\n请先运行 npm run build 生成前端资源。`
      );
      return;
    }
    void mainWindow.loadFile(indexHtml);
  }

  // 加载失败时给出可见提示，而不是让用户对着空白窗口
  mainWindow.webContents.on('did-fail-load', (_e, code, desc, url) => {
    console.error(`[workbench] 页面加载失败 ${code} ${desc} ${url}`);
    if (!DEV_ENABLED) {
      dialog.showErrorBox(
        '页面加载失败',
        `${desc} (${code})\n${url}\n\n如果是开发模式，请确认 Vite 服务器已启动。`
      );
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  // 外部链接用系统浏览器打开
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url);
    return { action: 'deny' };
  });
}

function registerIpc() {
  // ---- 项目 ----
  ipcMain.handle('projects:list', async (): Promise<Project[]> => {
    const cfg = await config.load();
    const out: Project[] = [];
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
  });

  ipcMain.handle('projects:add', async (_e, projectPath: string): Promise<Project> => {
    const cfg = await config.load();
    const resolved = path.resolve(projectPath);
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
  });

  ipcMain.handle('projects:remove', async (_e, projectPath: string) => {
    const cfg = await config.load();
    await config.update({
      projectPaths: cfg.projectPaths.filter((p) => p !== projectPath),
    });
  });

  ipcMain.handle('dialog:pickDirectory', async () => {
    const r = await dialog.showOpenDialog(mainWindow!, {
      properties: ['openDirectory'],
      title: '选择项目目录',
    });
    return r.canceled || r.filePaths.length === 0 ? null : r.filePaths[0];
  });

  // ---- agent 探测 ----
  // 串行探测而不是 Promise.all 并发：三个 CLI 同时启动会互相抢 IO，
  // opencode 又要在启动时初始化数据库，并发时容易超时。
  ipcMain.handle('agents:detect', async (): Promise<AgentInfo[]> => {
    const results: AgentInfo[] = [];

    for (const adapter of allAdapters()) {
      const det = await adapter.detect();
      let models: ModelOption[] = [];
      let modelError: string | undefined;

      if (det.available) {
        const cached = modelCache.get(adapter.kind);
        if (cached) {
          models = cached;
        } else {
          // 用带错误信息的版本：拿不到模型时要把原因带到界面上，
          // 否则用户只看到「0 个模型可用」，完全不知道发生了什么。
          const detailed = adapter as {
            listModelsDetailed?: () => Promise<{ models: ModelOption[]; error?: string }>;
          };
          if (typeof detailed.listModelsDetailed === 'function') {
            const r = await detailed.listModelsDetailed();
            models = r.models;
            modelError = r.error;
          } else {
            try {
              models = await adapter.listModels();
            } catch (err) {
              modelError = (err as Error).message;
              models = [];
            }
          }
          if (models.length > 0) modelCache.set(adapter.kind, models);
        }
      }

      results.push({
        kind: adapter.kind,
        available: det.available,
        path: det.path,
        version: det.version,
        error: det.error ?? modelError,
        models,
        modelError,
      } satisfies AgentInfo);
    }

    return results;
  });

  ipcMain.handle('agents:refreshModels', async (_e, kind: AgentKind) => {
    const adapter = getAdapter(kind);
    const models = await adapter.listModels().catch(() => []);
    modelCache.set(kind, models);
    return models;
  });

  // ---- 任务 ----
  ipcMain.handle('tasks:list', async () => scheduler.list());

  ipcMain.handle('tasks:create', async (_e, input: CreateTaskInput) => scheduler.create(input));

  ipcMain.handle('tasks:cancel', async (_e, id: string) => scheduler.cancel(id));

  ipcMain.handle('tasks:remove', async (_e, id: string) => scheduler.remove(id));

  ipcMain.handle('tasks:events', async (_e, id: string) =>
    scheduler.getEventsWithHistory(id)
  );

  ipcMain.handle('tasks:diff', async (_e, id: string) => scheduler.getDiff(id));

  ipcMain.handle('tasks:merge', async (_e, id: string) => scheduler.merge(id));

  ipcMain.handle('shell:openPath', async (_e, p: string) => {
    await shell.openPath(p);
  });
}

function wireSchedulerEvents() {
  scheduler.on('task-update', (task) => {
    mainWindow?.webContents.send('task:update', task);
  });
  scheduler.on('agent-event', (ev) => {
    mainWindow?.webContents.send('agent:event', ev);
  });
  scheduler.on('task-removed', (id: string) => {
    mainWindow?.webContents.send('task:removed', id);
  });
}

app.whenReady().then(async () => {
  const configDir = path.join(app.getPath('userData'));
  config = new ConfigStore(configDir);

  const cfg = await config.load();
  const store = new TaskStore(configDir);
  scheduler = new TaskScheduler({ maxEventsPerTask: cfg.maxEventsPerTask, store });
  wireSchedulerEvents();

  // 恢复历史任务：上次退出时还在跑的会被标记为 interrupted，
  // worktree 与改动保留，用户回来后可以自己审阅或清理
  const restored = await scheduler.hydrate();
  if (restored.restored > 0) {
    console.log(
      `[workbench] 已恢复 ${restored.restored} 个历史任务` +
        (restored.interrupted > 0 ? `，其中 ${restored.interrupted} 个被标记为已中断` : '')
    );
  }

  registerIpc();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', async () => {
  // 尽力取消所有在跑的任务，避免留下孤儿进程
  if (scheduler) await scheduler.cleanupAll();
});
