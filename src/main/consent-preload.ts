import { contextBridge, ipcRenderer } from 'electron';
import { IPC, type ConsentApi } from '../shared/ipc';

/** The only bridge the sandboxed consent page gets: what would be added, and the user's answer (#7). */
const api: ConsentApi = {
  hooksStatus: () => ipcRenderer.invoke(IPC.hooksStatus),
  answer: (yes) => ipcRenderer.invoke(IPC.answerHooks, yes),
};

contextBridge.exposeInMainWorld('consent', api);
