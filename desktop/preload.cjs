/** The sandboxed renderer can start/stop this app's relay, and nothing else in the main process. */
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('flightSimHosting', Object.freeze({
  host: () => ipcRenderer.invoke('flight:host'),
  stop: () => ipcRenderer.invoke('flight:stop-hosting'),
}));
