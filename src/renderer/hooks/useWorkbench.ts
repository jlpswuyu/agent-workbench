import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  AgentEvent,
  AgentInfo,
  CreateTaskInput,
  Project,
  Task,
} from '../../shared/types';

/**
 * 工作台的核心状态。
 *
 * 数据流是单向的：
 *   main 进程推送 task:update / agent:event
 *     -> 这里维护 tasks 与 eventsByTask
 *       -> UI 纯函数渲染
 *
 * 事件用 ref 兜底：高频事件直接 setState 会触发过多重渲染，
 * 所以按任务攒一帧再提交。
 */
export function useWorkbench() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [agents, setAgents] = useState<AgentInfo[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [eventsByTask, setEventsByTask] = useState<Record<string, AgentEvent[]>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // 事件缓冲：任务 id -> 待提交事件
  const pending = useRef<Record<string, AgentEvent[]>>({});
  const flushTimer = useRef<number | null>(null);

  const flush = useCallback(() => {
    flushTimer.current = null;
    const batch = pending.current;
    pending.current = {};
    if (Object.keys(batch).length === 0) return;

    setEventsByTask((prev) => {
      const next = { ...prev };
      for (const [taskId, evs] of Object.entries(batch)) {
        const cur = next[taskId] ?? [];
        next[taskId] = cur.concat(evs).slice(-3000);
      }
      return next;
    });
  }, []);

  const scheduleFlush = useCallback(() => {
    if (flushTimer.current != null) return;
    flushTimer.current = window.setTimeout(flush, 60);
  }, [flush]);

  // ---- 初始加载 ----
  const reload = useCallback(async () => {
    try {
      const [p, a, t] = await Promise.all([
        window.workbench.listProjects(),
        window.workbench.detectAgents(),
        window.workbench.listTasks(),
      ]);
      setProjects(p);
      setAgents(a);
      setTasks(t);
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  // ---- 订阅主进程事件 ----
  useEffect(() => {
    const offTask = window.workbench.onTaskUpdate((task) => {
      // 删除事件 payload 只有 id
      if (Object.keys(task).length <= 1 && task.id) {
        setTasks((prev) => prev.filter((t) => t.id !== task.id));
        return;
      }
      setTasks((prev) => {
        const idx = prev.findIndex((t) => t.id === task.id);
        if (idx === -1) return [task, ...prev];
        const next = prev.slice();
        next[idx] = { ...next[idx], ...task };
        return next;
      });
    });

    const offEvent = window.workbench.onAgentEvent((ev) => {
      (pending.current[ev.taskId] ??= []).push(ev);
      scheduleFlush();
    });

    return () => {
      offTask();
      offEvent();
      if (flushTimer.current != null) window.clearTimeout(flushTimer.current);
    };
  }, [scheduleFlush]);

  // ---- 操作 ----
  const addProject = useCallback(async (path: string) => {
    const p = await window.workbench.addProject(path);
    setProjects((prev) => (prev.some((x) => x.path === p.path) ? prev : [...prev, p]));
    return p;
  }, []);

  const pickAndAddProject = useCallback(async () => {
    const dir = await window.workbench.pickDirectory();
    if (!dir) return null;
    return addProject(dir);
  }, [addProject]);

  const createTask = useCallback(async (input: CreateTaskInput) => {
    const task = await window.workbench.createTask(input);
    setTasks((prev) => [task, ...prev.filter((t) => t.id !== task.id)]);
    setEventsByTask((prev) => ({ ...prev, [task.id]: [] }));
    return task;
  }, []);

  const cancelTask = useCallback(async (id: string) => {
    await window.workbench.cancelTask(id);
  }, []);

  const removeTask = useCallback(async (id: string) => {
    await window.workbench.removeTask(id);
    setTasks((prev) => prev.filter((t) => t.id !== id));
    setEventsByTask((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
  }, []);

  const loadEvents = useCallback(async (taskId: string) => {
    const evs = await window.workbench.getEvents(taskId);
    setEventsByTask((prev) => ({ ...prev, [taskId]: evs }));
    return evs;
  }, []);

  return {
    projects,
    agents,
    tasks,
    eventsByTask,
    loading,
    error,
    reload,
    addProject,
    pickAndAddProject,
    createTask,
    cancelTask,
    removeTask,
    loadEvents,
  };
}

export type WorkbenchState = ReturnType<typeof useWorkbench>;
