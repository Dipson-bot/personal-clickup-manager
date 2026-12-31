// popup.js - status overview + run controls. Live-updates during a run and
// ticks the reset countdowns while the popup is open. Includes the ClickUp
// "Filter Tasks", "Weekly Totals", and "Today estimate/tracked" cards.

const $ = (id) => document.getElementById(id);
// Same page runs as the toolbar popup and in Chrome's side panel (?view=panel).
const IN_PANEL = new URLSearchParams(location.search).get("view") === "panel";
if (IN_PANEL) document.documentElement.classList.add("in-panel");
// Show the running version (from manifest.json) next to the header title.
try { const _vb = $("verBadge"); if (_vb) _vb.textContent = "v" + chrome.runtime.getManifest().version; } catch (e) {}
// "12:10 PM · Sep 6" - used for the "Last synced" line and the transient
// "Synced ✓" confirmation.
function fmtSyncStamp(ts) {
  if (!ts) return "";
  const d = new Date(ts);
  const time = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const date = d.toLocaleDateString([], { month: "short", day: "numeric" });
  return time + " · " + date;
}
let transientSyncText = "";
let transientSyncUntil = 0;
// Matches the auto-detected "Extra(s) Task(s)" name pattern (mirrors
// lib-clickup.js EXTRA_TASK_NAME_RE) for de-duplicating weekly rows.
const EXTRA_TASK_NAME_RE = /extra\s{0,3}\(?\s{0,3}s?\s{0,3}\)?\s{0,3}-?\s{0,3}tasks?\b(?!\s+(?:for|of|on|in|to|the|a|an|and|section|page|list|feature|button|field|column|code|events?|setup|script|pixel|tags?)\b)|^\W*(?:(?:daily|weekly|recurring|monthly)\s+)?extras?\s+(?:time\s+)?tracking\b(?!\s+(?:for|of|on|in|to|the|a|an|and|section|page|list|feature|button|field|column|code|events?|setup|script|pixel|tags?)\b)/i;
function dedupeExtraRows(rows) {
  if (!Array.isArray(rows)) return rows;
  let seen = false;
  return rows.filter((t) => {
    if (!EXTRA_TASK_NAME_RE.test(t.name || "")) return true;
    if (seen) return false;
    seen = true;
    return true;
  });
}
const send = (msg, timeoutMs) =>
  new Promise((resolve, reject) => {
    let settled = false;
    const timer = timeoutMs == null ? null : setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error("No response from the extension."));
    }, timeoutMs);
    chrome.runtime.sendMessage(msg, (resp) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      const err = chrome.runtime.lastError;
      if (err) reject(new Error(err.message || "Message to the extension failed."));
      else resolve(resp);
    });
  });

let state = { accounts: [], status: {}, today: "", running: false, resetHours: 24, balances: {}, availability: {}, clickup: {} };

// Start/Stop Extra Task timer: in-flight guard + a transient message (e.g. an
// error) shown under the button that survives re-renders until the next action.
let cuTimerBusy = false;
let cuTimerMsg = "";

// Per-task row controls (Start/Stop/Complete). Busy is a Set of task ids with an
// action in flight (so one busy row doesn't disable the others); msg is a
// task-id -> transient message map shown inline on that row until the next action.
const cuRowBusy = new Set();
// What a row says while ClickUp answers (spinner + words), so a slow reply never
// looks like a broken button. After 6 seconds it says ClickUp is slow.
const cuRowBusyAct = {};
function cuBusyLine(tid) {
  const b = cuRowBusyAct[tid] || {};
  const verb = { start: "Starting", stop: "Stopping", complete: "Completing" }[b.action] || "Working";
  const line = document.createElement("div");
  line.className = "cu-rowmsg cu-rowbusy";
  const spin = document.createElement("span");
  spin.className = "cu-spin";
  const txt = document.createElement("span");
  txt.className = "cu-rowmsg-txt";
  txt.textContent = Date.now() - (b.at || Date.now()) > 6000
    ? "ClickUp is slow to answer - still working\u2026"
    : verb + "\u2026 waiting for ClickUp";
  line.append(spin, txt);
  return line;
}
// A Start / Stop / Complete the background is still writing to ClickUp (storage
// cuPendingAct): that row keeps its "Starting… waiting for ClickUp" line, also
// after a reload, until ClickUp has it.
function cuPendingMerge(map) {
  const now = Date.now();
  for (const [tid, p] of Object.entries(map || {})) if (p && now - Number(p.at) < 180000 && !cuRowBusy.has(tid)) { cuRowBusy.add(tid); cuRowBusyAct[tid] = { action: p.action, at: Number(p.at), fromBg: true }; }
  for (const tid of [...cuRowBusy]) if (cuRowBusyAct[tid] && cuRowBusyAct[tid].fromBg && !(map && map[tid])) { cuRowBusy.delete(tid); delete cuRowBusyAct[tid]; }
}
try {
  chrome.storage.local.get("cuPendingAct").then((g) => { cuPendingMerge(g && g.cuPendingAct); }).catch(() => {});
  chrome.storage.onChanged.addListener((ch, area) => { if (area === "local" && ch.cuPendingAct) { cuPendingMerge(ch.cuPendingAct.newValue); try { render(); } catch (e) {} } });
} catch (e) {}
const escH = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
function cuSpinIcon() { const s = document.createElement("span"); s.className = "cu-spin"; return s; }

const cuRowMsg = {};
// Toast notifications inside popup
let toastTimeout = null;
function showPopupToast(msg, type = "info") {
  let toast = document.getElementById("popupToast");
  if (!toast) {
    toast = document.createElement("div");
    toast.id = "popupToast";
    document.body.appendChild(toast);
  }
  toast.textContent = msg;
  toast.className = "popup-toast show " + type;
  if (toastTimeout) clearTimeout(toastTimeout);
  toastTimeout = setTimeout(() => {
    toast.className = "popup-toast";
  }, 4000);
}
// task-id -> { activeTaskName, tracking } while a Start awaits switch confirmation
// (another task is already in progress). Cleared on confirm/cancel/other action.
const cuRowConfirm = {};

// ---- Department filter (popup) ----
// Lazy-loaded once per popup open from CLICKUP_DEPT_DATA in the background.
let popupDeptMembers = [];    // [{ id, name }]
let popupDeptList = [];       // [{ id, name, users:[{id,name}] }]
let popupDeptLoaded = false;
let fltRenderSeq = 0; // bumped per renderFilter() so a superseded load never overwrites a newer one

async function loadDeptData() {
  if (popupDeptLoaded) return;
  if (!(state.clickup && state.clickup.configured)) return;
  const res = await send({ type: "CLICKUP_DEPT_DATA" }).catch(() => null);
  if (res && res.ok) {
    popupDeptMembers = res.members || [];
    popupDeptList = res.departments || [];
    popupDeptLoaded = true; // a failed read is tried again next time
  }
  populateDeptSelects();
}

function populateDeptSelects() {
  const fsel = $("fltDept");
  if (!fsel) return;
  const prev = fsel.value;
  fsel.innerHTML = '<option value="">My tasks</option><option value="__all__">All users (workspace)</option>';
  for (const d of popupDeptList) {
    const o = document.createElement("option");
    o.value = d.id;
    o.textContent = d.name;
    fsel.appendChild(o);
  }
  if (prev && [...fsel.options].some((o) => o.value === prev)) fsel.value = prev;
  syncDeptUserSelect();
}

function syncDeptUserSelect() {
  const fsel = $("fltDept");
  const row = $("fltDeptUserRow");
  const usel = $("fltDeptUser");
  if (!fsel || !row || !usel) return;
  const dept = popupDeptList.find((d) => String(d.id) === String(fsel.value));
  const users = dept && Array.isArray(dept.users) ? dept.users : [];
  if (!dept || !users.length) {
    row.style.display = "none";
    usel.value = "";
    return;
  }
  row.style.display = "";
  const prev = usel.value;
  usel.innerHTML = '<option value="">Full department</option>';
  for (const u of users) {
    const o = document.createElement("option");
    o.value = u.id;
    o.textContent = u.name;
    usel.appendChild(o);
  }
  if (prev && [...usel.options].some((o) => o.value === prev)) usel.value = prev;
  else usel.value = "";
}

// Agent Router (new-api) stores balance as an integer "quota"; the default unit
// is 500000 quota = $1. If a deployment ever reports currency directly, set
// settings.quotaPerUnit = 1. Format is display-only - the RAW value goes in the
// element title so it's always verifiable.
const DEFAULT_QUOTA_PER_UNIT = 500000;
function fmtBalance(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n)) return "-";
  const per = (state.settings && Number(state.settings.quotaPerUnit)) || DEFAULT_QUOTA_PER_UNIT;
  const div = per > 0 ? per : DEFAULT_QUOTA_PER_UNIT;
  return "$" + (n / div).toFixed(2);
}

// ---------- header: side panel + wrap-up ----------
function initHeaderExtras() {
  const w = $("wrapBtn");
  if (w) w.onclick = () => {
    chrome.tabs.create({ url: chrome.runtime.getURL("wrapup.html") }).catch(() => {});
    if (!IN_PANEL) window.close();
  };
  const side = $("sideBtn");
  if (side) {
    side.hidden = false;
    // Chrome decides left/right for every extension's side panel (Settings >
    // Appearance). From the popup too: open that setting, then the popup closes.
    side.onclick = () => chrome.tabs.create({ url: "chrome://settings/appearance" }).then(() => { if (!IN_PANEL) window.close(); }).catch(() => {});
  }
  const b = $("panelBtn");
  if (!b) return;
  if (IN_PANEL || !chrome.sidePanel || !chrome.sidePanel.open) { b.hidden = true; return; }
  // Fetch the window id up front: sidePanel.open must run straight from the click.
  let winId = null;
  chrome.windows.getCurrent().then((win) => { winId = win && win.id; }).catch(() => {});
  b.onclick = () => {
    if (winId == null) return;
    chrome.sidePanel.open({ windowId: winId }).then(() => window.close())
      .catch(() => { b.title = "Right-click the extension icon, then \"Open side panel\""; });
  };
}

// ---------- theme (persisted, shared with the options page) ----------
function applyTheme(t) {
  document.documentElement.dataset.theme = t;
  const btn = $("themeToggle");
  if (btn) btn.textContent = t === "dark" ? "☀️" : "🌙";
}
async function initTheme() {
  const { theme } = await chrome.storage.local.get("theme");
  applyTheme(theme === "dark" ? "dark" : "light");
  const btn = $("themeToggle");
  if (btn)
    btn.onclick = async () => {
      const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
      applyTheme(next);
      await chrome.storage.local.set({ theme: next });
    };
}

