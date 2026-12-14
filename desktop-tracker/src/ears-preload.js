// Ranky's ears (hidden window): gets the offline speech model and reports what it hears to the Tracker.
"use strict";
const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("ears", {
  model: () => ipcRenderer.invoke("ears-model"),
  whisper: () => ipcRenderer.invoke("ears-whisper"),
  say: (type, text) => ipcRenderer.send("ears-say", String(type), String(text || "").slice(0, 500)),
  on: (cb) => ipcRenderer.on("ears-cmd", (e, c) => cb(c || {})),
});
