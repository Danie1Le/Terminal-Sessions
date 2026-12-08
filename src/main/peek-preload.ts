import { contextBridge, ipcRenderer } from 'electron';
import { IPC, type PeekApi } from '../shared/ipc';

/** The only bridge the sandboxed Peek page gets: receive the Session list. */
const api: PeekApi = {
  onSessions: (listener) => {
    ipcRenderer.on(IPC.sessions, (_event, sessions) => listener(sessions));
  },
};

contextBridge.exposeInMainWorld('peek', api);
