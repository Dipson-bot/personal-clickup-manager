// Site monitor › a client's page › 📄 Export report: the monthly client report as Word
// files, with NO choices: each client follows its recipe (Admin › Team hub › Report
// recipes - kept in the team hub, never in this code). One click -> the client file
// (positive only) + an internal file (every number, the reasoning, unedited screenshots).
// Screenshots are real captures from the source tool, taken in the recipe's Chrome profile;
// never a drawn panel. Uses the bundled docx library (vendor/docx.iife.js, window.docx).
// Owner's spec 2026-11-29 (Client_Report_Recipes). Formats so far: "ga-organic".
(function () {
  "use strict";
  const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  const ABBR = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  const ymAdd = (ym, n) => { const [y, m] = ym.split("-").map(Number), t = y * 12 + (m - 1) + n; return Math.floor(t / 12) + "-" + String((t % 12) + 1).padStart(2, "0"); };
  const monthName = (ym) => MONTHS[Number(ym.slice(5)) - 1];
  const daysIn = (ym) => new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5)), 0)).getUTCDate();
  const rangeText = (ym) => ABBR[Number(ym.slice(5)) - 1] + " 1–" + daysIn(ym) + ", " + ym.slice(0, 4);
  const fullMonths = (s) => String(s).replace(/\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\b/g, (a) => MONTHS[ABBR.indexOf(a)]);
  const hostOf = (u) => { try { return new URL(/^https?:/i.test(u) ? u : "https://" + u).hostname.replace(/^www\./, "").toLowerCase(); } catch (e) { return String(u || "").toLowerCase(); } };
  const lastComplete = () => ymAdd(new Date().toISOString().slice(0, 7), -1);
  // Client-facing words that must never reach the client (owner's list); word-start matching so "both" / "latest" pass.
  const BANNED = /\b(exclud\w*|duplicates?|counted once|twice|tests?|testing|spam\w*|flag\w*|filter\w*|removed|not counted|not shown|bots?|fraud\w*|internal|non-lead\w*|reviewed individually)\b/i;
  const FORMATS = { "ga-organic": "GA organic leads report" };

  // The recipe for a site: matched by domain. Recipes marked hidden / skip / discontinued never export.
  function recipeFor(recipes, siteUrl) {
    const h = hostOf(siteUrl);
    return (recipes || []).find((r) => r && r.domain && hostOf(r.domain) === h) || null;
  }
  // Delivered totals win over live numbers for past months, so "rose from N" always matches
  // what the client was sent (recipe history seeds them; each export adds the new month).
  function withDelivered(data, recipe, delivered) {
    const hist = { ...((recipe && recipe.history) || {}) };
    for (const [ym, v] of Object.entries((delivered && recipe && delivered[recipe.key]) || {})) hist[ym] = v && typeof v === "object" ? v.total : v;
    const ga = { ...(data.ga || {}) };
    for (const [ym, total] of Object.entries(hist)) if (ga[ym] && Number.isFinite(Number(total))) ga[ym] = { ...ga[ym], leadsOrg: Number(total) };
    return { ...data, ga, history: hist };
  }

  // ---- What goes in the report for month ym ----
  function build(recipe, data, ym) {
    const SD = window.PcmSiteDetail;
    const w = SD.clientWins(data, ymAdd(ym, 1) + "-01"); // the report month is the "last complete month"
    const g = (data.ga || {})[ym] || null;
    const leads = g ? g.leadsOrg || 0 : 0;
    const sources = Object.entries((g && g.srcOrg) || {}).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]);
    const head = w.pick && w.pick.headline ? w.pick.wins[0] : null;
    const comparison = head ? fullMonths(head.text) + "." : "";
    const fill = (t) => String(t || "").replace(/<Month>|\{Month\}/g, monthName(ym));
    return { w, leads, sources, comparison, ym, recipe,
      title: fill(recipe.title || "Organic Leads (<Month>)"),
      caption: "Google Analytics > Events: generate_lead by session source / medium, " + rangeText(ym) + ".",
      intro: recipe.intro || "Leads from the website are tracked in Google Analytics. The organic leads for the month, from people who found the website through search engines, are listed below.",
      note: String(recipe.note || "").trim(),
      tally: "Organic leads: " + leads.toLocaleString(),
      nothing: !head && leads === 0 }; // this format prints organic leads only, so supporting-metric wins don't count
  }
  // ---- Client-facing checks ----
  function check(r) {
    const paras = [r.title, r.caption, r.intro, "Note:"].concat(r.note ? r.note.split(/\n\s*\n/) : [], r.comparison ? [r.comparison] : [], r.sources.flatMap(([s, n]) => [s, String(n)]), [r.tally]);
    const problems = [];
    for (const p of paras) {
      const m = BANNED.exec(p);
      if (m) problems.push('"' + m[0] + '" in: ' + p.slice(0, 90));
      if (p.includes("%")) problems.push('"%" in: ' + p.slice(0, 90) + " (use counts, old → new)");
      if ((p.match(/\$/g) || []).length > 1) problems.push('two "$" in one paragraph: ' + p.slice(0, 90) + " (write USD for the second amount)");
      if (/(^|[^\w])-\s?\d/.test(p.replace(/\d{4}-\d{2}/g, ""))) problems.push("a negative number in: " + p.slice(0, 90));
    }
    return problems;
  }

  // The Word library is big: loaded when a report is made, not with every page.
  let docxLoad = null;
  function needDocx() {
    if (window.docx) return Promise.resolve();
    return (docxLoad = docxLoad || new Promise((res, rej) => {
      const s = document.createElement("script");
      s.src = "vendor/docx.iife.js"; s.onload = () => res();
      s.onerror = () => { docxLoad = null; s.remove(); rej(new Error("The Word writer didn't load. Reload the extension and try again.")); };
      document.head.appendChild(s);
    }));
  }
  // The Word look every report shares (Lexend, black, navy table heads, US Letter).
  function kit() {
    const D = window.docx;
    const run = (text, o) => new D.TextRun({ text, font: "Lexend", color: "000000", size: 22, ...(o || {}) });
    const para = (text, o, po) => new D.Paragraph({ children: [run(text, o)], spacing: { after: 160 }, ...(po || {}) });
    const B = (color) => ({ style: D.BorderStyle.SINGLE, size: 4, color });
    const borders = { top: B("bfbfbf"), left: B("d9d9d9"), bottom: B("d9d9d9"), right: B("d9d9d9") };
    const cell = (text, w, header) => new D.TableCell({ width: { size: w, type: D.WidthType.DXA }, borders,
      ...(header ? { shading: { type: D.ShadingType.CLEAR, color: "auto", fill: "1f3864" } } : {}),
      margins: { top: 60, bottom: 60, left: 100, right: 100 },
      children: [new D.Paragraph({ children: [run(String(text), { bold: true, size: 18, color: header ? "FFFFFF" : "000000" })] })] });
    const table = (widths, head, body) => new D.Table({ layout: D.TableLayoutType.FIXED, columnWidths: widths, width: { size: 9356, type: D.WidthType.DXA },
      rows: [new D.TableRow({ tableHeader: true, children: head.map((h, i) => cell(h, widths[i], true)) })].concat(body.map((row) => new D.TableRow({ cantSplit: true, children: row.map((t, i) => cell(t, widths[i], false)) }))) });
    const image = (s) => new D.Paragraph({ children: [new D.ImageRun({ type: "png", data: s.bytes, transformation: { width: 624, height: Math.round((624 * s.h) / s.w) } })], spacing: { after: 80 } });
    // Title: Lexend bold black 20 pt (no Word heading colour or serif).
    const h1 = (text) => new D.Paragraph({ heading: D.HeadingLevel.HEADING_1, children: [run(text, { bold: true, size: 40, color: "000000" })], spacing: { after: 200 } });
    const h2 = (text) => new D.Paragraph({ heading: D.HeadingLevel.HEADING_2, keepNext: true, children: [run(text, { bold: true, size: 28, color: "000000" })], spacing: { before: 240, after: 120 } });
    const pack = (title, kids) => {
      const doc = new D.Document({ creator: "", title, styles: { default: { document: { run: { font: "Lexend", size: 22, color: "000000" } }, heading1: { run: { font: "Lexend", size: 40, bold: true, color: "000000" } }, heading2: { run: { font: "Lexend", size: 28, bold: true, color: "000000" } } } },
        sections: [{ properties: { page: { size: { width: 12240, height: 15840 }, margin: { top: 1440, right: 1440, bottom: 1440, left: 1440 } } }, children: kids }] });
      return D.Packer.toBlob(doc);
    };
    return { para, table, image, h1, h2, pack };
  }

  // ---- Search growth (Insights > Teams): only what went up. r = { title, sub, summary: [text], sections: [{ title, note, rows, chart }] } ----
  async function winsBlob(r) {
    await needDocx();
    const { para, table, image, h1, h2, pack } = kit();
    const kids = [h1(r.title), para(r.sub, { size: 18 })].concat(r.summary.map((t) => para(t, null, { bullet: { level: 0 }, spacing: { after: 80 } })));
    for (const x of r.sections) {
      kids.push(h2(x.title));
      if (x.note) kids.push(para(x.note, { size: 20 }));
      kids.push(table([1700, 2200, 2200, 1100, 1100, 1056], ["Period", "Dates", "Compared with", "Before", "Now", "Change"], x.rows));
      if (x.chart) { const c = await lineChart(x.chart); kids.push(para(x.chart.title, { bold: true, size: 20 }, { keepNext: true, spacing: { before: 200, after: 60 } }), image(c)); }
    }
    return pack(r.title, kids);
  }
  // One line for the period, a grey one for the period before it. o = { cur, prev, first, last, curName, prevName, top, fmt }
  async function lineChart(o) {
    const W = 624, H = 230, L = 46, Rt = 14, T = 34, B = 26, S = 3, cv = document.createElement("canvas"); cv.width = W * S; cv.height = H * S;
    const g = cv.getContext("2d"), n = Math.max(o.cur.length, o.prev.length), x = (i) => L + (i / Math.max(1, n - 1)) * (W - L - Rt), y = (v) => T + (1 - v / o.top) * (H - T - B);
    g.scale(S, S); g.fillStyle = "#fff"; g.fillRect(0, 0, W, H);
    const txt = (t, px, py, al, c) => { g.font = "12px Lexend, 'Segoe UI', system-ui, sans-serif"; g.fillStyle = c || "#52514e"; g.textAlign = al; g.fillText(t, px, py); return g.measureText(t).width; };
    for (let k = 0; k <= 4; k++) { const v = (o.top / 4) * k; g.strokeStyle = "#e5e5e2"; g.lineWidth = 1; g.beginPath(); g.moveTo(L, y(v)); g.lineTo(W - Rt, y(v)); g.stroke(); txt(o.fmt(v), L - 8, y(v) + 4, "right"); }
    const line = (vals, c) => { g.strokeStyle = c; g.lineWidth = 2; g.lineJoin = "round"; g.beginPath(); vals.forEach((v, i) => (i ? g.lineTo(x(i), y(v)) : g.moveTo(x(i), y(v)))); g.stroke();
      if (n <= 12) vals.forEach((v, i) => { g.beginPath(); g.arc(x(i), y(v), 4, 0, 7); g.fillStyle = c; g.fill(); g.lineWidth = 2; g.strokeStyle = "#fff"; g.stroke(); }); };
    line(o.prev, "#9a9994"); line(o.cur, "#2a78d6");
    let lx = L; for (const [name, c] of [[o.curName, "#2a78d6"], [o.prevName, "#9a9994"]]) { g.fillStyle = c; g.fillRect(lx, 11, 16, 3); lx += 22 + txt(name, lx + 22, 17, "left", "#0b0b0b") + 22; }
    txt(o.first, L, H - 7, "left"); txt(o.last, W - Rt, H - 7, "right");
    const blob = await new Promise((res) => cv.toBlob(res, "image/png"));
    return { bytes: new Uint8Array(await blob.arrayBuffer()), w: W, h: H };
  }

  // ---- The Word documents (client + internal) ----
  async function docxBlob(r, shots, internal) {
    await needDocx();
    const { para, table, image, h1, h2, pack } = kit();
    const kids = [];
    kids.push(h1((internal ? "INTERNAL — do not send: " : "") + r.title));
    kids.push(image(shots.client));
    kids.push(para(r.caption, { italics: true, size: 18 }));
    kids.push(para(r.intro));
    if (r.note) { kids.push(para("Note:", { bold: true }, { spacing: { after: 60 } })); r.note.split(/\n\s*\n/).slice(0, 2).forEach((t) => kids.push(para(t.replace(/\s*\n\s*/g, " ")))); }
    if (r.comparison) kids.push(para(r.comparison, { bold: true }));
    if (r.sources.length) { kids.push(table([6356, 3000], ["Source", "Organic leads"], r.sources.map(([s, n]) => [s, n.toLocaleString()]))); kids.push(para("")); }
    kids.push(para(r.tally, { bold: true }));
    if (internal) {
      const SDm = ["leadsOrg", "leadsAll", "orgSessions", "orgViews", "clicks", "imp", "pos", "ctr", "keyEvents"], lab = { leadsOrg: "Organic leads", leadsAll: "Leads (all)", orgSessions: "Organic visits", orgViews: "Organic page views", clicks: "Clicks", imp: "Impressions", pos: "Avg position", ctr: "CTR", keyEvents: "Key events" };
      const fmt = (k, v) => (k === "pos" ? v.toFixed(1) : k === "ctr" ? v.toFixed(2) + "%" : Math.round(v).toLocaleString());
      const cellTxt = (k, q) => (q.st === "nodata" ? "no data" : fmt(k, q.a) + " → " + fmt(k, q.b) + " " + (q.st === "up" ? "▲" : q.st === "down" ? "▼" : "="));
      kids.push(h2("Internal check"));
      kids.push(para("Recipe: " + r.recipe.name + " · format " + (FORMATS[r.recipe.format] || r.recipe.format) + " · Chrome profile " + (r.recipe.profile || "-") + " · GA property " + (r.recipe.ga || "-") + "."));
      r.w.notes.forEach((n) => kids.push(para(n)));
      const hist = Object.entries(r.history || {}).sort().map(([k, v]) => monthName(k) + " " + k.slice(0, 4) + ": " + v).join(" · ");
      if (hist) kids.push(para("Delivered totals used for past months: " + hist + "."));
      const P = r.w.periods, heads = ["Metric"].concat(P.tiers.flatMap((t) => [t.label + " vs prev", t.label + " vs last year"]));
      kids.push(table([2156, 1200, 1200, 1200, 1200, 1200, 1200], heads, SDm.map((k) => [lab[k]].concat(P.tiers.flatMap((t) => [cellTxt(k, r.w.grid[k][t.key].prev), cellTxt(k, r.w.grid[k][t.key].yoy)])))));
      if (r.allSources && r.allSources.length) { kids.push(para("")); kids.push(table([6356, 3000], ["Every source (generate_lead)", "Events"], r.allSources)); }
      if (shots.raw) { kids.push(h2("Unedited screenshot")); kids.push(image(shots.raw)); }
    }
    return pack(r.title, kids);
  }

  // ---- The GA screenshot (background GA_PROOF) ----
  // Taken by the helper copy of the extension in the Chrome profile signed in as the recipe's
  // account (through the ClickUp Tracker app on this computer); with no such helper running,
  // by this profile, if it can see the property.
  const b64Img = (b64, w, h) => { const bin = atob(b64), bytes = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i); const blob = new Blob([bytes], { type: "image/png" }); return { bytes, w, h, blob, url: URL.createObjectURL(blob) }; };
  async function capture(recipe, ym) {
    const pid = (String(recipe.ga || "").match(/p(\d+)$/) || String(recipe.ga || "").match(/(\d{6,})$/) || [])[1];
    if (!pid) return { ok: false, why: "The recipe has no GA4 property (ga: \"a…p…\")." };
    const r = await chrome.runtime.sendMessage({ type: "GA_PROOF", propertyId: pid, ym, account: recipe.profile || "", expect: recipe.profile || "", organicOnly: true }).catch(() => null);
    if (!r || !r.ok) {
      const who = recipe.profile || "an account that can see this client's Analytics";
      if (r && r.reason === "nohelper") {
        const seen = (r.helpers || []).filter((x) => x.fresh).map((x) => x.account || "a helper with no account entered");
        const why = r.helperWhy === "noapp" ? "The ClickUp Tracker taskbar app isn't running on this computer. Start it (0.5.1 or newer), then export again."
          : r.helperWhy === "oldapp" ? "The ClickUp Tracker app on this computer is older than 0.5.1, so it can't pass the screenshot to the " + who + " helper profile. Update it (Site monitor › Get the taskbar timer), then export again."
          : "The " + who + " helper profile isn't running on this computer" + (seen.length ? " (the app sees: " + seen.join(", ") + ")" : "") + ". Open the " + who + " Chrome profile and check Site monitor › Helper profile there: Use this Chrome profile as a helper ticked, account " + who + ". Wait a minute, then export again.";
        return { ok: false, why };
      }
      const where = r && r.via === "helper" ? "In the " + who + " Chrome profile, " : "";
      const why = !r ? "The screenshot didn't come back." : r.reason === "helpertimeout" ? r.error : r.reason === "permission" ? where + "Google Analytics showed Missing permissions." : r.reason === "signin" || r.reason === "account" ? where + "Google Analytics isn't signed in as " + who + "." : r.reason === "timeout" ? where + "Google Analytics didn't load within 20 seconds - try again." : "The capture failed" + (r.error ? " (" + r.error + ")" : "") + ".";
      return { ok: false, why };
    }
    return { ok: true, client: { ...b64Img(r.png, r.w, r.h), b64: r.png }, raw: r.raw ? b64Img(r.raw, r.rawW, r.rawH) : null, as: (r.via === "helper" ? "helper " : "") + (r.account || "") };
  }
  async function keepRaw(recipe, ym, raw) { // unedited capture -> the client's files (internal records)
    try {
      if (!raw || !window.PcmFiles || !window.PcmFiles.add) return false;
      const who = (await window.PcmFiles.resolveClient([recipe.name]).catch(() => "")) || recipe.name;
      await window.PcmFiles.add(who, [new File([raw.blob], "GA capture (unedited) - " + monthName(ym) + " " + ym.slice(0, 4) + " - " + new Date().toISOString().slice(0, 10) + ".png", { type: "image/png" })]);
      return true;
    } catch (e) { return false; }
  }
  function download(blob, name) {
    const url = URL.createObjectURL(blob), a = document.createElement("a");
    a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }

  // ---- The export (one click; the dialog only shows progress and the result) ----
  let box = null;
  function close() { if (box) { box.remove(); box = null; } }
  async function open(c, ymPick) {
    close();
    const ym = ymPick || lastComplete();
    box = document.createElement("div");
    box.className = "rx-back";
    box.innerHTML = '<div class="rx-panel" role="dialog" aria-label="Export report"><div class="rx-head"><div><h3>Export monthly report</h3><span class="hint rx-sub"></span></div><button type="button" class="rx-x" title="Close">✕</button></div>' +
      '<div class="rx-body"><div class="rx-steps"></div><div class="rx-preview"><div class="rx-img" hidden></div><div class="rx-sum"></div></div></div>' +
      '<div class="rx-foot"><span class="hint rx-msg"></span><a href="#" class="rx-month">Change month</a><select class="rx-monthsel" hidden></select><button type="button" class="rx-cancel">Close</button></div></div>';
    document.body.appendChild(box);
    const $ = (s) => box.querySelector(s), msg = (t) => { if (box) $(".rx-msg").textContent = t || ""; };
    $(".rx-x").onclick = close; $(".rx-cancel").onclick = close;
    box.addEventListener("mousedown", (e) => { if (e.target === box) close(); });
    const sel = $(".rx-monthsel");
    sel.innerHTML = Array.from({ length: 13 }, (_, i) => ymAdd(new Date().toISOString().slice(0, 7), -i - 1)).map((m) => '<option value="' + m + '"' + (m === ym ? " selected" : "") + ">" + monthName(m) + " " + m.slice(0, 4) + "</option>").join("");
    $(".rx-month").onclick = (e) => { e.preventDefault(); sel.hidden = false; $(".rx-month").hidden = true; };
    sel.onchange = () => open(c, sel.value);
    const steps = [], step = (label) => { const i = steps.push({ label, st: "run" }) - 1; paintSteps(); return (st, extra) => { steps[i].st = st; if (extra) steps[i].label += " - " + extra; paintSteps(); }; };
    const paintSteps = () => { if (box) $(".rx-steps").innerHTML = steps.map((s) => '<div class="rx-step ' + s.st + '"><span>' + (s.st === "run" ? '<i class="sm-spin"></i>' : s.st === "ok" ? "✓" : s.st === "skip" ? "–" : "✕") + "</span>" + esc(s.label) + "</div>").join(""); };
    const stop = (text) => { msg(""); if (box) $(".rx-sum").innerHTML = '<div class="rx-stop">' + esc(text) + "</div>"; };

    // 1. The recipe
    let s = step("Client recipe");
    const rec = await chrome.runtime.sendMessage({ type: "RECIPES_GET" }).catch(() => null);
    if (!box) return;
    if (!rec || !rec.ok) { s("bad"); return stop("Couldn't read the report recipes from the team hub: " + ((rec && rec.error) || "no answer") + "."); }
    const recipe = recipeFor(rec.recipes, c.site.url);
    if (!recipe) { s("bad"); return stop("No report recipe for " + hostOf(c.site.url) + " yet. An admin adds it in Admin › Team hub › Report recipes."); }
    $(".rx-sub").textContent = recipe.name + " · " + monthName(ym) + " " + ym.slice(0, 4) + (ymPick ? "" : " (last complete month)");
    if (recipe.hidden || /^(skip|none|discontinued|paused)$/i.test(recipe.format)) { s("skip", recipe.name); return stop(recipe.name + " has no monthly export (" + (recipe.reason || recipe.format) + ")."); }
    if (!FORMATS[recipe.format]) { s("skip", recipe.name); return stop(recipe.name + "'s report format (" + recipe.format + ") isn't in the extension yet - it comes in a later update."); }
    s("ok", recipe.name + " · " + FORMATS[recipe.format]);
    // 3. The month's numbers (delivered totals win for past months)
    s = step("Google Analytics numbers for " + monthName(ym));
    const from = window.PcmSiteDetail.winPeriods(ymAdd(ym, 1) + "-01").from;
    const pid = (String(recipe.ga || "").match(/p(\d+)$/) || [])[1] || "";
    const raw = await chrome.runtime.sendMessage({ type: "GDATA_MONTHLY", url: c.site.url, from, ga: pid }).catch(() => null);
    if (!box) return;
    if (!raw || !raw.ok || !raw.ga) { s("bad"); return stop("Couldn't read the monthly numbers: " + ((raw && (raw.err || raw.error || (raw.errs || []).join(" · "))) || "no Analytics data") + "."); }
    const data = withDelivered(raw, recipe, rec.delivered);
    const r = build(recipe, data, ym);
    r.history = data.history;
    const g = (raw.ga || {})[ym] || {};
    r.allSources = Object.entries(g.srcOrg || {}).map(([k, n]) => [k, String(n)]);
    s("ok", r.leads + " organic lead" + (r.leads === 1 ? "" : "s") + (r.comparison ? " · a win" : ""));
    // 4. The real screenshot
    s = step("Screenshot from Google Analytics");
    const shot = await capture(recipe, ym);
    if (!box) return;
    if (!shot.ok) { s("bad"); return stop(shot.why); }
    const saved = await keepRaw(recipe, ym, shot.raw);
    s("ok", "organic rows only" + (shot.as ? " · as " + shot.as : "") + (saved ? " · unedited copy saved to the client's files" : ""));
    $(".rx-img").hidden = false; $(".rx-img").innerHTML = '<img alt="Client screenshot" src="' + shot.client.url + '" />';
    $(".rx-sum").innerHTML = "<div><b>" + esc(r.title) + "</b></div>" + (r.comparison ? '<div class="rx-win">▲ ' + esc(r.comparison) + "</div>" : '<div class="hint">No headline win this month - the comparison line is left out.</div>') + "<div>" + esc(r.tally) + "</div>";
    // 5. Checks + files
    s = step("Client-facing checks");
    const clientName = recipe.name.replace(/[\\/:*?"<>|]+/g, "");
    const base = "Monthly Report (" + monthName(ym) + ") - " + clientName;
    const problems = r.nothing ? [] : check(r);
    if (problems.length) s("bad", problems.length + " to fix"); else s(r.nothing ? "skip" : "ok", r.nothing ? "nothing positive" : "passed");
    s = step("Word files");
    try {
      download(await docxBlob(r, shot, true), base + " (internal).docx");
      if (r.nothing) { s("ok", "internal only"); return stop("Nothing positive for " + recipe.name + " in " + monthName(ym) + ". Internal file saved for your lead."); }
      if (problems.length) { s("bad", "internal only"); if (box) $(".rx-sum").insertAdjacentHTML("beforeend", '<div class="rx-problems"><b>Client file not made - fix in the recipe first:</b><ul>' + problems.map((p) => "<li>" + esc(p) + "</li>").join("") + "</ul></div>"); return; }
      const { myReportsDoc } = await chrome.storage.local.get("myReportsDoc").catch(() => ({}));
      if (myReportsDoc) { // linked their own reports doc: the client report goes there as a new tab, not a Word file
        const t = await send({ type: "LEADS_TO_DOC", payload: { client: recipe.name, tabTitle: "PCM · Leads · " + monthName(ym).slice(0, 3) + " " + ym.slice(0, 4), title: r.title, png: shot.client.b64, caption: r.caption, intro: r.intro, note: r.note, comparison: r.comparison, head: ["Source", "Organic leads"], rows: r.sources.map(([x, n]) => [x, n.toLocaleString()]), tally: r.tally } });
        if (!t || !t.ok) { s("bad", "your doc: " + ((t && t.error) || "no answer")); return; }
        await chrome.runtime.sendMessage({ type: "DELIVERED_SAVE", key: recipe.key, ym, total: r.leads }).catch(() => null);
        s("ok", "new tab in your reports doc + internal file");
        msg("");
        if (box) $(".rx-sum").insertAdjacentHTML("beforeend", '<div class="rx-done">✓ Added to your reports doc under ' + esc(recipe.name) + '. <a href="' + esc(t.url) + '" target="_blank" rel="noopener">Open it ↗</a></div>');
        return;
      }
      download(await docxBlob(r, shot, false), base + ".docx");
      await chrome.runtime.sendMessage({ type: "DELIVERED_SAVE", key: recipe.key, ym, total: r.leads }).catch(() => null);
      s("ok", "client + internal downloaded");
      msg("Saved " + base + ".docx and the internal copy. " + monthName(ym) + "'s total (" + r.leads + ") is recorded for next month's comparison.");
    } catch (e) { s("bad"); stop("Couldn't build the Word files: " + ((e && e.message) || e)); }
  }
  // ---- Export report ▾ (the client page's button): tick the reports, Export selected. The
  // technical ones run in the background (background.js runTechJob): a small card at the bottom
  // right shows their steps and links, and a notification says when they're ready.
  const TECH_KINDS = {
    checklist: { title: "Initial Technical Checklist", hint: "14 technical checks into the checklist sheet (a tab for this site)" },
    initial: { title: "Initial Technical Stats", hint: "PageSpeed and Search Console Crawl Stats screenshots into a new Google Doc" },
    win: { title: "Technical Win [Monthly Report]", hint: "Today's screenshots next to the Initial Technical Stats ones, in a copy of that Doc" },
    leads: { title: "Leads report [Monthly Report]", hint: "The organic leads report from this client's recipe, as Word files" },
  };
  const JOB_TITLE = { ...TECH_KINDS, render: { title: "Rendering check" }, audit: { title: "SEO audit" } };
  // When a report was started (a job id starts with Date.now() in base 36), so two runs of the same report can be told apart.
  const jobWhen = (j) => { const t = Number(j.at) || parseInt(String(j.id || "").slice(0, 8), 36); if (!(t > 1.6e12 && t < 4e12)) return "";
    const d = new Date(t), today = d.toDateString() === new Date().toDateString();
    return ' <small class="rx-job-when" title="Started ' + esc(d.toLocaleString()) + '">' + esc((today ? "" : d.toLocaleDateString([], { month: "short", day: "numeric" }) + ", ") + d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })) + "</small>"; };
  const send = (msg) => chrome.runtime.sendMessage(msg).catch((e) => ({ ok: false, error: String((e && e.message) || e) }));
  const siteDomain = (u) => { try { return new URL(/^https?:/i.test(u) ? u : "https://" + u).hostname.replace(/^www\./, "").toLowerCase(); } catch (e) { return ""; } };
  function menu(btn, c) {
    const old = document.querySelector(".rx-menu");
    if (old) { old.remove(); return; }
    const m = document.createElement("div");
    m.className = "sd-sharemenu rx-menu";
    // Technical Win always needs the site's earlier Initial Technical Stats (a link or a Word file):
    // without it the "Initial" screenshots would be today's too. It's never edited - a copy is used.
    const iniBox = '<div class="rx-initial" hidden><small>Technical Win needs this site\'s <b>Initial Technical Stats</b> doc - its screenshots are the "Initial" ones. It isn\'t changed: a copy is used.</small>'
      + '<input type="text" class="rx-inidoc" placeholder="Paste the doc link, or type words to search Drive (e.g. the client\'s name)" />'
      + '<div class="rx-inilist"></div>'
      + '<small class="rx-inifound"></small>'
      + '<label class="rx-inifile">or attach the Word file <input type="file" accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document" /></label>'
      + '<label class="rx-lines"><input type="checkbox" checked /> Add the one-line summaries (e.g. "Overall, the mobile PageSpeed score rose from 56 / 100 to 94 / 100.")</label></div>';
    m.innerHTML = Object.entries(TECH_KINDS).map(([k, v]) => '<label class="rx-pick"><input type="checkbox" value="' + k + '" /><span><b>' + esc(v.title) + "</b><small>" + esc(v.hint) + "</small></span></label>" + (k === "win" ? iniBox : "")).join("")
      + '<button type="button" class="rx-wn"><b>What\x27s Next tasks from the technical audit…</b><small>Opens the What\x27s Next page for this client: one task per audit finding, reviewed, then into the workbook\x27s What\x27s Next tab</small></button>'
      + '<button type="button" class="rx-wn rx-audit"><b>SEO audit (every page)…</b><small>Reads the site\'s pages gently and checks titles, headings, links, images, schema, speed and AI search, then gives a Word report and an Excel list with suggested fixes</small></button>'
      + '<button type="button" class="rx-wn rx-render"><b>Rendering check (JavaScript on / off / Google)…</b><small>Pick pages (one of each kind, suggested for you), then get a Word file of the sections that are missing, faded or empty for Google, with side-by-side screenshots and fixes</small></button>'
      + '<div class="rx-go"><a href="#" class="rx-myfiles">⚙ My files</a><span class="rx-dest"></span><button type="button" class="primary" disabled>Export selected</button></div>'
      + '<div class="rx-my" hidden><small>Keep your own files? The checklist then goes into a tab in your sheet and the Leads report into a new tab under the client\'s tab in your doc. Initial Technical Stats and Technical Win are always their own docs in the reports folder, made the way the team\'s Python tool makes them. Your own tabs are never changed. Share them with <b class="rx-hubacct">the team hub\'s Google account</b> (Editor).</small>'
      + '<label>My reports doc <input type="url" class="rx-mydoc" placeholder="https://docs.google.com/document/d/…" /></label>'
      + '<label>My checklist sheet <input type="url" class="rx-mysheet" placeholder="https://docs.google.com/spreadsheets/d/…" /></label>'
      + '<div class="rx-mybtns"><span class="rx-mymsg"></span><button type="button" class="rx-mysave">Save</button></div></div>';
    btn.parentElement.appendChild(m);
    window.PcmSiteDetail.fitMenu(m);
    const off = (e) => { if (!m.contains(e.target) && e.target !== btn) { m.remove(); document.removeEventListener("mousedown", off, true); } };
    document.addEventListener("mousedown", off, true);
    m.querySelector(".rx-render").onclick = () => { m.remove(); document.removeEventListener("mousedown", off, true); if (window.PcmRenderCheck) window.PcmRenderCheck.open(c.site); };
    m.querySelector(".rx-audit").onclick = () => { m.remove(); document.removeEventListener("mousedown", off, true); if (window.PcmSiteAudit) window.PcmSiteAudit.open(c.site); };
    m.querySelector(".rx-wn:not(.rx-render):not(.rx-audit)").onclick = () => { m.remove(); document.removeEventListener("mousedown", off, true); if (window.PcmWhatsNext) window.PcmWhatsNext.open(c.site); };
    const go = m.querySelector(".rx-go button"), hint = m.querySelector(".rx-dest"), ini = m.querySelector(".rx-initial");
    // My files: someone's own reports doc / checklist sheet (this computer only).
    const myBox = m.querySelector(".rx-my"), dest = () => chrome.storage.local.get(["myReportsDoc", "myChecklistSheet"]).then((g) => {
      m.querySelector(".rx-mydoc").value = g.myReportsDoc || ""; m.querySelector(".rx-mysheet").value = g.myChecklistSheet || "";
      m.dataset.dest = g.myReportsDoc || g.myChecklistSheet ? "mine" : "team"; upd();
    }).catch(() => {});
    dest();
    m.querySelector(".rx-myfiles").onclick = (e) => { e.preventDefault(); myBox.hidden = !myBox.hidden; if (!myBox.hidden) myBox.scrollIntoView({ block: "nearest" }); };
    m.querySelector(".rx-mysave").onclick = async () => {
      const d = m.querySelector(".rx-mydoc").value.trim(), sh = m.querySelector(".rx-mysheet").value.trim(), say = m.querySelector(".rx-mymsg");
      if (d && !/docs\.google\.com\/document\/d\/[A-Za-z0-9_-]{20,}/.test(d)) { say.textContent = "That isn't a Google Docs link."; return; }
      if (sh && !/docs\.google\.com\/spreadsheets\/d\/[A-Za-z0-9_-]{20,}/.test(sh)) { say.textContent = "That isn't a Google Sheets link."; return; }
      await chrome.storage.local.set({ myReportsDoc: d, myChecklistSheet: sh });
      say.textContent = "Saved ✓"; dest();
    };
    const picked = () => [...m.querySelectorAll(".rx-pick input:checked")].map((x) => x.value);
    const iniDoc = m.querySelector(".rx-inidoc"), iniFile = m.querySelector(".rx-inifile input");
    // Pre-filled with the site's remembered Initial doc (the one given or made last time); it can be changed.
    send({ type: "TECH_CFG_GET" }).then(async (r) => {
      const mine = (await chrome.storage.local.get(["myReportsDoc", "myTechDocs"]).catch(() => ({})));
      const team = ((r && r.docs && r.docs[siteDomain(c.site.url)]) || {}).initial, own = mine.myReportsDoc && (mine.myTechDocs || {})[siteDomain(c.site.url)];
      if (!iniDoc.value) iniDoc.value = team ? "https://docs.google.com/document/d/" + team + "/edit" : own ? "https://docs.google.com/document/d/" + own.docId + "/edit?tab=" + own.tabId : ""; // a doc of its own first: only that can be copied
      if (r && r.account) m.querySelector(".rx-hubacct").textContent = r.account;
      if (iniDoc.value) m.querySelector(".rx-inifound").textContent = "The one used last time (change it if needed).";
      cfgDone = true; upd();
    });
    // Nothing remembered yet: look for it in Drive ("Initial Technical Stats" named for the client, or in its folder).
    let cfgDone = false, searched = false;
    const findInitial = async () => {
      if (searched || !cfgDone || iniDoc.value) return;
      searched = true;
      const note = m.querySelector(".rx-inifound");
      note.textContent = "Looking for it in Drive…";
      const f = await send({ type: "TECH_FIND_INITIAL", url: c.site.url, client: c.site.name || "" });
      if (!document.body.contains(m)) return;
      if (f && f.ok && f.found && !iniDoc.value) { iniDoc.value = f.url; note.textContent = "Found in Drive: “" + f.name + "” (" + f.where + "). Change it if it's the wrong one."; }
      else note.textContent = f && f.ok ? "Not found in Drive by itself - type words above to search Drive, paste its link or attach the file." : "Couldn't search Drive (" + ((f && f.error) || "no answer") + ") - paste its link or attach the file.";
      upd();
    };
    // Not a link: the words search Drive (the docs account's), results to pick from.
    let qT = 0, qN = 0;
    iniDoc.addEventListener("input", () => {
      clearTimeout(qT);
      const v = iniDoc.value.trim(), box = m.querySelector(".rx-inilist");
      if (/^https?:\/\//i.test(v) || v.length < 3) { box.innerHTML = ""; return; }
      qT = setTimeout(async () => {
        const n = ++qN;
        box.innerHTML = '<small>Searching Drive for “' + esc(v) + '”…</small>';
        const f = await send({ type: "TECH_FIND_INITIAL", url: c.site.url, client: c.site.name || "", query: v });
        if (n !== qN || !document.body.contains(m)) return;
        const list = (f && f.ok && f.list) || [];
        // An older team hub / data hub script answers without a list: say what to update instead of "nothing found".
        if (f && f.ok && !Array.isArray(f.list)) { box.innerHTML = "<small>Drive search needs the newer hub script: in Admin, update the team hub and the data hub of the account that makes the docs (version 2026-12-04a). Until then, paste the doc's link.</small>"; return; }
        box.innerHTML = !f || !f.ok ? "<small>Couldn't search Drive: " + esc((f && f.error) || "no answer") + (/wrong key/i.test((f && f.error) || "") ? " - the data hub's key doesn't match: Admin › Google data hubs › Copy updated script, paste it into that data hub, New version." : "") + "</small>"
          : list.length ? list.map((x) => '<button type="button" class="rx-inipick" data-url="' + esc(x.url) + '" title="' + esc(x.url) + '">📄 ' + esc(x.name) + " <small>" + esc(new Date(x.at).toLocaleDateString()) + "</small></button>").join("") : "<small>No Google Doc named like that.</small>";
        box.querySelectorAll(".rx-inipick").forEach((p) => { p.onclick = () => { iniDoc.value = p.dataset.url; box.innerHTML = ""; m.querySelector(".rx-inifound").textContent = "Picked: " + p.textContent.trim(); upd(); }; });
      }, 600);
    });
    const upd = () => {
      const p = picked(), needInit = p.includes("win");
      const hasInit = /\/document\/d\/[A-Za-z0-9_-]{20,}/.test(iniDoc.value) || !!(iniFile.files && iniFile.files.length);
      ini.hidden = !needInit;
      if (needInit) findInitial();
      ini.classList.toggle("missing", needInit && !hasInit);
      go.disabled = !p.length || (needInit && !hasInit);
      hint.textContent = (p.length ? p.length + " selected · " : "") + (m.dataset.dest === "mine" ? "to your files" : "to the team folder");
    };
    m.querySelectorAll("input").forEach((x) => { x.addEventListener("input", upd); x.addEventListener("change", upd); });
    go.onclick = async () => {
      const p = picked(), tech = p.filter((k) => k !== "leads");
      go.disabled = true;
      if (tech.length) {
        let initialFile = null;
        const file = tech.includes("win") && iniFile.files && iniFile.files[0];
        if (file) {
          if (file.size > 15 * 1048576) { hint.textContent = "That Word file is over 15 MB."; go.disabled = false; return; }
          const b64 = await new Promise((res) => { const fr = new FileReader(); fr.onload = () => res(String(fr.result).split(",")[1] || ""); fr.onerror = () => res(""); fr.readAsDataURL(file); });
          if (!b64) { hint.textContent = "Couldn't read that file."; go.disabled = false; return; }
          initialFile = { name: file.name, b64 };
        }
        const linesBox = m.querySelector(".rx-lines input");
        const r = await send({ type: "TECH_JOB_START", kinds: tech, url: c.site.url, site: c.site.name || "", initialDoc: tech.includes("win") && !file ? iniDoc.value.trim() : "", initialFile, lines: !linesBox || linesBox.checked });
        if (!r || !r.ok) { hint.textContent = (r && r.error) || "Couldn't start it."; go.disabled = false; return; }
        jobsShow();
      }
      m.remove(); document.removeEventListener("mousedown", off, true);
      if (p.includes("leads")) open(c);
    };
  }
  // The jobs card (Site monitor page): live from storage techJobs.
  let jobsEl = null;
  function jobsPaint(list) {
    const jobs = (list || []).filter((j) => j.state === "running" || Date.now() - (j.end || j.at) < 6 * 3600000);
    if (!jobs.length) { if (jobsEl) { jobsEl.remove(); jobsEl = null; } return; }
    if (!jobsEl) { jobsEl = document.createElement("div"); jobsEl.className = "rx-jobs"; document.body.appendChild(jobsEl); }
    const ic = (st) => (st === "run" ? '<i class="sm-spin"></i>' : st === "ok" ? "✓" : st === "skip" ? "–" : "✕");
    jobsEl.innerHTML = '<div class="rx-jobs-h"><b>Reports</b><button type="button" class="rx-jobs-min" title="Fold">' + (jobsEl.classList.contains("min") ? "▴" : "▾") + "</button></div>"
      + jobs.map((j) => '<div class="rx-job ' + j.state + '"><div class="rx-job-t"><b>' + esc(j.site || j.domain) + "</b> <small>" + esc(j.kinds.map((k) => (JOB_TITLE[k] || {}).title || k).join(" + ")) + "</small>" + jobWhen(j)
        + (j.state === "running" ? '<button type="button" class="rx-job-cancel" data-id="' + esc(j.id) + '" title="Stop this report">Cancel</button>' : '<button type="button" class="rx-job-x" data-id="' + esc(j.id) + '" title="Remove from this list">✕</button>') + "</div>"
        + (j.download ? '<div class="rx-job-dlrow"><button type="button" class="primary rx-job-dl" data-id="' + esc(j.id) + '" title="The report as a Word file (landscape), with the side-by-side screenshots">⬇ Download Word file</button><button type="button" class="rx-job-folder" data-id="' + esc(j.id) + '" title="Open the folder with the downloaded Word file selected">📂 Show in folder</button></div><small class="rx-job-dlmsg" hidden></small>' : "")
        + (j.audit ? '<div class="rx-job-dlrow"><button type="button" class="primary rx-au" data-do="docx" data-id="' + esc(j.id) + '" title="The report as a Word file">⬇ Word</button><button type="button" class="rx-au" data-do="xlsx" data-id="' + esc(j.id) + '" title="Every issue, link, page and suggestion as an Excel file">⬇ Excel</button><button type="button" class="rx-au" data-do="wn" data-id="' + esc(j.id) + '" title="Open What\'s Next for this site with the findings loaded, to review and add">➜ What\'s Next</button></div><small class="rx-job-dlmsg" hidden></small>' : "")
        + (j.state !== "running" && !j.kinds.includes("render") && (!j.kinds.includes("audit") || !j.audit) && j.steps.some((x) => x.st === "bad") ? '<button type="button" class="rx-job-retry" data-id="' + esc(j.id) + '" title="Run only the parts that failed again (the rest is kept)">↻ Retry</button>' : "")
        + (j.state !== "running" && j.kinds.includes("render") && Array.isArray(j.pages) && j.steps.some((x) => x.st === "bad") ? '<button type="button" class="rx-render-retry" data-id="' + esc(j.id) + '" title="Run the Rendering check again for the pages where something failed (this report stays until the new one is made)">↻ Retry</button>' : "")
        + j.steps.map((x) => '<div class="rx-step ' + x.st + '"><span>' + ic(x.st) + "</span>" + esc(x.label) + (x.note ? ' <small>- ' + esc(x.note) + "</small>" : "")
          + (x.st === "bad" && j.state !== "running" && j.kinds.includes("render") && renderPageOf(j, x) ? ' <button type="button" class="rx-render-retry" data-id="' + esc(j.id) + '" data-page="' + esc(renderPageOf(j, x).url) + '" title="Run this page again">↻</button>' : "")
          + (x.st === "bad" && x.part && (j.state !== "running" ? !j.cancelled : (j.retryable || []).includes(x.part)) ? ' <button type="button" class="rx-step-retry" data-id="' + esc(j.id) + '" data-part="' + esc(x.part) + '" data-live="' + (j.state === "running" ? "1" : "") + '" title="Try only this section again">↻</button>' : "") + "</div>").join("")
        + j.links.map((l) => '<a class="rx-job-link" href="' + esc(l.url) + '" target="_blank" rel="noopener">' + esc(l.label) + " ↗</a>").join("")
        + (j.state === "running" ? '<div class="rx-job-run">Running in the background - keep working; you\'ll get a notification.</div>' : "") + "</div>").join("");
    jobsEl.querySelector(".rx-jobs-min").onclick = () => { jobsEl.classList.toggle("min"); jobsPaint(list); };
    jobsEl.querySelectorAll(".rx-job-dl").forEach((x) => { x.onclick = async () => {
      x.disabled = true; const was = x.textContent; x.textContent = "Building the Word file…";
      try { await window.PcmRenderCheck.download(x.dataset.id); x.textContent = was; } catch (e) { x.textContent = String((e && e.message) || e); }
      x.disabled = false;
    }; });
    jobsEl.querySelectorAll(".rx-au").forEach((x) => { x.onclick = () => { const j = jobs.find((y) => y.id === x.dataset.id); if (j && window.PcmSiteAudit) window.PcmSiteAudit.run(x.dataset.do, j, x.closest(".rx-job")); }; });
    jobsEl.querySelectorAll(".rx-job-folder").forEach((x) => { x.onclick = async () => {
      const r = await window.PcmRenderCheck.showFile(x.dataset.id).catch(() => "");
      const note = x.closest(".rx-job").querySelector(".rx-job-dlmsg");
      if (note) { note.hidden = r === "shown"; note.textContent = r === "not-downloaded" ? "Download the Word file first; your downloads folder was opened." : r === "moved" ? "The file was moved or deleted; your downloads folder was opened." : ""; }
    }; });
    jobsEl.querySelectorAll(".rx-job-x").forEach((x) => { x.onclick = () => send({ type: "TECH_JOB_HIDE", id: x.dataset.id }); });
    jobsEl.querySelectorAll(".rx-step-retry").forEach((x) => { x.onclick = async () => {
      x.disabled = true;
      if (x.dataset.live) { const r = await send({ type: "TECH_STEP_RETRY", id: x.dataset.id, part: x.dataset.part }); if (!r || !r.ok) x.disabled = false; return; }
      const j = jobs.find((y) => y.id === x.dataset.id);
      if (!j) return;
      const r = await send({ type: "TECH_JOB_START", kinds: j.kinds, url: j.url, site: j.site, initialDoc: j.initialDoc || "", lines: j.lines !== false, retry: true, retryOf: j.id, only: x.dataset.part });
      if (r && r.ok) send({ type: "TECH_JOB_HIDE", id: j.id }); else x.disabled = false;
    }; });
    // Rendering check again: one page (a step's ↻) or every page that had a failed step (the job's Retry; all of them
    // when the failure isn't tied to a page). The old report is only taken off the list when every page runs again.
    jobsEl.querySelectorAll(".rx-render-retry").forEach((x) => { x.onclick = async () => {
      const j = jobs.find((y) => y.id === x.dataset.id); if (!j) return;
      const bad = j.steps.filter((y) => y.st === "bad").map((y) => renderPageOf(j, y));
      const pages = x.dataset.page ? j.pages.filter((p) => p.url === x.dataset.page) : bad.every(Boolean) ? j.pages.filter((p) => bad.includes(p)) : j.pages;
      if (!pages.length) return;
      x.disabled = true; const was = x.textContent; x.textContent = x.dataset.page ? "…" : "Starting…";
      const r = await send({ type: "RENDER_JOB_START", url: j.url, site: j.site, pages, rrt: j.rrt !== false, ai: j.ai || "" });
      if (r && r.ok) { if (pages.length === j.pages.length) send({ type: "TECH_JOB_HIDE", id: j.id }); else x.textContent = "✓"; } else { x.disabled = false; x.textContent = was; }
    }; });
    jobsEl.querySelectorAll(".rx-job-cancel").forEach((x) => { x.onclick = async () => { x.disabled = true; x.textContent = "Cancelling…"; const r = await send({ type: "TECH_JOB_CANCEL", id: x.dataset.id }); if (!r || !r.ok) { x.disabled = false; x.textContent = "Cancel"; } }; });
    jobsEl.querySelectorAll(".rx-job-retry").forEach((x) => { x.onclick = async () => {
      const j = jobs.find((y) => y.id === x.dataset.id);
      if (!j) return;
      x.disabled = true; x.textContent = "Starting…";
      const r = await send(j.kinds.includes("audit") ? { type: "AUDIT_JOB_START", url: j.url, site: j.site, max: j.max, ai: j.ai || "" } : { type: "TECH_JOB_START", kinds: j.kinds, url: j.url, site: j.site, initialDoc: j.initialDoc || "", lines: j.lines !== false, retry: true, retryOf: j.id });
      if (r && r.ok) send({ type: "TECH_JOB_HIDE", id: j.id }); else { x.disabled = false; x.textContent = "↻ Retry"; }
    }; });
  }
  // The page a Rendering check step is about: its label starts with the page's name ("Homepage (/): …").
  function renderPageOf(j, step) { return (j.pages || []).find((p) => String(step.label || "").startsWith(p.name + ":")) || null; }
  function jobsShow() { if (jobsEl) jobsEl.classList.remove("min"); chrome.storage.local.get("techJobs").then((g) => jobsPaint(g.techJobs)).catch(() => {}); }
  try {
    chrome.storage.local.get("techJobs").then((g) => jobsPaint(g.techJobs)).catch(() => {});
    chrome.storage.onChanged.addListener((ch, area) => { if (area === "local" && ch.techJobs) jobsPaint(ch.techJobs.newValue); });
  } catch (e) {}
  // Site monitor › Bulk reports: Initial Technical Stats or Technical Win for many sites at once - ticked from
  // the monitored list, or typed (one URL a line). Each becomes its own background job (they queue up, one
  // at a time); a Technical Win uses the site's Initial doc found in Drive, and a site without one is listed.
  function bulk() {
    const old = document.querySelector(".rx-bulk");
    if (old) { old.remove(); return; }
    const box = document.createElement("div");
    box.className = "rx-bulk card";
    box.innerHTML = '<div class="rx-bulk-h"><b>Bulk technical reports</b><button type="button" class="rx-bulk-x" title="Close">✕</button></div>'
      + '<div class="rx-bulk-kind"><label><input type="radio" name="rxbk" value="initial" checked> Initial Technical Stats</label><label><input type="radio" name="rxbk" value="win"> Technical Win [Monthly Report]</label></div>'
      + '<div class="rx-bulk-cols"><div><div class="rx-bulk-tools"><input type="search" class="rx-bulk-q" placeholder="Filter sites…"><label><input type="checkbox" class="rx-bulk-all"> All shown</label></div><div class="rx-bulk-list"><small>Loading the monitored sites…</small></div></div>'
      + '<div><small>or URLs, one a line</small><textarea class="rx-bulk-urls" rows="8" placeholder="https://example.com&#10;example.org"></textarea></div></div>'
      + '<div class="rx-bulk-go"><span class="rx-bulk-msg"></span><button type="button" class="primary rx-bulk-start">Start</button></div>';
    const anchor = document.getElementById("siteMonitorDiscoverHint");
    (anchor && anchor.parentNode ? anchor.parentNode : document.body).insertBefore(box, anchor || null);
    const $b = (s) => box.querySelector(s), say = (t) => { $b(".rx-bulk-msg").textContent = t; };
    $b(".rx-bulk-x").onclick = () => box.remove();
    let sites = [];
    chrome.storage.local.get("siteMonitorConfig").then((g) => {
      sites = ((g.siteMonitorConfig && g.siteMonitorConfig.sites) || []).filter((s) => s && /^https?:\/\//.test(s.url));
      paint();
    }).catch(() => { $b(".rx-bulk-list").innerHTML = "<small>Couldn't read the monitored sites.</small>"; });
    const paint = () => {
      const q = $b(".rx-bulk-q").value.trim().toLowerCase();
      const shown = sites.filter((s) => !q || (String(s.name || "") + " " + s.url).toLowerCase().includes(q));
      $b(".rx-bulk-list").innerHTML = shown.length ? shown.map((s) => '<label><input type="checkbox" value="' + esc(s.url) + '" data-name="' + esc(s.name || "") + '"> ' + esc(s.name || s.url) + ' <small>' + esc(s.url) + "</small></label>").join("") : "<small>No site matches.</small>";
    };
    $b(".rx-bulk-q").oninput = paint;
    $b(".rx-bulk-all").onchange = (e) => box.querySelectorAll(".rx-bulk-list input").forEach((x) => { x.checked = e.target.checked; });
    $b(".rx-bulk-start").onclick = async () => {
      const kind = (box.querySelector('input[name="rxbk"]:checked') || {}).value || "initial";
      const picked = [...box.querySelectorAll(".rx-bulk-list input:checked")].map((x) => ({ url: x.value, name: x.dataset.name }));
      const typed = $b(".rx-bulk-urls").value.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((l) => {
        const url = /^https?:\/\//i.test(l) ? l : "https://" + l;
        const known = sites.find((s) => s.url.replace(/\/+$/, "").toLowerCase() === url.replace(/\/+$/, "").toLowerCase());
        return { url, name: (known && known.name) || "" };
      });
      const list = [...new Map([...picked, ...typed].map((x) => [x.url.replace(/\/+$/, "").toLowerCase(), x])).values()];
      if (!list.length) { say("Tick some sites or type URLs."); return; }
      $b(".rx-bulk-start").disabled = true;
      let started = 0; const missing = [], failed = [];
      for (const s of list) {
        say((kind === "win" ? "Finding the Initial doc and starting " : "Starting ") + (started + missing.length + failed.length + 1) + " of " + list.length + "…");
        let initialDoc = "";
        if (kind === "win") {
          const f = await send({ type: "TECH_FIND_INITIAL", url: s.url, client: s.name || "" });
          if (!(f && f.ok && f.found)) { missing.push(s.name || s.url); continue; }
          initialDoc = f.url;
        }
        const r0 = await send({ type: "TECH_JOB_START", kinds: [kind], url: s.url, site: s.name || "", initialDoc });
        if (r0 && r0.ok) started++; else failed.push((s.name || s.url) + " (" + ((r0 && r0.error) || "no answer") + ")");
      }
      $b(".rx-bulk-start").disabled = false;
      say(started + " started (they run one after another - see the Reports card)." + (missing.length ? " No Initial Technical Stats doc found in Drive for: " + missing.join(", ") + " - do those one by one with the doc's link." : "") + (failed.length ? " Not started: " + failed.join(", ") + "." : ""));
      if (started) jobsShow();
    };
  }
  window.PcmReportExport = { open, close, build, check, recipeFor, withDelivered, BANNED, menu, bulk, _docx: docxBlob, winsBlob };
})();
