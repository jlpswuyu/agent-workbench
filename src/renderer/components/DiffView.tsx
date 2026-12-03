import { useEffect, useState } from 'react';
import type { DiffResult, FileChange, Task } from '../../shared/types';

interface Props {
  task: Task;
}

const STATUS_LABEL: Record<FileChange['status'], string> = {
  added: '新增',
  modified: '修改',
  deleted: '删除',
  renamed: '重命名',
};

const STATUS_CLASS: Record<FileChange['status'], string> = {
  added: 'f-added',
  modified: 'f-mod',
  deleted: 'f-del',
  renamed: 'f-ren',
};

export function DiffView({ task }: Props) {
  const [diff, setDiff] = useState<DiffResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [merging, setMerging] = useState(false);
  const [mergeMsg, setMergeMsg] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setMergeMsg(null);

    window.workbench
      .getDiff(task.id)
      .then((d) => {
        if (!cancelled) setDiff(d);
      })
      .catch((e: Error) => {
        if (!cancelled) setError(e.message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [task.id, task.status]);

  const onMerge = async () => {
    setMerging(true);
    setMergeMsg(null);
    try {
      const r = await window.workbench.mergeTask(task.id);
      setMergeMsg(r.ok ? `✓ ${r.message}` : `✕ ${r.message}`);
    } catch (e) {
      setMergeMsg(`✕ ${(e as Error).message}`);
    } finally {
      setMerging(false);
    }
  };

  if (!task.worktreePath) {
    return (
      <div className="diff-empty">该任务未使用独立 worktree，改动直接落在项目目录中。</div>
    );
  }

  if (loading) return <div className="diff-empty">正在计算改动…</div>;
  if (error) return <div className="diff-empty diff-err">读取 diff 失败：{error}</div>;
  if (!diff) return null;

  const hasChanges = diff.changes.length > 0 || diff.commits.length > 0;

  return (
    <div className="diff-view">
      <div className="diff-head">
        <div className="diff-summary">
          <span className="branch-chip" title={`${task.baseBranch} ← ${task.branch}`}>
            {task.baseBranch} ← {task.branch}
          </span>
          {diff.commits.length > 0 && (
            <span className="diff-stat">{diff.commits.length} 个提交</span>
          )}
        </div>

        {task.status === 'done' && hasChanges && (
          <button className="btn btn-sm btn-primary" onClick={() => void onMerge()} disabled={merging}>
            {merging ? '合并中…' : '合并回基准分支'}
          </button>
        )}
        {task.status === 'merged' && <span className="merged-badge">已合并</span>}
      </div>

      {mergeMsg && (
        <div className={`merge-msg ${mergeMsg.startsWith('✓') ? 'ok' : 'err'}`}>{mergeMsg}</div>
      )}

      {!hasChanges ? (
        <div className="diff-empty">这个任务没有产生任何文件改动。</div>
      ) : (
        <>
          {diff.changes.length > 0 && (
            <div className="file-list">
              <div className="file-list-head">改动文件 ({diff.changes.length})</div>
              {diff.changes.map((c) => (
                <div key={c.path} className="file-row">
                  <span className={`file-status ${STATUS_CLASS[c.status]}`}>
                    {STATUS_LABEL[c.status]}
                  </span>
                  <span className="file-path" title={c.path}>
                    {c.path}
                  </span>
                  <span className="file-nums">
                    {c.additions > 0 && <span className="add">+{c.additions}</span>}
                    {c.deletions > 0 && <span className="del">−{c.deletions}</span>}
                  </span>
                </div>
              ))}
            </div>
          )}

          {diff.commits.length > 0 && (
            <div className="commit-list">
              <div className="file-list-head">提交</div>
              {diff.commits.map((c) => (
                <div key={c.sha} className="commit-row">
                  <span className="commit-sha">{c.sha}</span>
                  <span className="commit-subject">{c.subject}</span>
                </div>
              ))}
            </div>
          )}

          {diff.unifiedDiff && (
            <div className="diff-content">
              <div className="file-list-head">完整 diff</div>
              <pre className="diff-pre">{renderDiff(diff.unifiedDiff)}</pre>
            </div>
          )}
        </>
      )}
    </div>
  );
}

/** 按行给 diff 上色。 */
function renderDiff(text: string) {
  return text.split('\n').map((line, i) => {
    let cls = 'dl';
    if (line.startsWith('+++') || line.startsWith('---')) cls = 'dl dl-meta';
    else if (line.startsWith('@@')) cls = 'dl dl-hunk';
    else if (line.startsWith('+')) cls = 'dl dl-add';
    else if (line.startsWith('-')) cls = 'dl dl-del';
    else if (line.startsWith('diff ') || line.startsWith('index ')) cls = 'dl dl-meta';

    return (
      <div key={i} className={cls}>
        {line || ' '}
      </div>
    );
  });
}
