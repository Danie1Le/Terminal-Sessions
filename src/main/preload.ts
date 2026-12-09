import { contextBridge, ipcRenderer } from 'electron';
import { IPC, type IndicatorApi } from '../shared/ipc';

/** The only bridge the sandboxed Indicator page gets: receive views and its edge, report where the Indicator is and a click on the Done card. */
const api: IndicatorApi = {
  onView: (listener) => {
    ipcRenderer.on(IPC.view, (_event, view) => listener(view));
  },
  onEdge: (listener) => {
    ipcRenderer.on(IPC.edge, (_event, edge) => listener(edge));
  },
  setIndicatorRect: (rect) => ipcRenderer.send(IPC.indicatorRect, rect),
  cardClicked: () => ipcRenderer.send(IPC.cardClicked),
};

contextBridge.exposeInMainWorld('indicator', api);
