// Clients › Reports: the team's monthly report sheet (one tab per month + Weekly Reporting)
// as interactive tables, and each report Doc readable inside the extension.
// The sheet is read with this Chrome's own Google sign-in (background REPORTS_FETCH), as its
// HTML view: that keeps the report links (smart chips), merged "Handled By" cells and ticks.
// The sheet link and the client notes (internal / paused / a note) are kept on the team hub for
// everyone (storage reportsHub); settings.reportSheetUrl = a link pasted here before it was shared.
// Ticks and text changed here are written by the team hub, which logs who changed what (History).
// storage reportsCache = the last read. Reports open in the shared viewer (viewer.js).
(() => {
  "use strict";
  const W = typeof window !== "undefined" ? window : globalThis;

  // ---- parsing (pure: dev-tools/t_reports.js) ----
  const ENT = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", mdash: "—", ndash: "–", hellip: "…", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“" };
  const decode = (s) => String(s || "").replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) =>
    e[0] === "#" ? String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : ENT[e.toLowerCase()] != null ? ENT[e.toLowerCase()] : m);
  // Google wraps links as https://www.google.com/url?q=<real link>&...
  function unwrap(href) {
    const h = decode(href);
    const m = /^https?:\/\/www\.google\.com\/url\?(?:[^#]*&)?q=([^&#]+)/.exec(h);
    try { return m ? decodeURIComponent(m[1]) : h; } catch (e) { return h; }
  }
  // The sheet's tabs from its HTML view: [{ name, gid }].
  function parseTabs(html) {
    const out = [], re = /items\.push\(\{name: "((?:[^"\\]|\\.)*)", pageUrl: "[^"]*", gid: "(\d+)"/g;
    let m;
    while ((m = re.exec(String(html || "")))) out.push({ name: JSON.parse('"' + m[1] + '"'), gid: m[2] });
    return out;
  }
  const cellOf = (td) => {
    const hrefM = /<a\b[^>]*href="([^"]*)"/i.exec(td);
    const use = /<use\b[^>]*href="#([a-z-]+)"/i.exec(td);
    const chk = use && use[1] === "checked-checkbox-id" ? true : use && use[1] === "unchecked-checkbox-id" ? false : null;
    const t = decode(td.replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, "")).replace(/[ \t]+/g, " ").replace(/ *\n */g, "\n").trim();
    return { t, href: hrefM ? unwrap(hrefM[1]) : "", chk };
  };
  // One tab's HTML (htmlview/sheet) -> rows of cells { t, href, chk, carried }.
  // Merged cells (rowspan / colspan) are copied into every row/column they cover, marked carried.
  function parseSheet(html) {
    const rows = [], pend = []; // pend[col] = { cell, left }
    const trs = String(html || "").match(/<tr\b[^>]*>[\s\S]*?<\/tr>/gi) || [];
    for (const tr of trs) {
      const tds = (tr.match(/<td\b[^>]*>[\s\S]*?<\/td>/gi) || []).filter((td) => !/class="[^"]*freezebar/i.test(td.slice(0, 200)));
      if (!tds.length) continue;
      const row = [];
      let col = 0;
      const ri = rows.length;
      const fillPend = () => { while (pend[col] && pend[col].left > 0) { row[col] = { ...pend[col].cell, carried: true }; pend[col].left--; col++; } };
      for (const td of tds) {
        fillPend();
        const open = td.slice(0, td.indexOf(">") + 1);
        const rs = Number((/rowspan="(\d+)"/i.exec(open) || [])[1]) || 1, cs = Number((/colspan="(\d+)"/i.exec(open) || [])[1]) || 1;
        const c = { ...cellOf(td), r: ri, c: col };
        for (let k = 0; k < cs; k++) {
          row[col + k] = k ? { ...c, carried: true } : c;
          if (rs > 1) pend[col + k] = { cell: c, left: rs - 1 };
        }
        col += cs;
      }
      fillPend();
      for (let i = 0; i < row.length; i++) if (!row[i]) row[i] = { t: "", href: "", chk: null, r: ri, c: i };
      rows.push(row);
    }
    return rows;
  }
  const empty = (c) => !c || (!c.t && !c.href && c.chk == null);
  // Rows -> { headers, rows } with a second header row folded in ("What's next Status · 16 October"),
  // empty rows and empty columns dropped, a header for unnamed columns, and each column's kind.
  function model(raw) {
    const rows = raw.filter((r) => r.some((c) => !empty(c) && !c.carried) || r.some((c) => c.chk != null || c.href));
    if (!rows.length) return { headers: [], kinds: [], rows: [] };
    let head = rows.shift().map((c) => c.t.replace(/\s+/g, " ").trim());
    const r1 = rows[0];
    if (r1 && !r1[0].t && !(r1[1] || {}).t && r1.some((c) => c.t) && !r1.some((c) => c.chk != null || c.href)) {
      rows.shift();
      head = head.concat(Array(Math.max(0, r1.length - head.length)).fill("")).map((h, i) => [h, (r1[i] || {}).t].filter(Boolean).join(" · "));
    }
    const width = Math.max(head.length, ...rows.map((r) => r.length));
    const keep = [];
    for (let i = 0; i < width; i++) if (head[i] || rows.some((r) => !empty(r[i]))) keep.push(i);
    const headers = keep.map((i) => head[i] || "Notes");
    const out = rows.map((r) => keep.map((i) => r[i] || { t: "", href: "", chk: null }));
    const kinds = keep.map((_, j) => {
      const vals = out.map((r) => r[j]).filter((c) => !empty(c));
      if (vals.length && vals.every((c) => c.chk != null)) return "check";
      if (vals.some((c) => c.href)) return "link";
      if (out.some((r) => r[j].carried) && j <= 1) return "group";
      const words = new Set(vals.map((c) => c.t.toLowerCase()));
      if (vals.length && /status/i.test(headers[j]) && vals.every((c) => c.t.length <= 24)) return "status";
      if (vals.length >= 3 && words.size <= Math.min(6, Math.ceil(vals.length / 2)) && vals.every((c) => c.t.length <= 24) && !/client|name|person|handled|by\b/i.test(headers[j])) return "status"; // repeated values only
      return "text";
    });
    return { headers, kinds, rows: out };
  }
  const colOf = (m, re) => m.headers.findIndex((h) => re.test(h));
  // Counts for the summary chips. Report rows = rows with a client name.
  const noReport = (r) => r.some((c) => /no report needed|not needed|no task required/i.test(c.t));
  // skip(row): a client that needs no report (internal, paused) - left out of the to-do counts.
  function summary(m, skip) {
    const ci = colOf(m, /client/i), li = m.kinds.indexOf("link"), ri = colOf(m, /review/i), fi = colOf(m, /forward/i);
    const rows = m.rows.filter((r) => (ci >= 0 ? r[ci].t : r.some((c) => c.t)));
    const noNeed = (r) => noReport(r) || !!(skip && skip(r));
    const s = { total: rows.length, linked: li >= 0 ? rows.filter((r) => r[li].href).length : 0, missing: li >= 0 ? rows.filter((r) => !r[li].href && !noNeed(r)).length : 0, noNeed: rows.filter(noNeed).length };
    if (ri >= 0 && m.kinds[ri] === "check") { s.reviewed = rows.filter((r) => r[ri].chk).length; s.notReviewed = rows.filter((r) => r[ri].chk === false && !noNeed(r)).length; }
    if (fi >= 0 && m.kinds[fi] === "check") { s.forwarded = rows.filter((r) => r[fi].chk).length; s.notForwarded = rows.filter((r) => r[fi].chk === false && !noNeed(r)).length; }
    // Weekly: the last status column (the latest week).
    const si = m.kinds.lastIndexOf("status");
    if (si >= 0) { s.statusCol = si; s.status = {}; for (const r of rows) { const v = r[si].t || "(blank)"; s.status[v] = (s.status[v] || 0) + 1; } }
    return s;
  }
  // "16 October" (latest week's header) -> its time, the year that makes it most recent but not in the future.
  function weekDate(header, now) {
    const m = /(\d{1,2})\s+([A-Za-z]{3,9})(?:\s+(\d{4}))?\s*$/.exec(String(header || ""));
    if (!m) return 0;
    const mi = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"].indexOf(m[2].slice(0, 3).toLowerCase());
    if (mi < 0) return 0;
    const at = (y) => new Date(y, mi, Number(m[1])).getTime();
    if (m[3]) return at(Number(m[3]));
    let y = new Date(now).getFullYear() + 1; while (at(y) > now + 31 * 86400000) y--; // at most a month ahead: this week's column is named by its Friday
    return at(y);
  }
  // A report link -> what can be shown inside the extension: { kind: "doc", id, tab } or null.
  function docOf(url) {
    const m = /^https:\/\/docs\.google\.com\/(?:a\/[^/]+\/)?document\/(?:u\/\d+\/)?d\/([A-Za-z0-9_-]{20,80})/.exec(String(url || ""));
    if (!m) return null;
    const tab = (/[?&#]tab=(t\.[A-Za-z0-9_-]{1,40})/.exec(url) || [])[1] || "";
    return { kind: "doc", id: m[1], tab };
  }
  function sheetOf(url) {
    const m = /^https:\/\/docs\.google\.com\/(?:a\/[^/]+\/)?spreadsheets\/(?:u\/(\d+)\/)?d\/([A-Za-z0-9_-]{20,80})/.exec(String(url || "").trim());
    if (!m) return null;
    const au = m[1] || (/[?&]authuser=(\d{1,2})/.exec(url) || [])[1] || "";
    return { id: m[2], au };
  }
  // The exported Doc as a page that is safe to show: no scripts, links open in a new tab.
  function docPage(html) {
    let h = String(html || "").replace(/<script\b[\s\S]*?<\/script>/gi, "").replace(/\son[a-z]+="[^"]*"/gi, "");
    const extra = '<base target="_blank"><meta name="referrer" content="no-referrer"><style>html{background:#e9eaee}body{background:#fff;margin:18px auto!important;box-shadow:0 2px 14px rgba(0,0,0,.12);border-radius:4px}img{max-width:100%;height:auto}</style>';
    return /<head[^>]*>/i.test(h) ? h.replace(/<head[^>]*>/i, (x) => x + extra) : extra + h;
  }
  W.PcmReportsParse = { parseTabs, parseSheet, model, summary, weekDate, docOf, sheetOf, unwrap, docPage };
  if (typeof document === "undefined" || !document.getElementById("clReportView")) return;

  // ---- the tab ----
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const send = (msg, ms) => new Promise((ok) => {
    const t = setTimeout(() => ok({ ok: false, error: "Google took too long to answer." }), ms || 60000);
    try { chrome.runtime.sendMessage(msg, (r) => { clearTimeout(t); void chrome.runtime.lastError; ok(r || { ok: false, error: "No answer from the extension." }); }); } catch (e) { clearTimeout(t); ok({ ok: false, error: String(e.message || e) }); }
  });
  const TTL = 15 * 60000;
  const ckey = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  let box = null, cache = null, sheetUrl = "", localUrl = "", busy = null, err = "", info = "", editing = false;
  let hub = null; // { sheet, by, at, notes } from the team hub (shared with everyone), storage reportsHub
  let tabGid = (() => { try { return localStorage.getItem("pcmRepTab") || ""; } catch (e) { return ""; } })();
  let q = "", chip = "", sortCol = -1, sortDir = 1, histOpen = false, hist = null, noteFor = "", notesOpen = false, notesMsg = "", notesBusy = false, notesDraft = "";
  const saving = new Set(); // "gid|r|c" cells being written

  const css = document.createElement("style");
  css.textContent = `
  #clReportView { font-size: 13px; }
  #clReportView .rp-head { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; margin: 0 0 4px; }
  #clReportView h2 { margin: 0; font-size: 18px; }
  #clReportView .sp { flex: 1; }
  #clReportView .rp-sub { color: var(--muted); margin: 0 0 14px; line-height: 1.5; }
  #clReportView .rp-btn { font: inherit; font-size: 12px; padding: 5px 11px; border: 1px solid var(--border); border-radius: 7px; background: var(--card); color: var(--text); cursor: pointer; text-decoration: none; display: inline-flex; align-items: center; gap: 4px; }
  #clReportView .rp-btn:hover { border-color: var(--st-brand, var(--indigo)); }
  #clReportView .rp-btn.pri { background: var(--st-brand, var(--indigo)); border-color: var(--st-brand, var(--indigo)); color: var(--st-on-brand, #fff); font-weight: 600; }
  #clReportView .rp-btn.on { border-color: var(--st-brand, var(--indigo)); box-shadow: inset 0 0 0 1px var(--st-brand, var(--indigo)); }
  #clReportView .rp-tabs { display: flex; flex-wrap: wrap; gap: 6px; margin: 0 0 12px; }
  #clReportView .rp-tabs button { font: inherit; padding: 6px 14px; border: 1px solid var(--border); border-radius: 999px; background: var(--card); color: var(--text); cursor: pointer; }
  #clReportView .rp-tabs button.on { background: var(--st-brand, var(--indigo)); border-color: var(--st-brand, var(--indigo)); color: var(--st-on-brand, #fff); font-weight: 600; }
  #clReportView .rp-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin: 0 0 10px; }
  #clReportView .rp-chip { font: inherit; font-size: 12px; padding: 4px 10px; border: 1px solid var(--border); border-radius: 999px; background: transparent; color: var(--text); cursor: pointer; }
  #clReportView .rp-chip b { font-weight: 700; }
  #clReportView .rp-chip.on { border-color: var(--st-brand, var(--indigo)); box-shadow: inset 0 0 0 1px var(--st-brand, var(--indigo)); }
  #clReportView .rp-chip.warn b { color: var(--amber, #d97706); }
  #clReportView .rp-chip.good b { color: var(--green, #16a34a); }
  #clReportView .rp-search { margin-left: auto; min-width: 220px; padding: 6px 10px; border: 1px solid var(--border); border-radius: 8px; background: var(--card); color: var(--text); font: inherit; }
  #clReportView .rp-note { padding: 8px 12px; border-radius: 8px; margin: 0 0 10px; background: rgba(217,119,6,.1); color: var(--text); border: 1px solid rgba(217,119,6,.35); }
  #clReportView .rp-info { padding: 8px 12px; border-radius: 8px; margin: 0 0 10px; background: rgba(99,102,241,.08); border: 1px solid rgba(99,102,241,.3); display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
  #clReportView .rp-wrap { overflow-x: auto; border: 1px solid var(--border); border-radius: 10px; background: var(--card); }
  #clReportView table { width: 100%; border-collapse: collapse; }
  #clReportView th { position: sticky; top: 0; z-index: 1; text-align: left; font-size: 11.5px; font-weight: 700; color: var(--muted); background: var(--card); padding: 8px 10px; border-bottom: 1px solid var(--border); white-space: nowrap; cursor: pointer; user-select: none; }
  #clReportView th:hover { color: var(--text); }
  #clReportView td { padding: 7px 10px; border-bottom: 1px solid var(--border); vertical-align: top; line-height: 1.4; white-space: pre-line; }
  #clReportView tr:last-child td { border-bottom: 0; }
  #clReportView tbody tr:hover td { background: rgba(127,127,127,.06); }
  #clReportView tr.grp td { border-top: 2px solid var(--border); }
  #clReportView tr.skip td:not(.grp) { opacity: .6; }
  #clReportView td.grp { font-weight: 600; }
  #clReportView td.grp.rep { color: transparent; }
  #clReportView td.ck { text-align: center; white-space: nowrap; }
  #clReportView .ok, #clReportView .no { display: inline-flex; width: 20px; height: 20px; border-radius: 50%; align-items: center; justify-content: center; font-size: 12px; font-weight: 700; }
  #clReportView .ok { background: rgba(22,163,74,.14); color: var(--green, #16a34a); }
  #clReportView .no { border: 1.5px solid var(--border); color: var(--muted); }
  #clReportView button.tick { border: 0; background: transparent; padding: 2px; cursor: pointer; border-radius: 50%; }
  #clReportView button.tick:hover .no { border-color: var(--green, #16a34a); }
  #clReportView button.tick:hover .ok { box-shadow: 0 0 0 2px rgba(22,163,74,.3); }
  #clReportView .sv { font-size: 11px; color: var(--muted); font-style: italic; }
  #clReportView td.ed { cursor: text; }
  #clReportView td.ed:hover { box-shadow: inset 0 0 0 1px var(--border); }
  #clReportView td.ed:empty::after, #clReportView td.ed .ph { content: ""; color: var(--muted); }
  #clReportView td input.cell { width: 100%; min-width: 120px; box-sizing: border-box; font: inherit; padding: 3px 6px; border: 1px solid var(--st-brand, var(--indigo)); border-radius: 6px; background: var(--card); color: var(--text); }
  #clReportView .st { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 11.5px; font-weight: 600; background: rgba(127,127,127,.12); }
  #clReportView .st.g { background: rgba(22,163,74,.14); color: var(--green, #16a34a); }
  #clReportView .st.a { background: rgba(217,119,6,.14); color: var(--amber, #d97706); }
  #clReportView .cl { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 6px; }
  #clReportView .tag { font-size: 10.5px; font-weight: 700; padding: 1px 7px; border-radius: 999px; border: 1px solid var(--border); color: var(--muted); background: transparent; cursor: pointer; font-family: inherit; white-space: nowrap; }
  #clReportView .tag.internal { color: #6366f1; border-color: rgba(99,102,241,.45); }
  #clReportView .tag.paused { color: var(--amber, #d97706); border-color: rgba(217,119,6,.45); }
  #clReportView .tag.add { opacity: 0; font-weight: 600; }
  #clReportView tr:hover .tag.add, #clReportView .tag.add:focus { opacity: 1; }
  #clReportView .ntxt { flex-basis: 100%; font-size: 11.5px; color: var(--muted); }
  #clReportView .nfrm { flex-basis: 100%; display: flex; flex-wrap: wrap; gap: 6px; margin-top: 4px; }
  #clReportView .nfrm select, #clReportView .nfrm input { font: inherit; font-size: 12px; padding: 3px 6px; border: 1px solid var(--border); border-radius: 6px; background: var(--card); color: var(--text); }
  #clReportView .nfrm input { flex: 1; min-width: 140px; }
  #clReportView .lk { display: flex; align-items: flex-start; gap: 6px; }
  #clReportView .lk .nm { flex: 1; min-width: 140px; }
  #clReportView .lk button, #clReportView .lk a { font: inherit; font-size: 11.5px; padding: 2px 8px; border: 1px solid var(--border); border-radius: 6px; background: var(--card); color: var(--text); cursor: pointer; text-decoration: none; white-space: nowrap; }
  #clReportView .lk button.v { border-color: var(--st-brand, var(--indigo)); font-weight: 600; }
  #clReportView .miss { color: var(--muted); font-style: italic; }
  #clReportView .rp-set { max-width: 640px; padding: 18px; border: 1px solid var(--border); border-radius: 12px; background: var(--card); }
  #clReportView .rp-set input { width: 100%; box-sizing: border-box; margin: 8px 0; padding: 8px 10px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg, transparent); color: var(--text); font: inherit; }
  #clReportView .rp-err { color: var(--red, #dc2626); margin: 6px 0 10px; }
  #clReportView .rp-notes { border: 1px solid var(--border); border-radius: 10px; background: var(--card); margin: 0 0 12px; padding: 10px 12px; display: grid; gap: 8px; }
  #clReportView .rp-notes h3 { margin: 0; font-size: 13px; } #clReportView .rp-notes table { border-collapse: collapse; width: 100%; font-size: 12.5px; }
  #clReportView .rp-notes td { padding: 5px 6px; border-top: 1px solid var(--border); vertical-align: top; } #clReportView .rp-notes td:first-child { font-weight: 600; white-space: nowrap; }
  #clReportView .rp-notes textarea { width: 100%; box-sizing: border-box; font: inherit; font-size: 12.5px; padding: 7px 9px; border: 1px solid var(--border); border-radius: 8px; background: var(--card); color: var(--text); resize: vertical; }
  #clReportView .rp-hist { border: 1px solid var(--border); border-radius: 10px; background: var(--card); margin: 0 0 12px; max-height: 340px; overflow: auto; }
  #clReportView .rp-hist h3 { margin: 0; padding: 10px 12px; font-size: 13px; border-bottom: 1px solid var(--border); position: sticky; top: 0; background: var(--card); }
  #clReportView .rp-hrow { display: flex; gap: 10px; align-items: baseline; padding: 7px 12px; border-bottom: 1px solid var(--border); font-size: 12px; }
  #clReportView .rp-hrow:last-child { border-bottom: 0; }
  #clReportView .rp-hrow .w { color: var(--muted); white-space: nowrap; min-width: 92px; }
  #clReportView .rp-hrow .d { flex: 1; min-width: 0; }
  #clReportView .rp-hrow del { color: var(--red, #dc2626); }
  #clReportView .rp-hrow ins { color: var(--green, #16a34a); text-decoration: none; }
  `;
  document.head.appendChild(css);

  async function loadLocal() {
    const g = await chrome.storage.local.get(["settings", "reportsCache", "reportsHub"]).catch(() => ({}));
    localUrl = String((g.settings && g.settings.reportSheetUrl) || "");
    hub = g.reportsHub || null;
    pickUrl();
    const s = sheetOf(sheetUrl);
    cache = g.reportsCache && s && g.reportsCache.id === s.id ? g.reportsCache : null;
  }
  // The team's sheet (on the hub) wins; a link this person pasted is the fallback until it's shared.
  function pickUrl() {
    const next = (hub && hub.sheet) || localUrl;
    if (next !== sheetUrl) { sheetUrl = next; const s = sheetOf(next); if (!(cache && s && cache.id === s.id)) cache = null; }
  }
  async function loadHub() {
    const r = await send({ type: "REPORTS_HUB", op: "get" }, 60000);
    if (!r || !r.ok) { if (r && r.error && !/not-set-up|isn't set up/i.test(r.error)) info = "Team hub: " + r.error; return; }
    hub = { sheet: r.sheet || "", by: r.by || "", at: r.at || 0, notes: r.notes || {} };
    await chrome.storage.local.set({ reportsHub: hub }).catch(() => {});
    const before = sheetUrl; pickUrl();
    if (sheetUrl !== before) refresh(true);
    paint();
  }
  // Read the tab list, then every tab (they're small), and keep it.
  async function refresh(force) {
    if (busy) return busy;
    const s = sheetOf(sheetUrl);
    if (!s) return null;
    if (!force && cache && Date.now() - cache.at < TTL) return null;
    busy = (async () => {
      err = "";
      paint();
      const t = await send({ type: "REPORTS_FETCH", what: "tabs", id: s.id, au: s.au });
      if (!t.ok) { err = t.error; return; }
      const tabs = parseTabs(t.text);
      if (!tabs.length) { err = "Couldn't find the sheet's tabs."; return; }
      const data = {};
      for (const tb of tabs) {
        const r = await send({ type: "REPORTS_FETCH", what: "sheet", id: s.id, gid: tb.gid, au: s.au });
        if (r.ok) data[tb.gid] = model(parseSheet(r.text));
        else if (cache && cache.data && cache.data[tb.gid]) data[tb.gid] = cache.data[tb.gid];
      }
      cache = { id: s.id, at: Date.now(), tabs, data };
      await chrome.storage.local.set({ reportsCache: cache }).catch(() => {});
    })().finally(() => {
      busy = null;
      const now = sheetOf(sheetUrl);
      if (now && now.id !== s.id) { cache = null; refresh(true); } // the link changed while reading: read the new one
      paint();
    });
    return busy;
  }
  function pickTab() {
    const tabs = (cache && cache.tabs) || [];
    if (tabs.some((t) => t.gid === tabGid)) return tabGid;
    const months = tabs.filter((t) => !/weekly/i.test(t.name));
    return (months[months.length - 1] || tabs[0] || {}).gid || "";
  }
  const when = (t) => { const m = Math.round((Date.now() - t) / 60000); return m < 1 ? "just now" : m < 60 ? m + " min ago" : m < 1440 ? Math.round(m / 60) + " h ago" : new Date(t).toLocaleDateString(undefined, { month: "short", day: "numeric" }) + " " + new Date(t).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }); };
  const stTone = (v) => /^(done|completed?|yes|forwarded|sent)$/i.test(v) ? "g" : /progress|pending|waiting|due|late|no$/i.test(v) ? "a" : "";

  // Client notes (shared on the hub) + the Admin's Paused clients: internal / paused clients need no report.
  // Exact name first, else a note whose name starts the client's or the other way round ("Penn Air" / "PennAir HVAC").
  const noteOf = (name) => {
    const k = ckey(name), all = (hub && hub.notes) || {};
    if (k.length < 2) return null;
    if (all[k]) return all[k];
    const hit = Object.keys(all).filter((x) => Math.min(x.length, k.length) >= 5 && (k.startsWith(x) || x.startsWith(k))).sort((a, b) => b.length - a.length)[0];
    return hit ? all[hit] : null;
  };
  const pausedOf = (name) => { const k = ckey(name); if (k.length < 3) return null; try { return ((W.PcmPaused && W.PcmPaused.list) || []).find((p) => p.key && (p.key === k || k.startsWith(p.key) || p.key.startsWith(k))) || null; } catch (e) { return null; } };
  const skipOf = (m) => { const ci = colOf(m, /client/i); return ci < 0 ? null : (r) => { const n = noteOf(r[ci].t); return !!((n && n.kind !== "note") || pausedOf(r[ci].t)); }; };

  function setupHtml() {
    return '<div class="rp-set"><b>Client reports sheet</b><div class="rp-sub" style="margin:6px 0 0">Paste the link of the Google Sheet that tracks the monthly reports (a tab per month and Weekly Reporting). An admin\'s link is shared with the whole team through the team hub; each person reads the sheet with the Google account signed in to their Chrome.</div>' +
      '<input type="url" id="rpUrl" placeholder="https://docs.google.com/spreadsheets/d/..." value="' + esc(sheetUrl) + '">' +
      (err ? '<div class="rp-err">' + esc(err) + "</div>" : "") +
      '<button type="button" class="rp-btn pri" id="rpSave">Save and read it</button>' + (sheetUrl ? ' <button type="button" class="rp-btn" id="rpCancel">Cancel</button>' : "") + "</div>";
  }
  function rowsShown(m, s, skip) {
    const ci = colOf(m, /client/i), li = m.kinds.indexOf("link"), ri = colOf(m, /review/i), fi = colOf(m, /forward/i);
    let rows = m.rows.map((r, i) => ({ r, i })).filter(({ r }) => (ci >= 0 ? r[ci].t : r.some((c) => c.t)));
    const noNeed = (r) => noReport(r) || !!(skip && skip(r));
    if (chip === "missing" && li >= 0) rows = rows.filter(({ r }) => !r[li].href && !noNeed(r));
    if (chip === "linked" && li >= 0) rows = rows.filter(({ r }) => r[li].href);
    if (chip === "notReviewed" && ri >= 0) rows = rows.filter(({ r }) => r[ri].chk === false && !noNeed(r));
    if (chip === "notForwarded" && fi >= 0) rows = rows.filter(({ r }) => r[fi].chk === false && !noNeed(r));
    if (chip === "noNeed") rows = rows.filter(({ r }) => noNeed(r));
    if (chip.startsWith("st:") && s.statusCol != null) rows = rows.filter(({ r }) => (r[s.statusCol].t || "(blank)") === chip.slice(3));
    if (q) { const k = q.toLowerCase(); rows = rows.filter(({ r }) => r.some((c) => c.t.toLowerCase().includes(k)) || ((n) => n && (n.text + " " + n.kind).toLowerCase().includes(k))(ci >= 0 && noteOf(r[ci].t))); }
    if (sortCol >= 0) {
      const key = (r) => { const c = r[sortCol]; return c.chk != null ? (c.chk ? 1 : 0) : c.t.toLowerCase(); };
      rows = rows.slice().sort((a, b) => { const x = key(a.r), y = key(b.r); return (x < y ? -1 : x > y ? 1 : a.i - b.i) * sortDir; });
    }
    return rows;
  }
  const KIND = { internal: "Internal", paused: "Paused", note: "Note" };
  function clientCell(c, i, j) {
    const n = noteOf(c.t), p = !n && pausedOf(c.t);
    let h = '<div class="cl"><span>' + esc(c.t) + "</span>";
    if (n) h += '<button type="button" class="tag ' + esc(n.kind) + '" data-note="' + i + "." + j + '" title="' + esc((n.text ? n.text + "\n" : "") + "Added by " + (n.by || "someone") + (n.at ? " · " + when(n.at) : "") + " · click to change") + '">' + esc(n.kind === "note" ? "Note" : KIND[n.kind]) + "</button>";
    else if (p) h += '<span class="tag paused" title="On the Paused clients list' + (p.note ? ": " + esc(p.note) : "") + '">Paused</span>';
    if (!n && c.t) h += '<button type="button" class="tag add" data-note="' + i + "." + j + '" title="Add a note for the team (internal site, paused, why there\'s no report...)">+ note</button>';
    if (n && n.text) h += '<span class="ntxt">' + esc(n.text) + "</span>";
    if (noteFor === ckey(c.t)) h += '<div class="nfrm"><select id="rpNk">' + Object.entries(KIND).map(([k, v]) => '<option value="' + k + '"' + ((n ? n.kind : "note") === k ? " selected" : "") + ">" + (k === "internal" ? "Internal (no reports)" : k === "paused" ? "Paused (no reports)" : "Note") + "</option>").join("") + '</select><input id="rpNt" maxlength="300" placeholder="e.g. Resumed in December" value="' + esc(n ? n.text : "") + '"><button type="button" class="rp-btn pri" id="rpNs">Save</button>' + (n ? '<button type="button" class="rp-btn" id="rpNr">Remove</button>' : "") + '<button type="button" class="rp-btn" id="rpNc">Cancel</button></div>';
    return h + "</div>";
  }
  function tableHtml(m, rows, gid, skip) {
    const gi = m.kinds.indexOf("group"), ci = colOf(m, /client/i);
    let last = null;
    const body = rows.map(({ r, i }) => {
      const newGrp = gi >= 0 && sortCol < 0 && !q && (last === null || r[gi].t !== last);
      if (gi >= 0) last = r[gi].t;
      return '<tr class="' + (newGrp && i ? "grp" : "") + (skip && skip(r) ? " skip" : "") + '">' + r.map((c, j) => {
        const k = m.kinds[j], id = gid + "|" + c.r + "|" + c.c, sv = saving.has(id) ? '<span class="sv">Saving…</span>' : "";
        if (k === "check") return '<td class="ck">' + (sv || (c.chk != null && !c.carried ? '<button type="button" class="tick" data-tick="' + i + "." + j + '" title="' + (c.chk ? "Ticked - click to untick" : "Not yet - click to tick") + ' (written to the sheet, with your name in History)">' : "") + (c.chk ? '<span class="ok">✓</span>' : c.chk === false ? '<span class="no"></span>' : "") + (c.chk != null && !c.carried ? "</button>" : "")) + "</td>";
        if (k === "group") return '<td class="grp' + (newGrp ? "" : " rep") + '">' + esc(c.t) + "</td>";
        if (j === ci) return "<td>" + clientCell(c, i, j) + "</td>";
        const edit = !c.carried && !c.href && c.chk == null && (k === "status" || k === "text") ? ' class="ed" data-edit="' + i + "." + j + '" title="Click to edit (written to the sheet, with your name in History)"' : "";
        if (sv) return "<td>" + sv + "</td>";
        if (k === "status") return "<td" + edit + ">" + (c.t ? '<span class="st ' + stTone(c.t) + '">' + esc(c.t) + "</span>" : "") + "</td>";
        if (k === "link") {
          if (!c.href) return '<td><span class="' + (c.t ? "" : "miss") + '">' + esc(c.t || (skip && skip(r) ? "No report needed" : "No report link")) + "</span></td>";
          const d = W.PcmViewer && W.PcmViewer.fileOf(c.href);
          return '<td><div class="lk"><span class="nm">' + esc(c.t || "Report") + "</span>" + (d ? '<button type="button" class="v" data-view="' + i + "." + j + '" title="Read it here">View</button>' : "") +
            '<a href="' + esc(c.href) + '" data-noview target="_blank" rel="noopener" title="Open in a new tab">↗</a></div></td>';
        }
        return "<td" + edit + ">" + esc(c.t) + "</td>";
      }).join("") + "</tr>";
    }).join("");
    const head = m.headers.map((h, j) => '<th data-sort="' + j + '" title="Sort">' + esc(h) + (sortCol === j ? (sortDir > 0 ? " ▲" : " ▼") : "") + "</th>").join("");
    return '<div class="rp-wrap"><table><thead><tr>' + head + "</tr></thead><tbody>" + (body || '<tr><td colspan="' + m.headers.length + '" class="miss">Nothing matches.</td></tr>') + "</tbody></table></div>";
  }
  // Client notes: all of them (a note whose client has no row in the sheet shows nowhere else), and paste many at once.
  const KINDS = { internal: "Internal", paused: "Paused", note: "Note" };
  const kindOf = (t) => (/^\s*internal\s*$/i.test(t) ? "internal" : /^\s*paused?\s*$/i.test(t) ? "paused" : /^\s*note\s*$/i.test(t) ? "note" : "");
  // "Client | Internal | text" (or tab-separated); without a kind word the rest of the line is the note
  function parseNotes(txt) {
    return String(txt || "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((l) => {
      const parts = l.split(/\s*(?:\||\t)\s*/);
      const name = (parts.shift() || "").trim();
      let kind = kindOf(parts[0] || "");
      if (kind) parts.shift(); else kind = "note";
      return { name, kind, text: parts.join(" | ").trim() };
    }).filter((n) => n.name && ckey(n.name).length >= 2);
  }
  function notesHtml() {
    if (!notesOpen) return "";
    const all = Object.entries((hub && hub.notes) || {}).sort((a, b) => String(a[1].name || a[0]).localeCompare(String(b[1].name || b[0])));
    return '<div class="rp-notes"><h3>Client notes · shared with the team</h3>' +
      (all.length ? "<table>" + all.map(([k, n]) => "<tr><td>" + esc(n.name || k) + '</td><td><span class="tag ' + esc(n.kind) + '">' + esc(KINDS[n.kind] || n.kind) + "</span></td><td>" + esc(n.text || "") + '<div class="rp-sub" style="margin:0">' + esc((n.by || "someone") + (n.at ? " · " + when(n.at) : "")) + '</div></td><td><button type="button" class="rp-btn" data-nrm="' + esc(k) + '" title="Remove this note"' + (notesBusy ? " disabled" : "") + ">✕</button></td></tr>").join("") + "</table>" : '<div class="rp-sub" style="margin:0">No notes yet.</div>') +
      '<label class="rp-sub" style="margin:0" for="rpNbulk">Paste notes, one client per line: <b>Client | Internal, Paused or Note | the note</b>. A client that already has a note gets the new one.</label>' +
      '<textarea id="rpNbulk" rows="5" placeholder="Our main site | Internal | Our own site, no lead or monthly reports\nSome Plumbing | Paused | No SEO work until end of year">' + esc(notesDraft) + '</textarea>' +
      '<div><button type="button" class="rp-btn pri" id="rpNsave"' + (notesBusy ? " disabled" : "") + ">Save all</button> " + (notesMsg ? '<span class="rp-sub" style="margin:0">' + esc(notesMsg) + "</span>" : "") + "</div></div>";
  }
  async function saveNotes(list) {
    notesBusy = true; let done = 0; const bad = [];
    for (const note of list) {
      notesMsg = "Saving " + (done + bad.length + 1) + " of " + list.length + "…"; paint();
      const r = await send({ type: "REPORTS_HUB", op: "put", note }, 60000);
      if (r && r.ok) { done++; hub = { ...(hub || {}), notes: r.notes || {} }; } else bad.push(note.name + " (" + ((r && r.error) || "no answer") + ")");
    }
    notesBusy = false;
    if (!bad.length && !list.every((n) => n.remove)) notesDraft = ""; // a removal (✕) keeps what is being typed
    await chrome.storage.local.set({ reportsHub: hub }).catch(() => {});
    notesMsg = done + (list.every((n) => n.remove) ? " removed" : " saved") + (bad.length ? ", couldn't save: " + bad.join(", ") : "") + ".";
    if (histOpen) hist = null, loadHist();
    paint();
  }
  function wireNotes() {
    const b = box.querySelector("#rpNotes"); if (b) b.onclick = () => { notesOpen = !notesOpen; notesMsg = ""; paint(); };
    const ta = box.querySelector("#rpNbulk"); if (ta) ta.oninput = () => { notesDraft = ta.value; }; // a redraw (hub load, ✕) keeps the pasted text
    const sv = box.querySelector("#rpNsave");
    if (sv) sv.onclick = () => {
      notesDraft = box.querySelector("#rpNbulk").value;
      const list = parseNotes(notesDraft);
      if (!list.length) { notesMsg = "Nothing to save: write one client per line."; return paint(); }
      saveNotes(list);
    };
    box.querySelectorAll("[data-nrm]").forEach((x) => { x.onclick = () => { const n = ((hub && hub.notes) || {})[x.dataset.nrm]; if (n) saveNotes([{ name: n.name || x.dataset.nrm, kind: n.kind, text: "", remove: true }]); }; });
  }
  function histHtml() {
    if (!histOpen) return "";
    if (!hist) return '<div class="rp-hist"><h3>History</h3><div class="rp-hrow">Loading…</div></div>';
    if (hist.error) return '<div class="rp-hist"><h3>History</h3><div class="rp-hrow rp-err">' + esc(hist.error) + "</div></div>";
    const rowsH = hist.log.map((e, k) => {
      const what = e.what === "sheet" ? "changed the report sheet link" : e.what === "note" ? "note on <b>" + esc(e.client) + "</b>" : (e.what === "undo" ? "undid · " : "") + "<b>" + esc(e.client || "row " + (Number(e.row) + 1)) + "</b> · " + esc(e.column) + " · " + esc(e.tab);
      const ch = e.what === "sheet" ? "" : " &nbsp;" + (e.before !== "" ? "<del>" + esc(e.before) + "</del> → " : "") + (e.after !== "" ? "<ins>" + esc(e.after) + "</ins>" : "<del>(cleared)</del>");
      const undo = (e.what === "edit" || e.what === "undo") && e.gid !== "" ? '<button type="button" class="rp-btn" data-undo="' + k + '" title="Put back what it said before">Undo</button>' : "";
      return '<div class="rp-hrow"><span class="w">' + esc(when(Number(e.at))) + '</span><span class="d"><b>' + esc(e.byName || "someone") + "</b> " + what + ch + "</span>" + undo + "</div>";
    }).join("");
    return '<div class="rp-hist"><h3>History · changes made from the extension</h3>' + (rowsH || '<div class="rp-hrow">No changes yet.</div>') + "</div>";
  }
  function paint() {
    if (!box || box.hidden) return;
    if (box.querySelector("input.cell")) return; // a cell is being typed in: drawn when it closes
    const at0 = document.activeElement, focusId = at0 && box.contains(at0) && /^rp(Q|Nt)$/.test(at0.id) ? at0.id : "", pos0 = focusId ? at0.selectionStart : 0;
    const nt = box.querySelector("#rpNt"), typed = nt && nt._for === noteFor ? { text: nt.value, kind: box.querySelector("#rpNk").value } : null;
    draw();
    const nt2 = box.querySelector("#rpNt");
    if (nt2) { nt2._for = noteFor; if (typed) { nt2.value = typed.text; box.querySelector("#rpNk").value = typed.kind; } }
    const back = focusId && box.querySelector("#" + focusId);
    if (back) { back.focus(); try { back.setSelectionRange(pos0, pos0); } catch (e) {} }
  }
  function draw() {
    const s = sheetOf(sheetUrl);
    if (!s || editing) { box.innerHTML = '<div class="rp-head"><h2>Client reports</h2></div><p class="rp-sub">The monthly client reports and weekly reporting, with each report readable right here.</p>' + setupHtml(); wireSetup(); return; }
    const shared = !!(hub && hub.sheet && hub.sheet === sheetUrl);
    const head = '<div class="rp-head"><h2>Client reports</h2><span class="sp"></span>' +
      '<span class="rp-sub" style="margin:0">' + (busy ? "Reading the sheet…" : cache ? "Updated " + esc(when(cache.at)) : "") + "</span>" +
      '<button type="button" class="rp-btn" id="rpRefresh" title="Read the report sheet from Google again"' + (busy ? " disabled" : "") + '>↻ Refresh</button>' + '<button type="button" class="rp-btn' + (notesOpen ? " on" : "") + '" id="rpNotes" title="Every client note on the team hub, and paste many at once">Client notes (' + Object.keys((hub && hub.notes) || {}).length + ")</button>" + '<button type="button" class="rp-btn' + (histOpen ? " on" : "") + '" id="rpHist" title="Every change made from the extension: who, when, before and after">History</button>' +
      '<a class="rp-btn" href="' + esc(sheetUrl) + '" data-noview target="_blank" rel="noopener">Open the sheet ↗</a><button type="button" class="rp-btn" id="rpEdit">Change sheet</button></div>' +
      '<p class="rp-sub">Each month\'s reports and the weekly reporting from the team sheet. Click a tick or a status to change it in the sheet (your name goes in History). View opens a report here; ↗ opens it in Google Docs.</p>' +
      (!shared ? '<div class="rp-info">Only you see this sheet so far. <button type="button" class="rp-btn pri" id="rpShare">Share it with the team</button><span class="rp-sub" style="margin:0">(needs an admin)</span></div>' : "") +
      (info ? '<div class="rp-err">' + esc(info) + "</div>" : "") +
      (err ? '<div class="rp-err">' + esc(err) + "</div>" : "") + notesHtml() + histHtml();
    if (!cache) { box.innerHTML = head + '<div class="ins-empty">' + (busy ? "Reading the sheet…" : "Nothing read yet.") + "</div>"; wireHead(); return; }
    const gid = pickTab(), tab = cache.tabs.find((t) => t.gid === gid), m = cache.data[gid];
    const tabsHtml = '<div class="rp-tabs" role="tablist">' + cache.tabs.map((t) => '<button type="button" role="tab" data-tab="' + esc(t.gid) + '" class="' + (t.gid === gid ? "on" : "") + '" aria-selected="' + (t.gid === gid) + '">' + esc(t.name) + "</button>").join("") + "</div>";
    if (!m || !m.headers.length) { box.innerHTML = head + tabsHtml + '<div class="ins-empty">This tab is empty or couldn\'t be read.</div>'; wireHead(); wireTabs(); return; }
    const skip = skipOf(m), s2 = summary(m, skip), nSkip = skip ? m.rows.filter((r) => r[colOf(m, /client/i)].t && skip(r)).length : 0;
    const chipB = (id, label, n, tone) => '<button type="button" class="rp-chip ' + (tone || "") + (chip === id ? " on" : "") + '" data-chip="' + esc(id) + '"><b>' + n + "</b> " + esc(label) + "</button>";
    let chips = chipB("", "rows", s2.total);
    if (s2.linked) chips += chipB("linked", "with a report", s2.linked, "good");
    if (s2.missing) chips += chipB("missing", "no report link", s2.missing, "warn");
    if (s2.notReviewed != null) chips += chipB("notReviewed", "not reviewed", s2.notReviewed, s2.notReviewed ? "warn" : "good");
    if (s2.notForwarded != null) chips += chipB("notForwarded", "not forwarded", s2.notForwarded, s2.notForwarded ? "warn" : "good");
    if (nSkip) chips += chipB("noNeed", "internal / paused", nSkip);
    if (s2.status) for (const [k, n] of Object.entries(s2.status)) chips += chipB("st:" + k, k, n, stTone(k) === "g" ? "good" : stTone(k) === "a" ? "warn" : "");
    let note = "";
    if (tab && /weekly/i.test(tab.name) && s2.statusCol != null) {
      const t = weekDate(m.headers[s2.statusCol], Date.now()), days = t ? Math.floor((Date.now() - t) / 86400000) : 0;
      if (days > 9) note = '<div class="rp-note">The latest week filled in is <b>' + esc(m.headers[s2.statusCol].split(" · ").pop()) + "</b>, " + Math.floor(days / 7) + " weeks ago. Weekly reporting hasn't been updated since.</div>";
    }
    const rows = rowsShown(m, s2, skip);
    box.innerHTML = head + tabsHtml + note + '<div class="rp-bar">' + chips + '<input type="search" class="rp-search" id="rpQ" placeholder="Search client, person or note…" value="' + esc(q) + '"></div>' + tableHtml(m, rows, gid, skip);
    wireHead(); wireTabs();
    box.querySelectorAll("[data-chip]").forEach((b) => { b.onclick = () => { chip = chip === b.dataset.chip ? "" : b.dataset.chip; paint(); }; });
    const qi = box.querySelector("#rpQ");
    qi.oninput = () => { q = qi.value.trim(); const pos = qi.selectionStart; paint(); const n = box.querySelector("#rpQ"); n.focus(); try { n.setSelectionRange(pos, pos); } catch (e) {} };
    box.querySelectorAll("[data-sort]").forEach((th) => { th.onclick = () => { const j = Number(th.dataset.sort); if (sortCol === j) { if (sortDir > 0) sortDir = -1; else sortCol = -1; } else { sortCol = j; sortDir = 1; } paint(); }; });
    const at = (el, attr) => { const [i, j] = el.dataset[attr].split(".").map(Number); return { i, j, row: m.rows[i], c: m.rows[i][j] }; };
    const list = rows.map(({ r }) => { const li = r.findIndex((c, j) => m.kinds[j] === "link" && W.PcmViewer && W.PcmViewer.fileOf(c.href)); return li >= 0 ? r[li] : null; }).filter(Boolean);
    box.querySelectorAll("[data-view]").forEach((b) => { b.onclick = () => { const { c } = at(b, "view"); if (W.PcmViewer) W.PcmViewer.open(list, list.indexOf(c)); }; });
    box.querySelectorAll("[data-tick]").forEach((b) => { b.onclick = () => { const { row, c, j } = at(b, "tick"); write(m, gid, row, j, { chk: c.chk }, { chk: !c.chk }); }; });
    box.querySelectorAll("[data-edit]").forEach((td) => { td.onclick = () => startEdit(td, m, gid, at(td, "edit")); });
    box.querySelectorAll("[data-note]").forEach((b) => { b.onclick = () => { const { c } = at(b, "note"); noteFor = noteFor === ckey(c.t) ? "" : ckey(c.t); paint(); const t = box.querySelector("#rpNt"); if (t) t.focus(); }; });
    wireNote(m);
  }
  function wireNote(m) {
    const ns = box.querySelector("#rpNs"); if (!ns) return;
    const ci = colOf(m, /client/i), row = m.rows.find((r) => ckey(r[ci].t) === noteFor), name = row ? row[ci].t : "";
    const save = async (remove) => {
      const kind = box.querySelector("#rpNk").value, text = box.querySelector("#rpNt").value.trim();
      ns.disabled = true; ns.textContent = "Saving…";
      const r = await send({ type: "REPORTS_HUB", op: "put", note: { name, kind, text, remove: !!remove } }, 60000);
      if (!r || !r.ok) { info = "Couldn't save the note: " + ((r && r.error) || "no answer"); noteFor = ""; return paint(); }
      hub = { ...(hub || {}), notes: r.notes || {} }; info = ""; noteFor = "";
      await chrome.storage.local.set({ reportsHub: hub }).catch(() => {});
      if (histOpen) hist = null, loadHist();
      paint();
    };
    ns.onclick = () => save(false);
    const rm = box.querySelector("#rpNr"); if (rm) rm.onclick = () => save(true);
    box.querySelector("#rpNc").onclick = () => { noteFor = ""; paint(); };
    box.querySelector("#rpNt").onkeydown = (e) => { if (e.key === "Enter") save(false); else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); noteFor = ""; paint(); } };
  }
  function startEdit(td, m, gid, { row, c, j }) {
    if (td.querySelector("input")) return;
    td.innerHTML = '<input class="cell" maxlength="5000">';
    const inp = td.firstChild; inp.value = c.t; inp.focus(); inp.select();
    let done = false;
    const finish = (save) => { if (done) return; done = true; inp.className = ""; if (save && inp.value.trim() !== c.t) write(m, gid, row, j, { t: c.t }, { t: inp.value.trim() }); else paint(); };
    inp.onkeydown = (e) => { if (e.key === "Enter") finish(true); else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); finish(false); } };
    inp.onblur = () => finish(true);
  }
  // Write one cell through the team hub (it checks the cell still says what we saw, then logs it).
  async function write(m, gid, row, j, before, after, undo) {
    const c = row[j], ci = colOf(m, /client/i), cc = ci >= 0 ? row[ci] : null, id = gid + "|" + c.r + "|" + c.c;
    if (saving.has(id)) return;
    saving.add(id); info = ""; paint();
    const r = await send({ type: "REPORTS_HUB", op: "edit", gid, row: c.r, col: c.c, head: m.headers[j], ccol: cc ? cc.c : -1, chead: ci >= 0 ? m.headers[ci] : "", client: cc ? cc.t : "", before, after, undo: !!undo }, 90000);
    saving.delete(id);
    if (r && r.ok) { Object.assign(c, after.chk != null ? { chk: after.chk } : { t: after.t }); }
    else {
      info = (r && r.error) || "Couldn't save - no answer from the team hub.";
      if (r && r.now) Object.assign(c, r.now);
    }
    await chrome.storage.local.set({ reportsCache: cache }).catch(() => {});
    if (histOpen) { hist = null; loadHist(); }
    paint();
  }
  async function loadHist() {
    const r = await send({ type: "REPORTS_HUB", op: "get", log: 80 }, 60000);
    hist = r && r.ok ? { log: r.log || [] } : { error: (r && r.error) || "No answer from the team hub." };
    if (r && r.ok) { hub = { sheet: r.sheet || "", by: r.by || "", at: r.at || 0, notes: r.notes || {} }; chrome.storage.local.set({ reportsHub: hub }).catch(() => {}); }
    paint();
    box.querySelectorAll("[data-undo]").forEach((b) => { b.onclick = () => undoOne(hist.log[Number(b.dataset.undo)], b); });
  }
  async function undoOne(e, b) {
    const m = cache && cache.data[String(e.gid)];
    if (!m) { info = "Open that tab once, then Undo."; return paint(); }
    const j = m.headers.indexOf(String(e.column)), ci = colOf(m, /client/i);
    const row = m.rows.find((r) => r[j] && r[j].c === Number(e.col) && (ci < 0 || r[ci].t === e.client)) || m.rows.find((r) => r[j] && (ci < 0 || r[ci].t === e.client));
    if (j < 0 || !row) { info = "Couldn't find that cell any more - refresh, then try again."; return paint(); }
    const tk = (v) => ({ chk: v === "ticked" });
    const isChk = m.kinds[j] === "check";
    b.disabled = true; b.textContent = "Undoing…";
    await write(m, String(e.gid), row, j, isChk ? tk(e.after) : { t: String(e.after) }, isChk ? tk(e.before) : { t: String(e.before) }, true);
  }
  function wireHead() {
    const e = box.querySelector("#rpEdit"); if (e) e.onclick = () => { editing = true; err = ""; paint(); };
    const rf = box.querySelector("#rpRefresh"); if (rf) rf.onclick = () => { loadHub(); refresh(true); };
    const h = box.querySelector("#rpHist"); if (h) h.onclick = () => { histOpen = !histOpen; if (histOpen) { hist = null; loadHist(); } paint(); };
    const sh = box.querySelector("#rpShare"); if (sh) sh.onclick = () => share(sheetUrl, sh);
    wireNotes();
    if (histOpen && hist && hist.log) box.querySelectorAll("[data-undo]").forEach((b) => { b.onclick = () => undoOne(hist.log[Number(b.dataset.undo)], b); });
  }
  async function share(url, btn) {
    if (btn) { btn.disabled = true; btn.textContent = "Sharing…"; }
    const r = await send({ type: "REPORTS_HUB", op: "put", sheet: url }, 60000);
    if (r && r.ok) { hub = { ...(hub || {}), sheet: r.sheet, by: r.by, at: r.at, notes: r.notes || (hub && hub.notes) || {} }; info = ""; await chrome.storage.local.set({ reportsHub: hub }).catch(() => {}); }
    else info = "Saved for you only - " + ((r && r.error) || "the team hub didn't answer") + ".";
    pickUrl(); paint();
  }
  function wireTabs() {
    box.querySelectorAll("[data-tab]").forEach((b) => { b.onclick = () => { tabGid = b.dataset.tab; try { localStorage.setItem("pcmRepTab", tabGid); } catch (e) {} chip = ""; sortCol = -1; noteFor = ""; paint(); }; });
  }
  function wireSetup() {
    const inp = box.querySelector("#rpUrl"), save = box.querySelector("#rpSave"), cancel = box.querySelector("#rpCancel");
    if (cancel) cancel.onclick = () => { editing = false; err = ""; paint(); };
    const go = async () => {
      const v = inp.value.trim();
      if (!sheetOf(v)) { err = "That isn't a Google Sheets link (it starts with https://docs.google.com/spreadsheets/d/…)."; paint(); return; }
      localUrl = v; editing = false; cache = null; tabGid = "";
      await new Promise((ok) => { try { chrome.runtime.sendMessage({ type: "SET_SETTINGS", patch: { reportSheetUrl: v } }, () => { void chrome.runtime.lastError; ok(); }); } catch (e) { ok(); } });
      sheetUrl = v;
      await share(v);
      refresh(true);
    };
    save.onclick = go;
    inp.onkeydown = (e) => { if (e.key === "Enter") go(); };
  }

  W.PcmReports = {
    async render(el) {
      box = el;
      if (!cache && !sheetUrl) await loadLocal();
      paint();
      refresh(false);
      loadHub();
    },
    refresh: () => { loadHub(); return refresh(true); },
  };
  // Clients › Reports may be showing before this file loaded: draw it now.
  loadLocal().then(() => { const el = document.getElementById("clReportView"); if (el && el.offsetParent) W.PcmReports.render(el); });
  chrome.storage.onChanged.addListener((ch, area) => {
    if (area !== "local" || !ch.settings) return;
    const v = String((ch.settings.newValue && ch.settings.newValue.reportSheetUrl) || "");
    if (v !== localUrl) { localUrl = v; const b4 = sheetUrl; pickUrl(); if (sheetUrl !== b4 && box && !box.hidden) { paint(); refresh(true); } }
  });
})();
