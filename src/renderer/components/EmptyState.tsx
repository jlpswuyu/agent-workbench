import type { Project } from '../../shared/types';

interface Props {
  hasProjects: boolean;
  onAddProject: () => Promise<Project | null>;
  onNewTask: () => void;
}

export function EmptyState({ hasProjects, onAddProject, onNewTask }: Props) {
  if (!hasProjects) {
    return (
      <div className="empty-state">
        <div className="empty-icon">
          <svg width="44" height="44" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path
              d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinejoin="round"
            />
          </svg>
        </div>
        <h2>先添加一个项目</h2>
        <p>选择一个本地 git 仓库目录，之后就能让多个 agent 并行干活了。</p>
        <button className="btn btn-primary" onClick={() => void onAddProject()}>
          选择项目目录
        </button>
      </div>
    );
  }

  return (
    <div className="empty-state">
      <div className="empty-icon">
        <svg width="44" height="44" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <rect x="3" y="3" width="7" height="7" rx="2" stroke="currentColor" strokeWidth="1.5" />
          <rect x="14" y="3" width="7" height="7" rx="2" stroke="currentColor" strokeWidth="1.5" />
          <rect x="3" y="14" width="7" height="7" rx="2" stroke="currentColor" strokeWidth="1.5" />
          <rect x="14" y="14" width="7" height="7" rx="2" stroke="currentColor" strokeWidth="1.5" opacity=".4" />
        </svg>
      </div>
      <h2>还没有任务</h2>
      <p>创建一个任务，选一个 agent 和模型，它会在独立的 worktree 里开始干活。</p>
      <button className="btn btn-primary" onClick={onNewTask}>
        新建任务
      </button>
    </div>
  );
}
