import { contextBridge, ipcRenderer } from 'electron';
import { IPC, type ConsentApi } from '../shared/ipc';

/** The only bridge the sandboxed consent page gets: what would be added, and the user's answers (#7, #149). */
const api: ConsentApi = {
  questions: () => ipcRenderer.invoke(IPC.consentQuestions),
  onAsked: (listener) => void ipcRenderer.on(IPC.consentAsked, () => listener()),
  answer: (yes) => ipcRenderer.invoke(IPC.answerHooks, yes),
  answerCodex: (yes) => ipcRenderer.invoke(IPC.answerCodexHooks, yes),
};

contextBridge.exposeInMainWorld('consent', api);
