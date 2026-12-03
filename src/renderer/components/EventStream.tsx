import { useEffect, useRef } from 'react';
import type { AgentEvent, Task } from '../../shared/types';

interface Props {
  events: AgentEvent[];
}

/**
 * 实时日志流。
 *
 * 关键点：
 *  - 自动跟随到底部，但用户向上滚动后停止跟随（否则会被打断）
 *  - 事件很多时只渲染最后 800 条，避免 DOM 爆炸
 */
export function EventStream({ events }: Props) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const followRef = useRef(true);

  const visible = events.length > 800 ? events.slice(-800) : events;

  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !followRef.current) return;
    el.scrollTop = el.scrollHeight;
  }, [events.length]);

  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    // 距离底部 80px 以内视为"跟随"
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    followRef.current = nearBottom;
  };

  if (events.length === 0) {
    return <div className="stream-empty">等待 agent 输出…</div>;
  }

  return (
    <div className="stream" ref={scrollRef} onScroll={onScroll}>
      {visible.map((ev) => (
        <EventLine key={ev.id} ev={ev} />
      ))}
    </div>
  );
}

function EventLine({ ev }: { ev: AgentEvent }) {
  switch (ev.type) {
    case 'start':
      return (
        <div className="ev ev-start">
          <span className="ev-prefix">▶</span>
          <span className="ev-text">{ev.text}</span>
        </div>
      );
    case 'text':
      return (
        <div className="ev ev-text">
          <span className="ev-text">{ev.text}</span>
        </div>
      );
    case 'thinking':
      return (
        <div className="ev ev-thinking">
          <span className="ev-badge">思考</span>
          <span className="ev-text">{ev.text}</span>
        </div>
      );
    case 'tool':
      return (
        <div className="ev ev-tool">
          <span className="ev-badge tool">{ev.tool}</span>
          {ev.detail && <span className="ev-detail">{ev.detail}</span>}
        </div>
      );
    case 'tool_result':
      return (
        <div className="ev ev-toolresult">
          <span className="ev-badge result">结果</span>
          <pre className="ev-pre">{ev.text}</pre>
        </div>
      );
    case 'usage':
      return (
        <div className="ev ev-usage">
          <span className="ev-badge usage">用量</span>
          <span className="ev-detail">
            输入 {ev.usage?.inputTokens ?? 0} · 输出 {ev.usage?.outputTokens ?? 0}
            {ev.usage?.costUsd != null && ` · $${ev.usage.costUsd.toFixed(4)}`}
          </span>
        </div>
      );
    case 'error':
      return (
        <div className="ev ev-error">
          <span className="ev-prefix">✕</span>
          <span className="ev-text">{ev.text}</span>
        </div>
      );
    case 'end':
      return (
        <div className="ev ev-end">
          <span className="ev-prefix">■</span>
          <span className="ev-text">{ev.text}</span>
        </div>
      );
    default:
      return null;
  }
}

export function taskElapsed(task: Task): number {
  if (task.finishedAt) return task.finishedAt - (task.startedAt ?? task.createdAt);
  return Date.now() - (task.startedAt ?? task.createdAt);
}