// ---------- time formatting ----------
function pad2(n) {
  return String(n).padStart(2, "0");
}
function fmtClock(ts) {
  const d = new Date(ts);
  let h = d.getHours();
  const ap = h >= 12 ? "PM" : "AM";
  h = h % 12;
  if (h === 0) h = 12;
  return h + ":" + pad2(d.getMinutes()) + " " + ap;
}
function sameDay(a, b) {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}
function fmtDayTime(ts) {
  const d = new Date(ts);
  const now = new Date();
  const tomorrow = new Date(now);
  tomorrow.setDate(now.getDate() + 1);
  if (sameDay(d, now)) return "today " + fmtClock(ts);
  if (sameDay(d, tomorrow)) return "tomorrow " + fmtClock(ts);
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric" }) + " " + fmtClock(ts);
}
function fmtCountdown(ms) {
  if (ms < 0) ms = 0;
  const totalMin = Math.floor(ms / 60000);
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h > 0) return h + "h " + m + "m";
  if (m > 0) return m + "m";
  return "<1m";
}
function isToday(ts) {
  if (!ts) return false;
  const d = new Date(ts);
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}` === state.today;
}
function doneAtOf(st) {
  if (!st) return 0;
  if (st.lastDoneAt) return st.lastDoneAt;
  if (st.lastDone && st.lastRunAt) return st.lastRunAt;
  return 0;
}

function statusFor(acc) {
  const st = state.status[acc.id] || {};
  const resetMs = (state.resetHours || 24) * 3600000;
  if (st.lastResult === "running") return { cls: "running", text: "Logging in…" };

  const dAt = doneAtOf(st);
  if (dAt && Date.now() < dAt + resetMs) {
    const nextAt = dAt + resetMs;
    return {
      cls: "done",
      // dAt is the earning checkpoint: the exact moment the $25 was credited in
      // this 24h window (preserved across re-runs). Surface that clock time so the
      // user knows when tomorrow's auto-login will fire to re-claim it.
      text: "Done · credited " + fmtClock(dAt) + (st.creditSource === "login" ? " (at login)" : ""),
      sub: "Resets in " + fmtCountdown(nextAt - Date.now()) + " · " + fmtDayTime(nextAt),
    };
  }
  // A dismissed message stays hidden until the next attempt (a quiet line instead).
  const dismissed = Number(st.noteDismissedAt) >= Number(st.lastRunAt);
  const tried = st.lastRunAt ? "Tried " + fmtDayTime(st.lastRunAt) : "";
  // The daily runner waits longer after each failure (1h, 6h, 24h, then 72h) so a
  // broken login doesn't hammer GitHub, so say when it will actually try next
  // instead of leaving the user to guess.
  const nextTry = Number(st.nextAttemptAt) || 0;
  const nextTryTxt = nextTry > Date.now() ? "Next try " + fmtDayTime(nextTry) : "";
  const failed = st.lastResult && st.lastResult !== "success";
  // Automatic retries have stopped: the saved sign-in itself is wrong, so no retry
  // can help and the runner won't try again until a person fixes it. Shown however
  // old the attempt is - otherwise a three-day-old wrong password would read as
  // "Ready to run again" below.
  if (Number(st.retryStoppedAt) > 0) {
    if (dismissed) return { cls: "pending", text: "Automatic retries stopped", sub: tried || "Fix this login in Manage, then Run" };
    return {
      cls: "attention",
      text: st.note || (st.lastResult === "failed" ? "Failed" : "Needs you"),
      sub: [tried, "Automatic retries stopped - fix it, then Run"].filter(Boolean).join(" · "),
      attention: true,
    };
  }
  if (failed && isToday(st.lastRunAt) && dismissed) {
    return { cls: "pending", text: "Not logged in today", sub: [tried, nextTryTxt].filter(Boolean).join(" · ") };
  }
  if (failed && isToday(st.lastRunAt) && !dismissed) {
    const label = st.lastResult === "failed" ? "Failed" : "Needs you";
    return {
      cls: "attention",
      text: st.note || label,
      sub: [tried, nextTryTxt].filter(Boolean).join(" · "),
      attention: true,
    };
  }
  // The wait after an older failure is still running (it can now be a day or
  // three), so the runner is not about to try - "Ready to run again" would lie.
  if (failed && nextTryTxt) {
    return { cls: "pending", text: "Waiting to retry", sub: [tried, nextTryTxt].filter(Boolean).join(" · ") };
  }
  if (dAt) {
    // Show the last RUN and the last CREDIT separately - one "Last login" line
    // used to show only the credit checkpoint and hid newer runs.
    const ranLater = st.lastRunAt && st.lastRunAt > dAt + 60000;
    return {
      cls: "pending",
      text: "Ready to run again",
      sub: (ranLater ? "Last run " + fmtDayTime(st.lastRunAt) + " · " : "") + "Last credit " + fmtDayTime(dAt),
    };
  }
  if (st.lastResult === "success" && st.lastRunAt) {
    // Login succeeded but no credit has been confirmed yet (the balance poll
    // will flip this to "Done · credited" the moment the batch lands). Show the
    // truth instead of pretending the daily earning is already banked.
    return {
      cls: "pending",
      text: "Logged in · awaiting credit",
      sub: "Run " + fmtDayTime(st.lastRunAt),
    };
  }
  return { cls: "pending", text: "Not run yet" };
}

// ---------- availability chip ----------
// Turn a stored availability record into what the account row shows. Tri-state:
//   green  = a test relay request just succeeded (Claude is usable now)
//   red    = the account is in a blocked (limit/billing) window
//   grey   = unknown (never checked, no relay key yet, or an inconclusive result)
// Green is only ever shown when `ok` is literally true, so the chip can't lie.
function availView(av, hasSession) {
  if (!hasSession) {
    return { dot: "unknown", cls: "", label: "Availability: log in to check", btn: null,
      title: "Run a login for this account so the extension can test whether Claude is usable." };
  }
  const when = av && av.at ? fmtDayTime(av.at) : "";
  if (!av || av.at == null) {
    return { dot: "unknown", cls: "", label: "Availability: not checked", btn: "Check", create: false,
      title: "Check whether Claude will accept a request right now." };
  }
  if (av.ok === true) {
    return { dot: "ok", cls: "", label: "Available", btn: "Recheck", create: false,
      title: "A test request succeeded" + (when ? " · " + when : "") + "." };
  }
  if (av.ok === false) {
    return { dot: "blocked", cls: "blocked", label: "Blocked", btn: "Recheck", create: false,
      title: (av.reason || "Usage limit reached - blocked until the next quota window.") + (when ? "\nChecked " + when : "") };
  }
  // ok === null -> unknown. "No key yet" needs an Enable (creates a relay key);
  // everything else is just a retry.
  const noKey = av.reason === "no-key" || av.reason === "create-failed" || av.reason === "key-unreadable";
  return {
    dot: "unknown",
    cls: "",
    label: noKey ? "Availability: not enabled" : "Availability: unknown",
    btn: noKey ? "Enable" : "Recheck",
    create: noKey,
    title: (av.reason ? "Reason: " + av.reason + "\n" : "") +
      (noKey ? "No relay key on this account yet. Enable creates one and runs a test."
             : "Couldn't determine availability - click Recheck to retry.") +
      (when ? "\nChecked " + when : ""),
  };
}

// ---------- ClickUp ----------
function fmtDur(ms) {
  const totalMin = Math.round((Number(ms) || 0) / 60000);
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h > 0 && m > 0) return h + "h " + m + "m";
  if (h > 0) return h + "h";
  return m + "m";
}

// Cap a task name to a fixed number of characters so a long ClickUp title can't
// stretch a row wider than the list (which is what forced the horizontal
// scrollbar). The full, untruncated name still shows on hover via the link's
// title (set in makeTaskLink), so nothing is lost. Uses the single ellipsis glyph
// to match the CSS text-overflow fallback that clips anything still too wide.
const TASK_NAME_MAX = 70;
function truncName(s) {
  const str = String(s == null ? "" : s);
  if (str.length <= TASK_NAME_MAX) return str;
  return str.slice(0, TASK_NAME_MAX).replace(/\s+$/, "") + "…";
}

// Make a task name open its ClickUp URL (https://app.clickup.com/t/<id>).
function makeTaskLink(anchor, url, titleText) {
  if (url) {
    anchor.href = url;
    anchor.target = "_blank";
    anchor.rel = "noopener";
    anchor.classList.add("nm");
  } else {
    anchor.href = "#";
    anchor.style.cursor = "default";
    anchor.classList.add("nm");
    anchor.addEventListener("click", (e) => e.preventDefault());
  }
  anchor.title = titleText || (url || "");
}

// Add a green ✓ after a completed task's name in a task row.
function appendDoneTick(anchor, t) {
  if (t && t.done) {
    const tick = document.createElement("span");
    tick.className = "tick";
    tick.textContent = "✓";
    anchor.appendChild(tick);
  }
}

// Append the per-task action controls (Start/Stop + Complete) to a task row.
// Done tasks show nothing (the static ✓ from appendDoneTick already marks them).
// The Start/Stop label is driven by the live running timer (state.clickup.state
// .running); a per-row busy guard + inline message mirror the Extra-Task button.
function appendTaskControls(row, t) {
  if (!t || !t.id) return;
  const cu = state.clickup || {};
  if (!cu.configured) return;
  if (t.done) {
    // Completed: no live controls - a "✓ Done" badge in their place instead, in
    // the same fixed-width column (so the chips and times stay lined up, and a
    // long task name can never push it out of sight).
    const ghost = document.createElement("span");
    ghost.className = "cu-actions cu-done-cell";
    for (let i = 0; i < 2; i++) {
      const g = document.createElement("span");
      g.className = "cu-iconbtn";
      g.setAttribute("aria-hidden", "true");
      ghost.appendChild(g);
    }
    const pill = document.createElement("span");
    pill.className = "cu-done-pill";
    pill.textContent = "✓ Done";
    pill.title = "Completed in ClickUp";
    ghost.appendChild(pill);
    row.appendChild(ghost);
    return;
  }
  const tid = String(t.id);
  const running = cu.state && cu.state.running ? cu.state.running : null;
  const isRunning = running && String(running.taskId) === tid;
  const busy = cuRowBusy.has(tid);

  const actions = document.createElement("span");
  actions.className = "cu-actions";

  if (isRunning) {
    if (running.syncing) { const sy = cuSpinIcon(); sy.className += " cu-syncing"; sy.title = "Started - syncing with ClickUp\u2026"; actions.appendChild(sy); }
    const stop = document.createElement("button");
    stop.className = "cu-iconbtn stop";
    stop.title = running.syncing ? "Tracking (syncing with ClickUp\u2026) - click to stop \u00b7 set to \u201cto do\u201d" : "Stop tracking · set to “to do”";
    stop.textContent = busy ? "" : "⏸";
    if (busy) stop.appendChild(cuSpinIcon());
    stop.disabled = busy;
    stop.onclick = () => sendTaskAction(tid, "stop");
    actions.appendChild(stop);
  } else {
    const start = document.createElement("button");
    start.className = "cu-iconbtn start";
    start.title = "Start · set to “in progress” and start the timer";
    start.textContent = busy ? "" : "▶";
    if (busy) start.appendChild(cuSpinIcon());
    start.disabled = busy;
    start.onclick = () => sendTaskAction(tid, "start");
    // More than one assignee: the ▶ turns amber and its hover warns who else is
    // on it, but a click still starts it (in progress + your own timer).
    const who = Array.isArray(t.assignees) ? t.assignees : [];
    if (who.length > 1 && !busy) {
      const names = who.map((a) => a && a.username).filter(Boolean);
      start.className = "cu-iconbtn start multi";
      start.title = "⚠ Multiple users assigned: " + who.length + " people" + (names.length ? " (" + names.join(", ") + ")" : "") +
        ".\nStarting sets it “in progress” for everyone and starts your own timer. Click to start anyway.";
    }
    actions.appendChild(start);
  }

  const done = document.createElement("button");
  done.className = "cu-iconbtn done";
  done.title = "Mark complete · stops the timer";
  done.textContent = "✓";
  done.disabled = busy;
  done.onclick = () => sendTaskAction(tid, "complete");
  actions.appendChild(done);

  row.appendChild(actions);

  // Switch confirmation: another task is in progress. Warn, then let the user
  // confirm the switch (start this one, stop + revert the other) or cancel.
  const cf = cuRowConfirm[tid];
  if (cf && cf.held) {
    const warn = document.createElement("div");
    warn.className = "cu-rowmsg cu-rowconfirm";
    row.classList.add("has-msg");
    const first = String((cf.held[0] && cf.held[0].text) || "").replace(/\s+/g, " ");
    warn.appendChild(document.createTextNode("\uD83D\uDCAC " + (cf.held.length === 1 ? "You have a comment waiting to be sent" : "You have " + cf.held.length + " comments waiting to be sent") + ": “" + (first.length > 90 ? first.slice(0, 88) + "…" : first) + "”. Send it before completing?"));
    const btns = document.createElement("span");
    btns.className = "cu-confirm-btns";
    const mk = (label, cls, fn) => { const b = document.createElement("button"); b.className = "cu-iconbtn" + (cls ? " " + cls : ""); b.textContent = label; b.onclick = fn; btns.appendChild(b); };
    mk("Send & complete", "start", () => { delete cuRowConfirm[tid]; sendTaskAction(tid, "complete", false, "send"); });
    mk("Complete without it", "", () => { delete cuRowConfirm[tid]; sendTaskAction(tid, "complete", false, "skip"); });
    mk("Cancel", "", () => { delete cuRowConfirm[tid]; render(); });
    warn.appendChild(btns);
    row.appendChild(warn);
  } else if (cf) {
    const warn = document.createElement("div");
    warn.className = "cu-rowmsg cu-rowconfirm";
    row.classList.add("has-msg");
    const txt = document.createElement("span");
    // Name is a clickable link so the user can open the blocking task in ClickUp.
    if (cf.activeTaskName) {
      if (cf.activeTaskUrl) {
        const a = document.createElement("a");
        a.href = cf.activeTaskUrl;
        a.target = "_blank";
        a.rel = "noopener";
        a.textContent = "“" + truncName(cf.activeTaskName) + "”";
        txt.appendChild(a);
      } else {
        txt.appendChild(document.createTextNode("“" + truncName(cf.activeTaskName) + "”"));
      }
    } else {
      txt.appendChild(document.createTextNode("Another task"));
    }
    // Precise state: in progress + tracking / in progress only / tracking only.
    let stateWord;
    if (cf.activeInProgress && cf.tracking) stateWord = " is in progress and actively tracking";
    else if (cf.activeInProgress) stateWord = " is in progress";
    else if (cf.tracking) stateWord = " is actively tracking";
    else stateWord = " is already active";
    txt.appendChild(document.createTextNode(
      stateWord + ". Start this task instead? The other stops and returns to “to do”."));
    warn.appendChild(txt);
    const btns = document.createElement("span");
    btns.className = "cu-confirm-btns";
    const yes = document.createElement("button");
    yes.className = "cu-iconbtn start";
    yes.textContent = "Start anyway";
    yes.onclick = () => { delete cuRowConfirm[tid]; sendTaskAction(tid, "start", true); };
    const no = document.createElement("button");
    no.className = "cu-iconbtn";
    no.textContent = "Cancel";
    no.onclick = () => { delete cuRowConfirm[tid]; render(); };
    btns.appendChild(yes);
    btns.appendChild(no);
    warn.appendChild(btns);
    row.appendChild(warn);
  } else if (busy) {
    row.classList.add("has-msg");
    row.appendChild(cuBusyLine(tid));
  } else if (cuRowMsg[tid]) {
    row.classList.add("has-msg");
    row.appendChild(cuRowNotice(cuRowMsg[tid], () => { delete cuRowMsg[tid]; render(); }));
  }
}

// One tidy line under a task row: the message, an optional "Open in ClickUp"
// link and a x to dismiss. The row gets `has-msg` so it wraps and the notice
// sits on its own line instead of squeezing the task name to "ACT-...".
function cuRowNotice(m, onDismiss) {
  const box = document.createElement("div");
  box.className = "cu-rowmsg";
  const txt = document.createElement("span");
  txt.className = "cu-rowmsg-txt";
  txt.textContent = typeof m === "string" ? m : ((m && m.text) || "");
  box.appendChild(txt);
  if (m && m.url) {
    const a = document.createElement("a");
    a.href = m.url;
    a.target = "_blank";
    a.rel = "noopener";
    a.textContent = "Open in ClickUp";
    box.appendChild(a);
  }
  const x = document.createElement("button");
  x.type = "button";
  x.className = "cu-rowmsg-x";
  x.title = "Dismiss";
  x.textContent = "×";
  x.onclick = (e) => { e.stopPropagation(); onDismiss(); };
  box.appendChild(x);
  return box;
}

// Fire a per-task Start/Stop/Complete action, then repaint. Modeled on
// toggleExtraTimer: 20s timeout (the background does the ClickUp write THEN a
// today+tasks refresh before replying), inline error via cuRowMsg on that row.
async function sendTaskAction(taskId, action, force, held, evidence) {
  const tid = String(taskId);
  if (cuRowBusy.has(tid)) return;
  cuRowBusy.add(tid);
  cuRowBusyAct[tid] = { action, at: Date.now() };
  delete cuRowMsg[tid];
  delete cuRowConfirm[tid];
  render();
  setTimeout(() => { if (cuRowBusy.has(tid)) render(); }, 6500); // switch to "ClickUp is slow"
  const typeMap = { start: "CLICKUP_TASK_START", stop: "CLICKUP_TASK_STOP", complete: "CLICKUP_TASK_COMPLETE" };
  try {
    // evidence "notice-ok" on a start = the person said Start anyway to a client notice.
    const res = await send({ type: typeMap[action], taskId: tid, force: !!force, ...(held ? { held } : {}), ...(evidence ? { evidence } : {}), ...(evidence === "notice-ok" ? { noticeOk: true } : {}) }, 20000);
    cuRowBusy.delete(tid);
    if (!res || res.ok === false) {
      if (res && res.reason === "needs-notice" && res.notice) {
        const nn = res.notice;
        if (confirm(nn.icon + " " + nn.label + " for " + nn.client + (nn.summary ? ":\n\n" + nn.summary : ".") + "\n\nStart \u201c" + (res.taskName || "this task") + "\u201d anyway?")) sendTaskAction(tid, "start", false, null, "notice-ok");
        else render();
        return;
      }
      if (res && res.reason === "no-file-link") { alert(res.error); render(); return; }
      if (res && res.reason === "no-evidence") {
        const name = res.taskName;
        if (confirm("\u201c" + (name || "This task") + "\u201d has nothing to show for it yet: no Description: \"\u2026\", no File: \"\u2026\" and no comment.\n\nOK = complete it anyway. Cancel = go back and add one.")) sendTaskAction(tid, "complete", false, held, "skip");
        else render();
        return;
      }
      if (res && res.reason === "held-comment") {
        // A comment is waiting to be posted when this task is completed: ask.
        // Its row isn't on screen (e.g. Complete in the Tracking now bar): ask here.
        if (!document.querySelector('.cu-task:has(.cu-actions) .pcm-chev[data-task-id="' + tid + '"]')) {
          const first = String((res.comments && res.comments[0] && res.comments[0].text) || "").replace(/\s+/g, " ").slice(0, 200);
          if (confirm("You have a comment waiting to be sent on this task:\n\n“" + first + "”\n\nOK = send it and complete the task. Cancel = don't complete yet.")) sendTaskAction(tid, "complete", false, "send");
          else render();
          return;
        }
        cuRowConfirm[tid] = { held: res.comments || [] };
        render();
        return;
      }
      if (res && res.reason === "needs-confirm") {
        // Another task is in progress - surface the in-row switch confirmation.
        cuRowConfirm[tid] = {
          activeTaskName: res.activeTaskName || "",
          activeTaskUrl: res.activeTaskUrl || "",
          activeInProgress: !!res.activeInProgress,
          tracking: !!res.tracking,
        };
        render();
        return;
      }
      {
        const reason = res && res.reason;
        const map = { "not-configured": "connect ClickUp first", "incomplete-setup": "pick a workspace first", "no-task": "task id missing" };
        const verb = action === "complete" ? "complete" : action;
        cuRowMsg[tid] = "Couldn't " + verb + ": " + ((res && res.error) || map[reason] || reason || "unknown error");
      }
      render();
      return;
    }
  } catch (e) {
    cuRowBusy.delete(tid);
    cuRowMsg[tid] = "Couldn't update task: " + (e && e.message ? e.message : e);
    render();
    return;
  }
  // Success: background updated clickupState (fires the storage listener), but
  // load() guarantees an immediate repaint with fresh status/running state.
  await load();
}

// Append the task-name anchor to a row, tucking a small client tag right after
// it so each row shows which client the task belongs to. The name ellipsizes
// (via the .nm CSS) while the pill stays pinned beside it and never overlaps the
// est/tracked. In client-grouped mode the client is already a section header, so
// callers pass opts.hideClient to suppress the redundant per-row pill.

// ---------- Priority order + badge ----------
// Default task order everywhere: Urgent -> High -> Normal -> Low -> no priority,
// then the bigger estimate first. Subtasks stay directly under their parent.
const CU_PRIO_RANK = { urgent: 0, high: 1, normal: 2, low: 3 };
function cuPrioRank(t) {
  const r = CU_PRIO_RANK[String((t && t.priority) || "").toLowerCase()];
  return r == null ? 4 : r;
}
function cuPrioCmp(a, b) {
  // A day plan applied from Insights > Plan keeps the plan's order (plan-apply.js).
  if (a && b && a._planIdx != null && b._planIdx != null) return a._planIdx - b._planIdx;
  // Pinned tasks (task-notes.js) first.
  const pa = !!(window.PcmTaskNotes && a && window.PcmTaskNotes.isPinned(a.id)), pb = !!(window.PcmTaskNotes && b && window.PcmTaskNotes.isPinned(b.id));
  if (pa !== pb) return pa ? -1 : 1;
  return cuPrioRank(a) - cuPrioRank(b) ||
    (Number(b.estimateMs != null ? b.estimateMs : b.dayEstimateMs) || 0) - (Number(a.estimateMs != null ? a.estimateMs : a.dayEstimateMs) || 0) ||
    // Same priority and same estimate: fall back to the name, read the way a
    // person would (ACT-025.S1 before ACT-025.S3), instead of ClickUp's order.
    String(a.name || "").localeCompare(String(b.name || ""), undefined, { numeric: true, sensitivity: "base" });
}
// Stable identity for a task row. Regular tasks carry `.id`; deadline/configured
// tasks carry `.taskId`. This is the key used for manual (drag) ordering.
function cuId(t) {
  return String(t && (t.id != null ? t.id : t.taskId));
}
// Comparator for the user's custom drag order: tasks appear in the exact order
// their ids sit in `orderIds`. Ids not in the list (e.g. a task added since the
// last arrange) sink to the bottom, where they fall back to the normal priority
// order so they stay sensible until the user drags them into place.
function cuManualCmp(orderIds) {
  const rank = new Map();
  const list = Array.isArray(orderIds) ? orderIds : [];
  for (let i = 0; i < list.length; i++) rank.set(String(list[i]), i);
  return (a, b) => {
    const ra = rank.has(cuId(a)) ? rank.get(cuId(a)) : Infinity;
    const rb = rank.has(cuId(b)) ? rank.get(cuId(b)) : Infinity;
    if (ra !== rb) return ra - rb;
    return cuPrioCmp(a, b);
  };
}
function sortByPriority(rows, orderIds) {
  const list = Array.isArray(rows) ? rows : [];
  const idOf = (t) => String(t && (t.id != null ? t.id : t.taskId));
  const present = new Set(list.map(idOf));
  const subs = new Map();
  const top = [];
  for (const t of list) {
    if (t && t.isSubtask && t.parentId != null && present.has(String(t.parentId))) {
      const k = String(t.parentId);
      if (!subs.has(k)) subs.set(k, []);
      subs.get(k).push(t);
    } else top.push(t);
  }
  // A custom drag order (when supplied) replaces the priority order for the
  // top level only; subtasks always trail their parent in their own order.
  const cmp = Array.isArray(orderIds) ? cuManualCmp(orderIds) : cuPrioCmp;
  top.sort(cmp);
  const out = [];
  for (const p of top) {
    out.push(p);
    const s = subs.get(idOf(p));
    // Grouped view: keep ClickUp's own order (S1, S2, S3…) rather than
    // re-sorting the breakdown by priority.
    if (s) out.push(...(cuFilter.groupSubtasks ? s : s.slice().sort(cuPrioCmp)));
  }
  return out;
}
// Small coloured letter before the task name: U red, H orange, N yellow, L grey.
// No priority -> an invisible spacer so every row's name starts at the same x.
function prioBadge(t) {
  const p = String((t && t.priority) || "").toLowerCase();
  const map = { urgent: "U", high: "H", normal: "N", low: "L" };
  const b = document.createElement("span");
  b.className = "cu-prio " + (map[p] ? "p-" + p : "p-none");
  b.textContent = map[p] || "";
  if (map[p]) b.title = "Priority: " + p.charAt(0).toUpperCase() + p.slice(1);
  else b.setAttribute("aria-hidden", "true");
  return b;
}


// ---------- "Waiting on others" chip ----------
// One compact slot per row; it only takes space when some row in the list has a
// chip (CSS :has). Amber = waiting on someone else's open subtask; red = that
// subtask is overdue. Hover lists the blockers; click opens the first in ClickUp.
function cuWaitMap() { const st = (state && state.clickup && state.clickup.state) || null; return (st && st.waiting) || {}; }
function cuWaitFor(t) {
  const id = t && (t.id != null ? t.id : t.taskId);
  return id != null ? cuWaitMap()[String(id)] || null : null;
}
function waitSlot(t) {
  const span = document.createElement("span");
  span.className = "cu-wait";
  const w = cuWaitFor(t);
  if (!w) return span;
  const b = Array.isArray(w.blockers) ? w.blockers : [];
  const fmt = (ms) => new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  if (b.length) {
    const late = b.some((x) => x.overdue);
    const people = Array.from(new Set(b.map((x) => String(x.who || "someone").split(/\s+/)[0])));
    span.classList.add("on", late ? "late" : "waiting");
    const icon = document.createElement("span");
    icon.className = "wi";
    icon.textContent = "\u23F3";
    const label = document.createElement("span");
    label.className = "wl";
    label.textContent = (late ? "Blocked: " : "Waiting: ") + people[0] + (people.length > 1 ? " +" + (people.length - 1) : "") + (late ? " late" : "");
    span.appendChild(icon);
    span.appendChild(label);
    span.title = (late ? "Blocked by someone else's overdue subtask" : "Your part is done - waiting on someone else") + ":\n" +
      b.map((x) => "\u2022 " + x.name + " \u00B7 " + x.who + (x.due ? " \u00B7 due " + fmt(x.due) : "") + (x.overdue ? " (overdue)" : "")).join("\n") +
      "\nClick to open it in ClickUp.";
    span.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); window.open(b[0].url, "_blank", "noopener"); });
    return span;
  }
  // Idea A - the task's OWN open subtasks keep it from closing: they're due after
  // this task's due date, or the task is already past due with open subtasks left.
  const sb = w.selfBlock;
  if (sb && (sb.later || sb.parentOverdue)) {
    const late = !!sb.parentOverdue;
    span.classList.add("on", late ? "late" : "waiting");
    const icon = document.createElement("span");
    icon.className = "wi";
    icon.textContent = "\u23F3";
    const label = document.createElement("span");
    label.className = "wl";
    label.textContent = late ? "Blocked: subtasks open" : (sb.latestDueMs ? "Subtasks to " + fmt(sb.latestDueMs) : "Subtasks open");
    span.appendChild(icon);
    span.appendChild(label);
    span.title = (late
      ? "This task is past its due date but still has open subtasks"
      : "This task can't close yet - it has open subtasks due after its own due date") + ":\n" +
      "\u2022 " + sb.open + " open subtask" + (sb.open > 1 ? "s" : "") +
      (sb.later ? ", " + sb.later + " due after this task" : "") +
      (sb.latestDueMs ? "\n\u2022 latest subtask due " + fmt(sb.latestDueMs) : "") +
      "\nOpen the task in ClickUp to see them.";
    const url = t && t.url;
    if (url) span.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); window.open(url, "_blank", "noopener"); });
    return span;
  }
  return span;
}
// Time cell: "tracked / est". Tracked turns red past the estimate; a running
// timer gets a dot. Called right after the tracked text is set. `spans` is the
// row's .estpairs box: when the task was also worked on another day, a small
// "31m today" pill goes in there after the pair, so a multi-day figure can't be
// mistaken for today's work. The pill is ordered last (.trk is order 1, .est
// order 3) instead of landing between the two numbers.
// Tracked on other days too: a view only counts the time tracked on its own
// dates (a "Due tomorrow" row reads 0m though 12m were tracked today), so the
// time cell also says how much there is in all, instead of a bare 0m.
function cuAllNote(spans, t) {
  if (!spans || !t || spans.querySelector(".trk-all")) return;
  const allMs = Number(t.totalSpentMs) || 0, spent = Number(t.spentMs) || 0;
  if (allMs - spent < 60000) return;
  const all = document.createElement("span");
  all.className = "trk-all";
  all.style.order = "5";
  // Several people on it: the estimate is for all of them, so their time together stands against it, and mine is the note.
  const trk = spans.querySelector(".trk"), people = Array.isArray(t.assignees) ? t.assignees.length : Number(t.assigneeCount) || 0;
  if (trk && people > 1 && (!t.totalEstimateMs || Number(t.totalEstimateMs) === Number(t.estimateMs))) { // not where the estimate shown is one day's or the task's own part
    const est = Number(t.estimateMs) || 0;
    all.classList.add("tot"); all.style.order = "1"; if (est > 0 && allMs > est + CU_OVER_GRACE_MS) all.classList.add("over");
    all.textContent = fmtDur(allMs);
    all.title = "Everyone's tracked time on this shared task: " + fmtDur(allMs) + (est ? " of " + fmtDur(est) + " for all " + people : "") + ". Yours in this view: " + fmtDur(spent) + ". Your rating never compares your part alone with the whole estimate.";
    trk.classList.add("mine"); trk.style.order = "5";
    spans.appendChild(all); return;
  }
  all.textContent = fmtDur(allMs) + " in all";
  all.title = "Tracked on this task in all, on any day: " + fmtDur(allMs) + ". This view counts only the time tracked on its own dates (" + fmtDur(spent) + ").";
  spans.appendChild(all);
}
const CU_OVER_GRACE_MS = 2 * 60000; // tracked time turns red only this far past the estimate
function markTrk(trk, t, spans) {
  const spent = Number(t && t.spentMs) || 0;
  const est = Number(t && (t.estimateMs != null ? t.estimateMs : t.dayEstimateMs)) || 0;
  // Red only when it really ran over (2 minutes of grace past the estimate).
  if (est > 0 && spent > est + CU_OVER_GRACE_MS) trk.classList.add("over");
  // A parent whose ClickUp estimate includes its subtasks counts only its own part.
  if (t && t.rollupEstimateMs) trk.title = "In ClickUp this task's estimate is " + fmtDur(t.rollupEstimateMs) + ", which includes " + fmtDur(t.subtasksEstimateMs) + " for its subtasks. Those count on their own rows, so only its own " + fmtDur(est) + " counts here (otherwise the day's estimate would count them twice).";
  const st = (state && state.clickup && state.clickup.state) || null;
  const run = st && st.running;
  const id = t && (t.id != null ? t.id : t.taskId);
  if (spans) {
    trk._todaySpans = spans; // a running task's pill counts on with its time (liveTrk)
    const todayMs = cuTrkTodayMs(st, t, spent, cuRunPrior, Date.now());
    if (todayMs >= 60000) { // under a minute it would read "0m today"
      const pill = document.createElement("span");
      pill.className = "trk-today";
      pill.style.order = "4";
      pill.textContent = fmtDur(todayMs) + " today";
      pill.title = CU_TRK_TODAY_TIP;
      spans.appendChild(pill);
    }
  }
  if (run && id != null && String(run.taskId) === String(id)) {
    trk.classList.add("running");
    liveTrk(trk, t, st, run, est);
  }
}
// The running task's tracked time is a snapshot from when its list was last built
// (the week lists are rebuilt about hourly to spare ClickUp's rate limit), so add
// the time since that snapshot and keep counting here - no extra ClickUp calls.
function liveTrk(trk, t, st, run, est) {
  let at = 0;
  for (const b of [st, st.todayFilter, st.thisWeek, st.nextWeek]) {
    if (b && ["tasks", "deadlineTasks", "trackedTasks"].some((k) => Array.isArray(b[k]) && b[k].includes(t))) { at = Number(b.at) || 0; break; }
  }
  if (!at) at = Number(st.at) || Date.now();
  const base = Number(t.spentMs) || 0;
  const from = Math.max(Number(run.startMs) || 0, at);
  const paint = () => {
    if (!trk.isConnected) return false;
    const ms = base + Math.max(0, Date.now() - from);
    trk.textContent = fmtDur(ms);
    // Its "X today" pill counts on too (it used to stay at what it was when drawn).
    const spans = trk._todaySpans;
    if (spans && spans.isConnected) {
      const v = cuTrkTodayMs(st, t, ms, cuRunPrior, Date.now());
      let pill = spans.querySelector(".trk-today");
      if (v < 60000) { if (pill) pill.remove(); }
      else { if (!pill) { pill = document.createElement("span"); pill.className = "trk-today"; pill.style.order = "4"; pill.title = CU_TRK_TODAY_TIP; spans.appendChild(pill); } pill.textContent = fmtDur(v) + " today"; }
    }
    trk.classList.toggle("over", est > 0 && ms > est + CU_OVER_GRACE_MS);
    return true;
  };
  paint();
  const iv = setInterval(() => { if (!paint()) clearInterval(iv); }, 20000);
}

// Small floating message used by the due-date editor (both pages).
function cuDueToast(text) {
  const el = document.createElement("div");
  el.textContent = text;
  el.style.cssText = "position:fixed;left:50%;bottom:16px;transform:translateX(-50%);z-index:1200;max-width:90%;padding:8px 12px;border-radius:8px;background:var(--red);color:#fff;font-size:12px;box-shadow:0 8px 20px rgba(0,0,0,.25)";
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 4000);
}
// ---------- export: remember what the list is showing right now ----------
let cuExportData = { rows: [], title: "tasks" };
// What the task list shows right now - the 🧭 Plan button plans exactly these.
let cuPlanShown = { label: "", tasks: [] };
function cuExportRows(tasks, deadlineTasks, trackedTasks, scope) {
  cuPlanShown = { label: String(scope || "tasks shown"), tasks: [].concat(tasks || [], deadlineTasks || []).filter((t) => t && t.id != null && !t.local && !t.error) };
  const all = [].concat(tasks || [], deadlineTasks || [], trackedTasks || []);
  const seen = new Set();
  const rows = [];
  for (const t of all) {
    if (!t || t.id == null || t.error) continue;
    const id = String(t.id);
    if (seen.has(id)) continue;
    seen.add(id);
    rows.push({
      id,
      name: t.name || "(untitled task)",
      isSubtask: !!t.isSubtask,
      client: t.client || "",
      priority: t.priority || "",
      // The on-screen "Waiting: Name" chip, so an export can explain the hold-up.
      waitingOn: (() => { const w = cuWaitFor(t); const b = (w && w.blockers) || []; return b.length ? { who: [...new Set(b.map((x) => x.who).filter(Boolean))].join(", "), overdue: b.some((x) => x.overdue), what: b[0] && b[0].name } : null; })(),
      dueDateMs: Number(t.dueDateMs) || null,
      estimateMs: Number(t.totalEstimateMs || t.estimateMs || t.dayEstimateMs) || 0,
      spentMs: Number(t.spentMs) || 0,
      status: t.status || "",
      done: !!t.done,
      url: t.url || "",
    });
  }
  cuExportData = { rows, title: scope || "tasks" };
}

// ---------- due date: click the chip to set / change / clear it ----------
// The calendar that opens is the extension's own (calendar.js): it shows the
// company holidays, the work-from-home days and how many tasks are already due
// on each day, so a date can be chosen for a reason instead of guessed. The
// browser's plain date box is only used if that calendar isn't loaded.
function startEditDue(chip, task) {
  if (chip._editing) return;
  const taskId = task.id || task.taskId;
  if (!taskId) return;
  chip._editing = true;
  const prevText = chip.textContent;
  const prevClass = chip.className;
  const prevTitle = chip.title;
  const ms = Number(task.dueDateMs) || 0;
  let done = false;
  let saving = false;
  const finish = (text, cls, title) => {
    if (done) return;
    done = true;
    chip.textContent = text;
    chip.className = cls;
    chip.title = title;
    chip.style.boxShadow = "";
    chip._editing = false;
    cuEstEditing = false;
    flushDeferredRender();
  };
  const cancel = () => finish(prevText, prevClass, prevTitle);
  // The time of day the task already had is kept, so only the day changes; a
  // task that had no due date gets midday.
  const atMs = (dayMs) => {
    if (!dayMs) return null;
    const d = new Date(dayMs);
    const keep = ms ? new Date(ms) : null;
    return new Date(d.getFullYear(), d.getMonth(), d.getDate(), keep ? keep.getHours() : 12, keep ? keep.getMinutes() : 0, 0, 0).getTime();
  };
  const save = async (newMs) => {
    if (done || saving) return;
    saving = true;
    if ((newMs || 0) === ms) { cancel(); return; }
    chip.style.boxShadow = "";
    try {
      const r = await send({ type: "CLICKUP_SET_DUE", taskId: String(taskId), dueMs: newMs }, 15000);
      if (!r || !r.ok) throw new Error((r && (r.error || r.reason)) || "save failed");
      task.dueDateMs = newMs;
      finish(newMs ? new Date(newMs).toLocaleDateString(undefined, { month: "numeric", day: "numeric" }) : "+ due",
        "cu-due" + (newMs ? " syncing" : " nodue"), "Saved to ClickUp - syncing…");
    } catch (e) {
      cancel();
      cuDueToast("Couldn't save the due date: " + (e && e.message ? e.message : e));
    }
  };
  if (window.PcmCalendar && typeof window.PcmCalendar.pick === "function") {
    // pick() first: it closes any calendar already open, whose cancel would
    // otherwise clear the redraw guard set for THIS chip.
    window.PcmCalendar.pick(chip, {
      value: ms,
      canClear: ms > 0,
      onPick: (dayMs) => save(atMs(dayMs)),
      onClose: cancel,
    });
    cuEstEditing = true; // a background redraw would take the chip away mid-pick
    chip.style.boxShadow = "0 0 0 2px var(--indigo, #6366f1)";
    chip.title = "Pick the new due date in the calendar. Esc = keep this one.";
    return;
  }
  const input = document.createElement("input");
  input.type = "date";
  input.className = "due-input";
  input.title = "Pick a date to save it, or type it and press Enter. Esc = cancel. Clear = no due date.";
  if (ms) {
    const d = new Date(ms);
    input.value = d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  }
  chip.textContent = "";
  chip.appendChild(input);
  input.focus();
  try { input.showPicker(); } catch (e) {}
  const saveInput = () => {
    const v = input.value;
    let day = null;
    if (v) { const [y, m, d] = v.split("-").map(Number); day = new Date(y, m - 1, d).getTime(); }
    input.disabled = true;
    save(atMs(day));
  };
  input.addEventListener("blur", saveInput);
  // A date picked in the calendar (or its Clear button) saves at once. Typing
  // also fires change after each part of the date, so a change that follows a
  // keystroke waits for Enter / leaving the box instead of saving half-typed.
  let lastKeyAt = 0;
  input.addEventListener("keydown", () => { lastKeyAt = Date.now(); });
  input.addEventListener("change", () => { if (Date.now() - lastKeyAt > 400) saveInput(); });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); saveInput(); }
    else if (e.key === "Escape") { e.preventDefault(); input.removeEventListener("blur", saveInput); cancel(); }
  });
  input.addEventListener("click", (e) => e.stopPropagation());
}
function makeDueEditable(chip, t) {
  if (!chip || !t || (t.id == null && t.taskId == null)) return chip;
  chip.style.cursor = "pointer";
  chip.title = (chip.title ? chip.title + " · " : "") + "Click to edit the due date";
  chip.addEventListener("click", (e) => { e.stopPropagation(); e.preventDefault(); startEditDue(chip, t); });
  return chip;
}

// Who a task is assigned to: initials in coloured circles, full name on hover.
// Two assignees overlap as two circles; three or more show the first plus a
// "+N" circle whose hover lists the rest. Every row gets the same fixed-width
// slot (0, 1 or many people) so the columns never shift. A person keeps the
// same colour everywhere (hue from their ClickUp id).
function cuInitials(name) {
  const s = String(name || "").split("@")[0].replace(/[._-]+/g, " ").trim();
  const w = s.split(/\s+/).filter(Boolean);
  if (!w.length) return "?";
  return (w.length > 1 ? w[0][0] + w[w.length - 1][0] : w[0].slice(0, 2)).toUpperCase();
}
function cuAvatarColor(key) {
  let h = 0;
  for (const ch of String(key || "")) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return "hsl(" + (h % 360) + ", 55%, 42%)";
}
function whoSlot(t) {
  const slot = document.createElement("span");
  slot.className = "cu-who";
  const list = (Array.isArray(t && t.assignees) ? t.assignees : []).filter((a) => a && (a.username || a.id));
  const circle = (text, title, bg, extra) => {
    const c = document.createElement("span");
    c.className = "av" + (extra ? " " + extra : "");
    c.textContent = text;
    c.title = title;
    if (bg) c.style.background = bg;
    slot.appendChild(c);
  };
  const nameOf = (a) => a.username || ("User " + a.id);
  // Created by someone else: their circle, a small arrow, then who it's on
  // ("AP › DT" = Aashraya created it, it's on Dipson).
  const cr = t && t.container && t.container.creator;
  const me = state && state.clickup && state.clickup.user && state.clickup.user.id;
  if (cr && cr.id && cr.name && String(cr.id) !== String(me || "")) {
    const on = list.length ? list.map(nameOf).join(", ") : "nobody yet";
    circle(cuInitials(cr.name), "Created by " + cr.name + " - assigned to " + on, cuAvatarColor(cr.id), "by");
    const ar = document.createElement("span");
    ar.className = "by-ar";
    ar.textContent = "›";
    ar.title = "Created by " + cr.name + " - assigned to " + on;
    slot.appendChild(ar);
    slot.classList.add("has-by");
  }
  // With the creator in front there's room for one assignee circle: two or more
  // become one circle + "+N" (all names on hover), so nothing is cut off.
  const max = slot.classList.contains("has-by") ? 1 : 2;
  const shown = list.length > max ? list.slice(0, 1) : list;
  for (const a of shown) circle(cuInitials(a.username), nameOf(a), cuAvatarColor(a.id || a.username));
  if (list.length > max) circle("+" + (list.length - 1), list.slice(1).map(nameOf).join(", "), "", "more");
  return slot;
}

// A bar under each task list: click it to show every task or go back to the
// normal height, drag it to pick any height in between. The chosen height is
// remembered per list. The normal cap on the list's height is lifted the moment
// it is opened or dragged, so it can grow past it.
// Height of a list's rows (plus its bottom padding/border), independent of how
// tall the box is stretched. 0 when it can't be measured (hidden page).
function listContentHeight(el) {
  const last = el && el.lastElementChild;
  if (!last) return 0;
  const r = el.getBoundingClientRect(), lr = last.getBoundingClientRect();
  if (!r.height && !lr.height) return 0;
  const cs = getComputedStyle(el);
  // + the last row's own bottom margin (an open task's details have one), or a
  // list stretched to "everything" still kept a few pixels of scroll.
  return Math.ceil(lr.bottom - r.top + el.scrollTop + (parseFloat(getComputedStyle(last).marginBottom) || 0) + (parseFloat(cs.paddingBottom) || 0) + (parseFloat(cs.borderBottomWidth) || 0));
}
function capListToContent(el) {
  // Only lists the user has resized: an untouched list keeps its CSS default.
  if (!el.style.height) return;
  const h = listContentHeight(el);
  if (h > 0) el.style.maxHeight = h + "px";
}
function makeListResizable(el, key) {
  if (!el || el._pcmResizable) return;
  el._pcmResizable = true;
  el.classList.add("cu-resizable");
  const store = "pcm.listH." + key;
  // "Show every task" is a MODE, not a height: the list grows with whatever is
  // in it (an opened task's details, notes, more rows after a refresh). A fixed
  // height taken at click time brought the scroll bar straight back the moment
  // anything inside got taller. A height you DRAG to is still remembered as px.
  let saved = 0, all = false;
  try { const v = localStorage.getItem(store); all = v === "all"; saved = Number(v) || 0; } catch (e) {}
  if (all) { el.dataset.all = "1"; el.style.maxHeight = "none"; }
  else if (saved > 40) { el.style.height = saved + "px"; el.style.maxHeight = "none"; }
  // Never let the list be taller than its rows: with fewer tasks than the saved
  // height it shrinks to fit, and dragging stops at the last task. Re-measured
  // whenever the rows change (the popup refills the same list on every refresh).
  // Measured at once (this runs right after the rows are in, still before the
  // page is painted, so the box never flashes at its old height and the page
  // never moves), and again on the next tick in case the rows arrive in batches.
  // A timer, not requestAnimationFrame: rAF never fires while the page is hidden.
  const recap = () => { capListToContent(el); setTimeout(() => capListToContent(el), 0); };
  recap();
  new MutationObserver(recap).observe(el, { childList: true });
  const save = () => {
    if (!el.style.height || !el.isConnected || !el.offsetHeight) return; // only after the user resized it
    try { localStorage.setItem(store, String(el.offsetHeight)); } catch (e) {}
  };
  // A full-width bar UNDER the list (the browser's own corner handle sat on top
  // of the last row's buttons and was hard to grab). Click it to show every task
  // or go back to the normal height; drag it to pick any height in between.
  // It's placed next to the list once the list is in the page.
  const grip = document.createElement("div");
  grip.className = "cu-grip";
  grip.setAttribute("role", "separator");
  grip.setAttribute("aria-orientation", "horizontal");
  grip.tabIndex = 0;
  const lab = document.createElement("span");
  lab.className = "cu-griplab";
  grip.appendChild(lab);
  let sayTimer = 0;
  const say = (text, ms) => {
    lab.textContent = text || "";
    clearTimeout(sayTimer);
    if (text && ms) sayTimer = setTimeout(() => { if (lab.textContent === text) lab.textContent = ""; }, ms);
  };
  const stretched = () => !!el.style.height || el.dataset.all === "1";
  const retitle = () => {
    const t = stretched()
      ? "Click to go back to the normal height \u00b7 or drag to set your own"
      : "Click to show every task \u00b7 or drag to set your own height";
    grip.title = t;
    grip.setAttribute("aria-label", t);
  };
  retitle();
  const collapse = () => {
    delete el.dataset.all;
    el.style.height = "";
    el.style.maxHeight = "";
    try { localStorage.removeItem(store); } catch (e2) {}
    retitle();
    say("Normal height", 1200);
  };
  // Expanding needs the height of the rows, and that can't be measured while the
  // page is hidden or before the rows are in - exactly the moments a click used
  // to do nothing at all, so the list only ever opened after enough random
  // clicking that one of them landed on a ready list. Now the bar says it's
  // loading and keeps measuring, so one click is always enough.
  let waiting = 0;
  const expand = (tries) => {
    const h = listContentHeight(el);
    if (h > 0) {
      clearTimeout(waiting); waiting = 0;
      grip.classList.remove("busy");
      // Even when everything fits right now: an opened task or a refresh with
      // more rows must not bring a scroll bar back, which is what this mode is for.
      el.dataset.all = "1";
      el.style.height = "";
      el.style.maxHeight = "none";
      try { localStorage.setItem(store, "all"); } catch (e) {}
      retitle();
      say("Showing every task", 1200);
      return;
    }
    if (tries <= 0) {
      grip.classList.remove("busy");
      say("Nothing to show yet", 1600);
      return;
    }
    grip.classList.add("busy");
    say("Loading the list\u2026", 0);
    clearTimeout(waiting);
    waiting = setTimeout(() => expand(tries - 1), 200);
  };
  const toggle = () => { if (stretched()) collapse(); else expand(10); };
  const place = () => { if (el.isConnected && grip.previousElementSibling !== el) el.after(grip); };
  setTimeout(place, 0);
  new MutationObserver(place).observe(el, { childList: true });
  grip.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    const startY = e.clientY;
    const startT = Date.now();
    const startH = el.getBoundingClientRect().height;
    const maxH = listContentHeight(el) || Infinity;
    let moved = 0;
    grip.classList.add("active");
    try { grip.setPointerCapture(e.pointerId); } catch (e2) {}
    const move = (ev) => {
      const dy = ev.clientY - startY;
      moved = Math.max(moved, Math.abs(dy));
      if (moved < 4) return; // a click wobbles a pixel or two: that's not a drag
      delete el.dataset.all; // dragging sets your own height instead of "every task"
      el.style.maxHeight = "none"; // lift the normal cap only once it IS a drag
      el.style.height = Math.round(Math.max(60, Math.min(maxH, startH + dy))) + "px";
    };
    const up = () => {
      grip.removeEventListener("pointermove", move);
      grip.classList.remove("active");
      // A press that didn't go anywhere is a CLICK, and a click opens or closes
      // the list in one go - the whole point of the bar for anyone who doesn't
      // realise it can be dragged.
      if (moved < 4 && Date.now() - startT < 400) { toggle(); return; }
      // Dragged all the way down: that IS "show every task" - no fixed height, so
      // opening a task or a refresh with more rows never brings a scroll bar back.
      if (maxH !== Infinity && el.getBoundingClientRect().height >= maxH - 2) { el.style.height = ""; expand(10); return; }
      capListToContent(el);
      save();
      retitle();
    };
    grip.addEventListener("pointermove", move);
    grip.addEventListener("pointerup", up, { once: true });
    grip.addEventListener("pointercancel", up, { once: true });
  });
  grip.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" && e.key !== " " && e.key !== "Spacebar") return;
    e.preventDefault();
    toggle();
  });
}

// "✎ not applied · Apply" next to a task's name: an estimate typed or a guess
// picked here that ClickUp doesn't have yet. One click sets it for this task only.
function cuNotAppliedChip(wrap, t) {
  const id = cuId(t);
  if (!id || (!cuEstStaged[id] && !cuEstApplying.has(id))) return;
  const sc = document.createElement("button");
  sc.type = "button"; sc.className = "wk-stchip" + (cuEstApplying.has(id) ? " saving" : "");
  sc.addEventListener("mousedown", (e) => e.stopPropagation());
  if (cuEstApplying.has(id)) { sc.disabled = true; sc.textContent = "Saving\u2026"; sc.title = "Setting it in ClickUp\u2026"; }
  else {
    sc.textContent = "\u270E not applied \u00b7 Apply";
    sc.title = "Estimate changed here (" + (Number(cuEstStaged[id].ms) > 0 ? fmtDur(cuEstStaged[id].ms) : "none") + "), not in ClickUp yet. Click to set it for this task only.";
    sc.onclick = (e) => { e.preventDefault(); e.stopPropagation(); sc.disabled = true; sc.textContent = "Saving\u2026"; sc.classList.add("saving"); cuApplyEsts([id]); };
  }
  wrap.appendChild(sc);
}
function appendNameCell(row, nm, t, opts) {
  // A click on the row presses this button: the task's details (task-panel.js).
  if (nm && nm.target === "_blank") nm.title = (nm.title || nm.textContent) + "\nClick: its details here. Middle-click: open it in ClickUp.";
  if (window.PcmTaskPanel) row.appendChild(PcmTaskPanel.chevron(t));
  row.appendChild(prioBadge(t));
  // Every task row passes through here, so it's also where the row learns its
  // task object - the delegated estimate editor (document click handler below
  // startEditEstimate) reads it back.
  row._cuTask = t;
  row.classList.toggle("cu-done", !!(t && t.done)); // finished: green tint + edge, name greyed
  const ho = t && t.handover; // another team's client (handover): tinted in that team's colour
  row.classList.toggle("cu-ho", !!ho);
  if (ho) row.style.setProperty("--ho", "#f97316"); else row.style.removeProperty("--ho"); // previous client: orange
  const own = !ho && t && t.teamOwn; // my own team's client: green
  row.classList.toggle("cu-own", !!own);
  const client = !(opts && opts.hideClient) && t && t.client ? String(t.client) : "";
  const due = dueChip(t);
  const wrap = document.createElement("span");
  wrap.className = "nmwrap";
  // Family, quietly: a subtask shows its parent's name before its own (not when
  // it's already drawn under its parent), a parent how many of its subtasks are here.
  if (t && t.parentName && !t.isSubtask) {
    const pa = document.createElement("span");
    pa.className = "cu-parent";
    pa.textContent = (t.parentName.length > 30 ? t.parentName.slice(0, 29) + "\u2026" : t.parentName) + " \u203A";
    pa.title = "Subtask of: " + t.parentName + " (open the task for its parent and siblings)";
    wrap.appendChild(pa);
    nm.title = (nm.title || t.name || "") + "\nSubtask of: " + t.parentName; // the prefix hides in narrow lists
  }
  wrap.appendChild(nm);
  try { cuNotAppliedChip(wrap, t); } catch (e) {} // never let it break a row (e.g. drawn before the page finished loading)
  if (t && t.childCount) {
    const k = document.createElement("span");
    k.className = "cu-kids";
    k.textContent = "\u25BE " + t.childCount;
    k.title = "Parent task - " + t.childCount + " of its subtasks " + (t.childCount === 1 ? "is" : "are") + " in your lists (open the task to see all of them)";
    wrap.appendChild(k);
  }
  wrap.appendChild(whoSlot(t));
  if (client) {
    const pill = document.createElement("span");
    pill.className = "cu-client";
    pill.textContent = client;
    pill.title = "Client: " + client;
    if (ho) { pill.classList.add("cu-ho-pill"); pill.textContent = "↪ " + client; pill.title = "Previous client: now " + ho.team + "'s" + (ho.to.length ? " (" + ho.to.join(", ") + " on it)" : "") + ". You can leave it to them. Client: " + client; }
    else if (own) { pill.classList.add("cu-own-pill"); pill.title = "Your team's client (" + own.team + "). Client: " + client; }
    wrap.appendChild(pill);
  }
  if (due) wrap.appendChild(due);
  wrap.appendChild(waitSlot(t));
  row.appendChild(wrap);
}

// Small due-date chip: "Today" / "Tmrw" / "Sep 20", red when past due (and not
// done). Returns null when the task has no due date.
function dueChip(t) {
  const ms = Number(t && t.dueDateMs) || 0;
  if (!ms) {
    const add = document.createElement("span");
    add.className = "cu-due nodue";
    add.textContent = "+ due";
    add.title = "No due date";
    return makeDueEditable(add, t);
  }
  const day = new Date(ms).setHours(0, 0, 0, 0);
  const today = new Date().setHours(0, 0, 0, 0);
  const diff = Math.round((day - today) / 86400000);
  const overdue = diff < 0 && !(t && t.done);
  const chip = document.createElement("span");
  chip.className = "cu-due" + (diff === 0 ? " today" : "") + (overdue ? " overdue" : "");
  chip.textContent = diff === 0 ? "Today" : diff === 1 ? "Tmrw" : diff === -1 ? "Yday"
    : new Date(ms).toLocaleDateString(undefined, { month: "numeric", day: "numeric" }); // compact in the narrow popup
  chip.title = "Due " + new Date(ms).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric", year: "numeric" }) +
    (overdue ? " - overdue" : "");
  return makeDueEditable(chip, t);
}

// Shared task-row rendering (upper today card + Filter card use this so the two
// listings are identical). Mirrors the row format of the Filter card. `opts
// .controls` (default true) gates the per-task Start/Stop/Complete buttons - the
// caller turns them OFF for department / other-member scopes (read-only reports).
// ---------- Estimates kept until Apply, and guesses (popup / side panel) ----------
// The same as the dashboard's (options.js): a task with no estimate gets a
// dashed "~45m?" from your own finished tasks (similar names, else your usual
// for that client, else your usual time; a subtask of an estimated parent its
// share of it; a parent whose subtasks are listed none). Clicking keeps it, and
// an edited estimate is kept too ("30m ✎") - both go to ClickUp only with
// Apply. Kept in storage cuStagedEsts, shared with the dashboard.
let cuEstStaged = {};
let cuEstStagedSig = "";
let cuGuessRows = [];
let cuGuessMemo = null;
let cuEstSaving = null;
const cuEstLoad = (v) => {
  const o = v && v.items && typeof v.items === "object" ? v.items : {};
  const sig = JSON.stringify(o);
  if (sig === cuEstStagedSig) return false;
  cuEstStagedSig = sig; cuEstStaged = { ...o };
  return true;
};
const cuEstSave = () => { cuEstStagedSig = JSON.stringify(cuEstStaged); chrome.storage.local.set({ cuStagedEsts: { at: Date.now(), items: cuEstStaged } }).catch(() => {}); };
const cuGuessFrom = (g) => { cuGuessRows = [].concat(Array.isArray(g.cuDoneHistory) ? g.cuDoneHistory : [], g.perfHistory && Array.isArray(g.perfHistory.done) ? g.perfHistory.done : []); cuGuessMemo = null; };
chrome.storage.local.get(["cuStagedEsts", "cuDoneHistory", "perfHistory"]).then((g) => { cuGuessFrom(g || {}); cuEstLoad(g && g.cuStagedEsts); cuGuessRepaint(); }).catch(() => {});
chrome.storage.onChanged.addListener((ch, area) => {
  if (area !== "local") return;
  if (ch.cuDoneHistory || ch.perfHistory) chrome.storage.local.get(["cuDoneHistory", "perfHistory"]).then((g) => cuGuessFrom(g || {})).catch(() => {});
  if (ch.cuStagedEsts && cuEstLoad(ch.cuStagedEsts.newValue)) cuGuessRepaint();
});
const CU_GUESS_STOP = new Set("the and for with from into onto this that these those are was were page pages task tasks".split(" "));
function cuGuessWords(name) {
  return [...new Set(String(name || "")
    .replace(/^\s*[A-Za-z]{1,8}[- ]?\d+(?:\.[A-Za-z0-9]+)?\s*[|:]\s*/, "")
    .replace(/\[[^\]]*\]/g, " ")
    .toLowerCase().replace(/[^a-z0-9]+/g, " ").split(" ")
    .filter((w) => w.length > 2 && !CU_GUESS_STOP.has(w))
    .map((w) => (w.length > 4 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w)))];
}
// How big a job is, from its name: "quick" (turn off, unset, remove, request
// indexing, rename, add a tag...), "big" (audit, report, migrate, rewrite, write,
// build, merge, or 10+ pages / posts at once) or "mid". A quick change is guessed
// around 30m - never from a client's average, which mixes in reports and audits.
const CU_KIND_BIG = /\b(?:audit|reports?|reporting|migrat\w*|re-?write|rewrit\w*|writ(?:e|ing)|research|build|creat\w*|design|develop\w*|strateg\w*|analy[sz]\w*|outline|consolidat\w*|merg\w*|overhaul|redesign|implement\w*|blog|article|landing|hub|template)\b|\b(?:across|all)\b.*\b(?:\d{2,}|dozens?)\b|~\s?\d{2,}/i;
const CU_KIND_QUICK_ANY = /\b(?:request(?:ing)? (?:indexing|re-?crawl)|re-?crawl|turn(?:ed)? (?:off|on)|key event|alt text|typo|meta (?:title|description)|noindex|canonical tag)\b/i;
const CU_KIND_QUICK_START = /^(?:unset|un-?nest|turn|toggle|disable|enable|mark|rename|label|tag|exclude|hide|unhide|delete|remove|swap|replace|set|change|update|add|correct|check|verify|confirm|re-?run|request|submit|re-?submit|link|unlink|flag|pin|archive|move|clear|purge|ping|fix the|fix a)\b/i;
const CU_KIND_FEW = /\b(?:[3-9]|three|four|five|six|seven|eight|nine)\s+(?:\w+\s+){0,2}(?:pages?|posts?|urls?|templates?|collections?|products?|sites?|articles?|sections?)\b/i;
function cuTaskKind(name) {
  const n = String(name || "").replace(/^\s*[A-Za-z]{1,8}[- ]?\d+(?:\.[A-Za-z0-9]+)?\s*[|:]\s*/, "").replace(/^\s*week \d+\s*[·:-]\s*\w+\s*-\s*/i, "").trim();
  if (CU_KIND_BIG.test(n)) return "big";
  if (CU_KIND_QUICK_ANY.test(n)) return "quick";
  if (CU_KIND_FEW.test(n)) return "mid";
  if (CU_KIND_QUICK_START.test(n)) return "quick";
  return "mid";
}
function cuGuessHist() {
  const rows = cuGuessRows;
  const key = rows.length + ":" + (rows[0] && (rows[0].id || rows[0].name));
  if (cuGuessMemo && cuGuessMemo.key === key) return cuGuessMemo.hist;
  const seen = new Set(), hist = [];
  for (const r of rows) {
    const id = String((r && (r.id || r.taskId)) || (r && r.name) || "");
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const ms = Number(r.spentMs) > 0 ? Number(r.spentMs) : Number(r.estimateMs || r.totalEstimateMs) || 0;
    if (!(ms >= 120000 && ms <= 12 * 3600000)) continue;
    hist.push({ words: cuGuessWords(r.name), ck: String(r.client || "").toLowerCase().replace(/[^a-z0-9]+/g, ""), ms, kind: cuTaskKind(r.name) });
  }
  cuGuessMemo = { key, hist };
  return hist;
}
const cuMedian = (a) => { const s = a.slice().sort((x, y) => x - y), m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const cuRound5 = (ms) => Math.max(5, Math.round(ms / 300000) * 5) * 60000;
function cuGuessCtx(rows) {
  const kids = new Map(), byId = new Map();
  for (const t of rows || []) {
    if (!t) continue;
    byId.set(cuId(t), t);
    if (t.parentId != null && t.parentId !== "") { const k = String(t.parentId); if (!kids.has(k)) kids.set(k, []); kids.get(k).push(t); }
  }
  return { kids, byId };
}
function cuGuessEst(t, ctx) {
  if (!t || Number(t.estimateMs) > 0 || t.local || t.type === "cfg" || t.isExtra || EXTRA_TASK_NAME_RE.test(String(t.name || ""))) return null;
  const id = cuId(t);
  if ((ctx && ctx.kids.has(id)) || Number(t.childCount) > 0) return { none: true, why: "Its subtasks carry the time (ClickUp closes it with them) - estimate those instead." };
  if (t.parentId != null && t.parentId !== "" && ctx) {
    const p = ctx.byId.get(String(t.parentId)), pe = p ? Number(p.estimateMs) || 0 : 0;
    if (pe > 0) {
      const sib = ctx.kids.get(String(t.parentId)) || [t];
      const left = pe - sib.reduce((a, s) => a + (Number(s.estimateMs) || 0), 0);
      const open = sib.filter((s) => !(Number(s.estimateMs) > 0)).length || 1;
      if (left >= 300000) return { ms: cuRound5(left / open), covered: true, why: "its share of the parent task's " + fmtDur(pe) + " estimate (already in that total)" };
    }
  }
  // From your finished tasks, kept to the size of the job (see cuTaskKind): a
  // quick change stays near 30m (45m at most, and only when very close matches
  // you finished took that long), a regular task under 1h 30m.
  const kind = cuTaskKind(t.name);
  const kindTxt = kind === "quick" ? "a quick change" : kind === "big" ? "a bigger piece of work" : "a regular task";
  const lo = kind === "quick" ? 600000 : 900000, cap = kind === "quick" ? 1800000 : kind === "mid" ? 5400000 : 4 * 3600000;
  const fit = (ms) => cuRound5(Math.min(cap, Math.max(lo, ms)));
  const hist = cuGuessHist();
  const w = cuGuessWords(t.name);
  if (hist.length && w.length) {
    const sc = hist.map((h) => { const inter = h.words.filter((x) => w.includes(x)).length; return { h, s: (w.length + h.words.length) ? (2 * inter) / (w.length + h.words.length) : 0 }; }) // shared words against both names' length
      .filter((x) => x.s >= 0.55).sort((a, b) => b.s - a.s).slice(0, 7);
    if (sc.length) {
      const raw = cuMedian(sc.map((x) => x.h.ms));
      const strong = sc.filter((x) => x.s >= 0.7).length >= 2;
      const ms = kind === "quick" && strong ? cuRound5(Math.min(2700000, Math.max(lo, raw))) : fit(raw);
      return { ms, why: "usually " + fmtDur(ms) + " - from " + sc.length + " similar task" + (sc.length === 1 ? "" : "s") + " you finished" + (ms < cuRound5(raw) ? " (" + kindTxt + ", so kept to " + fmtDur(ms) + ")" : "") };
    }
  }
  const same = hist.filter((h) => h.kind === kind);
  const ck = String(t.client || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
  if (ck) { const c = same.filter((h) => h.ck === ck); if (c.length >= 3) { const ms = fit(cuMedian(c.map((h) => h.ms))); return { ms, why: "your usual for " + kindTxt + " for " + t.client + " (" + c.length + " finished)" }; } }
  if (same.length >= (kind === "big" ? 2 : 5)) { const ms = fit(cuMedian(same.map((h) => h.ms))); return { ms, why: "your usual for " + kindTxt + " (" + same.length + " finished)" }; }
  if (kind === "quick") return { ms: 1800000, why: "a quick change - about 30m" };
  if (kind === "mid") return { ms: 2700000, why: "a regular task - about 45m" };
  if (hist.length >= 5) { const ms = fit(cuMedian(hist.map((h) => h.ms))); return { ms, why: "your usual task time (" + hist.length + " finished)" }; }
  return null;
}
// What a row adds "with guesses" (its kept or guessed time; not a parent's share).
function cuGuessMs(t, ctx) {
  if (!t) return 0;
  // A colour left out of planning (e.g. Can't do yet): its guess isn't added.
  if (typeof window !== "undefined" && (window.PcmTaskNotes && window.PcmTaskNotes.isSkipped && window.PcmTaskNotes.isSkipped(cuId(t)))) return 0;
  const st = cuEstStaged[cuId(t)];
  if (Number(t.estimateMs) > 0) return st && !st.share ? (Number(st.ms) || 0) - Number(t.estimateMs) : 0;
  if (st) { const g = cuGuessEst(t, ctx); return g && g.covered ? 0 : Number(st.ms) || 0; }
  const g = cuGuessEst(t, ctx);
  return g && g.ms && !g.covered ? g.ms : 0;
}
function cuEstGuess(estSpan, t, ctx, keptOnly) {
  if (!estSpan || !t) return;
  const id = cuId(t), st = cuEstStaged[id];
  if (!st && (Number(t.estimateMs) > 0 || keptOnly)) return;
  if (!st && cuEstPending.has(id)) return; // just set in ClickUp, syncing: no guess beside it
  const chip = document.createElement("span");
  if (st) {
    chip.className = "est-staged" + (cuEstApplying.has(id) ? " saving" : "");
    const val = Number(st.ms) > 0 ? fmtDur(st.ms) : "no est";
    estSpan.style.display = "none";
    if (cuEstApplying.has(id)) {
      chip.textContent = val + " \u00b7 Saving\u2026";
      chip.title = "Setting this estimate in ClickUp\u2026";
      chip.onclick = (e) => { e.preventDefault(); e.stopPropagation(); };
    } else {
      chip.textContent = val + " \u270E";
      chip.title = "Estimate kept here, not in ClickUp yet" + (Number(st.was) > 0 ? " (it's " + fmtDur(st.was) + " in ClickUp)" : "") + " - press \u270E not applied \u00b7 Apply next to the task's name to set it. Click here to drop it.";
      chip.onclick = (e) => { e.preventDefault(); e.stopPropagation(); delete cuEstStaged[id]; cuEstSave(); cuGuessRepaint(); };
    }
  } else {
    const g = cuGuessEst(t, ctx);
    if (!g || g.none) { if (g && g.none) estSpan.title = g.why; return; }
    chip.className = "est-guess" + ((window.PcmTaskNotes && window.PcmTaskNotes.isSkipped && window.PcmTaskNotes.isSkipped(cuId(t))) ? " skip" : "");
    chip.textContent = "~" + fmtDur(g.ms) + "?";
    chip.title = (chip.classList.contains("skip") ? "Not counted in your plans (its colour is left out of planning). " : "") + "Guess: " + g.why + ". Click to use it - kept here until you press Apply.";
    chip.onclick = (e) => { e.preventDefault(); e.stopPropagation(); cuEstStaged[id] = { ms: g.ms, name: t.name || "" }; cuEstSave(); cuGuessRepaint(); };
  }
  chip.addEventListener("mousedown", (e) => e.stopPropagation());
  estSpan.before(chip);
}
function cuGuessRepaint() { try { if (!cuEstEditing) renderClickup(); } catch (e) {} }
const cuEstApplying = new Set(); // ids being set in ClickUp right now (their chip says Saving…)
let cuEstRun = null; // the ids the running Apply works through (a later Apply adds to it)
async function cuApplyEsts(ids) {
  ids = (ids || []).map(String).filter((id) => cuEstStaged[id]);
  if (!ids.length) return;
  if (cuEstRun) { // one is running: these join it, one at a time like the rest
    for (const id of ids) if (!cuEstRun.includes(id)) { cuEstRun.push(id); cuEstApplying.add(id); cuEstSaving.total++; }
    cuGuessRepaint();
    return;
  }
  cuEstRun = ids.slice();
  cuEstSaving = { done: 0, total: ids.length, failed: [] };
  cuGuessRepaint();
  for (let i = 0; i < cuEstRun.length; i++) {
    const id = cuEstRun[i];
    const st = cuEstStaged[id];
    if (!st) { cuEstApplying.delete(id); cuEstSaving.done++; continue; } // dropped meanwhile
    cuEstApplying.add(id);
    cuGuessRepaint();
    const r = await send({ type: "SET_CLICKUP_ESTIMATE", taskId: id, estimateMs: Number(st.ms) || 0 }, 20000).catch(() => null);
    cuEstApplying.delete(id);
    if (r && r.ok) {
      delete cuEstStaged[id];
      // Until ClickUp's data has it, the row shows the new value as syncing (never "no est" again for a moment).
      try { markEstPending(id, Number(st.ms) || 0, !!st.share); } catch (e) {}
    } else cuEstSaving.failed.push(st.name || id);
    cuEstSaving.done++;
    cuEstSave();
    cuGuessRepaint();
    try { applyEstPending(); } catch (e) {} // the redrawn row shows the new value as syncing straight away
  }
  cuEstRun = null;
  const f = cuEstSaving.failed;
  cuEstSaving = { note: f.length ? "Couldn't set the estimate of " + f.join(", ") + " - still kept here." : "Estimates set in ClickUp \u2713", err: !!f.length, at: Date.now() };
  cuGuessRepaint();
  setTimeout(() => { if (cuEstSaving && cuEstSaving.note) { cuEstSaving = null; cuGuessRepaint(); } }, 6000);
  send({ type: "CLICKUP_REFRESH", force: true }).catch(() => {});
}
// The bar above the task list: what's kept, Apply / Discard (or how saving goes).
function cuEstBar(listEl) {
  if (!listEl) return;
  const kept = Object.keys(cuEstStaged);
  if (!kept.length && !cuEstSaving) return;
  const bar = document.createElement("div");
  bar.className = "pop-estbar" + (cuEstSaving && cuEstSaving.err ? " err" : cuEstSaving && cuEstSaving.note ? " ok" : "");
  if (cuEstSaving && cuEstSaving.total) { bar.textContent = "Saving estimates in ClickUp\u2026 " + cuEstSaving.done + " of " + cuEstSaving.total; listEl.appendChild(bar); return; }
  if (cuEstSaving && cuEstSaving.note && !kept.length) { bar.textContent = cuEstSaving.note; listEl.appendChild(bar); return; }
  const tx = document.createElement("span");
  tx.textContent = "\u270E " + kept.length + " estimate" + (kept.length === 1 ? "" : "s") + " not in ClickUp yet";
  const ap = document.createElement("button"); ap.type = "button"; ap.className = "pop-apply"; ap.textContent = "Apply";
  ap.title = "Set " + (kept.length === 1 ? "it" : "them") + " in ClickUp now";
  ap.onclick = () => { ap.disabled = true; cuApplyEsts(kept); };
  const dc = document.createElement("button"); dc.type = "button"; dc.className = "pop-discard"; dc.textContent = "Discard";
  dc.title = "Forget " + (kept.length === 1 ? "it" : "them") + " (nothing changes in ClickUp)";
  dc.onclick = () => { cuEstStaged = {}; cuEstSave(); cuGuessRepaint(); };
  bar.append(tx, ap, dc);
  listEl.appendChild(bar);
}
// Split by week: when the list covers several weeks (a month, a range) its tasks
// are grouped under "Week of …" headings (a month heading above them when it
// spans months), in date order by the date the filter goes by. A task keeps its
// subtasks with it; tasks with no date come last. Same switch and setting as the
// dashboard (storage cuSplitWeeks), on unless switched off in the filter menu.
let cuSplitWeeks = true;
chrome.storage.local.get("cuSplitWeeks").then((g) => { if (g && g.cuSplitWeeks === false) { cuSplitWeeks = false; if ($("cuSplitWeeks")) $("cuSplitWeeks").checked = false; try { renderClickup(); } catch (e) {} } }).catch(() => {});
function cuWeekOf(ms) {
  const modes = { "sun-sat": [0, 7], "mon-sun": [1, 7], "mon-fri": [1, 5], "sun-thu": [0, 5] };
  const conf = modes[(state && state.clickup && state.clickup.weekMode) || "sun-sat"] || modes["sun-sat"];
  const d = new Date(Number(ms)); d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() - conf[0] + 7) % 7));
  const end = new Date(d); end.setDate(d.getDate() + conf[1] - 1);
  return { start: d.getTime(), end: end.getTime() };
}
function cuSplitByWeek(sorted) {
  if (!cuSplitWeeks || !Array.isArray(sorted) || sorted.length < 2) return sorted;
  const basis = cuBasis(cuFilter);
  const dateOf = (t) => Number(basis === "start" ? (t.startDateMs || t.dueDateMs) : t.dueDateMs) || 0;
  const blocks = [];
  for (const t of sorted) { if (t.isSubtask && blocks.length && sorted.some((p) => !p.isSubtask && String(p.id) === String(t.parentId))) blocks[blocks.length - 1].push(t); else blocks.push([t]); }
  const weeks = new Map();
  for (const b of blocks) { const ms = dateOf(b[0]); const k = ms ? cuWeekOf(ms).start : 0; if (!weeks.has(k)) weeks.set(k, []); weeks.get(k).push(b); }
  if (weeks.size < 2) return sorted;
  const thisWeek = cuWeekOf(Date.now()).start;
  const md = (ms, withMonth) => new Date(ms).toLocaleDateString(undefined, withMonth ? { month: "short", day: "numeric" } : { day: "numeric" });
  // "~Xh with guesses": the guessed or kept estimates of its tasks with none.
  const gctx = typeof cuGuessCtx === "function" ? cuGuessCtx(sorted) : null;
  const withGuess = (rows, est) => { if (!gctx) return ""; const g = rows.reduce((a, t) => a + cuGuessMs(t, gctx), 0); return g !== 0 ? " \u00b7 ~" + fmtDur(Math.max(0, est + g)) + " with guesses" : ""; };
  const sums = (rows) => { const est = rows.reduce((a, t) => a + cuEstOf(t), 0); return " \u00b7 " + rows.length + " task" + (rows.length === 1 ? "" : "s") + " \u00b7 est " + fmtDur(est) + withGuess(rows, est) + (rows.some((t) => Number(t.spentMs) > 0) ? " \u00b7 tracked " + fmtDur(rows.reduce((a, t) => a + (Number(t.spentMs) || 0), 0)) : ""); };
  // A week belongs to the month most of its days are in (its Thursday's month).
  const monthOf = (k) => { const d = new Date(k); d.setDate(d.getDate() + 3); return d.getFullYear() * 12 + d.getMonth(); };
  const keys = [...weeks.keys()].sort((a, b) => (a || Infinity) - (b || Infinity));
  const months = new Set(keys.filter(Boolean).map(monthOf));
  const out = [];
  let curMonth = null;
  for (const k of keys) {
    const bl = weeks.get(k), rows = bl.flat();
    if (months.size > 1 && k && monthOf(k) !== curMonth) {
      curMonth = monthOf(k);
      const mh = document.createElement("div");
      mh.className = "cu-mgroup";
      const mb = document.createElement("b");
      mb.textContent = new Date(Math.floor(curMonth / 12), curMonth % 12, 1).toLocaleDateString(undefined, { month: "long", year: "numeric" });
      const ms = document.createElement("span");
      ms.textContent = sums(keys.filter((x) => x && monthOf(x) === curMonth).flatMap((x) => weeks.get(x).flat()));
      mh.append(mb, ms);
      mh.dataset.gk = "m:" + curMonth; // click to fold (week-fold.js)
      mh.title = mb.textContent + ms.textContent + " - click to fold or unfold";
      out.push({ _wkHead: mh });
    }
    const h = document.createElement("div");
    h.className = "cu-wkgroup" + (k === thisWeek ? " now" : "");
    const t1 = document.createElement("b");
    if (k) { const w = cuWeekOf(k); const sameMonth = new Date(w.start).getMonth() === new Date(w.end).getMonth(); t1.textContent = "Week of " + md(w.start, true) + " - " + md(w.end, !sameMonth) + (k === thisWeek ? " \u00b7 this week" : ""); }
    else t1.textContent = basis === "start" ? "No start or due date" : "No due date";
    const t2 = document.createElement("span");
    t2.textContent = sums(rows);
    h.append(t1, t2);
    h.title = t1.textContent + t2.textContent + " - click to fold or unfold";
    h.dataset.gk = "w:" + k;
    out.push({ _wkHead: h });
    for (const b of bl) out.push(...b);
  }
  const end = document.createElement("div"); end.className = "cu-gend"; // a folded last week stops here
  out.push({ _wkHead: end });
  return out;
}
function appendFilterTaskRows(container, tasks, deadlineTasks, trackedTasks = [], opts = {}) {
  const withControls = opts.controls !== false;
  const guessCtx = cuGuessCtx(tasks); // whose subtask is whose, for the estimate guesses
  // Custom (drag) order layers on top of the active date scope: each section
  // keeps its own remembered order per scope. When manual mode is off (or no
  // scope is known) the order arrays are null and sortByPriority falls back to
  // the priority order. Rows are only made draggable in the flat, single-client
  // views (opts.draggable) — never in the client-grouped popup report.
  const scope = opts.scope || null;
  const useOrder = !!(cuFilter.manualOrder && scope);
  const canDrag = useOrder && opts.draggable === true;
  const mainOrder = useOrder ? cuOrderFor(scope, "main") : null;
  const deadlineOrder = useOrder ? cuOrderFor(scope, "deadline") : null;
  const trackedOrder = useOrder ? cuOrderFor(scope, "tracked") : null;
  const ordered = opts.splitWeeks ? cuSplitByWeek(sortByPriority(tasks, mainOrder)) : sortByPriority(tasks, mainOrder);
  // A parent with its subtasks right under it: tinted, bold, "N subtasks"; its
  // subtasks hang off a line from it (└ on the last one).
  const subCount = new Map();
  ordered.forEach((t, i) => {
    if (t.isSubtask || !ordered[i + 1] || !ordered[i + 1].isSubtask) return;
    let n = 0;
    for (let j = i + 1; j < ordered.length && ordered[j].isSubtask && String(ordered[j].parentId) === String(t.id); j++) n++;
    if (n) subCount.set(t, n);
  });
  ordered.forEach((t, i) => {
    if (t && t._wkHead) { container.appendChild(t._wkHead); return; }
    const row = document.createElement("div");
    const nSubs = subCount.get(t) || 0;
    const lastSub = t.isSubtask && !(ordered[i + 1] && ordered[i + 1].isSubtask && String(ordered[i + 1].parentId) === String(t.parentId));
    row.className = "cu-task" + (t.isSubtask ? " cu-sub" + (lastSub ? " cu-sub-last" : "") : "") + (nSubs ? " cu-parent" : "");
    const nm = document.createElement("a");
    makeTaskLink(nm, t.url, t.name);
    // Subtasks of a due-today parent render indented under it with a ↳ marker.
    nm.textContent = (t.isSubtask ? "↳ " : "") + truncName(t.name || "(untitled task)");
    appendDoneTick(nm, t);
    let subChip = null;
    if (nSubs) { subChip = document.createElement("span"); subChip.className = "cu-subcount"; subChip.textContent = nSubs + " sub" + (nSubs === 1 ? "" : "s"); subChip.title = nSubs + " subtask" + (nSubs === 1 ? "" : "s") + " listed right under it"; }
    const spans = document.createElement("span");
    spans.className = "estpairs";
    const estSpan = document.createElement("span");
    estSpan.className = "est" + (t.estimateMs ? "" : " zero");
    estSpan.textContent = t.estimateMs ? fmtDur(t.estimateMs) : "no est";
    estSpan.title = "Click to edit estimate";
    estSpan.style.cursor = "pointer";
    estSpan.addEventListener("click", (e) => { e.stopPropagation(); startEditEstimate(estSpan, t); });
    spans.appendChild(estSpan);
    cuEstGuess(estSpan, t, guessCtx, !withControls);
    if (Number(t.spentMs) > 0) {
      const trk = document.createElement("span");
      trk.className = "trk";
      trk.textContent = fmtDur(t.spentMs); markTrk(trk, t, spans);
      spans.appendChild(trk);
    }
    appendNameCell(row, nm, t, opts);
    if (subChip) nm.after(subChip);
    row.appendChild(spans);
    cuAllNote(spans, row._cuTask);
    if (withControls) appendTaskControls(row, t);
    cuDecorateRow(row, t, "main", canDrag, opts.group);
    container.appendChild(row);
  });
  for (const dt of sortByPriority(deadlineTasks, deadlineOrder)) {
    if (dt.error) continue;
    const row = document.createElement("div");
    row.className = "cu-task";
    const nm = document.createElement("a");
    makeTaskLink(nm, dt.url, dt.name);
    nm.textContent = truncName(dt.name || "(configured task)");
    appendDoneTick(nm, dt);
    const spans = document.createElement("span");
    spans.className = "estpairs";
    const estSpan = document.createElement("span");
    estSpan.className = "est" + (dt.dayEstimateMs ? "" : " zero");
    estSpan.textContent = dt.accumulated ? "est " + fmtDur(dt.dayEstimateMs) : fmtDur(dt.dayEstimateMs) + "/day";
    estSpan.title = "Click to edit estimate";
    estSpan.style.cursor = "pointer";
    estSpan.addEventListener("click", (e) => { e.stopPropagation(); startEditEstimate(estSpan, dt); });
    spans.appendChild(estSpan);
    if (Number(dt.spentMs) > 0) {
      const trk = document.createElement("span");
      trk.className = "trk";
      trk.textContent = fmtDur(dt.spentMs); markTrk(trk, dt, spans);
      spans.appendChild(trk);
    }
    appendNameCell(row, nm, dt, opts);
    row.appendChild(spans);
    cuAllNote(spans, row._cuTask);
    if (withControls) appendTaskControls(row, dt);
    cuDecorateRow(row, dt, "deadline", canDrag, opts.group);
    container.appendChild(row);
  }
  // Tasks tracked in this range but not surfaced by the due/config queries. In
  // the Today scope these are tasks worked today but NOT due today ("Tracked ·
  // not due today"); in other scopes they're date-less tasks ("Tracked · no
  // dates"). The caller passes the right label via opts.trackedLabel.
  if (Array.isArray(trackedTasks) && trackedTasks.length) {
    const sec = document.createElement("div");
    sec.className = "cu-dhead" + (opts.group ? " cu-foldable" : ""); // under a client heading: folds with it
    sec.textContent = opts.trackedLabel || cuOtherTrackedLabel("range");
    sec.title = CU_OTHER_TRACKED_TIP;
    container.appendChild(sec);
    for (const t of sortByPriority(trackedTasks, trackedOrder)) {
      const row = document.createElement("div");
      row.className = "cu-task";
      const nm = document.createElement("a");
      makeTaskLink(nm, t.url, t.name);
      nm.textContent = truncName(t.name || "(untitled task)");
      appendDoneTick(nm, t);
      const spans = document.createElement("span");
      spans.className = "estpairs";
      const estSpan = document.createElement("span");
      estSpan.className = "est" + (t.estimateMs ? "" : " zero");
      // the task's own estimate (shown only - not part of the period's total)
      estSpan.textContent = t.estimateMs ? fmtDur(t.estimateMs) : "no est";
      estSpan.title = "Click to edit estimate";
      estSpan.style.cursor = "pointer";
      estSpan.addEventListener("click", (e) => { e.stopPropagation(); startEditEstimate(estSpan, t); });
      spans.appendChild(estSpan);
      if (Number(t.spentMs) > 0) {
        const trk = document.createElement("span");
        trk.className = "trk";
        trk.textContent = fmtDur(t.spentMs); markTrk(trk, t, spans);
        spans.appendChild(trk);
      }
      appendNameCell(row, nm, t, opts);
      row.appendChild(spans);
      cuAllNote(spans, row._cuTask);
      if (withControls) appendTaskControls(row, t);
      cuDecorateRow(row, t, "tracked", canDrag, opts.group);
      container.appendChild(row);
    }
  }
}

