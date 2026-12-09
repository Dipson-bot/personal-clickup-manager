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
    let best = "", bestLen = 0;
    for (const c of clients || []) {
      const ks = clientKeys(c);
      const hit = ks.full.length >= 3 && t.includes(ks.full) ? ks.full.length + 100 : ks.word && t.includes(ks.word) ? ks.word.length : 0;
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
    const out = [];
    for (const l of docLinks(m)) {
      const kind = kindOf(l.line) || kindOf(l.title);
      if (!kind) continue;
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
  const api = { KINDS, typeOf, kindOf, matchClient, gdocId, exportUrl, docLinks, fromMessage, merge, current, forClient, key };
  g.PcmTeamDocs = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
