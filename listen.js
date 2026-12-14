// The desktop Ranky's microphone: the ClickUp Tracker app has no speech service, so the extension opens this
// small window, Chrome turns the speech into text, and the text goes back to Ranky's chat on the desktop.
"use strict";
(() => {
  const id = new URLSearchParams(location.search).get("id") || "";
  const $ = (x) => document.getElementById(x);
  let sent = false;
  const finish = (text, error) => {
    if (sent) return; sent = true;
    chrome.runtime.sendMessage({ type: "RANKY_HEARD", id, text: String(text || "").trim().slice(0, 400), error: error || "" }, () => { void chrome.runtime.lastError; setTimeout(() => window.close(), error ? 2600 : 150); });
  };
  const fail = (msg, code) => { document.body.classList.add("off"); $("title").textContent = msg; $("hint").textContent = "This window closes by itself."; finish("", code); };
  $("cancel").onclick = () => finish("", "aborted");
  window.addEventListener("beforeunload", () => finish("", "aborted"));
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) return fail("Voice input isn't available in this browser.", "unsupported");
  const rec = new SR();
  rec.lang = navigator.language || "en-US"; rec.interimResults = true; rec.maxAlternatives = 1; // Ranky's language replaces it below
  let text = "", err = "";
  rec.onresult = (e) => { text = Array.from(e.results).map((r) => r[0].transcript).join(""); $("said").textContent = text; };
  rec.onerror = (e) => { err = e.error || "error"; };
  rec.onend = () => {
    if (text.trim()) return finish(text);
    if (err === "not-allowed" || err === "service-not-allowed") return fail("The microphone is blocked. Allow it for this extension, then press the mic again.", err);
    if (err === "network") return fail("Chrome's speech service couldn't be reached.", err);
    if (err === "aborted") return finish("", "aborted");
    fail("I didn't hear anything. Press the mic and speak.", err || "no-speech");
  };
  chrome.storage.local.get("settings").then((g) => { const l = g && g.settings && g.settings.rankyLang; if (l) rec.lang = l; }).catch(() => {}).finally(() => {
    try { rec.start(); } catch (e) { fail("Voice input couldn't start.", "error"); }
  });
})();