// "Group subtasks under their parent": arrange the rows ALREADY in view so a
// parent is followed by its own subtasks, indented. Nothing extra is fetched,
// and a subtask whose parent is not in this view simply stays where it was.
function cuGroupSubtaskRows(rows) {
  if (!cuFilter.groupSubtasks) return rows;
  const list = Array.isArray(rows) ? rows : [];
  const present = new Set(list.map((t) => String(t && (t.id != null ? t.id : t.taskId))));
  return list.map((t) => {
    const p = t && t.parentId != null ? String(t.parentId) : null;
    return p && present.has(p) ? { ...t, isSubtask: true } : t;
  });
}

function renderClickupTasks(tasks, deadlineTasks, trackedTasks, scope) {
  tasks = cuGroupSubtaskRows(tasks);
  cuExportRows(tasks, deadlineTasks, trackedTasks, scope);
  const listEl = $("cuTaskList");
  if (!listEl) return;
  listEl.innerHTML = "";
  const hasTasks = Array.isArray(tasks) && tasks.length > 0;
  const hasDeadline = Array.isArray(deadlineTasks) && deadlineTasks.length > 0;
  const hasTracked = Array.isArray(trackedTasks) && trackedTasks.length > 0;
  listEl.style.display = hasTasks || hasDeadline || hasTracked ? "block" : "none";
  if (!hasTasks && !hasDeadline && !hasTracked) return;
  // In the Today scope the tracked section holds tasks worked today but not due
  // today; elsewhere it's date-less tasks. Label it accordingly.
  const trackedLabel = cuOtherTrackedLabel(scope);
  cuEstBar(listEl);
  appendFilterTaskRows(listEl, hasTasks ? tasks : [], hasDeadline ? deadlineTasks : [], hasTracked ? trackedTasks : [], { trackedLabel, scope, draggable: true, splitWeeks: true });
}

// ---------- Estimate editing ----------
// Parse a flexible ClickUp time estimate typed by the user into milliseconds.
// Accepts: "20m", "20min", "20mins", "20minutes", "1h", "1hr", "1hrs",
// "1h30m", "1h 30m", "1 hour 30 minutes", "1.5 (bare number = hours)".
// Returns null when nothing usable was typed.
function parseFlexDuration(s) {
  const raw = String(s || "").trim().toLowerCase();
  if (!raw) return null;
  if (parseFloat(raw) == parseFloat(raw) && /^\d+(\.\d+)?$/.test(raw.trim())) {
    // Bare number or "0.5" -> hours (backward compatible with the old field).
    return Math.round(parseFloat(raw) * 3600000);
  }
  const re = /(\d+(?:\.\d+)?)\s*((?:h|hr|hrs|hours?)|(?:m|min|mins|minutes?)|(?:s|secs?|seconds?))\b/g;
  let ms = 0, matched = false, m;
  while ((m = re.exec(raw)) !== null) {
    const n = parseFloat(m[1]);
    const u = m[2];
    if (/^h/.test(u)) ms += n * 3600000;
    else if (/^m/.test(u)) ms += n * 60000;
    else if (/^s/.test(u)) ms += n * 1000;
    matched = true;
  }
  return matched ? Math.round(ms) : null;
}

// Formatting / id helpers for the estimate editor. (These were referenced but
// never defined in the popup, so clicking an existing estimate threw before the
// input appeared, and a successful save threw while repainting.)
function fmtFlexDur(ms) {
  const totalMin = Math.round((Number(ms) || 0) / 60000);
  if (totalMin <= 0) return "";
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return h > 0 ? h + "h" + (m > 0 ? " " + m + "m" : "") : m + "m";
}
function parseTaskIdFromUrl(url) {
  const m = String(url || "").match(/\/t\/(?:\d+\/)?([a-zA-Z0-9_-]+)/);
  return m ? m[1] : null;
}

// While an estimate input is open, background repaints (storage listener, 30s
// timers) are deferred - a repaint would destroy the input mid-typing.
let cuEstEditing = false;
let cuRenderPending = false;
function flushDeferredRender() {
  if (cuEstEditing || !cuRenderPending) return;
  cuRenderPending = false;
  load();
}

// A row's estimate may be a per-day SHARE (task spread over several days, the
// Extra task, configured tasks). Editing always sets the task's FULL ClickUp
// estimate, so prefill from the full value (null = total not known here).
function taskFullEstimate(task) {
  if (task.totalEstimateMs != null) return Number(task.totalEstimateMs) || 0;
  if ("dayEstimateMs" in task || task.type === "cfg" || task.extended) return null;
  return Number(task.estimateMs) || 0;
}

