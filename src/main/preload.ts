import { contextBridge, ipcRenderer } from 'electron';
import { IPC, type IndicatorApi } from '../shared/ipc';

/** The only bridge the sandboxed Indicator page gets: receive views, report the pointer. */
const api: IndicatorApi = {
  onView: (listener) => {
    ipcRenderer.on(IPC.view, (_event, view) => listener(view));
  },
  setPointerInHotZone: (inside) => ipcRenderer.send(IPC.pointerInHotZone, inside),
};

contextBridge.exposeInMainWorld('indicator', api);
