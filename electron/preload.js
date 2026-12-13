const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("electronAPI", {
  openPointsFile: () => ipcRenderer.invoke("dialog:openFile"),
  copyToClipboard: (text) => ipcRenderer.invoke("clipboard:writeText", text),
});
