// The PC island's own window: it may only report a tap on one of its buttons.
const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("ilhaPc", { toque: (acao) => ipcRenderer.send("ilha-pc:tap", String(acao)) });
