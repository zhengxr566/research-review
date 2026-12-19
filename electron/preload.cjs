// Bridge between the page and the desktop shell (no Node access is exposed to the page)
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desktop', {
  setLang: (lang) => ipcRenderer.send('set-lang', String(lang)),
  lib: {
    info: () => ipcRenderer.invoke('lib:info'),
    usage: () => ipcRenderer.invoke('lib:usage'),
    loadAll: () => ipcRenderer.invoke('lib:loadAll'),
    apply: (ops) => ipcRenderer.invoke('lib:apply', ops),
    readPdf: (id) => ipcRenderer.invoke('lib:readPdf', String(id)),
    writePdf: (id, bytes) => ipcRenderer.invoke('lib:writePdf', String(id), bytes),
    deletePdf: (id) => ipcRenderer.invoke('lib:deletePdf', String(id)),
    showPdf: (id) => ipcRenderer.invoke('lib:showPdf', String(id)),
    openDir: () => ipcRenderer.invoke('lib:openDir'),
    changeDir: () => ipcRenderer.invoke('lib:changeDir'),
    onFlush: (cb) => ipcRenderer.on('lib:flush', () => cb()),
    flushed: () => ipcRenderer.send('lib:flushed'),
  },
});
