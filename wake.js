// "Hi Ranky", hands-free (General › Ranky › Hi Ranky). Runs in the extension's hidden page (offscreen.html).
// Waiting for "Hi Ranky" is done by Chrome's speech recognition ON THIS COMPUTER only (processLocally): if this
// Chrome can't do that, Hi Ranky stays off rather than stream the microphone to Google. After the wake words,
// the question is heard in Ranky's language (General › Ranky › Ranky's language, e.g. Nepali); a language Chrome can't
// hear on this computer goes to Chrome's online speech service for that one question only.
// The answer is spoken (and shown in the desktop Ranky's bubble); Ranky then listens a few seconds for a
// follow-up without the wake words. "Bye Ranky" (or silence) goes back to waiting.
(() => {
  "use strict";
  const SR = self.SpeechRecognition || self.webkitSpeechRecognition;
  // what Chrome may hear for "Hi / Hey / Hello Ranky" (and the Nepali "नमस्ते रैंकी")
  const WAKE = /\b(hi|hey|hai|hay|hello|ok|okay|high)[\s,.!]*(ranky|rankie|ranki|rinky|ranke|rankey|wrinkly|frankie|franky|cranky|rocky|rankin)\b|नमस्ते\s*र\S*क[ीि]/i;
  const BYE = /^\s*(bye|goodbye|good bye|stop|that'?s all|nothing|no thanks?|thank you|thanks|ok bye|okay bye)([\s,]+ranky)?[\s.!]*$|^\s*(बाइ|धन्यवाद)[\s।]*$/i;
  const st = { on: false, rec: null, mode: "off", past: [], busy: false, follow: 0, retry: 0 };
  const say = (s, msg) => chrome.storage.local.set({ rankyWakeState: { s, msg: msg || "", at: Date.now() } }).catch(() => {});
  async function localOk(lang) {
    const t = new Promise((ok) => setTimeout(() => ok(false), 6000)); // a check that never answers must not hang Hi Ranky
    try {
      if (SR && SR.available) return await Promise.race([SR.available({ langs: [lang], processLocally: true }).then((a) => a === "available"), t]);
      if (SR && SR.availableOnDevice) return await Promise.race([SR.availableOnDevice(lang).then((a) => a === "available"), t]);
    } catch (e) {}
    return false;
  }
  function stop() { const r = st.rec; st.rec = null; if (r) { r.onend = null; try { r.abort(); } catch (e) {} } }
  async function settings() { try { const g = await chrome.storage.local.get(["settings", "rankyEar"]); return { ...(g.settings || {}), rankyWake: g.rankyEar === true }; } catch (e) { return {}; } }
  const askLang = (s) => s.rankyLang || navigator.language || "en-US";

  function listen(mode, lang, local) {
    stop();
    st.mode = mode;
    let r;
    try { r = st.rec = new SR(); } catch (e) { return say("error", "Speech recognition couldn't start."); }
    r.lang = lang; r.continuous = mode === "wake"; r.interimResults = true; r.maxAlternatives = 1;
    if (local) { try { r.processLocally = true; } catch (e) {} try { r.mode = "ondevice-only"; } catch (e) {} }
    let heard = "", err = "";
    r.onresult = (e) => {
      const res = e.results[e.results.length - 1], text = String(res[0].transcript || "");
      if (mode === "wake") {
        const m = text.match(WAKE);
        if (!m) return;
        const rest = text.slice(m.index + m[0].length).replace(/^[\s,.!?]+/, "");
        if (!res.isFinal) { if (!st.lit) { st.lit = true; chrome.runtime.sendMessage({ type: "RANKY_WAKE", phase: "listen" }, () => void chrome.runtime.lastError); } return; } // Ranky perks up at once
        stop(); st.lit = false; return wake(rest); // at the pause: "Hi Ranky" alone, or "Hi Ranky, what's next?" in one go
      }
      heard = Array.from(e.results).map((x) => x[0].transcript).join("");
    };
    r.onerror = (e) => { err = e.error || "error"; };
    r.onend = () => {
      if (st.rec !== r) return;
      st.rec = null;
      if (!st.on) return;
      if (err === "not-allowed" || err === "service-not-allowed") { st.on = false; return say("blocked", "The microphone is blocked for the extension. Turn Hi Ranky off and on again in General › Ranky to allow it."); }
      if (err === "language-not-supported") { if (mode === "wake") { st.on = false; return say("nolocal", "This Chrome can't hear English on this computer, so Hi Ranky is off."); } }
      if (mode === "wake") {
        st.retry = err && err !== "no-speech" && err !== "aborted" ? st.retry + 1 : 0;
        if (st.retry === 3) say("error", "Hi Ranky can't hear right now (Chrome said: " + err + "). It keeps trying; check the microphone, or turn Hi Ranky off and on.");
        return setTimeout(run, Math.min(30000, 300 + st.retry * 2000));
      }
      if (heard.trim()) return ask(heard.trim());
      done(); // silence after the wake words or after an answer: back to waiting
    };
    try { r.start(); } catch (e) { setTimeout(run, 2000); }
  }
  function done() { st.past = []; st.follow = 0; chrome.runtime.sendMessage({ type: "RANKY_WAKE", phase: "idle" }, () => void chrome.runtime.lastError); run(); }
  async function hearQuestion() {
    const s = await settings(), lang = askLang(s);
    listen("ask", lang, await localOk(lang));
  }
  async function wake(rest) {
    if (rest && rest.split(/\s+/).length >= 2) return ask(rest);
    chrome.runtime.sendMessage({ type: "RANKY_WAKE", phase: "listen" }, () => void chrome.runtime.lastError);
    setTimeout(hearQuestion, 250);
  }
  async function ask(q) {
    if (BYE.test(q)) { chrome.runtime.sendMessage({ type: "RANKY_WAKE", phase: "bye" }, () => void chrome.runtime.lastError); st.past = []; st.follow = 0; return setTimeout(run, 1500); }
    st.busy = true;
    const r = await new Promise((ok) => chrome.runtime.sendMessage({ type: "RANKY_VOICE_Q", q: q.slice(0, 2000), past: st.past.slice(-6).join("\n") }, (x) => { void chrome.runtime.lastError; ok(x || {}); }));
    st.busy = false;
    st.past.push("User: " + q, "Ranky: " + String(r.text || "").slice(0, 400));
    if (!st.on) return;
    if (++st.follow > 6) return done(); // a long conversation: back to "Hi Ranky"
    hearQuestion(); // a follow-up without the wake words (silence ends it)
  }
  async function run() {
    if (st.busy) return;
    const s = await settings();
    if (!s.rankyWake) { st.on = false; stop(); st.mode = "off"; return say("off"); }
    // the ClickUp Tracker's own ears are on: one Ranky answers, never two
    const da = (await chrome.storage.local.get("deskApp").catch(() => ({}))).deskApp || {};
    if (da.ears && Date.now() - (Number(da.seenAt) || 0) < 150000) { st.on = false; stop(); st.mode = "off"; return say("on", "The desktop Ranky (ClickUp Tracker) is listening for \u201CHi Ranky\u201D, so Chrome doesn't."); }
    if (!SR) { st.on = false; return say("nolocal", "This browser has no speech recognition, so Hi Ranky can't listen."); }
    if (!(await localOk("en-US"))) { st.on = false; stop(); return say("nolocal", "This Chrome can't recognise speech on this computer yet, so Hi Ranky is off (it won't send your microphone to Google). Update Chrome, then turn Hi Ranky off and on again."); }
    st.on = true;
    if (st.rec && st.mode === "wake") return;
    if (st.retry === 0) say("starting", "Checking the microphone and speech\u2026");
    say("on", "Listening for “Hi Ranky”" + (s.rankyLang && !(await localOk(askLang(s))) ? ". Questions in " + askLang(s) + " use Chrome's online speech service (only what you say after Hi Ranky)." : "."));
    listen("wake", "en-US", true);
  }
  chrome.storage.onChanged.addListener((ch, area) => { if (area === "local" && ch.settings) { const a = ch.settings.oldValue || {}, b = ch.settings.newValue || {}; if (a.rankyLang !== b.rankyLang) { stop(); run(); } }
    if (area === "local" && ch.rankyEar) { stop(); run(); }
    if (area === "local" && ch.deskApp && !!(ch.deskApp.oldValue || {}).ears !== !!(ch.deskApp.newValue || {}).ears) { stop(); run(); } });
  chrome.runtime.onMessage.addListener((msg) => { if (msg && msg.target === "offscreen" && msg.type === "RANKY_WAKE_SYNC" && !st.rec && !st.busy) run(); });
  self.PcmWake = { WAKE, BYE }; // dev-tools test
  run();
})();
