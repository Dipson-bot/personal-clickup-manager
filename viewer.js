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
    if (m) return { kind: "sheet", id: m[1], gid: (/[#&?]gid=(\d{1,12})/.exec(u) || [])[1] || "", row: Number((/[#&?]range=[A-Z]*(\d{1,7})/i.exec(u) || [])[1]) || 0, to: Number((/[#&?]range=[A-Z]*\d+:[A-Z]*(\d{1,7})/i.exec(u) || [])[1]) || 0, au, label: "Google Sheets" };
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
  // Where Google gives the file itself (Word, Excel, PowerPoint, or as it was uploaded); a form has none.
  function googleFile(f) {
    const au = f.au || (/[?&]authuser=(\d+)/.exec(f.src || "") || [])[1] || "", a = (u) => u + (au ? (u.includes("?") ? "&" : "?") + "authuser=" + au : "");
    if (f.kind === "doc") return a("https://docs.google.com/document/d/" + f.id + "/export?format=docx");
    if (f.kind === "sheet") return a("https://docs.google.com/spreadsheets/d/" + f.id + "/export?format=xlsx");
    let m = /^https:\/\/docs\.google\.com\/presentation\/d\/([^/]+)\/preview/.exec(f.src || "");
    if (m) return a("https://docs.google.com/presentation/d/" + m[1] + "/export/pptx");
    m = /^https:\/\/drive\.google\.com\/file\/d\/([^/]+)\/preview/.exec(f.src || "");
    return m ? a("https://drive.google.com/uc?export=download&id=" + m[1]) : "";
  }
  // The words of a shown page: table rows with tabs (they paste into a sheet's cells), the rest line by line.
  function plainOf(html) {
    const d = new DOMParser().parseFromString(String(html || ""), "text/html");
    d.querySelectorAll("script, style, noscript, template").forEach((x) => x.remove());
    d.querySelectorAll("br").forEach((x) => x.replaceWith("\n"));
    d.querySelectorAll("tr").forEach((r) => { if (r.querySelector("table")) return; r.replaceWith([...r.children].map((c) => c.textContent.replace(/\s+/g, " ").trim()).join("\t") + "\n"); });
    d.querySelectorAll("p, div, li, h1, h2, h3, h4, h5, h6, section, article, pre, blockquote").forEach((x) => x.append("\n"));
    return d.body.textContent.replace(/[ \u00a0]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  }
  const fileName = (t, ext) => { const n = String(t || "file").replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 120) || "file"; return !ext || n.toLowerCase().endsWith("." + ext) || /\.[a-z0-9]{2,5}$/i.test(n) ? n : n + "." + ext; };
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
  // The real sheet, as in Google Sheets and editable with the person's own access, opening at that row.
  const liveSheet = (f, gid, row, to) => "https://docs.google.com/spreadsheets/" + (f.au ? "u/" + f.au + "/" : "") + "d/" + f.id + "/edit?rm=minimal" + (gid ? "#gid=" + gid + (row ? "&range=" + row + ":" + (to || row) : "") : "");
  // The row a task is in, from the tab's page: by its ClickUp Task ID, else its name (last = the lowest one). 0 = not there.
  function rowIn(html, find) {
    const keys = [find.id && String(find.id).toLowerCase(), normTxt(find.name)].filter((k) => k && k.length >= 4), rows = [];
    const txt = (s) => normTxt(s.replace(/<br\s*\/?>/gi, " ").replace(/<[^>]*>/g, "").replace(/&#39;|&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&"));
    for (const tr of String(html || "").match(/<tr\b[^>]*>[\s\S]*?<\/tr>/gi) || []) { const n = Number((/row-header-wrapper[^>]*>\s*(\d+)\s*</i.exec(tr) || [])[1]); if (n) rows.push([n, txt(tr)]); }
    for (const k of keys) { const hit = rows.filter((r) => r[1].includes(k)); if (hit.length) return (find.last ? hit.pop() : hit[0])[0]; }
    return 0;
  }
  const cache = new Map(); // what was read, this page only (reports can be large)
  const keep = (k, v) => { if (cache.size > 12) cache.delete(cache.keys().next().value); cache.set(k, v); return v; };
  const SLOW_MS = 4000; // a Doc still exporting after this shows Google's preview instead

  const css = document.createElement("style");
  css.textContent = `
  .rp-view-tip { position: fixed; left: 50%; bottom: 24px; transform: translateX(-50%); z-index: 2147483601; background: #18181b; color: #fff; padding: 8px 16px; border-radius: 999px; font: 13px system-ui, sans-serif; box-shadow: 0 6px 20px rgba(0,0,0,.25); }
  .rp-view-back { position: fixed; inset: 0; z-index: 2147483600; background: rgba(15,15,20,.55); display: flex; align-items: center; justify-content: center; padding: 2vh 1.5vw; }
  .rp-view { width: min(2000px, 100%); height: 100%; display: flex; flex-direction: column; background: var(--card, #fff); color: var(--text, #18181b); border-radius: 12px; overflow: hidden; box-shadow: 0 20px 60px rgba(0,0,0,.35); }
  .rp-view-top { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 10px 12px; border-bottom: 1px solid var(--border, #e4e4e7); }
  .rp-zoom { display: inline-flex; } .rp-view-top .rp-zoom button { min-width: 30px; border-radius: 0; margin-left: -1px; } .rp-view-top .rp-zoom button:first-child { border-radius: 7px 0 0 7px; margin-left: 0; } .rp-view-top .rp-zoom button:last-child { border-radius: 0 7px 7px 0; } .rp-view-top .rp-zoom [data-z0] { min-width: 54px; }
  .rp-view-top .tt { flex: 1 1 160px; min-width: 0; font-weight: 700; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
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
      '<div class="tt"></div><select data-tabs title="Tab of the sheet" hidden></select><button type="button" data-mode hidden></button>' +
      '<span class="rp-zoom" role="group" aria-label="Zoom" hidden><button type="button" data-zout title="Smaller" aria-label="Zoom out">−</button><button type="button" data-z0 title="Back to normal size">100%</button><button type="button" data-zin title="Bigger" aria-label="Zoom in">+</button></span>' +
      '<button type="button" data-copy hidden>Copy</button><button type="button" data-save hidden>Download</button><a data-open data-noview target="_blank" rel="noopener"></a><button type="button" data-close aria-label="Close" title="Close (Esc)">✕</button></div><div class="msg">Loading…</div></div>';
    document.body.appendChild(back);
    const view = back.querySelector(".rp-view"), sel = back.querySelector("[data-tabs]"), mode = back.querySelector("[data-mode]");
    const many = list.length > 1;
    back.querySelector("[data-prev]").hidden = back.querySelector("[data-next]").hidden = !many;
    let n = Math.max(0, Math.min(list.length - 1, at || 0)), token = 0;
    let sawSheet = false; // a live sheet was open: it may have been edited, so its task is compared again
    const close = () => { back.remove(); if (sawSheet) document.dispatchEvent(new CustomEvent("pcm-sheet-closed")); document.removeEventListener("keydown", onKey, true); window.removeEventListener("message", onFrame); list.forEach((c) => { if (c.blob && c.href) URL.revokeObjectURL(c.href); }); };
    const onKey = (e) => {
      if (!back.isConnected) return document.removeEventListener("keydown", onKey, true);
      if (e.key === "Escape") { e.preventDefault(); e.stopImmediatePropagation(); close(); }
      else if (many && e.key === "ArrowLeft" && !e.target.closest("input,textarea,select")) { if (n > 0) show(n - 1); }
      else if (many && e.key === "ArrowRight" && !e.target.closest("input,textarea,select")) { if (n < list.length - 1) show(n + 1); }
    };
    document.addEventListener("keydown", onKey, true);
    // Esc pressed inside the shown file: that page has the keyboard, so it sends word (frame-esc.js in Google's pages, report-frame.js in a report).
    const onFrame = (e) => {
      if (!back.isConnected) return window.removeEventListener("message", onFrame);
      const fr = view.querySelector("iframe"), d = e.data || {};
      if ((d.pcmFrameEsc && /^https:\/\/(docs|drive)\.google\.com$/.test(e.origin)) || (d.reportFrame === "esc" && fr && e.source === fr.contentWindow)) close();
      if (d.reportFrame === "found" && fr && e.source === fr.contentWindow) foundSay(d.how);
    };
    window.addEventListener("message", onFrame);
    back.addEventListener("click", (e) => { if (e.target === back) close(); });
    back.querySelector("[data-close]").onclick = close;
    back.querySelector("[data-prev]").onclick = () => show(n - 1);
    back.querySelector("[data-next]").onclick = () => show(n + 1);
    // what = what Copy takes: { text }, { html } or { img: its address }; nothing for a page only Google can show.
    const zoomer = back.querySelector(".rp-zoom"), z0 = back.querySelector("[data-z0]"), copyB = back.querySelector("[data-copy]"), saveB = back.querySelector("[data-save]");
    const STEPS = [0.25, 0.33, 0.5, 0.67, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5];
    let zoom = 1, shown = null, save = null; // the page zoom is kept from file to file; a picture starts fitted
    const zoomed = () => { const fr = view.querySelector("iframe"); if (fr) { fr.style.zoom = zoom; z0.textContent = Math.round(zoom * 100) + "%"; } };
    const picSize = () => { const img = view.querySelector(".pic img"); if (img && img.naturalWidth) z0.textContent = Math.round((img.getBoundingClientRect().width / img.naturalWidth) * 100) + "%"; };
    const picZoom = (z) => { const box = view.querySelector(".pic"), img = box.querySelector("img"); box.classList.toggle("big", z != null); img.style.width = z == null ? "" : Math.round(img.naturalWidth * z) + "px"; picSize(); };
    const step = (dir) => {
      const img = view.querySelector(".pic img"), cur = img ? img.getBoundingClientRect().width / (img.naturalWidth || 1) : zoom;
      const to = dir > 0 ? STEPS.find((s) => s > cur + 0.005) : STEPS.filter((s) => s < cur - 0.005).pop();
      if (!to) return;
      if (img) picZoom(to); else { zoom = to; zoomed(); }
    };
    back.querySelector("[data-zin]").onclick = () => step(1);
    back.querySelector("[data-zout]").onclick = () => step(-1);
    z0.onclick = () => { if (view.querySelector(".pic")) picZoom(null); else { zoom = 1; zoomed(); } };
    const put = (node, what) => {
      const o = view.querySelector("iframe, .msg, .pic"); if (o) o.remove(); view.appendChild(node);
      shown = what || null; copyB.hidden = !shown;
      copyB.title = shown && shown.img ? "Copy the picture, ready to paste" : "Copy everything shown here";
      zoomer.hidden = node.className === "msg" || !!node._ownZoom; // a PDF has its own zoom
      z0.title = node.className === "pic" ? "Fit to the window" : "Back to normal size";
      zoomed();
    };
    const said = (b, t, name) => { b.disabled = false; b.textContent = t; clearTimeout(b._t); b._t = setTimeout(() => { b.textContent = name; }, 2200); };
    const bytes = async (src) => { const r = await fetch(src, /^blob:/.test(src) ? {} : { credentials: "include" }); if (!r.ok) throw new Error("The file answered " + r.status); return r.blob(); };
    const png = async (src) => {
      const u = URL.createObjectURL(await bytes(src));
      try {
        const img = new Image(); img.src = u; await img.decode();
        const cv = document.createElement("canvas"); cv.width = img.naturalWidth; cv.height = img.naturalHeight; cv.getContext("2d").drawImage(img, 0, 0);
        return await new Promise((ok, no) => cv.toBlob((b) => (b ? ok(b) : no(new Error("no picture"))), "image/png"));
      } finally { URL.revokeObjectURL(u); }
    };
    copyB.onclick = async () => {
      const w = shown; if (!w) return;
      copyB.disabled = true; copyB.textContent = "Copying…";
      try {
        if (w.img) await navigator.clipboard.write([new ClipboardItem({ "image/png": png(w.img) })]);
        else if (w.html != null) await navigator.clipboard.write([new ClipboardItem({ "text/plain": new Blob([plainOf(w.html)], { type: "text/plain" }), "text/html": new Blob([w.html.replace(/<script\b[\s\S]*?<\/script>/gi, "")], { type: "text/html" }) })]);
        else await navigator.clipboard.writeText(w.text);
        said(copyB, "Copied ✓", "Copy");
      } catch (e) { said(copyB, "Couldn't copy", "Copy"); }
    };
    const give = (href, name) => { const a = document.createElement("a"); a.href = href; if (name) a.download = name; else { a.target = "_blank"; a.rel = "noopener"; } a.dataset.noview = ""; document.body.appendChild(a); a.click(); a.remove(); };
    saveB.onclick = async () => {
      const s = save; if (!s) return;
      if (s.go) { give(s.go); return said(saveB, "Google is sending it…", "Download"); }
      saveB.disabled = true; saveB.textContent = "Downloading…";
      try {
        const b = s.blob || await bytes(s.src || shown.img), u = URL.createObjectURL(b);
        give(u, fileName(s.name, ((b.type || "").split(/[/;+]/)[1] || "").replace("jpeg", "jpg").replace("plain", "txt").replace("octet-stream", "")));
        setTimeout(() => URL.revokeObjectURL(u), 60000);
        said(saveB, "Downloaded ✓", "Download");
      } catch (e) { said(saveB, "Couldn't download", "Download"); }
    };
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
    const live = (html, title, find) => {
      const fr = document.createElement("iframe"); fr.title = title;
      fr.setAttribute("sandbox", "allow-scripts allow-popups allow-popups-to-escape-sandbox allow-modals");
      const doc = linkFix(html, true);
      const got = (e) => { if (e.source === fr.contentWindow && e.data && e.data.reportFrame === "ready") { window.removeEventListener("message", got); fr.contentWindow.postMessage({ html: doc, ...(find ? { find: { texts: find.texts || [find.name], parent: find.parent || "" } } : {}) }, "*"); } };
      window.addEventListener("message", got);
      fr.src = SANDBOX;
      return fr;
    };
    const safe = (html, title, find) => { if (SANDBOX && /<script\b/i.test(html)) return live(html, title, find); const fr = document.createElement("iframe"); fr.srcdoc = linkFix(html); fr.title = title; fr.setAttribute("sandbox", "allow-popups allow-popups-to-escape-sandbox allow-same-origin"); fr.onload = () => { try { fr.contentWindow.addEventListener("keydown", onKey, true); } catch (e) {} if (find) mark(fr, find); }; return fr; }; // no scripts (same origin only to find the task and to hear Esc); its links open a tab
    // Opened from a task: its row (What's Next: the ClickUp Task ID, else the name) or paragraph is scrolled to and lit up.
    const foundSay = (how) => {
      const tt = back.querySelector(".tt"), note = document.createElement("small"); tt.querySelectorAll(".rp-find").forEach((x) => x.remove()); note.className = "rp-find";
      note.textContent = how === "part" ? "· highlighted below" : how === "none" ? "· Google's preview can't jump to the item, use Ctrl+F" : how === "section" ? "· its section is highlighted (the item's own words aren't in here)" : "· not found in this file"; tt.appendChild(note);
    };
    const mark = (fr, find) => {
      let d; try { d = fr.contentDocument; } catch (e) { return; }
      if (!d || !d.body) return;
      if (find.texts && window.PcmFileFind) return foundSay(window.PcmFileFind.light(d, find));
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
      img.onclick = () => picZoom(box.classList.contains("big") ? null : 1); // fit to the window <-> real size
      img.onload = picSize;
      img.onerror = fail;
      box.appendChild(img); put(box, { img: src });
      if (img.complete) picSize();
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
      put(safe(html, title, find), { html });
    }
    async function show(i) {
      n = Math.max(0, Math.min(list.length - 1, i));
      const c = list[n]; let my = ++token;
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
      shown = null; copyB.hidden = zoomer.hidden = true;
      const go = googleFile(f), last = (() => { try { return decodeURIComponent(new URL(href).pathname.split("/").pop()); } catch (e) { return ""; } })();
      save = c.blob ? { blob: c.blob, name: c.t || "file" } : go ? { go } : f.kind === "image" || f.kind === "html" ? { src: f.src, name: last || title } : f.kind === "shot" ? { name: title } : null;
      saveB.hidden = !save;
      saveB.title = f.kind === "doc" ? "Download it as a Word file" : f.kind === "sheet" ? "Download the whole sheet as an Excel file" : "Save this file on your computer";
      const fail = (e) => msg(esc(e) + '<br><br><a href="' + esc(href) + '" data-noview target="_blank" rel="noopener">Open it in a new tab ↗</a>');
      if (f.kind === "frame") { put(frame(f.src, title)); if (c.find && c.find.texts) foundSay("none"); return; }
      if (f.kind === "b-image") return picture(href, title, () => my === token && fail("The image couldn't be shown here."));
      if (f.kind === "b-pdf") { const fr = frame(href, title); fr._ownZoom = true; return put(fr); }
      if (f.kind === "b-html" || f.kind === "b-text") { const tx = await c.blob.text(); if (my !== token || !back.isConnected) return; return put(safe(f.kind === "b-html" ? tx : '<pre style="white-space:pre-wrap;font:13px/1.5 ui-monospace,monospace;margin:16px">' + esc(tx) + "</pre>", title, c.find), f.kind === "b-html" ? { html: tx } : { text: tx }); }
      if (f.kind === "html") {
        // read with this page (the extension may read any site), shown without its scripts; links and pictures resolve against the file
        let html = cache.get("html|" + href);
        if (!html) {
          msg("Loading…");
          try { const r = await fetch(href, { credentials: "include" }); if (!r.ok) throw new Error("The file answered " + r.status + "."); html = keep("html|" + href, await r.text()); }
          catch (e) { if (my === token && back.isConnected) fail(String((e && e.message) || e)); return; }
          if (my !== token || !back.isConnected) return;
        }
        return put(safe('<base href="' + esc(href) + '" target="_blank">' + html, title, c.find), { html });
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
        const showClean = (html) => { put(safe(html, title, c.find), { html }); mode.hidden = false; mode.textContent = "Google's view"; mode.title = "Show it in Google's own preview"; mode.onclick = showGoogle; };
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
        if (slow && !(c.find && c.find.texts)) { mode.hidden = false; return; } // already showing Google's view: the clean copy is one click away
        return showClean(cache.get(k));
      }
      // A sheet: the live one first. The plain table (lighter, needs no edit access) is one click away; the last choice is kept.
      const plainFirst = (() => { try { return localStorage.getItem("pcmSheetView") === "plain"; } catch (e) { return false; } })();
      const pickView = (v) => { try { localStorage.setItem("pcmSheetView", v); } catch (e) {} };
      const getTabs = async () => {
        let tabs = cache.get(f.id + "|tabs");
        if (tabs) return { tabs };
        const r = await send({ type: "REPORTS_FETCH", what: "tabs", id: f.id, au: f.au }, 180000);
        if (!r.ok) return { err: r.error };
        return { tabs: keep(f.id + "|tabs", (P().parseTabs ? P().parseTabs(r.text) : [])) };
      };
      const showLive = () => {
        const my2 = ++token, fr = frame(liveSheet(f, f.gid, f.row, f.to), title); sawSheet = true; sel.hidden = true; put(fr);
        const at = (n, to) => { if (/#gid=/.test(href)) op.href = href.replace(/&range=[^&]*/, "") + "&range=" + n + ":" + (to || n); const s = document.createElement("small"); s.className = "rp-find"; s.textContent = to > n ? "· rows " + n + "-" + to : "· row " + n; back.querySelectorAll(".tt .rp-find").forEach((x) => x.remove()); back.querySelector(".tt").appendChild(s); };
        mode.hidden = false; mode.textContent = "Plain table"; mode.title = "Lighter, read only. Use it if Google asks you to sign in or to request access"; mode.onclick = () => { pickView("plain"); showPlain(); };
        if (f.row) return at(f.row, f.to);
        if (f.gid && c.find) send({ type: "REPORTS_FETCH", what: "sheet", id: f.id, gid: f.gid, au: f.au }, 180000).then((r) => {
          if (my2 !== token || !back.isConnected || !r.ok) return;
          const n = rowIn(r.text, c.find); if (n) { fr.src = liveSheet(f, f.gid, n); at(n); } else if (c.find.texts) foundSay("");
        });
        // No tab in the link: the tab the item was read from (by name), else the first few.
        else if (c.find && c.find.texts) (async () => {
          const t = await getTabs(), tabs = [...(t.tabs || [])].sort((a, b) => (b.name === c.find.tab) - (a.name === c.find.tab)).slice(0, 4);
          for (const x of tabs) {
            const r = await send({ type: "REPORTS_FETCH", what: "sheet", id: f.id, gid: x.gid, au: f.au }, 180000);
            if (my2 !== token || !back.isConnected) return;
            const n = r.ok && rowIn(r.text, c.find); if (n) { fr.src = liveSheet(f, x.gid, n); at(n); return; }
          }
          if (my2 === token && back.isConnected) foundSay("");
        })();
      };
      const showPlain = () => { my = ++token; back.querySelectorAll(".tt .rp-find").forEach((x) => x.remove()); mode.hidden = false; mode.textContent = "Live sheet"; mode.title = "The real Google Sheet, which you can edit here"; mode.onclick = () => { pickView("live"); showLive(); }; return plain(); };
      const plain = async () => {
      // the linked tab (#gid=) loads at once; the tab list fills the picker when it comes.
      const fillTabs = (tabs, gid) => {
        if (tabs.length < 2 || my !== token) return;
        sel.innerHTML = tabs.map((t) => '<option value="' + esc(t.gid) + '"' + (t.gid === gid ? " selected" : "") + ">" + esc(t.name) + "</option>").join("");
        sel.hidden = false;
        sel.onchange = () => sheetTab(f, sel.value, ++token, title, href, c.find);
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
      };
      return plainFirst ? showPlain() : showLive();
    }
    show(n);
    return true;
  }

  // A Slack file page (…slack.com/files/U…/F…/report.html) shows HTML as code: the file itself is read with this
  // Chrome's Slack sign-in and shown here. Anything else, or if it can't be read, opens in Slack as before.
  const SLACK_FILE = /^https:\/\/[a-z0-9-]+\.slack\.com\/files\/[A-Z0-9]+\/(F[A-Z0-9]+)\/([^/?#]+)/i;
  const SLACK_SHOWN = /\.(html?|pdf|png|jpe?g|gif|webp|txt|md|csv|json)$/i;
  async function slackOpen(id, name, href, find, kept) {
    const tip = document.createElement("div");
    tip.className = "rp-view-tip"; tip.setAttribute("role", "status"); tip.textContent = "Opening " + name + "…";
    document.body.appendChild(tip);
    const r = await send({ type: "SLACK_FILE_GET", id }, 60000);
    tip.remove();
    if (r && r.ok && r.b64) {
      const bin = atob(r.b64), u8 = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
      const type = r.type && !/octet-stream/.test(r.type) ? r.type : /\.html?$/i.test(name) ? "text/html" : "";
      if (openBlob(new Blob([u8], { type }), r.name || name, find)) return;
    }
    if (kept && await kept()) return;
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
  // A link opened at one item (find: { name, texts, parent, tab }). html() = the copy kept in the extension, shown when the
  // file itself can't be read here: Google's preview of a Drive file can't be searched, and Slack may not answer.
  const openAt = async (href, name, find, html) => {
    const kept = async () => { const t = html ? await html() : ""; return !!t && openBlob(new Blob([t], { type: "text/html" }), name, find); };
    const sf = SLACK_FILE.exec(href); if (sf && SLACK_SHOWN.test(decodeURIComponent(sf[2]))) return slackOpen(sf[1], decodeURIComponent(sf[2]), href, find, kept);
    const f = fileOf(href); if ((!f || f.kind === "frame") && await kept()) return;
    if (!f || !open([{ t: name || "", href, find }], 0)) wopen.call(window, href, "_blank", "noopener");
  };
  window.PcmViewer = { open, openBlob, openAt, fileOf };
})();
