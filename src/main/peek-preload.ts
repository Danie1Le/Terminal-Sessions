import { contextBridge, ipcRenderer } from 'electron';
import { IPC, type PeekApi } from '../shared/ipc';
import { onTheme } from './theme-bridge';

/** The only bridge the sandboxed Peek page gets: receive the Session list, views and its Theme, read a thread, mark it read, open the Claude app or the hooks consent, send a reply, say whether a draft holds it open, start a new session in a folder main's dialog chose, and hear and answer Approvals (#63). */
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
  openHooks: () => ipcRenderer.send(IPC.openHooks),
  send: (reply) => ipcRenderer.invoke(IPC.send, reply),
  onReply: (listener) => {
    ipcRenderer.on(IPC.reply, (_event, update) => listener(update));
  },
  draft: (held) => ipcRenderer.send(IPC.draft, held),
  folder: () => ipcRenderer.invoke(IPC.folder),
  chooseFolder: () => ipcRenderer.invoke(IPC.chooseFolder),
  start: (session) => ipcRenderer.invoke(IPC.start, session),
  onApprovals: (listener) => {
    ipcRenderer.on(IPC.approvals, (_event, approvals) => listener(approvals));
  },
  answer: (choice) => ipcRenderer.invoke(IPC.answer, choice),
  onTheme,
};

contextBridge.exposeInMainWorld('peek', api);
