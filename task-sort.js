// Sortable column header for every task list (options page, popup, side panel).
// A slim header sits right above each list, its labels lined up over the
// columns of the first row: Task (with the number of tasks), Assignee, Client,
// Due, Time. Click a label: A-Z / earliest / smallest first (▲), click again:
// the other way (▼), a third time: the normal order again. Subtasks move with
// their task, section headings inside a list stay where they are. A sort is a
// quick look at ONE list (the Tasks list, one day of the week…): the others keep
// their order, it isn't remembered after a reload, "↺ Your order" puts it back,
// and the order you arranged by dragging is never changed by it. Works on the rows the pages
// already draw (each row carries its task as row._cuTask), so no list code
// needs to know about it.
(() => {
  "use strict";
  // The old shared, remembered sort (one choice for every list) is dropped.
  try { localStorage.removeItem("pcm.taskSort"); } catch (e) {}
  // Each list's own sort, while the page is open: keyed by where the list sits
  // (its card + its place among the task lists there), so a redraw keeps it.
  const sorts = new Map();
  const NONE = { key: "", dir: 1 };
  function sortKey(list) {
    const host = (list.parentElement && list.parentElement.closest("[id]")) || document.body;
    const all = [];
    for (const r of host.querySelectorAll(".cu-task")) if (r.parentElement && !all.includes(r.parentElement)) all.push(r.parentElement);
    return (host.id || "body") + ":" + all.indexOf(list);
  }
  const stateOf = (list) => sorts.get(sortKey(list)) || NONE;

  const COLS = [
    { key: "name", label: "Task", sel: ".nm", tip: "Sort by task name" },
    { key: "who", label: "Who", short: "👤", shortBelow: 34, sel: ".cu-who", tip: "Sort by who else is on the task (tasks only you are on first)", resize: true, min: 20, max: 140 },
    { key: "client", label: "Client", sel: ".cu-client", tip: "Sort by client", resize: true, min: 50, max: 280 },
    { key: "due", label: "Due", sel: ".cu-due", tip: "Sort by due date", resize: true, min: 36, max: 130 },
    { key: "time", label: "Time", sel: ".estpairs", tip: "Sort by time tracked (then estimate)", resize: true, min: 60, max: 420, edge: "left" },
  ];
  // The drag handles: each resizable column's edge, plus the line between Task and
  // Who. Task fills whatever the other columns leave, so that line moves by
  // resizing Who from its left: drag right = Task wider, left = Task narrower.
  const GRIPS = COLS.filter((c) => c.resize).map((c) => ({ id: c.key, col: c, edge: c.edge || "right",
    tip: "Drag to make the " + c.label.toLowerCase() + " column wider or narrower. Double-click: normal width." }))
    .concat([{ id: "task", col: COLS[1], edge: "left", tip: "Drag to make the task column wider (right) or narrower (left). Double-click: normal width." }]);
  // Column widths the user dragged, per page (the popup is narrower than the
  // dashboard), applied to every row through CSS variables.
  const WKEY = "pcm.taskColW." + (/popup/.test(location.pathname) ? "popup" : "options");
  let widths = {};
  try { widths = JSON.parse(localStorage.getItem(WKEY) || "{}") || {}; } catch (e) {}
  function applyWidths() {
    const root = document.documentElement;
    for (const k of ["who", "client", "due", "time"]) {
      const w = Number(widths[k]);
      root.classList.toggle("pcs-w-" + k, w > 0);
      if (w > 0) root.style.setProperty("--pcs-w-" + k, w + "px"); else root.style.removeProperty("--pcs-w-" + k);
    }
  }
  applyWidths();
  const low = (s) => String(s == null ? "" : s).trim().toLowerCase();
  // The value a row sorts by; null = no value (always listed last).
  // The person on most rows of the list being sorted (that's you): "Who" sorts
  // by the OTHER people, otherwise every row would tie on your own name.
  let listMe = "";
  const nameOfA = (a) => low(a && (a.username || a.email || a.id));
  function value(t, key) {
    if (!t) return null;
    if (key === "name") return low(String(t.name || "").replace(/^[^\p{L}\p{N}]+/u, "")) || null;
    if (key === "who") {
      const a = Array.isArray(t.assignees) ? t.assignees : [];
      if (!a.length) return null;
      const others = a.filter((x) => String(x && x.id) !== listMe).map(nameOfA).filter(Boolean).sort();
      return others.length ? "1" + others.join(", ") : "0"; // only you: first
    }
    if (key === "client") return low(t.client) || null;
    if (key === "due") return Number(t.dueDateMs) || null;
    // The bold number on the row is the time tracked, so that leads; the estimate breaks ties.
    if (key === "time") { const e = Number(t.estimateMs || t.totalEstimateMs || t.dayEstimateMs) || 0; const s = Number(t.spentMs) || 0; return e || s ? Math.round(s / 1000) * 1e7 + Math.round(e / 1000) : null; }
    return null;
  }
  function pickMe(rows) {
    const n = new Map();
    for (const r of rows) for (const a of ((taskOf(r) || {}).assignees || [])) { const id = String(a && a.id); n.set(id, (n.get(id) || 0) + 1); }
    let best = "", c = 0;
    for (const [id, k] of n) if (k > c) { best = id; c = k; }
    return best;
  }
  function compare(a, b, state) {
    // Pinned tasks (task-notes.js) stay on top whatever the column sort.
    const pa = !!(window.PcmTaskNotes && a && window.PcmTaskNotes.isPinned(a.id)), pb = !!(window.PcmTaskNotes && b && window.PcmTaskNotes.isPinned(b.id));
    if (pa !== pb) return pa ? -1 : 1;
    const va = value(a, state.key), vb = value(b, state.key);
    if (va == null && vb == null) return 0;
    if (va == null) return 1; // empty values last, either way
    if (vb == null) return -1;
    const c = typeof va === "number" && typeof vb === "number" ? va - vb : String(va).localeCompare(String(vb), undefined, { numeric: true });
    return c * state.dir;
  }

  const css = document.createElement("style");
  css.textContent = `
    .pcs-sorthead { overflow: hidden; } /* a label measured at another width never pushes the page sideways */
    .pcs-sorthead { position: relative; height: 18px; margin: 8px 0 3px; padding-bottom: 3px; border-bottom: 1px solid var(--border); font-size: 10.5px; font-weight: 600; text-transform: uppercase; letter-spacing: .04em; color: var(--muted); user-select: none; }
    .pcs-sorthead button { position: absolute; top: 0; background: none; border: 0; padding: 0 2px; font: inherit; letter-spacing: inherit; text-transform: inherit; color: inherit; cursor: pointer; white-space: nowrap; line-height: 18px; overflow: hidden; text-overflow: ellipsis; }
    /* repeated class: the theme's own button style put a box behind each label */
    html .pcs-sorthead.pcs-sorthead.pcs-sorthead button { background: none; box-shadow: none; color: var(--muted); }
    html .pcs-sorthead.pcs-sorthead.pcs-sorthead button:is(:hover, .on) { color: var(--indigo, #6366f1); }
    .pcs-sorthead .pcs-undo { position: absolute; top: 0; line-height: 16px; padding: 0 7px; border: 1px solid currentColor; border-radius: 999px; color: var(--indigo, #6366f1); text-transform: none; letter-spacing: 0; font-size: 10.5px; font-weight: 700; cursor: pointer; white-space: nowrap; background: var(--card); }
    .pcs-sorthead .pcs-undo[hidden] { display: none; }
    .pcs-sorthead .pcs-grip { position: absolute; top: 1px; width: 7px; height: 16px; cursor: col-resize; border-radius: 2px; }
    .pcs-sorthead .pcs-grip::after { content: ""; position: absolute; left: 3px; top: 3px; bottom: 3px; width: 1px; background: var(--border); }
    .pcs-sorthead .pcs-grip:hover::after, .pcs-sorthead .pcs-grip.drag::after { background: var(--indigo, #6366f1); width: 2px; left: 2px; }
    html.pcs-w-who .cu-task .cu-who { width: var(--pcs-w-who) !important; overflow: hidden; }
    html.pcs-w-client .cu-task .cu-client { width: var(--pcs-w-client) !important; }
    html.pcs-w-due .cu-task .cu-due { width: var(--pcs-w-due) !important; }
    html.pcs-w-time .cu-task .estpairs { width: var(--pcs-w-time) !important; min-width: var(--pcs-w-time) !important; max-width: none !important; }
  `;
  document.head.appendChild(css);

  const taskOf = (row) => row._cuTask || row._sortTask; // _sortTask: a row that isn't a ClickUp task (wn-next.js)
  const isRow = (el) => !!(el && el.classList && el.classList.contains("cu-task"));
  const rowsOf = (list) => [...list.children].filter(isRow);
  let busy = false;

  // Reorder each run of rows (between section headings) - blocks of a task and
  // the subtasks right under it move together.
  function applySort(list) {
    const kids = [...list.children];
    const isOpen = (el) => el.classList.contains("pcm-panel"); // a task's open details travel with its row
    kids.forEach((el, i) => { if (isRow(el) && el._pcsOrd == null) el._pcsOrd = i; else if (isOpen(el) && i) el._pcsOrd = (kids[i - 1]._pcsOrd || 0) + 0.5; });
    const runs = [];
    let run = null;
    for (const el of kids) {
      if (isRow(el)) { if (!run) runs.push((run = [])); run.push(el); } else if (run && isOpen(el)) run.push(el); else run = null;
    }
    listMe = pickMe(kids.filter(isRow));
    const state = stateOf(list);
    for (const r of runs) {
      const blocks = [];
      for (const el of r.slice().sort((a, b) => a._pcsOrd - b._pcsOrd)) {
        if ((el.classList.contains("cu-sub") || isOpen(el)) && blocks.length) blocks[blocks.length - 1].push(el);
        else blocks.push([el]);
      }
      // A day plan applied from Insights > Plan keeps its own order (plan-apply.js).
      if (state.key && !document.documentElement.classList.contains("pcm-plan-on")) blocks.sort((x, y) => compare(taskOf(x[0]), taskOf(y[0]), state) || x[0]._pcsOrd - y[0]._pcsOrd);
      // Only move rows when the order really changes (the lists redraw every
      // second while a timer runs; moving rows under the mouse loses clicks).
      const want = blocks.flat();
      if (want.every((el, i) => el === r[i])) continue;
      const after = r[r.length - 1].nextSibling;
      for (const el of want) list.insertBefore(el, after);
    }
  }

  // Put the labels over the matching parts of the first row.
  function place(head, list) {
    const rows = rowsOf(list);
    const first = rows.find((r) => !r.classList.contains("cu-sub")) || rows[0];
    const hb = head.getBoundingClientRect();
    if (!first || !hb.width) return;
    const spots = [];
    for (const btn of head.querySelectorAll("button")) {
      const col = COLS.find((c) => c.key === btn.dataset.key);
      const el = first.querySelector(col.sel);
      const r = el && el.getBoundingClientRect();
      btn.hidden = !r || !r.width;
      const left = btn.hidden ? "" : Math.max(0, Math.round(r.left - hb.left)) + "px";
      if (btn.style.left !== left) btn.style.left = left;
      if (!btn.hidden) spots.push({ btn, col, left: r.left - hb.left, right: r.right - hb.left });
      // A very narrow column (the popup's assignee avatars) gets a short label.
      btn._narrow = !!(col.short && r && r.width && r.width < col.shortBelow);
      for (const grip of head.querySelectorAll('.pcs-grip[data-col="' + col.key + '"]')) {
        grip.hidden = btn.hidden;
        const gl = btn.hidden ? "" : Math.round((grip.dataset.edge === "left" ? r.left - 6 : r.right) - hb.left - 4) + "px";
        if (grip.style.left !== gl) grip.style.left = gl;
      }
    }
    // "↺ Your order" sits right after the Task label (free room up to Who).
    const back = head.querySelector(".pcs-undo"), tb = head.querySelector('button[data-key="name"]');
    if (back && !back.hidden && tb && !tb.hidden) { const l = Math.round((parseFloat(tb.style.left) || 0) + tb.scrollWidth + 10) + "px"; if (back.style.left !== l) back.style.left = l; }
    // A label never runs into the next one: it gets "…" instead.
    spots.sort((a, b) => a.left - b.left);
    spots.forEach((s, i) => {
      const next = spots[i + 1];
      const mw = next ? Math.max(14, Math.round(next.left - s.left - 8)) + "px" : "";
      if (s.btn.style.maxWidth !== mw) s.btn.style.maxWidth = mw;
    });
  }
  function paint(head, list) {
    place(head, list);
    const n = rowsOf(list).length;
    const state = stateOf(list);
    const back = head.querySelector(".pcs-undo");
    if (back && back.hidden !== !state.key) back.hidden = !state.key; // written only when it changes: every write wakes the page's watchers
    for (const btn of head.querySelectorAll("button")) {
      const col = COLS.find((c) => c.key === btn.dataset.key);
      const on = state.key === col.key;
      btn.classList.toggle("on", on);
      const text = (btn._narrow ? col.short : col.label) + (col.key === "name" ? " (" + n + ")" : "") + (on ? (state.dir === 1 ? " ▲" : " ▼") : "");
      if (btn.textContent !== text) btn.textContent = text;
      const tip = col.tip + " (this list only - your own order comes back with \u21BA Your order)" + (on ? (state.dir === 1 ? " - click for the other way" : " - click for your order") : "");
      if (btn.title !== tip) btn.title = tip;
    }
    place(head, list);
  }
  function header(list) {
    // One per list, moved back when something (the drafts box, a day bar) was put between it and the list, or when the
    // list moved to another card: a second one was made then, and both stayed.
    const prev = list.previousElementSibling;
    if (prev && prev !== list._pcsHead && prev.classList.contains("pcs-sorthead")) prev.remove(); // left by a list that was replaced
    if (list._pcsHead) { if (list.previousElementSibling !== list._pcsHead) list.before(list._pcsHead); return list._pcsHead; }
    const head = list._pcsHead = document.createElement("div");
    head.className = "pcs-sorthead";
    for (const col of COLS) {
      const b = document.createElement("button");
      b.type = "button";
      b.dataset.key = col.key;
      b.onclick = (e) => {
        e.stopPropagation();
        const k = sortKey(list), state = stateOf(list);
        if (state.key !== col.key) sorts.set(k, { key: col.key, dir: 1 });
        else if (state.dir === 1) sorts.set(k, { key: col.key, dir: -1 });
        else sorts.delete(k);
        refreshAll();
      };
      head.appendChild(b);
    }
    // Back to the order you arranged (only shown while this list is sorted).
    const back = document.createElement("span");
    back.className = "pcs-undo";
    back.textContent = "\u21BA Your order";
    back.title = "Back to the order you arranged (sorting only changed how this list is shown)";
    back.hidden = true;
    back.onclick = (e) => { e.stopPropagation(); sorts.delete(sortKey(list)); refreshAll(); };
    head.appendChild(back);
    for (const gs of GRIPS) {
      const col = gs.col;
      const g = document.createElement("span");
      g.className = "pcs-grip";
      g.dataset.key = gs.id;
      g.dataset.col = col.key;
      g.dataset.edge = gs.edge;
      g.title = gs.tip;
      g.addEventListener("pointerdown", (e) => {
        if (e.button !== 0) return;
        e.preventDefault(); e.stopPropagation();
        const cell = list.querySelector(".cu-task " + col.sel);
        const start = cell ? cell.getBoundingClientRect().width : Number(widths[col.key]) || 60;
        // Widening a column takes room from the task names: never more than the
        // tightest row can give (a row with chips), or its cells would be pushed
        // right, out of line with the rows above and below.
        let room = Infinity;
        for (const nm of list.querySelectorAll(".cu-task .nm")) { const w = nm.getBoundingClientRect().width; if (w) room = Math.min(room, w - 56); }
        const maxW = Math.min(col.max, start + Math.max(0, room === Infinity ? col.max : room));
        const x0 = e.clientX;
        g.classList.add("drag");
        try { g.setPointerCapture(e.pointerId); } catch (e2) {}
        const move = (ev) => {
          // A left-edge grip (Time, and Task|Who): dragging left widens that column.
          const dx = gs.edge === "left" ? x0 - ev.clientX : ev.clientX - x0;
          widths[col.key] = Math.round(Math.max(col.min, Math.min(maxW, start + dx)));
          applyWidths();
          refreshAll();
        };
        const up = () => {
          g.classList.remove("drag");
          g.removeEventListener("pointermove", move);
          try { localStorage.setItem(WKEY, JSON.stringify(widths)); } catch (e3) {}
        };
        g.addEventListener("pointermove", move);
        g.addEventListener("pointerup", up, { once: true });
        g.addEventListener("pointercancel", up, { once: true });
      });
      g.addEventListener("dblclick", (e) => {
        e.stopPropagation();
        delete widths[col.key];
        try { localStorage.setItem(WKEY, JSON.stringify(widths)); } catch (e2) {}
        applyWidths();
        refreshAll();
      });
      head.appendChild(g);
    }
    list.before(head);
    try { new ResizeObserver(() => place(head, list)).observe(list); } catch (e) {}
    return head;
  }
  function setup(list) {
    if (!list || !list.isConnected) return;
    if (rowsOf(list).length < 2) { if (list._pcsHead) list._pcsHead.remove(); return; }
    applySort(list);
    paint(header(list), list);
  }
  function lists() {
    const out = new Set();
    for (const r of document.querySelectorAll(".cu-task:not(.hc-row)")) if (r.parentElement) out.add(r.parentElement); // not the cards of home-cards.js: they have their own order
    return [...out];
  }
  // Our own changes (header, moved rows) must not wake the observer again.
  function refreshAll() {
    busy = true;
    try { for (const l of lists()) setup(l); } finally { mo.takeRecords(); busy = false; }
  }
  // The side panel / window resized: the columns are measured again (a hidden
  // panel draws no frames, so the lists' ResizeObserver alone can miss it).
  let rsz = 0;
  window.addEventListener("resize", () => { clearTimeout(rsz); rsz = setTimeout(refreshAll, 80); });

  // Lists are redrawn often (refresh, filter, timer ticks): set up again shortly
  // after a change (a timer, not a frame: hidden side panels draw no frames).
  let queued = false;
  // Sorted in the same frame the list was redrawn in: on a 40 ms timer the rows
  // were painted in their normal order first and jumped into the sorted order a
  // moment later, which was the dashboard's flicker on every background refresh.
  let burst = 0;
  const mo = new MutationObserver(() => {
    if (busy || queued) return;
    queued = true;
    const run = () => { queued = false; refreshAll(); };
    if (burst++ < 3) { queueMicrotask(run); setTimeout(() => { burst = 0; }, 0); } else setTimeout(run, 40);
  });
  // Keep where you were when a list is redrawn (every few minutes, or when
  // something changes): emptying and refilling a task list put its scroll box -
  // and sometimes the page - back at the top while you were reading a task.
  // Positions are noted on every scroll and put back right after the redraw,
  // before anything is painted.
  // Keyed by where the list sits (its nearest ancestor with an id + its place
  // among the lists there), because a redraw can swap in a brand-new list element.
  const lastTop = new Map();
  const listKey = (l) => { const host = (l.parentElement && l.parentElement.closest("[id]")) || document.body; return (host.id || "body") + ":" + [...host.querySelectorAll(".cu-tasklist")].indexOf(l); };
  let lastY = window.scrollY || 0, userScrollAt = 0, domAt = 0;
  const noteUser = () => { userScrollAt = Date.now(); };
  for (const ev of ["wheel", "touchmove", "keydown", "pointerdown"]) window.addEventListener(ev, noteUser, { capture: true, passive: true });
  document.addEventListener("scroll", (e) => {
    const el = e.target;
    if (el === document || el === document.documentElement || el === document.body) {
      // A redraw that makes the page shorter for an instant makes the browser
      // scroll up by itself. Taking that as "where you were" is how the position
      // used to be lost, so a scroll right after a redraw with no sign of you
      // touching anything doesn't count.
      if (!guarding && (Date.now() - domAt > 250 || Date.now() - userScrollAt < 250)) lastY = window.scrollY || 0;
      return;
    }
    if (el && el.classList && el.classList.contains("cu-tasklist") && !guarding) lastTop.set(listKey(el), el.scrollTop);
  }, true);
  let guarding = false;
  // A change worth guarding: inside a list, or a whole list added or taken away
  // (emptying the container that HOLDS the lists is the big one - that mutation
  // isn't inside a list, so it used to be ignored).
  const touchesList = (r) => {
    if (r.target && r.target.closest && r.target.closest(".cu-tasklist")) return true;
    for (const set of [r.removedNodes, r.addedNodes]) {
      for (const n of set) {
        if (!n || n.nodeType !== 1) continue;
        if (n.classList && n.classList.contains("cu-tasklist")) return true;
        if (n.querySelector && n.querySelector(".cu-tasklist")) return true;
      }
    }
    return false;
  };
  const keep = new MutationObserver((recs) => {
    if (!recs.some(touchesList)) return;
    domAt = Date.now();
    if (Date.now() - userScrollAt < 150) return; // the person is scrolling: leave it
    guarding = true;
    try {
      for (const l of document.querySelectorAll(".cu-tasklist")) {
        const want = lastTop.get(listKey(l));
        if (want > 0 && Math.abs(l.scrollTop - want) > 2) l.scrollTop = want;
      }
      if (lastY > 0 && (window.scrollY || 0) < lastY - 4) window.scrollTo(window.scrollX || 0, lastY);
    } finally { setTimeout(() => { guarding = false; }, 0); }
  });
  // A drag starting in a sorted list: the list goes back to your own order first,
  // so what gets saved as the arrangement is yours plus the move - never the sort.
  document.addEventListener("dragstart", (e) => {
    const row = e.target && e.target.closest && e.target.closest(".cu-task");
    const list = row && row.parentElement;
    if (list && stateOf(list).key) { sorts.delete(sortKey(list)); refreshAll(); }
  }, true);
  const start = () => { mo.observe(document.documentElement, { childList: true, subtree: true }); keep.observe(document.documentElement, { childList: true, subtree: true }); refreshAll(); };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start); else start();
  window.PcmTaskSort = {
    refresh: refreshAll,
    // A task dragged into place inside a list: that list's order is now the
    // user's own. Its rows' "normal order" becomes what's on screen, and a column
    // sort goes off (it would put the row straight back). true = a sort was on.
    takeOrder(list) {
      if (list) [...list.children].forEach((el, i) => { if (isRow(el)) el._pcsOrd = i; });
      if (!list || !stateOf(list).key) return false;
      sorts.delete(sortKey(list));
      refreshAll();
      return true;
    },
  };
})();