function startEditEstimate(span, task) {
  if (span._editing) return;
  const taskId = task.id || task.taskId || parseTaskIdFromUrl(task.url);
  if (!taskId) return;
  span._editing = true;
  cuEstEditing = true;
  const prevText = span.textContent;
  const prevClass = span.className;
  const fullMs = taskFullEstimate(task);
  const isShare = fullMs == null || "dayEstimateMs" in task || fullMs !== (Number(task.estimateMs) || 0);
  const input = document.createElement("input");
  input.type = "text";
  input.className = "est-input";
  input.value = fullMs > 0 ? fmtFlexDur(fullMs) : "";
  input.placeholder = isShare ? "total, e.g. 5h" : "e.g. 20m, 1h 30m";
  input.title = isShare
    ? "Sets the task's TOTAL ClickUp estimate (this row shows only its share for the day). Enter = save, Esc = cancel."
    : "Enter = keep it (it goes to ClickUp when you press Apply), Esc = cancel. Accepts 20m, 1h 30m, 1.5 (hours).";
  span.textContent = "";
  span.appendChild(input);
  input.focus();
  input.select();
  let done = false;
  let saving = false; // Enter and the blur that follows must not send two PUTs
  const finish = (text, cls, title) => {
    if (done) return;
    done = true;
    span.textContent = text;
    span.className = cls;
    span.title = title || "Click to edit estimate";
    span._editing = false;
    cuEstEditing = false;
    flushDeferredRender();
  };
  const cancel = () => finish(prevText, prevClass);
  const save = async () => {
    if (done || saving) return;
    saving = true;
    const raw = input.value.trim();
    const newMs = parseFlexDuration(raw);
    if (!raw || newMs == null || newMs === fullMs) { cancel(); return; }
    // Kept here (shared with the dashboard) until Apply - so changing it while
    // planning doesn't fill the task's activity in ClickUp.
    cuEstStaged[String(taskId)] = { ms: newMs, name: task.name || "", was: fullMs || 0, share: !!isShare };
    cuEstSave();
    finish(prevText, prevClass);
    cuGuessRepaint();
    return;
    input.disabled = true;
    span.classList.add("syncing"); // spinner while the PUT is in flight
    try {
      const resp = await send({ type: "SET_CLICKUP_ESTIMATE", taskId: String(taskId), estimateMs: newMs }, 15000);
      if (!resp || !resp.ok) throw new Error("save failed" + (resp && resp.status ? " (HTTP " + resp.status + ")" : ""));
      task.totalEstimateMs = newMs;
      if (!isShare) { task.estimateMs = newMs; task.hasEstimate = newMs > 0; }
      // Share rows show their new day share once the background recompute lands.
      markEstPending(taskId, newMs, isShare);
      cuRenderPending = true;
      finish(isShare ? prevText : (newMs > 0 ? fmtDur(newMs) : "no est"),
        "est syncing" + (isShare || newMs > 0 ? "" : " zero"), "Saved to ClickUp - syncing totals…");
    } catch (e) {
      finish(prevText, prevClass);
      showPopupToast("Couldn't save estimate: " + (e && e.message ? e.message : e), "warn");
    }
  };
  input.addEventListener("blur", save);
  input.addEventListener("keydown", (e) => {
    // Enter saves directly (not via blur - blur never fires if the page lost focus).
    if (e.key === "Enter") { e.preventDefault(); save(); }
    else if (e.key === "Escape") { e.preventDefault(); input.removeEventListener("blur", save); cancel(); }
  });
  input.addEventListener("click", (e) => e.stopPropagation());
}

// Saved-but-not-yet-synced estimates: taskId -> { ms, isShare, timer }. The row
// shows the new value with a spinner until the background's recompute lands
// (CLICKUP_EST_SYNCED) - so it never looks like the edit was lost. Re-applied
// after every repaint via a MutationObserver, whichever renderer drew the row.
const cuEstPending = new Map();
function markEstPending(taskId, ms, isShare) {
  const id = String(taskId);
  const prev = cuEstPending.get(id);
  if (prev) clearTimeout(prev.timer);
  // Safety net: never spin forever if the sync message is missed.
  const timer = setTimeout(() => { cuEstPending.delete(id); load(); }, 120000);
  cuEstPending.set(id, { ms, isShare, timer });
  applyEstPending();
}
function applyEstPending() {
  if (!cuEstPending.size) return;
  document.querySelectorAll(".cu-task").forEach((row) => {
    const t = row._cuTask;
    if (!t) return;
    const p = cuEstPending.get(String(t.id || t.taskId || ""));
    if (!p) return;
    const el = row.querySelector(".est");
    if (!el || el.querySelector("input")) return;
    if (!p.isShare) {
      const txt = p.ms > 0 ? fmtDur(p.ms) : "no est";
      if (el.textContent !== txt) el.textContent = txt;
      const cls = "est syncing" + (p.ms > 0 ? "" : " zero");
      if (el.className !== cls) el.className = cls;
    } else if (!el.classList.contains("syncing")) {
      el.classList.add("syncing");
    }
    el.title = "Saved to ClickUp - syncing totals…";
  });
}
let cuEstApplyQueued = false;
if (document.body) {
  new MutationObserver(() => {
    if (!cuEstPending.size || cuEstApplyQueued) return;
    cuEstApplyQueued = true;
    requestAnimationFrame(() => { cuEstApplyQueued = false; applyEstPending(); });
  }).observe(document.body, { childList: true, subtree: true });
}
chrome.runtime.onMessage.addListener((msg) => {
  if (!msg || msg.type !== "CLICKUP_EST_SYNCED") return;
  const id = String(msg.taskId || "");
  const p = cuEstPending.get(id);
  if (p) { clearTimeout(p.timer); cuEstPending.delete(id); }
  load();
});

// ONE delegated handler for every estimate in every task list (today, filter,
// per-client groups, department views...). Capture phase on document, so it
// runs before (and replaces) any per-row listener and no renderer can miss it.
// The row's task comes from row._cuTask, stamped by appendNameCell.
document.addEventListener("click", (e) => {
  const el = e.target && e.target.closest ? e.target.closest(".cu-task .est") : null;
  if (!el || el.querySelector("input")) return;
  const row = el.closest(".cu-task");
  const t = row && row._cuTask;
  if (!t || t.local) return; // a draft (local-tasks.js) isn't in ClickUp
  e.preventDefault();
  e.stopPropagation();
  startEditEstimate(el, t);
}, true);

// Render the task list grouped by client (used when >=1 client is checked in the
// Filter menu). The lists are already narrowed to the selected clients by the
// caller; here we just split them into per-client sections, each headed by the
// client name + its own est/tracked subtotal. Row format matches the flat list;
// the per-row client pill is suppressed (hideClient) since the header names it.
// A client heading dragged to a new place (week-fold.js): draw the list again.
window.addEventListener("pcm-client-order", () => { if (Array.isArray(cuFilter.clients) && cuFilter.clients.length) { try { renderClickup(); } catch (e) {} } });
function renderClickupTasksByClient(tasks, deadlineTasks, trackedTasks, scope, selected) {
  tasks = cuGroupSubtaskRows(tasks);
  cuExportRows(tasks, deadlineTasks, trackedTasks, scope);
  const listEl = $("cuTaskList");
  if (!listEl) return;
  listEl.innerHTML = "";
  cuEstBar(listEl);
  const clientOf = (t) => String((t && t.client) || "").trim();
  // A-Z, or your own order (drag a client's heading) with Custom order on.
  const ownOrder = !!cuFilter.manualOrder;
  const picked = Array.isArray(selected) ? selected.filter(Boolean) : [];
  const order = window.PcmFold && window.PcmFold.sortClients ? window.PcmFold.sortClients(picked, ownOrder) : picked.slice().sort((a, b) => a.localeCompare(b));
  const trackedLabel = cuOtherTrackedLabel(scope);
  let any = false;
  for (const c of order) {
    const t1 = tasks.filter((t) => clientOf(t) === c);
    const t2 = deadlineTasks.filter((t) => clientOf(t) === c);
    const t3 = trackedTasks.filter((t) => clientOf(t) === c);
    if (!t1.length && !t2.length && !t3.length) continue;
    any = true;
    const est = t1.reduce((a, t) => a + cuEstOf(t), 0)
      + t2.reduce((a, t) => a + (Number(t.dayEstimateMs) || 0), 0);
    const trk = t1.concat(t2, t3).reduce((a, t) => a + (Number(t.spentMs) || 0), 0);
    // One list with a heading per client (the dashboard's and Explore's look):
    // name, tasks, est, ~with guesses, tracked, Plan with AI; click to fold.
    const n = t1.length + t2.length + t3.length;
    const gctx = cuGuessCtx(t1);
    const withG = t1.reduce((a, t) => a + cuGuessMs(t, gctx), 0);
    const head = document.createElement("div");
    head.className = "cu-mgroup ex-client";
    head.dataset.gk = "c:" + c.toLowerCase().replace(/[^a-z0-9]+/g, "");
    const nameB = document.createElement("b");
    nameB.textContent = c;
    const subSpan = document.createElement("span");
    subSpan.textContent = " \u00b7 " + n + " task" + (n === 1 ? "" : "s") + " \u00b7 est " + fmtDur(est) +
      (withG !== 0 ? " \u00b7 ~" + fmtDur(Math.max(0, est + withG)) + " with guesses" : "") + (trk > 0 ? " \u00b7 tracked " + fmtDur(trk) : "");
    head.append(nameB, subSpan);
    head.title = c + subSpan.textContent + " - click to fold or unfold" + (ownOrder ? "; drag it above or below another client" : "");
    head.dataset.client = c;
    if (ownOrder) head.draggable = true;
    if (window.PcmTaskPanel && window.PcmTaskPanel.clientTools) head.appendChild(window.PcmTaskPanel.clientTools(c, t1.concat(t2, t3)));
    listEl.appendChild(head);
    appendFilterTaskRows(listEl, t1, t2, t3, { trackedLabel, hideClient: true, scope, draggable: true, group: c });
  }
  listEl.style.display = any ? "block" : "none";
}

// Filter type -> helpers for date range.
function dayStart(d) {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x.getTime();
}
function dayEnd(d) {
  const x = new Date(d);
  x.setHours(23, 59, 59, 999);
  return x.getTime();
}
function mondayOf(date) {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  const d2 = new Date(d);
  d2.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return d2;
}
function weekdayName(dow) {
  return ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][dow];
}

// Render the "Filter Tasks" result for the currently-selected filter.
async function renderFilter() {
  const cu = state.clickup || {};
  const box = $("fltResult");
  const seq = ++fltRenderSeq;
  if (!cu.configured) return;
  const type = $("fltType").value;
  const now = new Date();
  let fromTs, toTs, label;

  if (type === "today") {
    fromTs = dayStart(now);
    toTs = dayEnd(now);
    label = "Today";
  } else if (type === "week") {
    const mon = mondayOf(now);
    const mode = $("fltWeekMode").value;
    if (mode === "day") {
      const dow = Number($("fltWeekDay").value || "1");
      const day = new Date(mon);
      day.setDate(mon.getDate() + (dow - 1));
      fromTs = dayStart(day);
      toTs = dayEnd(day);
      label = weekdayName(dow) + " · " + day.toLocaleDateString(undefined, { month: "short", day: "numeric" });
    } else {
      fromTs = dayStart(mon);
      toTs = dayEnd(new Date(mon.getFullYear(), mon.getMonth(), mon.getDate() + 4));
      label = "This week (Mon-Fri)";
    }
  } else {
    const s = $("fltCustomStart").value;
    const d = $("fltCustomDue").value;
    if (s || d) {
      const startD = s ? new Date(s + "T00:00:00") : new Date(now);
      const dueD = d ? new Date(d + "T00:00:00") : new Date(now);
      fromTs = dayStart(startD);
      toTs = dayEnd(dueD);
      label = (s || "today") + " → " + (d || "today");
    } else {
      box.style.display = "none";
      return;
    }
  }

  box.style.display = "block";
  box.innerHTML = '<div class="cu-sub">Loading ' + (label || "") + "…</div>";
  try {
    // Department scope: resolve the Department/User selects into the assignee ids
    // to query. Empty => background queries the signed-in user's own tasks.
    await loadDeptData();
    if (seq !== fltRenderSeq) return;
    let scopeTag = "";
    let assigneeIds = [];
    const deptId = $("fltDept") ? $("fltDept").value : "";
    const selUser = $("fltDeptUser") ? $("fltDeptUser").value : "";
    if (deptId === "__all__") {
      assigneeIds = popupDeptMembers.map((m) => m.id).filter(Boolean);
      scopeTag = " · All users";
    } else if (deptId) {
      const dept = popupDeptList.find((d) => String(d.id) === String(deptId));
      if (selUser) {
        assigneeIds = [selUser];
        const u = dept && dept.users.find((x) => String(x.id) === String(selUser));
        scopeTag = " · " + escH((dept ? dept.name : "") + " ▸ " + (u ? u.name : "user"));
      } else {
        assigneeIds = dept ? (dept.users || []).map((u) => u.id).filter(Boolean) : [];
        scopeTag = dept ? " · " + escH(dept.name) : "";
      }
    }
    let fltRes = await send({ type: "CLICKUP_FILTER", fromTs, toTs, assigneeIds: assigneeIds.length ? assigneeIds : [] })
      .catch((e) => ({ ok: false, reason: "send-failed", error: (e && e.message) || String(e) }));
    if (seq !== fltRenderSeq) return;
    // A fresh scope (esp. "All users") computes in the background; poll until the
    // cached result lands instead of surfacing "No response" right away.
    let waitTries = 0;
    if (fltRes && fltRes.ok && fltRes.building && !fltRes.data) {
      while (waitTries < 45) {
        await new Promise((r) => setTimeout(r, 2000));
        waitTries++;
        if (seq !== fltRenderSeq) return;
        fltRes = await send({ type: "CLICKUP_FILTER", fromTs, toTs, assigneeIds: assigneeIds.length ? assigneeIds : [] })
          .catch((e) => ({ ok: false, reason: "send-failed", error: (e && e.message) || String(e) }));
        if (seq !== fltRenderSeq) return;
        if (!fltRes || !fltRes.ok || fltRes.data) break;
      }
    }
    if (seq !== fltRenderSeq) return;
    if (!fltRes || !fltRes.ok || !fltRes.data) {
      const why = (fltRes && (fltRes.error || fltRes.reason)) || (fltRes && fltRes.building ? "is still computing - try again in a moment." : "");
      box.innerHTML = '<div class="cu-sub err">Couldn\x27t load: ' + escH(why || "unknown") + "</div>";
      return;
    }
    const d = fltRes.data;
    label = label + scopeTag;
    const est = Number(d.estimateMs) || 0;
    const spent = Number(d.spentMs) || 0;
    const tasks = d.tasks || [];
    const deadline = d.deadlineTasks || [];
    // Read the active filter flags. All that are checked must be satisfied (AND).
    const flt = {
      estimate: !!($("fltOnlyMissing") && $("fltOnlyMissing").checked),
      start: !!($("fltMissingStart") && $("fltMissingStart").checked),
      due: !!($("fltMissingDue") && $("fltMissingDue").checked),
      incomplete: !!($("fltIncomplete") && $("fltIncomplete").checked),
      overdue: !!($("fltOverdue") && $("fltOverdue").checked),
      span: !!($("fltSpan") && $("fltSpan").checked),
    };
    const active = Object.keys(flt).filter((k) => flt[k]);
    // "Deadline crossed" = the due DAY is strictly before today. Comparing whole
    // days (not the exact due timestamp) so a task due TODAY - including due dates
    // with no time component, which ClickUp stores at an arbitrary hour - is never
    // counted as crossed; only tasks whose due date fell on an earlier day are.
    const todayStartMs = new Date().setHours(0, 0, 0, 0);
    const isOverdue = (t) => {
      if (t.done) return false;
      const d = Number(t.dueDateMs) || 0;
      if (!d) return false;
      return new Date(d).setHours(0, 0, 0, 0) < todayStartMs;
    };
    const passes = (t) =>
      active.every((k) => {
        switch (k) {
          case "estimate": return !Number(t.estimateMs);
          case "start": return !Number(t.startDateMs);
          case "due": return !Number(t.dueDateMs);
          case "incomplete": return !t.done;
          case "overdue": return isOverdue(t);
          case "span": {
            const a = Number(t.startDateMs) || 0;
            const b = Number(t.dueDateMs) || 0;
            if (!a || !b) return false;
            return new Date(a).setHours(0, 0, 0, 0) !== new Date(b).setHours(0, 0, 0, 0);
          }
        }
        return true;
      });
    const shownTasks = tasks.filter(passes);
    const shownTracked = (Array.isArray(d.trackedTasks) ? d.trackedTasks : []).filter(passes);
    const shownDeadline = deadline.filter((dt) => {
      if (dt.error) return false;
      return active.every((k) => {
        switch (k) {
          case "estimate": return !Number(dt.dayEstimateMs);
          case "start": return !Number(dt.startDateMs);
          case "due": return !Number(dt.dueDateMs);
          case "incomplete": return !dt.done;
          case "overdue": return isOverdue(dt);
          case "span": {
            const a = Number(dt.startDateMs) || 0;
            const b = Number(dt.dueDateMs) || 0;
            if (!a || !b) return false;
            return new Date(a).setHours(0, 0, 0, 0) !== new Date(b).setHours(0, 0, 0, 0);
          }
        }
        return true;
      });
    });
    box.innerHTML = "";
    const totalEl = document.createElement("div");
    totalEl.className = "cu-sub";
    const filterTags = active.map((k) => ({
      estimate: "missing estimates",
      start: "missing start date",
      due: "missing due date",
      incomplete: "incomplete",
      overdue: "deadline crossed",
      span: "start ≠ due",
    }[k] || k)).join(" · ");
    // Someone else's tracked time can only be read with a workspace Admin API
    // token - ClickUp refuses the assignee filter without one. A refused read
    // means their hours are UNKNOWN, not zero, so name the missing piece rather
    // than letting "0m" claim they tracked nothing.
    const scopedNote = (d.trackedScoped === false) ? " (other people: needs Admin token)" : "";
    totalEl.innerHTML =
      "<b>" + (label || "") + "</b> · est <b>" + fmtDur(est) + "</b> · tracked <b>" + fmtDur(spent) + "</b>" +
      " · " + (shownTasks.length + shownDeadline.length + shownTracked.length) + " task" + ((shownTasks.length + shownDeadline.length + shownTracked.length) === 1 ? "" : "s") +
      (scopedNote ? "<span style=\"color:var(--muted)\">" + scopedNote + "</span>" : "") +
      (active.length ? " <span style=\"color:var(--amber)\">(filter: " + filterTags + ")</span>" : "");
    box.appendChild(totalEl);
    const list = document.createElement("div");
    list.className = "cu-tasklist";
    // Live controls only when viewing your OWN tasks (no department/user scope).
    // In the Today preset the tracked section = worked today but not due today.
    const trackedLabel = cuOtherTrackedLabel(type === "today" ? "today" : "range");
    appendFilterTaskRows(list, shownTasks, shownDeadline, shownTracked, { controls: assigneeIds.length === 0, trackedLabel });
    box.appendChild(list);
  } catch (e) {
    box.innerHTML = '<div class="cu-sub err">Couldn\x27t load: ' + (e && e.message ? e.message : e) + "</div>";
  }
}

// Collapsible Weekly Totals + Filter Tasks cards. Each card keeps its title bar
// (with a ▾/▸ button) and hides its body, so the vertical space actually closes
// - unlike the security notice which keeps its slot. State persists in local
// storage and defaults to collapsed.
const COLLAPSE_KEYS = { weekly: "cuCollapseWeekly", filter: "cuCollapseFilter" };
async function initCollapseToggles() {
  const stored = (await chrome.storage.local.get(Object.values(COLLAPSE_KEYS))) || {};
  document.querySelectorAll("[data-collapse]").forEach((btn) => {
    const key = btn.dataset.collapse;
    const card = btn.closest(".card");
    if (!key || !card) return;
    const cacheKey = COLLAPSE_KEYS[key];
    const collapsed = stored[cacheKey] !== false;
    const apply = (col) => {
      card.classList.toggle("collapsed", col);
      btn.textContent = (col || card.style.display === "none") ? "▸" : "▾";
    };
    apply(collapsed);
    btn.onclick = () => {
      const nc = !card.classList.contains("collapsed");
      apply(nc);
      chrome.storage.local.set({ [cacheKey]: nc }).catch(() => {});
    };
  });
}

function initFilterControls() {
  const type = $("fltType");
  const weekMode = $("fltWeekMode");
  const weekDay = $("fltWeekDay");
  const customRow = $("fltCustomRow");
  const weekRow = $("fltWeekRow");
  const show = () => {
    const t = type.value;
    weekRow.style.display = t === "week" ? "flex" : "none";
    customRow.style.display = t === "custom" ? "flex" : "none";
    const m = weekMode.value;
    weekDay.style.display = t === "week" && m === "day" ? "inline-block" : "none";
  };
  type.onchange = () => { show(); renderFilter(); };
  weekMode.onchange = () => { show(); renderFilter(); };
  weekDay.onchange = () => renderFilter();
  $("fltCustomStart").onchange = renderFilter;
  $("fltCustomDue").onchange = renderFilter;
  ["fltOnlyMissing", "fltMissingStart", "fltMissingDue", "fltIncomplete", "fltOverdue", "fltSpan"].forEach((id) => {
    const el = $(id);
    if (el) el.onchange = renderFilter;
  });
  const dsel = $("fltDept");
  if (dsel) dsel.onchange = () => { syncDeptUserSelect(); renderFilter(); };
  const dusel = $("fltDeptUser");
  if (dusel) dusel.onchange = renderFilter;
  show();
}

// Render the weekly totals card. fetchWeeklySummary (in the background) already
// computed BOTH Mon→today and Mon→Friday aggregates during the last refresh, so
// the ToToday/ToFriday toggle just repaints from the cached state - no lag.
// A row's estimate as it counts in a total: nothing for an unfinished task of a
// paused client (Admin › Paused clients) - its tracked time still counts.
function cuEstOf(t) {
  if (!t) return 0;
  // Paused: only the part already worked (up to its tracked time) - see countedEst in lib-clickup.
  if (!t.done && (t.paused || (window.PcmPaused && window.PcmPaused.pausedFor(t)))) return Math.min(Number(t.estimateMs) || 0, Math.max(0, Number(t.spentMs) || 0));
  return Number(t.estimateMs) || 0;
}
// The running timer's minutes since the last ClickUp refresh. The totals from
// ClickUp stop at the refresh (every ~5 minutes) but the timer doesn't, so the
// Due today card and This week fell a few minutes behind the "50m today" pills.
function cuLiveSinceRefresh(st) {
  const r = st && st.running;
  if (!r || !r.startMs) return 0;
  const dayStart = new Date().setHours(0, 0, 0, 0);
  return Math.max(0, Date.now() - Math.max(Number(r.startMs) || 0, Number(st.at) || 0, dayStart));
}
// This week with those minutes added to today (a copy - the state isn't changed).
function cuWeekWithLive(w, live) {
  if (!w || !(live > 0) || !w.today || !w.friday) return w;
  const today = new Date().toDateString();
  const add = (x) => (x ? { ...x, spentMs: (Number(x.spentMs) || 0) + live } : x);
  return { ...w, today: add(w.today), friday: add(w.friday), perDay: Array.isArray(w.perDay) ? w.perDay.map((d) => (d && new Date(d.ts).toDateString() === today ? add(d) : d)) : w.perDay };
}
// Something being used right there (typing in any box, an open ▸ details panel,
// a description editor, a confirm prompt): a timed re-draw would rebuild the list
// under it - the editor lost its cursor every 30 s while a timer ran.
// Someone is using the page right now: a drag (moving / reordering tasks), a
// mouse button held, something clicked or typed in the last few seconds, an open
// menu. Background redraws (new data from ClickUp, timers) wait until it's over,
// so the lists never jump or flicker under the cursor.
let pcmLastAct = 0, pcmPointerDown = false;
for (const ev of ["pointerdown", "keydown", "dragstart", "dragover", "drop", "input", "wheel"]) document.addEventListener(ev, () => { pcmLastAct = Date.now(); }, { capture: true, passive: true });
document.addEventListener("pointerdown", () => { pcmPointerDown = true; }, { capture: true, passive: true });
for (const ev of ["pointerup", "pointercancel", "dragend"]) document.addEventListener(ev, () => { pcmPointerDown = false; pcmLastAct = Date.now(); }, { capture: true, passive: true });
function cuUserBusy() {
  if (pcmPointerDown || Date.now() - pcmLastAct < 4000) return true;
  try { if (cuDragging) return true; } catch (e) {}
  const a = document.activeElement;
  if (a && a !== document.body && (a.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName))) return true;
  return !!document.querySelector(".cu-filter-menu:not([hidden]), .flt-people-menu:not([hidden]), .pcm-thm");
}
function cuBusyHere(root) {
  const a = document.activeElement;
  if (a && a !== document.body && (a.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName))) return true;
  return !!(root && root.querySelector(".pcm-panel, .md-area, .cu-rowconfirm"));
}
// New data from the background: redraw once the person isn't in the middle of
// something (a few seconds at most), so nothing jumps under the cursor.
let cuLoadIdleT = 0;
function cuLoadWhenIdle() {
  clearTimeout(cuLoadIdleT);
  if (cuUserBusy()) { cuLoadIdleT = setTimeout(cuLoadWhenIdle, 1500); return; }
  load(true);
}
let cuLiveCardTick = null; // repaints the Due today card's tracked figure
// A draft added, edited, applied or deleted (local-tasks.js): the totals' "+ 1h in 1 draft" follow.
{
  let dt = 0;
  document.addEventListener("pcm-drafts-changed", () => { clearTimeout(dt); dt = setTimeout(() => { try { renderClickup(); } catch (e) {} }, 150); });
}
function renderWeekly() {
  const cu = state.clickup || {};
  const card = $("weekCard");
  const w = cuWeekWithLive(cu.state && cu.state.weekly, cuLiveSinceRefresh(cu.state));
  const wkList = $("weekList");
  if (!cu.configured || !w || !w.today || !w.friday) {
    if (card) card.style.display = "none";
    if (wkList) { wkList.style.display = "none"; wkList.innerHTML = ""; }
    return;
  }
  card.style.display = "block";
  const targetMs = Number(cu.state.targetMs) || 0;
  const to = (cu.weeklyTo === "friday" ? "friday" : "today");
  const agg = to === "friday" ? w.friday : w.today;
  const est = Number(agg.estimateMs) || 0;
  const spent = Number(agg.spentMs) || 0;
  $("weekEst").textContent = fmtDur(est);
  $("weekEstTarget").textContent = targetMs > 0 ? "of " + fmtDur(targetMs) + "/day" : "";
  { const tg = $("weekEstTarget"); const old = tg && tg.parentNode.querySelector(".wk-draftest"); if (old) old.remove(); const dr = cuDraftsIn({ fromTs: Number(agg.fromTs) || 0, toTs: Number(agg.toTs) || 0 }); if (tg && dr.n) tg.after(cuDraftChip(dr)); }
  $("weekTrk").textContent = fmtDur(spent);
  if (window.PcmBreakdown && PcmBreakdown.fromWeek) {
    const bd = () => PcmBreakdown.fromWeek(w, agg, to === "friday" ? "this week, Monday to Friday" : "this week so far", fmtDur);
    PcmBreakdown.attach($("weekEst"), "est", bd);
    PcmBreakdown.attach($("weekTrk"), "trk", bd);
  }
  const fromD = new Date(agg.fromTs);
  const toD = new Date(agg.toTs);
  const cnt = window.PcmCalendar && window.PcmCalendar.workDays ? window.PcmCalendar.workDays(agg.fromTs, agg.toTs) : agg.count || 0;
  $("weekSub").textContent =
    "Accumulated " + fromD.toLocaleDateString(undefined, { month: "short", day: "numeric" }) +
    " → " + toD.toLocaleDateString(undefined, { month: "short", day: "numeric" }) +
    " · " + cnt + (cnt === 1 ? " working day" : " working days");
  document.querySelectorAll("#weekToggle button").forEach((b) => {
    const on = b.dataset.to === to;
    b.className = on ? "on" : "";
    b.onclick = async () => {
      if (on) return;
      await send({ type: "CLICKUP_SET", patch: { clickupWeeklyTo: b.dataset.to } });
      await load();
    };
  });
  renderWeekDetail(w, agg);
}

// Per-weekday task detail under the weekly totals (shown when the card is
// expanded). Mirrors the options page's optWeekList: one block per day up to
// the selected toggle (today / friday), reusing the cached perDay breakdown.
function renderWeekDetail(w, agg) {
  const box = $("weekList");
  if (!box) return;
  box.innerHTML = "";
  const days = Array.isArray(w.perDay)
    ? w.perDay.filter((d) => d.ts <= agg.toTs && ([1, 2, 3, 4, 5].includes(new Date(d.ts).getDay()) || Number(d.estimateMs) > 0 || Number(d.spentMs) > 0))
    : [];
  if (!days.length) { box.style.display = "none"; return; }
  box.style.display = "block";
  for (const d of days) {
    const head = document.createElement("div");
    head.className = "cu-dhead";
    const dateTxt = new Date(d.ts).toLocaleDateString(undefined, { month: "short", day: "numeric" });
    head.textContent = weekdayName(new Date(d.ts).getDay()) + " · " + dateTxt +
      " - est " + fmtDur(d.estimateMs) + " · tracked " + fmtDur(d.spentMs);
    box.appendChild(head);
    const rows = dedupeExtraRows(Array.isArray(d.tasks) ? d.tasks : []);
    const trackedRows = Array.isArray(d.trackedTasks) ? d.trackedTasks : [];
    if (!rows.length && !trackedRows.length) {
      const e = document.createElement("div");
      e.className = "empty";
      e.textContent = "(no tasks this day)";
      box.appendChild(e);
      continue;
    }
    for (const t of sortByPriority(rows)) {
      const row = document.createElement("div");
      row.className = "cu-task";
      const nm = document.createElement("a");
      makeTaskLink(nm, t.url, t.name);
      nm.textContent = truncName(t.name || "(untitled task)");
      appendDoneTick(nm, t);
      const spans = document.createElement("span");
      spans.className = "estpairs";
      const est = document.createElement("span");
      est.className = t.estimateMs ? "est" : "est zero";
      est.textContent = t.estimateMs ? fmtDur(t.estimateMs) : "no est";
      spans.appendChild(est);
      if (Number(t.spentMs) > 0) {
        const trk = document.createElement("span");
        trk.className = "trk";
        trk.textContent = fmtDur(t.spentMs); markTrk(trk, t, spans);
        spans.appendChild(trk);
      }
      appendNameCell(row, nm, t, {});
      row.appendChild(spans);
      cuAllNote(spans, row._cuTask);
      box.appendChild(row);
    }
    if (trackedRows.length) {
      const sec = document.createElement("div");
      sec.className = "cu-dhead";
      sec.textContent = cuOtherTrackedLabel("range");
      sec.title = CU_OTHER_TRACKED_TIP;
      box.appendChild(sec);
      for (const t of sortByPriority(trackedRows)) {
        const row = document.createElement("div");
        row.className = "cu-task";
        const nm = document.createElement("a");
        makeTaskLink(nm, t.url, t.name);
        nm.textContent = truncName(t.name || "(untitled task)");
        appendDoneTick(nm, t);
        const spans = document.createElement("span");
        spans.className = "estpairs";
        const est = document.createElement("span");
        est.className = "est" + (t.estimateMs ? "" : " zero");
        // the task's own estimate (shown only - not part of the period's total)
        est.textContent = t.estimateMs ? fmtDur(t.estimateMs) : "no est";
        spans.appendChild(est);
        if (Number(t.spentMs) > 0) {
          const trk = document.createElement("span");
          trk.className = "trk";
          trk.textContent = fmtDur(t.spentMs); markTrk(trk, t, spans);
          spans.appendChild(trk);
        }
        appendNameCell(row, nm, t, {});
        row.appendChild(spans);
        cuAllNote(spans, row._cuTask);
        box.appendChild(row);
      }
    }
  }
}

// ---- ClickUp quick-filter (all-checkbox model; mirrored in options.js + the
// badge in background.js) ----------------------------------------------------
// Date scopes are nested (today ⊂ this-week ⊂ till-Friday), so the headline
// estimate/tracked bars - and the toolbar badge - follow the WIDEST checked
// scope. With nothing checked we keep the previous default: the extended
// "active today" view (state.todayFilter). The refine boxes
// (missingEst / hasTracked / deadlineCrossed) and the Status / Priority sections
// narrow the visible task LIST only; they never change the headline totals or
// the badge.
// "Due today" is ticked by default (a saved choice always wins).
let cuFilter = { dueWeek: true, dueNextWeek: false, duePrevWeek: false, dueThisMonth: false, dueNextMonth: false, duePrevMonth: false, dueCustom: false, dateBasis: "", missingDue: false, customFrom: "", customTo: "", customDays: [], missingEst: false, hasTracked: false, deadlineCrossed: false, waitingOthers: false, onlyMe: false, sharedTasks: false, manualOrder: false, statuses: [], priorities: [], clients: [], colors: [] };
const CU_FILTER_KEYS = ["dueWeek", "dueNextWeek", "duePrevWeek", "dueThisMonth", "dueNextMonth", "duePrevMonth", "dueCustom", "missingEst", "missingDue", "hasTracked", "deadlineCrossed", "waitingOthers", "onlyMe", "sharedTasks", "groupSubtasks", "manualOrder"];
const CU_PRIORITY_ORDER = ["urgent", "high", "normal", "low", "none"];

function cuTodayEndMs() { const d = new Date(); d.setHours(23, 59, 59, 999); return d.getTime(); }

