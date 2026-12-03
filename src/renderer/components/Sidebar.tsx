import type { AgentInfo, Project } from '../../shared/types';

interface Props {
  projects: Project[];
  agents: AgentInfo[];
  onAddProject: () => Promise<Project | null>;
  onReload: () => Promise<void>;
  error: string | null;
}

const AGENT_LABEL: Record<string, string> = {
  opencode: 'opencode',
  claude: 'Claude Code',
  codex: 'Codex',
};

/** 版本号只保留纯版本部分："2.1.334 (Claude Code)" → "2.1.334" */
function shortVersion(v?: string): string | undefined {
  if (!v) return undefined;
  const m = v.match(/\d+(?:\.\d+)+/);
  return m ? m[0] : v.slice(0, 16);
}

export function Sidebar({ projects, agents, onAddProject, onReload, error }: Props) {
  return (
    <aside className="sidebar">
      <section className="sidebar-section">
        <div className="sidebar-head">
          <h2>项目</h2>
          <button className="icon-btn" onClick={() => void onAddProject()} title="添加项目目录">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path d="M12 5v14M5 12h14" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
            </svg>
          </button>
        </div>

        {projects.length === 0 ? (
          <p className="sidebar-empty">还没有项目。点 + 添加一个目录。</p>
        ) : (
          <ul className="project-list">
            {projects.map((p) => (
              <li key={p.path} className="project-item">
                <div className="project-name" title={p.path}>
                  {p.name}
                </div>
                <div className="project-meta">
                  {p.isGit ? (
                    <>
                      <span className="dot dot-ok" />
                      {p.currentBranch ?? 'git'}
                    </>
                  ) : (
                    <>
                      <span className="dot dot-warn" />
                      非 git 仓库
                    </>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="sidebar-section">
        <div className="sidebar-head">
          <h2>Agents</h2>
          <button className="icon-btn" onClick={() => void onReload()} title="重新检测">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path
                d="M20 11a8 8 0 1 0-2.3 5.7M20 5v6h-6"
                stroke="currentColor"
                strokeWidth="1.9"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>
        </div>

        {agents.some((a) => a.available && a.models.length === 0) && (
          <div className="sidebar-hint">
            有 agent 检测到了但列不出模型。点右侧 ⟳ 重试；仍然不行就在项目目录运行{' '}
            <code>npm run doctor</code> 查看具体原因。
          </div>
        )}

        <ul className="agent-list">
          {agents.map((a) => (
            <li key={a.kind} className={`agent-item ${a.available ? '' : 'agent-off'}`}>
              <span className={`dot ${a.available ? 'dot-ok' : 'dot-off'}`} />
              <div className="agent-info">
                <div className="agent-name">
                  {AGENT_LABEL[a.kind] ?? a.kind}
                  {a.version && (
                    <span className="agent-ver" title={a.version}>
                      {shortVersion(a.version)}
                    </span>
                  )}
                </div>
                <div className="agent-models" title={a.modelError}>
                  {!a.available
                    ? a.error ?? '未检测到'
                    : a.models.length > 0
                      ? `${a.models.length} 个模型可用`
                      : a.modelError
                        ? '模型列表获取失败'
                        : '0 个模型可用'}
                </div>
                {a.available && a.models.length === 0 && a.modelError && (
                  <pre className="agent-error-detail">{a.modelError}</pre>
                )}
              </div>
            </li>
          ))}
        </ul>
      </section>

      {error && <div className="sidebar-error">{error}</div>}
    </aside>
  );
}
