// Ranky's ears (hidden window): listens on this computer only, with Vosk's offline model - nothing is sent anywhere.
// "wake": a small recogniser that only knows a few phrases with "Ranky" in them (the model hears "ranking"): wake, stop, bye.
// It keeps listening while Ranky talks or thinks, so "Ranky stop" / "wait Ranky" can cut in.
// "ask": after the wake words (or for a follow-up), the full recogniser follows the question as it is said, and the sound is kept;
// when it ends, Whisper (whisper.js, much better with accents) writes it down. The small model's text is used until Whisper is there.
"use strict";
const WAKE_WORDS = ["hi ranking", "hey ranking", "hello ranking", "high ranking", "okay ranking", "ok ranking", "yo ranking",
  "ranking are you there", "ranking are you listening", "are you listening ranking", "are you there ranking", "ranking listen", "listen ranking",
  "ranking stop", "stop ranking", "wait ranking", "ranking wait", "hold on ranking", "ranking hold on", "quiet ranking", "ranking be quiet",
  "shut up ranking", "pause ranking", "ranking pause", "cancel ranking", "ranking cancel", "enough ranking",
  "bye ranking", "goodbye ranking", "ranking bye", "thanks ranking", "thank you ranking", "[unk]"];
// what a phrase means; "" = not for Ranky (a sentence that only has "ranking" in it, as in SEO talk, isn't)
const IS_WAKE = /^(hi|hey|hello|high|okay|ok|yo) ranking\b|\branking (are you (there|listening)|listen)\b|\b(are you (there|listening)|listen) ranking\b/; // also "hi ranking [unk]…": the question follows in the same breath
const IS_STOP = /\b(stop|wait|hold on|quiet|shut up|pause|cancel|enough) ranking\b|\branking (stop|wait|hold on|be quiet|pause|cancel)\b/;
const IS_BYE = /\b(bye|goodbye|thanks|thank you) ranking\b|\branking bye\b/;
const meaning = (t) => IS_STOP.test(t) ? "stop" : IS_BYE.test(t) ? "bye" : IS_WAKE.test(t) ? "wake" : "";
let lastCut = 0, capT = 0, lastWords = "";
// the question's sound for Whisper: the last ~1.5 s before "Hi Ranky" (a question said in the same breath) + everything after
let pre = [], preN = 0, rec16 = null, hearN = 0, whisperOk = false;
const HALLU = /^(thank you|thanks for watching|you|bye|okay|so)$/; // what Whisper "hears" in noise
let model = null, wakeRec = null, askRec = null, mode = "off", muted = false, askT = 0, rate = 48000, stream = null, heardAny = false;
const send = (type, text) => window.ears.say(type, text || "");

