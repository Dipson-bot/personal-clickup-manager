// Rendering check (Site monitor › a site › Export report ▾ › Rendering check…): pick the site and the pages
// (one sample per kind of page, found from the homepage menu and the sitemap and picked by AI when it is
// available), then the background (background.js runRenderJob) opens each page with JavaScript on, off and
// Google-style, and the Reports card offers the Word file, built here from what it saved (IndexedDB pcm-render).
"use strict";
(() => {
  if (window.PcmRenderCheck) return;
  const R = () => window.PcmRender;
  const esc = (s) => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const send = (msg) => chrome.runtime.sendMessage(msg).catch((e) => ({ ok: false, error: String((e && e.message) || e) }));
  const path = (u) => { try { const x = new URL(u); return (x.pathname + x.search) || "/"; } catch (e) { return u; } };
  const hostOf = (u) => { try { return new URL(/^https?:/i.test(u) ? u : "https://" + u).hostname.replace(/^www\./, "").toLowerCase(); } catch (e) { return ""; } };
  const LABEL = () => Object.fromEntries(R().CATS);

  // ---- The panel ----
  async function open(site) {
    document.querySelector(".rc-ov")?.remove();
    const cfg = ((await chrome.storage.local.get("siteMonitorConfig").catch(() => ({}))).siteMonitorConfig || {});
    const sites = (cfg.sites || []).filter((s) => s && s.url).slice().sort((a, b) => String(a.name || a.url).localeCompare(String(b.name || b.url)));
    if (site && site.url && !sites.some((s) => hostOf(s.url) === hostOf(site.url))) sites.unshift(site);
    const cur = site && site.url ? sites.find((s) => hostOf(s.url) === hostOf(site.url)) : sites[0];
    const ov = document.createElement("div");
    ov.className = "rc-ov";
    ov.innerHTML = '<div class="rc-box" role="dialog" aria-label="Rendering check">'
      + '<div class="rc-h"><h3>Rendering check</h3><button type="button" class="rc-x" title="Close">✕</button></div>'
      + '<p class="rc-sub">Each page as a visitor sees it with JavaScript on, with JavaScript off, and as Google draws it (no scrolling). Sections that are missing, faded or empty are listed with the cause and the fix, in a Word file with side-by-side screenshots.</p>'
      + '<div class="rc-row"><label>Site <select class="rc-site">' + sites.map((s, i) => '<option value="' + i + '"' + (s === cur ? " selected" : "") + ">" + esc(s.name || hostOf(s.url)) + "</option>").join("") + "</select></label>"
      + '<label class="rc-grow">Homepage <input type="text" class="rc-home" value="' + esc((cur && cur.url) || "") + '" placeholder="https://www.example.com/" /></label>'
      + '<button type="button" class="primary rc-find">Find pages</button></div>'
      + '<div class="rc-row rc-airow"><label class="rc-grow">AI for picking pages and the Word file\x27s summaries <select class="rc-ai"><option value="auto">Loading…</option></select></label><small class="rc-aihint"></small></div>'
      + '<div class="rc-msg" aria-live="polite"></div><div class="rc-list"></div>'
      + '<div class="rc-foot"><label class="rc-rrt"><input type="checkbox" checked /><span>Also run Google\'s Rich Results Test for each page <small>Google\'s own screenshot for the third column. About a minute more per page; if Google asks "I\'m not a robot", its window comes forward for you to answer.</small></span></label>'
      + '<p class="rc-win">It runs in a separate window that you can leave behind your work. While it runs, Chrome shows a bar saying the extension "started debugging this browser"; that is how it takes the screenshots. Clicking Cancel on that bar stops the check.</p><div class="rc-go"><span class="rc-count"></span><button type="button" class="rc-cancel">Cancel</button><button type="button" class="primary rc-run" disabled>Run rendering check</button></div></div></div>';
    document.body.appendChild(ov);
    const $ = (s) => ov.querySelector(s), msg = $(".rc-msg"), list = $(".rc-list");
    const close = () => { ov.remove(); document.removeEventListener("keydown", onKey, true); };
    const onKey = (e) => { if (e.key === "Escape") { e.stopPropagation(); close(); } };
    document.addEventListener("keydown", onKey, true);
    $(".rc-x").onclick = close; $(".rc-cancel").onclick = close;
    ov.addEventListener("mousedown", (e) => { if (e.target === ov) close(); });
    $(".rc-site").onchange = () => { const s = sites[Number($(".rc-site").value)]; $(".rc-home").value = (s && s.url) || ""; pages = []; picks = {}; extra = []; msg.textContent = ""; paint(); };
    let pages = [], picks = {}, extra = [];
    const say = (t, bad) => { msg.innerHTML = t; msg.classList.toggle("bad", !!bad); };
    const paint = () => {
      const L = LABEL(), by = {};
      for (const p of pages) (by[p.cat] = by[p.cat] || []).push(p);
      const rows = R().CATS.map((c) => c[0]).filter((k) => by[k] && by[k].length).map((k) => {
        const ls = by[k].slice().sort((a, b) => (a.url === picks[k] ? -1 : b.url === picks[k] ? 1 : a.url.length - b.url.length));
        const on = !!picks[k] && k !== "other";
        return '<div class="rc-g" data-cat="' + k + '"><label class="rc-gl"><input type="checkbox" class="rc-on"' + (on ? " checked" : "") + ' /> <b>' + esc(L[k]) + '</b> <span class="rc-n">' + ls.length + "</span></label>"
          + '<select class="rc-pick">' + ls.slice(0, 300).map((p) => '<option value="' + esc(p.url) + '"' + (p.url === (picks[k] || ls[0].url) ? " selected" : "") + ">" + esc(path(p.url) + (p.text && p.text !== "Homepage" ? " - " + p.text : "")) + "</option>").join("") + "</select>"
          + '<a class="rc-open" href="' + esc(picks[k] || ls[0].url) + '" target="_blank" rel="noopener" title="Open this page">↗</a></div>';
      });
      list.innerHTML = rows.join("") + extra.map((u, i) => '<div class="rc-g rc-extra" data-x="' + i + '"><label class="rc-gl"><input type="checkbox" class="rc-on" checked /> <b>Added</b></label><span class="rc-xurl">' + esc(path(u)) + '</span><button type="button" class="rc-del" data-x="' + i + '" title="Remove">✕</button></div>').join("")
        + '<div class="rc-add"><input type="text" class="rc-addurl" placeholder="Add another page of this site (paste its address)" /><button type="button" class="rc-addbtn">Add</button></div>';
      list.querySelectorAll(".rc-pick").forEach((s) => { s.onchange = () => { const g = s.closest(".rc-g"); g.querySelector(".rc-open").href = s.value; g.querySelector(".rc-on").checked = true; count(); }; });
      list.querySelectorAll(".rc-on").forEach((c) => { c.onchange = count; });
      list.querySelectorAll(".rc-del").forEach((b) => { b.onclick = () => { extra.splice(Number(b.dataset.x), 1); paint(); }; });
      const addIt = () => {
        const v = list.querySelector(".rc-addurl").value.trim(), home = $(".rc-home").value.trim();
        let u = ""; try { u = new URL(v, home).href; } catch (e) {}
        if (!u || hostOf(u) !== hostOf(home)) { say("That isn't a page of " + esc(hostOf(home)) + ".", true); return; }
        if (!extra.includes(u)) extra.push(u);
        paint();
      };
      list.querySelector(".rc-addbtn").onclick = addIt;
      list.querySelector(".rc-addurl").onkeydown = (e) => { if (e.key === "Enter") addIt(); };
      count();
    };
    const chosen = () => {
      const out = [];
      list.querySelectorAll(".rc-g").forEach((g) => {
        if (!g.querySelector(".rc-on").checked) return;
        if (g.dataset.x != null) { const u = extra[Number(g.dataset.x)]; out.push({ url: u, cat: "other", name: path(u) }); return; }
        const u = g.querySelector(".rc-pick").value, k = g.dataset.cat;
        out.push({ url: u, cat: k, name: (LABEL()[k] || "Page").replace(/ pages?$| posts$/i, "").replace(/ \/.*$/, "") + " (" + path(u) + ")" });
      });
      return out.filter((p, i, a) => a.findIndex((q) => q.url === p.url) === i);
    };
    const count = () => {
      const n = chosen().length, rrt = $(".rc-rrt input").checked;
      $(".rc-count").textContent = n ? n + (n === 1 ? " page" : " pages") + " · each opened 3 times, one at a time · about " + Math.max(1, Math.round(n * (rrt ? 2.5 : 1.5))) + " min" : "Tick at least one page";
      $(".rc-run").disabled = !n;
      $(".rc-run").textContent = "Run rendering check" + (n ? " (" + n + ")" : "");
    };
    $(".rc-rrt input").onchange = count;
    $(".rc-find").onclick = async () => {
      const home = $(".rc-home").value.trim();
      if (!home) { say("Type the site's homepage address.", true); return; }
      $(".rc-find").disabled = true;
      say('<i class="sm-spin"></i> Reading the homepage and the sitemap (a few requests, one at a time)…');
      const r = await send({ type: "RENDER_FIND", url: home });
      $(".rc-find").disabled = false;
      if (!r || !r.ok) { say(esc((r && r.error) || "The site didn't answer.") + " You can still add the pages by hand below.", true); paint(); return; }
      pages = R().candidates(r.home, r.links, r.sitemap);
      picks = R().recommend(pages);
      let how = "picked by their addresses";
      const ai = await aiPick(pages, (t) => say('<i class="sm-spin"></i> ' + esc(t)), $(".rc-ai").value);
      if (ai) { picks = { ...picks, ...ai }; for (const k of Object.keys(picks)) if (!pages.some((p) => p.cat === k && p.url === picks[k])) delete picks[k]; how = "one sample per kind picked by AI"; }
      say(pages.length > 1 ? "Found " + pages.length + " pages (homepage menu and sitemap, " + r.requests + " requests) · " + how + ". One page per kind is enough: pages of the same kind share a template." : "No pages were found in the menu or sitemap (the site may build its menu with JavaScript). Add the pages by hand below.", pages.length <= 1);
      paint();
    };
    $(".rc-run").onclick = async () => {
      const ps = chosen(), s = sites[Number($(".rc-site").value)];
      $(".rc-run").disabled = true; $(".rc-run").textContent = "Starting…";
      const r = await send({ type: "RENDER_JOB_START", url: $(".rc-home").value.trim(), site: (s && s.name) || hostOf($(".rc-home").value), pages: ps, rrt: $(".rc-rrt input").checked, ai: $(".rc-ai").value });
      if (r && r.ok) { close(); return; }
      say(esc((r && r.error) || "It didn't start."), true); count();
    };
    paint();
    await fillAi($(".rc-ai"), $(".rc-aihint")).catch(() => {});
    if (cur && cur.url) $(".rc-find").click();
  }
  // The AI choice for this check: the usual one (General › AI and work › AI), Chrome's built-in AI, your own provider's models
  // (NVIDIA and the rest, any model it lists), or none. Remembered for next time.
  // The best model for this job (sorting a page list into JSON, then short factual summaries): a strong general
  // instruct model. Thinking / reasoning models are slow here and tend to wrap the JSON in their thoughts; small,
  // picture, code and maths models are skipped.
  // Tried on real report facts (Dec 2026, NVIDIA): nemotron-3-ultra stays with the facts in about 20 s; kimi-k3 is as good but
  // often takes over a minute (the summary gives up at 60 s); minimax-m3 and nemotron-3.5-super sometimes add claims.
  const BEST = [/nemotron-3-ultra/, /minimax-m\d/, /kimi-k\d/, /deepseek-v3/, /kimi-k2-instruct/, /qwen3-235b-a22b/, /llama-3\.3-nemotron-super/, /llama-4-maverick/, /llama-3\.1-405b-instruct/, /llama-3\.3-70b-instruct/, /mistral-(large|medium)/, /gpt-oss-120b/, /minimax/, /qwen3/, /llama/];
  const NOT_BEST = /(^|[^a-z])r1([^a-z0-9]|$)|think|reason|vision|[-_/]vl[-_]|nano|mini([^a-z]|$)|[^0-9](1|3|7|8|9)b([^a-z0-9]|$)|coder|math|guard|embed/;
  function rankModels(list) {
    const ok = list.filter((m) => !NOT_BEST.test(m.toLowerCase())), out = [];
    for (const re of BEST) for (const m of ok.filter((x) => re.test(x.toLowerCase())).sort((x, y) => y.localeCompare(x, undefined, { numeric: true }))) if (!out.includes(m)) out.push(m);
    return out;
  }
  function bestModel(list) {
    const ok = list.filter((m) => !NOT_BEST.test(m.toLowerCase()));
    for (const re of BEST) { const hit = ok.filter((m) => re.test(m.toLowerCase())).sort((x, y) => y.localeCompare(x, undefined, { numeric: true }))[0]; if (hit) return hit; }
    return ok[0] || "";
  }
  // The AI choice for this check: the recommended model from your own key (NVIDIA and others: the full list of its
  // models that can write text), Chrome's built-in AI, the usual General › AI and work › AI choice, or none. A pick is remembered.
  async function fillAi(sel, hint) {
    const opts = { expectedInputs: [{ type: "text", languages: ["en"] }], expectedOutputs: [{ type: "text", languages: ["en"] }] };
    const c = window.PcmAi && window.PcmAi.choices ? await window.PcmAi.choices(opts).catch(() => ({ chrome: "unavailable", own: null })) : { chrome: "unavailable", own: null };
    const saved = (await chrome.storage.local.get("renderAi").catch(() => ({}))).renderAi || "";
    const o = (v, t, dis) => '<option value="' + esc(v) + '"' + (dis ? " disabled" : "") + ">" + esc(t) + "</option>";
    const own = c.own, ownName = own ? own.host : "";
    let models = own ? own.models.slice() : [], listed = false, broke = false;
    if (own && window.PcmAi.models) {
      try { const raw = (await chrome.storage.local.get("aiOwn")).aiOwn; const ms = await window.PcmAi.models(raw); broke = !!ms.note; models = broke ? ms : [...new Set([...ms, ...models])]; listed = true; } catch (e) {}
    }
    const best = own ? bestModel(models) : "";
    const chromeOk = c.chrome !== "unavailable";
    let h = "";
    if (best) h += o("own:" + best, "★ Recommended for this: " + ownName + " · " + best);
    h += o("chrome", "Chrome's built-in AI" + (c.chrome === "available" ? (own ? "" : " (recommended: no key needed)") : chromeOk ? " (still downloading)" : " (not on this computer)"), !chromeOk);
    h += o("auto", "Usual choice (General › AI and work › AI): " + (own && own.on ? ownName + " · " + (own.models[0] || "") : "Chrome's built-in AI"));
    if (models.length) h += '<optgroup label="All ' + esc(ownName) + " models that can write text (" + models.length + ')">' + models.filter((m) => m !== best).map((m) => o("own:" + m, m)).join("") + "</optgroup>";
    h += o("none", "No AI (pick by address; fixed wording only)");
    sel.innerHTML = h;
    const usable = (v) => [...sel.options].some((x) => x.value === v && !x.disabled);
    sel.value = saved && usable(saved) ? saved : best ? "own:" + best : chromeOk ? "chrome" : "none";
    hint.textContent = own ? (broke ? "Paid models are hidden: " + ownName + " has no credit, or it couldn't be checked." : listed ? "" : "Couldn't list " + ownName + "'s models just now; the ones set in General › AI and work › AI are shown.")
      : "To use another AI (NVIDIA, OpenRouter, Groq…), add its key in General › AI and work › AI; its models then show here.";
    sel.onchange = () => { chrome.storage.local.set({ renderAi: sel.value }).catch(() => {}); };
  }
  async function aiSession(choice, opts) {
    if (window.PcmAi && window.PcmAi.session) return window.PcmAi.session(choice, opts);
    return LanguageModel.create(opts);
  }
  // AI (Chrome's built-in or the person's own key, General › AI and work › AI) refines the groups and picks one page per group.
  // It answers with list numbers only, so it can't name a page that isn't on the site.
  async function aiPick(pages, status, choice) {
    try {
      if (choice === "none" || typeof LanguageModel === "undefined" || pages.length < 3) return null;
      const opts = { expectedInputs: [{ type: "text", languages: ["en"] }], expectedOutputs: [{ type: "text", languages: ["en"] }] };
      if ((choice === "auto" || choice === "chrome") && (await LanguageModel.availability(opts)) !== "available" && !(choice === "auto" && window.PcmAi)) return null;
      status("Sorting the pages with AI…");
      const s = await aiSession(choice, { ...opts, pcmTask: "write" });
      try {
        const ans = await Promise.race([s.prompt(R().aiPrompt(pages)), new Promise((ok) => setTimeout(() => ok(""), 60000))]);
        return R().aiApply(pages, ans);
      } finally { try { s.destroy(); } catch (e) {} }
    } catch (e) { return null; }
  }

  // ---- The Word file (landscape, like the hand-made rendering reports) ----
  function readJob(id) {
    return new Promise((res, rej) => {
      const r = indexedDB.open("pcm-render", 1);
      r.onupgradeneeded = () => r.result.createObjectStore("jobs");
      r.onerror = () => rej(r.error);
      r.onsuccess = () => { const db = r.result, g = db.transaction("jobs").objectStore("jobs").get(id); g.onsuccess = () => { db.close(); res(g.result || null); }; g.onerror = () => { db.close(); rej(g.error); }; };
    });
  }
  async function download(id) {
    const rec = await readJob(id);
    if (!rec || !rec.meta) throw new Error("This check's pictures are no longer kept (7 days). Run it again.");
    if (rec.meta.ai !== "none") await aiSummaries(rec.meta).catch(() => {});
    const blob = await docxBlob(rec.meta, rec.images || {});
    const url = URL.createObjectURL(blob), name = "Rendering-Issues-" + hostOf(rec.meta.url).replace(/[^a-z0-9.-]/g, "") + "-" + new Date(rec.at || Date.now()).toISOString().slice(0, 10) + ".docx";
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    // Through Chrome's downloads, so "Show in folder" can open the folder with the file selected afterwards
    const dl = await chrome.downloads.download({ url, filename: name, conflictAction: "uniquify" }).catch(() => null);
    if (dl == null) { const a = document.createElement("a"); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove(); return; }
    const m = (await chrome.storage.local.get("renderDl").catch(() => ({}))).renderDl || {};
    m[id] = dl;
    for (const k of Object.keys(m).slice(0, -20)) delete m[k]; // the last 20 only
    await chrome.storage.local.set({ renderDl: m }).catch(() => {});
  }
  // A 2-3 sentence summary per page, written only from what was measured. Anything that adds words we never
  // use in reports, or runs long, is dropped and the page simply has no summary.
  // When Google draws every section, a summary that says Google can't see or index the page is wrong.
  const GOOGLE_HURT = /google(?:'s)?\s+(?:can'?t|cannot|may not|might not|doesn'?t|does not|fails?|struggles?|misses|won'?t)|ability to (?:fully )?(?:understand|index|crawl)|(?:affects?|impacts?|hurts?|harms?|limits?) (?:google|indexing|rankings?|how google)|not (?:be )?indexed/i;
  const googleOk = (p) => (p.issues || []).every((x) => x.cause === "nojs");
  // The plain facts, when the AI is off or said something the facts don't support: Google's problems first, named only
  // where Google's screenshot (or the Google-style render) shows them, then what crawlers without JavaScript miss.
  const factSummary = (p) => {
    const all = p.issues || [], names = (l) => l.slice(0, 3).map((x) => "\u201c" + x.title + "\u201d").join(", ") + (l.length > 3 ? " and " + (l.length - 3) + " more" : "");
    const g = all.filter((x) => x.cause !== "nojs"), off = all.filter((x) => x.cause === "nojs"), unseen = off.filter((x) => x.gState === "below" || x.gState === "none").length;
    const src = /Rich Results/.test(p.gbSource || "") ? "Google's own screenshot" : "the Google-style render";
    const out = [];
    if (g.length) out.push("In " + src + ", " + names(g) + (g.length === 1 ? " doesn't" : " don't") + " show as a visitor sees " + (g.length === 1 ? "it" : "them") + ".");
    if (off.length) out.push((g.length || unseen === off.length ? "" : "Google's render shows " + (unseen ? "the others" : off.length === 1 ? "this section" : "these sections") + ". ") + "With JavaScript off, " + names(off) + " " + (off.length === 1 ? "is" : "are") + " missing or mostly hidden, so crawlers that don't run JavaScript (many AI and SEO crawlers) miss " + (off.length === 1 ? "it" : "them") + "." + (unseen ? " " + unseen + (unseen === 1 ? " of them is" : " of them are") + " below where Google's screenshot stops, so Google's view there couldn't be checked." : ""));
    return out.join(" ") + " The table below lists what each view shows and the fix for each section.";
  };
  async function aiSummaries(meta) {
    const todo = meta.pages.filter((p) => !p.error && (p.issues || []).length && !p.overview);
    if (!todo.length) return;
    // Chrome's built-in model (tried Dec 2026 on real report facts) turns facts around (which view shows what, which
    // sections crawlers miss), so on it the summary is the plain facts. Your own key's model writes it.
    // The models tried, in order: the one picked, then the best others on the same key (nemotron-3-ultra, minimax-m3,
    // kimi-k3...), three at most. One that errors, times out or says something the facts don't support hands over to
    // the next; Chrome's built-in AI is never the fallback; when all fail the summary is the plain facts.
    let own = String(meta.ai || "").startsWith("own:"), first = own ? String(meta.ai).slice(4) : "";
    if (!own && meta.ai !== "chrome" && meta.ai !== "none" && window.PcmAi && window.PcmAi.choices) { const c = await window.PcmAi.choices({}).catch(() => null); own = !!(c && c.own && c.own.on); }
    if (!own) { for (const p of todo) p.overview = factSummary(p); return; }
    let ranked = [];
    try { ranked = rankModels(await window.PcmAi.models((await chrome.storage.local.get("aiOwn")).aiOwn)); } catch (e) {}
    const tries = [...new Set([first, ...ranked].filter(Boolean))].slice(0, 3);
    if (!tries.length) tries.push(""); // the key's own model from General › AI and work › AI
    const opts = { expectedInputs: [{ type: "text", languages: ["en"] }], expectedOutputs: [{ type: "text", languages: ["en"] }], pcmTask: "write", pcmNoChrome: true };
    const sessions = {}, dead = new Set();
    const sess = async (m) => (sessions[m] = sessions[m] || (await aiSession("own:" + m, opts)));
    try {
      for (const p of todo) {
        const facts = p.issues.map((x) => "- " + x.title + " (" + x.sev + "): " + (x.cause === "nojs" && (x.gState === "below" || x.gState === "none") ? "NOT IN GOOGLE'S SCREENSHOT (it stops above); crawlers without JavaScript miss it." : x.cause === "nojs" ? "GOOGLE SEES IT; only crawlers without JavaScript miss it." : "Google's view is affected.") + " JavaScript on: " + x.seen.on + " JavaScript off: " + x.seen.off + " Google: " + x.seen.gb + " Cause: " + x.why).join("\n");
        const ask = "Write a 2-3 sentence plain-English summary of the rendering problems on this web page, for an SEO report. Use ONLY the facts below: no new numbers, tools or claims. Say which problems matter most for Google first. Where a fact says GOOGLE SEES IT, never say Google misses it: say crawlers that don't run JavaScript miss it. Do not use the words client or customer. No headings, no lists.\n\nPage: " + p.url + (p.plugin ? "\nLazy-load plugin on the site: " + p.plugin : "") + "\n" + facts;
        const clean = (out) => String(out || "").replace(/<think>[\s\S]*?<\/think>/gi, "").replace(/^\s*(summary|here is[^:]*):\s*/i, "").replace(/[*#_`]+/g, "").replace(/\s*[\u2014\u2013]\s*/g, ", ").replace(/\s+/g, " ").trim(); // plain sentences in Word, whatever the model adds
        const fits = (t) => t && t.length <= 900 && !/\b(client|customer)s?\b/i.test(t) && !(googleOk(p) && GOOGLE_HURT.test(t));
        p.overview = "";
        for (const m of tries.filter((x) => !dead.has(x))) {
          const t = clean(await Promise.race([sess(m).then((s) => (s.clone ? s.clone().then((c) => c.prompt(ask)) : s.prompt(ask))), new Promise((ok) => setTimeout(() => ok(""), 90000))]).catch(() => ""));
          if (fits(t)) { p.overview = t; p.aiModel = m; tries.splice(0, tries.length, m, ...tries.filter((x) => x !== m)); break; } // the one that answered goes first for the next page
          if (!t) dead.add(m); // no answer (error, busy, over 90 s): not asked again for the other pages
        }
        if (!p.overview) p.overview = factSummary(p); // every model failed or said something the facts don't support: the plain facts
      }
    } finally { for (const s of Object.values(sessions)) try { s.destroy(); } catch (e) {} }
  }
  async function docxBlob(meta, images) {
    for (const im of Object.values(images)) if (im && im.blob && !im.bytes) im.bytes = new Uint8Array(await im.blob.arrayBuffer());
    const D = window.docx, GREEN = "1F4D2B", FILL = { High: "F4CCCC", Medium: "FFF2CC", Low: "EFEFEF" };
    const run = (text, o) => new D.TextRun({ text: String(text), font: "Calibri", size: 20, ...(o || {}) });
    const para = (kids, o) => new D.Paragraph({ children: Array.isArray(kids) ? kids : [run(kids)], spacing: { after: 80 }, ...(o || {}) });
    const label = (l, v) => para([run(l + ": ", { bold: true }), run(v)], { spacing: { after: 40 } });
    const link = (url, text) => new D.ExternalHyperlink({ link: url, children: [new D.TextRun({ text: text || url, style: "Hyperlink", font: "Calibri", size: 20 })] });
    const h = (text, level) => new D.Paragraph({ heading: level, children: [run(text, { bold: true, color: GREEN, size: level === D.HeadingLevel.TITLE ? 40 : level === D.HeadingLevel.HEADING_1 ? 30 : 24 })], spacing: { before: 120, after: 120 } });
    const B = { style: D.BorderStyle.SINGLE, size: 4, color: "BFBFBF" }, borders = { top: B, left: B, bottom: B, right: B };
    const cell = (text, w, o) => new D.TableCell({ width: { size: w, type: D.WidthType.DXA }, borders, margins: { top: 50, bottom: 50, left: 80, right: 80 },
      ...(o && o.fill ? { shading: { type: D.ShadingType.CLEAR, color: "auto", fill: o.fill } } : {}),
      children: [new D.Paragraph({ children: [run(text, { size: 18, ...(o && o.head ? { bold: true, color: "FFFFFF" } : {}) })] })] });
    const table = (widths, head, rows, fillCol) => new D.Table({ layout: D.TableLayoutType.FIXED, columnWidths: widths, width: { size: widths.reduce((a, b) => a + b, 0), type: D.WidthType.DXA },
      rows: [new D.TableRow({ tableHeader: true, children: head.map((t, i) => cell(t, widths[i], { head: true, fill: GREEN })) })]
        .concat(rows.map((r) => new D.TableRow({ cantSplit: true, children: r.map((t, i) => cell(t, widths[i], i === fillCol ? { fill: FILL[t] } : null)) }))) });
    const brk = () => new D.Paragraph({ children: [new D.PageBreak()] });
    const L = LABEL(), domain = hostOf(meta.url), day = new Date(meta.at || Date.now()).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
    const all = meta.pages.flatMap((p) => p.issues || []);
    const kids = [];
    kids.push(h("Rendering issues by page: " + domain, D.HeadingLevel.TITLE));
    kids.push(para("For each page: its links, a table of the issues, then one page per issue with a side-by-side crop (JavaScript ON | JavaScript OFF | Google) where a red box marks the section, followed by what each view shows, the cause and the fix."));
    kids.push(para([run("About the screenshots: ", { bold: true }), run("Taken on " + day + ". JavaScript ON and OFF: Chrome, 1440 px wide window, the page scrolled top to bottom first. "
      + (meta.rrt ? "Google: the screenshot from Google's Rich Results Test (Desktop) for each page where it ran; otherwise a Google-style render on this computer (1024 px wide, one tall window, no scrolling), named in each crop's heading. " : "Google: a Google-style render on this computer (1024 px wide, one tall window, no scrolling), the way Google draws a page. ")
      + "Zoom into any crop in Word for full detail.")]));
    kids.push(table([3600, 1300, 1300, 1300, 1300], ["Page", "High", "Medium", "Low", "Issues"], meta.pages.map((p) => { const s = (p.issues || []).map((x) => x.sev); return [p.name, String(s.filter((x) => x === "High").length), String(s.filter((x) => x === "Medium").length), String(s.filter((x) => x === "Low").length), p.error ? "not checked" : String(s.length)]; })));
    const plugin = meta.pages.map((p) => p.plugin).find(Boolean);
    const anim = all.some((x) => x.cause === "anim"), lazy = all.some((x) => /^lazy/.test(x.cause)), nojs = all.some((x) => x.cause === "nojs");
    const rules = meta.pages.map((p) => p.rules || {}).find((r) => r.noscript || r.opacity) || {}, why = all.map((x) => x.why).join(" ");
    const parts = [/background image lazy loaded/.test(why) && "lazy loads section backgrounds", /src holds a blank placeholder/.test(why) && "lazy loads content images"].filter(Boolean);
    if (plugin && !lazy && nojs && parts.length) kids.push(para([run("One root cause behind most issues: ", { bold: true }), run(plugin + " " + parts.join(" and ") + (rules.noscript ? ", and adds a noscript rule (" + rules.noscript + ") that hides every lazy element when JavaScript is off" : "") + (rules.opacity ? "; until a script swaps them in, its style (" + rules.opacity + ") keeps lazy images almost invisible" : "") + ". All the content is in the page HTML; these are display problems. Changing this setting once fixes the rows on every page.")], { spacing: { before: 160, after: 80 } }));
    if (plugin && lazy && parts.length) kids.push(para([run("One root cause behind most issues: ", { bold: true }), run(plugin + " " + parts.join(" and ") + " and only draws them by script, which Google's renderer often captures before it finishes" + (rules.noscript ? "; with JavaScript off its noscript rule (" + rules.noscript + ") hides every lazy element" : "") + "." + (anim ? " Elementor entrance animations add the faded look in Google's render." : "") + " Fixing these settings once fixes most rows on every page.")], { spacing: { before: 160, after: 80 } }));
    meta.pages.forEach((p, pi) => {
      kids.push(brk());
      kids.push(h((pi + 1) + ". " + p.name, D.HeadingLevel.HEADING_1));
      kids.push(para([link(p.url), ...(p.rrtUrl ? [run("   |   "), link(p.rrtUrl, "Rich Results Test (" + day + ")")] : [])]));
      if (p.overview) kids.push(label("Summary", p.overview));
      if (p.finalUrl && p.finalUrl !== p.url) kids.push(label("Opened as", p.finalUrl));
      (p.notes || []).forEach((n) => kids.push(label("Note", n)));
      if (p.error) { kids.push(label("Couldn't check this page", p.error)); return; }
      if (!(p.issues || []).length) { kids.push(para("No rendering issues found: every section shows in all three views.")); return; }
      kids.push(table([2700, 2300, 2300, 2300, 900, 3300], ["Section", "JavaScript ON", "JavaScript OFF", "Google", "Severity", "Fix"], p.issues.map((it) => [it.title, it.seen.on, it.seen.off, it.seen.gb, it.sev, it.fix]), 4));
      p.issues.forEach((it, n) => {
        kids.push(brk());
        kids.push(h((pi + 1) + "." + (n + 1) + " " + it.title, D.HeadingLevel.HEADING_2));
        const im = images[it.img];
        if (im && im.blob) {
          const w = Math.min(960, Math.round((500 * im.w) / im.h)), ht = Math.round((w * im.h) / im.w);
          kids.push(new D.Paragraph({ children: [new D.ImageRun({ type: "jpg", data: im.bytes, transformation: { width: w, height: ht } })], spacing: { after: 80 } }));
        }
        kids.push(label("What each view shows", "JavaScript ON: " + it.seen.on + " | JavaScript OFF: " + it.seen.off + " | Google: " + it.seen.gb));
        if (it.gbNote) kids.push(label("Note", it.gbNote));
        kids.push(label("Cause", it.why));
        kids.push(label("Fix", it.fix));
        kids.push(label("Severity", it.sev));
        kids.push(label("Owner", "Development"));
      });
    });
    const doc = new D.Document({ creator: "", title: "Rendering issues by page: " + domain, styles: { default: { document: { run: { font: "Calibri", size: 20 } } } },
      sections: [{ properties: { page: { size: { width: 12240, height: 15840, orientation: D.PageOrientation.LANDSCAPE }, margin: { top: 720, right: 720, bottom: 720, left: 720 } } }, children: kids }] });
    return D.Packer.toBlob(doc);
  }

  const css = document.createElement("style");
  css.textContent = `
  .rc-ov { position: fixed; inset: 0; z-index: 2147483000; background: rgba(15, 18, 30, .45); display: flex; align-items: flex-start; justify-content: center; padding: 6vh 16px; overflow: auto; }
  .rc-box { width: min(880px, 100%); background: var(--card, #fff); color: var(--text, #111); border: 1px solid var(--border, #ddd); border-radius: 14px; box-shadow: 0 20px 60px rgba(0,0,0,.25); padding: 18px 20px; font-size: 13px; }
  .rc-h { display: flex; align-items: center; } .rc-h h3 { margin: 0; font-size: 17px; flex: 1; }
  .rc-x { border: 0; background: none; font-size: 16px; cursor: pointer; color: var(--muted, #666); }
  .rc-sub { margin: 6px 0 14px; color: var(--muted, #666); line-height: 1.5; }
  .rc-row { display: flex; flex-wrap: wrap; gap: 10px; align-items: flex-end; }
  .rc-row label { display: flex; flex-direction: column; gap: 4px; font-size: 12px; color: var(--muted, #666); margin: 0; }
  .rc-row .rc-grow { flex: 1; min-width: 220px; }
  .rc-row select, .rc-row input, .rc-add input { font: inherit; font-size: 13px; padding: 6px 8px; border: 1px solid var(--border, #ccc); border-radius: 7px; background: var(--bg, #fff); color: var(--text, #111); }
  .rc-msg { margin: 12px 0 8px; color: var(--muted, #666); line-height: 1.5; min-height: 1em; } .rc-msg.bad { color: var(--red, #c0392b); }
  .rc-list { display: flex; flex-direction: column; gap: 6px; max-height: 46vh; overflow: auto; }
  .rc-g { display: grid; grid-template-columns: 230px minmax(0, 1fr) auto; gap: 10px; align-items: center; padding: 7px 10px; border: 1px solid var(--border, #ddd); border-radius: 9px; }
  .rc-g:has(.rc-on:checked) { border-color: var(--indigo, #6366f1); background: color-mix(in srgb, var(--indigo, #6366f1) 6%, transparent); }
  .rc-gl { display: flex; align-items: center; gap: 6px; margin: 0; cursor: pointer; font-weight: 400; }
  .rc-n { font-size: 11px; padding: 0 6px; border-radius: 999px; background: var(--bg2, #eee); color: var(--muted, #666); }
  .rc-pick { min-width: 0; width: 100%; font: inherit; font-size: 12.5px; padding: 4px 6px; border: 1px solid var(--border, #ccc); border-radius: 7px; background: var(--bg, #fff); color: var(--text, #111); }
  .rc-open { text-decoration: none; color: var(--indigo, #6366f1); padding: 0 4px; }
  .rc-xurl { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; } .rc-del { border: 0; background: none; cursor: pointer; color: var(--muted, #666); }
  .rc-add { display: flex; gap: 8px; margin-top: 4px; } .rc-add input { flex: 1; }
  .rc-foot { margin-top: 14px; border-top: 1px solid var(--border, #ddd); padding-top: 12px; }
  .rc-rrt { display: flex; gap: 8px; align-items: flex-start; font-weight: 400; margin: 0; line-height: 1.45; } .rc-rrt small { display: block; color: var(--muted, #666); }
  .rc-airow { margin-top: 10px; align-items: center; } .rc-aihint { color: var(--muted, #666); font-size: 11.5px; max-width: 300px; line-height: 1.4; }
  .rc-ai { font: inherit; font-size: 13px; padding: 6px 8px; border: 1px solid var(--border, #ccc); border-radius: 7px; background: var(--bg, #fff); color: var(--text, #111); }
  .rc-win { margin: 10px 0 0; font-size: 11.5px; color: var(--muted, #666); line-height: 1.45; }
  .rc-go { display: flex; align-items: center; gap: 10px; margin-top: 12px; } .rc-count { flex: 1; color: var(--muted, #666); font-size: 12px; }
  `;
  document.head.appendChild(css);
  // The jobs card's Show in folder: the downloaded Word file selected in its folder (or the downloads folder).
  async function showFile(id) {
    const dl = ((await chrome.storage.local.get("renderDl").catch(() => ({}))).renderDl || {})[id];
    const hit = dl != null ? (await chrome.downloads.search({ id: dl }).catch(() => []))[0] : null;
    if (hit && hit.exists !== false && hit.state === "complete") { chrome.downloads.show(dl); return "shown"; }
    chrome.downloads.showDefaultFolder();
    return dl == null ? "not-downloaded" : "moved";
  }
  window.PcmRenderCheck = { fillAi, aiSession, readJob, open, download, docxBlob, showFile };
})();
