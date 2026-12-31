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
    if (!/<div class="finding (?:high|med|low|crit|info)"/.test(String(html))) { const r = fromRoadmap(html, dept); return r.length || r.skipped ? r : fromTaskTables(html, dept); }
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
  const WAITS = /\bon hold\b|\bwaiting (?:on|for)\b|\bblocked\b/i;
  // What the rest of the file says about an item: its table rows ("www to non-www in one hop (now two) - via DNS / Cloudflare rule").
  function roadFacts(html) {
    const out = [];
    for (const m of String(html).matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)) {
      const c = [...m[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((x) => clean(x[1])).filter((x) => x && !/^(?:[\d, ]+|(?:technical|dev|developer|on-?page|off-?page|content|design|local)(?: \+ .*)?)$/i.test(x));
      const row = c.join(" - "); if (c.length > 1 && row.length <= 320) out.push(row); // a longer row lists many jobs
    }
    return [...new Set(out)];
  }
  function factsFor(title, facts) {
    const w = leftWords(title), need = Math.max(2, Math.ceil(w.size * 0.66));
    return (facts || []).map((x) => { const f = leftWords(x); return { x, n: [...w].filter((y) => f.has(y)).length }; }).filter((x) => x.n >= need).sort((a, b) => b.n - a.n).slice(0, 2).map((x) => x.x).join("\n");
  }
  function fromRoadmap(html, dept) {
    const want = dept || "Technical";
    const out = []; out.skipped = 0; out.skippedAreas = {};
    const text = (h) => clean(String(h).replace(/<li[^>]*>/gi, "\n- ").replace(/<\/(p|li|ul|ol|tr)>/gi, "\n")).replace(/[ \t]+/g, " ").replace(/\s*\n\s*/g, "\n").replace(/^\n+|\n+$/g, "");
    const facts = roadFacts(html);
    let group = ""; // a card with only a heading names the ones after it ("Waiting on access"), until the next period
    for (const blk of String(html).split(/<div class="brief">/).slice(1)) {
      const under = group; if (/<h4 class="window"|<h2/.test(blk)) group = "";
      const body = blk.split(/<\/div>\s*(?:<div class="brief">|<h4 class="window"|<h2)/)[0];
      const h = body.match(/<h4[^>]*>([\s\S]*?)<\/h4>/);
      if (!h) continue;
      const areas = [...h[1].matchAll(/class="area ([a-z]+)"/g)].map((m) => m[1]);
      if (!areas.length && !clean(body.slice(h.index + h[0].length))) { group = clean(h[1]); continue; }
      const cats = [...new Set(areas.map((a) => AREA_CAT[a]).filter(Boolean))], cat = want === "all" ? cats[0] || "Technical" : cats.includes(want) ? want : "";
      if (!cat) { out.skipped++; areas.forEach((a) => { out.skippedAreas[AREA[a] || a] = 1; }); continue; }
      const head = clean(h[1].replace(/<span class="area[\s\S]*?<\/span>/g, ""));
      const n = (head.match(/^(\d+)\./) || [])[1] || String(out.length + 1);
      const rest = body.slice(h.index + h[0].length);
      // The card's labelled parts, in the wordings the reports use ("What we do", "What we are doing", "What", "How, step by step"…).
      const LAB = "(?:Why(?: we are doing it)?|What(?: we (?:do|are doing))?|How(?:, step by step)?|Done when|Measured? ?(?:by)?|How we measure it|Risks and dependencies|At a glance)", at = "<(?:strong|b|h5)[^>]*>\\s*";
      const part = (label) => { const m = rest.match(new RegExp(at + "(?:" + label + ")[.:]?\\s*</(?:strong|b|h5)>([\\s\\S]*?)(?=(?:<p[^>]*>\\s*)?" + at + LAB + "[.:]?\\s*</|$)")); return m ? text(m[1]) : ""; };
      const why = part("Why(?: we are doing it)?"), fix = [part("What(?: we (?:do|are doing))?"), part("How(?:, step by step)?")].filter(Boolean).join("\n") || (!why ? text(rest) : ""), measure = part("Measured? ?(?:by)?|How we measure it") || part("Done when");
      out.push({ id: "R-" + n, title: head.replace(/^\d+\.\s*/, "").trim(), facts, ev: why || factsFor(head, facts), why: measure ? "Measure: " + measure : "", fix, est: "", cat, cats: cats.length ? cats : [cat], ...(WAITS.test(head) || WAITS.test(under) ? { wait: WAITS.test(under) ? under : "On hold" } : {}) });
    }
    return out;
  }
  // ---- A strategy / plan HTML without cards: its tables with a Task (Action, Work) column next to an owner, priority, reason
  // or "done when", a New page column, or Page + Changes. The department is the row's owner, else its section's heading.
  // Rows whose owner is outside the departments here (Marketing, Sales, Leadership) are counted in .skipped.
  function fromTaskTables(html, dept) {
    const want = dept || "Technical", out = []; out.skipped = 0; out.skippedAreas = {};
    const DEPT = STRAT_DEPT.concat([[/\bseo\b/i, "On-Page"]]), of = (s, l) => [...new Set(l.filter((x) => x[0].test(s)).map((x) => (x[1] === "Developer" ? "Technical" : x[1])))];
    const src = String(html).replace(/<(style|script)[\s\S]*?<\/\1>/gi, ""), cells = (r) => [...r.matchAll(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/gi)].map((c) => clean(c[1]));
    // The whole job stays in the Fix; the name is its first part.
    const short = (t) => { const m = /[:;.](?=\s)|\s\(/.exec(t.slice(25)), s = m ? t.slice(0, 25 + m.index) : t.replace(/[.;:]$/, ""); return s.length <= 110 ? s : s.slice(0, 110).replace(/\s+\S*$/, "") + "…"; };
    let head = "";
    for (const m of src.matchAll(/<h[1-6][^>]*>([\s\S]*?)<\/h[1-6]>|<table[^>]*>([\s\S]*?)<\/table>/gi)) {
      if (m[1] != null) { head = clean(m[1]); continue; }
      const rows = [...m[2].matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)].map((r) => cells(r[1])), H = (rows[0] || []).map((x) => x.toLowerCase().trim()), at = (re) => H.findIndex((h) => re.test(h));
      const own = at(/^(?:owners?|teams?|department|who|responsible)$/), pi = at(/^(?:pri|priority|p)$/), why = at(/^why\b|^reason/), done = at(/^done when|^how we measure|^measure|^success/), chg = at(/^(?:what )?changes?(?: to make)?$/);
      let ti = at(/^(?:tasks?|actions?|action items?|work|to-?do)(?: \([^)]*\))?$/), pre = "";
      if (ti >= 0 && own < 0 && pi < 0 && why < 0 && done < 0) ti = -1;
      if (ti < 0 && (ti = at(/^new pages?$/)) >= 0) pre = "New page: "; else if (ti < 0 && chg >= 0 && (ti = at(/^pages?$/)) >= 0) pre = "Update ";
      if (ti < 0) continue;
      for (const r of rows.slice(1)) {
        const g = (i) => (i >= 0 && r[i]) || "", job = g(ti); if (!job) continue;
        let cats = own >= 0 && g(own) ? of(g(own), DEPT) : of(head, STRAT_DEPT);
        if (!cats.length && !g(own)) cats = pre ? ["On-Page"] : ["Technical"];
        if (!(want === "all" ? cats.length : cats.includes(want))) { out.skipped++; (cats.length ? cats : [g(own)]).forEach((c) => { out.skippedAreas[c] = 1; }); continue; }
        const title = pre + short(pre === "Update " ? job.replace(/^[A-Z](?=[a-z]+ )/, (c) => c.toLowerCase()) : job), rest = [short(job) === job.replace(/[.;:]$/, "") ? "" : job, pre && g(chg), pre && !g(chg) && r.map((x, i) => (x && ![ti, why, own, pi].includes(i) ? rows[0][i] + ": " + x : "")).filter(Boolean).join("\n")].filter(Boolean).join("\n");
        out.push({ id: "T-" + (out.length + 1), title, ev: g(why), why: g(done) ? "Measure: " + g(done) : "", fix: rest, est: "", cat: want === "all" ? cats[0] : want, cats, whole: true, ...(g(pi) ? { pri: g(pi) } : {}), ...(WAITS.test(job) ? { wait: "On hold" } : {}) });
      }
    }
    return out;
  }
  // ---- A strategy tab (Google Sheet): a header row with Task(s) and Department, and usually Pre-Description, Sub-Tasks
  // and Priority. The department's rows become tasks; a row's real sub-tasks (one a line) each become a task, while
  // notes like "1 Task Should be Fine", "Per Blog as Task" or "Task from Loom [Probably Multiple]" don't. "Dev" rows are Developer work under Technical.
  // Text after the known columns (e.g. "client response: no") is listed in the review's notes.
  const STRAT_NOTE = /task should be fine|^per\b.*\btask\b|\bas (?:a )?task\b|\bprobably (?:multiple|more|several|\d+)\b|^probably\b|^tasks? from (?:the )?(?:loom|video|call|recording)\b|^\d+\s+tasks?\b/i;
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
      const base = { why: "", fix: "", est: "", cat, cats: [...new Set(cats.map((x) => (x === "Developer" ? "Technical" : x)))], plain: true, pri };
      if (subs.length > 1) subs.forEach((s, k) => out.push({ ...base, id: "S-" + (i + 1) + "." + (k + 1), title: s, ev: title + (pre ? ": " + pre : ""), parent: title }));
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
  const taskDesc = (f) => {
    const all = f.ev && f.why && f.fix || !(f.ev || f.why || f.fix), why = String(f.why || "");
    const body = f.plain ? f.ev : all && !/^Measure: /.test(why) ? "Evidence: " + f.ev + "\n\nImpact: " + why + "\n\nFix: " + f.fix // an empty label says nothing
      : [f.ev && "Evidence: " + f.ev, why && (/^Measure: /.test(why) ? "" : "Impact: " + why), f.fix && "Fix: " + f.fix, /^Measure: /.test(why) && why].filter(Boolean).join("\n\n") + (f.from ? "\n\nSource: " + f.from : "");
    return 'Pre Description: "' + body + '"\n\nPre File: ""';
  };
  // What a task still lacks to go into the tab, in words. fmt = the extension's own description format.
  function rowGaps(t, fmt) {
    const out = [], c = fmt && fmt.check ? fmt.check(String(t.desc || "")) : null, v = (c && c.values) || {}, p = (c && c.present) || [];
    if (!String(t.task || "").trim()) out.push("no task name");
    if (c && !(p.includes("Pre Description") && p.includes("Pre File"))) out.push("Task Description isn't in the Pre Description / Pre File format");
    else if (c && !String(v.preDescription || "").trim()) out.push("Pre Description is empty");
    else if (t.src && !t.src.ev && !/evidence:/i.test(t.desc)) out.push("the file gives no evidence or place, add it");
    if (!String(catOf(t)).trim()) out.push("no category");
    if (!t.asg) out.push("no assignee");
    if (!String(t.est || "").trim()) out.push("no estimate");
    if (!t.noCd && !String(t.client || "").trim()) out.push("Client Description is empty");
    return out;
  }
  const WORK_FILE = 'Description: ""\n\nFile: ""';
  const csvCell = (v) => { const s = String(v == null ? "" : v); return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  // The handoff CSV: only Task, Client Description, Task Description, Work File, Task Type, Estimated Time.
  const catOf = (t) => (t.category != null ? t.category : "Technical"); // the What's Next Category column; technical audit tasks are "Technical"
  function toCsv(tasks) {
    const lines = [HEADER.map(csvCell).join(",")];
    for (const t of tasks) {
      const row = HEADER.map(() => "");
      row[1] = t.task; row[2] = catOf(t); row[6] = cdOf(t); row[7] = t.desc; row[8] = WORK_FILE; row[9] = ""; row[12] = t.est;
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
      if (tt.borderline) notes.push(f.id + ": part code, part dashboard work - marked Developer");
      // Client Description starts unticked (made, not sent): tick it in the review to send it. Task Type stays empty.
      return { id: f.id, task: f.title, client: "", noCd: true, ...(f.pri && PRIORITIES.includes(f.pri) ? { priority: f.pri } : {}), desc: taskDesc(f), category: tt.dev ? "Developer" : cat0, est: e.v, week: wk[i] };
    });
    return { tasks, notes };
  }
  // ---- Clients: names match loosely (case, spaces, punctuation, a plural "s" don't matter) ----
  const cnorm = (s) => String(s == null ? "" : s).toLowerCase().replace(/[^a-z0-9]/g, "").replace(/s$/, "");
  const SHEET_RE = /docs\.google\.com\/spreadsheets\/d\/[A-Za-z0-9_-]{20,}/;
  const nameOk = (s) => { const W = (typeof globalThis !== "undefined" ? globalThis : window).PcmWnSync; return W ? W.clientNameOk(s) : !!String(s || "").trim(); };
  // The "all clients' What's Next tabs" sheet -> [{ name, link }]. Header row = the one naming a client column.
  function parseClientSheet(values, links) {
    values = values || []; links = links || [];
    const cell = (r, j) => String((values[r] || [])[j] == null ? "" : values[r][j]).trim();
    const lnk = (r, j) => { const u = String((links[r] || [])[j] || ""); return SHEET_RE.test(u) ? u : SHEET_RE.test(cell(r, j)) ? cell(r, j) : ""; };
    let hr = -1, cc = -1, lc = -1, sc = -1;
    for (let r = 0; r < Math.min(6, values.length) && hr < 0; r++) {
      (values[r] || []).forEach((v, j) => { const k = cnorm(v); if (cc < 0 && /client|name|site|business|project/.test(k) && !/staging|original|link|url|desc|note|comment|task|status|file/.test(k)) cc = j; });
      if (cc >= 0) {
        hr = r; const row = (values[r] || []).map(cnorm);
        row.forEach((k, j) => { if (sc < 0 && j !== cc && /staging/.test(k)) sc = j; });
        row.forEach((k, j) => { if (lc < 0 && j !== cc && j !== sc && /original/.test(k)) lc = j; });
        row.forEach((k, j) => { if (lc < 0 && j !== cc && j !== sc && /whatsnext|whatnext|link|url|tab|sheet|workbook/.test(k)) lc = j; });
      }
    }
    // A header without a client column but with a report's columns: a task report, not a clients list.
    if (hr < 0 && values.slice(0, 6).some((row) => (row || []).filter((v) => /^(task(name)?|.*description|statu|priority|assignee|category)$/.test(cnorm(v))).length > 1)) return [];
    if (hr < 0) { hr = -1; cc = 0; }
    const out = [], seen = {};
    for (let r = hr + 1; r < values.length; r++) {
      const name = cell(r, cc);
      if (SHEET_RE.test(name) || !nameOk(name)) continue; // a sentence is a description, not a client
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
  const fillRow = (t) => ({ week: t.week, cells: { "task": t.task, "category": catOf(t), "priority": t.priority || "Normal", "assignee": t.asg || "", "status": t.status || "To Do", "client description": cdOf(t), "task description": t.desc, "work file": WORK_FILE, "task type": "", "estimated time": t.est } });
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
      if (wk && task) out.push({ n: r + 1, week: { ...wk }, task, asg: cell(r, col.assignee), status: cell(r, col.status), priority: cell(r, col.priority), category: cell(r, col.category), est: cell(r, col.estimatedtime != null ? col.estimatedtime : col.estimate) });
    }
    return out;
  }
  // Whose work a row is, by the client's team and its roles (Insights › Teams › Edit teams). t.share = { cats: its departments,
  // me: my own one, who?, team? }; two departments = one row with both people. role(department) -> a name, or "".
  function shareWho(t, role) {
    const who = t.share.cats.map((d) => [d, t.share.me.includes(d) ? t.asg : role(d)]);
    t.asg = [...new Set(who.map((x) => x[1]).filter(Boolean))].join(", "); t.share.who = who;
  }
  // The What's Next tabs' own chip options (the hub also matches each value to the tab's chip spelling).
  const DEPTS = [["Technical", "Technical"], ["On-Page", "On-Page"], ["Off-Page", "Off-Page & Local"], ["Content", "Content"], ["Design", "Design"], ["all", "All departments"]];
  const deptHint = (n, to) => "From a strategy or roadmap file, only the " + n + " items are taken. From an audit, every finding is taken and goes under " + (to || n) + ".";
  const DEPT_HINT = { Technical: "Tasks get the category Technical. If a task needs the site's code changed, it gets Developer instead.", "On-Page": deptHint("On-Page"), "Off-Page": deptHint("Off-Page and Local", "Off-Page"), Content: deptHint("Content"), Design: deptHint("Design"), all: "Every item is taken, each under its own department. Findings of an audit go under Technical." };
  const deptNow = () => { const r = root && root.querySelector('input[name="wnDept"]:checked'); return r ? r.value : "Technical"; };
  const WS = (typeof globalThis !== "undefined" && globalThis.PcmWnSync) || require("./wn-sync.js"), PRIORITIES = WS.LISTS.prio;
  // A dropdown cell as in the sheet: its own choices, plus any other value this sheet or this task uses.
  const KIND = { category: "cat", priority: "prio", status: "st" };
  const chipSel = (f, v, j, cls) => { const cur = String(v || "").trim(), l = WS.choices(KIND[f], ((j && j.orig) || []).map((o) => o[f]).concat(cur)); return '<select class="' + cls + '"' + (cls === "wn-bval" ? "" : ' data-f="' + f + '"' + dv(cur)) + ' aria-label="' + f + '">' + (f === "category" ? '<option value="" data-v="">(empty)</option>' : "") + l.map((o) => '<option value="' + esc(o) + '"' + dv(o) + (o.toLowerCase() === cur.toLowerCase() ? " selected" : "") + ">" + esc(o) + "</option>").join("") + "</select>"; };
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
  // ---- What is left in a client's files: each item of a strategy / roadmap / audit against the tasks that exist (the
  // What's Next tab's rows and ClickUp's tasks, finished ones too). there = the same task; like = close enough to look at; left = none.
  const LEFT_STOP = new Set("a an the and or of to for in on at by with from into your our their its it is are be as this that all each every new task tasks page pages site website seo update add fix create make set check no not yet now still already".split(" "));
  const leftStem = (w) => { // caching = cache = cached
    if (w.length < 4) return w;
    const x = w.length > 4 && !/(?:eed|ss)$/.test(w) ? w.replace(/(?:ations?|ions?|ings?|ed|es|s)$/, "") : w.replace(/([^s])s$/, "$1"); return (x.length < 3 ? w : x).replace(/e$/, "");
  };
  const leftFlat = (s) => String(s || "").toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, " ").trim();
  const AMOUNT = /^(?:\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)$/;
  const leftNo = (s) => (leftFlat(s).match(/\b(?:phase|part|batch|week|month|round|set|step|post|blog|group|stage|day|article|wave)s? (\d+)\b| (\d{1,2})$/) || []).slice(1).find(Boolean) || ""; // "Blog post 2" isn't "Blog post 1"
  function leftWords(s) { // the words that say what a task is about; a title made only of common words keeps them
    const all = leftFlat(String(s || "").replace(/^\s*(?:\[[^\]]*\]\s*)?(?:[A-Z]{1,4}-\d+(?:\.\w+)?\s*[:.\-–]?\s*|\d+[.)]\s+)/, "")).split(" ").filter(Boolean), w = all.filter((x) => !LEFT_STOP.has(x) && !LEFT_STOP.has(leftStem(x)) && !AMOUNT.test(x)); // "in one hop" and "2-hop" are the same job
    return new Set((w.length ? w : all).map(leftStem));
  }
  function leftScore(a, b) { // 0..1: words in common of both; a short title fully inside a longer one counts as close, never as the same
    if (!a.size || !b.size) return 0;
    let n = 0; a.forEach((x) => { if (b.has(x)) n++; });
    const dice = (2 * n) / (a.size + b.size), inside = n / Math.min(a.size, b.size);
    return Math.max(dice, n >= 3 && inside >= 0.8 ? 0.6 : 0);
  }
  // A strategy item is often a topic with several steps, and its tasks are named after the steps. So each step is held
  // against every task name: the share of the task's words found in that one step, rare words counting more.
  // A page's address in a step says where the work is, not what it is ("including /services/pipe-repair/" isn't about repairing pipes).
  const leftNoUrl = (s) => String(s || "").replace(/https?:\/\/\S+|(^|[\s("'])\/[\w\-./]+/g, "$1 ");
  const leftSteps = (it) => (it.kpi ? [] : [it.title].concat(leftNoUrl(it.fix).split(/\n+|(?<=[.;])\s+/)).map((s) => leftWords(s.replace(/^- /, ""))).filter((w) => w.size > 1).slice(0, 60));
  // items: [{ title, ev, fix, parent? }]; have: [{ task, desc, where, url }]. Returns [{ st, like: [up to 3] }] in the items' order.
  // name: the client's own name says nothing about which task it is ("GMB post - Acme Plumbing").
  function leftMatch(items, have, name) {
    const own = leftWords(name || ""), words = (s) => { const w = leftWords(s), r = new Set([...w].filter((x) => !own.has(x))); return r.size ? r : w; };
    const H = have.map((h) => ({ h, flat: leftFlat(h.task), w: words(h.task), d: leftFlat(h.desc), no: leftNo(h.task),
      // "www 2-hop redirect; mixed-case URL returns 200" is two jobs: each half is compared too
      half: String(h.task || "").split(/\s*;\s*|\s+\+\s+/).map(words).filter((w, i, a) => a.length > 1 && w.size > 1),
      all: leftWords(leftNoUrl(h.task + " " + (h.desc || ""))),
      say: leftNoUrl(h.desc).split(/\n+|(?<=[.;])\s+/).map(words).filter((w) => w.size > 2) }));
    const proof = items.map((i) => [i.ev, i.fix].map((x) => leftFlat(x).slice(0, 160)).filter((x) => x.length >= 60)), uses = {};
    proof.flat().forEach((x) => { uses[x] = (uses[x] || 0) + 1; }); // a text several items share proves nothing about one of them
    const df = {}; H.forEach((x) => x.w.forEach((w) => { df[w] = (df[w] || 0) + 1; }));
    const rare = (w) => Math.log(1 + (H.length + 1) / (df[w] + 0.5)); H.forEach((x) => { x.tot = [...x.w].reduce((a, w) => a + rare(w), 0); });
    return items.map((it, i) => {
      const flat = leftFlat(it.title), w = words(it.title), no = leftNo(it.title), pw = it.parent ? words(it.parent) : null;
      let best = null, top = 0;
      for (const x of H) {
        const same = flat && x.flat === flat, told = x.d && proof[i].some((p) => uses[p] === 1 && x.d.includes(p));
        const half = Math.max(0, ...x.half.map((p) => { const v = leftScore(w, p); return w.size > 2 && p.size > 2 ? v : Math.min(v, 0.8); }));
        let s = same || told ? 1 : Math.max(leftScore(w, x.w), half, pw && leftScore(pw, x.w) >= 0.8 ? 0.6 : 0);
        if (s < 1 || !same && !told) { if (s >= 0.85 && no !== x.no) s = 0.8; if (s < 0.55 && w.size > 2 && x.say.some((p) => [...w].filter((q) => p.has(q)).length / w.size >= 0.8)) s = 0.56; }
        if (s > top) { top = s; best = x.h; if (s === 1) break; }
      }
      if (top >= 0.85) return { st: "there", like: [best] };
      const near = top >= 0.55 ? [{ h: best, s: 2 }] : [], steps = leftSteps(it);
      for (const x of H) {
        // words in a tenth of all task names are what the business does ("pipe repair"), not what the task is: alone they match nothing
        let s = 0; for (const p of steps) { const c = [...x.w].filter((w) => p.has(w)); if (c.length > 1 && c.some((q) => H.length < 20 || df[q] <= H.length / 10)) s = Math.max(s, c.reduce((a, w) => a + rare(w), 0) / x.tot); }
        // named another way: nearly every word of the item is in the task's name and text, one of the name's telling words among them
        if (w.size > 2) { const c = [...w].filter((q) => x.all.has(q)); if (c.length / w.size >= 0.75 && c.some((q) => x.w.has(q) && df[q] <= Math.max(2, H.length / 40))) s = Math.max(s, 1 + c.length / w.size); }
        if (s >= 0.5 && !near.some((n) => leftFlat(n.h.task) === x.flat)) near.push({ h: x.h, s });
      }
      return near.length ? { st: "like", like: near.sort((a, b) => b.s - a.s).slice(0, 3).map((n) => n.h) } : { st: "left", like: [] };
    });
  }
  // One item can hold several jobs. sure = a plain list of them ("redirect in one hop; llms.txt fixed; schema on ..."),
  // split at once; its bullets may only be steps of one job, so those are offered.
  function leftParts(f) {
    const fix = String(f.fix || "").trim(), semi = fix.replace(/\([^)]*\)/g, (x) => x.replace(/;/g, ",")).split(/;\s+/), one = !/\n|[.!?]\s+[A-Z]/.test(fix) && semi.length > 2 && semi.every((x) => x.split(/\s+/).length > 1);
    const list = one ? semi : fix.split("\n").filter((x) => /^- /.test(x)); if (list.length < 2) return { sure: false, parts: [] };
    const parts = list.map((x, i) => {
      const full = x.replace(/^- /, "").replace(/\.$/, "").trim(); let t = full.replace(/\s*\([^)]*\)/g, "").split(/[.!?]\s+(?=[A-Z])|, including /)[0].trim();
      if (t.length > 110) t = t.slice(0, 110).replace(/\s+\S*$/, "") + "…";
      const { facts, ...own } = f, seen = full.match(/\s*\(([^()]*(?:\d|\bnow\b)[^()]*)\)$/); // "(about 1 to 2 seconds to first byte, live crawl)" is what was seen, not what to do
      const ev = [seen && seen[1], factsFor(t, facts), f.ev].filter(Boolean).join("\n");
      return { ...own, ev, id: f.id + "." + (i + 1), title: /^(?:www\b|\S+\.\S)/.test(t) ? t : t.charAt(0).toUpperCase() + t.slice(1), fix: seen ? full.slice(0, seen.index) : full, parent: f.title };
    });
    return { sure: one, parts };
  }
  const leftIn = (f, dept) => dept === "all" || (f.cats || ["Technical"]).includes(dept);
  // The same item in two files is listed once (the first file's).
  function leftOnce(items) {
    const seen = new Set(); return items.filter((i) => { const k = leftFlat(i.title); if (!k || seen.has(k)) return false; seen.add(k); return true; });
  }
  // KPI measures under this month's target, for a department: ideas, not tasks somebody wrote.
  const KPI_DEPT = { Technical: ["technical"], "On-Page": ["onpage"], "Off-Page": ["offpage", "local"], Content: ["content"], Design: [], all: null };
  function leftKpi(T, text, dept, now) {
    const k = T.parseKpi(text); if (!k) return null;
    const ci = T.kpiCol(k, now), want = KPI_DEPT[dept] === undefined ? KPI_DEPT.Technical : KPI_DEPT[dept], cur = k.cols[ci] || "", out = [];
    k.groups.forEach((g) => g.rows.forEach((r) => {
      const s = T.kpiState(r, ci); if (s.k !== "behind" && s.k !== "near") return;
      if (want && !want.includes(T.kpiRoleOf(g, r))) return;
      const lab = r.label.replace(/\s+/g, " ").trim();
      out.push({ id: "K-" + (out.length + 1), title: "Move " + lab + " toward " + cur + "'s target", ev: lab + ": now " + (r.vals[0] || "-") + ", " + cur + " target " + (r.vals[ci] || "-"), why: "", fix: "", est: "", plain: true, parent: lab, kpi: true });
    }));
    return out;
  }
  // The rows a Fill wrote: ["12-13", "20"] -> [12, 13, 20], and how to say them.
  const rowList = (rows) => (rows || []).flatMap((x) => { const [a, b] = String(x).split("-").map(Number); return Array.from({ length: (b || a) - a + 1 }, (_, i) => a + i); });
  const rowSay = (rows) => { const l = rowList(rows); return !l.length ? "" : (l.length === 1 ? "row " : "rows ") + rows.join(", "); };
  // What a Fill did, plainly (f = job.filled): how many, where, and the button that opens those rows.
  function doneCard(f, noNext) {
    const E = (s) => String(s == null ? "" : s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]), one = f.added === 1, there = f.there || [], at = rowSay(f.rows) || rowSay(there), orig = f.where === "original", bad = f.unmatched || [];
    const find = f.name ? ' data-find-name="' + E(f.name) + '"' : "", to = (l) => (l.length === 1 && rowList(l).length === 1 ? "row " : "rows ") + l.map((x) => '<a href="' + E(WS.wnRowUrl(f.url, x)) + '" target="_blank" rel="noopener" title="Open the sheet at this row">' + E(x) + "</a>").join(", ");
    const first = (f.rows || [])[0] || there[0];
    return '<span class="wn-ok' + (f.added ? "" : " none") + '"><b class="wn-okt">' + (f.added ? "✓ " + f.added + (one ? " task" : " tasks") + " added to " + (orig ? "What's Next" : f.where === "copy" ? "the copy of the workbook" : "your staging workbook") : "Nothing new added") + "</b>" +
      '<span class="wn-oks">' + [f.tab ? "Tab " + E(f.tab) : "", (f.rows || []).length ? to(f.rows) : "", f.skipped ? f.skipped + " already there" + (there.length ? " (" + to(there) + ")" : "") : ""].filter(Boolean).join(" · ") + "</span>" +
      (f.url ? '<a class="wn-okgo" href="' + E(first ? WS.wnRowUrl(f.url, first) : f.url) + '"' + find + ' target="_blank" rel="noopener">Open ' + (at || "the tab") + " in the sheet ↗</a>" : "") +
      (f.added && !noNext ? '<span class="wn-okn">' + (orig ? "Next: send " + (one ? "it" : "them") + " to ClickUp from the sheet when ready." : "Next: copy " + (one ? "that row" : "those rows") + " into the original at the same week.") + "</span>" : "") +
      (bad.length ? '<span class="wn-okn wn-warn">Not one of the tab\u2019s choices, so left as typed: ' + E(bad.slice(0, 6).map((u) => u.column + " \u201c" + u.value + "\u201d (" + String(u.task).slice(0, 40) + ")").join("; ")) + (bad.length > 6 ? " and " + (bad.length - 6) + " more" : "") + ".</span>" : "") + (f.note ? '<span class="wn-okn">' + E(f.note) + "</span>" : "") + "</span>";
  }
  const api = { shareWho, rowList, doneCard, factsFor, roadFacts, taskDesc, rowGaps, leftMatch, leftParts, leftIn, leftOnce, leftKpi, HEADER, clean, fromHtml, fromStrategy, fromTable, xlsxSheet, estimate, taskType, weeks, weekLabel, monday, ymd, toCsv, clientOk, buildTasks, WORK_FILE, cnorm, parseClientSheet, matchClient, fillRow, checkJob, catOf, CATEGORIES: WS.LISTS.cat, weekOf, moveTo, closeGaps, dragTo, parseOrig, sortByWeek, dropTasks, dupTasks, blankTask, pickTab, trackTab, isWn, tabScore, withGid, gidOf, replaceIn, srcOf };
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
  let root = null, built = false, names = [], people = {}, clients = [], jobs = {}, pending = "", first = monday(new Date()), groups = [];
  const sel = {}, tabCache = {}, undo = {}, jobOpen = {};
  const $ = (s) => root.querySelector(s);
  // One or more people on a task, written "Ann Lee, Bo Ray" as the sheet's Assignee chips are.
  const asgList = (v) => String(v || "").split(/\s*[,;\n]\s*/).filter(Boolean);
  const asgCell = (v) => { const l = asgList(v); return '<div class="wn-asgs">' + l.map((n) => '<span class="wn-ach">' + esc(n) + '<button type="button" class="wn-arm" data-n="' + esc(n) + '" aria-label="Remove ' + esc(n) + '" title="Remove">✕</button></span>').join("") + '<select class="wn-aadd" aria-label="' + (l.length ? "Add another person" : "Assignee") + '"><option value="">' + (l.length ? "+ Add person" : "(nobody)") + "</option>" + names.filter((n) => !l.includes(n)).map((n) => '<option value="' + esc(n) + '">' + esc(n) + "</option>").join("") + "</select></div>"; };
  const asgWire = (box, sel, set) => box.querySelectorAll(".wn-asgs").forEach((d) => {
    const i = Number(d.closest(sel).dataset.i), now = [...d.querySelectorAll(".wn-arm")].map((b) => b.dataset.n);
    d.querySelector(".wn-aadd").onchange = (e) => { if (e.target.value) set(i, now.concat(e.target.value).join(", ")); };
    d.querySelectorAll(".wn-arm").forEach((b) => { b.onclick = () => set(i, now.filter((n) => n !== b.dataset.n).join(", ")); });
  });
  // The client's team and who does each department there, as names.
  async function rolesFor(client) {
    const g = await chrome.storage.local.get(["teamsShared", "pcmTeams", "teamListNames"]).catch(() => ({})), own = (g.pcmTeams && g.pcmTeams.teams) || [], hub = (g.teamsShared && g.teamsShared.teams) || [];
    const has = (p) => [String(p).split("=")[0].trim(), String(p).split("=").pop().trim()].concat((g.teamListNames || {})[p] || []).some((x) => window.PcmTeamsCalc.nameMatch(x, client));
    const F = PcmFair.roleFinder(PcmFair.withRoles(hub.length ? hub : own, own), has);
    return { team: F.team, who: (d) => people[F.who(d)] || "" };
  }
  const optsAsg = (selv) => '<option value="">(nobody)</option>' + names.map((n) => '<option value="' + esc(n) + '"' + (n === selv ? " selected" : "") + ">" + esc(n) + "</option>").join("");
  const findClient = (name) => clients.find((c) => c.key === cnorm(name)) || null;

  // Site monitor sites + the clients sheet, one entry per client name.
  async function loadClients() {
    const cfg = await store.get("siteMonitorConfig", {}), list = await store.get("wnClientList", {}), map = {};
    for (const c of list.list || []) if (nameOk(c.name)) map[cnorm(c.name)] = { name: c.name, key: cnorm(c.name), link: c.link, staging: c.staging || "", dom: "" };
    // The team's shared tabs (hub) win over the clients sheet; yours not shared yet win over both.
    const team = Object.entries(((await store.get("wnShared", {})).tabs) || {}).map(([hk, c]) => ({ ...c, hk })), own = (await store.get("wnOwnClients", {})).list || [];
    for (const c of team.concat(own)) if (nameOk(c.name)) map[cnorm(c.name)] = { ...(map[cnorm(c.name)] || {}), name: c.name, key: cnorm(c.name), link: c.link, staging: c.staging || "", dom: (map[cnorm(c.name)] || {}).dom || "" };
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
  <div class="wn-head"><div><h2>What's Next</h2><small class="wn-sub">Every client's plan sheet, kept in step with ClickUp.</small></div><button type="button" class="wn-howbtn" aria-expanded="false" aria-controls="wnHow">❓ How it works</button></div>
  <div class="wn-how" id="wnHow" hidden></div>
  <div class="wn-tabs" role="tablist" aria-label="What's Next">
    <button type="button" role="tab" data-sec="plan"><b>📅 Is it planned?</b><small class="wn-plsum">next week and next month, per client</small></button>
    <button type="button" role="tab" data-sec="diff"><b>⇄ Mismatches</b><small class="wn-mmsum">ClickUp and the sheet say different things</small></button>
    <button type="button" role="tab" data-sec="tabs"><b>📁 Clients</b><small class="wn-tabsum">their What's Next sheets</small></button>
    <button type="button" role="tab" data-sec="create"><b>📥 Create tasks</b><small>from an audit, strategy or roadmap file</small></button>
  </div>
  <details class="wn-sec" data-sec="plan"><summary><b>📅 Is it planned?</b></summary><div id="dashWnUnsent" class="dash-wnunsent" hidden></div><div class="wn-plan" aria-live="polite"></div></details>
  <details class="wn-sec" data-sec="diff"><summary><b>⇄ Mismatches</b></summary><div class="wn-mm"></div></details>
  <details class="wn-sec" data-sec="create"><summary><b>📥 Create tasks from your files</b></summary>
  <h3 class="wn-stq">Where are the tasks?</h3>
  <div class="wn-ways" role="group" aria-label="Where are the tasks?">
    <button type="button" data-way="own"><b>📂 The client's own files</b><small>Pick a client. Its strategy, roadmap, audit and KPI files are found for you.</small></button>
    <button type="button" data-way="file"><b>📄 A file I have</b><small>An audit, strategy or roadmap from your computer or Google Drive.</small></button>
  </div>
  <div class="wn-own"><div class="wn-ownh"><label><b>Client</b><select class="wn-ownc"><option value="">Pick a client…</option></select></label><small>You then see what is not a task yet, and pick what to add. Nothing is written until you say so.</small></div><table class="wn-ptbl"><tbody class="wn-ownp"></tbody></table></div>
  <div class="wn-byfile">
  <h4 class="wn-step"><i>1</i>Add your files</h4>
  <div class="wn-drop">
    <div class="wn-drop-in"><label class="wn-pick">Choose files<input type="file" class="wn-files" multiple accept=".html,.htm,.xlsx" hidden /></label><small>or drop them here. HTML or Excel, one client or many.</small></div>
    <textarea class="wn-links" rows="2" aria-label="Google Drive links" placeholder="Or paste Google Drive links, one on each line"></textarea>
    <div class="wn-chosen"></div>
  </div>
  <div class="wn-many-tbl"></div>
  <h4 class="wn-step"><i>2</i>Whose tasks do you want?</h4>
  <div class="wn-dept" role="radiogroup" aria-label="Department">${DEPTS.map((d) => '<label><input type="radio" name="wnDept" value="' + d[0] + '"' + (d[0] === "Technical" ? " checked" : "") + " /><span>" + d[1] + "</span></label>").join("")}</div>
  <small class="wn-depthint"></small>
  <h4 class="wn-step"><i>3</i>When, and who does them?</h4>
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
  <div class="wn-go-row"><span class="wn-msg" aria-live="polite"></span><small class="wn-gon">You check the tasks first. Nothing is written yet.</small><button type="button" class="primary wn-go">Create tasks</button></div>
  </div>
  </details>
  <details class="wn-sec" data-sec="tabs"><summary><b>🗂 Clients' What's Next tabs</b></summary>
    <div class="wn-otools"><input type="search" class="wn-ofind" placeholder="Find a client" aria-label="Find a client" hidden /><label class="wn-omine" hidden><input type="checkbox" /> <span>Only my clients</span></label><small class="hint">Added once by anyone, seen by the whole team.</small></div>
    <div class="wn-badn" role="status" hidden></div>
    <details class="wn-addbox"><summary class="wn-oaddbtn">+ Add clients</summary>
    <p class="hint">Open the client's What's Next tab in Google Sheets and copy its address, so it ends in <code>#gid=…</code>. Staging can stay empty.</p>
    <div class="wn-owngrid"><label class="wn-fld">Client<input class="wn-oname" list="wnClientDl" placeholder="as its ClickUp list is named" /></label><label class="wn-fld">Original What's Next tab<input type="url" class="wn-olink" placeholder="https://docs.google.com/spreadsheets/d/…#gid=…" /></label><label class="wn-fld">Staging tab <small>(optional)</small><input type="url" class="wn-ostage" placeholder="https://docs.google.com/spreadsheets/d/…#gid=…" /></label><button type="button" class="wn-oadd">Add</button></div>
    <details class="wn-obulk"><summary>Paste many at once</summary><p class="hint">One client per line: its name, then its original What's Next tab link (and a staging link, if any) - e.g. copied from a sheet's columns. Each is shared with the whole team.</p><textarea class="wn-obulktxt" rows="6" placeholder="Acme Plumbing&#9;https://docs.google.com/spreadsheets/d/…/edit#gid=…"></textarea><div><button type="button" class="wn-obulkgo">Share these with the team</button> <small class="wn-obulkmsg" aria-live="polite"></small></div></details>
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
    <small class="wn-omsg" aria-live="polite"></small>
    <div class="wn-otw"><table class="wn-owntbl"></table></div>
    <div class="wn-cmp" hidden></div>
  </details>
  <datalist id="wnClientDl"></datalist>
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
    // One section at a time; the last one used is remembered on this computer.
    // Search and "Show me" open a section by opening its <details>: the tab follows.
    root.querySelectorAll(".wn-sec").forEach((d) => { d.addEventListener("toggle", () => { if (d.open && d.dataset.sec !== secNow) showSec(d.dataset.sec); }); });
    root.querySelectorAll(".wn-tabs button").forEach((b) => { b.onclick = () => showSec(b.dataset.sec); });
    showSec(localStorage.getItem("wnTab") || "plan");
    chrome.storage.onChanged.addListener((ch, area) => { if (area === "local" && (ch.wnPlan || ch.wnPlanSkip || ch.wnShared) && root.offsetParent) paintPlan(); });
    $(".wn-obulkgo").onclick = () => addBulk().catch((e) => { $(".wn-obulkmsg").textContent = "Couldn't: " + ((e && e.message) || e); $(".wn-obulkgo").disabled = false; });
    $(".wn-ofind").oninput = () => { const q = $(".wn-ofind").value.trim().toLowerCase(), only = !$(".wn-omine").hidden && $(".wn-omine input").checked; root.querySelectorAll(".wn-owntbl tr[data-n]").forEach((tr) => { tr.hidden = (!!q && !tr.dataset.n.includes(q)) || (only && !mineHas(tr.dataset.n)); }); };
    $(".wn-omine input").checked = localStorage.getItem("wnMineOnly") !== "0";
    $(".wn-omine input").onchange = (e) => { localStorage.setItem("wnMineOnly", e.target.checked ? "1" : "0"); $(".wn-ofind").oninput(); };
    wireHow();
    root.querySelectorAll("[data-way]").forEach((b) => { b.onclick = () => setWay(b.dataset.way); }); setWay();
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
    if ((r.values || []).slice(0, 8).some((row) => (row || []).some((c) => cnorm(c) === "task"))) { st.textContent = "\"" + (r.tab || "This tab") + "\" is a What's Next tab (it has a Task column), not a list of clients - nothing changed. Add it under + Add clients."; return; }
    const list = parseClientSheet(r.values, r.links);
    if (!list.length) { st.textContent = "No client rows with a Google Sheets link found in \"" + (r.tab || "the tab") + "\"."; return; }
    await store.set("wnClientList", { at: Date.now(), sheet, list });
    await loadClients(); paintMany();
    syncShared(true).catch(() => {}); // share them with the team
  }
  // Clients' What's Next tabs: shared with the whole team through the hub (wnShared); wnOwnClients only holds
  // ones not shared yet (hub unreachable), sent again the next time the page opens. wnCfg is this computer's pick.
  // Take a client's sheet off the list, here and for the team. Returns "" or what went wrong.
  async function dropOwn(c) {
    // The hub keeps names cut at 80 characters but files them under the whole name: its own key is sent
    // (with the "s" its key maker takes off), or a long one would never be found.
    if (!c.pending) { const r = await send({ type: "WN_SHARED", put: true, remove: true, name: c.hk ? c.hk + "s" : c.name }); if (!r || !r.ok) return (r && r.error) || "no answer"; }
    const k = cnorm(c.name), same = (x) => cnorm(x.name) === k || (c.hk && cnorm(x.name) === c.hk);
    await store.set("wnOwnClients", { list: ((await store.get("wnOwnClients", {})).list || []).filter((x) => !same(x)) });
    const l = await store.get("wnClientList", {}); if ((l.list || []).some(same)) await store.set("wnClientList", { ...l, list: l.list.filter((x) => !same(x)) }); // or it is shared again at the next visit
    const cfg = await store.get("wnCfg", {});
    if (cfg[k]) { for (const f of ["sheet", "staging", "stagingTab", "tab", "pin"]) delete cfg[k][f]; await store.set("wnCfg", cfg); wcfg = cfg; }
    return "";
  }
  // ---- One section at a time (📅 Is it planned? / 🗂 Clients / 📥 Create tasks) ----
  let secNow = "";
  // 📥 Create tasks: the client's own files, or a file of your own; only the picked way is on screen.
  function setWay(w) {
    if (w) localStorage.setItem("wnWay", w); const now = localStorage.getItem("wnWay") === "file" ? "file" : "own"; if (!root || !$(".wn-byfile")) return;
    root.querySelectorAll("[data-way]").forEach((b) => { b.classList.toggle("on", b.dataset.way === now); b.setAttribute("aria-pressed", String(b.dataset.way === now)); });
    $(".wn-own").hidden = now !== "own"; $(".wn-byfile").hidden = now !== "file";
  }
  function showSec(id) {
    if (!["plan", "diff", "tabs", "create"].includes(id)) id = "plan";
    secNow = id; localStorage.setItem("wnTab", id);
    root.querySelectorAll(".wn-sec").forEach((d) => { d.open = d.dataset.sec === id; });
    root.querySelectorAll(".wn-tabs button").forEach((b) => { const on = b.dataset.sec === id; b.classList.toggle("on", on); b.setAttribute("aria-selected", String(on)); });
    $(".wn-review").hidden = id !== "create";
    if (id === "plan") loadPlan(false);
    paintDiff(); // its tab shows the count from any section
    if (id === "create") { if (leftAt === "plan") leftOpen = ""; paintPlan(); if (!mineList) loadMine().then(() => paintPlan()); }
  }
  // ---- ⇄ Mismatches: every task of mine whose row in the sheet says something else (options.js insWnDiff, also in Insights) ----
  let diffRun = "", diffSaid = "", diffWarm = 0;
  function paintDiff() {
    const box = root && root.querySelector(".wn-mm"); if (!box) return;
    const d = window.insWnDiff || { at: 0, list: [] }, n = d.list.length, sum = $(".wn-mmsum"), tab = root.querySelector('.wn-tabs [data-sec="diff"]');
    sum.textContent = n ? n + (n === 1 ? " task differs" : " tasks differ") + " from the sheet" : d.at ? "none, everything matches" : "not checked yet"; tab.classList.toggle("wn-mmwarn", !!n);
    // A row's details are open: they stay, and what matches by now only gets a tick.
    const when = d.at ? "Checked " + new Date(d.at).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" }) : "Not checked yet", said = diffRun || when + (diffSaid ? " · " + diffSaid : "");
    if (box.querySelector(".pcm-panel")) { box.querySelector(".wn-ph .hint").textContent = said; box.querySelector(".wn-mmgo").disabled = !!diffRun; const left = new Set(d.list.map((x) => x.id)); box.querySelectorAll(".wn-mmr").forEach((r) => { if (!left.has(r.dataset.id)) { r.classList.add("ok"); r.querySelector(".wn-mmw").textContent = "✓ Matches now"; } }); return; }
    // On screen: the listed clients' sheets are read ahead (at most every 5 minutes), so a click shows both sides at once.
    if (n && secNow === "diff" && box.offsetParent && Date.now() - diffWarm > 300000 && window.PcmTaskPanel) { diffWarm = Date.now(); window.PcmTaskPanel.wnWarm([...new Set(d.list.map((x) => x.client).filter(Boolean))]); }
    const by = new Map(); for (const x of d.list) { const c = x.client || "No client"; if (!by.has(c)) by.set(c, []); by.get(c).push(x); }
    box.innerHTML = '<div class="wn-ph"><span class="hint" role="status">' + esc(said) + '</span><span class="wn-psp"></span><button type="button" class="wn-mmgo"' + (diffRun ? " disabled" : "") + ">↻ Check now</button></div>" +
      '<p class="hint">Your open tasks, and those finished in the last 14 days, whose row in the What\'s Next sheet says something else than ClickUp. Click one to see both sides, then pick which one is right.</p>' +
      (n ? [...by].map(([c, l]) => '<h4 class="wn-mmh">' + esc(c) + " <span>" + l.length + "</span></h4>" + l.map((x) => '<div class="wn-mmr" data-id="' + esc(x.id) + '"><span class="wn-mmn" title="Its row in the sheet">row ' + (Number(x.n) || "?") + '</span><div class="wn-mmt"><button type="button" class="wn-link wn-mmo">' + esc(x.name) + "</button><small>" + esc((x.week || "") + (x.week ? " · " : "") + (x.done ? "finished" : x.status || "open")) + '</small></div><span class="wn-mmw">' + esc(x.what) + '</span><button type="button" class="wn-mmf">🔧 Fix</button></div>').join("")).join("") : '<p class="wn-mm0">' + (d.at ? "✓ All your tasks match their rows in What's Next." : "Press Check now to compare your tasks with the sheets.") + "</p>");
    box.querySelector(".wn-mmgo").onclick = async () => {
      const from = Date.now(); diffRun = "Reading the sheets…"; diffSaid = ""; paintDiff();
      const on = (ch, area) => { const y = area === "local" && ch.wnPlan && ch.wnPlan.newValue && ch.wnPlan.newValue.busy; if (y && diffRun) { diffRun = "Reading the sheets " + y.done + " of " + y.total + "…"; const s = box.querySelector(".wn-ph .hint"); if (s) s.textContent = diffRun; } };
      chrome.storage.onChanged.addListener(on);
      const r = await send({ type: "WN_PLAN", force: true }).catch((e) => ({ ok: false, error: String((e && e.message) || e) }));
      chrome.storage.onChanged.removeListener(on); diffRun = "";
      const bad = r && r.ok && r.plan ? r.plan.clients.filter((c) => c.error).map((c) => c.name) : [], g = (await chrome.storage.local.get("wnDiff").catch(() => ({}))).wnDiff || {};
      diffSaid = !r || !r.ok ? "Couldn't check: " + ((r && r.error) || "no answer") : bad.length ? "No answer from: " + bad.join(", ") : (g.at || 0) < from ? "ClickUp didn't answer, try again in a minute" : ""; paintDiff();
    };
    box.querySelectorAll(".wn-mmr").forEach((r) => { const T = window.PcmTaskPanel; r.querySelector(".wn-mmf").onclick = () => T && T.openIn(r, r.dataset.id, true); r.onclick = (e) => { if (T && !e.target.closest(".wn-mmf") && !String(getSelection())) T.openIn(r, r.dataset.id, !(r.nextElementSibling && r.nextElementSibling.matches(".pcm-panel"))); }; }); // anywhere on the row: both sides at once; again = close
  }
  // ---- 📅 Is it planned?: does each of my clients' What's Next tab have a task for me next week and next month ----
  const planGrids = new Map(); let planAfter = 0; // the opened weeks' sheet rows: kept while the page redraws, so nothing typed is lost
  let planErr = "", planAsked = false, planOpen = "", mineList = null, mineEdit = false;
  // My clients (background myClientList: my team's, my open tasks', added by hand, minus hidden): the same list Clients and Site monitor use.
  const loadMine = async () => { const r = await send({ type: "MY_CLIENTS" }); if (r && r.ok) mineList = r.list; return mineList || []; };
  const mineHas = (name) => { const k = String(name || "").toLowerCase().replace(/[^a-z0-9]+/g, "").replace(/seo$/, ""); return k.length > 1 && (mineList || []).some((c) => c.mine && c.keys.some((x) => { const y = x.replace(/seo$/, ""); return y === k || (y.length > 3 && k.length > 3 && (y.startsWith(k) || k.startsWith(y))); })); };
  const WHY = { team: "your team's client", tasks: "you have open tasks", added: "added by you", before: "worked on lately" };
  function mineBox() {
    if (!mineEdit) return "";
    if (!mineList) return '<div class="wn-mine"><p class="hint">Loading your clients…</p></div>';
    return '<div class="wn-mine"><b>Which clients are yours now?</b><p class="hint">Tick the clients you work on, then press Save: they are the ones in the list below. Your team\'s clients are ticked by themselves. This is the same list the Clients page and Site monitor › Only my clients use.</p><div class="wn-mineg">' +
      mineList.map((c) => '<label><input type="checkbox" value="' + esc(c.key) + '"' + (c.mine ? " checked" : "") + " /><span>" + esc(c.name) + "<small>" + esc((c.paused ? "paused · " : "") + (WHY[c.why] || "") + (c.hidden ? " · hidden by you" : "")) + "</small></span></label>").join("") +
      '</div><button type="button" class="primary wn-minesave">Save</button> <button type="button" class="wn-minex">Cancel</button> <span class="hint wn-minemsg" role="status"></span></div>';
  }
  // ---- 🔎 Left in files: the client's strategy, roadmap, audit and KPI files against its What's Next tab and ClickUp ----
  // storage wnLeft { [client key]: { at, dept, cu, srcs: [{ label, note, n, there, like, left, err }], items: [{ f, src, st, like }], link } }; wnLeftHide { [key]: [title] } = not needed;
  // wnLeftOk { [key]: { title: when } } = ticked off by me as already done.
  let leftAll = {}, leftHide = {}, leftOk = {}, leftFile = new Map(), leftOpen = "", leftBusy = {}, leftMsg = {}, leftRun = false, leftAdd = "", leftDept = {}; // leftAdd: the client whose picked tasks are being put in the review
  const LEFT_TAB = /strateg|road ?map|audit|finding|action plan/i;
  const planDept = (cat) => (cat === "Developer" ? "Technical" : DEPTS.some((d) => d[0] === cat) ? cat : deptNow());
  const leftView = (key) => leftDept[key] || (leftAll[key] || {}).dept || "Technical";
  const leftItems = (key) => { const l = leftAll[key], hid = new Set((leftHide[key] || []).concat(Object.keys(leftOk[key] || {}))); return l ? l.items.map((x, i) => ({ ...x, i })).filter((x) => !hid.has(leftFlat(x.f.title))) : []; };
  // Every row of the tab and the client's ClickUp list (closed tasks too).
  async function leftHave(url, say2) {
    const W = window.PcmWnSync;
    const sr = await send({ type: "WN_CLIENTS", sheet: url, plain: true }), tab = sr && sr.ok ? W.readTab(sr.values) : { ok: false, error: (sr && sr.error) || "no answer" };
    if (!tab.ok) throw new Error("the What's Next tab couldn't be read (" + tab.error + "), so nothing can be compared");
    const over = /^\W*(complete|done|closed)/i, have = tab.rows.map((r) => ({ task: r.task, desc: r.get("taskdescription") + "\n" + r.get("workfile"), done: over.test(r.get("statu")), where: "What's Next" + (r.week ? ", " + r.week : "") + ", row " + r.n, url: W.wnRowUrl(url, r.n) })), ids = tab.rows.filter((r) => r.id).map((r) => r.id);
    say2("Comparing with ClickUp…");
    const cr = ids.length ? await send({ type: "WN_CU_TASKS", ids: ids.slice(-8), others: true, all: true }) : null, cu = !!(cr && cr.ok), inTab = new Set(ids);
    if (cu) Object.values(cr.tasks).concat(cr.others || []).forEach((n) => { const h = { task: n.name, desc: n.descRaw || "", where: "ClickUp" + (n.status ? ", " + n.status : ""), url: n.url || "", done: n.closed || over.test(n.status || "") }; if (inTab.has(n.id)) { const r = have.find((x) => x.task === n.name); if (r) { r.url = h.url; r.done = r.done || h.done; return; } } have.push(h); });
    return { have, cu, more: !!(cr && cr.more), err: cu ? "" : !ids.length ? "no row of the tab has a ClickUp Task ID" : (cr && cr.error) || "no answer" };
  }
  async function leftCheck(c, cat, extra) {
    const key = c.key, T = window.PcmTeamDocs, W = window.PcmWnSync, dept = c.dept || planDept(cat), srcs = [], items = [], prev = leftAll[key] || {};
    const say2 = (t) => { leftBusy[key] = t; const el = root.querySelector('[data-leftst="' + CSS.escape(key) + '"]'); if (el) el.textContent = t; };
    leftBusy[key] = "Checking…"; leftMsg[key] = ""; paintPlan();
    const link = extra && extra.link != null ? extra.link : prev.link || "";
    const take = (label, list, more) => { const n = srcs.length; srcs.push({ label, ...more, n: list.length }); list.flatMap((f) => { const p = f.kpi || f.plain || f.whole ? null : leftParts(f); return p && p.sure ? p.parts : [f]; }).forEach((f) => items.push({ f: { id: f.id, title: f.title, ev: f.ev || "", why: f.why || "", fix: f.fix || "", est: f.est || "", ...(f.facts ? { facts: f.facts } : {}), ...(f.cat ? { cat: f.cat } : {}), ...(f.pri ? { pri: f.pri } : {}), ...(f.plain ? { plain: true } : {}), ...(f.parent ? { parent: f.parent } : {}), ...(f.kpi ? { kpi: true } : {}), ...(f.wait ? { wait: f.wait } : {}), cats: f.cats || ["Technical"] }, src: n })); };
    const bad = (label, err, more) => srcs.push({ label, ...more, err: String(err).slice(0, 200) });
    const read = async (label, files, reads, more) => { try { const s = await readSources(files, reads, "all"); take(label, s.findings, more); } catch (e) { bad(label, (e && e.message) || e, more); } };
    try {
      say2("Reading the files sent in Slack…");
      let td = await send({ type: "TEAM_DOCS" }); if (td && Date.now() - (td.at || 0) > 3 * 3600000) { const t2 = await send({ type: "TEAM_DOCS", auto: true }); if (t2 && t2.list) td = t2; }
      const docs = T ? T.forClient((td && td.list) || [], c.name).filter((d) => ["strategy", "roadmap", "kpi"].includes(d.kind)) : [], books = new Set();
      for (const d of docs) {
        const label = d.label + ": " + (d.title || "sent in Slack"), more = { url: d.url, when: d.at, by: d.byName || "" };
        if (d.kind === "kpi") { const k = d.text && T.parseKpi(d.text) ? Object.keys(KPI_DEPT).filter((x) => x !== "all").flatMap((x) => leftKpi(T, d.text, x, new Date()).map((f) => ({ ...f, cat: x, cats: [x] }))) : null; if (k) take(label, k, { ...more, kpi: true }); else bad(label, d.err || "no targets table could be read in it", more); continue; }
        const inHtml = /<div class="(?:brief|finding)|<table/i.test(d.text || "") ? fromHtml(d.text, "all") : [];
        if (inHtml.length || /<div class="(?:brief|finding)/.test(d.text || "")) { take(label, inHtml, more); continue; }
        if (/^(sheet|file):/.test(d.id || "")) { say2("Reading " + d.label.toLowerCase() + "…"); books.add(d.id.split(":")[1]); const r = await send({ type: "WN_FILE", link: d.url }); if (r && r.ok) await read(label, [], [r], { ...more, tab: r.tab || "" }); else bad(label, (r && r.error) || "no answer", more); continue; }
        bad(label, d.err || (/<\/?(?:p|h\d|table|div)\b/i.test(d.text || "") ? "no task cards or task tables were found in it" : "it has no task list the extension can read (plain text, a picture or a video)") + ", so check this one yourself", more);
      }
      say2("Looking for strategy tabs in the workbook…");
      const tb = await tabsOf(c.url, true), seenTab = new Set();
      if (tb.err) bad("Workbook tabs", tb.err);
      else for (const t of tb.tabs.filter((x) => LEFT_TAB.test(x.name) && !W.wnIsWn(x.name)).slice(0, 5)) {
        say2("Reading the tab " + t.name + "…");
        const url = withGid(c.url, t.gid), r = await send({ type: "WN_FILE", link: url }), got = r && r.ok && (r.tab || "Findings");
        if (!r || !r.ok) { bad("Workbook tab: " + t.name, /no strategy tab/.test((r && r.error) || "") ? "no Task and Department columns, so its tasks can't be listed" : (r && r.error) || "no answer", { url }); continue; }
        if (seenTab.has(got)) continue; seenTab.add(got);
        if (got !== t.name && got !== "Findings" && LEFT_TAB.test(got)) { bad("Workbook tab: " + t.name, "no Task and Department columns, so its tasks can't be listed", { url }); seenTab.delete(got); continue; }
        await read("Workbook tab: " + got, [], [r], { url });
      }
      if (link) { say2("Reading the link you added…"); const r = await send({ type: "WN_FILE", link }); if (r && r.ok) await read("Your link: " + (r.name || "file"), [], [r], { url: link, mine: true }); else bad("Your link", (r && r.error) || "no answer", { url: link, mine: true }); }
      for (const f of (extra && extra.files) || []) { leftFile.set(key + "|Your file: " + f.name, f); await read("Your file: " + f.name, [f], [], {}); }
      // Everything that exists already: every row of the tab, and the client's ClickUp list (closed tasks too).
      say2("Comparing with the What's Next tab…");
      const { have, cu, more: cuMore, err: cuErr } = await leftHave(c.url, say2);
      const once = leftOnce(items.map((x) => ({ ...x, title: x.f.title }))), res = leftMatch(once.map((x) => x.f), have, c.name), short = (m) => ({ st: m.st, like: m.like.map((h) => ({ task: h.task.slice(0, 160), where: h.where, url: h.url, ...(h.done ? { done: true } : {}) })) });
      const out = once.map((x, i) => {
        const ps = x.f.kpi || x.f.plain || x.f.parent || res[i].st === "there" ? [] : leftParts(x.f).parts, pm = ps.length ? leftMatch(ps, have, c.name) : [];
        const { facts, ...f0 } = x.f; return { f: f0, src: x.src, ...short(res[i]), ...(ps.length ? { parts: ps.map((f, j) => ({ f, src: x.src, ...short(pm[j]) })) } : {}) };
      });
      leftAll = await store.get("wnLeft", {}); leftAll[key] = { v: 4, at: Date.now(), dept, cu, more: cuMore, cuErr, srcs, items: out, link };
      await store.set("wnLeft", leftAll);
    } catch (e) { leftMsg[key] = "Couldn't check: " + ((e && e.message) || e); }
    delete leftBusy[key]; paintPlan();
  }
  function leftCell(c) {
    const k = c.key, l = leftAll[k], on = leftAt === "plan" && leftOpen === k, own = l ? leftItems(k).filter((x) => !x.f.kpi && !x.f.wait && leftIn(x.f, l.dept)) : [], n = own.filter((x) => x.st === "left").length, sim = own.filter((x) => x.st === "like").length, ok = l && l.srcs.some((s) => !s.err && !s.kpi);
    const b = (cls, t, tip) => '<button type="button" class="wn-pw wn-lb ' + cls + (on ? " on" : "") + '" data-left="' + esc(k) + '" aria-expanded="' + on + '" title="' + esc(tip) + '">' + t + "</button>";
    if (leftBusy[k]) return b("busy", '<i class="wn-spin" aria-hidden="true"></i>Checking…', leftBusy[k]);
    if (leftMsg[k]) return b("nobody", "couldn't check", leftMsg[k]);
    if (!l) return b("", "🔎 Check files", "Compare " + c.name + "'s strategy, roadmap, audit and KPI files with the tasks that exist already");
    const tip = "Checked " + new Date(l.at).toLocaleString([], { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
    return !ok ? b("", "no task file found", tip) : n ? b("nobody", n + " left", tip + (sim ? " · " + sim + " more look similar to a task" : "")) : sim ? b("", sim + " to look at", tip) : b("ok", "✓ none left", tip);
  }
  // The picked tasks as What's Next rows, every column in full, before they go into the tab. Kept like any other list
  // (wnJobs, its own key), so a reload loses nothing and the full review can open it too.
  const leftJob = (c) => c.key + "~left";
  // A preview made before the last check: what turned out to be a task already leaves it.
  function leftSync() {
    let ch = false;
    for (const [id, j] of Object.entries(jobs)) {
      if (!/~left$/.test(id) || j.filled || j.full) continue;
      if (!j.lk) { ch = true; if (j.edited) j.full = true; else delete jobs[id]; continue; } // from before previews were kept by client: an edited one moves to the full review
      const l = leftAll[j.lk]; if (!l || leftAdd) continue;
      const hit = (t) => l.items.find((x) => x.st === "there" && leftFlat(x.f.title) === t.left), out = j.tasks.filter(hit); if (!out.length) continue;
      ch = true; j.tasks = j.tasks.filter((t) => !hit(t));
      const why = "Taken out, already a task: " + out.map((t) => t.task + " (" + hit(t).like[0].task + ")").join("; ") + ".";
      if (j.tasks.length) leftSaid = why; else { delete jobs[id]; leftDone[j.lk] = esc(why); }
    }
    if (ch) store.set("wnJobs", jobs);
  }
  // Right after adding, the panel shows only what was added (leftRes); the list of what is left comes back when asked for.
  let leftRes = {};
  const doneSay = (f) => (f.added ? "✓ " + f.added + (f.added === 1 ? " task" : " tasks") + " added" : "Nothing new added, " + f.skipped + " already there") + ((f.rows || []).length ? ", " + rowSay(f.rows) : "") + (f.url ? ' · <a href="' + esc(f.url) + '" target="_blank" rel="noopener">Open ↗</a>' : "");
  function leftSeen(k) { if (!leftRes[k]) return; const f = leftRes[k].filled; delete leftRes[k]; if (f) leftDone[k] = doneSay(f); }
  // Rows that went to staging only: still left to add, and one press opens the same rows (edits and all) for the original.
  const ORIG_BTN = '<button type="button" class="primary wn-lorig" title="Opens the same rows, with your changes, ready for the client\'s What\'s Next tab. Nothing is written until you press Add">Add to the original too →</button>';
  function leftStaged(c) {
    const j = jobs[leftJob(c)], l = leftAll[c.key]; if (!j || !j.filled || j.write || j.full || !l) return null;
    const has = (t) => l.items.some((x) => leftFlat(x.f.title) === t.left && x.st === "there" && !x.was); // the original has it by now
    return j.tasks.some((t) => !t.skip && !has(t)) ? j : null;
  }
  function resHtml(c, j) {
    const ts = j.tasks.filter((t) => !t.skip).sort((a, b) => String(a.week.start).localeCompare(String(b.week.start))), nums = rowList(j.filled.rows), sure = nums.length === ts.length; // rows go in week by week
    const txt = (v) => esc(v).replace(/\n/g, "<br>");
    const row = (t, i) => '<tr><td class="gn">' + (sure ? nums[i] : "") + "</td><td>" + esc(t.week.label) + "</td><td>" + esc(t.task) + "</td><td>" + pill(catOf(t)) + "</td><td>" + pill(t.priority || "Normal") + "</td><td>" + whoPills(t.asg) + "</td><td>" + pill(t.status || "To Do") + '</td><td><div class="wn-clip">' + (t.noCd ? "" : txt(t.client)) + '</div></td><td><div class="wn-clip">' + txt(t.desc) + '</div></td><td class="wn-vwf">' + txt(WORK_FILE) + "</td><td></td><td>" + esc(t.est) + "</td></tr>";
    return '<div class="wn-lh"><b>' + esc(c.name) + '</b></div><div class="wn-okbox" role="status">' + doneCard(j.filled, !j.write) + "</div>" +
      (j.filled.added && !j.filled.skipped ? '<div class="wn-vtw" tabindex="0" role="region" aria-label="The rows just added"><table class="wn-vt gs">' + sheetHead("") + "<tbody>" + ts.map(row).join("") + "</tbody></table></div>" : "") +
      '<div class="wn-lgo">' + (j.write ? "" : ORIG_BTN) + '<button type="button" class="wn-lmore">See what is left for this client →</button>' + (j.filled.fillId ? '<button type="button" class="wn-lundo">↶ Take ' + (j.filled.added === 1 ? "it" : "them") + " out again</button>" : "") + "</div>";
  }
  let leftDone = {}, leftSaid = "", leftSure = false;
  function leftDraft(c) { const j = jobs[leftJob(c)]; return j && !j.filled && !j.full ? j : null; }
  const gapsHtml = (t) => { const g = rowGaps(t, window.PcmDescFmt); return g.length ? '<span class="wn-vgap">⚠ ' + esc(g.join(" · ")) + "</span>" : '<span class="wn-vok">✓ ready for What\'s Next</span>'; };
  // The What's Next columns in the sheet's order, drawn like Google Sheets: column letters, then the dark header.
  const SHEET_COLS = ["Date (Range)", "Task", "Category", "Priority", "Assignee", "Status", "Client Description", "Task Description", "Work File", "Task Type", "Estimated Time"];
  const sheetHead = (first, heads, last) => '<thead><tr class="gl"><th class="gn"></th>' + SHEET_COLS.map((h, i) => "<th>" + String.fromCharCode(65 + i) + "</th>").join("") + (last ? "<th></th>" : "") + '</tr><tr class="gh"><th class="gn">' + first + "</th>" + SHEET_COLS.map((h) => '<th scope="col">' + ((heads || {})[h] || h) + "</th>").join("") + (last ? "<th></th>" : "") + "</tr></thead>";
  const dv = (v) => ' data-v="' + esc(String(v || "").toLowerCase()) + '"';
  const pill = (v) => (v ? '<span class="gp"' + dv(v) + ">" + esc(v) + "</span>" : ""), whoPills = (v) => asgList(v).map((n) => '<span class="gp who">' + esc(n) + "</span>").join("");
  // A row the sheet already has: the columns that were read.
  const oldRow = (o, wk, last) => '<tr class="wn-orow"' + (wk ? ' data-wk="' + esc(wk) + '"' : "") + '><td class="gn">' + (o.n || "") + '</td><td><span class="wn-otag">in the sheet</span></td><td>' + esc(o.task) + "</td><td>" + pill(o.category) + "</td><td>" + pill(o.priority) + "</td><td>" + whoPills(o.asg) + "</td><td>" + pill(o.status) + "</td><td></td><td></td><td></td><td></td><td>" + esc(o.est) + "</td>" + (last ? "<td></td>" : "") + "</tr>";
  const shareSay = (t) => { const s = t.share, w = (s && s.who) || []; return !w.length ? "" : '<small class="wn-dup">' + w.map((x) => (x[1] ? esc(DEPT_NAME(x[0]) + ": " + x[1]) : '<span class="wn-vgap">⚠ ' + esc(DEPT_NAME(x[0]) + (s.team ? ": nobody has this role in " + s.team + ". Pick someone, or set it in Insights › Teams › Edit teams" : ": this client isn't in a team yet (Insights › Teams). Pick someone")) + "</span>")).join("<br>") + "</small>"; };
  function draftHtml(c, j) {
    const key = leftJob(c), tab = ((j.tabs || []).find((t) => String(t.gid) === String(j.gid)) || {}).name, inp = (k, v, ph) => '<input class="wn-v" data-f="' + k + '"' + ' value="' + esc(v) + '"' + (ph ? ' placeholder="' + ph + '"' : "") + " />";
    const ta = (k, v, tip) => '<textarea class="wn-v" data-f="' + k + '" aria-label="' + tip + '">' + esc(v) + "</textarea>";
    const row = (t, i) => '<tr class="wn-vrow" data-i="' + i + '"><td class="gn">new</td><td><button type="button" class="wn-vwk" title="Pick another week">📅 ' + esc(t.week.label) + '</button><span class="wn-vst" role="status">' + gapsHtml(t) + '</span><button type="button" class="wn-vdel" title="Don\'t add this one">Leave out</button></td><td>' + ta("task", t.task, "Task") + (t.dup ? '<small class="wn-dup">' + (t.dup.st === "there" ? "✓ already a task: " : "looks like: ") + (t.dup.url ? '<a href="' + esc(t.dup.url) + '" target="_blank" rel="noopener">' + esc(t.dup.task) + " ↗</a>" : esc(t.dup.task)) + " (" + esc(t.dup.where) + ")</small>" : "") + "</td><td>" + chipSel("category", catOf(t), j, "wn-v") +
      '</td><td>' + chipSel("priority", t.priority || "Normal", j, "wn-v") + '</td><td>' + asgCell(t.asg) + shareSay(t) + "</td><td>" + chipSel("status", t.status || "To Do", j, "wn-v") +
      '</td><td><label class="wn-vcd"><input type="checkbox" class="wn-v" data-f="noCd"' + (t.noCd ? "" : " checked") + " /> " + (t.noCd ? "Add <small>(empty)</small>" : "Add") + "</label>" + (t.noCd ? "" : ta("client", t.client, "Client Description") + '<button type="button" class="wn-vai">✨ Write it</button>') + "</td><td>" + ta("desc", t.desc, "Task Description") + '</td><td class="wn-vwf">' + esc(WORK_FILE).replace(/\n/g, "<br>") + '</td><td></td><td>' + inp("est", t.est, "1h 30m") + "</td></tr>";
    const weeks = [...new Set(j.tasks.map((t) => t.week.start))].sort().map((st) => {
      const own = j.tasks.map((t, i) => [t, i]).filter(([t]) => t.week.start === st), old = (j.orig || []).filter((o) => o.week.start === st), show = origOpen[key];
      return '<tr class="wn-vsep"><td class="gn"></td><td colspan="11"><b>' + esc(own[0][0].week.label) + "</b> · " + (j.orig ? old.length + " already in the sheet + " : "") + own.length + " new" + (old.length ? ' <button type="button" class="wn-link wn-vold">' + (show ? "hide the sheet's rows" : "show them") + "</button>" : j.origLoading || !j.tabs && !j.tabErr ? " · reading the sheet…" : "") + "</td></tr>" +
        (show ? old.map((o) => oldRow(o)).join("") : "") + own.map(([t, i]) => row(t, i)).join("");
    }).join("");
    return '<div class="wn-lh"><b>' + esc(c.name) + ": " + j.tasks.length + (j.tasks.length === 1 ? " new row" : " new rows") + ' in What\'s Next</b><span class="hint">The same columns as the sheet. Change anything here; nothing is written yet.</span><button type="button" class="wn-vback">← Back to the list</button></div>' +
      '<div class="wn-vtw" tabindex="0" role="region" aria-label="What\'s Next preview"><table class="wn-vt gs">' + sheetHead("") + "<tbody>" + weeks + "</tbody></table></div>" +
      '<div class="wn-lgo"><label>Add to <select class="wn-vto"><option value="1"' + (j.write ? " selected" : "") + ">the client's What's Next tab" + (tab ? " (" + esc(tab) + ")" : "") + '</option><option value="0"' + (j.write ? "" : " selected") + ">" + (stageNow() === "copy" ? "the copy of the workbook" : "the staging tab") + '</option></select></label><button type="button" class="primary wn-vadd">Add ' + j.tasks.length + (j.tasks.length === 1 ? " task" : " tasks") + " to What's Next</button>" + '<button type="button" class="wn-vfull" title="Drag between weeks, change many at once">Open in the full review</button><span class="hint wn-vmsg" role="status">' + esc(leftSaid) + "</span></div>";
  }
  function wireDraft(p, c, j) {
    const q = (s) => p.querySelector(s), key = leftJob(c), sayV = (t) => { leftSaid = t; const m = root.querySelector(".wn-vmsg"); if (m) m.textContent = t; };
    const drop = () => { delete jobs[key]; store.set("wnJobs", jobs); leftSaid = ""; leftSure = false; paintPlan(); };
    if (!j.tabs && !j.tabErr) resolveTab(key).then(() => { j.tabErr = !j.tabs; paintPlan(); });
    else if (j.gid != null && String(j.origGid) !== String(j.gid) && !j.origLoading && !j.origErr) loadOrig(key).then(() => { if (!p.contains(document.activeElement)) paintPlan(); });
    p.querySelectorAll(".wn-vold").forEach((b) => { b.onclick = () => { origOpen[key] = !origOpen[key]; paintPlan(); }; });
    p.querySelectorAll(".wn-v").forEach((e) => { e.addEventListener(e.tagName === "SELECT" || e.type === "checkbox" ? "change" : "input", () => {
      const row = e.closest(".wn-vrow"), t = j.tasks[Number(row.dataset.i)], k = e.dataset.f;
      if (k === "noCd") t.noCd = !e.checked; else t[k] = e.value; if (e.dataset.v != null) e.dataset.v = e.value.toLowerCase();
      j.edited = true; leftSure = false; saveJobs(); if (k === "noCd") return paintPlan(); row.querySelector(".wn-vst").innerHTML = gapsHtml(t);
    }); });
    asgWire(p, ".wn-vrow", (i, v) => { j.tasks[i].asg = v; delete j.tasks[i].share; j.edited = true; leftSure = false; saveJobs(); paintPlan(); });
    p.querySelectorAll(".wn-vai").forEach((b) => { b.onclick = async () => {
      const t = j.tasks[Number(b.closest(".wn-vrow").dataset.i)], flags = []; b.disabled = true;
      await describe([{ t, f: srcOf(t) }], true, (x) => { b.textContent = x; }, flags); j.edited = true; saveJobs(); leftSaid = flags.join("; "); paintPlan();
    }; });
    p.querySelectorAll(".wn-vwk").forEach((b) => { b.onclick = () => { const i = Number(b.closest(".wn-vrow").dataset.i); window.PcmCalendar.pick(b, { value: new Date(j.tasks[i].week.start + "T12:00:00").getTime(), what: "week (its Monday to Friday is used)", onPick: (ms) => { if (ms) { moveTo(j.tasks, [i], new Date(ms)); j.edited = true; saveJobs(); paintPlan(); } }, onClose: () => {} }); }; });
    p.querySelectorAll(".wn-vdel").forEach((b) => { b.onclick = () => { j.tasks.splice(Number(b.closest(".wn-vrow").dataset.i), 1); if (!j.tasks.length) return drop(); j.edited = true; saveJobs(); paintPlan(); }; });
    q(".wn-vback").onclick = () => { const b = q(".wn-vback"); if (j.edited && !b.dataset.sure) { b.dataset.sure = "1"; b.textContent = "Your changes here are lost. Go back?"; return; } drop(); };
    q(".wn-vto").onchange = () => { j.write = q(".wn-vto").value === "1"; saveJobs(); };
    q(".wn-vfull").onclick = () => { j.full = true; store.set("wnJobs", jobs); showSec("create"); renderReview([key]); paintPlan(); root.querySelector(".wn-review").scrollIntoView({ behavior: "smooth", block: "start" }); };
    const go = q(".wn-vadd"); if (leftAdd) go.disabled = true;
    go.onclick = async () => {
      if (leftAdd) return;
      leftAdd = c.key; go.disabled = true; let w = null;
      try {
        sayV("Checking the sheet's tabs…"); await resolveTab(key, true);
        const k = checkJob(j), odd = j.tasks.filter((t) => /format|Pre Description/.test(rowGaps(t, window.PcmDescFmt).join())).length;
        if (odd) k.warn.push(odd + " with a Task Description that isn't right");
        if (k.stop.length) return sayV("Not added: " + k.stop.join("; ") + "." + (j.gid == null ? " Open the full review and pick the tab under Sheet." : ""));
        if (k.warn.length && !leftSure) { leftSure = true; return sayV("Check first: " + k.warn.join(", ") + ". Press Add again to add them anyway."); }
        w = await writeJob(j, sayV);
      } catch (e) { w = { err: "Not added: " + ((e && e.message) || e) }; } finally { leftAdd = ""; if (!w || w.err) { if (w) sayV(w.err); go.disabled = false; } }
      if (!w || w.err) return;
      leftSaid = ""; leftSure = false; leftRes[c.key] = j;
      await leftMark(c.key, j, true);
      renderReview(); await paintPlan();
      const top = root.querySelector(".wn-lp"); if (top) top.scrollIntoView({ behavior: "smooth", block: "start" });
      if (j.write) loadPlan(true);
    };
  }
  // Items added to the original count as tasks at once (staging is only a try, so they stay left to add); taken out again, they are as they were.
  async function leftMark(k, j, on) {
    if (on && !j.write) return;
    const l = leftAll[k], set = new Set(j.tasks.filter((t) => !t.skip).map((t) => t.left)); if (!l) return;
    l.items.forEach((x) => { if (!set.has(leftFlat(x.f.title))) return; if (on) Object.assign(x, { was: { st: x.st, like: x.like }, st: "there", like: [{ task: x.f.title, where: "just added", url: j.filled.url || "" }] }); else if (x.was) { Object.assign(x, x.was); delete x.was; } });
    await store.set("wnLeft", leftAll);
  }
  function leftPanel(c, cur) {
    const k = c.key, l = leftAll[k];
    if (leftOpen !== k) return "";
    const wrap = (h) => '<tr class="wn-pd wn-lp"><td colspan="5">' + h + "</td></tr>";
    if (leftBusy[k]) return wrap('<p class="hint" role="status"><i class="wn-spin" aria-hidden="true"></i><span data-leftst="' + esc(k) + '">' + esc(leftBusy[k]) + "</span></p>");
    if (leftDraft(c)) return wrap(draftHtml(c, leftDraft(c)));
    if (leftRes[k] && leftRes[k].filled) return wrap(resHtml(c, leftRes[k]));
    const again = '<button type="button" class="wn-lagain">↻ Check again</button>';
    if (!l) return wrap('<p role="status">' + esc(leftMsg[k] || "Not checked yet.") + "</p>" + again);
    const when = (t) => new Date(t).toLocaleDateString([], { month: "short", day: "numeric" }), dv = leftView(k), whole = leftItems(k), its = whole.filter((x) => leftIn(x.f, dv)), G = (st, kpi) => its.filter((x) => x.st === st && !!x.f.kpi === kpi && !x.f.wait);
    const toAdd = (d) => whole.filter((x) => x.st === "left" && !x.f.kpi && !x.f.wait && leftIn(x.f, d)).length;
    const tabs = '<div class="wn-ldep"><span class="wn-seg" role="group" aria-label="Department">' + DEPTS.filter((d) => d[0] === "all" || d[0] === l.dept || whole.some((x) => leftIn(x.f, d[0]))).map((d) => '<button type="button" data-ldep="' + d[0] + '"' + (d[0] === dv ? ' class="on" aria-pressed="true"' : ' aria-pressed="false"') + ">" + esc(d[1]) + " <b>" + toAdd(d[0]) + "</b></button>").join("") + '</span><span class="hint">The number is what is left to add. An item two departments share is under both.</span></div>';
    const src = l.srcs.map((s, i) => { const al = l.items.filter((x) => x.src === i), m = al.filter((x) => leftIn(x.f, dv)), oth = al.length - m.length, n = (st) => m.filter((x) => x.st === st).length;
      return '<li class="' + (s.err ? "bad" : "ok") + '"><b>' + (s.err ? "✕" : "✓") + "</b><span>" + (s.url ? '<a href="' + esc(s.url) + '" target="_blank" rel="noopener">' + esc(s.label) + " ↗</a>" : esc(s.label)) + "<small>" + esc([s.when ? "sent " + when(s.when) + (s.by ? " by " + s.by : "") : "", s.err ? "Not read: " + s.err : s.kpi ? m.length + (m.length === 1 ? " measure" : " measures") + (dv === "all" ? "" : " for " + DEPT_NAME(dv)) + " under this month's target" + (oth ? " · " + oth + " for other departments" : "") : s.n + (s.n === 1 ? " item" : " items") + " in the file" + (al.length > s.n ? ", " + al.length + " jobs when split" : "") + (dv === "all" ? "" : " · " + DEPT_NAME(dv) + ": " + m.length) + (m.length ? " (" + n("there") + " already a task, " + n("like") + " similar, " + n("left") + " with no task)" : "") + (oth ? " · " + oth + " for other departments" : "") + (al.length < s.n ? " · " + (s.n - al.length) + " also in another file" : "")].filter(Boolean).join(" · ")) + "</small></span></li>"; }).join("");
    const says = (f) => { const t = String(f.fix || f.ev || "").replace(/\n/g, " ").trim(); return !t || leftFlat(t) === leftFlat(f.title) ? "" : '<br><span class="wn-lsay" title="' + esc(t.slice(0, 1200)) + '">' + esc(t.slice(0, 400)) + "</span>"; };
    // The file an item came from: opened here at that item.
    const fileKind = (s) => (s.kpi ? "KPI file" : /^Strategy/i.test(s.label) ? "strategy file" : /^Roadmap/i.test(s.label) ? "roadmap" : /^Workbook tab/.test(s.label) ? "workbook tab" : "file");
    const viewBtn = (x) => { const s = l.srcs[x.src] || {}; return s.url || leftFile.has(k + "|" + s.label) ? '<button type="button" class="wn-lview" data-i="' + x.i + '" title="' + esc("Open " + s.label + " here, at this item") + '">👁 View in the ' + fileKind(s) + "</button>" : ""; };
    const row = (x, on) => '<li><label><input type="checkbox" class="wn-lt" value="' + x.i + '"' + (on ? " checked" : "") + " /><span>" + esc(x.f.title) + "<small>" + (x.f.wait ? '<i class="wn-lwait">' + esc(x.f.wait) + "</i> " : "") + (dv === "all" || (x.f.cats.length > 1 && !x.f.kpi) ? esc(x.f.cats.map((d) => DEPT_NAME(d)).join(" + ")) + " · " : "") + esc(x.f.kpi ? x.f.ev : [x.f.parent ? "Part of: " + x.f.parent : "", (l.srcs[x.src] || {}).label].filter(Boolean).join(" · ")) + (x.f.kpi ? "" : says(x.f)) + (x.st === "like" ? x.like.map((h) => "<br>looks like: " + (h.url ? '<a href="' + esc(h.url) + '" target="_blank" rel="noopener">' + esc(h.task) + " ↗</a>" : "<b>" + esc(h.task) + "</b>") + " (" + esc(h.where) + ")" + (h.done ? ' <b class="wn-lok">✓ finished</b>' : "")).join("") : "") + '</small></span></label>' + (x.parts ? '<button type="button" class="wn-lsplit" data-i="' + x.i + '" title="' + esc(x.parts.map((q) => q.f.title).join("\n")) + '">Split into ' + x.parts.length + "</button>" : "") + '<span class="wn-lact">' + viewBtn(x) + '<button type="button" class="wn-lyes" data-i="' + x.i + '" title="This work is finished already: take it off this list (you can put it back below)">✓ Already done</button><button type="button" class="wn-lno" data-i="' + x.i + '" title="Not needed: don\'t list this one again">Not needed</button></span></li>';
    const sec = (t, hint, a, on) => (a.length ? "<h4>" + t + " <span>" + a.length + "</span></h4>" + (hint ? '<p class="hint">' + hint + "</p>" : "") + '<ul class="wn-ll">' + a.map((x) => row(x, on)).join("") + "</ul>" : "");
    const left = G("left", false), like = G("like", false), kpi = G("left", true).concat(G("like", true)), there = its.filter((x) => x.st === "there"), hold = its.filter((x) => x.f.wait && !x.f.kpi && x.st !== "there"), hid = (leftHide[k] || []).length, oks = l.items.filter((x) => (leftOk[k] || {})[leftFlat(x.f.title)]);
    const wk = c.weeks.find((w) => !w.mine) || c.weeks[0], staged = leftStaged(c), lj = jobs[leftJob(c)] || {}, lf = lj.filled;
    const done = leftDone[k] || (lj.write && lf && lf.fillId && Date.now() - lf.at < 864e5 ? doneSay(lf) : ""); // kept a day, also after a reload: that is where Take out is
    return wrap('<div class="wn-lh"><b>' + esc(c.name) + ': files and what is left</b><span class="hint">Checked ' + esc(new Date(l.at).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" })) + " · compared with the What's Next tab" + (l.cu ? " and ClickUp, finished tasks too" : "") + ' · adds to its <a href="' + esc(c.url) + '" target="_blank" rel="noopener">What\'s Next tab ↗</a></span>' + again + "</div>" + tabs + (staged ? '<p class="wn-ldone" role="status">In staging only: <b>' + esc(staged.tasks.filter((t) => !t.skip).map((t) => t.task).join(", ")) + "</b>" + (staged.filled.url ? ' · <a href="' + esc(staged.filled.url) + '" target="_blank" rel="noopener">Open ↗</a>' : "") + " " + ORIG_BTN + (staged.filled.fillId ? ' <button type="button" class="wn-lundo">↶ Take out of staging</button>' : "") + "</p>" : done ? '<p class="wn-ldone" role="status">' + done + (((jobs[leftJob(c)] || {}).filled || {}).fillId ? ' <button type="button" class="wn-lundo">↶ Take them out again</button>' : "") + "</p>" : "") +
      (leftMsg[k] ? '<p class="wn-lwarn" role="status">' + esc(leftMsg[k]) + "</p>" : "") + (l.cu ? "" : '<p class="wn-lwarn">ClickUp could not be compared (' + esc(l.cuErr) + "): a task that is only in ClickUp can show as left.</p>") + (l.more ? '<p class="wn-lwarn">Its ClickUp list has more than 3,000 tasks: the oldest were not compared.</p>' : "") +
      '<details class="wn-lfiles"' + (l.srcs.some((s) => !s.err) ? "" : " open") + "><summary>" + (l.srcs.length ? "Files checked: " + l.srcs.filter((s) => !s.err).length + " read" + (l.srcs.some((s) => s.err) ? ", <b>" + l.srcs.filter((s) => s.err).length + " could not be read</b>" : "") : "No files found") + " · add another</summary>" +
      (src ? '<ul class="wn-ls">' + src + "</ul>" : "<p>No strategy, roadmap, audit or KPI file found: none was sent in Slack in the last 60 days, and the workbook has no such tab. Add one below.</p>") +
      '<div class="wn-ladd"><input type="url" class="wn-llink" placeholder="Another file: its Drive link…" value="' + esc(l.link || "") + '" aria-label="Drive link of another file" /><button type="button" class="wn-llgo">Check it</button><label class="wn-pick">or choose a file<input type="file" class="wn-lfile" multiple accept=".html,.htm,.xlsx" hidden /></label></div></details>' +
      (left.length || like.length || kpi.length || hold.length ? '<div class="wn-lgo wn-ltop"><label>Start in <select class="wn-lweek">' + c.weeks.map((w) => '<option value="' + w.start + '"' + (w === wk ? " selected" : "") + ">" + esc(w.label) + (w.mine ? " (" + w.mine + " already)" : w.mine === 0 ? " (nothing for you yet)" : "") + '</option>').join("") + '</select></label><label>Tasks a week <input type="number" class="wn-lper" min="1" max="50" value="' + (Number($(".wn-per").value) || 3) + '" /></label><button type="button" class="primary wn-ladd2">Preview</button><span class="hint">You see every What\'s Next column first; nothing is written yet.' + (dv === l.dept ? "" : " Tasks for another department have no assignee: pick one there.") + '</span></div>' : "") +
      sec("Left to add", "", left, true) + sec("Look at these first", "They read like tasks you have, or their steps do. Open those tasks: tick the item only if work is still left in it. If a finished one covers it, press Already done.", like, false) + sec("On hold or waiting", "The file says these wait for an answer or access. Tick one only when that has come.", hold, false) + sec("KPI targets not reached yet", "Not tasks from a file: measures under this month's target. Tick one to plan work for it, then write what to do in the review.", kpi, false) +
      (!left.length && !like.length && !hold.length && l.srcs.some((s) => !s.err && !s.kpi) ? "<p>✓ " + (there.length ? "Everything in the files that could be read is a task already." : "The files that could be read have nothing for this department.") + "</p>" : "") +
      (there.length ? "<details><summary>Already a task <b>" + there.length + "</b></summary><ul>" + there.map((x) => "<li>" + esc(x.f.title) + " <small>= " + (x.like[0].url ? '<a href="' + esc(x.like[0].url) + '" target="_blank" rel="noopener">' + esc(x.like[0].task) + " ↗</a>" : esc(x.like[0].task)) + " (" + esc(x.like[0].where) + ")" + (x.like[0].done ? ' <b class="wn-lok">✓ finished</b>' : "") + "</small></li>").join("") + "</ul></details>" : "") +
      (oks.length ? '<details class="wn-loks"><summary>Already done, ticked off by you <b>' + oks.length + "</b></summary><ul>" + oks.map((x) => "<li>" + esc(x.f.title) + " <small>" + esc(new Date(leftOk[k][leftFlat(x.f.title)]).toLocaleDateString([], { month: "short", day: "numeric" })) + '</small> <button type="button" class="wn-lunok" data-t="' + esc(leftFlat(x.f.title)) + '">↶ Put back</button></li>').join("") + "</ul></details>" : "") +
      (hid ? '<p class="hint">' + hid + ' marked not needed. <button type="button" class="wn-lback">Show them again</button></p>' : ""));
  }
  // 📥 Create tasks › From a client's own files: the same panel, for any client with a saved sheet.
  let leftAt = "plan", leftPick = null;
  function paintPick(cur) {
    const b = $(".wn-ownp"), s = $(".wn-ownc"); if (!b) return;
    const l = clients.filter((c) => c.link).sort((x, y) => x.name.localeCompare(y.name)), mine = l.filter((c) => mineHas(c.name)), opt = (c) => '<option value="' + esc(c.key) + '">' + esc(c.name) + "</option>", v = leftAt === "create" && leftPick ? leftPick.pick : "";
    const h = '<option value="">Pick a client…</option>' + (mine.length ? '<optgroup label="My clients">' + mine.map(opt).join("") + '</optgroup><optgroup label="Others">' + l.filter((c) => !mine.includes(c)).map(opt).join("") + "</optgroup>" : l.map(opt).join(""));
    if (s.dataset.h !== String(l.length + "|" + mine.length)) { s.innerHTML = h; s.dataset.h = l.length + "|" + mine.length; } s.value = v;
    s.onchange = async () => {
      const c = clients.find((x) => x.key === s.value); leftOpen = ""; leftAt = "create"; leftPick = null; if (!c) return paintPlan();
      const W = window.PcmWnSync, key = W.wnKey(c.name), pl = ((await store.get("wnPlan", null)) || {}).clients || [], had = pl.find((x) => x.key === key && x.weeks);
      const url = await sheetFor(c.name); leftPick = { name: c.name, key, pick: c.key, url, dept: deptNow(), weeks: had ? had.weeks : W.planWeeksOf(Date.now()).weeks };
      leftDept[key] = deptNow(); leftOpen = key; if (!leftAll[key] && !leftBusy[key]) leftCheck(leftPick); else paintPlan();
    };
    b.innerHTML = v && leftOpen === leftPick.key ? leftPanel(leftPick, cur || {}) : ""; if (b.innerHTML) wireLeft(b, cur || {}, [leftPick]);
  }
  function wireLeft(box, cur, rows) {
    box.querySelectorAll("[data-left]").forEach((b) => { b.onclick = () => { const k = b.dataset.left, c = rows.find((x) => x.key === k); leftSeen(k); planOpen = ""; leftOpen = leftAt === "plan" && leftOpen === k ? "" : k; leftAt = "plan"; leftPick = null; if (leftOpen && !leftAll[k] && !leftBusy[k]) leftCheck(c, cur.cat); else paintPlan(); }; });
    const all = box.querySelector(".wn-lall"); if (all) all.onclick = async () => { if (leftRun) return; leftRun = true; try { for (const c of rows) await leftCheck(c, cur.cat); } finally { leftRun = false; paintPlan(); } };
    const p = box.querySelector(".wn-lp"), c = rows.find((x) => x.key === leftOpen); if (!p || !c) return;
    if (leftDraft(c)) return wireDraft(p, c, leftDraft(c));
    const k = c.key, q = (s) => p.querySelector(s), on = (s, f) => { const e = q(s); if (e) e.onclick = f; };
    on(".wn-lagain", () => { delete leftDone[k]; leftCheck(c, cur.cat); });
    on(".wn-lmore", async () => { leftSeen(k); await paintPlan(); const top = root.querySelector(".wn-lp"); if (top) top.scrollIntoView({ block: "start" }); });
    on(".wn-lorig", async () => {
      const j = jobs[leftJob(c)]; await leftMark(k, j, false);
      j.write = true; j.filled = null; j.edited = true; j.origGid = null; await store.set("wnJobs", jobs);
      delete leftRes[k]; delete leftDone[k]; leftSaid = ""; leftSure = false; renderReview(); await paintPlan();
      const top = root.querySelector(".wn-lp"); if (top) top.scrollIntoView({ behavior: "smooth", block: "start" });
    });
    on(".wn-lundo", async () => {
      const b = q(".wn-lundo"), j = jobs[leftJob(c)], f = j.filled; if (!b.dataset.sure) { b.dataset.sure = "1"; b.textContent = "Click again: delete the " + (f.marked === 1 ? "row" : f.marked + " rows") + " just added"; return; }
      b.disabled = true; b.textContent = "Removing…"; const r = await send({ type: "WN_UNFILL", book: f.book, gid: f.gid, fillId: f.fillId });
      if (!r || !r.ok) { b.disabled = false; b.textContent = "Not removed: " + ((r && r.error) || "no answer"); return; }
      j.filled = null; await store.set("wnJobs", jobs); await leftMark(k, j, false); delete leftRes[k]; delete leftDone[k]; leftSaid = "Removed " + r.removed + " from the sheet" + (r.kept && r.kept.length ? ", kept " + r.kept.length + " already sent to ClickUp" : "") + "."; if (j.write) loadPlan(true); else paintPlan();
    });
    on(".wn-llgo", () => leftCheck(c, cur.cat, { link: q(".wn-llink").value.trim() }));
    const fi = q(".wn-lfile"); if (fi) fi.onchange = () => { if (fi.files.length) leftCheck(c, cur.cat, { files: [...fi.files] }); };
    const cnt = () => { const n = p.querySelectorAll(".wn-lt:checked").length, b = q(".wn-ladd2"); if (b) { b.disabled = !n || !!leftAdd; b.textContent = leftAdd ? "Preparing…" : n ? "Preview " + n + (n === 1 ? " task" : " tasks") + " as What's Next rows" : "Tick tasks to add"; } };
    p.querySelectorAll(".wn-lt").forEach((x) => { x.onchange = cnt; }); cnt();
    p.querySelectorAll("[data-ldep]").forEach((b) => { b.onclick = () => { leftDept[k] = b.dataset.ldep; paintPlan(); }; });
    p.querySelectorAll(".wn-lsplit").forEach((b) => { b.onclick = async () => { const i = Number(b.dataset.i), l = leftAll[k]; l.items.splice(i, 1, ...l.items[i].parts); await store.set("wnLeft", leftAll); paintPlan(); }; });
    p.querySelectorAll(".wn-lno").forEach((b) => { b.onclick = async () => { const t = leftFlat(leftAll[k].items[Number(b.dataset.i)].f.title); leftHide[k] = [...new Set((leftHide[k] || []).concat(t))]; await store.set("wnLeftHide", leftHide); paintPlan(); }; });
    const okSave = async (f) => { const o = { ...(leftOk[k] || {}) }; f(o); leftOk = { ...leftOk, [k]: o }; await store.set("wnLeftOk", leftOk); paintPlan(); };
    p.querySelectorAll(".wn-lyes").forEach((b) => { b.onclick = () => okSave((o) => { o[leftFlat(leftAll[k].items[Number(b.dataset.i)].f.title)] = Date.now(); }); });
    p.querySelectorAll(".wn-lunok").forEach((b) => { b.onclick = () => okSave((o) => { delete o[b.dataset.t]; }); });
    p.querySelectorAll(".wn-lview").forEach((b) => { b.onclick = () => {
      const x = leftAll[k].items[Number(b.dataset.i)], s = leftAll[k].srcs[x.src], f = x.f, V = window.PcmViewer, file = leftFile.get(k + "|" + s.label);
      const find = f.kpi ? { name: f.parent, texts: [f.parent] } : { name: f.parent || f.title, texts: [f.parent ? f.fix : "", f.title, f.title.replace(/\s*\([^)]*\)\s*$/, ""), String(f.fix || f.ev).split("\n")[0]], parent: f.parent || "" }; find.tab = s.tab || "";
      const html = async () => { const td = await send({ type: "TEAM_DOCS" }), d = ((td && td.list) || []).find((y) => y.url === s.url); return d && /<(?:div|p|table)\b/i.test(d.text || "") ? d.text : ""; };
      if (!V) window.open(s.url, "_blank", "noopener"); else if (file) V.openBlob(file, file.name, find); else V.openAt(s.url, s.label, find, html);
    }; });
    on(".wn-lback", async () => { delete leftHide[k]; await store.set("wnLeftHide", leftHide); paintPlan(); });
    on(".wn-ladd2", async () => {
      const btn = q(".wn-ladd2"), idx = [...p.querySelectorAll(".wn-lt:checked")].map((x) => Number(x.value)), day = monday(new Date(q(".wn-lweek").value + "T12:00:00")), per = Math.max(1, Math.min(50, Number(q(".wn-lper").value) || 3)), l = leftAll[k], dv = leftView(k), me = (leftAt === "create" && $(".wn-asg").value) || cur.me || $(".wn-asg").value;
      const mine = (f) => leftIn(f, l.dept) && (dv === l.dept || dv === "all"), catFor = (f) => (f.cat === "Developer" && leftIn(f, dv) && (dv === "Technical" || dv === "all") ? f.cat : dv !== "all" ? dv : mine(f) ? l.dept : f.cats[0]);
      if (leftAdd) return;
      leftAdd = k; btn.disabled = true;
      try {
        const job = await jobFrom(c.name, c.url, { findings: idx.map((i) => ({ ...l.items[i].f, cat: catFor(l.items[i].f), from: (l.srcs[l.items[i].src] || {}).label + (l.items[i].f.parent && !l.items[i].f.kpi ? ", item " + l.items[i].f.parent : "") })), notes: [], used: "what was left in the files" }, per, me, () => {}, day, dv, true); // Client Description stays empty unless ticked, so no wait for the AI
        const R = await rolesFor(c.name);
        job.tasks.forEach((t, n) => {
          const f = l.items[idx[n]].f, me = t.asg, own = mine(f) && l.dept !== "all", two = !f.kpi && f.cats.length > 1;
          if (own && !two) return; // only my department: me
          t.share = { cats: two ? f.cats.map((d) => (d === "Technical" && f.cat === "Developer" && !(own && l.dept === d) ? "Developer" : d)) : [t.category], me: own ? [l.dept] : [], team: R.team };
          shareWho(t, R.who); if (!t.asg && mine(f)) { t.asg = me; delete t.share; } // I do all departments and no roles are set
        });
        job.write = true; job.lk = k; job.tasks.forEach((t, n) => { t.left = leftFlat(l.items[idx[n]].f.title); }); jobs[leftJob(c)] = job; await store.set("wnJobs", jobs); leftSaid = ""; leftSure = false; delete leftDone[k];
      } catch (e) { leftMsg[k] = "Couldn't prepare them: " + ((e && e.message) || e); leftAdd = ""; paintPlan(); return; }
      leftAdd = ""; renderReview(); await paintPlan();
      const top = root.querySelector(".wn-lp"); if (top) top.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  }
  async function loadPlan(force) {
    planErr = ""; planAsked = true; paintPlan();
    let r = await send({ type: "WN_PLAN", force: !!force });
    if (r && r.ok) r = await send({ type: "WN_PLAN" }); // a sheet added while that check ran is read now; else this answers at once
    planAsked = false; if (!r || !r.ok) planErr = (r && r.error) || "no answer"; paintPlan();
  }
  async function paintPlan() {
    const box = $(".wn-plan"), W = window.PcmWnSync; if (!box || !W) return;
    const g = await chrome.storage.local.get(["wnPlan", "settings", "wnPlanAll", "wnLeft", "wnLeftHide", "wnLeftOk", "wnPlanHid", "wnShared"]).catch(() => ({})), p = g.wnPlan, now = W.planWeeksOf(Date.now());
    leftAll = Object.fromEntries(Object.entries(g.wnLeft || {}).filter((x) => x[1].v === 4)); leftHide = g.wnLeftHide || {}; leftOk = g.wnLeftOk || {}; leftSync();
    const own = p && p.start === now.weeks[0].start ? p : null; paintPick(own);
    const busy = p && p.busy && Date.now() - p.busy.at < 180000 ? p.busy : null, cur = p && p.start === now.weeks[0].start && p.ym === now.ym && p.clients.length ? p : null;
    const remind = !(g.settings && g.settings.clickupWnPlan === false);
    const status = busy ? "Reading the sheets: " + busy.done + " of " + busy.total + "…" : planAsked && !cur ? "Finding your clients…" : planErr ? "Couldn't check: " + planErr : cur ? "Checked " + new Date(cur.at).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" }) : "";
    const head = '<div class="wn-ph"><span class="hint" role="status">' + esc(status) + '</span><span class="wn-psp"></span><label title="A notification from Wednesday when next week has nothing for you, and in the last 10 days of the month for next month"><input type="checkbox" class="wn-premind"' + (remind ? " checked" : "") + ' /> Remind me early</label><button type="button" class="wn-pgo"' + (busy || planAsked ? " disabled" : "") + ">↻ Check now</button></div>";
    const every = !!g.wnPlanAll;
    const bar = '<div class="wn-pbar"><span class="wn-seg" role="group" aria-label="Which clients"><button type="button" data-pall=""' + (every ? "" : ' class="on"') + ">My clients</button><button type=\"button\" data-pall=\"1\"" + (every ? ' class="on"' : "") + ' title="Also the clients you worked on lately that aren\'t yours now">All I worked on</button></span><button type="button" class="wn-pmine" aria-expanded="' + mineEdit + '">✎ Choose my clients</button></div>' + mineBox();
    const wire = () => {
      box.querySelectorAll("[data-pall]").forEach((b) => { b.onclick = async () => { if (!!b.dataset.pall === every) return; await store.set("wnPlanAll", !!b.dataset.pall); loadPlan(false); }; });
      box.querySelector(".wn-pmine").onclick = async () => { mineEdit = !mineEdit; paintPlan(); if (mineEdit) { await loadMine(); paintPlan(); } };
      const sv = box.querySelector(".wn-minesave"); if (sv) sv.onclick = async () => {
        const on = [...box.querySelectorAll(".wn-mineg input:checked")].map((x) => x.value), m = box.querySelector(".wn-minemsg"); sv.disabled = true; m.textContent = "Saving…";
        const r = await send({ type: "MY_CLIENTS", on }); if (!r || !r.ok) { sv.disabled = false; m.textContent = "Couldn't save: " + ((r && r.error) || "no answer"); return; }
        mineList = r.list; mineEdit = false; loadPlan(false); paintMineOnly();
      };
      const mx = box.querySelector(".wn-minex"); if (mx) mx.onclick = () => { mineEdit = false; paintPlan(); };
      const ph = box.querySelector(".wn-phid"); if (ph) ph.onclick = async () => { await store.set("wnPlanHid", cur.start); paintPlan(); };
      box.querySelector(".wn-pgo").onclick = () => { planAfter = Date.now(); for (const [k, g] of planGrids) if (!g.el.dataset.dirty) planGrids.delete(k); loadPlan(true); };
      box.querySelector(".wn-premind").onchange = (e) => send({ type: "CLICKUP_SET", patch: { clickupWnPlan: e.target.checked } });
      box.querySelectorAll("[data-pskip]").forEach((b) => { b.onclick = async () => { const s = await store.get("wnPlanSkip", []), k = b.dataset.pskip, on = !b.classList.contains("wn-pskip"); /* ✕ always takes off, Check again always puts back */ await store.set("wnPlanSkip", on ? s.filter((x) => x !== k) : [...new Set(s.concat(k))]); const pl = await store.get("wnPlan", null); if (pl && !on) { pl.clients = pl.clients.map((c) => (c.key === k ? { name: c.name, key: k, skip: true } : c)); await store.set("wnPlan", pl); } if (on) loadPlan(true); }; });
      box.querySelectorAll("[data-popen]").forEach((b) => { b.onclick = () => { planOpen = planOpen === b.dataset.popen ? "" : b.dataset.popen; leftOpen = ""; paintPlan(); }; });
      box.querySelectorAll(".wn-pshare").forEach((b) => { b.onclick = async () => {
        const c = cur.clients.find((x) => x.key === b.dataset.k); b.disabled = true; b.textContent = "Sharing…";
        const r = await send({ type: "WN_SHARED", put: true, name: c.name, link: c.url, staging: "" });
        if (r && r.ok) { await loadClients(); paintPlan(); } else { b.disabled = false; b.textContent = "Couldn't share it: " + ((r && r.error) || "no answer") + ". Try again"; }
      }; });
      box.querySelectorAll(".wn-padd").forEach((b) => { b.onclick = () => { showSec("tabs"); $(".wn-addbox").open = true; $(".wn-oname").value = b.dataset.n; $(".wn-olink").focus(); }; });
    };
    if (!cur) { box.innerHTML = head + bar + '<p class="hint">' + (busy || planAsked ? "This looks in the What's Next tab of each of your clients." : planErr ? "Press Check now to try again." : p && p.start === now.weeks[0].start ? "No clients found for you yet. Press Choose my clients and tick yours." : "") + "</p>"; return wire(); }
    const cat = cur.cat || "";
    const tip = (w) => w.label + ": " + (w.mine ? w.tasks.join(" · ") + (w.mine > w.tasks.length ? " and " + (w.mine - w.tasks.length) + " more" : "") : w.nobody ? w.nobody + " " + cat + " task" + (w.nobody === 1 ? "" : "s") + " with no one assigned" : w.all ? w.all + " task" + (w.all === 1 ? "" : "s") + ", none for you" : "no tasks yet");
    const cell = (c, w) => { const s = W.planState(w), k = c.key + "|" + w.start; return '<button type="button" class="wn-pw ' + s + (planOpen === k ? " on" : "") + '" data-popen="' + esc(k) + '" title="' + esc(tip(w)) + '" aria-label="' + esc(tip(w)) + '">' + "<small>" + esc(w.label.replace(/^([A-Z][a-z]{2})[a-z]*/, "$1")) + "</small>" + (s === "ok" ? "✓ " : "") + esc(s === "ok" ? w.mine : s === "nobody" ? w.nobody + "?" : "–") + "</button>"; };
    if (!every) cur.clients = cur.clients.filter((c) => !c.other);
    const gaps = W.planGaps(cur), gw = new Set(gaps.week.map((c) => c.key)), gm = new Set(gaps.month.map((c) => c.key)), read = cur.clients.filter((c) => c.weeks), bad = cur.clients.filter((c) => c.error && !c.weeks), nol = cur.clients.filter((c) => c.nolink), sk = cur.clients.filter((c) => c.skip);
    const pl = $(".wn-plsum"); pl.textContent = gaps.week.length ? "nothing for you next week: " + gaps.week.length + (gaps.week.length === 1 ? " client" : " clients") : "next week and next month, per client"; pl.parentNode.classList.toggle("wn-mmwarn", !!gaps.week.length);
    const sum = (n, all, what) => '<div class="wn-pk ' + (n ? "gap" : "ok") + '"><b>' + (n ? n + " of " + all : bad.length ? all + " of " + (all + bad.length) : "✓ All " + all) + "</b><span>" + (n ? (n === 1 ? "client has" : "clients have") + " nothing for you " : (all === 1 ? "client has" : "clients have") + " work for you ") + esc(what) + (bad.length ? " · " + bad.length + " not read yet" : "") + "</span></div>";
    const rank = (c) => (gw.has(c.key) ? 0 : 2) + (gm.has(c.key) ? 0 : 1), rows = read.slice().sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
    const detail = (c) => { const w = c.weeks.find((x) => c.key + "|" + x.start === planOpen); return w ? '<tr class="wn-pd"><td colspan="5"><div class="wn-pgh"><b>' + esc(w.label) + "</b><span>" + (w.mine ? w.mine + " for you" : esc(tip(w).slice(w.label.length + 2))) + "</span>" + (w.mine && w.all > w.mine ? '<span class="wn-seg" role="group" aria-label="Which rows"><button type="button" class="wn-pga" data-all="">My rows</button><button type="button" class="wn-pga" data-all="1">The whole week</button></span>' : "") + (w.mine ? "" : '<button type="button" data-left="' + esc(c.key) + '">🔎 See what is left in its files</button>') + (w.all ? '<a class="wn-pgo2" href="' + esc(W.wnRowUrl(c.url, w.n)) + '" target="_blank" rel="noopener">Open these rows in the sheet ↗</a>' : "") + "</div>" + (w.all ? '<div class="wn-pgrid"></div>' : "") + "</td></tr>" : ""; };
    const wireGrid = () => {
      const slot = box.querySelector(".wn-pgrid"), T = window.PcmTaskPanel; if (!slot || !T || !T.wnSheetGrid) return;
      const c = cur.clients.find((x) => planOpen.startsWith(x.key + "|")), w = c.weeks.find((x) => c.key + "|" + x.start === planOpen), row = slot.closest("tr"), a = row.querySelector(".wn-pgo2");
      let g = planGrids.get(planOpen);
      const show = () => { if (!g.el.isConnected) return; g.el.classList.toggle("wn-pgmine", !g.all); if (g.n) a.href = W.wnRowUrl(c.url, g.n); row.querySelectorAll(".wn-pga").forEach((b) => { const on = !!b.dataset.all === g.all; b.classList.toggle("on", on); b.setAttribute("aria-pressed", String(on)); }); };
      if (!g) {
        const el = document.createElement("div"); el.className = "wn-pgrid"; g = { el, all: !w.mine, n: 0, show }; planGrids.set(planOpen, g); slot.replaceWith(el);
        const g0 = g, k0 = planOpen; T.wnSheetGrid(el, { url: c.url, start: w.start, me: cur.me, after: planAfter, onRows: (mine, all, n) => { g0.n = n; if (!mine) g0.all = true; g0.show(); } }).then((ok) => { if (!ok) planGrids.delete(k0); });
      } else { g.show = show; slot.replaceWith(g.el); }
      show();
      row.querySelectorAll(".wn-pga").forEach((b) => { b.onclick = () => { g.all = !!b.dataset.all; show(); }; });
    };
    // A sheet that gave no answer: its row stays, with the last read (or a line saying it's tried again).
    const late = (c) => (c.error ? '<small class="wn-plate" style="display:block;color:var(--muted)" title="' + esc(c.error) + '">' + (c.weeks ? "read " + esc(new Date(c.read || cur.at).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })) + ", no answer since" : "no answer yet") + "</small>" : "");
    // A sheet used here but never added to the team's list: nobody else has it until it is shared.
    const lone = (c) => (g.wnShared && g.wnShared.tabs && !(W.wnPick(c.name, {}, Object.values(g.wnShared.tabs)) || {}).orig ? '<small style="display:block"><button type="button" class="wn-link wn-pshare" data-k="' + esc(c.key) + '" title="Sheets are shared by themselves when their tab is called What\'s Next. This one isn\'t shared yet: click to give it to everyone on the team">Only you have this sheet: share with the team</button></small>' : "");
    // Open sheet: at the first coming week that has rows (mine first), as read by this check.
    const openAt = (c) => { const w = c.weeks.find((x) => x.mine && x.n) || c.weeks.find((x) => x.n); return '<a href="' + esc(W.wnRowUrl(c.url, w && w.n)) + '" target="_blank" rel="noopener"' + (w ? ' title="Opens at ' + esc(w.label) + ", row " + w.n + '"' : "") + ">Open sheet ↗</a>"; };
    const badRow = (c) => "<tr><td><b>" + esc(c.name) + "</b>" + late(c) + '</td><td colspan="3" class="hint">Its sheet didn\'t answer. It is tried again by itself in a few minutes.</td><td>' + (c.url ? '<a href="' + esc(c.url) + '" target="_blank" rel="noopener">Open sheet ↗</a>' : "") + ' <button type="button" class="wn-pskip" data-pskip="' + esc(c.key) + '" title="Stop checking ' + esc(c.name) + '" aria-label="Stop checking ' + esc(c.name) + '">✕</button></td></tr>';
    // One of my clients without a sheet: a row like the others, so a ticked client is always in the list.
    const nolRow = (c) => { const had = (W.wnPick(c.name, {}, Object.values((g.wnShared && g.wnShared.tabs) || {})) || {}).orig; return "<tr><td><b>" + esc(c.name) + '</b></td><td colspan="3" class="hint">' + (had ? "Its sheet was added. It is read in the next check." : "No What's Next sheet yet. One person adds it once and the whole team gets it.") + "</td><td>" + (had ? "" : '<button type="button" class="wn-padd" data-n="' + esc(c.name) + '">+ Add its sheet</button>') + ' <button type="button" class="wn-pskip" data-pskip="' + esc(c.key) + '" title="Stop checking ' + esc(c.name) + '" aria-label="Stop checking ' + esc(c.name) + '">✕</button></td></tr>'; };
    const mini = (title, l, say, btn) => (l.length ? '<details class="wn-pmore"><summary>' + title + " <b>" + l.length + "</b></summary><ul>" + l.map((c) => "<li>" + esc(c.name) + (say ? " <small>" + esc(say(c)) + "</small>" : "") + (btn ? ' <button type="button" data-pskip="' + esc(c.key) + '">Check again</button>' : "") + "</li>").join("") + "</ul></details>" : "");
    box.innerHTML = head + bar + (read.length + bad.length + nol.length ? (read.length + bad.length ? '<div class="wn-pks">' + sum(gaps.week.length, read.length, "next week (" + cur.label + ")") + sum(gaps.month.length, read.length, "in " + cur.month) + "</div>" : "") + (gaps.week.length && g.wnPlanHid !== cur.start ? '<p class="hint">The number on What\'s Next in the sidebar counts next week\'s ' + gaps.week.length + '. <button type="button" class="wn-link wn-phid">Don\'t count them this week</button></p>' : "") +
      '<div class="wn-ptw"><table class="wn-ptbl"><thead><tr><th>Client</th><th>Next week</th><th>' + esc(cur.month) + ' <small>week by week</small></th><th>Left in files <button type="button" class="wn-lall" title="Compare every client\'s strategy, roadmap, audit and KPI files with the tasks that exist, one client at a time"' + (leftRun ? " disabled" : "") + '>Check all</button></th><th></th></tr></thead><tbody>' + rows.map((c) => '<tr><td><b>' + esc(c.name) + "</b>" + late(c) + lone(c) + "</td><td>" + cell(c, c.weeks.find((w) => w.next)) + '</td><td><div class="wn-pws">' + c.weeks.filter((w) => w.month).map((w) => cell(c, w)).join("") + '</div></td><td>' + leftCell(c) + '</td><td>' + openAt(c) + ' <button type="button" class="wn-pskip" data-pskip="' + esc(c.key) + '" title="Stop checking ' + esc(c.name) + ' (for example a paused client)" aria-label="Stop checking ' + esc(c.name) + '">✕</button></td></tr>' + detail(c) + (leftAt === "plan" ? leftPanel(c, cur) : "")).join("") + bad.map(badRow).join("") + nol.map(nolRow).join("") + "</tbody></table></div>" +
      '<p class="hint">✓ tasks with your name · ? ' + esc(cat || "your kind of") + " tasks with no one assigned · – nothing for you. Click a week to see its rows as they are in the sheet, and to change them.</p>" : "<p>None of your clients' sheets could be read yet.</p>") +
      mini("Not checked:", sk, null, true);
    wire(); wireGrid(); wireLeft(box, cur, rows);
  }
  // Clients tab › Only my clients: shown once some of the listed sheets are mine.
  async function paintMineOnly() {
    if (!mineList) await loadMine();
    const l = $(".wn-omine"), n = [...root.querySelectorAll(".wn-owntbl tr[data-n]")].filter((tr) => mineHas(tr.dataset.n)).length; if (!l) return;
    l.hidden = !n; l.querySelector("span").textContent = "Only my clients (" + n + ")";
    $(".wn-ofind").oninput();
  }
  function paintOwn(own, team) {
    const t = $(".wn-owntbl"); if (!t) return;
    const ownK = new Set(own.map((c) => cnorm(c.name)));
    const rows = own.map((c) => ({ ...c, pending: true })).concat(team.filter((c) => !ownK.has(cnorm(c.name)))).sort((a, b) => a.name.localeCompare(b.name));
    const who = (c) => c.pending ? "<small>this computer only - shared when the team hub answers</small>" : "<small>" + esc(c.by ? "added by " + c.by : "shared") + (c.at ? ", " + esc(new Date(c.at).toLocaleDateString()) : "") + "</small>";
    const sum = $(".wn-tabsum"), find = $(".wn-ofind");
    if (sum) { const nOk = rows.filter((c) => nameOk(c.name)).length; sum.textContent = nOk ? nOk + (nOk === 1 ? " sheet" : " sheets") + ", shared with the team" : "none yet, add the first"; }
    if (find) { find.hidden = rows.length <= 6; if (find.hidden) find.value = ""; }
    // No clients yet: the Add form shows by itself (and hides again once the team's list arrives, if untouched).
    const g = $(".wn-addbox");
    if (g && !rows.length && !g.open) { g.open = true; g.dataset.auto = "1"; }
    else if (g && rows.length && g.dataset.auto && g.open && !$(".wn-oname").value && !$(".wn-olink").value) { g.open = false; delete g.dataset.auto; }
    // Rows whose name is a sentence (a report's description column imported as clients): one button takes them off.
    const badBox = $(".wn-badn"), odd = rows.filter((c) => !nameOk(c.name));
    if (badBox) {
      badBox.hidden = !odd.length;
      badBox.innerHTML = odd.length ? "<b>" + odd.length + (odd.length === 1 ? " row isn't a client" : " rows aren't clients") + "</b><span>" + (odd.length === 1 ? "Its name is a sentence" : "Their names are sentences") + " from a report that was imported as a clients list. The clients themselves are listed below.</span><ul>" + odd.map((c) => "<li>" + esc(c.name.slice(0, 90)) + "…</li>").join("") + '</ul><button type="button" class="wn-badgo">Remove ' + (odd.length === 1 ? "it" : "these " + odd.length) + " for everyone</button>" : "";
      const go = badBox.querySelector(".wn-badgo"); if (go) go.onclick = async () => { go.disabled = true; go.textContent = "Removing…"; const left = []; for (const c of odd) { const e = await dropOwn(c); if (e) left.push(e); } $(".wn-omsg").textContent = left.length ? "Couldn't remove " + left.length + " from the team hub: " + left[0] : "Removed " + odd.length + " for everyone."; await loadClients(); paintMany(); };
    }
    for (const c of odd) rows.splice(rows.indexOf(c), 1);
    t.innerHTML = rows.length ? rows.map((c, i) => '<tr data-n="' + esc(c.name.toLowerCase()) + '"><td><b>' + esc(c.name) + "</b>" + who(c) + '</td><td><a href="' + esc(c.link) + '" target="_blank" rel="noopener">Open sheet ↗</a>' + (c.staging ? ' <a href="' + esc(c.staging) + '" target="_blank" rel="noopener" title="This client\'s own staging tab">Staging ↗</a>' : "") + '</td><td><button type="button" class="wn-ocmp" data-i="' + i + '" title="Compare this client\'s What\'s Next tab with its ClickUp tasks, both ways (nothing is written until Apply)">⇄ Compare with ClickUp</button><button type="button" class="wn-orm" data-i="' + i + '" title="Take ' + esc(c.name) + '\'s sheet off the list for the whole team" aria-label="Remove ' + esc(c.name) + '">✕</button></td></tr>').join("") : "";
    t.querySelectorAll(".wn-ocmp").forEach((b) => { b.onclick = () => { t.querySelectorAll("tr.on").forEach((x) => x.classList.remove("on")); b.closest("tr").classList.add("on"); openCompare(rows[Number(b.dataset.i)]); }; });
    paintMineOnly();
    t.querySelectorAll(".wn-orm").forEach((b) => { b.onclick = async () => {
      const c = rows[Number(b.dataset.i)]; if (!c) return;
      const m = $(".wn-omsg");
      if (!c.pending && !confirm("Remove " + c.name + "'s What's Next tabs for the whole team?")) return;
      const e = await dropOwn(c); if (e) { m.textContent = "Couldn't remove it from the team hub: " + e; return; }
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
      const dest = test ? box.querySelector(".wn-cmptest").value.trim() : ((await window.PcmTaskPanel.wnLinkFor(c.name, true).catch(() => null)) || {}).orig || (await sheetFor(c.name)) || c.link; // the tab the task panel uses, not one archived since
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
    const lost = sent.filter((r) => (cr.missing || []).includes(r.id));
    const days = Object.values(cr.tasks).map((n) => n.startMs || n.dueMs).filter(Boolean), first = days.length ? Math.min(...days) - 7 * 864e5 : 0;
    const ids = new Set(sent.map((r) => r.id));
    const others = (cr.others || []).filter((n) => !ids.has(n.id) && !n.closed && (n.startMs || n.dueMs || n.createdMs) >= first).sort((a, b) => (a.startMs || a.dueMs) - (b.startMs || b.dueMs));
    const opt = (d, i) => '<select class="wn-cdir" data-i="' + i + '"><option value="">Skip</option><option value="sheet">Sheet ← ClickUp</option>' + (d.cu ? '<option value="cu">ClickUp ← sheet</option>' : "") + '</select>';
    const cut = (v) => esc(String(v == null || v === "" ? "(empty)" : v)).replace(/\n/g, "<br>");
    out.innerHTML = '<p class="wn-csum">' + esc(tname) + " (" + where + "): " + sent.length + " rows sent to ClickUp, <b>" + diffs.length + "</b> difference" + (diffs.length === 1 ? "" : "s") + ", <b>" + others.length + "</b> only in ClickUp"
      + (unsent ? ", " + unsent + " not sent yet (the tab's own Send? does those)" : "") + (lost.length ? ", " + lost.length + " whose ClickUp task wasn't found (deleted, or in another list)" : "") + (sent.length > 400 ? ". Only the newest 400 sent rows are compared, not the " + (sent.length - 400) + " older ones" : "") + ".</p>"
      + (diffs.length ? '<div class="wn-cbulk">Set all: <button type="button" data-all="sheet">Sheet ← ClickUp</button> <button type="button" data-all="cu">ClickUp ← sheet</button> <button type="button" data-all="">Skip</button></div>'
        + '<div class="wn-ctw"><table class="wn-ctbl"><tr><th>Task</th><th>What</th><th>In the sheet</th><th>In ClickUp</th><th>Do</th><th></th></tr>'
        + diffs.map((d, i) => "<tr><td>" + esc(d.row.task) + '<br><small><a href="' + esc(W.wnRowUrl(dest, d.row.n)) + '" target="_blank" rel="noopener">row ' + d.row.n + " ↗</a>" + (d.row.week ? ", " + esc(d.row.week) : "") + ' · <a href="' + esc(d.task.url) + '" target="_blank" rel="noopener">ClickUp ↗</a></small></td><td>' + esc(d.label) + "</td><td>" + cut(d.sheetVal) + "</td><td>" + cut(d.cuVal) + "</td><td>" + opt(d, i) + '</td><td class="wn-cst" data-i="' + i + '"></td></tr>').join("") + "</table></div>" : "")
      + (others.length ? "<h4>Only in ClickUp</h4><p class=\"hint\">Open tasks in this client's ClickUp list from the tab's first week on that aren't in the tab. Ticked ones are added under their week, with their ClickUp Task ID.</p><table class=\"wn-ctbl\">"
        + others.map((n, i) => '<tr><td><input type="checkbox" class="wn-cadd" data-i="' + i + '" /></td><td>' + esc(n.name) + ' <small><a href="' + esc(n.url) + '" target="_blank" rel="noopener">ClickUp ↗</a></small></td><td>' + esc(W.rowFor(n).week.label) + "</td><td>" + esc(W.title(n.status)) + "</td><td>" + esc(n.assignees.join(", ")) + '</td><td class="wn-cast" data-i="' + i + '"></td></tr>').join("") + "</table>" : "")
      + (diffs.length || others.length ? '<div class="wn-capply"><button type="button" class="primary wn-cgo">Apply</button> <span class="wn-cmsg" aria-live="polite"></span></div>' : '<p>✓ The tab and ClickUp agree.</p>')
      + '<p><button type="button" class="wn-cagain">↻ Compare again</button></p>';
    out.querySelector(".wn-cagain").onclick = () => runCompare(c, dest, test, out);
    out.querySelectorAll(".wn-cdir").forEach((s) => { s.onchange = () => { diffs[Number(s.dataset.i)].dir = s.value; }; });
    out.querySelectorAll("[data-all]").forEach((b) => { b.onclick = () => { out.querySelectorAll(".wn-cdir").forEach((s) => { const d = diffs[Number(s.dataset.i)]; d.dir = b.dataset.all === "cu" && !d.cu ? "" : b.dataset.all; s.value = d.dir; }); }; });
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
      const r = await send({ type: "WN_CELLS", sheet: dest, edits: Object.keys(byId).map((id) => { const row = toSheet.find((d) => d.row.id === id).row; return { id, set: byId[id], was: Object.fromEntries(Object.keys(byId[id]).map((h) => [h, row.get(window.PcmWnSync.hkey(h))])) }; }) });
      toSheet.forEach((d) => st(d, r && r.ok ? (r.missing || []).includes(d.row.id) ? "✗ row not found" : (r.changed || []).includes(d.row.id) ? "✗ someone changed it in the sheet meanwhile" : "✓ sheet" : "✗ " + ((r && r.error) || "no answer")));
    }
    const memo = {};
    for (const d of toCu) {
      msg.textContent = "Saving to ClickUp…";
      const r = await W.applyCu(send, d.task, d.cu, memo);
      st(d, r && r.ok ? "✓ ClickUp" : "✗ " + ((r && (r.error || r.reason)) || "no answer"));
    }
    let already = "";
    if (adds.length) {
      msg.textContent = "Adding " + adds.length + " task" + (adds.length === 1 ? "" : "s") + " to the sheet…";
      const r = await send({ type: "WN_PUSH_ROWS", sheet: dest, rows: adds.map((n) => { const x = W.rowFor(n); return { week: x.week, start: x.start, due: x.due, cells: x.cells }; }) });
      adds.forEach((n) => { const cell = out.querySelector('.wn-cast[data-i="' + others.indexOf(n) + '"]'); if (cell) cell.textContent = r && r.ok ? (r.skipped ? "✓ in the sheet" : "✓ added") : "✗ " + ((r && r.error) || "no answer"); });
      if (r && r.ok && r.url) { const a = document.createElement("a"); a.href = r.url; a.target = "_blank"; a.rel = "noopener"; a.textContent = "Open the added rows ↗"; msg.after(" ", a); }
      if (r && r.ok && r.skipped) already = r.skipped + (r.skipped === 1 ? " was" : " were") + " in the tab already. ";
    }
    msg.textContent = "Done. " + already + "↻ Compare again to check.";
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
      const have = new Set(Object.keys(r.tabs || {}).concat((await store.get("wnTeamSeen", [])).map(tkey))); // one taken off for the whole team stays off
      for (const c of (await store.get("wnClientList", {})).list || []) if (c && c.link && nameOk(c.name) && !have.has(tkey(c.name))) await send({ type: "WN_SHARED", put: true, name: c.name, link: c.link, staging: c.staging || "" });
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
      if (nameOk(name)) out.push({ name, link: urls[0], staging: urls[1] || "" });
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
    if (!nameOk(name)) { m.textContent = "That reads like a sentence. Type the client's name as its ClickUp list is named."; return; }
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
    $(".wn-addbox").open = false;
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
    const dept = deptNow();
    return jobFrom(name, sheet, await readSources(files, linkReads, dept), per, asg, sayp, first, dept, true);
  }
  async function jobFrom(name, sheet, src, per, asg, sayp, first, dept, noAi) {
    const { tasks, notes } = buildTasks(src.findings, { perWeek: per, first, dept });
    const flags = [...src.notes];
    tasks.forEach((t, i) => { const f = src.findings[i]; t.asg = asg; t.src = { ev: f.ev, why: f.why, fix: f.fix }; });
    if (!noAi) await describe(tasks.map((t, i) => ({ t, f: src.findings[i] })), false, sayp, flags);
    return { client: name, sheet, at: Date.now(), used: src.used, per, tasks, notes, flags, filled: null, dept };
  }
  // A new list against the tab and ClickUp, finished tasks too: the same job is left out (it can be put back), a similar one is named.
  async function markDupes(job, sayp) {
    try {
      await resolveTab(cnorm(job.client)); if (job.gid == null) throw new Error("pick its What's Next tab first");
      const h = await leftHave(withGid(job.sheet, job.gid), sayp), res = leftMatch(job.tasks.map((t) => ({ title: t.task, ...t.src })), h.have, job.client);
      job.tasks.forEach((t, i) => { const m = res[i]; if (m.st === "left") return; const x = m.like[0]; t.dup = { st: m.st, task: x.task.slice(0, 160), where: x.where, url: x.url }; if (m.st === "there") t.skip = true; });
      const n = (st) => res.filter((x) => x.st === st).length;
      job.dupSay = n("there") + " left out: already a task · " + n("like") + " similar to one, named under the task · " + n("left") + " new" + (h.cu ? "" : ". ClickUp wasn't compared (" + h.err + ")");
    } catch (e) { job.dupSay = "Not compared with the tasks that exist: " + ((e && e.message) || e) + ". Check for doubles yourself."; }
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
          jobs[cnorm(m.name)] = job; await markDupes(job, (x) => say(pre + x)); await describe(job.tasks.filter((t) => !t.skip).map((t) => ({ t, f: { id: t.id, ...srcOf(t) } })), false, (x) => say(pre + x), job.flags); await store.set("wnJobs", jobs); done.push(job);
          if (wantCsv) download(toCsv(job.tasks.filter((t) => !t.skip)), fileSafe(m.name) + "-Whats-Next-" + fileSafe((DEPT_NAME(job.dept || "Technical") || "All")) + ".csv");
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
      if (t.week.start !== last) body += '<tr class="wn-sp-sep"><td class="gn"></td><td colspan="11"></td></tr>';
      body += '<tr><td class="gn">new</td><td><b>' + (t.week.start !== last ? esc(t.week.label) : "") + "</b></td><td>" + esc(cut(t.task, 60)) + "</td><td>" + pill(catOf(t)) + "</td><td>" + pill(t.priority || "Normal") + "</td><td>" + whoPills(t.asg) + "</td><td>" + pill(t.status || "To Do") + "</td><td>" + esc(cut(cdOf(t), 90)) + "</td><td>" + esc(cut(t.desc, 120)) + "</td><td>" + esc(WORK_FILE) + "</td><td>" + "</td><td>" + esc(t.est || "") + "</td></tr>";
      last = t.week.start;
    }
    const where = j.write ? "the original tab" : stageNow() === "copy" ? "the copy's tab" : "the client's staging tab";
    return '<details class="wn-prev"><summary>👁 Sheet preview - how these rows will look in ' + where + "</summary>"
      + '<div class="wn-sp"><table class="gs">' + sheetHead("") + '<tbody>'
      + '<tr class="wn-sp-old"><td class="gn"></td><td colspan="11">… the weeks already in the tab stay as they are …</td></tr>' + (body || '<tr><td class="gn"></td><td colspan="11">No tasks to add.</td></tr>') + "</tbody></table></div>"
      + '<small class="hint">Shortened here. Each value goes into the column with the same name, in the original\'s own column order, with its formats. Left-out tasks are not shown.</small></details>';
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
      if (spare && !orig.length && !own.length) return '<tr class="wn-wkh wn-spare" data-wk="' + esc(wk.start) + '"><td class="gn"></td><td colspan="12"><span class="wn-wkhs">+ ' + esc(wk.label) + " - drop a task here to start a new week</span></td></tr>";
      const head = '<tr class="wn-wkh' + (!orig.length && !own.length ? " wn-empty" : "") + '" data-wk="' + esc(wk.start) + '"><td class="gn"></td><td colspan="12"><span class="wn-wkhs"><b>' + esc(wk.label) + "</b> <small>" + esc(wk.start) + " → " + esc(wk.due) + "</small> · "
        + (!orig.length && !own.length ? "empty - drag tasks here" : (orig.length ? orig.length + " already in the sheet + " : "") + live + " new" + (orig.length ? " = <b>" + (orig.length + live) + "</b>" : "")) + (orig.length ? ' <button type="button" class="wn-link wn-otog">' + (origOpen[k] ? "hide the sheet's tasks" : "show them") + "</button>" : "") + "</span></td></tr>";
      return head + (origOpen[k] ? orig : []).map((o) => oldRow(o, wk.start, true)).join("")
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
  function bulkValue(f, j) {
    if (f === "asg") return '<select class="wn-bval">' + optsAsg("") + "</select>";
    if (f === "priority") return '<select class="wn-bval">' + PRIORITIES.map((p) => "<option" + (p === "Normal" ? " selected" : "") + ">" + p + "</option>").join("") + "</select>";
    if (f === "category") return chipSel("category", "Technical", j, "wn-bval");
    if (f === "status") return chipSel("status", "To Do", j, "wn-bval");
    return '<input class="wn-bval" placeholder="e.g. 1h 30m" />';
  }
  function jobHtml(k, j) {
    const wk = [...new Set(j.tasks.slice().sort((a, b) => String(a.week.start).localeCompare(String(b.week.start))).map((t) => t.week.label))], s = sel[k] || new Set();
    const est = j.notes.filter((n) => /->|empty|not understood/.test(n)), other = j.notes.filter((n) => !est.includes(n)), notes = [["Estimates", est], ["Part code, part dashboard", other], ["Flags", j.flags]].filter(([, l]) => l.length);
    const filled = j.filled ? doneCard({ rows: [], ...j.filled }) : "";
    const tabOpts = j.tabs ? '<option value="">(pick the tab)</option>' + j.tabs.map((t) => '<option value="' + esc(t.gid) + '"' + (String(t.gid) === String(j.gid) ? " selected" : "") + ">" + esc(t.name) + (t.task ? "" : " (no Task column)") + "</option>").join("") : '<option value="">' + (SHEET_RE.test(j.sheet || "") ? "loading the tabs…" : "paste the sheet link") + "</option>";
    const rowHtml = (t, i) => '<tr data-i="' + i + '" data-wk="' + esc(t.week.start) + '" class="' + (t.skip ? "wn-skip" : "") + '"><td class="gn"><span class="wn-drag" title="Drag to another week or place">⠿</span><input type="checkbox" class="wn-sel"' + (s.has(i) ? " checked" : "") + " /></td>"
        + '<td class="wn-wk"><button type="button" class="wn-wkbtn" title="Move to another week">' + esc(t.week.label) + "<small>" + esc(t.week.start) + " → " + esc(t.week.due) + "</small></button>" + (t.skip ? '<small class="wn-out">left out</small>' : "") + "</td>"
        + '<td class="' + (t.task ? "" : "wn-miss") + '"><textarea class="wn-e" data-f="task" rows="2">' + esc(t.task) + "</textarea>" + (t.dup ? '<small class="wn-dup">' + (t.dup.st === "there" ? "✓ already a task: " : "looks like: ") + (t.dup.url ? '<a href="' + esc(t.dup.url) + '" target="_blank" rel="noopener">' + esc(t.dup.task) + " ↗</a>" : esc(t.dup.task)) + " (" + esc(t.dup.where) + ")</small>" : "") + "</td>"
        + "<td>" + chipSel("category", catOf(t), j, "wn-e") + "</td>"
        + "<td>" + chipSel("priority", t.priority || "Normal", j, "wn-e") + "</td>"
        + '<td class="' + (t.asg ? "" : "wn-soft") + '">' + asgCell(t.asg) + "</td>"
        + "<td>" + chipSel("status", t.status || "To Do", j, "wn-e") + "</td>"
        + '<td class="wn-long' + (t.client || t.noCd ? "" : " wn-miss") + (t.noCd ? " wn-cdoff" : "") + '"><label class="wn-tt wn-cdl" title="Untick to leave this task\'s Client Description cell empty in the sheet (the text stays here)"><input type="checkbox" class="wn-cdon"' + (t.noCd ? "" : " checked") + " /> Add</label>" + '<textarea class="wn-e" data-f="client" rows="3" placeholder="empty - write it or leave it">' + esc(t.client) + "</textarea></td>"
        + '<td class="wn-long">' + (t.id ? '<small class="wn-tid">' + esc(t.id) + "</small>" : "") + '<textarea class="wn-e wn-desc" data-f="desc" rows="3">' + esc(t.desc) + "</textarea></td>"
        + '<td class="wn-vwf">' + esc(WORK_FILE).replace(/\n/g, "<br>") + "</td>"
        + "<td></td>"
        + '<td class="' + (t.est ? "" : "wn-miss") + '"><input class="wn-e wn-est" data-f="est" value="' + esc(t.est) + '" placeholder="e.g. 1h 30m" /></td>'
        + '<td class="wn-ract"><button type="button" class="wn-rdup" title="Duplicate this task">⧉</button><button type="button" class="wn-rdel" title="Delete this task">🗑</button></td></tr>';
    const out = j.tasks.filter((t) => t.skip).length, gaps = hasGaps(j.tasks);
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
      + '<details class="wn-bulk"' + (s.size || (undo[k] || []).length ? " open" : "") + '><summary>✎ Change many at once</summary><div class="wn-brow"><span class="wn-bwho">' + (s.size ? "<b>" + s.size + " ticked</b> <button type=\"button\" class=\"wn-link wn-bclear\">clear</button>" : "Tick rows to change some, or change <b>all " + j.tasks.length + "</b>") + "</span>"
      + '<span class="wn-bgrp"><select class="wn-bf" title="What to change"><option value="asg">Assignee</option><option value="category">Category</option><option value="priority">Priority</option><option value="status">Status</option><option value="est">Estimate</option></select><span class="wn-bv">' + bulkValue("asg") + '</span><button type="button" class="wn-bset">Set</button></span>'
      + '<span class="wn-bgrp"><button type="button" class="wn-bweek" title="Pick any day of the week on the calendar">📅 Move to week</button><button type="button" class="wn-bdup">Duplicate</button><button type="button" class="wn-bskip" title="Left-out tasks stay here but are not filled or put in the CSV">Leave out / back</button><button type="button" class="wn-bdel wn-danger">Delete</button></span>'
      + ((undo[k] || []).length ? '<button type="button" class="wn-bundo" title="Ctrl+Z">↶ Undo ' + esc(undo[k][undo[k].length - 1].what) + (undo[k].length > 1 ? " (" + undo[k].length + ")" : "") + "</button>" : "") + "</div>"
      + '<div class="wn-brow wn-brow2"><button type="button" class="wn-bai" title="Chrome\'s built-in AI writes the Client Description again from the finding">✨ Rewrite Client Description</button>'
      + '<details class="wn-fr"><summary>Find &amp; replace</summary><span class="wn-bgrp"><input class="wn-bfind" placeholder="find" /> → <input class="wn-brepl" placeholder="replace with" /><select class="wn-bin"><option value="task,client,desc">in all text</option><option value="task">in Task</option><option value="client">in Client Description</option><option value="desc">in Task Description</option></select><button type="button" class="wn-breplgo">Replace</button></span></details></div></details>'
      + (j.dupSay ? '<p class="wn-dupsay" role="status">' + esc(j.dupSay) + "</p>" : "") + '<div class="wn-origline">' + origLine(j) + (gaps ? ' <button type="button" class="wn-gaps" title="Move the later weeks up so the weeks follow each other">Close week gaps</button>' : "") + "</div>"
      + '<div class="wn-tw"><table class="wn-tbl wn-rt gs">' + sheetHead('<input type="checkbox" class="wn-selall" title="Tick all"' + (s.size && s.size === j.tasks.length ? " checked" : "") + " />", {
        "Client Description": '<label class="wn-ttall" title="Tick or untick Client Description on every task (untick = the column stays empty in the sheet; the text stays here)"><input type="checkbox" class="wn-cdall"' + (j.tasks.length && j.tasks.every((t) => !t.noCd) ? " checked" : "") + " /> Client Description</label>",
      }, true) + "<tbody>"
      + weekRows(j, k, rowHtml)
      + "</tbody></table></div>"
      + '<button type="button" class="wn-add">+ Add a task</button>'
      + sheetPreview(j)
      + '<div class="wn-jf"><label class="wn-forcel" title="Fill even when some tasks have no Client Description, estimate or assignee"><input type="checkbox" class="wn-force"' + (force ? " checked" : "") + ' /> Don\'t ask about empty fields</label><span class="wn-jmsg">' + filled + '</span>' + (j.filled && j.filled.fillId ? '<button type="button" class="wn-junfill" title="Deletes the rows this Fill wrote into the sheet (rows already sent to ClickUp stay)">' + UNFILL_LABEL + "</button>" : "") + '<button type="button" class="primary wn-jfill">' + fillLabel(j) + "</button></div></div></div>";
  }
  // ❓ How it works: five steps; Show me opens that part of the page and points at it.
  const HOW = [
    { t: "See what is planned", p: "<b>📅 Is it planned?</b> looks in the What's Next tab of every client you work on and shows whether next week and next month have a task with your name. Clients with nothing come first, and you get a reminder early enough to ask for the plan.", go: '.wn-sec[data-sec="plan"]' },
    { t: "Save each client's What's Next tab", p: "In <b>📁 Clients</b>, click <b>+ Add clients</b>, pick the client and paste its original What's Next tab link (open that tab first so the link ends in <code>#gid=…</code>). Saved once by anyone, the whole team gets it.", go: '.wn-sec[data-sec="tabs"]' },
    { t: "Create tasks from an audit", p: "In <b>📥 Create tasks</b>, pick <b>The client's own files</b> and the client, or <b>A file I have</b>: drop the audit files (HTML or XLSX, one client or many) or paste Drive links, pick whose tasks you want, set tasks a week and the first week, then click <b>Create tasks</b>. Nothing is written yet.", go: '.wn-sec[data-sec="create"]' },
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
        if (sec) showSec(sec.dataset.sec); else if (el && el.matches(".wn-review")) showSec("create");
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
    const box = root.querySelector(".wn-review"), keys = Object.keys(jobs).filter((k) => !/~left$/.test(k) || jobs[k].full || jobs[k].filled).sort((a, b) => (newOnTop && newOnTop.includes(b)) - (newOnTop && newOnTop.includes(a)) || jobs[b].at - jobs[a].at);
    if (!keys.length) { box.innerHTML = ""; return; }
    // Reviews not filled yet (and the ones just made) come first; filled ones wait closed under Earlier reviews.
    const cur = keys.filter((k) => !jobs[k].filled || (newOnTop && newOnTop.includes(k))), old = keys.filter((k) => !cur.includes(k));
    keys.forEach((k) => { if (!(k in jobOpen) || (newOnTop && newOnTop.includes(k))) jobOpen[k] = false; });
    if (cur.length && !cur.some((k) => jobOpen[k])) jobOpen[cur[0]] = true;
    if (newOnTop && newOnTop.length) keys.forEach((k) => { jobOpen[k] = k === newOnTop[0]; });
    const unfilled = keys.filter((k) => !jobs[k].filled);
    box.innerHTML = (cur.length ? '<div class="wn-rh"><div><h2>Review before filling</h2><p class="hint">Check the tasks and change any cell (yellow = empty), then press Fill to write them into the sheet.</p></div>'
      + (unfilled.length > 1 ? '<button type="button" class="primary wn-fillall" title="Fills every client not filled yet">Fill all ' + unfilled.length + " tabs</button>" : "") + "</div>" : "")
      + cur.map((k) => jobHtml(k, jobs[k])).join("")
      + (old.length ? '<details class="wn-earlier"><summary>Earlier reviews <span class="wn-n">' + old.length + "</span> <small>already filled</small></summary>" + old.map((k) => jobHtml(k, jobs[k])).join("") + "</details>" : "");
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
        t[f] = inp.type === "checkbox" ? inp.checked : inp.value; if (inp.dataset.v != null) inp.dataset.v = inp.value.toLowerCase();
        if (f !== "desc") (inp.closest(".wn-subf") || inp.closest("td")).classList.toggle(f === "asg" ? "wn-soft" : "wn-miss", !String(t[f]).trim());
        el.dataset.ok = ""; saveJobs();
      });
    });
    asgWire(el, "tr", (i, v) => { j().tasks[i].asg = v; el.dataset.ok = ""; done(""); });
    el.querySelectorAll(".wn-sel").forEach((c) => { c.onchange = () => { const i = Number(c.closest("tr").dataset.i); if (c.checked) s.add(i); else s.delete(i); redraw(k); }; });
    q(".wn-selall").onchange = () => { if (q(".wn-selall").checked) j().tasks.forEach((_, i) => s.add(i)); else s.clear(); redraw(k); };
    // Every bulk change can be undone once (the list before it is kept).
    const snap = (what) => { const u = undo[k] = undo[k] || []; u.push({ what, tasks: JSON.parse(JSON.stringify(j().tasks)) }); if (u.length > 30) u.shift(); lastUndo = k; };
    const n = () => picked().length, all = () => !s.size;
    const byWeek = () => sortByWeek(j().tasks);
    const cal = (anchor, cb, from) => { if (window.PcmCalendar && typeof window.PcmCalendar.pick === "function") window.PcmCalendar.pick(anchor, { value: from ? new Date(from + "T12:00:00").getTime() : Date.now(), what: "week (its Monday to Friday is used)", onPick: (ms) => { if (ms) cb(new Date(ms)); }, onClose: () => {} }); };
    q(".wn-bf").onchange = () => { q(".wn-bv").innerHTML = bulkValue(q(".wn-bf").value, j()); };
    q(".wn-bset").onclick = () => {
      const f = q(".wn-bf").value, raw = q(".wn-bval").value, v = raw.trim(), label = q(".wn-bf").selectedOptions[0].text;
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
    btn.disabled = true;
    const w = await writeJob(job, msg);
    btn.disabled = false; el.dataset.ok = "";
    if (w.err) { msg(w.err); btn.textContent = fillLabel(job); return; }
    redraw(el.dataset.k); // the card is drawn again; the full result goes into the new one
    const k3 = el.dataset.k; el = root.querySelector('.wn-job[data-k="' + CSS.escape(k3) + '"]') || el; btn = el.querySelector(".wn-jfill") || btn;
    msg(w.html + (alerts.length ? '<br><span class="wn-warn">Original tab changed: ' + esc(alerts.join(" ")) + "</span>" : ""), true);
    btn.textContent = "Fill again";
  }
  // Writes a checked list into the sheet: { err } or { html } = what was done, in words.
  async function writeJob(job, msg) {
    const rows = job.tasks.filter((t) => !t.skip).map(fillRow), sheet = job.gid != null ? withGid(job.sheet, job.gid) : job.sheet;
    msg("Writing " + rows.length + (rows.length === 1 ? " task" : " tasks") + " into " + ((job.tabs || []).find((t) => String(t.gid) === String(job.gid)) || { name: "the tab" }).name + "…");
    const cfg = await store.get("wnCfg", {}), ck = cnorm(job.client), prefs = await store.get("wnPrefs", {});
    const out = job.write ? "write" : stageNow();
    const own = out === "tabs" ? stagingOf(job) : "";
    let tabName = job.client;
    if (own && gidOf(own) != null) {
      const st = await tabsOf(own, true), t = (st.tabs || []).find((x) => String(x.gid) === String(gidOf(own)));
      if (!t) return { err: "Not filled: the tab in this client's staging link wasn't found (" + (st.err || "deleted or renamed?") + "). Fix the link or empty it." };
      tabName = t.name;
    }
    const fillId = "f" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    const r = await send({ type: "WN_FILL", sheet, rows, out, staging: own || prefs.staging || "", mine: out === "tabs" && !own, copy: (cfg[ck] && cfg[ck].copy) || "", client: tabName, fillId });
    if (!r || !r.ok) return { err: "Not filled: " + ((r && r.error) || "no answer") };
    if (out === "tabs" && r.url) { const c3 = await store.get("wnCfg", {}); c3[ck] = { ...(c3[ck] || {}), stagingTab: String(r.url).replace(/&range=.*$/, "") }; await store.set("wnCfg", c3); wcfg = c3; }
    if (r.staging && !own && r.staging !== prefs.staging) { await store.set("wnPrefs", { ...(await store.get("wnPrefs", {})), staging: r.staging }); $(".wn-staging").value = r.staging; }
    if (r.copy) { const c2 = await store.get("wnCfg", {}); c2[ck] = { ...(c2[ck] || {}), copy: r.copy }; await store.set("wnCfg", c2); wcfg = c2; }
    if (out === "tabs" && !own) loadStaging(); // the hub remembered the workbook and this client's tab
    job.filled = { at: Date.now(), added: r.added, skipped: r.skipped, url: r.url || "", where: r.where, rows: r.rows || [], there: r.there || [], name: rows.length === 1 ? rows[0].cells.task : "", fillId: r.marked ? fillId : "", book: r.book || "", gid: r.gid, marked: r.marked || 0, tab: r.tab || "", unmatched: r.unmatched || [], note: r.note || "" }; await store.set("wnJobs", jobs); rememberSheet(job.client, job.sheet);
    return { r, html: doneCard(job.filled) };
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
      build(); built = true; wnUnsentPaint();
      const p = await store.get("wnPrefs", {});
      if (p.per) $(".wn-per").value = p.per;
      if (p.first) first = new Date(Math.max(first, monday(new Date(p.first + "T12:00:00"))));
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
        people = Object.fromEntries(((r && r.members) || []).map((m) => [String(m.id), String(m.name || m.username || m.email || "")]));
        names = [...new Set(((r && r.members) || []).map((m) => String(m.name || m.username || m.email || "")).filter(Boolean))].sort((a, b) => a.localeCompare(b));
        $(".wn-asg").innerHTML = optsAsg(p.asg || "");
        renderReview();
      });
      await loadClients();
      renderReview();
    } else { await loadClients(); if (secNow === "plan") loadPlan(false); }
    if (secNow === "diff") paintDiff();
    paintMany();
    syncShared(false);
  }
  // Export report ▾ › What's Next…: close the client panel, open this page for that client.
  function open(site) {
    if (site) { const dom = domainOf(site.url), c = clients.find((x) => x.dom && x.dom === dom); pending = (c && c.name) || site.name || dom; setWay("file"); }
    document.querySelector(".sd-back")?.remove();
    if (site) { localStorage.setItem("wnTab", "create"); if (built) showSec("create"); }
    if (location.hash !== "#whatsnext") location.hash = "whatsnext"; else render();
  }
  window.PcmWhatsNext = { open, render, paintDiff, ...api };
})();
