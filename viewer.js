// Read Google Docs, Sheets, Slides and Drive files, and look at images and screenshots, inside the
// extension instead of a new tab. Any plain click on such a link on this page (dashboard, tasks,
// site monitor, clients...) opens it here; Ctrl / Shift / middle click, and "Open … ↗" in the viewer,
// still open a tab.
// Docs and Sheets are read with this Chrome's own Google sign-in (background REPORTS_FETCH) and shown
// without their scripts; a big Doc that takes long switches to Google's own (faster) preview.
// Screenshot pages (Lightshot, Imgur - where Greenshot uploads - Gyazo, ImgBB...) are turned into
// their image (background IMAGE_RESOLVE). PcmViewer.open(list, at): list = [{ t, href }].
(() => {
  "use strict";
  if (window.PcmViewer || typeof document === "undefined") return;
  // Task descriptions come from ClickUp as Markdown, which escapes "_" as "\_" - a browser turns that
  // "\" into "/" and the link breaks. Put such links right before they're followed (also in the popup).
  const MD_ESC = /\\([_*~[\]()#!+.-])/g;
  const fixHref = (e) => {
    const a = e.target.closest && e.target.closest("a[href]");
    const raw = a && a.getAttribute("href");
    if (raw && /^https?:/i.test(raw) && MD_ESC.test(raw)) { MD_ESC.lastIndex = 0; a.setAttribute("href", raw.replace(MD_ESC, "$1")); }
    MD_ESC.lastIndex = 0;
  };
  document.addEventListener("click", fixHref, true);
  document.addEventListener("auxclick", fixHref, true);
  if (/popup\.html$/.test(location.pathname) && !/view=panel/.test(location.search)) return; // the small toolbar popup: too small, links open a tab
  const P = () => window.PcmReportsParse || {};
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const send = (msg, ms) => new Promise((ok) => {
    const t = setTimeout(() => ok({ ok: false, error: "It took too long to answer." }), ms || 90000);
    try { chrome.runtime.sendMessage(msg, (r) => { clearTimeout(t); void chrome.runtime.lastError; ok(r || { ok: false, error: "No answer from the extension." }); }); } catch (e) { clearTimeout(t); ok({ ok: false, error: String(e.message || e) }); }
  });

  const IMG_EXT = /\.(?:png|jpe?g|gif|webp|bmp|avif|svg)(?:[?#]|$)/i;
  // Screenshot / image-sharing pages whose picture can be read from the page (its og:image).
  const SHOT_HOST = /^(?:www\.)?(?:prnt\.sc|prntscr\.com|imgur\.com|gyazo\.com|ibb\.co|snipboard\.io|monosnap\.com|snag\.gy|pasteboard\.co|share\.zight\.com|cl\.ly|tinypic\.com)$/i;
  const FILE_HOST = /(?:^|\.)(?:clickup-attachments\.com|attachments\.clickup\.com|amazonaws\.com|storage\.googleapis\.com|googleusercontent\.com|githubusercontent\.com|cloudfront\.net|files\.slack\.com|dropboxusercontent\.com)$/i;
  // A file kept in the extension or read from a folder (a Blob): what it is, by its type or its name.
  const blobKind = (c) => { const t = c.blob.type || "", n = String(c.t || ""); return /^image\//.test(t) || IMG_EXT.test(n) ? "image" : /html/.test(t) || /\.html?$/i.test(n) ? "html" : /pdf/.test(t) || /\.pdf$/i.test(n) ? "pdf" : /^text\/|json/.test(t) || /\.(txt|csv|md|json|log)$/i.test(n) ? "text" : ""; };
  // A link -> what can be shown here, or null (then the link opens as usual).
  function fileOf(url) {
    const u = String(url || "").trim().replace(MD_ESC, "$1");
    MD_ESC.lastIndex = 0;
    const au = (/\/u\/(\d{1,2})\//.exec(u) || /[?&]authuser=(\d{1,2})/.exec(u) || [])[1] || "";
    let m = /^https:\/\/docs\.google\.com\/(?:a\/[^/]+\/)?document\/(?:u\/\d+\/)?d\/([A-Za-z0-9_-]{20,80})/.exec(u);
    if (m) { const tab = (/[?&#]tab=(t\.[A-Za-z0-9_-]{1,40})/.exec(u) || [])[1] || "", qs = [tab && "tab=" + tab, au && "authuser=" + au].filter(Boolean).join("&"); return { kind: "doc", id: m[1], tab, au, label: "Google Docs", src: "https://docs.google.com/document/d/" + m[1] + "/preview" + (qs ? "?" + qs : "") }; }
    m = /^https:\/\/docs\.google\.com\/(?:a\/[^/]+\/)?spreadsheets\/(?:u\/\d+\/)?d\/([A-Za-z0-9_-]{20,80})/.exec(u);
    if (m) return { kind: "sheet", id: m[1], gid: (/[#&?]gid=(\d{1,12})/.exec(u) || [])[1] || "", au, label: "Google Sheets" };
    m = /^https:\/\/docs\.google\.com\/(?:a\/[^/]+\/)?presentation\/(?:u\/\d+\/)?d\/([A-Za-z0-9_-]{20,80})/.exec(u);
    if (m) return { kind: "frame", src: "https://docs.google.com/presentation/d/" + m[1] + "/preview" + (au ? "?authuser=" + au : ""), label: "Google Slides" };
    m = /^https:\/\/docs\.google\.com\/(?:a\/[^/]+\/)?forms\/(?:u\/\d+\/)?d\/(e\/)?([A-Za-z0-9_-]{20,120})/.exec(u);
    if (m) return { kind: "frame", src: "https://docs.google.com/forms/d/" + (m[1] || "") + m[2] + "/viewform?embedded=true", label: "Google Forms" };
    m = /^https:\/\/drive\.google\.com\/(?:file\/(?:u\/\d+\/)?d\/|open\?(?:[^#]*&)?id=)([A-Za-z0-9_-]{20,80})/.exec(u);
    if (m) return { kind: "frame", src: "https://drive.google.com/file/d/" + m[1] + "/preview" + (au ? "?authuser=" + au : ""), label: "Google Drive" };
    let h; try { h = new URL(u); } catch (e) { return null; }
    if (!/^https?:$/.test(h.protocol)) return null;
    if (IMG_EXT.test(h.pathname)) return { kind: "image", src: u, label: "image" };
    // An HTML report file uploaded somewhere (a ClickUp attachment, cloud storage) - not ordinary web pages.
    if (/\.html?$/i.test(h.pathname) && FILE_HOST.test(h.hostname)) return { kind: "html", src: u, label: "a new tab" };
    if (SHOT_HOST.test(h.hostname) && h.pathname.length > 2 && !/^\/(?:a|gallery|user|t|search|upload)\//i.test(h.pathname)) return { kind: "shot", page: u, label: h.hostname.replace(/^www\./, "") };
    return null;
  }
  const isPic = (f) => f && (f.kind === "image" || f.kind === "shot");
  const page = (html) => (P().docPage ? P().docPage(html) : String(html || "").replace(/<script\b[\s\S]*?<\/script>/gi, ""));
  // A sheet tab drawn as a plain table from its cells: Google's own page needs its scripts to lay
  // itself out, so shown as-is (scripts removed) it stayed a blank white page.
  const SHEET_ROWS = 3000;
  function sheetPage(html) {
    const rows = P().parseSheet ? P().parseSheet(html) : [];
    const used = rows.filter((r) => r.some((c) => !c.carried && (c.t || c.href || c.chk != null)));
    if (!used.length) return page(html);
    let w = 0;
    for (const r of used) for (let i = r.length - 1; i >= 0; i--) if (r[i].t || r[i].href || r[i].chk != null) { w = Math.max(w, i + 1); break; }
    // each cell's text in a div with a minimum width: a wide sheet scrolls sideways instead of squeezing every column
    const cell = (c, tag) => "<" + tag + "><div>" + (c.carried ? "" : c.chk != null ? (c.chk ? "☑" : "☐") : c.href ? '<a href="' + esc(c.href) + '" target="_blank" rel="noopener">' + esc(c.t || c.href) + "</a>" : esc(c.t).replace(/\n/g, "<br>")) + "</div></" + tag + ">";
    const body = used.slice(0, SHEET_ROWS).map((r, i) => "<tr>" + r.slice(0, w).map((c) => cell(c, i ? "td" : "th")).join("") + "</tr>").join("");
    return "<!doctype html><meta charset=utf-8><style>body{margin:0;font:13px/1.45 system-ui,sans-serif;color:#18181b;background:#fff}table{border-collapse:collapse;min-width:100%;width:max-content}" +
      "th,td{border:1px solid #e4e4e7;padding:5px 8px;vertical-align:top;text-align:left}th>div,td>div{min-width:110px;max-width:340px;overflow-wrap:anywhere}th{position:sticky;top:0;background:#f4f4f5;font-weight:700;z-index:1}" +
      "tr:nth-child(even) td{background:#fafafa}a{color:#4f46e5}.more{padding:10px;color:#71717a}</style><table>" + body + "</table>" +
      (used.length > SHEET_ROWS ? '<div class="more">Showing the first ' + SHEET_ROWS + " of " + used.length + " rows - open it in Google Sheets for the rest.</div>" : "");
  }
  const cache = new Map(); // what was read, this page only (reports can be large)
  const keep = (k, v) => { if (cache.size > 12) cache.delete(cache.keys().next().value); cache.set(k, v); return v; };
  const SLOW_MS = 4000; // a Doc still exporting after this shows Google's preview instead

  const css = document.createElement("style");
  css.textContent = `
  .rp-view-tip { position: fixed; left: 50%; bottom: 24px; transform: translateX(-50%); z-index: 2147483601; background: #18181b; color: #fff; padding: 8px 16px; border-radius: 999px; font: 13px system-ui, sans-serif; box-shadow: 0 6px 20px rgba(0,0,0,.25); }
  .rp-view-back { position: fixed; inset: 0; z-index: 2147483600; background: rgba(15,15,20,.55); display: flex; align-items: center; justify-content: center; padding: 3vh 3vw; }
  .rp-view { width: min(1200px, 100%); height: 100%; display: flex; flex-direction: column; background: var(--card, #fff); color: var(--text, #18181b); border-radius: 12px; overflow: hidden; box-shadow: 0 20px 60px rgba(0,0,0,.35); }
  .rp-view-top { display: flex; align-items: center; gap: 8px; padding: 10px 12px; border-bottom: 1px solid var(--border, #e4e4e7); }
  .rp-view-top .tt { flex: 1; min-width: 0; font-weight: 700; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .rp-view-top .tt small { font-weight: 400; color: var(--muted, #71717a); margin-left: 6px; }
  .rp-view-top button, .rp-view-top a, .rp-view-top select { font: inherit; font-size: 12.5px; padding: 5px 10px; border: 1px solid var(--border, #e4e4e7); border-radius: 7px; background: var(--card, #fff); color: inherit; cursor: pointer; text-decoration: none; white-space: nowrap; }
  .rp-view-top select { max-width: 220px; }
  .rp-view-top button:disabled { opacity: .4; cursor: default; }
  .rp-view-top [hidden] { display: none; }
  .rp-view iframe { flex: 1; width: 100%; border: 0; background: #e9eaee; }
  .rp-view .msg { flex: 1; display: flex; align-items: center; justify-content: center; padding: 30px; text-align: center; color: var(--muted, #71717a); line-height: 1.6; }
  .rp-view .pic { flex: 1; overflow: auto; display: flex; background: #1c1c20; }
  .rp-view .pic img { margin: auto; max-width: 100%; max-height: 100%; object-fit: contain; cursor: zoom-in; display: block; }
  .rp-view .pic.big img { max-width: none; max-height: none; cursor: zoom-out; }
  `;
  document.head.appendChild(css);

  function open(list, at) {
    list = (list || []).filter((x) => x && (x.blob ? blobKind(x) : fileOf(x.href)));
    if (!list.length) return false;
    const old = document.querySelector(".rp-view-back"); if (old) old.remove();
    const back = document.createElement("div");
    back.className = "rp-view-back";
    back.innerHTML = '<div class="rp-view" role="dialog" aria-modal="true" aria-label="File"><div class="rp-view-top">' +
      '<button type="button" data-prev title="Previous (←)">‹</button><button type="button" data-next title="Next (→)">›</button>' +
      '<div class="tt"></div><select data-tabs title="Tab of the sheet" hidden></select><button type="button" data-mode hidden></button><a data-open data-noview target="_blank" rel="noopener"></a><button type="button" data-close aria-label="Close" title="Close (Esc)">✕</button></div><div class="msg">Loading…</div></div>';
    document.body.appendChild(back);
    const view = back.querySelector(".rp-view"), sel = back.querySelector("[data-tabs]"), mode = back.querySelector("[data-mode]");
    const many = list.length > 1;
    back.querySelector("[data-prev]").hidden = back.querySelector("[data-next]").hidden = !many;
    let n = Math.max(0, Math.min(list.length - 1, at || 0)), token = 0;
    const close = () => { back.remove(); document.removeEventListener("keydown", onKey, true); list.forEach((c) => { if (c.blob && c.href) URL.revokeObjectURL(c.href); }); };
    const onKey = (e) => {
      if (!back.isConnected) return document.removeEventListener("keydown", onKey, true);
      if (e.key === "Escape") { e.preventDefault(); e.stopImmediatePropagation(); close(); }
      else if (many && e.key === "ArrowLeft" && !e.target.closest("input,textarea,select")) { if (n > 0) show(n - 1); }
      else if (many && e.key === "ArrowRight" && !e.target.closest("input,textarea,select")) { if (n < list.length - 1) show(n + 1); }
    };
    document.addEventListener("keydown", onKey, true);
    back.addEventListener("click", (e) => { if (e.target === back) close(); });
    back.querySelector("[data-close]").onclick = close;
    back.querySelector("[data-prev]").onclick = () => show(n - 1);
    back.querySelector("[data-next]").onclick = () => show(n + 1);
    const put = (node) => { const o = view.querySelector("iframe, .msg, .pic"); if (o) o.remove(); view.appendChild(node); };
    const msg = (html) => { const d = document.createElement("div"); d.className = "msg"; d.innerHTML = html; put(d); return d; };
    const frame = (src, title) => { const fr = document.createElement("iframe"); fr.src = src; fr.title = title; return fr; };
    // Links inside a shown page: "#part" jumps stay in the page (they resolved against this extension page, so the
    // frame tried to load it and showed a broken page); every other link opens in a new tab.
    const linkFix = (html, live) => {
      try {
        const d = new DOMParser().parseFromString(String(html || ""), "text/html"), b = d.querySelector("base[href]");
        const root = b ? b.getAttribute("href") : "";
        d.querySelectorAll("base").forEach((x) => x.remove());
        d.querySelectorAll("a[href], area[href]").forEach((x) => {
          const h = x.getAttribute("href").trim();
          if (h.startsWith("#")) { x.removeAttribute("target"); return; }
          let u = ""; try { u = new URL(h, root || undefined).href; } catch (e) {}
          if (/^(https?:|mailto:|tel:)/i.test(u)) { x.setAttribute("href", u); x.setAttribute("target", "_blank"); x.setAttribute("rel", "noopener"); } else x.removeAttribute("href");
        });
        if (!live) { const base = d.createElement("base"); base.setAttribute("href", "about:srcdoc"); d.head.prepend(base); }
        return "<!doctype html>" + d.documentElement.outerHTML;
      } catch (e) { return html; }
    };
    // The report's own scripts (tabs, buttons, charts) run in the extension's sandbox page; without it: shown with scripts off.
    const SANDBOX = (() => { try { return chrome.runtime.getManifest().sandbox ? chrome.runtime.getURL("report-frame.html") : ""; } catch (e) { return ""; } })();
    const live = (html, title) => {
      const fr = document.createElement("iframe"); fr.title = title;
      fr.setAttribute("sandbox", "allow-scripts allow-popups allow-popups-to-escape-sandbox allow-modals");
      const doc = linkFix(html, true);
      const got = (e) => { if (e.source === fr.contentWindow && e.data && e.data.reportFrame === "ready") { window.removeEventListener("message", got); fr.contentWindow.postMessage({ html: doc }, "*"); } };
      window.addEventListener("message", got);
      fr.src = SANDBOX;
      return fr;
    };
    const safe = (html, title, find) => { if (SANDBOX && /<script\b/i.test(html)) return live(html, title); const fr = document.createElement("iframe"); fr.srcdoc = linkFix(html); fr.title = title; fr.setAttribute("sandbox", "allow-popups allow-popups-to-escape-sandbox" + (find ? " allow-same-origin" : "")); if (find) fr.onload = () => mark(fr, find); return fr; }; // no scripts (same origin only to find the task); its links open a tab
    // Opened from a task: its row (What's Next: the ClickUp Task ID, else the name) or paragraph is scrolled to and lit up.
    const mark = (fr, find) => {
      let d; try { d = fr.contentDocument; } catch (e) { return; }
      if (!d || !d.body) return;
      const keys = [find.id && String(find.id).toLowerCase(), normTxt(find.name)].filter((k) => k && k.length >= 4);
      const els = [...d.querySelectorAll("tr, p, li, h1, h2, h3, h4, h5, h6")];
      let hit = null;
      const has = (k) => (x) => (x.tagName !== "TR" || !x.querySelector("th") ? normTxt(x.textContent).includes(k) : false);
      for (const k of keys) { hit = find.last ? els.filter(has(k)).pop() : els.find(has(k)); if (hit) break; }
      const tt = back.querySelector(".tt"), note = document.createElement("small");
      tt.querySelectorAll(".rp-find").forEach((x) => x.remove()); note.className = "rp-find";
      if (!hit) { note.textContent = "· this task isn't in here"; tt.appendChild(note); return; }
      [...(hit.tagName === "TR" ? hit.children : [hit])].forEach((c) => { c.style.background = "#fef3c7"; });
      hit.style.outline = "2px solid #f59e0b"; hit.style.outlineOffset = "-2px";
      hit.scrollIntoView({ block: "center", inline: "nearest" });
      note.textContent = "· task highlighted"; tt.appendChild(note);
    }; // no scripts; its links open a tab
    const picture = (src, title, fail) => {
      const box = document.createElement("div"); box.className = "pic";
      const img = document.createElement("img"); img.alt = title; img.referrerPolicy = "no-referrer"; img.src = src;
      img.onclick = () => box.classList.toggle("big"); // fit to the window <-> real size
      img.onerror = fail;
      box.appendChild(img); put(box);
    };
    // Loading with the seconds counting, and after a while a way out (a big sheet can take a minute).
    const waiting = (my, href) => {
      const t0 = Date.now(), d = msg("Loading…");
      const iv = setInterval(() => {
        if (my !== token || !back.isConnected || !d.isConnected) return clearInterval(iv);
        const sec = Math.round((Date.now() - t0) / 1000);
        d.innerHTML = "Loading… " + sec + " s" + (sec >= 8 ? '<br><br>A big sheet takes a while to come from Google.<br><a href="' + esc(href) + '" data-noview target="_blank" rel="noopener">Open it in Google Sheets instead ↗</a>' : "");
      }, 1000);
      return () => clearInterval(iv);
    };
    async function sheetTab(f, gid, my, title, href, find) {
      const k = f.id + "|" + gid;
      let html = cache.get(k);
      if (!html) {
        const stop = waiting(my, href);
        const r = await send({ type: "REPORTS_FETCH", what: "sheet", id: f.id, gid, au: f.au }, 180000);
        stop();
        if (my !== token || !back.isConnected) return;
        if (!r.ok) return msg(esc(r.error));
        html = keep(k, sheetPage(r.text));
      }
      put(safe(html, title, find));
    }
    async function show(i) {
      n = Math.max(0, Math.min(list.length - 1, i));
      const c = list[n], my = ++token;
      if (c.blob && !c.href) c.href = URL.createObjectURL(c.blob); // freed when the viewer closes
      const f = c.blob ? { kind: "b-" + blobKind(c), label: "a new tab" } : fileOf(c.href);
      const href = String(c.href).replace(MD_ESC, "$1"); MD_ESC.lastIndex = 0;
      const title = !c.t || /^https?:\/\//.test(c.t) ? (f.kind === "image" || f.kind === "shot" ? "Image" : f.label) : c.t;
      const isImg = isPic(f) || f.kind === "b-image";
      back.querySelector(".tt").innerHTML = esc(title) + (many ? "<small>" + (n + 1) + " of " + list.length + "</small>" : "");
      const op = back.querySelector("[data-open]"); op.href = href; op.textContent = isImg || f.kind === "html" || c.blob ? "Open in a new tab ↗" : "Open in " + f.label + " ↗";
      back.querySelector("[data-prev]").disabled = n === 0;
      back.querySelector("[data-next]").disabled = n === list.length - 1;
      sel.hidden = true; sel.onchange = null; mode.hidden = true; mode.onclick = null;
      const fail = (e) => msg(esc(e) + '<br><br><a href="' + esc(href) + '" data-noview target="_blank" rel="noopener">Open it in a new tab ↗</a>');
      if (f.kind === "frame") return put(frame(f.src, title));
      if (f.kind === "b-image") return picture(href, title, () => my === token && fail("The image couldn't be shown here."));
      if (f.kind === "b-pdf") return put(frame(href, title));
      if (f.kind === "b-html" || f.kind === "b-text") { const tx = await c.blob.text(); if (my !== token || !back.isConnected) return; return put(safe(f.kind === "b-html" ? tx : '<pre style="white-space:pre-wrap;font:13px/1.5 ui-monospace,monospace;margin:16px">' + esc(tx) + "</pre>", title, c.find)); }
      if (f.kind === "html") {
        // read with this page (the extension may read any site), shown without its scripts; links and pictures resolve against the file
        let html = cache.get("html|" + href);
        if (!html) {
          msg("Loading…");
          try { const r = await fetch(href, { credentials: "include" }); if (!r.ok) throw new Error("The file answered " + r.status + "."); html = keep("html|" + href, await r.text()); }
          catch (e) { if (my === token && back.isConnected) fail(String((e && e.message) || e)); return; }
          if (my !== token || !back.isConnected) return;
        }
        return put(safe('<base href="' + esc(href) + '" target="_blank">' + html, title, c.find));
      }
      if (f.kind === "image") return picture(f.src, title, () => my === token && fail("The image couldn't be shown here."));
      if (f.kind === "shot") {
        let src = cache.get("shot|" + f.page);
        if (!src) {
          msg("Loading the image…");
          const r = await send({ type: "IMAGE_RESOLVE", url: f.page }, 30000);
          if (my !== token || !back.isConnected) return;
          if (!r.ok) return fail(r.error);
          src = keep("shot|" + f.page, r.src);
        }
        return picture(src, title, () => my === token && fail("The image couldn't be shown here."));
      }
      if (f.kind === "doc") {
        // The clean copy (no Google menus) when it comes quickly; a big Doc shows Google's own preview
        // after a few seconds (it loads page by page). The button switches between the two.
        const k = f.id + "|" + f.tab;
        const showClean = (html) => { put(safe(html, title, c.find)); mode.hidden = false; mode.textContent = "Google's view"; mode.title = "Show it in Google's own preview"; mode.onclick = showGoogle; };
        const showGoogle = () => { put(frame(f.src, title)); mode.hidden = !cache.get(k); mode.textContent = "Clean view"; mode.title = "Show the clean copy (no Google menus)"; mode.onclick = () => showClean(cache.get(k)); };
        if (cache.get(k)) return showClean(cache.get(k));
        msg("Loading…");
        let slow = false;
        const timer = setTimeout(() => { if (my === token && back.isConnected) { slow = true; showGoogle(); } }, SLOW_MS);
        const r = await send({ type: "REPORTS_FETCH", what: "doc", id: f.id, tab: f.tab, au: f.au });
        clearTimeout(timer);
        if (!r.ok) { if (my === token && back.isConnected && !slow) fail(r.error); return; }
        keep(k, page(r.text));
        if (my !== token || !back.isConnected) return;
        if (slow) { mode.hidden = false; return; } // already showing Google's view: the clean copy is one click away
        return showClean(cache.get(k));
      }
      // a sheet: the linked tab (#gid=) loads at once; the tab list fills the picker when it comes.
      const fillTabs = (tabs, gid) => {
        if (tabs.length < 2 || my !== token) return;
        sel.innerHTML = tabs.map((t) => '<option value="' + esc(t.gid) + '"' + (t.gid === gid ? " selected" : "") + ">" + esc(t.name) + "</option>").join("");
        sel.hidden = false;
        sel.onchange = () => sheetTab(f, sel.value, ++token, title, href, c.find);
      };
      const getTabs = async () => {
        let tabs = cache.get(f.id + "|tabs");
        if (tabs) return { tabs };
        const r = await send({ type: "REPORTS_FETCH", what: "tabs", id: f.id, au: f.au }, 180000);
        if (!r.ok) return { err: r.error };
        return { tabs: keep(f.id + "|tabs", (P().parseTabs ? P().parseTabs(r.text) : [])) };
      };
      if (f.gid) {
        sheetTab(f, f.gid, my, title, href, c.find);
        getTabs().then((t) => { if (back.isConnected && t.tabs) fillTabs(t.tabs, f.gid); });
        return;
      }
      const stop = waiting(my, href);
      const t = await getTabs();
      stop();
      if (my !== token || !back.isConnected) return;
      if (t.err) return fail(t.err);
      if (!t.tabs.length) return fail("Couldn't find the sheet's tabs.");
      const gid = t.tabs[0].gid;
      fillTabs(t.tabs, gid);
      sheetTab(f, gid, my, title, href, c.find);
    }
    show(n);
    return true;
  }

  // A Slack file page (…slack.com/files/U…/F…/report.html) shows HTML as code: the file itself is read with this
  // Chrome's Slack sign-in and shown here. Anything else, or if it can't be read, opens in Slack as before.
  const SLACK_FILE = /^https:\/\/[a-z0-9-]+\.slack\.com\/files\/[A-Z0-9]+\/(F[A-Z0-9]+)\/([^/?#]+)/i;
  const SLACK_SHOWN = /\.(html?|pdf|png|jpe?g|gif|webp|txt|md|csv|json)$/i;
  async function slackOpen(id, name, href) {
    const tip = document.createElement("div");
    tip.className = "rp-view-tip"; tip.setAttribute("role", "status"); tip.textContent = "Opening " + name + "…";
    document.body.appendChild(tip);
    const r = await send({ type: "SLACK_FILE_GET", id }, 60000);
    tip.remove();
    if (r && r.ok && r.b64) {
      const bin = atob(r.b64), u8 = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
      const type = r.type && !/octet-stream/.test(r.type) ? r.type : /\.html?$/i.test(name) ? "text/html" : "";
      if (openBlob(new Blob([u8], { type }), r.name || name)) return;
    }
    wopen.call(window, href, "_blank", "noopener"); // not readable here: Slack's own page
  }
  const normTxt = (x) => String(x || "").toLowerCase().replace(/\s+/g, " ").trim();
  const taskOf = (el) => {
    for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
      // a link to a sheet row not in ClickUp: found by its task name, the newest (lowest) row with it
      if (n.dataset && n.dataset.findName) return { id: "", name: n.dataset.findName, last: true };
      if (n._cuTask && (n._cuTask.id || n._cuTask.name)) return { id: n._cuTask.local ? "" : String(n._cuTask.id || ""), name: String(n._cuTask.name || "") };
      const id = n.dataset && n.dataset.taskId;
      if (id && !n.classList.contains("pcm-chev")) {
        const ch = document.querySelector('.pcm-chev[data-task-id="' + CSS.escape(id) + '"]');
        let r = ch; while (r && !r._cuTask) r = r.parentElement;
        return { id, name: r ? String(r._cuTask.name || "") : "" };
      }
    }
    return null;
  };
  let lastHit = null, lastAt = 0; // what was clicked last, for buttons that open a file from code
  document.addEventListener("click", (e) => { lastHit = e.target; lastAt = Date.now(); }, true);
  const textOf = (a) => (a.textContent || a.title || (a.querySelector("img") && a.querySelector("img").alt) || "").replace(/\s*↗\s*$/, "").trim().slice(0, 140);
  // Plain clicks on these links anywhere on this page open them here. Images next to each other
  // (a task's attachments, a comment's screenshots) open as one set: ‹ › moves between them.
  document.addEventListener("click", (e) => {
    if (e.defaultPrevented || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    const a = e.target.closest && e.target.closest("a[href]");
    if (!a || a.closest("[data-noview], .rp-view") || a.hasAttribute("download")) return;
    const sf = SLACK_FILE.exec(a.href);
    if (sf && SLACK_SHOWN.test(decodeURIComponent(sf[2]))) { e.preventDefault(); slackOpen(sf[1], decodeURIComponent(sf[2]), a.href); return; }
    const f = fileOf(a.href);
    if (!f) return;
    e.preventDefault();
    let list = [{ t: textOf(a), href: a.href, find: taskOf(a) }], at = 0;
    if (isPic(f)) {
      const area = a.closest("[role=dialog], .card, section, li, .panel") || a.parentElement;
      const seen = new Set();
      list = [...area.querySelectorAll("a[href]")].filter((x) => !x.closest("[data-noview]") && isPic(fileOf(x.href)) && !seen.has(x.href) && seen.add(x.href)).map((x) => ({ t: textOf(x), href: x.href }));
      at = Math.max(0, list.findIndex((x) => x.href === a.href));
    }
    open(list, at);
  });
  // Buttons that open a Google file from code (window.open) during a click do the same.
  const wopen = window.open;
  window.open = function (url, ...rest) {
    try {
      const ua = navigator.userActivation, f = fileOf(url);
      if (f && !isPic(f) && (!ua || ua.isActive) && open([{ t: "", href: String(url), find: Date.now() - lastAt < 3000 && lastHit ? taskOf(lastHit) : null }], 0)) return null;
    } catch (e) {}
    return wopen.call(window, url, ...rest);
  };
  // A file kept in the extension or read from a folder: shown here when it's a picture, HTML, PDF or text.
  const openBlob = (blob, name, find) => !!blob && open([{ blob, t: name || "", find: find || (Date.now() - lastAt < 3000 && lastHit ? taskOf(lastHit) : null) }], 0);
  window.PcmViewer = { open, openBlob, fileOf };
})();
