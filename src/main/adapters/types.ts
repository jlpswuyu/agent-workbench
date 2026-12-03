import type { AgentKind, AgentEvent, ModelOption } from '../../shared/types';

/**
 * 适配器统一接口。
 *
 * 设计要点：每个 CLI 的流式 JSON 格式差异很大，适配器负责把原始行
 * 归一化成 AgentEvent。上层调度和 UI 完全不需要知道是哪个 CLI。
 */

export interface RunContext {
  taskId: string;
  /** 在该目录下执行（worktree 路径） */
  cwd: string;
  prompt: string;
  model: string;
  /** 是否自动批准权限（仅在本工作台自己的 worktree 内使用） */
  autoApprove: boolean;
}

export interface AgentAdapter {
  kind: AgentKind;
  /** 探测 CLI 是否可用 */
  detect(): Promise<{ available: boolean; path?: string; version?: string; error?: string }>;
  /** 列出可用模型 */
  listModels(): Promise<ModelOption[]>;
  /**
   * 启动一次运行。返回的 stream 逐条产出归一化事件。
   * 实现方负责 spawn 子进程并解析 stdout。
   */
  run(ctx: RunContext, signal: AbortSignal): AsyncGenerator<AgentEvent>;
}
