const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('fakeChat', { sent: (message) => ipcRenderer.send('sent', message) });
