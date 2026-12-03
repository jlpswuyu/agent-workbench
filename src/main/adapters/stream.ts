import type { AgentEvent } from '../../shared/types';
import { spawnCommand } from './spawn';
import { newEventId, now } from './util';

/**
 * 把一个 CLI 子进程的 stdout 行流转成 AgentEvent 异步迭代器。
 *
 * 之所以单独抽出来：三个适配器的差异只在「如何把一行 JSON 归一化」，
 * 而进程生命周期、背压、取消、错误处理是完全一样的。写三遍必然出 bug。
 */
export async function* streamProcess(opts: {
  taskId: string;
  exe: string;
  args: string[];
  cwd: string;
  env?: NodeJS.ProcessEnv;
  signal: AbortSignal;
  /** 把原始行转成事件；返回 null 表示忽略该行 */
  normalize: (raw: any, taskId: string) => AgentEvent | null;
  /** 展示用命令行 */
  displayCmd?: string;
  /**
   * 是否立即关闭 stdin。codex exec 会从 stdin 读额外输入，不关就会挂住。
   * 默认 true：所有适配器都是「一条命令即完成」，不需要交互式输入。
   */
  closeStdin?: boolean;
}): AsyncGenerator<AgentEvent> {
  const { taskId, exe, args, cwd, env, signal, normalize, closeStdin = true } = opts;

  const child = spawnCommand(exe, args, { cwd, env });

  if (closeStdin) {
    try {
      // 明确结束 stdin，否则 codex 会打印 "Reading additional input from stdin..."
      // 然后无限等待。这一步必须在监听输出之前做。
      child.stdin.end();
    } catch {
      /* 某些子进程没有 stdin，忽略 */
    }
  }

  yield {
    id: newEventId(),
    taskId,
    ts: now(),
    type: 'start',
    text: opts.displayCmd ?? `${exe} ${args.slice(0, 6).join(' ')}`,
  };

  const queue: AgentEvent[] = [];
  let wake: (() => void) | null = null;
  let finished = false;
  let exitCode: number | null = null;
  let stderrTail = '';

  const push = (ev: AgentEvent) => {
    queue.push(ev);
    wake?.();
    wake = null;
  };

  const emit = (type: AgentEvent['type'], text?: string, extra?: Partial<AgentEvent>) => {
    push({ id: newEventId(), taskId, ts: now(), type, text, ...extra });
  };

  // ---- 行缓冲（stdout 是 JSONL；stderr 是普通文本，只留尾巴用于报错）----
  let buf = '';
  const consumeLine = (line: string) => {
    if (!line.trim()) return;
    let parsed: any;
    try {
      parsed = JSON.parse(line);
    } catch {
      // 不是 JSON：原样当文本，但过滤明显的噪声（logo、进度条）
      if (/^\s*$/.test(line)) return;
      emit('text', line);
      return;
    }
    const ev = normalize(parsed, taskId);
    if (ev) push(ev);
  };
  const pushChunk = (chunk: Buffer) => {
    buf += chunk.toString('utf8');
    let idx: number;
    while ((idx = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, idx).replace(/\r$/, '');
      buf = buf.slice(idx + 1);
      consumeLine(line);
    }
  };

  child.stdout.on('data', pushChunk);
  child.stderr.on('data', (chunk: Buffer) => {
    const text = chunk.toString('utf8');
    stderrTail = (stderrTail + text).slice(-4000);
    const trimmed = text.trim();
    if (trimmed) emit('text', trimmed);
  });

  const settle = () => {
    finished = true;
    wake?.();
    wake = null;
  };

  child.on('error', (err) => {
    emit('error', err.message);
    settle();
  });

  child.on('close', (code) => {
    if (buf.trim()) consumeLine(buf.replace(/\r$/, ''));
    buf = '';
    exitCode = code;
    if (code !== 0 && stderrTail.trim()) {
      // 保留最后几行 stderr，便于 UI 定位失败原因
      const tail = stderrTail.trim().split(/\r?\n/).slice(-6).join('\n');
      emit('error', tail);
    }
    settle();
  });

  const onAbort = () => {
    try {
      child.kill();
    } catch {
      /* ignore */
    }
  };
  signal.addEventListener('abort', onAbort, { once: true });

  try {
    while (true) {
      if (queue.length > 0) {
        yield queue.shift()!;
        continue;
      }
      if (finished) break;
      // 等待新事件，同时用超时兜底防止漏唤醒死锁
      await new Promise<void>((resolve) => {
        wake = resolve;
        setTimeout(resolve, 250);
      });
    }
  } finally {
    signal.removeEventListener('abort', onAbort);
    if (!finished) {
      try {
        child.kill();
      } catch {
        /* ignore */
      }
    }
  }

  yield {
    id: newEventId(),
    taskId,
    ts: now(),
    type: 'end',
    text: signal.aborted ? '已取消' : `退出码 ${exitCode}`,
  };
}
