import { EventEmitter } from 'node:events';
import path from 'node:path';
import type {
  AgentEvent,
  CreateTaskInput,
  DiffResult,
  Task,
  TaskUsage,
  TokenUsage,
} from '../../shared/types';
import { getAdapter } from '../adapters';
import { newId } from '../adapters/util';
import { TaskStore } from './store';
import {
  createWorktree,
  removeWorktree,
  deleteBranch,
  diffStat,
  fullDiff,
  branchCommits,
  mergeBranch,
  currentBranch,
  repoRoot,
  isGitRepo,
} from './git';

const EMPTY_USAGE: TaskUsage = {
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  costUsd: 0,
  durationMs: 0,
};

/**
 * 任务调度器。
 *
 * 职责：
 *  - 维护所有任务的元数据与事件缓冲
 *  - 为每个任务准备 git worktree，然后启动对应 CLI
 *  - 消费适配器产出的归一化事件流，更新用量、转发给 UI
 *  - 支持取消、清理、合并
 *
 * 并发模型：每个任务一个独立的 async 循环，互不阻塞。
 * 没有全局并发上限——CLI 本身是外部进程，真正的瓶颈是 API 配额，
 * 那应该由用户自己控制。后续如需可在此加信号量。
 */
export class TaskScheduler extends EventEmitter {
  private tasks = new Map<string, Task>();
  private events = new Map<string, AgentEvent[]>();
  private controllers = new Map<string, AbortController>();
  private maxEvents: number;
  private store: TaskStore | null;
  /** saveTasks 的串行队列：避免并发写 index.json 互相覆盖 */
  private saveChain: Promise<void> = Promise.resolve();

  constructor(opts?: { maxEventsPerTask?: number; store?: TaskStore }) {
    super();
    this.maxEvents = opts?.maxEventsPerTask ?? 5000;
    this.store = opts?.store ?? null;
  }

  /**
   * 从磁盘恢复历史任务。
   *
   * 关键点：上次退出时处于 queued/preparing/running 的任务，其子进程已经没了。
   * 不处理的话它们会永远显示「运行中」，用户以为还在干活。这里统一标记为
   * interrupted，并保留 worktree 和改动——现场还在，用户回来后可以自己看 diff
   * 或手动清理。
   */
  async hydrate(): Promise<{ restored: number; interrupted: number }> {
    if (!this.store) return { restored: 0, interrupted: 0 };

    // 数据目录建不出来（权限、磁盘满、路径被占用…）时不能拖垮整个应用：
    // 退化成纯内存模式，任务照常能跑，只是关掉应用后记录会丢。
    try {
      await this.store.init();
    } catch (err) {
      console.error('[workbench] 数据目录不可用，本次以无持久化模式运行:', (err as Error).message);
      this.store = null;
      return { restored: 0, interrupted: 0 };
    }

    const loaded = await this.store.loadTasks();
    let interrupted = 0;

    for (const task of loaded) {
      // 旧版本可能没有这些字段，补齐以免 UI 崩
      task.usage = { ...EMPTY_USAGE, ...(task.usage ?? {}) };
      task.eventCount = task.eventCount ?? 0;

      if (task.status === 'queued' || task.status === 'preparing' || task.status === 'running') {
        task.status = 'interrupted';
        task.error = '应用退出时该任务仍在运行，已被中断';
        task.finishedAt = task.finishedAt ?? Date.now();
        if (task.startedAt) {
          task.usage.durationMs = task.finishedAt - task.startedAt;
        }
        interrupted++;

        // 中断任务的改动从未统计过（那条路径只在正常收尾时走）。
        // 这里补算一次，否则用户看到「0 个文件改动」，会误以为 agent 什么都没干，
        // 而实际上 worktree 里可能已经有改动了。
        if (task.worktreePath && task.baseBranch) {
          try {
            task.changes = await diffStat(task.worktreePath, task.baseBranch);
          } catch {
            task.changes = task.changes ?? [];
          }
        }
      }

      this.tasks.set(task.id, task);
    }

    // 清理没有对应任务记录的孤儿事件文件
    await this.store.pruneOrphans(new Set(this.tasks.keys()));

    if (interrupted > 0) {
      await this.persist();
    }
    return { restored: loaded.length, interrupted };
  }

  /** 把当前所有任务元数据写盘（串行化，避免并发覆盖）。 */
  private persist(): Promise<void> {
    if (!this.store) return Promise.resolve();
    const store = this.store;

    this.saveChain = this.saveChain
      .then(() => store.saveTasks(this.list()))
      .catch(() => {
        // 持久化失败不能影响主流程，最坏是丢历史
      });
    return this.saveChain;
  }

