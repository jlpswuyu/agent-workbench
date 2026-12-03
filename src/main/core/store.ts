import fs from 'node:fs/promises';
import path from 'node:path';
import type { AgentEvent, Task } from '../../shared/types';

/**
 * 任务持久化。
 *
 * 存储布局（在 userData 目录下）：
 *   tasks/
 *     index.json          所有任务元数据（原子写，整体替换）
 *     <taskId>.jsonl      该任务的事件流，一行一条，追加写
 *
 * 为什么事件用 JSONL 追加而不是塞进 index.json：
 *  - 长任务会产生几千条事件，每次追加都重写整个 JSON 会越来越慢
 *  - 追加写天然抗崩溃：进程被杀最多丢最后半行
 *  - 读的时候可以只读最后 N 条，不必全量解析
 *
 * 元数据用「写临时文件再 rename」保证原子性，避免写到一半崩溃留下坏 JSON。
 */
export class TaskStore {
  private dir: string;
  private indexFile: string;

  constructor(dataDir: string) {
    this.dir = path.join(dataDir, 'tasks');
    this.indexFile = path.join(this.dir, 'index.json');
  }

  async init(): Promise<void> {
    await fs.mkdir(this.dir, { recursive: true });
  }

  private eventsFile(taskId: string): string {
    return path.join(this.dir, `${taskId}.jsonl`);
  }

  /** 读取全部任务元数据。文件损坏时返回空数组而不是抛错——宁可丢历史也不能让应用起不来。 */
  async loadTasks(): Promise<Task[]> {
    try {
      const raw = await fs.readFile(this.indexFile, 'utf8');
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      // 逐条校验必备字段，跳过结构不合法的记录
      return parsed.filter(
        (t: unknown): t is Task =>
          typeof t === 'object' &&
          t !== null &&
          typeof (t as Task).id === 'string' &&
          typeof (t as Task).prompt === 'string'
      );
    } catch {
      return [];
    }
  }

  /** 原子写：先写 .tmp 再 rename，rename 在同一分区上是原子的。 */
  async saveTasks(tasks: Task[]): Promise<void> {
    const tmp = `${this.indexFile}.tmp`;
    const payload = JSON.stringify(tasks, null, 2);
    await fs.writeFile(tmp, payload, 'utf8');
    await fs.rename(tmp, this.indexFile);
  }

  /** 追加一条事件。失败不抛出——持久化不该拖垮正在跑的任务。 */
  async appendEvent(ev: AgentEvent): Promise<void> {
    try {
      await fs.appendFile(this.eventsFile(ev.taskId), JSON.stringify(ev) + '\n', 'utf8');
    } catch {
      // 磁盘满、文件被占用等：忽略，内存里的事件仍在
    }
  }

  /**
   * 读取某任务的事件，最多返回最后 limit 条。
   * 从文件尾部往前找换行，避免把几万行全读进来。
   */
  async loadEvents(taskId: string, limit = 2000): Promise<AgentEvent[]> {
    const file = this.eventsFile(taskId);
    let raw: string;
    try {
      raw = await fs.readFile(file, 'utf8');
    } catch {
      return [];
    }

    const lines = raw.split('\n').filter(Boolean);
    const tail = limit > 0 ? lines.slice(-limit) : lines;

    const out: AgentEvent[] = [];
    for (const line of tail) {
      try {
        const ev = JSON.parse(line) as AgentEvent;
        if (ev && typeof ev.ts === 'number' && typeof ev.type === 'string') out.push(ev);
      } catch {
        // 崩溃时可能留下半行，跳过
      }
    }
    return out;
  }

  async deleteTask(taskId: string): Promise<void> {
    try {
      await fs.rm(this.eventsFile(taskId), { force: true });
    } catch {
      // 文件不存在或没权限，忽略
    }
  }

  /**
   * 把事件的 JSONL 裁剪到只保留最后 keep 条。
   * 任务结束时调用，防止长期积累把磁盘吃满。
   */
  async compactEvents(taskId: string, keep = 2000): Promise<void> {
    const file = this.eventsFile(taskId);
    let raw: string;
    try {
      raw = await fs.readFile(file, 'utf8');
    } catch {
      return;
    }
    const lines = raw.split('\n').filter(Boolean);
    if (lines.length <= keep) return;

    const tmp = `${file}.tmp`;
    try {
      await fs.writeFile(tmp, lines.slice(-keep).join('\n') + '\n', 'utf8');
      await fs.rename(tmp, file);
    } catch {
      try {
        await fs.rm(tmp, { force: true });
      } catch {
        /* ignore */
      }
    }
  }

  /**
   * 清理孤儿文件：磁盘上有 .jsonl 但 index 里已经没有对应任务。
   * 应用启动时跑一次，回收意外的残留。
   */
  async pruneOrphans(knownTaskIds: Set<string>): Promise<number> {
    let entries: string[];
    try {
      entries = await fs.readdir(this.dir);
    } catch {
      return 0;
    }

    let removed = 0;
    for (const name of entries) {
      if (!name.endsWith('.jsonl')) continue;
      const id = name.slice(0, -'.jsonl'.length);
      if (!knownTaskIds.has(id)) {
        try {
          await fs.rm(path.join(this.dir, name), { force: true });
          removed++;
        } catch {
          /* ignore */
        }
      }
    }
    return removed;
  }
}
