import { contextBridge, ipcRenderer } from 'electron';
import { IPC, type SettingsApi } from '../shared/ipc';

/** The only bridge the sandboxed Settings page gets: read the hotkey, and try a new one (#5). */
const api: SettingsApi = {
  hotkeyStatus: () => ipcRenderer.invoke(IPC.hotkeyStatus),
  chooseHotkey: (accelerator) => ipcRenderer.invoke(IPC.chooseHotkey, accelerator),
  setRecording: (recording) => ipcRenderer.invoke(IPC.recordingHotkey, recording),
};

contextBridge.exposeInMainWorld('settings', api);