// Collapse the weekly per-day breakdown into one deduped task list for a range.
// Per-day rows are already daily shares, so summing them per task id yields a
// total that matches the weekly headline. (These rows carry no due/start date.)
function flattenWeekTasks(perDay, maxTs) {
  const byId = new Map();
  const tracked = new Map();
  for (const day of (Array.isArray(perDay) ? perDay : [])) {
    if (maxTs != null && Number(day.ts) > maxTs) continue;
    for (const t of (Array.isArray(day.tasks) ? day.tasks : [])) {
      if (!t || !t.id) continue;
      const p = byId.get(t.id);
      if (p) { p.estimateMs += Number(t.estimateMs) || 0; p.spentMs += Number(t.spentMs) || 0; p.done = p.done && !!t.done; }
      else byId.set(t.id, { id: t.id, name: t.name, url: t.url, estimateMs: Number(t.estimateMs) || 0, spentMs: Number(t.spentMs) || 0, done: !!t.done, client: t.client || "", type: t.type, status: t.status || "", priority: t.priority || "" });
    }
    for (const t of (Array.isArray(day.trackedTasks) ? day.trackedTasks : [])) {
      if (!t || !t.id) continue;
      const p = tracked.get(t.id);
      if (p) p.spentMs += Number(t.spentMs) || 0;
      else tracked.set(t.id, { id: t.id, name: t.name, url: t.url, estimateMs: 0, spentMs: Number(t.spentMs) || 0, done: !!t.done, client: t.client || "", type: "tracked", status: t.status || "", priority: t.priority || "" });
    }
  }
  return { tasks: Array.from(byId.values()), trackedTasks: Array.from(tracked.values()) };
}

// Resolve the active date scope -> { estimateMs, spentMs, tasks, deadlineTasks,
// trackedTasks, scope }. Widest checked wins; graceful fallback to the extended
// view when a chosen weekly slice isn't in state yet.
function cuWeekRangeLabel(base, b) {
  const from = Number(b && b.fromTs) || 0;
  const to = Number(b && b.toTs) || 0;
  if (!from || !to) return base;
  const f = (t) => new Date(t).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  return base + " · " + f(from) + " – " + f(to);
}
// The date range the task list is showing (for exports), or null when the
// filter has no date range (e.g. "Deadline crossed").
// Drafts (local-tasks.js, not in ClickUp yet) due in a date range. Their time is
// shown beside every total ("+ 1h in 1 draft") and counted in "to go" - it will
// count once they're created, so it shouldn't be forgotten until then.
function cuDraftsIn(range) {
  const L = window.PcmLocalTasks && window.PcmLocalTasks.list ? window.PcmLocalTasks.list() : [];
  if (!range || !L.length) return { n: 0, ms: 0 };
  const day = (ms) => new Date(ms).setHours(0, 0, 0, 0); // by calendar day: a range may end at that day's start or its end
  const from = day(range.fromTs), to = day(range.toTs);
  const ds = L.filter((d) => { const at = Number(d.dueDateMs) || Number(d.startDateMs) || 0; return at && day(at) >= from && day(at) <= to; });
  return { n: ds.length, ms: ds.reduce((a, d) => a + (Number(d.estimateMs) || 0), 0) };
}
function cuDraftChip(dr) {
  const s = document.createElement("span");
  s.className = "wk-draftest";
  s.textContent = "+ " + (dr.ms ? fmtDur(dr.ms) + " in " : "") + dr.n + (dr.n === 1 ? " draft" : " drafts");
  s.title = (dr.n === 1 ? "A draft task" : dr.n + " draft tasks") + " for these dates, not in ClickUp yet" + (dr.ms ? " (" + fmtDur(dr.ms) + " estimated)" : "") + " - counted once created, so it's counted in what's left to plan here too. Delete the draft if it isn't needed.";
  return s;
}
function cuViewRange(st, f) {
  st = st || {}; f = f || {};
  const day = (ms) => { const a = new Date(ms); a.setHours(0, 0, 0, 0); const b = new Date(a); b.setHours(23, 59, 59, 999); return { fromTs: a.getTime(), toTs: b.getTime() }; };
  const wk = (b) => (b && Number(b.fromTs) && Number(b.toTs) ? { fromTs: Number(b.fromTs), toTs: Number(b.toTs) } : null);
  if (f.deadlineCrossed) return null;
  if (f.dueCustom && f.customFrom) {
    const a = new Date(f.customFrom + "T00:00:00"), b = new Date((f.customTo || f.customFrom) + "T23:59:59");
    if (!isNaN(a) && !isNaN(b)) return { fromTs: a.getTime(), toTs: b.getTime() };
  }
  if (f.dueNextWeek) return wk(st.nextWeek);
  if (f.dueWeek) return wk(st.thisWeek);
  const pr = cuCustomRange(f);
  if (pr) return { fromTs: pr.fromTs, toTs: pr.toTs };
  return day(Date.now());
}
// The target for the dates the list shows: the daily target times the working
// days (Mon-Fri) in the filter's range - "Due this week" = 5 x 7h = 35h. One day
// (today, tomorrow) or no date range keeps the daily target.
function cuScopeTargetMs(dailyMs, st, f) {
  if (cuIsMonth(f)) return 0; // a month: the total for the tasks listed, no target
  const r = cuViewRange(st, f);
  const halfToday = window.PcmCalendar && window.PcmCalendar.leaveHalf && window.PcmCalendar.leaveHalf(Date.now()) ? 0.5 : 1;
  if (!dailyMs || !r) return dailyMs * halfToday; // no range (today): today's target
  let days = 0;
  const d = new Date(r.fromTs); d.setHours(12, 0, 0, 0);
  const end = new Date(r.toTs); end.setHours(12, 0, 0, 0);
  // Company holidays and my leave (Settings › My leave) are days off.
  const holiday = (x) => !!(window.PcmCalendar && (window.PcmCalendar.isPlanOff || window.PcmCalendar.isDayOff || window.PcmCalendar.isHoliday)(x.getTime()));
  let weekdays = 0;
  // A half-day leave counts half a day.
  const half = (x) => (window.PcmCalendar && window.PcmCalendar.leaveHalf && window.PcmCalendar.leaveHalf(x.getTime()) ? 0.5 : 1);
  let one = 1;
  for (let i = 0; d <= end && i < 400; i++, d.setDate(d.getDate() + 1)) if (d.getDay() !== 0 && d.getDay() !== 6) { weekdays++; if (!holiday(d)) { days += half(d); one = half(d); } }
  if (weekdays <= 1) return dailyMs * one; // today / tomorrow: the daily target (half on a half day)
  return dailyMs * days; // company holidays and my leave don't count (a whole week off = no target)
}
// Today's own tracked time, for the Tracked bar when the active scope is NOT
// today. The bar's own number is only today's when the scope is: "Deadline
// crossed" sums ClickUp's all-time time_spent per task (so it can read 4h 13m
// against a 7h daily target), and a week / tomorrow / custom range counts that
// whole period. st.spentMs is today's time entries (fetchTodayEstimate), the same
// figure the Today card shows. Its rows only carry spentToday when the
// time-entries source was actually used, so a ClickUp fallback to the cumulative
// field returns 0 and the chip stays hidden instead of showing a wrong number.
const CU_TODAY_TIP = "Time you tracked today, across all your tasks. The bar shows this filter's own total, which for this filter is not today only. Point at the light part of the bar for today's share of it.";
// Today's estimate (the Due today total, counted by the same multi-day rule)
// inside a wider date filter's Estimated bar - like the tracked "today" part.
// Only when the filter's dates include today.
const CU_TODAY_EST_TIP = "Today's estimate: what is due today (the Due today total). The bar shows this filter's own total; when these dates include today, the light part of it is today's share.";
function cuTodayEstimate(st, view, f) {
  st = st || {}; view = view || {};
  if (!view.scope || view.scope === "today" || view.scope === "extended" || view.scope === "plan") return 0; // the bar IS today
  // Any other dates: today's own estimate beside them, like Tracked's chip.
  return Math.max(0, Number(st.estimateMs) || 0);
}
// Do the dates on screen include today? (Only then is part of the bar today.)
function cuViewHasToday(st, view, f) {
  const r = cuViewRange(st || {}, f), now = Date.now();
  return !!(r && now >= r.fromTs && now <= r.toTs);
}
function cuTodayTracked(st, view) {
  st = st || {}; view = view || {};
  if (view.scope === "today" || view.scope === "extended") return 0; // the bar IS today
  const rows = (Array.isArray(st.tasks) ? st.tasks : []).concat(Array.isArray(st.trackedTasks) ? st.trackedTasks : []);
  if (!rows.some((t) => t && t.spentToday === true)) return 0;
  const ms = Math.max(0, Number(st.spentMs) || 0);
  return ms > 0 ? ms : 0;
}
// ---- today's share of ONE task's tracked time ----
// A task worked over several days shows a cumulative figure wherever its tracked
// time appears ("Tracking now" counts every earlier entry; a row's spentMs covers
// the filter's whole range), so 4h 49m on a task can't be read as today's work.
// These two put today's own figure beside it, from data already on the page.
const CU_TRK_TODAY_TIP = "How much of this task's tracked time you put in today. The bigger figure is everything tracked on this task, across the days you worked on it.";
// Today's tracked time per task, from the state's own today bundle (st.tasks +
// st.trackedTasks are today's rows, carrying today-only spentMs). Gated on
// spentToday, so a ClickUp fallback to the cumulative time_spent field yields
// nothing instead of a wrong number. Memoised per state snapshot - the row
// painters ask for this once per task.
function cuTodayByTask(st) {
  st = st || {};
  const at = Number(st.at) || 0;
  const c = cuTodayByTask.c;
  if (c && c.st === st && c.at === at) return c.map;
  const rows = (Array.isArray(st.tasks) ? st.tasks : []).concat(Array.isArray(st.trackedTasks) ? st.trackedTasks : []);
  const map = new Map();
  if (rows.some((t) => t && t.spentToday === true)) {
    for (const t of rows) {
      if (!t || t.spentToday !== true) continue;
      const id = t.id != null ? String(t.id) : (t.taskId != null ? String(t.taskId) : "");
      const ms = Math.max(0, Number(t.spentMs) || 0);
      if (id && ms > 0) map.set(id, Math.max(map.get(id) || 0, ms));
    }
  }
  cuTodayByTask.c = { st, at, map };
  return map;
}
// Today's ms for one task, but ONLY when the task also has time from another day
// - otherwise 0 and nothing is shown, because the figure already on screen IS
// today's (the Today scope, or a task started and finished today). `spentShown`
// is the tracked figure the caller is displaying. `prior` is cuRunPrior: for the
// RUNNING task its exact closed-today + the live segment wins, since the state
// snapshot can be ~5 minutes behind. A one-minute margin keeps the two figures
// from ever rendering identically.
function cuTrkTodayMs(st, t, spentShown, prior, now) {
  st = st || {};
  prior = prior || { key: "", ms: 0, today: 0 };
  now = Number(now) || Date.now();
  const id = t && (t.id != null ? t.id : t.taskId);
  if (id == null || id === "") return 0;
  const run = st.running && st.running.taskId != null ? st.running : null;
  if (run && String(run.taskId) === String(id) && prior.key === String(run.taskId) + ":" + String(run.startMs || "")) {
    const earlier = Math.max(0, Number(prior.ms) || 0);
    const earlierToday = Math.max(0, Number(prior.today) || 0);
    if (earlier <= earlierToday + 60000) return 0; // all of this task's earlier time is today's
    const dayStart = new Date(now); dayStart.setHours(0, 0, 0, 0);
    const from = Math.max(Number(run.startMs) || 0, dayStart.getTime());
    return earlierToday + Math.max(0, now - from);
  }
  const today = Math.max(0, Number(cuTodayByTask(st).get(String(id))) || 0);
  const shown = Math.max(0, Number(spentShown) || 0);
  return (today > 0 && today + 60000 <= shown) ? today : 0;
}
// The running task's time from before this timer started (its earlier time
// entries, kept by the background in runningProgress), so "Tracking now" goes
// on from 30m instead of starting at 0m after a stop / complete and restart.
// `today` is the share of that earlier time tracked today, for the today pill.
let cuRunPrior = { key: "", ms: 0, today: 0, est: 0, oth: 0, par: [] };
let cuNowTick = null; // the "Tracking now" line's repaint, run again when the earlier time arrives
function cuLoadRunPrior() {
  try {
    chrome.storage.local.get("runningProgress").then(({ runningProgress: rp }) => {
      cuRunPrior = rp && rp.taskId
        ? { key: String(rp.taskId) + ":" + String(rp.startMs || ""), ms: Math.max(0, Number(rp.closedMs) || 0), today: Math.max(0, Number(rp.closedTodayMs) || 0), est: Math.max(0, Number(rp.estimateMs) || 0),
            oth: Math.max(0, Number(rp.othersMs) || 0), par: Array.isArray(rp.othersRunning) ? rp.othersRunning : [],
            subs: Math.max(0, Number(rp.subtasksMs) || 0), subN: Math.max(0, Number(rp.subtaskCount) || 0) }
        : { key: "", ms: 0, today: 0, est: 0, oth: 0, par: [], subs: 0, subN: 0 };
      if (cuNowTick) cuNowTick();
    }).catch(() => {});
  } catch (e) {}
}
cuLoadRunPrior();
try { chrome.storage.onChanged.addListener((ch, area) => { if (area === "local" && ch.runningProgress) cuLoadRunPrior(); }); } catch (e) {}
// Tasks tracked in the dates but not due there (for "Other tasks you tracked"):
// rows the range query returned outside the due filter, plus its own list.
function cuOtherTracked(d, dueRows) {
  const keep = new Set((dueRows || []).map((t) => String(t && t.id)));
  const out = [], seen = new Set();
  const add = (t) => { const id = String(t && t.id); if (!t || keep.has(id) || seen.has(id) || !(Number(t.spentMs) > 0)) return; seen.add(id); out.push(t); };
  (Array.isArray(d && d.tasks) ? d.tasks : []).forEach(add);
  (Array.isArray(d && d.trackedTasks) ? d.trackedTasks : []).forEach(add);
  return out;
}
function resolveCuFilterView(st, f) {
  st = st || {};
  // A day plan applied from Insights > Plan wins over the filter (plan-apply.js).
  const planV = window.PcmPlanDay && window.PcmPlanDay.view(st);
  if (planV) return planV;
  // Deadline crossed looks at ALL dates, so it takes over the date scope.
  if (f.deadlineCrossed) return cuOverdueView();
  if (cuCustomRange(f)) { const cv = cuCustomView(f, st); if (cv) return cuPickDaysView(cv, f); }
  const wk = st.weekly || null;
  if (f.dueNextWeek && st.nextWeek) {
    const nw = st.nextWeek;
    return { estimateMs: nw.estimateMs, spentMs: nw.spentMs, tasks: Array.isArray(nw.tasks) ? nw.tasks : [], deadlineTasks: Array.isArray(nw.deadlineTasks) ? nw.deadlineTasks : [], trackedTasks: Array.isArray(nw.trackedTasks) ? nw.trackedTasks : [], scope: "nextweek", label: cuWeekRangeLabel("due next week", nw) };
  }
  if (f.dueWeek && st.thisWeek) {
    const tw = st.thisWeek;
    return { estimateMs: tw.estimateMs, spentMs: tw.spentMs, tasks: Array.isArray(tw.tasks) ? tw.tasks : [], deadlineTasks: Array.isArray(tw.deadlineTasks) ? tw.deadlineTasks : [], trackedTasks: Array.isArray(tw.trackedTasks) ? tw.trackedTasks : [], scope: "week", label: cuWeekRangeLabel("this week", tw) };
  }
  // Tomorrow is its own one-day query (see cuTomorrowView) so multi-day tasks
  // contribute tomorrow's share, the same way the Today card works.
  // Nothing ticked under Due = today (the same tasks and numbers as the Today card).
  return { estimateMs: st.estimateMs, spentMs: st.spentMs, tasks: Array.isArray(st.tasks) ? st.tasks : [], deadlineTasks: Array.isArray(st.deadlineTasks) ? st.deadlineTasks : [], trackedTasks: Array.isArray(st.trackedTasks) ? st.trackedTasks : [], scope: "today" };
}

// List-only refine predicate. "Deadline crossed" = not done AND due date on a
// day BEFORE today (day-floor compare, mirrors options.js) so tasks due today
// never count. Status/Priority are OR within a group, AND across groups.
// `t.priority` is a lower-case name ("" → treated as "none").
// Filter › Assigned to: "Only me" = I'm the task's one assignee; "Shared with
// others" = someone else is on it too (or only someone else). Both or neither
// ticked = everything. A row without its assignees can't be told: kept.
function cuAssignPass(f, t) {
  if (!f.onlyMe === !f.sharedTasks) return true;
  const list = t && Array.isArray(t.assignees) ? t.assignees : null;
  if (!list) return true;
  const me = String(state && state.clickup && state.clickup.user && state.clickup.user.id || "");
  const ids = list.map((a) => String(a && typeof a === "object" ? a.id : a));
  const others = me ? ids.filter((x) => x !== me).length : Math.max(0, ids.length - 1);
  const solo = (me ? ids.includes(me) : ids.length > 0) && others === 0;
  return f.onlyMe ? solo : !solo;
}
// Your colours (task-notes.js 🎨) in the Filter: cuFilter.colors holds the ticked
// colour ids and "none" (tasks with no colour); a row passes when its colour (or
// "none") is ticked. Nothing ticked = every task.
function cuColorPass(f, t) {
  const cs = Array.isArray(f.colors) ? f.colors : [];
  if (!cs.length) return true;
  const c = window.PcmTaskNotes && window.PcmTaskNotes.colorOf ? window.PcmTaskNotes.colorOf(cuId(t)) : null;
  return cs.includes(c ? c.id : "none");
}
function cuRefinePredicate(f) {
  const todayStart = new Date().setHours(0, 0, 0, 0);
  const statuses = Array.isArray(f.statuses) ? f.statuses : [];
  const priorities = Array.isArray(f.priorities) ? f.priorities : [];
  return (t) => {
    if (f.missingEst && Number(t.estimateMs)) return false;
    if (f.missingDue && Number(t.dueDateMs)) return false;
    if (f.waitingOthers && !cuWaitFor(t)) return false;
    if (!cuAssignPass(f, t)) return false;
    if (f.hasTracked && !(Number(t.spentMs) > 0)) return false;
    if (f.deadlineCrossed) {
      if (t.done) return false;
      const d = Number(t.dueDateMs) || 0;
      if (!d || new Date(d).setHours(0, 0, 0, 0) >= todayStart) return false;
    }
    if (statuses.length && !statuses.includes(String(t.status || "").toLowerCase())) return false;
    if (priorities.length && !priorities.includes(String(t.priority || "").toLowerCase() || "none")) return false;
    if (!cuColorPass(f, t)) return false;
    return true;
  };
}

// Union the Status + Priority values present across every scope's row lists, so
// the dropdown offers exactly what the fetched tasks actually carry (custom
// statuses included). Status names are lower-cased; a blank priority → "none".


// ---------- "Deadline crossed" data ----------
// Overdue tasks are never inside the Due selection (a task due today can't be
// overdue), so this filter has its own source: CLICKUP_OVERDUE = every task
// assigned to you, due before today, not complete - across all dates.
let cuOverdueCache = { status: "", data: null, at: 0 };
function cuOverdueView() {
  const c = cuOverdueCache;
  if (!c.status || (c.status !== "loading" && Date.now() - c.at > 5 * 60000)) cuFetchOverdue();
  if (c.data) return { ...c.data, scope: "overdue", label: "overdue · all dates" };
  return { estimateMs: 0, spentMs: 0, tasks: [], deadlineTasks: [], trackedTasks: [], scope: "overdue",
    label: "overdue" + (c.status === "error" ? " (couldn't load)" : " (loading…)"), loading: c.status !== "error" };
}
async function cuFetchOverdue() {
  if (cuOverdueCache.status === "loading") return;
  cuOverdueCache = { ...cuOverdueCache, status: "loading" };
  let res = null;
  try { res = await send({ type: "CLICKUP_OVERDUE" }, 30000); } catch (e) { res = null; }
  cuOverdueCache = res && res.ok && res.data
    ? { status: "ready", data: res.data, at: Date.now() }
    : { status: "error", data: cuOverdueCache.data, at: Date.now() };
  renderClickup(); renderCuFilterMenu();
}
// ---------- Custom due date / date range ----------
// "Custom date / range" in the Due group: one day (From only) or From..To. The
// tasks come from the background's cached CLICKUP_FILTER range fetch (same as
// the options Explore card) and are kept only when their DUE date is inside.
function cuParseDay(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ""));
  return m ? new Date(+m[1], +m[2] - 1, +m[3]).getTime() : 0;
}
// Due › Previous week / This month / Next month / Previous month: fixed ranges,
// fetched only when ticked (like Custom). Weeks follow "A week runs" (ClickUp
// setup), as This week and Next week do. "Dates by" (due / start / both) applies to every range.
const CU_PRESET_KEYS = ["duePrevWeek", "dueThisMonth", "dueNextMonth", "duePrevMonth"];
function cuPresetRange(f) {
  const now = new Date(), y = now.getFullYear(), m = now.getMonth(), d = now.getDate();
  const span = (a, b, label) => ({ fromTs: a.getTime(), toTs: b.getTime(), label });
  const week = (off, label) => { const w = cuWeekOf(new Date(y, m, d + off * 7).getTime()); return span(new Date(w.start), new Date(new Date(w.end).setHours(23, 59, 59, 999)), label); };
  if (f.duePrevWeek) return week(-1, "previous week");
  const k = f.dueThisMonth ? 0 : f.dueNextMonth ? 1 : f.duePrevMonth ? -1 : null;
  if (k === null) {
    // This week / Next week by start date (or both).
    if (f.dateBasis !== "start" && f.dateBasis !== "both") return null;
    if (f.dueNextWeek) return week(1, "next week");
    if (f.dueWeek) return week(0, "this week");
    return null;
  }
  const a = new Date(y, m + k, 1), b = new Date(y, m + k + 1, 0, 23, 59, 59, 999);
  return span(a, b, (k === 0 ? "this month" : k === 1 ? "next month" : "previous month") + " (" + a.toLocaleDateString(undefined, { month: "long" }) + ")");
}
const cuBasis = (f) => (f && (f.dateBasis === "start" || f.dateBasis === "both") ? f.dateBasis : "due");
const cuIsMonth = (f) => !!(f && (f.dueThisMonth || f.dueNextMonth || f.duePrevMonth));
function cuCustomRange(f) {
  const basis = cuBasis(f);
  if (f.dueCustom) {
    let a = cuParseDay(f.customFrom);
    if (!a) return null;
    let b = cuParseDay(f.customTo) || a;
    if (b < a) { const t = a; a = b; b = t; }
    const end = new Date(b); end.setHours(23, 59, 59, 999);
    return { fromTs: a, toTs: end.getTime(), basis };
  }
  const p = cuPresetRange(f);
  return p ? { ...p, basis } : null;
}
function cuCustomLabel(r) {
  const fmt = (t) => new Date(t).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  const same = new Date(r.fromTs).toDateString() === new Date(r.toTs).toDateString();
  const word = r.basis === "start" ? "starting" : r.basis === "both" ? "starting and due" : "due";
  return word + " " + (r.label || (same ? fmt(r.fromTs) : fmt(r.fromTs) + " – " + fmt(r.toTs)));
}
let cuCustomCache = { key: "", status: "", data: null, at: 0 }; // status: loading | ready | error
function cuOverdueInvalidate() { if (cuOverdueCache.status !== "loading") cuOverdueCache.at = 0; }
function cuCustomOnReady() { renderClickup(); renderCuFilterMenu(); }
// "Due tomorrow" asks ClickUp for that single day, exactly like the Today card
// does for today. That way a task that merely RUNS THROUGH tomorrow (the
// recurring Extra Task, or anything starting tomorrow and due later) brings
// tomorrow's share of its estimate with it.
let cuTomorrowCache = { key: "", status: "", data: null, at: 0 };
function cuTomorrowRange() {
  const s = new Date();
  s.setDate(s.getDate() + 1);
  s.setHours(0, 0, 0, 0);
  const e = new Date(s);
  e.setHours(23, 59, 59, 999);
  return { fromTs: s.getTime(), toTs: e.getTime() };
}
function cuTomorrowInvalidate() { if (cuTomorrowCache.status !== "loading") cuTomorrowCache.at = 0; }
async function cuFetchTomorrow(r, key) {
  const keep = cuTomorrowCache.key === key ? cuTomorrowCache.data : null;
  cuTomorrowCache = { key, status: "loading", data: keep, at: cuTomorrowCache.at };
  let res = null;
  for (let i = 0; i < 20; i++) {
    try { res = await send({ type: "CLICKUP_FILTER", fromTs: r.fromTs, toTs: r.toTs, assigneeIds: [] }, 20000); } catch (e) { res = null; }
    if (cuTomorrowCache.key !== key) return;
    if (!res || !res.ok || res.data) break;
    await new Promise((z) => setTimeout(z, 2000));
  }
  if (cuTomorrowCache.key !== key) return;
  if (!res || !res.ok || !res.data) {
    cuTomorrowCache = { key, status: "error", data: keep, at: Date.now() };
    cuCustomOnReady();
    return;
  }
  const d = res.data;
  const inDay = (t) => { const x = Number(t && t.dueDateMs) || 0; return x >= r.fromTs && x <= r.toTs; };
  const tasks = (Array.isArray(d.tasks) ? d.tasks : []).filter(inDay);
  // Configured tasks are already this day's share - never filter them by due date.
  const deadlineTasks = Array.isArray(d.deadlineTasks) ? d.deadlineTasks : [];
  const sum = (a, k) => a.reduce((n, t) => n + (Number(t && t[k]) || 0), 0);
  cuTomorrowCache = { key, status: "ready", at: Date.now(), data: {
    estimateMs: sum(tasks, "estimateMs") + sum(deadlineTasks, "dayEstimateMs"),
    spentMs: Math.max(Number(d.spentMs) || 0, sum(tasks, "spentMs") + sum(deadlineTasks, "spentMs")),
    tasks, deadlineTasks, trackedTasks: cuOtherTracked(d, tasks),
  } };
  cuCustomOnReady();
}
function cuTomorrowView(st) {
  // The background keeps tomorrow's bundle in state (refreshClickupImpl ->
  // buildDay), so the card paints from it instantly. Asking ClickUp on every
  // popup open is what made this flash "0m · loading…" for a couple of seconds.
  {
    const r0 = cuTomorrowRange();
    const b = st && st.tomorrow;
    if (b && Number(b.fromTs) === r0.fromTs && Number(b.toTs) === r0.toTs) {
      return { estimateMs: Number(b.estimateMs) || 0, spentMs: Number(b.spentMs) || 0,
        tasks: Array.isArray(b.tasks) ? b.tasks : [],
        deadlineTasks: Array.isArray(b.deadlineTasks) ? b.deadlineTasks : [],
        trackedTasks: Array.isArray(b.trackedTasks) ? b.trackedTasks : [], scope: "tomorrow" };
    }
  }
  // No bundle yet (first refresh after an update, or midnight rolled over
  // between refreshes): ask for that single day directly, just this once.
  const r = cuTomorrowRange();
  const key = r.fromTs + "-" + r.toTs;
  const c = cuTomorrowCache;
  const stale = c.key === key && c.status === "ready" && Date.now() - c.at > 5 * 60000;
  if (c.key !== key || stale) cuFetchTomorrow(r, key);
  if (c.key === key && c.data) return { ...c.data, scope: "tomorrow" };
  return { estimateMs: 0, spentMs: 0, tasks: [], deadlineTasks: [], trackedTasks: [], scope: "tomorrow",
    label: "due tomorrow" + (c.status === "error" ? " (couldn't load)" : " (loading…)"), loading: c.status !== "error" };
}

// Days picked one by one in the calendar (customDays): one read for their span,
// shown only for those days - the list, the totals, Export and Plan with AI.
function cuPickedDays(f) {
  const d = f && Array.isArray(f.customDays) ? f.customDays : [];
  return d.length > 1 && f.dueCustom && d[0] === f.customFrom && d[d.length - 1] === (f.customTo || f.customFrom) ? d : null;
}
function cuPickDaysView(v, f) {
  const days = cuPickedDays(f);
  if (!v || !days) return v;
  const set = new Set(days);
  const dayOf = (ms) => { const x = new Date(Number(ms)); return x.getFullYear() + "-" + String(x.getMonth() + 1).padStart(2, "0") + "-" + String(x.getDate()).padStart(2, "0"); };
  const keep = (t) => t && Number(t.dueDateMs) > 0 && set.has(dayOf(t.dueDateMs));
  const tasks = (v.tasks || []).filter(keep), tracked = (v.trackedTasks || []).filter(keep);
  const sum = (k) => tasks.reduce((n, t) => n + (Number(t[k]) || 0), 0);
  return { ...v, tasks, trackedTasks: tracked, deadlineTasks: [], estimateMs: sum("estimateMs"), spentMs: sum("spentMs"), taskCount: tasks.length,
    noEstimateCount: tasks.filter((t) => !Number(t.estimateMs)).length, label: days.length + " picked days" + (v.loading ? " (loading\u2026)" : "") };
}
function cuCustomView(f, state) {
  const r = cuCustomRange(f);
  if (!r) return null;
  // Built once by the background for the saved filter (every page + the badge
  // read the same bundle, so they fill in together).
  const sb = state && state.custom;
  if (sb && sb.fromTs === r.fromTs && sb.toTs === r.toTs && (sb.basis || "due") === r.basis) {
    // Shown from what was saved: say how old it is (it's refreshed behind it).
    const mins = sb.at ? Math.round((Date.now() - sb.at) / 60000) : 0;
    return { ...sb, scope: "custom", label: cuCustomLabel(r) + (mins >= 3 ? " \u00b7 updated " + (mins < 60 ? mins + "m" : Math.round(mins / 60) + "h") + " ago" : "") };
  }
  const key = r.fromTs + "-" + r.toTs;
  const label = cuCustomLabel(r);
  // By start date (or both): only the background builds it (it needs the open
  // tasks list) - wait for it.
  if (r.basis !== "due") return { estimateMs: 0, spentMs: 0, tasks: [], deadlineTasks: [], trackedTasks: [], scope: "custom", label: label + " (loading…)", loading: true };
  const c = cuCustomCache;
  const stale = c.key === key && c.status === "ready" && Date.now() - c.at > 5 * 60000;
  if (c.key !== key || stale) cuFetchCustom(r, key); // refresh in the background
  if (c.key === key && c.data) return { ...c.data, scope: "custom", label };
  const st = cuCustomCache.status;
  return { estimateMs: 0, spentMs: 0, tasks: [], deadlineTasks: [], trackedTasks: [], scope: "custom",
    label: label + (st === "error" ? " (couldn't load)" : " (loading…)"), loading: st !== "error" };
}
async function cuFetchCustom(r, key) {
  const keep = cuCustomCache.key === key ? cuCustomCache.data : null;
  cuCustomCache = { key, status: "loading", data: keep, at: cuCustomCache.at };
  let res = null;
  for (let i = 0; i < 45; i++) {
    try { res = await send({ type: "CLICKUP_FILTER", fromTs: r.fromTs, toTs: r.toTs, assigneeIds: [] }, 20000); } catch (e) { res = null; }
    if (cuCustomCache.key !== key) return; // a newer range was picked
    if (!res || !res.ok || res.data) break;
    await new Promise((z) => setTimeout(z, 2000));
  }
  if (cuCustomCache.key !== key) return;
  if (!res || !res.ok || !res.data) {
    cuCustomCache = { key, status: "error", data: keep, at: Date.now() };
    cuCustomOnReady();
    return;
  }
  const d = res.data;
  // Strictly due-bounded: a task counts only when its DUE date is in the range.
  const inRange = (t) => { const x = Number(t && t.dueDateMs) || 0; return x >= r.fromTs && x <= r.toTs; };
  const tasks = (Array.isArray(d.tasks) ? d.tasks : []).filter(inRange);
  // Configured tasks already hold this range's share - don't due-filter them.
  const deadlineTasks = Array.isArray(d.deadlineTasks) ? d.deadlineTasks : [];
  const sum = (a, k) => a.reduce((n, t) => n + (Number(t && t[k]) || 0), 0);
  cuCustomCache = { key, status: "ready", at: Date.now(), data: {
    estimateMs: sum(tasks, "estimateMs") + sum(deadlineTasks, "dayEstimateMs"),
    spentMs: Math.max(Number(d.spentMs) || 0, sum(tasks, "spentMs") + sum(deadlineTasks, "spentMs")),
    tasks, deadlineTasks, trackedTasks: cuOtherTracked(d, tasks),
  } };
  cuCustomOnReady();
}
function cuAvailableFacets(st) {
  st = st || {};
  const statuses = new Set();
  const priorities = new Set();
  const clients = new Set();
  const scan = (arr) => {
    for (const t of (Array.isArray(arr) ? arr : [])) {
      if (!t) continue;
      const s = String(t.status || "").toLowerCase().trim();
      if (s) statuses.add(s);
      if ("priority" in t) priorities.add(String(t.priority || "").toLowerCase().trim() || "none");
      const c = String(t.client || "").trim();
      if (c) clients.add(c);
    }
  };
  scan(st.tasks); scan(st.deadlineTasks); scan(st.trackedTasks);
  const tf = st.todayFilter || {};
  scan(tf.tasks); scan(tf.deadlineTasks); scan(tf.trackedTasks);
  const wk = st.weekly || {};
  for (const d of (Array.isArray(wk.perDay) ? wk.perDay : [])) { scan(d.tasks); scan(d.trackedTasks); }
  const tm = st.tomorrow || {};
  scan(tm.tasks); scan(tm.deadlineTasks); scan(tm.trackedTasks);
  const nw = st.nextWeek || {};
  scan(nw.tasks); scan(nw.deadlineTasks); scan(nw.trackedTasks);
  const tw = st.thisWeek || {};
  scan(tw.tasks); scan(tw.deadlineTasks); scan(tw.trackedTasks);
  if (cuCustomCache.data) { scan(cuCustomCache.data.tasks); scan(cuCustomCache.data.deadlineTasks); }
  if (cuOverdueCache.data) scan(cuOverdueCache.data.tasks);
  // Every client you have open tasks for (any date - the saved list Insights keeps), not
  // only the ones with something due in the dates loaded. One per client (spelling
  // differences merged; the tasks in view win).
  for (const c of cuMyClientsPopup) clients.add(c);
  const ck = (n) => String(n).toLowerCase().replace(/[^a-z0-9]+/g, "") || String(n);
  const byKey = new Map();
  for (const c of clients) if (!byKey.has(ck(c))) byKey.set(ck(c), c);
  return { statuses: Array.from(statuses).sort(), priorities: CU_PRIORITY_ORDER.filter((p) => priorities.has(p)), clients: Array.from(byKey.values()).sort((a, b) => a.replace(/^[^a-z0-9]+/i, "").localeCompare(b.replace(/^[^a-z0-9]+/i, ""))) };
}
var cuMyClientsPopup = [];
try {
  chrome.storage.local.get("insOpenCache").then((g) => {
    const rows = (g && g.insOpenCache && Array.isArray(g.insOpenCache.tasks)) ? g.insOpenCache.tasks : [];
    cuMyClientsPopup = [...new Set(rows.map((t) => String((t && t.client) || "").trim()).filter((c) => c && !/^(extra tasks?|daily tracking)$/i.test(c.replace(/^[^a-z0-9]+/i, ""))))];
  }).catch(() => {});
} catch (e) {}