  /** 节流版 persist：事件密集时别每帧都写盘。 */
  private persistSoon() {
    if (this.persistTimer != null) return;
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      void this.persist();
    }, 1000);
    // 不阻止进程退出
    this.persistTimer.unref?.();
  }

  private persistTimer: NodeJS.Timeout | null = null;

  list(): Task[] {
    return [...this.tasks.values()].sort((a, b) => b.createdAt - a.createdAt);
  }

  get(id: string): Task | undefined {
    return this.tasks.get(id);
  }

  getEvents(taskId: string): AgentEvent[] {
    return this.events.get(taskId) ?? [];
  }

  /**
   * 读取任务事件。
   *
   * 重启后恢复的历史任务在内存里没有事件（只在磁盘上），这时回退到读文件，
   * 并把结果放进内存缓存，避免反复读盘。
   */
  async getEventsWithHistory(taskId: string): Promise<AgentEvent[]> {
    const mem = this.events.get(taskId);
    if (mem && mem.length > 0) return mem;

    if (!this.store) return mem ?? [];
    const fromDisk = await this.store.loadEvents(taskId, this.maxEvents);
    this.events.set(taskId, fromDisk);
    return fromDisk;
  }

  private emitTask(task: Task) {
    this.emit('task-update', { ...task });
  }

  private pushEvent(ev: AgentEvent) {
    const list = this.events.get(ev.taskId);
    if (list) {
      list.push(ev);
      // 环形裁剪：保留最后 maxEvents 条，防止长任务吃光内存
      if (list.length > this.maxEvents) {
        list.splice(0, list.length - this.maxEvents);
      }
    }

    // 落盘：事件逐条追加，不阻塞主流程
    void this.store?.appendEvent(ev);

    if (ev.type === 'usage' && ev.usage) {
      const task = this.tasks.get(ev.taskId);
      if (task) {
        this.applyUsage(task, ev.usage);
        this.emitTask(task);
        this.persistSoon();
      }
    }

    this.emit('agent-event', ev);
  }

  private applyUsage(task: Task, usage: TokenUsage) {
    // CLI 的用量事件通常是「累计值」而不是「增量」，所以取最大值而不是累加，
    // 否则多轮 step_finish 会把数字算重。
    task.usage.inputTokens = Math.max(task.usage.inputTokens, usage.inputTokens ?? 0);
    task.usage.outputTokens = Math.max(task.usage.outputTokens, usage.outputTokens ?? 0);
    task.usage.cacheReadTokens = Math.max(task.usage.cacheReadTokens, usage.cacheReadTokens ?? 0);
    task.usage.cacheWriteTokens = Math.max(task.usage.cacheWriteTokens, usage.cacheWriteTokens ?? 0);
    if (usage.costUsd != null) {
      task.usage.costUsd = Math.max(task.usage.costUsd, usage.costUsd);
    }
  }

  async create(input: CreateTaskInput): Promise<Task> {
    const id = newId('task');
    const task: Task = {
      id,
      title: input.title?.trim() || input.prompt.trim().slice(0, 40) || '未命名任务',
      prompt: input.prompt,
      agent: input.agent,
      model: input.model,
      projectPath: input.projectPath,
      status: 'queued',
      createdAt: Date.now(),
      usage: { ...EMPTY_USAGE },
      eventCount: 0,
    };

    this.tasks.set(id, task);
    this.events.set(id, []);
    this.emitTask(task);
    void this.persist();

    // 异步启动，不阻塞 IPC 返回
    void this.start(task, input);
    return { ...task };
  }

  private async start(task: Task, input: CreateTaskInput) {
    const controller = new AbortController();
    this.controllers.set(task.id, controller);
    task.startedAt = Date.now();

    try {
      // ---- 1. 准备执行目录 ----
      task.status = 'preparing';
      this.emitTask(task);
      void this.persist();

      let cwd = task.projectPath;
      const gitOk = await isGitRepo(task.projectPath);

      if (input.useWorktree) {
        if (!gitOk) throw new Error('该项目不是 git 仓库，无法使用 worktree 隔离');

        const root = (await repoRoot(task.projectPath)) ?? task.projectPath;
        const base = input.baseBranch || (await currentBranch(task.projectPath));
        if (!base) throw new Error('无法确定基准分支');

        task.baseBranch = base;
        const { worktreePath, branch } = await createWorktree({
          projectPath: root,
          taskId: task.id,
          baseBranch: base,
        });
        task.worktreePath = worktreePath;
        task.branch = branch;
        cwd = worktreePath;
      } else {
        task.baseBranch = (await currentBranch(task.projectPath)) ?? undefined;
      }

      // ---- 2. 启动 CLI ----
      task.status = 'running';
      this.emitTask(task);
      void this.persist();

      const adapter = getAdapter(task.agent);
      const stream = adapter.run(
        {
          taskId: task.id,
          cwd,
          prompt: task.prompt,
          model: task.model,
          // worktree 是隔离沙箱，可以放心自动批准；直接在项目里跑则需要用户确认
          autoApprove: Boolean(task.worktreePath),
        },
        controller.signal
      );

      let lastError: string | undefined;
      for await (const ev of stream) {
        task.eventCount++;
        if (ev.type === 'error') lastError = ev.text;
        this.pushEvent(ev);
      }

      // ---- 3. 收尾 ----
      task.finishedAt = Date.now();
      task.usage.durationMs = task.finishedAt - (task.startedAt ?? task.finishedAt);

      if (controller.signal.aborted) {
        task.status = 'cancelled';
      } else if (lastError) {
        task.status = 'failed';
        task.error = lastError;
      } else {
        task.status = 'done';
      }

      // 统计改动（只在有 worktree 时才有意义）
      if (task.worktreePath && task.baseBranch) {
        try {
          task.changes = await diffStat(task.worktreePath, task.baseBranch);
        } catch {
          task.changes = [];
        }
      }
    } catch (err) {
      task.status = 'failed';
      task.error = (err as Error).message;
      task.finishedAt = Date.now();
      task.usage.durationMs = task.finishedAt - (task.startedAt ?? task.finishedAt);
      this.pushEvent({
        id: `ev_err_${task.id}`,
        taskId: task.id,
        ts: Date.now(),
        type: 'error',
        text: task.error,
      });
    } finally {
      task.exitCode = controller.signal.aborted ? -1 : 0;
      this.controllers.delete(task.id);
      this.emitTask(task);

      // 任务结束时做最终落盘，并裁掉过老的事件，避免磁盘无限增长
      await this.persist();
      if (this.store) {
        await this.store.compactEvents(task.id, 2000);
      }
    }
  }

  async cancel(id: string): Promise<void> {
    const task = this.tasks.get(id);
    if (!task) return;
    if (task.status !== 'running' && task.status !== 'preparing' && task.status !== 'queued') {
      return;
    }
    const c = this.controllers.get(id);
    if (c) {
      c.abort();
    } else {
      task.status = 'cancelled';
      this.emitTask(task);
      void this.persist();
    }
  }

  /** 删除任务：取消进程、清理 worktree、移除记录。 */
  async remove(id: string): Promise<void> {
    const task = this.tasks.get(id);
    if (!task) return;

    await this.cancel(id);

    if (task.worktreePath && task.baseBranch) {
      const root = (await repoRoot(task.projectPath)) ?? task.projectPath;
      try {
        await removeWorktree(root, task.worktreePath);
        if (task.branch) await deleteBranch(root, task.branch);
      } catch {
        // 清理失败不阻塞删除记录，用户可手动清理
      }
    }

    this.tasks.delete(id);
    this.events.delete(id);
    this.emit('task-removed', id);
    void this.persist();
    void this.store?.deleteTask(id);
  }

  async getDiff(id: string): Promise<DiffResult> {
    const task = this.tasks.get(id);
    if (!task) throw new Error('任务不存在');
    if (!task.worktreePath || !task.baseBranch) {
      return { taskId: id, unifiedDiff: '', changes: [], commits: [] };
    }

    const root = (await repoRoot(task.projectPath)) ?? task.projectPath;
    const [unifiedDiff, changes, commits] = await Promise.all([
      fullDiff(task.worktreePath, task.baseBranch),
      diffStat(task.worktreePath, task.baseBranch),
      task.branch ? branchCommits(root, task.baseBranch, task.branch) : Promise.resolve([]),
    ]);

    return { taskId: id, unifiedDiff, changes, commits };
  }

  async merge(id: string): Promise<{ ok: boolean; message: string }> {
    const task = this.tasks.get(id);
    if (!task) return { ok: false, message: '任务不存在' };
    if (!task.branch || !task.baseBranch) {
      return { ok: false, message: '该任务没有独立分支，无需合并' };
    }
    if (task.status !== 'done') {
      return { ok: false, message: '只有成功完成的任务才能合并' };
    }

    const root = (await repoRoot(task.projectPath)) ?? task.projectPath;
    const result = await mergeBranch({
      projectPath: root,
      baseBranch: task.baseBranch,
      taskBranch: task.branch,
      // agent 通常只写盘不 commit，合并前必须先把 worktree 的改动提交进分支，
      // 否则 git merge 会报 "Already up to date" 而改动实际没进去。
      worktreePath: task.worktreePath,
      commitMessage: `${task.title}\n\n由 Agent Workbench 任务 ${task.id} 生成`,
    });

    if (result.ok) {
      task.status = 'merged';
      this.emitTask(task);
      void this.persist();
    }
    return result;
  }

  /** 应用退出时清理所有残留 worktree。 */
  async cleanupAll(): Promise<void> {
    for (const task of this.tasks.values()) {
      await this.cancel(task.id);
    }
  }
}
