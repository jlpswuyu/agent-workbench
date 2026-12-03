import { useMemo, useState } from 'react';
import type { AgentInfo, AgentKind, CreateTaskInput, Project } from '../../shared/types';

interface Props {
  projects: Project[];
  agents: AgentInfo[];
  onClose: () => void;
  onCreate: (input: CreateTaskInput) => Promise<void>;
}

export function NewTaskDialog({ projects, agents, onClose, onCreate }: Props) {
  const available = agents.filter((a) => a.available);

  const [projectPath, setProjectPath] = useState(projects[0]?.path ?? '');
  const [agent, setAgent] = useState<AgentKind>(available[0]?.kind ?? 'opencode');
  const [model, setModel] = useState('');
  const [prompt, setPrompt] = useState('');
  const [useWorktree, setUseWorktree] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const currentAgent = available.find((a) => a.kind === agent);
  const models = currentAgent?.models ?? [];
  const project = projects.find((p) => p.path === projectPath);

  // 切换 agent 时重置模型为该 agent 的第一个
  const effectiveModel = useMemo(() => {
    if (model && models.some((m) => m.id === model)) return model;
    return models[0]?.id ?? '';
  }, [model, models]);

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!prompt.trim() || !projectPath || !effectiveModel) return;

    setSubmitting(true);
    setError(null);
    try {
      await onCreate({
        prompt: prompt.trim(),
        agent,
        model: effectiveModel,
        projectPath,
        useWorktree,
      });
    } catch (err) {
      setError((err as Error).message);
      setSubmitting(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <header className="modal-head">
          <h2>新建任务</h2>
          <button className="icon-btn" onClick={onClose} title="关闭">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path d="M6 6l12 12M18 6L6 18" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
            </svg>
          </button>
        </header>

        <form onSubmit={onSubmit} className="modal-form">
          <label className="field">
            <span className="field-label">项目</span>
            <select
              value={projectPath}
              onChange={(e) => setProjectPath(e.target.value)}
              className="input"
            >
              {projects.map((p) => (
                <option key={p.path} value={p.path}>
                  {p.name} — {p.path}
                </option>
              ))}
            </select>
          </label>

          <div className="field-row">
            <label className="field">
              <span className="field-label">Agent</span>
              <select
                value={agent}
                onChange={(e) => {
                  setAgent(e.target.value as AgentKind);
                  setModel('');
                }}
                className="input"
              >
                {available.map((a) => (
                  <option key={a.kind} value={a.kind}>
                    {a.kind} ({a.version ?? 'ok'})
                  </option>
                ))}
              </select>
            </label>

            <label className="field">
              <span className="field-label">模型</span>
              <select
                value={effectiveModel}
                onChange={(e) => setModel(e.target.value)}
                className="input"
              >
                {models.length === 0 && <option value="">无可用模型</option>}
                {models.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <label className="field">
            <span className="field-label">任务描述</span>
            <textarea
              className="input textarea"
              rows={6}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder="描述你想让 agent 做的事，越具体越好…"
              autoFocus
            />
          </label>

          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={useWorktree}
              onChange={(e) => setUseWorktree(e.target.checked)}
              disabled={project ? !project.isGit : true}
            />
            <span>
              使用独立 git worktree 隔离
              <small>
                {project && !project.isGit
                  ? '（该项目不是 git 仓库，无法隔离）'
                  : '每个任务独立分支，多个任务并行不会互相干扰'}
              </small>
            </span>
          </label>

          {error && <div className="form-error">{error}</div>}

          <footer className="modal-foot">
            <button type="button" className="btn btn-ghost" onClick={onClose}>
              取消
            </button>
            <button
              type="submit"
              className="btn btn-primary"
              disabled={submitting || !prompt.trim() || !effectiveModel}
            >
              {submitting ? '创建中…' : '启动任务'}
            </button>
          </footer>
        </form>
      </div>
    </div>
  );
}