// The section under the task list: time you tracked in the period on tasks
// that aren't in the list (due another day, no due date, or someone else's).
// It used to say "Tracked · no dates", which was wrong for most of them.
const CU_OTHER_TRACKED_TIP = "Tasks you tracked time on in this period that aren't in the list above: due on another day, no due date, or assigned to someone else. Their time is already counted in your Tracked total.";
function cuOtherTrackedLabel(scope) {
  return "Other tasks you tracked " + ({ today: "today", extended: "today", tomorrow: "tomorrow", week: "this week", nextweek: "next week" }[scope] || "in this range");
}
const CU_SCOPE_LABEL = { today: "due today", tomorrow: "due tomorrow", week: "this week", nextweek: "due next week", extended: "active today" };
function cuActiveFilterCount(f) {
  return CU_FILTER_KEYS.reduce((n, k) => n + (k !== "manualOrder" && f[k] ? 1 : 0), 0)
    + (Array.isArray(f.statuses) ? f.statuses.length : 0)
    + (Array.isArray(f.priorities) ? f.priorities.length : 0)
    + (Array.isArray(f.clients) ? f.clients.length : 0)
    + (Array.isArray(f.colors) ? f.colors.length : 0);
}

// ---------- Custom (drag) task order ----------
// With "Custom order" on, task rows carry a drag handle and can be dropped into
// any arrangement. The order is remembered PER date scope and PER section, so
// "custom + due today" and "custom + due next week" keep independent layouts.
// It is stored as a global ranking of task ids, so it also orders the
// grouped-by-client view and survives the refine filters. Shape:
//   { [scope]: { main:[ids], deadline:[ids], tracked:[ids] } }
// Persisted to chrome.storage.local.cuManualOrder, which the storage listener
// mirrors to the other pages and background.js backs up to Drive.
let cuManualOrder = {};
let cuActiveScope = "extended";
let cuDragging = false;
let cuDragEl = null;
let cuDragSection = null;
let cuDropTarget = null;
let cuDropAfter = false;
let cuRevokeDraggable = null;

function cuOrderFor(scope, section) {
  const s = cuManualOrder && cuManualOrder[scope];
  const arr = s && s[section];
  // null -> sortByPriority keeps the priority order (the starting point before
  // the user has dragged anything in this scope).
  return Array.isArray(arr) ? arr : null;
}
function cuSetOrder(scope, section, ids) {
  if (!scope) return;
  if (!cuManualOrder || typeof cuManualOrder !== "object") cuManualOrder = {};
  if (!cuManualOrder[scope] || typeof cuManualOrder[scope] !== "object") cuManualOrder[scope] = {};
  const vis = new Set(ids), q = (ids || []).slice(); // rows a filter hides keep their place
  cuManualOrder[scope][section] = (cuManualOrder[scope][section] || []).map((id) => (vis.has(id) ? q.shift() : id)).concat(q);
  chrome.storage.local.set({ cuManualOrder });
}
// Add the drag handle + identity dataset to a top-level row. Subtasks trail
// their parent automatically, so they are never independently draggable.
function cuDecorateRow(row, t, section, canDrag, group) {
  if (!canDrag || (t && t.isSubtask)) return;
  row.dataset.cuSection = section;
  // Grouped-by-client lists: a row only moves within its own client's group.
  row.dataset.cuGroup = group || "";
  row.dataset.cuId = cuId(t);
  row.classList.add("cu-draggable");
  const h = document.createElement("span");
  h.className = "cu-drag";
  h.textContent = "⠿";
  h.title = "Drag to reorder";
  h.setAttribute("aria-hidden", "true");
  row.insertBefore(h, row.firstChild);
}
function cuClearDropMarks(container) {
  const marked = container.querySelectorAll(".cu-drop-before, .cu-drop-after");
  for (const el of marked) el.classList.remove("cu-drop-before", "cu-drop-after");
}
// Turn the current drop into a saved id order for its section. Base order is the
// rows' current DOM order (priority or a prior manual order); the dragged id is
// lifted out and re-inserted next to the drop target.
function cuCommitDrag(container) {
  if (!cuDragEl || !cuDropTarget || cuDropTarget === cuDragEl) return;
  const section = cuDragSection;
  const rows = Array.prototype.filter.call(
    container.querySelectorAll(".cu-task.cu-draggable"),
    (r) => r.dataset.cuSection === section
  );
  const dragId = cuDragEl.dataset.cuId;
  const targetId = cuDropTarget.dataset.cuId;
  const ids = rows.map((r) => r.dataset.cuId).filter((id) => id !== dragId);
  let idx = ids.indexOf(targetId);
  if (idx < 0) idx = ids.length; else if (cuDropAfter) idx += 1;
  ids.splice(idx, 0, dragId);
  cuSetOrder(cuActiveScope, section, ids);
}
// One-time delegated wiring on the persistent list container. Rows are rebuilt
// on every render, so every handler lives on the container and reads datasets.
function cuSetupDrag(container) {
  if (!container || container.dataset.cuDragWired === "1") return;
  container.dataset.cuDragWired = "1";
  // Arm dragging only from the handle: make the row draggable on mousedown and
  // revoke it the moment the mouse is released without a drag.
  container.addEventListener("mousedown", (e) => {
    const h = e.target && e.target.closest && e.target.closest(".cu-drag");
    const row = h && h.closest(".cu-task.cu-draggable");
    if (!row) return;
    row.draggable = true;
    if (cuRevokeDraggable) cuRevokeDraggable();
    const revoke = () => {
      row.draggable = false;
      document.removeEventListener("mouseup", revoke);
      if (cuRevokeDraggable === revoke) cuRevokeDraggable = null;
    };
    cuRevokeDraggable = revoke;
    document.addEventListener("mouseup", revoke);
  });
  container.addEventListener("dragstart", (e) => {
    const row = e.target && e.target.closest && e.target.closest(".cu-task.cu-draggable");
    // Only our armed handle-drags count; a native link drag leaves row.draggable false.
    if (!row || !row.draggable) return;
    cuDragging = true;
    cuDragEl = row;
    cuDragSection = row.dataset.cuSection || null;
    cuDropTarget = null;
    cuDropAfter = false;
    row.classList.add("cu-dragging");
    try {
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("text/plain", row.dataset.cuId || "");
    } catch (_) {}
  });
  container.addEventListener("dragover", (e) => {
    if (!cuDragging) return;
    const target = e.target && e.target.closest && e.target.closest(".cu-task.cu-draggable");
    // Confine reordering to within the section the drag started in.
    if (!target || target === cuDragEl || target.dataset.cuSection !== cuDragSection || (target.dataset.cuGroup || "") !== (cuDragEl.dataset.cuGroup || "")) {
      cuClearDropMarks(container);
      cuDropTarget = null;
      return;
    }
    e.preventDefault();
    try { e.dataTransfer.dropEffect = "move"; } catch (_) {}
    const rect = target.getBoundingClientRect();
    const after = (e.clientY - rect.top) > rect.height / 2;
    cuClearDropMarks(container);
    target.classList.add(after ? "cu-drop-after" : "cu-drop-before");
    cuDropTarget = target;
    cuDropAfter = after;
  });
  container.addEventListener("drop", (e) => {
    if (!cuDragging) return;
    e.preventDefault();
    cuCommitDrag(container);
  });
  container.addEventListener("dragend", () => {
    if (cuDragEl) { cuDragEl.classList.remove("cu-dragging"); cuDragEl.draggable = false; }
    cuClearDropMarks(container);
    if (cuRevokeDraggable) cuRevokeDraggable();
    cuDragging = false;
    cuDragEl = null;
    cuDragSection = null;
    cuDropTarget = null;
    cuDropAfter = false;
    // A scheduled refresh may have been deferred while dragging, and the commit
    // above changed the saved order; redraw now.
    if (cuRenderPending) { cuRenderPending = false; renderClickup(); }
  });
}

// Popup / side panel: the day's numbers in one card, the task list in its own
// card below (one big card read as a wall). The filter buttons go with the list.
// Everything keeps its id, so the code that fills it doesn't notice.
(function splitTasksCard() {
  const stats = document.getElementById("statsCard");
  if (!stats || document.getElementById("tasksCard")) return;
  const card = document.createElement("div");
  card.className = "card"; card.id = "tasksCard"; card.style.display = stats.style.display;
  const title = document.createElement("div"); title.className = "card-title";
  const lab = document.createElement("span"); lab.textContent = "Tasks";
  const sp = document.createElement("span"); sp.className = "spacer";
  title.append(lab, sp);
  const st = stats.querySelector(".card-title");
  if (st) for (const el of [...st.children]) if (el.id === "cuClientWrap" || el.id === "cuRefresh" || (el.classList.contains("cu-filter") && el.querySelector("#cuFilterBtn"))) title.appendChild(el);
  card.appendChild(title);
  for (const id of ["cuNow", "ltBox", "cuTaskList"]) { const el = document.getElementById(id); if (el) card.appendChild(el); }
  stats.after(card);
  // its header holds "+ New task" now (local-tasks.js): draw that again
  try { if (window.PcmLocalTasks && window.PcmLocalTasks.repaint) window.PcmLocalTasks.repaint(); } catch (e) {}
  // shown and hidden with the day card
  new MutationObserver(() => { if (card.style.display !== stats.style.display) card.style.display = stats.style.display; }).observe(stats, { attributes: true, attributeFilter: ["style"] });
})();

// A background refresh (the 60-second timer sync, the 5-minute ClickUp check, an
// account status) used to rebuild every task row even when nothing had changed -
// the popup / side panel flickered about once a minute while a timer ran. Like
// the Options page (cuPaintSig): an automatic redraw that would draw the same
// thing is skipped. Anything you do yourself always redraws (and resets this).
let cuAutoPaintP = false, cuLastSigP = "";
function cuPaintSigP() {
  try {
    return JSON.stringify(state.clickup, (k, v) => (k === "at" || k === "membersAt" || k === "errorAt" ? undefined : v)) + "|" +
      JSON.stringify(cuFilter) + "|" + new Date().toDateString();
  } catch (e) { return ""; }
}
function renderClickup() {
  if (cuEstEditing || cuDragging) { cuRenderPending = true; return; }
  const sigP = cuAutoPaintP ? cuPaintSigP() : "";
  if (sigP && sigP === cuLastSigP && $("cuTaskList") && $("cuTaskList").childElementCount) return;
  cuLastSigP = sigP;
  try { cuPaintDayBar(); } catch (e) {}
  const cu = state.clickup || {};
  const statsCard = $("statsCard");
  const filterCard = $("filterCard");
  const setup = $("clickupSetup");
  if (!cu.configured) {
    if (statsCard) statsCard.style.display = "none";
    if (filterCard) filterCard.style.display = "none";
    $("weekCard").style.display = "none";
    if (setup) setup.style.display = "block";
    return;
  }
  if (setup) setup.style.display = "none";
  if (statsCard) statsCard.style.display = "block";
  if (filterCard) filterCard.style.display = "block";

  const st = cu.state || null;
  renderClickupTimer(st);
  renderNowTracking();
  // The upper (today) card mirrors the Filter dropdown. The headline estimate +
  // tracked bars follow the WIDEST checked DATE scope (resolveCuFilterView);
  // nothing checked keeps the previous default (extended "active today" =
  // state.todayFilter). Refine boxes (missingEst/deadlineCrossed) only narrow the
  // task LIST below - they never move these bars or the toolbar badge.
  const view = resolveCuFilterView(st || {}, cuFilter);
  // The custom-order layer is keyed by the active date scope, so a drag in
  // "due today" is remembered separately from "due next week".
  cuActiveScope = view.scope || "extended";
  const dailyTargetMs = st && Number(st.targetMs) > 0 ? Number(st.targetMs) : (Number(cu.targetHours) || 0) * 3600000;
  const targetMs = view.scope === "plan" ? dailyTargetMs : cuScopeTargetMs(st && Number(st.fullTargetMs) > 0 ? Number(st.fullTargetMs) : dailyTargetMs, st, cuFilter);
  if (window.PcmPlanDay) { const sc = $("statsCard"); window.PcmPlanDay.paintBanner(sc && sc.querySelector(".card-title"), "cuPlanDayBar"); }
  const estMs = Number(view.estimateMs) || 0;
  const spentTot = Number(view.spentMs) || 0;

  if (st && window.pcmCountTo) window.pcmCountTo($("cuTotal"), "cuTotal", estMs, fmtDur);
  else $("cuTotal").textContent = st ? fmtDur(estMs) : "-";
  $("cuTarget").textContent = targetMs > 0 ? "/ " + fmtDur(targetMs) : "";
  // Drafts for these dates, beside the total (they count once created).
  const drView = cuDraftsIn(cuViewRange(st, cuFilter));
  { const tg = $("cuTarget"); const old = tg && tg.parentNode.querySelector(".wk-draftest"); if (old) old.remove(); if (tg && drView.n) tg.after(cuDraftChip(drView)); }

  const fill = $("cuFill");
  const pct = targetMs > 0 ? Math.min(100, Math.round((estMs / targetMs) * 100)) : 0;
  fill.style.width = pct + "%";
  const met = targetMs > 0 && estMs >= targetMs;
  fill.className = "cu-fill" + (met ? " met" : "");
  $("cuEstVal").textContent = st ? fmtDur(estMs) + (targetMs > 0 ? " / " + fmtDur(targetMs) : "") : "-";
  // Wider-than-today dates: today's own estimate, like the tracked chip below.
  const todayEstMs = cuTodayEstimate(st, view, cuFilter);
  const estChip = $("cuEstToday");
  if (estChip) {
    estChip.hidden = !(todayEstMs > 0);
    estChip.textContent = todayEstMs > 0 ? fmtDur(todayEstMs) + " today" : "";
    estChip.title = CU_TODAY_EST_TIP;
  }
  fill.innerHTML = "";
  if (todayEstMs > 0 && todayEstMs <= estMs && cuViewHasToday(st, view, cuFilter)) {
    const seg = document.createElement("div");
    seg.className = "cu-today-seg";
    seg.style.width = Math.min(100, Math.round((todayEstMs / estMs) * 100)) + "%";
    seg.title = CU_TODAY_EST_TIP;
    fill.appendChild(seg);
  }
  if (fill.parentElement) fill.parentElement.title = todayEstMs > 0 ? CU_TODAY_EST_TIP : "";

  const trk = $("cuFillTrk");
  // Today's whole total (not narrowed to some clients) goes on with the running
  // timer between refreshes, like the "today" pills.
  const liveOn = !!st && view.scope === "today" && !(cuFilter.clients && cuFilter.clients.length);
  const trkShown = () => spentTot + (liveOn ? cuLiveSinceRefresh(st) : 0);
  const trkPct = targetMs > 0 ? Math.min(100, Math.round((trkShown() / targetMs) * 100)) : 0;
  trk.style.width = trkPct + "%";
  const trkMet = targetMs > 0 && trkShown() >= targetMs;
  trk.className = "cu-fill trk" + (trkMet ? " met" : "");
  $("cuTrkVal").textContent = st ? fmtDur(trkShown()) + (targetMs > 0 ? " / " + fmtDur(targetMs) : "") : "-";
  cuLiveCardTick = liveOn ? () => {
    const s = trkShown();
    $("cuTrkVal").textContent = fmtDur(s) + (targetMs > 0 ? " / " + fmtDur(targetMs) : "");
    trk.style.width = (targetMs > 0 ? Math.min(100, Math.round((s / targetMs) * 100)) : 0) + "%";
  } : null;
  // Wider-than-today scopes get today's own figure too, so a cumulative-looking
  // bar (Deadline crossed) can't be read as today's work. The Today card's bar is
  // already today's, so the chip stays hidden there.
  const todayTrkMs = cuTodayTracked(st, view);
  const trkChip = $("cuTrkToday");
  if (trkChip) {
    trkChip.hidden = !(todayTrkMs > 0);
    trkChip.textContent = todayTrkMs > 0 ? fmtDur(todayTrkMs) + " today" : "";
    trkChip.title = CU_TODAY_TIP;
  }
  trk.innerHTML = "";
  if (todayTrkMs > 0 && todayTrkMs <= spentTot) {
    // Today's share of the fill, drawn inside the bar. Only when today is part of
    // the bar's own total (a due-tomorrow or custom-range filter can be disjoint).
    const seg = document.createElement("div");
    seg.className = "cu-today-seg";
    seg.style.width = Math.min(100, Math.round((todayTrkMs / spentTot) * 100)) + "%";
    seg.title = CU_TODAY_TIP;
    trk.appendChild(seg);
  }
  const trkBar = trk.parentElement;
  if (trkBar) trkBar.title = todayTrkMs > 0 ? CU_TODAY_TIP : "";

  const sub = $("cuSub");
  if (!st) {
    sub.className = "cu-sub";
    sub.textContent = "Loading today's estimate…";
    return;
  }
  // A 429 rate-limit is transient and self-heals on the next sync (rateLimitedUntil
  // is set ONLY on a rate-limit, never on a real failure), so treat it as a calm
  // "busy" note in muted text and keep the cached totals + task list on screen.
  // Genuine errors (bad token, network down) stay red and hide the stale list.
  const cuBusy = !!(st.error && st.rateLimitedUntil && st.errorAt && st.rateLimitedUntil >= st.errorAt);
  if (st.error && !cuBusy) {
    sub.className = "cu-sub err";
    sub.textContent = "Couldn't refresh: " + st.error + (st.at ? " · last total from " + fmtClock(st.at) : "");
    return;
  }
  sub.className = "cu-sub";
  let taskList = Array.isArray(view.tasks) ? view.tasks : [];
  let deadlineList = Array.isArray(view.deadlineTasks) ? view.deadlineTasks : [];
  let trackedList = Array.isArray(view.trackedTasks) ? view.trackedTasks : [];
  // Refine boxes narrow the visible list only (headline/bars/badge stay on the
  // date scope). deadlineCrossed = not done AND due date on a day before today;
  // rows without a due date (some week-scope rows) simply never match.
  const refineOn = cuFilter.missingEst || cuFilter.missingDue || cuFilter.waitingOthers || cuFilter.deadlineCrossed || cuFilter.hasTracked || cuFilter.onlyMe || cuFilter.sharedTasks
    || (cuFilter.statuses && cuFilter.statuses.length) || (cuFilter.priorities && cuFilter.priorities.length) || (cuFilter.colors && cuFilter.colors.length);
  if (refineOn && view.scope !== "plan") { // an applied plan is an explicit list: shown whole
    const keep = cuRefinePredicate(cuFilter);
    const todayStart = new Date().setHours(0, 0, 0, 0);
    taskList = taskList.filter(keep);
    trackedList = trackedList.filter(keep);
    deadlineList = deadlineList.filter((d) => {
      if (cuFilter.missingEst && Number(d.dayEstimateMs)) return false;
      if (cuFilter.missingDue && Number(d.dueDateMs)) return false;
      if (cuFilter.waitingOthers && !cuWaitFor(d)) return false;
      if (!cuAssignPass(cuFilter, d)) return false;
      if (cuFilter.hasTracked && !(Number(d.spentMs) > 0)) return false;
      if (cuFilter.deadlineCrossed) {
        if (d.done) return false;
        const due = Number(d.dueDateMs) || 0;
        if (!due || new Date(due).setHours(0, 0, 0, 0) >= todayStart) return false;
      }
      if (cuFilter.statuses && cuFilter.statuses.length && !cuFilter.statuses.includes(String(d.status || "").toLowerCase())) return false;
      if (cuFilter.priorities && cuFilter.priorities.length && !cuFilter.priorities.includes(String(d.priority || "").toLowerCase() || "none")) return false;
      if (!cuColorPass(cuFilter, d)) return false;
      return true;
    });
  }
  // Client filter: when >=1 client is checked, keep only those clients' rows.
  // Composes with the refine filters above; the list is then grouped by client
  // (each group carries its own est/tracked subtotal). Headline bars + badge
  // stay on the date scope - same rule as Status/Priority.
  const clientsSel = Array.isArray(cuFilter.clients) ? cuFilter.clients.filter(Boolean) : [];
  if (clientsSel.length) {
    const set = new Set(clientsSel);
    const keepC = (t) => set.has(String((t && t.client) || "").trim());
    taskList = taskList.filter(keepC);
    deadlineList = deadlineList.filter(keepC);
    trackedList = trackedList.filter(keepC);
  }
  const taskCount = taskList.length;
  const noEstimateCount = taskList.filter((t) => !Number(t.estimateMs)).length;
  const bits = [];
  if (view.scope && view.scope !== "extended") bits.push(view.label || CU_SCOPE_LABEL[view.scope]);
  bits.push(taskCount + (taskCount === 1 ? " task" : " tasks"));
  bits.push("est " + fmtDur(estMs) + (targetMs > 0 ? " / " + fmtDur(targetMs) : ""));
  if (drView.n) bits.push("+ " + (drView.ms ? fmtDur(drView.ms) + " in " : "") + drView.n + (drView.n === 1 ? " draft" : " drafts"));
  if (met) bits.push("met \u2713");
  else if (targetMs > 0 && estMs + drView.ms >= targetMs) bits.push("met \u2713 with drafts");
  else if (targetMs > 0) bits.push(fmtDur(Math.max(0, targetMs - estMs - drView.ms)) + " to go");
  if (spentTot > 0) bits.push("tracked " + fmtDur(spentTot));
  const deadlineMs = deadlineList.reduce((a, d) => a + (Number(d.dayEstimateMs) || 0), 0);
  if (deadlineMs > 0) bits.push("deadline +" + fmtDur(deadlineMs));
  if (noEstimateCount) bits.push(noEstimateCount + " w/o est");
  if (refineOn) {
    const tags = [];
    if (cuFilter.missingEst) tags.push("missing estimate");
    if (cuFilter.missingDue) tags.push("missing due date");
    if (cuFilter.waitingOthers) tags.push("waiting on others");
    if (cuFilter.onlyMe && !cuFilter.sharedTasks) tags.push("only me");
    if (cuFilter.sharedTasks && !cuFilter.onlyMe) tags.push("shared with others");
    if (cuFilter.hasTracked) tags.push("tracked");
    if (cuFilter.deadlineCrossed) tags.push("deadline crossed");
    if (cuFilter.statuses && cuFilter.statuses.length) tags.push("status: " + cuFilter.statuses.join("/"));
    if (cuFilter.priorities && cuFilter.priorities.length) tags.push("priority: " + cuFilter.priorities.join("/"));
    if (cuFilter.colors && cuFilter.colors.length) { const ls = window.PcmTaskNotes && window.PcmTaskNotes.colorLabels ? window.PcmTaskNotes.colorLabels() : []; tags.push("colour: " + cuFilter.colors.map((k) => (k === "none" ? "no colour" : ((ls.find((l) => l.id === k) || {}).name || "?"))).join("/")); }
    bits.push("filter: " + tags.join(" + "));
  }
  if (clientsSel.length) bits.push("client: " + clientsSel.join("/"));
  if (cuBusy) bits.push("ClickUp busy, refreshing");
  if (st.at) bits.push("updated " + fmtClock(st.at));
  // On screen only what isn't shown right next to it: the dates, how many tasks,
  // how many have no estimate, when it was read. The estimate and target are the
  // bars above, the clients and filter are the Clients / Filter buttons, so the
  // whole line (it ran to four lines with clients ticked) is the hover text.
  const short = [];
  if (view.scope && view.scope !== "extended") short.push(view.label || CU_SCOPE_LABEL[view.scope]);
  short.push(taskCount + (taskCount === 1 ? " task" : " tasks"));
  if (noEstimateCount) short.push(noEstimateCount + " without an estimate");
  if (cuBusy) short.push("ClickUp busy, refreshing");
  if (st.at) short.push("updated " + fmtClock(st.at));
  sub.textContent = short.join(" · ");
  sub.title = bits.join(" · ");

  // A new filter / day still loading: the rows on screen stay (faded) until the
  // new ones arrive, instead of a blank list for a moment - that was the flicker.
  const tlEl = $("cuTaskList");
  const stale = !!(view.loading && !taskList.length && !deadlineList.length && !trackedList.length && tlEl && tlEl.querySelector(".cu-task"));
  if (tlEl) tlEl.classList.toggle("cu-stale", stale);
  // Client = All: grouped by every client too (unless some task has no client - then the plain list keeps it)
  const allCl = [...new Set(taskList.concat(deadlineList, trackedList).map((t) => String((t && t.client) || "").trim()))];
  if (stale) { /* kept above */ }
  else if (clientsSel.length || (!cuClientsCleared && allCl.length && allCl.every(Boolean))) renderClickupTasksByClient(taskList, deadlineList, trackedList, view.scope, clientsSel.length ? clientsSel : allCl);
  else renderClickupTasks(taskList, deadlineList, trackedList, view.scope);
  // Click Estimated / Tracked: the tasks behind the number and why they differ.
  if (window.PcmBreakdown) {
    const bd = () => ({ label: view.label || CU_SCOPE_LABEL[view.scope] || "today", today: !view.scope || view.scope === "today" || view.scope === "extended", estMs, spentMs: spentTot, tasks: taskList, cfg: deadlineList, other: trackedList, fmt: fmtDur });
    PcmBreakdown.attach($("cuEstVal"), "est", bd);
    PcmBreakdown.attach($("cuTrkVal"), "trk", bd);
  }
  cuExportData.range = cuViewRange(st, cuFilter); // exports keep to these dates
  renderCuFilterMenu();
  renderFilter();
  renderWeekly();
}

// One-click Start/Stop timer for the auto-detected "Extra(s) Task(s)". Reads the
// live running entry (st.running) vs the detected task (st.extraTask) to decide
// the label/action. Re-wired each render so the closure always has fresh state.

// ---------- "Tracking now" strip ----------
// Shown above the task list ONLY while a ClickUp timer is running: task name
// (opens in ClickUp), live elapsed time and a Stop button. Hidden otherwise.
let cuNowTimer = null;
function renderNowTracking() {
  const el = document.getElementById("cuNow");
  if (!el) return;
  const st = (state && state.clickup && state.clickup.state) || null;
  const run = st && st.running && st.running.taskId ? st.running : null;
  if (!run) { clearInterval(cuNowTimer); el.hidden = true; el.innerHTML = ""; el.dataset.key = ""; return; }
  const key = String(run.taskId) + ":" + String(run.startMs || "");
  const old = el.querySelector(".cu-now-note");
  if (el.dataset.key === key && old) {
    // Same timer: keep the note box as is (never wipe what's being typed).
    if (document.activeElement !== old && !old.dataset.dirty) old.value = run.description || "";
    return;
  }
  clearInterval(cuNowTimer);
  el.dataset.key = key;
  el.hidden = false;
  el.innerHTML = "";
  const top = document.createElement("div");
  top.className = "cu-now-top";
  const dot = document.createElement("span");
  dot.className = "cu-now-dot";
  const lab = document.createElement("span");
  lab.className = "cu-now-lab";
  lab.textContent = "Tracking now";
  const nm = document.createElement("a");
  nm.className = "cu-now-name";
  nm.textContent = run.taskName || "(task)";
  nm.title = run.taskName || "";
  nm.href = "https://app.clickup.com/t/" + encodeURIComponent(run.taskId);
  nm.target = "_blank";
  nm.rel = "noopener";
  const time = document.createElement("span");
  time.className = "cu-now-time";
  const todayPill = document.createElement("span");
  todayPill.className = "trk-today";
  todayPill.title = CU_TRK_TODAY_TIP;
  todayPill.hidden = true;
  // This session on its own, next to the total: after a pause the timer is a new
  // entry, and showing only it ("9m") hid the 30m already tracked on the task.
  const sess = document.createElement("span");
  sess.className = "cu-now-sess";
  // The estimate is the task's: time someone else tracked on it (before it was
  // handed to you) is counted in, said on its own line with what's left - and a
  // warning when someone is tracking it at this very moment.
  const oth = document.createElement("div");
  oth.className = "cu-now-oth";
  oth.hidden = true;
  let askedFor = "";
  const tick = () => {
    if (!run.startMs) { time.textContent = ""; sess.textContent = ""; return; }
    const live = Math.max(0, Date.now() - run.startMs);
    const known = cuRunPrior.key === key;
    // The earlier time is worked out by the background for each new timer; if it
    // hasn't been for this one yet (a restart is often between full refreshes),
    // ask for it once instead of showing just this session.
    if (!known && askedFor !== key) { askedFor = key; send({ type: "TRACKER_PROGRESS" }).catch(() => {}); }
    const prior = known ? cuRunPrior.ms : 0;
    const est = known ? cuRunPrior.est : 0;
    time.textContent = fmtDur(prior + live) + (est > 0 ? " / " + fmtDur(est) : "");
    const othMs = known ? cuRunPrior.oth : 0, par = known ? cuRunPrior.par : [];
    // A parent task carries on from its subtasks' time when its estimate covers them.
    const subMs = known ? (cuRunPrior.subs || 0) : 0;
    const mineBefore = Math.max(0, prior - othMs - subMs);
    sess.textContent = !known ? "adding earlier time…" : prior > 0 ? "(" + (subMs > 0 ? fmtDur(subMs) + " subtasks + " : "") + (othMs > 0 ? fmtDur(othMs) + " others + " : "") + (mineBefore > 0 ? fmtDur(mineBefore) + " before + " : "") + fmtDur(live) + " now)" : "";
    if (run.syncing) sess.textContent = "⟳ syncing with ClickUp… " + sess.textContent; // started here or in the taskbar app; ClickUp hasn't confirmed yet
    const othBits = [];
    if (par.length) othBits.push("\u26A0 " + par.map((o) => o.name || "Someone").join(", ") + (par.length === 1 ? " is" : " are") + " tracking this task right now too");
    if (othMs > 0) othBits.push(fmtDur(othMs) + " tracked by others before you" + (est > 0 ? (prior + live < est ? " \u00b7 " + fmtDur(est - prior - live) + " left of " + fmtDur(est) : " \u00b7 estimate used up") : ""));
    oth.hidden = !othBits.length;
    oth.classList.toggle("warn", par.length > 0);
    oth.textContent = othBits.join(" \u00b7 ");
    oth.title = othMs > 0 ? "The estimate is for the whole task, so time someone else tracked on it counts too: " + fmtDur(othMs) + " by others + " + fmtDur(Math.max(0, prior - othMs)) + " earlier by you + " + fmtDur(live) + " this timer. Your daily totals count only your own time." : "";
    sess.title = !known ? "Looking up how much was tracked on this task before this timer" : prior > 0 ? (subMs > 0 ? "Includes " + fmtDur(subMs) + " tracked on its " + (cuRunPrior.subN || "") + " subtask" + (cuRunPrior.subN === 1 ? "" : "s") + " - this task's estimate covers them, so the time goes on from there. " : "") + "Tracked on this task before this timer: " + fmtDur(prior) + " · this timer: " + fmtDur(live) + " · total " + fmtDur(prior + live) : "";
    // Today's own share, when this task was also worked on an earlier day: the
    // big figure is everything ever tracked on it, which on a task that runs for
    // days (a weekly recurring one) is nothing like today's work.
    const todayMs = cuTrkTodayMs(st, { id: run.taskId }, prior + live, cuRunPrior, Date.now());
    todayPill.hidden = !(todayMs > 0);
    todayPill.textContent = todayMs > 0 ? fmtDur(todayMs) + " today" : "";
    time.title = prior
      ? "This session " + fmtDur(live) + " · earlier " + fmtDur(prior) + " (total on this task)" + (todayMs > 0 ? " · today " + fmtDur(todayMs) : "")
      : "This session";
  };
  tick();
  cuNowTick = tick;
  cuNowTimer = setInterval(tick, 15000);

  // Note = this time entry's Description in ClickUp. Saved on Enter / leaving the
  // box, so it's already on the entry before Stop, Complete or switching tasks.
  const note = document.createElement("input");
  note.type = "text";
  note.className = "cu-now-note";
  note.maxLength = 500;
  note.placeholder = "Add a note to this time entry (e.g. task completed, meeting time)";
  note.title = "Shows in the Description column of your ClickUp Timesheet. Enter to save.";
  note.value = run.description || "";
  const saved = document.createElement("span");
  saved.className = "cu-now-saved";
  let last = note.value.trim();
  let saving = null;
  const commit = () => {
    const v = note.value.trim();
    if (v === last) { delete note.dataset.dirty; return saving || Promise.resolve(); }
    saved.textContent = "Saving…";
    saving = send({ type: "CLICKUP_SET_ENTRY_NOTE", entryId: run.id || null, taskId: String(run.taskId), description: v })
      .catch((e) => ({ ok: false, error: String(e && e.message ? e.message : e) }))
      .then((r) => {
        if (r && r.ok) {
          last = v;
          delete note.dataset.dirty;
          saved.textContent = "Saved ✓";
          setTimeout(() => { if (saved.textContent === "Saved ✓") saved.textContent = ""; }, 1800);
        } else {
          saved.textContent = "Not saved";
          saved.title = (r && (r.error || r.reason)) || "";
        }
      });
    return saving;
  };
  note.oninput = () => { note.dataset.dirty = "1"; };
  note.onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); note.blur(); /* saves; a cursor left in it stopped the page from refreshing */ } };
  note.onblur = () => { commit(); };

  const stop = document.createElement("button");
  stop.type = "button";
  stop.className = "cu-now-stop";
  stop.textContent = "\u25A0 Stop";
  stop.title = "Stop the ClickUp timer";
  stop.onclick = async () => {
    stop.disabled = true;
    stop.textContent = "Stopping\u2026";
    await commit(); // note first, so it lands on this entry
    try { await sendTaskAction(String(run.taskId), "stop"); } catch (e) {}
    nowBack(); // still here = it was refused or failed
  };
  // Same action as the task row's check button: saves the note, stops the timer
  // and marks the task complete - no need to find the task in the list first.
  const done = document.createElement("button");
  done.type = "button";
  done.className = "cu-now-done";
  done.textContent = "✓ Complete";
  done.title = "Mark this task complete (stops the timer)";
  done.onclick = async () => {
    done.disabled = true;
    stop.disabled = true;
    done.textContent = "Completing…";
    await commit(); // note first, so it lands on this entry
    try { await sendTaskAction(String(run.taskId), "complete"); } catch (e) {}
    nowBack();
  };
  const nowBack = () => { stop.disabled = done.disabled = false; stop.textContent = "\u25A0 Stop"; done.textContent = "✓ Complete"; const m = cuRowMsg[String(run.taskId)]; if (m) saved.textContent = m; };
  // No Complete for the auto-detected Extra Task: it recurs Mon-Fri, and
  // completing it by mistake makes ClickUp create next week's copy early. It can
  // still be completed from its row in the task list below.
  const isExtra = !!((st.extraTask && st.extraTask.id && String(st.extraTask.id) === String(run.taskId))
    || /\bextra(?:\(s\)|s)?\s+task(?:\(s\)|s)?\b/i.test(String(run.taskName || run.name || "")));
  if (isExtra) top.append(dot, lab, nm, time, sess, todayPill, stop);
  else top.append(dot, lab, nm, time, sess, todayPill, stop, done);
  const fl = window.PcmHelp && window.PcmHelp.floatButton();
  if (fl) top.insertBefore(fl, stop);
  const noteRow = document.createElement("div");
  noteRow.className = "cu-now-noterow";
  noteRow.append(note, saved);
  el.append(top, oth, noteRow);
}


