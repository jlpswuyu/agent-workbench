/**
 * 主进程 <-> 渲染进程 的共享类型契约。
 * 所有跨进程消息都必须经过这里定义的结构，避免两边漂移。
 */

export type AgentKind = 'opencode' | 'claude' | 'codex';

export type TaskStatus =
  | 'queued'      // 已创建，等待调度
  | 'preparing'   // 正在准备 worktree
  | 'running'     // agent 正在干活
  | 'awaiting'    // 需要人工审批（预留）
  | 'done'        // 正常结束
  | 'failed'      // 报错退出
  | 'cancelled'   // 用户主动取消
  | 'interrupted' // 应用退出/崩溃时仍在运行，重启后发现
  | 'merged';     // 已合并回主分支

/** agent 输出流里的一条事件，已归一化，与具体 CLI 无关。 */
export interface AgentEvent {
  id: string;
  taskId: string;
  ts: number;
  type:
    | 'start'        // 进程启动
    | 'text'         // 助手的自然语言输出
    | 'tool'         // 工具调用（读文件/跑命令等）
    | 'tool_result'  // 工具返回
    | 'thinking'     // 思考过程（若 CLI 提供）
    | 'error'        // 错误
    | 'usage'        // 用量/计费信息
    | 'end';         // 进程结束
  text?: string;
  tool?: string;
  detail?: string;
  usage?: TokenUsage;
}

export interface TokenUsage {
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  costUsd?: number;
}

/** 用量按任务聚合。 */
export interface TaskUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsd: number;
  /** 该任务跑了多久（毫秒） */
  durationMs: number;
}

export interface FileChange {
  path: string;
  status: 'added' | 'modified' | 'deleted' | 'renamed';
  additions: number;
  deletions: number;
}

export interface Task {
  id: string;
  title: string;
  prompt: string;
  agent: AgentKind;
  model: string;
  /** 该任务基于的项目根目录 */
  projectPath: string;
  /** 该任务的独立 git worktree 路径 */
  worktreePath?: string;
  /** 临时分支名 */
  branch?: string;
  /** 基准分支（worktree 从哪个分支切出） */
  baseBranch?: string;
  status: TaskStatus;
  createdAt: number;
  startedAt?: number;
  finishedAt?: number;
  exitCode?: number;
  error?: string;
  usage: TaskUsage;
  /** 结束时统计的文件改动 */
  changes?: FileChange[];
  /** 事件缓冲上限，防止内存无限增长 */
  eventCount: number;
}

export interface Project {
  id: string;
  name: string;
  path: string;
  /** 是否是有效 git 仓库 */
  isGit: boolean;
  currentBranch?: string;
}

export interface ModelOption {
  /** 传给 CLI 的模型 id，如 opencode-go/claude-haiku-5-5 */
  id: string;
  label: string;
  agent: AgentKind;
  free?: boolean;
}

export interface AgentInfo {
  kind: AgentKind;
  available: boolean;
  path?: string;
  version?: string;
  models: ModelOption[];
  /** 探测失败原因 */
  error?: string;
  /** 命令可用但列不出模型时的具体原因（与 error 分开，便于 UI 区分展示） */
  modelError?: string;
}

export interface CreateTaskInput {
  title?: string;
  prompt: string;
  agent: AgentKind;
  model: string;
  projectPath: string;
  /** 不填则用项目当前分支 */
  baseBranch?: string;
  /** 是否创建独立 worktree；false 则直接在项目目录跑（危险，仅用于简单任务） */
  useWorktree: boolean;
}

export interface DiffResult {
  taskId: string;
  /** 相对基准的完整 diff 文本 */
  unifiedDiff: string;
  changes: FileChange[];
  /** 该分支相对 base 的提交列表 */
  commits: { sha: string; subject: string }[];
}

export interface AppConfig {
  projectPaths: string[];
  defaultAgent: AgentKind;
  /** 事件缓冲上限 */
  maxEventsPerTask: number;
}

/** 渲染进程通过 preload 暴露的 API。 */
export interface WorkbenchApi {
  // 项目
  listProjects(): Promise<Project[]>;
  addProject(path: string): Promise<Project>;
  removeProject(path: string): Promise<void>;
  pickDirectory(): Promise<string | null>;

  // agent
  detectAgents(): Promise<AgentInfo[]>;
  refreshModels(agent: AgentKind): Promise<ModelOption[]>;

  // 任务
  listTasks(): Promise<Task[]>;
  createTask(input: CreateTaskInput): Promise<Task>;
  cancelTask(id: string): Promise<void>;
  removeTask(id: string): Promise<void>;
  getEvents(taskId: string): Promise<AgentEvent[]>;
  getDiff(taskId: string): Promise<DiffResult>;
  mergeTask(id: string): Promise<{ ok: boolean; message: string }>;
  /** 打开任务 worktree 所在的目录 */
  openPath(path: string): Promise<void>;

  // 事件订阅
  onTaskUpdate(cb: (task: Task) => void): () => void;
  onAgentEvent(cb: (event: AgentEvent) => void): () => void;
}
