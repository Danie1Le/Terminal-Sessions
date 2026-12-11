import { contextBridge, ipcRenderer } from 'electron';
import { IPC, type SettingsApi } from '../shared/ipc';
import { onTheme } from './theme-bridge';

/** The only bridge the sandboxed Settings page gets: the hotkey (#5), the Claude Code (#7) and Codex (#149) hooks, and the Theme (#59). */
const api: SettingsApi = {
  hotkeyStatus: () => ipcRenderer.invoke(IPC.hotkeyStatus),
  chooseHotkey: (accelerator) => ipcRenderer.invoke(IPC.chooseHotkey, accelerator),
  setRecording: (recording) => ipcRenderer.invoke(IPC.recordingHotkey, recording),
  hooksStatus: () => ipcRenderer.invoke(IPC.hooksStatus),
  setHooks: (on) => ipcRenderer.invoke(IPC.setHooks, on),
  codexHooksStatus: () => ipcRenderer.invoke(IPC.codexHooksStatus),
  setCodexHooks: (on) => ipcRenderer.invoke(IPC.setCodexHooks, on),
  onTheme,
  chooseTheme: (theme) => ipcRenderer.invoke(IPC.chooseTheme, theme),
};

contextBridge.exposeInMainWorld('settings', api);
