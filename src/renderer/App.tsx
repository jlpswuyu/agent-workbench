import { useEffect, useMemo, useState } from 'react';
import type { Task } from '../shared/types';
import { useWorkbench } from './hooks/useWorkbench';
import { Sidebar } from './components/Sidebar';
import { TaskList } from './components/TaskList';
import { TaskDetail } from './components/TaskDetail';
import { NewTaskDialog } from './components/NewTaskDialog';
import { EmptyState } from './components/EmptyState';

export function App() {
  const wb = useWorkbench();
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [showNewTask, setShowNewTask] = useState(false);

  const tasks = wb.tasks;

  // 默认选中第一个任务
  useEffect(() => {
    if (!selectedTaskId && tasks.length > 0) {
      setSelectedTaskId(tasks[0].id);
    }
    if (selectedTaskId && !tasks.some((t) => t.id === selectedTaskId)) {
      setSelectedTaskId(tasks[0]?.id ?? null);
    }
  }, [tasks, selectedTaskId]);

  const selectedTask = useMemo(
    () => tasks.find((t) => t.id === selectedTaskId) ?? null,
    [tasks, selectedTaskId]
  );

  const runningCount = tasks.filter(
    (t) => t.status === 'running' || t.status === 'preparing'
  ).length;

  return (
    <div className="app">
      <header className="app-header">
        <div className="brand">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <rect x="2.5" y="2.5" width="8" height="8" rx="2.5" fill="currentColor" />
            <rect x="13.5" y="2.5" width="8" height="8" rx="2.5" fill="currentColor" opacity=".55" />
            <rect x="2.5" y="13.5" width="8" height="8" rx="2.5" fill="currentColor" opacity=".55" />
            <rect x="13.5" y="13.5" width="8" height="8" rx="2.5" fill="currentColor" opacity=".3" />
          </svg>
          <span>Agent Workbench</span>
        </div>

        <div className="header-stats">
          {runningCount > 0 && (
            <span className="stat stat-live">
              <span className="dot dot-pulse" />
              {runningCount} 个任务运行中
            </span>
          )}
          <span className="stat">
            {wb.projects.length} 个项目 · {tasks.length} 个任务
          </span>
        </div>

        <button
          className="btn btn-primary"
          onClick={() => setShowNewTask(true)}
          disabled={wb.projects.length === 0}
          title={wb.projects.length === 0 ? '请先添加一个项目' : '新建任务'}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path d="M12 5v14M5 12h14" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
          </svg>
          新建任务
        </button>
      </header>

      <div className="app-body">
        <Sidebar
          projects={wb.projects}
          agents={wb.agents}
          onAddProject={wb.pickAndAddProject}
          onReload={wb.reload}
          error={wb.error}
        />

        <main className="main-area">
          {wb.loading ? (
            <div className="loading">正在检测 agent 与项目…</div>
          ) : tasks.length === 0 ? (
            <EmptyState
              hasProjects={wb.projects.length > 0}
              onAddProject={wb.pickAndAddProject}
              onNewTask={() => setShowNewTask(true)}
            />
          ) : (
            <div className="split">
              <TaskList
                tasks={tasks}
                selectedId={selectedTaskId}
                onSelect={setSelectedTaskId}
                eventsByTask={wb.eventsByTask}
              />
              <TaskDetail
                task={selectedTask}
                events={selectedTask ? wb.eventsByTask[selectedTask.id] ?? [] : []}
                onCancel={wb.cancelTask}
                onRemove={async (id) => {
                  await wb.removeTask(id);
                }}
                onLoadEvents={wb.loadEvents}
              />
            </div>
          )}
        </main>
      </div>

      {showNewTask && (
        <NewTaskDialog
          projects={wb.projects}
          agents={wb.agents}
          onClose={() => setShowNewTask(false)}
          onCreate={async (input) => {
            const t = await wb.createTask(input);
            setSelectedTaskId(t.id);
            setShowNewTask(false);
          }}
        />
      )}
    </div>
  );
}
