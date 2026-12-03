import type { AgentAdapter, RunContext } from './types';
import type { AgentEvent, ModelOption, TokenUsage } from '../../shared/types';
import { resolveExecutable, execCommand, applyOpencodeEnv } from './spawn';
import { streamProcess } from './stream';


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
      const { stdout } = await execCommand(exe, ['--version'], {
        timeout: 20000,
        env: applyOpencodeEnv({}),
      });
      return { available: true, path: exe, version: stdout.trim() };
    } catch (err) {
      return { available: false, path: exe, error: (err as Error).message };
    }
  }

  async listModels(): Promise<ModelOption[]> {
    const result = await this.listModelsDetailed();
    if (result.error) {
      console.error(`[opencode] 列出模型失败: ${result.error}`);
    }
    return result.models;
  }

  /** 带错误信息的版本，供 UI 显示「为什么没有模型」。 */
  async listModelsDetailed(): Promise<{ models: ModelOption[]; error?: string }> {
    const exe = this.exe ?? resolveExecutable('opencode');
    if (!exe) return { models: [], error: 'opencode 不在 PATH 中' };
    try {
      // 60s：opencode 首次启动要初始化数据库，慢的机器上 token 多时可能超过 30s
      // applyOpencodeEnv：绕开 $HOME/.local/share/opencode 在 Electron 下打不开的问题
      const { stdout, stderr } = await execCommand(exe, ['models'], {
        timeout: 60000,
        env: applyOpencodeEnv({}),
      });
      const models = stdout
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

      if (models.length === 0) {
        // 命令成功但没解析出任何模型：把原始输出带回去，便于判断是格式变了还是真的空
        return {
          models: [],
          error: `命令成功但没有解析出模型。原始输出: ${JSON.stringify(stdout.slice(0, 300))}${
            stderr ? ` stderr: ${stderr.slice(0, 300)}` : ''
          }`,
        };
      }
      return { models };
    } catch (err) {
      return { models: [], error: (err as Error).message };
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
      // 与探测用同一套独立数据目录，避免任务执行时也撞上那个打不开的日志路径
      env: applyOpencodeEnv({ OPENCODE_DISABLE_AUTOUPDATE: '1' }),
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
