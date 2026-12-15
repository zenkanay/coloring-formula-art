const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("electronAPI", {
  openImageFile: () => ipcRenderer.invoke("dialog:openImageFile"),
  copyToClipboard: (text) => ipcRenderer.invoke("clipboard:writeText", text),
});
