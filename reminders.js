// Personal reminders: the ⏰ button next to the notification bell (popup, side
// panel, Options), the "Remind me" link in a task's details, and the
// Options > Reminders tab. Reminders are stored as `reminders` in local storage;
// the background schedules them, shows them (with Snooze / Done) and backs them
// up to Google Drive with the other settings.
(function () {
  "use strict";
  const MAX_TEXT = 200, MAX_NOTE = 20000;
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  // Admin: reminders sent to everyone (see renderList / teamPanel).
  let teamAdmin = false, teamIds = new Set();
  function teamPanel(row, r, onTeam) {
    const old = row.querySelector(".rm-teampanel");
    if (old) { old.remove(); return; }
    const p = el("div", "rm-teampanel");
    p.innerHTML = '<div>Everyone\'s extension gets “<b></b>” at this time and repeat, within a few minutes. People who already have it get it updated.</div>' +
      '<label><input type="checkbox" class="rm-tforce" /> Also for people who changed or deleted it themselves</label>' +
      '<div class="rm-tbtns"><button type="button" class="rm-tsend pri">Send to everyone</button>' + (onTeam ? '<button type="button" class="rm-tstop">Stop for everyone</button>' : "") + '<button type="button" class="rm-tcancel">Cancel</button><span class="rm-tmsg"></span></div>';
    p.querySelector("b").textContent = r.text;
    const msg = p.querySelector(".rm-tmsg");
    const go = async (remove) => {
      if (remove && !confirm("Remove “" + r.text + "” from everyone's reminders?")) return;
      msg.textContent = "Sending…";
      const res = await new Promise((ok) => { try { chrome.runtime.sendMessage({ type: "ADMIN_TEAM_REMINDER", rem: r, remove: !!remove, force: p.querySelector(".rm-tforce").checked }, (x) => { void chrome.runtime.lastError; ok(x); }); } catch (e) { ok(null); } });
      msg.textContent = res && res.ok ? (remove ? "Stopped for everyone ✓" : "Sent ✓ - everyone has it within a few minutes.") : "Couldn't send: " + ((res && res.error) || "no reply");
      if (res && res.ok) { teamIds = new Set((res.team || []).filter((x) => !x.removed).map((x) => x.id)); setTimeout(() => p.remove(), 2500); }
    };
    p.querySelector(".rm-tsend").onclick = () => go(false);
    const stop = p.querySelector(".rm-tstop"); if (stop) stop.onclick = () => go(true);
    p.querySelector(".rm-tcancel").onclick = () => p.remove();
    row.appendChild(p);
  }
  // "default-cups" was a withdrawn office reminder (background removes it on update).
  const getAll = async () => { try { const g = await chrome.storage.local.get("reminders"); return Array.isArray(g.reminders) ? g.reminders.filter((r) => !(r && r.id === "default-cups")) : []; } catch (e) { return []; } };
  const setAll = async (list) => { await chrome.storage.local.set({ reminders: list }); };
  const pad = (n) => String(n).padStart(2, "0");
  const toLocalInput = (ms) => { const d = new Date(ms); return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) + "T" + pad(d.getHours()) + ":" + pad(d.getMinutes()); };
  const fromLocalInput = (v) => { const t = new Date(v).getTime(); return Number.isFinite(t) ? t : 0; };
  const REPEAT = { none: "Once", days: "On picked days", daily: "Every day", weekdays: "Weekdays", weekly: "Every week", dates: "Every month on set dates" };
  // Each reminder's own sound (the check in / check out ones default to Alarm).
  const SOUNDS = { normal: "Normal chime", danger: "Alarm", winner: "Celebration", none: "Silent" };
  // "On set dates": days of the month the reminder goes off, kept as
  // r.dates = [17, 19, 21, 25]. A month without that day (the 31st of
  // February) is SKIPPED rather than moved to the 28th, so the date picked is
  // the date you get - the form says so when a day over 28 is picked.
  const normDates = (list) => [...new Set((Array.isArray(list) ? list : []).map((n) => Math.round(Number(n))).filter((n) => n >= 1 && n <= 31))].sort((a, b) => a - b);
  const ord = (n) => n + (n % 100 >= 11 && n % 100 <= 13 ? "th" : ["th", "st", "nd", "rd"][n % 10] || "th");
  const joinAnd = (a) => (a.length < 2 ? a[0] || "" : a.slice(0, -1).join(", ") + " and " + a[a.length - 1]);
  const datesLabel = (list) => joinAnd(normDates(list).map(ord));
  // "On picked days": the calendar days ticked in the reminder's calendar, kept
  // as r.days = ["2026-10-17", "2026-10-19", ...] - any month, AD or BS. It goes
  // off on each at the time set, then moves to Past after the last one.
  const normDays = (list) => [...new Set((Array.isArray(list) ? list : []).map(String).filter((k) => /^\d{4}-\d{2}-\d{2}$/.test(k)))].sort();
  const dayAt = (k, at) => { const [y, m, d] = k.split("-").map(Number); const t = new Date(Number(at) || Date.now()); return new Date(y, m - 1, d, t.getHours(), t.getMinutes(), 0, 0).getTime(); };
  const daysLabel = (list) => {
    const ks = normDays(list);
    const y0 = new Date().getFullYear();
    return joinAnd(ks.map((k) => { const [y, m, d] = k.split("-").map(Number); return new Date(y, m - 1, d).toLocaleDateString(undefined, { month: "short", day: "numeric", ...(y !== y0 ? { year: "numeric" } : {}) }); }));
  };
  // Next time after now for a repeating reminder (same time of day).
  function nextAt(at, repeat, dates, days) {
    if (repeat === "days") {
      // The first picked day still ahead; none left = the time it had (it's done).
      const next = normDays(days).map((k) => dayAt(k, at)).find((t) => t > Date.now());
      return next || Number(at) || Date.now();
    }
    const d = new Date(Number(at) || Date.now());
    let guard = 0;
    if (repeat === "dates") {
      const days = normDates(dates);
      // No days picked can't happen from the form; if it somehow does, leave the
      // time alone rather than spin.
      if (days.length) while ((d.getTime() <= Date.now() || !days.includes(d.getDate())) && ++guard < 800) d.setDate(d.getDate() + 1);
      return d.getTime();
    }
    while ((d.getTime() <= Date.now() || (repeat === "weekdays" && (d.getDay() === 0 || d.getDay() === 6))) && ++guard < 800) d.setDate(d.getDate() + (repeat === "weekly" ? 7 : 1));
    return d.getTime();
  }
  // Attached files live in IndexedDB on this computer (too big for settings
  // storage); a reminder keeps only { id, name, type, size } for each.
  const MAX_FILES = 10, MAX_FILE = 20 * 1048576;
  const fdb = () => new Promise((ok, bad) => {
    const rq = indexedDB.open("pcm-remfiles", 1);
    rq.onupgradeneeded = () => { const db = rq.result; if (!db.objectStoreNames.contains("files")) db.createObjectStore("files", { keyPath: "id" }); };
    rq.onsuccess = () => ok(rq.result); rq.onerror = () => bad(rq.error);
  });
  const fdo = async (mode, fn) => { const db = await fdb(); return new Promise((ok, bad) => { const tx = db.transaction("files", mode); const r = fn(tx.objectStore("files")); tx.oncomplete = () => { db.close(); ok(r && r.result); }; tx.onerror = () => { db.close(); bad(tx.error); }; }); };
  const filePut = (recs) => fdo("readwrite", (s) => { for (const r of recs) s.put(r); });
  const fileGet = (id) => fdo("readonly", (s) => s.get(id));
  const fileDel = (ids) => fdo("readwrite", (s) => { for (const id of ids) s.delete(id); });
  const fmtSize = (n) => n > 1048576 ? (n / 1048576).toFixed(1) + " MB" : Math.max(1, Math.round(n / 1024)) + " KB";
  // Remove files no remaining reminder uses (a snoozed copy shares its files) -
  // and no client note either (a reminder made from a note uses the note's files).
  async function dropUnusedFiles(removed, kept) {
    const used = new Set(); for (const r of kept) for (const f of (r && r.files) || []) used.add(f.id);
    try {
      const { clientNotes } = await chrome.storage.local.get("clientNotes");
      for (const list of Object.values(clientNotes && typeof clientNotes === "object" ? clientNotes : {})) for (const n of list || []) for (const f of (n && n.files) || []) used.add(f.id);
    } catch (e) {}
    const gone = []; for (const r of removed) for (const f of (r && r.files) || []) if (!used.has(f.id)) gone.push(f.id);
    if (gone.length) await fileDel(gone).catch(() => {});
  }
  // Pictures show as small previews (the image itself, from this computer); other files as a name.
  const isImg = (m) => /^image\//.test(String((m && m.type) || "")) || /\.(png|jpe?g|gif|webp)$/i.test(String((m && m.name) || ""));
  async function thumbInto(box, m) {
    const img = el("img"); img.alt = m.name || "screenshot"; box.appendChild(img);
    const asName = () => img.replaceWith(el("span", "", "\uD83D\uDCCE " + m.name));
    try { const blob = m.blob || ((await fileGet(m.id)) || {}).blob; if (!blob) return asName(); img.src = URL.createObjectURL(blob); img.onload = () => URL.revokeObjectURL(img.src); }
    catch (e) { asName(); }
  }
  async function openFile(meta) {
    const rec = await fileGet(meta.id).catch(() => null);
    if (!rec || !rec.blob) { alert("That file isn't on this computer (attached files aren't backed up to Drive)."); return; }
    const url = URL.createObjectURL(rec.blob);
    const a = document.createElement("a");
    a.href = url;
    if (/^(image\/|application\/pdf|text\/plain)/.test(rec.type || "")) a.target = "_blank"; else a.download = rec.name || "file";
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }
  function whenLabel(ms) {
    const d = new Date(ms), now = new Date();
    const day0 = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
    const diff = Math.round((day0(d) - day0(now)) / 86400000);
    const time = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    if (diff === 0) return "Today " + time;
    if (diff === 1) return "Tomorrow " + time;
    if (diff === -1) return "Yesterday " + time;
    return d.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" }) + ", " + time;
  }
  const at9 = (daysAhead, weekday) => {
    const d = new Date(); d.setSeconds(0, 0);
    if (weekday != null) { let add = (weekday - d.getDay() + 7) % 7; if (add === 0) add = 7; d.setDate(d.getDate() + add); }
    else d.setDate(d.getDate() + daysAhead);
    d.setHours(9, 0, 0, 0);
    return d.getTime();
  };
  // Tasks the extension already knows (for linking a reminder to a task).
  async function knownTasks() {
    try {
      const { clickupState: st } = await chrome.storage.local.get("clickupState");
      if (!st) return [];
      const seen = new Map();
      for (const arr of [st.tasks, st.todayFilter && st.todayFilter.tasks, st.thisWeek && st.thisWeek.tasks, st.nextWeek && st.nextWeek.tasks, st.deadlineTasks]) {
        for (const t of Array.isArray(arr) ? arr : []) if (t && t.id && t.name && !seen.has(String(t.id))) seen.set(String(t.id), { id: String(t.id), name: String(t.name), url: t.url || "https://app.clickup.com/t/" + t.id });
      }
      return [...seen.values()];
    } catch (e) { return []; }
  }

  const css = document.createElement("style");
  css.textContent = `
    .rm-btn { border: none; background: none; cursor: pointer; font-size: 14px; padding: 2px 4px; line-height: 1; color: var(--text); position: relative; }
    .rm-btn .rm-n { position: absolute; top: -4px; right: -5px; min-width: 14px; height: 14px; padding: 0 3px; box-sizing: border-box; border-radius: 99px; background: var(--indigo); color: #fff; font: 700 9px/14px sans-serif; text-align: center; }
    .rm-pop { position: fixed; z-index: 1001; box-sizing: border-box; width: 340px; max-width: calc(100vw - 16px); max-height: calc(100vh - 16px); overflow-y: auto; overscroll-behavior: contain; background: var(--card); color: var(--text); border: 1px solid var(--border); border-radius: 10px; box-shadow: 0 12px 28px rgba(0,0,0,.2); padding: 10px; font-size: 12.5px; }
    .rm-pop h4 { margin: 0 0 8px; font-size: 12px; text-transform: uppercase; letter-spacing: .04em; color: var(--muted); display: flex; align-items: center; gap: 6px; }
    .rm-pop h4 a { margin-left: auto; text-transform: none; letter-spacing: 0; font-weight: 500; color: var(--indigo); cursor: pointer; font-size: 11.5px; }
    .rm-form { display: flex; flex-direction: column; gap: 7px; }
    .rm-form input[type=text], .rm-form input[type=datetime-local], .rm-form select { font: inherit; font-size: 12.5px; padding: 5px 8px; border-radius: 7px; border: 1px solid var(--border); background: var(--field, var(--card)); color: var(--text); box-sizing: border-box; width: 100%; min-width: 0; }
    .rm-form input:focus, .rm-form select:focus { outline: 2px solid var(--indigo); outline-offset: -1px; }
    .rm-chips { display: flex; flex-wrap: wrap; gap: 5px; }
    .rm-chip { font: inherit; font-size: 11.5px; padding: 3px 9px; border-radius: 99px; border: 1px solid var(--border); background: var(--bg2); color: var(--text); cursor: pointer; }
    .rm-chip.on { border-color: var(--indigo); color: var(--indigo); background: rgba(99,102,241,.12); }
    .rm-row2 { display: flex; gap: 6px; }
    .rm-row2 > * { flex: 1; }
    /* "On set dates": the days of the month, 7 across so it reads like a month
       and still fits the 300px card. The [hidden] rule needs to be here and not
       left to the browser: a class with display: grid beats the plain [hidden]. */
    .rm-dates { display: grid; gap: 5px; }
    .rm-dates[hidden] { display: none; }
    .rm-sub .rm-futsal { display: inline-flex; align-items: center; gap: 4px; margin: 0; font: inherit; color: inherit; } .rm-futsal select, .rm-futsal input { width: auto; padding: 1px 4px; font-size: 12px; }
    .rm-dgrid { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 4px; }
    .rm-dcell { font: inherit; font-size: 11.5px; padding: 5px 0; min-height: 26px; border-radius: 6px; border: 1px solid var(--border); background: var(--bg2); color: var(--text); cursor: pointer; }
    .rm-dcell.on { border-color: var(--indigo); background: var(--indigo); color: #fff; font-weight: 700; }
    .rm-dnote { font-size: 11.5px; color: var(--muted); }
    .rm-task { display: flex; align-items: center; gap: 6px; font-size: 11.5px; color: var(--muted); }
    .rm-task b { color: var(--text); font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
    .rm-task button { border: 0; background: none; color: var(--muted); cursor: pointer; padding: 0 2px; }
    .rm-foot { display: flex; align-items: center; gap: 8px; }
    .rm-foot .rm-msg { flex: 1; font-size: 11.5px; color: var(--muted); }
    .rm-foot .rm-msg.err { color: var(--red, #dc2626); }
    .rm-save { font: inherit; font-size: 12px; font-weight: 600; padding: 5px 14px; border-radius: 7px; border: 1px solid var(--indigo); background: var(--indigo); color: #fff; cursor: pointer; }
    .rm-list { margin-top: 14px; display: flex; flex-direction: column; }
    .rm-list h3 { margin: 12px 0 4px; font-size: 11px; text-transform: uppercase; letter-spacing: .05em; color: var(--muted); display: flex; align-items: center; gap: 8px; }
    .rm-list h3 button { margin-left: auto; font: inherit; text-transform: none; letter-spacing: 0; font-size: 11.5px; border: 0; background: none; color: var(--indigo); cursor: pointer; }
    .rm-item { display: flex; align-items: flex-start; gap: 10px; padding: 8px 2px; border-top: 1px solid var(--border); }
    .rm-item:first-of-type { border-top: 0; }
    .rm-item .rm-t { flex: 1; min-width: 0; }
    .rm-item .rm-t div:first-child { font-weight: 600; overflow-wrap: anywhere; }
    .rm-item .rm-sub { font-size: 11.5px; color: var(--muted); margin-top: 2px; display: flex; flex-wrap: wrap; gap: 4px 10px; }
    .rm-item .rm-sub a { color: var(--indigo); }
    .rm-item.past .rm-t div:first-child { font-weight: 500; opacity: .7; }
    .rm-item button { flex: none; font: inherit; font-size: 11.5px; padding: 2px 8px; border-radius: 7px; border: 1px solid var(--border); background: var(--bg2); color: var(--text); cursor: pointer; }
    .rm-empty { color: var(--muted); font-style: italic; padding: 6px 2px; }
    .rm-files { display: flex; flex-wrap: wrap; gap: 5px; }
    .rm-file { display: inline-flex; align-items: center; gap: 4px; max-width: 100%; font-size: 11.5px; padding: 2px 4px 2px 8px; border: 1px solid var(--border); border-radius: 99px; background: var(--bg2); color: var(--text); cursor: pointer; }
    .rm-file.img { padding: 2px; border-radius: 7px; cursor: zoom-in; }
    .rm-file.img img { display: block; width: 64px; height: 48px; object-fit: cover; border-radius: 5px; }
    .rm-file.img button { align-self: flex-start; }
    .rm-note { margin: 6px 0; } .rm-note .md-area { min-height: 46px; max-height: 220px; overflow-y: auto; font-size: 12.5px; }
    .rm-note-ta { box-sizing: border-box; width: 100%; min-height: 60px; margin: 6px 0; font: inherit; font-size: 12.5px; padding: 6px 8px; border-radius: 7px; border: 1px solid var(--border); background: var(--card); color: var(--text); resize: vertical; }
    .rm-notetx { margin: 4px 0 2px; font-size: 12px; color: var(--text); max-height: 160px; overflow-y: auto; } .rm-notetx p { margin: 2px 0; }
    /* ---- the Reminders tab: New reminder on the left, the lists on the right ---- */
    .rm-page { display: grid; grid-template-columns: minmax(320px, 400px) minmax(0, 1fr); gap: 22px; align-items: start; margin-top: 4px; }
    @media (max-width: 1050px) { .rm-page { grid-template-columns: minmax(0, 1fr); } .rm-new { position: static; } }
    .rm-new { position: sticky; top: 12px; border: 1px solid var(--border); border-radius: 12px; padding: 14px; background: var(--bg2, transparent); }
    .rm-new h3, .rm-page .rm-list h3 { margin: 0 0 10px; font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: .06em; color: var(--muted); }
    .rm-page .rm-form { gap: 9px; }
    .rm-page .rm-form input[type=text], .rm-page .rm-form input[type=datetime-local], .rm-page .rm-form select { min-height: 34px; font-size: 13px; padding: 6px 10px; border-radius: 8px; background: var(--card); }
    /* Meetings: every meeting to come, by day */
    .rm-meet { border: 1px solid var(--border); border-radius: 12px; padding: 12px 14px; background: var(--card); container-type: inline-size; }
    .rm-meet h3 { margin: 0; font-size: 13.5px; font-weight: 700; color: var(--text); }
    .rm-meet .mt-head { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; }
    .rm-meet .mt-head h3 { margin-right: auto; }
    .rm-meet .mt-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; margin: 4px 0 2px; font-size: 12px; color: var(--muted); }
    .rm-meet button, .rm-meet select { font: inherit; font-size: 12px; font-weight: 600; padding: 3px 10px; border-radius: 7px; border: 1px solid var(--border); background: var(--bg2); color: var(--text); cursor: pointer; }
    .rm-meet button.go { background: var(--indigo); border-color: var(--indigo); color: #fff; }
    .rm-meet button.link { border: 0; background: none; padding: 0; color: var(--muted); font-weight: 500; text-decoration: underline; text-underline-offset: 2px; }
    .rm-meet label { display: inline-flex; align-items: center; gap: 6px; margin: 0; font: inherit; font-size: 12px; color: var(--muted); white-space: nowrap; } .rm-meet select { width: auto; margin: 0; }
    .rm-meet button:disabled { opacity: .6; cursor: default; }
    .rm-meet .err { color: var(--red, #dc2626); }
    /* Waiting for an answer: one row per meeting, however many dates it has */
    .rm-meet .mt-ask { margin: 10px 0 4px; padding: 8px 12px; border-radius: 10px; background: color-mix(in srgb, var(--indigo) 8%, var(--card)); }
    .rm-meet .mt-ask > .mt-head { font-size: 12.5px; font-weight: 700; } .rm-meet .mt-ask > .mt-head span { margin-right: auto; }
    .rm-meet .mt-q { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 6px; padding: 6px 0; border-top: 1px solid var(--border); font-size: 13px; }
    .rm-meet .mt-ask > .mt-head + .mt-q { margin-top: 6px; }
    .rm-meet .mt-q > div { flex: 1 1 200px; min-width: 0; } .rm-meet small { color: var(--muted); font-size: 11.5px; }
    .rm-meet .mt-q small { display: block; }
    /* Every meeting to come: a date tile, then that day's meetings, one line each */
    .rm-meet .mt-day { display: flex; gap: 12px; align-items: flex-start; padding: 7px 0; border-top: 1px solid var(--border); }
    .rm-meet .mt-tile { flex: 0 0 46px; box-sizing: border-box; text-align: center; border: 1px solid var(--border); border-radius: 9px; padding: 2px 0 3px; background: var(--bg2); line-height: 1.15; }
    .rm-meet .mt-tile small { display: block; font-size: 10px; text-transform: uppercase; letter-spacing: .03em; } .rm-meet .mt-tile b { display: block; font-size: 16px; }
    .rm-meet .mt-day.today .mt-tile { background: var(--indigo); border-color: var(--indigo); color: #fff; } .rm-meet .mt-day.today .mt-tile small { color: inherit; }
    .rm-meet .mt-rows { flex: 1; min-width: 0; align-self: center; }
    .rm-meet .mt-row { display: flex; align-items: center; gap: 4px 12px; min-height: 30px; font-size: 13px; }
    .rm-meet .mt-row time { flex: 0 0 136px; color: var(--muted); font-variant-numeric: tabular-nums; }
    .rm-meet .mt-row > div { flex: 1; min-width: 0; overflow-wrap: anywhere; } .rm-meet .mt-row > div small { margin-left: 8px; }
    .rm-meet .mt-row .noans { color: var(--amber, #b45309); font-weight: 600; }
    .rm-meet .mt-row.now time { color: var(--green, #16a34a); font-weight: 700; }
    #meetList:not(:empty) + #remList { margin-top: 16px; }
    @media (max-width: 620px) { .rm-page .rm-item { flex-wrap: wrap; } .rm-page .rm-item .rm-t { flex-basis: 180px; } }
    /* by the card's own width, not the window's: beside the form it is narrow in a wide window too */
    @container (max-width: 560px) { .rm-meet .mt-row { flex-wrap: wrap; padding: 3px 0; } .rm-meet .mt-row time { flex-basis: 100%; } .rm-meet .mt-row > div { flex-basis: 150px; } .rm-meet .mt-q > div { flex-basis: 100%; } }
    .rm-page .rm-note { margin: 0; } .rm-page .rm-note .md-area { min-height: 70px; }
    .rm-page .rm-chips { gap: 6px; } .rm-page .rm-chip { padding: 4px 11px; font-size: 12px; }
    .rm-page .rm-row2 { gap: 8px; }
    .rm-page .rm-for { gap: 6px; } .rm-page .rm-for input[type=text] { min-height: 30px; }
    .rm-page .rm-foot { margin-top: 2px; } .rm-page .rm-save { padding: 7px 22px; font-size: 13px; border-radius: 8px; }
    .rm-page .rm-list { margin-top: 0; gap: 0; }
    .rm-page .rm-list h3 { display: flex; align-items: center; margin: 16px 0 8px; } .rm-page .rm-list h3:first-child { margin-top: 0; }
    .rm-page .rm-list [data-long] { display: flex; flex-direction: column; gap: 8px; }
    .rm-page .rm-item { border: 1px solid var(--border); border-radius: 10px; padding: 11px 12px; gap: 8px 14px; background: var(--card); transition: border-color .15s, box-shadow .15s; }
    .rm-page .rm-item:first-of-type { border-top: 1px solid var(--border); }
    .rm-page .rm-item:hover { border-color: var(--indigo); box-shadow: 0 2px 10px rgba(0,0,0,.05); }
    .rm-page .rm-item .rm-t div:first-child { font-size: 13.5px; }
    .rm-page .rm-item .rm-sub { margin-top: 3px; }
    .rm-page .rm-item .rm-acts { gap: 4px; align-items: center; }
    .rm-page .rm-item .rm-acts button { font-size: 11.5px; padding: 3px 9px; border-radius: 7px; border: 1px solid transparent; background: none; color: var(--muted); }
    .rm-page .rm-item .rm-acts button:hover { background: var(--bg2); color: var(--text); border-color: var(--border); }
    .rm-page .rm-item .rm-acts button.main { border-color: var(--border); background: var(--bg2); color: var(--text); font-weight: 600; }
    .rm-page .rm-item .rm-acts button.del:hover { color: var(--red, #dc2626); border-color: var(--red, #dc2626); background: none; }
    .rm-notetx.fold { max-height: 5.4em; overflow: hidden; -webkit-mask-image: linear-gradient(#000 60%, transparent); mask-image: linear-gradient(#000 60%, transparent); }
    .rm-page .rm-notetx { max-height: none; margin-top: 7px; padding: 8px 10px; border-radius: 8px; background: var(--bg2); line-height: 1.5; }
    .rm-page .rm-notetx.fold { max-height: 6.6em; }
    .rm-page .rm-notetx ul { margin: 3px 0; padding-left: 18px; }
    .rm-item .rm-more, .rm-more { border: 0; background: none; padding: 4px 0 0; font: inherit; font-size: 11.5px; font-weight: 600; color: var(--indigo); cursor: pointer; }
    .rm-form input[type=text], .rm-form input[type=datetime-local], .rm-form select { height: 32px; box-sizing: border-box; width: 100%; padding: 0 10px; font-size: 12.5px; border-radius: 8px; margin: 0; }
    .rm-form .rm-for input[type=text] { width: auto; height: 30px; }
    .rm-form .md-ed { border: 1px solid var(--border); border-radius: 8px; }
    .rm-form .md-ed:focus-within { border-color: var(--indigo); }
    .rm-form .md-tb { flex-wrap: nowrap; overflow-x: auto; scrollbar-width: none; gap: 1px; padding: 3px 4px; }
    .rm-form .md-tb::-webkit-scrollbar { display: none; }
    .rm-form .md-tb button { flex: none; height: 24px; min-height: 0; padding: 0 4px; margin: 0; font-size: 11.5px; line-height: 1; border: 1px solid transparent; border-radius: 5px; background: none; box-shadow: none; color: var(--text); }
    .rm-form .md-tb button:hover { border-color: var(--border); background: var(--card); }
    .rm-form .md-area { min-height: 56px; padding: 7px 10px; font-size: 12.5px; }
    .rm-form .rm-chips { display: flex; flex-wrap: wrap; gap: 5px; }
    .rm-form .rm-chip { flex: 1 1 auto; height: 28px; padding: 0 10px; margin: 0; text-align: center; white-space: nowrap; box-shadow: none; }
    .rm-form .rm-row2 > * { min-width: 0; }
    .rm-foot { flex-wrap: nowrap; }
    .rm-foot .rm-files { flex: 1; min-width: 0; align-items: center; }
    .rm-form .rm-attach { height: 30px; padding: 0 10px; margin: 0; box-shadow: none; }
    .rm-form .rm-save { height: 32px; padding: 0 18px; margin: 0; flex: none; }
    .rm-form > .rm-msg { font-size: 11.5px; color: var(--muted); } .rm-form > .rm-msg:empty { display: none; } .rm-form > .rm-msg.err { color: var(--red, #dc2626); }
    .rm-file span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 170px; }
    .rm-file button { border: 0; background: none; color: var(--muted); cursor: pointer; padding: 0 3px; }
    .rm-attach { font: inherit; font-size: 11.5px; padding: 3px 9px; border-radius: 7px; border: 1px solid var(--border); background: var(--bg2); color: var(--text); cursor: pointer; }
    .rm-form.over { outline: 2px dashed var(--indigo); outline-offset: 4px; border-radius: 6px; }
    .rm-item.focus { background: rgba(99,102,241,.1); border-radius: 8px; }
    .rm-item .rm-acts { flex: none; display: flex; gap: 6px; flex-wrap: wrap; justify-content: flex-end; }
    .rm-item { flex-wrap: wrap; }
    .rm-team { margin-left: 6px; font-size: 10.5px; font-weight: 700; color: var(--indigo, #6366f1); }
    .rm-teampanel { flex-basis: 100%; margin-top: 8px; padding: 10px 12px; border: 1px solid var(--indigo, #6366f1); border-radius: 8px; background: rgba(99,102,241,.07); font-size: 12px; display: grid; gap: 6px; }
    .rm-teampanel label { display: flex; gap: 6px; align-items: center; }
    .rm-tbtns { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
    .rm-tbtns button.pri { background: var(--indigo, #6366f1); color: #fff; border-color: var(--indigo, #6366f1); }
    .rm-tmsg { color: var(--muted); }
    .rm-item.paused .rm-t div:first-child { opacity: .55; }
    .rm-item .rm-sub .rm-paused { color: var(--amber, #d97706); font-weight: 600; }
    .rm-item .rm-files { margin-top: 5px; }
    .rm-for { display: flex; flex-wrap: wrap; align-items: center; gap: 5px; font-size: 12px; }
    .rm-for > b { font-weight: 600; color: var(--muted); }
    .rm-for label { display: inline-flex; align-items: center; gap: 4px; }
    .rm-person { display: inline-flex; align-items: center; gap: 3px; padding: 2px 4px 2px 8px; border-radius: 999px; border: 1px solid var(--border); background: var(--bg2); font-size: 11.5px; cursor: pointer; }
    .rm-person.on { background: var(--indigo, #6366f1); border-color: var(--indigo, #6366f1); color: #fff; }
    .rm-person button { border: 0; background: none; color: inherit; cursor: pointer; padding: 0 3px; }
    .rm-for input[type="text"] { flex: 1; min-width: 120px; font: inherit; font-size: 12px; }
    .rm-to { color: var(--indigo, #6366f1); }
  `;
  document.head.appendChild(css);

  // The add form. opts.task = { id, name, url } to link it to a task;
  // opts.at / opts.repeat / opts.sound prefill (Duplicate, Edit);
  // opts.editId = save over that reminder instead of adding one (Edit);
  // opts.noteId = the task note it was made from (that note shows its ⏰ time).
  function buildForm(opts, onSaved) {
    const f = el("form", "rm-form");
    const text = el("input");
    text.type = "text"; text.maxLength = MAX_TEXT; text.placeholder = "Remind me to…";
    if (opts && opts.text) text.value = String(opts.text).slice(0, MAX_TEXT); // e.g. from a client note
    f.appendChild(text);
    // Notes: the same formatted box as task notes (lines, lists, links, checkboxes; a paste from an AI or a
    // web page keeps its formatting). Saved as Markdown. A pasted screenshot goes to the pictures below.
    const NOTE_PH = "Notes (optional): steps, links, a reply to send… Paste a screenshot with Ctrl+V";
    const mkNote = (md) => { const e = window.PcmMd && window.PcmMd.editor ? window.PcmMd.editor(String(md || ""), { maxLength: MAX_NOTE, placeholder: NOTE_PH }) : (() => { const ta = el("textarea", "rm-note-ta"); ta.maxLength = MAX_NOTE; ta.placeholder = NOTE_PH; ta.value = String(md || ""); ta.getMarkdown = () => ta.value; return ta; })(); e.classList.add("rm-note"); const raw = e.querySelector(".md-tb [data-raw]"); if (raw) raw.textContent = "MD"; return e; }; // short, so the toolbar fits the narrow card
    let noteEd = mkNote(opts && opts.note);
    f.appendChild(noteEd);

    let task = opts && opts.task && opts.task.id ? { id: String(opts.task.id), name: String(opts.task.name || "Task"), url: opts.task.url || "https://app.clickup.com/t/" + opts.task.id } : null;
    const taskBox = el("div");
    const taskIn = el("input");
    taskIn.type = "text"; taskIn.placeholder = "Link a task (optional) - type to search";
    const listId = "rmTasks" + uid();
    taskIn.setAttribute("list", listId);
    const dl = el("datalist"); dl.id = listId;
    let tasks = [];
    knownTasks().then((t) => { tasks = t; dl.innerHTML = ""; for (const x of t.slice(0, 300)) { const o = el("option"); o.value = x.name; dl.appendChild(o); } });
    const paintTask = () => {
      taskBox.textContent = "";
      if (task) {
        const row = el("div", "rm-task");
        row.append("Task:", el("b", "", task.name));
        const x = el("button", "", "✕"); x.type = "button"; x.title = "Unlink the task";
        x.onclick = () => { task = null; paintTask(); };
        row.appendChild(x);
        taskBox.appendChild(row);
      } else taskBox.append(taskIn, dl);
    };
    taskIn.onchange = () => {
      const v = taskIn.value.trim().toLowerCase();
      const hit = tasks.find((t) => t.name.toLowerCase() === v);
      if (hit) { task = hit; if (!text.value.trim()) text.value = hit.name.slice(0, MAX_TEXT); paintTask(); }
    };
    paintTask();
    f.appendChild(taskBox);

    // For: me and / or other people. The task's other assignees are offered;
    // "+ person" finds anyone in the ClickUp workspace. Theirs reaches their
    // extension (Team hub) when it goes off, or - for someone without the
    // extension, on a task - a ClickUp comment assigned to them.
    const forBox = el("div", "rm-for");
    const meCb = el("input"); meCb.type = "checkbox"; meCb.checked = !(opts && opts.forMe === false);
    const meLab = el("label"); meLab.append(meCb, "Me");
    const people = []; // { id, name, on }
    const addPerson = (id, name, on) => { id = String(id || ""); if (!/^\d+$/.test(id)) return; const have = people.find((p) => p.id === id); if (have) { if (on) have.on = true; return; } people.push({ id, name: String(name || "User " + id), on: !!on }); };
    for (const p of (opts && Array.isArray(opts.people) ? opts.people : [])) addPerson(p.id, p.username || p.name, false);
    for (const p of (opts && Array.isArray(opts.to) ? opts.to : [])) addPerson(p.id, p.name, true);
    const chipsBox = el("span");
    const findIn = el("input"); findIn.type = "text"; findIn.placeholder = "+ person (anyone in the workspace)";
    const pdl = el("datalist"); pdl.id = "rmPeople" + uid(); findIn.setAttribute("list", pdl.id);
    let roster = [];
    const fillRoster = () => { pdl.innerHTML = ""; for (const m of roster.slice(0, 500)) { const o = el("option"); o.value = m.name; pdl.appendChild(o); } };
    // The workspace people (for + person) and who I am (I'm the "Me" box, not a chip).
    try {
      chrome.runtime.sendMessage({ type: "CLICKUP_DEPT_DATA" }, (r) => {
        void chrome.runtime.lastError;
        const me = String((r && r.userId) || "");
        roster = ((r && r.members) || []).filter((m) => m && String(m.id) !== me).map((m) => ({ id: String(m.id), name: String(m.name || m.username || "") }));
        fillRoster();
        if (me) { for (let i = people.length - 1; i >= 0; i--) if (people[i].id === me) people.splice(i, 1); paintFor(); }
      });
    } catch (e) {}
    findIn.onchange = () => {
      const v = findIn.value.trim().toLowerCase();
      const hit = roster.find((m) => m.name.toLowerCase() === v);
      if (hit) { addPerson(hit.id, hit.name, true); findIn.value = ""; paintFor(); }
    };
    const paintFor = () => {
      chipsBox.textContent = "";
      for (const p of people) {
        const c = el("span", "rm-person" + (p.on ? " on" : ""), p.name);
        c.title = p.on ? "Gets this reminder - click to leave them out" : "Click to remind them too";
        c.onclick = () => { p.on = !p.on; paintFor(); };
        chipsBox.appendChild(c);
      }
      text.placeholder = meCb.checked ? (people.some((p) => p.on) ? "Remind us to…" : "Remind me to…") : "Remind them to…";
    };
    meCb.onchange = paintFor;
    forBox.append(el("b", "", "For"), meLab, chipsBox, findIn, pdl);
    paintFor();
    f.appendChild(forBox);

    const chips = el("div", "rm-chips");
    const dt = el("input");
    dt.type = "datetime-local";
    // Named so the calendar says "reminder time", and required so it doesn't
    // offer "No reminder time" - a reminder without one isn't a reminder.
    dt.required = true;
    dt.dataset.pcalWhat = "reminder time";
    dt.title = "When to remind you - click to pick the day and the time (tick several days in the calendar for a reminder on each)";
    // The calendar lets several days be ticked here; they come back in data-pcal-days.
    dt.dataset.pcalMulti = "1";
    if (opts && opts.repeat === "days" && normDays(opts.days).length) dt.dataset.pcalDays = normDays(opts.days).join(",");
    const def = new Date(Date.now() + 60 * 60000); def.setMinutes(Math.ceil(def.getMinutes() / 5) * 5, 0, 0);
    dt.value = toLocalInput(opts && Number(opts.at) > 0 ? Number(opts.at) : def.getTime());
    const quick = [["Now", () => Date.now()], ["In 15 min", () => Date.now() + 15 * 60000], ["In 1 hour", () => Date.now() + 60 * 60000], ["Tomorrow 9:00", () => at9(1)], ["Monday 9:00", () => at9(0, 1)]];
    for (const [label, fn] of quick) {
      const c = el("button", "rm-chip", label); c.type = "button";
      c.onclick = () => { dt.value = toLocalInput(fn()); chips.querySelectorAll(".rm-chip").forEach((x) => x.classList.toggle("on", x === c)); };
      chips.appendChild(c);
    }
    dt.oninput = () => chips.querySelectorAll(".rm-chip").forEach((x) => x.classList.remove("on"));
    // Several days ticked in the calendar = "On picked days"; one day again = once.
    const pickedDays = () => normDays(String(dt.dataset.pcalDays || "").split(","));
    dt.addEventListener("change", () => {
      const ks = pickedDays();
      if (ks.length > 1) rep.value = "days";
      else if (rep.value === "days") rep.value = "none";
      paintDates();
    });
    f.appendChild(chips);
    const row2 = el("div", "rm-row2");
    const rep = el("select");
    for (const [v, l] of Object.entries(REPEAT)) { const o = el("option", "", l); o.value = v; rep.appendChild(o); }
    rep.title = "Repeat";
    if (opts && opts.repeat && REPEAT[opts.repeat]) rep.value = opts.repeat;
    row2.append(dt, rep);
    f.appendChild(row2);

    // "On set dates" - which days of the month. Hidden until that repeat is
    // picked, so the card stays the size it was for everyone else.
    let dates = normDates(opts && opts.dates);
    const datesBox = el("div", "rm-dates");
    const datesGrid = el("div", "rm-dgrid");
    const datesNote = el("div", "rm-dnote");
    const daysNote = el("div", "rm-dnote");
    const paintDates = () => {
      const ks = pickedDays();
      daysNote.hidden = rep.value !== "days";
      daysNote.textContent = ks.length > 1
        ? "On " + daysLabel(ks) + " at " + new Date(fromLocalInput(dt.value) || Date.now()).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) + ". Click the date box to tick or untick days."
        : "Click the date box and tick the days in the calendar (any month) - or Ctrl+click them - then set the time once.";
      datesBox.hidden = rep.value !== "dates";
      for (const b of datesGrid.children) b.classList.toggle("on", dates.includes(Number(b.dataset.d)));
      const short = dates.some((n) => n > 28);
      datesNote.textContent = !dates.length
        ? "Pick the days of the month it should go off - e.g. the 17th, 19th, 21st and 25th."
        : "Every month on the " + datesLabel(dates) + (short ? ". A month without that day is skipped." : ".");
    };
    for (let n = 1; n <= 31; n++) {
      const b = el("button", "rm-dcell", String(n));
      b.type = "button";
      b.dataset.d = String(n);
      b.title = "The " + ord(n) + " of every month";
      b.onclick = () => { dates = dates.includes(n) ? dates.filter((x) => x !== n) : normDates([...dates, n]); paintDates(); };
      datesGrid.appendChild(b);
    }
    datesBox.append(datesGrid, datesNote);
    f.appendChild(datesBox);
    f.appendChild(daysNote);
    // Picking the mode brings the grid into view: in the 360px popup the card
    // scrolls, and the grid sits below the fold - having to hunt for it is the
    // same complaint all over again. Only on a change, so opening an existing
    // "On set dates" reminder for editing doesn't jump away from its text.
    rep.onchange = () => { paintDates(); if (rep.value === "dates") { try { datesBox.scrollIntoView({ block: "nearest" }); } catch (e) {} } if (rep.value === "days" && pickedDays().length < 2) { try { dt.showPicker(); } catch (e) {} } };
    paintDates();
    const row3 = el("div", "rm-row2");
    const snd = el("select");
    for (const [v, l] of Object.entries(SOUNDS)) { const o = el("option", "", "\uD83D\uDD14 " + l); o.value = v; snd.appendChild(o); }
    snd.title = "The sound this reminder plays (follows the volume setting)";
    snd.value = opts && opts.sound && SOUNDS[opts.sound] ? opts.sound : "normal";
    row3.append(snd);
    f.appendChild(row3);

    // Files: 📎, Ctrl+V a screenshot, or drop files on the card.
    // Files already stored elsewhere (a client note's screenshots) are reused, not copied.
    const pending = (opts && Array.isArray(opts.files) ? opts.files : []).map((m) => ({ ...m, existing: true }));
    const filesBox = el("div", "rm-files");
    const fileIn = el("input"); fileIn.type = "file"; fileIn.multiple = true; fileIn.hidden = true;
    const attach = el("button", "rm-attach", "\uD83D\uDCCE Attach or paste a screenshot"); attach.type = "button";
    attach.title = "Attach screenshots or files (you can also paste a screenshot with Ctrl+V, or drop files here)";
    const paintFiles = () => {
      filesBox.textContent = "";
      pending.forEach((p, i) => {
        const c = el("span", "rm-file" + (isImg(p) ? " img" : "")); c.title = p.name + " (" + fmtSize(p.size) + ")";
        if (isImg(p)) thumbInto(c, p); else c.appendChild(el("span", "", p.name));
        const x = el("button", "", "\u2715"); x.type = "button"; x.title = "Remove";
        x.onclick = () => { pending.splice(i, 1); paintFiles(); };
        c.appendChild(x); filesBox.appendChild(c);
      });
      filesBox.appendChild(attach);
    };
    const addFiles = (list) => {
      for (const f of [...list]) {
        if (pending.length >= MAX_FILES) { say("Up to " + MAX_FILES + " files per reminder.", true); break; }
        if (f.size > MAX_FILE) { say(f.name + " is over 20 MB.", true); continue; }
        const name = f.name && f.name !== "image.png" ? f.name : "screenshot-" + (() => { const d = new Date(); return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) + "-" + pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds()); })() + ".png";
        pending.push({ id: uid(), name, type: f.type || "application/octet-stream", size: f.size, blob: f });
      }
      paintFiles();
    };
    attach.onclick = () => fileIn.click();
    fileIn.onchange = () => { addFiles(fileIn.files || []); fileIn.value = ""; };
    f.addEventListener("paste", (e) => { const fl = [...((e.clipboardData && e.clipboardData.files) || [])]; if (fl.length) { e.preventDefault(); e.stopPropagation(); addFiles(fl); } });
    f.addEventListener("dragover", (e) => { e.preventDefault(); f.classList.add("over"); });
    f.addEventListener("dragleave", () => f.classList.remove("over"));
    f.addEventListener("drop", (e) => { e.preventDefault(); e.stopPropagation(); f.classList.remove("over"); addFiles((e.dataTransfer && e.dataTransfer.files) || []); });
    paintFiles();
    f.appendChild(fileIn);

    const foot = el("div", "rm-foot");
    const msg = el("span", "rm-msg");
    const save = el("button", "rm-save", "Save");
    save.type = "submit";
    foot.append(filesBox, save);
    f.append(foot, msg);
    const say = (t, bad) => { msg.textContent = t; msg.classList.toggle("err", !!bad); };

    f.onsubmit = async (e) => {
      e.preventDefault();
      const note = String(noteEd.getMarkdown() || "").trim().slice(0, MAX_NOTE);
      const noteLine = (note.replace(/[#*_~`>]|\[[ x]\]/g, "").split("\n").find((l) => l.trim()) || "").trim();
      const words = text.value.trim() || noteLine || (task ? task.name : "") || (pending.length ? pending[0].name : "");
      if (!words) { say("Write what to remind you about.", true); text.focus(); return; }
      const to = people.filter((p) => p.on).map((p) => ({ id: p.id, name: p.name }));
      if (!meCb.checked && !to.length) { say("Pick who gets it: you, someone else, or both.", true); return; }
      let at = fromLocalInput(dt.value);
      if (!at) { say("Pick a date and time.", true); return; }
      // "Weekdays" never starts on a weekend: move to the next Monday, same time.
      if (rep.value === "weekdays") { const d = new Date(at); while (d.getDay() === 0 || d.getDay() === 6) d.setDate(d.getDate() + 1); at = d.getTime(); }
      // "On set dates" starts on the first day picked, at the time picked - so
      // the day in the box doesn't have to be one of them.
      if (rep.value === "dates") {
        if (!dates.length) { say("Pick the days of the month it should go off.", true); return; }
        at = nextAt(at, "dates", dates);
      }
      // "On picked days": the first ticked day still ahead, at the time set.
      const days = rep.value === "days" ? pickedDays() : [];
      if (rep.value === "days") {
        if (days.length < 1) { say("Click the date box and tick the days it should go off.", true); return; }
        const next = days.map((k) => dayAt(k, at)).find((t) => t > Date.now() - 90000);
        if (!next) { say("All the days ticked have passed - tick later ones.", true); return; }
        at = next;
      }
      if (at < Date.now() - 90000 && rep.value === "none") { say("That time has passed - pick a later one.", true); return; }
      const fresh = pending.filter((p) => !p.existing);
      if (fresh.length) {
        save.disabled = true; say("Saving files\u2026");
        try { await filePut(fresh.map((p) => ({ id: p.id, name: p.name, type: p.type, size: p.size, blob: p.blob, at: Date.now() }))); }
        catch (err) { save.disabled = false; say("Couldn't save the files (is the disk full?).", true); return; }
        save.disabled = false;
      }
      const list = await getAll(); // after the files are stored: one may have gone off meanwhile
      const editing = opts && opts.editId ? list.find((x) => x && x.id === opts.editId) : null;
      const rec = { text: words.slice(0, MAX_TEXT), note, at, repeat: rep.value, dates: rep.value === "dates" ? dates : [], days, sound: snd.value, taskId: task ? task.id : "", taskName: task ? task.name : "", taskUrl: task ? task.url : "", ...(opts && opts.noteId ? { noteId: String(opts.noteId) } : {}), files: pending.map((p) => ({ id: p.id, name: p.name, type: p.type, size: p.size })), active: true, forMe: meCb.checked, to };
      if (editing) {
        // Edit: same reminder, new details (a paused one stays paused).
        const oldFiles = editing.files || [];
        Object.assign(editing, rec, { done: false, paused: !!editing.paused, editedAt: Date.now() });
        delete editing.firedAt; delete editing.snoozed;
        try { await setAll(list); } catch (err) { say("Couldn't save it.", true); return; }
        await dropUnusedFiles([{ files: oldFiles.filter((f) => !editing.files.some((g) => g.id === f.id)) }], list);
        say("Saved \u2713 " + whenLabel(at));
        if (onSaved) onSaved();
        return;
      }
      list.push({ id: uid(), ...rec, createdAt: Date.now() });
      try { await setAll(list); } catch (err) { say("Couldn't save it.", true); return; }
      say("Saved \u2713 " + whenLabel(at) + (to.length ? " - for " + (meCb.checked ? "you and " : "") + to.map((p) => p.name).join(", ") : ""));
      try { chrome.runtime.sendMessage({ type: "REMINDERS_CHECK" }, () => void chrome.runtime.lastError); } catch (e) {} // "Now" goes out at once
      text.value = ""; pending.length = 0; paintFiles();
      { const fresh = mkNote(""); noteEd.replaceWith(fresh); noteEd = fresh; } if (!(opts && opts.task)) { task = null; paintTask(); }
      if (onSaved) onSaved();
    };
    setTimeout(() => text.focus(), 30);
    return f;
  }

  // ---------- quick-add card ----------
  let pop = null, popRo = null, popPlace = null;
  function closePop() {
    if (popRo) { try { popRo.disconnect(); } catch (e) {} popRo = null; }
    if (popPlace) { removeEventListener("resize", popPlace); popPlace = null; }
    if (pop) { pop.remove(); pop = null; }
  }
  function open(opts, anchor) {
    closePop();
    pop = el("div", "rm-pop");
    pop.onclick = (e) => e.stopPropagation();
    const h = el("h4", "", (opts && opts.title) || "⏰ New reminder");
    const all = el("a", "", "All reminders");
    all.onclick = () => { closePop(); openList(); };
    h.appendChild(all);
    // "Saved" stays up for a moment, then the card goes - but only if it is
    // still THIS card. Saving and then going straight to Edit used to have the
    // old card's timer close the new one in their face.
    const mine = pop;
    pop.append(h, buildForm(opts || {}, () => setTimeout(() => { if (pop === mine) closePop(); }, 900)));
    document.body.appendChild(pop);
    const r = anchor && anchor.getBoundingClientRect ? anchor.getBoundingClientRect() : null;
    const w = Math.min(300, window.innerWidth - 16);
    // The card grows while it's being filled in - "On set dates" adds a month of
    // days, files add chips, people add names - so where it sits is worked out
    // again on every size change instead of once when it opens. Placed once, a
    // card that grew ran off the bottom of a 600px popup and took Save with it.
    // max-height on .rm-pop keeps it scrollable rather than clipped, and the
    // top >= 8 clamp keeps the text box on screen.
    const place = () => {
      if (!pop) return;
      const ph = pop.offsetHeight;
      pop.style.left = Math.round(r && r.width ? Math.max(8, Math.min(window.innerWidth - w - 8, r.right - w)) : (window.innerWidth - w) / 2) + "px";
      pop.style.top = Math.round(r && r.width
        ? Math.max(8, Math.min(r.bottom + 6, window.innerHeight - ph - 8))
        : Math.max(8, (window.innerHeight - ph) / 3)) + "px";
    };
    place();
    // Only the top and left are touched, so this can't feed itself. Both the
    // observer and the resize listener are dropped in closePop, or an old
    // card's listener would go on moving the next one.
    popPlace = place;
    try { popRo = new ResizeObserver(place); popRo.observe(pop); } catch (e) {}
    addEventListener("resize", place, { passive: true });
  }
  function openList() {
    if (document.querySelector('.panel[data-panel="reminders"]') && typeof window.showOptTab === "function") { window.showOptTab("reminders"); return; }
    const url = chrome.runtime.getURL("options.html#reminders");
    try { chrome.tabs.create({ url }); } catch (e) { window.open(url, "_blank"); }
  }
  document.addEventListener("click", closePop);
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !e.defaultPrevented && pop) { e.preventDefault(); closePop(); } });

  // ---------- the ⏰ header button (next to the bell) ----------
  async function paintCount(btn) {
    const list = await getAll();
    const now = Date.now(), end = new Date(); end.setHours(23, 59, 59, 999);
    const today = list.filter((r) => r && r.active !== false && !r.done && r.at >= now && r.at <= end.getTime()).length;
    const upcoming = list.filter((r) => r && r.active !== false && !r.done).length;
    btn.title = upcoming ? upcoming + " upcoming reminder" + (upcoming === 1 ? "" : "s") + (today ? " (" + today + " today)" : "") + " - click to add one" : "Add a reminder";
    let n = btn.querySelector(".rm-n");
    if (today) { if (!n) { n = el("span", "rm-n"); btn.appendChild(n); } n.textContent = String(today); } else if (n) n.remove();
  }
  function initButton() {
    if (document.getElementById("remBtn")) return true;
    const bell = document.getElementById("notifyBell");
    if (!bell) return false;
    const btn = el("button", "rm-btn", "⏰");
    btn.id = "remBtn"; btn.type = "button";
    btn.onclick = (e) => { e.stopPropagation(); if (pop) closePop(); else open({}, btn); };
    bell.parentNode.insertBefore(btn, bell);
    paintCount(btn);
    chrome.storage.onChanged.addListener((ch, area) => { if (area === "local" && ch.reminders) paintCount(btn); });
    setInterval(() => paintCount(btn), 60000);
    return true;
  }

  // ---------- Options > Reminders: the month calendar under New reminder ----------
  // Each day shows its reminders (amber dots, warmer = busier), meetings (blue), days off (striped) and a
  // clash mark; a click lists that day below the grid. Meetings, holidays and leave come from calendar.js.
  const ymdOf = (ts) => { const d = new Date(ts); return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()); };
  const hm = (ts) => new Date(ts).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  // My settings (the futsal day: lib-days.js ringAt).
  let remSet = {};
  const ringTime = (r, at) => (window.PcmDays ? window.PcmDays.ringAt(r, at, remSet, window.PcmCalendar ? window.PcmCalendar.leaveHalf(at) : "") : at);
  try { chrome.storage.local.get("settings").then((g) => { remSet = (g && g.settings) || {}; }).catch(() => {}); chrome.storage.onChanged.addListener((ch, area) => { if (area === "local" && ch.settings) { const o = remSet; remSet = ch.settings.newValue || {}; if (o.futsalDay !== remSet.futsalDay || o.futsalTime !== remSet.futsalTime) renderPanel().catch(() => {}); } }); } catch (e) {}
  // The time reminder r rings on the day starting at dayTs, or 0. A repeating one's at is its next time, so
  // days before it show nothing.
  function ringsOn(r, dayTs) {
    if (!r || r.done || r.active === false || r.paused || !(Number(r.at) > 0)) return 0;
    const at = new Date(Number(r.at)), day = new Date(dayTs), k = ymdOf(dayTs), rep = r.repeat || "none";
    const t0 = new Date(day.getFullYear(), day.getMonth(), day.getDate(), at.getHours(), at.getMinutes()).getTime(), t = ringTime(r, t0);
    if (rep === "none") return ymdOf(at.getTime()) === k ? Number(r.at) : 0;
    if (rep === "days") return normDays(r.days).includes(k) && t0 >= Number(r.at) - 60000 ? t : 0;
    if (k < ymdOf(at.getTime())) return 0;
    const dow = day.getDay();
    if (rep === "daily") return t;
    if (rep === "weekdays") return dow !== 0 && dow !== 6 ? t : 0;
    if (rep === "weekly") return dow === at.getDay() ? t : 0;
    if (rep === "dates") return normDates(r.dates).includes(day.getDate()) ? t : 0;
    return 0;
  }
  const CLASH_MS = 10 * 60000;
  // Everything on one day: { items (time order, clash marked), off, note }.
  function dayOf(list, dayTs) {
    const items = [];
    for (const r of list) { const t = ringsOn(r, dayTs); if (t) items.push({ kind: "rem", t, end: t, title: String(r.text || "Reminder"), id: r.id, daily: r.repeat === "daily" || r.repeat === "weekdays" }); }
    const C = window.PcmCalendar;
    let off = "", note = "";
    try {
      const mid = dayTs + 12 * 3600000;
      for (const e of (C && C.eventsOn ? C.eventsOn(mid) : [])) {
        if (!e) continue;
        if (e.kind === "holiday") off = e.title || "Holiday";
        else if (e.kind === "wfh") note = e.title || "Work from home";
        else if (e.kind === "meet") { const t = e.allDay ? 0 : Number(e.startTs) || 0; items.push({ kind: "meet", t, end: Number(e.endTs) || t + 30 * 60000, title: String(e.title || "Meeting"), allDay: !!e.allDay || !t }); }
        else {
          const m = /^(\d{1,2}):(\d{2})/.exec(String(e.time || "")), d = new Date(dayTs);
          const t = m ? new Date(d.getFullYear(), d.getMonth(), d.getDate(), +m[1], +m[2]).getTime() : 0;
          items.push({ kind: "event", t, end: t ? t + 30 * 60000 : 0, title: String(e.title || "Event"), allDay: !t });
        }
      }
      const lv = C && C.leaveOn ? C.leaveOn(mid) : null;
      if (lv && !off) off = lv.half === "am" ? "On leave (morning)" : lv.half === "pm" ? "On leave (afternoon)" : "On leave";
    } catch (e) {}
    items.sort((a, b) => (a.allDay ? -1 : 0) - (b.allDay ? -1 : 0) || a.t - b.t);
    const timed = items.filter((x) => !x.allDay && x.t);
    for (let i = 0; i < timed.length; i++) for (let j = i + 1; j < timed.length; j++) {
      const a = timed[i], b = timed[j];
      const hit = a.kind === "rem" && b.kind === "rem" ? Math.abs(a.t - b.t) < CLASH_MS : b.t < Math.max(a.end, a.t + CLASH_MS) && a.t < Math.max(b.end, b.t + CLASH_MS);
      if (hit) { a.clash = a.clash || b.title; b.clash = b.clash || a.title; }
    }
    return { items, off, note };
  }
  let calSel = "", calList = [], calCssOn = false;
  function calCss() {
    if (calCssOn) return; calCssOn = true;
    const st = document.createElement("style");
    st.textContent = `
    .rm-side { display: flex; flex-direction: column; gap: 14px; min-width: 0; }
    .rm-page .rm-new { position: static; }
    .rm-cal.pcal-inline { width: auto; }
    .rm-cal .pcal-day.rmclash { box-shadow: inset 0 0 0 2px rgba(220,38,38,.75); }
    .rm-cal .rm-cl-lg { font-size: 11px; color: var(--muted); margin-top: 4px; } .rm-cal .rm-cl-lg i { display: inline-block; width: 10px; height: 10px; border-radius: 3px; box-shadow: inset 0 0 0 2px rgba(220,38,38,.75); vertical-align: -1px; margin-right: 5px; }
    .rm-ag { border-top: 1px solid var(--border); margin-top: 10px; padding-top: 10px; }
    .rm-ag-h { display: flex; align-items: center; gap: 8px; margin-bottom: 6px; }
    .rm-ag-h div { flex: 1; min-width: 0; } .rm-ag-h b { font-size: 13px; display: block; } .rm-ag-h small { color: var(--muted); font-size: 11px; }
    .rm-ag-h button { flex: none; font: inherit; font-size: 12px; font-weight: 600; border: 0; border-radius: 7px; padding: 4px 10px; background: #f5b800; color: #111; cursor: pointer; }
    .rm-ag-off { font-size: 12px; color: var(--red, #dc2626); margin-bottom: 4px; }
    .rm-ag-note { font-size: 12px; color: var(--muted); margin-bottom: 4px; }
    .rm-ag-i { display: flex; gap: 8px; align-items: baseline; font-size: 12.5px; padding: 5px 6px; border-radius: 7px; }
    .rm-ag-i::before { content: ""; flex: none; width: 7px; height: 7px; border-radius: 50%; background: #f59e0b; align-self: center; }
    .rm-ag-i.meet::before { background: #3b82f6; } .rm-ag-i.event::before { background: var(--muted); }
    .rm-ag-i .tm { flex: none; width: 64px; color: var(--muted); font-variant-numeric: tabular-nums; font-size: 11.5px; }
    .rm-ag-i .tx { flex: 1; min-width: 0; overflow-wrap: anywhere; }
    .rm-ag-i.rem { cursor: pointer; } .rm-ag-i.rem:hover { background: var(--bg2); }
    .rm-ag-i.clash { background: rgba(220,38,38,.07); }
    .rm-ag-i .cw { display: block; font-size: 11px; color: var(--red, #dc2626); }
    .rm-ag-empty { font-size: 12px; color: var(--muted); padding: 2px 0 4px; }
    .rm-date { flex: none; width: 46px; text-align: center; border: 1px solid var(--border); border-radius: 9px; padding: 3px 0 4px; background: var(--bg2); cursor: pointer; line-height: 1.15; font: inherit; color: var(--text); }
    .rm-date small { display: block; font-size: 10px; color: var(--muted); text-transform: uppercase; letter-spacing: .03em; }
    .rm-date b { display: block; font-size: 17px; }
    .rm-date:hover { border-color: var(--indigo); }
    .rm-page .rm-item .rm-acts button:not(.main) { opacity: 0; transition: opacity .12s; }
    .rm-page .rm-item:hover .rm-acts button, .rm-page .rm-item:focus-within .rm-acts button { opacity: 1; }
    .rm-page .rm-item.flash { animation: rmFlash 1.6s ease-out; }
    @keyframes rmFlash { 0%, 55% { box-shadow: 0 0 0 3px rgba(245,158,11,.65); border-color: #f5b800; } 100% { box-shadow: none; } }
    .rm-page .rm-list h3.tg { cursor: pointer; user-select: none; }
    .rm-page .rm-list h3.tg::before { content: "\u25B8"; font-size: 10px; }
    .rm-page .rm-list h3.tg.open::before { content: "\u25BE"; }
    `;
    document.head.appendChild(st);
  }
  function calGo(k) { calSel = k; if (calIb) calIb.go(k); else renderCal(); }
  // + Add on this day  // + Add on this day: the New reminder form's date moves to that day (9:00, or the next hour today).
  function addOn(k) {
    const [y, m, d] = k.split("-").map(Number);
    let ts = new Date(y, m - 1, d, 9, 0).getTime();
    if (k === ymdOf(Date.now())) { const n = new Date(); n.setMinutes(0, 0, 0); n.setHours(n.getHours() + 1); ts = Math.max(ts, n.getTime()); }
    const form = document.querySelector("#remForm .rm-form");
    const dt = form && form.querySelector("input[type=datetime-local]");
    if (!dt) return;
    dt.value = toLocalInput(ts);
    dt.dispatchEvent(new Event("input", { bubbles: true })); dt.dispatchEvent(new Event("change", { bubbles: true }));
    form.querySelectorAll(".rm-chip.on").forEach((c) => c.classList.remove("on"));
    form.scrollIntoView({ block: "nearest", behavior: "smooth" });
    const tx = form.querySelector("input[type=text]"); if (tx) tx.focus({ preventScroll: true });
  }
  function flashRem(id) {
    const it = Array.from(document.querySelectorAll("#remList .rm-item")).find((x) => x.dataset.rid === String(id));
    if (!it) return;
    it.hidden = false; it.classList.remove("pl-hide", "flash"); void it.offsetWidth; it.classList.add("flash");
    it.scrollIntoView({ block: "center", behavior: "smooth" });
  }
  let calIb = null, calTries = 0;
  // The day list under the month: everything on the picked day, clashes named, + Add on this day.
  function agendaEl() {
    const today = ymdOf(Date.now());
    const [sy, sm, sd] = calSel.split("-").map(Number), sTs = new Date(sy, sm - 1, sd).getTime(), sel = dayOf(calList, sTs);
    const ag = el("div", "rm-ag"), ah = el("div", "rm-ag-h"), at = el("div");
    let bs = ""; try { bs = window.PcmCalendar && window.PcmCalendar.bsLabel ? window.PcmCalendar.bsLabel(new Date(sTs)) : ""; } catch (e) {}
    at.append(el("b", "", calSel === today ? "Today" : new Date(sTs).toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" })));
    const n = sel.items.filter((x) => x.kind === "rem").length;
    at.appendChild(el("small", "", (n ? n + " reminder" + (n === 1 ? "" : "s") : "No reminders") + (bs ? " \u00b7 " + bs : "")));
    ah.appendChild(at);
    if (calSel >= today) { const add = el("button", "", "+ Add on this day"); add.type = "button"; add.title = "Set the New reminder date to this day"; add.onclick = (e) => { e.stopPropagation(); addOn(calSel); }; ah.appendChild(add); }
    ag.appendChild(ah);
    if (sel.off) ag.appendChild(el("div", "rm-ag-off", sel.off));
    if (sel.note) ag.appendChild(el("div", "rm-ag-note", sel.note));
    if (!sel.items.length) ag.appendChild(el("div", "rm-ag-empty", calSel < today ? "Nothing left on this day." : "Nothing planned on this day."));
    for (const it of sel.items) {
      const row = el("div", "rm-ag-i " + it.kind + (it.clash ? " clash" : ""));
      row.appendChild(el("span", "tm", it.allDay ? "All day" : hm(it.t)));
      const tx = el("span", "tx", it.title);
      if (it.clash) tx.appendChild(el("span", "cw", "Clashes with " + it.clash));
      row.appendChild(tx);
      if (it.kind === "rem") { row.title = "Show this reminder in the list"; row.onclick = (e) => { e.stopPropagation(); flashRem(it.id); }; }
      ag.appendChild(row);
    }
    return ag;
  }
  // The month is the extension's own calendar (calendar.js: Nepali dates, holidays, leave, festivals, tasks due,
  // reminders and meetings); this adds a red ring on days whose times clash and the day list under it.
  // Meetings: Google Calendar and the team's, every one from now to 60 days ahead (calendar.js keeps the list).
  let meetAll = false, meetMail = null, meetErr = "", meetErrUrl = "", meetNo = ""; // meetNo: the repeating invite whose No is being chosen
  function renderMeets() {
    const host = document.getElementById("meetList"), C = window.PcmCalendar;
    if (!host || !C || !C.meetings || host.querySelector("button:disabled") || (host.contains(document.activeElement) && document.activeElement.tagName === "SELECT")) return;
    const { list, gcal, team } = C.meetings(), now = Date.now(), box = el("div", "rm-meet"), bar = el("div", "mt-bar");
    const ask = (type, more) => new Promise((ok) => { try { chrome.runtime.sendMessage({ type, ...(more || {}) }, (r) => { void chrome.runtime.lastError; ok(r || null); }); } catch (e) { ok(null); } });
    const btn = (t, busy, f, cls) => { const b = el("button", cls || "", t); b.type = "button"; b.onclick = async () => { b.disabled = true; b.textContent = busy; meetErr = ""; meetErrUrl = ""; const r = await f(); if (r && !r.ok) meetErr = r.error || "Couldn't do that. Try again."; b.disabled = false; renderMeets(); }; return b; };
    const connect = (pick) => async () => (await ask("GCAL_CONNECT", { pick })) || { ok: false, error: "Couldn't connect. Try again." };
    if (meetMail == null) { meetMail = ""; ask("GCAL_EMAIL").then((r) => { if (r && r.email) { meetMail = r.email; renderMeets(); } }); }
    const head = el("div", "mt-head"); head.append(el("h3", "", "📅 Meetings")); box.append(head, bar);
    const out = gcal.on && /ran out/.test(gcal.err || "");
    if (gcal.on) {
      const lb = el("label", "", "Remind me "), sel = el("select");
      for (const m of [5, 10, 15, 30, 60]) { const o = el("option", "", m === 60 ? "1 hour before" : m + " min before"); o.value = m; sel.append(o); }
      chrome.storage.local.get("settings").then((g) => { sel.value = String(Number(g.settings && g.settings.gcalMin) || 10); }).catch(() => {});
      sel.onchange = async () => { await ask("SET_SETTINGS", { patch: { gcalMin: Number(sel.value) } }); sel.blur(); };
      lb.append(sel); head.append(lb);
      if (out) head.append(btn("Connect again", "Connecting…", connect(false), "go")); else head.append(btn("Refresh", "Reading…", () => ask("GCAL_REFRESH")));
      bar.append(el("span", "", "Google Calendar" + (gcal.email ? " · " + gcal.email : "") + (gcal.at && !gcal.err ? " · read " + new Date(gcal.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : "")));
      bar.append(btn("Change account", "Connecting…", connect(true), "link"), btn("Disconnect", "Disconnecting…", () => ask("GCAL_DISCONNECT"), "link"));
      if (gcal.err) box.append(el("div", "mt-bar err", gcal.err));
    } else {
      bar.append(el("span", "", "Connect once to see your own meetings here and get a reminder before each one."), btn("Connect Google Calendar" + (meetMail ? " (" + meetMail + ")" : ""), "Connecting…", connect(false), "go"));
      if (meetMail) bar.append(btn("Use another account", "Connecting…", connect(true)));
    }
    if (!gcal.on || out) box.append(el("div", "mt-bar", "If Google says it hasn't verified this app: click Advanced, then the \"Go to…\" link under it, then Continue."));
    if (meetErr) { const e = el("div", "mt-bar err"); e.append(el("span", "", meetErr)); if (meetErrUrl) { const b = el("button", "", "Answer in Google Calendar"); b.type = "button"; b.onclick = () => window.open(meetErrUrl, "_blank", "noopener"); e.append(b); } box.append(e); }
    const day0 = new Date(now); day0.setHours(0, 0, 0, 0);
    const l = (list || []).filter((x) => x && Number(x.startTs) && (x.allDay ? Math.max(Number(x.endTs) || 0, x.startTs + 1) > now : (Number(x.endTs) || x.startTs) > now)).sort((a, b) => a.startTs - b.startTs || (b.allDay ? 1 : 0) - (a.allDay ? 1 : 0));
    const tm = (t) => new Date(t).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    // Invites: answered here, a repeating one for all its dates at once.
    const answer = (t, ids, say, tip, { cls, ...more } = {}) => { const b = btn(t, "Saving…", async () => { host.querySelectorAll("button").forEach((o) => { o.disabled = true; }); const r = await ask("GCAL_ANSWER", { ids, say, ...more }); host.querySelectorAll("button").forEach((o) => { o.disabled = false; }); meetNo = ""; if (!r || !r.ok) { const u = ((list || []).find((q) => q.ask === ids[0]) || {}).askUrl || ""; if (/^https:\/\//.test(u)) meetErrUrl = u; } if (C.refresh) await C.refresh(); return r || { ok: false, error: "Your answer wasn't saved. Try again." }; }, cls); b.title = tip; return b; };
    const open = new Map(), dayOf = (t) => { const n = Math.round((new Date(t).setHours(0, 0, 0, 0) - day0.getTime()) / 86400000); return n === 0 ? "Today" : n === 1 ? "Tomorrow" : new Date(t).toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" }); };
    for (const x of l) if (x.ask) { const k = x.rec ? x.ask.replace(/_[^_]+$/, "") : x.ask, o = open.get(k); if (o) o.n++; else open.set(k, { x, n: 1 }); }
    if (gcal.on && open.size) {
      const w = el("div", "mt-ask"), h = el("div", "mt-head"), all = [...open.values()]; box.append(w); w.append(h);
      h.append(el("span", "", open.size === 1 ? "1 meeting is waiting for your answer" : open.size + " meetings are waiting for your answer"));
      if (open.size > 1) h.append(answer("Yes to all " + open.size, all.map((o) => o.x.ask), "accepted", "Says yes to: " + all.map((o) => o.x.title).join(", ") + ". Repeating ones: every date", { cls: "go" }));
      for (const { x, n } of all) {
        const q = el("div", "mt-q"), t = el("div", "", x.title), every = x.rec ? " for every date of this repeating meeting" : "";
        t.append(el("small", "", (n > 1 ? n + " dates, first " : "") + dayOf(x.startTs) + (x.allDay ? ", all day" : ", " + tm(x.startTs)))); q.append(t);
        if (meetNo === x.ask) {
          const back = el("button", "", "Back"); back.type = "button"; back.onclick = () => { meetNo = ""; renderMeets(); };
          q.append(answer("No, only " + dayOf(x.startTs).replace(/^To/, "to"), [x.ask], "declined", "The other dates stay as they are", { one: true }), answer("No, every date", [x.ask], "declined", "The whole series leaves your list"), back);
        } else {
          q.append(answer("Yes", [x.ask], "accepted", "Says yes" + every), answer("Maybe", [x.ask], "tentative", "Says maybe" + every));
          if (x.rec) { const b = el("button", "", "No…"); b.type = "button"; b.title = "Only one date, or every date"; b.onclick = () => { meetNo = x.ask; renderMeets(); }; q.append(b); }
          else q.append(answer("No", [x.ask], "declined", "Says no; it leaves your list"));
        }
        w.append(q);
      }
    }
    let day = "", rows = null;
    for (const x of meetAll ? l : l.slice(0, 8)) {
      const at = Math.max(x.startTs, day0.getTime()), d = new Date(at), key = d.toDateString(), today = key === day0.toDateString();
      if (key !== day) {
        day = key; const g = el("div", "mt-day" + (today ? " today" : "")), tile = el("div", "mt-tile"); rows = el("div", "mt-rows"); g.title = d.toLocaleDateString([], { weekday: "long", month: "long", day: "numeric" });
        tile.append(el("small", "", today ? "Today" : d.toLocaleDateString([], { weekday: "short" })), el("b", "", String(d.getDate())), el("small", "", d.toLocaleDateString([], { month: "short" }))); g.append(tile, rows); box.append(g);
      }
      const live = !x.allDay && x.startTs <= now, row = el("div", "mt-row" + (live ? " now" : "")), t = el("div", "", x.title);
      if (x.note) t.append(el("small", "", x.note));
      row.append(el("time", "", x.allDay ? "All day" : (live ? "Now, until " + tm(x.endTs) : tm(x.startTs) + (Number(x.endTs) > x.startTs ? " - " + tm(x.endTs) : ""))), t);
      if (x.ask && meetNo === "1" + x.ask) {
        const back = el("button", "", "Back"); back.type = "button"; back.onclick = () => { meetNo = ""; renderMeets(); };
        row.append(answer("No, only this date", [x.ask], "declined", "The other dates stay as they are", { one: true }), back);
      } else if (x.ask) {
        const c = el(x.rec ? "button" : "small", x.rec ? "link noans" : "noans", "Not answered"); if (x.rec) { c.type = "button"; c.title = "Can't come on this date only?"; c.onclick = () => { meetNo = "1" + x.ask; renderMeets(); }; } row.append(c);
      }
      if (/^https:\/\//.test(x.url || "")) { const b = el("button", x.meet && today ? "go" : "", x.meet ? "Join" : "Open"); b.type = "button"; b.onclick = () => window.open(x.url, "_blank", "noopener"); row.append(b); }
      rows.append(row);
    }
    if (!l.length) box.append(el("div", "mt-bar", team && team.has ? "No meetings in the next 60 days." : "Loading your team's meetings…"));
    if (l.length > 8) { const b = el("button", "", meetAll ? "Show fewer" : "Show all " + l.length + " meetings"); b.type = "button"; b.style.marginTop = "10px"; b.onclick = () => { meetAll = !meetAll; renderMeets(); }; box.append(b); }
    host.replaceChildren(box);
  }
  setInterval(() => { if (!document.hidden) renderMeets(); }, 60000);
  function renderCal(list) {
    renderMeets();
    const box = document.getElementById("remCal");
    if (!box) return;
    if (list) calList = list;
    calCss();
    const C = window.PcmCalendar;
    if (!C || !C.mount) { if (++calTries < 20) setTimeout(() => renderCal(), 250); return; }
    if (!calSel) calSel = ymdOf(Date.now());
    calIb = C.mount(box, {
      sel: calSel,
      onDay: (k) => { calSel = k; },
      decorate: (b, k, ts) => {
        if (!dayOf(calList, ts).items.some((x) => x.clash)) return;
        b.classList.add("rmclash");
        b.title += "\n\u26A0 Times clash - click to see";
      },
      after: (pop) => {
        const lg = el("div", "rm-cl-lg"); lg.appendChild(el("i")); lg.append("Red ring: times clash (two reminders within 10 minutes, or one during a meeting)");
        pop.append(lg, agendaEl());
      },
    });
  }
  // Meetings, holidays and leave load in calendar.js a moment later and change on their own.
  try {
    chrome.storage.onChanged.addListener((ch, area) => {
      if (area === "local" && (ch.companyCalendar || ch.slackHols || ch.gcalEvents || ch.gcalAuth || ch.meetMine || ch.settings)) setTimeout(() => { if (document.getElementById("remCal")) renderCal(); const lv = (x) => JSON.stringify((x && x.myLeave) || []); if (ch.companyCalendar || ch.slackHols || (ch.settings && lv(ch.settings.oldValue) !== lv(ch.settings.newValue))) renderPanel().catch(() => {}); }, 400); // a half day moves check-out
    });
  } catch (e) {}

  // ---------- Options > Reminders ----------
  // options.html?rem=<id>#reminders (clicking a reminder that has files) highlights it.
  let focusId = "";
  try { focusId = new URLSearchParams(location.search).get("rem") || ""; } catch (e) {}
  // ⚽ on the check-out reminder: the day it rings earlier, and when.
  function futsalPick(r) {
    const w = el("label", "rm-futsal", "⚽ Futsal "), d = el("select"), t = el("input");
    w.title = "On this day the check-out reminder comes earlier. Every other day it keeps its own time (" + hm(r.at) + "), and on a half day it comes at 12:00 PM";
    for (const [v, l] of [["", "no day"], ["0", "Sun"], ["1", "Mon"], ["2", "Tue"], ["3", "Wed"], ["4", "Thu"], ["5", "Fri"], ["6", "Sat"]]) { const o = el("option", "", l); o.value = v; d.appendChild(o); }
    d.value = String(remSet.futsalDay == null ? 3 : remSet.futsalDay); d.setAttribute("aria-label", "Futsal day");
    t.type = "time"; t.value = remSet.futsalTime || "16:45"; t.hidden = d.value === ""; t.setAttribute("aria-label", "Check-out reminder on the futsal day");
    const save = (patch) => { chrome.runtime.sendMessage({ type: "SET_SETTINGS", patch }, () => { void chrome.runtime.lastError; }); };
    d.onchange = () => save({ futsalDay: d.value === "" ? "" : Number(d.value) });
    t.onchange = () => { if (t.value) save({ futsalTime: t.value }); };
    w.append(d, t); return w;
  }
  async function renderPanel() {
    const formBox = document.getElementById("remForm"), listBox = document.getElementById("remList");
    if (!formBox || !listBox) return;
    if (!formBox.firstChild) formBox.appendChild(buildForm({}, null));
    const list = await getAll();
    const up = list.filter((r) => r && r.active !== false && !r.done).sort((a, b) => a.at - b.at);
    const past = list.filter((r) => r && (r.active === false || r.done)).sort((a, b) => (b.firedAt || b.at) - (a.firedAt || a.at)).slice(0, 30);
    listBox.textContent = "";
    const box = el("div", "rm-list");
    const section = (title, rows, isPast) => {
      const h = el("h3", "", title + " (" + rows.length + ")");
      if (isPast && rows.length) {
        const clr = el("button", "", "Clear past"); clr.type = "button";
        clr.addEventListener("click", (e) => e.stopPropagation());
        clr.onclick = async () => { const all = await getAll(); const kept = all.filter((r) => r && r.active !== false && !r.done); await setAll(kept); await dropUnusedFiles(all.filter((r) => !kept.includes(r)), kept); };
        h.appendChild(clr);
      }
      box.appendChild(h);
      // The rows themselves: a long list (first 10, Show all, search) - long-list.js.
      const listEl = el("div");
      listEl.dataset.long = "rem-" + (isPast ? "past" : "up");
      box.appendChild(listEl);
      if (isPast) {
        // Past is folded until opened (kept open or shut across visits)
        let pastOpen = false; try { pastOpen = localStorage.getItem("remPastOpen") === "1"; } catch (e) {}
        h.classList.add("tg"); h.classList.toggle("open", pastOpen); listEl.hidden = !pastOpen || !rows.length;
        h.title = "Show or hide reminders that already went off";
        h.onclick = () => { pastOpen = !pastOpen; h.classList.toggle("open", pastOpen); listEl.hidden = !pastOpen; try { localStorage.setItem("remPastOpen", pastOpen ? "1" : "0"); } catch (e) {} };
      }
      if (!rows.length) { box.appendChild(el("div", "rm-empty", isPast ? "Nothing yet." : "No reminders yet. Save one under New reminder (or with ⏰ next to the bell) and it shows here.")); return; }
      for (const r of rows) {
        const it = el("div", "rm-item" + (isPast ? " past" : ""));
        it.dataset.rid = String(r.id || "");
        // Upcoming: a date badge (Today / Tmrw / weekday, day, month) - the line below then needs only the time
        let badge = null;
        if (!isPast && Number(r.at) > 0) {
          const d = new Date(Number(r.at)), k = ymdOf(d.getTime());
          badge = el("button", "rm-date"); badge.type = "button";
          badge.append(el("small", "", k === ymdOf(Date.now()) ? "Today" : k === ymdOf(Date.now() + 86400000) ? "Tmrw" : d.toLocaleDateString(undefined, { weekday: "short" })),
            el("b", "", String(d.getDate())), el("small", "", d.toLocaleDateString(undefined, { month: "short", ...(d.getFullYear() !== new Date().getFullYear() ? { year: "2-digit" } : {}) })));
          badge.title = "Show this day in the calendar";
          badge.onclick = () => { calGo(k); const cb = document.getElementById("remCal"); if (cb) cb.scrollIntoView({ block: "nearest", behavior: "smooth" }); };
        }
        const t = el("div", "rm-t");
        t.appendChild(el("div", "", r.text || "Reminder"));
        const sub = el("div", "rm-sub");
        if (Array.isArray(r.to) && r.to.length) sub.appendChild(el("span", "rm-to", "\u2192 " + (r.forMe === false ? "" : "you, ") + r.to.map((p) => p.name).join(", ")));
        sub.appendChild(el("span", "", isPast ? (r.done ? "Done · " : "Shown · ") + whenLabel(r.firedAt || r.at) : hm(ringTime(r, r.at))));
        if (r.repeat && r.repeat !== "none") sub.appendChild(el("span", "", "↻ " + (r.repeat === "dates" ? datesLabel(r.dates) + " of the month" : r.repeat === "days" ? daysLabel(r.days) : (REPEAT[r.repeat] || r.repeat))));
        if (r.sound && r.sound !== "normal") sub.appendChild(el("span", "", "\uD83D\uDD14 " + (SOUNDS[r.sound] || r.sound)));
        if (!isPast && window.PcmDays && window.PcmDays.isCheckOut(r)) sub.appendChild(futsalPick(r));
        if (r.paused && !isPast) { sub.appendChild(el("span", "rm-paused", "\u23F8 Paused")); it.classList.add("paused"); }
        if (r.taskName) {
          const a = el("a", "", r.taskName);
          if (/^https:\/\/app\.clickup\.com\//.test(String(r.taskUrl || ""))) { a.href = r.taskUrl; a.target = "_blank"; a.rel = "noopener"; }
          sub.appendChild(a);
        }
        t.appendChild(sub);
        if (r.note) {
          const nb = el("div", "rm-notetx md fold");
          if (window.PcmMd && window.PcmMd.render) nb.innerHTML = window.PcmMd.render(r.note); else nb.textContent = r.note; // render() escapes everything first
          t.appendChild(nb);
          // Long notes fold to a few lines (no scroll box inside the row); Show more opens them.
          const more = el("button", "rm-more", "Show more"); more.type = "button"; more.hidden = true;
          more.onclick = () => { const open = nb.classList.toggle("fold"); more.textContent = open ? "Show more" : "Show less"; };
          t.appendChild(more);
          const measure = () => { if (!nb.clientHeight) return false; more.hidden = nb.scrollHeight <= nb.clientHeight + 4; if (more.hidden) nb.classList.remove("fold"); return true; };
          requestAnimationFrame(() => { if (measure() || typeof ResizeObserver !== "function") return; const ro = new ResizeObserver(() => { if (measure()) ro.disconnect(); }); ro.observe(nb); });
        }
        if (Array.isArray(r.files) && r.files.length) {
          const fb = el("div", "rm-files");
          for (const fm of r.files) {
            const c = el("span", "rm-file" + (isImg(fm) ? " img" : "")); c.title = "Open " + fm.name + " (" + fmtSize(fm.size || 0) + ")";
            if (isImg(fm)) thumbInto(c, fm); else c.appendChild(el("span", "", "\uD83D\uDCCE " + fm.name));
            c.onclick = () => openFile(fm);
            fb.appendChild(c);
          }
          t.appendChild(fb);
        }
        if (r.id === focusId) { it.classList.add("focus"); setTimeout(() => { it.classList.remove("pl-hide"); it.scrollIntoView({ block: "center" }); }, 50); }
        // Duplicate: the same reminder in the quick-add card, ready to tweak and save.
        // A time that has passed moves to the same time on the next day to come.
        const dup = el("button", "", "Duplicate"); dup.type = "button";
        dup.title = "Make a copy of this reminder (change the time or text before saving)";
        dup.onclick = (e) => {
          e.stopPropagation(); // the page's outside-click would close the card straight away
          let at = Number(r.at) || Date.now();
          if (at < Date.now() + 60000) {
            const d = new Date(at), now = new Date();
            d.setFullYear(now.getFullYear(), now.getMonth(), now.getDate());
            if (d.getTime() < Date.now() + 60000) d.setDate(d.getDate() + 1);
            at = d.getTime();
          }
          open({ title: "⏰ Copy of reminder", text: r.text, note: r.note || "", at, repeat: r.repeat, dates: r.dates, days: r.days, sound: r.sound,
            task: r.taskId ? { id: r.taskId, name: r.taskName, url: r.taskUrl } : null,
            files: Array.isArray(r.files) ? r.files : [] }, dup);
        };
        const del = el("button", "", isPast ? "Remove" : "Delete"); del.type = "button";
        del.onclick = async () => { const all = await getAll(); const kept = all.filter((x) => x && x.id !== r.id); await setAll(kept); await dropUnusedFiles([r], kept); };
        // Edit: the same card, filled in; Save changes this reminder.
        const edit = el("button", "", "Edit"); edit.type = "button";
        edit.title = "Change the text, time, repeat, sound or files";
        edit.onclick = (e) => {
          e.stopPropagation();
          open({ title: "\u270E Edit reminder", editId: r.id, text: r.text, note: r.note || "", at: r.at, repeat: r.repeat, dates: r.dates, days: r.days, sound: r.sound,
            task: r.taskId ? { id: r.taskId, name: r.taskName, url: r.taskUrl } : null,
            files: Array.isArray(r.files) ? r.files : [], forMe: r.forMe !== false, to: Array.isArray(r.to) ? r.to : [] }, edit);
        };
        // Pause: stays in the list but doesn't pop up until resumed.
        const pause = el("button", "", r.paused ? "Resume" : "Pause"); pause.type = "button";
        pause.title = r.paused ? "Start this reminder again" : "Stop this reminder for now (it stays in the list)";
        pause.onclick = async () => {
          const all = await getAll();
          const x = all.find((y) => y && y.id === r.id);
          if (!x) return;
          x.paused = !x.paused;
          // Resuming a repeating one that was due while paused: its next time.
          if (!x.paused && Number(x.at) <= Date.now() && x.repeat && x.repeat !== "none") x.at = nextAt(x.at, x.repeat, x.dates, x.days);
          await setAll(all);
        };
        const acts = el("div", "rm-acts");
        edit.className = pause.className = "main"; del.className = "del";
        if (!isPast) acts.append(edit, pause);
        acts.append(dup, del);
        // Admin only (Options with Admin on and the GitHub token saved): send this
        // repeating reminder to everyone's extension, or stop it for everyone.
        if (teamAdmin && !isPast && r.repeat && r.repeat !== "none") {
          const onTeam = teamIds.has(r.id);
          if (onTeam) { const b = el("span", "rm-team", "📣 everyone"); b.title = "Sent to everyone's extension"; sub.appendChild(b); }
          const tb = el("button", "", "📣 For everyone"); tb.type = "button";
          tb.title = "Send this reminder (text, time, repeat) to everyone's extension, or stop it for everyone";
          tb.onclick = (e) => { e.stopPropagation(); teamPanel(it, r, onTeam); };
          acts.append(tb);
        }
        if (badge) it.append(badge);
        it.append(t, acts);
        listEl.appendChild(it);
      }
    };
    // Who's the admin here, and which reminders are already sent to everyone.
    try {
      const g = await chrome.storage.local.get(["settings", "adminEnc", "updatePolicy"]);
      teamAdmin = !!(document.body && document.querySelector('.panel[data-panel="admin"]') && g.settings && g.settings.showAdmin && g.adminEnc);
      const tl = g.updatePolicy && g.updatePolicy.policy && Array.isArray(g.updatePolicy.policy.teamReminders) ? g.updatePolicy.policy.teamReminders : [];
      teamIds = new Set(tl.filter((x) => x && !x.removed).map((x) => String(x.id)));
    } catch (e) { teamAdmin = false; }
    section("Upcoming", up, false);
    section("Past", past, true);
    listBox.appendChild(box);
    renderCal(list);
    renderInbox();
  }

  // The other direction: task reminders teammates sent YOU. Kept in its own list
  // (nudgesIn in storage) rather than mixed into the reminders above, because they
  // aren't yours to edit, pause or delete - only to read and dismiss. Its own
  // function, not inlined into renderPanel, so a reminder arriving while this page
  // is open redraws just this section instead of rebuilding the whole tab (which
  // would take the focus with it).
  let inboxSub = false;
  function renderInbox() {
    const inbox = window.PcmNudgeInbox;
    if (!inbox || typeof inbox.render !== "function") return;
    const listBox = document.getElementById("remList");
    if (!listBox) return;
    const host = document.getElementById("nudgeList") || (() => {
      // options.html should carry the host; if it doesn't (an older page cached
      // alongside a newer script), make one rather than dropping the section.
      const h = document.createElement("div");
      h.id = "nudgeList";
      listBox.parentNode.insertBefore(h, listBox.nextSibling);
      return h;
    })();
    // Subscribe the first time there is something to draw into: this tab is a
    // separate reader from the notes panels and gets no redraw from there. The
    // storage event alone is too early - it arrives before task-notes.js has
    // re-read the list, so painting on it shows the previous list.
    if (!inboxSub && typeof inbox.onChange === "function") {
      inboxSub = true;
      try { inbox.onChange(renderInbox); } catch (e) {}
    }
    try { inbox.render(host, {}); } catch (e) {}
  }

  // Add a reminder straight away (e.g. "Remind me at…" while saving a client
  // note). files = metadata of files already in the store (they're shared).
  async function addReminder({ text, at, repeat, dates, files, task }) {
    const when = Number(at);
    if (!String(text || "").trim() || !(when > Date.now() - 30000)) throw new Error("Pick a time that hasn't passed.");
    const list = await getAll();
    list.push({ id: uid(), text: String(text).trim().slice(0, MAX_TEXT), at: when, repeat: repeat || "none", dates: normDates(dates),
      taskId: task ? String(task.id) : "", taskName: task ? String(task.name || "") : "", taskUrl: task ? String(task.url || "") : "",
      files: (files || []).map((f) => ({ id: f.id, name: f.name, type: f.type, size: f.size })), active: true, createdAt: Date.now() });
    await setAll(list);
    return whenLabel(when);
  }
  window.PcmReminders = { open, openList, add: addReminder };
  const start = () => {
    if (!initButton()) { let n = 0; const iv = setInterval(() => { if (initButton() || ++n > 20) clearInterval(iv); }, 150); }
    renderPanel();
    chrome.storage.onChanged.addListener((ch, area) => {
      if (area !== "local") return;
      if (ch.reminders) renderPanel();
      // A reminder from a teammate arriving while this page is open. The notes panel
      // in task-notes.js sees it too, but this tab is a separate reader and gets no
      // redraw from there, so without this the list would sit stale until reload.
      if (ch.nudgesIn || ch.nudgeSeen) renderInbox();
    });
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start); else start();
})();
