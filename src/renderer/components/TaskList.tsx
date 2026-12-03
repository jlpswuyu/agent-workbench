import type { AgentEvent, Task, TaskStatus } from '../../shared/types';
import { formatDuration, formatTokens } from '../format';

interface Props {
  tasks: Task[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  eventsByTask: Record<string, AgentEvent[]>;
}

const STATUS_LABEL: Record<TaskStatus, string> = {
  queued: '排队中',
  preparing: '准备中',
  running: '运行中',
  awaiting: '待审批',
  done: '完成',
  failed: '失败',
  cancelled: '已取消',
  interrupted: '已中断',
  merged: '已合并',
};

const STATUS_CLASS: Record<TaskStatus, string> = {
  queued: 'st-idle',
  preparing: 'st-busy',
  running: 'st-busy',
  awaiting: 'st-warn',
  done: 'st-ok',
  failed: 'st-err',
  cancelled: 'st-idle',
  interrupted: 'st-warn',
  merged: 'st-ok',
};

export function TaskList({ tasks, selectedId, onSelect, eventsByTask }: Props) {
  return (
    <div className="task-list">
      <div className="list-head">
        <span>任务</span>
        <span className="list-count">{tasks.length}</span>
      </div>
      <ul>
        {tasks.map((t) => {
          const evs = eventsByTask[t.id] ?? [];
          // 取最后一条文本事件作为进度摘要
          const lastText = [...evs].reverse().find((e) => e.type === 'text' && e.text)?.text ?? '';
          const isActive = t.status === 'running' || t.status === 'preparing';

          return (
            <li
              key={t.id}
              className={`task-card ${selectedId === t.id ? 'selected' : ''}`}
              onClick={() => onSelect(t.id)}
            >
              <div className="task-card-top">
                <span className={`status-pill ${STATUS_CLASS[t.status]}`}>
                  {isActive && <span className="dot dot-pulse" />}
                  {STATUS_LABEL[t.status]}
                </span>
                <span className="task-time">
                  {t.finishedAt
                    ? formatDuration(t.usage.durationMs)
                    : isActive
                      ? formatDuration(Date.now() - (t.startedAt ?? t.createdAt))
                      : ''}
                </span>
              </div>

              <div className="task-title" title={t.title}>
                {t.title}
              </div>

              <div className="task-card-meta">
                <span className="tag">{t.agent}</span>
                <span className="tag tag-model" title={t.model}>
                  {t.model.split('/').pop()}
                </span>
              </div>

              {isActive && lastText && (
                <div className="task-progress" title={lastText}>
                  {lastText}
                </div>
              )}

              {t.usage.inputTokens + t.usage.outputTokens > 0 && (
                <div className="task-usage">
                  {formatTokens(t.usage.inputTokens + t.usage.outputTokens)} tokens
                  {t.usage.costUsd > 0 && <span> · ${t.usage.costUsd.toFixed(4)}</span>}
                </div>
              )}

              {t.changes && t.changes.length > 0 && (
                <div className="task-changes">
                  <span className="add">+{t.changes.reduce((s, c) => s + c.additions, 0)}</span>
                  <span className="del">−{t.changes.reduce((s, c) => s + c.deletions, 0)}</span>
                  <span className="files">{t.changes.length} 个文件</span>
                </div>
              )}

              {t.error && (
                <div
                  className={t.status === 'interrupted' ? 'task-note' : 'task-error'}
                  title={t.error}
                >
                  {t.error}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
