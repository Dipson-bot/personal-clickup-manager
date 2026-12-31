// Help & issues (Options > Help & issues) and Admin > Team hub.
// Talks to the admin's Google Apps Script through the background ("HUB"
// messages), which adds this install's id, the ClickUp name/photo and, for the
// admin, the admin key. Names and photos come only from ClickUp.
(function () {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const send = (msg) => new Promise((res) => { try { chrome.runtime.sendMessage(msg, (r) => { void chrome.runtime.lastError; res(r || { ok: false, error: "No answer from the extension." }); }); } catch (e) { res({ ok: false, error: String(e) }); } });
  const hub = (action, payload, admin) => send({ type: "HUB", action, payload: payload || {}, admin: !!admin });
  const VERSION = chrome.runtime.getManifest().version;
  const cmpV = (a, b) => { const x = String(a).split(".").map(Number), y = String(b).split(".").map(Number); for (let i = 0; i < 4; i++) { const d = (x[i] || 0) - (y[i] || 0); if (d) return d; } return 0; };
  const ago = (ms) => { const s = Math.max(0, (Date.now() - ms) / 1000); if (s < 60) return "just now"; if (s < 3600) return Math.round(s / 60) + " min ago"; if (s < 86400) return Math.round(s / 3600) + " h ago"; if (s < 7 * 86400) return Math.round(s / 86400) + " d ago"; return new Date(ms).toLocaleDateString([], { month: "short", day: "numeric" }); };
  const MAX_FILES = 8, MAX_TOTAL = 20 * 1048576;

  const css = document.createElement("style");
  css.textContent = `
    .hb-bar { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; margin: 4px 0 10px; }
    .hb-bar input[type=search] { flex: 1; min-width: 180px; }
    .hb-chip { font: inherit; font-size: 12px; padding: 3px 10px; border-radius: 99px; border: 1px solid var(--border); background: var(--bg2); color: var(--text); cursor: pointer; }
    .hb-chip.on { border-color: var(--indigo); color: var(--indigo); background: rgba(99,102,241,.12); }
    .hb-row { display: flex; gap: 10px; align-items: flex-start; padding: 9px 6px; border-top: 1px solid var(--border); cursor: pointer; border-radius: 8px; }
    .hb-row:hover { background: var(--bg2); }
    .hb-dot { width: 9px; height: 9px; border-radius: 50%; margin-top: 5px; flex: none; background: #f59e0b; }
    .hb-dot.resolved { background: #16a34a; }
    .hb-row .hb-t { flex: 1; min-width: 0; }
    .hb-row .hb-title { font-weight: 600; overflow-wrap: anywhere; }
    .hb-sub { font-size: 11.5px; color: var(--muted); margin-top: 2px; display: flex; flex-wrap: wrap; gap: 4px 10px; }
    .hb-badge { font-size: 10.5px; font-weight: 700; padding: 1px 7px; border-radius: 99px; background: rgba(22,163,74,.14); color: #16a34a; }
    .hb-badge.admin { background: rgba(99,102,241,.14); color: var(--indigo); }
    .hb-badge.warn { background: rgba(245,158,11,.16); color: #b45309; }
    .hb-empty { color: var(--muted); font-style: italic; padding: 10px 4px; }
    .hb-form { display: flex; flex-direction: column; gap: 8px; padding: 10px; border: 1px solid var(--border); border-radius: 10px; margin: 6px 0 12px; background: var(--card); }
    .hb-form textarea { min-height: 90px; resize: vertical; font: inherit; }
    .hb-form.over, .hb-reply.over { outline: 2px dashed var(--indigo); outline-offset: 3px; }
    .hb-files { display: flex; flex-wrap: wrap; gap: 5px; }
    .hb-file { display: inline-flex; align-items: center; gap: 4px; font-size: 11.5px; padding: 2px 4px 2px 8px; border: 1px solid var(--border); border-radius: 99px; background: var(--bg2); max-width: 100%; }
    .hb-file span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 180px; }
    .hb-file button { border: 0; background: none; color: var(--muted); cursor: pointer; padding: 0 3px; }
    .hb-foot { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .hb-foot .hb-msg { flex: 1; font-size: 12px; color: var(--muted); }
    .hb-msg.err { color: var(--red, #dc2626); }
    .hb-similar { font-size: 12px; }
    .hb-similar .hb-row { padding: 5px 6px; }
    .hb-head { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; margin-bottom: 6px; }
    .hb-head h3 { margin: 0; font-size: 15px; flex: 1; min-width: 200px; overflow-wrap: anywhere; }
    .hb-acts { display: flex; gap: 6px; flex-wrap: wrap; margin: 6px 0 10px; }
    .hb-mini + .hb-mini { margin-left: 4px; } /* a row of small buttons never glued together */
    .hb-acts button, .hb-mini { font: inherit; font-size: 11.5px; padding: 3px 9px; border-radius: 7px; border: 1px solid var(--border); background: var(--bg2); color: var(--text); cursor: pointer; }
    .hb-role { font-size: 11.5px; color: var(--muted); }
    .hb-users.hb-norole .c-role, .hb-users.hb-noperf .c-perf { display: none; }
    .hb-score { font-size: 15px; font-variant-numeric: tabular-nums; margin-right: 6px; }
    .hb-sub { color: var(--muted); font-size: 10.5px; white-space: nowrap; }
    .hb-hc { display: inline-block; margin: 1px 3px 1px 0; padding: 0 6px; border-radius: 999px; font-size: 10.5px; background: var(--bg2); color: var(--muted); white-space: nowrap; }
    .hb-hc.bad { background: rgba(220,38,38,.12); color: #b91c1c; font-weight: 600; }
    .hb-role.adm { color: var(--indigo, #6366f1); font-weight: 700; }
    .hb-rolesel { font: inherit; font-size: 11.5px; padding: 2px 6px; width: auto; }
    .hb-msgs { display: flex; flex-direction: column; gap: 12px; margin: 8px 0 12px; }
    .hb-m { display: flex; gap: 10px; }
    .hb-avw { position: relative; display: inline-block; line-height: 0; }
    .hb-avw.hb-click, .hb-uname.hb-click { cursor: pointer; }
    .hb-uname.hb-click:hover { color: var(--indigo, #6366f1); text-decoration: underline; }
    .hb-dayback { position: fixed; inset: 0; z-index: 2147482999; background: rgba(10, 12, 16, .35); backdrop-filter: blur(2px); }
    .hb-daypop .dweek { margin-top: 14px; padding-top: 12px; border-top: 1px solid var(--border); }
    .hb-daypop .dbtn { margin-top: 6px; padding: 7px 14px; border-radius: 9px; border: 1px solid var(--border); background: var(--card); color: var(--text); font-weight: 600; cursor: pointer; }
    .hb-daypop .dwh { margin: 12px 0 4px; font-size: 12px; font-weight: 700; text-transform: uppercase; letter-spacing: .04em; color: var(--muted); }
    .hb-daypop .dwh.od { color: var(--red); }
    .hb-daypop .dwt { display: grid; grid-template-columns: auto 1fr auto; align-items: center; gap: 2px 10px; padding: 7px 10px; border-radius: 9px; }
    .hb-daypop .dwt > .dsub { grid-column: 2 / 4; }
    .hb-daypop .dwf { display: flex; flex-wrap: wrap; gap: 6px; margin: 8px 0; }
    .hb-daypop .dwfb { border: 1px solid var(--border); background: var(--card); color: var(--text); border-radius: 999px; padding: 4px 11px; font-size: 12px; cursor: pointer; }
    .hb-daypop .dwfb.on { background: var(--indigo); border-color: var(--indigo); color: #fff; }
    .hb-daypop .dws { font-size: 10.5px; font-weight: 700; text-transform: uppercase; padding: 2px 7px; border-radius: 6px; background: color-mix(in srgb, var(--muted) 16%, transparent); color: var(--muted); white-space: nowrap; }
    .hb-daypop .dws.prog { background: color-mix(in srgb, var(--indigo) 16%, transparent); color: var(--indigo); }
    .hb-daypop .dws.rev { background: color-mix(in srgb, var(--amber) 18%, transparent); color: var(--amber); }
    .hb-daypop .dws.blk { background: color-mix(in srgb, var(--red) 16%, transparent); color: var(--red); }
    .hb-daypop .dws.done { background: color-mix(in srgb, var(--green) 16%, transparent); color: var(--green); }
    .hb-daypop .dwtm { font-size: 12px; font-variant-numeric: tabular-nums; color: var(--muted); white-space: nowrap; }
    .hb-daypop .dwtm.over { color: var(--red); font-weight: 600; }
    .hb-daypop .dwt:hover { background: color-mix(in srgb, var(--text) 5%, transparent); }
    .hb-daypop .dwt a { color: var(--text); font-weight: 600; text-decoration: none; }
    .hb-daypop .dwt a:hover { text-decoration: underline; }
    .hb-daypop { left: 50% !important; top: 50% !important; transform: translate(-50%, -50%); width: min(720px, calc(100vw - 32px)) !important; max-height: min(86vh, 900px); overflow: auto; padding: 20px 24px !important; font-size: 13.5px; }
    .hb-daypop { position: fixed; z-index: 2147483000; width: 320px; max-width: calc(100vw - 24px); box-sizing: border-box; padding: 14px 16px; border-radius: 14px; border: 1px solid var(--border); background: var(--card, #fff); color: var(--text); box-shadow: 0 16px 40px rgba(0,0,0,.24); font-size: 12.5px; }
    .hb-daypop .dh { display: flex; align-items: center; gap: 10px; margin-bottom: 10px; }
    .hb-daypop .dh b { font-size: 14px; }
    .hb-daypop .dh .sp { flex: 1; }
    .hb-daypop .dx { border: 0; background: none; color: var(--muted); cursor: pointer; font-size: 13px; }
    .hb-daypop .dsub { color: var(--muted); font-size: 11.5px; }
    .hb-daypop .drun { padding: 8px 10px; border-radius: 9px; background: color-mix(in srgb, #22c55e 12%, var(--card, #fff)); border: 1px solid color-mix(in srgb, #22c55e 35%, transparent); margin-bottom: 10px; line-height: 1.45; }
    .hb-daypop .drun a { color: var(--text); font-weight: 600; }
    .hb-daypop .drun .dclient { display: inline-block; margin-left: 2px; padding: 0 7px; border-radius: 999px; font-size: 11px; font-weight: 600; white-space: nowrap; vertical-align: 1px; color: var(--text); background: var(--card, #fff); border: 1px solid var(--border); }
    .hb-daypop .drun.none { background: var(--bg2); border-color: var(--border); color: var(--muted); }
    .hb-daypop .dsec { margin-top: 8px; padding-top: 8px; border-top: 1px dashed var(--border); }
    .hb-daypop .dsec:first-of-type { border-top: 0; }
    .hb-daypop .dt { display: flex; align-items: baseline; gap: 6px; margin-bottom: 4px; }
    .hb-daypop .dt b { font-size: 13px; white-space: nowrap; }
    .hb-daypop .dt .dsub { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .hb-daypop .dt .chip { white-space: nowrap; flex: none; }
    .hb-daypop .dt .chip { margin-left: auto; font-size: 11px; font-weight: 700; padding: 2px 8px; border-radius: 999px; background: rgba(217,119,6,.13); color: var(--amber, #b45309); }
    .hb-daypop .dt .chip.met { background: rgba(22,163,74,.13); color: var(--green, #16a34a); }
    .hb-daypop .dl { display: flex; justify-content: space-between; font-size: 11.5px; margin-top: 6px; }
    .hb-daypop .db { height: 8px; border-radius: 6px; background: var(--bg2, #e5e7eb); overflow: hidden; margin-top: 3px; }
    .hb-daypop .db i { display: block; height: 100%; border-radius: 6px; background: #d97706; }
    .hb-daypop .db.trk i { background: #3b82f6; }
    .hb-daypop .db i.met { background: #16a34a; }
    .hb-dot { position: absolute; right: -1px; bottom: -1px; width: 10px; height: 10px; border-radius: 50%; border: 2px solid var(--card, #fff); box-sizing: content-box; }
    .hb-dot.on { background: #22c55e; }
    .hb-dot.away { background: #eab308; }
    .hb-dot.off { background: #9ca3af; }
    .hb-dot.leave { background: #8b5cf6; }
    .hb-leave { color: #7c3aed; font-weight: 600; }
    html[data-theme="dark"] .hb-leave { color: #a78bfa; }
    .hb-act-on { color: #16a34a; font-weight: 700; }
    html[data-theme="dark"] .hb-act-on { color: #4ade80; }
    .hb-av { width: 30px; height: 30px; border-radius: 50%; flex: none; object-fit: cover; display: grid; place-items: center; font: 700 11px sans-serif; color: #fff; background: #6366f1; overflow: hidden; }
    .hb-m .hb-b { flex: 1; min-width: 0; }
    .hb-m .hb-who { font-size: 12px; display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
    .hb-m .hb-who b { font-weight: 700; }
    .hb-m .hb-who span { color: var(--muted); font-size: 11px; }
    .hb-m .hb-text { white-space: pre-wrap; overflow-wrap: anywhere; line-height: 1.5; margin-top: 2px; }
    .hb-m .hb-text a { color: var(--indigo); }
    .hb-m.admin .hb-b { background: rgba(99,102,241,.07); border-radius: 8px; padding: 6px 8px; }
    .hb-thumbs { display: flex; gap: 6px; flex-wrap: wrap; margin-top: 6px; }
    .hb-thumbs img { max-width: 220px; max-height: 160px; border-radius: 6px; border: 1px solid var(--border); }
    .hb-m .hb-ops { display: flex; gap: 6px; margin-top: 4px; flex-wrap: wrap; }
    .hb-m .hb-ops button { font: inherit; font-size: 11px; border: 0; background: none; color: var(--muted); cursor: pointer; padding: 0; text-decoration: underline; }
    .hb-reply { display: flex; flex-direction: column; gap: 6px; }
    .hb-reply textarea { min-height: 70px; resize: vertical; font: inherit; }
    .hb-users { width: 100%; border-collapse: collapse; font-size: 12.5px; margin-top: 8px; }
    .hb-users td, .hb-users th { padding: 6px 6px; border-top: 1px solid var(--border); text-align: left; vertical-align: middle; }
    .hb-users th { font-size: 11px; color: var(--muted); text-transform: uppercase; letter-spacing: .04em; border-top: 0; }
    .hb-stats { display: flex; gap: 14px; flex-wrap: wrap; margin: 6px 0; font-size: 13px; }
    .hb-stats b { font-size: 18px; margin-right: 4px; }
    .hb-quote { font-size: 11.5px; color: var(--muted); border-left: 3px solid var(--border); padding: 2px 8px; margin: 3px 0; overflow: hidden; text-overflow: ellipsis; }
    .hb-quote b { color: var(--text); font-weight: 600; }
    .hb-rx { display: flex; gap: 5px; flex-wrap: wrap; align-items: center; margin-top: 5px; }
    .hb-rxc { font: inherit; font-size: 12px; padding: 1px 8px; border-radius: 99px; border: 1px solid var(--border); background: var(--bg2); color: var(--text); cursor: pointer; }
    .hb-rxc.on { border-color: var(--indigo); background: rgba(99,102,241,.14); }
    .hb-rxc.add { color: var(--muted); }
    .hb-rxpick { display: inline-flex; gap: 2px; padding: 2px 4px; border: 1px solid var(--border); border-radius: 99px; background: var(--card); }
    .hb-rxpick button { border: 0; background: none; font-size: 15px; cursor: pointer; padding: 1px 3px; border-radius: 6px; }
    .hb-rxpick button:hover { background: var(--bg2); }
  `;
  document.head.appendChild(css);

  function avatar(p) {
    if (p && /^https:\/\//.test(p.avatar || "")) {
      const i = el("img", "hb-av"); i.src = p.avatar; i.alt = ""; i.referrerPolicy = "no-referrer";
      i.onerror = () => i.replaceWith(initialsAv(p));
      return i;
    }
    return initialsAv(p);
  }
  function initialsAv(p) {
    const d = el("div", "hb-av", String((p && (p.initials || p.name)) || "?").slice(0, 2).toUpperCase());
    if (p && /^#[0-9a-f]{3,8}$/i.test(p.color || "")) d.style.background = p.color;
    return d;
  }
  function linkify(node, text) {
    const re = /https?:\/\/[^\s<>"']+/g;
    let last = 0, m;
    while ((m = re.exec(text))) {
      node.append(text.slice(last, m.index));
      const a = el("a", "", m[0]); a.href = m[0]; a.target = "_blank"; a.rel = "noopener";
      node.appendChild(a);
      last = m.index + m[0].length;
    }
    node.append(text.slice(last));
  }
  // Screenshots / files for a post: paste, drop or 📎.
  function fileBox(root, onChange) {
    const files = [];
    const box = el("div", "hb-files");
    const inp = el("input"); inp.type = "file"; inp.multiple = true; inp.hidden = true;
    const add = el("button", "hb-mini", "📎 Attach"); add.type = "button";
    add.title = "Attach screenshots or files (or paste a screenshot with Ctrl+V, or drop files here)";
    const paint = () => {
      box.textContent = "";
      files.forEach((f, i) => {
        const c = el("span", "hb-file"); c.appendChild(el("span", "", f.name));
        const x = el("button", "", "✕"); x.type = "button"; x.onclick = () => { files.splice(i, 1); paint(); };
        c.appendChild(x); box.appendChild(c);
      });
      box.appendChild(add);
      if (onChange) onChange();
    };
    const take = (list, say) => {
      for (const f of [...list]) {
        if (files.length >= MAX_FILES) { say && say("Up to " + MAX_FILES + " files.", true); break; }
        if (files.reduce((n, x) => n + x.size, 0) + f.size > MAX_TOTAL) { say && say("Files are limited to 20 MB in total.", true); break; }
        const d = new Date(), p2 = (n) => String(n).padStart(2, "0");
        const name = f.name && f.name !== "image.png" ? f.name : "screenshot-" + d.getFullYear() + p2(d.getMonth() + 1) + p2(d.getDate()) + "-" + p2(d.getHours()) + p2(d.getMinutes()) + p2(d.getSeconds()) + ".png";
        files.push({ name, type: f.type || "application/octet-stream", size: f.size, file: f });
      }
      paint();
    };
    add.onclick = () => inp.click();
    inp.onchange = () => { take(inp.files || []); inp.value = ""; };
    root.addEventListener("paste", (e) => { const fl = [...((e.clipboardData && e.clipboardData.files) || [])]; if (fl.length) { e.preventDefault(); take(fl); } });
    root.addEventListener("dragover", (e) => { e.preventDefault(); root.classList.add("over"); });
    root.addEventListener("dragleave", () => root.classList.remove("over"));
    root.addEventListener("drop", (e) => { e.preventDefault(); root.classList.remove("over"); take((e.dataTransfer && e.dataTransfer.files) || []); });
    paint();
    const encode = () => Promise.all(files.map((f) => new Promise((ok) => { const r = new FileReader(); r.onload = () => ok({ name: f.name, type: f.type, b64: String(r.result || "").split(",")[1] || "" }); r.onerror = () => ok(null); r.readAsDataURL(f.file); }))).then((a) => a.filter(Boolean));
    return { box, input: inp, files, encode, clear: () => { files.length = 0; paint(); } };
  }

  // ---------- Help & issues tab ----------
  // What's on screen stays while fresh data loads ("Updating…" next to it);
  // only the parts that changed are redrawn, so the list never blinks and a
  // reply being typed is never lost.
  const REACTIONS = ["👍", "❤️", "😂", "🎉", "😮", "🙏", "✅", "👀"];
  let info = null, threads = null, filter = "open", openId = "", timer = null, adminMode = false;
  const cache = {}; // thread id -> { thread, messages }
  let view = null; // { kind: "list" | "thread", id, parts... }
  const panel = () => $("hubPanel");
  async function start() {
    if (!panel()) return;
    info = await send({ type: "HUB_INFO" });
    adminMode = !!(info && info.adminKey) && !document.body.classList.contains("no-admin");
    try { const t = new URLSearchParams(location.search).get("thread"); if (t) openId = t; } catch (e) {}
    view = null;
    render();
  }
  function render() {
    const root = panel();
    if (!root) return;
    if (!info || !info.url) {
      root.textContent = ""; view = null;
      root.appendChild(el("p", "hint", "Help & issues isn't set up yet. Your admin turns it on in Admin > Team hub; after that, this tab lists everyone's reported issues and lets you post your own."));
      return;
    }
    if (!info.profile) { root.textContent = ""; view = null; root.appendChild(el("p", "hint", "Connect ClickUp first (ClickUp setup): your name and photo here come from your ClickUp account.")); return; }
    if (openId) showThread(root); else showList(root);
  }
  const status = (t) => { if (view && view.status) view.status.textContent = t || ""; };

  // ----- list -----
  function showList(root) {
    if (!view || view.kind !== "list") {
      root.textContent = "";
      clearTimeout(timer);
      view = { kind: "list" };
      if (info.me && info.me.state === "banned") root.appendChild(el("p", "hb-msg err", "Your admin has turned off posting for this computer."));
      root.appendChild(el("p", "hint", "Report a problem or ask a question. Look first: someone may already have reported it - then press Me too and you'll be told when it's fixed. Your name and photo come from ClickUp; your admin also sees your extension version and when you last used it."));
      const bar = el("div", "hb-bar");
      const q = el("input"); q.type = "search"; q.placeholder = "Search issues…";
      bar.appendChild(q);
      const chips = [];
      for (const [k, l] of [["open", "Open"], ["resolved", "Resolved"], ["mine", "Mine"], ["all", "All"]]) {
        const c = el("button", "hb-chip" + (filter === k ? " on" : ""), l); c.type = "button";
        c.onclick = () => { filter = k; chips.forEach((x) => x.classList.toggle("on", x === c)); paintList(); };
        chips.push(c); bar.appendChild(c);
      }
      const nb = el("button", "primary", "+ New issue"); nb.type = "button";
      bar.appendChild(nb);
      const st = el("span", "hint"); st.style.marginLeft = "4px";
      bar.appendChild(st);
      root.appendChild(bar);
      const formBox = el("div"), listBox = el("div");
      root.append(formBox, listBox);
      Object.assign(view, { q, formBox, listBox, status: st });
      q.oninput = paintList;
      nb.onclick = () => { formBox.textContent = ""; formBox.appendChild(newIssueForm(q.value.trim(), () => { formBox.textContent = ""; })); };
    }
    paintList();
    refreshList();
  }
  async function refreshList() {
    status("Updating…");
    const r = await hub("threads", {}, adminMode);
    if (!view || view.kind !== "list") return;
    status("");
    if (r && r.ok) { threads = r.threads || []; paintList(); }
    else if (!threads) { view.listBox.textContent = ""; view.listBox.appendChild(el("div", "hb-msg err", (r && r.error) || "Couldn't load the issues.")); }
    else status("Couldn't refresh: " + ((r && r.error) || "no answer"));
  }
  function paintList() {
    if (!view || view.kind !== "list") return;
    const box = view.listBox;
    box.textContent = "";
    // Long lists: first 15, then "Show all" (long-list.js); the search is the one above.
    box.dataset.long = "hub-threads"; box.dataset.longRows = ".hb-row"; box.dataset.longMax = "15"; box.dataset.longNosearch = "1";
    if (!threads) { box.appendChild(el("div", "hb-empty", "Loading…")); return; }
    const words = view.q.value.toLowerCase().split(/\s+/).filter(Boolean);
    const rows = threads.filter((t) => (filter === "all" || (filter === "mine" ? t.mine : t.status === filter || (filter === "open" && t.pinned)))
      && words.every((w) => t.title.toLowerCase().includes(w)));
    if (!rows.length) box.appendChild(el("div", "hb-empty", words.length ? "Nothing matches - post it as a new issue." : filter === "open" ? "No open issues. 🎉" : "Nothing here yet."));
    rows.forEach((t) => box.appendChild(threadRow(t, false)));
  }
  function threadRow(t, compact) {
    const row = el("div", "hb-row");
    row.appendChild(el("span", "hb-dot" + (t.status === "resolved" ? " resolved" : "")));
    const tt = el("div", "hb-t");
    tt.appendChild(el("div", "hb-title", (t.pinned ? "📌 " : "") + (t.locked ? "🔒 " : "") + t.title));
    const sub = el("div", "hb-sub");
    sub.appendChild(el("span", "", "by " + (t.byName || "someone") + " · " + ago(t.createdAt)));
    sub.appendChild(el("span", "", t.count + " message" + (t.count === 1 ? "" : "s") + (t.metoo ? " · " + t.metoo + " also affected" : "")));
    if (t.status === "resolved") {
      sub.appendChild(el("span", "hb-badge", t.fixedIn ? "Fixed in v" + t.fixedIn : "Resolved"));
      if (t.fixedIn && cmpV(VERSION, t.fixedIn) >= 0) sub.appendChild(el("span", "hb-badge", "✓ Fixed in your version"));
      else if (t.fixedIn) sub.appendChild(el("span", "hb-badge warn", "Update to v" + t.fixedIn + " to get the fix"));
    }
    if (t.lastRole === "admin" && t.status !== "resolved") sub.appendChild(el("span", "hb-badge admin", "Admin replied"));
    tt.appendChild(sub);
    row.appendChild(tt);
    row.onclick = () => { openId = t.id; render(); };
    if (compact) {
      const me = el("button", "hb-mini", t.metooMine ? "✓ Me too" : "Me too");
      me.title = "Same problem? Add yourself instead of posting it again - you'll be told when it's fixed";
      me.onclick = async (e) => { e.stopPropagation(); me.disabled = true; const r = await hub("metoo", { id: t.id }); if (r && r.ok) { t.metooMine = r.mine; t.metoo = r.metoo; me.textContent = r.mine ? "✓ Me too" : "Me too"; } me.disabled = false; };
      row.appendChild(me);
    }
    return row;
  }
  function newIssueForm(title, onDone) {
    const f = el("form", "hb-form");
    const t = el("input"); t.type = "text"; t.maxLength = 150; t.placeholder = "Short title, e.g. \"Agent Router login keeps asking for the passkey\""; t.value = title || "";
    const similar = el("div", "hb-similar");
    const d = el("textarea"); d.maxLength = 4000; d.placeholder = "What happened? What did you expect? Paste screenshots with Ctrl+V or drop files here.";
    const fb = fileBox(f);
    const diagL = el("label"); diagL.style.cssText = "font-size:12px;display:flex;gap:6px;align-items:center;";
    const diag = el("input"); diag.type = "checkbox"; diag.checked = true;
    diagL.append(diag, "Include diagnostics (only the admin sees them; no passwords, tokens or client names)");
    const foot = el("div", "hb-foot");
    const msg = el("span", "hb-msg");
    const cancel = el("button", "hb-mini", "Cancel"); cancel.type = "button"; cancel.onclick = onDone;
    const post = el("button", "primary", "Post issue"); post.type = "submit";
    foot.append(msg, cancel, post);
    f.append(t, similar, d, fb.box, fb.input, diagL, foot);
    const showSimilar = () => {
      similar.textContent = "";
      const words = t.value.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 3);
      if (!words.length || !threads) return;
      const hits = threads.filter((x) => words.filter((w) => x.title.toLowerCase().includes(w)).length >= Math.min(2, words.length)).slice(0, 4);
      if (!hits.length) return;
      similar.appendChild(el("div", "hint", "Already reported? Press Me too instead of posting it again:"));
      hits.forEach((x) => similar.appendChild(threadRow(x, true)));
    };
    t.oninput = showSimilar;
    showSimilar();
    f.onsubmit = async (e) => {
      e.preventDefault();
      if (!t.value.trim()) { msg.textContent = "Give it a short title."; msg.className = "hb-msg err"; t.focus(); return; }
      if (!d.value.trim() && !fb.files.length) { msg.textContent = "Describe the problem (or attach a screenshot)."; msg.className = "hb-msg err"; d.focus(); return; }
      post.disabled = true; msg.className = "hb-msg"; msg.textContent = fb.files.length ? "Uploading…" : "Posting…";
      const r = await hub("post", { title: t.value.trim(), text: d.value.trim(), files: await fb.encode(), diag: diag.checked });
      post.disabled = false;
      if (!r || !r.ok) { msg.className = "hb-msg err"; msg.textContent = (r && r.error) || "Couldn't post it."; return; }
      openId = r.threadId; render();
    };
    setTimeout(() => (title ? d : t).focus(), 30);
    return f;
  }

  // ----- one thread -----
  function showThread(root) {
    if (!view || view.kind !== "thread" || view.id !== openId) {
      root.textContent = "";
      const id = openId;
      view = { kind: "thread", id };
      const top = el("div", "hb-bar");
      const back = el("button", "hb-mini", "← All issues"); back.type = "button";
      back.onclick = () => { openId = ""; try { history.replaceState(null, "", location.pathname + "#hub"); } catch (e) {} render(); };
      const st = el("span", "hint");
      top.append(back, st);
      const head = el("div"), acts = el("div", "hb-acts"), msgs = el("div", "hb-msgs"), foot = el("div");
      root.append(top, head, acts, msgs, foot);
      Object.assign(view, { status: st, head, acts, msgs, foot, reply: null });
    }
    paintThread();
    refreshThread();
  }
  async function refreshThread() {
    const id = openId;
    status("Updating…");
    const r = await hub("thread", { id }, adminMode);
    if (!view || view.kind !== "thread" || view.id !== id) return;
    status("");
    if (r && r.ok) {
      cache[id] = { thread: r.thread, messages: r.messages || [] };
      const ms = cache[id].messages;
      send({ type: "HUB_SEEN", id, lastAt: ms.length ? ms[ms.length - 1].at : Date.now() });
      paintThread();
    } else if (!cache[id]) { view.msgs.textContent = ""; view.msgs.appendChild(el("div", "hb-msg err", (r && r.error) || "Couldn't load it.")); }
    else status("Couldn't refresh: " + ((r && r.error) || "no answer"));
    clearTimeout(timer);
    timer = setTimeout(() => { if (openId === id && view && view.id === id && !document.hidden) refreshThread(); }, 45000);
  }
  function paintThread() {
    const c = cache[openId];
    if (!view || view.kind !== "thread") return;
    if (!c) { view.msgs.textContent = ""; view.msgs.appendChild(el("div", "hb-empty", "Loading…")); return; }
    const th = c.thread;
    // head
    view.head.textContent = "";
    const head = el("div", "hb-head");
    head.appendChild(el("h3", "", (th.pinned ? "📌 " : "") + (th.locked ? "🔒 " : "") + th.title));
    if (th.status === "resolved") head.appendChild(el("span", "hb-badge", th.fixedIn ? "Fixed in v" + th.fixedIn : "Resolved"));
    if (th.fixedIn && cmpV(VERSION, th.fixedIn) < 0) head.appendChild(el("span", "hb-badge warn", "You have v" + VERSION + " - update to get the fix"));
    view.head.appendChild(head);
    // actions
    view.acts.textContent = "";
    const me = el("button", "", (th.metooMine ? "✓ Me too" : "Me too") + (th.metoo ? " (" + th.metoo + ")" : "")); me.type = "button";
    me.title = "You have the same problem - you'll be told when it's fixed";
    me.onclick = async () => { me.disabled = true; th.metooMine = !th.metooMine; th.metoo += th.metooMine ? 1 : -1; paintThread(); await hub("metoo", { id: th.id }); refreshThread(); };
    view.acts.appendChild(me);
    if (adminMode) {
      const op = (label, o, confirmText) => { const b = el("button", "", label); b.type = "button"; b.onclick = async () => { if (confirmText && !confirm(confirmText)) return; b.disabled = true; status("Saving…"); const x = await hub("mod", { id: th.id, ...o }, true); if (!x || !x.ok) alert((x && x.error) || "Didn't work."); if (o.op === "deleteThread") { delete cache[th.id]; threads = threads && threads.filter((t) => t.id !== th.id); openId = ""; render(); return; } refreshThread(); }; view.acts.appendChild(b); };
      op(th.pinned ? "Unpin" : "📌 Pin", { op: th.pinned ? "unpin" : "pin" });
      op(th.locked ? "Unlock" : "🔒 Lock", { op: th.locked ? "unlock" : "lock" });
      if (th.status === "resolved") op("Reopen", { op: "reopen" });
      else {
        const b = el("button", "", "✓ Resolve…"); b.type = "button";
        b.onclick = async () => { const v = prompt("Fixed in which version? (leave empty if no update is needed)", VERSION); if (v === null) return; b.disabled = true; status("Saving…"); await hub("mod", { id: th.id, op: "resolve", fixedIn: v.trim().replace(/^v/i, "") }, true); refreshThread(); };
        view.acts.appendChild(b);
      }
      const rn = el("button", "", "Rename…"); rn.type = "button";
      rn.onclick = async () => { const v = prompt("New title", th.title); if (!v || !v.trim()) return; status("Saving…"); await hub("mod", { id: th.id, op: "rename", title: v.trim() }, true); refreshThread(); };
      view.acts.appendChild(rn);
      op("Delete thread", { op: "deleteThread" }, "Delete this whole thread for everyone?");
    }
    // reply box first (the messages' Reply links use it): made once per thread
    // view, so a draft survives every refresh
    if (!th.locked || adminMode) {
      if (!view.reply) { view.reply = replyBox(th); view.foot.textContent = ""; view.foot.appendChild(view.reply.form); }
    } else { view.reply = null; view.foot.textContent = ""; view.foot.appendChild(el("p", "hint", "This thread is locked by the admin.")); }
    // messages
    view.msgs.textContent = "";
    for (const m of c.messages) view.msgs.appendChild(messageEl(m, th));
  }
  function messageEl(m, th) {
    const w = el("div", "hb-m" + (m.role === "admin" ? " admin" : ""));
    if (m.pending) w.style.opacity = ".6";
    w.appendChild(avatar(m));
    const b = el("div", "hb-b");
    const who = el("div", "hb-who");
    who.appendChild(el("b", "", m.name || "Someone"));
    if (m.role === "admin") who.appendChild(el("span", "hb-badge admin", "Admin"));
    who.appendChild(el("span", "", m.pending ? "sending…" : ago(m.at) + (m.editedAt ? " · edited" : "")));
    b.appendChild(who);
    if (m.replyTo) {
      const qt = el("div", "hb-quote");
      qt.appendChild(el("b", "", "↪ " + (m.replyTo.name || "someone") + ": "));
      qt.append(m.replyTo.text || "");
      b.appendChild(qt);
    }
    const tx = el("div", "hb-text"); linkify(tx, m.text || ""); b.appendChild(tx);
    if (m.files && m.files.length) {
      const th2 = el("div", "hb-thumbs");
      for (const f of m.files) {
        if (f.thumb) { const img = el("img"); img.src = f.thumb; img.alt = f.name; img.title = f.name; if (f.url) { img.style.cursor = "pointer"; img.onclick = () => window.open(f.url, "_blank", "noopener"); } th2.appendChild(img); }
        else if (f.url) { const a = el("a", "hb-file", "📎 " + f.name); a.href = f.url; a.target = "_blank"; a.rel = "noopener"; th2.appendChild(a); }
        else th2.appendChild(el("span", "hb-file", "📎 " + f.name + (adminMode || m.pending ? "" : " (the admin can see it)")));
      }
      b.appendChild(th2);
    }
    if (adminMode && m.diag) { const d = el("details"); d.appendChild(el("summary", "", "Diagnostics")); const pre = el("pre", "", m.diag); pre.style.cssText = "white-space:pre-wrap;font-size:11px;max-height:260px;overflow:auto;"; d.appendChild(pre); b.appendChild(d); }
    if (!m.pending) b.appendChild(reactionsEl(m, th));
    const ops = el("div", "hb-ops");
    const opBtn = (label, fn) => { const x = el("button", "", label); x.type = "button"; x.onclick = fn; ops.appendChild(x); };
    if (!m.pending && view.reply) opBtn("Reply", () => view.reply.quote(m));
    if (!m.pending && m.mine && !adminMode) opBtn("Delete", async () => { if (!confirm("Delete your message?")) return; status("Deleting…"); await hub("deleteOwn", { id: m.id }); refreshThread(); });
    if (!m.pending && adminMode) {
      opBtn("Edit", async () => { const v = prompt("Edit the message", m.text); if (v == null) return; m.text = v; m.editedAt = Date.now(); paintThread(); await hub("mod", { op: "editMsg", id: m.id, text: v }, true); refreshThread(); });
      opBtn("Delete", async () => { if (!confirm("Delete this message for everyone?")) return; status("Deleting…"); await hub("mod", { op: "deleteMsg", id: m.id }, true); refreshThread(); });
      if (m.role !== "admin" && m.install && !(info && m.install === info.install)) {
        opBtn("Mute 24 h", async () => { await hub("mod", { op: "mute", install: m.install, hours: 24 }, true); alert((m.name || "They") + " can't post for 24 hours."); });
        opBtn("Ban", async () => { if (!confirm("Stop " + (m.name || "this person") + " from posting at all? (Admin > Team hub can undo it)")) return; await hub("mod", { op: "ban", install: m.install }, true); alert("Banned."); });
      }
    }
    if (ops.childNodes.length) b.appendChild(ops);
    w.appendChild(b);
    return w;
  }
  // 👍 2  ❤️ 1  [☺+] - click to toggle; hover shows who.
  function reactionsEl(m, th) {
    const row = el("div", "hb-rx");
    const toggle = async (emoji) => {
      if (th.locked && !adminMode) return;
      const list = m.reactions || (m.reactions = []);
      let r = list.find((x) => x.emoji === emoji);
      if (!r) { r = { emoji, count: 0, mine: false, who: [] }; list.push(r); }
      r.mine = !r.mine; r.count += r.mine ? 1 : -1;
      const me = (info && info.profile && info.profile.name) || "you";
      r.who = r.mine ? (r.who || []).concat(me) : (r.who || []).filter((n) => n !== me);
      m.reactions = list.filter((x) => x.count > 0);
      paintThread(); // instant, then the real counts
      const x = await hub("react", { id: m.id, emoji });
      if (!x || !x.ok) status(x && /unknown action/.test(x.error || "") ? "Reactions need the updated hub script (Admin > Team hub)." : "Couldn't react: " + ((x && x.error) || "no answer"));
      refreshThread();
    };
    for (const r of m.reactions || []) {
      const c = el("button", "hb-rxc" + (r.mine ? " on" : ""), r.emoji + " " + r.count); c.type = "button";
      c.title = (r.who || []).join(", ") || "";
      c.onclick = () => toggle(r.emoji);
      row.appendChild(c);
    }
    if (!th.locked || adminMode) {
      const add = el("button", "hb-rxc add", "☺+"); add.type = "button"; add.title = "React";
      add.onclick = (e) => {
        e.stopPropagation();
        const old = row.querySelector(".hb-rxpick"); if (old) { old.remove(); return; }
        const pick = el("span", "hb-rxpick");
        for (const emo of REACTIONS) { const p = el("button", "", emo); p.type = "button"; p.onclick = () => toggle(emo); pick.appendChild(p); }
        row.appendChild(pick);
      };
      row.appendChild(add);
    }
    return row;
  }
  function replyBox(th) {
    const f = el("form", "hb-reply");
    const quoteBar = el("div", "hb-quote"); quoteBar.hidden = true;
    let quoted = null;
    const t = el("textarea"); t.maxLength = 4000; t.placeholder = adminMode ? "Reply as admin… (paste screenshots with Ctrl+V)" : "Reply… (paste screenshots with Ctrl+V or drop files)";
    const fb = fileBox(f);
    const foot = el("div", "hb-foot");
    const msg = el("span", "hb-msg");
    const post = el("button", "primary", "Reply"); post.type = "submit";
    foot.append(msg, post);
    f.append(quoteBar, t, fb.box, fb.input, foot);
    const setQuote = (m) => {
      quoted = m;
      quoteBar.textContent = "";
      if (!m) { quoteBar.hidden = true; return; }
      quoteBar.hidden = false;
      quoteBar.appendChild(el("b", "", "Replying to " + (m.name || "someone") + ": "));
      quoteBar.append(String(m.text || "").slice(0, 120));
      const x = el("button", "hb-mini", "✕"); x.type = "button"; x.style.marginLeft = "8px"; x.onclick = () => setQuote(null);
      quoteBar.appendChild(x);
      t.focus();
    };
    t.onkeydown = (e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); f.requestSubmit(); } };
    f.onsubmit = async (e) => {
      e.preventDefault();
      if (!t.value.trim() && !fb.files.length) { msg.className = "hb-msg err"; msg.textContent = "Write something first."; return; }
      const text = t.value.trim(), q = quoted;
      post.disabled = true; msg.className = "hb-msg"; msg.textContent = fb.files.length ? "Uploading…" : "Sending…";
      const files = await fb.encode();
      // Shown straight away (faded "sending…") while it goes up.
      const c = cache[th.id];
      const p = info && info.profile ? info.profile : {};
      if (c) { c.messages.push({ id: "pending", pending: true, name: p.name || "You", avatar: p.avatar, color: p.color, initials: p.initials, role: adminMode ? "admin" : "user", text, at: Date.now(), files: files.map((x) => ({ name: x.name })), replyTo: q ? { name: q.name, text: String(q.text || "").slice(0, 140) } : null }); paintThread(); }
      const r = await hub("post", { threadId: th.id, text, files, replyTo: q ? q.id : "" }, adminMode);
      post.disabled = false;
      if (!r || !r.ok) {
        if (c) { c.messages = c.messages.filter((x) => !x.pending); paintThread(); }
        msg.className = "hb-msg err"; msg.textContent = (r && r.error) || "Couldn't send it.";
        return;
      }
      t.value = ""; fb.clear(); setQuote(null); msg.textContent = "";
      refreshThread();
    };
    return { form: f, quote: setQuote };
  }

  // ---------- Admin > Team hub ----------
  async function startAdmin() {
    const card = $("hubAdminCard");
    if (!card) return;
    const i = await send({ type: "HUB_INFO" });
    const msg = $("hubAdmMsg");
    const say = (t, bad) => { msg.style.display = "inline"; msg.textContent = t; msg.style.color = bad ? "var(--red, #dc2626)" : ""; };
    $("hubAdmCopy").onclick = async () => {
      try { const code = await (await fetch(chrome.runtime.getURL("team-hub.gs"))).text(); await navigator.clipboard.writeText(code); say("Script copied ✓ Paste it into script.google.com (steps above)."); }
      catch (e) { say("Couldn't copy it: " + e.message, true); }
    };
    $("hubAdmSave").onclick = async () => {
      say("Testing…");
      const r = await send({ type: "ADMIN_HUB_SAVE", url: $("hubAdmUrl").value.trim(), key: $("hubAdmKey").value.trim() });
      if (!r || !r.ok) { say((r && r.error) || "Didn't work.", true); return; }
      $("hubAdmKey").value = "";
      say("Connected ✓ " + (r.shared ? "Everyone's extension gets it on its next check (within a few minutes)." : "Saved on this computer only: " + r.shareError + "."), !r.shared);
      loadUsers();
    };
    // The hub script's editor link (storage hubScriptUrl, this computer only): open
    // it, or copy the latest team-hub.gs and open it in one go to update the hub.
    const sIn = $("hubAdmScript");
    if (sIn) {
      const SCRIPT_RE = /^https:\/\/script\.google\.com\/(home\/projects|d)\/[A-Za-z0-9_-]{20,}(\/edit)?\/?$/;
      const sMsg = $("hubAdmScriptMsg");
      const sSay = (t, bad) => { sMsg.style.display = t ? "inline" : "none"; sMsg.textContent = t || ""; sMsg.style.color = bad ? "var(--red, #dc2626)" : ""; };
      const link = () => { const v = sIn.value.trim(); return SCRIPT_RE.test(v) ? v : ""; };
      const paintBtns = () => { $("hubAdmOpen").disabled = $("hubAdmUpd").disabled = !link(); };
      try { const g = await chrome.storage.local.get("hubScriptUrl"); if (g && g.hubScriptUrl) sIn.value = g.hubScriptUrl; } catch (e) {}
      paintBtns();
      sIn.addEventListener("input", () => { paintBtns(); sSay(""); });
      sIn.addEventListener("change", async () => {
        const v = sIn.value.trim();
        if (v && !SCRIPT_RE.test(v)) { sSay("That isn't an Apps Script editor link (https://script.google.com/home/projects/…/edit).", true); return; }
        try { if (v) await chrome.storage.local.set({ hubScriptUrl: v }); else await chrome.storage.local.remove("hubScriptUrl"); sSay(v ? "Saved ✓" : "Removed"); } catch (e) { sSay("Couldn't save it: " + e.message, true); }
      });
      $("hubAdmOpen").onclick = () => { const v = link(); if (v) window.open(v, "_blank", "noopener"); };
      // Google data hubs (team-hub.gs gdataHubs): a copy of the hub's Google-data code that
      // runs as another Google account, asked by the team hub with its own secret key.
      const gdMsg = (t, bad) => { const m = $("hubGdMsg"); if (m) { m.textContent = t || ""; m.style.color = bad ? "var(--red, #dc2626)" : ""; } };
      const gdPaint = (r) => {
        const box = $("hubGdList"); if (!box) return;
        box.innerHTML = "";
        if (!r || !r.ok) { if (r && r.error && !/unknown action/i.test(r.error)) gdMsg(r.error, true); else if (r && /unknown action/i.test(r.error || "")) gdMsg("Update the team hub first (How to update the hub, above).", true); return; }
        if (!(r.hubs || []).length) { box.appendChild(el("div", "hint", "No data hub yet.")); return; }
        for (const x of r.hubs) {
          const row = el("div", "hub-gd-item");
          const who = el("div", "hub-gd-who"), top = el("div", "hub-gd-top"), link = el("span", "hint", x.url);
          link.title = x.url;
          top.append(el("b", "", x.account || "data hub " + (x.i + 1))); who.append(top, link); row.append(who);
          if (r.checked) {
            const ok = !!x.version && x.version === gdWant;
            const v = el("span", "hub-gd-ver " + (ok ? "ok" : "old"), ok ? "✓ Up to date (" + x.version + ")" : x.version ? "⚠ Older (" + x.version + ") - Copy updated script" : x.verErr ? "⚠ Didn't answer (" + x.verErr + ")" : "⚠ Older (no version) - Copy updated script");
            v.title = ok ? "This data hub runs the same script version as this extension's team hub script." : "Paste this data hub's updated script (the button) into its Apps Script editor, Save, then Manage deployments › Edit › New version.";
            top.appendChild(v);
          }
          const up = el("button", "", "📋 Copy updated script"); up.type = "button";
          up.title = "This data hub's script with the latest code and ITS OWN key: in that hub's Apps Script editor paste it over Code.gs, Save, then Deploy › Manage deployments › ✏️ › New version › Deploy. Same link, nothing to add again.";
          up.onclick = async () => {
            up.disabled = true;
            try {
              const r = await hub("gdataHubs", { keyFor: x.i }, true);
              if (!r || !r.ok || !r.key) throw new Error((r && r.error) || "update the team hub first");
              await navigator.clipboard.writeText(await dataHubCode(r.key));
              gdMsg("Updated script for " + (x.account || "data hub " + (x.i + 1)) + " copied ✓ - in its Apps Script editor: Code.gs, Ctrl+A, Ctrl+V, Save, then Deploy › Manage deployments › ✏️ › New version › Deploy.");
            } catch (e) { gdMsg("Couldn't copy it: " + e.message, true); }
            up.disabled = false;
          };
          row.appendChild(up);
          const rm = el("button", "", "Remove"); rm.type = "button";
          rm.onclick = async () => { rm.disabled = true; gdPaint(await hub("gdataHubs", { remove: x.i }, true)); send({ type: "GDATA_PROPS", force: true, urls: [] }).catch(() => {}); };
          row.appendChild(rm); box.appendChild(row);
        }
      };
      // The version this extension's team-hub.gs has: what an up-to-date data hub says too.
      let gdWant = "";
      const gdCheck = async () => {
        if (!gdWant) { try { gdWant = ((await (await fetch(chrome.runtime.getURL("team-hub.gs"))).text()).match(/const DATA_HUB_BASE = "([^"]+)"/) || [])[1] || ""; } catch (e) {} }
        let r = await hub("gdataHubs", { check: true }, true).catch(() => null);
        // an older hub script takes the write lock for this: one quiet retry before saying busy
        if (r && r.busy) { await new Promise((x) => setTimeout(x, 4000)); r = await hub("gdataHubs", { check: true }, true).catch(() => null); }
        gdPaint(r);
        if (r && r.ok && (r.hubs || []).length && !r.checked) gdMsg("Update the team hub first to see each data hub's version (How to update the hub, above).", true);
      };
      if ($("hubGdList")) gdCheck();
      if ($("hubGdCheck")) $("hubGdCheck").onclick = () => { gdMsg("Checking…"); gdCheck().then(() => { if (($("hubGdMsg") || {}).textContent === "Checking…") gdMsg(""); }); };
      const DATA_HUB_MANIFEST = JSON.stringify({ timeZone: "Asia/Kathmandu", runtimeVersion: "V8", exceptionLogging: "STACKDRIVER", webapp: { executeAs: "USER_DEPLOYING", access: "ANYONE_ANONYMOUS" },
        // Analytics through Apps Script's services: not counted against the account's daily outside-request limit.
        dependencies: { enabledAdvancedServices: [{ userSymbol: "AnalyticsData", serviceId: "analyticsdata", version: "v1beta" }, { userSymbol: "AnalyticsAdmin", serviceId: "analyticsadmin", version: "v1beta" }] },
        oauthScopes: ["https://www.googleapis.com/auth/script.external_request", "https://www.googleapis.com/auth/userinfo.email", "https://www.googleapis.com/auth/drive", "https://www.googleapis.com/auth/documents", "https://www.googleapis.com/auth/spreadsheets", "https://www.googleapis.com/auth/webmasters.readonly", "https://www.googleapis.com/auth/analytics.readonly"] }, null, 2);
      const dataHubCode = async (key) => {
          const src = await (await fetch(chrome.runtime.getURL("team-hub.gs"))).text();
          const i = src.indexOf("// ---------- Google data for Site monitor"), k = src.indexOf("// Admin › Team hub › Google data hubs");
          if (i < 0 || k < i) throw new Error("the Google data part wasn't found in team-hub.gs");
          return [
            "// PCM data hub: reads THIS Google account's Search Console + Analytics for the PCM team hub.",
            "// Only the team hub may ask (it holds KEY). Deploy as a web app: Execute as Me, access Anyone.",
            'const KEY = "' + key + '";',
            "const now = () => Date.now();",
            "function props() { return PropertiesService.getScriptProperties(); }",
            "const js = (s, d) => { try { const v = JSON.parse(s); return v == null ? d : v; } catch (e) { return d; } };",
            "const setting = (k, d) => { const v = props().getProperty(k); return v == null ? d : v; };",
            "function out(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }",
            'const DATA_HUB_VERSION = "' + ((src.match(/const DATA_HUB_BASE = "([^"]+)"/) || [])[1] || "") + '"; // the team hub script it was copied from',
            'function doGet() { return out({ ok: true, service: "pcm-data-hub", version: DATA_HUB_VERSION }); }',
            "// Run this once after pasting (pick authorize, press Run, Allow): asks for every permission in appsscript.json.",
            "function authorize() { ScriptApp.requireAllScopes(ScriptApp.AuthMode.FULL); return \"Authorized\"; }",
            "function doPost(e) {",
            '  let q; try { q = JSON.parse(e.postData.contents); } catch (x) { return out({ ok: false, error: "bad request" }); }',
            '  if (!q || q.key !== KEY) return out({ ok: false, error: "wrong key" });',
            "  try {",
            '    if (q.action === "gdataProps") return out(gdataPropsHub(q, null, true));',
            '    if (q.action === "gdataReport") return out(gdataReportHub(q, null, true));',
            '    if (q.action === "gdataMonthly") return out(gdataMonthlyHub(q, null, true));',
            '    if (q.action === "gdataGscCheck") return out(gdataGscCheckHub(q, null, true));',
            '    if (q.action === "gdataMoves") return out(gdataMovesHub(q, null, true));',
            '    if (q.action === "techSheet") return out(techSheet(q, null, true));',
            '    if (q.action === "techInitialDoc") return out(techInitialDoc(q, null, true));',
            '    if (q.action === "techWinDoc") return out(techWinDoc(q, null, true));',
            '    if (q.action === "techLeadsTab") return out(techLeadsTab(q, null, true));',
            '    if (q.action === "techFindInitial") return out(techFindInitial(q, null, true));',
            '    if (q.action === "wnFillHere") return out(wnLocked(wnFillHere, q));',
            '    if (q.action === "wnUnfillHere") return out(wnLocked(wnUnfillHere, q));',
            '    if (q.action === "wnFileHere") return out(wnFileHere(q));',
            '    if (q.action === "wnClientsHere") return out(wnClientsHere(q));',
            '    if (q.action === "wnCellsHere") return out(wnLocked(wnCellsHere, q));',
            '    return out({ ok: false, error: "unknown action" });',
            "  } catch (err) { return out({ ok: false, error: String((err && err.message) || err) }); }",
            "}",
            src.slice(i, k).replace(/\r\n/g, "\n"),
            // The report writers (Admin › Technical reports › Make Docs and Sheets as this account).
            src.slice(src.indexOf("function bigPropGet(name)"), src.indexOf("function recipesGet(")).replace(/\r\n/g, "\n"),
            src.slice(src.indexOf("// ---------- Technical reports (Site monitor › Export report: Initial Technical Checklist,"), src.indexOf("// After an export: { key, ym, total }")).replace(/\r\n/g, "\n"),
            "// A data hub answers only for its own account: it never asks other hubs.",
            "function gdataRemotes() { return []; }",
            "function gdataAllowed() { return true; }",
            "",
          ].join("\n");
      };
      if ($("hubGdCopy")) $("hubGdCopy").onclick = async () => {
        try {
          const key = Array.from(crypto.getRandomValues(new Uint8Array(30)), (b) => "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789"[b % 56]).join("");
          await chrome.storage.local.set({ hubGdKey: key });
          const code = await dataHubCode(key);
          await navigator.clipboard.writeText(code);
          gdMsg("Data hub script copied (with its own secret key) ✓ - paste it into the new project's Code.gs.");
        } catch (e) { gdMsg("Couldn't copy it: " + e.message, true); }
        window.open("https://script.new", "_blank", "noopener");
      };
      if ($("hubGdMan")) $("hubGdMan").onclick = async () => { try { await navigator.clipboard.writeText(DATA_HUB_MANIFEST); gdMsg("Manifest copied ✓ - paste it over everything in appsscript.json."); } catch (e) { gdMsg("Couldn't copy: " + e.message, true); } };
      if ($("hubGdAdd")) $("hubGdAdd").onclick = async () => {
        // The link may carry its key (…/exec#key=…) when the data hub was set up elsewhere.
        const raw = $("hubGdUrl").value.trim(), m = raw.match(/^(.*?)#key=([A-Za-z0-9]{24,64})$/), url = m ? m[1] : raw, b = $("hubGdAdd");
        const hubGdKey = m ? m[2] : (await chrome.storage.local.get("hubGdKey")).hubGdKey;
        if (!hubGdKey) { gdMsg("Press 📋 Copy the data hub script first (it makes the key the hub needs).", true); return; }
        b.disabled = true; gdMsg("Checking the data hub…");
        const r = await hub("gdataHubs", { add: { url, key: hubGdKey } }, true).catch(() => null);
        b.disabled = false;
        if (r && r.ok) { $("hubGdUrl").value = ""; gdMsg("Added ✓ - Site monitor's Google data now includes it."); send({ type: "GDATA_PROPS", force: true, urls: [] }).catch(() => {}); }
        gdPaint(r);
      };
      // Report recipes (team-hub.gs recipesGet/recipesSave): the JSON list each client's export follows.
      const rrMsg = (t, bad) => { const m = $("hubRrMsg"); if (m) { m.textContent = t || ""; m.style.color = bad ? "var(--red, #dc2626)" : ""; } };
      const rrLoad = async () => {
        if (!$("hubRrJson")) return;
        rrMsg("Loading…");
        const r = await send({ type: "RECIPES_GET", force: true }).catch(() => null);
        if (!r || !r.ok) { rrMsg((r && /unknown action/i.test(r.error || "")) ? "Update the team hub first (How to update the hub, above)." : (r && r.error) || "Couldn't read the recipes.", true); return; }
        $("hubRrJson").value = JSON.stringify(r.recipes || [], null, 2);
        rrMsg((r.recipes || []).length + " recipe" + ((r.recipes || []).length === 1 ? "" : "s") + ".");
      };
      if ($("hubRrJson")) { rrLoad(); $("hubRrLoad").onclick = rrLoad; }
      if ($("hubRrSave")) $("hubRrSave").onclick = async () => {
        const txt = $("hubRrJson").value.trim() || "[]";
        let list; try { list = JSON.parse(txt); } catch (e) { rrMsg("That isn't valid JSON: " + e.message, true); return; }
        if (!Array.isArray(list)) { rrMsg("Recipes must be a list [ … ].", true); return; }
        const bad = list.findIndex((x) => !x || !x.key || !x.name || !x.format || (x.format !== "skip" && !x.domain));
        if (bad >= 0) { rrMsg("Recipe " + (bad + 1) + " needs key, name, format and domain.", true); return; }
        const b = $("hubRrSave"); b.disabled = true; rrMsg("Saving…");
        const r = await send({ type: "RECIPES_SAVE", json: JSON.stringify(list) }).catch(() => null);
        b.disabled = false;
        if (r && r.ok) rrMsg("Saved ✓ " + r.count + " recipe" + (r.count === 1 ? "" : "s") + " - everyone's Export report uses them now.");
        else rrMsg((r && r.error) || "Couldn't save.", true);
      };
      // Technical reports (team-hub.gs techCfg / techCfgSave): each Google account's domains, and
      // the hidden settings (selectors, crops, sheet, folder) under "Advanced".
      const trMsg = (t, bad) => { const m = $("hubTrMsg"); if (m) { m.textContent = t || ""; m.style.color = bad ? "var(--red, #dc2626)" : ""; } };
      let trSaved = {};
      const trRow = (email, domains) => {
        const row = el("div", "hub-tr-acct");
        const em = el("input"); em.type = "email"; em.placeholder = "name@company.com"; em.value = email || ""; em.className = "hub-tr-email";
        const ta = el("textarea"); ta.rows = 4; ta.placeholder = "One domain per line (example.com, https://www.example.com/ or sc-domain:example.com)"; ta.value = (domains || []).join("\n"); ta.className = "hub-tr-doms";
        const rm = el("button", "", "Remove"); rm.type = "button"; rm.onclick = () => row.remove();
        const top = el("div", "hub-tr-top"); top.append(em, rm);
        row.append(top, ta);
        $("hubTrAccts").appendChild(row);
      };
      const trLoad = async () => {
        if (!$("hubTrAccts")) return;
        trMsg("Loading…");
        const r = await send({ type: "TECH_CFG_GET", force: true }).catch(() => null);
        if (!r || !r.ok) { trMsg((r && /unknown action/i.test(r.error || "")) ? "Update the team hub first (How to update the hub, above)." : (r && r.error) || "Couldn't read the settings.", true); return; }
        trSaved = r.saved || {};
        $("hubTrAccts").innerHTML = "";
        let accts = Array.isArray(trSaved.accounts) ? trSaved.accounts : [];
        if (!accts.length) { const h = await hub("gdataHubs", {}, true).catch(() => null); accts = ((h && h.hubs) || []).filter((x) => x.account).map((x) => ({ email: x.account, domains: [] })); }
        accts.forEach((a) => trRow(a.email, a.domains));
        $("hubTrSheet").value = trSaved.sheet_id ? (/^https?:/.test(trSaved.sheet_id) ? trSaved.sheet_id : "https://docs.google.com/spreadsheets/d/" + trSaved.sheet_id + "/edit") : "";
        $("hubTrFolder").value = trSaved.drive_folder_id ? (/^https?:/.test(trSaved.drive_folder_id) ? trSaved.drive_folder_id : "https://drive.google.com/drive/folders/" + trSaved.drive_folder_id) : "";
        const wsel = $("hubTrWriter");
        if (wsel) {
          const h = await hub("gdataHubs", {}, true).catch(() => null);
          wsel.innerHTML = "";
          wsel.appendChild(Object.assign(document.createElement("option"), { value: "", textContent: "The team hub's own Google account" + (r.hubAccount ? " (" + r.hubAccount + ")" : "") }));
          for (const x of ((h && h.hubs) || []).filter((x) => x.account)) wsel.appendChild(Object.assign(document.createElement("option"), { value: x.account.toLowerCase(), textContent: x.account + " (its data hub)" }));
          wsel.value = String(trSaved.docs_account || "").toLowerCase();
        }
        const adv = { ...(r.cfg || {}), ...trSaved }; delete adv.accounts; delete adv.sheet_id; delete adv.drive_folder_id; delete adv.docs_account; // every setting, built-in values included, so admins see what they can change
        $("hubTrAdv").value = JSON.stringify(adv, null, 2);
        trMsg(accts.length + " account" + (accts.length === 1 ? "" : "s") + ". A domain not listed uses whichever account the data hubs say can see its Search Console property.");
      };
      if ($("hubTrAccts")) { trLoad(); $("hubTrAdd").onclick = () => trRow("", []); }
      if ($("hubTrSave")) $("hubTrSave").onclick = async () => {
        let adv = {};
        const txt = $("hubTrAdv").value.trim();
        if (txt) { try { adv = JSON.parse(txt); } catch (e) { trMsg("Advanced settings aren't valid JSON: " + e.message, true); return; } }
        if (!adv || typeof adv !== "object" || Array.isArray(adv)) { trMsg("Advanced settings must be one { … } object.", true); return; }
        const accounts = [...$("hubTrAccts").querySelectorAll(".hub-tr-acct")].map((row) => ({
          email: row.querySelector(".hub-tr-email").value.trim().toLowerCase(),
          domains: [...new Set(row.querySelector(".hub-tr-doms").value.split(/[\s,]+/).map((d) => d.trim()).filter(Boolean))],
        })).filter((a) => a.email || a.domains.length);
        // A whole settings file pasted into Advanced (with its own accounts) and no rows filled in: use its list.
        if (!accounts.length && Array.isArray(adv.accounts)) accounts.push(...adv.accounts.map((a) => ({ email: String((a && a.email) || "").trim().toLowerCase(), domains: [...new Set(((a && a.domains) || []).map(String))] })));
        const bad = accounts.find((a) => !/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/.test(a.email));
        if (bad) { trMsg("Each account needs its Google email" + (bad.email ? " (\"" + bad.email + "\" isn't one)" : "") + ".", true); return; }
        const b = $("hubTrSave"); b.disabled = true; trMsg("Saving…");
        // The two links win over the same keys in Advanced; stored as plain ids.
        const sheetId = ($("hubTrSheet").value.match(/\/d\/([A-Za-z0-9_-]{20,})/) || [])[1] || adv.sheet_id || "";
        const folderId = ($("hubTrFolder").value.match(/folders\/([A-Za-z0-9_-]{10,})/) || [])[1] || adv.drive_folder_id || "";
        if ($("hubTrSheet").value.trim() && !sheetId) { b.disabled = false; trMsg("That sheet link doesn't look like a Google Sheets link.", true); return; }
        if ($("hubTrFolder").value.trim() && !folderId) { b.disabled = false; trMsg("That folder link doesn't look like a Google Drive folder link.", true); return; }
        const r = await send({ type: "TECH_CFG_SAVE", json: JSON.stringify({ ...adv, sheet_id: sheetId, drive_folder_id: folderId, docs_account: $("hubTrWriter") ? $("hubTrWriter").value : (adv.docs_account || ""), accounts }) }).catch(() => null);
        b.disabled = false;
        if (r && r.ok) { trMsg("Saved ✓ - everyone's technical reports use it within 10 minutes."); trLoad(); } else trMsg((r && r.error) || "Couldn't save.", true);
      };
      const vb = $("hubVerCheck"), vm = $("hubVerMsg");
      if (vb) vb.onclick = async () => {
        vb.disabled = true; vm.textContent = "Checking…"; vm.style.color = "";
        const r = await send({ type: "HUB_VERSION_CHECK" });
        vb.disabled = false;
        if (!r || !r.ok) { vm.textContent = (r && r.error) || "Couldn't check."; return; }
        vm.textContent = r.upToDate ? "✓ Up to date (" + r.running + ")." : "Needs updating: the hub runs " + (r.running || "an older script") + ", the latest is " + r.latest + ". Follow the steps below.";
        vm.style.color = r.upToDate ? "var(--green)" : "var(--amber)";
      };
      $("hubAdmUpd").onclick = async () => {
        const v = link();
        if (!v) return;
        try {
          const code = await (await fetch(chrome.runtime.getURL("team-hub.gs"))).text();
          await navigator.clipboard.writeText(code);
          sSay("Script copied ✓ In the editor: Code.gs, Ctrl+A, Ctrl+V, Ctrl+S, then Deploy › Manage deployments › ✏️ › New version › Deploy.");
        } catch (e) { sSay("Couldn't copy it: " + e.message + " - the editor opens anyway.", true); }
        window.open(v, "_blank", "noopener");
      };
    }
    if (i && i.adminKey) { $("hubAdmKey").placeholder = "Saved ✓ (enter a new key only to change it)"; loadUsers(); }
  }
  // One person, several rows. The hub's Users sheet is keyed by INSTALL id, not by
  // ClickUp user, so a reinstall, a second Chrome profile or a new computer gives
  // the same person a second honest row - which is why a name showed up twice in
  // the admin panel. Group by ClickUp user id and show the copy that checked in
  // most recently; the older ones stay reachable behind a toggle so they can be
  // removed rather than quietly hidden. A row with no ClickUp id yet (the
  // extension checked in before ClickUp was connected) matches nobody, so it
  // stands on its own instead of being folded into someone else.
  // Active now / away / offline, from the hub's presence (an older hub script has none).
  // on: the copy's last call (every 3-10 min while Chrome runs); act: the person's
  // last keyboard / mouse use. Last active: the later of that and the check-in.
  const ONLINE_MS = 12 * 60000, ACTIVE_MS = 15 * 60000;
  // Their own leave (Settings › My leave), sent with their check-in: on leave
  // today, or the next leave within 30 days.
  const LEAVE_WORD = { sick: "sick leave", annual: "annual leave", other: "leave" };
  const ymdOf = (ts) => { const d = new Date(ts); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); };
  const fmtYmd = (s) => new Date(s + "T12:00:00").toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" });
  function leaveOf(u) {
    const lv = u && u.perf && Array.isArray(u.perf.lv) ? u.perf.lv : [];
    const k = ymdOf(Date.now());
    const now = lv.find((e) => e && e.f <= k && e.t >= k);
    // A half day is a working day: said, but not "On leave".
    if (now && now.h) return { now: false, label: "Half-day leave today (" + (now.h === "am" ? "morning" : "afternoon") + ")" };
    if (now) return { now: true, label: "On " + (LEAVE_WORD[now.k] || "leave") + (now.t > k ? " until " + fmtYmd(now.t) : " today") };
    const next = lv.filter((e) => e && e.f > k).sort((a, b) => String(a.f).localeCompare(String(b.f)))[0];
    if (!next) return null;
    const w = LEAVE_WORD[next.k] || "leave";
    return { now: false, label: w.charAt(0).toUpperCase() + w.slice(1) + " " + (next.t !== next.f ? fmtYmd(next.f) + " to " + fmtYmd(next.t) : "on " + fmtYmd(next.f)) };
  }
  function presence(u) {
    const t = Date.now(), on = Number(u && u.onAt) || 0, act = Number(u && u.actAt) || 0;
    const last = Math.max(act, Number(u && u.lastSeen) || 0);
    // Your own row: you are the one looking at it.
    if (u && u._mine) return { k: "on", last: t, label: "Active now (you)" };
    const lv = leaveOf(u), soon = lv && !lv.now ? " · " + lv.label : "";
    const activeNow = t - on < ONLINE_MS && act && t - act < ACTIVE_MS;
    if (lv && lv.now && !activeNow) return { k: "leave", last, label: lv.label };
    if (!on) return { k: "", last, ...(soon ? { label: lv.label } : {}) };
    if (activeNow) return { k: "on", last, label: "Active now" + soon };
    if (t - on < ONLINE_MS) return { k: "away", last, label: "Away" + (act ? " - last active " + ago(act) : "") + " (Chrome is open)" + soon };
    return { k: "off", last, label: "Offline - last active " + (last ? ago(last) : "never") + soon };
  }
  const presenceWord = (pz) => pz.k === "on" ? "Active now" : pz.k === "away" ? "Away" : pz.k === "leave" ? "On leave" : pz.last ? ago(pz.last) : "-";
  const presenceCls = (pz) => pz.k === "on" ? "hb-act-on" : pz.k === "leave" ? "hb-leave" : "";
  // ---- One person's day: click their picture or name in Admin › Users ----
  // From what their own copy last reported (u.day, with the presence): the task
  // with a timer running, Due today and This week - the same numbers as their
  // dashboard cards. An older copy or hub sends none: the card says so.
  const durS = (ms) => { const m = Math.round((Number(ms) || 0) / 60000); const h = Math.floor(m / 60); return h ? h + "h" + (m % 60 ? " " + (m % 60) + "m" : "") : m + "m"; };
  let dayPop = null;
  function closeDayPop() { if (dayPop) { if (dayPop._back) dayPop._back.remove(); dayPop.remove(); dayPop = null; } }
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !e.defaultPrevented && dayPop) { e.preventDefault(); closeDayPop(); } });
  // Their open tasks due this week (and overdue), from ClickUp: the workspace Admin
  // token reads other people's (the same lookup as Bulk edit › Whose tasks).
  async function loadWeekTasks(u, host, btn) {
    btn.disabled = true; btn.textContent = "Loading their tasks…";
    const r = await send({ type: "CLICKUP_OPEN_TASKS", assignee: String(u.cuUserId || ""), force: true });
    btn.remove();
    if (!r || !r.ok || !r.data) { host.appendChild(el("div", "dsub", (r && (r.error || r.reason)) ? "Couldn't load them: " + (r.error || r.reason) + ". Reading someone else's tasks needs the workspace Admin token (ClickUp setup)." : "Couldn't load their tasks.")); return; }
    const now = new Date(), mon = new Date(now); mon.setHours(0, 0, 0, 0); mon.setDate(mon.getDate() - ((mon.getDay() + 6) % 7));
    const sun = mon.getTime() + 7 * 86400000 - 1, today = new Date().setHours(0, 0, 0, 0), tomorrow = today + 86400000;
    const all = (r.data.tasks || []).filter(Boolean);
    const fmt = (ms) => { const m = Math.round((Number(ms) || 0) / 60000); return m >= 60 ? Math.floor(m / 60) + "h" + (m % 60 ? " " + (m % 60) + "m" : "") : m + "m"; };
    // The filters: the whole week (Mon-Sun, plus anything overdue or started this week), today, overdue, next week, every open task.
    const FILTERS = [
      ["week", "This week", (t) => (t.dueDateMs && t.dueDateMs <= sun) || (t.startDateMs && t.startDateMs >= mon.getTime() && t.startDateMs <= sun)],
      ["today", "Today", (t) => (t.dueDateMs && t.dueDateMs >= today && t.dueDateMs < tomorrow) || (t.startDateMs && t.startDateMs < tomorrow && t.dueDateMs >= today)],
      ["overdue", "Overdue", (t) => t.dueDateMs && t.dueDateMs < today],
      ["next", "Next week", (t) => t.dueDateMs && t.dueDateMs > sun && t.dueDateMs <= sun + 7 * 86400000],
      ["all", "All open", () => true],
    ];
    const bar = el("div", "dwf"), body = el("div");
    host.append(bar, body);
    const stCls = (s) => { s = String(s || "").toLowerCase(); return /progress|doing|working/.test(s) ? "prog" : /review|qa|check/.test(s) ? "rev" : /block|road|hold|wait/.test(s) ? "blk" : /complete|done|closed/.test(s) ? "done" : ""; };
    const paint = (key) => {
      bar.innerHTML = ""; body.innerHTML = "";
      for (const [k, lab, fn] of FILTERS) {
        const n = all.filter(fn).length;
        const b = el("button", "dwfb" + (k === key ? " on" : ""), lab + " " + n); b.type = "button";
        b.onclick = () => paint(k);
        bar.appendChild(b);
      }
      const fn = FILTERS.find((f) => f[0] === key)[2];
      const list = all.filter(fn).sort((a, b) => (a.dueDateMs || 8.64e15) - (b.dueDateMs || 8.64e15));
      if (!list.length) { body.appendChild(el("div", "dsub", "Nothing here.")); return; }
      const est = list.reduce((a, t) => a + (t.estimateMs || 0), 0), trk = list.reduce((a, t) => a + (t.spentMs || 0), 0);
      body.appendChild(el("div", "dsub", list.length + " open task" + (list.length === 1 ? "" : "s") + " · est " + fmt(est) + " · tracked " + fmt(trk)));
      const groups = new Map();
      for (const t of list) { const day = t.dueDateMs ? new Date(t.dueDateMs).setHours(0, 0, 0, 0) : 0; const k = !day ? "No due date" : day < today ? "Overdue" : new Date(day).toLocaleDateString([], { weekday: "long", month: "short", day: "numeric" }); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(t); }
      for (const [k, rows] of groups) {
        body.appendChild(el("div", "dwh" + (k === "Overdue" ? " od" : ""), k + " · " + rows.length + " · est " + fmt(rows.reduce((a, t) => a + (t.estimateMs || 0), 0))));
        for (const t of rows) {
          const row = el("div", "dwt");
          const a = el("a", "", t.name); a.href = t.url; a.target = "_blank"; a.rel = "noopener"; a.title = "Open in ClickUp";
          const st = el("span", "dws " + stCls(t.status), t.status || "open");
          const over = t.estimateMs && t.spentMs > t.estimateMs;
          const tm = el("span", "dwtm" + (over ? " over" : ""), (t.spentMs ? fmt(t.spentMs) : "0m") + " / " + (t.estimateMs ? fmt(t.estimateMs) : "no est"));
          tm.title = "Tracked / estimated" + (over ? " (over the estimate)" : "");
          const meta = el("span", "dsub", (t.container && t.container.listName) || "");
          row.append(st, a, tm, meta);
          body.appendChild(row);
        }
      }
    };
    paint("week");
  }
  document.addEventListener("mousedown", (e) => { if (dayPop && !dayPop.contains(e.target) && !(e.target.closest && e.target.closest(".hb-click"))) closeDayPop(); }, true);
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !e.defaultPrevented) closeDayPop(); });
  // The page scrolls: it follows its row, and closes once the row is off screen.
  window.addEventListener("scroll", (e) => { if (dayPop && dayPop._place && !(e.target && e.target.nodeType === 1 && dayPop.contains(e.target))) dayPop._place(); }, true);
  function bars(box, title, est, trk, tgt, sub) {
    const s = el("div", "dsec");
    const t = el("div", "dt");
    t.appendChild(el("b", "", title));
    if (sub) t.appendChild(el("span", "dsub", sub));
    if (tgt > 0) { const left = tgt - est; t.appendChild(el("span", "chip" + (left <= 0 ? " met" : ""), left <= 0 ? "Target met \u2713" : durS(left) + " to go")); }
    s.appendChild(t);
    for (const [lab, v, cls] of [["Estimated", est, ""], ["Tracked", trk, " trk"]]) {
      const l = el("div", "dl");
      l.append(el("span", "", lab), el("span", "", durS(v) + (tgt > 0 ? " of " + durS(tgt) : "")));
      const b = el("div", "db" + cls);
      const f = el("i", tgt > 0 && v >= tgt ? "met" : "");
      f.style.width = (tgt > 0 ? Math.min(100, Math.round((v / tgt) * 100)) : 0) + "%";
      b.appendChild(f);
      s.append(l, b);
    }
    box.appendChild(s);
  }
  function openDayPop(u, anchor) {
    const same = dayPop && dayPop._for === u.install;
    closeDayPop();
    if (same) return;
    const p = presence(u), d = u.day;
    const box = el("div", "hb-daypop");
    box._for = u.install;
    const h = el("div", "dh");
    h.appendChild(presenceAvatar({ ...u, _noClick: true }));
    const nm = el("div");
    nm.appendChild(el("b", "", u.name || "(no name)"));
    nm.appendChild(el("div", "dsub", p.label || (p.last ? "Last active " + ago(p.last) : "")));
    const x = el("button", "dx", "\u2715"); x.type = "button"; x.title = "Close"; x.onclick = closeDayPop;
    h.append(nm, el("span", "sp"), x);
    box.appendChild(h);
    const mid = new Date().setHours(0, 0, 0, 0);
    if (!d || !(Number(d.at) >= mid)) {
      box.appendChild(el("div", "drun none", !d ? "Their day isn't reported yet. It comes with their copy's next check-in, once they're on v4.2.9 (and the hub script is up to date)." : "Nothing reported today yet - their copy last sent numbers " + ago(d.at) + "."));
    } else {
      const run = el("div", "drun" + (d.run ? "" : " none"));
      if (d.run) {
        run.append("\u25B6 Working on ");
        const a = el("a", "", d.run.name || "a task");
        a.href = "https://app.clickup.com/t/" + encodeURIComponent(d.run.id); a.target = "_blank"; a.rel = "noopener";
        a.title = "Open it in ClickUp";
        run.appendChild(a);
        if (d.run.client) { const c = el("span", "dclient", d.run.client); c.title = "Client: " + d.run.client; run.append(" ", c); }
        if (d.run.since) run.appendChild(el("div", "dsub", "Timer running for " + durS(Date.now() - d.run.since) + " (since " + new Date(d.run.since).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) + ")"));
      } else run.textContent = "No timer running";
      box.appendChild(run);
      // The timer keeps counting after the report: add the minutes since.
      const extra = d.run ? Math.max(0, Date.now() - Number(d.at)) : 0;
      bars(box, "Due today", Number(d.est) || 0, (Number(d.trk) || 0) + extra, Number(d.tgt) || 0, (d.n || 0) + (d.n === 1 ? " task" : " tasks") + (d.ne ? " \u00b7 " + d.ne + " without an estimate" : ""));
      if (d.w) {
        const f = (ms) => new Date(ms).toLocaleDateString([], { month: "short", day: "numeric" });
        bars(box, "This week", Number(d.w.est) || 0, (Number(d.w.trk) || 0) + extra, Number(d.w.tgt) || 0, d.w.from && d.w.to ? f(d.w.from) + " \u2013 " + f(d.w.to) : "");
      }
      box.appendChild(el("div", "dsub", "As reported by their extension " + ago(d.at) + (d.run ? " (tracked time includes the minutes since)" : "") + ".")).style.marginTop = "10px";
    }
    if (String(u.cuUserId || "").trim()) {
      const wk = el("div", "dsec dweek");
      wk.appendChild(el("div", "dt")).appendChild(el("b", "", "This week's tasks"));
      const btn = el("button", "dbtn", "Show their tasks due this week");
      btn.type = "button";
      btn.onclick = () => loadWeekTasks(u, wk, btn);
      wk.appendChild(btn);
      box.appendChild(wk);
    }
    // Centred over a dimmed page (it used to hang off the avatar, small and off to the side).
    const back = el("div", "hb-dayback");
    back.onclick = closeDayPop;
    document.body.append(back, box);
    box._back = back;
    dayPop = box;
    box._place = null;
  }
  function presenceAvatar(u) {
    const p = presence(u);
    const w = el("span", "hb-avw");
    w.appendChild(avatar(u));
    if (p.k) { const d = el("span", "hb-dot " + p.k); w.title = p.label; d.setAttribute("aria-label", p.label); w.appendChild(d); }
    if (!u._noClick) {
      w.classList.add("hb-click");
      w.title = (p.label ? p.label + " - " : "") + "click to see their day";
      w.tabIndex = 0; w.setAttribute("role", "button");
      w.onclick = (e) => { e.stopPropagation(); openDayPop(u, w); };
      w.onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openDayPop(u, w); } };
    }
    return w;
  }
  function dedupeUsers(list) {
    const seen = new Map(), out = [];
    for (const u of Array.isArray(list) ? list : []) {
      if (!u) continue;
      // Helper profiles (no ClickUp id) of the same Google account are one row: "5 copies", one Approve for all.
      const hp = !String(u.cuUserId || "").trim() && /^Helper profile \u00B7 /.test(String(u.name || ""));
      const k = String(u.cuUserId || "").trim() || (hp ? "hp:" + String(u.name).toLowerCase() : "");
      if (!k) { out.push({ row: u, dupes: [] }); continue; }
      const g = seen.get(k);
      if (!g) { const n = { row: u, dupes: [], helper: hp }; seen.set(k, n); out.push(n); continue; }
      g.dupes.push(u);
    }
    // The hub sorts newest-first already, but which row is "the current one" is
    // too important to depend on a hand-deployed script for: decide it here.
    for (const g of out) {
      if (!g.dupes.length) continue;
      const all = [g.row].concat(g.dupes).sort((a, b) => presence(b).last - presence(a).last);
      g.row = all[0];
      g.dupes = all.slice(1);
    }
    // Active now first, then away, then by last active.
    const rank = (g) => ({ on: 2, away: 1 })[presence(g.row).k] || 0;
    return out.sort((a, b) => rank(b) - rank(a) || presence(b.row).last - presence(a.row).last);
  }
  // The hub script is pasted into Apps Script and deployed by hand, so a copy of
  // the extension can be newer than the script behind it. An older script doesn't
  // know "forget" and falls through to its thread branch, so say that plainly
  // instead of leaving a button that does nothing.
  const OLD_HUB = "Your Team hub script is older than this extension - it doesn't know how to remove a user yet. Copy team-hub.gs again (the button above), paste it into Apps Script and deploy a new version.";
  const hubErr = (r) => (r && r.ok) ? "" : (r && /thread not found|unknown op/i.test(String(r.error || "")) ? OLD_HUB : ((r && r.error) || "Didn't work."));

  // 🔔 to many at once: everyone, only those not on this version, or people you
  // tick. Same pipe as each row's Notify (one hub "nudge" per person, sent one
  // after another), so the hub's own limits and the "no extension yet" answer
  // apply per person and are reported per person.
  function bulkNotify(people, myInstall) {
    const wrap = el("div", "hb-bulk");
    wrap.style.cssText = "margin:4px 0 10px;";
    const others = people.map((g) => g.row).filter((u) => !(myInstall && u.install === myInstall) && String(u.cuUserId || "").trim());
    const behind = others.filter((u) => u.version && cmpV(u.version, VERSION) < 0);
    const bar = el("div");
    bar.style.cssText = "display:flex;gap:6px;flex-wrap:wrap;align-items:center;";
    const panel = el("div");
    panel.style.cssText = "display:none;margin-top:8px;padding:10px;border:1px solid var(--border);border-radius:10px;background:var(--card);";
    let mode = "";
    const open = (m) => {
      if (mode === m && panel.style.display !== "none") { panel.style.display = "none"; mode = ""; return; }
      mode = m;
      panel.style.display = "";
      panel.textContent = "";
      const head = el("div", "", m === "all" ? "Message to everyone (" + others.length + ")" : m === "behind" ? "Message to the " + behind.length + " not on v" + VERSION : "Message to the people you tick");
      head.style.cssText = "font-weight:600;font-size:13px;margin-bottom:6px;";
      panel.appendChild(head);
      let picks = null;
      if (m === "pick") {
        picks = el("div");
        picks.style.cssText = "display:flex;flex-wrap:wrap;gap:4px 14px;margin:0 0 8px;font-size:12.5px;max-height:160px;overflow:auto;";
        for (const u of others) {
          const lab = el("label");
          lab.style.cssText = "display:inline-flex;gap:5px;align-items:center;margin:0;font-weight:400;";
          const cb = el("input"); cb.type = "checkbox"; cb.value = String(u.cuUserId); cb._u = u;
          lab.append(cb, (u.name || "Someone") + (u.version ? " · v" + u.version : ""));
          picks.appendChild(lab);
        }
        const tick = el("div"); tick.style.cssText = "display:flex;gap:8px;margin:-2px 0 8px;";
        const allB = el("button", "hb-mini", "Tick all"); allB.type = "button"; allB.onclick = () => picks.querySelectorAll("input").forEach((c) => { c.checked = true; });
        const behB = el("button", "hb-mini", "Tick those not on v" + VERSION); behB.type = "button"; behB.onclick = () => picks.querySelectorAll("input").forEach((c) => { c.checked = !!(c._u.version && cmpV(c._u.version, VERSION) < 0); });
        const noneB = el("button", "hb-mini", "None"); noneB.type = "button"; noneB.onclick = () => picks.querySelectorAll("input").forEach((c) => { c.checked = false; });
        tick.append(allB, behB, noneB);
        panel.append(picks, tick);
      }
      const ta = el("textarea");
      ta.rows = 2; ta.maxLength = 300;
      ta.style.cssText = "width:100%;box-sizing:border-box;font:inherit;font-size:12.5px;";
      ta.value = m === "behind" ? "Please open Personal ClickUp Manager (click its icon) so it updates to v" + VERSION + " - if it doesn't, go to General › App › Version and updates and press Check for updates." : "";
      ta.placeholder = "What should they see? e.g. please log your hours before you finish today";
      const row = el("div"); row.style.cssText = "display:flex;gap:8px;align-items:center;margin-top:6px;flex-wrap:wrap;";
      const go = el("button", "hb-mini", "Send"); go.type = "button";
      const no = el("button", "hb-mini", "Cancel"); no.type = "button";
      const out = el("span", "hint", "");
      no.onclick = () => { panel.style.display = "none"; mode = ""; };
      go.onclick = async () => {
        const text = ta.value.trim();
        if (!text) { ta.focus(); out.textContent = "Write the message first."; return; }
        const list = m === "all" ? others : m === "behind" ? behind : [...picks.querySelectorAll("input:checked")].map((c) => c._u);
        if (!list.length) { out.textContent = m === "pick" ? "Tick at least one person." : "Nobody to send it to."; return; }
        if (list.length > 20) out.textContent = "Note: the Team hub takes up to 20 messages an hour from one computer - the rest will be refused for now.";
        go.disabled = true; no.disabled = true;
        const sent = [], missed = [];
        for (let i = 0; i < list.length; i++) {
          const u = list[i];
          go.textContent = "Sending " + (i + 1) + " of " + list.length + "…";
          const rr = await hub("nudge", { toUser: String(u.cuUserId || ""), taskId: "", taskName: "", taskUrl: "", text }, false);
          if (rr && rr.ok) sent.push(u.name || "someone");
          else missed.push((u.name || "someone") + " (" + (rr && rr.reason === "no-extension" ? "hasn't opened the extension since the hub was set up" : hubErr(rr)) + ")");
        }
        go.disabled = false; no.disabled = false; go.textContent = "Send";
        out.textContent = (sent.length ? "Sent to " + sent.length + " ✓ - each sees it within a few minutes as a notification." : "") +
          (missed.length ? (sent.length ? " " : "") + "Not sent: " + missed.join(", ") + "." : "");
        out.style.color = missed.length && !sent.length ? "var(--red)" : "";
      };
      row.append(go, no, out);
      panel.append(ta, row);
      ta.focus();
    };
    const mk = (label, title, m, disabled) => { const b = el("button", "hb-mini", label); b.type = "button"; b.title = title; b.disabled = !!disabled; b.onclick = () => open(m); bar.appendChild(b); return b; };
    mk("🔔 Notify everyone", "Send everyone (except you) a message in their extension", "all", !others.length);
    mk("🔔 Notify those not on v" + VERSION + " (" + behind.length + ")", "Only the people whose copy last reported an older version - with a ready-made 'please update' message you can change", "behind", !behind.length);
    mk("🔔 Choose people…", "Tick who should get the message", "pick", !others.length);
    wrap.append(bar, panel);
    return wrap;
  }
  let youOwner = false; // this copy holds the hub's admin key (sets roles)
  // The Role column can be hidden (settings.hubRoleCol = false): a class on the table.
  function paintRoleCol(tbl) {
    try { chrome.storage.local.get("settings").then((g) => { const s = (g && g.settings) || {}; tbl.classList.toggle("hb-norole", s.hubRoleCol === false); tbl.classList.toggle("hb-noperf", s.hubPerfCol !== true); }).catch(() => {}); } catch (e) {}
  }
  try { chrome.storage.onChanged.addListener((ch, area) => { if (area === "local" && ch.settings) document.querySelectorAll("table.hb-users").forEach(paintRoleCol); }); } catch (e) {}
  // The rows' dots and Last active are worked out again every minute (a row drawn
  // 20 minutes ago must not still say Active now while its picture's card says
  // Offline), and every 3 minutes the times are re-read from the hub, quietly.
  let presencePaint = [], presenceAt = 0;
  setInterval(async () => {
    const box = $("hubAdmUsers");
    if (!presencePaint.length || !box || !box.isConnected || document.hidden) return;
    if (Date.now() - presenceAt >= 3 * 60000) {
      presenceAt = Date.now();
      const rr = await hub("users", {}, true).catch(() => null);
      if (rr && rr.ok) {
        const by = new Map((rr.users || []).map((x) => [String(x.install), x]));
        for (const p of presencePaint) { const f = by.get(String(p.u.install)); if (f) Object.assign(p.u, { onAt: f.onAt, actAt: f.actAt, lastSeen: f.lastSeen, day: f.day }); }
      }
    }
    for (const p of presencePaint) p.paint();
  }, 60000);
  let usersNote = ""; // what the last row action did, shown under the list once it reloads
  async function loadUsers() {
    const box = $("hubAdmUsers");
    if (!box) return;
    presencePaint = []; presenceAt = Date.now();
    // Keep what's shown while it reloads, and say so (no blank flash).
    let note = box.querySelector(".hb-usersnote");
    if (note) note.firstChild.textContent = "Updating…"; else box.textContent = "Loading…";
    const r = await hub("users", {}, true);
    const myInstall = ((await send({ type: "HUB_INFO" })) || {}).install || "";
    box.textContent = "";
    if (!r || !r.ok) { box.appendChild(el("div", "hb-msg err", (r && r.error) || "Couldn't load the users.")); return; }
    const people = dedupeUsers(r.users);
    const extra = people.reduce((n, g) => n + (g.helper ? 0 : g.dupes.length), 0); // helper copies are not leftovers
    // What these numbers are: each copy's own last check-in.
    note = el("div", "hint hb-usersnote");
    note.style.cssText = "display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:6px;";
    note.appendChild(el("span", "", "Checked " + new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) +
      ". A version here is what that copy last reported, not what it is running right now: a copy checks in when someone opens it (at most hourly), at least once a day, and straight after it updates. So a version can lag by up to a day - ↻ re-reads the row, 🔔 asks the person to open their extension." +
      (r.presence ? " The dot on a picture: green = active now, yellow = away (Chrome open, no keyboard or mouse for 15 min), grey = offline. It's only a time - nothing about what they're doing." : " To see who is active now (a green dot on each picture), copy team-hub.gs again and deploy a new version of the hub.")));
    const rf = el("button", "hb-mini", "↻ Refresh"); rf.type = "button"; rf.onclick = () => loadUsers();
    note.appendChild(rf);
    box.appendChild(note);
    const st = r.settings || {};
    const stats = el("div", "hb-stats");
    const day = 86400000, nowMs = Date.now();
    const since = (g) => nowMs - presence(g.row).last;
    const oldV = people.filter((g) => g.row.version && cmpV(g.row.version, VERSION) < 0).length;
    const nums = [[people.length, "people"]].concat(r.presence ? [[people.filter((g) => presence(g.row).k === "on").length, "active now"]] : []).concat([[people.filter((g) => since(g) < day).length, "active today"],
      [people.filter((g) => since(g) < 7 * day).length, "active this week"], [oldV, "on an older version"]]);
    if (extra) nums.push([extra, extra === 1 ? "older copy" : "older copies"]);
    for (const [n, l] of nums) { const s = el("span"); s.appendChild(el("b", "", String(n))); s.append(l); stats.appendChild(s); }
    box.appendChild(stats);
    box.appendChild(bulkNotify(people, myInstall));
    const set = el("div", "hb-bar");
    const slow = el("select");
    for (const [v, l] of [[0, "Slow mode off"], [1, "1 message / min"], [5, "1 message / 5 min"], [15, "1 message / 15 min"], [60, "1 message / hour"]]) { const o = el("option", "", l); o.value = String(v); if (Number(st.slowMin || 0) === v) o.selected = true; slow.appendChild(o); }
    const pubL = el("label"); pubL.style.cssText = "font-size:12.5px;display:flex;gap:6px;align-items:center;";
    const pub = el("input"); pub.type = "checkbox"; pub.checked = !!st.filesPublic;
    pubL.append(pub, "Everyone can see the screenshots people attach in Help & issues (otherwise only admins)");
    pubL.title = "When someone reports a problem in Help & issues with a screenshot, the other people reading that thread see it too when this is ticked. Unticked, only admins see screenshots - safer, because a screenshot can show a client's data.";
    const saveSet = async () => { await hub("settings", { slowMin: Number(slow.value), filesPublic: pub.checked }, true); };
    slow.onchange = saveSet; pub.onchange = saveSet;
    // The team's PageSpeed key: every copy without its own key uses it (Site monitor's Page column).
    const psiL = el("label"); psiL.style.cssText = "font-size:12.5px;display:flex;gap:6px;align-items:center;flex-wrap:wrap;";
    const psi = el("input"); psi.type = "password"; psi.autocomplete = "off"; psi.placeholder = st.psiKey ? (st.psiKey.split(",").length > 1 ? st.psiKey.split(",").length + " keys saved" : "A key is saved") + " - paste to replace" : "AIza…, AIza… (one or more)"; psi.style.cssText = "width:300px;margin:0;";
    const psiSave = el("button", "", "Save"); psiSave.type = "button";
    const psiMsg = el("span", "hint", st.psiKey ? "✓ Everyone uses " + (st.psiKey.split(",").length > 1 ? "these " + st.psiKey.split(",").length + " keys (the next when one is used up)" : "it") : "");
    psiSave.onclick = async () => {
      const ks = psi.value.split(/[\s,;]+/).filter(Boolean), v = ks.join(",");
      if (!ks.length || ks.some((k) => !/^[A-Za-z0-9_-]{20,60}$/.test(k))) { psiMsg.textContent = "That doesn't look like an API key (each starts with AIza…; separate several with commas)."; return; }
      psiSave.disabled = true; psiMsg.textContent = "Saving…";
      const r = await hub("settings", { psiKey: v }, true).catch(() => null);
      psiSave.disabled = false;
      psiMsg.textContent = r && r.ok ? "✓ Saved " + ks.length + " key" + (ks.length > 1 ? "s" : "") + " - everyone's extension uses " + (ks.length > 1 ? "them (the next when one is used up)" : "it") + " from their next check-in (straight after updating)." : (r && r.error) || "Couldn't save (update the team hub first).";
      if (r && r.ok) { psi.value = ""; send({ type: "HUB_HELLO_NOW" }).catch(() => {}); }
    };
    psiL.append("PageSpeed key for everyone:", psi, psiSave, psiMsg);
    psiL.title = "Site monitor's Page column and each client's Performance card need a free Google PageSpeed Insights API key. Saved here, every copy that has no key of its own uses it. Paste several keys separated by commas: when Google says one is used up for the day, the next is used. In Google Cloud, restrict the key to the PageSpeed Insights API only.";
    set.append(slow, pubL, psiL);
    box.appendChild(set);
    // One line under the table for whatever the row buttons have to report, so a
    // ↻ that found nothing new or a send that was refused doesn't vanish.
    const msg = el("div", "hb-msg");
    msg.style.display = "none";
    const say = (t, bad) => { msg.style.display = t ? "" : "none"; msg.textContent = t || ""; msg.className = "hb-msg" + (bad ? " err" : ""); };
    if (usersNote) { say(usersNote); usersNote = ""; }
    const tbl = el("table", "hb-users");
    tbl.dataset.long = "hub-users"; tbl.dataset.longRows = "tr.hb-urow"; tbl.dataset.longMax = "15";
    paintRoleCol(tbl);
    const hr = el("tr");
    for (const [h, cls] of [["", ""], ["Name", ""], ["Role", "c-role"], ["Performance", "c-perf"], ["Health", "c-perf"], ["Version (reported)", ""], ["Last active", ""], ["", ""], ["", ""]]) hr.appendChild(el("th", cls, h));
    youOwner = !!r.youOwner;
    tbl.appendChild(hr);
    for (const g of people) drawUser(tbl, g, myInstall, say);
    box.appendChild(tbl);
    if (extra) {
      const all = el("button", "hb-mini", "Remove all " + extra + " older cop" + (extra === 1 ? "y" : "ies"));
      all.type = "button";
      all.style.marginTop = "8px";
      all.title = "Delete the leftover rows for people who appear more than once. The copy each of them is using now is untouched.";
      all.onclick = async () => {
        if (!confirm("Remove " + extra + " older cop" + (extra === 1 ? "y" : "ies") + "?\n\nThese are rows the same people left behind by reinstalling or using a second Chrome profile. The copy each person uses now stays in the list, and nothing changes on anybody's computer."))
          return;
        all.disabled = true; all.textContent = "Removing…";
        let done = 0, stop = "";
        for (const g of people) {
          if (g.helper) continue;
          for (const d of g.dupes) {
            const rr = await hub("mod", { op: "forget", install: d.install }, true);
            if (rr && rr.ok) { done++; continue; }
            stop = hubErr(rr);
            break;
          }
          if (stop) break;
        }
        if (stop) say(done ? "Removed " + done + " of " + extra + ", then stopped: " + stop : stop, true);
        loadUsers();
      };
      box.appendChild(all);
    }
    box.insertBefore(msg, tbl); // above the list, where the row buttons are (the list can be long)
  }

  // One person's row, plus the two rows that fold out of it: their older copies
  // and the Notify composer.
  function drawUser(tbl, g, myInstall, say) {
    const u = g.row;
    const mine = !!(myInstall && u.install === myInstall);
    if (mine) u._mine = true;
    const dupRow = el("tr"); dupRow.style.display = "none";
    const noteRow = el("tr"); noteRow.style.display = "none";
    const tr = el("tr", "hb-urow");
    const c0 = el("td"); c0.appendChild(presenceAvatar(u)); tr.appendChild(c0);
    const cn = el("td");
    const un = el("div", "hb-uname hb-click", u.name || "(no name)");
    un.title = "See their day: the task they're on, Due today and This week";
    un.onclick = (e) => { e.stopPropagation(); openDayPop(u, un); };
    cn.appendChild(un);
    if (g.dupes.length) {
      const label = () => g.helper ? (g.dupes.length + 1) + " copies" : g.dupes.length + " older cop" + (g.dupes.length === 1 ? "y" : "ies");
      const more = el("button", "hb-mini", "▸ " + label());
      more.type = "button";
      more.style.marginTop = "3px";
      more.title = g.helper ? "Every Chrome profile helping with this Google account (one per computer). One Approve on this row approves them all." : "The same person on an older install id - from a reinstall or a second Chrome profile. Only the copy they are using now is listed above.";
      more.onclick = () => { const open = dupRow.style.display === "none"; dupRow.style.display = open ? "" : "none"; more.textContent = (open ? "▾ " : "▸ ") + label(); };
      cn.appendChild(more);
    }
    tr.appendChild(cn);
    // Role: the owner (who holds the admin key) sets User / Admin; shows "Admin"
    // for the owner's own row, which can't be changed.
    const cr = el("td", "c-role");
    if (u.role === "owner") cr.appendChild(el("span", "hb-role adm", "Admin"));
    else if (youOwner) {
      const sel = el("select", "hb-rolesel");
      for (const [v, l] of [["user", "User"], ["admin", "Admin"]]) { const o = el("option", "", l); o.value = v; if ((u.role || "user") === v) o.selected = true; sel.appendChild(o); }
      sel.title = "Admins get the Team hub tools (users, notices, Help & issues moderation) - not publishing versions or shared settings, which need your GitHub token.";
      sel.onchange = async () => {
        const want = sel.value;
        if (want === "admin" && !confirm("Make " + (u.name || "this person") + " an admin?\n\nThey get the Team hub tools: this users list, notices, notifying people and moderating Help & issues. They can't change roles or touch you.")) { sel.value = u.role || "user"; return; }
        sel.disabled = true;
        const rr = await hub("mod", { op: "role", install: u.install, role: want }, true);
        sel.disabled = false;
        if (!(rr && rr.ok)) { sel.value = u.role || "user"; say(hubErr(rr), true); return; }
        u.role = want;
        say((u.name || "They") + (want === "admin" ? " is now an admin (their copy picks it up the next time it checks in)." : " is a user again."));
      };
      cr.appendChild(sel);
    } else cr.appendChild(el("span", "hb-role" + (u.role === "admin" ? " adm" : ""), u.role === "admin" ? "Admin" : "User"));
    tr.appendChild(cr);
    // Performance / Health: the summary that person's copy sent with its check-in.
    const sm = u.perf || null, p = sm && sm.p, hh = sm && sm.h;
    const col = (s) => s == null ? "var(--muted)" : s >= 80 ? "#16a34a" : s >= 60 ? "#d97706" : "#dc2626";
    const cpf = el("td", "c-perf");
    if (p && (p.m || p.a)) {
      const main = (p.m && p.m.s != null ? p.m : p.a);
      const big = el("b", "hb-score", main.s == null ? "—" : String(main.s)); big.style.color = col(main.s);
      cpf.appendChild(big);
      cpf.appendChild(el("small", "hb-sub", "wk " + (p.w && p.w.s != null ? p.w.s : "—") + " · mo " + (p.m && p.m.s != null ? p.m.s : "—") + " · all " + (p.a && p.a.s != null ? p.a.s : "—")));
      const pt = (o) => o ? [o.h != null ? "time " + o.h : "", o.d != null ? "deadlines " + o.d : "", o.e != null ? "estimates " + o.e : ""].filter(Boolean).join(", ") : "";
      cpf.title = "Rating out of 100 (time tracked 40%, deadlines met 35%, estimates held 25%). Leave days don't count.\nThis month: " + pt(p.m) + "\nAll 12 weeks: " + pt(p.a) + "\nLast 4 weeks: " + (p.fin4 || 0) + " finished, " + (p.late4 || 0) + " of them late" + (sm.at ? "\nAs of " + new Date(sm.at).toLocaleString() : "");
    } else { cpf.appendChild(el("span", "hint", "-")); cpf.title = "Not reported yet - it comes with their next check-in on v4.1.4 or newer."; }
    tr.appendChild(cpf);
    const chl = el("td", "c-perf");
    if (hh) {
      const chip = (n, label, bad) => { const c = el("span", "hb-hc" + (n && bad ? " bad" : ""), n + " " + label); chl.appendChild(c); };
      chip(hh.od || 0, "overdue", true); chip(hh.ne || 0, "no est", true); chip(hh.bl || 0, "blocked", true);
      if (p && p.late4) chip(p.late4, "late", true);
      chl.title = (hh.open || 0) + " open tasks · " + (hh.od || 0) + " overdue · " + (hh.ne || 0) + " without an estimate · " + (hh.nd || 0) + " without a due date · " + (hh.bl || 0) + " blocked / waiting" + (p ? " · " + (p.late4 || 0) + " finished late (4 weeks)" : "") + (sm.at ? "\nAs of " + new Date(sm.at).toLocaleString() : "");
    } else {
      chl.appendChild(el("span", "hint", "-"));
      chl.title = sm ? "Their copy couldn't read their open tasks from ClickUp at the last check-in (ClickUp busy or offline) - it tries again within about 20 minutes once they're on v4.2.6."
        : "Not reported yet - it comes with their next check-in.";
    }
    tr.appendChild(chl);
    const cv = el("td", "", u.version ? "v" + u.version : "-"); if (u.version && cmpV(u.version, VERSION) < 0) cv.style.color = "#b45309";
    if (u.lastSeen) cv.title = "Reported " + ago(u.lastSeen) + " (" + new Date(u.lastSeen).toLocaleString() + ")";
    tr.appendChild(cv);
    const pz = presence(u);
    const cl = el("td", presenceCls(pz), presenceWord(pz));
    if (pz.label) cl.title = pz.label;
    tr.appendChild(cl);
    const paintPresence = () => {
      const pz2 = presence(u);
      cl.textContent = presenceWord(pz2);
      cl.className = presenceCls(pz2);
      cl.title = pz2.label || "";
      const ow = c0.querySelector(".hb-avw");
      if (ow) ow.replaceWith(presenceAvatar(u));
    };
    presencePaint.push({ u, paint: paintPresence });
    tr.appendChild(el("td", "", u.state === "banned" ? "Banned" : u.state === "muted" ? "Muted until " + new Date(u.mutedUntil).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : ""));
    const ca = el("td");
    ca.style.whiteSpace = "nowrap";
    const mini = (label, title, fn) => { const b = el("button", "hb-mini", label); b.type = "button"; if (title) b.title = title; b.onclick = () => fn(b); ca.appendChild(b); return b; };

    // ↻ re-reads this one row. It cannot make a copy check in - only that copy
    // decides when to - so it says which of the two happened rather than
    // pretending the number is live.
    mini("↻", "Re-read this person's row from the hub. The version only changes here once their own copy checks in; 🔔 asks them to open it.", async (b) => {
      const was = b.textContent; b.disabled = true; b.textContent = "…";
      const rr = await hub("users", {}, true);
      b.disabled = false; b.textContent = was;
      const fresh = rr && rr.ok && (rr.users || []).find((x) => String(x.install) === String(u.install));
      if (!fresh) { say(hubErr(rr) || "That copy is no longer in the hub - refresh the list.", true); return; }
      const moved = String(fresh.version || "") !== String(u.version || "");
      Object.assign(u, fresh);
      cv.textContent = fresh.version ? "v" + fresh.version : "-";
      cv.style.color = fresh.version && cmpV(fresh.version, VERSION) < 0 ? "#b45309" : "";
      cv.title = fresh.lastSeen ? "Reported " + ago(fresh.lastSeen) + " (" + new Date(fresh.lastSeen).toLocaleString() + ")" : "";
      paintPresence();
      const who = u.name || "That copy";
      say(moved
        ? who + " now reports " + (fresh.version ? "v" + fresh.version : "no version") + "."
        : who + " still reports " + (fresh.version ? "v" + fresh.version : "no version") + ", last checked in " + (fresh.lastSeen ? ago(fresh.lastSeen) : "never") + ". Their copy decides when to check in - 🔔 asks them to open it.");
    });

    if (!mine) {
      // 🔔 goes down the same pipe as the reminder one teammate sends another on a
      // task: a desktop notification plus a line in their Reminders tab. No task,
      // so it is just the message - editable, because "update please" and "can you
      // log your hours" are different asks.
      const canNotify = !!String(u.cuUserId || "").trim();
      const nb = mini("🔔 Notify", canNotify
        ? "Send this person a message in their extension - a desktop notification, and a line under From teammates in their Reminders tab."
        : "No ClickUp id for this copy yet, so the hub has no way to address it. It gets one the next time they open the extension with ClickUp connected.",
        () => { const open = noteRow.style.display === "none"; noteRow.style.display = open ? "" : "none"; if (open) ta.focus(); });
      nb.disabled = !canNotify;
      const ING = { approve: "Approving", unapprove: "Unapproving", ban: "Banning", unban: "Unbanning", mute: "Muting", unmute: "Unmuting" };
      const ED = { approve: "Approved", unapprove: "Unapproved", ban: "Banned", unban: "Unbanned", mute: "Muted for 24 h", unmute: "Unmuted" };
      const act = (label, o, list) => mini(label, "", async (b) => {
        const all = list || [u], who = u.name || "this copy"; b.disabled = true;
        for (let i = 0; i < all.length; i++) {
          b.textContent = (ING[o.op] || "Saving") + (all.length > 1 ? " " + (i + 1) + " of " + all.length : "") + "…";
          const rr = await hub("mod", { install: all[i].install, ...o }, true);
          if (!(rr && rr.ok)) { b.disabled = false; b.textContent = label; say((i ? "Stopped after " + i + " of " + all.length + ": " : "") + hubErr(rr), true); return; }
        }
        usersNote = "✓ " + (ED[o.op] || "Done") + ": " + who + (all.length > 1 ? " (" + all.length + " copies)" : "") + ".";
        loadUsers(); });
      // Approval: a new copy gets the clients' Google data, technical reports and the PageSpeed key only once approved.
      // A helper row approves every copy of that Google account at once; a copy added later shows "Approve 1 new"
      // (never approved by itself: any copy could call itself after that account).
      if (g.helper && u.role === "user") {
        const all = [u].concat(g.dupes), todo = all.filter((x) => !x.approved);
        if (!todo.length) act("Unapprove", { op: "unapprove" }, all);
        else act(todo.length === all.length ? "✓ Approve" + (all.length > 1 ? " all " + all.length : "") : "✓ Approve " + todo.length + " new", { op: "approve" }, todo);
      } else if (u.role === "user") { if (u.approved) act("Unapprove", { op: "unapprove" }); else act("✓ Approve", { op: "approve" }); }
      if (u.state === "banned") act("Unban", { op: "unban" }); else act("Ban", { op: "ban" });
      if (u.state === "muted") act("Unmute", { op: "unmute" }); else if (u.state !== "banned") act("Mute 24 h", { op: "mute", hours: 24 });
      mini("✕", "Remove this copy from the list. It comes back the next time that computer opens the extension.", async (b) => {
        if (!confirm("Remove " + (u.name || "this copy") + " from the list?\n\nThis only deletes the hub's row. Nothing changes on their computer, and the row comes back the next time they open the extension."))
          return;
        b.disabled = true;
        const rr = await hub("mod", { op: "forget", install: u.install }, true);
        if (rr && rr.ok) { loadUsers(); return; }
        b.disabled = false;
        say(hubErr(rr), true);
      });
    } else {
      ca.appendChild(el("span", "hint", "you"));
    }
    tr.appendChild(ca);
    tbl.appendChild(tr);

    if (g.dupes.length) {
      const dc = el("td"); dc.colSpan = 9; dc.style.paddingTop = "0";
      for (const d of g.dupes) {
        const line = el("div");
        line.style.cssText = "display:flex;gap:8px;align-items:center;font-size:12px;color:var(--muted);padding:2px 0;";
        line.appendChild(el("span", "", (d.version ? "v" + d.version : "no version") + " · last active " + (d.lastSeen ? ago(d.lastSeen) : "never") + " · id " + String(d.install || "?").slice(0, 8)));
        const x = el("button", "hb-mini", "✕ Remove"); x.type = "button";
        x.title = "Delete this leftover row. The copy " + (u.name || "this person") + " uses now is not touched.";
        x.onclick = async () => {
          // Asks, like the other two Remove buttons do. Deleting a row is easy to
          // undo (it comes back on that copy's next check-in) but it should never
          // happen on a stray click, and the dialog is where the install id and
          // the date get read properly.
          if (!confirm("Remove this older copy of " + (u.name || "this person") + "?\n\n" +
            (d.version ? "v" + d.version : "No version") + ", last active " + (d.lastSeen ? ago(d.lastSeen) : "never") + ", id " + String(d.install || "?").slice(0, 8) + ".\n\n" +
            "The copy they are using now stays in the list, and nothing changes on their computer."))
            return;
          x.disabled = true;
          const rr = await hub("mod", { op: "forget", install: d.install }, true);
          if (rr && rr.ok) { loadUsers(); return; }
          x.disabled = false;
          say(hubErr(rr), true);
        };
        line.appendChild(x);
        dc.appendChild(line);
      }
      dupRow.appendChild(dc);
      tbl.appendChild(dupRow);
    }

    if (mine) return;
    const behind = u.version && cmpV(u.version, VERSION) < 0;
    const nc = el("td"); nc.colSpan = 9; nc.style.paddingTop = "0";
    const form = el("div");
    form.style.cssText = "display:flex;gap:6px;flex-wrap:wrap;align-items:flex-start;padding:2px 0 8px;";
    const ta = el("textarea");
    ta.rows = 2; ta.maxLength = 300;
    ta.style.cssText = "flex:1;min-width:240px;font:inherit;font-size:12.5px;";
    ta.value = behind
      ? "Please open Personal ClickUp Manager (click its icon) so it updates to v" + VERSION + " - this list still shows you on v" + u.version + "."
      : "";
    ta.placeholder = "What should they see? e.g. please log your hours before you finish today";
    const go = el("button", "hb-mini", "Send"); go.type = "button";
    const no = el("button", "hb-mini", "Cancel"); no.type = "button";
    const cnt = el("span", "hint", "");
    const count = () => { cnt.textContent = ta.value.trim().length + "/300"; };
    ta.oninput = count; count();
    no.onclick = () => { noteRow.style.display = "none"; };
    go.onclick = async () => {
      const text = ta.value.trim();
      if (!text) { ta.focus(); say("Write what to tell them first.", true); return; }
      go.disabled = true; go.textContent = "Sending…";
      const rr = await hub("nudge", { toUser: String(u.cuUserId || ""), taskId: "", taskName: "", taskUrl: "", text }, false);
      go.disabled = false; go.textContent = "Send";
      if (rr && rr.ok) { noteRow.style.display = "none"; say("Sent to " + (u.name || "them") + " ✓ Their extension shows it within a few minutes - as a notification, and under From teammates in their Reminders tab."); return; }
      say(rr && rr.reason === "no-extension"
        ? (u.name || "They") + " hasn't opened the extension since the Team hub was set up, so there is nowhere to deliver it yet."
        : hubErr(rr), true);
    };
    form.append(ta, go, no, cnt);
    nc.appendChild(form);
    noteRow.appendChild(nc);
    tbl.appendChild(noteRow);
  }

  const boot = () => { start(); startAdmin(); };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot); else boot();
  window.addEventListener("hashchange", () => { if (location.hash === "#hub") start(); });
})();
