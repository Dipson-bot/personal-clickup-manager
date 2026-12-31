// The desktop Ranky's bridge: it only gets the picture to show and can move its own window.
"use strict";
const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("ranky", {
  get: () => ipcRenderer.invoke("pet-get"),
  turn: (key) => ipcRenderer.invoke("pet-turn", String(key)), // one Take turns picture
  drag: (phase, x, y) => ipcRenderer.invoke("pet-drag", phase, x, y),
  menu: () => ipcRenderer.invoke("pet-menu"),
  on: (cb) => ipcRenderer.on("pet", (e, v) => cb(v)),
  chat: (open) => ipcRenderer.invoke("pet-chat", open === "toggle" ? "toggle" : !!open),
  onChat: (cb) => ipcRenderer.on("chat-show", (e, v) => cb(v)),
  chatPainted: (open) => ipcRenderer.send("chat-painted", !!open),
  ask: (q, past, files) => ipcRenderer.invoke("pet-ask", String(q), String(past || ""), Array.isArray(files) ? files : []),
  run: () => ipcRenderer.invoke("pet-run"),
  cards: () => ipcRenderer.invoke("pet-cards"), // My cards, worked out by the extension
  open: (url) => ipcRenderer.invoke("pet-open", String(url)),
  notice: (n) => ipcRenderer.invoke("pet-notice", { text: String((n && n.text) || ""), url: String((n && n.url) || "") }), // the bubble's notice, whole, in the chat
  onNotice: (cb) => ipcRenderer.on("pet-notice", (e, v) => cb(v)),
  onAnswer: (cb) => ipcRenderer.on("pet-answer", (e, v) => cb(v)),
  listen: () => ipcRenderer.invoke("pet-listen"),
  onHeard: (cb) => ipcRenderer.on("pet-heard", (e, v) => cb(v)),
  setVoice: (on) => ipcRenderer.invoke("pet-opt", "voice", !!on),
  onGenie: (cb) => ipcRenderer.on("pet-genie", (e, v) => cb(!!v)),
  onTrick: (cb) => ipcRenderer.on("pet-trick", (e, v) => cb(String(v))),
  picking: () => ipcRenderer.invoke("pet-picking"),
  tab: (t) => ipcRenderer.invoke("ranky-tab", String(t)), // Chat / Task / New task
  onTab: (cb) => ipcRenderer.on("pet-tab", (e, v) => cb(String(v || ""))),
  onVoice: (cb) => ipcRenderer.on("pet-voice", (e, v) => cb(v || {})), // "Hi Ranky": listening / thinking / talking
  voiceDone: () => ipcRenderer.send("pet-voice-done"),
  head: (y) => ipcRenderer.send("pet-head", Number(y) || 0),
  voiceBox: (on) => ipcRenderer.send("pet-voice-box", typeof on === "number" ? Math.max(0, Math.min(400, on)) : !!on),
  seen: () => ipcRenderer.invoke("pet-seen"), // the notice was seen: Ranky may go back to its place
  rem: (id, btn) => ipcRenderer.invoke("pet-rem", String(id), btn === 1 ? 1 : 0), // Snooze / Done on a reminder Ranky brought
  do: (a) => ipcRenderer.invoke("pet-do", a && typeof a === "object" ? a : {}), // the tracker card in the chat
  trkMenu: () => ipcRenderer.invoke("pet-trkmenu"),
  act: (type) => ipcRenderer.invoke("pet-act", String(type)), // Stop / Done from the timer under Ranky
  onAway: (cb) => ipcRenderer.on("away", (e, v) => cb(!!v)), // nobody at the computer: hardly any drawing (fps.js)
  onRankyOnly: (cb) => ipcRenderer.on("pet-ronly", (e, v) => cb(!!v)),
  solid: (on) => ipcRenderer.send("pet-solid", !!on), // catch clicks (over Ranky) or let them through (empty parts)
});
