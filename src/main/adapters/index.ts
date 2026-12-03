import type { AgentAdapter } from './types';
import type { AgentKind } from '../../shared/types';
import { OpencodeAdapter } from './opencode';
import { ClaudeAdapter } from './claude';
import { CodexAdapter } from './codex';

const registry: Record<AgentKind, AgentAdapter> = {
  opencode: new OpencodeAdapter(),
  claude: new ClaudeAdapter(),
  codex: new CodexAdapter(),
};

export function getAdapter(kind: AgentKind): AgentAdapter {
  const a = registry[kind];
  if (!a) throw new Error(`未知的 agent: ${kind}`);
  return a;
}

export function allAdapters(): AgentAdapter[] {
  return Object.values(registry);
}
