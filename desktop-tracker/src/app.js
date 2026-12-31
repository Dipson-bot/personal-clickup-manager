// ClickUp Tracker window: mini / pointed-at / bigger views, the mood face,
// comments with screenshots and files, Extra Task switching, next tasks.
// Data comes from the main process (window.tracker); nothing here talks to
// ClickUp directly.
"use strict";
(() => {
  const T = window.tracker;
  const $ = (id) => document.getElementById(id);
  const card = $("card");
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const fmt = (ms) => { const m = Math.round(Math.max(0, ms) / 60000); const h = Math.floor(m / 60); return h ? h + "h" + (m % 60 ? " " + (m % 60) + "m" : "") : m + "m"; };
  const linkify = (t) => esc(t).replace(/https?:\/\/[^\s<"']+/g, (u) => '<a href="#" data-url="' + u + '">' + u + "</a>").replace(/\n/g, "<br>");

  let st = null, settings = { size: "normal" }, full = false, big = false, busy = false, key = "";
  let comments = { taskId: "", list: [], seen: 0, newCount: 0 }, seenBefore = 0;
  const draft = { taskId: "", text: "", files: [], note: null };
  const compact = () => settings.size === "compact";

  // ---------- strip styles (shared by the extension's floating timer and the taskbar app) ----------
  // d = { tp, tc, tt, dp, dt, anim }: task bar % / colour / text, day bar % / text, animate.
  // B (default): two "batteries" with the time inside.
  // L: two halves, "Task" and "Today", each a label over a bar.
  // F: two thin bars stacked, both times on the right. H: two small rings.
  // J: hairlines on the top / bottom edge.
  // anim: the fills flow (a shine runs along the bars, bubbles rise in the
  // batteries, the rings breathe); off with the system's "reduce motion".
  // Colours follow progress (ssColor): a light cool blue at the start, turning
  // green as the time reaches the estimate, then amber to red past it. The day
  // cell does the same towards the daily target but never turns red.
  const STRIP_STYLES = ["B", "L", "F", "H", "J"];
  // A task's share of its estimate for ONE day: the estimate spread over its
  // working days (Mon-Fri, start date to due date). A week-long 7h task is 1h24
  // a day; a one-day task (or one without a start date) gets all of it.
  function workDays(fromMs, toMs) {
    if (!fromMs || !toMs || toMs < fromMs) return 1;
    const d = new Date(fromMs), e = new Date(toMs);
    d.setHours(12, 0, 0, 0); e.setHours(12, 0, 0, 0);
    let wk = 0, all = 0;
    for (let i = 0; d <= e && i < 400; i++, d.setDate(d.getDate() + 1)) { all++; if (d.getDay() !== 0 && d.getDay() !== 6) wk++; }
    return wk || all || 1;
  }
  const dailyShare = (estMs, fromMs, toMs) => (estMs > 0 ? estMs / workDays(fromMs, toMs) : 0);
  // Today's share of a task: what's left of its estimate (beforeMs = tracked before
  // today) over the working days from TODAY to its due date - due today or late:
  // all of what's left. Not from its start date: a 1h task started weeks ago and
  // due today is 1h today, not 3m. 0 = nothing left (it's over: see d.over).
  function todayShare(estMs, beforeMs, dueMs, now) {
    if (!(estMs > 0)) return 0;
    const left = estMs - Math.max(0, Number(beforeMs) || 0);
    if (left <= 0) return 0;
    const t0 = new Date(now || Date.now()); t0.setHours(0, 0, 0, 0);
    if (!dueMs || Number(dueMs) < t0.getTime()) return left;
    return left / workDays(t0.getTime(), Number(dueMs));
  }
  const shortDur = (ms) => { const m = Math.round(Math.max(0, ms) / 60000); const h = Math.floor(m / 60); return h ? h + "h" + (m % 60 ? String(m % 60).padStart(2, "0") : "") : m + "m"; };
  function ssRing(pct, color) {
    const r = 9, c = 2 * Math.PI * r, f = Math.max(0, Math.min(100, pct)) / 100;
    return '<svg width="22" height="22" viewBox="0 0 22 22" class="ring"><circle cx="11" cy="11" r="9" fill="none" stroke="var(--track)" stroke-width="3"/>' +
      '<circle cx="11" cy="11" r="9" fill="none" stroke="' + color + '" stroke-width="3" stroke-linecap="round" stroke-dasharray="' + (c * f).toFixed(1) + " " + c.toFixed(1) + '" transform="rotate(-90 11 11)"/></svg>';
  }
  function ssColor(p, noRed) {
    if (p == null) return "var(--blue)";
    if (p <= 1) { const t = Math.max(0, p); return "hsl(" + (200 - 70 * t).toFixed(0) + " " + (78 - 18 * t).toFixed(0) + "% " + (66 - 20 * t).toFixed(0) + "%)"; }
    if (noRed || p <= 1.07) return "hsl(130 60% 46%)";
    const t = Math.min(1, (p - 1.07) / 0.35);
    return "hsl(" + (130 - 130 * t).toFixed(0) + " " + (60 + 12 * t).toFixed(0) + "% " + (46 + 6 * t).toFixed(0) + "%)";
  }
  // The face's mood for its animation: calm floats, on-estimate bounces, over
  // shakes, idle breathes - and it blinks now and then.
  const faceMood = (p) => (p === "sleep" ? "fz" : p == null ? "fn" : p > 1.07 ? "fo" : p >= 0.93 ? "fh" : "fc");
  const faceCls = (p, anim) => "face" + (anim === false ? "" : " live " + faceMood(p));
  function stripStyleHtml(style, d) {
    const s = STRIP_STYLES.includes(style) ? style : "B";
    // d.over ("+12m over"): the task is past its estimate - red, said in place of
    // its time, with a slow pulse so it can't go unnoticed.
    const an = (d.anim === false ? "" : " an") + (d.over ? " ov" : "");
    if (d.over) d = { ...d, tt: '<span class="ovt">' + d.over + "</span>", tc: "var(--red)", tp: 100 };
    const tb = '<b style="width:' + d.tp.toFixed(1) + "%;background-color:" + d.tc + '"></b>', dc = d.dc || "var(--green)", db = '<b style="width:' + d.dp.toFixed(1) + "%;background-color:" + dc + '"></b>';
    if (s === "L") return '<div class="ss ssL' + an + '"><div class="c"><span class="lb">Task ' + d.tt + '</span><i class="tr">' + tb + '</i></div><div class="c"><span class="lb day">Today ' + d.dt + '</span><i class="tr">' + db + "</i></div></div>";
    if (s === "F") return '<div class="ss ssF' + an + '"><div class="bars"><i class="tr">' + tb + '</i><i class="tr">' + db + '</i></div><div class="tms"><span>' + d.tt + '</span><span class="day">' + d.dt + "</span></div></div>";
    if (s === "H") return '<div class="ss ssH' + an + '">' + ssRing(d.tp, d.tc) + "<span>" + d.tt + "</span>" + ssRing(d.dp, dc) + '<span class="day">' + d.dt + "</span></div>";
    if (s === "J") return '<div class="ss ssJ' + an + '"><i class="edge top" style="width:' + d.tp.toFixed(1) + "%;background-color:" + d.tc + '"></i><span class="big">' + d.tt + '</span><span class="sp"></span><span class="day">today ' + d.dt + '</span><i class="edge bot" style="width:' + d.dp.toFixed(1) + "%;background-color:" + dc + '"></i></div>';
    return '<div class="ss ssB' + an + '"><div class="cell">' + tb + "<span>" + d.tt + '</span></div><div class="cell day">' + db + "<span>Today " + d.dt + "</span></div></div>";
  }
  // The strip is redrawn often: start its animations where the clock says they
  // are, so a redraw never makes them jump back.
  function ssPhase(el) { if (el && el.style) el.style.setProperty("--ph", -((Date.now() % 12000) / 1000).toFixed(2) + "s"); }
  const STRIP_CSS = `
    .ss { flex: 1; min-width: 0; display: flex; align-items: center; gap: 6px; font-variant-numeric: tabular-nums; }
    .ss .tr { display: block; height: 4px; border-radius: 2px; background: var(--track); overflow: hidden; }
    .ss .tr b { display: block; position: relative; overflow: hidden; height: 100%; border-radius: 2px; transition: width .6s; }
    .ss .day { color: var(--green); }
    .ssL .c { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 3px; }
    .ssL .lb { font-size: 10.5px; line-height: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: var(--text); }
    .ssL .lb.day { color: var(--green); }
    .ssF .bars { flex: 1; display: flex; flex-direction: column; gap: 5px; }
    .ssF .tms { display: flex; flex-direction: column; align-items: flex-end; font-size: 11px; line-height: 13px; white-space: nowrap; }
    .ssH { gap: 4px; } .ssH .ring { flex: none; } .ssH span { flex: 1; min-width: 0; font-size: 11px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .ssJ { align-self: stretch; position: relative; }
    .ssJ .edge { position: absolute; left: 0; height: 2px; border-radius: 0; overflow: hidden; }
    .ssJ .edge.top { top: 1px; } .ssJ .edge.bot { bottom: 1px; background-color: var(--green); }
    .ssJ .big { font-size: 13px; font-weight: 700; } .ssJ .sp { flex: 1; } .ssJ .day { font-size: 11px; white-space: nowrap; }
    .ssB .cell { flex: 1; min-width: 0; position: relative; height: 20px; border: 1px solid var(--border); border-radius: 5px; overflow: hidden; }
    .ssB .cell b { position: absolute; left: 0; top: 0; bottom: 0; opacity: .38; border-radius: 0; overflow: hidden; transition: width .6s; }
    .ssB .cell span { position: relative; display: block; text-align: center; font-size: 10.5px; line-height: 18px; font-weight: 700; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; padding: 0 3px; }
    /* animations: a shine flowing along each fill; bubbles rising in the batteries; rings breathing */
    .ss.an .tr b::after, .ss.an .edge::after, .ssB.an .cell b::after { content: ""; position: absolute; inset: 0; pointer-events: none;
      background: linear-gradient(90deg, transparent, rgba(255,255,255,.55), transparent) no-repeat; background-size: 36px 100%;
      animation: ssFlow 2.6s linear infinite; animation-delay: var(--ph, 0s); }
    .ssB.an .cell b::before { content: ""; position: absolute; inset: 0; pointer-events: none;
      background-image: radial-gradient(circle, rgba(255,255,255,.85) 0 1.2px, transparent 1.7px), radial-gradient(circle, rgba(255,255,255,.6) 0 .9px, transparent 1.4px);
      background-size: 17px 18px, 12px 14px; background-position: 0 0, 6px 5px; animation: ssRise 3.4s linear infinite; animation-delay: var(--ph, 0s); }
    .ssB.an .cell b { box-shadow: inset -2px 0 0 rgba(255,255,255,.5); }
    .ssH.an .ring circle + circle { animation: ssBreathe 2.8s ease-in-out infinite; animation-delay: var(--ph, 0s); }
    @keyframes ssFlow { from { background-position: -36px 0; } to { background-position: calc(100% + 36px) 0; } }
    @keyframes ssRise { from { background-position: 0 36px, 6px 33px; } to { background-position: 0 0, 6px 5px; } }
    @keyframes ssBreathe { 0%, 100% { opacity: 1; } 50% { opacity: .55; } }
    .face.live svg { transform-origin: 50% 60%; animation: fcFloat 3.2s ease-in-out infinite; animation-delay: var(--ph, 0s); }
    .face.live.fh svg { animation: fcBounce 1.4s ease-in-out infinite; animation-delay: var(--ph, 0s); }
    .face.live.fo svg { animation: fcShake 1.1s ease-in-out infinite; animation-delay: var(--ph, 0s); }
    .face.live.fz svg { animation: fcBreathe 4s ease-in-out infinite; animation-delay: var(--ph, 0s); }
    .face.live:not(.fz) svg ellipse { transform-box: fill-box; transform-origin: center; animation: fcBlink 4.6s linear infinite; animation-delay: var(--ph, 0s); }
    @keyframes fcFloat { 0%, 100% { transform: translateY(0) rotate(-3deg); } 50% { transform: translateY(-1.5px) rotate(3deg); } }
    @keyframes fcBounce { 0%, 100% { transform: translateY(0) scale(1); } 35% { transform: translateY(-2.5px) scale(1.06); } 55% { transform: translateY(0) scale(.97, 1.03); } }
    @keyframes fcShake { 0%, 60%, 100% { transform: rotate(0); } 10%, 30%, 50% { transform: rotate(-8deg); } 20%, 40% { transform: rotate(8deg); } }
    @keyframes fcBreathe { 0%, 100% { transform: scale(1); } 50% { transform: scale(1.05); } }
    @keyframes fcBlink { 0%, 92%, 100% { transform: scaleY(1); } 95% { transform: scaleY(.1); } }
    .ss.ov { border-radius: 6px; animation: ssOver 1.8s ease-in-out infinite; }
    .ss.ov .ovt { color: var(--red); font-weight: 800; }
    .ssB.ov .cell:first-child { border-color: var(--red); }
    @keyframes ssOver { 0%, 100% { box-shadow: 0 0 0 0 rgba(220,38,38,0); } 50% { box-shadow: 0 0 0 3px rgba(220,38,38,.6); } }
    @media (prefers-reduced-motion: reduce) { .ss.ov { animation: none; box-shadow: 0 0 0 2px rgba(220,38,38,.6); } }
    @media (prefers-reduced-motion: reduce) { .ss.an *, .ss.an *::before, .ss.an *::after, .face.live svg, .face.live svg * { animation: none !important; } }
  `;

  { const ssCss = document.createElement("style"); ssCss.textContent = STRIP_CSS; document.head.appendChild(ssCss); }
  let peek = { on: false, dir: "up", h: 0, busy: false };
  const stripMode = () => !!(settings.dock || settings.slim);

  // ---------- face (same as the extension's floating tracker) ----------
  const INK = "#2C2C2A", lerp = (a, b, t) => a + (b - a) * t, cl = (x) => Math.max(0, Math.min(1, x));
  // Ranky's round face (the desktop Ranky's own colour): its eyes show how the task is going - the same moods as before.
  // Click it to let Ranky out on the desktop (and click again to call it back).
  let rkColor = "#fac724", rkOut = false;
  function face(p, size) {
    const anger = p != null && p !== "sleep" && p > 1.07 ? cl((p - 1.07) / 0.45) : 0, happy = typeof p === "number" && p >= 0.93 && p <= 1.07;
    const body = anger ? "color-mix(in srgb, " + rkColor + " " + Math.round(100 - anger * 70) + "%, #E24B4A)" : rkColor;
    const E = "#FAEEDA", eyeCol = anger > 0.4 ? "#FF8A80" : E;
    const eyes = p === "sleep" ? '<path d="M12.5 21 h4.5 M23 21 h4.5" stroke="' + E + '" stroke-width="2" stroke-linecap="round" opacity=".7"/>'
      : happy ? '<path d="M12 22 Q14.8 18.5 17.6 22 M22.4 22 Q25.2 18.5 28 22" fill="none" stroke="' + E + '" stroke-width="2" stroke-linecap="round"/>'
      : anger ? '<path d="M12 18.5 L17.5 21.5 M28 18.5 L22.5 21.5" stroke="' + eyeCol + '" stroke-width="2.4" stroke-linecap="round"/>'
      : p == null ? '<path d="M12.5 21 h5 M22.5 21 h5" stroke="' + E + '" stroke-width="2.4" stroke-linecap="round"/>'
      : '<rect x="12.5" y="19.3" width="5" height="3.4" rx="1.7" fill="' + E + '"/><rect x="22.5" y="19.3" width="5" height="3.4" rx="1.7" fill="' + E + '"/>';
    const extra = p === "sleep" ? '<text x="30" y="10" font-size="8" font-weight="700" fill="' + INK + '" opacity=".6">z</text>'
      : anger > 0.75 ? '<path d="M5 8 q2 -2 0 -4 M35 8 q-2 -2 0 -4" stroke="#E24B4A" stroke-width="1.6" fill="none" stroke-linecap="round"/>' : "";
    return '<svg width="' + size + '" height="' + size + '" viewBox="0 0 40 40" aria-hidden="true"><circle cx="20" cy="4.5" r="2" fill="' + body + '" stroke="' + INK + '" stroke-opacity=".3"/><path d="M20 6.5v3.5" stroke="' + INK + '" stroke-opacity=".4" stroke-width="1.4"/>' +
      '<circle cx="20" cy="22" r="16" fill="' + body + '" stroke="' + INK + '" stroke-opacity=".3"/><rect x="8.5" y="14.5" width="23" height="14" rx="7" fill="#1f2124"/>' + eyes + extra + "</svg>";
  }
  const mood = (p) => p == null ? "No estimate set" : p < 0.25 ? "Just started" : p < 0.5 ? "Warming up" : p < 0.8 ? "Halfway there" : p < 0.93 ? "Almost there" : p <= 1.07 ? "Right on estimate" : p < 1.25 ? "A little over" : p < 1.45 ? "Over estimate" : "Way over!";

  // ---------- live numbers ----------
  function numbers() {
    const run = st && st.running, t = st && st.task;
    const live = run ? Math.max(0, Date.now() - run.startMs) : 0;
    // Today on this task (before this timer + the part of it since midnight) and
    // every day's (for the hover card); its share for one day (estimate over its
    // working days) is what the strip measures against.
    const dayStart = new Date(); dayStart.setHours(0, 0, 0, 0);
    const todayTask = (t ? t.closedMs : 0) + (run ? Math.max(0, Date.now() - Math.max(run.startMs, dayStart.getTime())) : 0);
    // Someone else's time on the task counts against its estimate too.
    const oth = t ? Math.max(0, Number(t.othersMs) || 0) : 0;
    // ...and so does its subtasks' time, when the task's estimate covers them.
    const subs = t ? Math.max(0, Number(t.subtasksMs) || 0) : 0;
    const tracked = (t && t.totalClosedMs != null ? t.totalClosedMs + live : (t ? t.closedMs : 0) + live) + oth + subs;
    const est = t ? t.estimateMs : 0;
    // Tracked before today = every closed entry minus today's closed ones (and the others').
    const share = todayShare(est, t && t.totalClosedMs != null ? Math.max(0, t.totalClosedMs + oth + subs - (t.closedMs || 0)) : oth + subs, t && t.dueDateMs);
    const dp = share ? todayTask / share : null;
    const p = est > 0 ? tracked / est : null;
    const over = p != null && tracked - est >= 60000;
    const today = st && st.today ? st.today.closedMs + (run ? Math.max(0, Date.now() - Math.max(run.startMs, dayStart.getTime())) : 0) : 0;
    const target = st && st.today ? st.today.targetMs : 0;
    return {
      p, over, tracked, est, todayMs: today, target, todayTask, share, dp,
      overall: (est > 0 ? "Overall " + fmt(tracked) + " / " + fmt(est) + (over ? " \u00b7 +" + fmt(tracked - est) + " over" : "") : "Overall " + fmt(tracked)) + (subs ? " · " + fmt(subs) + " on its subtasks" : "") + (oth ?" \u00b7 " + fmt(oth) + " by others" + (est > 0 && tracked < est ? ", " + fmt(est - tracked) + " left" : "") : ""),
      time: p == null ? fmt(tracked) : over ? "+" + fmt(tracked - est) + " over" : fmt(tracked) + " / " + fmt(est),
      color: p == null ? "var(--blue)" : p > 1.07 ? "var(--red)" : p >= 0.8 ? "var(--green)" : "var(--blue)",
      width: p == null ? 100 : Math.min(100, p * 100),
      today: st && st.today ? "Today " + fmt(today) + "/" + fmt(st.today.targetMs) : "",
    };
  }

  // ---------- views ----------
  let creating = null; // New task form: { f: fields, lists, q, open, msg }
  // Ranky's Task / New task tabs (Ranky only, or opened from Ranky): the same views, next to Ranky, with tabs on top.
  let rpanel = "";
  const rtabs = () => '<div class="rtabs" role="tablist"><button data-rt="chat" role="tab">&#128172; Chat</button><button data-rt="cards" role="tab">&#9638; My cards</button><button data-rt="task" role="tab" class="' + (rpanel === "task" ? "on" : "") + '">&#9201; Task</button><button data-rt="new" role="tab" class="' + (rpanel === "new" ? "on" : "") + '">&#65291; New task</button><button data-rt="close" class="rx" title="Close">&times;</button></div>';
  function view() {
    if (st === null) return "setup";
    if (creating) return "new";
    if (rpanel && big && !st.running) return "idle-full"; // Ranky's Task tab with no timer: the next tasks, Start, New task
    if (stripMode()) return big && st.running ? "big" : "strip";
    if (big && st.running) return "big";
    if (!st.running) return full ? "idle-full" : "idle";
    return full ? "full" : "mini";
  }
  function render(force) {
    keepDraft();
    if (creating && force) keepNew();
    const v = view();
    const k = v + ":" + (peek.on ? peek.dir : "") + ":" + settings.style + ":" + (st && st.running ? st.running.taskId + ":" + st.running.startMs : "") + ":" + settings.size + ":" + !!settings.dock + ":" + (st && st.last ? st.last.id : "") + ":" + (st && st.nexts ? st.nexts.map((n) => n.id).join(",") : "");
    if (!force && k === key) { patch(); return; }
    // Keep what's typed when the view rebuilds.
    const c = $("cmt"), n = $("note");
    if (c) draft.text = c.value;
    if (n) { draft.note = n.value; draft.noteFor = n.dataset.run; }
    key = k;
    card.className = v === "big" || v === "new" || (rpanel && v === "idle-full") ? "big" : v === "setup" ? "setup" : v === "strip" ? "stripwrap " + (peek.dir === "down" ? "down" : "up") + (peek.on ? " peek" : "") : "";
    card.innerHTML = (rpanel && (v === "big" || v === "new" || v === "idle-full") ? rtabs() : "") + (v === "setup" ? setupHtml() : v === "new" ? newHtml() : v === "big" ? bigHtml() : v === "strip" ? stripHtml() : v.startsWith("idle") ? idleHtml(v === "idle-full") : runHtml(v === "full"));
    wire(v);
    patch();
    if (v === "strip") refitPeek();
  }
  // On the taskbar: one line - face, bar, time - and ▾ for the actions (a menu,
  // because the strip is only as tall as the taskbar).
  // The strip, and - while the pointer is on it - the hover card above (or below) it.
  function stripHtml() {
    // The strip keeps its own height whatever size the window is right now.
    const row = '<div class="srow"' + (peek.h ? ' style="height:' + peek.h + 'px"' : "") + ">" + stripRowHtml() + "</div>";
    if (!peek.on) return row;
    const pk = '<div class="pk">' + peekHtml() + "</div>";
    return peek.dir === "up" ? pk + row : row + pk;
  }
  // "1h 30m", "1:30", "90" (minutes), "1.5h", "45m" -> ms (null when it can't be read).
  function parseDur(v) {
    const s = String(v || "").trim().toLowerCase();
    if (!s) return null;
    let m = s.match(/^(\d+):(\d{1,2})$/); if (m) return (+m[1] * 60 + +m[2]) * 60000;
    if (/^\d+(\.\d+)?$/.test(s)) return Math.round(parseFloat(s) * 60000);
    let ms = 0, any = false;
    for (const x of s.matchAll(/(\d+(?:\.\d+)?)\s*(h|hr|hrs|hours?|m|min|mins|minutes?)/g)) { any = true; ms += parseFloat(x[1]) * (x[2][0] === "h" ? 3600000 : 60000); }
    return any ? Math.round(ms) : null;
  }
  const dShort = (ms) => new Date(ms).toLocaleDateString([], { month: "short", day: "numeric" });
  // The app's own small calendar (never the system date picker): cal = { k: "start" | "due", y, m, where }.
  let cal = null;
  function calOpen(k, cur, where) { const d = cur ? new Date(cur) : new Date(); cal = { k, y: d.getFullYear(), m: d.getMonth(), cur: cur || 0, where }; }
  function calHtml() {
    if (!cal) return "";
    const first = new Date(cal.y, cal.m, 1), lead = (first.getDay() + 6) % 7, days = new Date(cal.y, cal.m + 1, 0).getDate();
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const cur = cal.cur ? new Date(cal.cur).setHours(0, 0, 0, 0) : 0;
    let cells = "";
    for (let i = 0; i < lead; i++) cells += "<span></span>";
    for (let d = 1; d <= days; d++) {
      const t = new Date(cal.y, cal.m, d).getTime();
      cells += '<button class="cd' + (t === today.getTime() ? " td" : "") + (t === cur ? " on" : "") + '" data-act="calpick" data-ms="' + t + '">' + d + "</button>";
    }
    return '<div class="cal"><div class="row"><b class="calt">' + (cal.k === "start" ? "Start date" : "Due date") + " · " + first.toLocaleDateString([], { month: "long", year: "numeric" }) + '</b><span class="btns"><button class="x" data-act="calnav" data-d="-1">&#8249;</button><button class="x" data-act="calnav" data-d="1">&#8250;</button></span></div>' +
      '<div class="cgrid">' + ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"].map((w) => '<span class="cw">' + w + "</span>").join("") + cells + "</div>" +
      '<div class="row"><button class="x" data-act="calpick" data-ms="' + today.getTime() + '">Today</button><button class="x" data-act="calclear">Clear</button><span class="sp"></span><button class="x" data-act="calclose">Close</button></div></div>';
  }
  // Bigger view › Details: the task as the dashboard's task panel shows it, editable here.
  let det = null; // { task, msg }
  const PRIO = [[1, "Urgent"], [2, "High"], [3, "Normal"], [4, "Low"], [0, "No priority"]];
  const fold = (k, def) => { try { const v = localStorage.getItem("fold:" + k); return v == null ? def : v === "1"; } catch (e) { return def; } };
  const setFold = (k, on) => { try { localStorage.setItem("fold:" + k, on ? "1" : "0"); } catch (e) {} };
  function detailsHtml() {
    const open = fold("details", true);
    const head = '<div class="bh fh"><button class="x fold" data-act="fold" data-k="details">' + (open ? "&#9662; Hide" : "&#9656; Show") + '</button> Details</div>';
    if (!open) return '<div class="bsec">' + head + "</div>";
    const t = det && det.task;
    if (!t) return '<div class="bsec">' + head + '<div class="sub">' + esc((det && det.msg) || "Loading…") + "</div></div>";
    const dr = det.draft || {}, sel = { status: det.sel && det.sel.status != null ? det.sel.status : t.status, priority: det.sel && det.sel.priority != null ? det.sel.priority : t.priority };
    return '<div class="bsec" id="det">' + head +
      '<div class="dg"><label>Name</label><input class="xin" id="dName" value="' + esc(dr.name != null ? dr.name : t.name) + '" />' +
      '<label>Status</label>' + ddHtml("status", sel.status, (t.statuses.length ? t.statuses : [{ name: t.status }]).map((s) => [s.name, s.name, s.color])) +
      '<label>Priority</label>' + ddHtml("priority", sel.priority, PRIO.map(([v, l]) => [v, l])) +
      '<label>Dates</label><span class="row"><button class="x datebtn" data-act="date" data-k="start" data-where="det">&#128197; Start ' + (t.startMs ? dShort(t.startMs) : "-") + '</button><button class="x datebtn" data-act="date" data-k="due" data-where="det">&#128197; Due ' + (t.dueMs ? dShort(t.dueMs) : "-") + "</button></span>" +
      (cal && cal.where === "det" ? '<span></span><div>' + calHtml() + "</div>" : "") +
      '<label>Estimate</label><input class="xin" id="dEst" value="' + esc(dr.est != null ? dr.est : t.estimateMs ? fmt(t.estimateMs) : "") + '" placeholder="e.g. 1h 30m" />' +
      '<label>Tracked</label><span class="row"><span class="sub">' + fmt(t.spentMs) + ' in all</span><input class="xin" id="dAdd" value="' + esc(dr.add || "") + '" placeholder="+ add time, e.g. 30m" style="flex:1" /></span>' +
      (t.assignees.length || t.tags.length ? '<label>People</label><span class="sub">' + esc(t.assignees.join(", ")) + (t.tags.length ? " · tags: " + esc(t.tags.join(", ")) : "") + "</span>" : "") +
      '</div><div class="bh fh" style="margin-top:8px">Description' + (det.editDesc ? "" : ' <button class="x fold" data-act="descedit">&#9998; Edit</button>') + ' <button class="x fold" data-act="clientdesc" title="AI: write Client Description from the Description, in short plain words the business understands. Check it, then Save.">&#10024; Client Description</button></div>' +
      (det.editDesc ? '<textarea class="xin" id="dDesc" rows="7">' + esc(dr.desc != null ? dr.desc : plainDesc(t.description)) + '</textarea><div class="desclinks" id="dLinks">' + descLinks(dr.desc != null ? dr.desc : plainDesc(t.description)) + "</div>"
        : '<div class="desc" title="Double-click to edit">' + (t.description.trim() ? descHtml(t.description) : '<span class="sub">No description - double-click to write one.</span>') + "</div>") +
      '<div class="row"><span class="sub" id="dmsg">' + esc(det.msg || "") + '</span><span class="btns"><button class="x pri" data-act="detsave">Save</button></span></div></div>';
  }
  // ClickUp's Markdown made plain to read and edit: [link](link) -> link, [text](link) -> text (link),
  // escapes (\- \_ \*) dropped. Saved back as Markdown, which keeps bare links and the line breaks.
  const plainDesc = (md) => String(md || "")
    .replace(/\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)/g, (m, t, u) => (!t || t.replace(/\\/g, "") === u ? u : t + " (" + u + ")"))
    .replace(/\\([\\`*_{}\[\]()#+\-.!>~|])/g, "$1");
  // The links in a description being edited, clickable under the box.
  const descLinks = (txt) => { const u = [...new Set(String(txt || "").match(/https?:\/\/[^\s<>"]+[^\s<>")\].,;:!?']/g) || [])]; return u.length ? '<span class="sub">Links:</span>' + u.map((x) => '<a href="#" data-url="' + esc(x) + '" title="' + esc(x) + '">' + esc(x.replace(/^https?:\/\/(www\.)?/, "").slice(0, 60)) + "</a>").join("") : ""; };
  // Read view: bold, links that open, line breaks.
  const descHtml = (md) => plainDesc(md).split(/(https?:\/\/[^\s<>"]+[^\s<>")\].,;:!?'])/).map((p, i) => (i % 2 ? '<a href="#" data-url="' + esc(p) + '">' + esc(p) + "</a>" : esc(p).replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>").replace(/\n/g, "<br>"))).join("");
  // A dropdown drawn by the app: a button and, when open, its options right under it.
  function ddHtml(k, cur, opts) {
    const o = opts.find((x) => String(x[0]) === String(cur)) || [cur, cur];
    const dot = (c) => (c ? '<i class="dot" style="background:' + esc(c) + '"></i>' : "");
    return '<span class="dd"><button class="x ddb" data-act="dd" data-k="' + k + '">' + dot(o[2]) + esc(o[1]) + '<span class="chev">&#9662;</span></button>' +
      (det.dd === k ? '<span class="ddl">' + opts.map((x) => '<button class="x ddo' + (String(x[0]) === String(cur) ? " on" : "") + '" data-act="ddpick" data-k="' + k + '" data-v="' + esc(x[0]) + '">' + dot(x[2]) + esc(x[1]) + "</button>").join("") + "</span>" : "") + "</span>";
  }
  // What's typed in Details survives a redraw (a calendar, a dropdown, a timer update).
  function keepDraft() {
    if (!(big && det && det.task && $("dName"))) return;
    det.draft = { name: $("dName").value, est: $("dEst") ? $("dEst").value : null, add: $("dAdd") ? $("dAdd").value : "", desc: $("dDesc") ? $("dDesc").value : null };
  }
  // ---- New task (as the dashboard's): name, list, priority, dates (own calendar), estimate, description ----
  async function openNew() {
    if (peek.on) { peek = { on: false, dir: peek.dir, h: peek.h, busy: false }; await T.peek(false).catch(() => {}); }
    peekWant = false; clearTimeout(peekT);
    const tk = (st && st.task) || {};
    // The team's task description format, ready to fill in.
    const DESC0 = "Client Description: \u201c\u201d\n\nPre Description: \u201c\u201d\n\nPre File: \u201c\u201d\n\nDescription: \u201c\u201d\n\nFile: \u201c\u201d";
    creating = { f: { name: "", listId: tk.listId || "", priority: 0, startMs: null, dueMs: null, est: "", desc: DESC0, me: true, start: false }, lists: listsCache, q: "", open: "", msg: "", listErr: "" };
    cal = null;
    big = true; await T.expand(true); render(true);
    setTimeout(() => { const n = $("nName"); if (n) n.focus(); }, 60);
    if (!listsCache) await loadLists();
    if (!creating) return;
    creating.lists = listsCache;
    keepNew(); render(true);
  }
  // The clients (ClickUp lists), read once and kept while the app runs (the app also keeps them 6 hours).
  let listsCache = null, listsErr = "", listsP = null;
  function loadLists(force) {
    if (listsP && !force) return listsP;
    listsP = T.action({ type: "lists", force: !!force }).then((r) => {
      if (r && r.ok && Array.isArray(r.lists)) { listsCache = r.lists; listsErr = ""; } else { listsErr = (r && r.error) || "Couldn't read your clients from ClickUp."; listsP = null; }
      if (creating) { creating.lists = listsCache; creating.listErr = listsErr; keepNew(); render(true); }
    });
    return listsP;
  }
  async function closeNew() {
    creating = null; cal = null; big = false; rpanel = "";
    await T.expand(false); render(true); learnRoom();
  }
  function keepNew() {
    if (!creating || !$("nName")) return;
    const f = creating.f;
    f.name = $("nName").value; f.est = $("nEst").value; f.desc = $("nDesc").value;
    if ($("nListQ")) creating.q = $("nListQ").value;
  }
  function newHtml() {
    const f = creating.f, lists = creating.lists, cur = (lists || []).find((l) => l.id === f.listId);
    const q = creating.q.trim().toLowerCase();
    const shown = (lists || []).filter((l) => !q || (l.name + " " + l.where).toLowerCase().includes(q)).slice(0, 60);
    const listBtn = '<button class="x ddb wide" data-act="nopen" data-k="list">' + (cur ? esc(cur.name) + ' <span class="sub">' + esc(cur.where) + "</span>" : lists ? "Pick the client…" : creating.listErr ? "Couldn't load clients" : "Loading your clients…") + '<span class="chev">&#9662;</span></button>';
    const listDd = creating.open === "list" ? '<div class="ddl"><input class="xin" id="nListQ" placeholder="Search clients (name or folder)…" value="' + esc(creating.q) + '" />' +
      (!lists ? '<span class="sub">' + (creating.listErr ? esc(creating.listErr) + ' <button class="x" data-act="nlists">Try again</button>' : "Loading your clients from ClickUp…") + "</span>" : shown.length ? shown.map((l) => '<button class="x ddo' + (l.id === f.listId ? " on" : "") + '" data-act="npick" data-k="list" data-v="' + esc(l.id) + '">' + esc(l.name) + ' <span class="sub">' + esc(l.where) + "</span></button>").join("") : '<span class="sub">No client matches.</span>') + "</div>" : "";
    const pr = PRIO.find((x) => x[0] === f.priority) || PRIO[4];
    const prBtn = '<button class="x ddb wide" data-act="nopen" data-k="priority">' + pr[1] + '<span class="chev">&#9662;</span></button>' +
      (creating.open === "priority" ? '<div class="ddl">' + PRIO.map(([v, l]) => '<button class="x ddo' + (v === f.priority ? " on" : "") + '" data-act="npick" data-k="priority" data-v="' + v + '">' + l + "</button>").join("") + "</div>" : "");
    return '<div class="bhead"><div class="col"><div class="row"><b class="ttl2">New task</b><span class="sp"></span><button class="x" data-act="ncancel" title="Close without creating">&#10005;</button></div><div class="sub">Created in ClickUp, the same as the dashboard\'s New task.</div></div></div>' +
      '<div class="bsec card2"><div class="dg">' +
      '<label>Name</label><input class="xin" id="nName" maxlength="500" placeholder="What needs doing?" value="' + esc(f.name) + '" />' +
      '<label>Client</label><div class="dd">' + listBtn + listDd + "</div>" +
      '<label>Priority</label><div class="dd">' + prBtn + "</div>" +
      '<label>Dates</label><span class="row"><button class="x datebtn" data-act="date" data-k="start" data-where="new">&#128197; Start ' + (f.startMs ? dShort(f.startMs) : "-") + '</button><button class="x datebtn" data-act="date" data-k="due" data-where="new">&#128197; Due ' + (f.dueMs ? dShort(f.dueMs) : "-") + "</button></span>" +
      (cal && cal.where === "new" ? "<span></span><div>" + calHtml() + "</div>" : "") +
      '<label>Estimate</label><input class="xin" id="nEst" placeholder="e.g. 30m or 1h 30m" value="' + esc(f.est) + '" />' +
      "</div>" +
      '<div class="bh" style="margin-top:10px">Description</div><textarea class="xin" id="nDesc" rows="5" placeholder="What needs doing (saved as Pre Description). Links on the last line go into File.">' + esc(f.desc) + "</textarea>" +
      '<div class="checks"><label class="chk"><input type="checkbox" id="nMe"' + (f.me ? " checked" : "") + '> Assign it to me</label><label class="chk"><input type="checkbox" id="nStart"' + (f.start ? " checked" : "") + "> Start its timer now</label></div>" +
      '<div class="row actions"><span class="sub" id="nmsg">' + esc(creating.msg || "") + '</span><span class="btns"><button data-act="ncancel">Cancel</button><button class="pri" data-act="ncreate">Create task</button></span></div></div>';
  }
  async function createNew(btn) {
    keepNew();
    const f = creating.f;
    f.me = !!($("nMe") && $("nMe").checked); f.start = !!($("nStart") && $("nStart").checked);
    if (!f.name.trim()) { msg("nmsg", "Give the task a name.", true); $("nName").focus(); return; }
    if (!f.listId) { msg("nmsg", "Pick the client it's for.", true); return; }
    const est = f.est.trim() ? parseDur(f.est) : 0;
    if (est == null) { msg("nmsg", "Estimate: write it like 30m or 1h 30m", true); return; }
    btn.disabled = true; msg("nmsg", "Creating…");
    const r = await T.action({ type: "create", listId: f.listId, start: f.start, fields: { name: f.name, description: f.desc, me: f.me, priority: f.priority, startMs: f.startMs, dueMs: f.dueMs, estimateMs: est } });
    if (!(r && r.ok)) { btn.disabled = false; msg("nmsg", (r && r.error) || "Not created", true); return; }
    creating.msg = "Created ✓ " + r.task.name;
    msg("nmsg", creating.msg);
    setTimeout(() => { if (creating) closeNew(); }, 900);
  }
  async function loadDetails() {
    if (!(st && st.running)) return;
    const mine = det = { task: null, msg: "Loading…", of: st.running.taskId };
    const r = await T.action({ type: "details", taskId: mine.of });
    if (det !== mine) return; // another task's details were asked for meanwhile
    det = r && r.ok ? { task: r.task, msg: "", of: mine.of } : { task: null, msg: (r && r.error) || "Couldn't load the task.", of: mine.of };
    if (big) render(true);
  }
  async function saveDetails() {
    const t = det && det.task;
    if (!t) return;
    const f = {}, v = (id) => ($(id) ? $(id).value : "");
    if (v("dName").trim() && v("dName").trim() !== t.name) f.name = v("dName").trim();
    const sel = det.sel || {};
    if (sel.status != null && sel.status !== t.status) f.status = sel.status;
    if (sel.priority != null && Number(sel.priority) !== t.priority) f.priority = Number(sel.priority);
    if (det.editDesc && $("dDesc") && v("dDesc") !== plainDesc(t.description)) f.description = v("dDesc");
    const est = v("dEst").trim() ? parseDur(v("dEst")) : 0;
    if (est == null) { msg("dmsg", "Estimate: write it like 1h 30m", true); return; }
    if (est !== t.estimateMs) f.estimateMs = est;
    const add = v("dAdd").trim() ? parseDur(v("dAdd")) : 0;
    if (add == null) { msg("dmsg", "Add time: write it like 30m", true); return; }
    if (!Object.keys(f).length && !add) { msg("dmsg", "Nothing changed"); return; }
    msg("dmsg", "Saving…");
    let r = Object.keys(f).length ? await T.action({ type: "update", taskId: t.id, fields: f }) : { ok: true };
    if (r && r.ok && add) r = await T.action({ type: "addTime", taskId: t.id, ms: add });
    if (!(r && r.ok)) { msg("dmsg", (r && r.error) || "Not saved", true); return; }
    await loadDetails();
    if (det) { det.msg = "Saved ✓"; render(true); }
  }
  function peekHtml() {
    if (!st.running) {
      const nexts = (st.nexts || []).slice(0, 2);
      return '<div class="lab" style="color:var(--amber)">No timer running</div>' +
        nexts.map((n) => '<button class="next" data-act="start" data-id="' + esc(n.id) + '" title="Start: ' + esc(n.name) + '">&#9654; ' + esc(n.name) + "</button>").join("") +
        '<div class="btns">' + (st.extra ? '<button data-act="extra" title="Start the Extra Task now">&#8644; Start Extra Task</button><button data-act="meeting" title="Track a meeting on the daily Extra Task">&#128101; Meeting</button>' : "") +
        (st.last ? '<button data-act="resume" title="' + esc(st.last.name) + '">&#8617; Resume last</button>' : "") + '<span class="sp"></span><button data-act="menu" title="More">&#9662;</button></div>';
    }
    const t = st.task || {}, run = st.running;
    const meta = t.dueDateMs ? "due " + new Date(t.dueDateMs).toLocaleDateString([], { month: "short", day: "numeric" }) : "";
    // "Task name… | Client…": each cut short to fit, the whole of it on hover.
    return '<div class="row"><span class="ttl"><a class="nm" data-url="' + esc(t.url || "") + '" title="' + esc(run.taskName) + '">' + esc(run.taskName || "(task)") + '</a>' +
      (t.client ? '<span class="sep">|</span><span class="cl" title="' + esc(t.client) + '">' + esc(t.client) + "</span>" : "") + '</span><button class="x" data-act="big" title="Bigger view: note, comments, files">&#10529;</button></div>' +
      '<div class="sub"><span id="pkAll" title="Double-click the tracked time to add time you forgot to track, or the estimate to change it"></span>' + (meta ? " \u00b7 " + esc(meta) : "") +
      (st.autoMode ? ' \u00b7 <span class="am" title="' + esc(st.autoMode) + ' - change it in the \u25be menu">\u23f1 ' + esc(st.autoMode.replace(/^Auto-complete /, "auto ")) + "</span>" : "") + "</div>" +
      '<div class="btns">' + (t.isExtra ? (st.last ? '<button class="pri" data-act="resume" title="Stop the Extra Task and go back to: ' + esc(st.last.name) + '">&#8617; Back to task</button>' : "")
        : '<button data-act="date" data-k="start" title="Change the start date' + (t.startDateMs ? " (now " + esc(dShort(t.startDateMs)) + ")" : "") + '">&#128197; Start</button><button data-act="date" data-k="due" title="Change the due date' + (t.dueDateMs ? " (now " + esc(dShort(t.dueDateMs)) + ")" : "") + '">&#128197; Due</button>' +
          (st.extra ? '<button data-act="extra" title="Stop this timer and start the Extra Task now">Extra</button><button data-act="meeting" title="Stop this timer and track a meeting on the daily Extra Task">&#128101; Meeting</button>' : "")) +
      '<span class="sp"></span><button data-act="menu" title="More">&#9662;</button></div>' + (cal && cal.where !== "det" ? calHtml() : "");
  }
  function stripRowHtml() {
    const menu = '<button class="x menu" data-act="menu" title="More: Extra Task, bigger view, open in ClickUp…">&#9662;</button>';
    if (!st.running) {
      const next = st.last ? { act: "resume", id: "", name: st.last.name } : (st.nexts && st.nexts[0]) ? { act: "start", id: st.nexts[0].id, name: st.nexts[0].name } : null;
      return '<div class="face" title="Ranky - click to let it out on your desktop (click again to call it back)">' + face("sleep", 24) + '</div><span class="sub idle" id="today"></span>' +
        (next ? '<button class="x go" data-act="' + next.act + '" data-id="' + esc(next.id) + '" title="Start: ' + esc(next.name) + '">&#9654;</button>' : "") + menu;
    }
    const t = st.task || {};
    return '<div class="face" title="Ranky - click to let it out on your desktop (click again to call it back)" id="face"></div><div class="ssbox" id="ssbox"></div>' +
      '<button class="x" data-act="stop" title="Stop the timer">&#9632;</button>' +
      (t.isExtra ? (st.last ? '<button class="x" data-act="resume" title="Back to: ' + esc(st.last.name) + '">&#8617;</button>' : "") : '<button class="x done" data-act="doneToday" title="Done: stops the timer, sets the due date to today and completes the task">&#10003;</button>');
  }
  function setupHtml() {
    return '<h1>Connect ClickUp</h1><p><b>With the Personal ClickUp Manager extension</b> it connects by itself within a minute: keep Chrome (or Edge / Brave) open.</p><p><b>Without the extension</b>, paste your ClickUp personal API token: in ClickUp, your avatar &rarr; Settings &rarr; Apps &rarr; API Token. It\'s stored encrypted by your computer and only sent to ClickUp.</p>' +
      '<input class="xin" id="tok" type="password" placeholder="pk_..." autocomplete="off" /><div class="row"><button class="pri" id="tokSave">Connect</button><button id="tokOpen">Open ClickUp settings &#8599;</button><span class="sub" id="tokMsg"></span></div>';
  }
  function runHtml(isFull) {
    const t = st.task || {}, run = st.running;
    if (!isFull) return '<div class="face" title="Ranky - click to let it out on your desktop (click again to call it back)" id="face"></div><div class="col"><div class="row"><div class="trk"><b id="bar"></b></div><span class="tm" id="time"></span></div><div class="lab" id="mood"></div></div>';
    return '<div class="face" title="Ranky - click to let it out on your desktop (click again to call it back)" id="face"></div><div class="col">' +
      '<div class="row"><a class="nm" data-url="' + esc(t.url || "") + '" title="' + esc(run.taskName) + '">' + esc(run.taskName) + "</a>" +
      (t.client && !compact() ? '<span class="chip" title="Client">' + esc(t.client) + "</span>" : "") +
      '<button class="x" data-act="big" title="Bigger view: note, comments, files">&#10529;</button>' +
      (!t.isExtra && st.extra ? '<button class="x" data-act="xopen" title="Switch to the Extra Task (meeting or a quick note)">&#8644; Extra</button>' : "") +
      (t.isExtra && st.last ? '<button class="x pri" data-act="resume" title="Back to: ' + esc(st.last.name) + '">&#8617; Back</button>' : "") + "</div>" +
      '<div class="row"><div class="trk"><b id="bar"></b></div><span class="tm" id="time"></span></div>' +
      (compact() ? "" : '<div class="row"><input class="xin" id="cmt" maxlength="2000" placeholder="Comment + Enter" title="Paste screenshots with Ctrl+V, drop files here, or use the paperclip" /><button class="x" data-act="pick" id="pick" title="Attach files">&#128206;</button><button class="x" data-act="clearfiles" id="clr" hidden>&#10005;</button><span class="sub" id="cmsg"></span></div>') +
      '<div class="row"><span class="sub" id="today" style="font-size:11.5px"></span><span class="btns"><button data-act="stop">&#9632; Stop</button>' +
      (t.isExtra ? "" : (st.extra ? '<button data-act="meeting" title="Stop this timer and track a meeting on the daily Extra Task">&#128101; Meeting</button>' : "") + '<button data-act="doneToday" title="Done: stops the timer, sets the due date to today and completes the task">&#10003; Done</button>') + "</span></div></div>";
  }
  function idleHtml(isFull) {
    const nexts = (st.nexts || []).slice(0, compact() ? 1 : 2);
    return '<div class="face" title="Ranky - click to let it out on your desktop (click again to call it back)">' + face("sleep", compact() ? 38 : 46) + '</div><div class="col"><div class="lab" style="color:var(--amber)">No timer running</div>' +
      (isFull
        ? nexts.map((n) => '<div class="row"><button class="x" data-act="start" data-id="' + esc(n.id) + '" style="max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-align:left" title="Start: ' + esc(n.name) + '">&#9654; ' + esc(n.name) + "</button></div>").join("") +
          '<div class="row"><span class="btns" style="margin-left:0"><button data-act="newtask">&#65291; New task</button>' + (st.extra ? '<button data-act="xopen">Start Extra Task</button><button data-act="meeting" title="Track a meeting on the daily Extra Task">&#128101; Meeting</button>' : "") + (st.last ? '<button data-act="resume" title="' + esc(st.last.name) + '">Resume last</button>' : "") + "</span></div>"
        : (nexts[0] ? '<div class="sub">Next: ' + esc(nexts[0].name) + "</div>" : "") + '<div class="sub" id="today"></div>') +
      (st.error ? '<div class="sub err">' + esc(st.error) + "</div>" : "") + "</div>";
  }
  function bigHtml() {
    const t = st.task || {}, run = st.running;
    seenBefore = comments.seen || 0;
    return '<div class="bhead"><span class="face" id="face"></span><div class="col">' +
      '<div class="row"><a class="nm" data-url="' + esc(t.url || "") + '">' + esc(run.taskName) + '</a><button class="x" data-act="newtask" title="Create a task">&#65291; New task</button><button class="x" data-act="small">&#10530; Smaller</button></div>' +
      '<div class="row">' + (t.client ? '<span class="chip">' + esc(t.client) + "</span>" : "") + '<span class="sub">' + esc([t.status ? "Status " + t.status : "", t.dueDateMs ? "Due " + new Date(t.dueDateMs).toLocaleDateString([], { month: "short", day: "numeric" }) : "", t.estimateMs ? "Est " + fmt(t.estimateMs) : ""].filter(Boolean).join(" · ")) + "</span></div>" +
      '<div class="row"><div class="trk"><b id="bar"></b></div><span class="tm" id="time"></span></div></div></div>' +
      detailsHtml() +
      '<div class="bsec"><div class="bh fh"><button class="x fold" data-act="fold" data-k="talk">' + (fold("talk", false) ? "&#9662; Hide" : "&#9656; Show") + '</button> Note &amp; comments</div></div>' +
      (fold("talk", false) ? "" : '<div hidden>') +
      '<div class="bsec"><div class="bh">Note on this time entry</div><div class="row"><input class="xin" id="note" maxlength="500" placeholder="Shows in your ClickUp Timesheet (Enter saves)" /><span class="sub" id="nmsg"></span></div></div>' +
      '<div class="bsec" id="drop"><div class="bh">Comment on the task</div><textarea class="xin" id="cmt" placeholder="Write a comment. Paste a screenshot with Ctrl+V, or drop files here. Ctrl+Enter posts."></textarea>' +
      '<div class="files" id="files"></div><div class="row"><button class="x" data-act="pick">&#128206; Attach</button><span class="sub" id="cmsg"></span><span class="btns"><button class="x pri" data-act="post">Comment</button></span></div></div>' +
      '<div class="bsec"><div class="bh">Comments</div><div id="clist" class="sub" style="white-space:normal">Loading…</div></div>' + (fold("talk", false) ? "" : "</div>") +
      '<div class="bfoot"><span class="btns" style="margin-left:0"><button data-act="stop">&#9632; Stop</button>' + (t.isExtra ? "" : '<button data-act="doneToday" title="Done today: complete it and set its due date to today (stops the timer)">&#10003; Today</button>' + '<button data-act="complete">&#10003; Done</button>') +
      (t.isExtra && st.last ? '<button class="pri" data-act="resume">&#8617; Back to task</button>' : "") + "</span></div>";
  }
  function paintComments() {
    const box = $("clist");
    if (!box) return;
    const list = comments.taskId === (st.running && st.running.taskId) ? comments.list : [];
    box.innerHTML = list.length ? list.slice(0, 6).map((c) => '<div class="cmt"><b>' + esc(c.who) + "</b>" +
      (seenBefore && c.at > seenBefore && c.userId !== st.me ? '<span class="newtag">NEW</span>' : "") +
      ' <span class="when">' + esc(new Date(c.at).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })) + "</span><div>" + linkify(c.text) + "</div></div>").join("") : "No comments yet.";
  }
  function patch() {
    const b = $("badge");
    b.hidden = !(st && st.running && comments.taskId === st.running.taskId && comments.newCount > 0) || big;
    b.textContent = "\u{1F4AC} " + comments.newCount;
    if (!st || !st.running) { const td = $("today"); if (td && st) td.textContent = numbers().today; return; }
    const n = numbers();
    const fp = stripMode() && !big ? n.dp : n.p; // the strip measures today against the day's share
    const f = $("face"); if (f) { f.innerHTML = face(fp, stripMode() && !big ? 22 : big ? 36 : full ? 42 : compact() ? 40 : 50); f.className = faceCls(fp, settings.anim); ssPhase(f); }
    const pa = $("pkAll");
    if (pa && !pa.querySelector("input")) {
      const rest = n.overall.indexOf(" \u00b7 ") >= 0 ? n.overall.slice(n.overall.indexOf(" \u00b7 ")) : "";
      const html = 'Overall <span class="ed" data-ed="spent" title="Double-click to add time you worked but didn\'t track">' + fmt(n.tracked) + '</span> / <span class="ed" data-ed="est" title="Double-click to change the estimate">' + (n.est > 0 ? fmt(n.est) : "no estimate") + "</span>" + esc(rest);
      if (pa._html !== html) { pa._html = html; pa.innerHTML = html; }
    }
    card.title = "";
    const ss = $("ssbox");
    if (ss) {
      // Task cell: this task today / its share for a day (7h over a week = 1h24).
      const html = stripStyleHtml(settings.style || "B", { tp: n.dp == null ? 100 : Math.min(100, n.dp * 100), tc: ssColor(n.dp), dc: n.target ? ssColor(n.todayMs / n.target, true) : "", tt: n.share ? shortDur(n.todayTask) + "/" + shortDur(n.share) : shortDur(n.todayTask),
        dp: n.target ? Math.min(100, (n.todayMs / n.target) * 100) : 0, dt: n.target ? shortDur(n.todayMs) + "/" + shortDur(n.target) : shortDur(n.todayMs), anim: settings.anim !== false,
        over: n.over ? "+" + shortDur(n.tracked - n.est) + " over" : "" });
      if (ss._html !== html) { ss._html = html; ss.innerHTML = html; ssPhase(ss); }
    }
    const bar = $("bar"); if (bar) { bar.style.width = n.width.toFixed(1) + "%"; bar.style.background = n.color; bar.style.opacity = n.p == null ? ".35" : ""; }
    const tm = $("time"); if (tm) { tm.textContent = n.time + (big && n.today ? " · " + n.today : ""); tm.style.color = n.over ? "var(--red)" : ""; }
    const md = $("mood"); if (md) { md.textContent = mood(n.p); md.style.color = n.over && n.p > 1.07 ? "var(--red)" : n.p != null && n.p >= 0.93 ? "var(--green)" : ""; }
    const td = $("today"); if (td) td.textContent = n.today;
  }

  // ---------- files for comments ----------
  function addFiles(list) {
    for (const f of [...list].slice(0, 10)) {
      if (f.size > 10 * 1024 * 1024) { msg("cmsg", f.name + " is over 10 MB", true); continue; }
      const fr = new FileReader();
      fr.onload = () => {
        draft.files.push({ name: f.name && f.name !== "image.png" ? f.name : "screenshot-" + new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-") + ".png", type: f.type || "application/octet-stream", b64: String(fr.result || "").split(",")[1] || "" });
        paintFiles();
      };
      fr.readAsDataURL(f);
    }
  }
  function paintFiles() {
    const pick = $("pick"), clr = $("clr"), box = $("files");
    if (pick) pick.innerHTML = "&#128206;" + (draft.files.length ? draft.files.length : "");
    if (clr) clr.hidden = !draft.files.length;
    if (box) box.innerHTML = draft.files.map((f, i) => '<span class="file">' + esc(f.name) + ' <button data-act="rmfile" data-i="' + i + '">&#10005;</button></span>').join("");
  }
  const msg = (id, t, bad) => { const m = $(id); if (m) { m.textContent = t; m.style.color = bad ? "var(--red)" : ""; } };
  async function postComment() {
    const run = st && st.running;
    const c = $("cmt");
    const text = (c ? c.value : draft.text).trim();
    if (!run || (!text && !draft.files.length)) return true;
    if (!draft.files.length && /^\/automation(\s+(on|off))?$/i.test(text)) {
      const r = await T.action({ type: "cheat", cmd: text });
      if (r && r.ok) { draft.text = ""; if (c) c.value = ""; }
      msg("cmsg", r && r.ok ? (r.msg || "Done ✓") : ((r && r.error) || "Unknown command"), !(r && r.ok));
      return true;
    }
    msg("cmsg", draft.files.length ? "Uploading…" : "Posting…");
    const r = await T.action({ type: "comment", taskId: run.taskId, text, files: draft.files });
    if (r && r.ok) {
      draft.text = ""; draft.files = []; if (c) c.value = "";
      paintFiles(); msg("cmsg", "Posted ✓");
      T.comments(true);
      return true;
    }
    msg("cmsg", "Not posted: " + ((r && r.error) || "no reply"), true);
    return false;
  }
  const pending = () => !!(draft.files.length || ($("cmt") ? $("cmt").value.trim() : draft.text.trim()));

  // ---------- wiring ----------
  function wire(v) {
    if (v === "setup") {
      $("tokSave").onclick = async () => {
        msg("tokMsg", "Checking…");
        const r = await T.setup($("tok").value);
        if (!r || !r.ok) msg("tokMsg", (r && r.error) || "Couldn't connect", true);
      };
      $("tokOpen").onclick = () => T.open("https://app.clickup.com/settings/apps");
      $("tok").onkeydown = (e) => { if (e.key === "Enter") $("tokSave").click(); };
      return;
    }
    const c = $("cmt");
    if (c) {
      if (draft.taskId !== (st.running && st.running.taskId)) { draft.taskId = st.running ? st.running.taskId : ""; draft.text = ""; draft.files = []; }
      c.value = draft.text;
      c.oninput = () => { draft.text = c.value; msg("cmsg", ""); };
      c.onkeydown = (e) => { if (e.key === "Enter" && (v !== "big" || e.ctrlKey || e.metaKey)) { e.preventDefault(); postComment(); } };
      c.addEventListener("paste", (e) => { const fl = [...((e.clipboardData && e.clipboardData.files) || [])]; if (fl.length) { e.preventDefault(); addFiles(fl); } });
      paintFiles();
    }
    const n = $("note");
    if (n) {
      // A note belongs to the timer it was typed for, never to the next one.
      n.dataset.run = st.running.taskId + ":" + st.running.startMs;
      if (draft.noteFor !== n.dataset.run) draft.note = null;
      n.value = draft.note != null ? draft.note : (st.running.description || "");
      n.onkeydown = async (e) => {
        if (e.key !== "Enter") return;
        e.preventDefault();
        msg("nmsg", "Saving…");
        const r = await T.action({ type: "note", text: n.value });
        msg("nmsg", r && r.ok ? "Saved ✓" : "Not saved", !(r && r.ok));
        draft.note = null;
      };
    }
    if (v === "big") paintComments();
  }
  document.addEventListener("click", async (e) => {
    const link = e.target.closest("[data-url]");
    if (link) { e.preventDefault(); if (link.dataset.url) T.open(link.dataset.url); return; }
    if (big && !creating && (e.target === card || e.target.classList.contains("bfoot"))) { setBig(false); return; }
    if (stripMode() && !big && e.target.closest(".srow") && !e.target.closest("button")) return; // handled on press (below) // blank space shrinks it
    const b = e.target.closest("button[data-act]");
    if (!b || busy) return;
    const act = b.dataset.act;
    if (act === "big") return setBig(true);
    if (act === "small") return setBig(false);
    if (act === "pick") return $("fileIn").click();
    if (act === "clearfiles") { draft.files = []; return paintFiles(); }
    if (act === "rmfile") { draft.files.splice(Number(b.dataset.i), 1); return paintFiles(); }
    if (act === "post") return postComment();
    if (act === "xopen") return extraPanel();
    if (act === "menu") return T.menu();
    if (act === "fold") { keepDraft(); setFold(b.dataset.k, !fold(b.dataset.k, b.dataset.k === "details")); if (b.dataset.k === "details" && fold("details", true) && !det) loadDetails(); return render(true); }
    if (act === "date" && b.dataset.where === "new") { keepNew(); const f = creating.f; if (cal && cal.k === b.dataset.k && cal.where === "new") cal = null; else calOpen(b.dataset.k, b.dataset.k === "start" ? f.startMs : f.dueMs, "new"); return render(true); }
    if (act === "date") { const tt = (b.dataset.where === "det" && det && det.task) ? { s: det.task.startMs, d: det.task.dueMs } : { s: (st.task || {}).startDateMs, d: (st.task || {}).dueDateMs }; if (cal && cal.k === b.dataset.k && cal.where === (b.dataset.where || "")) cal = null; else calOpen(b.dataset.k, b.dataset.k === "start" ? tt.s : tt.d, b.dataset.where || ""); render(true); return refitPeek(); }
    if (act === "calnav") { const d = new Date(cal.y, cal.m + Number(b.dataset.d), 1); cal.y = d.getFullYear(); cal.m = d.getMonth(); render(true); return refitPeek(); }
    if (act === "calclose") { cal = null; render(true); return refitPeek(); }
    if (act === "calpick" || act === "calclear") {
      const k = cal.k, where = cal.where, d = act === "calclear" ? null : new Date(Number(b.dataset.ms));
      if (d) d.setHours(k === "start" ? 8 : 17, 0, 0, 0); // the team's day: 8 AM in, 5 PM out
      if (where === "new") { keepNew(); creating.f[k === "start" ? "startMs" : "dueMs"] = d ? d.getTime() : null; cal = null; return render(true); }
      cal = null; busy = true;
      const r = await T.action({ type: "update", taskId: (where === "det" && det && det.task && det.task.id) || (st.running && st.running.taskId), fields: { [k === "start" ? "startMs" : "dueMs"]: d ? d.getTime() : null } });
      busy = false;
      if (where === "det") await loadDetails(); else { render(true); refitPeek(); }
      if (r && !r.ok) { if (where === "det") msg("dmsg", r.error, true); else { const col = card.querySelector(".col") || card; const m = document.createElement("div"); m.className = "sub err"; m.textContent = r.error; col.appendChild(m); } }
      return;
    }
    if (act === "detsave") return saveDetails();
    if (act === "newtask") return openNew();
    if (act === "ncancel") return closeNew();
    if (act === "nlists") { creating.listErr = ""; render(true); return loadLists(true); }
    if (act === "ncreate") return createNew(b);
    if (act === "nopen") { keepNew(); creating.open = creating.open === b.dataset.k ? "" : b.dataset.k; render(true); if (creating.open === "list") { const s = $("nListQ"); if (s) { s.focus(); s.oninput = () => { keepNew(); const pos = s.selectionStart; render(true); const s2 = $("nListQ"); if (s2) { s2.focus(); s2.setSelectionRange(pos, pos); } }; } } return; }
    if (act === "npick") { keepNew(); if (b.dataset.k === "list") creating.f.listId = b.dataset.v; else creating.f.priority = Number(b.dataset.v); creating.open = ""; return render(true); }
    if (act === "dd") { keepDraft(); det.dd = det.dd === b.dataset.k ? null : b.dataset.k; return render(true); }
    if (act === "ddpick") { keepDraft(); det.sel = { ...(det.sel || {}), [b.dataset.k]: b.dataset.k === "priority" ? Number(b.dataset.v) : b.dataset.v }; det.dd = null; return render(true); }
    if (act === "clientdesc") {
      if (det && det.task && !det.editDesc) { keepDraft(); det.editDesc = true; render(true); }
      const ta = $("dDesc"), bt = card.querySelector('[data-act="clientdesc"]'); if (!ta || !T.clientDesc) return;
      if (bt) bt.disabled = true; msg("dmsg", "Writing the Client Description…");
      const r = await T.clientDesc(ta.value).catch(() => null);
      if (bt) bt.disabled = false;
      const ta2 = $("dDesc") || ta;
      if (r && r.ok && r.text) { ta2.value = r.text; keepDraft(); msg("dmsg", "Client Description filled in - check it, then Save."); }
      else msg("dmsg", (r && r.error) || "The AI couldn't write it just now.", true);
      return;
    }
    if (act === "descedit") { keepDraft(); if (det) det.editDesc = true; render(true); const d = $("dDesc"); if (d) d.focus(); return; }
    if (act === "meeting") { busy = true; b.disabled = true; if (pending()) await postComment(); const r = await T.action({ type: "extra", note: "Meeting" }); busy = false; if (r && !r.ok) { const col = card.querySelector(".col") || card; const m = document.createElement("div"); m.className = "sub err"; m.textContent = r.error; col.appendChild(m); } return; }
    busy = true; b.disabled = true;
    if (act === "stop" || act === "complete" || act === "doneToday" || act === "resume") { if (pending()) await postComment(); }
    const r = await T.action({ type: act, taskId: b.dataset.id });
    busy = false;
    if (r && !r.ok) { const col = card.querySelector(".col") || card; const m = document.createElement("div"); m.className = "sub err"; m.textContent = r.error; col.appendChild(m); }
    if (big && act !== "resume") setBig(false);
  });
  // The strip: a press anywhere on it (not its ■ / ✓) opens the small card above it; pressing again closes it.
  let peekOpenedAt = 0;
  // Press and move (more than a few pixels) drags the strip instead; a plain press opens/closes the card.
  let press = null;
  document.addEventListener("pointerdown", (e) => {
    if (e.button === 0 && e.target.closest(".face")) { faceDown = { x: e.screenX, y: e.screenY }; return; }
    if (e.button !== 0 || !stripMode() || big || !e.target.closest(".srow") || e.target.closest("button")) return;
    press = { x: e.screenX, y: e.screenY, drag: false, id: e.pointerId };
    try { e.target.setPointerCapture(e.pointerId); } catch (x) {}
  });
  document.addEventListener("pointermove", (e) => {
    if (!press || e.pointerId !== press.id) return;
    if (!press.drag && Math.abs(e.screenX - press.x) + Math.abs(e.screenY - press.y) < 6) return;
    if (!press.drag) { press.drag = true; if (peek.on || peekWant) wantPeek(false); T.drag("start", press.x, press.y); }
    T.drag("move", e.screenX, e.screenY);
  });
  const release = (e) => {
    if (!press || e.pointerId !== press.id) return;
    const p = press; press = null;
    if (p.drag) { T.drag("end", e.screenX, e.screenY); return; }
    if (e.type === "pointercancel") return;
    const open = !(peek.on || peekWant);
    if (open) peekOpenedAt = Date.now();
    wantPeek(open);
  };
  let faceDown = null;
  document.addEventListener("pointerup", (e) => {
    const f = faceDown; faceDown = null;
    const el = e.target.closest(".face");
    if (!f || !el || Math.abs(e.screenX - f.x) + Math.abs(e.screenY - f.y) > 6) return;
    const r = el.getBoundingClientRect();
    if (T.ranky) T.ranky(Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)); // window coordinates; the app adds the window's place
  });
  document.addEventListener("pointerup", release);
  document.addEventListener("pointercancel", release);
  // Double-click the tracked time to add time you forgot to track, or the estimate to change it.
  document.addEventListener("input", (e) => { if (e.target && e.target.id === "dDesc") { const l = $("dLinks"); if (l) l.innerHTML = descLinks(e.target.value); } });
  document.addEventListener("dblclick", (e) => {
    if (e.target.closest(".desc") && det && det.task && !det.editDesc) { keepDraft(); det.editDesc = true; render(true); const d = $("dDesc"); if (d) d.focus(); return; }
    const sp = e.target.closest("[data-ed]");
    if (!sp || !(st && st.running) || sp.querySelector("input")) return;
    const kind = sp.dataset.ed, inp = document.createElement("input");
    inp.className = "xin edin";
    inp.placeholder = kind === "spent" ? "+ time, e.g. 30m" : "e.g. 1h 30m";
    inp.value = kind === "est" && (st.task || {}).estimateMs ? fmt(st.task.estimateMs) : "";
    sp.textContent = ""; sp.appendChild(inp); inp.focus(); inp.select();
    const done = () => { const pa = $("pkAll"); if (pa) pa._html = ""; patch(); };
    inp.onkeydown = async (ev) => {
      if (ev.key === "Escape") return done();
      if (ev.key !== "Enter") return;
      const ms = parseDur(inp.value);
      if (ms == null || (kind === "spent" && ms < 60000)) { inp.style.borderColor = "var(--red)"; return; }
      inp.disabled = true;
      const r = kind === "spent" ? await T.action({ type: "addTime", taskId: st.running.taskId, ms }) : await T.action({ type: "update", taskId: st.running.taskId, fields: { estimateMs: ms } });
      if (r && !r.ok) { inp.disabled = false; inp.title = r.error; inp.style.borderColor = "var(--red)"; return; }
      done();
    };
    inp.onblur = () => setTimeout(() => { if (inp.isConnected && !inp.disabled) done(); }, 150);
  });
  // Ctrl+Shift+` opens the bigger view with the box ready for a command.
  document.addEventListener("keydown", (e) => {
    if (!(e.ctrlKey && e.shiftKey && e.code === "Backquote") || !(st && st.running)) return;
    e.preventDefault();
    Promise.resolve(big ? null : setBig(true)).then(() => setTimeout(() => { const c = $("cmt"); if (c) { c.value = "/"; c.focus(); } }, 250));
  });
  $("fileIn").onchange = (e) => { addFiles(e.target.files || []); e.target.value = ""; };
  $("badge").onclick = () => setBig(true);
  // Files dropped anywhere on the tracker go with the next comment.
  document.addEventListener("dragenter", () => { if (!full && !big && st && st.running) { full = true; render(); } });
  document.addEventListener("dragover", (e) => e.preventDefault());
  document.addEventListener("drop", (e) => { e.preventDefault(); if (st && st.running) addFiles(e.dataTransfer.files || []); });
  // Pointing at it shows the full view (the app watches the cursor and sets the opacity).
  T.on("pointer", (inside) => {
    // The strip: pointing at it opens the hover card (name, Extra Task, Stop, Done).
    if (stripMode() && !big) { if (!inside && Date.now() - peekOpenedAt > 900) wantPeek(false); return; } // opened by a press on the strip; closed when the pointer leaves (not while it's growing)
    if (inside) { if (!full && !big && key !== "extra") { full = true; render(); } return; }
    if (big || !full || key === "extra") return;
    const a = document.activeElement;
    if ((a && (a.id === "cmt")) || pending()) return; // keep it open while writing
    full = false; render();
  });
  // The hover card: one wanted state, applied one step at a time. Opening waits
  // a moment (passing over the strip doesn't flash it), closing waits a bit
  // longer (a slip off the edge doesn't close it). A pointer that leaves while it
  // is still opening simply closes it afterwards - it can't get stuck or be
  // drawn before the window has grown.
  let peekT = 0, peekWant = false, peekBusy = false;
  function wantPeek(on) {
    peekWant = !!on;
    clearTimeout(peekT);
    peekT = setTimeout(applyPeek, on ? 120 : 380);
  }
  // The strip's height is learned again when the window changes size on its own
  // (strip size setting, taskbar height, DPI) - never in the middle of the card.
  window.addEventListener("resize", () => { if (!peek.on && !peekBusy) { peek.h = 0; learnRoom(); } });
  // A window that keeps the card's room (the strip): the strip has its own height
  // at the taskbar side from the start, and the room stays see-through.
  async function learnRoom() {
    if (!stripMode() || big) return;
    const p = await T.peek("plan", 0).catch(() => null);
    if (p && p.room && !peek.on) { peek = { on: false, dir: p.dir, h: p.stripH, busy: false }; render(true); }
  }
  // How tall the hover card's content is, measured off-screen at the strip's width.
  function peekNeed() {
    const m = document.createElement("div");
    m.className = "pk";
    m.style.cssText = "position:absolute;visibility:hidden;left:0;top:0;height:auto;width:" + (card.clientWidth || window.innerWidth) + "px";
    m.innerHTML = peekHtml();
    document.body.appendChild(m);
    const h = m.offsetHeight;
    m.remove();
    return h + 4; // + the gap above the strip
  }
  // Opening: draw the card first (the strip pinned to the taskbar side, the card
  // still outside the small window), then grow - so nothing jumps. Closing: draw
  // the strip alone at the same side, then shrink.
  async function applyPeek() {
    if (peekBusy) return;
    peekBusy = true;
    try {
      for (let i = 0; i < 4 && !big && !!st && peek.on !== peekWant; i++) {
        if (peekWant) {
          const need = peekNeed();
          const plan = await T.peek("plan", need);
          if (!plan) break;
          peek = { on: true, dir: plan.dir, h: plan.stripH, need, busy: false };
          render(true);
          await new Promise((r) => requestAnimationFrame(() => r()));
          const r = await T.peek(true, need);
          if (!r) { peek = { on: false, dir: plan.dir, h: plan.stripH, busy: false }; render(true); break; }
        } else {
          peek = { on: false, dir: peek.dir, h: peek.h, busy: false };
          render(true);
          await new Promise((r) => requestAnimationFrame(() => r()));
          await T.peek(false);
        }
        // (With the card's room there is no growing or shrinking: these just tell the app.)
      }
    } finally { peekBusy = false; }
  }
  // The card's content changed while it's open (a timer started, the next tasks
  // changed): its height follows.
  function refitPeek() {
    if (!peek.on || peekBusy || big) return;
    const need = peekNeed();
    if (Math.abs(need - (peek.need || 0)) < 3) return;
    peek.need = need;
    T.peek(true, need);
  }
  async function setBig(on) {
    if (on && big) return; // already open: a second "open" must not redraw it (it closed what was being picked)
    if (on) { peekWant = false; clearTimeout(peekT); }
    if (on && peek.on) { peek = { on: false, dir: peek.dir, h: peek.h, busy: false }; await T.peek(false); }
    if (on && !(st && st.running)) return;
    big = on;
    await T.expand(on);
    if (on) { T.comments(true); if (st.running) T.seen(st.running.taskId); cal = null; if (fold("details", true)) loadDetails(); }
    render(true);
    if (!on) { rpanel = ""; learnRoom(); } // back to the strip with its room
    if (on && fold("talk", false)) setTimeout(() => { const c = $("cmt"); if (c) c.focus(); }, 60);
  }
  function extraPanel() {
    key = "extra";
    card.className = "";
    card.innerHTML = '<div class="face" title="Ranky - click to let it out on your desktop (click again to call it back)">' + face(0.5, 40) + '</div><div class="col"><div class="row"><span class="lab">Switch to the Extra Task</span><span class="btns"><button class="x" id="xc">&#10005;</button></span></div>' +
      '<div class="row"><button class="x" id="xm">Meeting</button><input class="xin" id="xn" maxlength="200" placeholder="or a note + Enter" /><button class="x pri" id="xg">Start</button></div><div class="sub" id="xmsg">Your current timer stops first.</div></div>';
    const go = async (note) => {
      $("xmsg").textContent = "Starting the Extra Task…";
      if (pending()) await postComment();
      const r = await T.action({ type: "extra", note });
      if (r && !r.ok) { $("xmsg").textContent = r.error; $("xmsg").className = "sub err"; return; }
      render(true);
    };
    $("xc").onclick = () => render(true);
    $("xm").onclick = () => go("Meeting");
    $("xg").onclick = () => go($("xn").value.trim());
    $("xn").onkeydown = (e) => { if (e.key === "Enter") go($("xn").value.trim()); if (e.key === "Escape") render(true); };
    setTimeout(() => $("xn").focus(), 30);
  }

  // ---------- data ----------
  T.on("state", (s) => {
    st = s;
    // The timer went to another task: its details, unless something is being edited in the old one's.
    if (big && det && det.of && st && st.running && det.of !== st.running.taskId) {
      keepDraft();
      const t = det.task, d = det.draft || {};
      if (t && (det.editDesc || det.sel || d.add || (d.name != null && d.name.trim() !== t.name) || (d.est != null && d.est.trim() !== (t.estimateMs ? fmt(t.estimateMs) : "")))) det.msg = "These are the details of “" + t.name + "” - save them, or close and open again for the task running now.";
      else loadDetails();
    }
    if (key !== "extra") render();
  });
  T.on("comments", (c) => { comments = c; patch(); if (big) paintComments(); });
  T.on("settings", (s) => { settings = s; render(true); learnRoom(); });
  T.on("ranky", (r) => { if (!r) return; rkColor = /^(#[0-9a-f]{3,8}|rgba?\([\d.,\s%]+\))$/i.test(String(r.color || "")) ? r.color : "#fac724"; rkOut = !!r.out; document.documentElement.classList.toggle("rk-out", rkOut); render(true); });
  if (T.rankyState) T.rankyState().then((r) => { if (r) { rkColor = r.color || rkColor; rkOut = !!r.out; document.documentElement.classList.toggle("rk-out", rkOut); render(true); } });
  T.on("big", (on) => { setBig(!!on); });
  T.on("newtask", () => { openNew(); });
  T.on("rankypanel", async (tab) => {
    rpanel = tab || "";
    if (!tab) { creating = null; cal = null; big = false; await T.expand(false); render(true); return; }
    if (tab === "new") { if (creating) render(true); else await openNew(); rpanel = "new"; render(true); return; }
    if (creating) { creating = null; cal = null; }
    if (st && st.running) { big = false; await setBig(true); rpanel = "task"; render(true); }
    else { big = true; await T.expand(true); render(true); }
  });
  card.addEventListener("click", (e) => { const b = e.target.closest && e.target.closest("[data-rt]"); if (b) { e.preventDefault(); T.rankyTab(b.getAttribute("data-rt")); } });
  setTimeout(() => { if (st && st !== null) loadLists(); }, 8000);
  (async () => {
    settings = (await T.settings()) || settings;
    st = await T.state();
    render(true);
    learnRoom();
    T.comments(true);
  })();
  setInterval(() => { if (key !== "extra") patch(); }, 1000);
})();
