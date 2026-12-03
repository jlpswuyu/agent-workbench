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

  constructor(opts?: { maxEventsPerTask?: number }) {
    super();
    this.maxEvents = opts?.maxEventsPerTask ?? 5000;
  }

  list(): Task[] {
    return [...this.tasks.values()].sort((a, b) => b.createdAt - a.createdAt);
  }

  get(id: string): Task | undefined {
    return this.tasks.get(id);
  }

  getEvents(taskId: string): AgentEvent[] {
    return this.events.get(taskId) ?? [];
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

    if (ev.type === 'usage' && ev.usage) {
      const task = this.tasks.get(ev.taskId);
      if (task) {
        this.applyUsage(task, ev.usage);
        this.emitTask(task);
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
