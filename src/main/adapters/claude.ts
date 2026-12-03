import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { AgentAdapter, RunContext } from './types';
import type { AgentEvent, ModelOption, TokenUsage } from '../../shared/types';
import { resolveExecutable } from './spawn';
import { streamProcess } from './stream';
import { newEventId, now } from './util';

const execFileAsync = promisify(execFile);

/**
 * Claude Code 适配器。
 *
 * 实测格式（claude 2.1.334）：
 *   claude -p --output-format stream-json --verbose --model <m> "<prompt>"
 *
 * 注意 --verbose 是必需的：不加会直接报错
 *   "When using --print, --output-format=stream-json requires --verbose"
 *
 * 事件形如：
 *   {"type":"system","subtype":"init","session_id":...,"tools":[...]}
 *   {"type":"assistant","message":{"content":[{"type":"text","text":"..."}],"usage":{...}}}
 *   {"type":"result","total_cost_usd":...,"usage":{...}}
 */
export class ClaudeAdapter implements AgentAdapter {
  kind = 'claude' as const;
  private exe: string | null = null;

  async detect() {
    const exe = resolveExecutable('claude');
    this.exe = exe;
    if (!exe) return { available: false, error: 'Claude Code 未安装或不在 PATH 中' };
    try {
      const { stdout } = await execFileAsync(exe, ['--version'], { timeout: 20000 });
      return { available: true, path: exe, version: stdout.trim().split(/\r?\n/)[0] };
    } catch (err) {
      return { available: false, path: exe, error: (err as Error).message };
    }
  }

  async listModels(): Promise<ModelOption[]> {
    // Claude Code 没有列模型的子命令，用已知别名 + 当前账号可选模型
    const known = [
      { id: 'claude-haiku-5-5', label: 'Haiku 5.5（快）' },
      { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5（均衡）' },
      { id: 'claude-opus-5-5', label: 'Opus 5.5（最强）' },
      { id: 'haiku', label: 'haiku（别名）' },
      { id: 'sonnet', label: 'sonnet（别名）' },
      { id: 'opus', label: 'opus（别名）' },
    ];
    return known.map((m) => ({ id: m.id, label: m.label, agent: this.kind }));
  }

  run(ctx: RunContext, signal: AbortSignal): AsyncGenerator<AgentEvent> {
    const exe = this.exe ?? resolveExecutable('claude');
    if (!exe) throw new Error('Claude Code 不可用');

    const args = ['-p', '--output-format', 'stream-json', '--verbose'];
    if (ctx.model) args.push('--model', ctx.model);
    if (ctx.autoApprove) args.push('--dangerously-skip-permissions');
    args.push(ctx.prompt);

    return streamProcess({
      taskId: ctx.taskId,
      exe,
      args,
      cwd: ctx.cwd,
      signal,
      displayCmd: `claude -p --model ${ctx.model || 'default'}`,
      normalize: (raw, taskId) => normalizeClaude(raw, taskId),
    });
  }
}

export function normalizeClaude(raw: any, taskId: string): AgentEvent | null {
  const base = () => ({ id: newEventId(), taskId, ts: now() });

  switch (raw?.type) {
    case 'system':
      if (raw.subtype === 'init') return null;
      return null;

    case 'assistant': {
      const content = raw.message?.content;
      if (!Array.isArray(content)) return null;
      // 一条 assistant 消息常含多个 block（thinking / text / tool_use）。
      // 流式接口一次只回一个事件，这里合并所有 text，并把首个 tool_use 一并带出：
      // 丢失工具调用比丢失文本更危险（UI 会以为 agent 什么都没做）。
      const texts = content.filter((c: any) => c.type === 'text' && c.text).map((c: any) => c.text);
      const toolBlock = content.find((c: any) => c.type === 'tool_use');
      if (texts.length > 0) {
        return { ...base(), type: 'text', text: texts.join('\n') };
      }
      if (toolBlock) {
        return {
          ...base(),
          type: 'tool',
          tool: toolBlock.name ?? 'tool',
          detail: toolBlock.input ? JSON.stringify(toolBlock.input).slice(0, 400) : undefined,
        };
      }
      return null;
    }

    case 'user': {
      // 工具结果回流
      const content = raw.message?.content;
      if (Array.isArray(content)) {
        const tr = content.find((c: any) => c.type === 'tool_result');
        if (tr) {
          const body =
            typeof tr.content === 'string'
              ? tr.content
              : Array.isArray(tr.content)
                ? tr.content.map((c: any) => c.text ?? '').join('\n')
                : '';
          return { ...base(), type: 'tool_result', text: body.slice(0, 800) };
        }
      }
      return null;
    }

    case 'result': {
      const u = raw.usage ?? {};
      const usage: TokenUsage = {
        inputTokens: u.input_tokens,
        outputTokens: u.output_tokens,
        cacheReadTokens: u.cache_read_input_tokens,
        cacheWriteTokens: u.cache_creation_input_tokens,
        costUsd: raw.total_cost_usd,
      };
      return { ...base(), type: 'usage', usage };
    }

    default:
      return null;
  }
}
