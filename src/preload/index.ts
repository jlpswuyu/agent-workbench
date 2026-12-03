import { contextBridge, ipcRenderer } from 'electron';
import type {
  AgentEvent,
  AgentKind,
  CreateTaskInput,
  ModelOption,
  Task,
  WorkbenchApi,
} from '../shared/types';

/**
 * preload 只用 contextBridge 暴露白名单方法，
 * 渲染进程拿不到 ipcRenderer 本体，防止任意 IPC 调用。
 */
const api: WorkbenchApi = {
  listProjects: () => ipcRenderer.invoke('projects:list'),
  addProject: (p: string) => ipcRenderer.invoke('projects:add', p),
  removeProject: (p: string) => ipcRenderer.invoke('projects:remove', p),
  pickDirectory: () => ipcRenderer.invoke('dialog:pickDirectory'),

  detectAgents: () => ipcRenderer.invoke('agents:detect'),
  refreshModels: (kind: AgentKind): Promise<ModelOption[]> =>
    ipcRenderer.invoke('agents:refreshModels', kind),

  listTasks: () => ipcRenderer.invoke('tasks:list'),
  createTask: (input: CreateTaskInput) => ipcRenderer.invoke('tasks:create', input),
  cancelTask: (id: string) => ipcRenderer.invoke('tasks:cancel', id),
  removeTask: (id: string) => ipcRenderer.invoke('tasks:remove', id),
  getEvents: (taskId: string) => ipcRenderer.invoke('tasks:events', taskId),
  getDiff: (taskId: string) => ipcRenderer.invoke('tasks:diff', taskId),
  mergeTask: (id: string) => ipcRenderer.invoke('tasks:merge', id),
  openPath: (p: string) => ipcRenderer.invoke('shell:openPath', p),

  onTaskUpdate: (cb: (task: Task) => void) => {
    const listener = (_e: unknown, task: Task) => cb(task);
    ipcRenderer.on('task:update', listener);
    const removed = (_e: unknown, id: string) => cb({ id } as Task);
    ipcRenderer.on('task:removed', removed);
    return () => {
      ipcRenderer.off('task:update', listener);
      ipcRenderer.off('task:removed', removed);
    };
  },

  onAgentEvent: (cb: (event: AgentEvent) => void) => {
    const listener = (_e: unknown, event: AgentEvent) => cb(event);
    ipcRenderer.on('agent:event', listener);
    return () => {
      ipcRenderer.off('agent:event', listener);
    };
  },
};

contextBridge.exposeInMainWorld('workbench', api);
