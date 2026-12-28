// SEO audit (Site monitor › a site › Export report ▾ › SEO audit): reads a page's HTML and holds every check,
// its fix text and the score. No requests here: background.js runAuditJob fetches the pages, site-audit.js
// makes the Word and Excel files. Plain script: globalThis.PcmAudit.
"use strict";
(() => {
  const g = globalThis;
  if (g.PcmAudit) return;
  const ENT = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", hellip: "…", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", copy: "©", reg: "®", trade: "™", raquo: "»", laquo: "«", bull: "•", middot: "·" };
  const dec = (s) => String(s).replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] !== "#") return ENT[e] || ENT[e.toLowerCase()] || m;
    const n = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    try { return n > 0 ? String.fromCodePoint(n) : ""; } catch (x) { return ""; }
  });
  const tidy = (s) => dec(s).replace(/\s+/g, " ").trim();
  const attrs = (s) => { const o = {}; for (const m of String(s).matchAll(/([^\s"'>\/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g)) { const k = m[1].toLowerCase(); if (!(k in o)) o[k] = dec(m[2] ?? m[3] ?? m[4] ?? ""); } return o; };
  const abs = (u, base) => { try { const x = new URL(String(u).trim(), base); if (!/^https?:$/.test(x.protocol)) return ""; x.hash = ""; return x.href; } catch (e) { return ""; } };
  const hostOf = (u) => { try { return new URL(u).hostname.replace(/^www\./, "").toLowerCase(); } catch (e) { return ""; } };
  const pathOf = (u) => { try { return new URL(u).pathname; } catch (e) { return String(u); } };
  // The same page: with or without www, a trailing slash or https.
  const same = (u) => String(u || "").replace(/^https?:\/\/(www\.)?/i, "").replace(/\/$/, "").toLowerCase();
  const RAW = new Set(["script", "style", "title", "textarea", "svg", "noscript", "template", "iframe"]);
  const INLINE = new Set(["a", "b", "strong", "i", "em", "span", "small", "u", "sup", "sub", "mark", "font", "abbr", "code", "label"]);
  const HEAD_OK = new Set(["html", "head", "meta", "link", "title", "script", "style", "base", "noscript", "template"]);
  const hash = (s) => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; };

  // One page's HTML -> only what the checks need. head: { robots, encoding } response headers.
  function parsePage(html, url, head) {
    html = String(html || ""); head = head || {};
    const p = { title: null, titles: 0, desc: null, h: [], canon: [], robots: String(head.robots || ""), lang: "", charset: false, viewport: false, og: 0, icon: false, links: [], imgs: [], css: [], js: [], ld: [], hreflang: [], doctype: /^\s*(?:<\?xml[^>]*>\s*|<!--[\s\S]*?-->\s*)*<!doctype/i.test(html), els: 0, words: 0, lead: "", sh: [], late: [], http: [], forms: [], modified: "", article: false, wp: /wp-content|wp-includes/i.test(html), lorem: false, encoding: head.encoding == null ? null : String(head.encoding) };
    const re = /<!--[\s\S]*?(?:-->|$)|<(\/?)([a-z][\w:-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/gi;
    let last = 0, m, inBody = false, headDone = false, bad = "", frame = 0, cur = null, a = null;
    const all = [], main = [];
    const text = (s) => { if (!s || !inBody) return; all.push(s); if (!frame) main.push(s); if (cur) cur.t += s; if (a) a.t += s; };
    while ((m = re.exec(html))) {
      text(html.slice(last, m.index)); last = re.lastIndex;
      if (!m[2]) continue;
      const close = !!m[1], n = m[2].toLowerCase();
      if (!INLINE.has(n)) text(" ");
      if (close) {
        if (/^h[1-6]$/.test(n) && cur) { cur.t = tidy(cur.t); cur = null; }
        else if (n === "a" && a) { a.t = tidy(a.t).slice(0, 120) || a.alt; delete a.alt; a = null; }
        else if (/^(header|nav|footer)$/.test(n) && frame) frame--;
        else if (n === "head") headDone = true;
        continue;
      }
      p.els++;
      const at = attrs(m[3]);
      let body = "";
      if (RAW.has(n) && !/\/\s*$/.test(m[3])) {
        const end = new RegExp("</" + n + "\\s*>", "gi"); end.lastIndex = last;
        const e = end.exec(html);
        body = html.slice(last, e ? e.index : html.length);
        last = re.lastIndex = e ? end.lastIndex : html.length;
      }
      if (n === "body") { inBody = true; continue; }
      if (!inBody && !HEAD_OK.has(n)) { if (!headDone) bad = bad || n; inBody = true; } // the browser starts the body here
      if (n === "html") p.lang = at.lang || "";
      else if (n === "title") { p.titles++; if (p.title == null) p.title = tidy(body); if (inBody) p.late.push("title"); }
      else if (n === "svg") p.els += (body.match(/<[a-z]/gi) || []).length;
      else if (n === "meta") {
        const k = (at.name || at.property || "").toLowerCase(), v = at.content || "";
        if (at.charset || /content-type/i.test(at["http-equiv"] || "")) p.charset = true;
        if (k === "description" && p.desc == null) p.desc = v.replace(/\s+/g, " ").trim();
        else if (k === "robots" || k === "googlebot") { p.robots += "," + v; if (inBody) p.late.push("robots"); }
        else if (k === "viewport") p.viewport = true;
        else if (/^og:(title|description|image)$/.test(k) && v) p.og++;
        else if (/article:modified_time/.test(k)) p.modified = v;
      } else if (n === "link") {
        const rel = (at.rel || "").toLowerCase().split(/\s+/), u = abs(at.href || "", url);
        if (rel.includes("canonical")) { p.canon.push(u); if (inBody) p.late.push("canonical"); }
        else if (rel.includes("alternate") && at.hreflang) p.hreflang.push([at.hreflang, u]);
        else if (rel.includes("stylesheet") && u) p.css.push(u);
        else if (rel.includes("icon") || rel.includes("apple-touch-icon")) p.icon = true;
      } else if (n === "script") {
        if (/ld\+json/i.test(at.type || "")) p.ld.push(body.trim());
        else if (at.src) { const u = abs(at.src, url); if (u) p.js.push(u); }
      } else if (/^(header|nav|footer)$/.test(n)) frame++;
      else if (/^h[1-6]$/.test(n)) { cur = { l: Number(n[1]), t: "" }; p.h.push(cur); }
      else if (n === "a" && at.href != null) {
        const u = abs(at.href, url); a = { u, t: "", alt: tidy(at["aria-label"] || at.title || "") };
        if (u && !/^\s*#/.test(at.href)) p.links.push(a);
        if (/nofollow/i.test(at.rel || "")) a.nf = 1;
      } else if (n === "img") {
        const lazy = at["data-src"] || at["data-lazy-src"] || at["data-original"], src = !at.src || /^data:/i.test(at.src) ? lazy : at.src, u = src ? abs(src, url) : "";
        if (u) p.imgs.push({ u, alt: "alt" in at ? at.alt : null, d: !!(at.width && at.height) });
        if (a && at.alt) a.alt = a.alt || tidy(at.alt);
        if (cur && at.alt) cur.t += " " + at.alt; // a logo or picture heading is named by its alt text
      } else if (n === "form" && at.action) p.forms.push(abs(at.action, url));
    }
    text(html.slice(last));
    for (const x of p.h) x.t = tidy(x.t);
    for (const l of p.links) { if ("alt" in l) { l.t = tidy(l.t) || l.alt; delete l.alt; } }
    p.badHead = bad && p.late.length ? bad : ""; // an element that ends the head early, with SEO tags after it
    const t = tidy(all.join("")), mt = tidy(main.join("")), w = mt.toLowerCase().match(/[\p{L}\p{N}']+/gu) || [];
    p.words = (t.match(/[\p{L}\p{N}']+/gu) || []).length;
    p.lorem = /lorem ipsum/i.test(t);
    const h1 = (p.h.find((x) => x.l === 1) || {}).t || "", i1 = h1 ? mt.indexOf(h1) : -1;
    p.lead = mt.slice(i1 > 0 ? i1 + h1.length : 0).trim().slice(0, 700);
    const sh = new Set();
    for (let i = 0; i + 5 <= w.length; i++) { const h = hash(w.slice(i, i + 5).join(" ")); if (h % 4 === 0) sh.add(h); }
    p.sh = [...sh].slice(0, 1500);
    if (/^https:/i.test(url)) p.http = [...new Set(p.imgs.map((x) => x.u).concat(p.css, p.js).filter((u) => /^http:/i.test(u)))];
    p.ldInfo = readLd(p.ld, t); delete p.ld;
    if (p.ldInfo.article) p.article = true;
    p.modified = p.ldInfo.modified || p.modified;
    return p;
  }
  // Structured data: what doesn't parse, types added twice, ratings that can't be right or aren't in the page's text.
  const ONCE = /^(Organization|WebSite|LocalBusiness|FAQPage|Article|BlogPosting|NewsArticle|Product|Service|HVACBusiness|Plumber|Electrician|RoofingContractor|HomeAndConstructionBusiness|ProfessionalService)$/;
  function readLd(list, text) {
    const out = { bad: [], types: [], twice: [], ratings: [], article: false, modified: "" }, tops = [];
    for (const raw of list) { try { const d = JSON.parse(raw.replace(/^\s*(?:<!--|\/\/<!\[CDATA\[)|(?:-->|\/\/\]\]>)\s*$/g, "")); for (const x of Array.isArray(d) ? d : [d]) tops.push(...(x && Array.isArray(x["@graph"]) ? x["@graph"] : [x])); } catch (e) { out.bad.push(String(e.message || e).slice(0, 120)); } }
    const typesOf = (x) => [].concat((x && x["@type"]) || []).map((t) => String(t).replace(/^https?:\/\/schema\.org\//, ""));
    const count = {}, ids = new Set();
    for (const x of tops) {
      if (!x || typeof x !== "object") continue;
      const id = x["@id"] ? String(x["@id"]) : "";
      for (const t of typesOf(x)) { out.types.push(t); if (ONCE.test(t) && !(id && ids.has(t + id))) { if (id) ids.add(t + id); count[t] = (count[t] || 0) + 1; } }
    }
    out.twice = Object.keys(count).filter((t) => count[t] > 1); out.types = [...new Set(out.types)];
    const walk = (x, d) => {
      if (!x || typeof x !== "object" || d > 12) return;
      if (Array.isArray(x)) { x.forEach((y) => walk(y, d + 1)); return; }
      const ty = typesOf(x);
      if (ty.some((t) => /Article$|^BlogPosting$/.test(t))) { out.article = true; out.modified = out.modified || String(x.dateModified || x.datePublished || ""); }
      const r = x.aggregateRating;
      if (r && typeof r === "object" && !Array.isArray(r) && r.ratingValue != null) {
        const v = Number(r.ratingValue), best = Number(r.bestRating || 5), n = Number(r.reviewCount ?? r.ratingCount);
        if (!(v > 0) || v > best) out.ratings.push({ bad: 1, t: "rating " + r.ratingValue + " out of " + best + " on " + (ty[0] || "?") });
        else if (!(n > 0)) out.ratings.push({ bad: 1, t: "rating on " + (ty[0] || "?") + " without a review count" });
        else if (!new RegExp("(^|[^\\d.])" + String(r.ratingValue).replace(/\.0+$/, "").replace(/\./g, "\\.") + "(?:\\.0+)?(?![\\d]|\\.\\d)").test(text)) out.ratings.push({ bad: 0, t: "rating " + r.ratingValue + " (" + n + " reviews) on " + (ty[0] || "?") });
      }
      for (const k of Object.keys(x)) walk(x[k], d + 1);
    };
    tops.forEach((x) => walk(x, 0));
    return out;
  }

  // ---- robots.txt: the longest matching rule wins, Allow on a tie (as Google reads it) ----
  function robotsRules(txt) {
    const groups = []; let cur = null, open = false;
    for (const line of String(txt || "").split(/\r?\n/)) {
      const m = line.replace(/#.*/, "").match(/^\s*([a-z-]+)\s*:\s*(.*?)\s*$/i);
      if (!m) continue;
      const k = m[1].toLowerCase(), v = m[2];
      if (k === "user-agent") { if (!open) { cur = { ua: [], rules: [] }; groups.push(cur); open = true; } cur.ua.push(v.toLowerCase()); }
      else if ((k === "allow" || k === "disallow") && cur) { open = false; if (v) cur.rules.push({ ok: k === "allow", v, re: new RegExp("^" + v.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\\\$$/, "$")) }); }
      else if (k !== "sitemap") open = false;
    }
    return (url, bot) => {
      bot = String(bot || "*").toLowerCase();
      let gs = groups.filter((x) => x.ua.includes(bot)); if (!gs.length) gs = groups.filter((x) => x.ua.includes("*"));
      let p = "/"; try { const x = new URL(url); p = x.pathname + x.search; } catch (e) {}
      let hit = null;
      for (const r of gs.flatMap((x) => x.rules)) if (r.re.test(p) && (!hit || r.v.length > hit.v.length || (r.v.length === hit.v.length && r.ok))) hit = r;
      return !hit || hit.ok;
    };
  }

  // ---- Everything we check: [id, area, what, priority 1-3] ----
  const CHECKS = [
    ["robots", "Crawling and access", "robots.txt responds and doesn't block important pages", 3], ["sitemap", "Crawling and access", "XML sitemap is found, valid and lists live pages", 2],
    ["server", "Crawling and access", "No server errors or timeouts", 3], ["speed", "Crawling and access", "Pages answer within a second", 2], ["assets", "Crawling and access", "CSS and JavaScript load and aren't blocked", 2],
    ["noindex", "Indexing and duplication", "Pages meant to rank aren't noindexed", 3], ["canon", "Indexing and duplication", "Canonicals are present and point to live pages", 3], ["thin", "Indexing and duplication", "Pages have enough text of their own", 1],
    ["dupe", "Indexing and duplication", "No near-duplicate pages", 2], ["hreflang", "Indexing and duplication", "hreflang is correct (multi-language sites)", 1], ["insitemap", "Indexing and duplication", "Indexable pages are in the sitemap", 2], ["staging", "Indexing and duplication", "No links to a test site", 2],
    ["url", "URL structure and redirects", "Addresses are lowercase, short and use hyphens", 1], ["chain", "URL structure and redirects", "No redirect chains or loops", 2], ["temp", "URL structure and redirects", "Changed addresses use 301 redirects", 1], ["broken", "URL structure and redirects", "No internal links to missing pages", 3], ["redir", "URL structure and redirects", "No internal links to redirected addresses", 2],
    ["depth", "Internal linking", "Pages are within 3 clicks of the homepage", 2], ["orphan", "Internal linking", "No orphan pages", 2], ["inlinks", "Internal linking", "Each page gets more than one internal link", 1], ["anchor", "Internal linking", "Link text is present and descriptive", 1], ["linkhttp", "Internal linking", "Internal links use HTTPS and no tracking tags", 1],
    ["https", "Security", "HTTPS and one version of the domain", 3], ["mixed", "Security", "Pages, files and forms are sent securely", 2],
    ["ld", "Structured data", "JSON-LD is valid", 2], ["ldtwice", "Structured data", "No schema type added twice", 1], ["rating", "Structured data", "Ratings are possible and shown on the page", 2],
    ["title", "On-page basics", "Titles are present, unique and 30 to 60 characters", 3], ["desc", "On-page basics", "Meta descriptions are present, unique and 70 to 160 characters", 2], ["h1", "On-page basics", "One H1 per page, different on each page", 3], ["heads", "On-page basics", "Headings are in order and split long pages", 1], ["h1title", "On-page basics", "H1 and title agree", 1],
    ["alt", "On-page basics", "Images have short alt text", 2], ["imgsize", "On-page basics", "Images are under 100 KB", 2], ["imgfmt", "On-page basics", "Images use WebP or AVIF and have a width and height", 1], ["imgbroken", "On-page basics", "Images load", 2],
    ["basics", "On-page basics", "Doctype, language, character set, viewport and icon are declared", 2], ["og", "On-page basics", "Social sharing tags are present", 1], ["lorem", "On-page basics", "No placeholder text or leftover WordPress pages", 2],
    ["headtags", "Technical extras", "SEO tags are inside the page head", 3], ["soft404", "Technical extras", "Missing pages return 404", 2], ["size", "Technical extras", "HTML is under 2 MB and 3,000 elements", 1], ["gzip", "Technical extras", "Text compression is on", 1], ["outlinks", "Technical extras", "Outgoing links work", 1], ["users", "Technical extras", "WordPress user list is private", 1],
    ["aibots", "AI search", "AI search bots are allowed", 2], ["snippet", "AI search", "Search engines may quote the page", 2], ["fresh", "AI search", "Articles are up to date", 1], ["llms", "AI search", "llms.txt exists and follows the format", 1],
  ];
  // ---- The issues: id: [check, level, effort, estimate, title, why it matters, fix, WordPress tip] ----
  const E = "Error", W = "Warning", N = "Notice", Q = "Quick", H = "Some hours", P = "Project";
  const ISSUES = {
    robotsAll: ["robots", E, Q, "30m", "robots.txt blocks the whole site", "Search engines can't read any page.", "Remove the 'Disallow: /' rule that applies to search engines.", "Check 'Discourage search engines' under Settings > Reading."],
    robotsErr: ["robots", E, H, "1h", "robots.txt gives a server error", "Google may stop crawling a site whose robots.txt fails.", "Make /robots.txt answer with status 200 or 404."],
    robotsPages: ["robots", W, Q, "30m", "Pages in the sitemap are blocked by robots.txt", "Google can't read pages the sitemap asks it to index.", "Allow these pages in robots.txt, or take them out of the sitemap."],
    smNone: ["sitemap", W, Q, "30m", "No XML sitemap found", "Google finds new and deep pages more slowly.", "Publish an XML sitemap, name it in robots.txt and submit it in Search Console.", "Turn on the sitemap in the SEO plugin."],
    smBad: ["sitemap", W, Q, "30m", "Sitemap lists pages that don't work", "A sitemap should only hold pages that load and may be indexed.", "Remove missing and noindexed pages from the sitemap."],
    smRedir: ["sitemap", N, Q, "30m", "Sitemap lists redirects", "Search engines have to follow an extra step for each one.", "List the final addresses instead."],
    s5xx: ["server", E, H, "2h", "Pages with a server error", "Visitors and search engines get an error instead of the page.", "Check the server's error log for these addresses and fix the cause."],
    noAnswer: ["server", E, H, "2h", "Pages that didn't answer", "A page that doesn't answer can't be read or indexed.", "Open these pages, then check the server's load and error log."],
    slow: ["speed", W, H, "2h", "Slow server response", "Slow answers delay everything else on the page.", "Measured from this computer, so distance to the server counts. Turn on page caching and a CDN, then review hosting.", "Turn on page caching with a plugin or at the host, and use a supported PHP version."],
    assetBroken: ["assets", E, Q, "1h", "CSS or JavaScript files that don't load", "The page can look or work wrong.", "Restore the file or remove the line that loads it.", "Clear the cache plugin's combined files, then check again."],
    assetBlocked: ["assets", W, Q, "30m", "CSS or JavaScript blocked by robots.txt", "Google can't draw the page as visitors see it.", "Allow these files in robots.txt."],
    homeNoindex: ["noindex", E, Q, "15m", "The homepage is set to noindex", "The homepage can't show in Google.", "Remove the noindex tag now.", "Clear 'Discourage search engines' under Settings > Reading, then check the SEO plugin."],
    noindex: ["noindex", W, Q, "30m", "Pages set to noindex", "These pages can't show in Google.", "Remove the noindex tag from pages that should rank. Leave it on thank-you, login and filter pages.", "Change it in the page's SEO plugin settings."],
    canonBad: ["canon", E, Q, "30m", "Canonical points to a page that isn't live", "Google is told to index an address that redirects or is missing.", "Point the canonical at the final, working address."],
    canonMany: ["canon", W, Q, "30m", "More than one canonical tag", "Google may ignore all of them.", "Keep one canonical per page.", "Two plugins or the theme and a plugin are probably both adding it."],
    canonNone: ["canon", N, Q, "30m", "Missing canonical tag", "Copies of the address, such as ones with tracking tags, can compete with it.", "Add a canonical that points to the page itself.", "The SEO plugin adds it on its own; check that it's active."],
    thin: ["thin", N, H, "2h", "Pages with little text of their own", "There may be too little for Google to rank.", "Add useful content, merge the page into a stronger one, or leave it if it only needs to be short."],
    dupe: ["dupe", W, P, "4h", "Near-duplicate pages", "Similar pages compete with each other.", "Merge them, rewrite them to serve different needs, or canonicalize to the best one."],
    hreflang: ["hreflang", W, H, "1h", "hreflang mistakes", "Google may show the wrong language version.", "Use valid language codes and include the page itself in its own list."],
    notInSm: ["insitemap", W, Q, "15m", "Pages missing from the sitemap", "Google may find or refresh them later.", "Add pages that should rank to the XML sitemap."],
    staging: ["staging", W, Q, "30m", "Links to a test site", "Visitors and Google can end up on a test copy.", "Change these links to the live address."],
    url: ["url", N, P, "2h", "Addresses with capitals, underscores or over 100 characters", "They are harder to read and can create duplicates.", "Use short lowercase addresses with hyphens for new pages. Change old ones only with a 301 redirect."],
    chain: ["chain", W, Q, "30m", "Redirect chains", "Each extra step slows visitors and search engines.", "Redirect the first address straight to the last one."],
    temp: ["temp", N, Q, "30m", "Temporary redirects", "A 302 or 307 says the old address will come back.", "Use a 301 when the change is permanent."],
    broken: ["broken", E, H, "1h", "Internal links to missing pages", "Visitors hit a dead end.", "Update or remove the link, or redirect the missing address to the closest page.", "Edit the listed page, and check the menus under Appearance."],
    redir: ["redir", W, Q, "1h", "Internal links to redirected pages", "Every click takes an extra step.", "Update the links to go directly to the final address.", "Edit the listed page, and check the menus under Appearance."],
    depth: ["depth", N, H, "1h", "Pages more than 3 clicks from the homepage", "Deep pages get less attention from Google.", "Link to them from a menu, hub page or related page."],
    orphan: ["orphan", W, H, "1h", "Orphan pages", "They are in the sitemap, but no page read here links to them.", "Link to them from related pages."],
    inlinks: ["inlinks", N, H, "1h", "Pages with only one internal link", "Few internal links tell Google the page matters little.", "Add links from related pages."],
    anchorNone: ["anchor", N, Q, "30m", "Links with no text", "Search engines and screen readers can't tell where the link goes.", "Add text, an aria-label, or alt text on the linked picture."],
    anchorVague: ["anchor", N, H, "1h", "Links that only say 'click here' or 'read more'", "The text doesn't say what the linked page is about.", "Use words that describe the page."],
    linkHttp: ["linkhttp", N, Q, "30m", "Internal links that use http", "Each one needs a redirect to the secure page.", "Change them to https."],
    linkUtm: ["linkhttp", N, Q, "30m", "Internal links with tracking tags", "They overwrite where the visit really came from in Analytics.", "Remove the utm_ part from internal links."],
    httpOpen: ["https", E, Q, "30m", "The http version doesn't redirect to https", "Visitors can land on an insecure copy of the site.", "Redirect every http address to https with a 301."],
    wwwBoth: ["https", W, Q, "30m", "The www and non-www versions both open", "Google sees two copies of the site.", "Pick one and redirect the other to it with a 301."],
    mixed: ["mixed", W, Q, "30m", "Insecure files on a secure page", "Browsers block or warn about them.", "Load these files over https."],
    formHttp: ["mixed", E, Q, "30m", "Forms that send over http", "What visitors type is sent unprotected.", "Change the form's address to https."],
    ldBad: ["ld", E, Q, "30m", "Structured data that can't be read", "Google ignores the whole block.", "Fix the JSON and test the page in Google's Rich Results Test."],
    ldTwice: ["ldtwice", N, Q, "30m", "Same schema type added twice", "Two versions can contradict each other.", "Keep one block per type, or give both the same @id.", "The theme or a second plugin is probably adding it too."],
    ratingBad: ["rating", W, Q, "30m", "Impossible rating in the markup", "Google ignores it and can act on misleading review markup.", "Correct the value and the review count, or remove the rating."],
    ratingHidden: ["rating", N, Q, "30m", "Rating in the markup wasn't found on the page", "A rating may only be in the markup when visitors can see it.", "Open the page: if a widget shows this exact rating, leave it. If not, remove it from the markup."],
    titleNone: ["title", E, Q, "30m", "Missing title", "The title is the headline in Google.", "Write a unique title of 30 to 60 characters.", "Fill it in in the SEO plugin's box on the page."],
    titleDupe: ["title", W, H, "1h", "Duplicate titles", "Google can't tell which page to show.", "Write a unique title for each page."],
    titleLong: ["title", N, H, "2h", "Title too long", "Google cuts it off.", "Shorten to about 60 characters with the topic first."],
    titleShort: ["title", N, Q, "30m", "Title too short", "It wastes room that could say what the page offers.", "Extend it to 30 characters or more."],
    descNone: ["desc", W, H, "1h", "Missing meta description", "Google picks its own text for the result.", "Write a 70 to 160 character summary with a reason to click.", "Fill it in in the SEO plugin's box on the page."],
    descDupe: ["desc", W, H, "1h", "Duplicate meta descriptions", "The results look the same in Google.", "Write a unique description for each important page. Start with money pages."],
    descLong: ["desc", N, H, "1h", "Meta description too long", "Google cuts it off.", "Shorten to 160 characters or fewer."],
    descShort: ["desc", N, H, "1h", "Meta description too short", "It gives little reason to click.", "Extend it to 70 characters or more."],
    h1None: ["h1", W, Q, "30m", "Missing H1", "The H1 tells visitors and Google the page's topic.", "Add one H1 that states the page's topic.", "Most themes print the page title as the H1. If it's hidden, set the main Heading block or widget to H1."],
    h1Many: ["h1", N, Q, "30m", "More than one H1", "It blurs what the page is about.", "Keep one H1 and make the others H2."],
    h1Dupe: ["h1", N, H, "1h", "Same H1 on several pages", "The pages can compete for the same search.", "Give each page its own H1."],
    headSkip: ["heads", N, H, "1h", "Heading levels skipped", "The page's outline is harder to follow.", "Go down one level at a time: H2, then H3."],
    noSubs: ["heads", N, H, "1h", "Long pages without subheadings", "Long unbroken text is hard to scan.", "Add an H2 for each main point."],
    h1title: ["h1title", N, H, "1h", "H1 and title share no words", "They should describe the same topic.", "Use the main topic words in both."],
    altNone: ["alt", W, H, "1h", "Images without alt text", "Screen readers and Google Images can't tell what they show.", "Describe each informative image in a few words. Use an empty alt for decorative ones.", "Fill in Alternative text on the image in the page. Changing it only in the Media Library doesn't update images already placed."],
    altLong: ["alt", N, Q, "30m", "Alt text over 125 characters", "Screen readers have to read all of it.", "Keep it to one short description."],
    imgBig: ["imgsize", W, Q, "1h", "Images over 100 KB", "Large pictures slow the page.", "Compress them and serve them at the size they are shown.", "Use an image optimization plugin."],
    imgOld: ["imgfmt", N, H, "1h", "Images not in WebP or AVIF", "Newer formats are smaller at the same quality.", "Convert them to WebP or AVIF.", "An image optimization plugin can do this for the whole Media Library."],
    imgDims: ["imgfmt", N, H, "1h", "Images without width and height", "The page can jump while it loads.", "Add width and height to each image."],
    imgBroken: ["imgbroken", E, Q, "30m", "Images that don't load", "Visitors see an empty space.", "Upload the image again or remove it."],
    viewport: ["basics", W, Q, "15m", "Missing viewport tag", "The page isn't fitted to phones.", "Add the viewport meta tag to the template."],
    lang: ["basics", N, Q, "15m", "Page language not declared", "Screen readers and translators have to guess.", "Add a lang attribute to the html tag."],
    charset: ["basics", N, Q, "15m", "Character set not declared", "Special characters can show wrongly.", "Add <meta charset=\"utf-8\"> to the head."],
    doctype: ["basics", N, Q, "15m", "Missing doctype", "Browsers switch to an old layout mode.", "Start the page with <!DOCTYPE html>."],
    icon: ["basics", N, Q, "15m", "Homepage doesn't declare an icon", "Google shows a plain globe next to the result.", "Add a site icon.", "Set it in the Customizer under Site Identity."],
    og: ["og", N, Q, "30m", "Missing social sharing tags", "Shared links show without a title, text or picture.", "Add og:title, og:description and og:image."],
    lorem: ["lorem", W, Q, "30m", "Placeholder text left on the page", "It looks unfinished to visitors.", "Replace it or remove the section."],
    leftover: ["lorem", W, Q, "15m", "Leftover WordPress sample pages", "They add empty pages to the site.", "Delete them."],
    headBreak: ["headtags", E, H, "1h", "SEO tags outside the page head", "Google can ignore a canonical or robots tag that isn't in the head.", "Move the tags into the head, before any visible element."],
    soft404: ["soft404", W, H, "1h", "Missing pages don't return 404", "Google can index error pages.", "Return status 404 or 410 for addresses that don't exist."],
    htmlBig: ["size", W, H, "2h", "HTML over 2 MB", "Google may not read to the end of the page.", "Remove inline data and unused sections."],
    dom: ["size", N, H, "2h", "More than 3,000 HTML elements", "Large pages are slower to draw.", "Remove nested wrappers and hidden sections."],
    gzip: ["gzip", N, Q, "30m", "Text compression is off", "Pages are larger to download than they need to be.", "Turn on Brotli or gzip on the server."],
    outBroken: ["outlinks", W, Q, "30m", "Outgoing links that don't work", "Visitors hit a dead end.", "Update or remove the link."],
    users: ["users", N, Q, "30m", "WordPress user list is public", "Login names help password guessing.", "Limit /wp-json/wp/v2/users to signed-in users with a security plugin."],
    aiBots: ["aibots", W, Q, "15m", "AI search bots are blocked", "Blocked AI search tools can't cite the site.", "Allow these bots in robots.txt, unless blocking them is deliberate."],
    nosnippet: ["snippet", W, Q, "15m", "Search engines may not quote the page", "nosnippet keeps the page out of snippets and AI answers.", "Remove nosnippet or max-snippet:0."],
    old: ["fresh", N, P, "2h", "Articles not updated for 6 months", "Older articles are quoted less often.", "Review the facts, improve the article, then update its date."],
    llmsNone: ["llms", N, Q, "30m", "No llms.txt", "Some AI tools read it to find a site's main pages. Google doesn't use it.", "Optional: publish /llms.txt with the main pages."],
    llmsBad: ["llms", N, Q, "15m", "llms.txt doesn't follow the format", "Tools may not read it.", "Start with '# Site name', then sections with lists of links."],
  };
  const AI_BOTS = ["OAI-SearchBot", "ChatGPT-User", "PerplexityBot", "Claude-SearchBot", "Bingbot"];
  const LEVEL = { Error: 0, Warning: 1, Notice: 2 }, EFF = { Quick: 0, "Some hours": 1, Project: 2 };
  const LANG = /^(x-default|[a-z]{2,3}(-[a-z]{4})?(-([a-z]{2}|\d{3}))?)$/i;
  const VAGUE = /^(click here|here|read more|learn more|more|see more|view more|this|link|details|continue reading)\W*$/i;
  const STOP = new Set("the a an and or of for to in on at by with your you our we is are be how what why when which who from it its as this that top best".split(" "));
  const LIST_PAGE = /\/(tag|category|author|page|feed)\//i;
  const kb = (n) => Math.round(n / 1024) + " KB";

  // site: { home, pages: [{ u, status, hops: [{ s, to }], final, ms, bytes, html, p, err }], res: { url: { status, size, type } },
  //   robots: { status, text }, sitemap: { files, urls }, probe: { http, alt, missing, users, llms }, partial, short (stopped before files, 404 page and llms.txt), at }
  function analyse(site) {
    const home = site.home, root = new URL(home).origin + "/", host = hostOf(home), pages = site.pages || [], res = site.res || {}, found = new Map(), links = [];
    const add = (id, page, what, to) => { if (!found.has(id)) found.set(id, []); found.get(id).push({ page: page || home, what: what || "", to: to || "" }); };
    const byU = new Map(pages.map((x) => [x.u, x])), ok = pages.filter((x) => x.p && x.status === 200);
    const allow = robotsRules(site.robots && site.robots.status === 200 ? site.robots.text : "");
    const noix = (x) => /noindex|\bnone\b/i.test(x.p.robots);
    const canonSelf = (x) => !x.p.canon[0] || same(x.p.canon[0]) === same(x.u);
    const ix = ok.filter((x) => !noix(x) && canonSelf(x) && allow(x.u, "googlebot")), isHome = (x) => same(x.u) === same(home);
    const sm = new Set((site.sitemap && site.sitemap.urls || []).map(same)), haveSm = !!(site.sitemap && site.sitemap.urls && site.sitemap.urls.length);
    // -- the site as a whole
    if (site.robots && site.robots.status >= 500) add("robotsErr", root + "robots.txt", "Status " + site.robots.status);
    if (!allow(home, "googlebot")) add("robotsAll", home);
    else for (const u of (site.sitemap && site.sitemap.urls) || []) if (!allow(u, "googlebot")) add("robotsPages", u);
    if (!haveSm) add("smNone", home);
    const pr = site.probe || {};
    if (pr.http && pr.http.status === 200 && /^http:/i.test(pr.http.final)) add("httpOpen", pr.http.u);
    if (pr.alt && pr.alt.status === 200 && new URL(pr.alt.final).hostname !== new URL(home).hostname) add("wwwBoth", pr.alt.u);
    if (pr.missing && pr.missing.status === 200) add("soft404", pr.missing.u, "A made-up address answers with status 200", pr.missing.final !== pr.missing.u ? pr.missing.final : "");
    if (pr.users) add("users", root + "wp-json/wp/v2/users");
    const blocked = AI_BOTS.filter((b) => !allow(home, b)); if (blocked.length) add("aiBots", root + "robots.txt", blocked.join(", "));
    if (pr.llms) { if (pr.llms.status !== 200 || /<html/i.test(pr.llms.text || "")) add("llmsNone", root + "llms.txt"); else if (!/^\uFEFF?\s*#\s+\S/.test(pr.llms.text || "")) add("llmsBad", root + "llms.txt", "It doesn't start with '# Site name'"); else { const n = pr.llms.text.split(/\r?\n/).findIndex((l) => /^\s*\[[^\]]+\]\(/.test(l)); if (n >= 0) add("llmsBad", root + "llms.txt", "Line " + (n + 1) + ": start the link with '- '"); } }
    // -- each address
    for (const x of pages) {
      const hops = x.hops || [], inSm = sm.has(same(x.u));
      if (x.err) add("noAnswer", x.u, x.err);
      else if (x.status >= 500) add("s5xx", x.u, "Status " + x.status);
      if (hops.length > 1) add("chain", x.u, hops.length + " redirects", x.final);
      if (hops.some((h) => h.s === 302 || h.s === 307)) add("temp", x.u, "Status " + hops.find((h) => h.s === 302 || h.s === 307).s, x.final);
      if (x.inSm && hops.length) add("smRedir", x.u, "Status " + hops[0].s, x.final);
      else if (x.inSm && (x.status >= 400 || (x.p && noix(x)))) add("smBad", x.u, x.status >= 400 ? "Status " + x.status : "noindex");
      if (!x.p || x.status !== 200) continue;
      const p = x.p, idx = ix.includes(x), h1 = p.h.filter((h) => h.l === 1), path = pathOf(x.u);
      if (x.ms > 1000) add("slow", x.u, "Answered after " + (x.ms / 1000).toFixed(1) + " seconds");
      if (noix(x)) { if (isHome(x)) add("homeNoindex", x.u); else if (!LIST_PAGE.test(path)) add("noindex", x.u); }
      if (new Set(p.canon).size > 1) add("canonMany", x.u, [...new Set(p.canon)].join(" , "));
      if (!p.canon.length) { if (!noix(x)) add("canonNone", x.u); }
      else { const c = byU.get(p.canon[0]); if (c && ((c.hops || []).length || c.status >= 400)) add("canonBad", x.u, p.canon[0], (c.hops || []).length ? c.final : "Status " + c.status); }
      if (p.late.length && (p.late.includes("canonical") || p.late.includes("robots"))) add("headBreak", x.u, [...new Set(p.late)].join(", ") + (p.badHead ? " after a <" + p.badHead + ">" : ""));
      if (/nosnippet|max-snippet\s*:\s*0\b/i.test(p.robots)) add("nosnippet", x.u);
      if (!p.viewport) add("viewport", x.u); if (!p.lang) add("lang", x.u); if (!p.charset && !x.utf8) add("charset", x.u); if (!p.doctype) add("doctype", x.u);
      if (isHome(x) && !p.icon) add("icon", x.u);
      if (x.bytes > 2097152) add("htmlBig", x.u, (x.bytes / 1048576).toFixed(1) + " MB");
      if (p.els > 3000) add("dom", x.u, p.els + " elements");
      if (p.encoding === "" && x.bytes > 5000) add("gzip", x.u);
      if (p.http.length) for (const u of p.http.slice(0, 10)) add("mixed", x.u, u);
      for (const f of p.forms) if (/^http:/i.test(f)) add("formHttp", x.u, f);
      for (const e of p.ldInfo.bad) add("ldBad", x.u, e);
      if (p.ldInfo.twice.length) add("ldTwice", x.u, p.ldInfo.twice.join(", "));
      for (const r of p.ldInfo.ratings) add(r.bad ? "ratingBad" : "ratingHidden", x.u, r.t);
      if (p.lorem) add("lorem", x.u);
      if (/^\/(hello-world|sample-page)\/?$/.test(path)) add("leftover", x.u);
      const codes = p.hreflang;
      if (codes.length) { const wrong = codes.filter((c) => !LANG.test(c[0])).map((c) => c[0]); if (wrong.length) add("hreflang", x.u, "Not a language code: " + wrong.join(", ")); else if (!codes.some((c) => same(c[1]) === same(x.u))) add("hreflang", x.u, "The page isn't in its own list"); }
      if (/not found|page (?:doesn.t|does not) exist|\b404\b/i.test(p.title || "")) add("soft404", x.u, "Title: " + p.title);
      if (p.article && p.modified && idx) { const t = Date.parse(p.modified); if (t && site.at - t > 183 * 86400000) add("old", x.u, "Last updated " + new Date(t).toISOString().slice(0, 10)); }
      // noindexed pages are still seen by visitors, so their own text is checked too (not tag, author and such lists)
      if (idx || (noix(x) && canonSelf(x) && !LIST_PAGE.test(path))) {
        if (!p.title) add("titleNone", x.u); else if (p.title.length > 60) add("titleLong", x.u, p.title + " (" + p.title.length + ")"); else if (p.title.length < 30) add("titleShort", x.u, p.title + " (" + p.title.length + ")");
        if (!p.desc) add("descNone", x.u); else if (p.desc.length > 160) add("descLong", x.u, p.desc.length + " characters"); else if (p.desc.length < 70) add("descShort", x.u, p.desc + " (" + p.desc.length + ")");
        if (!h1.some((h) => h.t)) add("h1None", x.u); else if (h1.length > 1) add("h1Many", x.u, h1.map((h) => h.t).join(" | ").slice(0, 200));
        let prev = 0, skip = ""; for (const h of p.h) { if (prev && h.l > prev + 1 && !skip) skip = "H" + prev + " to H" + h.l + ": " + h.t.slice(0, 60); prev = h.l; } if (skip) add("headSkip", x.u, skip);
        if (p.words > 500 && !p.h.some((h) => h.l === 2)) add("noSubs", x.u, p.words + " words");
        if (p.title && h1[0] && h1[0].t) { const w = (s) => (s.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) || []).filter((y) => !STOP.has(y)).map((y) => y.slice(0, 5)), T = new Set(w(p.title)); if (T.size && w(h1[0].t).length && !w(h1[0].t).some((y) => T.has(y))) add("h1title", x.u, "Title: " + p.title + " | H1: " + h1[0].t); }
      }
      if (idx) {
        if (p.og < 3) add("og", x.u);
        if (/[A-Z_]/.test(decodeURIComponent(path.replace(/%(?![\da-f]{2})/gi, "%25").replace(/%[89a-f][\da-f]/gi, ""))) || path.length > 100) add("url", x.u);
        if (haveSm && !inSm && !LIST_PAGE.test(path) && !/\?/.test(x.u) && !site.partial) add("notInSm", x.u);
      }
      const seen = new Set();
      for (const im of p.imgs) {
        if (seen.has(im.u)) continue; seen.add(im.u);
        const r = res[im.u];
        if (im.alt == null) add("altNone", x.u, im.u); else if (im.alt.length > 125) add("altLong", x.u, im.alt.slice(0, 160));
        if (/\.(jpe?g|png|gif)(\?|$)/i.test(im.u) && !(r && /webp|avif/i.test(r.type || ""))) add("imgOld", x.u, im.u);
        if (!im.d && !/\.svg(\?|$)/i.test(im.u)) add("imgDims", x.u, im.u);
        if (r && (r.status === 404 || r.status === 410)) add("imgBroken", x.u, im.u, "Status " + r.status);
        else if (r && r.size > 102400) add("imgBig", x.u, im.u, kb(r.size));
      }
      for (const u of new Set(p.css.concat(p.js))) {
        const r = res[u]; if (r && (r.status === 404 || r.status === 410)) add("assetBroken", x.u, u, "Status " + r.status);
        if (hostOf(u) === host && !allow(u, "googlebot")) add("assetBlocked", x.u, u);
      }
      const done = new Set();
      for (const l of p.links) {
        if (!l.t && !done.has("empty" + l.u)) { done.add("empty" + l.u); add("anchorNone", x.u, l.u); }
        const inside = hostOf(l.u) === host;
        const lh = hostOf(l.u); // a test copy of this site, not any address with "demo" in it
        if (lh !== host && !done.has(l.u) && ((/(^|[.-])(staging|stage|dev|test|demo)\d*[.-]/.test(lh) && lh.includes(host.split(".")[0])) || /\.(local|wpengine\.com|kinsta\.cloud|myftpupload\.com|wpstagecoach\.com)$/.test(lh))) add("staging", x.u, l.u);
        if (inside && VAGUE.test(l.t) && !done.has("v" + l.u)) { done.add("v" + l.u); add("anchorVague", x.u, l.u, l.t); }
        if (done.has(l.u)) continue; done.add(l.u);
        if (inside) {
          if (/^http:/i.test(l.u) && /^https:/i.test(home)) add("linkHttp", x.u, l.u);
          if (/[?&]utm_/i.test(l.u)) add("linkUtm", x.u, l.u);
          const t = byU.get(l.u); if (!t) continue;
          const hp = t.hops || [];
          if (t.status === 404 || t.status === 410) { add("broken", x.u, l.u, "Status " + t.status); links.push([x.u, l.t, l.u, hp.length ? hp[0].s : t.status, hp.length ? t.final : "", t.status, hp.length, "Missing page"]); }
          else if (hp.length) { add("redir", x.u, l.u, t.final); links.push([x.u, l.t, l.u, hp[0].s, t.final, t.status, hp.length, hp.length > 1 ? "Redirect chain" : "Redirect"]); }
        } else { const r = res[l.u]; if (r && (r.status === 404 || r.status === 410)) { add("outBroken", x.u, l.u, "Status " + r.status); links.push([x.u, l.t, l.u, r.status, "", r.status, 0, "Broken outgoing link"]); } }
      }
    }
    // -- pages against each other
    const group = (id, key) => { const by = new Map(); for (const x of ix) { const k = String(key(x) || "").toLowerCase(); if (k) by.set(k, (by.get(k) || []).concat(x)); } for (const l of by.values()) if (l.length > 1) for (const x of l) add(id, x.u, l.filter((y) => y !== x).slice(0, 3).map((y) => y.u).join(" , ") + (l.length > 4 ? " and " + (l.length - 4) + " more" : "")); };
    group("titleDupe", (x) => x.p.title); group("descDupe", (x) => x.p.desc); group("h1Dupe", (x) => (x.p.h.find((h) => h.l === 1) || {}).t);
    // text that many pages share (menus, calls to action) isn't a page's own
    const df = new Map(); for (const x of ok) for (const h of x.p.sh) df.set(h, (df.get(h) || 0) + 1);
    const most = Math.max(3, ok.length * 0.2), own = new Map(ok.map((x) => [x, new Set(x.p.sh.filter((h) => df.get(h) <= most))])), pairs = [];
    for (let i = 0; i < ix.length; i++) for (let j = i + 1; j < ix.length; j++) {
      const A = own.get(ix[i]), B = own.get(ix[j]); if (A.size < 15 || B.size < 15 || Math.min(A.size, B.size) / Math.max(A.size, B.size) < 0.6) continue;
      let n = 0; for (const h of A) if (B.has(h)) n++;
      const s = n / (A.size + B.size - n); if (s >= 0.6) { pairs.push({ a: ix[i].u, b: ix[j].u, s: Math.round(s * 100) }); add("dupe", ix[i].u, ix[j].u, Math.round(s * 100) + "% the same"); add("dupe", ix[j].u, ix[i].u, Math.round(s * 100) + "% the same"); }
    }
    if (ok.length > 4) for (const x of ix) if (!isHome(x) && x.p.words < 200 && !LIST_PAGE.test(pathOf(x.u))) add("thin", x.u, x.p.words + " words");
    // -- clicks from the homepage and links in
    const go = (u) => { const t = byU.get(u); return t && (t.hops || []).length ? t.final : u; }, inn = new Map(), depth = new Map(), start = ok.find(isHome);
    for (const x of ok) for (const u of new Set(x.p.links.map((l) => same(go(l.u))))) if (u !== same(x.u)) inn.set(u, (inn.get(u) || 0) + 1);
    if (start) { const bySame = new Map(ok.map((x) => [same(x.u), x])); let q = [start]; depth.set(start, 0); while (q.length) { const nx = []; for (const x of q) for (const l of x.p.links) { const t = bySame.get(same(go(l.u))); if (t && !depth.has(t)) { depth.set(t, depth.get(x) + 1); nx.push(t); } } q = nx; } }
    if (!site.partial) for (const x of ix) {
      if (isHome(x)) continue;
      const n = inn.get(same(x.u)) || 0, d = depth.get(x);
      if (!n) add("orphan", x.u); else { if (n === 1) add("inlinks", x.u); if (d > 3) add("depth", x.u, d + " clicks"); }
    }
    // ---- issues, checks, score ----
    const total = Math.max(1, ok.length), wp = ok.some((x) => x.p.wp);
    const issues = [...found].map(([id, rows]) => {
      const [check, level, effort, est, title, why, fix, tip] = ISSUES[id], pg = [...new Set(rows.map((r) => r.page))];
      // the same link, picture or file on most pages is one menu, header, footer or template
      const by = new Map(); for (const r of rows) if (r.what) by.set(r.what, (by.get(r.what) || new Set()).add(r.page));
      const wide = [...by].filter(([, s]) => s.size >= 5 && s.size >= total * 0.5).map(([w, s]) => ({ what: w, pages: s.size }));
      return { id, check, level, effort, est, title, why, fix: fix + (wp && tip ? " " + tip : ""), rows, pages: pg.length, wide, once: wide.length > 0 && rows.filter((r) => !wide.some((w) => w.what === r.what)).length === 0 };
    }).sort((a, b) => LEVEL[a.level] - LEVEL[b.level] || EFF[a.effort] - EFF[b.effort] || b.pages - a.pages);
    const na = { hreflang: !ok.some((x) => x.p.hreflang.length), users: !wp, ...(site.partial ? { orphan: 1, inlinks: 1, depth: 1, insitemap: 1 } : {}), ...(site.short ? { assets: 1, imgsize: 1, imgbroken: 1, outlinks: 1, soft404: 1, https: 1, llms: 1, users: 1 } : {}), fresh: !ok.some((x) => x.p.article && x.p.modified), gzip: ok.every((x) => x.p.encoding == null) };
    let lost = 0, sum = 0; const area = {};
    const checks = CHECKS.map(([id, ar, what, pri]) => {
      const mine = issues.filter((x) => x.check === id), worst = mine[0];
      const result = worst ? (worst.level === E ? "Fail" : worst.level) : na[id] ? "Not checked" : "Pass";
      if (result !== "Not checked") {
        const share = worst ? Math.min(1, worst.pages / total) : 0, loss = !worst || worst.level === N ? 0 : worst.level === E ? 0.5 + 0.5 * share : 0.25 + 0.35 * share;
        sum += pri; lost += pri * loss; const z = (area[ar] = area[ar] || [0, 0]); z[0] += pri; z[1] += pri * loss;
      }
      return { id, area: ar, what, result };
    });
    const pct = (l, s) => (s ? Math.round(100 * (1 - l / s)) : null);
    return { issues, checks, links, pairs, score: pct(lost, sum), ai: area["AI search"] ? pct(area["AI search"][1], area["AI search"][0]) : null, read: ok.length, wp,
      count: { Error: issues.filter((x) => x.level === E).length, Warning: issues.filter((x) => x.level === W).length, Notice: issues.filter((x) => x.level === N).length },
      table: pages.map((x) => ({ u: x.u, status: (x.hops || []).length ? x.hops[0].s : x.status || "", final: (x.hops || []).length ? x.final : "", title: x.p ? x.p.title || "" : "", desc: x.p ? x.p.desc || "" : "", h1: x.p ? (x.p.h.find((h) => h.l === 1) || {}).t || "" : "", canon: x.p ? x.p.canon[0] || "" : "", index: x.p && x.status === 200 ? (ix.includes(x) ? "Yes" : "No") : "", clicks: depth.has(x) ? depth.get(x) : "", words: x.p ? x.p.words : "", links: x.p ? inn.get(same(x.u)) || 0 : "", bytes: x.bytes || "", ms: x.ms || "", lead: x.p ? x.p.lead : "" })) };
  }
  const grade = (n) => (n >= 90 ? "Excellent" : n >= 75 ? "Good" : n >= 50 ? "Needs work" : "Poor");

  // ---- The AI's suggestions are checked, not trusted ----
  // Every number it writes must be in the page's own text; length limits; plain text.
  const nums = (s) => String(s).match(/\d+(?:[.,]\d+)*/g) || [];
  const FAKE = /\[[^\]]*\]|\{[^}]*\}|\bxxx+\b|your (?:company|business|brand) name|lorem ipsum/i;
  const suggestOk = (s, min, max, facts) => { const t = String(s || "").trim(), have = new Set(nums(facts)); return t.length >= min && t.length <= max && !FAKE.test(t) && !/[\u2013\u2014]|["*#`<>]/.test(t) && nums(t).every((n) => have.has(n)); };

  g.PcmAudit = { parsePage, analyse, robotsRules, abs, same, hostOf, pathOf, grade, suggestOk, CHECKS, ISSUES, AI_BOTS };
})();