// ---------- Extra Task mode: Custom (optional note) / Meeting ----------
// The choice becomes the time entry's description in ClickUp. The controls are
// hidden while the Extra Task itself is being tracked.
function extraModeDescription() {
  const m = document.querySelector('input[name="cuXModeRadio"]:checked');
  if (m && m.value === "meeting") return "Meeting";
  const n = document.getElementById("cuXNote");
  return n ? n.value.trim() : "";
}
function showExtraMode(on) {
  const box = document.getElementById("cuXMode");
  if (box) box.style.display = on ? "" : "none";
}
// Shared with the other page (popup <-> options) via storage "cuXDraft".
function applyExtraDraft(d) {
  const mode = d && d.mode === "meeting" ? "meeting" : "custom";
  const r = document.querySelector('input[name="cuXModeRadio"][value="' + mode + '"]');
  if (r) r.checked = true;
  const n = document.getElementById("cuXNote");
  if (n) {
    if (document.activeElement !== n) n.value = (d && typeof d.note === "string") ? d.note : "";
    n.disabled = mode === "meeting";
  }
}
function saveExtraDraft() {
  const m = document.querySelector('input[name="cuXModeRadio"]:checked');
  const n = document.getElementById("cuXNote");
  const d = { mode: m && m.value === "meeting" ? "meeting" : "custom", note: n ? n.value : "" };
  try { chrome.storage.local.set({ cuXDraft: d }); } catch (e) {}
}
function resetExtraMode() {
  const d = { mode: "custom", note: "" };
  const n = document.getElementById("cuXNote");
  if (n) n.value = "";
  applyExtraDraft(d);
  try { chrome.storage.local.set({ cuXDraft: d }); } catch (e) {}
}
document.addEventListener("change", (e) => {
  if (!e.target || e.target.name !== "cuXModeRadio") return;
  const n = document.getElementById("cuXNote");
  if (n) n.disabled = e.target.value === "meeting";
  saveExtraDraft();
});
document.addEventListener("input", (e) => {
  if (e.target && e.target.id === "cuXNote") saveExtraDraft();
});
try {
  chrome.storage.local.get("cuXDraft").then(({ cuXDraft }) => applyExtraDraft(cuXDraft));
  chrome.storage.onChanged.addListener((ch, area) => {
    if (area === "local" && ch.cuXDraft) applyExtraDraft(ch.cuXDraft.newValue);
  });
} catch (e) {}


// The weekly Extra task's estimate (e.g. 7h) against what has been tracked on it
// this week: earlier days from the week summary, today from today's list, plus
// a running timer on it. Everything is already loaded - no ClickUp request.
function extraWeekUse(st) {
  const ex = st && st.extraTask;
  if (!ex || !ex.id || !(Number(ex.estimateMs) > 0)) return null;
  const id = String(ex.id), day0 = new Date().setHours(0, 0, 0, 0);
  let used = 0;
  for (const d of (st.weekly && st.weekly.perDay) || []) {
    if (!(Number(d.ts) < day0)) continue; // today comes from today's list below
    for (const r of d.tasks || []) if (r && String(r.id) === id) used += Number(r.spentMs) || 0;
  }
  let today = 0;
  for (const r of [].concat(st.deadlineTasks || [], st.tasks || [], st.trackedTasks || [])) if (r && String(r.id) === id) today = Math.max(today, Number(r.spentMs) || 0);
  used += today;
  if (st.running && String(st.running.taskId) === id && st.running.startMs) used += Math.max(0, Date.now() - Math.max(Number(st.running.startMs), Number(st.at) || 0));
  return { used, est: Number(ex.estimateMs) };
}
function paintExtraWeek(el, st) {
  if (!el) return;
  const u = extraWeekUse(st);
  if (!u) { el.hidden = true; return; }
  el.hidden = false;
  const over = u.used - u.est;
  const pct = Math.min(100, (u.used / u.est) * 100);
  el.innerHTML = "";
  const txt = document.createElement("span");
  txt.className = "xw-t";
  txt.textContent = "This week: " + fmtDur(u.used) + " of " + fmtDur(u.est) + " used · " + (over >= 60000 ? fmtDur(over) + " over" : fmtDur(Math.max(0, u.est - u.used)) + " left");
  if (over >= 60000) txt.classList.add("over");
  const bar = document.createElement("span");
  bar.className = "xw-bar";
  const fill = document.createElement("i");
  fill.style.width = pct.toFixed(1) + "%";
  if (over >= 60000) fill.className = "over";
  bar.appendChild(fill);
  el.title = "Your weekly Extra task: " + fmtDur(u.est) + " for the week (" + fmtDur(Math.round(u.est / 5)) + " a day). Tracked on it so far this week: " + fmtDur(u.used) + ".";
  el.append(txt, bar);
}
function renderClickupTimer(st) {
  const row = $("cuTimerRow");
  const btn = $("cuTimerBtn");
  const hint = $("cuTimerHint");
  if (!row || !btn || !hint) return;
  if (!st) { row.style.display = "none"; return; }
  row.style.display = "flex";
  paintExtraWeek($("cuExtraWeek"), st);
  const extra = st.extraTask && st.extraTask.id ? st.extraTask : null;
  const running = st.running && st.running.taskId ? st.running : null;
  if (!extra) {
    btn.textContent = "▶ Start Extra Task";
    btn.className = "cu-timer-btn";
    btn.disabled = true;
    btn.onclick = null;
    hint.textContent = cuTimerMsg || "No “Extra Tasks” task detected for you yet.";
    return;
  }
  const onExtra = running && String(running.taskId) === String(extra.id);
  showExtraMode(!onExtra);
  btn.disabled = cuTimerBusy;
  if (onExtra) {
    btn.textContent = cuTimerBusy ? "…" : "⏸ Stop";
    btn.className = "cu-timer-btn stop";
    btn.onclick = () => toggleExtraTimer("stop");
    hint.textContent = cuTimerMsg || ("Tracking " + (running.taskName || extra.name || "Extra Tasks") +
      (running.startMs ? " · since " + fmtClock(running.startMs) : ""));
  } else {
    btn.textContent = cuTimerBusy ? "…" : "▶ Start Extra Task";
    btn.className = "cu-timer-btn";
    btn.onclick = () => toggleExtraTimer("start");
    if (cuTimerMsg) hint.textContent = cuTimerMsg;
    else if (running) hint.textContent = "Tracking " + (running.taskName || "another task") + " — click to switch to " + (extra.name || "Extra Tasks") + ".";
    else hint.textContent = extra.name ? ("Ready: " + extra.name) : "Start tracking your Extra Tasks task.";
  }
}

async function toggleExtraTimer(action) {
  if (cuTimerBusy) return;
  cuTimerBusy = true;
  cuTimerMsg = "";
  const btn = $("cuTimerBtn");
  if (btn) { btn.disabled = true; btn.textContent = action === "stop" ? "Stopping…" : "Starting…"; }
  try {
    const type = action === "stop" ? "CLICKUP_STOP_TIMER" : "CLICKUP_START_TIMER";
    const description = action === "stop" ? undefined : extraModeDescription();
    const res = await send({ type, description }, 20000);
    if (res && res.ok !== false && action !== "stop") resetExtraMode();
    cuTimerBusy = false;
    if (!res || res.ok === false) {
      const reason = res && res.reason;
      const map = { "not-configured": "connect ClickUp first", "incomplete-setup": "pick a workspace first", "no-task": "no Extra Tasks task detected" };
      cuTimerMsg = "Couldn't " + (action === "stop" ? "stop" : "start") + ": " + ((res && res.error) || map[reason] || reason || "unknown error");
      renderClickup(); // re-render keeps cuTimerMsg visible and re-enables the button
      return;
    }
  } catch (e) {
    cuTimerBusy = false;
    cuTimerMsg = "Couldn't update timer: " + (e && e.message ? e.message : e);
    renderClickup();
    return;
  }
  // Success: the background updated clickupState (fires the storage listener too),
  // but load() here guarantees an immediate repaint with the new running state.
  await load();
}

// "📋" header button: opens the wrap-up page (any time, once ClickUp is connected).
function updateWrapBtn() {
  const b = $("wrapBtn");
  if (!b) return;
  const cu = state && state.clickup;
  let show = false;
  if (cu && cu.configured) show = true;
  b.hidden = !show;
}

function render() {
  updateWrapBtn();
  if (cuEstEditing) { cuRenderPending = true; return; }
  const list = $("list");
  const accounts = state.accounts || [];
  if (!accounts.length) {
    list.innerHTML =
      '<div class="empty">No accounts yet.<br/>Click <b>Manage</b> to add a GitHub account.</div>';
    $("runAll").disabled = true;
  } else {
    $("runAll").disabled = !!state.running;
    list.innerHTML = "";
    for (const a of accounts) {
      const s = statusFor(a);
      const row = document.createElement("div");
      row.className = "acct";

      const dot = document.createElement("div");
      dot.className = "dot " + s.cls;

      const meta = document.createElement("div");
      meta.className = "meta";
      const name = document.createElement("div");
      name.className = "name";
      const modeSuffix = a.mode === "off" ? " (off)" : a.mode === "reminder" ? " (reminder)" : "";
      name.textContent = a.label + modeSuffix;
      const stat = document.createElement("div");
      stat.className = "stat" + (s.attention ? " attention" : "");
      stat.textContent = s.text;
      meta.appendChild(name);
      const who = a.detectedEmail || a.username || "";
      if (who && who !== a.label) {
        const user = document.createElement("div");
        user.className = "user";
        user.textContent = who;
        user.title = who;
        meta.appendChild(user);
      }

      const bal = document.createElement("div");
      bal.className = "balance";
      const balInfo = state.balances && state.balances[a.id];
      const hasBal = balInfo && Number.isFinite(Number(balInfo.value));
      const balText = document.createElement("span");
      if (hasBal) {
        balText.textContent = "Bal: " + fmtBalance(balInfo.value) + (balInfo.at ? " · as of " + fmtDayTime(balInfo.at) : "");
        balText.title = "Raw quota: " + balInfo.value + (balInfo.at ? "\nas of " + fmtDayTime(balInfo.at) : "");
      } else {
        balText.textContent = "Bal: -";
        balText.title = "No balance captured yet - it's read after a successful login, or click ⟳ with Agent Router open as this account.";
      }
      bal.appendChild(balText);
      const refreshBtn = document.createElement("button");
      refreshBtn.className = "refreshBalanceBtn";
      refreshBtn.textContent = "⟳";
      refreshBtn.title = "Refresh from the open Agent Router tab";
      refreshBtn.onclick = async (ev) => {
        ev.stopPropagation();
        refreshBtn.disabled = true;
        refreshBtn.textContent = "…";
        try {
          const res = await send({ type: "FETCH_BALANCE", id: a.id });
          if (res && res.ok && res.matched) { await load(); return; }
          if (res && res.reason === "no-tab") {
            balText.textContent = "Open Agent Router, then ⟳";
          } else if (res && res.reason === "identity-mismatch" && res.loggedInAs) {
            balText.textContent = "That tab is " + res.loggedInAs;
            balText.title = "The open Agent Router tab is signed in as " + res.loggedInAs +
              ", not this account. Open Agent Router as this account, then click ⟳.";
          } else {
            balText.textContent = "Log in as this account to refresh";
          }
        } catch (e) {
          balText.textContent = "Couldn't refresh";
        }
        refreshBtn.textContent = "⟳";
        refreshBtn.disabled = false;
      };
      bal.appendChild(refreshBtn);
      meta.appendChild(bal);

      // Availability chip: can this account actually use Claude right now (vs. a
      // blocked window that the balance number can't reveal)?
      const av = state.availability && state.availability[a.id];
      const view = availView(av, !!a.hasSession);
      const avRow = document.createElement("div");
      avRow.className = "avail";
      const adot = document.createElement("span");
      adot.className = "adot " + view.dot;
      const alabel = document.createElement("span");
      alabel.className = "alabel" + (view.cls ? " " + view.cls : "");
      alabel.textContent = view.label;
      if (view.title) alabel.title = view.title;
      avRow.appendChild(adot);
      avRow.appendChild(alabel);
      if (view.btn) {
        const abtn = document.createElement("button");
        abtn.className = "abtn";
        abtn.textContent = view.btn;
        abtn.title = view.create
          ? "Create a relay key on this account and run a test request."
          : "Run a fresh availability test now.";
        abtn.onclick = async (ev) => {
          ev.stopPropagation();
          abtn.disabled = true;
          abtn.textContent = "…";
          try {
            // Probe can list tokens + fetch a key + call the model, so allow time.
            await send({ type: "PROBE_AVAILABILITY", id: a.id, force: true, create: !!view.create }, 30000);
          } catch (e) {}
          await load();
        };
        avRow.appendChild(abtn);
      }
      meta.appendChild(avRow);

      meta.appendChild(stat);
      if (s.attention) {
        // Finished it by hand (passkey, Google, CAPTCHA...)? Say so, or just hide the message.
        const fix = document.createElement("div");
        fix.className = "attn-actions";
        const mine = document.createElement("button");
        mine.type = "button";
        mine.textContent = "✓ I logged in";
        mine.title = "You finished this login yourself: mark today's login as done (the next one is due 24 hours from now)";
        mine.onclick = async () => { mine.disabled = true; mine.textContent = "Saving…"; await send({ type: "MARK_DONE", id: a.id }).catch(() => {}); await load(); };
        const hide = document.createElement("button");
        hide.type = "button";
        hide.textContent = "Dismiss";
        hide.title = "Hide this message (nothing else changes; it comes back only if the next login needs you again)";
        hide.onclick = async () => { hide.disabled = true; await send({ type: "DISMISS_NOTE", id: a.id }).catch(() => {}); await load(); };
        fix.append(mine, hide);
        meta.appendChild(fix);
      }
      if (s.sub) {
        const sub = document.createElement("div");
        sub.className = "substat";
        sub.textContent = s.sub;
        meta.appendChild(sub);
      }

      const actions = document.createElement("div");
      actions.className = "actions";

      const btn = document.createElement("button");
      btn.className = "runBtn";
      btn.textContent = "Run";
      btn.disabled = !!state.running;
      btn.onclick = async () => {
        btn.disabled = true;
        await send({ type: "RUN_ONE", id: a.id });
        state.running = true;
        render();
      };
      actions.appendChild(btn);

      const del = document.createElement("button");
      del.className = "iconBtn";
      del.textContent = "🗑";
      del.title = "Delete this account";
      del.disabled = !!state.running;
      let armed = false;
      let armTimer = null;
      del.onclick = async () => {
        if (!armed) {
          armed = true;
          del.classList.add("confirm");
          del.textContent = "✓";
          del.title = "Click again to delete - this removes its stored credentials";
          armTimer = setTimeout(() => {
            armed = false;
            del.classList.remove("confirm");
            del.textContent = "🗑";
            del.title = "Delete this account";
          }, 3000);
          return;
        }
        clearTimeout(armTimer);
        del.disabled = true;
        await send({ type: "DELETE_ACCOUNT", id: a.id });
        await load();
      };
      actions.appendChild(del);

      row.appendChild(dot);
      row.appendChild(meta);
      row.appendChild(actions);
      list.appendChild(row);
    }
  }

  $("runAll").textContent = state.running ? "Running…" : "Run all now";
  // While a run is in flight, swap "Run all now" for a Stop button that cancels
  // the login loop (RUN_CANCEL). The background loop checks the cancel flag each
  // iteration and bails out as "Stopped by user."
  $("runAll").style.display = state.running ? "none" : "block";
  $("stopAll").style.display = state.running ? "block" : "none";
  const anyReminder = (state.accounts || []).some((a) => a.mode === "reminder");
  $("reminderNote").style.display = anyReminder ? "block" : "none";

  const on = !!state.signedIn;
  // Drive busy phase from the background survives the popup closing during the
  // interactive Google window, so reopening the popup still shows the right line.
  const busy = state.driveBusy || "";
  if (busy === "signin") {
    $("syncDot").className = "syncdot running";
    $("syncLabel").textContent = "Signing in…";
    $("googleBtn").textContent = "Working…";
    $("googleBtn").disabled = true;
    $("syncNow").style.display = "none";
  } else if (busy === "sync") {
    $("syncDot").className = "syncdot running";
    $("syncLabel").textContent = "Syncing…";
    $("googleBtn").textContent = on ? "Sign out" : "Sign in";
    $("googleBtn").disabled = true;
    $("syncNow").style.display = on ? "inline" : "none";
  } else {
    $("syncDot").className = "syncdot" + (on ? " on" : "");
    // Right after a sign-in or manual sync finishes, briefly show a confirmation
    // ("Synced ✓ 12:10 PM · Sep 6") instead of immediately reverting to the
    // plain "Drive sync on" - so it's obvious the sync actually happened.
    $("syncLabel").textContent = (transientSyncText && Date.now() < transientSyncUntil)
      ? transientSyncText
      : (on ? "Drive sync on" : "Drive sync off");
    $("googleBtn").textContent = on ? "Sign out" : "Sign in";
    $("googleBtn").disabled = false;
    $("syncNow").style.display = on ? "inline" : "none";
  }
  const lastSyncEl = $("lastSyncLine");
  if (lastSyncEl) {
    if (on) {
      lastSyncEl.style.display = "block";
      lastSyncEl.textContent = state.driveLastSync
        ? "Last synced: " + fmtSyncStamp(state.driveLastSync)
        : "Not synced yet.";
    } else {
      lastSyncEl.style.display = "none";
    }
  }

  renderClickup();
}


window.addEventListener("pcm-undone", () => setTimeout(() => { try { load(true); } catch (e) {} }, 300)); // Ctrl+Z: show what came back
// The page's first question to the background. A question Chrome loses while the background starts is asked again
// (twice) before anything is said to be wrong.
async function askState() {
  for (const ms of [8000, 8000]) { const s = await send({ type: "GET_STATE" }, ms).catch(() => null); if (s) return s; }
  return send({ type: "GET_STATE" }, 20000);
}
async function load(auto) {
  const s = await askState();
  if (s) state = s;
  applyArVisibility(state);
  cuAutoPaintP = !!auto; // from a background change: skipped if nothing on it changed
  try { render(); } finally { cuAutoPaintP = false; }
}

$("runAll").onclick = async () => {
  if (state.running) return;
  const res = await send({ type: "RUN_ALL" });
  if (res && res.ok) {
    state.running = true;
    render();
  } else if (res && res.reason) {
    $("runAll").textContent = res.reason === "no accounts" ? "Add an account first" : "Busy…";
  }
};

$("stopAll").onclick = async () => {
  $("stopAll").textContent = "Stopping…";
  $("stopAll").disabled = true;
  await send({ type: "RUN_CANCEL" });
  // Give the loop a moment to bail, then refresh (it flips running=false).
  setTimeout(() => {
    $("stopAll").textContent = "Stop";
    $("stopAll").disabled = false;
    load();
  }, 800);
};

$("manage").onclick = () => chrome.runtime.openOptionsPage();

$("googleBtn").onclick = async () => {
  if (state.signedIn) {
    // Sign-out now clears the accounts saved on this device (so a different Google
    // account can sign in and show its own accounts). Confirm first - it's
    // destructive locally - and reassure that Drive keeps a backup.
    const ok = confirm(
      "Sign out of Google Drive?\n\n" +
      "This removes the Agent Router accounts saved on this device. " +
      "They're backed up to Drive first and come back when you sign in again."
    );
    if (!ok) return;
    // Show progress: the sign-out pushes a final backup to Drive before wiping,
    // which can take a moment on a cold connection.
    state.driveBusy = "sync";
    render();
    transientSyncText = "";
    await driveSignOutSafe();
    load();
    return;
  }
  // Sign-in takes a few seconds (interactive Google flow): show progress instead
  // of silence so the user knows the popup is working and didn't freeze. The
  // background tracks the "signin" phase too, so if this popup closes when the
  // Google window steals focus, reopening it still shows "Signing in…".
  state.driveBusy = "signin";
  render();
  const res = await send({ type: "GOOGLE_SIGN_IN" }).catch((e) => ({ reason: e.message }));
  if (res && res.ok && res.syncError) driveSaid({ reason: res.syncError }, "Signed in, but couldn't sync");
  else if (res && res.ok) {
    transientSyncText = "Synced ✓ " + fmtSyncStamp(res.syncedAt || Date.now());
    transientSyncUntil = Date.now() + 3500;
    setTimeout(() => { transientSyncText = ""; render(); }, 3500);
  } else driveSaid(res, "Sign-in didn't finish");
  await load();
};

function driveSaid(res, what) {
  const why = String((res && (res.reason || res.error)) || "").slice(0, 160);
  transientSyncText = what + (why ? ": " + why : "");
  transientSyncUntil = Date.now() + 10000;
  setTimeout(() => { transientSyncText = ""; render(); }, 10100);
}
// Signing out removes the accounts here, so say so when Drive didn't get them first.
async function driveSignOutSafe() {
  const out = (force) => send({ type: "GOOGLE_SIGN_OUT", force }, 60000).catch((e) => ({ ok: false, error: e.message }));
  let res = await out(false);
  if (res && res.reason === "not-saved") {
    if (!confirm("Your " + res.accounts + " saved account" + (res.accounts === 1 ? "" : "s") + " couldn't be backed up to Google Drive (" + res.error + ").\n\nSign out anyway? Changes that aren't in Drive yet are lost.")) return true;
    res = await out(true);
  }
  if (res && res.ok) return true;
  driveSaid(res, "Couldn't sign out");
  return false;
}
$("syncNow").onclick = async () => {
  state.driveBusy = "sync";
  render();
  const res = await send({ type: "SYNC_NOW" }).catch((e) => ({ reason: e.message }));
  if (res && res.ok) {
    transientSyncText = "Synced ✓ " + fmtSyncStamp(res.syncedAt || Date.now());
    transientSyncUntil = Date.now() + 3500;
    setTimeout(() => { transientSyncText = ""; render(); }, 3500);
  } else driveSaid(res, "Couldn't sync");
  await load();
};

$("resetAll").onclick = async () => {
  await send({ type: "RESET_STATUS" });
  load();
};

$("refresh").onclick = load;

// Status next to a refresh button, so a click never looks like it did nothing.
function refreshSay(btn) {
  let s = btn.parentNode && btn.parentNode.querySelector(":scope > .refresh-msg");
  if (!s) {
    s = document.createElement("span");
    s.className = "refresh-msg";
    s.style.cssText = "font-size:11.5px;margin:0 6px;white-space:nowrap;";
    btn.after(s);
  }
  clearTimeout(s._t);
  return (text, kind) => {
    s.textContent = text || "";
    s.style.color = kind === "err" ? "var(--red, #dc2626)" : kind === "ok" ? "var(--green, #16a34a)" : "var(--muted)";
    if (kind === "ok") s._t = setTimeout(() => { s.textContent = ""; }, 5000);
  };
}
$("cuRefresh").onclick = async () => {
  const btn = $("cuRefresh");
  if (btn.classList.contains("spin")) return;
  const say = refreshSay(btn);
  btn.classList.add("spin");
  say("Refreshing…");
  try {
    // Explicit click: also recompute the due-this/next-week bundles (60-min TTL)
    // so estimates edited in ClickUp itself show up now. A full refresh can take
    // a while, so wait up to 25 s instead of the default.
    const res = await send({ type: "CLICKUP_REFRESH", forceWeekly: true, forceWeeks: true, manual: true }, 25000);
    await load();
    if (res && res.ok) say("Updated " + new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) + " ✓", "ok");
    else say("Couldn't refresh: " + ((res && (res.error || res.reason)) || "no answer"), "err");
  } catch (e) { say("No answer - try again in a moment", "err"); }
  btn.classList.remove("spin");
};
$("cuSetupBtn").onclick = () => chrome.runtime.openOptionsPage();

initFilterControls();

initCollapseToggles();

// Filter dropdown on the Today card (replaces the old "Due today only" checkbox).
// State lives in the shared `cuFilter` storage key so popup + options stay in
// sync. Toggling repaints from the already-cached clickupState (every scope is
// precomputed there) - no refetch. See resolveCuFilterView above for semantics.
function cuFilterBtnLabel() {
  const btn = $("cuFilterBtn");
  if (!btn) return;
  // Clients have their own button (▾ Client), so Filter doesn't count them.
  const n = cuActiveFilterCount(cuFilter) - (Array.isArray(cuFilter.clients) ? cuFilter.clients.length : 0);
  btn.textContent = "▾ Filter" + (n ? " · " + n : "");
  btn.classList.toggle("active", n > 0);
  cuClientBtnLabel();
}
// ---------- ▾ Client (its own dropdown, like the dashboard's) ----------
// Your clients (any date), ticked like before, plus a search box that also
// finds any other client in the workspace (read once, kept a day).
let cuWorkspaceClients = [];
let cuWorkspaceClientsP = null;
function cuLoadWorkspaceClients() {
  if (!cuWorkspaceClientsP) cuWorkspaceClientsP = send({ type: "CLICKUP_CLIENT_NAMES" }, 30000)
    .then((r) => { if (r && Array.isArray(r.names)) cuWorkspaceClients = r.names; })
    .catch(() => {});
  return cuWorkspaceClientsP;
}
function cuClientBtnLabel() {
  const b = $("cuClientBtn");
  if (!b) return;
  const cl = Array.isArray(cuFilter.clients) ? cuFilter.clients : [];
  const short = (s) => { s = String(s).replace(/^[^a-z0-9]+/i, ""); return s.length > 14 ? s.slice(0, 13) + "\u2026" : s; };
  b.textContent = "\u25BE " + (cl.length === 1 ? short(cl[0]) : cl.length > 1 ? "Clients \u00b7 " + cl.length : "Client");
  b.title = cl.length ? "Showing " + cl.join(", ") + " - click to change" : "Show only some clients' tasks - your clients are listed; search to find any client in the workspace";
  b.classList.toggle("active", cl.length > 0);
}
function cuClientPaintSearch() {
  const menu = $("cuClientMenu");
  if (!menu) return;
  const q = String(($("cuClientSearch") && $("cuClientSearch").value) || "").trim().toLowerCase();
  const key = (n) => String(n).toLowerCase().replace(/[^a-z0-9]+/g, "");
  let shown = 0;
  for (const l of menu.querySelectorAll("#cuFilterClientList label")) {
    const all = l.classList.contains("cu-filter-all");
    const hit = !q || all || l.textContent.toLowerCase().includes(q);
    l.hidden = !hit || (all && !!q);
    if (hit && !all) shown++;
  }
  const mine = new Set([...menu.querySelectorAll("#cuFilterClientList input[data-cf-client]")].map((x) => key(x.getAttribute("data-cf-client"))));
  const extra = q ? cuWorkspaceClients.filter((n) => !mine.has(key(n)) && n.toLowerCase().includes(q) && !/^(extra tasks?|daily tracking)$/i.test(n.replace(/^[^a-z0-9]+/i, ""))).slice(0, 30) : [];
  cuBuildFacetList($("cuClientMore"), "data-cf-client", extra, Array.isArray(cuFilter.clients) ? cuFilter.clients : [], (v) => v);
  const grp = $("cuClientMoreGroup"); if (grp) grp.hidden = !extra.length;
  const note = $("cuClientNote");
  if (note) note.textContent = !q ? "Type to find a client you aren't on yet." : (!shown && !extra.length ? "No client matches \u201C" + q + "\u201D." : "");
}
function wireCuClientMenu() {
  const btn = $("cuClientBtn"), menu = $("cuClientMenu"), search = $("cuClientSearch");
  if (!btn || !menu || btn._wired) return;
  btn._wired = true;
  const open = (on) => {
    menu.hidden = !on;
    btn.setAttribute("aria-expanded", on ? "true" : "false");
    if (!on) return;
    if (typeof openCuFilterMenu === "function") openCuFilterMenu(false);
    if (search) search.value = "";
    try { renderCuFilterMenu(); } catch (e) {} // draws "Your clients"
    cuLoadWorkspaceClients().then(() => cuClientPaintSearch());
    cuClientPaintSearch();
    if (search) setTimeout(() => search.focus(), 0);
  };
  btn.onclick = (e) => { e.stopPropagation(); open(menu.hidden); };
  if (search) search.addEventListener("input", cuClientPaintSearch);
  menu.addEventListener("click", (e) => e.stopPropagation());
  menu.addEventListener("change", (e) => {
    const el = e.target;
    if (!el || el.tagName !== "INPUT" || el === search) return;
    if (el.hasAttribute("data-cf-client-all")) { cuFilter.clients = []; cuClientsCleared = !el.checked; cuFilter.clientsFlat = cuClientsCleared; } // All = no client filter, so a newly assigned client shows too (a saved list would leave it out)
    else if (el.hasAttribute("data-cf-client")) { cuSingleClearGroup(el); cuClientTick(el); }
    else return;
    chrome.storage.local.set({ cuFilter }).catch(() => {});
    renderCuFilterMenu();
    cuFilterBtnLabel();
    cuClientPaintSearch();
    renderClickup();
  });
  document.addEventListener("click", () => { if (!menu.hidden) open(false); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !e.defaultPrevented && !menu.hidden) { e.preventDefault(); open(false); } });
  cuClientBtnLabel();
}
if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", wireCuClientMenu); else setTimeout(wireCuClientMenu, 0);
function cuPrettyName(s) { s = String(s || ""); return s ? s.charAt(0).toUpperCase() + s.slice(1) : s; }
function cuArrEq(a, b) { a = Array.isArray(a) ? a : []; b = Array.isArray(b) ? b : []; if (a.length !== b.length) return false; const s = new Set(a); return b.every((x) => s.has(x)); }

// ---------- Filter selection mode: "One at a time" vs "Multiple" ----------
// Single mode is PER GROUP (Due / Client / Status / Priority / Refine): ticking a
// box unticks the others in its own group, so e.g. "Due today" + one client still
// combine. Shared with the other page through the "cuFilterMode" storage key.
const CU_DATE_KEYS = ["dueWeek", "dueNextWeek", "duePrevWeek", "dueThisMonth", "dueNextMonth", "duePrevMonth", "dueCustom"];
const CU_REFINE_KEYS = ["missingEst", "missingDue", "hasTracked", "deadlineCrossed", "waitingOthers"];
let cuFilterSingle = false;
// All just unticked: every client box shows empty to pick from (nothing is narrowed until one is ticked). Not saved.
let cuClientsCleared = false;
// Before a box is ticked in single mode, clear the rest of its group.
function cuSingleClearGroup(el) {
  if (!cuFilterSingle || !el || !el.checked) return;
  const k = el.getAttribute("data-cf");
  if (k) {
    const grp = CU_DATE_KEYS.includes(k) ? CU_DATE_KEYS : CU_REFINE_KEYS.includes(k) ? CU_REFINE_KEYS : null;
    if (grp) grp.forEach((x) => { if (x !== k) cuFilter[x] = false; });
  } else if (el.hasAttribute("data-cf-status")) cuFilter.statuses = [];
  else if (el.hasAttribute("data-cf-priority")) cuFilter.priorities = [];
  else if (el.hasAttribute("data-cf-client")) cuFilter.clients = [];
  else if (el.hasAttribute("data-cf-color")) cuFilter.colors = [];
}
// Switching to single mode: keep only the first ticked box in each group.
function cuTrimToSingle() {
  for (const grp of [CU_DATE_KEYS, CU_REFINE_KEYS]) {
    let kept = false;
    for (const k of grp) { if (cuFilter[k]) { if (kept) cuFilter[k] = false; kept = true; } }
  }
  for (const key of ["statuses", "priorities", "clients", "colors"]) {
    if (Array.isArray(cuFilter[key]) && cuFilter[key].length > 1) cuFilter[key] = cuFilter[key].slice(0, 1);
  }
}

