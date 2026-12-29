// Your own AI: General › AI and work › AI can point the extension at your own provider (NVIDIA, OpenRouter, Groq, OpenAI or any
// OpenAI-style /chat/completions service). This file stands in for Chrome's built-in LanguageModel, so every feature
// that uses AI (Ranky, Descriptions, What's Next, notices, the task panel) works with either one unchanged.
// With no key set it simply hands everything to Chrome's own AI. If your provider fails, Chrome's AI is used instead
// when this Chrome has it. The key lives in chrome.storage.local "aiOwn" (never in settings, so never synced or backed up).
"use strict";
(() => {
  const g = globalThis;
  if (g.PcmAi || typeof chrome === "undefined" || !chrome.storage) return;
  const native = g.LanguageModel;
  let cfg = null, cfgAt = 0;
  async function conf() {
    if (Date.now() - cfgAt < 3000) return cfg;
    try { const o = (await chrome.storage.local.get("aiOwn")).aiOwn; cfg = o && o.on && o.key && o.model && o.base ? o : null; } catch (e) { cfg = null; }
    cfgAt = Date.now();
    return cfg;
  }
  try { chrome.storage.onChanged.addListener((ch, area) => { if (area === "local" && ch.aiOwn) cfgAt = 0; }); } catch (e) {}

  const base = (c) => String(c.base || "").replace(/\/+$/, "");
  const blobUrl = (b) => new Promise((ok) => { try { const r = new FileReader(); r.onload = () => ok(String(r.result)); r.onerror = () => ok(""); r.readAsDataURL(b); } catch (e) { ok(""); } });
  // Chrome's message shapes -> OpenAI's
  async function part(p) {
    if (typeof p === "string") return { type: "text", text: p };
    if (p && p.type === "text") return { type: "text", text: String(p.value != null ? p.value : p.text || "") };
    if (p && p.type === "image" && p.value) { const url = typeof p.value === "string" ? p.value : await blobUrl(p.value); return url ? { type: "image_url", image_url: { url } } : null; }
    return null;
  }
  async function toMsgs(input, role) {
    if (typeof input === "string") return [{ role: role || "user", content: input }];
    const arr = Array.isArray(input) ? input : [input];
    const out = [];
    for (const m of arr) {
      if (typeof m === "string") { out.push({ role: role || "user", content: m }); continue; }
      const c = m && m.content;
      if (typeof c === "string") { out.push({ role: m.role || role || "user", content: c }); continue; }
      const parts = (await Promise.all((Array.isArray(c) ? c : [c]).map(part))).filter(Boolean);
      out.push({ role: (m && m.role) || role || "user", content: parts.every((x) => x.type === "text") ? parts.map((x) => x.text).join("\n") : parts });
    }
    return out;
  }
  const noImages = (msgs) => msgs.map((m) => (Array.isArray(m.content) ? { ...m, content: m.content.filter((x) => x.type === "text").map((x) => x.text).join("\n") } : m));
  const hasImages = (msgs) => msgs.some((m) => Array.isArray(m.content) && m.content.some((x) => x.type === "image_url"));
  // Thinking models put their reasoning in <think>…</think>; a JSON answer may come in a ``` fence.
  const clean = (t, json) => {
    let s = String(t || "").replace(/<think>[\s\S]*?<\/think>/gi, "").replace(/^[\s\S]*?<\/think>/i, "").trim();
    if (json) { const f = s.match(/```(?:json)?\s*([\s\S]*?)```/i); if (f) s = f[1].trim(); const a = s.search(/[{[]/), b = Math.max(s.lastIndexOf("}"), s.lastIndexOf("]")); if (a >= 0 && b > a) s = s.slice(a, b + 1); }
    return s;
  };
  function joinSignals(sig, ms) {
    const ac = new AbortController(), t = setTimeout(() => ac.abort(new DOMException("The AI took too long to answer.", "TimeoutError")), ms);
    if (sig) { if (sig.aborted) ac.abort(sig.reason); else sig.addEventListener("abort", () => ac.abort(sig.reason), { once: true }); }
    return { signal: ac.signal, done: () => clearTimeout(t) };
  }
  async function call(c, msgs, o) {
    const body = { model: c.model, messages: msgs, max_tokens: o.maxTokens || 4096, stream: !!o.stream };
    if (o.temperature != null) body.temperature = o.temperature;
    if (/^https:\/\/api\.openai\.com\//.test(base(c) + "/")) { // OpenAI's newer models refuse max_tokens and any temperature of ours; their thinking counts in the limit, so it is never small
      body.max_completion_tokens = Math.max(4096, body.max_tokens); delete body.max_tokens;
      if (!/^(gpt-[34]|chatgpt)/.test(c.model)) delete body.temperature;
    }
    if (/^https:\/\/opencode\.ai\//.test(base(c) + "/")) { // its models think first and that counts in the limit; Kimi and Ergo take no temperature
      body.max_tokens = Math.max(8192, body.max_tokens);
      if (/^(kimi|amazon-ergo)/.test(c.model)) delete body.temperature;
    }
    const j = joinSignals(o.signal, o.stream ? 180000 : 120000);
    try {
      const res = await fetch(base(c) + "/chat/completions", { method: "POST", signal: j.signal, headers: { "Content-Type": "application/json", Authorization: "Bearer " + c.key }, body: JSON.stringify(body) });
      if (!res.ok) {
        let why = ""; try { why = (await res.text()).slice(0, 300); } catch (e) {}
        // out of credit: said with 402, or with 401 / 403 / 429 and words like these (a plain "too many requests" isn't it)
        const broke = res.status === 402 || ([401, 403, 429].includes(res.status) && /insufficient.{0,20}(credit|balance|quota|fund)|credits?error|(out of|no|exceeded).{0,20}(credits?\b|quota)|monthly.{0,20}limit/i.test(why));
        const err = new Error(broke ? "Your AI account is out of credit (" + res.status + "). Top it up, or pick another account in General › AI and work › AI." : res.status === 401 || res.status === 403 ? "Your AI key was refused (" + res.status + "). Check it in General › AI and work › AI." : res.status === 429 ? "Your AI provider says: too many requests for now (429)." : res.status === 404 ? "Your AI provider doesn't know the model \"" + c.model + "\" (404)." : res.status === 503 || res.status === 502 || /overloaded|max_wait|capacity/i.test(why) ? "The model " + c.model + " is busy at the provider right now (" + res.status + "). Try again in a minute or pick another model." : "Your AI provider answered " + res.status + ". " + why);
        err.status = res.status; err.stop = broke ? "credit" : res.status === 401 ? "refused" : ""; throw err;
      }
      return { res, done: j.done };
    } catch (e) { j.done(); throw e; }
  }
  async function complete(c, msgs, o) {
    let r;
    try { r = await call(c, msgs, o); }
    catch (e) { if (e.status === 400 && hasImages(msgs)) r = await call(c, noImages(msgs), o); else throw e; } // a text-only model: ask again without the pictures
    try { const d = await r.res.json(); return String((d && d.choices && d.choices[0] && d.choices[0].message && d.choices[0].message.content) || ""); }
    finally { r.done(); }
  }
  // Streamed answer: Server-Sent Events, one "data: {...}" line per piece.
  async function* stream(c, msgs, o) {
    let r;
    try { r = await call(c, msgs, { ...o, stream: true }); }
    catch (e) { if (e.status === 400 && hasImages(msgs)) r = await call(c, noImages(msgs), { ...o, stream: true }); else throw e; }
    try {
      const rd = r.res.body.getReader(), dec = new TextDecoder();
      let buf = "", inThink = false;
      for (;;) {
        const { value, done } = await rd.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
          if (!line.startsWith("data:")) continue;
          const data = line.slice(5).trim();
          if (data === "[DONE]") return;
          let piece = "";
          try { const d = JSON.parse(data); piece = (d.choices && d.choices[0] && d.choices[0].delta && d.choices[0].delta.content) || ""; } catch (e) {}
          if (!piece) continue;
          // hide <think> reasoning while it streams
          let out = "";
          for (let k = 0; k < piece.length;) {
            if (!inThink && piece.startsWith("<think>", k)) { inThink = true; k += 7; continue; }
            if (inThink && piece.startsWith("</think>", k)) { inThink = false; k += 8; continue; }
            if (!inThink) out += piece[k];
            k++;
          }
          if (out) yield out;
        }
      }
    } finally { r.done(); }
  }
  const schemaNote = (s) => "Reply with JSON only (no other text) matching this JSON schema: " + JSON.stringify(s);

  // The model for the work: pictures -> the picture model; Descriptions, What's Next, Ask AI ("write") -> the writing
  // model; Ranky's chat and quick checks -> the everyday model. An empty choice falls back to the everyday model.
  function wantsImages(opts) { return !!(opts && Array.isArray(opts.expectedInputs) && opts.expectedInputs.some((x) => x && x.type === "image")); }
  function pickModel(c, opts) {
    const task = (opts && opts.pcmTask) || "quick";
    const m = wantsImages(opts) ? c.modelPic || c.modelWrite || c.model : task === "write" ? c.modelWrite || c.model : c.model;
    return { ...c, model: m, everyday: c.model };
  }
  class OwnSession {
    constructor(c, opts, history) { this.c = c; this.opts = opts || {}; this.history = history || []; this.inputQuota = 100000; this.inputUsage = 0; this.fallback = null; }
    static async make(c, opts) { const s = new OwnSession(pickModel(c, opts), opts); if (opts && opts.initialPrompts) s.history = await toMsgs(opts.initialPrompts, "system"); return s; }
    async viaChrome(fn) {
      if (!native || this.opts.pcmNoChrome) return null;
      try { if ((await native.availability(this.opts)) === "unavailable") return null; this.fallback = this.fallback || (await native.create(this.opts)); return await fn(this.fallback); } catch (e) { return null; }
    }
    // The provider failed (no credit, refused key, busy): the other providers you saved answer, each with its own models.
    async viaBackup(ask, sys, o, why) {
      const c = this.c, others = Object.entries(c.saved || {}).filter(([b, s]) => b !== base(c) && s && s.key && s.model);
      try { await chrome.storage.local.set({ aiOwnTrouble: { base: base(c), why: String((why && why.message) || why).slice(0, 200), stop: (why && why.stop) || "", at: Date.now() } }); } catch (e) {}
      if (this.opts.pcmNoChrome) return null; // this feature asked for exactly this model
      for (const [b, s] of others) {
        try { const t = clean(await complete(pickModel({ ...s, base: b }, this.opts), [...this.history, ...sys, ...ask], { signal: o.signal, temperature: this.opts.temperature }), !!o.responseConstraint); if (t) return t; }
        catch (e) { if (o.signal && o.signal.aborted) throw e; }
      }
      return null;
    }
    async prompt(input, o) {
      o = o || {};
      const ask = await toMsgs(input);
      const sys = o.responseConstraint ? [{ role: "system", content: schemaNote(o.responseConstraint) }] : [];
      try {
        const text = clean(await complete(this.c, [...this.history, ...sys, ...ask], { signal: o.signal, temperature: this.opts.temperature }), !!o.responseConstraint);
        this.history.push(...noImages(ask), { role: "assistant", content: text });
        this.inputUsage = Math.round(JSON.stringify(this.history).length / 4);
        return text;
      } catch (e) {
        if (e && e.name === "AbortError" && o.signal && o.signal.aborted) throw e;
        if (this.c.model !== this.c.everyday) { // the writing / picture model failed: the everyday model tries next
          try { const text = clean(await complete({ ...this.c, model: this.c.everyday }, [...this.history, ...sys, ...ask], { signal: o.signal }), !!o.responseConstraint); this.history.push(...noImages(ask), { role: "assistant", content: text }); return text; } catch (e2) {}
        }
        const spare = await this.viaBackup(ask, sys, o, e);
        if (spare) { this.history.push(...noImages(ask), { role: "assistant", content: spare }); return spare; }
        const back = await this.viaChrome((s) => s.prompt(input, o)); // your provider failed: Chrome's own AI answers if it can
        if (back != null) return back;
        throw e;
      }
    }
    promptStreaming(input, o) {
      o = o || {};
      const self = this;
      const it = (async function* () {
        const ask = await toMsgs(input);
        let all = "", sent = false;
        try {
          for await (const p of stream(self.c, [...self.history, ...ask], { signal: o.signal, temperature: self.opts.temperature })) { all += p; sent = true; yield p; }
        } catch (e) {
          if (sent || (e && e.name === "AbortError" && o.signal && o.signal.aborted)) throw e;
          let alt = null;
          if (self.c.model !== self.c.everyday) try { alt = clean(await complete({ ...self.c, model: self.c.everyday }, [...self.history, ...noImages(ask)], { signal: o.signal }), false); } catch (e2) {}
          if (!alt) alt = await self.viaBackup(ask, [], o, e);
          if (alt) { all = alt; yield alt; self.history.push(...noImages(ask), { role: "assistant", content: all.trim() }); return; }
          const back = await self.viaChrome((s) => s.prompt(input, o));
          if (back == null) throw e;
          all = back; yield back;
        }
        self.history.push(...noImages(ask), { role: "assistant", content: all.trim() });
      })();
      return new ReadableStream({ async pull(ctl) { try { const { value, done } = await it.next(); if (done) ctl.close(); else ctl.enqueue(value); } catch (e) { ctl.error(e); } }, cancel() { it.return(); } });
    }
    async clone() { const s = new OwnSession(this.c, this.opts, this.history.slice()); return s; }
    async measureInputUsage(input) { return Math.round(JSON.stringify(await toMsgs(input)).length / 4); }
    destroy() { if (this.fallback && this.fallback.destroy) try { this.fallback.destroy(); } catch (e) {} }
    addEventListener() {} removeEventListener() {}
  }

  const Shim = {
    async availability(opts) {
      if (await conf()) return "available";
      return native ? native.availability(opts) : "unavailable";
    },
    async create(opts) {
      const c = await conf();
      if (c) return OwnSession.make(c, opts);
      if (native) return native.create(opts);
      throw new DOMException("No AI here: Chrome's built-in AI isn't available and no AI key is set in General › AI and work › AI.", "NotSupportedError");
    },
    async params() {
      if (!(await conf()) && native && native.params) return native.params();
      return { defaultTopK: 3, maxTopK: 8, defaultTemperature: 1, maxTemperature: 2 };
    },
  };
  g.LanguageModel = Shim;
  // For General › AI and work › AI: list the provider's models and send a test question.
  // Ranky's chat attachments: a picture (shrunk to 1600 px, JPEG) or a text-type file (its text, up to 30,000 characters).
  const TEXTY = /\.(txt|md|csv|tsv|json|html?|css|js|ts|xml|log|php|py|yml|yaml|ini|svg)$/i;
  async function readFile(file) {
    if (!file) return null;
    const name = String(file.name || "pasted picture").slice(0, 80);
    if (/^image\//.test(file.type) && !/svg/.test(file.type)) {
      try {
        const bmp = await createImageBitmap(file), k = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
        const cv = new OffscreenCanvas(Math.max(1, Math.round(bmp.width * k)), Math.max(1, Math.round(bmp.height * k)));
        const cx = cv.getContext("2d"); cx.fillStyle = "#fff"; cx.fillRect(0, 0, cv.width, cv.height); cx.drawImage(bmp, 0, 0, cv.width, cv.height);
        const blob = await cv.convertToBlob({ type: "image/jpeg", quality: 0.85 });
        return { kind: "image", name, blob, url: await blobUrl(blob) };
      } catch (e) { return null; }
    }
    if (/^text\//.test(file.type) || /json|xml|javascript/.test(file.type) || TEXTY.test(name)) {
      try { const t = await file.text(); return { kind: "text", name, text: t.slice(0, 30000) + (t.length > 30000 ? "\n[…cut: the file is longer]" : "") }; } catch (e) { return null; }
    }
    return null;
  }
  // The text files, ready to put in a prompt.
  const filesNote = (atts) => (atts || []).filter((a) => a && a.kind === "text").map((a) => "Attached file \"" + a.name + "\":\n" + a.text).join("\n\n");
  const canPay = new Set(); // accounts seen paying since this page opened; one without credit is asked again each time
  g.PcmAi = {
    readFile, filesNote,
    native: () => native,
    // For a feature that lets you pick its AI: what this computer has (never the key itself).
    async choices(opts) {
      let own = null;
      try {
        const o = (await chrome.storage.local.get("aiOwn")).aiOwn;
        if (o && o.key && o.base) {
          let host = "your provider"; try { host = new URL(o.base).hostname.replace(/^((api|integrate)\.)+/, ""); } catch (e) {}
          own = { on: !!o.on, host, models: [...new Set([o.model, o.modelWrite].filter(Boolean))] };
        }
      } catch (e) {}
      let chromeAi = "unavailable";
      try { if (native) chromeAi = await native.availability(opts || {}); } catch (e) {}
      return { chrome: chromeAi, own };
    },
    // "chrome" = Chrome's built-in AI; "own:<model>" = your General › AI and work › AI provider with that model; anything else = the usual choice.
    async session(choice, opts) {
      choice = String(choice || "");
      if (choice === "chrome") { if (!native) throw new Error("Chrome's built-in AI isn't available here."); return native.create(opts); }
      if (choice.startsWith("own:")) {
        const o = (await chrome.storage.local.get("aiOwn")).aiOwn;
        if (!o || !o.key || !o.base) throw new Error("No AI key is set in General › AI and work › AI.");
        const m = choice.slice(4) || o.model;
        return OwnSession.make({ ...o, model: m, modelWrite: m, modelPic: m }, opts);
      }
      return Shim.create(opts);
    },
    // Models that cost money are listed only when the account can pay for them (one tiny request asks the cheapest one).
    // The list's .note says why paid ones are missing: "credit" = none left, "unsure" = it couldn't be checked.
    async models(c) {
      const res = await fetch(base(c) + "/models", { headers: { Authorization: "Bearer " + c.key } });
      if (!res.ok) throw new Error(res.status === 401 || res.status === 403 ? "The key was refused (" + res.status + ")." : "The provider answered " + res.status + ".");
      const d = await res.json();
      // only models that chat: embedding, safety-filter, retrieval, translation, detector and code-completion models can't answer
      const NOT_CHAT = /embed|retriev|rerank|guard|safety|content-safety|detector|gliner|pii|nvclip|clip\b|riva|lyria|translate|starcoder|calibration|reward|parse|ocr|whisper|asr|tts|cosmos/i;
      // OpenCode's list says how each model is called: only the ones that answer /chat/completions, without the free ones (those work in OpenCode's own app only)
      const usable = (m) => { const t = m.cost && m.cost.text; return !(m.api && m.recommended_api) || (!!m.api["chat-completions"] && !(t && t.input && t.output && !t.input.price && !t.output.price)); };
      const all = ((d && d.data) || []).filter((m) => m && m.id && !NOT_CHAT.test(m.id) && usable(m));
      const openai = /^https:\/\/api\.openai\.com\//.test(base(c) + "/"); // its list has no prices, and nothing in it is free
      const price = (m) => { const t = m.cost && m.cost.text, p = m.pricing; return t && t.input && t.output ? Number(t.input.price) + Number(t.output.price) : p ? (Number(p.prompt) + Number(p.completion)) * 1e6 : openai ? (/^gpt-[\w.]*-(mini|nano)$/.test(m.id) ? 1 : 2) : 0; };
      const paid = all.filter((m) => price(m) !== 0), who = base(c) + " " + c.key;
      let note = "";
      if (paid.length && !canPay.has(who)) {
        const cheap = paid.filter((m) => price(m) > 0).sort((a, b) => price(a) - price(b))[0] || paid[0]; // a price below 0 = "it depends"
        try { const r = await call({ ...c, model: cheap.id }, [{ role: "user", content: "Hi" }], { stream: true, maxTokens: 16 }); try { await r.res.body.cancel(); } catch (e) {} r.done(); canPay.add(who); }
        catch (e) { if (e.stop === "refused") throw new Error("The key was refused (401)."); note = e.stop === "credit" ? "credit" : "unsure"; }
      }
      const ids = (note ? all.filter((m) => !paid.includes(m)) : all).map((m) => String(m.id)).sort((a, b) => a.localeCompare(b));
      ids.note = note; return ids;
    },
    async test(c, ms) {
      const t0 = Date.now();
      const text = clean(await complete(c, [{ role: "user", content: "Say hello to the user in one short, friendly sentence." }], { maxTokens: ms ? 1024 : 200, ...(ms ? { signal: AbortSignal.timeout(ms) } : {}) }), false);
      return { text, ms: Date.now() - t0 };
    },
  };
})();
