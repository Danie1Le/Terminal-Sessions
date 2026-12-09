import { contextBridge, ipcRenderer } from 'electron';
import { IPC, type PeekApi } from '../shared/ipc';
import { onTheme } from './theme-bridge';

/** The only bridge the sandboxed Peek page gets: receive the Session list, views and its Theme, read a thread, mark it read, open the Claude app. */
const api: PeekApi = {
  onSessions: (listener) => {
    ipcRenderer.on(IPC.sessions, (_event, sessions) => listener(sessions));
  },
  onView: (listener) => {
    ipcRenderer.on(IPC.view, (_event, view) => listener(view));
  },
  thread: (id) => ipcRenderer.invoke(IPC.thread, id),
  read: (id) => ipcRenderer.invoke(IPC.read, id),
  escape: () => ipcRenderer.send(IPC.escape),
  openClaude: () => ipcRenderer.invoke(IPC.openClaude),
  onTheme,
};

contextBridge.exposeInMainWorld('peek', api);
