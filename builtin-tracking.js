// Options › Built-in tracking: the time entries the extension keeps itself (when ClickUp
// won't track time, e.g. the Free plan's limit). See lib-clickup.js "Built-in tracking"
// for the data (storage builtinTime / localTimer) and background.js for the copies in the
// extension folder and Google Drive. Nothing here sends to ClickUp unless the user presses
// Send; sent entries stay listed as history and stop counting here (ClickUp has them).
(() => {
  "use strict";
  const root = document.getElementById("btRoot");
  if (!root) return;
  const DAY = 86400000;
  const send = (msg) => new Promise((ok) => { try { chrome.runtime.sendMessage(msg, (r) => { void chrome.runtime.lastError; ok(r || null); }); } catch (e) { ok(null); } });
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const pad = (n) => String(n).padStart(2, "0");
  const dur = (ms) => { const m = Math.round(Math.max(0, ms) / 60000), h = Math.floor(m / 60); return h ? h + "h " + pad(m % 60) + "m" : m + "m"; };
  const clock = (ms) => { const t = Math.floor(Math.max(0, ms) / 1000); return Math.floor(t / 3600) + ":" + pad(Math.floor(t / 60) % 60) + ":" + pad(t % 60); };
  const tm = (ms) => new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const dayLabel = (ms) => new Date(ms).toLocaleDateString([], { weekday: "short", month: "short", day: "numeric", year: new Date(ms).getFullYear() !== new Date().getFullYear() ? "numeric" : undefined });
  const sod = (ms) => { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); };
  const dayVal = (ms) => { const d = new Date(ms); return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()); };
  const timeVal = (ms) => { const d = new Date(ms); return pad(d.getHours()) + ":" + pad(d.getMinutes()); };
  const at = (day, hhmm) => { const [y, mo, d] = String(day).split("-").map(Number), [h, mi] = String(hhmm || "0:0").split(":").map(Number); return new Date(y, (mo || 1) - 1, d || 1, h || 0, mi || 0).getTime(); };
  const taskUrl = (id) => "https://app.clickup.com/t/" + encodeURIComponent(id);

  let entries = [], timer = null, backup = {}, mode = "off", tasks = [], folderChosen = null;
  let range = "week", query = "", show = "kept";
  let view = "tasks"; // "tasks" = the dashboard's task rows (details, estimate, Time tab); "entries" = every entry
  try { if (localStorage.getItem("btView") === "entries") view = "entries"; } catch (e) {}
  const taskCache = new Map(); // id -> task (fresh from ClickUp; cleared whenever the entries change)
  let taskSeq = 0;
  const sel = new Set();
  let form = null; // { k } while the add / edit form is open: storage changes wait
  let pending = false, tick = 0, asking = false; // asking: a Yes / Cancel question is on screen

  const css = document.createElement("style");
  css.textContent = `
  #btRoot .bt-row { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin: 0 0 10px; }
  #btRoot .bt-ui select, #btRoot .bt-ui input[type=search], #btRoot .bt-ui input[type=text], #btRoot .bt-ui input[type=date], #btRoot .bt-ui input[type=time] { font: inherit; font-size: 13px; padding: 5px 8px; border: 1px solid var(--border); border-radius: 8px; background: var(--card); color: var(--text); }
  #btRoot .bt-ui button { font: inherit; font-size: 12.5px; padding: 5px 11px; border-radius: 8px; border: 1px solid var(--border); background: var(--card); color: var(--text); cursor: pointer; }
  #btRoot .bt-ui button.primary { background: var(--indigo); border-color: var(--indigo); color: #fff; font-weight: 600; }
  #btRoot .bt-ui button:disabled { opacity: .5; cursor: default; }
  #btRoot .bt-run { padding: 8px 12px; border-radius: 10px; background: rgba(79,70,229,.08); border: 1px solid rgba(79,70,229,.25); margin: 0 0 10px; display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
  #btRoot .bt-run b.clk { font-variant-numeric: tabular-nums; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
  #btRoot .bt-store { font-size: 12.5px; color: var(--muted); margin: 0 0 12px; display: flex; gap: 6px 14px; flex-wrap: wrap; align-items: center; }
  #btRoot .bt-store .ok { color: #16a34a; } #btRoot .bt-store .no { color: #d97706; }
  #btRoot .bt-sum { font-size: 13px; margin: 4px 0 8px; }
  #btRoot .bt-bytask { font-size: 12.5px; color: var(--muted); margin: 0 0 10px; display: flex; flex-wrap: wrap; gap: 4px 12px; }
  #btRoot .bt-day { margin: 12px 0 4px; font-weight: 700; font-size: 13px; display: flex; justify-content: space-between; border-bottom: 1px solid var(--border); padding-bottom: 3px; }
  #btRoot .bt-e { display: grid; grid-template-columns: 22px minmax(140px, 2fr) 150px 70px minmax(80px, 1.5fr) auto; gap: 8px; align-items: center; padding: 5px 2px; font-size: 13px; border-bottom: 1px dashed var(--border); }
  #btRoot .bt-e a { color: var(--text); text-decoration: none; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  #btRoot .bt-e a:hover { color: var(--indigo); text-decoration: underline; }
  #btRoot .bt-e .note { color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  #btRoot .bt-e .acts { display: flex; gap: 4px; justify-content: flex-end; align-items: center; }
  #btRoot .bt-e.sent { opacity: .6; }
  #btRoot .chip { font-size: 11px; padding: 2px 7px; border-radius: 999px; border: 1px solid var(--border); white-space: nowrap; }
  #btRoot .chip.kept { color: var(--indigo); border-color: var(--indigo); }
  #btRoot .chip.warn { color: #d97706; border-color: #d97706; }
  #btRoot .bt-form { border: 1px solid var(--border); border-radius: 10px; padding: 10px 12px; margin: 0 0 12px; background: var(--bg, transparent); }
  #btRoot .bt-form .bt-row { margin: 0 0 6px; }
  #btRoot .bt-form input[type=text].task { min-width: 280px; flex: 1; }
  #btRoot .bt-form input[type=text].len { width: 100px; min-width: 0; flex: none; font-weight: 700; }
  #btRoot .bt-form input[type=text].note { flex: 1; min-width: 200px; }
  #btRoot .bt-send { position: sticky; bottom: 0; background: var(--card); padding: 8px 0; border-top: 1px solid var(--border); margin-top: 10px; display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
  #btRoot .bt-msg { font-size: 12.5px; margin-left: 4px; } #btRoot .bt-msg.err { color: #dc2626; } #btRoot .bt-msg.ok { color: #16a34a; }
  #btRoot .bt-tasks { margin: 4px 0 0; }
  #btRoot .bt-tline { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; font-size: 12px; color: var(--muted); padding: 2px 0 8px 26px; border-bottom: 1px solid var(--border); margin-bottom: 4px; }
  #btRoot .bt-tline button { font-size: 11.5px; padding: 2px 8px; }
  #btRoot .bt-tname { font-size: 13px; padding: 6px 0 2px; }
  #btRoot .bt-empty { padding: 16px 4px; color: var(--muted); font-size: 13px; }
  @media (max-width: 720px) { #btRoot .bt-e { grid-template-columns: 22px 1fr auto; } #btRoot .bt-e .when, #btRoot .bt-e .note { grid-column: 2 / -1; } }
  `;
  document.head.appendChild(css);

  // Tasks the user can pick: everything with an id and a name in the ClickUp state,
  // plus the tasks already in the entries.
  function collectTasks(state) {
    const m = new Map();
    const walk = (o, depth) => {
      if (!o || typeof o !== "object" || depth > 6) return;
      if (Array.isArray(o)) { for (const x of o) walk(x, depth + 1); return; }
      const id = o.id != null ? String(o.id) : "", name = typeof o.name === "string" ? o.name : "";
      if (id && name && /^[a-z0-9]{5,}$/i.test(id) && !m.has(id)) m.set(id, name);
      for (const k in o) if (o[k] && typeof o[k] === "object") walk(o[k], depth + 1);
    };
    walk(state, 0);
    for (const e of entries) if (e.taskId && e.taskName && !m.has(e.taskId)) m.set(e.taskId, e.taskName);
    return [...m].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
  }

  async function load() {
    const g = await chrome.storage.local.get(["builtinTime", "localTimer", "builtinBackup", "settings", "clickupState"]).catch(() => ({}));
    entries = Array.isArray(g.builtinTime) ? g.builtinTime : [];
    timer = g.localTimer && g.localTimer.taskId ? g.localTimer : null;
    backup = g.builtinBackup || {};
    const m = g.settings && g.settings.clickupInbuiltMode;
    mode = m === "fallback" || m === "always" ? m : "off";
    tasks = collectTasks(g.clickupState || {});
    if (folderChosen === null) {
      try { const { kvGet } = await import(chrome.runtime.getURL("lib-updater.js")); folderChosen = !!(await kvGet("extDir")); } catch (e) { folderChosen = false; }
    }
  }

  function bounds() {
    const now = Date.now(), t0 = sod(now);
    const mon = (() => { const d = new Date(t0); const dow = (d.getDay() + 6) % 7; d.setDate(d.getDate() - dow); return d.getTime(); })();
    switch (range) {
      case "today": return [t0, t0 + DAY];
      case "yesterday": return [t0 - DAY, t0];
      case "week": return [mon, mon + 7 * DAY];
      case "lastweek": return [mon - 7 * DAY, mon];
      case "month": { const d = new Date(t0); d.setDate(1); const n = new Date(d); n.setMonth(n.getMonth() + 1); return [d.getTime(), n.getTime()]; }
      case "30d": return [t0 - 29 * DAY, t0 + DAY];
      default: return [0, Infinity];
    }
  }
  function visible() {
    const [a, b] = bounds(), q = query.trim().toLowerCase();
    return entries.filter((e) => !e.del && e.startMs >= a && e.startMs < b &&
      (show === "all" || (show === "kept" ? !e.sentAt : !!e.sentAt)) &&
      (!q || (String(e.taskName || "") + " " + String(e.description || "")).toLowerCase().includes(q)))
      .sort((x, y) => y.startMs - x.startMs);
  }
  // Kept entries that overlap another kept one (double-counted time) - worth a look before sending.
  function overlaps() {
    const out = new Set();
    const k = entries.filter((e) => !e.del && !e.sentAt).sort((x, y) => x.startMs - y.startMs);
    let last = null;
    for (const e of k) {
      if (last && e.startMs < last.startMs + last.durationMs) { out.add(e.k); out.add(last.k); }
      if (!last || e.startMs + e.durationMs > last.startMs + last.durationMs) last = e;
    }
    return out;
  }

  function storeLine() {
    const ago = (t) => { const m = Math.round((Date.now() - t) / 60000); return m < 1 ? "just now" : m < 60 ? m + " min ago" : m < 1440 ? Math.round(m / 60) + " h ago" : dayLabel(t); };
    const live = entries.filter((e) => !e.del).length;
    let folder;
    const fe = backup.folderErr || "";
    if (!folderChosen || fe === "no-folder") folder = '<span class="no">not chosen</span> - <a href="update.html" target="_blank" rel="noopener">choose the extension folder</a> (once; the same one updates use)';
    else if (fe === "permission") folder = '<span class="no">Chrome needs your OK</span> - <a href="update.html" target="_blank" rel="noopener">allow it on every visit</a>';
    else if (fe === "moved") folder = '<span class="no">the chosen folder isn\'t the one Chrome runs</span> - <a href="update.html" target="_blank" rel="noopener">choose it again</a>';
    else if (fe) folder = '<span class="no">couldn\'t save (' + esc(fe) + ")</span>";
    else folder = backup.folderAt ? '<span class="ok">✓</span> saved ' + ago(backup.folderAt) : "waiting for the first save";
    const de = backup.driveErr || "";
    const drive = de === "signed-out" ? '<span class="no">not signed in</span> (General › Backup and sync › Drive Sync)' : de ? '<span class="no">couldn\'t save (' + esc(de) + ")</span>" : backup.driveAt ? '<span class="ok">✓</span> saved ' + ago(backup.driveAt) : "waiting for the first save";
    return '<span title="Chrome\'s own storage for this extension - cleared if the extension is removed">This Chrome <span class="ok">✓</span> ' + live + " entr" + (live === 1 ? "y" : "ies") + "</span>" +
      '<span title="pcm-data/builtin-time.json inside the extension\'s folder: a reinstall from the same folder gets every entry back">Extension folder: ' + folder + "</span>" +
      '<span title="A hidden file in your Google Drive\'s app data: another computer or a reinstall gets them back after signing in">Google Drive: ' + drive + "</span>" +
      '<button type="button" data-a="backup">Save copies now</button>';
  }

  function formHtml(e) {
    const s = e ? e.startMs : Date.now() - 30 * 60000, en = e ? e.startMs + e.durationMs : Date.now();
    const name = e ? e.taskName || e.taskId : "";
    return '<div class="bt-form" data-k="' + esc(e ? e.k : "") + '"><div class="bt-row"><b>' + (e ? "Change entry" : "Add an entry") + "</b></div>" +
      '<div class="bt-row"><input type="text" class="task" list="btTasks" placeholder="Task - type to search your tasks" value="' + esc(name) + '" data-id="' + esc(e ? e.taskId : "") + '">' +
      '<datalist id="btTasks">' + tasks.map((t) => '<option value="' + esc(t.name) + '"></option>').join("") + "</datalist></div>" +
      '<div class="bt-row"><label>How long</label><input type="text" class="len" maxlength="12" placeholder="46m, 1h 30m" title="Type the time you worked, like 46m or 1h 30m: the times follow by themselves" aria-label="How long" value="' + dur(en - s) + '"><span>on</span><input type="date" class="day" value="' + dayVal(s) + '" aria-label="Day"><input type="time" class="st" value="' + timeVal(s) + '" aria-label="Start"><span>–</span><input type="time" class="en" value="' + timeVal(en) + '" aria-label="End">' +
      '<input type="text" class="note" maxlength="500" placeholder="Note (optional)" value="' + esc(e ? e.description : "") + '"></div>' +
      '<div class="bt-row"><button type="button" class="primary" data-a="save">Save</button><button type="button" data-a="cancel">Cancel</button>' +
      (e ? "" : '<button type="button" data-a="startnow" title="Start a timer on this task now (built-in or ClickUp, as set above)">▶ Start timer now</button>') +
      '<span class="bt-msg fmsg"></span></div></div>';
  }

  function render() {
    if (form || asking || busyInRows()) { pending = true; return; }
    const list = visible(), ov = overlaps();
    const kept = entries.filter((e) => !e.del && !e.sentAt);
    for (const k of [...sel]) if (!kept.some((e) => e.k === k)) sel.delete(k);
    let h = '<div class="bt-ui"><div class="bt-row"><label>Track time in the extension: <select id="btMode">' +
      [["off", "Off - ClickUp only"], ["fallback", "When ClickUp refuses the timer (Free plan limit)"], ["always", "Always - don't use ClickUp timers"]].map(([v, t]) => '<option value="' + v + '"' + (mode === v ? " selected" : "") + ">" + t + "</option>").join("") +
      '</select></label><span class="bt-msg" id="btModeMsg"></span></div>';
    if (timer) h += '<div class="bt-run">● Tracking in the extension: <a href="' + taskUrl(timer.taskId) + '" target="_blank" rel="noopener"><b>' + esc(timer.taskName || timer.taskId) + '</b></a> <b class="clk">' + clock(Date.now() - timer.startMs) + "</b>" + (timer.why ? '<span class="hint" title="' + esc(timer.why) + '">ClickUp refused the timer</span>' : "") + '<button type="button" data-a="stop">■ Stop</button></div>';
    h += '<div class="bt-store">Saved in: ' + storeLine() + "</div>";
    h += '<div class="bt-row"><select id="btView" title="By task: each task like on the dashboard - a click opens its details (description, estimate, Time tab to change entries)">' + [["tasks", "By task"], ["entries", "Every entry"]].map(([v, t]) => '<option value="' + v + '"' + (view === v ? " selected" : "") + ">" + t + "</option>").join("") + "</select>" +
      '<select id="btRange">' + [["today", "Today"], ["yesterday", "Yesterday"], ["week", "This week"], ["lastweek", "Last week"], ["month", "This month"], ["30d", "Last 30 days"], ["all", "All"]].map(([v, t]) => '<option value="' + v + '"' + (range === v ? " selected" : "") + ">" + t + "</option>").join("") + "</select>" +
      '<select id="btShow">' + [["kept", "Not sent yet"], ["sent", "Sent to ClickUp"], ["all", "All"]].map(([v, t]) => '<option value="' + v + '"' + (show === v ? " selected" : "") + ">" + t + "</option>").join("") + "</select>" +
      '<input type="search" id="btQ" placeholder="Search task or note" value="' + esc(query) + '">' +
      '<button type="button" data-a="add">+ Add entry</button><button type="button" data-a="csv">Export CSV</button></div>';
    const tot = list.reduce((a, e) => a + e.durationMs, 0), keptTot = list.filter((e) => !e.sentAt).reduce((a, e) => a + e.durationMs, 0);
    h += '<div class="bt-sum"><b>' + list.length + "</b> entr" + (list.length === 1 ? "y" : "ies") + " · <b>" + dur(tot) + "</b>" + (show === "all" ? " · not sent " + dur(keptTot) : "") + (ov.size ? ' · <span class="chip warn" title="Entries whose times overlap: the same minutes count twice">⚠ ' + ov.size + " overlapping</span>" : "") + "</div>";
    const byTask = new Map();
    for (const e of list) { const x = byTask.get(e.taskId) || { name: e.taskName || e.taskId, ms: 0 }; x.ms += e.durationMs; byTask.set(e.taskId, x); }
    if (byTask.size > 1 && view === "entries") h += '<div class="bt-bytask">' + [...byTask.values()].sort((a, b) => b.ms - a.ms).map((x) => "<span>" + esc(x.name) + " <b>" + dur(x.ms) + "</b></span>").join("") + "</div>";
    h += '<div class="bt-formslot"></div>';
    if (!list.length) h += '<div class="bt-empty">' + (entries.some((e) => !e.del) ? "Nothing here for this filter." : mode === "off" ? "No entries yet. Pick when to track in the extension above." : "No entries yet. Start a timer on any task as usual - when it runs here, it shows up in this list when you stop it.") + "</div>";
    let lastDay = -1;
    if (view === "tasks") h += '</div><div class="bt-tasks"></div><div class="bt-ui">';
    for (const e of view === "entries" ? list : []) {
      const d = sod(e.startMs);
      if (d !== lastDay) {
        lastDay = d;
        const dayMs = list.filter((x) => sod(x.startMs) === d).reduce((a, x) => a + x.durationMs, 0);
        h += '<div class="bt-day"><span>' + dayLabel(d) + "</span><span>" + dur(dayMs) + "</span></div>";
      }
      const isKept = !e.sentAt;
      h += '<div class="bt-e' + (isKept ? "" : " sent") + '" data-k="' + esc(e.k) + '">' +
        (isKept ? '<input type="checkbox" class="pick"' + (sel.has(e.k) ? " checked" : "") + ' aria-label="Pick">' : "<span></span>") +
        '<a href="' + taskUrl(e.taskId) + '" target="_blank" rel="noopener" title="' + esc(e.taskName || e.taskId) + '">' + esc(e.taskName || e.taskId) + "</a>" +
        '<span class="when">' + tm(e.startMs) + " – " + tm(e.startMs + e.durationMs) + "</span><b>" + dur(e.durationMs) + "</b>" +
        '<span class="note" title="' + esc(e.description) + '">' + esc(e.description) + "</span>" +
        '<span class="acts">' + (ov.has(e.k) ? '<span class="chip warn" title="Its time overlaps another entry - the same minutes would count twice">overlap</span>' : "") +
        (isKept ? '<span class="chip kept">not sent</span><button type="button" data-a="edit">Edit</button><button type="button" data-a="del" title="Delete this entry">✕</button>'
          : '<span class="chip" title="Now in ClickUp: change it there (task details › Time tracked)">sent ' + new Date(e.sentAt).toLocaleDateString([], { month: "short", day: "numeric" }) + "</span>") +
        "</span></div>";
    }
    const pickMs = kept.filter((e) => sel.has(e.k)).reduce((a, e) => a + e.durationMs, 0);
    h += '<div class="bt-send"><button type="button" data-a="pickall">Pick all not sent here</button>' +
      (sel.size ? '<span>Picked <b>' + sel.size + "</b> · " + dur(pickMs) + "</span>" : '<span class="hint">Pick entries to send or delete.</span>') +
      '<button type="button" class="primary" data-a="send"' + (sel.size ? "" : " disabled") + ">Send to ClickUp</button>" +
      '<button type="button" data-a="delsel"' + (sel.size ? "" : " disabled") + ">Delete picked</button>" +
      '<span class="bt-msg" id="btMsg"></span></div></div>';
    root.innerHTML = h;
    if (said && Date.now() - said.at < 6000) { const m = root.querySelector("#btMsg"); m.className = "bt-msg" + (said.kind ? " " + said.kind : ""); m.textContent = said.text; }
    wire();
    runTick();
    if (view === "tasks") fillTasks(list);
  }

  // A task's details panel or an estimate / due editor open in the rows: redrawing would close it.
  function busyInRows() { return !!root.querySelector(".pcm-panel, .bt-tasks input, .bt-tasks select, .bt-tasks .editing"); }
  // Once the panel closes, catch up on what changed meanwhile.
  new MutationObserver(() => { if (pending && !form && !asking && !busyInRows()) { pending = false; load().then(render); } }).observe(root, { childList: true, subtree: true });

  // By task: each task with entries in the filter, drawn with the dashboard's own row
  // (options.js optExploreTaskRow: its ▸ opens the details with the description editor and
  // the Time tab, click the estimate to change it, ▶ / ✓), plus its built-in time under it.
  async function fillTasks(list) {
    const box = root.querySelector(".bt-tasks");
    if (!box) return;
    const seq = ++taskSeq;
    const by = new Map();
    for (const e of list) { const x = by.get(e.taskId) || { id: e.taskId, name: e.taskName || e.taskId, ms: 0, kept: 0, n: 0, last: 0 }; x.ms += e.durationMs; if (!e.sentAt) x.kept += e.durationMs; x.n++; x.last = Math.max(x.last, e.startMs); by.set(e.taskId, x); }
    const groups = [...by.values()].sort((a, b) => b.last - a.last);
    if (!groups.length) return;
    const need = groups.map((g) => g.id).filter((id) => !taskCache.has(id));
    if (need.length) {
      box.innerHTML = '<div class="bt-ui hint" style="padding:8px 2px;">Loading the tasks from ClickUp…</div>';
      const r = await send({ type: "BUILTIN_TASKS", ids: need });
      if (seq !== taskSeq) return;
      for (const t of (r && r.tasks) || []) taskCache.set(String(t.id), t);
    }
    box.textContent = "";
    for (const g of groups) {
      const t = taskCache.get(g.id);
      if (t && typeof window.optExploreTaskRow === "function") {
        try { box.appendChild(window.optExploreTaskRow(t, true)); } catch (e) { box.appendChild(plainRow(g)); }
      } else box.appendChild(plainRow(g));
      const line = document.createElement("div");
      line.className = "bt-ui bt-tline";
      line.dataset.task = g.id;
      line.innerHTML = "<span>Built-in: <b>" + dur(g.ms) + "</b> in " + g.n + " entr" + (g.n === 1 ? "y" : "ies") + (g.kept && g.kept !== g.ms ? " · " + dur(g.kept) + " not sent" : g.kept ? " · not sent" : " · sent") + "</span>" +
        '<button type="button" data-t="add">+ Add time</button><button type="button" data-t="list">Entries</button>' + (g.kept ? '<button type="button" data-t="send">Send to ClickUp</button>' : "");
      box.appendChild(line);
    }
    box.querySelectorAll(".bt-tline [data-t]").forEach((b) => {
      b.onclick = () => {
        const id = b.closest(".bt-tline").dataset.task, g = by.get(id);
        if (b.dataset.t === "add") openForm(null, { taskId: id, taskName: g.name });
        else if (b.dataset.t === "list") { view = "entries"; query = g.name; try { localStorage.setItem("btView", view); } catch (e) {} render(); }
        else if (b.dataset.t === "send") {
          const ks = visible().filter((e) => e.taskId === id && !e.sentAt).map((e) => e.k);
          sel.clear(); ks.forEach((k) => sel.add(k));
          render();
          const sb = root.querySelector('.bt-send [data-a="send"]'); if (sb) sb.click();
        }
      };
    });
  }
  function plainRow(g) {
    const d = document.createElement("div");
    d.className = "bt-tname";
    d.innerHTML = '<a href="' + taskUrl(g.id) + '" target="_blank" rel="noopener"><b>' + esc(g.name) + "</b></a>";
    return d;
  }

  let said = null; // the last message under the list: a redraw right after it (the saved entry arriving) keeps it
  function say(text, kind, el) {
    const m = el || root.querySelector("#btMsg");
    if (!el) said = { text, kind, at: Date.now() };
    if (!m) return;
    m.className = "bt-msg" + (el ? " fmsg" : "") + (kind ? " " + kind : "");
    m.textContent = text;
  }

  function openForm(e, pre) {
    form = { k: e ? e.k : "" };
    const slot = root.querySelector(".bt-formslot");
    slot.innerHTML = formHtml(e);
    if (pre && !e) { const ti = slot.querySelector(".task"); ti.value = pre.taskName || pre.taskId; ti.dataset.id = pre.taskId; if (!tasks.some((x) => x.id === pre.taskId)) tasks.push({ id: pre.taskId, name: pre.taskName || pre.taskId }); }
    slot.scrollIntoView({ block: "nearest" });
    const f = slot.querySelector(".bt-form");
    const day = f.querySelector(".day"), st = f.querySelector(".st"), en = f.querySelector(".en"), len = f.querySelector(".len"), task = f.querySelector(".task");
    const span = () => { const s = at(day.value, st.value); let x = at(day.value, en.value); if (x <= s) x += DAY; return [s, x]; };
    let fromSet = false, toSet = false;
    // The typed length sets the times. An existing entry keeps its start, unless it would then end later than now (or than it did).
    const byLength = () => {
      const ms = window.PcmDurMs(len.value);
      if (!(ms > 0) || ms > 12 * 3600000) return;
      if (e) {
        const now = Math.max(new Date().setSeconds(0, 0), e.startMs + e.durationMs);
        if (at(day.value, st.value) + ms > now) { day.value = dayVal(now - ms); st.value = timeVal(now - ms); }
        en.value = timeVal(at(day.value, st.value) + ms);
        return;
      }
      const r = window.PcmTimeFit(ms, day.value, fromSet && st.value, en.value);
      if (r) { st.value = r[0]; en.value = r[1]; }
    };
    const byTimes = () => { const [s, x] = span(); if (x > s) len.value = dur(x - s); };
    // A new entry: the other time follows and the length stays, until both were set by hand (add-time.js does the same).
    const byHand = (x) => { const ms = window.PcmDurMs(len.value); if (e || (fromSet && toSet)) byTimes(); else if (x.value && ms > 0) (x === en ? st : en).value = window.PcmTimeOther(ms, x.value, x === en ? -1 : 1); };
    for (const ev of ["input", "change"]) {
      len.addEventListener(ev, () => { if (fromSet) toSet = false; byLength(); });
      en.addEventListener(ev, () => { toSet = true; byHand(en); });
      day.addEventListener(ev, () => { if (!e) byLength(); });
      st.addEventListener(ev, () => { fromSet = true; byHand(st); });
    }
    const pickTask = () => {
      const v = task.value.trim();
      const hit = tasks.find((t) => t.name === v) || tasks.find((t) => t.id === v || v.endsWith("/t/" + t.id));
      if (hit) return hit;
      const m = /\/t\/([a-z0-9]+)/i.exec(v) || /^#?([a-z0-9]{6,})$/i.exec(v);
      if (m) return { id: m[1], name: "" };
      return task.dataset.id && v === (e && (e.taskName || e.taskId)) ? { id: task.dataset.id, name: e.taskName || "" } : null;
    };
    const fmsg = f.querySelector(".fmsg");
    f.querySelector('[data-a="cancel"]').onclick = closeForm;
    f.querySelector('[data-a="save"]').onclick = async () => {
      const t = pickTask();
      if (!t) { say("Pick a task from the list (or paste its ClickUp link).", "err", fmsg); return; }
      const ms = window.PcmDurMs(len.value);
      if (!(ms > 0) || (ms > 12 * 3600000 && !e)) { say(ms > 0 ? "12 hours at most." : "Type how long, like 46m or 1h 30m.", "err", fmsg); len.focus(); return; }
      const [s, x] = span();
      if (x > new Date().setHours(24, 0, 0, 0)) { say("Pick today or an earlier day.", "err", fmsg); return; }
      say("Saving…", "", fmsg);
      const r = await send({ type: "BUILTIN_SAVE", k: e ? e.k : null, taskId: t.id, taskName: t.name, startMs: s, endMs: x, description: f.querySelector(".note").value.trim() });
      if (r && r.ok) { closeForm(); say(e ? "Changed ✓" : "Added ✓ - it counts in your totals now.", "ok"); }
      else say("Couldn't save: " + ((r && r.error) || "no answer"), "err", fmsg);
    };
    const sn = f.querySelector('[data-a="startnow"]');
    if (sn) sn.onclick = async () => {
      const t = pickTask();
      if (!t) { say("Pick a task first.", "err", fmsg); return; }
      say("Starting…", "", fmsg);
      const r = await send({ type: "CLICKUP_START_TIMER", taskId: t.id, description: f.querySelector(".note").value.trim() });
      if (r && r.ok) { closeForm(); say("Timer started ✓", "ok"); } else say("Couldn't start: " + ((r && (r.error || r.reason)) || "no answer"), "err", fmsg);
    };
    task.focus();
  }
  function closeForm() { form = null; pending = false; load().then(render); }

  function csv() {
    const rows = [["Date", "Task", "Task ID", "Start", "End", "Duration", "Minutes", "Note", "Status"]];
    for (const e of visible().slice().reverse()) rows.push([dayVal(e.startMs), e.taskName || "", e.taskId, timeVal(e.startMs), timeVal(e.startMs + e.durationMs), dur(e.durationMs), String(Math.round(e.durationMs / 60000)), e.description || "", e.sentAt ? "Sent " + dayVal(e.sentAt) : "Not sent"]);
    const text = rows.map((r) => r.map((c) => (/[",\n]/.test(c) ? '"' + String(c).replace(/"/g, '""') + '"' : c)).join(",")).join("\r\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob(["﻿" + text], { type: "text/csv" }));
    a.download = "built-in-tracking-" + dayVal(Date.now()) + ".csv";
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }

  // Asked right in the bar: what will happen, then Yes / Cancel.
  function confirmBar(text, yesText, onYes) {
    const bar = root.querySelector(".bt-send");
    asking = true;
    bar.innerHTML = "<span>" + esc(text) + '</span><button type="button" class="primary" data-a="yes">' + esc(yesText) + '</button><button type="button" data-a="no">Cancel</button><span class="bt-msg" id="btMsg"></span>';
    bar.querySelector('[data-a="no"]').onclick = () => { asking = false; render(); };
    bar.querySelector('[data-a="yes"]').onclick = async (ev) => { ev.target.disabled = true; asking = false; await onYes(); };
  }

  function wire() {
    const mSel = root.querySelector("#btMode");
    mSel.onchange = async () => {
      const r = await send({ type: "CLICKUP_SET", patch: { clickupInbuiltMode: mSel.value } });
      say(r && r.ok !== false ? "Saved ✓" : "Couldn't save", r && r.ok !== false ? "ok" : "err", root.querySelector("#btModeMsg"));
    };
    root.querySelector("#btRange").onchange = (ev) => { range = ev.target.value; render(); };
    root.querySelector("#btView").onchange = (ev) => { view = ev.target.value; try { localStorage.setItem("btView", view); } catch (e) {} render(); };
    root.querySelector("#btShow").onchange = (ev) => { show = ev.target.value; render(); };
    const q = root.querySelector("#btQ");
    q.oninput = () => { query = q.value; clearTimeout(q._t); q._t = setTimeout(() => { render(); const n = root.querySelector("#btQ"); if (n) { n.focus(); n.setSelectionRange(n.value.length, n.value.length); } }, 250); };
    root.querySelectorAll(".pick").forEach((c) => { c.onchange = () => { const k = c.closest(".bt-e").dataset.k; if (c.checked) sel.add(k); else sel.delete(k); render(); }; });
    root.querySelectorAll(".bt-ui [data-a]").forEach((b) => {
      b.onclick = async () => {
        const a = b.dataset.a, row = b.closest(".bt-e"), e = row ? entries.find((x) => x.k === row.dataset.k) : null;
        if (a === "add") openForm(null);
        else if (a === "edit" && e) openForm(e);
        else if (a === "del" && e) confirmBar("Delete " + dur(e.durationMs) + " on " + (e.taskName || "this task") + " (" + dayLabel(e.startMs) + ")?", "Delete", async () => { await send({ type: "BUILTIN_DELETE", keys: [e.k] }); sel.delete(e.k); await load(); render(); say("Deleted ✓", "ok"); });
        else if (a === "csv") csv();
        else if (a === "stop") { b.disabled = true; const r = await send({ type: "CLICKUP_STOP_TIMER" }); if (!r || !r.ok) { b.disabled = false; say("The timer couldn't be stopped" + (r && r.error ? ": " + r.error : ". Try again."), "err"); } }
        else if (a === "backup") { b.disabled = true; b.textContent = "Saving…"; await send({ type: "BUILTIN_BACKUP_NOW" }); await load(); render(); }
        else if (a === "pickall") { for (const x of visible()) if (!x.sentAt) sel.add(x.k); render(); }
        else if (a === "delsel" && sel.size) {
          const ks = [...sel], ms = entries.filter((x) => sel.has(x.k)).reduce((s, x) => s + x.durationMs, 0);
          confirmBar("Delete " + ks.length + " entr" + (ks.length === 1 ? "y" : "ies") + " (" + dur(ms) + ")? They stop counting in your totals.", "Delete", async () => { await send({ type: "BUILTIN_DELETE", keys: ks }); sel.clear(); await load(); render(); say("Deleted ✓", "ok"); });
        } else if (a === "send" && sel.size) {
          const ks = [...sel], picked = entries.filter((x) => sel.has(x.k)), ms = picked.reduce((s, x) => s + x.durationMs, 0);
          const warn = picked.some((x) => overlaps().has(x.k)) ? (picked.length === 1 ? " It overlaps another entry - check first." : " Some of them overlap - check first.") : "";
          confirmBar("Send " + ks.length + " entr" + (ks.length === 1 ? "y" : "ies") + " (" + dur(ms) + ") to ClickUp's Time tracked? They stay listed here as sent and stop counting here (ClickUp counts them)." + warn, "Send", async () => {
            say("Sending…");
            const r = await send({ type: "BUILTIN_SEND", keys: ks });
            sel.clear(); await load(); render();
            if (r && r.ok) say("Sent " + r.sent + " ✓ (" + dur(r.ms || 0) + ")", "ok");
            else say((r && r.sent ? "Sent " + r.sent + ", then " : "") + "ClickUp refused: " + ((r && r.error) || "no answer") + ". The rest stay here - nothing is lost.", "err");
          });
        }
      };
    });
  }

  // The running clock: only its text changes each second (rebuilding the panel would eat clicks).
  function runTick() {
    clearInterval(tick);
    if (!timer) return;
    tick = setInterval(() => { const c = root.querySelector(".bt-run .clk"); if (c && timer) c.textContent = clock(Date.now() - timer.startMs); }, 1000);
  }

  chrome.storage.onChanged.addListener((ch, area) => {
    if (area !== "local" || !(ch.builtinTime || ch.localTimer || ch.builtinBackup || (ch.settings && !form))) return;
    if (ch.builtinTime) taskCache.clear();
    if (ch.builtinBackup && !ch.builtinTime && !ch.localTimer && !ch.settings) {
      backup = ch.builtinBackup.newValue || {};
      const st = root.querySelector(".bt-store");
      if (st) { st.innerHTML = "Saved in: " + storeLine(); const b = st.querySelector('[data-a="backup"]'); if (b) b.onclick = async () => { b.disabled = true; b.textContent = "Saving…"; await send({ type: "BUILTIN_BACKUP_NOW" }); }; }
      return;
    }
    load().then(render);
  });
  let loaded = false;
  window.PcmBuiltin = { render: () => { if (!loaded) { loaded = true; load().then(render); } else render(); } };
  // Opened straight on this tab (#builtin): showOptTab may have run before this file loaded.
  if (document.querySelector('.panel[data-panel="builtin"].on')) window.PcmBuiltin.render();
})();