// a fresh wake recogniser each time it takes over again (no half-heard words left in it)
function newWake() {
  if (wakeRec) { try { wakeRec.remove(); } catch (e) {} }
  wakeRec = new model.KaldiRecognizer(rate, JSON.stringify(WAKE_WORDS));
  const hit = (t, final) => {
    t = String(t || "").trim();
    const k = meaning(t);
    if (!k || mode !== "wake" || Date.now() - lastCut < 1500) return; // partial results repeat: once per phrase
    // while Ranky talks only a stop phrase cuts in: through the speakers its own voice is easily taken for "hey / OK Ranky"
    if (muted && k !== "stop") return;
    if (muted && (!final || !WAKE_WORDS.includes(t))) return; // its own voice half-matches "Ranky stop": only the whole phrase, once it's finished, counts
    if (k === "wake" && !muted) { mode = "ask"; newAsk(8000, true); send("wake", t); return; }
    lastCut = Date.now();
    if (k === "wake") { muted = false; mode = "ask"; newAsk(8000, true); } // cut in while Ranky talks: a new question
    hearN++; // a question Whisper is still writing down is dropped too
    send("cut", k); // stop / bye / a new question: Ranky stops talking or drops the answer it is working on
    setTimeout(() => { if (mode === "wake") newWake(); }, 0);
  };
  wakeRec.on("partialresult", (m) => hit(m.result && m.result.partial, false)); // the moment the wake words are said: the rest of the sentence is the question
  wakeRec.on("result", (m) => hit(m.result && m.result.text, true));
}
function toWake() { clearTimeout(askT); mode = "wake"; newWake(); }
function newAsk(ms, withPre) {
  if (askRec) { try { askRec.remove(); } catch (e) {} }
  rec16 = withPre ? pre.slice() : []; // a follow-up starts clean (the moments before it are Ranky's own voice)
  rec16.wake = !!withPre;
  askRec = new model.KaldiRecognizer(rate);
  heardAny = false; lastWords = "";
  // the question ends ~1.2 s after its words stop changing (the same words repeat while it waits, and room noise
  // used to keep it open), and 10 s after you started talking at the latest
  let lastP = ""; clearTimeout(capT); // a cap left from the question before must not cut this one short
  askRec.on("partialresult", (m) => {
    const t = (m.result && m.result.partial) || "";
    if (!t || t === lastP) return;
    if (!heardAny) { heardAny = true; capT = setTimeout(endAsk, 10000); }
    lastP = lastWords = t; clearTimeout(askT); askT = setTimeout(endAsk, 900); send("partial", t);
  });
  askRec.on("result", () => clearTimeout(capT));
  askRec.on("result", (m) => {
    const t = ((m.result && m.result.text) || "").trim();
    if (mode !== "ask" || !t) return;
    clearTimeout(askT); finish(t);
  });
  clearTimeout(askT); askT = setTimeout(endAsk, ms);
}
function endAsk() { if (mode !== "ask") return; if (whisperOk && heardAny) return finish(lastWords); try { askRec.retrieveFinalResult(); } catch (e) {} setTimeout(() => { if (mode === "ask") { if (heardAny) finish(""); else { toWake(); send("nothing"); } } }, 600); }
// Whisper's words in the form the Tracker expects (lower case, no punctuation, the name as the small model spells it)
const plain = (t) => String(t || "").replace(/\[[^\]]*\]|\([^)]*\)/g, " ").toLowerCase().replace(/\b([ap])\.m\./g, "$1m").replace(/[^a-z0-9':. ]+/g, " ").replace(/:(?!\d)|(?<!\d):|\.(?![a-z0-9])|(?<![a-z0-9])\./g, " ")
  .replace(/\b(ranky|rankie|ranki|rankey|rinky|wranky)\b/g, "ranking").replace(/\s+/g, " ").trim();
// the sound kept from before the question has "Hi Ranky" in it, which Whisper writes many ways ("i rank it", "hey frankie")
const WAKE_HEAD = /^(?:(?:hi|hey|high|hello|okay|ok|yo|i|a|and|oh)\s+)?(?:ranking|\w*r[aeiouy]n[a-z']*)(?: it)?\b\s*(?:are you (?:there|listening)\b\s*)?/; // "ranky", "rangay", "frankie", "rinky", "i rank it"…
const noWake = (t) => t.replace(WAKE_HEAD, "").trim();
// the question is over: Whisper writes it down (the small model's words if Whisper isn't there, is slow or hears nothing)
async function finish(vosk) {
  toWake();
  const audio = rec16; rec16 = null;
  const wake = !!(audio && audio.wake);
  const n = ++hearN;
  if (!whisperOk || !window.whisper || !audio || !audio.length) return send(vosk ? "heard" : "unclear", vosk);
  send("hearing");
  let t = "";
  try { t = (wake ? noWake : (x) => x)(plain(await Promise.race([window.whisper.hear(to16k(audio)), new Promise((r) => setTimeout(() => r(""), 12000))]))); } catch (e) {}
  if (n !== hearN) return; // cut off ("Ranky stop") or a new question meanwhile
  if (!t || (HALLU.test(t) && !vosk)) t = vosk;
  send(t ? "heard" : "unclear", t);
}
// [Float32Array at the microphone's rate, ...] -> one 16 kHz array (averaged over each step: no aliasing hiss)
function to16k(chunks) {
  const all = new Float32Array(chunks.reduce((a, c) => a + c.length, 0)); let o = 0;
  for (const c of chunks) { all.set(c, o); o += c.length; }
  const step = rate / 16000; if (step <= 1) return all;
  const out = new Float32Array(Math.floor(all.length / step));
  for (let i = 0; i < out.length; i++) { const a = Math.floor(i * step), b = Math.min(all.length, Math.floor((i + 1) * step)); let s = 0; for (let j = a; j < b; j++) s += all[j]; out[i] = s / Math.max(1, b - a); }
  return out;
}
// every block of sound: kept for the next question (the last ~1.5 s) and for the one being asked
function keep(block) {
  pre.push(block); preN += block.length;
  while (pre.length > 1 && preN - pre[0].length >= rate * 1.5) preN -= pre.shift().length;
  if (rec16 && mode === "ask" && !muted && rec16.length < 400) rec16.push(block); // ~35 s at most
}
async function whisperUp() {
  try { whisperOk = !!(await window.ears.whisper()); } catch (e) { whisperOk = false; }
  if (!whisperOk) return;
  if (!window.whisper) return window.addEventListener("whisper-module", whisperUp, { once: true });
  const t0 = Date.now(); console.log("whisper loading", self.crossOriginIsolated);
  window.whisper.load().then(() => console.log("whisper ready", Date.now() - t0), (e) => { console.log("whisper failed", e && e.message); whisperOk = false; }); // gets it ready now, not at the first question
}

async function start() {
  try {
    send("status", "loading");
    const bytes = await window.ears.model();
    if (!bytes) return send("error", "The speech model isn't there yet.");
    const url = URL.createObjectURL(new Blob([bytes], { type: "application/gzip" }));
    model = await Vosk.createModel(url);
    stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false });
    const track = stream.getAudioTracks()[0];
    rate = (track.getSettings && track.getSettings().sampleRate) || 48000; // the recogniser resamples to what it needs
    newWake();
    // about 0.1 s of sound at a time to the recogniser that is listening (while Ranky talks only the short phrase list hears, so its own voice isn't taken as a question)
    let buf = new Float32Array(4096), n = 0;
    const feed = (data, r) => {
      for (let i = 0; i < data.length; i++) { buf[n++] = data[i]; if (n === buf.length) { keep(buf); const rec = muted ? (mode === "wake" ? wakeRec : null) : mode === "ask" ? askRec : mode === "wake" ? wakeRec : null; if (rec) try { rec.acceptWaveformFloat(buf, r); } catch (e) {} buf = new Float32Array(4096); n = 0; } }
    };
    if (typeof MediaStreamTrackProcessor === "function") {
      // straight from the microphone: no audio graph, no speaker device involved
      const reader = new MediaStreamTrackProcessor({ track }).readable.getReader();
      (async () => {
        for (;;) {
          const { value, done } = await reader.read();
          if (done || !value) break;
          try { const f = new Float32Array(value.numberOfFrames); value.copyTo(f, { planeIndex: 0, format: "f32-planar" }); rate = value.sampleRate || rate; feed(f, rate); } catch (e) {}
          value.close();
        }
        send("error", "The microphone stopped.");
      })();
    } else {
      // shortcut: ScriptProcessor is deprecated, kept only for a Chromium without MediaStreamTrackProcessor
      const ctx = new AudioContext(); rate = ctx.sampleRate;
      const node = ctx.createScriptProcessor(4096, 1, 1), hush = ctx.createGain(); hush.gain.value = 0;
      node.onaudioprocess = (e) => feed(e.inputBuffer.getChannelData(0), ctx.sampleRate);
      ctx.createMediaStreamSource(stream).connect(node); node.connect(hush); hush.connect(ctx.destination);
    }
    mode = "wake";
    send("status", "ready");
    whisperUp();
  } catch (e) {
    const msg = String((e && (e.message || e.name)) || e);
    send("error", /NotAllowed|Permission|denied/i.test(msg) ? "mic-denied" : /NotFound|no device|Requested device/i.test(msg) ? "no-mic" : msg.slice(0, 200));
  }
}
window.ears.on((c) => {
  if (!model) return;
  if (c.type === "follow") { hearN++; mode = "ask"; newAsk(Number(c.ms) || 7000); }          // a follow-up without the wake words
  else if (c.type === "wake") { hearN++; toWake(); }
  else if (c.type === "whisper") whisperUp(); // its download just finished
  else if (c.type === "mute") muted = !!c.on;
});
start();
