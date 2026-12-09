import { contextBridge, ipcRenderer } from 'electron';
import { IPC, type SettingsApi } from '../shared/ipc';
import { onTheme } from './theme-bridge';

/** The only bridge the sandboxed Settings page gets: the hotkey (#5), the Claude Code hooks (#7) and the Theme (#59). */
const api: SettingsApi = {
  hotkeyStatus: () => ipcRenderer.invoke(IPC.hotkeyStatus),
  chooseHotkey: (accelerator) => ipcRenderer.invoke(IPC.chooseHotkey, accelerator),
  setRecording: (recording) => ipcRenderer.invoke(IPC.recordingHotkey, recording),
  hooksStatus: () => ipcRenderer.invoke(IPC.hooksStatus),
  setHooks: (on) => ipcRenderer.invoke(IPC.setHooks, on),
  onTheme,
  chooseTheme: (theme) => ipcRenderer.invoke(IPC.chooseTheme, theme),
};

contextBridge.exposeInMainWorld('settings', api);
