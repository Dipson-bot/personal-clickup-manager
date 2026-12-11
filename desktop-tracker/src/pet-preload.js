// The desktop Ranky's bridge: it only gets the picture to show and can move its own window.
"use strict";
const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("ranky", {
  get: () => ipcRenderer.invoke("pet-get"),
  drag: (phase, x, y) => ipcRenderer.invoke("pet-drag", phase, x, y),
  menu: () => ipcRenderer.invoke("pet-menu"),
  on: (cb) => ipcRenderer.on("pet", (e, v) => cb(v)),
  chat: (open) => ipcRenderer.invoke("pet-chat", open === "toggle" ? "toggle" : !!open),
  onChat: (cb) => ipcRenderer.on("chat-show", (e, v) => cb(v)),
  ask: (q, past) => ipcRenderer.invoke("pet-ask", String(q), String(past || "")),
  run: () => ipcRenderer.invoke("pet-run"),
  open: (url) => ipcRenderer.invoke("pet-open", String(url)),
  onAnswer: (cb) => ipcRenderer.on("pet-answer", (e, v) => cb(v)),
  onTrick: (cb) => ipcRenderer.on("pet-trick", (e, v) => cb(String(v))),
});
