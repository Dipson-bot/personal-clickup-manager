// Team docs: the KPI targets, strategies, guidelines... a teammate sends in Slack
// for a client ("Acme KPI: <Google Doc link>"). Which client and which kind of
// document a message holds, and which one is the newest of each kind - the one
// everybody works from. The background reads Slack and the documents; the task
// panel and Copy for AI show them. Loaded as a plain script (pages) and as a
// side-effect import (background); it only sets globalThis.PcmTeamDocs.
(function (g) {
  "use strict";
  const KINDS = [
    { k: "kpi", label: "KPI targets", word: "KPI", re: /\bkpis?\b|\btargets?\b/i },
    { k: "wins", label: "SEO wins", word: "wins", re: /\bwins?\b/i }, // "Acme SEO wins (Dec)": what the work achieved
    { k: "strategy", label: "Strategy", word: "strategy", re: /\bstrateg(?:y|ies)\b/i },
    { k: "roadmap", label: "Roadmap", word: "roadmap", re: /\broadmaps?\b/i },
    { k: "guide", label: "Guidelines", word: "guidelines", re: /\bguidelines?\b|\bsops?\b|\bplaybooks?\b/i },
    { k: "brief", label: "Brief", word: "brief", re: /\bbriefs?\b/i },
  ];
  const kindOf = (s) => KINDS.find((x) => x.re.test(String(s || ""))) || null;
  const key = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
  // Words that say nothing about WHICH client ("Acme Plumbing SEO" -> "acme").
  const GENERIC = new Set("seo plumbing plumbers hvac heating cooling services service company group home homes inc llc ltd the and solutions pros care health clinic dental law firm marketing website web".split(" "));
  function clientKeys(name) {
    const words = String(name || "").toLowerCase().replace(/[^a-z0-9\s]+/g, " ").split(/\s+/).filter(Boolean);
    const word = words.find((w) => w.length >= 3 && !GENERIC.has(w)) || "";
    return { full: key(name), word };
  }
  // The client a piece of text names: the whole name, else its first telling word
  // ("Acme KPI" -> "Acme Plumbing"). The longest match wins; "" when none.
  function matchClient(text, clients, all) {
    const t = key(String(text || "").replace(/https?:\/\/\S+/g, " "));
    if (!t) return "";
    // A single word must stand on its own ("Air" isn't in "repair"); a trade word may be stuck to it ("AcmePlumbing").
    const low = String(text || "").replace(/https?:\/\/\S+/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
    const whole = (w) => new RegExp("(?:^|[^a-z0-9])" + w + "(?:" + [...GENERIC].join("|") + ")*(?![a-z0-9])").test(low);
    let best = "", bestLen = 0;
    for (const c of clients || []) {
      const ks = clientKeys(c);
      const hit = ks.full.length >= 3 && (ks.full === ks.word ? whole(ks.word) : t.includes(ks.full)) ? ks.full.length + 100 : ks.word && whole(ks.word) ? ks.word.length : 0;
      if (hit && all) all.push(c);
      if (hit > bestLen) { best = c; bestLen = hit; }
    }
    return best;
  }
  // Any format counts (doc, sheet, PDF, HTML, image, txt, .url, a plain link...): what it is, for people.
  const IMG = /\.(png|jpe?g|gif|webp|bmp|svg|heic)$/i;
  function typeOf(id, name) {
    const t = String(id || "").split(":")[0];
    if (t === "doc") return "Google Doc";
    if (t === "sheet") return "Google Sheet";
    if (t === "slides") return "Google Slides";
    if (t === "file") return "Drive file";
    const ext = (/\.([a-z0-9]{1,5})$/i.exec(String(name || "")) || [])[1];
    return IMG.test(String(name || "")) ? "image" : ext ? ext.toLowerCase() + " file" : "link";
  }
  const SLACK_LINK = /^https?:\/\/([a-z0-9-]+\.)*slack(-edge)?\.com\//i; // a Slack message / profile link, not a document
  // A link in the text counts only when it is a document: a file (…/report.pdf) or a document
  // service - not any web page that happens to sit next to the word "strategy" or "KPI".
  const DOC_HOST = /^https?:\/\/([a-z0-9-]+\.)*(google\.com|lookerstudio\.google\.com|datastudio\.google\.com|dropbox\.com|onedrive\.live\.com|1drv\.ms|sharepoint\.com|notion\.so|notion\.site|canva\.com|figma\.com|airtable\.com|box\.com|loom\.com|clickup\.com|docsend\.com|wetransfer\.com)\//i;
  const FILE_PATH = /\.(pdf|docx?|xlsx?|csv|tsv|pptx?|html?|txt|md|url|png|jpe?g|gif|webp|zip)$/i;
  const isDocLink = (u) => !SLACK_LINK.test(u) && (DOC_HOST.test(u) || FILE_PATH.test(String(u).replace(/[?#].*$/, "")));
  // A Google Doc / Sheet / Slides / Drive file: one id however the link is written.
  function gdocId(url) {
    const m = /^https:\/\/(docs|drive)\.google\.com\/(?:a\/[^/]+\/)?(document|spreadsheets|presentation|file)\/d\/([a-zA-Z0-9_-]{20,})/.exec(String(url || ""));
    return m ? (m[2] === "spreadsheets" ? "sheet" : m[2] === "presentation" ? "slides" : m[2] === "file" ? "file" : "doc") + ":" + m[3] : "";
  }
  // Its text, read with the browser's own Google sign-in; "" for a Drive file.
  function exportUrl(id, authuser) {
    const [t, d] = String(id || "").split(":");
    const au = authuser ? "&authuser=" + authuser : "";
    if (t === "doc") return "https://docs.google.com/document/d/" + d + "/export?format=txt" + au;
    if (t === "sheet") return "https://docs.google.com/spreadsheets/d/" + d + "/export?format=csv" + au;
    if (t === "slides") return "https://docs.google.com/presentation/d/" + d + "/export/txt?" + au.slice(1);
    return "";
  }
  const plain = (s) => String(s || "").replace(/<(https?:[^|>]+)\|([^>]*)>/g, "$2").replace(/<(https?:[^>]+)>/g, "$1").replace(/<[@#!][^>|]*\|?([^>]*)>/g, "$1").replace(/[*_~]/g, "").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
  // Each document in a Slack message: { url, title, line } - its link (or the
  // file shared with it), the link's title and the line it sits on (the label).
  function docLinks(m) {
    const out = [], seen = new Set();
    const add = (url, title, line, name) => {
      url = String(url || "").replace(/&amp;/g, "&");
      const id = gdocId(url) || url;
      if (!url || seen.has(id)) return null;
      seen.add(id);
      const o = { url, id, type: typeOf(id, name || url.replace(/[?#].*$/, "")), title: plain(title).trim().slice(0, 200), line: plain(line).trim().slice(0, 300) };
      out.push(o);
      return o;
    };
    const lines = String((m && m.text) || "").split(/\n/);
    for (const ln of lines) {
      const re = /<(https?:\/\/[^|>]+)(?:\|([^>]*))?>/g;
      let x;
      while ((x = re.exec(ln))) if (isDocLink(x[1])) add(x[1], x[2] || "", ln);
    }
    // A file sent with the message (any format: PDF, HTML, image, sheet, txt, .url...): the
    // message's words are its label.
    const msgLine = lines.join(" ").slice(0, 300);
    for (const f of (m && m.files) || []) {
      if (!f || f.mode === "tombstone" || f.is_hidden_by_limit) continue;
      const url = f.is_external ? f.external_url || f.url_private || f.permalink : f.permalink;
      const name = String(f.title || f.name || "");
      const gid = gdocId(url);
      const o = add(url, name, (gid && lines.find((l) => l.includes(gid.split(":")[1]))) || msgLine, String(f.name || name));
      if (o && !f.is_external) o.slack = { id: f.id, name: String(f.name || name), size: Number(f.size) || 0, dl: f.url_private_download || f.url_private || "" };
    }
    for (const a of (m && m.attachments) || []) {
      const url = a && (a.title_link || a.from_url || a.original_url);
      if (url && isDocLink(url)) add(url, a.title || "", lines.find((l) => l.includes(url)) || msgLine);
    }
    return out;
  }
  // The team docs in one message: [{ id, client, kind, label, title, url, at, by, conv, permalink, slack? }].
  // ctx: { clients, client (the channel's own client, if any), conv, permalink }.
  function fromMessage(m, ctx) {
    ctx = ctx || {};
    const at = Math.round(Number(m && m.ts) * 1000) || 0;
    const whole = plain(m && m.text);
    const out = [], links = docLinks(m), others = links.filter((l) => !kindOf(l.line) && !kindOf(l.title)).length;
    for (const l of links) {
      const kind = kindOf(l.line) || kindOf(l.title);
      if (!kind) continue;
      // A list of finished work ("... - link", "N KPIs to Track for a Business - link", ...): that line is an article's title,
      // not the client's KPI file, unless it names the client itself. ctx.not collects them, so ones kept before can go.
      if (others >= 2 && !matchClient(l.line, ctx.clients) && !matchClient(l.title, ctx.clients)) { if (ctx.not) ctx.not.push(kind.k + "|" + l.id); continue; }
      // The whole message only when it names just one client (never a guess between several).
      const named = [];
      matchClient(whole, ctx.clients, named);
      const client = matchClient(l.line, ctx.clients) || matchClient(l.title, ctx.clients) || ctx.client || (named.length === 1 ? named[0] : "");
      if (!client) continue;
      const bare = l.line.replace(/https?:\/\/\S+/g, "").replace(/[\s:|-]+$/, "").trim();
      out.push({ id: l.id, type: l.type, client, kind: kind.k, label: kind.label, title: l.title || bare || kind.label, url: l.url, at, by: String((m && m.user) || ""), conv: String(ctx.conv || ""), permalink: String(ctx.permalink || (m && m.permalink) || ""), ...(l.slack ? { slack: l.slack } : {}) });
    }
    return out;
  }
  const slot = (d) => key(d.client) + "|" + d.kind;
  // Fold new finds into the kept list. Per client and kind the newest SENT one is
  // the current one; a link sent again counts from its newest sending. Returns
  // { list, fresh } - fresh: the docs that just became their kind's current one.
  function merge(list, found, keep) {
    const before = current(list);
    const byId = new Map((list || []).map((d) => [slot(d) + "|" + d.id, { ...d }]));
    for (const f of found || []) {
      const k = slot(f) + "|" + f.id, had = byId.get(k);
      if (!had || f.at > had.at) byId.set(k, { ...(had || {}), ...f, text: had && had.text, readAt: had && had.readAt, hash: had && had.hash, err: had && had.err });
    }
    const groups = new Map();
    for (const d of byId.values()) { const s = slot(d); if (!groups.has(s)) groups.set(s, []); groups.get(s).push(d); }
    const out = [];
    for (const arr of groups.values()) out.push(...arr.sort((a, b) => b.at - a.at).slice(0, keep || 5));
    const now = current(out);
    const fresh = now.filter((d) => { const was = before.find((b) => slot(b) === slot(d)); return !was || was.id !== d.id || was.at !== d.at; });
    return { list: out, fresh };
  }
  // The current doc of each client + kind (newest sent first).
  function current(list) {
    const best = new Map();
    for (const d of list || []) { const s = slot(d), b = best.get(s); if (!b || d.at > b.at) best.set(s, d); }
    return [...best.values()].sort((a, b) => b.at - a.at);
  }
  // A client's current docs, each with the one it replaced (older: that doc).
  function forClient(list, names) {
    const ks = (Array.isArray(names) ? names : [names]).map(key).filter(Boolean);
    const same = (c) => { const k = key(c); return ks.some((n) => n === k || (k.length >= 5 && n.length >= 5 && (n.includes(k) || k.includes(n)))); };
    const mine = (list || []).filter((d) => same(d.client));
    return current(mine).map((d) => ({ ...d, older: mine.filter((o) => o.kind === d.kind && o.at < d.at).sort((a, b) => b.at - a.at)[0] || null }));
  }
  // A KPI targets doc's text (Google Doc exported as text) -> { main: [the main number lines], cols: ["Now (Nov)",
  // "Dec", ...], groups: [{ name, rows: [{ label, source, vals }] }] }. Its "Main number" bullets, and its
  // "What we measure" table, where each cell is one line starting with a tab (an empty cell is a lone tab).
  // null when the doc has neither.
  const MONTH_RE = /^(now\b|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|q[1-4]\b|week|month)/i;
  // Where each row starts. A section heading ("Local") is a row of its own: with its empty cells, or, when the doc has
  // that row merged, as one cell alone, and then a plain count puts every later row one column off. So the split
  // is the one where labels read like labels (words) and values like values (numbers, "about 17", "-"), over the whole table.
  const VAL_RE = /^(?:[-\u2013\u2014]|n\/?a|tbd|baseline|count\b.*|done|live|yes|no)$|^(?:about|around|under|over|above|below|up to|at least|top|page|~|<|>|\u2264|\u2265|\$|\+|-|#)?\s*\$?\d/i;
  function kpiRows(cells, n) {
    const lab = (s) => (!s ? -3 : VAL_RE.test(s) ? -2 : 1 + (/[a-z]{3}/i.test(s) ? 1 : 0) + (/\(.+\)$/.test(s) || s.length > 30 ? 1 : 0));
    const val = (s) => (!s ? 0 : VAL_RE.test(s) ? 1 : s.length > 45 || /\(.{12,}\)$/.test(s) ? -3 : 0);
    const best = Array(cells.length + 1).fill(null); best[cells.length] = { s: 0, next: -1 };
    for (let i = cells.length - 1; i >= 0; i--) {
      const opts = [{ s: -4 + (best[i + 1] ? best[i + 1].s : 0), next: i + 1, skip: true }]; // a stray cell
      if (i + n < cells.length && best[i + 1 + n]) opts.push({ s: lab(cells[i]) + cells.slice(i + 1, i + 1 + n).reduce((a, v) => a + val(v), 0) + (cells.slice(i + 1, i + 1 + n).every((v) => !v) ? 2 : 0) + best[i + 1 + n].s, next: i + 1 + n });
      if (best[i + 1] && cells[i]) opts.push({ s: lab(cells[i]) - 1.5 + best[i + 1].s, next: i + 1, merged: true });
      best[i] = opts.sort((a, b) => b.s - a.s)[0];
    }
    const out = [];
    for (let i = 0; i < cells.length; i = best[i].next) if (!best[i].skip) out.push({ at: i, merged: !!best[i].merged });
    return out;
  }
  function parseKpi(text) {
    const lines = String(text || "").replace(/\r\n?/g, "\n").split("\n");
    const at = (re, from) => { for (let i = from || 0; i < lines.length; i++) if (!/^\t/.test(lines[i]) && re.test(lines[i].trim())) return i; return -1; };
    const out = { main: [], cols: [], groups: [] };
    const m = at(/^main (number|target|kpi)s?:?$/i);
    if (m >= 0) for (let i = m + 1; i < lines.length; i++) {
      const l = lines[i];
      if (!l.trim()) continue;
      if (/^\s*[*•-]\s+/.test(l)) out.main.push(l.replace(/^\s*[*•-]\s+/, "").trim()); else break;
    }
    const h = at(/^what we measure/i);
    if (h >= 0) {
      const cells = [];
      for (let i = h + 1; i < lines.length; i++) {
        const l = lines[i];
        if (l === "") continue;
        if (!/^\t/.test(l)) break; // the table ends where a line isn't a cell
        cells.push(l.replace(/^\t/, "").trim());
      }
      let n = 0;
      while (n < cells.length && MONTH_RE.test(cells[n])) n++;
      out.cols = cells.slice(0, n);
      let g = null;
      for (const { at: i, merged } of n ? kpiRows(cells, n) : []) {
        const label = cells[i], vals = merged ? [] : cells.slice(i + 1, i + 1 + n);
        if (vals.every((v) => !v)) { g = { name: label, rows: [] }; out.groups.push(g); continue; }
        if (!g) { g = { name: "", rows: [] }; out.groups.push(g); }
        // "Calls from the profile (GBP Performance, Nov 2026)": the last brackets say where the Now figure comes from
        const s = label.match(/^(.*\S)\s*\(([^()]*(?:\([^()]*\)[^()]*)*)\)$/);
        g.rows.push({ label: s ? s[1] : label, source: s ? s[2] : "", vals });
      }
      out.groups = out.groups.filter((x) => x.rows.length);
    }
    return out.main.length || out.groups.length ? out : null;
  }
  // A kept "KPI" that is only a bare link ("link"), whose text has no targets and doesn't name the client: an article from
  // a list of finished work, taken in before fromMessage left those out. One this check found again (found) stays.
  const strayKpi = (d, found) => d.kind === "kpi" && /^(link|here|doc|view|open)$/i.test(String(d.title || "").trim()) && !!d.text && !parseKpi(d.text) && !matchClient(d.text.slice(0, 600), [d.client]) && !(found || []).some((f) => f.id === d.id && f.kind === d.kind);
  // "$136.9k" -> 136900, "about 43" -> 43, "20% (10 of 49)" -> 20; a change ("+10%"), a range or words -> null.
  function kpiNum(v) {
    const s = String(v || "").trim();
    if (!s || /^[+-]/.test(s) || /\bto\b/i.test(s)) return null;
    const m = s.match(/\$?\s*(\d[\d,]*\.?\d*|\.\d+)\s*([km])?\b/i);
    if (!m) return null;
    const x = parseFloat(m[1].replace(/,/g, ""));
    return Number.isFinite(x) ? x * (m[2] ? (/k/i.test(m[2]) ? 1e3 : 1e6) : 1) : null;
  }
  // Which month's target counts now (the first one after "Now" when no column names this month), and how far a measure is
  // towards it: ok / near (80% or more) / behind / na. Targets that fall month to month = lower is better (position, errors).
  function kpiCol(k, now) {
    const mo = (now || new Date()).getMonth(), M = "janfebmaraprmayjunjulaugsepoctnovdec"; let best = 1, far = 13;
    k.cols.forEach((c, i) => { const j = M.indexOf(c.slice(0, 3).toLowerCase()), d = Math.abs((j / 3 - mo + 18) % 12 - 6); if (i > 0 && c && j >= 0 && j % 3 === 0 && d < far) { far = d; best = i; } });
    return best;
  }
  function kpiState(r, ci) {
    const now = kpiNum(r.vals[0]), want = kpiNum(r.vals[ci]);
    if (now == null || want == null || !want) return { k: "na", p: null };
    const nums = r.vals.slice(1).map(kpiNum).filter((x) => x != null), low = nums.length > 1 && nums[nums.length - 1] < nums[0];
    const p = Math.max(0, Math.min(1, low ? (now ? want / now : 1) : now / want));
    return { k: p >= 1 ? "ok" : p >= 0.8 ? "near" : "behind", p, now, want, low };
  }
  // Whose work moves a measure.
  const KPI_ROLES = [
    ["technical", "Technical", /technical|tracking|speed|schema|page error|crawl|index|core web|site health/i],
    ["onpage", "On-page", /on-?page|website pages|service pages|city pages|location pages|town pages/i],
    ["content", "Content", /content|blog|posts?\b|article|writing/i],
    ["offpage", "Off-page", /off-?page|links? from|backlinks?|local links|citations?/i],
    ["local", "Local", /local|map|google profile|business profile|gbp|reviews?|listings?/i],
  ];
  const kpiRoleOf = (g, r) => {
    const by = (t) => { for (const [k, , re] of KPI_ROLES) if (re.test(t || "")) return k; return ""; };
    if (KPI_ROLES[2][2].test(r.label)) return "content"; // a "posts published" row is the writers' even under Website pages
    return by(g.name) || by(r.label);
  };
  // An "SEO wins" doc's text -> { title, sub, intro, wins: [{ n, title, section, meaning, details: [], proof: [], metric }] }.
  // Wins are the numbered lines ("1. Top 4 on Google in three towns"); "Part 2: ..." lines are sections;
  // "What this means: ..." is the plain-words line; screenshot captions ("Live Google search ...", "Boxed: ...")
  // are proof. A doc without numbered wins: each short heading-like line starts one.
  function parseWins(text) {
    const lines = String(text || "").replace(/\r\n?/g, "\n").split("\n").map((l) => l.replace(/\t+/g, " ").replace(/^[\s*•·-]+|\s+$/g, "").trim()).filter(Boolean);
    if (!lines.length) return null;
    const NUM = /^(\d{1,2})[.)]\s+(\S.{2,})$/, PART = /^part\s+(\d+|[a-z]+)\s*[:.\-–]\s*(.+)$/i, MEAN = /^what (?:this|it) means\s*[:\-–]\s*/i;
    const PROOF = /^(?:live google search|google search on|boxed|source|screenshot|image|photo|see the screenshot)\b/i;
    const numbered = lines.some((l) => NUM.test(l));
    const head = (l) => !numbered && l.length <= 90 && !/[.:;,]$/.test(l) && !MEAN.test(l) && !PROOF.test(l) && /[a-z]/i.test(l) && l.split(/\s+/).length >= 2;
    const out = { title: "", sub: "", intro: "", wins: [] };
    let section = "", cur = null, pre = [];
    for (const l of lines) {
      const m = l.match(NUM), p = l.match(PART);
      if (p) { section = p[2].trim(); cur = null; continue; }
      if (m || (out.wins.length || pre.some((x) => x.length > 80)) && head(l)) {
        cur = { n: m ? Number(m[1]) : out.wins.length + 1, title: (m ? m[2] : l).trim(), section, meaning: "", details: [], proof: [], metric: null };
        out.wins.push(cur); continue;
      }
      if (!cur) { pre.push(l); continue; }
      if (MEAN.test(l)) cur.meaning = (cur.meaning ? cur.meaning + " " : "") + l.replace(MEAN, "");
      else if (PROOF.test(l)) cur.proof.push(l);
      else cur.details.push(l);
    }
    // Before the first win: short lines are the doc's heading (the one with "|" or a date is the subtitle), the long one the intro.
    for (const l of pre) {
      if (l.length > 80) out.intro = out.intro ? out.intro + " " + l : l;
      else if (/\|/.test(l) || /\b\d{1,2}\s+[A-Z][a-z]+\s+20\d\d\b/.test(l)) out.sub = l;
      else if (!/^rank\s*me\s*top$/i.test(l)) out.title = out.title || l;
    }
    for (const w of out.wins) w.metric = winMetric(w.title, w.details.join(" "));
    return out.wins.length ? out : null;
  }
  // The one figure a win is about: a change ("18.9 -> 3.4"), a rank ("Top 4", "2nd", "page one") or a percentage.
  function winMetric(title, body) {
    const all = title + " " + body;
    const ch = all.match(/\bfrom\s+(\$?[\d][\d.,]*%?)\s+(?:[a-z]+\s+){0,4}?to\s+(\$?[\d][\d.,]*%?)/i);
    if (ch) {
      const what = /position/i.test(all.slice(Math.max(0, ch.index - 120), ch.index)) ? "average position" : /click/i.test(all.slice(Math.max(0, ch.index - 120), ch.index)) ? "clicks" : "";
      return { kind: "change", from: ch[1].replace(/[.,]+$/, ""), to: ch[2].replace(/[.,]+$/, ""), label: what };
    }
    const up = all.match(/\b(\$?\d[\d.,]*%?)\s+[a-z ]{0,30}?,?\s*up from\s+(\$?\d[\d.,]*%?)/i); // "41 reviews, up from 21"
    if (up) return { kind: "change", from: up[2].replace(/[.,]+$/, ""), to: up[1].replace(/[.,]+$/, ""), label: "" };
    const top = title.match(/\btop\s+(\d{1,2})\b/i);
    if (top) return { kind: "rank", value: "Top " + top[1], label: "on Google" };
    if (/\bpage (?:one|1)\b/i.test(title)) return { kind: "rank", value: "Page 1", label: "on Google" };
    const pc = title.match(/[+-]?\d[\d.,]*\s?%/) || body.match(/[+-]?\d[\d.,]*\s?%/);
    if (pc) return { kind: "pct", value: pc[0].replace(/\s/g, ""), label: "" };
    const ord = all.match(/\b(\d{1,2})(?:st|nd|rd|th)\b/i);
    if (ord) return { kind: "rank", value: ord[0], label: "position" };
    const n = title.match(/\b\d[\d,]*\b/);
    return n ? { kind: "num", value: n[0], label: "" } : null;
  }
  const api = { KINDS, typeOf, kindOf, matchClient, gdocId, exportUrl, docLinks, fromMessage, merge, current, forClient, key, parseKpi, strayKpi, kpiNum, kpiCol, kpiState, KPI_ROLES, kpiRoleOf, parseWins, winMetric };
  g.PcmTeamDocs = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
