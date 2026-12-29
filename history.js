// 🕘 History: every change you make from the extension, with what it was before, so
// a wrong edit can be looked at and put back days later (Ctrl+Z keeps only the last 20).
//
// Kept in this browser (IndexedDB "pcm-history"), 90 days, at most 1500 changes.
// The background writes it (undoPush in background.js: descriptions, dates, estimate,
// status, priority, name, people, tracked time, My notes, client notes, reminders,
// drafts) and puts things back (HIST_NOW / HIST_BACK). Pages show it: PcmHist.open()
// for everything, PcmHist.open({ taskId, name }) for one task.
(() => {
  "use strict";
  const DAYS = 90, MAX = 1500; // MAX for changes and, apart, for starts / stops / completions, so those never push a change out
  let dbP = null;
  const db = () => dbP || (dbP = new Promise((ok, no) => {
    const r = indexedDB.open("pcm-history", 1);
    r.onupgradeneeded = () => { const s = r.result.createObjectStore("items", { keyPath: "id" }); s.createIndex("at", "at"); s.createIndex("tasks", "tasks", { multiEntry: true }); };
    r.onsuccess = () => ok(r.result);
    r.onerror = () => { dbP = null; no(r.error); };
  }));
  const run = async (mode, fn) => { const d = await db(); return new Promise((ok, no) => { const t = d.transaction("items", mode), rq = fn(t.objectStore("items")); t.oncomplete = () => ok(rq && rq.result); t.onerror = t.onabort = () => no(t.error); }); };
  // Your own data worth looking back at. Settings, colours and the like stay out: Ctrl+Z covers
  // them, and a setting can hold a key.
  const LOCAL = { taskNotes: "My notes", clientNotes: "Client notes", reminders: "Reminder", localTasks: "Draft task" };
  const keep = (e) => !!e && Array.isArray(e.ops) && e.ops.length > 0 && (e.kind === "cu" || e.kind === "slack" || e.ops.every((o) => o.key in LOCAL));
  async function put(e) {
    if (!keep(e)) return;
    await run("readwrite", (s) => s.put({ ...e, tasks: [...new Set(e.ops.flatMap((o) => [o.taskId, o.toId, ...(o.key === "taskNotes" ? Object.keys(o.sub || {}) : [])]).filter(Boolean).map(String))] }));
    if (Math.random() < 0.05) trim().catch(() => {});
  }
  const get = (id) => run("readonly", (s) => s.get(id));
  const all = async (taskId) => ((await run("readonly", (s) => (taskId ? s.index("tasks").getAll(String(taskId)) : s.getAll()))) || []).sort((a, b) => b.at - a.at);
  async function mark(id, i) { const e = await get(id); if (e) { e.back = { ...(e.back || {}), [i]: Date.now() }; await run("readwrite", (s) => s.put(e)); } }
  async function trim() {
    const l = await all(), old = [], n = [0, 0];
    for (const e of l) if (++n[e.ops[0].t === "did" ? 1 : 0] > MAX || Date.now() - e.at > DAYS * 864e5) old.push(e);
    if (old.length) await run("readwrite", (s) => { let r; for (const e of old) r = s.delete(e.id); return r; });
  }

  // ---- what a change was, in words (also used by the tests) ----
  const dur = (ms) => { const m = Math.round((Number(ms) || 0) / 6e4), h = Math.floor(m / 60); return (h ? h + "h" : "") + (m % 60 || !h ? (h ? " " : "") + (m % 60) + "m" : ""); };
  const day = (ms) => new Date(ms).toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" });
  const clock = (ms) => new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const FIELD = {
    due: ["Due date", (v) => (v.dueDateMs ? day(v.dueDateMs) + (v.dueDateHasTime ? ", " + clock(v.dueDateMs) : "") : "none")],
    start: ["Start date", (v) => (v.startDateMs ? day(v.startDateMs) : "none")],
    estimate: ["Estimate", (v) => (v.estimateMs ? dur(v.estimateMs) : "none")],
    status: ["Status", (v) => v.status || "none"],
    priority: ["Priority", (v) => v.priority || "none"],
    name: ["Name", (v) => v.name || ""],
  };
  const NEED = { due: "dueDateMs", start: "startDateMs", estimate: "estimateMs", status: "status", priority: "priority", name: "name" };
  const entryText = (e, task) => (e ? dur(e.endMs - e.startMs) + " · " + day(e.startMs) + ", " + clock(e.startMs) + " – " + clock(e.endMs) + (e.description ? " · " + e.description : "") + (task ? "\non " + task : "") : "(no such time entry)");
  // Notes, reminders, drafts: their words, one per line.
  function words(v) {
    if (v == null) return "";
    if (typeof v !== "object") return String(v);
    if (Array.isArray(v)) return v.map(words).filter(Boolean).join("\n");
    const out = [];
    for (const k of ["title", "name", "text", "note", "desc", "description", "md"]) if (typeof v[k] === "string" && v[k].trim()) out.push(v[k].trim());
    for (const [k, w] of [["at", "at "], ["dueAt", "due "], ["dueDateMs", "due "], ["startDateMs", "start "]]) if (Number(v[k]) > 1e12) out.push(w + day(Number(v[k])) + ", " + clock(Number(v[k])));
    if (Array.isArray(v.notes)) out.push(words(v.notes));
    return out.join("\n");
  }
  const DID = { start: "Timer started", stop: "Timer stopped", complete: "Completed" };
  const slackText = (it, open) => (open ? "Open" : "Done / answered") + "\n" + (it.whoName || "Someone") + (it.kind === "dm" ? " (DM)" : it.channel ? " in #" + it.channel : "") + "\n" + (it.text || "");
  const slackOpen = (it) => !it.doneAt && !it.answeredAt;
  // One change -> { before, after (undefined when not known) } as texts; now(v) -> the same for how it is now.
  function texts(op) {
    if (op.t === "made") return { before: op.name + "\n" + (op.client ? op.client + "\n" : "") + (op.dueDateMs ? "Due " + day(op.dueDateMs) : "Created with no due date, so it isn't in Today, This week or any other dated list until you give it one."), after: undefined, now: () => "" };
    if (op.t === "slack") return { before: slackText(op.item, slackOpen(op.item)), after: undefined, now: (v) => slackText(op.item, v.open) };
    if (op.t === "did" && !op.before) return { before: op.name + (op.ms ? "\nTracked " + dur(op.ms) + " this time" : ""), after: undefined, now: () => "" };
    if (op.t === "desc") return { before: op.before || "", after: op.after, now: (v) => v.text || "" };
    if (op.t === "fields" || op.t === "did") {
      const line = (v) => (v ? op.fields.filter((f) => FIELD[f] && NEED[f] in v).map((f) => FIELD[f][0] + ": " + FIELD[f][1](v)).join("\n") : undefined);
      return { before: line(op.before), after: line(op.after), now: line };
    }
    if (op.t === "person") return { before: op.name + (op.added ? " was not on the task" : " was on the task"), after: op.name + (op.added ? " is on the task" : " is not on the task"), now: (v) => op.name + (v.on ? " is on the task" : " is not on the task") };
    if (op.t === "time") return { before: op.act === "add" ? entryText(null) : entryText(op.was, op.act === "move" ? op.name : ""), after: op.act === "remove" ? entryText(null) : entryText(op.now || op.was, op.act === "move" ? op.toName : ""), now: (v) => entryText(v.entry, op.act === "move" && v.entry ? v.on : "") };
    if (op.mode === "sub") return { before: words(Object.values(op.sub || {})), after: undefined, now: (v) => words(Object.keys(op.sub || {}).map((k) => (v.val || {})[k])) };
    if (op.mode === "item") return { before: words((op.items || []).map((x) => x.old)), after: undefined, now: (v) => words((op.items || []).map((x) => (Array.isArray(v.val) ? v.val : []).find((y) => y && String(y.id) === String(x.id)))) };
    return { before: words(op.old), after: undefined, now: (v) => words(v.val) };
  }
  const kindOf = (op) => (op.t === "made" || op.t === "did" ? op.t : op.t === "desc" ? "desc" : op.t === "slack" ? "slack" : op.t === "time" ? "time" : op.t ? "field" : "own");
  const ICON = { made: "➕", did: "▶", desc: "📝", field: "🗓", time: "⏱", slack: "💬", own: "🗒" };
  const taskOf = (op) => (op.t === "person" ? op.task : op.t === "slack" ? (op.item.whoName || "Someone") + ": " + String(op.item.text || "").replace(/\s+/g, " ").slice(0, 90) : op.name) || "";
  function title(e, op) {
    if (op.t === "made") return "Task created" + (op.dueDateMs ? "" : " (no due date)");
    if (op.t === "did") return DID[op.what] + (op.what === "stop" && op.ms ? " · " + dur(op.ms) : "");
    if (op.t === "slack") return slackOpen(op.item) ? "Slack message marked done" : "Slack message back to open";
    if (op.t === "desc") return "Description changed";
    if (op.t === "person") return (op.added ? "Added " : "Took off ") + op.name;
    if (op.t === "time") return { add: "Time added", change: "Tracked time changed", remove: "Tracked time removed", move: "Tracked time moved" }[op.act] || "Tracked time";
    if (op.t === "fields") {
      const f = op.fields[0], a = FIELD[f] && op.after && NEED[f] in op.after ? FIELD[f][1](op.after) : "";
      return (FIELD[f] ? FIELD[f][0] : "Change") + (a && f !== "name" ? ": " + FIELD[f][1](op.before) + " → " + a : " changed");
    }
    return e.label || LOCAL[op.key] || "Changed";
  }
  // Two texts as pieces with the differing words marked; equal lines at the ends are skipped first, so long ones stay quick.
  function diff(a, b, words2) {
    a = String(a || ""); b = String(b || "");
    if (a === b) return { a: [{ t: a }], b: [{ t: b }] };
    const A = a.split("\n"), B = b.split("\n"); let s = 0, e = 0;
    while (s < A.length && s < B.length && A[s] === B[s]) s++;
    while (e < A.length - s && e < B.length - s && A[A.length - 1 - e] === B[B.length - 1 - e]) e++;
    const cut = (L) => [L.slice(0, s).join("\n") + (s ? "\n" : ""), L.slice(s, L.length - e).join("\n"), (e ? "\n" : "") + L.slice(L.length - e).join("\n")];
    const x = cut(A), y = cut(B), d = words2 ? words2(x[1], y[1]) : { a: [{ t: x[1], d: true }], b: [{ t: y[1], d: true }] };
    return { a: [{ t: x[0] }, ...d.a, { t: x[2] }], b: [{ t: y[0] }, ...d.b, { t: y[2] }] };
  }

  const api = { put, get, all, mark, keep, texts, title, words, diff, NEED };
  globalThis.PcmHist = api;
  if (typeof document === "undefined") return; // the background

  // ---- the window ----
  const el = (t, c, x) => { const n = document.createElement(t); if (c) n.className = c; if (x != null) n.textContent = x; return n; };
  const btn = (c, x, f) => { const b = el("button", c, x); b.type = "button"; b.onclick = f; return b; };
  const send = (m) => new Promise((ok) => { const to = setTimeout(() => ok(null), 45000); try { chrome.runtime.sendMessage(m, (r) => { void chrome.runtime.lastError; clearTimeout(to); ok(r || null); }); } catch (e) { clearTimeout(to); ok(null); } });
  const CSS = `
  .ph-back { position: fixed; inset: 0; z-index: 2147482000; display: grid; place-items: center; padding: 16px; background: rgba(0,0,0,.42); box-sizing: border-box; }
  .ph-box { display: flex; flex-direction: column; width: min(1040px, 100%); height: min(680px, 100%); border-radius: 14px; border: 1px solid var(--border); background: var(--card, #fff); color: var(--text); box-shadow: 0 20px 60px rgba(0,0,0,.35); overflow: hidden; font-size: 12.5px; }
  .ph-h { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; padding: 12px 16px; border-bottom: 1px solid var(--border); }
  .ph-h h3 { margin: 0; font-size: 15px; flex: 1 1 200px; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .ph-h input, .ph-h select { width: auto; margin: 0; font: inherit; padding: 5px 9px; border: 1px solid var(--border); border-radius: 7px; background: var(--card); color: var(--text); }
  .ph-h input { flex: 0 1 220px; min-width: 110px; }
  .ph-m { flex: 1; min-height: 0; display: grid; grid-template-columns: minmax(240px, 340px) 1fr; }
  .ph-l { overflow: auto; border-right: 1px solid var(--border); padding: 6px; }
  .ph-d { padding: 8px 8px 4px; font-size: 11px; font-weight: 700; color: var(--muted); }
  .ph-box .ph-i { display: grid; grid-template-columns: 20px 1fr auto; gap: 1px 6px; width: 100%; margin: 0; padding: 7px 8px; border: 0; border-radius: 8px; background: none; color: var(--text); font: inherit; font-size: 12px; text-align: left; cursor: pointer; }
  .ph-box .ph-i:hover { background: var(--bg2, rgba(127,127,127,.1)); }
  .ph-box .ph-i.on { background: color-mix(in srgb, var(--indigo, #6366f1) 15%, transparent); }
  .ph-i b { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; }
  .ph-i small { color: var(--muted); font-size: 11px; }
  .ph-i .n { grid-column: 2 / 4; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .ph-p { overflow: auto; padding: 14px 16px; display: flex; flex-direction: column; gap: 10px; }
  .ph-p h4 { margin: 0; font-size: 14px; }
  .ph-w { color: var(--muted); }
  .ph-g { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
  .ph-t { min-width: 0; padding: 9px 11px; border: 1px solid var(--border); border-radius: 9px; background: var(--bg, transparent); white-space: pre-wrap; overflow-wrap: anywhere; line-height: 1.5; max-height: 380px; overflow: auto; }
  .ph-t > b { display: block; margin-bottom: 5px; font-size: 11px; color: var(--muted); white-space: normal; }
  .ph-t mark { padding: 0 1px; border-radius: 3px; color: inherit; }
  .ph-t.o mark { background: rgba(22,163,74,.28); } .ph-t.w mark { background: rgba(239,68,68,.25); }
  .ph-t em { color: var(--muted); }
  .ph-a { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; }
  .ph-box .ph-b { margin: 0; padding: 6px 14px; border: 1px solid var(--border); border-radius: 8px; background: var(--card); color: var(--text); font: inherit; font-weight: 600; cursor: pointer; }
  .ph-box .ph-b.go { background: var(--indigo, #6366f1); border-color: var(--indigo, #6366f1); color: var(--on-accent, #fff); }
  .ph-box .ph-b:disabled { opacity: .5; cursor: default; }
  .ph-ok { color: var(--green, #16a34a); font-weight: 600; } .ph-err { color: var(--red, #dc2626); font-weight: 600; }
  .ph-none { max-width: 460px; display: flex; flex-direction: column; gap: 10px; line-height: 1.55; } .ph-none ul { margin: 0; padding-left: 18px; }
  .ph-e { padding: 24px 18px; color: var(--muted); line-height: 1.55; }
  @media (max-width: 700px) { .ph-back { padding: 0; } .ph-box { height: 100%; border-radius: 0; } .ph-m { grid-template-columns: 1fr; grid-template-rows: minmax(120px, 38%) 1fr; } .ph-l { border-right: 0; border-bottom: 1px solid var(--border); } .ph-g { grid-template-columns: 1fr; } }`;
  let box = null, onKey = null;
  function close() { if (!box) return; box.remove(); box = null; document.removeEventListener("keydown", onKey, true); }

  async function open(o) {
    o = o || {};
    close();
    if (!document.getElementById("ph-css")) { const s = el("style", "", CSS); s.id = "ph-css"; document.head.appendChild(s); }
    const from = document.activeElement;
    const me = box = el("div", "ph-back"), card = el("div", "ph-box"), h = el("div", "ph-h"), m = el("div", "ph-m"), list = el("div", "ph-l"), pane = el("div", "ph-p");
    card.setAttribute("role", "dialog"); card.setAttribute("aria-modal", "true"); card.setAttribute("aria-label", "History of your changes");
    const q = el("input"); q.type = "search"; q.placeholder = "Search"; q.setAttribute("aria-label", "Search your changes");
    const k = el("select"); k.setAttribute("aria-label", "Kind of change");
    for (const [v, t] of [["", "Everything"], ["made", "Tasks you created"], ["desc", "Descriptions"], ["field", "Dates, status, people"], ["time", "Tracked time"], ["did", "Started, stopped, completed"], ["slack", "Slack messages marked done"], ["own", "Notes, reminders, drafts"]]) { const x = el("option", "", t); x.value = v; k.appendChild(x); }
    const shut = () => { close(); try { if (from) from.focus(); } catch (e) {} };
    const x = btn("ph-b", "✕", shut); x.title = "Close (Esc)"; x.setAttribute("aria-label", "Close");
    h.append(el("h3", "", o.taskId ? "🕘 History · " + (o.name || "task") : "🕘 History of your changes"), q, k, x);
    m.append(list, pane); card.append(h, m); me.appendChild(card); document.body.appendChild(me);
    me.onclick = (e) => { e.stopPropagation(); if (e.target === me) shut(); };
    onKey = (e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); shut(); } };
    document.addEventListener("keydown", onKey, true);
    x.focus();

    let rows = [], sel = "";
    const read = async () => {
      let l = [];
      try { l = await all(o.taskId); } catch (e) { list.appendChild(el("div", "ph-e ph-err", "Couldn't open the history: " + ((e && e.message) || e))); return; }
      const mine = (op) => !o.taskId || [op.taskId, op.toId].map(String).includes(String(o.taskId)) || (op.key === "taskNotes" && String(o.taskId) in (op.sub || {}));
      rows = l.flatMap((e) => e.ops.map((op, i) => ({ id: e.id + ":" + i, e, op, i })).filter((r) => mine(r.op)));
      paint();
    };
    const paint = () => {
      list.textContent = "";
      const f = q.value.trim().toLowerCase(), hit = rows.filter((r) => (!k.value || kindOf(r.op) === k.value) && (!f || (title(r.e, r.op) + " " + taskOf(r.op) + " " + (r.op.toName || "") + " " + texts(r.op).before).toLowerCase().includes(f)));
      if (!hit.length) {
        pane.textContent = "";
        if (rows.length) { list.appendChild(el("div", "ph-e", "Nothing matches.")); return; }
        list.appendChild(el("div", "ph-e", o.taskId ? "Nothing done on this task from the extension yet." : "Nothing here yet."));
        const w = el("div", "ph-none"), ul = el("ul");
        for (const t of ["Starting, stopping and completing a task", "Changes to a description, date, estimate, status, priority, people or tracked time", "Slack messages you mark done", "Notes, reminders, drafts and tasks you create"]) ul.appendChild(el("li", "", t));
        w.append(el("h4", "", "What shows up here"), ul, el("div", "ph-w", "Only what you do in the extension, on this computer, from now on. Changes made in ClickUp itself aren't listed. Kept for " + DAYS + " days."));
        if (!o.taskId && window.PcmSearch && window.PcmSearch.goGuide) { const a = el("div", "ph-a"); a.append(el("span", "", "Looking for tasks you finished?"), btn("ph-b", "Recently completed", () => { close(); window.PcmSearch.goGuide("donehistory"); })); w.appendChild(a); }
        pane.appendChild(w); return;
      }
      let d = "";
      for (const r of hit.slice(0, 400)) {
        const dn = day(r.e.at); if (dn !== d) { d = dn; list.appendChild(el("div", "ph-d", dn === day(Date.now()) ? "Today" : dn)); }
        const b = btn("ph-i" + (r.id === sel ? " on" : ""), null, () => pick(r));
        b.dataset.id = r.id;
        b.append(el("span", "", r.op.what === "stop" ? "■" : r.op.what === "complete" ? "✓" : ICON[kindOf(r.op)]), el("b", "", title(r.e, r.op)), el("small", "", clock(r.e.at)));
        const nm = o.taskId ? (r.e.back && r.e.back[r.i] ? "put back" : "") : taskOf(r.op) + (r.e.back && r.e.back[r.i] ? " · put back" : "");
        if (nm) b.appendChild(el("small", "n", nm));
        list.appendChild(b);
      }
      if (!hit.some((r) => r.id === sel)) pick(hit[0]);
    };
    const side = (cls, head, parts) => {
      const t = el("div", "ph-t " + cls); t.appendChild(el("b", "", head));
      if (!parts.some((p) => p.t.trim())) t.appendChild(el("em", "", "(empty)"));
      else for (const p of parts) if (p.t) t.appendChild(p.d && p.t.trim() ? el("mark", "", p.t) : document.createTextNode(p.t));
      return t;
    };
    async function pick(r, note) {
      sel = r.id;
      list.querySelectorAll(".ph-i").forEach((b) => b.classList.toggle("on", b.dataset.id === sel));
      const t = texts(r.op), W = window.PcmWnSync && window.PcmWnSync.diffWords;
      pane.textContent = "";
      pane.append(el("h4", "", title(r.e, r.op)), el("div", "ph-w", (taskOf(r.op) ? taskOf(r.op) + " · " : "") + day(r.e.at) + ", " + clock(r.e.at)));
      if (r.op.t === "made" || (r.op.t === "did" && !r.op.before)) { // nothing to put back: where it is
        const a = el("div", "ph-a"); a.appendChild(btn("ph-b go", "Open in ClickUp ↗", () => window.open(r.op.url, "_blank", "noopener")));
        pane.append(side("n", "The task", [{ t: t.before }]), a); return;
      }
      const g = el("div", "ph-g"), acts = el("div", "ph-a"), msg = el("span", note ? "ph-ok" : "ph-w", note || "Reading how it is now…");
      pane.append(g, acts); acts.appendChild(msg);
      let now = null, showThen = false;
      const draw = () => {
        g.textContent = "";
        const right = showThen ? t.after : now ? t.now(now) : null;
        const d = right == null ? { a: [{ t: t.before }], b: null } : diff(t.before, right, W);
        g.append(side("o", "Before your change", d.a), d.b ? side("w", showThen ? "What you changed it to" : "How it is now", d.b) : side("w", "How it is now", [{ t: "…" }]));
      };
      draw();
      const res = await send({ type: "HIST_NOW", id: r.e.id, i: r.i });
      if (sel !== r.id || box !== me) return;
      if (!res || !res.ok) { msg.className = "ph-err"; msg.textContent = "Couldn't read how it is now: " + ((res && res.error) || "no answer") + ". Pick it again to retry."; showThen = t.after !== undefined; draw(); return; }
      now = res.now; draw();
      acts.textContent = "";
      const was = r.e.ops[r.i] || {}, again = was.t === "time" && was.act === "remove" && !!(r.e.back && r.e.back[r.i]); // a second time would count the hours twice
      const same = again || t.now(now).trim() === String(t.before || "").trim();
      const go = btn("ph-b go", "↶ Put this back", async () => {
        go.disabled = true; msg.className = "ph-w"; msg.textContent = "Putting it back…";
        const b = await send({ type: "HIST_BACK", id: r.e.id, i: r.i, now });
        if (b && b.ok) { sel = r.id; await read(); if (box === me) pick(rows.find((y) => y.id === r.id) || r, "Put back ✓"); try { window.dispatchEvent(new CustomEvent("pcm-undone")); } catch (e) {} if (o.onBack) o.onBack(); return; }
        go.disabled = !!(b && b.changed);
        msg.className = "ph-err"; msg.textContent = b ? "Not put back: " + (b.error || "ClickUp gave no reason") : "No answer yet. Pick this change again to see how it is now before you retry.";
      });
      go.disabled = same;
      go.title = "Puts back only this. What it replaces is kept in the history too, so you can go back again";
      acts.appendChild(go);
      if (t.after !== undefined) { const v = btn("ph-b", "Show what I changed then", () => { showThen = !showThen; v.textContent = showThen ? "Show how it is now" : "Show what I changed then"; draw(); }); acts.appendChild(v); }
      msg.className = note ? "ph-ok" : "ph-w"; msg.textContent = note || (again ? "This time was already put back." : same ? "It is already like this now." : "Green = comes back, red = goes away.");
      acts.appendChild(msg);
    }
    q.oninput = paint; k.onchange = paint;
    read();
  }
  Object.assign(api, { open, close });
  document.addEventListener("click", (e) => { const b = e.target && e.target.closest && e.target.closest("[data-pcm-history]"); if (b) { e.preventDefault(); open(); } });
})();
