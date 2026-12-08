import { contextBridge, ipcRenderer } from 'electron';
import { IPC, type SettingsApi } from '../shared/ipc';

/** The only bridge the sandboxed Settings page gets: the hotkey (#5) and the Claude Code hooks (#7). */
const api: SettingsApi = {
  hotkeyStatus: () => ipcRenderer.invoke(IPC.hotkeyStatus),
  chooseHotkey: (accelerator) => ipcRenderer.invoke(IPC.chooseHotkey, accelerator),
  setRecording: (recording) => ipcRenderer.invoke(IPC.recordingHotkey, recording),
  hooksStatus: () => ipcRenderer.invoke(IPC.hooksStatus),
  setHooks: (on) => ipcRenderer.invoke(IPC.setHooks, on),
};

contextBridge.exposeInMainWorld('settings', api);
