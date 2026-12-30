// Chrome gives this hidden page chrome.runtime only, no chrome.storage: wake.js and lib-ai.js stopped with an error here.
// The few values they need are read and written through the background (OFF_STORE), which also says when they change.
if (!chrome.storage) {
  const ask = (m) => new Promise((ok, no) => chrome.runtime.sendMessage({ type: "OFF_STORE", ...m }, (r) => { const e = chrome.runtime.lastError; if (e || !r || !r.ok) no(new Error((e && e.message) || "no answer")); else ok(r.got); }));
  const subs = [];
  chrome.storage = { local: { get: (k) => ask({ get: [].concat(k) }), set: (v) => ask({ set: v }) }, onChanged: { addListener: (f) => subs.push(f) } };
  chrome.runtime.onMessage.addListener((m) => { if (m && m.target === "offscreen" && m.type === "OFF_CHANGED") for (const f of subs) f(m.ch, "local"); });
}
// offscreen.js
// -----------------------------------------------------------------------------
// Runs inside offscreen.html (an AUDIO_PLAYBACK offscreen document). The MV3
// service worker cannot play audio itself, so it sends { type: "PLAY_SOUND" }
// here and we play the bundled clips. Autoplay is permitted for offscreen
// documents created with the AUDIO_PLAYBACK reason, so no user gesture needed.
//
// We reply with { ok: true } so the service worker knows the message was
// received. Right after chrome.offscreen.createDocument() resolves, this page's
// listener may not be wired for an instant; the worker retries the send until it
// gets this ack.
// -----------------------------------------------------------------------------

// Clips are played through a small FIFO queue so EVERY distinct notification is
// audible. Two notifications can fire in the same refresh cycle (e.g. the
// under-target nudge + the end-of-day warning are both "danger") - the old
// time-based same-clip guard swallowed the second one. Now each logical play is
// tagged with a `nonce` from the worker: retries of a lost ack reuse the same
// nonce (deduped, never stutter), while a genuinely new notification gets its
// own entry and its sound plays after the current clip finishes.
let lastNonce = "";
const q = [];
let draining = false;

const clipFor = (sound) =>
  sound === "danger" ? "danger" : sound === "winner" ? "winner" : "chime";

function drainQueue() {
  if (draining) return;
  draining = true;
  const playNext = () => {
    const item = q.shift();
    if (!item) { draining = false; return; }
    const vol = Number.isFinite(item.volume) ? Math.max(0.05, Math.min(1, item.volume)) : 1;
    const builtIn = () => {
      const el = document.getElementById(item.id) || document.getElementById("chime");
      try {
        if (el) {
          el.volume = vol;
          el.currentTime = 0;
          const p = el.play();
          if (p && typeof p.catch === "function") p.catch(() => {});
        }
      } catch (e) {
        // Nothing actionable if playback is blocked - stay silent.
      }
    };
    if (item.src) {
      // User's own sound (file data URL or web link); fall back to the built-in
      // clip if it can't be loaded or played.
      try {
        const a = new Audio(item.src);
        a.volume = vol;
        a.onerror = builtIn;
        const p = a.play();
        if (p && typeof p.catch === "function") p.catch(builtIn);
      } catch (e) { builtIn(); }
    } else {
      builtIn();
    }
    // Small gap before the next queued clip so sequential sounds stay distinct.
    setTimeout(playNext, 200);
  };
  playNext();
}

// A one-time code from a Slack DM onto the clipboard (background otpPoll). The
// worker can't use the clipboard itself; a textarea + copy works here.
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.target !== "offscreen" || msg.type !== "COPY_TEXT") return;
  let ok = false;
  try {
    const ta = document.createElement("textarea");
    ta.value = String(msg.text || "");
    document.body.appendChild(ta);
    ta.select();
    ok = document.execCommand("copy");
    ta.remove();
  } catch (e) {}
  sendResponse({ ok });
});
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.target !== "offscreen" || msg.type !== "PLAY_SOUND") return;
  if (!msg.nonce || msg.nonce === lastNonce) {
    // Worker retry of a logical play we've already queued - don't double it.
  } else {
    lastNonce = msg.nonce;
    q.push({ id: clipFor(msg.sound), src: typeof msg.src === "string" && msg.src ? msg.src : "", volume: Number(msg.volume) });
    drainQueue();
  }
  // Always acknowledge so the worker stops retrying.
  try { sendResponse({ ok: true }); } catch (e) {}
  return true;
});