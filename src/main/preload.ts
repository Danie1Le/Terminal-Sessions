import { contextBridge, ipcRenderer } from 'electron';
import { IPC, type IndicatorApi } from '../shared/ipc';

/** The only bridge the sandboxed Indicator page gets: receive views, report where the Indicator is. */
const api: IndicatorApi = {
  onView: (listener) => {
    ipcRenderer.on(IPC.view, (_event, view) => listener(view));
  },
  setIndicatorRect: (rect) => ipcRenderer.send(IPC.indicatorRect, rect),
};

contextBridge.exposeInMainWorld('indicator', api);
