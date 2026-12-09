import { contextBridge, ipcRenderer } from 'electron';
import { IPC, type PeekApi } from '../shared/ipc';

/** The only bridge the sandboxed Peek page gets: receive the Session list, read a thread, open the Claude app. */
const api: PeekApi = {
  onSessions: (listener) => {
    ipcRenderer.on(IPC.sessions, (_event, sessions) => listener(sessions));
  },
  thread: (id) => ipcRenderer.invoke(IPC.thread, id),
  escape: () => ipcRenderer.send(IPC.escape),
  openClaude: () => ipcRenderer.invoke(IPC.openClaude),
};

contextBridge.exposeInMainWorld('peek', api);