// While the lists and cards are rebuilt for a changed setting (background:
// cuRebuild { phase }), nothing counted the old way is shown as if current:
//  - phase "today": task lists hide their rows ("Updating…"), number cards dim;
//  - phase "week": today's card and today's lists are back (rebuilt); the week
//    cards, week-by-day, Explore and a Tasks list showing a week stay dimmed;
//  - no mark: everything is current.
// Recently completed (stored history) is left alone. Lists are never hidden for
// more than 15 s and cards never dimmed for more than 2 minutes.
(() => {
  if (typeof chrome === "undefined" || !chrome.storage) return;
  const css = document.createElement("style");
  css.textContent = `
  .cu-tasklist.pcm-rebuild > * { display: none !important; }
  .cu-tasklist.pcm-rebuild::before { content: attr(data-rebuild); display: block; padding: 16px 12px; text-align: center; color: var(--muted); font-size: 12.5px; animation: pcmRebuild 1.4s ease-in-out infinite; }
  .pcm-rebuild-dim { position: relative; }
  .pcm-rebuild-dim > * { opacity: .4; transition: opacity .2s; }
  .pcm-rebuild-dim::after { content: "\u27F3 Updating\u2026"; position: absolute; top: 10px; right: 12px; z-index: 2; font-size: 11.5px; font-weight: 600; padding: 2px 9px; border-radius: 999px; background: var(--card); color: var(--muted); border: 1px solid var(--border); animation: pcmRebuild 1.4s ease-in-out infinite; }
  @keyframes pcmRebuild { 0%, 100% { opacity: .55; } 50% { opacity: 1; } }`;
  document.head.appendChild(css);
  let cur = null;
  const byId = (id) => document.getElementById(id);
  // Number cards: today's and the week's (dashboard + popup).
  const todayCards = () => [byId("cuTodayWrap"), byId("cuTotal") && byId("cuTotal").closest(".card")].filter(Boolean);
  const weekCards = () => [byId("dashWeekCard"), byId("dashWeekDaysCard"), byId("dashExploreCard"), byId("weekCard")].filter(Boolean);
  // A Tasks card showing more than today (Due this week / next week / a range).
  const tasksIsWeek = () => { const c = byId("dashTasksCard"); const h = c && c.querySelector(".dash-h, h2, h3"); return !!(h && !/\btoday\b/i.test(h.textContent || "")); };
  const apply = () => {
    const age = cur ? Date.now() - (Number(cur.at) || 0) : Infinity;
    const phase = cur && cur.phase === "week" ? "week" : "today";
    const hideLists = !!cur && phase === "today" && age < 15000;
    const dimWeek = !!cur && age < 120000;
    const dimToday = dimWeek && phase === "today";
    const label = "\u27F3 Updating the list for the new setting" + (cur && cur.what ? " (" + cur.what + ")" : "") + "\u2026";
    for (const l of document.querySelectorAll(".cu-tasklist")) {
      if (l.id === "dashDoneList") continue;
      const inWeek = !!l.closest("#dashWeekDaysCard, #dashExploreCard") || (!!l.closest("#dashTasksCard") && tasksIsWeek());
      const hide = hideLists || (inWeek && dimWeek && age < 15000);
      if (hide) l.dataset.rebuild = label;
      l.classList.toggle("pcm-rebuild", hide);
    }
    for (const c of todayCards()) c.classList.toggle("pcm-rebuild-dim", dimToday);
    for (const c of weekCards()) c.classList.toggle("pcm-rebuild-dim", dimWeek);
    const tc = byId("dashTasksCard");
    if (tc) tc.classList.toggle("pcm-rebuild-dim", dimWeek && !hideLists && tasksIsWeek());
    if (!dimWeek) cur = null;
  };
  chrome.storage.local.get("cuRebuild").then((g) => { cur = (g && g.cuRebuild) || null; apply(); }).catch(() => {});
  chrome.storage.onChanged.addListener((ch, area) => { if (area === "local" && ch.cuRebuild) { cur = ch.cuRebuild.newValue || null; apply(); } });
  // Lists drawn while it's updating get the same; the time limits are checked too.
  new MutationObserver(() => { if (cur) apply(); }).observe(document.documentElement, { childList: true, subtree: true });
  setInterval(() => { if (cur) apply(); }, 1000);
})();
