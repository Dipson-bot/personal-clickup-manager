// Gives the full tracker's own pages (chat.html, index.html) the calls they know, over the web view's messages.
// The ClickUp sign-in is never sent here.
"use strict";
(() => {
  if (window.top !== window || location.hostname !== "tracker.localhost") return;
  const port = window.chrome.webview, open = new Map(), on = {}, isChat = location.pathname === "/chat.html";
  let n = 0;
  const post = (ch, ...args) => port.postMessage({ id: 0, ch, args });
  const call = (ch, ...args) => new Promise((ok) => { open.set(++n, ok); port.postMessage({ id: n, ch, args }); });
  const when = (ch, cb) => (on[ch] = on[ch] || []).push(cb);
  const none = async () => null;
  port.addEventListener("message", (e) => {
    const m = e.data || {};
    if (m.id) { const f = open.get(m.id); open.delete(m.id); if (f) f(m.v); } else for (const f of on[m.ch] || []) f(m.v);
    if (isChat && m.ch && m.ch !== "keep") setTimeout(keep, 0);
  });
  const css = (t) => { const s = document.createElement("style"); s.textContent = t; document.head.appendChild(s); };
  const fmt = (d, set, n) => globalThis.PcmDescFmt.apply(String(d || ""), set, n);

  // The chat's lines and what is being typed outlive its page (which is closed a minute after the window is).
  const keep = () => { try { post("keep", { lines: chat.slice(-40), typed: document.getElementById("chi").value }); } catch (e) {} };

  if (isChat) {
    // Edge's own speech service isn't used: Chrome hears the question, else the system's dictation is offered
    try { Object.defineProperty(window, "SpeechRecognition", { value: undefined }); Object.defineProperty(window, "webkitSpeechRecognition", { value: undefined }); } catch (e) {}
    when("keep", (k) => { if (!k || chat.length) return; chat.push(...(k.lines || [])); document.getElementById("chi").value = k.typed || ""; });
    window.ranky = {
      get: () => call("pet"), on: (cb) => when("pet", cb), chat: (o) => call("chat", o === "toggle" ? "toggle" : !!o), onChat: (cb) => when("show", cb),
      ask: (q, past, files) => call("ask", String(q), String(past || ""), files || []), onAnswer: (cb) => when("answer", cb), run: () => call("run"), cards: () => call("cards"),
      open: (u) => call("open", String(u)), onNotice: (cb) => when("notice", cb), listen: () => call("listen"), onHeard: (cb) => when("heard", cb),
      setVoice: (v) => call("voice", !!v), picking: () => call("picking"), tab: (t) => call("tab", String(t)), do: (a) => call("do", a), trkMenu: () => call("menu"),
    };
    document.addEventListener("DOMContentLoaded", () => {
      css("#chat{inset:0;border-radius:8px;box-shadow:none;opacity:1}body.on #chat,body.off #chat{animation:none}"); // the system draws the shadow and rounds the window
      document.getElementById("chi").addEventListener("input", keep);
      post("ready");
    });
    return;
  }

  let told = false;
  // Closed with something half written in it: the page stays, so it is still there next time.
  const has = (id) => { const e = document.getElementById(id); return !!e && !!(e.value ? e.value.trim() : e.children.length); };
  const half = () => post("keep", ["cmt", "files", "nName"].some(has));
  when("hidden", () => { half(); setTimeout(half, 500); }); // again: a form just sent or cancelled is gone by then
  window.tracker = {
    state: async () => { const v = await call("state"); if (!told) { told = true; setTimeout(() => post("ready"), 0); } return v; }, // events only once it knows the task
    settings: () => call("settings"), expand: (o) => call("expand", !!o), open: (u) => call("open", String(u)), comments: () => call("comments"),
    seen: (id) => call("seen", String(id)), menu: () => call("menu"), ranky: () => call("ranky"), rankyState: () => call("rankyState"), rankyTab: (t) => call("tab", String(t)),
    setup: (t) => call("setup", String(t || "")), hover: none, peek: none, drag: none,
    action: (a) => {
      if (a && a.type === "create" && a.fields && a.fields.description) a = { ...a, fields: { ...a.fields, description: fmt(a.fields.description, {}, 2) } };
      return call("action", a);
    },
    clientDesc: async (d) => { const r = await call("describe", String(d || "")); return r && r.ok ? { ...r, text: fmt(d, { "Client Description": r.cd }, 1) } : r; },
    on: when,
  };
  document.addEventListener("DOMContentLoaded", () => css("#card{border-radius:8px}"));
})();