// "Clear all filters": one click instead of unticking each box. Leaves the view
// on its default (no date box ticked = the extended "active today" list).
function cuClearAllFilters() {
  // Custom order is a view setting (the switch in the menu header), not a
  // filter, so "Clear all" leaves it as it is.
  for (const k of CU_FILTER_KEYS) if (k !== "manualOrder") cuFilter[k] = false;
  cuFilter.statuses = [];
  cuFilter.priorities = [];
  cuFilter.clients = [];
  cuFilter.colors = [];
  cuFilter.customFrom = "";
  cuFilter.customTo = "";
  cuFilter.customDays = [];
  cuFilter.dateBasis = "";
  chrome.storage.local.set({ cuFilter }).catch(() => {});
  renderCuFilterMenu();
  cuFilterBtnLabel();
  renderClickup();
}
// Your own starting point: "Save as my default" remembers the ticked filters
// and the selection mode; a fresh install (or "Use my default") applies them.
const CU_FILTER_EXTRAS = ["statuses", "priorities", "clients", "colors", "customFrom", "customTo", "dateBasis", "customDays"];
// Calendar (calendar.js): clicking a day lists that day's tasks (saved like any
// filter, so the dashboard and badge follow).
// The filter you had before is kept, and a bar over the list says which day is
// showing with "Back to my filter" - the list is scrolled into view, so a click
// on a day never changes the list out of sight.
let cuDayPrev = null, cuDayYmd = "", cuDayTo = "";
const cuYmdP = (ts) => { const d = new Date(ts); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); };
// Dragging across days in the calendar (or "List all of October"): the range.
window.pcmPickRange = (fromTs, toTs) => window.pcmPickDay(fromTs, toTs);
window.pcmPickDays = (list) => { const s = (list || []).slice().sort((a, b) => a - b); if (s.length) window.pcmPickDay(s[0], s[s.length - 1], s); };
window.pcmPickDay = (ts, toTs, days) => {
  const k = cuYmdP(ts);
  if (!cuDayPrev) cuDayPrev = cuSnapshotFilter();
  const s = cuSnapshotFilter();
  for (const f of [...CU_DATE_KEYS, "deadlineCrossed"]) s[f] = false;
  cuDayTo = toTs ? cuYmdP(toTs) : k;
  s.dueCustom = true; s.customFrom = k; s.customTo = cuDayTo;
  s.customDays = Array.isArray(days) && days.length > 1 ? days.map(cuYmdP).sort() : [];
  cuDayYmd = k;
  cuApplyFilterSnapshot(s);
  setTimeout(() => {
    const bar = $("cuDayBar") || $("cuTaskList");
    if (bar) bar.scrollIntoView({ behavior: "smooth", block: "start" });
  }, 80);
};
function cuPaintDayBar() {
  const list = $("cuTaskList");
  let bar = $("cuDayBar");
  const active = !!cuDayPrev && cuFilter.dueCustom && cuFilter.customFrom === cuDayYmd && (cuFilter.customTo || cuDayYmd) === (cuDayTo || cuDayYmd);
  if (!active || !list) { if (bar) bar.remove(); if (!active) { cuDayPrev = null; cuDayYmd = ""; } return; }
  if (!bar) { bar = document.createElement("div"); bar.id = "cuDayBar"; bar.className = "cu-chartday"; }
  if (bar.nextSibling !== list) list.parentNode.insertBefore(bar, list);
  bar.textContent = "";
  const fmtD = (k2) => new Date(k2 + "T12:00:00").toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
  const picked = cuPickedDays(cuFilter);
  const fmtS = (k2) => new Date(k2 + "T12:00:00").toLocaleDateString(undefined, { month: "short", day: "numeric" });
  bar.append("\uD83D\uDCC5 Showing " + (picked ? picked.length + " picked days (" + picked.slice(0, 4).map(fmtS).join(", ") + (picked.length > 4 ? ", \u2026" : "") + ")" : fmtD(cuDayYmd) + (cuDayTo && cuDayTo !== cuDayYmd ? " \u2013 " + fmtD(cuDayTo) : "")) + " (picked in the calendar)");
  const back = document.createElement("button");
  back.type = "button";
  back.textContent = "\u2715 Back to my filter";
  back.onclick = () => { const prev = cuDayPrev; cuDayPrev = null; cuDayYmd = ""; cuDayTo = ""; if (prev) cuApplyFilterSnapshot(prev); };
  bar.appendChild(back);
}
function cuSnapshotFilter() {
  const out = { mode: cuFilterSingle ? "single" : "multi" };
  for (const k of CU_FILTER_KEYS) out[k] = !!cuFilter[k];
  for (const k of CU_FILTER_EXTRAS) out[k] = Array.isArray(cuFilter[k]) ? cuFilter[k].slice() : (cuFilter[k] || "");
  return out;
}
function cuApplyFilterSnapshot(snap) {
  if (!snap || typeof snap !== "object") return false;
  for (const k of CU_FILTER_KEYS) cuFilter[k] = !!snap[k];
  for (const k of CU_FILTER_EXTRAS) cuFilter[k] = Array.isArray(snap[k]) ? snap[k].slice() : (snap[k] || "");
  cuFilterSingle = snap.mode === "single";
  chrome.storage.local.set({ cuFilter, cuFilterMode: snap.mode === "single" ? "single" : "multi" }).catch(() => {});
  renderCuFilterMenu();
  cuFilterBtnLabel();
  renderClickup();
  return true;
}
async function cuUseDefaultFilter() {
  try {
    const { cuFilterDefault } = await chrome.storage.local.get("cuFilterDefault");
    return cuApplyFilterSnapshot(cuFilterDefault);
  } catch (e) { return false; }
}
function cuSaveDefaultFilter() {
  chrome.storage.local.set({ cuFilterDefault: cuSnapshotFilter() }).catch(() => {});
}

function cuPaintClearBtn(menu) {
  const b = menu && menu.querySelector("[data-fclear]");
  if (!b) return;
  const on = CU_FILTER_KEYS.some((k) => k !== "manualOrder" && cuFilter[k]) ||
    (cuFilter.statuses && cuFilter.statuses.length) ||
    (cuFilter.priorities && cuFilter.priorities.length) ||
    (cuFilter.clients && cuFilter.clients.length) ||
    (cuFilter.colors && cuFilter.colors.length);
  b.disabled = !on;
}
function cuPaintModeToggle(menu) {
  if (!menu) return;
  menu.querySelectorAll("[data-fmode]").forEach((b) => b.classList.toggle("on", (b.dataset.fmode === "single") === cuFilterSingle));
}
// A client box ticked or unticked. With All on (cuFilter.clients empty = no filter, so newly assigned
// clients show too) every box is drawn ticked: unticking one keeps all the others, ticking a client from
// the search adds it to them, and ticking every one of your clients goes back to All.
function cuClientTick(el) {
  const v = el.getAttribute("data-cf-client"), box = document.getElementById("cuFilterClientList");
  const mine = box ? [...box.querySelectorAll("input[data-cf-client]")].map((x) => x.getAttribute("data-cf-client")) : [];
  const cur = Array.isArray(cuFilter.clients) ? cuFilter.clients : [];
  if (!cur.length && !cuFilterSingle && !cuClientsCleared && mine.length) {
    cuFilter.clients = el.checked ? mine.concat(mine.includes(v) ? [] : [v]) : mine.filter((x) => x !== v);
  } else cuToggleArrayVal(cuFilter, "clients", v, el.checked);
  cuClientsCleared = false; cuFilter.clientsFlat = false;
  const now = cuFilter.clients;
  if (!cuFilterSingle && mine.length && now.length === mine.length && mine.every((x) => now.includes(x))) cuFilter.clients = [];
}
function cuToggleArrayVal(f, key, val, on) {
  const arr = Array.isArray(f[key]) ? f[key] : (f[key] = []);
  const i = arr.indexOf(val);
  if (on && i < 0) arr.push(val);
  else if (!on && i >= 0) arr.splice(i, 1);
}
// Build one dynamic facet section (Status / Priority / Client) into `box`.
// labelFn maps a raw value to its display text (Status/Priority get title-case
// via cuPrettyName; Client names keep their own casing, e.g. "AWAX").
// "All" at the top of the Client list: tick every client at once, or clear them
// all. Shows a partial tick when only some are chosen. Hidden in "One at a time"
// mode, where choosing every client would contradict the mode.
function cuAddAllClientsBox(box, values, checked) {
  if (!box || cuFilterSingle || values.length < 2) return;
  const n = values.filter((v) => checked.includes(v)).length;
  const label = document.createElement("label");
  label.className = "cu-filter-all";
  label.title = "Tick or untick every client";
  const input = document.createElement("input");
  input.type = "checkbox";
  input.setAttribute("data-cf-client-all", "");
  input.checked = (!checked.length && !cuClientsCleared) || n === values.length;
  input.indeterminate = n > 0 && n < values.length;
  const span = document.createElement("span");
  span.textContent = "All";
  label.appendChild(input);
  label.appendChild(document.createTextNode(" "));
  label.appendChild(span);
  box.insertBefore(label, box.firstChild);
}

function cuBuildFacetList(box, attr, values, checked, labelFn) {
  if (!box) return;
  const lbl = labelFn || cuPrettyName;
  box.textContent = "";
  for (const v of values) {
    const label = document.createElement("label");
    label.title = lbl(v);
    const input = document.createElement("input");
    input.type = "checkbox";
    input.setAttribute(attr, v);
    input.checked = checked.includes(v);
    const span = document.createElement("span");
    span.textContent = lbl(v);
    label.appendChild(input);
    label.appendChild(document.createTextNode(" "));
    label.appendChild(span);
    box.appendChild(label);
  }
}
// Repaint the whole dropdown: static boolean boxes from cuFilter, then rebuild
// the dynamic Status / Priority sections from the last-known clickupState
// (checked-but-absent values are preserved so a set refine never silently drops).
function renderCuFilterMenu() {
  const menu = $("cuFilterMenu");
  if (!menu) return;
  cuPaintClearBtn(menu);
  menu.querySelectorAll("input[data-cf]").forEach((el) => { el.checked = !!cuFilter[el.getAttribute("data-cf")]; });
  const st = (state.clickup && state.clickup.state) || {};
  menu.querySelectorAll("[data-cf-dates]").forEach((row) => {
    row.hidden = !cuFilter.dueCustom;
    const fromEl = row.querySelector("[data-cf-from]");
    const toEl = row.querySelector("[data-cf-to]");
    if (fromEl && document.activeElement !== fromEl) fromEl.value = cuFilter.customFrom || "";
    if (toEl && document.activeElement !== toEl) toEl.value = cuFilter.customTo || "";
  });
  menu.querySelectorAll("[data-cf-basis]").forEach((sel) => { if (document.activeElement !== sel) sel.value = cuFilter.dateBasis || ""; });
  const facets = cuAvailableFacets(st);
  const statuses = Array.isArray(cuFilter.statuses) ? cuFilter.statuses : [];
  const priorities = Array.isArray(cuFilter.priorities) ? cuFilter.priorities : [];
  const statusVals = Array.from(new Set(facets.statuses.concat(statuses))).sort();
  const priorityVals = CU_PRIORITY_ORDER.filter((p) => facets.priorities.includes(p) || priorities.includes(p));
  const clients = Array.isArray(cuFilter.clients) ? cuFilter.clients : [];
  const clientVals = Array.from(new Set(facets.clients.concat(clients))).sort((a, b) => a.replace(/^[^a-z0-9]+/i, "").localeCompare(b.replace(/^[^a-z0-9]+/i, "")));
  cuBuildFacetList($("cuFilterStatusList"), "data-cf-status", statusVals, statuses);
  cuBuildFacetList($("cuFilterPriorityList"), "data-cf-priority", priorityVals, priorities);
  // All on (no saved list): every client is drawn ticked, as it really shows them all
  cuBuildFacetList($("cuFilterClientList"), "data-cf-client", clientVals, clients.length || cuFilterSingle || cuClientsCleared ? clients : clientVals, (v) => v);
  cuAddAllClientsBox($("cuFilterClientList"), clientVals, clients);
  // "Your client filters": All, the teams, saved sets of ticks (client-filters.js)
  if (window.PcmClientFilters) window.PcmClientFilters.paint($("cuFilterClientGroup"), { clients, mine: clientVals, apply: (list) => { cuFilter.clients = list; cuClientsCleared = false; cuFilter.clientsFlat = false; chrome.storage.local.set({ cuFilter }).catch(() => {}); renderCuFilterMenu(); cuFilterBtnLabel(); cuClientPaintSearch(); renderClickup(); } }).catch(() => {});
  const sg = $("cuFilterStatusGroup"); if (sg) sg.hidden = !statusVals.length;
  const pg = $("cuFilterPriorityGroup"); if (pg) pg.hidden = !priorityVals.length;
  // Your colours (🎨): a dot and its meaning each, then "No colour". Ticks for a
  // colour since deleted drop off.
  {
    const ls = window.PcmTaskNotes && window.PcmTaskNotes.colorLabels ? window.PcmTaskNotes.colorLabels() : [];
    const ids = ls.map((l) => l.id);
    if (Array.isArray(cuFilter.colors) && cuFilter.colors.some((k) => k !== "none" && !ids.includes(k))) { cuFilter.colors = cuFilter.colors.filter((k) => k === "none" || ids.includes(k)); chrome.storage.local.set({ cuFilter }).catch(() => {}); }
    const box = $("cuFilterColorList");
    const vals = ls.length ? ids.concat(["none"]) : [];
    cuBuildFacetList(box, "data-cf-color", vals, Array.isArray(cuFilter.colors) ? cuFilter.colors : [], (k) => (k === "none" ? "No colour" : (ls.find((l) => l.id === k) || {}).name || k));
    if (box) box.querySelectorAll("input[data-cf-color]").forEach((inp) => {
      const l = ls.find((x) => x.id === inp.getAttribute("data-cf-color"));
      const dot = document.createElement("i");
      dot.className = "cu-cdot";
      dot.style.background = l ? l.color : "transparent";
      if (!l) dot.style.border = "1px dashed var(--muted)";
      inp.after(dot);
    });
    const cg2 = $("cuFilterColorGroup"); if (cg2) cg2.hidden = !vals.length;
  }
  const cg = $("cuFilterClientGroup"); if (cg) cg.hidden = !clientVals.length;
}
function openCuFilterMenu(open) {
  const menu = $("cuFilterMenu");
  const btn = $("cuFilterBtn");
  if (!menu || !btn) return;
  if (open && $("cuClientMenu")) { $("cuClientMenu").hidden = true; if ($("cuClientBtn")) $("cuClientBtn").setAttribute("aria-expanded", "false"); } // one menu at a time
  if (open) { try { renderCuFilterMenu(); } catch (e) {} } // the Client list as it is now
  menu.hidden = !open;
  btn.setAttribute("aria-expanded", open ? "true" : "false");
}
(async function initCuFilter() {
  const btn = $("cuFilterBtn");
  const menu = $("cuFilterMenu");
  if (!btn || !menu) return;
  try {
    const got = await chrome.storage.local.get(["cuFilter", "cuDueTodayOnly", "cuFilterDefault", "cuManualOrder"]);
    // Nothing saved yet on this machine: start from the user's own default.
    if (!got.cuFilter && got.cuFilterDefault) cuApplyFilterSnapshot(got.cuFilterDefault);
    if (got.cuFilter && typeof got.cuFilter === "object") {
      cuClientsCleared = cuFilter.clientsFlat = !!got.cuFilter.clientsFlat; // All unticked: the plain list, kept
      for (const k of CU_FILTER_KEYS) cuFilter[k] = !!got.cuFilter[k];
      if (got.cuFilter.dueWorkweek) { cuFilter.dueWeek = true; chrome.storage.local.set({ cuFilter }).catch(() => {}); } // "Due Mon-Fri" was removed
      cuFilter.statuses = Array.isArray(got.cuFilter.statuses) ? got.cuFilter.statuses.slice() : [];
      cuFilter.priorities = Array.isArray(got.cuFilter.priorities) ? got.cuFilter.priorities.slice() : [];
      cuFilter.clients = Array.isArray(got.cuFilter.clients) ? got.cuFilter.clients.slice() : [];
      cuFilter.colors = Array.isArray(got.cuFilter.colors) ? got.cuFilter.colors.slice() : [];
      cuFilter.customFrom = typeof got.cuFilter.customFrom === "string" ? got.cuFilter.customFrom : "";
      cuFilter.customTo = typeof got.cuFilter.customTo === "string" ? got.cuFilter.customTo : "";
      cuFilter.customDays = Array.isArray(got.cuFilter.customDays) ? got.cuFilter.customDays.slice() : [];
      cuFilter.dateBasis = typeof got.cuFilter.dateBasis === "string" ? got.cuFilter.dateBasis : "";
    } else if (got.cuDueTodayOnly === true) {
      cuFilter.dueToday = true; // migrate the legacy single checkbox
      chrome.storage.local.set({ cuFilter }).catch(() => {});
    }
    if (got.cuManualOrder && typeof got.cuManualOrder === "object") cuManualOrder = got.cuManualOrder;
  } catch (e) {}
  renderCuFilterMenu();
  cuFilterBtnLabel();
  renderClickup();
  cuSetupDrag($("cuTaskList"));

  try {
    const gm = await chrome.storage.local.get("cuFilterMode");
    cuFilterSingle = gm && gm.cuFilterMode === "single";
  } catch (e) {}
  cuPaintModeToggle(menu);
  cuPaintClearBtn(menu);
  const clearBtn = menu.querySelector("[data-fclear]");
  if (clearBtn) clearBtn.onclick = (e) => { e.stopPropagation(); cuClearAllFilters(); cuPaintClearBtn(menu); };
  const saveDefBtn = menu.querySelector("[data-fsavedef]");
  if (saveDefBtn) saveDefBtn.onclick = (e) => {
    e.stopPropagation();
    cuSaveDefaultFilter();
    saveDefBtn.textContent = "Saved \u2713";
    setTimeout(() => { saveDefBtn.textContent = "Save default"; }, 1600);
  };
  const useDefBtn = menu.querySelector("[data-fusedef]");
  if (useDefBtn) useDefBtn.onclick = async (e) => {
    e.stopPropagation();
    const ok = await cuUseDefaultFilter();
    useDefBtn.textContent = ok ? "Applied \u2713" : "None saved";
    setTimeout(() => { useDefBtn.textContent = "Use default"; }, 1600);
    cuPaintClearBtn(menu);
  };
  menu.querySelectorAll("[data-fmode]").forEach((b) => {
    b.onclick = (e) => {
      e.stopPropagation();
      cuFilterSingle = b.dataset.fmode === "single";
      if (cuFilterSingle) {
        cuTrimToSingle();
        chrome.storage.local.set({ cuFilter }).catch(() => {});
        renderCuFilterMenu();
        cuFilterBtnLabel();
        renderClickup();
      }
      cuPaintModeToggle(menu);
      chrome.storage.local.set({ cuFilterMode: cuFilterSingle ? "single" : "multi" }).catch(() => {});
    };
  });

  btn.onclick = (e) => { e.stopPropagation(); openCuFilterMenu(menu.hidden); };
  // Delegated so the dynamically-rebuilt Status/Priority boxes are handled too.
  menu.addEventListener("change", (e) => {
    const el = e.target;
    if (el && el.id === "cuSplitWeeks") { cuSplitWeeks = !!el.checked; chrome.storage.local.set({ cuSplitWeeks }).catch(() => {}); renderClickup(); return; } // a view switch, not a filter
    if (el && el.hasAttribute && el.hasAttribute("data-cf-basis")) {
      cuFilter.dateBasis = el.value || "";
      chrome.storage.local.set({ cuFilter }).catch(() => {});
      renderCuFilterMenu(); renderClickup();
      return;
    }
    if (!el || el.tagName !== "INPUT") return;
    if (el.hasAttribute("data-cf-from") || el.hasAttribute("data-cf-to")) {
      cuFilter[el.hasAttribute("data-cf-from") ? "customFrom" : "customTo"] = el.value || "";
      // Picking a date switches the custom range on (single mode clears the rest of Due).
      if (cuFilter.customFrom && !cuFilter.dueCustom) {
        const cb = menu.querySelector('input[data-cf="dueCustom"]');
        if (cb) { cb.checked = true; cuSingleClearGroup(cb); }
        CU_DATE_KEYS.forEach((x) => { cuFilter[x] = false; });
        cuFilter.dueCustom = true;
      }
      chrome.storage.local.set({ cuFilter }).catch(() => {});
      renderCuFilterMenu();
      cuFilterBtnLabel();
      renderClickup();
      return;
    }
    cuSingleClearGroup(el); // single mode: untick the rest of this group first
    // Only me / Shared with others: one or the other (neither = all).
    if (el.checked && /^(onlyMe|sharedTasks)$/.test(el.getAttribute("data-cf") || "")) cuFilter[el.getAttribute("data-cf") === "onlyMe" ? "sharedTasks" : "onlyMe"] = false;
    // One Due choice at a time (nothing ticked = today).
    if (el.checked && CU_DATE_KEYS.includes(el.getAttribute("data-cf") || "")) CU_DATE_KEYS.forEach((x) => { if (x !== el.getAttribute("data-cf")) cuFilter[x] = false; });
    if (el.hasAttribute("data-cf")) cuFilter[el.getAttribute("data-cf")] = el.checked;
    else if (el.hasAttribute("data-cf-status")) cuToggleArrayVal(cuFilter, "statuses", el.getAttribute("data-cf-status"), el.checked);
    else if (el.hasAttribute("data-cf-priority")) cuToggleArrayVal(cuFilter, "priorities", el.getAttribute("data-cf-priority"), el.checked);
    else if (el.hasAttribute("data-cf-color")) cuToggleArrayVal(cuFilter, "colors", el.getAttribute("data-cf-color"), el.checked);
    else if (el.hasAttribute("data-cf-client-all")) { cuFilter.clients = []; cuClientsCleared = !el.checked; cuFilter.clientsFlat = cuClientsCleared; } // All = no client filter (new clients included)
    else if (el.hasAttribute("data-cf-client")) cuClientTick(el);
    else return;
    chrome.storage.local.set({ cuFilter }).catch(() => {});
    renderCuFilterMenu(); // repaint unticked boxes + show/hide the custom date pickers
    cuFilterBtnLabel();
    renderClickup();
  });
  document.addEventListener("click", (e) => {
    if (!menu.hidden && !menu.contains(e.target) && e.target !== btn) openCuFilterMenu(false);
  });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !e.defaultPrevented && !menu.hidden) { e.preventDefault(); openCuFilterMenu(false); } });
})();

chrome.runtime.onMessage.addListener((msg) => {
  if (msg && msg.type === "RUN_PROGRESS") load();
  // Drive sign-in/sync phase changed in the background - repaint the sync line.
  if (msg && msg.type === "DRIVE_BUSY") load();
  // Background balance poll landed fresh credit - repaint the balance lines.
  if (msg && msg.type === "BALANCES_UPDATED") load();
  // An availability probe finished in the background - repaint the chips.
  if (msg && msg.type === "AVAILABILITY_UPDATED") load();
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  if (changes.status) load(true);
  if (changes.balances) load(true);
  if (changes.availability) load(true);
  // A settings change can alter how totals are counted (see the parent/subtask
  // estimate rule), so drop the views this page caches itself and refetch.
  // Only a real change - not Drive sync's new time stamp (_updatedAt), which
  // reloaded the whole popup / side panel on every sync.
  const setDiff = (o, n) => { o = o || {}; n = n || {}; return [...new Set(Object.keys(o).concat(Object.keys(n)))].filter((k) => k !== "_updatedAt" && JSON.stringify(o[k]) !== JSON.stringify(n[k])); };
  if (changes.settings && setDiff(changes.settings.oldValue, changes.settings.newValue).length) {
    cuCustomCache = { key: "", status: "", data: null, at: 0 };
    cuOverdueCache = { status: "", data: null, at: 0 };
    load();
  }
  if (changes.clickupState) { cuOverdueInvalidate(); cuTomorrowInvalidate(); cuLoadWhenIdle(); }
  // Filter changed on the options page -> mirror it here and repaint. Guarded so
  // a change this popup itself made (identical values) doesn't double-render.
  if (changes.cuFilterMode) {
    cuFilterSingle = changes.cuFilterMode.newValue === "single";
    cuPaintModeToggle($("cuFilterMenu"));
  }
  if (changes.cuFilter && changes.cuFilter.newValue && typeof changes.cuFilter.newValue === "object") {
    const nv = changes.cuFilter.newValue;
    let diff = false;
    for (const k of CU_FILTER_KEYS) { const b = !!nv[k]; if (cuFilter[k] !== b) { cuFilter[k] = b; diff = true; } }
    const nvS = Array.isArray(nv.statuses) ? nv.statuses : [];
    const nvP = Array.isArray(nv.priorities) ? nv.priorities : [];
    if (!cuArrEq(cuFilter.statuses, nvS)) { cuFilter.statuses = nvS.slice(); diff = true; }
    if (!cuArrEq(cuFilter.priorities, nvP)) { cuFilter.priorities = nvP.slice(); diff = true; }
    const nvC = Array.isArray(nv.clients) ? nv.clients : [];
    if (!cuArrEq(cuFilter.clients, nvC)) { cuFilter.clients = nvC.slice(); diff = true; }
    { const nl = Array.isArray(nv.colors) ? nv.colors : []; if (!cuArrEq(cuFilter.colors || [], nl)) { cuFilter.colors = nl.slice(); diff = true; } }
    for (const k of ["customFrom", "customTo", "dateBasis"]) { const v = typeof nv[k] === "string" ? nv[k] : ""; if ((cuFilter[k] || "") !== v) { cuFilter[k] = v; diff = true; } }
    { const nd = Array.isArray(nv.customDays) ? nv.customDays : []; if ((cuFilter.customDays || []).join() !== nd.join()) { cuFilter.customDays = nd.slice(); diff = true; } }
    if (diff) { renderCuFilterMenu(); cuFilterBtnLabel(); renderClickup(); }
  }
  // Custom drag order changed here or on another page -> adopt it and repaint,
  // unless a drag is in progress on this page (its own echo).
  if (changes.cuManualOrder && changes.cuManualOrder.newValue && typeof changes.cuManualOrder.newValue === "object") {
    cuManualOrder = changes.cuManualOrder.newValue;
    if (!cuDragging) renderClickup();
  }
  if (changes.theme) applyTheme(changes.theme.newValue === "dark" ? "dark" : "light");
});

setInterval(render, 30000);

// Two-way timer sync: while the popup is open, periodically pull ClickUp's live
// running-timer state so a Start/Stop done directly in ClickUp flips our button.
// CLICKUP_SYNC_RUNNING is a single lightweight GET and only rewrites clickupState
// (-> the storage listener above repaints) when the running state changed.
setInterval(() => {
  if (!document.hidden && state && state.clickup && state.clickup.configured) {
    send({ type: "CLICKUP_SYNC_RUNNING" }).catch(() => {});
  }
}, 30000);

initTheme();
initHeaderExtras();
if (window.pcmExport) window.pcmExport.attach($("cuExportBtn"), () => cuExportData);
load();
// Kick one throttled, reuse-only availability sweep per popup open. The chips
// paint instantly from cache; fresh verdicts arrive via AVAILABILITY_UPDATED.
// The background guards per-account frequency and never mints a token from here.
send({ type: "PROBE_AVAILABILITY" }).catch(() => {});
// The weekly card reads persisted state (30-min TTL), so freshly-added manual
// tracked time on date-less tasks won't show in the per-day "Tracked · no dates"
// lists until it recomputes. Nudge a background recompute on open - the storage
// listener above repaints when it lands, so this never blocks first render.
send({ type: "CLICKUP_REFRESH", forceWeekly: true, forceWeeks: true }).catch(() => {});

// ---------- "Update available" banner ----------
(async function showUpdateBanner() {
  try {
    const { updateInfo: ui, autoUpdateState: aus } = await chrome.storage.local.get(["updateInfo", "autoUpdateState"]);
    if (!ui || !ui.newer || document.getElementById("updateBanner")) return;
    // Waiting for the browser's OK (the click): say it's ready, not just "available".
    const waiting = !!(aus && aus.version === ui.latest && /^(needs-click|permission)$/.test(String(aus.reason || "")));
    const bar = document.createElement("a");
    bar.id = "updateBanner";
    bar.className = "update-banner";
    bar.href = ui.url; bar.target = "_blank"; bar.rel = "noopener";
    bar.textContent = waiting ? "v" + ui.latest + " is ready - click here to finish the update (you have v" + ui.current + ")"
      : "Update available: v" + ui.latest + " (you have v" + ui.current + ") - click to update";
    // One click downloads the zip; Ctrl/middle-click still opens the release page.
    bar.addEventListener("click", (e) => {
      if (e.ctrlKey || e.metaKey || e.button === 1) return;
      e.preventDefault();
      chrome.tabs.create({ url: chrome.runtime.getURL("update.html") });
    });
    document.body.insertBefore(bar, document.body.firstChild);
  } catch (e) {}
})();

// ---------- Agent Router visibility ----------
// settings.showAgentRouter: true / false; unset = show only if accounts exist
// (new users don't see it; existing Agent Router users keep it).
function arVisible(st) {
  const v = st && st.settings ? st.settings.showAgentRouter : undefined;
  if (v === true || v === false) return v;
  return !!(st && Array.isArray(st.accounts) && st.accounts.length);
}
function applyArVisibility(st) {
  document.body.classList.toggle("no-ar", !arVisible(st));
}

// The main task list (popup and side panel remember their own heights).
makeListResizable(document.getElementById("cuTaskList"), IN_PANEL ? "panel" : "popup");

// Hide the avatar column in a task list when every row has the same single
// assignee (in "My tasks" that's always you) - the popup is narrow and the task
// name needs the room. Mixed lists (department / everyone) keep their avatars.
(() => {
  const check = (list) => {
    const slots = [...list.querySelectorAll(".cu-task .cu-who")];
    const keys = new Set(slots.map((s) => (s.children.length <= 1 ? (s.firstChild ? s.firstChild.title : "") : "*" + s.children.length + s.textContent)));
    list.classList.toggle("who-same", slots.length > 0 && keys.size === 1 && slots[0].children.length <= 1);
  };
  const scan = () => document.querySelectorAll(".cu-tasklist").forEach(check);
  let pending = 0;
  let burst = 0;
  new MutationObserver(() => {
    if (pending) return;
    pending = 1;
    const run = () => { pending = 0; scan(); };
    if (burst++ < 3) { queueMicrotask(run); setTimeout(() => { burst = 0; }, 0); } else pending = setTimeout(run, 40); // same frame as the rows
  }).observe(document.documentElement, { childList: true, subtree: true });
  scan();
})();

// A day plan applied (or cleared) from Insights > Plan repaints the list.
if (window.PcmPlanDay) window.PcmPlanDay.onChange(() => { try { renderClickup(); } catch (e) {} });
// A task pinned / unpinned (task-notes.js) moves to / from the top of the list.
if (window.PcmTaskNotes) window.PcmTaskNotes.onChange(() => { try { renderClickup(); } catch (e) {} });

// Task list › 🧭 Plan: whatever the list shows under the current filter.
(function wireCardPlan() {
  const btn = document.getElementById("cuPlanBtn");
  if (!btn) return;
  let note = null;
  btn.addEventListener("click", (e) => {
    e.stopPropagation();
    if (!note) { note = document.createElement("div"); note.className = "pcm-note pcm-chnote"; note.style.margin = "6px 0"; const card = document.getElementById("statsCard"); const title = card && card.querySelector(".card-title"); if (title) title.after(note); else if (card) card.prepend(note); }
    if (!cuPlanShown.tasks.length) { note.hidden = false; note.className = "pcm-err pcm-chnote"; note.textContent = "No tasks are shown right now - change the filter, then plan."; return; }
    if (!window.PcmTaskPanel || !window.PcmTaskPanel.clientTools) return;
    const tools = window.PcmTaskPanel.clientTools(cuPlanShown.label, cuPlanShown.tasks, { day: true, list: true, button: btn, noteEl: note });
    tools._run();
  });
})();

// While a timer runs: the Today card's tracked figure and This week go on with it.
setInterval(() => {
  try {
    if (document.hidden) return;
    if (cuLiveCardTick) cuLiveCardTick();
    // only the number - re-drawing the whole card every 30 s made it flicker
    if (state && state.clickup && state.clickup.state && state.clickup.state.running && $("weekTrk")) {
      const cu = state.clickup, w = cuWeekWithLive(cu.state.weekly, cuLiveSinceRefresh(cu.state));
      if (w && w.today && w.friday) $("weekTrk").textContent = fmtDur(Number((cu.weeklyTo === "friday" ? w.friday : w.today).spentMs) || 0);
    }
  } catch (e) {}
}, 30000);

// A task coloured / a colour made or deleted (task-notes.js): the Colour filter and its list follow.
chrome.storage.onChanged.addListener((ch, area) => { if (area !== "local" || !(ch.taskColors || ch.taskColorLabels)) return; setTimeout(() => { try { renderCuFilterMenu(); } catch (e) {} if (Array.isArray(cuFilter.colors) && cuFilter.colors.length) { try { renderClickup(); } catch (e) {} } }, 50); });
