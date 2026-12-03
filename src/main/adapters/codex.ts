import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { AgentAdapter, RunContext } from './types';
import type { AgentEvent, ModelOption } from '../../shared/types';
import { resolveExecutable } from './spawn';
import { streamProcess } from './stream';
import { newEventId, now } from './util';

const execFileAsync = promisify(execFile);

/**
 * Codex CLI 适配器。
 *
 * 实测格式（codex-cli 0.173.0）：
 *   codex exec --json --skip-git-repo-check -m <model> "<prompt>"
 *
 * 事件形如：
 *   {"type":"thread.started","thread_id":"..."}
 *   {"type":"turn.started"}
 *   {"type":"item.completed","item":{"type":"agent_message","text":"..."}}
 *   {"type":"turn.completed","usage":{"input_tokens":...,"cached_input_tokens":...}}
 */
export class CodexAdapter implements AgentAdapter {
  kind = 'codex' as const;
  private exe: string | null = null;

  async detect() {
    const exe = resolveExecutable('codex');
    this.exe = exe;
    if (!exe) return { available: false, error: 'Codex CLI 未安装或不在 PATH 中' };
    try {
      const { stdout } = await execFileAsync(exe, ['--version'], { timeout: 20000 });
      return { available: true, path: exe, version: stdout.trim() };
    } catch (err) {
      return { available: false, path: exe, error: (err as Error).message };
    }
  }

  async listModels(): Promise<ModelOption[]> {
    // codex 没有列模型子命令；这些是当前支持的常用模型
    const known = [
      { id: 'gpt-6-codex', label: 'GPT-6 Codex' },
      { id: 'gpt-5.6-codex', label: 'GPT-5.6 Codex' },
      { id: 'o3', label: 'o3' },
      { id: 'o4-mini', label: 'o4-mini（快）' },
    ];
    return known.map((m) => ({ id: m.id, label: m.label, agent: this.kind }));
  }

  run(ctx: RunContext, signal: AbortSignal): AsyncGenerator<AgentEvent> {
    const exe = this.exe ?? resolveExecutable('codex');
    if (!exe) throw new Error('Codex CLI 不可用');

    const args = ['exec', '--json', '--skip-git-repo-check', '-C', ctx.cwd];
    if (ctx.model) args.push('-m', ctx.model);
    if (ctx.autoApprove) args.push('--dangerously-bypass-approvals-and-sandbox');
    args.push(ctx.prompt);

    return streamProcess({
      taskId: ctx.taskId,
      exe,
      args,
      cwd: ctx.cwd,
      signal,
      displayCmd: `codex exec --model ${ctx.model || 'default'}`,
      normalize: (raw, taskId) => normalizeCodex(raw, taskId),
    });
  }
}

export function normalizeCodex(raw: any, taskId: string): AgentEvent | null {
  const base = () => ({ id: newEventId(), taskId, ts: now() });

  switch (raw?.type) {
    case 'item.completed': {
      const item = raw.item ?? {};
      switch (item.type) {
        case 'agent_message':
          return item.text ? { ...base(), type: 'text', text: item.text } : null;
        case 'reasoning':
          return item.text ? { ...base(), type: 'thinking', text: item.text } : null;
        case 'command_execution':
          return {
            ...base(),
            type: 'tool',
            tool: 'shell',
            detail: item.command ? String(item.command).slice(0, 400) : undefined,
          };
        case 'file_change':
          return {
            ...base(),
            type: 'tool',
            tool: 'edit',
            detail: item.path ? String(item.path) : undefined,
          };
        default:
          return null;
      }
    }

    case 'turn.completed': {
      const u = raw.usage ?? {};
      return {
        ...base(),
        type: 'usage',
        usage: {
          inputTokens: u.input_tokens,
          outputTokens: u.output_tokens,
          cacheReadTokens: u.cached_input_tokens,
          cacheWriteTokens: u.cache_write_input_tokens,
        },
      };
    }

    case 'turn.failed':
    case 'error': {
      const msg = raw.error?.message ?? raw.message ?? 'codex error';
      return { ...base(), type: 'error', text: String(msg) };
    }

    default:
      return null;
  }
}
