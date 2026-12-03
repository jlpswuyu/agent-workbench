import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { AgentAdapter, RunContext } from './types';
import type { AgentEvent, ModelOption, TokenUsage } from '../../shared/types';
import { resolveExecutable } from './spawn';
import { streamProcess } from './stream';

const execFileAsync = promisify(execFile);

/**
 * opencode 适配器。
 *
 * 已验证（opencode 1.19.6）：
 *   opencode models                      -> 每行 "provider/model"
 *   opencode run --format json <prompt>  -> JSONL 事件流
 */
export class OpencodeAdapter implements AgentAdapter {
  kind = 'opencode' as const;
  private exe: string | null = null;

  async detect() {
    const exe = resolveExecutable('opencode');
    this.exe = exe;
    if (!exe) return { available: false, error: 'opencode 未安装或不在 PATH 中' };
    try {
      const { stdout } = await execFileAsync(exe, ['--version'], { timeout: 20000 });
      return { available: true, path: exe, version: stdout.trim() };
    } catch (err) {
      return { available: false, path: exe, error: (err as Error).message };
    }
  }

  async listModels(): Promise<ModelOption[]> {
    const exe = this.exe ?? resolveExecutable('opencode');
    if (!exe) return [];
    try {
      const { stdout } = await execFileAsync(exe, ['models'], { timeout: 30000 });
      return stdout
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l.includes('/') && !/\s/.test(l))
        .map((id) => {
          const [provider, ...rest] = id.split('/');
          const model = rest.join('/');
          const free = /-free$/.test(model);
          return {
            id,
            label: `${provider} / ${model}${free ? ' 免费' : ''}`,
            agent: this.kind,
            free,
          } as ModelOption;
        });
    } catch {
      return [];
    }
  }

  run(ctx: RunContext, signal: AbortSignal): AsyncGenerator<AgentEvent> {
    const exe = this.exe ?? resolveExecutable('opencode');
    if (!exe) throw new Error('opencode 不可用');

    const args = ['run', '--format', 'json', '--dir', ctx.cwd, '--model', ctx.model];
    if (ctx.autoApprove) args.push('--auto');
    args.push(ctx.prompt);

    return streamProcess({
      taskId: ctx.taskId,
      exe,
      args,
      cwd: ctx.cwd,
      env: { OPENCODE_DISABLE_AUTOUPDATE: '1' },
      signal,
      displayCmd: `opencode run --model ${ctx.model}`,
      normalize: (raw, taskId) => normalizeOpencode(raw, taskId),
    });
  }
}

/** 把 opencode 的 JSON 事件归一化。 */
export function normalizeOpencode(raw: any, taskId: string): AgentEvent | null {
  const base = { id: '' as string, taskId, ts: Date.now() };
  const make = (ev: Omit<AgentEvent, 'id' | 'taskId' | 'ts'>): AgentEvent => ({
    ...base,
    id: `ev_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
    ...ev,
  });

  switch (raw?.type) {
    case 'text': {
      const text = raw.part?.text ?? raw.text;
      if (!text) return null;
      return make({ type: 'text', text: String(text) });
    }
    case 'tool': {
      const tool = raw.part?.tool ?? raw.part?.name ?? 'tool';
      const input = raw.part?.state?.input ?? raw.part?.input;
      return make({
        type: 'tool',
        tool: String(tool),
        detail: input ? JSON.stringify(input).slice(0, 400) : undefined,
      });
    }
    case 'step_finish': {
      const tokens = raw.part?.tokens;
      if (!tokens) return null;
      const usage: TokenUsage = {
        inputTokens: tokens.input,
        outputTokens: tokens.output,
        cacheReadTokens: tokens.cache?.read,
        cacheWriteTokens: tokens.cache?.write,
        costUsd: raw.part?.cost,
      };
      return make({ type: 'usage', usage });
    }
    case 'error': {
      const msg = raw.error?.message ?? raw.part?.message ?? 'unknown error';
      return make({ type: 'error', text: String(msg) });
    }
    default:
      return null;
  }
}
