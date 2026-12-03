import { useEffect, useState } from 'react';
import type { AgentEvent, Task } from '../../shared/types';
import { EventStream } from './EventStream';
import { DiffView } from './DiffView';
import { formatTokens } from '../format';

interface Props {
  task: Task | null;
  events: AgentEvent[];
  onCancel: (id: string) => Promise<void>;
  onRemove: (id: string) => Promise<void>;
  onLoadEvents: (id: string) => Promise<AgentEvent[]>;
}

type Tab = 'stream' | 'diff';

export function TaskDetail({ task, events, onCancel, onRemove, onLoadEvents }: Props) {
  const [tab, setTab] = useState<Tab>('stream');

  useEffect(() => {
    if (task) void onLoadEvents(task.id);
  }, [task?.id, onLoadEvents]);

  if (!task) {
    return <div className="detail-empty">从左侧选择一个任务查看详情</div>;
  }

  const isActive = task.status === 'running' || task.status === 'preparing';
  const totalTokens = task.usage.inputTokens + task.usage.outputTokens;

  return (
    <section className="task-detail">
      <header className="detail-head">
        <div className="detail-title-row">
          <h2 className="detail-title">{task.title}</h2>
          <div className="detail-actions">
            {isActive ? (
              <button className="btn btn-sm btn-danger" onClick={() => void onCancel(task.id)}>
                停止
              </button>
            ) : (
              <button
                className="btn btn-sm btn-ghost"
                onClick={() => {
                  if (confirm('删除这个任务？worktree 和分支会被清理。')) void onRemove(task.id);
                }}
              >
                删除
              </button>
            )}
            {task.worktreePath && (
              <button
                className="btn btn-sm btn-ghost"
                onClick={() => void window.workbench.openPath(task.worktreePath!)}
                title={task.worktreePath}
              >
                打开目录
              </button>
            )}
          </div>
        </div>

        <div className="detail-meta-row">
          <span className="meta-chip">
            <span className="meta-k">agent</span>
            {task.agent}
          </span>
          <span className="meta-chip" title={task.model}>
            <span className="meta-k">模型</span>
            {task.model}
          </span>
          {task.branch && (
            <span className="meta-chip" title={task.worktreePath}>
              <span className="meta-k">分支</span>
              {task.branch}
            </span>
          )}
          {totalTokens > 0 && (
            <span className="meta-chip">
              <span className="meta-k">token</span>
              {formatTokens(task.usage.inputTokens)} 入 · {formatTokens(task.usage.outputTokens)} 出
            </span>
          )}
          {task.usage.costUsd > 0 && (
            <span className="meta-chip">
              <span className="meta-k">花费</span>${task.usage.costUsd.toFixed(4)}
            </span>
          )}
        </div>

        <div className="prompt-box">
          <span className="prompt-label">PROMPT</span>
          <p className="prompt-text">{task.prompt}</p>
        </div>
      </header>

      <div className="tabs">
        <button className={`tab ${tab === 'stream' ? 'active' : ''}`} onClick={() => setTab('stream')}>
          实时输出
          <span className="tab-count">{events.length}</span>
        </button>
        <button className={`tab ${tab === 'diff' ? 'active' : ''}`} onClick={() => setTab('diff')}>
          改动审阅
          {task.changes && task.changes.length > 0 && (
            <span className="tab-count">{task.changes.length}</span>
          )}
        </button>
      </div>

      <div className="tab-body">
        {tab === 'stream' ? <EventStream events={events} /> : <DiffView task={task} />}
      </div>
    </section>
  );
}
