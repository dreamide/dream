const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("hostManager", (action, payload) =>
  ipcRenderer.invoke("host-manager", action, payload),
);
