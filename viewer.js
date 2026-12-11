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
    if (SHOT_HOST.test(h.hostname) && h.pathname.length > 2 && !/^\/(?:a|gallery|user|t|search|upload)\//i.test(h.pathname)) return { kind: "shot", page: u, label: h.hostname.replace(/^www\./, "") };
    return null;
  }
  const isPic = (f) => f && (f.kind === "image" || f.kind === "shot");
  const page = (html) => (P().docPage ? P().docPage(html) : String(html || "").replace(/<script\b[\s\S]*?<\/script>/gi, ""));
  const cache = new Map(); // what was read, this page only (reports can be large)
  const keep = (k, v) => { if (cache.size > 12) cache.delete(cache.keys().next().value); cache.set(k, v); return v; };
  const SLOW_MS = 4000; // a Doc still exporting after this shows Google's preview instead

  const css = document.createElement("style");
  css.textContent = `
  .rp-view-back { position: fixed; inset: 0; z-index: 2000; background: rgba(15,15,20,.55); display: flex; align-items: center; justify-content: center; padding: 3vh 3vw; }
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
    list = (list || []).filter((x) => x && fileOf(x.href));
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
    const close = () => { back.remove(); document.removeEventListener("keydown", onKey, true); };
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
    const safe = (html, title) => { const fr = document.createElement("iframe"); fr.srcdoc = html; fr.title = title; fr.setAttribute("sandbox", "allow-popups allow-popups-to-escape-sandbox"); return fr; }; // no scripts; its links open a tab
    const picture = (src, title, fail) => {
      const box = document.createElement("div"); box.className = "pic";
      const img = document.createElement("img"); img.alt = title; img.referrerPolicy = "no-referrer"; img.src = src;
      img.onclick = () => box.classList.toggle("big"); // fit to the window <-> real size
      img.onerror = fail;
      box.appendChild(img); put(box);
    };
    async function sheetTab(f, gid, my, title) {
      const k = f.id + "|" + gid;
      let html = cache.get(k);
      if (!html) {
        msg("Loading…");
        const r = await send({ type: "REPORTS_FETCH", what: "sheet", id: f.id, gid, au: f.au });
        if (my !== token || !back.isConnected) return;
        if (!r.ok) return msg(esc(r.error));
        html = keep(k, page(r.text));
      }
      put(safe(html, title));
    }
    async function show(i) {
      n = Math.max(0, Math.min(list.length - 1, i));
      const c = list[n], f = fileOf(c.href), my = ++token;
      const href = String(c.href).replace(MD_ESC, "$1"); MD_ESC.lastIndex = 0;
      const title = !c.t || /^https?:\/\//.test(c.t) ? (f.kind === "image" || f.kind === "shot" ? "Image" : f.label) : c.t;
      back.querySelector(".tt").innerHTML = esc(title) + (many ? "<small>" + (n + 1) + " of " + list.length + "</small>" : "");
      const op = back.querySelector("[data-open]"); op.href = href; op.textContent = isPic(f) ? "Open ↗" : "Open in " + f.label + " ↗";
      back.querySelector("[data-prev]").disabled = n === 0;
      back.querySelector("[data-next]").disabled = n === list.length - 1;
      sel.hidden = true; sel.onchange = null; mode.hidden = true; mode.onclick = null;
      const fail = (e) => msg(esc(e) + '<br><br><a href="' + esc(href) + '" data-noview target="_blank" rel="noopener">Open it in a new tab ↗</a>');
      if (f.kind === "frame") return put(frame(f.src, title));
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
        const showClean = (html) => { put(safe(html, title)); mode.hidden = false; mode.textContent = "Google's view"; mode.title = "Show it in Google's own preview"; mode.onclick = showGoogle; };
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
      // a sheet: its tabs in the picker, the linked one (else the first) shown
      let tabs = cache.get(f.id + "|tabs");
      if (!tabs) {
        msg("Loading…");
        const r = await send({ type: "REPORTS_FETCH", what: "tabs", id: f.id, au: f.au });
        if (my !== token || !back.isConnected) return;
        if (!r.ok) return fail(r.error);
        tabs = keep(f.id + "|tabs", (P().parseTabs ? P().parseTabs(r.text) : []));
      }
      if (!tabs.length) return fail("Couldn't find the sheet's tabs.");
      const gid = tabs.some((t) => t.gid === f.gid) ? f.gid : tabs[0].gid;
      if (tabs.length > 1) {
        sel.innerHTML = tabs.map((t) => '<option value="' + esc(t.gid) + '"' + (t.gid === gid ? " selected" : "") + ">" + esc(t.name) + "</option>").join("");
        sel.hidden = false;
        sel.onchange = () => sheetTab(f, sel.value, ++token, title);
      }
      sheetTab(f, gid, my, title);
    }
    show(n);
    return true;
  }

  const textOf = (a) => (a.textContent || a.title || (a.querySelector("img") && a.querySelector("img").alt) || "").replace(/\s*↗\s*$/, "").trim().slice(0, 140);
  // Plain clicks on these links anywhere on this page open them here. Images next to each other
  // (a task's attachments, a comment's screenshots) open as one set: ‹ › moves between them.
  document.addEventListener("click", (e) => {
    if (e.defaultPrevented || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    const a = e.target.closest && e.target.closest("a[href]");
    if (!a || a.closest("[data-noview], .rp-view") || a.hasAttribute("download")) return;
    const f = fileOf(a.href);
    if (!f) return;
    e.preventDefault();
    let list = [{ t: textOf(a), href: a.href }], at = 0;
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
      if (f && !isPic(f) && (!ua || ua.isActive) && open([{ t: "", href: String(url) }], 0)) return null;
    } catch (e) {}
    return wopen.call(window, url, ...rest);
  };
  window.PcmViewer = { open, fileOf };
})();
