// The PC island's own window: it may only report a tap on one of its buttons, and whether the mouse is over it.
const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("ilhaPc", {
  toque: (acao) => ipcRenderer.send("ilha-pc:tap", String(acao)),
  dentro: (sim) => ipcRenderer.send("ilha-pc:dentro", sim === true),
});
