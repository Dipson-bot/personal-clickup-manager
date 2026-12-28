// Dashboard › Not in ClickUp yet: my What's Next rows for the dates shown that were never sent to ClickUp
// (storage wnNext, read by the background with What's Next › Is it planned?). The rows look and work like the ClickUp
// rows below them: click a cell or open the details to change it (written into the sheet's row); Send opens the sheet at the row, where its own Send does the sending.
(function () {
  "use strict";
  const W = window.PcmWnSync, $id = (i) => document.getElementById(i);
  if (!W || !$id("dashWnNext")) return;
  const el = (t, c, x) => { const e = document.createElement(t); if (c) e.className = c; if (x != null) e.textContent = x; return e; };
  const send = (m, ms) => new Promise((ok) => { const to = setTimeout(() => ok(null), ms || 180000); try { chrome.runtime.sendMessage(m, (r) => { void chrome.runtime.lastError; clearTimeout(to); ok(r || null); }); } catch (e) { clearTimeout(to); ok(null); } });
  const clock = (t) => new Date(t).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }), day = (s) => new Date(s + "T12:00:00").toLocaleDateString([], { month: "short", day: "numeric" });
  const FIELDS = [["cd", "Client Description", "cd", 3], ["pd", "Pre Description", "td", 5], ["pf", "Pre File", "td", 1], ["d", "Description", "wf", 4], ["f", "File", "wf", 1]];
  const WHY = { sent: "this task was sent to ClickUp in the meantime. Change it there.", gone: "the task isn't in the sheet any more.", moved: "the sheet's rows moved and more than one has this name. Open the sheet to change it.", changed: "someone changed this row in the sheet after it was read. Copy what you typed, press Cancel and ↻, then add it again." };
  const PRIO = ["Urgent", "High", "Normal", "Low"], CATS = ["On-Page", "Off-Page", "Technical", "Developer", "Design", "Content", "Analysis"]; // as in What's Next › Create tasks
  const saving = new Map(); // row id -> { cell, v } while the sheet is being written
  let pop = null, data = null, view = null, open = "", note = "", busy = "", prog = "", tried = 0, away = null;
  const idOf = (key, r) => key + "|" + r.n + "|" + r.task;

  chrome.storage.local.get("wnNext").then((g) => { data = g.wnNext || null; draw(); }).catch(() => {});
  chrome.storage.onChanged.addListener((ch, area) => {
    if (area !== "local") return;
    if (ch.wnPlan) { const b = ch.wnPlan.newValue && ch.wnPlan.newValue.busy; prog = b ? b.done + " of " + b.total : ""; if (busy && !ch.wnNext) draw(); }
    if (ch.wnNext) { data = ch.wnNext.newValue || null; draw(); }
  });

  let twins = new Map(); // rows that turned out to be in ClickUp already -> the task there
  const reread = new Map(); // client key -> when its sheet was read again because of that
  const rowsNow = () => { const all = rowsAll(), m = W.cuTwins(all.map((x) => Object.assign(x, { client: x.c.name, task: x.r.task, start: x.r.start, due: x.r.due })), view && view.tasks); twins = m; return all.filter((x) => !m.has(x)); };
  function rowsAll() {
    if (!view || !view.range) return [];
    const a = W.msYmd(view.range.fromTs), b = W.msYmd(view.range.toTs), inside = (d) => d >= a && d <= b, out = [], q = String(view.search || "").trim().toLowerCase();
    for (const [key, c] of Object.entries((data && data.clients) || {})) {
      if (view.clients.length && !view.clients.some((n) => W.nearClient(n, c.name))) continue;
      for (const r of c.rows || []) {
        if (!(view.basis === "start" ? inside(r.start) : view.basis === "both" ? inside(r.start) || inside(r.due) : inside(r.due))) continue;
        if (q && !(r.task + " " + c.name + " " + r.category).toLowerCase().includes(q)) continue;
        out.push({ key, c, r });
      }
    }
    return out.sort((x, y) => x.r.due.localeCompare(y.r.due) || x.c.name.localeCompare(y.c.name) || x.r.n - y.r.n);
  }
  async function refresh(force) {
    if (busy) return; busy = "all"; tried = Date.now(); note = ""; draw();
    const r = await send({ type: "WN_NEXT", force }, 330000); busy = "";
    if (!r || !r.ok) note = "Couldn't read the sheets: " + ((r && r.error) || "no answer yet") + ".";
    draw();
  }
  async function again(key, task) { // after the sheet was opened from here: was it sent?
    if (busy) return; busy = key; note = ""; draw();
    const r = await send({ type: "WN_NEXT", key }, 150000); busy = "";
    if (!r || !r.ok) note = "Couldn't check the sheet: " + ((r && r.error) || "no answer yet") + ".";
    else {
      const left = ((((await chrome.storage.local.get("wnNext")).wnNext || {}).clients || {})[key] || { rows: [] }).rows.some((x) => x.task === task.task && x.n === task.n);
      note = left ? "“" + task.task + "” isn't in ClickUp yet, checked " + clock(Date.now()) + ". If you just sent it, press ↻ in a minute." : "✓ “" + task.task + "” is no longer waiting in the sheet. Refreshing your ClickUp tasks…";
      if (!left) { const b = $id("dashRefresh"); if (b) b.click(); }
    }
    draw();
  }
  // A row that is in ClickUp was most likely sent after the sheet was read: those sheets are read again, one by one.
  async function catchUp() {
    if (busy || saving.size || document.visibilityState !== "visible") return;
    const keys = [...new Set([...twins.keys()].map((x) => x.key))].filter((k) => Date.now() - (reread.get(k) || 0) > 30 * 60000); if (!keys.length) return;
    busy = "sent"; draw();
    for (const k of keys) { reread.set(k, Date.now()); await send({ type: "WN_NEXT", key: k }, 150000); }
    busy = ""; draw();
  }
  window.addEventListener("focus", () => { if (!away || Date.now() - away.at < 4000) return; const a = away; away = null; again(a.key, a.r); });

  function emptyText() {
    const n = rowsNow().length; if (!n) return "No tasks in this view.";
    return "None of your tasks for these dates are in ClickUp yet. " + (n === 1 ? "The one above is" : "The " + n + " above are") + " waiting in What's Next.";
  }
  function draw() {
    const none = document.querySelector("#dashTasks .dash-empty[data-plain]"); if (none) none.textContent = emptyText();
    const box = $id("dashWnNext"); if (!box || !view) return;
    if (pop || box.querySelector(".wnx-ed.dirty, .wnx-ed.saving, .est-input")) return; // what is being typed or picked is never redrawn away
    const list = rowsNow(), ahead = !!(view.range && view.range.fromTs > Date.now());
    box.hidden = !list.length && !ahead && !twins.size; box.textContent = ""; if (box.hidden) return;
    const ms = list.reduce((a, x) => a + x.r.ms, 0), head = el("div", "wnx-h");
    head.append(el("b", "", list.length ? "📄 Not in ClickUp yet (" + list.length + (ms ? " · " + W.fmtEst(ms) : "") + ")" : !data || !Object.keys(data.clients || {}).length ? (busy ? "📄 What's Next tasks for these dates" : "📄 No What's Next sheet has been read yet") : "📄 Nothing waiting for you in What's Next for these dates"));
    head.append(el("span", "hint", busy === "all" ? "Reading the sheets…" + (prog ? " " + prog : "") : busy ? "Checking the sheet…" : data && data.at ? "From your What's Next sheets, read " + new Date(data.at).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : ""));
    const re = el("button", "cu-filter-btn", busy === "all" ? "Checking…" : "↻"); re.type = "button"; re.disabled = !!busy; re.title = "Read the What's Next sheets again now"; re.onclick = () => refresh(true); head.append(re); box.append(head);
    const few = (l) => l.slice(0, 3).join(", ") + (l.length > 3 ? " and " + (l.length - 3) + " more" : ""), gaps = [data && (data.miss || []).length ? "Not read this time: " + few(data.miss) + "." : "", data && (data.nolink || []).length ? "No What's Next sheet saved for: " + few(data.nolink) + "." : ""].filter(Boolean).join(" ");
    if (gaps && !busy) box.append(el("div", "hint wnx-note", gaps));
    if (twins.size) { const n = twins.size, d = el("div", "hint wnx-note", n + (n === 1 ? " more is" : " more are") + " in ClickUp already, so " + (n === 1 ? "it isn't" : "they aren't") + " listed here."); d.title = "Don't send " + (n === 1 ? "it" : "them") + " again:\n" + [...twins.keys()].map((x) => "• " + x.c.name + ": " + x.r.task + " (row " + x.r.n + ")").join("\n"); box.append(d); }
    if (note) { const n = el("div", "hint wnx-note", note); n.setAttribute("role", "status"); box.append(n); }
    const wrap = el("div", "cu-tasklist wnx-list"); for (const x of list) wrap.append(...row(x)); if (list.length) box.append(wrap);
  }
  const typing = () => document.querySelector("#dashWnNext .wnx-ed.dirty, #dashWnNext .wnx-ed.saving");
  const blocked = (id) => { // one change at a time, and never over text that isn't saved yet
    const m = typing() ? "Save or cancel the text you are writing first." : saving.has(id) ? "Still saving the last change to this task." : ""; if (!m) return false;
    const t = typing(); if (t) t.querySelector(".wnx-msg").textContent = m; else { note = m; draw(); } return true;
  };
  const why = (res, r) => { const one = res && res.ok && res.rowEdits && res.rowEdits[0]; return !res ? "no answer yet. It may have been saved: press ↻ to check." : !res.ok ? res.error : !res.rowEdits ? "the Team hub or data hub script needs its update first (Admin)." : !one ? "no answer for this row." : one.error ? WHY[one.error] || one.error : (res.refused || []).length ? "the sheet has no column for: " + res.refused.join(", ") : ""; };
  // One cell changed on the row itself: shown at once with "Saving…", then the row is read back from the sheet.
  async function put(x, cell, v) {
    const { key, c, r } = x, id = idOf(key, r), e = W.rowEdit(r, v, window.PcmDescFmt);
    if (e.error) { note = "Not saved: " + e.error; draw(); return; }
    if (!Object.keys(e.set).length) { draw(); return; }
    saving.set(id, { cell, v }); note = "Saving “" + r.task + "” to the sheet…"; draw();
    const res = await send({ type: "WN_CELLS", sheet: c.url, edits: [{ row: r.n, task: r.task, set: e.set, was: e.was }] }, 150000), bad = why(res, r);
    if (bad) { saving.delete(id); note = "Not saved: “" + r.task + "”: " + bad.replace("Copy what you typed, press Cancel and ↻", "Press ↻"); draw(); return; }
    const back = await send({ type: "WN_NEXT", key }, 150000); saving.delete(id);
    const g = back && back.ok ? (await chrome.storage.local.get("wnNext")).wnNext : null; if (g) data = g;
    note = "✓ Saved in " + c.name + "'s sheet: “" + r.task + "”." + (!g ? " This list still shows the old one: press ↻." : rowsNow().some((y) => y.key === key && y.r.task === r.task) ? "" : v.asg !== undefined ? " It isn't assigned to you any more, so it left your list." : " It moved out of the dates shown here.");
    draw();
  }
  // ---- the little menus on a cell ----
  function closePop() { if (!pop) return; const p = pop; pop = null; if (p.remove) p.remove(); draw(); }
  document.addEventListener("mousedown", (e) => { if (pop && pop.nodeType && !pop.contains(e.target)) closePop(); }, true);
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && pop && pop.nodeType) { e.preventDefault(); e.stopPropagation(); closePop(); } }, true);
  window.addEventListener("scroll", (e) => { if (pop && pop.nodeType && !(e.target.nodeType === 1 && pop.contains(e.target))) closePop(); }, true);
  function showPop(anchor, label, fill) {
    closePop(); const p = el("div", "wnx-pop"); p.setAttribute("role", "dialog"); p.setAttribute("aria-label", label); fill(p); document.body.append(p); pop = p;
    const b = anchor.getBoundingClientRect(), w = p.offsetWidth, h = p.offsetHeight; p.style.left = Math.max(8, Math.min(b.left, innerWidth - w - 8)) + "px"; p.style.top = Math.max(8, b.bottom + 4 + h > innerHeight ? b.top - h - 4 : b.bottom + 4) + "px";
    const f = p.querySelector("input[type=text], .on, .l button"); if (f) f.focus();
  }
  const low = (a) => String(a || "").trim().toLowerCase(), merge = (...ls) => { const m = new Map(); for (const v of ls.flat()) if (low(v) && !m.has(low(v))) m.set(low(v), v); return [...m.values()]; };
  function choose(x, anchor, cell, label, list, now) {
    if (blocked(idOf(x.key, x.r))) return;
    showPop(anchor, label, (p) => { const l = el("div", "l"); for (const v of list) { const b = el("button", low(v) === low(now) ? "on" : "", v); b.type = "button"; b.onclick = () => { closePop(); put(x, cell, { [cell]: v }); }; l.append(b); } p.append(el("b", "", label), l); });
  }
  function people(x, anchor) {
    if (blocked(idOf(x.key, x.r))) return;
    const now = W.namesOf(x.r.assignee), on = new Set(now.map(low)), all = merge(now, (x.c.opts && x.c.opts.asg) || []);
    showPop(anchor, "Assigned to", (p) => {
      const q = el("input"), l = el("div", "l"), ok = el("button", "lt-btn pri", "Save"); q.type = "text"; q.placeholder = "Find a name"; q.setAttribute("aria-label", "Find a name"); ok.type = "button";
      for (const n of all) { const w = el("label"), c = el("input"); c.type = "checkbox"; c.checked = on.has(low(n)); c.onchange = () => { if (c.checked) on.add(low(n)); else on.delete(low(n)); ok.disabled = !on.size; }; w.append(c, n); l.append(w); }
      q.oninput = () => { for (const w of l.children) w.style.display = low(w.textContent).includes(low(q.value)) ? "" : "none"; };
      ok.onclick = () => { closePop(); put(x, "asg", { asg: all.filter((n) => on.has(low(n))).join(", ") }); };
      p.append(el("b", "", "Assigned to"), q, l, el("span", "hint", "The names used in this sheet."), ok);
    });
  }
  function date(x, anchor, cell) {
    if (blocked(idOf(x.key, x.r)) || !window.PcmCalendar) return;
    const was = cell === "due" ? x.r.due : x.r.start, hold = {}; // the calendar hangs on this chip: no redraw until it's closed
    window.PcmCalendar.pick(anchor, { value: new Date(was + "T12:00:00").getTime(), what: cell === "due" ? "due date" : "start date", onClose: () => { if (pop === hold) { pop = null; draw(); } }, onPick: (ms) => { pop = null; if (ms) put(x, cell, { [cell]: W.msYmd(ms) }); else draw(); } });
    pop = hold;
  }
  function estimate(x, span) {
    if (span.querySelector("input") || blocked(idOf(x.key, x.r))) return;
    const i = el("input", "est-input"); i.type = "text"; i.value = x.r.est; i.placeholder = "2h or 1h 30m"; i.title = "Enter saves it to the sheet, Esc cancels"; i.setAttribute("aria-label", "Estimated time for " + x.r.task);
    span.textContent = ""; span.append(i); i.focus(); i.select(); let done = false;
    const end = (save) => { if (done) return; done = true; const v = i.value.trim(); i.remove(); if (save && v && v !== x.r.est) put(x, "est", { est: v }); else draw(); };
    i.onblur = () => end(true); i.onclick = (e) => e.stopPropagation(); i.onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); end(true); } else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); end(false); } };
  }
  // The sheet's names as ClickUp's people (same colour and initials as the rows below); a first name alone counts.
  function team(names) {
    let all = []; try { all = (optClickup && optClickup.state && optClickup.state.members) || []; } catch (e) {}
    return W.namesOf(names).map((n) => { const m = all.find((p) => low(p.name) === low(n)) || (/\s/.test(n) ? null : all.find((p) => low(p.name).split(/\s+/)[0] === low(n))); return { id: m ? m.id : "", username: m ? m.name : n }; });
  }
  function row(x) {
    const { key, c, r } = x, id = idOf(key, r), isOpen = open === id, sv = saving.get(id), now = (k, v) => (sv && sv.v[k] !== undefined ? sv.v[k] : v);
    const line = el("div", "cu-task"), stop = (n, f) => { n.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); f(n); }); return n; }, wait = (n, k) => { if (sv && sv.cell === k) { n.classList.add("is-saving"); n.title = "Saving to the sheet…"; } return n; };
    const toggle = () => { const d = document.querySelector("#dashWnNext .wnx-ed.dirty"); if (typing() && !d) return; if (d) { if (!confirm("Close without saving your changes?")) return; d.classList.remove("dirty"); } open = isOpen ? "" : id; draw(); };
    const chev = stop(el("button", "pcm-chev", "▶"), toggle); chev.type = "button"; chev.title = "Show and edit its details"; chev.setAttribute("aria-label", chev.title); chev.setAttribute("aria-expanded", String(isOpen));
    // Priority, people and date: the same badge, circles and chip as a ClickUp row, as buttons.
    const cell = (node, can, tip, f) => { if (!can) return node; const b = el("button", node.className + (node.classList.contains("cu-who") ? " wnx-c" : "")); b.type = "button"; b.append(...node.childNodes); b.title = (node.title ? node.title + ". " : "") + tip; b.setAttribute("aria-label", b.title); return stop(b, f); };
    const prio = wait(cell(prioBadge({ priority: now("prio", r.priority) }), r.cols.prio, "Click to set the priority", (n) => choose(x, n, "prio", "Priority", merge((c.opts && c.opts.prio) || [], PRIO), r.priority)), "prio");
    const nm = el("span", "nm", r.task); nm.title = r.task + " - click for its details"; nm.tabIndex = 0; nm.setAttribute("role", "button"); stop(nm, toggle); nm.onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggle(); } };
    const who = wait(cell(whoSlot({ assignees: team(now("asg", r.assignee)) }), r.cols.asg, "Click to change who it's assigned to", (n) => people(x, n)), "asg");
    const pill = el("span", "cu-client", c.name); pill.title = "Client: " + c.name;
    const dueS = now("due", r.due), chip = el("span", "cu-due", day(dueS)); chip.title = "Starts " + day(r.start) + ", due " + day(dueS);
    const due = wait(cell(chip, r.cols.dd, "Click to change the due date", (n) => date(x, n, "due")), "due");
    const txt = now("est", r.ms ? W.fmtEst(r.ms) : ""), est = el("span", "est" + (txt ? "" : " zero") + (sv && sv.cell === "est" ? " syncing" : ""), txt || "no est"), pair = el("span", "estpairs");
    if (r.cols.est) { est.title = "Click to change the estimate"; est.style.cursor = "pointer"; est.tabIndex = 0; est.setAttribute("role", "button"); stop(est, () => estimate(x, est)); est.onkeydown = (e) => { if (e.target === est && e.key === "Enter") { e.preventDefault(); estimate(x, est); } }; }
    pair.append(est);
    const go = el("a", "lt-btn pri", "Send ↗"); go.href = wnRowUrl(c.url, r.n); go.target = "_blank"; go.rel = "noopener"; go.dataset.gprof = "1"; go.dataset.findName = r.task;
    go.title = "Opens the What's Next sheet at row " + r.n + ". Pick Send there, the way you do now.";
    go.addEventListener("click", (e) => {
      if (typing() || saving.has(id)) { e.preventDefault(); e.stopPropagation(); blocked(id); return; }
      away = { key, r, at: Date.now() }; note = "In the sheet, pick Send in row " + r.n + ". This list checks again when you come back."; setTimeout(draw, 0);
    });
    const wrap = el("span", "nmwrap"); wrap.append(nm, who, pill, due); line.append(chev, prio, wrap, pair, go);
    line._sortTask = { name: r.task, client: c.name, dueDateMs: new Date(r.due + "T12:00:00").getTime(), estimateMs: r.ms, assignees: team(r.assignee) };
    line.addEventListener("dblclick", (e) => { if (!isOpen && !e.target.closest("button, a, input, .est, .nm")) toggle(); });
    if (!isOpen) return [line];
    return [line, details(x)];
  }
  const linked = (box, text) => { for (const p of String(text).split(/(https?:\/\/[^\s"”]+)/)) { if (/^https?:/.test(p)) { const a = el("a", "", p); a.href = p; a.target = "_blank"; a.rel = "noopener"; box.append(a); } else box.append(p); } return box; };
  function details(x) {
    const { key, c, r } = x, p = el("div", "pcm-panel"), facts = el("div", "wnx-facts");
    const fact = (label, v, can, f) => { const b = el("button"); b.type = "button"; b.append(el("small", "", label), v || "none"); b.disabled = !can; b.title = can ? "Click to change it" : "This sheet has no column for it"; b.onclick = () => f(b); facts.append(b); };
    fact("Assigned to", r.assignee, r.cols.asg, (b) => people(x, b)); fact("Priority", r.priority, r.cols.prio, (b) => choose(x, b, "prio", "Priority", merge((c.opts && c.opts.prio) || [], PRIO), r.priority));
    fact("Category", r.category, r.cols.cat, (b) => choose(x, b, "cat", "Category", merge((c.opts && c.opts.cat) || [], CATS), r.category));
    fact("Start", day(r.start), r.cols.sd, (b) => date(x, b, "start")); fact("Due", day(r.due), r.cols.dd, (b) => date(x, b, "due"));
    const body = el("div"), read = () => {
      body.textContent = ""; const h = el("div", "pcm-sec-h", "Description "), e = el("button", "pcm-edit", "✎ Edit"); e.type = "button"; e.title = "Double-clicking the text works too"; e.onclick = () => edit(); h.append(e); body.append(h);
      const d = el("div", "pcm-desc pcm-editable"); d.title = "Double-click to edit"; d.ondblclick = (ev) => { if (!ev.target.closest("a")) edit(); };
      for (const [k, label, col] of FIELDS) if (r.cols[col]) { const t = el("div"); t.style.marginBottom = "8px"; t.append(el("b", "", label + ": ")); if (r.p[k]) linked(t, r.p[k]); else t.append(el("span", "pcm-empty", "empty")); d.append(t); }
      body.append(d);
    }, edit = () => { if (blocked(idOf(key, r))) return; body.textContent = ""; const ed = editor(key, c, r, read); body.append(ed); const t = ed.querySelector("textarea, input"); if (t) t.focus(); };
    read(); p.append(facts, body, el("div", "hint", [r.week, "row " + r.n + " in the sheet", r.type].filter(Boolean).join(" · ") + ". Start, complete and time tracking work once it's in ClickUp.")); return p;
  }
  function editor(key, c, r, leave) {
    const ed = el("div", "wnx-ed"), inp = {}, msg = el("span", "hint wnx-msg", "Ctrl+S saves"); msg.setAttribute("role", "status");
    const field = (k, label, node) => { const l = el("label", "wnx-f"); l.append(el("span", "", label), node); node.oninput = () => { ed.classList.add("dirty"); save.disabled = false; msg.textContent = ""; }; inp[k] = node; ed.append(l); };
    const save = el("button", "lt-btn pri", "Save to the sheet"), no = el("button", "lt-btn", "Cancel"); save.type = no.type = "button"; save.disabled = true;
    for (const [k, label, col, n] of FIELDS) if (r.cols[col]) { const t = el("textarea"); t.rows = n; t.value = r.p[k] || ""; field(k, label, t); }
    no.onclick = () => { ed.classList.remove("dirty"); leave(); };
    ed.onkeydown = (e) => { if ((e.ctrlKey || e.metaKey) && low(e.key) === "s") { e.preventDefault(); e.stopPropagation(); if (!save.disabled) save.click(); } };
    save.onclick = async () => {
      const v = Object.fromEntries(Object.entries(inp).map(([k, t]) => [k, t.value])), e = W.rowEdit(r, v, window.PcmDescFmt);
      if (e.error) { msg.textContent = e.error; return; }
      if (!Object.keys(e.set).length) { ed.classList.remove("dirty"); leave(); return; }
      ed.classList.add("saving"); save.disabled = no.disabled = true; for (const t of Object.values(inp)) t.readOnly = true; msg.textContent = "Saving to the sheet…";
      const res = await send({ type: "WN_CELLS", sheet: c.url, edits: [{ row: r.n, task: r.task, set: e.set, was: e.was }] }, 150000), bad = why(res, r);
      if (bad) { ed.classList.remove("saving"); save.disabled = no.disabled = false; for (const t of Object.values(inp)) t.readOnly = false; msg.textContent = "Not saved: " + bad; return; }
      msg.textContent = "✓ Saved. Reading the row back…";
      const back = await send({ type: "WN_NEXT", key }, 150000);
      ed.classList.remove("dirty", "saving"); note = "✓ “" + r.task + "” is saved in " + c.name + "'s sheet, row " + res.rowEdits[0].row + "." + (back && back.ok ? "" : " This list still shows the old text: press ↻."); draw();
    };
    const bar = el("div", "wnx-bar"); bar.append(save, no, msg); ed.append(bar); return ed;
  }
  window.PcmWnNext = {
    emptyText,
    paint(v) { // { range: { fromTs, toTs }, basis, clients, search, tasks (what ClickUp has) }
      if (view && view.range && v.range && view.range.fromTs !== v.range.fromTs) note = "";
      view = v; draw(); if (twins.size) setTimeout(catchUp, 1500);
      // Read on its own at most every 2 hours, and only while dates after today are shown.
      const stale = !data || Date.now() - (data.at || 0) > 2 * 3600000;
      if (stale && !busy && Date.now() - tried > 20 * 60000 && v.range && v.range.toTs > new Date().setHours(23, 59, 59, 999) && document.visibilityState === "visible") chrome.storage.local.get("wnNext").then((g) => { if (!g.wnNext || Date.now() - g.wnNext.at > 2 * 3600000) refresh(!!g.wnNext); });
    },
    lists: (url, n) => rowsAll().some((x) => x.r.n === n && x.c.url.replace(/^.*\/d\//, "") === String(url).replace(/^.*\/d\//, "")),
  };
})();
