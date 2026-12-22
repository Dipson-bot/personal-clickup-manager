// What's Next creator (options › What's Next; also Site monitor › Export report ▾ › What's Next tasks):
// a technical audit (HTML and/or XLSX, uploaded or from Drive) becomes one "What's Next" task per finding,
// spread N a week from a chosen Monday. Output: the 21-column CSV the team's handoff defines, and/or the
// tasks written straight into the client workbook's What's Next tab (team hub › the data hub that can
// open the sheet). The pure parts below are also run by dev-tools/t_whats_next.js under Node.
(() => {
  "use strict";
  const HEADER = ["Date (Range)", "Task", "Category", "Priority", "Assignee", "Status", "Client Description", "Task Description", "Work File", "Task Type",
    "Start Date", "Due Date", "Estimated Time", "Completion Time", "Send?", "Edit?", "Delete?", "Sync?", "ClickUp Task ID", "Sent Status", "Log"];
  const ENT = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", middot: "·", rarr: "→", larr: "←", ndash: "–", mdash: "—", hellip: "…", rsquo: "’", lsquo: "‘", ldquo: "“", rdquo: "”", times: "×", pound: "£", euro: "€", bull: "•", laquo: "«", raquo: "»", deg: "°", copy: "©", reg: "®", trade: "™" };
  const unesc = (s) => String(s).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => e[0] === "#" ? String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : ENT[e.toLowerCase()] != null ? ENT[e.toLowerCase()] : m);
  // The handoff's CLEANING rules, in its order (tags out, entities twice, quotes, "<0.01" -> "under 0.01", <meta> -> meta).
  function clean(t) {
    t = String(t == null ? "" : t).replace(/<[^>]+>/g, "");
    t = unesc(unesc(t)).trim();
    t = t.replace(/"/g, "'").replace(/<a><\/a>/g, "a tags").replace(/<\s*(?=\d)/g, "under ").replace(/></g, "> <");
    return t.replace(/<([^<>]+)>/g, "$1");
  }
  // ---- Audit HTML: <div class="finding …"> cards (finding-id, finding-title, fld-label / fld-val pairs) ----
  function fromHtml(html, dept) {
    if (!/<div class="finding (?:high|med|low|crit|info)"/.test(String(html))) return fromRoadmap(html, dept);
    const out = [];
    for (const blk of String(html).split(/<div class="finding (?:high|med|low|crit|info)"/).slice(1)) {
      const id = (blk.match(/finding-id">([^<]+)</) || [])[1];
      if (!id) continue;
      const title = (blk.match(/finding-title">([\s\S]*?)\s*<div class="finding-meta"/) || [])[1] || "";
      const fld = (p) => (blk.match(new RegExp('fld-label">' + p + '[^<]*</div><div class="fld-val[^"]*">([\\s\\S]*?)</div></div>')) || [])[1] || "";
      const eff = clean(fld("Effort")).split("|")[0].trim() || clean((blk.match(/&middot; est ([^&<]+?) &middot;/) || [])[1] || "");
      out.push({ id: id.trim(), title: clean(title), ev: clean(fld("Evidence")), why: clean(fld("Why it matters")), fix: clean(fld("Fix")), est: eff });
    }
    return out;
  }
  // ---- A strategy / roadmap HTML (<div class="brief"> cards, each tagged with its areas: Local, On-page,
  // Off-page, Technical, Content, Design): the department's cards become tasks (Local counts as Off-Page, as in the
  // tabs); "all" keeps every card under its own department. The list's .skipped counts the others.
  const AREA = { loc: "Local", onp: "On-page", off: "Off-page", tec: "Technical", con: "Content", cnt: "Content", des: "Design" };
  const AREA_CAT = { tec: "Technical", onp: "On-Page", off: "Off-Page", loc: "Off-Page", con: "Content", cnt: "Content", des: "Design" };
  function fromRoadmap(html, dept) {
    const want = dept || "Technical";
    const out = []; out.skipped = 0; out.skippedAreas = {};
    const text = (h) => clean(String(h).replace(/<li[^>]*>/gi, "\n- ").replace(/<\/(p|li|ul|ol|tr)>/gi, "\n")).replace(/[ \t]+/g, " ").replace(/\s*\n\s*/g, "\n").replace(/^\n+|\n+$/g, "");
    for (const blk of String(html).split(/<div class="brief">/).slice(1)) {
      const body = blk.split(/<\/div>\s*(?:<div class="brief">|<h4 class="window"|<h2)/)[0];
      const h = body.match(/<h4[^>]*>([\s\S]*?)<\/h4>/);
      if (!h) continue;
      const areas = [...h[1].matchAll(/class="area ([a-z]+)"/g)].map((m) => m[1]);
      const cats = areas.map((a) => AREA_CAT[a]).filter(Boolean), cat = want === "all" ? cats[0] || "Technical" : cats.includes(want) ? want : "";
      if (!cat) { out.skipped++; areas.forEach((a) => { out.skippedAreas[AREA[a] || a] = 1; }); continue; }
      const head = clean(h[1].replace(/<span class="area[\s\S]*?<\/span>/g, ""));
      const n = (head.match(/^(\d+)\./) || [])[1] || String(out.length + 1);
      const rest = body.slice(h.index + h[0].length);
      const part = (label) => { const m = rest.match(new RegExp("<strong>" + label + "\\.?</strong>([\\s\\S]*?)(?=<p><strong>(?:Why|What we do|Measure)\\.?</strong>|$)")); return m ? text(m[1]) : ""; };
      const why = part("Why"), fix = part("What we do") || (!why ? text(rest) : ""), measure = part("Measure");
      out.push({ id: "R-" + n, title: head.replace(/^\d+\.\s*/, "").trim(), ev: why, why: measure ? "Measure: " + measure : "", fix, est: "", cat });
    }
    return out;
  }
  // ---- A strategy tab (Google Sheet): a header row with Task(s) and Department, and usually Pre-Description, Sub-Tasks
  // and Priority. The department's rows become tasks; a row's real sub-tasks (one a line) each become a task, while
  // notes like "1 Task Should be Fine" or "Per Blog as Task" don't. "Dev" rows are Developer work under Technical.
  // Text after the known columns (e.g. "client response: no") is listed in the review's notes.
  const STRAT_NOTE = /task should be fine|^per\b.*\btask\b|\bas (?:a )?task\b|^probably\b|^\d+\s+tasks?\b/i;
  const STRAT_DEPT = [[/\bdev/i, "Developer"], [/on[- ]?page/i, "On-Page"], [/off[- ]?page|\blocal\b|\bgbp\b|citation/i, "Off-Page"], [/technical|\btech\b/i, "Technical"], [/content/i, "Content"], [/design/i, "Design"]];
  function fromStrategy(rows, dept) {
    const want = dept || "Technical", n = (v) => String(v == null ? "" : v).toLowerCase().replace(/[^a-z0-9]/g, "").replace(/s$/, "");
    const out = []; out.skipped = 0; out.skippedAreas = {}; out.extra = [];
    const hi = (rows || []).findIndex((r) => r && r.some((v) => n(v) === "task") && r.some((v) => n(v) === "department"));
    if (hi < 0) return out;
    const H = rows[hi].map(n), ti = H.indexOf("task"), di = H.indexOf("department"), pi = H.findIndex((h) => /^(pre)?description/.test(h)), si = H.findIndex((h) => /^subtask/.test(h)), ri = H.indexOf("priority");
    const last = Math.max(ti, di, pi, si, ri);
    rows.slice(hi + 1).forEach((r, i) => {
      const title = clean((r || [])[ti]); if (!title) return;
      const dt = String(r[di] || ""), cats = STRAT_DEPT.filter((x) => x[0].test(dt)).map((x) => x[1]);
      const hit = want === "all" ? cats.length > 0 : cats.includes(want) || (want === "Technical" && cats.includes("Developer"));
      if (!hit) { out.skipped++; (cats.length ? cats : ["no department"]).forEach((c) => { out.skippedAreas[c] = 1; }); return; }
      const cat = want === "all" ? cats[0] : want === "Technical" && !cats.includes("Technical") ? "Developer" : want;
      const pre = pi >= 0 ? clean(r[pi]) : "", pri = ri >= 0 ? clean(r[ri]) : "", note = r.slice(last + 1).map(clean).filter(Boolean).join(" ");
      if (note) out.extra.push(title + " - " + note);
      const subs = si >= 0 ? String(r[si] || "").split(/\n+/).map(clean).filter((x) => x && !STRAT_NOTE.test(x)) : [];
      const base = { why: "", fix: "", est: "", cat, plain: true, pri };
      if (subs.length > 1) subs.forEach((s, k) => out.push({ ...base, id: "S-" + (i + 1) + "." + (k + 1), title: s, ev: title + (pre ? ": " + pre : "") }));
      else out.push({ ...base, id: "S-" + (i + 1), title, ev: pre + (subs.length ? (pre ? "\n\n" : "") + "Sub-task: " + subs[0] : "") });
    });
    return out;
  }
  // ---- Audit XLSX / a Google Sheet's values: the "Findings" sheet, header row = the one with "ID" ----
  function fromTable(rows) {
    const hi = rows.findIndex((r) => r && r.some((v) => String(v == null ? "" : v).trim() === "ID"));
    if (hi < 0) return [];
    const col = {};
    rows[hi].forEach((v, j) => { if (v != null && String(v).trim()) col[String(v).trim()] = j; });
    const g = (r, k) => (k in col && r[col[k]] != null ? clean(r[col[k]]) : "");
    return rows.slice(hi + 1).filter((r) => r && /^[A-Z]{1,4}-\d+$/.test(String(r[col.ID] == null ? "" : r[col.ID]).trim()))
      .map((r) => ({ id: String(r[col.ID]).trim(), title: g(r, "Finding"), ev: g(r, "Evidence"), why: g(r, "Why it matters"), fix: g(r, "Fix"), est: g(r, "Est") }));
  }
  const xmlText = (s) => unesc(String(s).replace(/<[^>]+>/g, ""));
  const colIdx = (ref) => { let n = 0; for (const ch of String(ref).replace(/\d+/g, "")) n = n * 26 + ch.charCodeAt(0) - 64; return n - 1; };
  // One sheet of an .xlsx as rows of strings (shared + inline strings, numbers as written).
  async function xlsxSheet(buffer, unzip, want) {
    const files = await unzip(buffer), dec = new TextDecoder("utf-8"), f = (p) => { const x = files.find((e) => e.path === p); return x ? dec.decode(x.data) : ""; };
    const ss = [...f("xl/sharedStrings.xml").matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => [...m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((t) => unesc(t[1])).join(""));
    const rels = {}; for (const m of f("xl/_rels/workbook.xml.rels").matchAll(/<Relationship [^>]*Id="([^"]+)"[^>]*Target="([^"]+)"/g)) rels[m[1]] = m[2];
    for (const m of f("xl/_rels/workbook.xml.rels").matchAll(/<Relationship [^>]*Target="([^"]+)"[^>]*Id="([^"]+)"/g)) rels[m[2]] = m[1];
    const sheets = [...f("xl/workbook.xml").matchAll(/<sheet [^>]*name="([^"]+)"[^>]*r:id="([^"]+)"/g)].map((m) => ({ name: unesc(m[1]), path: "xl/" + String(rels[m[2]] || "").replace(/^\/?xl\//, "") }));
    const sh = sheets.find((s) => s.name.trim().toLowerCase() === want.toLowerCase()) || null;
    if (!sh) return null;
    const rows = [];
    for (const rm of f(sh.path).matchAll(/<row [^>]*r="(\d+)"[^>]*>([\s\S]*?)<\/row>/g)) {
      const r = [];
      for (const cm of rm[2].matchAll(/<c ([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const ref = (cm[1].match(/r="([A-Z]+\d+)"/) || [])[1], t = (cm[1].match(/t="([^"]+)"/) || [])[1], body = cm[2] || "";
        const v = (body.match(/<v>([\s\S]*?)<\/v>/) || [])[1];
        r[colIdx(ref)] = t === "s" ? ss[Number(v)] : t === "inlineStr" ? xmlText((body.match(/<is>([\s\S]*?)<\/is>/) || [])[1] || "") : v == null ? "" : unesc(v);
      }
      rows[Number(rm[1]) - 1] = r;
    }
    return Array.from(rows, (r) => r || []);
  }
  // ---- Estimated Time in the sheet's style (30m, 1h 30m): hours/days/half-day, ranges -> midpoint, size codes ----
  const SIZE = { xs: 0.75, low: 1.5, s: 1.5, m: 3, med: 3, medium: 3, l: 6, xl: 12 };
  const fmtH = (h) => { const q = Math.round(h * 4) / 4, H = Math.floor(q), M = Math.round((q - H) * 60); return (H ? H + "h" : "") + (H && M ? " " : "") + (M ? M + "m" : "") || ""; };
  function estimate(raw) {
    const s = String(raw || "").toLowerCase().replace(/[–—]/g, "-").trim();
    if (!s) return { v: "", note: "no estimate in the audit" };
    let m, h = null, how = "";
    if (/half[ -]?day/.test(s)) { h = 4; how = "half-day = 4h"; }
    else if ((m = s.match(/(\d+(?:\.\d+)?)\s*-\s*(\d+(?:\.\d+)?)\s*days?\b/))) { h = (Number(m[1]) + Number(m[2])) / 2 * 8; how = "range of days -> midpoint at 8h a day"; }
    else if ((m = s.match(/(\d+(?:\.\d+)?)\s*days?\b/))) { h = Number(m[1]) * 8; how = "8h a day"; }
    else if ((m = s.match(/(\d+(?:\.\d+)?)\s*-\s*(\d+(?:\.\d+)?)\s*h/))) { h = (Number(m[1]) + Number(m[2])) / 2; how = "range -> midpoint"; }
    else if ((m = s.match(/(\d+(?:\.\d+)?)\s*h/))) { h = Number(m[1]); how = h % 1 ? "decimal hours" : ""; }
    else if ((m = s.match(/(\d+)\s*m(?:in)?\b/))) { h = Number(m[1]) / 60; }
    else {
      const vals = s.split(/[^a-z]+/).filter((w) => w in SIZE).map((w) => SIZE[w]);
      if (vals.length) { h = (Math.min(...vals) + Math.max(...vals)) / 2; how = "size code" + (vals.length > 1 ? " range -> midpoint" : "") + " (S/Low 1h 30m, M 3h, L 6h)"; }
    }
    if (h == null || !(h > 0)) return { v: "", note: "estimate '" + raw + "' not understood - left empty" };
    const v = fmtH(h);
    return { v, note: how ? "'" + raw + "' -> " + v + " (" + how + ")" : "" };
  }
  // ---- Task Type: "Technical To Dev" when a developer has to change code or server config ----
  const DEV = /schema|json-?ld|structured data|markup|hreflang|template|theme|plugin|\bcode\b|server|\bcdn\b|cach|header|\bwaf\b|robots\.txt|llms\.txt|sitemap\.xml|sitemap file|redirect|aria|button name|form label|label|skip link|render-blocking|lazy|defer|inline (?:css|style)|externalis|\bfilter\b|shortcode|<?h1>?\b|\bsvg|tel:|endpoint|wp-json|readme\.html|license\.txt|security|strict-transport|htaccess|nginx|elementor|@id|@graph|sameas|areaserved|alternatename|additionaltype/i;
  const ADMIN = /meta description|title tag|resubmit|search console|settings? toggle|alt text|media library|popup|assign(?:ing)? an author|body copy|page copy/i;
  function taskType(f) {
    const txt = (f.title + " " + f.fix).replace(/\bplugin(?:'s)? settings?\b/gi, "settings"), dev = DEV.test(txt), admin = ADMIN.test(txt);
    return { dev: dev || (!admin && DEV.test(f.ev)), borderline: dev && admin };
  }
  // ---- Weeks: N tasks a week from the first Monday; labels like the tab's ("December 7 - 11", "Nov 30 - Dec 4") ----
  const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  const monday = (d) => { const x = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 12); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return x; };
  const ymd = (d) => d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  function weekLabel(mon) {
    const fri = new Date(mon); fri.setDate(fri.getDate() + 4);
    return mon.getMonth() === fri.getMonth() ? MONTHS[mon.getMonth()] + " " + mon.getDate() + " - " + fri.getDate()
      : MONTHS[mon.getMonth()].slice(0, 3) + " " + mon.getDate() + " - " + MONTHS[fri.getMonth()].slice(0, 3) + " " + fri.getDate();
  }
  function weeks(n, perWeek, firstDay) {
    const m0 = monday(firstDay), out = [];
    for (let i = 0; i < n; i++) {
      const w = Math.floor(i / Math.max(1, perWeek)), mon = new Date(m0); mon.setDate(mon.getDate() + 7 * w);
      const fri = new Date(mon); fri.setDate(fri.getDate() + 4);
      out.push({ label: weekLabel(mon), start: ymd(mon), due: ymd(fri) });
    }
    return out;
  }
  // ---- The rows: Task Description / Work File templates exactly as the handoff gives them ----
  const taskDesc = (f) => f.plain ? 'Pre Description: "' + f.ev + '"\n\nPre File: ""' : 'Pre Description: "Evidence: ' + f.ev + "\n\nImpact: " + f.why + "\n\nFix: " + f.fix + '"\n\nPre File: ""';
  const WORK_FILE = 'Description: ""\n\nFile: ""';
  const csvCell = (v) => { const s = String(v == null ? "" : v); return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  // The handoff CSV: only Task, Client Description, Task Description, Work File, Task Type, Estimated Time.
  const catOf = (t) => (t.category != null ? t.category : "Technical"); // the What's Next Category column; technical audit tasks are "Technical"
  function toCsv(tasks) {
    const lines = [HEADER.map(csvCell).join(",")];
    for (const t of tasks) {
      const row = HEADER.map(() => "");
      row[1] = t.task; row[2] = catOf(t); row[6] = cdOf(t); row[7] = t.desc; row[8] = WORK_FILE; row[9] = t.dev ? "Technical To Dev" : ""; row[12] = t.est;
      lines.push(row.map(csvCell).join(","));
    }
    return "﻿" + lines.join("\n") + "\n";
  }
  // ---- Client Description rules (the AI's text is checked, not trusted) ----
  const JARGON = /json-?ld|canonical|hreflang|schema|aria|\blcp\b|\bdom\b|@id|@graph|wp-json|ttfb|\bcwv\b/i;
  function clientOk(s) {
    const t = String(s || "").trim();
    if (!t || t.length > 600) return "empty or too long";
    if (!/\bwe (?:should|need to)\b/i.test(t)) return "no 'We should' / 'We need to'";
    if (/\bwill\b|\bwe'll\b|\bgoing to\b/i.test(t)) return "future tense";
    if (/\bclients?\b|\bcustomers?\b/i.test(t)) return "says client/customer";
    if (JARGON.test(t)) return "jargon";
    if (/\b[A-Z]{1,4}-\d+\b/.test(t)) return "internal ID";
    return "";
  }
  const PROMPT = "You write one short plain-English note for a business owner about a problem on their own website, from a technical SEO finding.\n"
    + "Rules: 1 to 3 sentences. First say the problem in present tense, then the action worded 'We should ...' or 'We need to ...'. Never use 'will' or any future tense. "
    + "No jargon: never write JSON-LD, schema, canonical, hreflang, ARIA, LCP, DOM, TTFB - say what it is instead ('hidden data we give Google', 'page trail', 'screen readers', 'how fast the page loads'). "
    + "Write as the business ('our website', 'our pages'). Never mention a person's name, a severity, an ID, or the words client or customer. Keep key numbers that make it concrete. Answer with the note only.\n"
    + "Example: 'The price expiry date in our product data is only 10 days away, so Google may soon treat our prices as out of date. We should make the expiry date renew automatically.'";
  async function aiSession() {
    if (typeof LanguageModel === "undefined") throw new Error("Chrome's built-in AI isn't available in this browser");
    const opts = { expectedInputs: [{ type: "text", languages: ["en"] }], expectedOutputs: [{ type: "text", languages: ["en"] }] };
    const a = await LanguageModel.availability(opts);
    if (a === "unavailable") throw new Error("Chrome's built-in AI isn't available on this computer");
    return LanguageModel.create({ ...opts, pcmTask: "write", initialPrompts: [{ role: "system", content: PROMPT }] });
  }
  async function clientDesc(session, f) {
    const ask = "Finding: " + f.title + "\nEvidence: " + f.ev.slice(0, 1500) + "\nWhy it matters: " + f.why.slice(0, 800) + "\nFix: " + f.fix.slice(0, 800);
    let why = "";
    for (let i = 0; i < 2; i++) {
      const s = await session.clone().then((c) => c.prompt(i ? ask + "\n\nYour last answer broke a rule (" + why + "). Write it again following every rule." : ask)).catch(() => "");
      const t = String(s || "").replace(/^["'\s]+|["'\s]+$/g, "").replace(/"/g, "'").replace(/\s+/g, " ").trim();
      why = clientOk(t);
      if (!why) return { text: t, note: "" };
    }
    return { text: "", note: "Client Description left empty (" + why + ")" };
  }
  // Findings -> tasks (with weeks), plus the notes the final summary lists.
  function buildTasks(findings, o) {
    const wk = weeks(findings.length, o.perWeek, o.first), notes = [];
    const tasks = findings.map((f, i) => {
      const e = estimate(f.est), cat0 = f.cat || (o.dept && o.dept !== "all" ? o.dept : "Technical"), tech = cat0 === "Technical" && !f.plain, tt = tech ? taskType(f) : { dev: false };
      if (e.note) notes.push(f.id + ": " + e.note);
      if (tt.borderline) notes.push(f.id + ": part code, part dashboard work - marked Developer (Technical To Dev)");
      // Task Type and Client Description start unticked (made, not sent): tick them in the review to send them.
      return { id: f.id, task: f.title, client: "", noCd: true, ...(f.pri && PRIORITIES.includes(f.pri) ? { priority: f.pri } : {}), desc: taskDesc(f), dev: false, category: tt.dev ? "Developer" : cat0, est: e.v, week: wk[i] };
    });
    return { tasks, notes };
  }
  // ---- Clients: names match loosely (case, spaces, punctuation, a plural "s" don't matter) ----
  const cnorm = (s) => String(s == null ? "" : s).toLowerCase().replace(/[^a-z0-9]/g, "").replace(/s$/, "");
  const SHEET_RE = /docs\.google\.com\/spreadsheets\/d\/[A-Za-z0-9_-]{20,}/;
  // The "all clients' What's Next tabs" sheet -> [{ name, link }]. Header row = the one naming a client column.
  function parseClientSheet(values, links) {
    values = values || []; links = links || [];
    const cell = (r, j) => String((values[r] || [])[j] == null ? "" : values[r][j]).trim();
    const lnk = (r, j) => { const u = String((links[r] || [])[j] || ""); return SHEET_RE.test(u) ? u : SHEET_RE.test(cell(r, j)) ? cell(r, j) : ""; };
    let hr = -1, cc = -1, lc = -1, sc = -1;
    for (let r = 0; r < Math.min(6, values.length) && hr < 0; r++) {
      (values[r] || []).forEach((v, j) => { const k = cnorm(v); if (cc < 0 && /client|name|site|business|project/.test(k) && !/staging|original|link|url/.test(k)) cc = j; });
      if (cc >= 0) {
        hr = r; const row = (values[r] || []).map(cnorm);
        row.forEach((k, j) => { if (sc < 0 && j !== cc && /staging/.test(k)) sc = j; });
        row.forEach((k, j) => { if (lc < 0 && j !== cc && j !== sc && /original/.test(k)) lc = j; });
        row.forEach((k, j) => { if (lc < 0 && j !== cc && j !== sc && /whatsnext|whatnext|link|url|tab|sheet|workbook/.test(k)) lc = j; });
      }
    }
    if (hr < 0) { hr = -1; cc = 0; }
    const out = [], seen = {};
    for (let r = hr + 1; r < values.length; r++) {
      const name = cell(r, cc);
      if (!name || SHEET_RE.test(name)) continue;
      let link = lc >= 0 ? lnk(r, lc) : "";
      if (!link) link = lnk(r, cc); // a hyperlinked client name
      if (!link) for (let j = 0; j < (values[r] || []).length && !link; j++) if (j !== sc) link = lnk(r, j);
      if (!link || seen[cnorm(name)]) continue;
      seen[cnorm(name)] = 1; out.push(sc >= 0 && lnk(r, sc) ? { name, link, staging: lnk(r, sc) } : { name, link });
    }
    return out;
  }
  // An audit file name -> the client it belongs to (the longest client name or domain found in it).
  function matchClient(fileName, clients) {
    const f = String(fileName || "").toLowerCase().replace(/\.(html?|xlsx)$/, "").replace(/[^a-z0-9]/g, "");
    let best = null, len = 0;
    for (const c of clients || []) {
      for (const s of [cnorm(c.name), String(c.name || "").toLowerCase().replace(/[^a-z0-9]/g, ""), String(c.dom || "").replace(/\.[a-z.]+$/, "").replace(/[^a-z0-9]/g, "")]) {
        if (s.length >= 4 && f.includes(s) && s.length > len) { best = c; len = s.length; }
      }
    }
    return best;
  }
  const hash = (s) => { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0; return (h >>> 0).toString(36); };
  const aiKey = (f) => hash(f.title + "\n" + f.fix + "\n" + String(f.ev).slice(0, 300));
  // A cached task -> the row the team hub writes (every column it fills).
  // A cached task -> the row the team hub writes (every column it fills).
  const cdOf = (t) => (t.noCd ? "" : t.client || "");
  const fillRow = (t) => ({ week: t.week, cells: { "task": t.task, "category": catOf(t), "priority": t.priority || "Normal", "assignee": t.asg || "", "status": t.status || "To Do", "client description": cdOf(t), "task description": t.desc, "work file": WORK_FILE, "task type": t.dev ? "Technical To Dev" : "", "estimated time": t.est } });
  // What must be there before a fill: problems stop it, gaps only warn. Left-out tasks don't count.
  function checkJob(job) {
    const stop = [], warn = [], list = job.tasks.filter((t) => !t.skip);
    if (!SHEET_RE.test(job.sheet || "")) stop.push("the sheet link is missing");
    else if (job.tabs && job.gid == null) stop.push("pick the tab to fill");
    if (!job.tasks.length) stop.push("there are no tasks"); else if (!list.length) stop.push("every task is left out");
    job.tasks.forEach((t, i) => { if (t.skip) return; if (!String(t.task || "").trim()) stop.push("task " + (i + 1) + " has no name"); if (!t.week || !t.week.start) stop.push("task " + (i + 1) + " has no week"); });
    const noDesc = list.filter((t) => !t.noCd && !String(t.client || "").trim()).length, noEst = list.filter((t) => !String(t.est || "").trim()).length, noAsg = list.filter((t) => !t.asg).length;
    if (noDesc) warn.push(noDesc + " without a Client Description");
    if (noEst) warn.push(noEst + " without an estimate");
    if (noAsg) warn.push(noAsg + " without an assignee");
    return { stop, warn };
  }
  // ---- Which tab of the sheet: one sheet can hold a tab per client ("Bolt Elec", "Zed HC") ----
  const initials = (s) => { const w = String(s || "").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean); return w.length > 1 ? w[0] + w.slice(1).map((x) => x[0]).join("") : ""; };
  const domStem = (d) => String(d || "").toLowerCase().replace(/^www\./, "").replace(/\.[a-z.]+$/, "").replace(/[^a-z0-9]/g, "");
  function tabScore(tabName, client, dom) {
    const t = cnorm(tabName), c = cnorm(client), d = domStem(dom);
    if (t.length < 3) return 0;
    if (t === c || (d && t === d)) return 100;
    if (t === initials(client)) return 80; // "Zed HC" = Zed Heating Co
    const hit = (a, b) => a.length >= 4 && b.length >= 4 && (a.includes(b) || b.includes(a));
    if (hit(t, c) || (d && hit(t, d))) return 40 + Math.min(t.length, 40);
    return 0;
  }
  // tabs = [{ name, gid, task }] (task = the tab has a Task header). A tab named like the client wins,
  // then the tab in the link, then a "What's next" tab. how = "name" | "link" | "whatsnext" | "".
  function pickTab(tabs, client, dom, gid) {
    const ok = (tabs || []).filter((t) => t.task);
    let best = null, bs = 0;
    for (const t of ok) { const s = tabScore(t.name, client, dom); if (s > bs) { bs = s; best = t; } }
    if (best) return { tab: best, how: "name" };
    const g = gid != null && ok.find((t) => String(t.gid) === String(gid));
    if (g) return { tab: g, how: "link" };
    const w = ok.find((t) => /what'?s?\s*next/i.test(t.name));
    return w ? { tab: w, how: "whatsnext" } : { tab: null, how: "" };
  }
  // ---- Follow the original's "Whats next" tab by its NAME: the team archives a week by renaming the tab
  // ("Whats next dec 7") and duplicating a fresh "Whats next", so the gid saved in the link goes stale. ----
  const isWn = (n) => /^whats?next$/.test(String(n || "").toLowerCase().replace(/[^a-z]/g, ""));
  // known = { gid, name } from the last time. Returns the tab, how it was found, notes for the user, and
  // relink = the saved link should now point at another tab.
  function trackTab(tabs, client, dom, linkGid, known) {
    const all = tabs || [], ok = all.filter((t) => t.task), same = (a, b) => a != null && b != null && String(a) === String(b);
    const linkTab = linkGid != null ? all.find((t) => same(t.gid, linkGid)) : null, exact = ok.filter((t) => isWn(t.name));
    let tab = null, how = "";
    if (exact.length) { tab = exact.find((t) => linkTab && same(t.gid, linkTab.gid)) || exact[0]; how = "whatsnext"; }
    else { const p = pickTab(ok, client, dom, linkGid); tab = p.tab; how = p.how; }
    const notes = [];
    if (exact.length > 1) notes.push(exact.length + " tabs are called Whats next (" + exact.map((t) => "'" + t.name + "'").join(", ") + ") - using '" + tab.name + "'. Rename or delete the extra one.");
    if (tab && linkGid != null && !same(tab.gid, linkGid)) notes.push(linkTab ? "The saved link pointed at '" + linkTab.name + "' - it was renamed or duplicated from Whats next. Now using '" + tab.name + "'; the link is updated." : "The tab in the saved link no longer exists (deleted?). Now using '" + tab.name + "'; the link is updated.");
    else if (tab && known && same(known.gid, tab.gid) && known.name && known.name !== tab.name) notes.push("The tab was renamed from '" + known.name + "' to '" + tab.name + "'.");
    if (tab && !exact.length && how !== "name") notes.push("No tab is called Whats next any more - using '" + tab.name + "'. If the original was renamed or moved, check the link.");
    if (!tab) notes.push("No Whats next tab (with a Task column) found in the original - update the link.");
    return { tab, how, notes, relink: !!tab && !same(tab.gid, linkGid) };
  }
  // ---- Task list edits in the review (pure, tested) ----
  const weekOf = (d) => weeks(1, 1, d)[0];
  function moveTo(tasks, idx, d) { const wk = weekOf(d); idx.forEach((i) => { tasks[i].week = { ...wk }; }); return wk; }
  const dropTasks = (tasks, idx) => { const s = new Set(idx); return tasks.filter((_, i) => !s.has(i)); };
  function dupTasks(tasks, idx) { const out = []; tasks.forEach((t, i) => { out.push(t); if (idx.includes(i)) out.push({ ...JSON.parse(JSON.stringify(t)), id: t.id ? t.id + "-copy" : "", task: t.task + " (copy)" }); }); return out; }
  const blankTask = (week, asg) => ({ id: "", task: "", client: "", desc: taskDesc({ ev: "", why: "", fix: "" }), dev: false, est: "", week: { ...week }, asg: asg || "", priority: "Normal", status: "To Do" });
  const addDays = (ymdS, n) => { const d = new Date(ymdS + "T12:00:00"); d.setDate(d.getDate() + n); return d; };
  const sortByWeek = (tasks) => tasks.sort((a, b) => String(a.week.start).localeCompare(String(b.week.start))); // stable: order inside a week kept
  // The weeks used, made back to back from the first one (Dec 7, Dec 21, Jan 4 -> Dec 7, Dec 14, Dec 21). Returns how many tasks moved.
  function closeGaps(tasks) {
    const starts = [...new Set(tasks.map((t) => t.week.start))].sort(); if (!starts.length) return 0;
    const map = {}; starts.forEach((s, i) => { map[s] = weekOf(addDays(starts[0], 7 * i)); });
    let n = 0; tasks.forEach((t) => { const wk = map[t.week.start]; if (wk.start !== t.week.start) { t.week = { ...wk }; n++; } });
    return n;
  }
  // Drag and drop: task "from" goes into "week", before task "before" (null = the end of that week).
  function dragTo(tasks, from, before, week) {
    const t = { ...tasks[from], week: { ...week } }, rest = tasks.filter((_, i) => i !== from), bt = before == null ? null : tasks[before];
    let at = bt ? rest.indexOf(bt) : -1;
    if (at < 0) { at = rest.length; for (let i = rest.length - 1; i >= 0; i--) { if (rest[i].week.start <= week.start) { at = i + 1; break; } if (i === 0) at = 0; } }
    rest.splice(at, 0, t); return sortByWeek(rest);
  }
  // The tasks already in the original tab (read only): a week label ("December 7 - 11") starts a block, each row with
  // a Task belongs to it. near = a Date the weeks are close to (sets the year).
  function parseOrig(values, near) {
    const v = values || [], nk = (x) => String(x || "").toLowerCase().replace(/[^a-z0-9]/g, "");
    let hr = -1; for (let r = 0; r < Math.min(8, v.length); r++) if ((v[r] || []).some((c) => nk(c) === "task")) { hr = r; break; }
    if (hr < 0) return [];
    const col = {}; v[hr].forEach((c, j) => { const x = nk(c); if (x && !(x in col)) col[x] = j; });
    const cD = col.daterange != null ? col.daterange : col.date != null ? col.date : col.week, cT = col.task;
    if (cD == null) return [];
    const cell = (r, c) => (c == null ? "" : String((v[r] || [])[c] == null ? "" : v[r][c]).trim());
    const M = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"], n0 = near ? near.getTime() : Date.now();
    const out = []; let wk = null;
    for (let r = hr + 1; r < v.length; r++) {
      const m = cell(r, cD).match(/^([A-Za-z]{3,9})\.?\s+(\d{1,2})\s*[-–]\s*(?:[A-Za-z]{3,9}\.?\s+)?\d{1,2}\b/);
      if (m && M.indexOf(m[1].slice(0, 3).toLowerCase()) >= 0) {
        const mi = M.indexOf(m[1].slice(0, 3).toLowerCase()), y0 = new Date(n0).getFullYear();
        const d = [y0 - 1, y0, y0 + 1].map((y) => new Date(y, mi, Number(m[2]), 12)).sort((a, b) => Math.abs(a - n0) - Math.abs(b - n0))[0];
        wk = weekOf(d);
      }
      const task = cell(r, cT);
      if (wk && task) out.push({ week: { ...wk }, task, asg: cell(r, col.assignee), status: cell(r, col.status), priority: cell(r, col.priority), category: cell(r, col.category), est: cell(r, col.estimatedtime != null ? col.estimatedtime : col.estimate) });
    }
    return out;
  }
  // The What's Next tabs' own chip options (the hub also matches each value to the tab's chip spelling).
  const DEPTS = [["Technical", "Technical"], ["On-Page", "On-Page"], ["Off-Page", "Off-Page & Local"], ["Content", "Content"], ["Design", "Design"], ["all", "All departments"]];
  const DEPT_HINT = { Technical: "Audit findings become Technical tasks; ones a developer has to change code for become Developer (Task Type Technical To Dev).", "On-Page": "Only the On-Page items of a strategy file; an audit's findings all become On-Page tasks.", "Off-Page": "Off-Page and Local items (citations, GBP posts, link building) become Off-Page tasks.", Content: "Only the Content items of a strategy file; an audit's findings all become Content tasks.", Design: "Only the Design items of a strategy file; an audit's findings all become Design tasks.", all: "Every item of a strategy file, each under its own department (Local goes to Off-Page). Audit findings become Technical." };
  const deptNow = () => { const r = root && root.querySelector('input[name="wnDept"]:checked'); return r ? r.value : "Technical"; };
  const CATEGORIES = ["On-Page", "Off-Page", "Technical", "Developer", "Design", "Content", "Analysis"], PRIORITIES = ["Urgent", "High", "Normal", "Low"], STATUSES = ["To Do", "Today's Plan", "In Progress", "Revision", "Review", "Roadblock", "Implemented - Need Review", "Ready To Implement", "Complete", "Rollover"];
  const gidOf = (u) => (String(u || "").match(/[#&?]gid=(\d+)/) || [])[1];
  const withGid = (u, gid) => String(u || "").replace(/#.*$/, "").replace(/([?&])gid=\d+&?/, "$1").replace(/[?&]$/, "") + "#gid=" + gid;
  // Find -> replace, case-insensitive, in the chosen fields.
  function replaceIn(tasks, idx, find, repl, fields) {
    if (!find) return 0;
    const re = new RegExp(find.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
    let n = 0;
    idx.forEach((i) => { const t = tasks[i]; fields.forEach((f) => { const v = String(t[f] || ""), nv = v.replace(re, () => { n++; return repl; }); t[f] = nv; }); });
    return n;
  }
  // The finding text behind a task (kept on new tasks; read back out of the Task Description for older ones).
  function srcOf(t) {
    if (t.src) return { title: t.task, ...t.src };
    const m = String(t.desc || "").match(/Evidence: ([\s\S]*?)\n\nImpact: ([\s\S]*?)\n\nFix: ([\s\S]*?)"\n\nPre File/) || [];
    return { title: t.task, ev: m[1] || "", why: m[2] || "", fix: m[3] || "" };
  }
  const api = { HEADER, clean, fromHtml, fromStrategy, fromTable, xlsxSheet, estimate, taskType, weeks, weekLabel, monday, ymd, toCsv, clientOk, buildTasks, taskDesc, WORK_FILE, cnorm, parseClientSheet, matchClient, fillRow, checkJob, catOf, CATEGORIES, weekOf, moveTo, closeGaps, dragTo, parseOrig, sortByWeek, dropTasks, dupTasks, blankTask, pickTab, trackTab, isWn, tabScore, withGid, gidOf, replaceIn, srcOf };
  if (typeof module !== "undefined" && module.exports) { module.exports = api; return; }

  // ================= The What's Next page (options › What's Next) =================
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const send = (msg) => chrome.runtime.sendMessage(msg).catch((e) => ({ ok: false, error: String((e && e.message) || e) }));
  const domainOf = (u) => { try { return new URL(/^https?:/i.test(u) ? u : "https://" + u).hostname.replace(/^www\./, "").toLowerCase(); } catch (e) { return ""; } };
  const readBuf = (file) => new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = () => rej(new Error("couldn't read " + file.name)); fr.readAsArrayBuffer(file); });
  const b64buf = (b64) => { const s = atob(b64), u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u.buffer; };
  async function unzipFn() { return (await import(chrome.runtime.getURL("lib-unzip.js"))).unzip; }
  const store = {
    get: async (k, d) => { try { const g = await chrome.storage.local.get(k); return g[k] == null ? d : g[k]; } catch (e) { return d; } },
    set: (k, v) => chrome.storage.local.set({ [k]: v }).catch(() => {}),
  };
  // Drive links are read first (their file name says whose audit it is), then grouped with the uploads.
  async function readLink(link) {
    const r = await send({ type: "WN_FILE", link });
    if (!r || !r.ok) throw new Error("couldn't read " + link + ": " + ((r && r.error) || "no answer"));
    return r;
  }
  // Each source -> findings. HTML is the text source when both are given; the XLSX fills missing estimates.
  const DEPT_NAME = (d) => (d === "Off-Page" ? "Off-Page / Local" : d === "all" ? "" : d || "Technical");
  async function readSources(files, linkReads, dept) {
    dept = dept || "Technical";
    let html = null, table = null, strat = null;
    for (const file of files) {
      if (file.size > 20 * 1048576) throw new Error(file.name + " is over 20 MB");
      if (/\.html?$/i.test(file.name)) html = new TextDecoder("utf-8").decode(await readBuf(file));
      else if (/\.xlsx$/i.test(file.name)) table = await xlsxSheet(await readBuf(file), await unzipFn(), "Findings");
      else throw new Error(file.name + " isn't an .html or .xlsx file");
    }
    for (const r of linkReads) {
      if (r.strategy) strat = r.strategy;
      else if (r.table) table = r.table;
      else if (/html/i.test(r.mime || "") || /\.html?$/i.test(r.name || "")) html = new TextDecoder("utf-8").decode(b64buf(r.b64));
      else if (/spreadsheetml|\.xlsx$/i.test((r.mime || "") + " " + (r.name || ""))) table = await xlsxSheet(b64buf(r.b64), await unzipFn(), "Findings");
      else throw new Error((r.name || "a Drive file") + " isn't an HTML or XLSX audit");
    }
    if (strat && table === null && html === null) {
      const list = fromStrategy(strat, dept);
      if (!list.length) throw new Error(list.skipped ? "no " + (DEPT_NAME(dept) || "department") + " rows in this strategy tab (only " + Object.keys(list.skippedAreas).join(", ") + " ones) - pick another Department" : "no tasks found in the strategy tab");
      const notes = ["Strategy tab: took the " + list.length + " " + (DEPT_NAME(dept) || "department") + " task" + (list.length === 1 ? "" : "s") + (list.skipped ? ", left out " + list.skipped + " other row" + (list.skipped === 1 ? "" : "s") : "") + ". No estimates in a strategy: fill them in."].concat(list.extra.map((x) => "Note on a row: " + x));
      return { findings: list, notes, used: "strategy tab" };
    }
    if (table === null && html === null) throw new Error("no audit file (HTML and/or XLSX)");
    if (table === null && html !== null && !fromHtml(html, dept).length) { const sk = fromHtml(html, dept); throw new Error(sk.skipped ? "no " + DEPT_NAME(dept) + " items in this strategy file (only " + Object.keys(sk.skippedAreas).join(", ") + " ones) - pick another Department" : "no findings found in the HTML"); }
    const fromX = table ? fromTable(table) : [], notes = [];
    if (table && !fromX.length) throw new Error("the XLSX has no 'Findings' sheet with an ID column");
    let list = html ? fromHtml(html, dept) : fromX;
    if (list.skipped) notes.push("Strategy file: took the " + list.length + " " + (DEPT_NAME(dept) || "department") + " item" + (list.length === 1 ? "" : "s") + ", left out " + list.skipped + " other item" + (list.skipped === 1 ? "" : "s") + " (" + Object.keys(list.skippedAreas).join(", ") + ").");
    if (html && table) {
      const a = list.map((f) => f.id).join(","), b = fromX.map((f) => f.id).join(",");
      if (a !== b) notes.push("The HTML and XLSX finding IDs differ (HTML: " + a + " / XLSX: " + b + ") - the HTML was used.");
      list = list.map((f) => { const x = fromX.find((y) => y.id === f.id); return x && x.est && !estimate(f.est).v ? { ...f, est: x.est } : f; });
    }
    return { findings: list, notes, used: html && table ? "HTML + XLSX" : html ? "HTML" : "XLSX" };
  }
  function download(text, name) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
    a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 30000);
  }
  const fileSafe = (s) => String(s || "client").replace(/[^\w.-]+/g, "-").replace(/^-+|-+$/g, "");

  let force = false, lastUndo = ""; // force = fill without asking about empty fields (wnPrefs.force)
  let wcfg = {}; // wnCfg, kept in step for the review cards (per-client staging links)
  let root = null, built = false, names = [], clients = [], jobs = {}, pending = "", first = monday(new Date()), groups = [];
  const sel = {}, tabCache = {}, undo = {}, jobOpen = {};
  const $ = (s) => root.querySelector(s);
  const optsAsg = (selv) => '<option value="">(nobody)</option>' + names.map((n) => '<option value="' + esc(n) + '"' + (n === selv ? " selected" : "") + ">" + esc(n) + "</option>").join("");
  const findClient = (name) => clients.find((c) => c.key === cnorm(name)) || null;

  // Site monitor sites + the clients sheet, one entry per client name.
  async function loadClients() {
    const cfg = await store.get("siteMonitorConfig", {}), list = await store.get("wnClientList", {}), map = {};
    for (const c of list.list || []) map[cnorm(c.name)] = { name: c.name, key: cnorm(c.name), link: c.link, staging: c.staging || "", dom: "" };
    // The team's shared tabs (hub) win over the clients sheet; yours not shared yet win over both.
    const team = Object.values(((await store.get("wnShared", {})).tabs) || {}), own = (await store.get("wnOwnClients", {})).list || [];
    for (const c of team.concat(own)) map[cnorm(c.name)] = { ...(map[cnorm(c.name)] || {}), name: c.name, key: cnorm(c.name), link: c.link, staging: c.staging || "", dom: (map[cnorm(c.name)] || {}).dom || "" };
    for (const s of (cfg && cfg.sites) || []) {
      const dom = domainOf(s.url), name = s.name && s.name !== s.url ? s.name : dom, k = cnorm(name);
      if (!k) continue;
      if (map[k]) map[k].dom = map[k].dom || dom; else map[k] = { name, key: k, link: "", dom };
    }
    clients = Object.values(map).sort((a, b) => a.name.localeCompare(b.name));
    $("#wnClientDl").innerHTML = clients.map((c) => '<option value="' + esc(c.name) + '"></option>').join("");
    $(".wn-mstat").innerHTML = list.list ? esc(list.list.length + " clients with a link, loaded " + new Date(list.at).toLocaleString() + ".") + ' <a href="#" class="wn-mforget">Forget this list</a>' : "Not loaded yet.";
    const fg = $(".wn-mforget"); if (fg) fg.onclick = async (e) => { e.preventDefault(); await store.set("wnClientList", {}); await loadClients(); paintMany(); };
    paintOwn(own, team);
  }
  // A client's sheet link: what was used for it last, else the clients sheet's. (The last sheet used for
  // anyone is the fallback at Create, and only counts there if it has a tab named like the client.)
  async function sheetFor(name) {
    const k = cnorm(name); if (!k) return "";
    const cfg = await store.get("wnCfg", {}), c = findClient(name);
    return (cfg[k] && cfg[k].sheet) || (c && c.link) || "";
  }
  async function rememberSheet(name, sheet) {
    const k = cnorm(name); if (!k || !SHEET_RE.test(sheet)) return;
    const cfg = await store.get("wnCfg", {}); cfg[k] = { ...(cfg[k] || {}), sheet }; await store.set("wnCfg", cfg);
    const p = await store.get("wnPrefs", {}); p.lastSheet = sheet; await store.set("wnPrefs", p);
  }
  async function savePrefs() {
    paintDept();
    const p = await store.get("wnPrefs", {});
    await store.set("wnPrefs", { ...p, stage: $(".wn-stage-copy").checked ? "copy" : "tabs", staging: $(".wn-staging").value.trim(), per: Number($(".wn-per").value) || 3, first: ymd(first), asg: $(".wn-asg").value, dept: deptNow(), csv: $(".wn-csv").checked, fill: $(".wn-fill").checked, master: $(".wn-master").value.trim() });
  }
  const paintDept = () => { const d = deptNow(); $(".wn-depthint").textContent = DEPT_HINT[d] || ""; $(".wn-moresum").textContent = ($(".wn-fill").checked ? "fills the tab" : "") + ($(".wn-csv").checked ? ($(".wn-fill").checked ? " + CSV" : "CSV file") : ""); };
  const paintFirst = () => { $(".wn-first").textContent = "📅 " + weekLabel(first) + ", " + first.getFullYear(); };

  function build() {
    root.innerHTML = `
<div class="card wn-page">
  <div class="wn-head"><div><h2>What's Next</h2><small class="wn-sub">Audits become tasks in each client's What's Next tab, kept in step with ClickUp.</small></div><button type="button" class="wn-howbtn" aria-expanded="false" aria-controls="wnHow">❓ How it works</button></div>
  <div class="wn-how" id="wnHow" hidden></div>
  <details class="wn-sec" data-sec="create"><summary><b>📥 Create tasks from your files</b><small>audit, strategy or roadmap files become tasks for your department; you check every field before anything is written</small></summary>
  <div class="wn-dept" role="radiogroup" aria-label="Department"><span class="wn-deptl">Department</span>${DEPTS.map((d) => '<label><input type="radio" name="wnDept" value="' + d[0] + '"' + (d[0] === "Technical" ? " checked" : "") + " /><span>" + d[1] + "</span></label>").join("")}</div>
  <small class="wn-depthint"></small>
  <div class="wn-drop">
    <div class="wn-drop-in"><b>Your files</b><small>audit, strategy or roadmap (HTML and/or XLSX), any number of clients. Drop them here or</small><label class="wn-pick">Choose files<input type="file" class="wn-files" multiple accept=".html,.htm,.xlsx" hidden /></label></div>
    <textarea class="wn-links" rows="2" placeholder="…or Drive links to your files, one a line (a strategy tab in Google Sheets: open the tab and copy its link)"></textarea>
    <div class="wn-chosen"></div>
  </div>
  <div class="wn-many-tbl"></div>
  <div class="wn-opts">
    <label>Tasks a week<input type="number" class="wn-per" min="1" max="50" value="3" /></label>
    <label>First week<button type="button" class="wn-first"></button></label>
    <label title="Every new task starts with this one; you can change any task in the review">Assignee<select class="wn-asg"><option value="">(nobody)</option></select></label>
  </div>
  <details class="wn-more"><summary>⚙ More options <small class="wn-moresum"></small></summary>
    <span class="wn-checks"><label><input type="checkbox" class="wn-fill" checked /> Fill the What's Next tab</label><label><input type="checkbox" class="wn-csv" /> CSV file</label></span>
  <details class="wn-destd"><summary>⚙ Where new tasks go: <b class="wn-destsum"></b></summary>
  <div class="wn-dest"><small>Each client's original What's Next tab is only read (for its columns, order, formats and weeks). Nothing is written into it unless you tick <i>Write straight into the original</i> for that client in the review.</small>
    <label class="wn-radio"><input type="radio" name="wnStage" class="wn-stage-tabs" checked /> <span><b>One staging workbook, a tab per client</b> - each client's tab is a copy of its original tab, so copy and paste back lines up column for column</span></label>
    <label class="wn-fld wn-stlink">Staging workbook link<input type="url" class="wn-staging" placeholder="empty = one is made for you on the first fill (and remembered)" /></label>
    <div class="wn-stmore"><small class="wn-stinfo">Kept in the team hub for you, so it follows you to every Chrome profile and laptop. Each client goes into its own tab (the same tab every time; a new tab named after the client when it has none).</small>
      <span class="wn-stteam" hidden></span>
      <label class="wn-stsharel"><input type="checkbox" class="wn-stshare" /> Share it as the team's default staging workbook <small>(others can choose to use it)</small></label></div>
    <label class="wn-radio"><input type="radio" name="wnStage" class="wn-stage-copy" /> <span><b>A copy of each client's workbook</b> - made once, then reused</span></label>
    <details class="wn-exd"><summary>ⓘ Show an example</summary><div class="md-ex wn-ex" id="wnStageEx">
      <div class="md-ex-h">Example: <b>Acme Plumbing</b> - its original What's Next tab already has weeks up to Dec 7 - 11, new tasks are for Dec 14 - 18</div>
      <table><thead><tr><th></th><th>Acme's original sheet</th><th>Fill writes to</th><th>Then you</th></tr></thead><tbody>
        <tr data-md="tabs"><th>One staging workbook</th><td>only read</td><td class="v">staging workbook › tab <b>Acme Plumbing</b></td><td>copy the new rows, paste into the original</td></tr>
        <tr data-md="copy"><th>A copy of each workbook</th><td>only read</td><td class="v">“Acme … What's Next staging” › tab <b>Whats next</b></td><td>copy the new rows, paste into the original</td></tr>
        <tr data-md="write"><th>Write straight into the original<small>ticked per client in the review</small></th><td class="v">new rows added</td><td class="v">the original tab</td><td>nothing - it is already there</td></tr>
      </tbody></table>
      <div class="wn-sheetpic" aria-hidden="true"><div class="wn-sp-tabs"><span class="on">Acme Plumbing</span><span>Bolt Electric</span><span>Zed Heating</span><span>+</span></div><small>one staging workbook: a tab per client, found by name (Bolt Elec = Bolt Electric, Zed HC = Zed Heating Co)</small></div>
      <ul class="md-ex-n">
        <li data-md="tabs">Paste your own workbook link, or leave it empty: the first Fill makes <b>What's Next staging</b> (in the Google account the data hub runs as) and saves its link here, so every client and every later fill uses that same workbook.</li>
        <li data-md="tabs">A client without a tab gets one: a copy of its original tab (same columns, formats, weeks). A tab you made yourself is used as long as its header row matches the original's; if not, it is renamed “(old date)” and a fresh copy is made.</li>
        <li data-md="copy">The first Fill copies the client's whole workbook once and remembers the copy for that client; later fills reuse it. The original is never changed.</li>
        <li data-md="tabs copy">New weeks go after the last week already in the tab, with the blue separator row, so the rows you paste back line up column for column.</li>
        <li data-md="tabs">A client can have its own staging tab: put it in the clients sheet's Staging column or in the client's review (Staging What's Next).</li>
      </ul>
    </div></details>
  </div></details>
  </details>
  <div class="wn-go-row"><span class="wn-msg" aria-live="polite"></span><button type="button" class="primary wn-go">Create tasks</button></div>
  </details>
  <details class="wn-sec" data-sec="tabs"><summary><b>🗂 Clients' What's Next tabs</b><small class="wn-tabsum">shared with the whole team</small></summary>
    <p class="hint">Saved once by anyone on the team, seen by everyone (through the team hub), so nobody pastes it twice. Paste each client's <b>original</b> What's Next tab once (open the tab, copy the address so it ends in <code>#gid=…</code>). The task panel then shows <b>What's Next ↗</b>, <b>Staging ↗</b>, <b>👁 Sheet row</b> and <b>📤 Send to What's Next</b> on that client's tasks, and audits for the client later go to the right tab. Staging is optional: empty = the shared staging workbook.</p>
    <div class="wn-otools"><button type="button" class="wn-oaddbtn" aria-expanded="false">+ Add a client</button><input type="search" class="wn-ofind" placeholder="Find a client" aria-label="Find a client" hidden /></div>
    <div class="wn-owngrid" hidden><label class="wn-fld">Client<input class="wn-oname" list="wnClientDl" placeholder="as its ClickUp list is named" /></label><label class="wn-fld">Original What's Next tab<input type="url" class="wn-olink" placeholder="https://docs.google.com/spreadsheets/d/…#gid=…" /></label><label class="wn-fld">Staging tab <small>(optional)</small><input type="url" class="wn-ostage" placeholder="https://docs.google.com/spreadsheets/d/…#gid=…" /></label><button type="button" class="wn-oadd">Add</button></div>
    <details class="wn-obulk"><summary>Paste many at once</summary><p class="hint">One client per line: its name, then its original What's Next tab link (and a staging link, if any) - e.g. copied from a sheet's columns. Each is shared with the whole team.</p><textarea class="wn-obulktxt" rows="6" placeholder="Acme Plumbing&#9;https://docs.google.com/spreadsheets/d/…/edit#gid=…"></textarea><div><button type="button" class="wn-obulkgo">Share these with the team</button> <small class="wn-obulkmsg" aria-live="polite"></small></div></details>
    <small class="wn-omsg" aria-live="polite"></small>
    <div class="wn-otw"><table class="wn-owntbl"></table></div>
    <div class="wn-cmp" hidden></div>
  <details class="wn-master-box"><summary>Import many from a clients sheet <small>(one sheet listing every client's What's Next link)</small></summary>
    <p class="hint">Only needed for many clients: one Google Sheet that lists every client's <b>original</b> What's Next link, so you never paste them one by one. With one client, paste its link in the review instead.</p>
    <details class="wn-exd"><summary>ⓘ Show an example</summary><div class="md-ex wn-ex">
      <div class="md-ex-h">Example: your clients sheet - a client name, its <b>original</b> What's Next link (a plain link or a hyperlinked name), and optionally its <b>staging</b> What's Next tab</div>
      <table class="wn-cs"><thead><tr><th>Client Name</th><th>Original What's Next</th><th>Staging What's Next <small>(optional)</small></th></tr></thead><tbody>
        <tr><td>Acme Plumbing</td><td><u>docs.google.com/…/acme</u></td><td><u>docs.google.com/…/staging#gid=11</u></td></tr><tr><td>Bolt Electric</td><td><u>Bolt Electric</u> <small>(hyperlinked name)</small></td><td><u>docs.google.com/…/staging#gid=12</u></td></tr><tr><td>Zed Heating</td><td><u>docs.google.com/…/zed</u></td><td><small>empty = the shared staging workbook</small></td></tr></tbody></table>
      <div class="wn-flow"><span>📄 acmeplumbing-technical-audit.html</span><i>→</i><span>matched to <b>Acme Plumbing</b><small>name or domain in the file name; case, spaces and plural don't matter</small></span><i>→</i><span>its link fills in <b>Original What's Next sheet</b></span></div>
      <ul class="md-ex-n"><li class="on">Columns are found by their headers: one with “staging” is the staging tab, one with “original”, “What's Next” or “link” is the original.</li><li class="on">Load clients once; the list is remembered. Files that match no client are listed so you can pick the client yourself.</li></ul>
    </div></details>
    <div class="wn-grid"><label class="wn-fld">Clients sheet link<input type="url" class="wn-master" placeholder="https://docs.google.com/spreadsheets/d/…" /></label><button type="button" class="wn-mload">Load clients</button></div>
    <small class="wn-mstat"></small>
  </details>
  </details>
  <datalist id="wnClientDl"></datalist><datalist id="wnCatDl">${CATEGORIES.map((x) => '<option value="' + x + '"></option>').join("")}</datalist><datalist id="wnStatusDl">${STATUSES.map((x) => '<option value="' + x + '"></option>').join("")}</datalist>
</div>
<div class="wn-review"></div>`;
    $(".wn-first").onclick = (e) => {
      e.preventDefault();
      if (window.PcmCalendar && typeof window.PcmCalendar.pick === "function") window.PcmCalendar.pick($(".wn-first"), { value: first.getTime(), what: "first week (its Monday is used)", onPick: (ms) => { if (ms) { first = monday(new Date(ms)); paintFirst(); savePrefs(); } }, onClose: () => {} });
    };
    [".wn-per", ".wn-asg", ".wn-csv", ".wn-fill", ".wn-staging"].forEach((s) => { $(s).onchange = savePrefs; });
    $(".wn-staging").addEventListener("change", () => putStaging({ link: $(".wn-staging").value.trim() }));
    $(".wn-stshare").onchange = () => putStaging({ team: $(".wn-stshare").checked });
    [".wn-stage-tabs", ".wn-stage-copy"].forEach((s) => { $(s).onchange = () => { $(".wn-stlink").hidden = $(".wn-stmore").hidden = $(".wn-stage-copy").checked; paintStageEx(); savePrefs(); renderReview(); }; });
    paintStageEx();
    $(".wn-files").onchange = () => paintFiles();
    $(".wn-links").oninput = () => paintMany();
    const drop = $(".wn-drop");
    drop.ondragover = (e) => { e.preventDefault(); drop.classList.add("over"); };
    drop.ondragleave = () => drop.classList.remove("over");
    drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove("over"); const dt = new DataTransfer(); [...($(".wn-files").files || []), ...e.dataTransfer.files].forEach((f) => dt.items.add(f)); $(".wn-files").files = dt.files; paintFiles(); };
    $(".wn-mload").onclick = loadMaster;
    $(".wn-oadd").onclick = addOwn;
    // Sections stay as the user left them (per computer); first visit: Create open, client tabs open only while empty.
    const readSecs = () => { try { return JSON.parse(localStorage.getItem("wnSecOpen")) || {}; } catch (e) { return {}; } };
    const secs = readSecs();
    root.querySelectorAll(".wn-sec").forEach((d) => {
      d.open = d.dataset.sec in secs ? !!secs[d.dataset.sec] : d.dataset.sec === "create";
      d.addEventListener("toggle", () => { const o = readSecs(); o[d.dataset.sec] = d.open; localStorage.setItem("wnSecOpen", JSON.stringify(o)); });
    });
    const addBtn = $(".wn-oaddbtn");
    addBtn.onclick = () => { const g = $(".wn-owngrid"); g.hidden = !g.hidden; addBtn.setAttribute("aria-expanded", String(!g.hidden)); addBtn.textContent = g.hidden ? "+ Add a client" : "Cancel"; if (!g.hidden) $(".wn-oname").focus(); };
    $(".wn-obulkgo").onclick = () => addBulk().catch((e) => { $(".wn-obulkmsg").textContent = "Couldn't: " + ((e && e.message) || e); $(".wn-obulkgo").disabled = false; });
    $(".wn-ofind").oninput = () => { const q = $(".wn-ofind").value.trim().toLowerCase(); root.querySelectorAll(".wn-owntbl tr[data-n]").forEach((tr) => { tr.hidden = !!q && !tr.dataset.n.includes(q); }); };
    wireHow();
    $(".wn-go").onclick = create;
    root.querySelectorAll('input[name="wnDept"]').forEach((r) => { r.onchange = () => { paintDept(); savePrefs(); }; });
  }
  function paintFiles() {
    const files = [...($(".wn-files").files || [])];
    $(".wn-chosen").innerHTML = files.map((f, i) => '<span class="wn-chip">' + esc(f.name) + ' <button type="button" data-i="' + i + '" title="Remove">✕</button></span>').join("");
    $(".wn-chosen").querySelectorAll("button").forEach((b) => { b.onclick = () => { const dt = new DataTransfer(); files.forEach((f, i) => { if (i !== Number(b.dataset.i)) dt.items.add(f); }); $(".wn-files").files = dt.files; paintFiles(); }; });
    paintMany();
  }
  // Each file goes to the client its name matches (files of one client go together); a file that matches
  // nobody takes the client this page was opened for, else you type it.
  async function paintMany() {
    const files = [...($(".wn-files").files || [])], links = $(".wn-links").value.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const old = {}; groups.forEach((g) => { g.files.forEach((f) => { old[f.name] = g.name; }); });
    const by = {}, order = [];
    const put = (name, file, link) => { const k = cnorm(name) || "?" + (file ? file.name : link); if (!by[k]) { by[k] = { name, files: [], links: [], sheet: "" }; order.push(k); } if (file) by[k].files.push(file); if (link) by[k].links.push(link); };
    files.forEach((f) => { const c = old[f.name] != null ? findClient(old[f.name]) || { name: old[f.name] } : matchClient(f.name, clients); put(c ? c.name : pending, f, null); });
    links.forEach((l) => put(pending && !files.length ? pending : "", null, l));
    groups = order.map((k) => by[k]);
    for (const g of groups) g.sheet = g.name ? await sheetFor(g.name) : "";
    if (!groups.length) { $(".wn-many-tbl").innerHTML = pending ? '<p class="hint">Opened for <b>' + esc(pending) + "</b>: add its audit files above.</p>" : ""; return; }
    const last = (await store.get("wnPrefs", {})).lastSheet || "";
    $(".wn-many-tbl").innerHTML = '<table class="wn-tbl wn-mt"><thead><tr><th>Audit</th><th>Client</th><th>Original What\'s Next sheet <small>(only read; the tab is picked in the review)</small></th></tr></thead><tbody>'
      + groups.map((g, i) => '<tr class="' + (g.name ? "" : "wn-miss") + '"><td>' + g.files.map((f) => esc(f.name)).concat(g.links.map((l) => '<span class="wn-lnk">' + esc(l.slice(0, 60)) + "…</span>")).join("<br>")
        + '</td><td><input class="wn-gname" data-i="' + i + '" list="wnClientDl" value="' + esc(g.name) + '" placeholder="' + (g.links.length && !g.files.length ? "from the Drive file name" : "no match - type the client") + '" /></td>'
        + '<td><input type="url" class="wn-gsheet" data-i="' + i + '" value="' + esc(g.sheet) + '" placeholder="' + esc(last ? "empty = the last sheet used, if it has a tab named like the client" : "paste the sheet link (remembered)") + '" /></td></tr>').join("")
      + "</tbody></table>";
    $(".wn-many-tbl").querySelectorAll(".wn-gname").forEach((inp) => { inp.onchange = async () => { const g = groups[inp.dataset.i]; g.name = inp.value.trim(); g.files.forEach((f) => { old[f.name] = g.name; }); g.sheet = (await sheetFor(g.name)) || g.sheet; inp.closest("tr").classList.toggle("wn-miss", !g.name); inp.closest("tr").querySelector(".wn-gsheet").value = g.sheet; }; });
    $(".wn-many-tbl").querySelectorAll(".wn-gsheet").forEach((inp) => { inp.onchange = () => { const g = groups[inp.dataset.i]; g.sheet = inp.value.trim(); rememberSheet(g.name, g.sheet); }; });
  }
  async function loadMaster() {
    const sheet = $(".wn-master").value.trim(), st = $(".wn-mstat");
    if (!SHEET_RE.test(sheet)) { st.textContent = "Paste the clients sheet's link first."; return; }
    await savePrefs(); st.textContent = "Reading the clients sheet…";
    const r = await send({ type: "WN_CLIENTS", sheet });
    if (!r || !r.ok) { st.textContent = "Couldn't read it: " + ((r && r.error) || "no answer"); return; }
    if ((r.values || []).slice(0, 8).some((row) => (row || []).some((c) => cnorm(c) === "task"))) { st.textContent = "\"" + (r.tab || "This tab") + "\" is a What's Next tab (it has a Task column), not a list of clients - nothing changed. Add it under + Add a client in Clients' What's Next tabs above."; return; }
    const list = parseClientSheet(r.values, r.links);
    if (!list.length) { st.textContent = "No client rows with a Google Sheets link found in \"" + (r.tab || "the tab") + "\"."; return; }
    await store.set("wnClientList", { at: Date.now(), sheet, list });
    await loadClients(); paintMany();
    syncShared(true).catch(() => {}); // share them with the team
  }
  // Clients' What's Next tabs: shared with the whole team through the hub (wnShared); wnOwnClients only holds
  // ones not shared yet (hub unreachable), sent again the next time the page opens. wnCfg is this computer's pick.
  function paintOwn(own, team) {
    const t = $(".wn-owntbl"); if (!t) return;
    const ownK = new Set(own.map((c) => cnorm(c.name)));
    const rows = own.map((c) => ({ ...c, pending: true })).concat(team.filter((c) => !ownK.has(cnorm(c.name)))).sort((a, b) => a.name.localeCompare(b.name));
    const who = (c) => c.pending ? "<small>this computer only - shared when the team hub answers</small>" : "<small>" + esc(c.by ? "added by " + c.by : "shared") + (c.at ? ", " + esc(new Date(c.at).toLocaleDateString()) : "") + "</small>";
    const sum = $(".wn-tabsum"), find = $(".wn-ofind");
    if (sum) sum.textContent = rows.length ? rows.length + " client" + (rows.length === 1 ? "" : "s") + " · shared with the whole team · ⇄ compare any of them with ClickUp" : "none yet - add the first client";
    if (find) { find.hidden = rows.length <= 6; if (find.hidden) find.value = ""; }
    // No clients yet: the Add form shows by itself (and hides again once the team's list arrives, if untouched).
    const g = $(".wn-owngrid");
    if (g && !rows.length && g.hidden) { $(".wn-oaddbtn").click(); g.dataset.auto = "1"; }
    else if (g && rows.length && g.dataset.auto && !g.hidden && !$(".wn-oname").value && !$(".wn-olink").value) { $(".wn-oaddbtn").click(); delete g.dataset.auto; }
    t.innerHTML = rows.length ? "<tr><th>Client</th><th>Original</th><th>Staging</th><th></th><th></th></tr>" + rows.map((c, i) => '<tr data-n="' + esc(c.name.toLowerCase()) + '"><td>' + esc(c.name) + '</td><td><a href="' + esc(c.link) + '" target="_blank" rel="noopener">Open ↗</a></td><td>' + (c.staging ? '<a href="' + esc(c.staging) + '" target="_blank" rel="noopener">Open ↗</a>' : "<small>shared workbook</small>") + "</td><td>" + who(c) + '</td><td><button type="button" class="wn-ocmp" data-i="' + i + '" title="Compare this client\'s What\'s Next tab with its ClickUp tasks, both ways (nothing is written until Apply)">⇄ Compare with ClickUp</button> <button type="button" class="wn-orm" data-i="' + i + '">Remove</button></td></tr>').join("") : "";
    t.querySelectorAll(".wn-ocmp").forEach((b) => { b.onclick = () => { t.querySelectorAll("tr.on").forEach((x) => x.classList.remove("on")); b.closest("tr").classList.add("on"); openCompare(rows[Number(b.dataset.i)]); }; });
    if (find && find.value && find.oninput) find.oninput();
    t.querySelectorAll(".wn-orm").forEach((b) => { b.onclick = async () => {
      const c = rows[Number(b.dataset.i)]; if (!c) return;
      const k = cnorm(c.name), m = $(".wn-omsg");
      if (!c.pending) {
        if (!confirm("Remove " + c.name + "'s What's Next tabs for the whole team?")) return;
        const r = await send({ type: "WN_SHARED", put: true, remove: true, name: c.name });
        if (!r || !r.ok) { m.textContent = "Couldn't remove it from the team hub: " + ((r && r.error) || "no answer"); return; }
      }
      await store.set("wnOwnClients", { list: own.filter((x) => cnorm(x.name) !== k) });
      const cfg = await store.get("wnCfg", {});
      if (cfg[k]) { for (const f of ["sheet", "staging", "stagingTab", "tab", "pin"]) delete cfg[k][f]; await store.set("wnCfg", cfg); wcfg = cfg; }
      m.textContent = "Removed " + c.name + (c.pending ? "." : " for everyone.");
      await loadClients(); paintMany();
    }; });
  }
  // ---- ⇄ Compare with ClickUp: a client's tab against its ClickUp tasks, both ways. Rows are matched by their
  // ClickUp Task ID; each difference is Skip / Sheet ← ClickUp / ClickUp ← sheet; nothing is written until Apply.
  // The target is the original tab or a test copy (a duplicate tab), saved per client (wnCfg.target / .test).
  async function openCompare(c) {
    if (!c) return;
    const box = $(".wn-cmp"), k = cnorm(c.name), cfg = await store.get("wnCfg", {}), cc = cfg[k] || {};
    box.hidden = false;
    box.innerHTML = '<div class="wn-cmph"><b>⇄ ' + esc(c.name) + ": What's Next tab and ClickUp</b> <button type=\"button\" class=\"wn-cmpx\">Close</button></div>"
      + '<div class="wn-cmpt"><label><input type="radio" name="wnTgt" value="orig"' + (cc.target !== "test" ? " checked" : "") + "> The original tab</label>"
      + '<label><input type="radio" name="wnTgt" value="test"' + (cc.target === "test" ? " checked" : "") + "> A test copy:</label>"
      + '<input type="url" class="wn-cmptest" placeholder="https://docs.google.com/spreadsheets/d/…#gid=… (a duplicate of the What\'s Next tab)" value="' + esc(cc.test || "") + '" />'
      + '<button type="button" class="primary wn-cmpgo">Compare</button></div>'
      + "<small class=\"hint\">To try it safely first: in Google Sheets right-click the What's Next tab › Duplicate, open the copy, paste its address here and pick A test copy. 📤 Send to What's Next in the task panel uses the same choice for this client.</small>"
      + '<div class="wn-cmpout"></div>';
    box.scrollIntoView({ block: "nearest", behavior: "smooth" });
    const save = async () => { const c2 = await store.get("wnCfg", {}); c2[k] = { ...(c2[k] || {}), target: box.querySelector('input[name="wnTgt"]:checked').value, test: box.querySelector(".wn-cmptest").value.trim() }; await store.set("wnCfg", c2); wcfg = c2; };
    box.querySelectorAll('input[name="wnTgt"], .wn-cmptest').forEach((x) => { x.onchange = save; });
    box.querySelector(".wn-cmpx").onclick = () => { box.hidden = true; box.innerHTML = ""; };
    box.querySelector(".wn-cmpgo").onclick = async () => {
      await save();
      const test = box.querySelector('input[name="wnTgt"]:checked').value === "test", out = box.querySelector(".wn-cmpout");
      const dest = test ? box.querySelector(".wn-cmptest").value.trim() : (await sheetFor(c.name)) || c.link;
      if (!SHEET_RE.test(dest || "")) { out.textContent = test ? "Paste the test copy's link first." : "This client has no original What's Next link."; return; }
      runCompare(c, dest, test, out).catch((e) => { out.textContent = "Couldn't compare: " + ((e && e.message) || e); });
    };
  }
  async function runCompare(c, dest, test, out) {
    const W = window.PcmWnSync, F = window.PcmDescFmt, where = test ? "the test copy" : "the original tab";
    out.textContent = "Reading " + where + "…";
    const sr = await send({ type: "WN_CLIENTS", sheet: dest, plain: true });
    if (!sr || !sr.ok || !Array.isArray(sr.values)) { out.textContent = "Couldn't read " + where + ": " + ((sr && sr.error) || "no answer"); return; }
    const tab = W.readTab(sr.values), tname = sr.tab || "the tab";
    if (!tab.ok) { out.textContent = tname + " has no Task column, so it isn't a What's Next tab."; return; }
    if (!tab.hasId) { out.textContent = tname + " has no ClickUp Task ID column, so its rows can't be matched to ClickUp tasks."; return; }
    const sent = tab.rows.filter((r) => r.id), unsent = tab.rows.length - sent.length;
    out.textContent = "Reading " + sent.length + " tasks from ClickUp…";
    const cr = sent.length ? await send({ type: "WN_CU_TASKS", ids: sent.map((r) => r.id), others: true }) : { ok: true, tasks: {}, missing: [], others: [] };
    if (!cr || !cr.ok) { out.textContent = "Couldn't read ClickUp: " + ((cr && cr.error) || "no answer"); return; }
    const diffs = [];
    sent.forEach((r) => { const n = cr.tasks[r.id]; if (n) W.diffRow(r, n, tab, F).forEach((x) => diffs.push({ ...x, row: r, task: n, dir: "" })); });
    const lost = sent.filter((r) => !cr.tasks[r.id]);
    const days = Object.values(cr.tasks).map((n) => n.startMs || n.dueMs).filter(Boolean), first = days.length ? Math.min(...days) - 7 * 864e5 : 0;
    const ids = new Set(sent.map((r) => r.id));
    const others = (cr.others || []).filter((n) => !ids.has(n.id) && !n.closed && (n.startMs || n.dueMs || n.createdMs) >= first).sort((a, b) => (a.startMs || a.dueMs) - (b.startMs || b.dueMs));
    const opt = (d, i) => '<select class="wn-cdir" data-i="' + i + '"><option value="">Skip</option><option value="sheet">Sheet ← ClickUp</option><option value="cu">ClickUp ← sheet</option></select>';
    const cut = (v) => esc(String(v == null || v === "" ? "(empty)" : v)).replace(/\n/g, "<br>");
    out.innerHTML = '<p class="wn-csum">' + esc(tname) + " (" + where + "): " + sent.length + " rows sent to ClickUp, <b>" + diffs.length + "</b> difference" + (diffs.length === 1 ? "" : "s") + ", <b>" + others.length + "</b> only in ClickUp"
      + (unsent ? ", " + unsent + " not sent yet (the tab's own Send? does those)" : "") + (lost.length ? ", " + lost.length + " whose ClickUp task wasn't found (deleted, or in another list)" : "") + ".</p>"
      + (diffs.length ? '<div class="wn-cbulk">Set all: <button type="button" data-all="sheet">Sheet ← ClickUp</button> <button type="button" data-all="cu">ClickUp ← sheet</button> <button type="button" data-all="">Skip</button></div>'
        + '<div class="wn-ctw"><table class="wn-ctbl"><tr><th>Task</th><th>What</th><th>In the sheet</th><th>In ClickUp</th><th>Do</th><th></th></tr>'
        + diffs.map((d, i) => "<tr><td>" + esc(d.row.task) + "<br><small>row " + d.row.n + (d.row.week ? ", " + esc(d.row.week) : "") + ' · <a href="' + esc(d.task.url) + '" target="_blank" rel="noopener">ClickUp ↗</a></small></td><td>' + esc(d.label) + "</td><td>" + cut(d.sheetVal) + "</td><td>" + cut(d.cuVal) + "</td><td>" + opt(d, i) + '</td><td class="wn-cst" data-i="' + i + '"></td></tr>').join("") + "</table></div>" : "")
      + (others.length ? "<h4>Only in ClickUp</h4><p class=\"hint\">Open tasks in this client's ClickUp list from the tab's first week on that aren't in the tab. Ticked ones are added under their week, with their ClickUp Task ID.</p><table class=\"wn-ctbl\">"
        + others.map((n, i) => '<tr><td><input type="checkbox" class="wn-cadd" data-i="' + i + '" /></td><td>' + esc(n.name) + ' <small><a href="' + esc(n.url) + '" target="_blank" rel="noopener">ClickUp ↗</a></small></td><td>' + esc(W.rowFor(n).week.label) + "</td><td>" + esc(W.title(n.status)) + "</td><td>" + esc(n.assignees.join(", ")) + '</td><td class="wn-cast" data-i="' + i + '"></td></tr>').join("") + "</table>" : "")
      + (diffs.length || others.length ? '<div class="wn-capply"><button type="button" class="primary wn-cgo">Apply</button> <span class="wn-cmsg" aria-live="polite"></span></div>' : '<p>✓ The tab and ClickUp agree.</p>')
      + '<p><button type="button" class="wn-cagain">↻ Compare again</button></p>';
    out.querySelector(".wn-cagain").onclick = () => runCompare(c, dest, test, out);
    out.querySelectorAll(".wn-cdir").forEach((s) => { s.onchange = () => { diffs[Number(s.dataset.i)].dir = s.value; }; });
    out.querySelectorAll("[data-all]").forEach((b) => { b.onclick = () => { out.querySelectorAll(".wn-cdir").forEach((s) => { s.value = b.dataset.all; diffs[Number(s.dataset.i)].dir = b.dataset.all; }); }; });
    const go = out.querySelector(".wn-cgo"); if (go) go.onclick = () => applyCompare(c, dest, test, out, diffs, others);
  }
  async function applyCompare(c, dest, test, out, diffs, others) {
    const W = window.PcmWnSync, msg = out.querySelector(".wn-cmsg"), go = out.querySelector(".wn-cgo");
    const toSheet = diffs.filter((d) => d.dir === "sheet"), toCu = diffs.filter((d) => d.dir === "cu");
    const adds = [...out.querySelectorAll(".wn-cadd:checked")].map((x) => others[Number(x.dataset.i)]);
    if (!toSheet.length && !toCu.length && !adds.length) { msg.textContent = "Nothing picked: choose what to do in the Do column, or tick tasks to add."; return; }
    if (!test && !confirm("Write " + (toSheet.length + adds.length) + " change" + (toSheet.length + adds.length === 1 ? "" : "s") + " into " + c.name + "'s ORIGINAL What's Next tab and " + toCu.length + " into ClickUp?")) return;
    go.disabled = true;
    const st = (d, t) => { const cell = out.querySelector('.wn-cst[data-i="' + diffs.indexOf(d) + '"]'); if (cell) cell.textContent = t; };
    toSheet.concat(toCu).forEach((d) => st(d, "Saving…"));
    if (toSheet.length) {
      msg.textContent = "Saving to the sheet…";
      const byId = {}; toSheet.forEach((d) => { byId[d.row.id] = { ...(byId[d.row.id] || {}), ...d.sheet }; });
      const r = await send({ type: "WN_CELLS", sheet: dest, edits: Object.keys(byId).map((id) => ({ id, set: byId[id] })) });
      toSheet.forEach((d) => st(d, r && r.ok ? (r.missing || []).includes(d.row.id) ? "✗ row not found" : "✓ sheet" : "✗ " + ((r && r.error) || "no answer")));
    }
    let members = null;
    for (const d of toCu) {
      msg.textContent = "Saving to ClickUp…";
      const ch = d.cu, id = d.task.id;
      let r;
      try {
        if (ch.kind === "description") r = await send({ type: "CLICKUP_TASK_DESCRIPTION", taskId: id, text: ch.text, expected: ch.expected });
        else if (ch.kind === "assignees") {
          if (!members) { const m = await send({ type: "CLICKUP_DEPT_DATA" }); members = (m && m.members) || []; }
          const want = ch.names.map((nm) => ({ nm, m: members.find((x) => String(x.name || x.username || "").trim().toLowerCase() === nm.trim().toLowerCase()) }));
          const unknown = want.filter((x) => !x.m).map((x) => x.nm);
          if (unknown.length) r = { ok: false, error: "no ClickUp member named " + unknown.join(", ") };
          else {
            const ids = want.map((x) => String(x.m.id)), errs = [];
            for (const x of want) if (!d.task.assigneeIds.includes(String(x.m.id))) { const a = await send({ type: "CLICKUP_ADD_ASSIGNEE", taskId: id, userId: String(x.m.id), name: x.nm }); if (!a || !a.ok) errs.push((a && a.error) || "add failed"); }
            for (const u of d.task.assigneeIds) if (!ids.includes(u)) { const a = await send({ type: "CLICKUP_REMOVE_ASSIGNEE", taskId: id, userId: u, confirmSelf: true }); if (!a || !a.ok) errs.push((a && a.error) || "remove failed"); }
            r = errs.length ? { ok: false, error: errs.join("; ") } : { ok: true };
          }
        } else {
          const change = (ch.kind === "start" || ch.kind === "due") && ch.mode === "set" ? { kind: ch.kind, mode: "set", dayMs: new Date(ch.day + "T12:00:00").getTime() } : ch;
          r = await send({ type: "CLICKUP_BULK_ONE", taskId: id, change });
        }
      } catch (e) { r = { ok: false, error: String((e && e.message) || e) }; }
      st(d, r && r.ok ? "✓ ClickUp" : "✗ " + ((r && (r.error || r.reason)) || "no answer"));
    }
    if (adds.length) {
      msg.textContent = "Adding " + adds.length + " task" + (adds.length === 1 ? "" : "s") + " to the sheet…";
      const r = await send({ type: "WN_PUSH_ROWS", sheet: dest, rows: adds.map((n) => { const x = W.rowFor(n); return { week: x.week, start: x.start, due: x.due, cells: x.cells }; }) });
      adds.forEach((n) => { const cell = out.querySelector('.wn-cast[data-i="' + others.indexOf(n) + '"]'); if (cell) cell.textContent = r && r.ok ? "✓ added" : "✗ " + ((r && r.error) || "no answer"); });
      if (r && r.ok && r.skipped) msg.textContent = r.skipped + " were in the tab already.";
    }
    msg.textContent = "Done. ↻ Compare again to check.";
    go.disabled = false;
  }
  // Pull the team's list (and send yours that weren't shared yet).
  async function syncShared(fresh) {
    const own = (await store.get("wnOwnClients", {})).list || [], left = [];
    for (const c of own) { const r = await send({ type: "WN_SHARED", put: true, name: c.name, link: c.link, staging: c.staging || "" }); if (!r || !r.ok) left.push(c); }
    if (left.length !== own.length) await store.set("wnOwnClients", { list: left });
    const r = await send({ type: "WN_SHARED", maxAge: fresh ? 0 : 30 * 60000 });
    if (r && !r.ok && /not allowed/i.test(r.error || "") && $(".wn-omsg")) $(".wn-omsg").textContent = "The team hub hasn't approved this copy yet, so the team's tabs can't be read or shared - ask your admin.";
    // Clients read from the master clients sheet are only on this computer: share the ones the team list lacks, so teammates see them too.
    if (r && r.ok) {
      const tkey = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "").replace(/s$/, ""); // same key as the hub's wnTabKey
      const have = new Set(Object.keys(r.tabs || {}));
      for (const c of (await store.get("wnClientList", {})).list || []) if (c && c.link && !have.has(tkey(c.name))) await send({ type: "WN_SHARED", put: true, name: c.name, link: c.link, staging: c.staging || "" });
    }
    if (root && built) { await loadClients(); paintMany(); }
  }
  // Many clients at once: "name <tab> original link [<tab> staging link]" per line, shared like Add.
  function parseBulk(text) {
    const out = [];
    for (const raw of String(text || "").split(/\r?\n/)) {
      const urls = raw.match(/https:\/\/docs\.google\.com\/spreadsheets\/[^\s"'<>]+/g) || [];
      if (!urls.length) continue;
      const name = raw.slice(0, raw.indexOf(urls[0])).replace(/[\t|,;]+/g, " ").replace(/\s+/g, " ").trim();
      if (name) out.push({ name, link: urls[0], staging: urls[1] || "" });
    }
    return out;
  }
  async function addBulk() {
    const m = $(".wn-obulkmsg"), go = $(".wn-obulkgo"), list = parseBulk($(".wn-obulktxt").value);
    if (!list.length) { m.textContent = "No line has a name and a Google Sheets link."; return; }
    go.disabled = true;
    let ok = 0;
    for (let i = 0; i < list.length; i++) {
      const c = list[i], k = cnorm(c.name);
      m.textContent = "Sharing " + (i + 1) + " of " + list.length + ": " + c.name + "…";
      const cfg = await store.get("wnCfg", {}); // read and saved per client: nothing picked meanwhile is lost
      const e = { ...(cfg[k] || {}), sheet: c.link }; delete e.tab; delete e.pin;
      if (c.staging) { e.staging = c.staging; delete e.stagingTab; }
      cfg[k] = e;
      await store.set("wnCfg", cfg); wcfg = cfg;
      const r = await send({ type: "WN_SHARED", put: true, name: c.name, link: c.link, staging: c.staging });
      const own = ((await store.get("wnOwnClients", {})).list || []).filter((x) => cnorm(x.name) !== k);
      if (r && r.ok) ok++; else own.push(c.staging ? c : { name: c.name, link: c.link });
      await store.set("wnOwnClients", { list: own });
    }
    go.disabled = false;
    m.textContent = ok === list.length ? "Shared " + ok + " clients with the whole team ✓" : "Shared " + ok + " of " + list.length + "; the rest are saved on this computer and sent again next time (the team hub didn't take them).";
    if (ok === list.length) $(".wn-obulktxt").value = "";
    await loadClients(); paintMany();
  }
  async function addOwn() {
    const name = $(".wn-oname").value.trim(), link = $(".wn-olink").value.trim(), stg = $(".wn-ostage").value.trim(), m = $(".wn-omsg");
    if (!name) { m.textContent = "Type the client's name."; return; }
    if (!SHEET_RE.test(link)) { m.textContent = "Paste the original What's Next tab's Google Sheets link."; return; }
    if (stg && !SHEET_RE.test(stg)) { m.textContent = "The staging link isn't a Google Sheets link (or leave it empty)."; return; }
    const k = cnorm(name);
    const cfg = await store.get("wnCfg", {}), c = { ...(cfg[k] || {}), sheet: link };
    delete c.tab; delete c.pin; // the new link's own tab is the one now
    if (stg) { c.staging = stg; delete c.stagingTab; }
    cfg[k] = c; await store.set("wnCfg", cfg); wcfg = cfg;
    m.textContent = "Sharing " + name + " with the team…";
    const r = await send({ type: "WN_SHARED", put: true, name, link, staging: stg });
    const own = ((await store.get("wnOwnClients", {})).list || []).filter((x) => cnorm(x.name) !== k);
    if (!r || !r.ok) { own.push(stg ? { name, link, staging: stg } : { name, link }); }
    await store.set("wnOwnClients", { list: own });
    ["wn-oname", "wn-olink", "wn-ostage"].forEach((x) => { $("." + x).value = ""; });
    if (!$(".wn-owngrid").hidden) $(".wn-oaddbtn").click();
    m.textContent = (r && r.ok ? "Saved " + name + " for the whole team." : "Saved " + name + " on this computer; the team hub didn't take it (" + ((r && r.error) || "no answer") + "), so it's sent again next time.") + (gidOf(link) == null ? " Tip: the link has no #gid=, so the first tab is used. Open the What's Next tab and copy its address to point at it." : "");
    await loadClients(); paintMany();
  }
  const say = (t) => { $(".wn-msg").textContent = t; };
  // Client Descriptions: the saved one for the finding unless asked to write it again (a re-run costs no AI).
  async function describe(items, fresh, sayp, flags) {
    const cache = await store.get("wnAi", {});
    let session = null, sesErr = "";
    for (let i = 0; i < items.length; i++) {
      const { t, f } = items[i], k = aiKey(f);
      if (!fresh && cache[k]) { t.client = cache[k]; continue; }
      if (!session && !sesErr) { try { sayp("starting Chrome's built-in AI…"); session = await aiSession(); } catch (e) { sesErr = e.message; flags.push("Client Descriptions not written: " + e.message + "."); } }
      if (!session) continue;
      sayp("Client Description " + (i + 1) + " of " + items.length + "…");
      const r = await clientDesc(session, f);
      if (r.text) { t.client = r.text; cache[k] = r.text; } else if (!fresh) t.client = "";
      if (r.note) flags.push((t.id || t.task) + ": " + r.note);
    }
    if (session) try { session.destroy(); } catch (e) {}
    const keys = Object.keys(cache); if (keys.length > 800) keys.slice(0, keys.length - 800).forEach((k) => delete cache[k]);
    await store.set("wnAi", cache);
  }
  async function makeJob(name, sheet, files, linkReads, per, asg, sayp) {
    const dept = deptNow(), src = await readSources(files, linkReads, dept);
    const { tasks, notes } = buildTasks(src.findings, { perWeek: per, first, dept });
    const flags = [...src.notes];
    tasks.forEach((t, i) => { const f = src.findings[i]; t.asg = asg; t.src = { ev: f.ev, why: f.why, fix: f.fix }; });
    await describe(tasks.map((t, i) => ({ t, f: src.findings[i] })), false, sayp, flags);
    return { client: name, sheet, at: Date.now(), used: src.used, per, tasks, notes, flags, filled: null, dept };
  }
  async function create() {
    const go = $(".wn-go"), per = Math.max(1, Math.min(50, Number($(".wn-per").value) || 3)), asg = $(".wn-asg").value;
    const wantCsv = $(".wn-csv").checked, wantFill = $(".wn-fill").checked;
    if (!wantCsv && !wantFill) { say("Tick Fill the What's Next tab, CSV file, or both."); return; }
    await paintMany();
    if (!groups.length) { say("Add the audit files or their Drive links."); return; }
    const last = (await store.get("wnPrefs", {})).lastSheet || "";
    const todo = groups.map((g) => ({ name: g.name, sheet: g.sheet, files: g.files, links: g.links }));
    go.disabled = true; await savePrefs();
    const done = [], failed = [];
    try {
      for (const t of todo) {
        t.reads = [];
        for (const l of t.links) { say("Reading " + l.slice(0, 50) + "… from Drive"); t.reads.push(await readLink(l).catch((e) => ({ err: e.message, link: l }))); }
      }
      const merged = {};
      for (const t of todo) {
        t.reads.filter((r) => r.err).forEach((r) => failed.push(r.err));
        t.reads = t.reads.filter((r) => !r.err);
        if (!t.name && t.reads[0]) { const c = matchClient(t.reads[0].name, clients); if (c) t.name = c.name; }
        if (!t.name) { if (t.files.length || t.reads.length) failed.push(t.files.map((f) => f.name).concat(t.reads.map((r) => r.name)).join(", ") + ": no client matched - type it in the table"); continue; }
        const k = cnorm(t.name);
        if (!merged[k]) { const s = t.sheet || (await sheetFor(t.name)); merged[k] = { name: t.name, sheet: s || last, fallback: !s && !!last, files: [], reads: [] }; }
        merged[k].files.push(...t.files); merged[k].reads.push(...t.reads);
      }
      const list = Object.values(merged);
      for (let i = 0; i < list.length; i++) {
        const m = list[i], pre = (list.length > 1 ? "(" + (i + 1) + "/" + list.length + ") " : "") + m.name + ": ";
        say(pre + "reading the audit…");
        try {
          const job = await makeJob(m.name, m.sheet, m.files, m.reads, per, asg, (x) => say(pre + x));
          job.fallback = m.fallback; job.write = !!(((await store.get("wnCfg", {}))[cnorm(m.name)] || {}).write);
          jobs[cnorm(m.name)] = job; await store.set("wnJobs", jobs); done.push(job);
          if (wantCsv) download(toCsv(job.tasks), fileSafe(m.name) + "-Whats-Next-" + fileSafe((DEPT_NAME(job.dept || "Technical") || "All")) + ".csv");
        } catch (e) { failed.push(m.name + ": " + ((e && e.message) || e)); }
      }
    } finally { go.disabled = false; }
    pending = "";
    renderReview(done.map((j) => cnorm(j.client)));
    say((done.length ? "Done ✓ " + done.length + " client" + (done.length === 1 ? "" : "s") + (wantFill ? " ready to review and fill below." : " - CSV downloaded.") : "Nothing made.") + (failed.length ? " Problems: " + failed.join("; ") : ""));
    if (done.length) root.querySelector(".wn-review").scrollIntoView({ behavior: "smooth", block: "start" });
  }

  // ---- Which tab: the sheet's tabs from the hub, the client's own tab picked (cached 10 minutes per sheet) ----
  async function tabsOf(sheet, fresh) {
    const id = (String(sheet).match(/\/d\/([A-Za-z0-9_-]{20,})/) || [])[1];
    if (!id) return { err: "not a Google Sheets link" };
    const c = tabCache[id]; if (!fresh && c && Date.now() - c.at < 600000) return c;
    const r = await send({ type: "WN_TABS", sheet });
    const v = r && r.ok && Array.isArray(r.tabs) ? { at: Date.now(), tabs: r.tabs } : { at: 0, err: (r && r.error) || "no answer" };
    if (v.tabs) tabCache[id] = v;
    return v;
  }
  async function resolveTab(k, force) {
    const j = jobs[k]; if (!j || !SHEET_RE.test(j.sheet || "")) return;
    if (j.tabs && !force) return;
    const r = await tabsOf(j.sheet, force);
    if (r.err) { j.tabs = null; j.gid = null; j.tabAlerts = []; j.tabNote = "Couldn't list the tabs (" + r.err + ") - the link's own tab is used."; return; }
    j.tabs = r.tabs.map((t) => ({ name: t.name, gid: t.gid, task: !!t.task }));
    const c = findClient(j.client), ck = cnorm(j.client), cfg = await store.get("wnCfg", {}), known = (cfg[ck] && cfg[ck].tab) || null;
    // A tab you picked yourself stays picked while it exists (also for this client's later task lists).
    const pin = cfg[ck] && cfg[ck].pin;
    if (!j.manual && pin && j.tabs.some((t) => String(t.gid) === String(pin.gid))) { j.gid = pin.gid; j.manual = true; j.tabNote = "Picked by you (kept for this client)."; }
    if (j.manual && j.tabs.some((t) => String(t.gid) === String(j.gid))) { j.tabAlerts = []; saveJobs(); return; }
    if (j.fallback) {
      const p = pickTab(j.tabs, j.client, c && c.dom, null);
      j.gid = p.how === "name" ? p.tab.gid : null; j.tabAlerts = [];
      j.tabNote = p.how === "name" ? "Tab named like the client." : "The last sheet used has no tab named like " + j.client + " - paste this client's original sheet link or pick a tab.";
      saveJobs(); return;
    }
    const t = trackTab(j.tabs, j.client, c && c.dom, gidOf(j.sheet), known);
    j.gid = t.tab ? t.tab.gid : null; j.tabAlerts = t.notes;
    j.tabNote = t.how === "whatsnext" ? "Followed by its name: Whats next." : t.how === "name" ? "Tab named like the client." : t.how === "link" ? "The tab in the link." : "Pick the tab.";
    if (t.relink) { j.sheet = withGid(j.sheet, t.tab.gid); await rememberSheet(j.client, j.sheet); }
    if (t.tab) { const c2 = await store.get("wnCfg", {}); c2[ck] = { ...(c2[ck] || {}), tab: { gid: t.tab.gid, name: t.tab.name } }; await store.set("wnCfg", c2); }
    saveJobs();
  }

  // ---- Review: every field that goes into the tab, editable one by one or ticked rows at once ----
  const saveJobs = (() => { let t = 0; return () => { clearTimeout(t); t = setTimeout(() => store.set("wnJobs", jobs), 300); }; })();
  // How the rows will look in the tab: blue separator, then each week's tasks with the week label on the first row.
  function sheetPreview(j) {
    const cut = (v, n) => { v = String(v || ""); return v.length > n ? v.slice(0, n - 1) + "…" : v; };
    const list = j.tasks.filter((t) => !t.skip).slice().sort((a, b) => String(a.week.start).localeCompare(String(b.week.start)));
    let last = "", body = "";
    for (const t of list) {
      if (t.week.start !== last) body += '<tr class="wn-sp-sep"><td colspan="9"></td></tr>';
      body += "<tr><td><b>" + (t.week.start !== last ? esc(t.week.label) : "") + "</b></td><td>" + esc(cut(t.task, 60)) + "</td><td>" + esc(catOf(t)) + "</td><td>" + esc(t.priority || "Normal") + "</td><td>" + esc(t.asg || "") + "</td><td>" + esc(t.status || "To Do") + "</td><td>" + esc(cut(cdOf(t), 70)) + "</td><td>" + (t.dev ? "Technical To Dev" : "") + "</td><td>" + esc(t.est || "") + "</td></tr>";
      last = t.week.start;
    }
    const where = j.write ? "the original tab" : stageNow() === "copy" ? "the copy's tab" : "the client's staging tab";
    return '<details class="wn-prev"><summary>👁 Sheet preview - how these rows will look in ' + where + "</summary>"
      + '<div class="wn-sp"><table><thead><tr><th>Date (Range)</th><th>Task</th><th>Category</th><th>Priority</th><th>Assignee</th><th>Status</th><th>Client Description</th><th>Task Type</th><th>Estimated Time</th></tr></thead><tbody>'
      + '<tr class="wn-sp-old"><td colspan="9">… the weeks already in the tab stay as they are …</td></tr>' + (body || '<tr><td colspan="9">No tasks to add.</td></tr>') + "</tbody></table></div>"
      + '<small class="hint">Shortened here. Each value goes into the column with the same name, in the original\'s own column order, with its formats; Task Description and Work File are filled too. Left-out tasks are not shown.</small></details>';
  }
  function stagingField(j) {
    const ck = cnorm(j.client), own = stagingOf(j), last = wcfg[ck] && wcfg[ck].stagingTab;
    return '<div class="wn-grid wn-stgrid"><label class="wn-fld">Staging What\'s Next (this client)' + (last ? ' <a class="wn-stopen" href="' + esc(last) + '" target="_blank" rel="noopener">Open its staging tab ↗</a>' : "")
      + '<input type="url" class="wn-jstage" value="' + esc(own) + '" placeholder="empty = the shared staging workbook, tab named like the client" /></label>'
      + '<small class="wn-stnote">' + (own ? (gidOf(own) != null ? "Fill writes into the tab in this link (whatever its name)." : "Fill writes into the tab named like the client in this workbook.") : "Paste a link to this client's own staging tab, or leave it empty.") + "</small></div>";
  }
  const hasGaps = (tasks) => { const st = [...new Set(tasks.map((t) => t.week.start))].sort(); return st.some((x, i) => i && addDays(st[i - 1], 7) < addDays(x, 0)); };
  function origLine(j) {
    if (!j.gid && !j.orig) return '<small class="wn-stnote">Pick the original tab to see the tasks it already has in these weeks.</small>';
    if (j.origLoading) return '<small class="wn-stnote">Reading the tasks already in the original tab…</small>';
    if (j.origErr) return '<small class="wn-stnote">Couldn\'t read the original\'s tasks (' + esc(j.origErr) + '). <button type="button" class="wn-link wn-oref">Try again</button></small>';
    const n = (j.orig || []).filter((o) => inRange(j, o.week.start)).length;
    return '<small class="wn-stnote"><span class="wn-okey"></span> Shaded rows = <b>' + n + "</b> task" + (n === 1 ? "" : "s") + " already in the original in these weeks (read " + (j.origAt ? new Date(j.origAt).toLocaleTimeString() : "") + ') <button type="button" class="wn-link wn-oref" title="Read the original tab again">↻ refresh</button> · drag ⠿ to move a task to another week or place</small>';
  }
  const ownRange = (j) => { const st = j.tasks.map((t) => t.week.start).sort(); return st.length ? [st[0], st[st.length - 1]] : [ymd(monday(first)), ymd(monday(first))]; };
  const inRange = (j, start) => { const [a, b] = ownRange(j); return start >= a && start <= b; };
  // Every week from the first to the last (gaps too, so tasks can be dropped there), plus one spare week.
  const origOpen = {}; // per client: the sheet's own rows shown in the review (folded at first)
  function weekRows(j, k, rowHtml) {
    const [a, b] = ownRange(j), wks = [];
    for (let d = addDays(a, 0); ymd(d) <= ymd(addDays(b, 7)); d = addDays(ymd(d), 7)) wks.push(weekOf(d));
    return wks.map((wk, wi) => {
      const orig = (j.orig || []).filter((o) => o.week.start === wk.start), own = j.tasks.map((t, i) => [t, i]).filter(([t]) => t.week.start === wk.start), live = own.filter(([t]) => !t.skip).length, spare = wi === wks.length - 1;
      if (spare && !orig.length && !own.length) return '<tr class="wn-wkh wn-spare" data-wk="' + esc(wk.start) + '"><td colspan="12"><span class="wn-wkhs">+ ' + esc(wk.label) + " - drop a task here to start a new week</span></td></tr>";
      const head = '<tr class="wn-wkh' + (!orig.length && !own.length ? " wn-empty" : "") + '" data-wk="' + esc(wk.start) + '"><td colspan="12"><span class="wn-wkhs"><b>' + esc(wk.label) + "</b> <small>" + esc(wk.start) + " → " + esc(wk.due) + "</small> · "
        + (!orig.length && !own.length ? "empty - drag tasks here" : (orig.length ? orig.length + " already in the sheet + " : "") + live + " new" + (orig.length ? " = <b>" + (orig.length + live) + "</b>" : "")) + (orig.length ? ' <button type="button" class="wn-link wn-otog">' + (origOpen[k] ? "hide the sheet's tasks" : "show them") + "</button>" : "") + "</span></td></tr>";
      return head + (origOpen[k] ? orig : []).map((o) => '<tr class="wn-orow" data-wk="' + esc(wk.start) + '"><td></td><td><span class="wn-otag">in the sheet</span></td><td>' + esc(o.task) + "</td><td></td><td>" + esc(o.category) + "</td><td>" + esc(o.priority) + "</td><td>" + esc(o.status) + "</td><td>" + esc(o.asg) + '</td><td></td><td></td><td>' + esc(o.est) + '</td><td></td></tr>').join("")
        + own.map(([t, i]) => rowHtml(t, i)).join("");
    }).join("");
  }
  // The original tab's own tasks, read once per tab (↻ reads again).
  async function loadOrig(k, fresh) {
    const j = jobs[k]; if (!j || j.gid == null || !SHEET_RE.test(j.sheet || "")) return;
    if (!fresh && j.orig && String(j.origGid) === String(j.gid)) return;
    j.origLoading = true; j.origErr = ""; redraw(k);
    const r = await send({ type: "WN_CLIENTS", sheet: withGid(j.sheet, j.gid), plain: true });
    j.origLoading = false;
    if (!r || !r.ok || !Array.isArray(r.values)) j.origErr = (r && r.error) || "no answer";
    else { j.orig = parseOrig(r.values, addDays(ownRange(j)[0], 0)); j.origGid = j.gid; j.origAt = Date.now(); }
    saveJobs(); redraw(k);
  }
  function bulkValue(f) {
    if (f === "asg") return '<select class="wn-bval">' + optsAsg("") + "</select>";
    if (f === "priority") return '<select class="wn-bval">' + PRIORITIES.map((p) => "<option" + (p === "Normal" ? " selected" : "") + ">" + p + "</option>").join("") + "</select>";
    if (f === "category") return '<input class="wn-bval" list="wnCatDl" value="Technical" placeholder="empty = leave the column empty" />';
    if (f === "status") return '<input class="wn-bval" list="wnStatusDl" value="To Do" />';
    if (f === "dev") return '<select class="wn-bval"><option value="1">Technical To Dev</option><option value="0">Not dev</option></select>';
    return '<input class="wn-bval" placeholder="e.g. 1h 30m" />';
  }
  function jobHtml(k, j) {
    const wk = [...new Set(j.tasks.slice().sort((a, b) => String(a.week.start).localeCompare(String(b.week.start))).map((t) => t.week.label))], s = sel[k] || new Set();
    const est = j.notes.filter((n) => /->|empty|not understood/.test(n)), other = j.notes.filter((n) => !est.includes(n)), notes = [["Estimates", est], ["Borderline Task Type", other], ["Flags", j.flags]].filter(([, l]) => l.length);
    const filled = j.filled ? '<span class="wn-done">Filled ' + new Date(j.filled.at).toLocaleString() + (j.filled.where ? " (" + (j.filled.where === "staging" ? "staging" : j.filled.where) + ")" : "") + ": " + j.filled.added + " added" + (j.filled.rows && j.filled.rows.length ? ", rows " + esc(j.filled.rows.join(", ")) : "") + (j.filled.skipped ? ", " + j.filled.skipped + " already there" : "") + (j.filled.url ? ' · <a href="' + esc(j.filled.url) + '" target="_blank" rel="noopener">Open the tab ↗</a>' : "") + "</span>" : "";
    const tabOpts = j.tabs ? '<option value="">(pick the tab)</option>' + j.tabs.map((t) => '<option value="' + esc(t.gid) + '"' + (String(t.gid) === String(j.gid) ? " selected" : "") + ">" + esc(t.name) + (t.task ? "" : " (no Task column)") + "</option>").join("") : '<option value="">' + (SHEET_RE.test(j.sheet || "") ? "loading the tabs…" : "paste the sheet link") + "</option>";
    const rowHtml = (t, i) => '<tr data-i="' + i + '" data-wk="' + esc(t.week.start) + '" class="' + (t.skip ? "wn-skip" : "") + '"><td><span class="wn-drag" title="Drag to another week or place">⠿</span><input type="checkbox" class="wn-sel"' + (s.has(i) ? " checked" : "") + " /></td>"
        + '<td class="wn-wk"><button type="button" class="wn-wkbtn" title="Move to another week">' + esc(t.week.label) + "<small>" + esc(t.week.start) + " → " + esc(t.week.due) + "</small></button>" + (t.skip ? '<small class="wn-out">left out</small>' : "") + "</td>"
        + '<td class="' + (t.task ? "" : "wn-miss") + '"><textarea class="wn-e" data-f="task" rows="2">' + esc(t.task) + "</textarea></td>"
        + '<td class="wn-long' + (t.client || t.noCd ? "" : " wn-miss") + (t.noCd ? " wn-cdoff" : "") + '"><label class="wn-tt wn-cdl" title="Untick to leave this task\'s Client Description cell empty in the sheet (the text stays here)"><input type="checkbox" class="wn-cdon"' + (t.noCd ? "" : " checked") + " /> Add</label>" + '<textarea class="wn-e" data-f="client" rows="3" placeholder="empty - write it or leave it">' + esc(t.client) + "</textarea></td>"
        + '<td><input class="wn-e wn-cat" data-f="category" list="wnCatDl" value="' + esc(catOf(t)) + '" placeholder="empty" /></td>'
        + '<td><select class="wn-e" data-f="priority">' + PRIORITIES.map((p) => "<option" + (p === (t.priority || "Normal") ? " selected" : "") + ">" + p + "</option>").join("") + "</select></td>"
        + '<td><input class="wn-e wn-st" data-f="status" list="wnStatusDl" value="' + esc(t.status || "To Do") + '" /></td>'
        + '<td class="' + (t.asg ? "" : "wn-soft") + '"><select class="wn-e" data-f="asg">' + optsAsg(t.asg) + "</select></td>"
        + '<td class="wn-long">' + (t.id ? '<small class="wn-tid">' + esc(t.id) + "</small>" : "") + '<textarea class="wn-e wn-desc" data-f="desc" rows="3">' + esc(t.desc) + "</textarea></td>"
        + '<td><label class="wn-tt"><input type="checkbox" class="wn-e" data-f="dev"' + (t.dev ? " checked" : "") + " /> Technical To Dev</label></td>"
        + '<td class="' + (t.est ? "" : "wn-miss") + '"><input class="wn-e wn-est" data-f="est" value="' + esc(t.est) + '" placeholder="e.g. 1h 30m" /></td>'
        + '<td class="wn-ract"><button type="button" class="wn-rdup" title="Duplicate this task">⧉</button><button type="button" class="wn-rdel" title="Delete this task">🗑</button></td></tr>';
    const out = j.tasks.filter((t) => t.skip).length, gaps = hasGaps(j.tasks), allDev = j.tasks.length && j.tasks.every((t) => t.dev);
    const open = jobOpen[k] !== false, tabName = ((j.tabs || []).find((t) => String(t.gid) === String(j.gid)) || {}).name;
    const state = j.filled ? '<span class="wn-jstate ok">✓ Filled ' + new Date(j.filled.at).toLocaleDateString() + "</span>" : '<span class="wn-jstate">Not filled yet</span>';
    return '<div class="card wn-job' + (open ? "" : " wn-shut") + '" data-k="' + esc(k) + '">'
      + '<div class="wn-jh"><div><h3><button type="button" class="wn-jtog" aria-expanded="' + open + '"><span class="wn-chev" aria-hidden="true">▸</span>' + esc(j.client) + "</button> " + state + (j.write ? ' <span class="wn-jstate warn">writes into the original</span>' : "") + '</h3><small>' + j.tasks.length + " tasks from " + esc(j.used) + " · " + j.per + " a week · " + esc(wk[0] || "") + (wk.length > 1 ? " to " + esc(wk[wk.length - 1]) : "") + " · made " + new Date(j.at).toLocaleString() + (out ? " · " + out + " left out" : "") + '</small></div>'
      + '<div class="wn-jb"><button type="button" class="wn-jcsv">CSV</button><button type="button" class="wn-jdel" title="Forget these tasks">Remove</button></div></div>'
      + '<div class="wn-jbody"' + (open ? "" : " hidden") + ">"
      + '<details class="wn-jset"' + (j.gid ? "" : " open") + '><summary>⚙ Sheet: <b>' + esc(tabName || (j.gid ? "tab " + j.gid : "pick the original tab")) + "</b> · Fill writes to <b>" + (j.write ? "the original" : stageNow() === "copy" ? "this client's copy" : "the staging tab") + "</b></summary>"
      + '<div class="wn-grid"><label class="wn-fld">Original What\'s Next sheet (read)<input type="url" class="wn-jsheet" value="' + esc(j.sheet) + '" placeholder="https://docs.google.com/spreadsheets/d/…" /></label>'
      + '<label class="wn-fld">Original tab<select class="wn-jtab">' + tabOpts + '</select><small class="wn-tabnote">' + esc(j.tabNote || "") + "</small></label></div>"
      + (!j.write && stageNow() === "tabs" ? stagingField(j) : !j.write && wcfg[cnorm(j.client)] && wcfg[cnorm(j.client)].copy ? '<p class="wn-stnote">This client\'s copy of the workbook: <a href="' + esc(wcfg[cnorm(j.client)].copy) + '" target="_blank" rel="noopener">Open ↗</a></p>' : "")
      + '<label class="wn-write"><input type="checkbox" class="wn-jwrite"' + (j.write ? " checked" : "") + ' /> Write straight into the original' + (j.write ? ' <b>- on: Fill changes the client\'s real sheet</b>' : ' <small>(off: tasks go to ' + (stageNow() === "copy" ? "this client's copy of the workbook" : "its tab in the staging workbook") + ")</small>") + "</label></details>"
      + (j.tabAlerts && j.tabAlerts.length ? '<div class="wn-alert"><b>The original What\'s Next tab changed</b><ul>' + j.tabAlerts.map((x) => "<li>" + esc(x) + "</li>").join("") + '</ul><small>Want a different tab on purpose? Pick it under <b>Original tab</b> - your pick is kept and not changed again.</small></div>' : "")
      + (notes.length ? '<details class="wn-notes"><summary>Notes (' + notes.reduce((a, [, l]) => a + l.length, 0) + ")</summary>" + notes.map(([h, l]) => "<b>" + h + "</b><ul>" + l.map((x) => "<li>" + esc(x) + "</li>").join("") + "</ul>").join("") + "</details>" : "")
      + '<div class="wn-bulk"><div class="wn-brow"><span class="wn-bwho">' + (s.size ? "<b>" + s.size + " ticked</b> <button type=\"button\" class=\"wn-link wn-bclear\">clear</button>" : "Tick rows to change some, or change <b>all " + j.tasks.length + "</b>") + "</span>"
      + '<span class="wn-bgrp"><select class="wn-bf" title="What to change"><option value="asg">Assignee</option><option value="category">Category</option><option value="priority">Priority</option><option value="status">Status</option><option value="dev">Task Type</option><option value="est">Estimate</option></select><span class="wn-bv">' + bulkValue("asg") + '</span><button type="button" class="wn-bset">Set</button></span>'
      + '<span class="wn-bgrp"><button type="button" class="wn-bweek" title="Pick any day of the week on the calendar">📅 Move to week</button><button type="button" class="wn-bdup">Duplicate</button><button type="button" class="wn-bskip" title="Left-out tasks stay here but are not filled or put in the CSV">Leave out / back</button><button type="button" class="wn-bdel wn-danger">Delete</button></span>'
      + ((undo[k] || []).length ? '<button type="button" class="wn-bundo" title="Ctrl+Z">↶ Undo ' + esc(undo[k][undo[k].length - 1].what) + (undo[k].length > 1 ? " (" + undo[k].length + ")" : "") + "</button>" : "") + "</div>"
      + '<div class="wn-brow wn-brow2"><button type="button" class="wn-bai" title="Chrome\'s built-in AI writes the Client Description again from the finding">✨ Rewrite Client Description</button>'
      + '<details class="wn-fr"><summary>Find &amp; replace</summary><span class="wn-bgrp"><input class="wn-bfind" placeholder="find" /> → <input class="wn-brepl" placeholder="replace with" /><select class="wn-bin"><option value="task,client,desc">in all text</option><option value="task">in Task</option><option value="client">in Client Description</option><option value="desc">in Task Description</option></select><button type="button" class="wn-breplgo">Replace</button></span></details></div></div>'
      + '<div class="wn-origline">' + origLine(j) + (gaps ? ' <button type="button" class="wn-gaps" title="Move the later weeks up so the weeks follow each other">Close week gaps</button>' : "") + "</div>"
      + '<div class="wn-tw"><table class="wn-tbl wn-rt"><thead><tr><th><input type="checkbox" class="wn-selall" title="Tick all"' + (s.size && s.size === j.tasks.length ? " checked" : "") + ' /></th><th>Week</th><th>Task</th><th><label class="wn-ttall" title="Tick or untick Client Description on every task (untick = the column stays empty in the sheet; the text stays here)"><input type="checkbox" class="wn-cdall"' + (j.tasks.length && j.tasks.every((t) => !t.noCd) ? " checked" : "") + ' /> Client Description</label></th><th>Category</th><th>Priority</th><th>Status</th><th>Assignee</th><th>Task Description</th><th><label class="wn-ttall" title="Tick or untick Task Type on every task (untick = the column stays empty, e.g. for non-technical departments)"><input type="checkbox" class="wn-devall"' + (allDev ? " checked" : "") + ' /> Task Type</label></th><th>Est.</th><th></th></tr></thead><tbody>'
      + weekRows(j, k, rowHtml)
      + "</tbody></table></div>"
      + '<button type="button" class="wn-add">+ Add a task</button>'
      + sheetPreview(j)
      + '<div class="wn-jf"><label class="wn-forcel" title="Fill even when some tasks have no Client Description, estimate or assignee"><input type="checkbox" class="wn-force"' + (force ? " checked" : "") + ' /> Don\'t ask about empty fields</label><span class="wn-jmsg">' + filled + '</span>' + (j.filled && j.filled.fillId ? '<button type="button" class="wn-junfill" title="Deletes the rows this Fill wrote into the sheet (rows already sent to ClickUp stay)">' + UNFILL_LABEL + "</button>" : "") + '<button type="button" class="primary wn-jfill">' + fillLabel(j) + "</button></div></div></div>";
  }
  // ❓ How it works: four steps; Show me opens that part of the page and points at it.
  const HOW = [
    { t: "Save each client's What's Next tab", p: "In <b>🗂 Clients' What's Next tabs</b>, click <b>+ Add a client</b>, pick the client and paste its original What's Next tab link (open that tab first so the link ends in <code>#gid=…</code>). Saved once by anyone, the whole team gets it.", go: '.wn-sec[data-sec="tabs"]' },
    { t: "Create tasks from an audit", p: "In <b>📥 Create tasks from audits</b>, drop the audit files (HTML or XLSX, one client or many) or paste Drive links, set tasks a week and the first week, then click <b>Create tasks</b>. Nothing is written yet.", go: '.wn-sec[data-sec="create"]' },
    { t: "Review, then Fill", p: "Each client gets a card under <b>Review before filling</b>. Yellow cells are empty: fill them in, drag tasks between weeks, tick rows to change many at once, then click <b>Fill</b>. The original tab is only read; tasks go to the staging tab unless you choose otherwise.", go: ".wn-review" },
    { t: "Keep ClickUp and the tab in step", p: "One task: open it in the task panel and click <b>📤 Send to What's Next</b>. A whole client: <b>⇄ Compare with ClickUp</b> next to the client, pick the direction for each difference and click <b>Apply</b>. Try it on a test copy (a duplicate of the tab) first.", go: ".wn-otw" },
  ];
  let howAt = 0;
  function wireHow() {
    const btn = $(".wn-howbtn"), box = $(".wn-how");
    const paint = () => {
      const s = HOW[howAt];
      box.innerHTML = '<div class="wn-howh"><b>How it works</b><button type="button" class="wn-howx" aria-label="Close">✕</button></div>'
        + '<ol class="wn-howdots">' + HOW.map((x, i) => '<li><button type="button" data-i="' + i + '"' + (i === howAt ? ' class="on" aria-current="step"' : "") + "><i>" + (i + 1) + "</i><span>" + esc(x.t) + "</span></button></li>").join("") + "</ol>"
        + '<div class="wn-howb"><b>' + (howAt + 1) + ". " + esc(s.t) + "</b><p>" + s.p + "</p></div>"
        + '<div class="wn-howf"><button type="button" class="wn-howback"' + (howAt ? "" : " disabled") + '>← Back</button><button type="button" class="wn-howshow">👀 Show me</button>'
        + (howAt < HOW.length - 1 ? '<button type="button" class="primary wn-hownext">Next →</button>' : '<button type="button" class="primary wn-howdone">Got it</button>') + "</div>";
      box.querySelectorAll(".wn-howdots button").forEach((b) => { b.onclick = () => { howAt = Number(b.dataset.i); paint(); }; });
      const close = () => { box.hidden = true; btn.setAttribute("aria-expanded", "false"); };
      box.querySelector(".wn-howx").onclick = close;
      box.querySelector(".wn-howback").onclick = () => { howAt--; paint(); };
      const nx = box.querySelector(".wn-hownext"); if (nx) nx.onclick = () => { howAt++; paint(); };
      const dn = box.querySelector(".wn-howdone"); if (dn) dn.onclick = () => { howAt = 0; close(); };
      box.querySelector(".wn-howshow").onclick = () => {
        const el = root.querySelector(s.go), sec = el && el.closest(".wn-sec");
        if (sec) sec.open = true;
        if (!el || !el.offsetParent) { box.querySelector(".wn-howb p").insertAdjacentHTML("beforeend", "<br><small>Nothing here yet - it appears after the step before.</small>"); return; }
        el.scrollIntoView({ block: "center", behavior: "smooth" });
        el.classList.remove("wn-flash"); void el.offsetWidth; el.classList.add("wn-flash");
      };
    };
    btn.onclick = () => { box.hidden = !box.hidden; btn.setAttribute("aria-expanded", String(!box.hidden)); if (!box.hidden) paint(); };
  }
  function paintStageEx() { const ds = root && root.querySelector(".wn-destsum"); if (ds) ds.textContent = stageNow() === "copy" ? "a copy of each client's workbook" : "one staging workbook, a tab per client"; const v = stageNow(), b = root && root.querySelector("#wnStageEx"); if (b) b.querySelectorAll("[data-md]").forEach((e) => e.classList.toggle("on", e.dataset.md.split(" ").includes(v))); }
  const stagingOf = (j) => { const ck = cnorm(j.client), c = findClient(j.client); return (wcfg[ck] && wcfg[ck].staging != null ? wcfg[ck].staging : c && c.staging) || ""; };
  const stageNow = () => (root && root.querySelector(".wn-stage-copy") && root.querySelector(".wn-stage-copy").checked ? "copy" : "tabs");
  const fillLabel = (j) => (j.filled ? "Fill again" : "Fill ") + (j.filled ? "" : j.write ? "the original" : stageNow() === "copy" ? "the copy" : "the staging tab");
  function renderReview(newOnTop) {
    const box = root.querySelector(".wn-review"), keys = Object.keys(jobs).sort((a, b) => (newOnTop && newOnTop.includes(b)) - (newOnTop && newOnTop.includes(a)) || jobs[b].at - jobs[a].at);
    if (!keys.length) { box.innerHTML = ""; return; }
    // Reviews not filled yet (and the ones just made) come first; filled ones wait closed under Earlier reviews.
    const cur = keys.filter((k) => !jobs[k].filled || (newOnTop && newOnTop.includes(k))), old = keys.filter((k) => !cur.includes(k));
    const lead = cur.length ? cur : old;
    keys.forEach((k) => { if (!(k in jobOpen) || (newOnTop && newOnTop.includes(k))) jobOpen[k] = false; });
    if (!lead.some((k) => jobOpen[k])) jobOpen[lead[0]] = true;
    if (newOnTop && newOnTop.length) keys.forEach((k) => { jobOpen[k] = k === newOnTop[0]; });
    const unfilled = keys.filter((k) => !jobs[k].filled);
    box.innerHTML = '<div class="wn-rh"><div><h2>Review before filling</h2><p class="hint">Every column that goes into the tab. Yellow = empty. Edit a cell, or tick rows and change them together. Edits are kept: Fill (or Fill again if the tab was emptied) never re-runs the AI.</p></div>'
      + (unfilled.length > 1 ? '<button type="button" class="primary wn-fillall" title="Fills every client not filled yet">Fill all ' + unfilled.length + " tabs</button>" : "") + "</div>"
      + (cur.length ? cur : old).map((k) => jobHtml(k, jobs[k])).join("")
      + (cur.length && old.length ? '<details class="wn-earlier"><summary>Earlier reviews <span class="wn-n">' + old.length + "</span> <small>already filled</small></summary>" + old.map((k) => jobHtml(k, jobs[k])).join("") + "</details>" : "");
    box.querySelectorAll(".wn-job").forEach(wireJob);
    const fa = box.querySelector(".wn-fillall");
    if (fa) fa.onclick = async () => { fa.disabled = true; for (const el of box.querySelectorAll(".wn-job")) if (!jobs[el.dataset.k].filled) await fillJob(el, true); fa.disabled = false; };
    keys.forEach((k) => { if (!jobs[k].tabs && SHEET_RE.test(jobs[k].sheet || "")) resolveTab(k).then(() => { redraw(k); loadOrig(k); }); else loadOrig(k); });
  }
  function redraw(k) {
    const el = root.querySelector('.wn-job[data-k="' + CSS.escape(k) + '"]'); if (!el || !jobs[k]) return;
    const open = [...el.querySelectorAll("details[open]")].map((d) => d.closest("tr") ? d.closest("tr").dataset.i : "." + d.className.split(" ")[0]);
    el.outerHTML = jobHtml(k, jobs[k]);
    const nel = root.querySelector('.wn-job[data-k="' + CSS.escape(k) + '"]');
    open.forEach((i) => { const d = i[0] === "." ? nel.querySelector("details" + i) : nel.querySelector('tr[data-i="' + i + '"] details'); if (d) d.open = true; });
    wireJob(nel);
  }
  function wireJob(el) {
    const k = el.dataset.k, j = () => jobs[k], q = (s) => el.querySelector(s);
    const s = sel[k] = sel[k] || new Set();
    q(".wn-jtog").onclick = () => {
      // one client open at a time: opening this one closes the others
      if (jobOpen[k] === false) root.querySelectorAll(".wn-job").forEach((o) => { if (o !== el && jobOpen[o.dataset.k] !== false) { jobOpen[o.dataset.k] = false; o.classList.add("wn-shut"); o.querySelector(".wn-jbody").hidden = true; o.querySelector(".wn-jtog").setAttribute("aria-expanded", "false"); } });
      jobOpen[k] = !(jobOpen[k] !== false); el.classList.toggle("wn-shut", !jobOpen[k]); q(".wn-jbody").hidden = !jobOpen[k]; q(".wn-jtog").setAttribute("aria-expanded", String(jobOpen[k])); };
    const picked = () => (s.size ? [...s] : j().tasks.map((_, i) => i));
    const done = (t) => { saveJobs(); redraw(k); if (t) root.querySelector('.wn-job[data-k="' + CSS.escape(k) + '"] .wn-jmsg').textContent = t; };
    el.querySelectorAll(".wn-e").forEach((inp) => {
      const ev = inp.tagName === "SELECT" || inp.type === "checkbox" ? "change" : "input";
      inp.addEventListener(ev, () => {
        const t = j().tasks[inp.closest("tr").dataset.i], f = inp.dataset.f;
        t[f] = inp.type === "checkbox" ? inp.checked : inp.value;
        if (f !== "dev" && f !== "desc") (inp.closest(".wn-subf") || inp.closest("td")).classList.toggle(f === "asg" ? "wn-soft" : "wn-miss", !String(t[f]).trim());
        el.dataset.ok = ""; saveJobs();
      });
    });
    el.querySelectorAll(".wn-sel").forEach((c) => { c.onchange = () => { const i = Number(c.closest("tr").dataset.i); if (c.checked) s.add(i); else s.delete(i); redraw(k); }; });
    q(".wn-selall").onchange = () => { if (q(".wn-selall").checked) j().tasks.forEach((_, i) => s.add(i)); else s.clear(); redraw(k); };
    // Every bulk change can be undone once (the list before it is kept).
    const snap = (what) => { const u = undo[k] = undo[k] || []; u.push({ what, tasks: JSON.parse(JSON.stringify(j().tasks)) }); if (u.length > 30) u.shift(); lastUndo = k; };
    const n = () => picked().length, all = () => !s.size;
    const byWeek = () => sortByWeek(j().tasks);
    const cal = (anchor, cb, from) => { if (window.PcmCalendar && typeof window.PcmCalendar.pick === "function") window.PcmCalendar.pick(anchor, { value: from ? new Date(from + "T12:00:00").getTime() : Date.now(), what: "week (its Monday to Friday is used)", onPick: (ms) => { if (ms) cb(new Date(ms)); }, onClose: () => {} }); };
    q(".wn-bf").onchange = () => { q(".wn-bv").innerHTML = bulkValue(q(".wn-bf").value); };
    q(".wn-bset").onclick = () => {
      const f = q(".wn-bf").value, raw = q(".wn-bval").value, v = f === "dev" ? raw === "1" : raw.trim(), label = q(".wn-bf").selectedOptions[0].text;
      if (f === "est" && !v) { q(".wn-jmsg").textContent = "Type the estimate first (e.g. 1h 30m)."; return; }
      snap(label.toLowerCase()); picked().forEach((i) => { j().tasks[i][f] = v; });
      done(label + " set on " + (all() ? "all " : "") + n() + " task" + (n() === 1 ? "" : "s") + ".");
    };
    q(".wn-bclear") && (q(".wn-bclear").onclick = () => { s.clear(); redraw(k); });
    q(".wn-breplgo").onclick = () => { snap("replace"); const c = replaceIn(j().tasks, picked(), q(".wn-bfind").value, q(".wn-brepl").value, q(".wn-bin").value.split(",")); if (!c) undo[k].pop(); done(c ? c + " replaced." : "Nothing found to replace."); };
    q(".wn-bskip").onclick = () => { snap("leave out"); const idx = picked(), allOut = idx.every((i) => j().tasks[i].skip); idx.forEach((i) => { j().tasks[i].skip = !allOut; }); done(allOut ? idx.length + " put back." : idx.length + " left out (kept here, not filled, not in the CSV)."); };
    q(".wn-bweek").onclick = () => cal(q(".wn-bweek"), (d) => { snap("move"); const c = n(), wk = moveTo(j().tasks, picked(), d); byWeek(); s.clear(); done(c + " moved to " + wk.label + "."); });
    q(".wn-bdup").onclick = () => { if (all()) { q(".wn-jmsg").textContent = "Tick the tasks to duplicate first."; return; } snap("duplicate"); const c = n(); j().tasks = dupTasks(j().tasks, picked()); s.clear(); done(c + " duplicated (marked (copy))."); };
    q(".wn-bdel").onclick = () => {
      const b = q(".wn-bdel");
      if (!b.dataset.sure) { b.dataset.sure = "1"; b.textContent = "Delete " + (all() ? "ALL " : "") + n() + "? Click again"; setTimeout(() => { if (b.isConnected) { delete b.dataset.sure; b.textContent = "Delete"; } }, 4000); return; }
      snap("delete"); const c = n(); j().tasks = dropTasks(j().tasks, picked()); s.clear(); done(c + " deleted.");
    };
    q(".wn-bundo") && (q(".wn-bundo").onclick = () => { const u = (undo[k] || []).pop(); if (!u) return; j().tasks = u.tasks; lastUndo = k; s.clear(); done("Undone: " + u.what + "."); });
    q(".wn-bai").onclick = async () => {
      const b = q(".wn-bai"), idx = picked(), flags = [], m = (t) => { q(".wn-jmsg").textContent = t; };
      b.disabled = true; snap("rewrite");
      await describe(idx.map((i) => ({ t: j().tasks[i], f: srcOf(j().tasks[i]) })), true, m, flags);
      done("Client Description rewritten for " + idx.length + "." + (flags.length ? " " + flags.join("; ") : ""));
    };
    el.querySelectorAll(".wn-wkbtn").forEach((bt) => { bt.onclick = () => { const i = Number(bt.closest("tr").dataset.i); cal(bt, (d) => { snap("move"); const wk = moveTo(j().tasks, [i], d); byWeek(); s.clear(); done("Moved to " + wk.label + "."); }, j().tasks[i].week.start); }; });
    el.querySelectorAll(".wn-rdup").forEach((bt) => { bt.onclick = () => { snap("duplicate"); j().tasks = dupTasks(j().tasks, [Number(bt.closest("tr").dataset.i)]); s.clear(); done("Duplicated."); }; });
    el.querySelectorAll(".wn-rdel").forEach((bt) => { bt.onclick = () => {
      if (!bt.dataset.sure) { bt.dataset.sure = "1"; bt.textContent = "Sure?"; bt.classList.add("wn-danger"); setTimeout(() => { if (bt.isConnected) { delete bt.dataset.sure; bt.textContent = "🗑"; bt.classList.remove("wn-danger"); } }, 4000); return; }
      snap("delete"); j().tasks = dropTasks(j().tasks, [Number(bt.closest("tr").dataset.i)]); s.clear(); done("Deleted.");
    }; });
    q(".wn-add").onclick = () => { const t = j().tasks, last = t.length ? t[t.length - 1].week : weekOf(first); snap("add"); t.push(blankTask(last, $(".wn-asg").value)); s.clear(); done("Added an empty task in " + last.label + " - fill in its Task."); const ta = root.querySelector('.wn-job[data-k="' + CSS.escape(k) + '"] tr[data-i="' + (t.length - 1) + '"] textarea[data-f="task"]'); if (ta) { ta.focus(); ta.scrollIntoView({ block: "center" }); } };
    q(".wn-cdall").onchange = () => { const on = q(".wn-cdall").checked; snap("client description"); j().tasks.forEach((t) => { t.noCd = !on; }); done(on ? "Client Description added on every task." : "Client Description left empty on every task (the text stays here: tick to add it back)."); };
    el.querySelectorAll(".wn-cdon").forEach((c) => { c.onchange = () => { const t = j().tasks[c.closest("tr").dataset.i]; snap("client description"); t.noCd = !c.checked; done(); }; });
    q(".wn-devall").onchange = () => { const on = q(".wn-devall").checked; snap("task type"); j().tasks.forEach((t) => { t.dev = on; }); done(on ? "Task Type set to Technical To Dev on every task." : "Task Type emptied on every task."); };
    q(".wn-gaps") && (q(".wn-gaps").onclick = () => { snap("close gaps"); const c = closeGaps(j().tasks); byWeek(); s.clear(); done(c + " task" + (c === 1 ? "" : "s") + " moved up - the weeks now follow each other."); });
    el.querySelectorAll(".wn-oref").forEach((b) => { b.onclick = () => loadOrig(k, true); });
    el.querySelectorAll(".wn-otog").forEach((b) => { b.onclick = () => { origOpen[k] = !origOpen[k]; redraw(k); }; });
    q(".wn-force").onchange = async () => { force = q(".wn-force").checked; const p = await store.get("wnPrefs", {}); p.force = force; await store.set("wnPrefs", p); };
    // Drag a task (by ⠿) onto a task (goes before it) or a week heading / shaded row (goes to that week).
    el.querySelectorAll(".wn-drag").forEach((h) => { h.onmousedown = () => { h.closest("tr").draggable = true; }; });
    el.querySelectorAll("tr[data-i]:not(.wn-sub)").forEach((tr) => {
      tr.ondragstart = (e) => { e.dataTransfer.setData("text/plain", tr.dataset.i); e.dataTransfer.effectAllowed = "move"; tr.classList.add("wn-dragging"); };
      tr.ondragend = () => { tr.draggable = false; tr.classList.remove("wn-dragging"); };
    });
    el.querySelectorAll("tbody tr[data-wk]").forEach((tr) => {
      tr.ondragover = (e) => { e.preventDefault(); tr.classList.add("wn-over"); };
      tr.ondragleave = () => tr.classList.remove("wn-over");
      tr.ondrop = (e) => {
        e.preventDefault(); tr.classList.remove("wn-over");
        const from = Number(e.dataTransfer.getData("text/plain")); if (!Number.isFinite(from) || !j().tasks[from]) return;
        const wk = weekOf(addDays(tr.dataset.wk, 0)), before = tr.dataset.i != null ? Number(tr.dataset.i) : tr.classList.contains("wn-orow") ? (j().tasks.findIndex((t) => t.week.start === wk.start) >= 0 ? j().tasks.findIndex((t) => t.week.start === wk.start) : null) : null;
        if (before === from) return;
        snap("move"); j().tasks = dragTo(j().tasks, from, before, wk); s.clear(); done("Moved to " + wk.label + ".");
      };
    });
    q(".wn-jsheet").onchange = async () => { j().sheet = q(".wn-jsheet").value.trim(); j().fallback = false; j().manual = false; rememberSheet(j().client, j().sheet); j().orig = null; await resolveTab(k, true); redraw(k); loadOrig(k, true); };
    q(".wn-jtab").onchange = async () => {
      const gid = q(".wn-jtab").value === "" ? null : q(".wn-jtab").value, t = (j().tabs || []).find((x) => String(x.gid) === String(gid));
      j().gid = gid; j().manual = gid != null; j().tabNote = gid != null ? "Picked by you (kept for this client)." : ""; j().tabAlerts = []; j().orig = null;
      const cfg = await store.get("wnCfg", {}), ck = cnorm(j().client); cfg[ck] = { ...(cfg[ck] || {}) }; if (t) cfg[ck].pin = { gid: t.gid, name: t.name }; else delete cfg[ck].pin; await store.set("wnCfg", cfg); wcfg = cfg;
      saveJobs(); redraw(k); loadOrig(k, true);
    };
    q(".wn-jcsv").onclick = () => download(toCsv(j().tasks.filter((t) => !t.skip)), fileSafe(j().client) + "-Whats-Next-" + fileSafe((DEPT_NAME(j().dept || "Technical") || "All")) + ".csv");
    q(".wn-jdel").onclick = () => { if (el.dataset.del) { delete jobs[k]; store.set("wnJobs", jobs); renderReview(); } else { el.dataset.del = "1"; q(".wn-jdel").textContent = "Sure? Remove"; } };
    q(".wn-jstage") && (q(".wn-jstage").onchange = async () => {
      const v = q(".wn-jstage").value.trim(), ck = cnorm(j().client);
      if (v && !SHEET_RE.test(v)) { q(".wn-jmsg").textContent = "That isn't a Google Sheets link."; return; }
      const cfg = await store.get("wnCfg", {}); cfg[ck] = { ...(cfg[ck] || {}), staging: v }; await store.set("wnCfg", cfg); wcfg = cfg; redraw(k);
    });
    q(".wn-jwrite").onchange = async () => { const on = q(".wn-jwrite").checked; j().write = on; const cfg = await store.get("wnCfg", {}), ck = cnorm(j().client); cfg[ck] = { ...(cfg[ck] || {}), write: on }; await store.set("wnCfg", cfg); saveJobs(); redraw(k); };
    q(".wn-jfill").onclick = () => fillJob(el, false);
    if (q(".wn-junfill")) q(".wn-junfill").onclick = () => unfillJob(el);
  }
  async function fillJob(el, quiet) {
    const job = jobs[el.dataset.k], msg = (t, html) => { const m = el.querySelector(".wn-jmsg"); if (html) m.innerHTML = t; else m.textContent = t; };
    let btn = el.querySelector(".wn-jfill");
    { msg("Checking the original's tabs…"); await resolveTab(el.dataset.k, true); }
    const alerts = (job.tabAlerts || []).slice();
    if (alerts.length) redraw(el.dataset.k);
    el = root.querySelector('.wn-job[data-k="' + CSS.escape(el.dataset.k) + '"]') || el;
    const c = checkJob(job);
    if (c.stop.length) { msg("Can't fill: " + c.stop.join("; ") + "."); return; }
    btn = el.querySelector(".wn-jfill");
    if (c.warn.length && !el.dataset.ok && !quiet && !force) { el.dataset.ok = "1"; msg("Check first: " + c.warn.join(", ") + ". Press Fill again to go ahead anyway."); btn.textContent = "Fill anyway"; return; }
    const rows = job.tasks.filter((t) => !t.skip).map(fillRow), sheet = job.gid != null ? withGid(job.sheet, job.gid) : job.sheet;
    btn.disabled = true; msg("Writing " + rows.length + " tasks into " + ((job.tabs || []).find((t) => String(t.gid) === String(job.gid)) || { name: "the tab" }).name + "…");
    const cfg = await store.get("wnCfg", {}), ck = cnorm(job.client), prefs = await store.get("wnPrefs", {});
    const out = job.write ? "write" : stageNow();
    const own = out === "tabs" ? stagingOf(job) : "";
    let tabName = job.client;
    if (own && gidOf(own) != null) {
      const st = await tabsOf(own, true), t = (st.tabs || []).find((x) => String(x.gid) === String(gidOf(own)));
      if (!t) { btn.disabled = false; msg("Not filled: the tab in this client's staging link wasn't found (" + esc(st.err || "deleted or renamed?") + "). Fix the link or empty it."); return; }
      tabName = t.name;
    }
    const fillId = "f" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    const r = await send({ type: "WN_FILL", sheet, rows, out, staging: own || prefs.staging || "", mine: out === "tabs" && !own, copy: (cfg[ck] && cfg[ck].copy) || "", client: tabName, fillId });
    btn.disabled = false; el.dataset.ok = "";
    if (!r || !r.ok) { msg("Not filled: " + ((r && r.error) || "no answer")); btn.textContent = fillLabel(job); return; }
    if (out === "tabs" && r.url) { const c3 = await store.get("wnCfg", {}); c3[ck] = { ...(c3[ck] || {}), stagingTab: String(r.url).replace(/&range=.*$/, "") }; await store.set("wnCfg", c3); wcfg = c3; }
    if (r.staging && !own && r.staging !== prefs.staging) { await store.set("wnPrefs", { ...(await store.get("wnPrefs", {})), staging: r.staging }); $(".wn-staging").value = r.staging; }
    if (r.copy) { const c2 = await store.get("wnCfg", {}); c2[ck] = { ...(c2[ck] || {}), copy: r.copy }; await store.set("wnCfg", c2); wcfg = c2; }
    if (out === "tabs" && !own) loadStaging(); // the hub remembered the workbook and this client's tab
    job.filled = { at: Date.now(), added: r.added, skipped: r.skipped, url: r.url || "", where: r.where, rows: r.rows || [], fillId: r.marked ? fillId : "", book: r.book || "", gid: r.gid, marked: r.marked || 0 }; await store.set("wnJobs", jobs); rememberSheet(job.client, job.sheet);
    const where = r.where === "original" ? "the original tab " + esc(r.tab || "") : r.where === "copy" ? "the copy" + (r.made ? " (just made)" : "") + ", tab " + esc(r.tab || "") : "the staging workbook" + (r.made ? " (just made)" : "") + ", tab " + esc(r.tab || "");
    redraw(el.dataset.k); // the card is drawn again; the full result goes into the new one
    const k3 = el.dataset.k; el = root.querySelector('.wn-job[data-k="' + CSS.escape(k3) + '"]') || el; btn = el.querySelector(".wn-jfill") || btn;
    msg('<span class="wn-done">Done ✓ ' + r.added + " tasks added to " + where + (r.rows && r.rows.length ? " (rows " + esc(r.rows.join(", ")) + ")" : "") + (r.skipped ? ", " + r.skipped + " already there" : "") + "." + (r.unmatched && r.unmatched.length ? ' <span style="color:#b45309">Not one of the tab’s chips, so left as typed: ' + esc(r.unmatched.slice(0, 6).map((u) => u.column + " “" + u.value + "” (" + String(u.task).slice(0, 40) + ")").join("; ")) + (r.unmatched.length > 6 ? " and " + (r.unmatched.length - 6) + " more" : "") + ".</span>" : "") + (r.url ? ' <a href="' + esc(r.url) + '" target="_blank" rel="noopener">Open ↗</a>' : "") + (r.where !== "original" ? " Copy those rows into the original at the same week." : "") + (r.note ? " " + esc(r.note) : "") + "</span>" + (alerts.length ? '<br><span class="wn-warn">Original tab changed: ' + esc(alerts.join(" ")) + "</span>" : ""), true);
    btn.textContent = "Fill again";
  }
  // 🗑 Take back the last fill: the hub deletes the rows it marked; rows already sent to ClickUp stay.
  async function unfillJob(el) {
    const job = jobs[el.dataset.k], f = job && job.filled, b = el.querySelector(".wn-junfill"), m = el.querySelector(".wn-jmsg");
    if (!f || !f.fillId || !b) return;
    if (!b.dataset.sure) { b.dataset.sure = "1"; b.textContent = "Click again: delete the " + f.marked + " rows this Fill added"; setTimeout(() => { if (b.isConnected) { b.dataset.sure = ""; b.textContent = UNFILL_LABEL; } }, 6000); return; }
    b.disabled = true; m.textContent = "Removing the rows this Fill added…";
    const r = await send({ type: "WN_UNFILL", book: f.book, gid: f.gid, fillId: f.fillId });
    b.disabled = false; b.dataset.sure = "";
    if (!r || !r.ok) { m.textContent = "Not removed: " + ((r && r.error) || "no answer"); b.textContent = UNFILL_LABEL; return; }
    job.filled = null; await store.set("wnJobs", jobs); redraw(el.dataset.k);
    const m2 = root.querySelector('.wn-job[data-k="' + CSS.escape(el.dataset.k) + '"] .wn-jmsg');
    if (m2) m2.textContent = "Removed " + r.removed + " row" + (r.removed === 1 ? "" : "s") + " this Fill added." + (r.kept && r.kept.length ? " Kept " + r.kept.length + " already sent to ClickUp (delete them in ClickUp first): " + r.kept.slice(0, 5).join(", ") + "." : "") + " The tasks are still here to fill again.";
  }
  const UNFILL_LABEL = "🗑 Remove what this Fill added";
  // The staging workbook link lives in the team hub (per person), with an optional team default.
  let stagingHub = null;
  async function loadStaging() {
    const r = await send({ type: "WN_STAGING" });
    if (r && r.ok) { stagingHub = r; await applyStaging(); }
  }
  async function putStaging(ch) {
    const r = await send({ type: "WN_STAGING", put: true, ...ch });
    if (r && r.ok) { stagingHub = r; await applyStaging(); }
    else if (ch.team != null) { $(".wn-stshare").checked = !ch.team; say("Not shared: " + ((r && r.error) || "no answer")); }
  }
  async function applyStaging() {
    if (!root || !stagingHub) return;
    const mine = (stagingHub.mine && stagingHub.mine.link) || "", team = stagingHub.team, p = await store.get("wnPrefs", {});
    if (mine && mine !== p.staging) await store.set("wnPrefs", { ...p, staging: mine });
    if (mine && document.activeElement !== $(".wn-staging")) $(".wn-staging").value = mine;
    $(".wn-stshare").checked = !!(team && mine && team.link === mine);
    $(".wn-stshare").disabled = !mine;
    const t = $(".wn-stteam");
    t.hidden = !(team && team.link && !mine);
    if (!t.hidden) {
      t.innerHTML = "The team's staging workbook" + (team.by ? " (shared by " + esc(team.by) + ")" : "") + ': <a href="' + esc(team.link) + '" target="_blank" rel="noopener">open ↗</a> <button type="button" class="wn-link wn-stuse">Use it</button>';
      t.querySelector(".wn-stuse").onclick = () => { $(".wn-staging").value = team.link; putStaging({ link: team.link }); };
    }
  }

  async function render() {
    root = document.getElementById("wnRoot"); if (!root) return;
    if (!built) {
      build(); built = true;
      const p = await store.get("wnPrefs", {});
      if (p.per) $(".wn-per").value = p.per;
      if (p.first) first = monday(new Date(p.first + "T12:00:00"));
      $(".wn-csv").checked = p.csv === true; $(".wn-fill").checked = p.fill !== false;
      if (p.master) $(".wn-master").value = p.master;
      if (p.staging) $(".wn-staging").value = p.staging;
      if (p.dept) { const r = root.querySelector('input[name="wnDept"][value="' + CSS.escape(p.dept) + '"]'); if (r) r.checked = true; }
      paintDept();
      if (p.stage === "copy") { $(".wn-stage-copy").checked = true; $(".wn-stlink").hidden = true; $(".wn-stmore").hidden = true; }
      loadStaging();
      paintStageEx();
      paintFirst();
      jobs = await store.get("wnJobs", {}); wcfg = await store.get("wnCfg", {}); force = p.force === true;
      Object.values(jobs).forEach((j) => { j.origLoading = false; });
      // Ctrl+Z outside a text box undoes the last change in the review (inside one it undoes the typing as usual).
      document.addEventListener("keydown", (e) => {
        if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.key.toLowerCase() !== "z" || !root.offsetParent) return;
        if (e.target.closest && e.target.closest("input:not([type=checkbox]):not([type=radio]), textarea, select, [contenteditable]")) return;
        const k = (undo[lastUndo] || []).length ? lastUndo : Object.keys(undo).find((x) => undo[x].length);
        const b = k && root.querySelector('.wn-job[data-k="' + CSS.escape(k) + '"] .wn-bundo'); if (b) { e.preventDefault(); b.click(); }
      });
      send({ type: "CLICKUP_DEPT_DATA" }).then((r) => {
        names = [...new Set(((r && r.members) || []).map((m) => String(m.name || m.username || m.email || "")).filter(Boolean))].sort((a, b) => a.localeCompare(b));
        $(".wn-asg").innerHTML = optsAsg(p.asg || "");
        renderReview();
      });
      await loadClients();
      renderReview();
    } else await loadClients();
    paintMany();
    syncShared(false);
  }
  // Export report ▾ › What's Next…: close the client panel, open this page for that client.
  function open(site) {
    if (site) { const dom = domainOf(site.url), c = clients.find((x) => x.dom && x.dom === dom); pending = (c && c.name) || site.name || dom; }
    document.querySelector(".sd-back")?.remove();
    if (location.hash !== "#whatsnext") location.hash = "whatsnext"; else render();
  }
  window.PcmWhatsNext = { open, render, ...api };
})();
