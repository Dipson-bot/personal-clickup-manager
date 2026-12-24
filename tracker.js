// Floating tracker: a small always-on-top window (Chrome's Document
// Picture-in-Picture) showing the running ClickUp task, a bar towards its
// estimate and a face that goes from sad (just started) to happy (on estimate)
// to angry (over). Mini by default; pointing at it shows the full view with
// Stop / Complete. This page is the small pinned tab that hosts the window:
// Chrome only opens it after a click here and closes it with this page.
(() => {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const backTab = Number(new URLSearchParams(location.search).get("back")) || null;
  const supported = "documentPictureInPicture" in window;
  let pip = null;
  // Also loaded by the dashboard and the side panel, which can host the window
  // themselves: Chrome opens one only during a click ON the page that hosts it,
  // so the pinned tab (tracker.html) needed a second click - and starting a task
  // could never open it. There, a click on Start (or ⧉ Float) opens it at once.
  // The window lives as long as that page does.
  const isHost = /\/tracker\.html$/.test(location.pathname);
  let floatingElsewhere = false; // another page already has it open (storage floatOpen)

  // ---------- data ----------
  let data = { st: null, rp: null, settings: {}, last: null, theme: "" };
  async function load() {
    const g = await chrome.storage.local.get(["clickupState", "runningProgress", "settings", "lastStoppedTask", "resumeTask", "theme"]);
    const st = g.clickupState && typeof g.clickupState === "object" ? g.clickupState : null;
    const extraId = st && st.extraTask && st.extraTask.id ? String(st.extraTask.id) : "";
    // The task to go back to after a meeting / Extra Task (switched away from within
    // the last 12 hours); otherwise the last task stopped, unless that was the Extra Task.
    const rt = g.resumeTask && Date.now() - (g.resumeTask.at || 0) < 12 * 3600000 ? g.resumeTask : null;
    const ls = g.lastStoppedTask && String(g.lastStoppedTask.id) !== extraId ? g.lastStoppedTask : null;
    data = { st, rp: g.runningProgress || null, settings: g.settings || {}, last: rt || ls, theme: g.theme || "" };
  }
  const send = (msg) => new Promise((res) => {
    try { chrome.runtime.sendMessage(msg, (r) => { void chrome.runtime.lastError; res(r || null); }); } catch (e) { res(null); }
  });

  // ---------- face ----------
  const INK = "#2C2C2A";
  const lerp = (a, b, t) => a + (b - a) * t;
  const cl = (x) => Math.max(0, Math.min(1, x));
  // p = tracked / estimate (null = no estimate, "sleep" = no timer).
  function faceSVG(p, size) {
    const svg = (inner, fill) => '<svg width="' + size + '" height="' + size + '" viewBox="0 0 40 40" aria-hidden="true">' +
      '<circle cx="20" cy="20" r="17" fill="' + fill + '" stroke="' + INK + '" stroke-opacity=".25" stroke-width="1"/>' + inner + "</svg>";
    if (p === "sleep") {
      return svg('<path d="M10.5 19 Q14 21.5 17.5 19 M22.5 19 Q26 21.5 29.5 19" fill="none" stroke="' + INK + '" stroke-width="2" stroke-linecap="round"/>' +
        '<ellipse cx="20" cy="28.5" rx="2.6" ry="1.8" fill="' + INK + '"/>' +
        '<text x="30" y="11" font-size="8" font-weight="700" fill="#7F77DD" font-family="sans-serif">z</text><text x="34" y="6" font-size="6" font-weight="700" fill="#7F77DD" font-family="sans-serif">z</text>', "hsl(250 25% 72%)");
    }
    if (p == null) {
      return svg('<ellipse cx="14" cy="19" rx="2.2" ry="2.5" fill="' + INK + '"/><ellipse cx="26" cy="19" rx="2.2" ry="2.5" fill="' + INK + '"/>' +
        '<path d="M13 28 L27 28" stroke="' + INK + '" stroke-width="2.2" stroke-linecap="round"/>', "hsl(45 60% 66%)");
    }
    const s = p <= 1 ? -1 + 2 * p : 1 - 2 * cl((p - 1) / 0.4);
    const anger = p > 1.07 ? cl((p - 1.07) / 0.45) : 0;
    const sad = p < 1 ? cl(-s) : 0;
    const hue = p <= 1 ? lerp(210, 130, p) : lerp(130, 0, cl((p - 1) / 0.4));
    const sat = p <= 1 ? lerp(30, 55, p) : lerp(55, 70, anger);
    const fill = "hsl(" + hue.toFixed(0) + " " + sat.toFixed(0) + "% 64%)";
    const w = lerp(7.5, 5.5, anger);
    const my = 29 + sad;
    const mouth = "M" + (20 - w).toFixed(2) + " " + my + " Q20 " + (my + 7 * s).toFixed(2) + " " + (20 + w).toFixed(2) + " " + my;
    const happy = p >= 0.93 && p <= 1.07;
    const bs = sad * 3.5, ba = anger * 4.5;
    const outerY = 13.5 + bs * 0.6 - ba * 0.7, innerY = 13.5 - bs + ba;
    const brows = (sad > 0.12 || anger > 0.05)
      ? '<path d="M9.5 ' + outerY.toFixed(2) + " L16.5 " + innerY.toFixed(2) + " M30.5 " + outerY.toFixed(2) + " L23.5 " + innerY.toFixed(2) + '" stroke="' + INK + '" stroke-width="2" stroke-linecap="round"/>' : "";
    const ey = 19 + sad * 0.8;
    const eyes = happy
      ? '<path d="M11 19.5 Q14 15.5 17 19.5 M23 19.5 Q26 15.5 29 19.5" fill="none" stroke="' + INK + '" stroke-width="2" stroke-linecap="round"/>'
      : '<ellipse cx="14" cy="' + ey + '" rx="2.2" ry="' + (2.5 - anger * 1.1).toFixed(2) + '" fill="' + INK + '"/><ellipse cx="26" cy="' + ey + '" rx="2.2" ry="' + (2.5 - anger * 1.1).toFixed(2) + '" fill="' + INK + '"/>' +
        (sad > 0.3 ? '<circle cx="14.8" cy="' + (ey - 0.9) + '" r=".7" fill="#fff"/><circle cx="26.8" cy="' + (ey - 0.9) + '" r=".7" fill="#fff"/>' : "");
    const cheeks = happy ? '<circle cx="10" cy="25" r="2.4" fill="#F09595" opacity=".85"/><circle cx="30" cy="25" r="2.4" fill="#F09595" opacity=".85"/>' : "";
    const tearOp = cl((sad - 0.45) / 0.35);
    const tear = tearOp > 0 ? '<path d="M27.2 21.5 q2.4 3.6 0 5.2 q-2.4 -1.6 0 -5.2z" fill="#378ADD" stroke="#185FA5" stroke-width=".5" opacity="' + tearOp.toFixed(2) + '"/>' : "";
    const steam = anger > 0.75 ? '<path d="M5 7 q2 -2 0 -4 M35 7 q-2 -2 0 -4" stroke="#E24B4A" stroke-width="1.6" fill="none" stroke-linecap="round"/>' : "";
    return svg(cheeks + eyes + brows + '<path d="' + mouth + '" fill="none" stroke="' + INK + '" stroke-width="2.2" stroke-linecap="round"/>' + tear + steam, fill);
  }
  function moodLabel(p) {
    if (p == null) return "No estimate set";
    if (p < 0.25) return "Just started";
    if (p < 0.5) return "Warming up";
    if (p < 0.8) return "Halfway there";
    if (p < 0.93) return "Almost there";
    if (p <= 1.07) return "Right on estimate";
    if (p < 1.25) return "A little over";
    if (p < 1.45) return "Over estimate";
    return "Way over!";
  }
  const fmt = (ms) => {
    const m = Math.round(Math.max(0, ms) / 60000); // same rounding as the dashboard
    const h = Math.floor(m / 60);
    return h ? h + "h" + (m % 60 ? " " + (m % 60) + "m" : "") : m + "m";
  };
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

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

  // ---------- the floating window ----------
  const PIP_CSS = `
    :root { --bg: #faf7f2; --text: #2e2a26; --muted: #7b7064; --border: #e0d7ca; --track: #ece5da; --blue: #378ADD; --green: #16a34a; --red: #dc2626; --amber: #b45309; color-scheme: light; }
    html[data-theme="dark"] { --bg: #181b21; --text: #e8eaed; --muted: #9aa3b2; --border: #2b3038; --track: #2b3038; --blue: #60a5fa; --green: #22c55e; --red: #f87171; --amber: #fbbf24; color-scheme: dark; }
    html, body { margin: 0; height: 100%; background: var(--bg); color: var(--text); font: 12.5px/1.35 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; overflow: hidden; user-select: none; }
    #root { height: 100%; box-sizing: border-box; padding: 8px 10px; display: flex; align-items: center; gap: 10px; }
    .face { flex: none; display: grid; }
    .col { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 4px; }
    .nm { display: block; flex: 1; min-width: 0; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: var(--text); text-decoration: none; }
    .nm:hover { text-decoration: underline; }
    .row { display: flex; align-items: center; gap: 8px; min-width: 0; }
    .trk { flex: 1; height: 7px; border-radius: 999px; background: var(--track); overflow: hidden; }
    .trk b { display: flex; height: 100%; border-radius: 999px; overflow: hidden; transition: width .6s, background .6s; }
    .trk b .tdy { display: block; flex: none; height: 100%; border-radius: 999px; background: rgba(255,255,255,.55); }
    .trk b .oth { display: block; flex: none; height: 100%; background: repeating-linear-gradient(135deg, rgba(0,0,0,.30) 0 3px, rgba(0,0,0,.10) 3px 6px); }
    .warn { color: var(--red) !important; font-weight: 600; }
    .tm { font-variant-numeric: tabular-nums; color: var(--muted); white-space: nowrap; }
    .lab { font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .sub { color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .btns { display: flex; gap: 6px; margin-left: auto; flex: none; }
    button { font: inherit; font-size: 12px; padding: 3px 9px; border-radius: 7px; border: 1px solid var(--border); background: var(--bg); color: var(--text); cursor: pointer; }
    button:hover { border-color: var(--muted); }
    button:disabled { opacity: .5; cursor: default; }
    button.x { flex: none; font-size: 11px; padding: 1px 7px; }
    button.pri { background: #4f46e5; border-color: #4f46e5; color: #fff; }
    .xin { flex: 1; min-width: 0; font: inherit; font-size: 12px; padding: 3px 7px; border-radius: 7px; border: 1px solid var(--border); background: var(--bg); color: var(--text); }
    .xin:focus { outline: 2px solid #6366f1; outline-offset: -1px; }
    .chip { flex: none; max-width: 42%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 10.5px; font-weight: 600; padding: 1px 7px; border-radius: 999px; background: rgba(99,102,241,.16); color: #6366f1; }
    html[data-theme="dark"] .chip { color: #a5b4fc; }
    #fCmt { font-size: 11.5px; padding: 2px 7px; }
    #fPick, #fClear { padding: 1px 6px; }
    #root.big { display: block; overflow: auto; padding: 10px 12px; user-select: text; }
    #root.big .bhead { display: flex; gap: 10px; align-items: flex-start; padding-bottom: 8px; border-bottom: 1px solid var(--border); }
    #root.big .bsec { margin-top: 10px; }
    #root.big .bh { font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: .05em; color: var(--muted); margin-bottom: 5px; cursor: default; }
    #root.big details > summary.bh { cursor: pointer; }
    #root.big textarea.xin { width: 100%; box-sizing: border-box; resize: vertical; font-size: 12.5px; margin-bottom: 6px; }
    #root.big #eDesc { min-height: 120px; line-height: 1.45; }
    #root.big .dmsg { font-weight: 400; text-transform: none; letter-spacing: 0; margin-left: 4px; }
    #root.big .wrap { white-space: normal; overflow: visible; line-height: 1.5; }
    #root.big .wrap a { color: #6366f1; word-break: break-all; }
    #root.big .cmt { padding: 6px 0; border-top: 1px solid var(--border); color: var(--text); }
    #root.big .cmt:first-child { border-top: 0; }
    #root.big .cmt .when { color: var(--muted); font-size: 11px; }
    #root.big .files { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 6px; }
    #root.big .file { font-size: 11.5px; padding: 2px 4px 2px 8px; border: 1px solid var(--border); border-radius: 999px; display: inline-flex; align-items: center; gap: 4px; }
    #root.big .file .rm { border: 0; background: none; padding: 0 3px; font-size: 11px; color: var(--muted); }
    #root.big #eDrop.over { outline: 2px dashed #6366f1; outline-offset: 3px; border-radius: 8px; }
    #root.big .bfoot { margin-top: 12px; padding-top: 8px; border-top: 1px solid var(--border); }
    button.next { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; text-align: left; }
    #cBadge { position: fixed; top: 3px; left: 3px; z-index: 5; font: 700 10.5px/1.2 -apple-system, "Segoe UI", sans-serif; padding: 2px 6px; border-radius: 999px; background: #ef4444; border: 0; color: #fff; cursor: pointer; box-shadow: 0 1px 3px rgba(0,0,0,.3); }
    #cBadge[hidden] { display: none; }
    /* Slim (Options › Floating tracker › Size): one line at rest - face, bar,
       time - and on hover the task name over Stop / Done. */
    #root.slim:not(.big) { padding: 1px 8px; gap: 6px; }
    #root.slim:not(.big) .col { gap: 1px; }
    #root.slim:not(.big) .face svg { width: 22px; height: 22px; }
    #root.slim:not(.big) .lab:not(.idle), #root.slim:not(.big) .sub:not(#fToday) { display: none; }
    #root.slim:not(.big) .row:has(#fBar), #root.slim:not(.big) .row:has(#fCmt), #root.slim:not(.big) .row:has(.next) { display: none; }
    #root.slim button { padding: 0 7px; font-size: 11px; line-height: 18px; }
    #root.slim .nm { font-size: 12px; }
    /* A window made very small (drag its corner): the content gets tighter, then
       the least important lines step aside, so what is left is never cut off at
       the top or bottom. Resting view keeps the bar longest; the hover view keeps
       its buttons (Stop / Done / Extra) longest. The bigger view scrolls instead. */
    .trk { min-width: 24px; }
    @media (max-height: 104px) {
      #root:not(.big) { padding: 3px 8px; gap: 8px; }
      #root:not(.big) .col { gap: 2px; }
      #root:not(.big) .face svg { width: 34px; height: 34px; }
      #root:not(.big) .row:has(#fCmt) { display: none; }
    }
    @media (max-height: 80px) {
      html, body { font-size: 11.5px; }
      #root:not(.big) { padding: 1px 8px; }
      #root:not(.big) .col { gap: 1px; }
      #root:not(.big) .face svg { width: 28px; height: 28px; }
      #root:not(.big) .row:has(#fBar), #root:not(.big) .row:has(.next) { display: none; }
      button { padding: 1px 7px; font-size: 11px; }
    }
    @media (max-height: 60px) {
      #root:not(.big) .lab { display: none; }
      #root:not(.big) .face svg { width: 22px; height: 22px; }
    }
    @media (max-height: 42px) {
      #root:not(.big) .sub:not(#fToday) { display: none; }
      #root:not(.big) .face { display: none; }
    }
    @media (max-width: 210px) {
      #root:not(.big) .face { display: none; }
      #root:not(.big) { padding-left: 6px; padding-right: 6px; }
    }
    .newtag { font-size: 9.5px; font-weight: 700; padding: 0 5px; border-radius: 999px; background: #ef4444; color: #fff; margin-left: 4px; }
    .close { margin-left: auto; background: none; border: 0; color: var(--muted); font-size: 14px; padding: 0 2px; }
  ` + STRIP_CSS;
  let full = false;
  let busy = false;
  // "Switch to Extra Task" panel (meeting / quick note). While it's open the
  // regular repaint is paused, so a note being typed is never wiped.
  let xPanel = false;
  function openExtraPanel() {
    xPanel = true;
    const root = pip.document.getElementById("root");
    root.dataset.key = "";
    root.innerHTML = '<div class="face">' + faceSVG(0.5, 40) + '</div><div class="col">' +
      '<div class="row"><span class="lab">Switch to the Extra Task</span><button class="close" data-act="xcancel" title="Cancel">&#10005;</button></div>' +
      '<div class="row"><button class="x" data-act="xmeet" title="Start the Extra Task with the note &quot;Meeting&quot;">Meeting</button>' +
      '<input class="xin" id="xnote" maxlength="200" placeholder="or a note + Enter" /><button class="x pri" data-act="xgo">Start</button></div>' +
      '<div class="sub" id="xmsg">Your current timer stops first.</div></div>';
    const inp = pip.document.getElementById("xnote");
    inp.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); startExtra(inp.value.trim()); }
      if (e.key === "Escape") { xPanel = false; paint(); }
    });
    setTimeout(() => { try { inp.focus(); } catch (e) {} }, 30);
  }
  async function startExtra(note) {
    if (busy) return;
    busy = true;
    const msg = pip.document.getElementById("xmsg");
    if (msg) { msg.style.color = ""; msg.textContent = "Starting the Extra Task…"; }
    pip.document.querySelectorAll("#root button").forEach((b) => { b.disabled = true; });
    const r = await send({ type: "CLICKUP_START_TIMER", description: note || undefined });
    busy = false;
    if (!r || r.ok === false) {
      pip.document.querySelectorAll("#root button").forEach((b) => { b.disabled = false; });
      if (msg) {
        msg.style.color = "var(--red)";
        msg.textContent = "Couldn't start: " + ((r && (r.error || r.reason)) || "no reply") + ".";
      }
      return;
    }
    xPanel = false;
    await load();
    paint();
  }
  let lastProgressAsk = 0;
  function build() {
    const d = pip.document;
    d.title = "Tracker";
    const st = d.createElement("style");
    st.textContent = PIP_CSS;
    d.head.appendChild(st);
    // 💬 badge: new comments from someone else on the running task.
    const badge = d.createElement("button");
    badge.id = "cBadge";
    badge.hidden = true;
    badge.onclick = (e) => { e.stopPropagation(); openBig(); };
    d.body.appendChild(badge);
    const root = d.createElement("div");
    root.id = "root";
    d.body.appendChild(root);
    // The background's one click to put the size right (see fitSmall): it only
    // resizes - no button, no hover view.
    const swallow = (e) => { if (Date.now() < hoverMuteUntil) { e.preventDefault(); e.stopPropagation(); } };
    d.addEventListener("pointerdown", (e) => {
      if (!fitPending) return;
      fitPending = false;
      hoverMuteUntil = Date.now() + 1500;
      e.preventDefault(); e.stopPropagation();
      fitSmall();
      if (full && !expanded) { full = false; paint(); }
    }, true);
    d.addEventListener("mousedown", swallow, true);
    d.addEventListener("mouseup", swallow, true);
    d.addEventListener("click", swallow, true);
    root.addEventListener("mouseenter", () => { if (Date.now() < hoverMuteUntil) return; if (!expanded && data.settings.floatHover !== false) { full = true; paint(); } });
    root.addEventListener("mouseleave", () => { if (!expanded && data.settings.floatHover !== false && !note.busy() && !qc.busy()) { full = false; paint(); } });
    // Moving: only Chrome's own top bar (the empty part, not the extension name
    // chip) drags a floating window - Chrome ignores moveBy from the page (tested).
    root.addEventListener("click", (e) => {
      // Expanded: a click on blank space (not text, buttons or boxes) shrinks it back.
      if (expanded && (e.target === root || e.target.classList.contains("bfoot") || e.target.classList.contains("btns"))) { closeBig(); return; }
      if (!expanded && data.settings.floatHover === false && !e.target.closest("button,a,input,textarea")) { full = !full; paint(); }
    });
    root.addEventListener("click", onAction);
    // Files dropped on the small tracker go with the next comment.
    root.addEventListener("dragenter", () => { if (!expanded && !full) { full = true; paint(); } });
    root.addEventListener("dragover", (e) => { if (!expanded && pip.document.getElementById("fCmt")) e.preventDefault(); });
    root.addEventListener("drop", (e) => {
      if (expanded || !pip.document.getElementById("fCmt")) return;
      e.preventDefault();
      qc.addFiles([...(e.dataTransfer.files || [])]);
    });
  }
  function theme() {
    const t = data.theme === "dark" || data.theme === "light" ? data.theme
      : (window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
    if (pip) pip.document.documentElement.dataset.theme = t;
    if (isHost) document.documentElement.dataset.theme = t; // never touch the dashboard's own theme
  }
  function paint() {
    if (!pip) return;
    const root = pip.document.getElementById("root");
    if (!root || xPanel) return;
    root.classList.toggle("slim", slim());
    const st = data.st || {};
    const run = st.running && st.running.taskId ? st.running : null;
    const now = Date.now();
    const showToday = data.settings.floatToday !== false && Number(st.targetMs) > 0;
    let spent = Number(st.spentMs) || 0;
    if (run && run.startMs && st.at) spent += Math.max(0, now - Math.max(run.startMs, st.at));
    const today = showToday ? "Today " + fmt(spent) + "/" + fmt(st.targetMs) : "";
    if (!run) {
      if (expanded) { closeBig(); return; }
      const canResume = data.last && data.last.id;
      const extra = st.extraTask && st.extraTask.id;
      // Suggest what to do next: today's open tasks, most urgent first.
      const nexts = nextTasks(st, compact() ? 1 : 2);
      // Built only when something changed: redrawing every second replaced the
      // buttons between a press and its release, so clicks got lost.
      const idleHtml = '<div class="face">' + faceSVG("sleep", full || compact() ? 38 : 50) + '</div><div class="col">' +
        '<div class="lab idle" style="color:var(--amber)">No timer running</div>' +
        (full
          ? nexts.map((t) => '<div class="row"><button class="x next" data-act="startid" data-id="' + esc(t.id) + '" title="Start: ' + esc(t.name) + '">&#9654; ' + esc(t.name) + "</button></div>").join("") +
            '<div class="row"><span class="btns" style="margin-left:0">' +
            (extra ? '<button data-act="xopen">Start Extra Task</button>' : "") + (canResume ? '<button data-act="resume" title="' + esc(data.last.name || "") + '">Resume last</button>' : "") + "</span></div>"
          : (nexts.length ? '<div class="sub">Next: ' + esc(nexts[0].name) + "</div>" : "") +
            (today ? '<div class="sub">' + esc(today) + "</div>" : nexts.length ? "" : '<div class="sub">Point here to start a task</div>')) +
        "</div>";
      if (root.dataset.key === "idle" && root._idleHtml === idleHtml) return;
      root.dataset.key = "idle";
      root._idleHtml = idleHtml;
      root.innerHTML = idleHtml;
      return;
    }
    const rp = data.rp && String(data.rp.taskId) === String(run.taskId) ? data.rp : null;
    if (!rp && now - lastProgressAsk > 60000) { lastProgressAsk = now; send({ type: "TRACKER_PROGRESS" }); }
    const live = Math.max(0, now - (run.startMs || now));
    const tracked = (rp ? rp.closedMs : 0) + live;
    const est = rp ? Number(rp.estimateMs) || 0 : 0;
    // Today's share of this task's time, when it was also worked on an earlier
    // day: the bar's figure counts every day, so on a task that runs all week it
    // is nothing like today's work. Kept out of the small bar (no room) - it goes
    // in the hover title and the expanded line.
    const earlierToday = rp ? Math.max(0, Number(rp.closedTodayMs) || 0) : 0;
    const dayStart = new Date(now); dayStart.setHours(0, 0, 0, 0);
    const trackedToday = earlierToday + Math.max(0, now - Math.max(run.startMs || now, dayStart.getTime()));
    // Time someone else tracked on the task (closedMs includes it - the estimate
    // is the task's): its own striped part of the bar and a short line.
    const othMs = rp ? Math.max(0, Number(rp.othersMs) || 0) : 0;
    const othRun = rp && Array.isArray(rp.othersRunning) ? rp.othersRunning : [];
    const multiDay = !!rp && (rp.closedMs || 0) - othMs > earlierToday + 60000;
    // Today against the task's share for a day (its estimate over its working days).
    const share = rp ? todayShare(Number(rp.estimateMs) || 0, Math.max(0, (Number(rp.closedMs) || 0) - earlierToday), rp.dueDateMs, now) : 0;
    const dp = share ? trackedToday / share : null;
    const todayTrk = share && Math.abs(share - (Number(rp.estimateMs) || 0)) > 60000 ? "today " + fmt(trackedToday) + " / " + fmt(share) : multiDay ? fmt(trackedToday) + " today" : "";
    const p = est > 0 ? tracked / est : null;
    const over = p != null && tracked - est >= 60000; // a full minute past the estimate
    const barColor = p == null ? "var(--blue)" : p > 1.07 ? "var(--red)" : p >= 0.8 ? "var(--green)" : "var(--blue)";
    const width = p == null ? 100 : Math.min(100, p * 100);
    const time = p == null ? fmt(tracked) : over ? "+" + fmt(tracked - est) + " over" : fmt(tracked) + " / " + fmt(est);
    const label = moodLabel(p);
    const othNote = othMs > 0 ? fmt(othMs) + " by others" + (est > 0 && tracked < est ? " \u00b7 " + fmt(est - tracked) + " left" : "") : "";
    const parNote = othRun.length ? "\u26A0 " + othRun.map((o) => o.name || "Someone").join(", ") + " tracking it too" : "";
    const othTip = othMs > 0 ? fmt(othMs) + " of this was tracked by others before you (the estimate is for the whole task)" : "";
    const labColor = over && p > 1.07 ? "var(--red)" : p != null && p >= 0.93 ? "var(--green)" : "var(--text)";
    // The recurring Extra Task must never offer Done: completing it makes ClickUp
    // create next week's copy early. Recognised by id AND by name (same rule as the
    // popup), so a renamed/other occurrence is still protected.
    const isExtra = !!((st.extraTask && String(st.extraTask.id) === String(run.taskId)) ||
      /\bextra(?:\(s\)|s)?\s+task(?:\(s\)|s)?\b/i.test(String(run.taskName || "")));
    // Today's share drawn inside the same bar, in a lighter shade of the fill,
    // so the bar says at a glance how much of that total is today's work. Only
    // when there IS time from an earlier day - otherwise today is the whole bar.
    const todayPct = multiDay && tracked > 0 ? Math.min(100, (trackedToday / tracked) * 100) : 0;
    const othPct = othMs > 0 && tracked > 0 ? Math.min(100, (othMs / tracked) * 100) : 0;
    const todaySeg = (othPct > 0 ? '<i class="oth" style="width:' + othPct.toFixed(1) + '%" title="' + esc(othTip) + '"></i>' : "") + (todayPct > 0
      ? '<i class="tdy" style="width:' + Math.min(todayPct, 100 - othPct).toFixed(1) + '%" title="' + esc("Today " + fmt(trackedToday) + " of " + fmt(tracked) + " on this task") + '"></i>'
      : "");
    const bar = '<div class="row"><div class="trk"><b style="width:' + width.toFixed(1) + "%;background:" + barColor + (p == null ? ";opacity:.35" : "") + '">' + todaySeg + '</b></div><span class="tm"' + (over ? ' style="color:var(--red)"' : "") + (todayTrk ? ' title="' + esc(fmt(tracked) + " on this task in total · " + todayTrk) + '"' : "") + ">" + esc(time) + "</span></div>";
    if (expanded) {
      if (bigKey !== run.taskId + ":" + run.startMs) { closeBig(); return; }
      const d = pip.document;
      d.getElementById("eFace").innerHTML = faceSVG(p, 36);
      const eb = d.getElementById("eBar");
      eb.style.width = width.toFixed(1) + "%";
      eb.style.background = barColor;
      eb.style.opacity = p == null ? ".35" : "";
      if (eb._tdy !== todaySeg) { eb._tdy = todaySeg; eb.innerHTML = todaySeg; }
      const et = d.getElementById("eTime");
      et.textContent = (parNote ? parNote + " · " : "") + time + (othNote ? " · " + othNote : "") + (todayTrk ? " · " + todayTrk : "") + (today ? " · " + today : "");
      et.style.color = over || parNote ? "var(--red)" : "";
      return;
    }
    if (full) {
      // Built once per timer, then only the face / bar / numbers are updated, so
      // the note being typed is never wiped by the every-second refresh.
      const key = run.taskId + ":" + (run.startMs || "") + ":" + isExtra + ":" + !!(data.last && data.last.id);
      if (root.dataset.key !== key) {
        root.dataset.key = key;
        if (note.key !== run.taskId + ":" + run.startMs) note.reset(run);
        const client = clientOf(st, run.taskId);
        root.innerHTML = '<div class="face" id="fFace"></div><div class="col">' +
          '<div class="row"><a class="nm" href="https://app.clickup.com/t/' + encodeURIComponent(run.taskId) + '" target="_blank" title="' + esc(run.taskName) + '">' + esc(run.taskName || "(task)") + "</a>" +
          (client && !compact() ? '<span class="chip" title="Client">' + esc(client) + "</span>" : "") +
          '<button class="x" data-act="big" title="Bigger view: comments, attach screenshots and files, description">&#10529;</button>' +
          (!isExtra && st.extraTask && st.extraTask.id ? '<button class="x" data-act="xopen" title="Switch to the Extra Task now (meeting or a quick note)">&#8644; Extra</button>' : "") +
          (isExtra && data.last && data.last.id ? '<button class="x pri" data-act="resume" title="Stop the Extra Task and go back to: ' + esc(data.last.name || "your task") + '">&#8617; Back to task</button>' : "") + "</div>" +
          '<div class="row"><div class="trk"><b id="fBar"></b></div><span class="tm" id="fTime"></span></div>' +
          (compact() ? "" : '<div class="row"><input class="xin" id="fCmt" maxlength="2000" placeholder="Comment + Enter" title="Posts a comment on the task. Paste screenshots with Ctrl+V, drop files on the tracker or use the paperclip. Anything still here is posted when you press Stop or Done." /><button class="x" data-act="qcpick" id="fPick" title="Attach files">&#128206;</button><button class="x" data-act="qcclear" id="fClear" hidden title="Remove the attached files">&#10005;</button><input type="file" id="fFileIn" multiple hidden /><span class="sub" id="fCmsg"></span></div>') +
          '<div class="row"><span class="sub" id="fToday" style="font-size:11.5px"></span><span class="btns"><button data-act="stop" title="Post the comment (if any) and stop the timer">&#9632; Stop</button>' +
          (isExtra ? "" : '<button data-act="complete" title="Post the comment (if any) and mark the task complete (stops the timer)">&#10003; Done</button>') + "</span></div></div>";
        if (!compact()) qc.bind(pip.document, String(run.taskId));
      }
      const d = pip.document;
      d.getElementById("fFace").innerHTML = faceSVG(p, 40);
      const b = d.getElementById("fBar");
      b.style.width = width.toFixed(1) + "%";
      b.style.background = barColor;
      b.style.opacity = p == null ? ".35" : "";
      if (b._tdy !== todaySeg) { b._tdy = todaySeg; b.innerHTML = todaySeg; }
      const tm = d.getElementById("fTime");
      tm.textContent = time;
      tm.title = [todayTrk ? fmt(tracked) + " on this task in total · " + todayTrk : "", othTip].filter(Boolean).join(" · ");
      tm.style.color = over ? "var(--red)" : "";
      const fT = d.getElementById("fToday");
      fT.textContent = parNote || othNote || today || label;
      fT.title = [parNote, othTip, today].filter(Boolean).join(" · ");
      fT.classList.toggle("warn", !!parNote);
    } else if (slim()) {
      // Slim at rest: the face and the chosen strip style (General › Timer and sound › Floating
      // tracker › Strip style) - this task and today, side by side. The task's
      // name, Extra Task, Stop and Done are on hover.
      root.dataset.key = "";
      const tgt = Number(st.targetMs) || 0;
      // Task cell: this task TODAY against its share for a day (a 7h task over a
      // week: 1h24 a day). The overall "+4h39 / 7h" is on hover.
      root.innerHTML = '<div class="' + faceCls(dp, data.settings.stripAnim) + '">' + faceSVG(dp, 22) + "</div>" + stripStyleHtml(data.settings.stripStyle || "B", {
        tp: dp == null ? 100 : Math.min(100, dp * 100), tc: ssColor(dp), dc: tgt ? ssColor(spent / tgt, true) : "", tt: share ? shortDur(trackedToday) + "/" + shortDur(share) : shortDur(trackedToday),
        dp: tgt ? Math.min(100, (spent / tgt) * 100) : 0, dt: tgt ? shortDur(spent) + "/" + shortDur(tgt) : shortDur(spent),
        anim: data.settings.stripAnim !== false,
        over: over ? "+" + shortDur(tracked - est) + " over" : "",
      });
      ssPhase(root);
      root.title = (parNote ? parNote + " - " : "") + (run.taskName || "") + (share ? " - today " + fmt(trackedToday) + " / " + fmt(share) : "") + " - overall " + time + (othNote ? " (" + othNote + ")" : "") + (today ? " · " + today : "");
    } else {
      root.dataset.key = "";
      // Today's total sits under the mood word in the small view too, so it no
      // longer needs a hover: this view used about 40px of the window's 140, so
      // the line costs no room. Same line the idle view shows.
      root.innerHTML = '<div class="face">' + faceSVG(p, compact() ? 40 : 50) + '</div><div class="col">' + bar +
        '<div class="lab" style="color:' + labColor + '">' + esc(label) + "</div>" +
        (parNote || othNote ? '<div class="sub' + (parNote ? " warn" : "") + '" title="' + esc(othTip) + '">' + esc(parNote || othNote) + "</div>" : today ? '<div class="sub" title="' + esc("Tracked today across all your tasks, out of your daily target") + '">' + esc(today) + "</div>" : "") + "</div>";
    }
  }
  // Today's open tasks to suggest when nothing is running: not done, not the
  // Extra Task, single-assignee, most urgent first, then earliest due.
  const PRIO_RANK = { urgent: 0, high: 1, normal: 2, low: 3 };
  const DONE_RE = /^(closed|done|complete|completed|resolved|shipped|approved)$/i;
  function nextTasks(st, n) {
    const extraId = st.extraTask && st.extraTask.id ? String(st.extraTask.id) : "";
    const seen = new Set();
    const out = [];
    const dayStart = new Date().setHours(0, 0, 0, 0), dayEnd = dayStart + 86400000;
    for (const t of st.tasks || []) {
      const due = Number(t && t.dueDateMs) || 0;
      if (due < dayStart || due >= dayEnd) continue; // due TODAY only
      const id = t && String(t.id != null ? t.id : t.taskId || "");
      if (!id || seen.has(id) || t.error) continue;
      seen.add(id);
      if (id === extraId || /\bextra(?:\(s\)|s)?\s+task(?:\(s\)|s)?\b/i.test(String(t.name || ""))) continue;
      if (t.done || DONE_RE.test(String(t.status || "").trim())) continue;
      if (Number(t.assigneeCount) > 1) continue;
      out.push({ id, name: t.name || "(task)", r: PRIO_RANK[String(t.priority || "").toLowerCase()] ?? 4, due: Number(t.dueDateMs) || Infinity });
    }
    return out.sort((a, b) => a.r - b.r || a.due - b.due).slice(0, n);
  }
  // The running task's client, from the task lists already loaded.
  function clientOf(st, id) {
    for (const b of [st, st.todayFilter, st.thisWeek, st.nextWeek]) {
      if (!b) continue;
      for (const k of ["tasks", "deadlineTasks", "trackedTasks"]) {
        const t = Array.isArray(b[k]) && b[k].find((x) => x && String(x.id != null ? x.id : x.taskId) === String(id));
        if (t) return String(t.client || (t.container && t.container.listName) || "").trim();
      }
    }
    return "";
  }
  // Quick comment in the small hover view (most people comment rather than write
  // a time-entry note). Enter posts it; Stop / Done / switching post a comment
  // still in the box first, so nothing typed is lost.
  const qc = {
    value: "", files: [], taskId: "", d: null,
    el(id) { return this.d && this.d.getElementById(id); },
    bind(doc, taskId) {
      if (this.taskId !== taskId) { this.value = ""; this.files = []; }
      this.taskId = taskId; this.d = doc;
      const input = this.el("fCmt");
      if (!input) return;
      input.value = this.value;
      input.oninput = () => { this.value = input.value; this.msg(""); };
      // @names: the people the extension already knows. "@sa" shows the match
      // and Tab fills in the full name (posting resolves it either way).
      const people = () => ((data.st && data.st.members) || []).map((m) => String(m.name || m.username || "").trim()).filter(Boolean);
      const atWord = () => { const v = input.value.slice(0, input.selectionStart || 0); const m = /(^|\s)@([^\s@]{1,30})$/.exec(v); return m ? m[2] : null; };
      const matches = (w) => { const q = w.toLowerCase(); return people().filter((n) => n.toLowerCase().split(/\s+/).some((p) => p.startsWith(q)) || n.toLowerCase().startsWith(q)); };
      input.addEventListener("input", () => {
        const w = atWord();
        if (!w) { const m = this.el("fCmsg"); if (m && m.dataset.at) { m.textContent = ""; delete m.dataset.at; } return; }
        const hit = matches(w);
        const m = this.el("fCmsg");
        if (!m) return;
        m.dataset.at = "1"; m.style.color = "";
        m.textContent = !hit.length ? "@" + w + ": no one" : hit.length === 1 ? "Tab → @" + hit[0] : "Tab → @" + hit[0] + " (+" + (hit.length - 1) + ")";
      });
      input.onkeydown = (e) => {
        if (e.key === "Tab") {
          const w = atWord(); const hit = w ? matches(w) : [];
          if (hit.length) {
            e.preventDefault();
            const at = input.selectionStart || 0, before = input.value.slice(0, at - w.length), after = input.value.slice(at);
            input.value = before + hit[0] + " " + after;
            const c = before.length + hit[0].length + 1;
            input.setSelectionRange(c, c);
            this.value = input.value;
            const m = this.el("fCmsg"); if (m) { m.textContent = ""; delete m.dataset.at; }
          }
          return;
        }
        if (e.key === "Enter") { e.preventDefault(); this.post(); }
      };
      input.addEventListener("paste", (e) => {
        const fl = [...((e.clipboardData && e.clipboardData.files) || [])];
        if (fl.length) { e.preventDefault(); this.addFiles(fl); }
      });
      this.el("fFileIn").onchange = (e) => { this.addFiles([...(e.target.files || [])]); e.target.value = ""; };
      this.paintFiles();
    },
    msg(t, bad) { const m = this.el("fCmsg"); if (m) { m.textContent = t; m.style.color = bad ? "var(--red)" : ""; } },
    busy() { return !!((this.d && this.d.activeElement === this.el("fCmt")) || this.value.trim() || this.files.length); },
    addFiles(list) {
      for (const f of list.slice(0, 10)) {
        if (f.size > 10 * 1024 * 1024) { this.msg(f.name + " is over 10 MB", true); continue; }
        const fr = new FileReader();
        fr.onload = () => {
          const name = f.name && f.name !== "image.png" ? f.name : "screenshot-" + new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-") + ".png";
          this.files.push({ name, type: f.type || "application/octet-stream", b64: String(fr.result || "").split(",")[1] || "" });
          this.paintFiles();
        };
        fr.readAsDataURL(f);
      }
    },
    paintFiles() {
      const pick = this.el("fPick"), clr = this.el("fClear");
      if (!pick) return;
      pick.innerHTML = "&#128206;" + (this.files.length ? this.files.length : "");
      pick.title = this.files.length ? "Attached: " + this.files.map((f) => f.name).join(", ") + " (click to add more)" : "Attach files";
      if (clr) clr.hidden = !this.files.length;
    },
    async post() {
      const text = this.value.trim();
      if ((!text && !this.files.length) || !this.taskId) return true;
      this.msg(this.files.length ? "Uploading…" : "Posting…");
      const r = this.files.length
        ? await send({ type: "CLICKUP_TASK_ATTACH", taskId: this.taskId, text, files: this.files })
        : await send({ type: "CLICKUP_TASK_COMMENT", taskId: this.taskId, text });
      if (r && r.ok) {
        this.value = ""; this.files = [];
        const i = this.el("fCmt"); if (i) i.value = "";
        this.paintFiles();
        const who = (r.mentioned || []).length ? " - mentioned " + r.mentioned.join(", ") : "";
        const miss = (r.unmatched || []).length ? " - not a mention: " + r.unmatched.join(", ") : "";
        const said = "Posted ✓" + who + miss;
        this.msg(said, !!miss);
        setTimeout(() => { const m = this.el("fCmsg"); if (m && m.textContent === said) m.textContent = ""; }, miss ? 6000 : 3500);
        return true;
      }
      this.msg("Not posted", true);
      const m = this.el("fCmsg"); if (m) m.title = (r && r.error) || "";
      return false;
    },
  };
  // Note = the running time entry's Description in ClickUp (same as the popup's
  // "Add a note to this time entry"). Saved on Enter, when the box loses focus,
  // and before Stop / Done / switching tasks.
  const note = {
    key: "", value: "", saved: "", run: null, input: null, label: null, saving: null,
    reset(run) { this.key = run.taskId + ":" + run.startMs; this.value = this.saved = run.description || ""; this.run = run; },
    dirty() { return this.value.trim() !== this.saved.trim(); },
    busy() { return !!(this.input && (pip.document.activeElement === this.input || this.dirty())); },
    bind(input, label, run) {
      this.input = input; this.label = label; this.run = run;
      input.value = this.value;
      input.oninput = () => { this.value = input.value; label.textContent = ""; };
      input.onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); this.commit(); } };
      input.onblur = () => { this.commit(); };
    },
    async commit() {
      if (!this.run || !this.dirty()) return this.saving || true;
      const v = this.value.trim();
      if (this.label) { this.label.style.color = ""; this.label.textContent = "Saving…"; }
      this.saving = send({ type: "CLICKUP_SET_ENTRY_NOTE", entryId: this.run.id || null, taskId: String(this.run.taskId), description: v }).then((r) => {
        this.saving = null;
        if (r && r.ok) {
          this.saved = v;
          if (this.label) { this.label.textContent = "Saved ✓"; setTimeout(() => { if (this.label && this.label.textContent === "Saved ✓") this.label.textContent = ""; }, 1800); }
          return true;
        }
        if (this.label) { this.label.style.color = "var(--red)"; this.label.textContent = "Not saved"; this.label.title = (r && (r.error || r.reason)) || ""; }
        return false;
      });
      return this.saving;
    },
  };
  async function onAction(e) {
    const b = e.target.closest("button[data-act]");
    if (!b || busy) return;
    if (b.dataset.act === "startid") {
      busy = true;
      b.disabled = true;
      b.textContent = "Starting…";
      const r = await send({ type: "CLICKUP_TASK_START", taskId: String(b.dataset.id), force: true });
      busy = false;
      await load();
      paint();
      if (r && r.ok === false && pip) {
        const col = pip.document.querySelector("#root .col");
        if (col) { const m = pip.document.createElement("div"); m.className = "sub"; m.style.color = "var(--red)"; m.textContent = "Couldn't start it"; col.appendChild(m); }
      }
      return;
    }
    if (b.dataset.act === "qcpick") { pip.document.getElementById("fFileIn").click(); return; }
    if (b.dataset.act === "qcclear") { qc.files = []; qc.paintFiles(); return; }
    if (b.dataset.act === "big") { openBig(); return; }
    if (b.dataset.act === "small") { closeBig(); return; }
    if (b.dataset.act === "pickfiles") { pip.document.getElementById("eFileIn").click(); return; }
    if (b.dataset.act === "rmfile") { bigFiles.splice(Number(b.dataset.i), 1); paintFiles(); return; }
    if (b.dataset.act === "comment") { postComment(); return; }
    if (b.dataset.act === "descfile") { pip.document.getElementById("eDescIn").click(); return; }
    if (b.dataset.act === "descsave") { dsc.save(); return; }
    if (b.dataset.act === "xopen") { note.commit(); qc.post(); dsc.save(); if (expanded) closeBig(); openExtraPanel(); return; }
    if (b.dataset.act === "xcancel") { xPanel = false; paint(); return; }
    if (b.dataset.act === "xmeet") { startExtra("Meeting"); return; }
    if (b.dataset.act === "xgo") { const i = pip.document.getElementById("xnote"); startExtra(i ? i.value.trim() : ""); return; }
    busy = true;
    b.disabled = true;
    b.textContent = { stop: "Stopping…", complete: "Completing…", resume: "Starting…", extra: "Starting…" }[b.dataset.act] || "Working…";
    const st = data.st || {};
    const run = st.running;
    const act = b.dataset.act;
    let r = null;
    if (act === "stop" || act === "complete" || act === "resume") { await note.commit(); await qc.post(); await dsc.save(); } // note + a typed comment land first
    if (act === "stop" && run) r = await send({ type: "CLICKUP_TASK_STOP", taskId: String(run.taskId) });
    else if (act === "complete" && run) {
      const extraRun = (st.extraTask && String(st.extraTask.id) === String(run.taskId)) || /\bextra(?:\(s\)|s)?\s+task(?:\(s\)|s)?\b/i.test(String(run.taskName || ""));
      if (extraRun) { busy = false; paint(); return; } // never complete the recurring Extra Task
      r = await send({ type: "CLICKUP_TASK_COMPLETE", taskId: String(run.taskId) });
      if (r && r.reason === "held-comment") {
        // A comment kept for completion: ask here too (OK = post it, then complete).
        const first = String((r.comments && r.comments[0] && r.comments[0].text) || "").replace(/\s+/g, " ").slice(0, 160);
        const w = (pip && pip.window) || window;
        r = w.confirm("You have a comment waiting to be sent on this task:\n\n“" + first + "”\n\nOK = send it and complete the task. Cancel = don't complete yet.")
          ? await send({ type: "CLICKUP_TASK_COMPLETE", taskId: String(run.taskId), held: "send" })
          : null;
      }
      if (r && r.reason === "no-file-link") { ((pip && pip.window) || window).alert(r.error); r = null; }
      if (r && r.reason === "no-evidence") {
        // Nothing to show for the task yet: ask before completing it.
        const name = r.taskName || run.taskName;
        const w = (pip && pip.window) || window;
        r = w.confirm("\u201c" + (name || "This task") + "\u201d has nothing to show for it yet: no Description: \"\u2026\", no File: \"\u2026\" and no comment.\n\nOK = complete it anyway. Cancel = go back and add one.") ? await send({ type: "CLICKUP_TASK_COMPLETE", taskId: String(run.taskId), evidence: "skip" }) : null;
      }
    }
    else if (act === "extra" && st.extraTask) r = await send({ type: "CLICKUP_TASK_START", taskId: String(st.extraTask.id), force: true });
    else if (act === "resume" && data.last) {
      r = await send({ type: "CLICKUP_TASK_START", taskId: String(data.last.id), force: true });
      if (r && r.ok !== false) { try { await chrome.storage.local.set({ resumeTask: null }); } catch (e) {} }
    }
    busy = false;
    await load();
    if (r && r.ok === false && pip) {
      paint();
      const root = pip.document.getElementById("root");
      const msg = pip.document.createElement("div");
      msg.className = "sub";
      msg.style.color = "var(--red)";
      msg.textContent = "Didn't work - try from the popup";
      root.querySelector(".col") && root.querySelector(".col").appendChild(msg);
      return;
    }
    paint();
  }

  // ---------- big view (⤢): note, comment with files, comments, description ----------
  // The window grows (Chrome allows resizeTo after a click; if it refuses, the
  // user can drag a corner) and shows the running task like the task details
  // panel. The every-second refresh only touches the face / bar / time here.
  let expanded = false;
  let bigKey = "";
  // Content sizes (Chrome adds its own title bar on top). resizeTo() takes the
  // OUTER size, so the small window is put back to exactly what it was.
  const SMALL = [340, 140], BIG = [460, 640];
  // Options > Floating tracker > Size: Compact covers less of the screen (no
  // comment box on hover - ⤢ has it), applied when the tracker is (re)opened.
  const COMPACT = [300, 96];
  // Slim: one line (bar + time), made to rest right on top of the taskbar.
  // Counts as compact too (no client chip, no comment box on hover).
  const SLIM = [300, 46];
  const slim = () => (data.settings.floatSize || "slim") === "slim"; // the default size
  const compact = () => data.settings.floatSize === "compact" || slim();
  const sizeNow = () => (slim() ? SLIM : compact() ? COMPACT : SMALL);
  let savedPos = null, savedOuter = null;
  const tryResize = (w, h) => { try { pip.resizeTo(w, h); } catch (e) {} };
  // Opened from a page that isn't in front (the automatic open), Chrome ignores
  // the size asked for and makes the window as big as the browser window. Put it
  // back to the small size straight away (resizeTo takes the OUTER size).
  // Chrome only allows that resize during a click IN the window, so when it's
  // refused the window asks (storage floatNeedsFit) and the background clicks
  // it once through the debugger; that one click only resizes (fitPending).
  let fitPending = false, hoverMuteUntil = 0;
  const wrongSize = () => { const [w, h] = sizeNow(); return pip && (Math.abs(pip.innerWidth - w) > 24 || Math.abs(pip.innerHeight - h) > 24); };
  function fitSmall() {
    if (!pip) return;
    const [w, h] = sizeNow();
    const fw = Math.max(0, pip.outerWidth - pip.innerWidth), fh = Math.max(0, pip.outerHeight - pip.innerHeight);
    if (!wrongSize()) { fitPending = false; chrome.storage.local.set({ floatNeedsFit: 0 }).catch(() => {}); return; }
    tryResize(w + fw, h + fh);
    setTimeout(() => {
      if (!wrongSize()) { fitPending = false; chrome.storage.local.set({ floatNeedsFit: 0 }).catch(() => {}); return; }
      fitPending = true;
      chrome.storage.local.set({ floatNeedsFit: Date.now() }).catch(() => {});
    }, 200);
  }
  const bigFiles = []; // { name, type, b64, size }
  function linkify(text) {
    return esc(text).replace(/https?:\/\/[^\s<"']+/g, (u) => '<a href="' + u + '" target="_blank" rel="noopener">' + u + "</a>").replace(/\n/g, "<br>");
  }
  function openBig() {
    const st = data.st || {};
    const run = st.running;
    if (!run) return;
    expanded = true;
    bigKey = run.taskId + ":" + run.startMs;
    // Remember where the small tracker was: Chrome may shift the window to keep
    // the bigger one on screen, and we ask it to go back there on ⤡.
    savedPos = { x: pip.screenX, y: pip.screenY };
    savedOuter = { w: pip.outerWidth, h: pip.outerHeight };
    // Grow only into the free space right of / below the window when it fits:
    // Chrome can't be asked to move a floating window, so if the bigger window
    // would run off screen Chrome shifts it and it can't be put back.
    const scr = pip.screen || screen;
    const frameH = Math.max(0, pip.outerHeight - pip.innerHeight), frameW = Math.max(0, pip.outerWidth - pip.innerWidth);
    const roomW = (scr.availLeft || 0) + scr.availWidth - pip.screenX;
    const roomH = (scr.availTop || 0) + scr.availHeight - pip.screenY;
    const w = BIG[0] + frameW, h = BIG[1] + frameH;
    const fitW = roomW >= 360 ? Math.min(w, roomW) : w;
    const fitH = roomH >= 380 ? Math.min(h, roomH) : h;
    tryResize(fitW, fitH);
    const d = pip.document;
    const root = d.getElementById("root");
    root.dataset.key = "";
    root.classList.add("big");
    const isExtra = !!((st.extraTask && String(st.extraTask.id) === String(run.taskId)) || /\bextra(?:\(s\)|s)?\s+task(?:\(s\)|s)?\b/i.test(String(run.taskName || "")));
    const client = clientOf(st, run.taskId);
    root.innerHTML =
      '<div class="bhead"><span class="face" id="eFace"></span><div class="col">' +
        '<div class="row"><a class="nm" href="https://app.clickup.com/t/' + encodeURIComponent(run.taskId) + '" target="_blank" title="' + esc(run.taskName) + '">' + esc(run.taskName || "(task)") + "</a>" +
        '<button class="x" data-act="small" title="Back to the small tracker">&#10530; Smaller</button></div>' +
        '<div class="row">' + (client ? '<span class="chip">' + esc(client) + "</span>" : "") + '<span class="sub" id="eMeta">Loading task…</span></div>' +
        '<div class="row"><div class="trk"><b id="eBar"></b></div><span class="tm" id="eTime"></span></div></div></div>' +
      '<div class="bsec"><div class="bh">Note on this time entry</div><div class="row"><input class="xin" id="eNote" maxlength="500" placeholder="Shows in your ClickUp Timesheet" /><span class="sub" id="eSaved"></span></div></div>' +
      '<div class="bsec" id="eDrop"><div class="bh">Comment on the task</div>' +
        '<textarea class="xin" id="eComment" rows="3" placeholder="Write a comment. Paste a screenshot with Ctrl+V, or drop files here."></textarea>' +
        '<div id="eFiles" class="files"></div>' +
        '<div class="row"><button class="x" data-act="pickfiles">&#128206; Attach</button><input type="file" id="eFileIn" multiple hidden />' +
        '<span class="sub" id="eCmsg"></span><span class="btns"><button class="x pri" data-act="comment">Comment</button></span></div></div>' +
      '<div class="bsec" id="eDescBox"><div class="bh">Description <span id="eDmsg" class="dmsg"></span></div>' +
        '<textarea class="xin" id="eDesc" rows="8" placeholder="Loading…"></textarea>' +
        '<div class="row"><button class="x" data-act="descfile" title="Upload a file to the task and put its link where the cursor is (e.g. inside File: &quot;&quot;). You can also paste a screenshot or drop a file on the box.">&#128206; Add file</button><input type="file" id="eDescIn" multiple hidden />' +
        '<span class="btns"><button class="x pri" data-act="descsave" id="eDescSave" disabled title="Save the description to ClickUp (Ctrl+S)">Save</button></span></div></div>' +
      '<div class="bsec"><div class="bh">Comments</div><div id="eComments" class="sub wrap">Loading…</div></div>' +
      '<div class="bfoot"><span class="btns" style="margin-left:0"><button data-act="stop">&#9632; Stop</button>' +
        (isExtra ? "" : '<button data-act="complete">&#10003; Done</button>') +
        (!isExtra && st.extraTask && st.extraTask.id ? '<button data-act="xopen">&#8644; Extra</button>' : "") +
        (isExtra && data.last && data.last.id ? '<button class="pri" data-act="resume">&#8617; Back to task</button>' : "") + "</span></div>";
    if (note.key !== run.taskId + ":" + run.startMs) note.reset(run);
    note.bind(d.getElementById("eNote"), d.getElementById("eSaved"), run);
    bigFiles.length = 0;
    const ta = d.getElementById("eComment");
    ta.addEventListener("paste", (e) => {
      const items = [...((e.clipboardData && e.clipboardData.files) || [])];
      if (items.length) { e.preventDefault(); addFiles(items); }
      // Pasted from an AI: keep its formatting (as Markdown; it's posted formatted).
      else if (window.PcmMd) window.PcmMd.pasteInto(e, ta);
    });
    const drop = d.getElementById("eDrop");
    drop.addEventListener("dragover", (e) => { e.preventDefault(); drop.classList.add("over"); });
    drop.addEventListener("dragleave", () => drop.classList.remove("over"));
    drop.addEventListener("drop", (e) => { e.preventDefault(); drop.classList.remove("over"); addFiles([...(e.dataTransfer.files || [])]); });
    d.getElementById("eFileIn").addEventListener("change", (e) => { addFiles([...(e.target.files || [])]); e.target.value = ""; });
    ta.addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); postComment(); } });
    dsc.bind(d, run);
    loadPanel(run.taskId, true);
    cw.seenBefore = cw.seen || 0;
    markSeen();
    paint();
  }
  function closeBig() {
    expanded = false;
    bigKey = "";
    if (savedOuter) tryResize(savedOuter.w, savedOuter.h); else tryResize(sizeNow()[0], sizeNow()[1] + 32);
    // Back where it was. Chrome may ignore this for floating windows; then it
    // stays put and can be dragged back by its top bar.
    if (savedPos) { const p = savedPos; setTimeout(() => { try { pip.moveTo(p.x, p.y); } catch (e) {} }, 60); }
    const root = pip.document.getElementById("root");
    root.classList.remove("big");
    paintBadge();
    root.dataset.key = "";
    full = false;
    paint();
  }
  async function loadPanel(taskId, force) {
    const r = await send({ type: "CLICKUP_TASK_PANEL", taskId: String(taskId), force: !!force });
    if (!expanded || !pip) return;
    const d = pip.document;
    if (!r || !r.ok || !r.data) { d.getElementById("eComments").textContent = "Couldn't load the task: " + ((r && r.error) || "no reply"); return; }
    paintPanel(r.data);
  }
  // ---------- new-comment watch (running task, every 3 minutes while open) ----------
  const cw = { taskId: "", at: 0, seen: 0, seenBefore: 0, latestAt: 0, newCount: 0, busy: false, me: null };
  async function myUserId() {
    if (cw.me != null) return cw.me;
    const r = await send({ type: "GET_STATE" });
    cw.me = String((r && r.clickup && r.clickup.user && r.clickup.user.id) || "");
    return cw.me;
  }
  async function pollComments(force) {
    if (!pip || cw.busy) return;
    const run = data.st && data.st.running;
    if (!run) { cw.taskId = ""; cw.newCount = 0; paintBadge(); return; }
    const id = String(run.taskId);
    if (!force && cw.taskId === id && Date.now() - cw.at < 180000) return;
    cw.busy = true;
    try {
      const me = await myUserId();
      const r = await send({ type: "CLICKUP_TASK_PANEL", taskId: id, force: true });
      if (!r || !r.ok || !r.data) return;
      const cs = r.data.comments || [];
      const g = await chrome.storage.local.get("commentsSeen").catch(() => ({}));
      const seenMap = (g && g.commentsSeen) || {};
      const latest = cs.reduce((m, c) => Math.max(m, Number(c.at) || 0), 0);
      // First look at this task: older comments don't count as new.
      if (seenMap[id] == null) { seenMap[id] = latest || Date.now(); await saveSeen(seenMap); }
      cw.taskId = id; cw.at = Date.now(); cw.latestAt = latest; cw.seen = seenMap[id];
      cw.newCount = cs.filter((c) => Number(c.at) > seenMap[id] && (!me || c.userId !== me)).length;
      paintBadge();
      if (expanded && bigKey.startsWith(id + ":")) paintPanel(r.data);
    } finally { cw.busy = false; }
  }
  async function saveSeen(map) {
    const keys = Object.keys(map).sort((a, b) => map[b] - map[a]).slice(0, 200);
    const out = {};
    for (const k of keys) out[k] = map[k];
    try { await chrome.storage.local.set({ commentsSeen: out }); } catch (e) {}
  }
  async function markSeen() {
    if (!cw.taskId) return;
    const g = await chrome.storage.local.get("commentsSeen").catch(() => ({}));
    const m = (g && g.commentsSeen) || {};
    m[cw.taskId] = Math.max(cw.latestAt || 0, Date.now());
    await saveSeen(m);
    cw.seen = m[cw.taskId];
    cw.newCount = 0;
    paintBadge();
  }
  function paintBadge() {
    const b = pip && pip.document.getElementById("cBadge");
    if (!b) return;
    b.hidden = !cw.newCount || expanded;
    b.textContent = "💬 " + cw.newCount;
    b.title = cw.newCount + " new comment" + (cw.newCount === 1 ? "" : "s") + " from others on this task - click to read";
  }
  // ---------- description: editable (fill in File: "" with links or notes) ----------
  // Saved to ClickUp as markdown. Unsaved text survives shrinking the view and
  // the 3-minute refresh, and is saved before Stop / Done / Back / Extra. If
  // the description was changed in ClickUp meanwhile, nothing is overwritten.
  const dsc = {
    taskId: "", from: null, draft: null, saving: null,
    dirty() { return this.draft != null && this.from != null && this.draft !== this.from; },
    el(id) { return pip && pip.document.getElementById(id); },
    msg(t, bad) { const m = this.el("eDmsg"); if (m) { m.textContent = t; m.style.color = bad ? "var(--red)" : ""; } },
    sync() { const b = this.el("eDescSave"); if (b) b.disabled = !this.dirty(); if (this.dirty()) this.msg("unsaved"); },
    bind(d, run) {
      if (this.taskId !== String(run.taskId)) { this.taskId = String(run.taskId); this.from = null; this.draft = null; }
      const ta = d.getElementById("eDesc");
      if (this.from != null) { ta.value = this.draft != null ? this.draft : this.from; ta.placeholder = "No description yet. Write one here."; }
      ta.addEventListener("input", () => { this.draft = ta.value; this.sync(); });
      ta.addEventListener("keydown", (e) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") { e.preventDefault(); this.save(); } });
      ta.addEventListener("paste", (e) => { const fl = [...((e.clipboardData && e.clipboardData.files) || [])]; if (fl.length) { e.preventDefault(); this.upload(fl); } });
      ta.addEventListener("dragover", (e) => { e.preventDefault(); e.stopPropagation(); });
      ta.addEventListener("drop", (e) => { const fl = [...((e.dataTransfer && e.dataTransfer.files) || [])]; if (fl.length) { e.preventDefault(); e.stopPropagation(); this.upload(fl); } });
      d.getElementById("eDescIn").addEventListener("change", (e) => { this.upload([...(e.target.files || [])]); e.target.value = ""; });
      this.sync();
    },
    // From ClickUp (open, refresh, 3-minute poll): never replaces unsaved typing.
    loaded(text) {
      if (this.dirty()) return;
      this.from = text; this.draft = null;
      const ta = this.el("eDesc");
      if (ta) { ta.value = text; ta.placeholder = "No description yet. Write one here."; }
      this.sync();
    },
    async upload(files) {
      const list = files.slice(0, 10).filter((f) => f.size <= 10 * 1024 * 1024);
      if (!list.length) { this.msg("files over 10 MB: attach them in ClickUp", true); return; }
      this.msg("uploading " + list.length + " file" + (list.length === 1 ? "" : "s") + "…");
      const payload = await Promise.all(list.map((f) => new Promise((ok) => {
        const fr = new FileReader();
        fr.onload = () => ok({ name: f.name && f.name !== "image.png" ? f.name : "screenshot-" + new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-") + ".png", type: f.type || "application/octet-stream", b64: String(fr.result || "").split(",")[1] || "" });
        fr.readAsDataURL(f);
      })));
      const r = await send({ type: "CLICKUP_TASK_ATTACH", taskId: this.taskId, files: payload, noComment: true });
      if (!r || !r.ok) { this.msg("upload failed: " + ((r && r.error) || "no reply"), true); return; }
      const ta = this.el("eDesc");
      const add = (r.files || []).map((f) => f.url || f.name).join("\n");
      const cur = this.draft != null ? this.draft : (this.from || "");
      if (ta) {
        const s = ta.selectionStart != null ? ta.selectionStart : ta.value.length, e = ta.selectionEnd != null ? ta.selectionEnd : s;
        ta.value = ta.value.slice(0, s) + add + ta.value.slice(e);
        ta.selectionStart = ta.selectionEnd = s + add.length;
        this.draft = ta.value;
      } else this.draft = cur + (cur ? "\n" : "") + add;
      this.sync();
      this.msg("link added, Save to keep it");
    },
    async save() {
      if (!this.dirty()) return true;
      if (this.saving) return this.saving;
      const b = this.el("eDescSave");
      if (b) { b.disabled = true; b.textContent = "Saving…"; }
      this.saving = send({ type: "CLICKUP_TASK_DESCRIPTION", taskId: this.taskId, text: this.draft, expected: this.from }).then((r) => {
        this.saving = null;
        const b2 = this.el("eDescSave");
        if (b2) b2.textContent = "Save";
        if (r && r.ok && r.data) { this.from = r.data.description; this.draft = null; const ta = this.el("eDesc"); if (ta) ta.value = this.from; this.sync(); this.msg("saved ✓"); return true; }
        if (r && r.changed) { this.from = r.current || ""; this.sync(); this.msg("changed in ClickUp meanwhile - Save again to replace it", true); return false; }
        this.sync();
        this.msg("not saved: " + ((r && r.error) || "no reply"), true);
        return false;
      });
      return this.saving;
    },
  };
  function paintPanel(p) {
    const d = pip.document;
    const bits = [p.status ? "Status " + p.status : "", p.dueDateMs ? "Due " + new Date(p.dueDateMs).toLocaleDateString([], { month: "short", day: "numeric" }) : "No due date", p.estimateMs ? "Est " + fmt(p.estimateMs) : ""];
    d.getElementById("eMeta").textContent = bits.filter(Boolean).join(" · ");
    const cs = (p.comments || []).slice(0, 5).reverse(); // the latest 5, oldest first - newest last, like ClickUp
    d.getElementById("eComments").innerHTML = cs.length
      ? cs.map((c) => '<div class="cmt"><b>' + esc(c.who) + '</b>' + (cw.seenBefore && Number(c.at) > cw.seenBefore && c.userId !== cw.me ? '<span class="newtag">NEW</span>' : "") + ' <span class="when">' + (c.at ? esc(new Date(c.at).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })) : "") + "</span><div>" + (window.PcmMd ? window.PcmMd.render(c.text) : linkify(c.text)) + "</div></div>").join("")
      : "No comments yet.";
    // A comment's pictures shown small under it (a screenshot link); click to open.
    d.querySelectorAll("#eComments .cmt").forEach((cm) => {
      const seen = new Set();
      cm.querySelectorAll("a[href]").forEach((a) => {
        if (!/^https?:/i.test(a.href) || seen.has(a.href) || !/\.(png|jpe?g|gif|webp|bmp)(\?|#|$)/i.test(a.href + " " + a.textContent.trim())) return;
        seen.add(a.href);
        const l = d.createElement("a"); l.href = a.href; l.target = "_blank"; l.rel = "noopener"; l.title = a.textContent.trim();
        const im = d.createElement("img"); im.src = a.href; im.alt = a.textContent.trim(); im.loading = "lazy";
        im.style.cssText = "display:block;max-width:150px;max-height:100px;margin-top:4px;border:1px solid rgba(128,128,128,.35);border-radius:5px;object-fit:contain";
        im.onerror = () => l.remove();
        // ClickUp serves it as a download: read it and open the picture itself instead.
        l.onclick = (e) => { if (e.ctrlKey || e.metaKey) return; e.preventDefault(); fetch(a.href, { credentials: "include" }).then((r) => r.blob()).then((b) => window.open(URL.createObjectURL(b), "_blank")).catch(() => window.open(a.href, "_blank")); };
        l.appendChild(im); cm.appendChild(l);
      });
    });
    dsc.loaded(String(p.description || "").trim());
  }
  function addFiles(list) {
    for (const f of list.slice(0, 10)) {
      if (f.size > 10 * 1024 * 1024) { setCmsg("“" + f.name + "” is over 10 MB - attach it in ClickUp instead.", true); continue; }
      const fr = new FileReader();
      fr.onload = () => {
        const b64 = String(fr.result || "").split(",")[1] || "";
        const name = f.name && f.name !== "image.png" ? f.name : "screenshot-" + new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-") + ".png";
        bigFiles.push({ name, type: f.type || "application/octet-stream", b64, size: f.size });
        paintFiles();
      };
      fr.readAsDataURL(f);
    }
  }
  function paintFiles() {
    const box = pip.document.getElementById("eFiles");
    box.innerHTML = bigFiles.map((f, i) => '<span class="file">' + esc(f.name) + ' <button class="rm" data-act="rmfile" data-i="' + i + '" title="Remove">&#10005;</button></span>').join("");
  }
  function setCmsg(t, bad) { const m = pip.document.getElementById("eCmsg"); if (m) { m.textContent = t; m.style.color = bad ? "var(--red)" : ""; } }
  async function postComment() {
    const d = pip.document;
    const ta = d.getElementById("eComment");
    const text = ta.value.trim();
    if (!text && !bigFiles.length) { setCmsg("Write a comment or attach a file first.", true); return; }
    const run = (data.st || {}).running;
    if (!run) return;
    setCmsg(bigFiles.length ? "Uploading " + bigFiles.length + " file" + (bigFiles.length === 1 ? "" : "s") + "…" : "Posting…");
    d.querySelectorAll('[data-act="comment"]').forEach((b) => { b.disabled = true; });
    const r = bigFiles.length
      ? await send({ type: "CLICKUP_TASK_ATTACH", taskId: String(run.taskId), text, files: bigFiles.map(({ name, type, b64 }) => ({ name, type, b64 })) })
      : await send({ type: "CLICKUP_TASK_COMMENT", taskId: String(run.taskId), text });
    d.querySelectorAll('[data-act="comment"]').forEach((b) => { b.disabled = false; });
    if (!r || !r.ok) { setCmsg("Not posted: " + ((r && r.error) || "no reply"), true); return; }
    ta.value = "";
    bigFiles.length = 0;
    paintFiles();
    setCmsg("Posted ✓");
    if (r.data) paintPanel(r.data); else loadPanel(run.taskId, true);
  }

  // ---------- host page ----------
  function hostState(kind) {
    if (!isHost) return; // the dashboard / side panel have no host screen
    const title = $("title"), lead = $("lead"), action = $("action"), note = $("note");
    $("face").innerHTML = faceSVG(kind === "floating" ? 1 : kind === "closed" ? "sleep" : 0.05, 64);
    if (kind === "unsupported") {
      title.textContent = "This browser can't float the tracker";
      lead.textContent = "Floating windows need Chrome or Edge (version 116 or newer). Everything else in the extension still works.";
      action.innerHTML = "";
      note.textContent = "";
      document.body.style.cursor = "default";
    } else if (kind === "floating") {
      title.textContent = "Your tracker is floating ✓";
      lead.textContent = "To move it, drag the empty part of its top bar, to the right of the extension's name (Chrome doesn't let the name label or the tracker itself be dragged). Resize it from a corner. Point at it for the task name and the Stop / Done buttons.";
      action.innerHTML = '<button class="link" id="closeBtn">Close the tracker</button>';
      note.textContent = "Keep this pinned tab open: closing it closes the tracker.";
      document.body.style.cursor = "default";
      $("closeBtn").onclick = (e) => { e.stopPropagation(); if (pip) pip.close(); };
    } else {
      title.textContent = kind === "closed" ? "The tracker is closed" : "Click anywhere to float your tracker";
      lead.textContent = "Your timer will stay on top of every app, so you always see what you're tracking and how close it is to the estimate.";
      action.innerHTML = '<span class="big">' + (kind === "closed" ? "Float it again" : "Float the tracker") + "</span>";
      note.textContent = "Chrome needs one click here to show a window over other apps. Keep this pinned tab open: closing it closes the tracker.";
      document.body.style.cursor = "pointer";
    }
  }
  async function openPip() {
    if (pip || !supported) return;
    try {
      // Coming back from behind the taskbar (see watchPlacement): open at
      // Chrome's own spot - the corner of the usable screen - not where it was.
      let home = false;
      try { const g = await chrome.storage.local.get("floatPlaceHome"); home = Date.now() - (Number(g.floatPlaceHome) || 0) < 30000; if (home) chrome.storage.local.set({ floatPlaceHome: 0 }).catch(() => {}); } catch (e) {}
      const size = { width: sizeNow()[0], height: sizeNow()[1] };
      pip = await window.documentPictureInPicture.requestWindow(home ? { ...size, preferInitialWindowPlacement: true } : size);
      try { if (window.PcmMention) window.PcmMention.attach(pip.document); } catch (e) {} // @name suggestions in its comment boxes
    } catch (e) {
      if (isHost) $("lead").textContent = "Chrome didn't open it (" + (e && e.message ? e.message : e) + "). Click again.";
      return false;
    }
    build();
    theme();
    paint();
    fitSmall();
    chrome.storage.local.set({ floatOpen: true }).catch(() => {});
    hostState("floating");
    pollComments(true); // new comments on the running task
    pip.addEventListener("pagehide", () => {
      pip = null;
      chrome.storage.local.set({ floatOpen: false }).catch(() => {});
      hostState("closed");
    });
    // Back to where the user was; this pinned tab only has to stay open.
    if (isHost && backTab) chrome.tabs.update(backTab, { active: true }).catch(() => {});
    return true;
  }
  // The toolbar popup closes as soon as you click elsewhere, and its floating
  // window would close with it - so it never hosts one (the side panel does).
  const canHostHere = () => supported && (isHost || !/\/popup\.html$/.test(location.pathname) || document.documentElement.classList.contains("in-panel"));
  if (isHost) document.addEventListener("click", () => { if (!pip) openPip(); });
  else {
    // A timer started with a click here: open the window in that same click
    // (setting "Open it by itself when I start a task", on unless turned off).
    document.addEventListener("click", (e) => {
      const b = e.target && e.target.closest ? e.target.closest(".cu-iconbtn.start, #cuTimerBtn") : null;
      if (!b || b.disabled || pip || floatingElsewhere || !canHostHere()) return;
      if (b.id === "cuTimerBtn" && !/start/i.test(b.textContent || "")) return; // that button also stops
      const s = data.settings || {};
      if (s.floatAutoOpen === false || s.floatTracker === false) return;
      if (s.timerPlace === "taskbar" || s.timerPlace === "off") return; // shown by the taskbar app instead
      openPip();
    }, true);
  }
  window.addEventListener("pagehide", () => { if (isHost || pip) chrome.storage.local.set({ floatOpen: false }).catch(() => {}); });
  try {
    chrome.storage.local.get("floatOpen").then((g) => { floatingElsewhere = !!(g && g.floatOpen) && !pip; }).catch(() => {});
    chrome.storage.onChanged.addListener((ch, area) => { if (area === "local" && ch.floatOpen) floatingElsewhere = !!ch.floatOpen.newValue && !pip; });
  } catch (e) {}
  // ⧉ Float on this page opens it here, in the same click (pcm-help.js).
  window.PcmFloat = { canHost: canHostHere, isOpen: () => !!pip, open: () => (pip ? Promise.resolve(true) : openPip()) };

  // ---------- live updates ----------
  load().then(() => { theme(); hostState(supported ? "intro" : "unsupported"); });
  chrome.storage.onChanged.addListener((ch, area) => {
    if (area !== "local") return;
    if (ch.clickupState || ch.runningProgress || ch.settings || ch.lastStoppedTask || ch.resumeTask || ch.theme) load().then(() => { theme(); paint(); });
  });
  setInterval(paint, 1000);
  // ---------- keep it in view (taskbar / dock / screen edge) ----------
  // A page can't move its own floating window (Chrome ignores moveTo), but it
  // can see where it is and the screen's usable area (screen.avail*, which
  // leaves out the Windows taskbar wherever it sits, the Mac dock and menu bar,
  // and nothing for an auto-hidden taskbar). Dragged so part of it is hidden,
  // once it has stopped moving, it reopens at Chrome's own spot - the corner of
  // the usable area - through the background (the same click as the automatic
  // open). Once per position, so a screen where even that spot is hidden can't
  // make it loop.
  let lastPos = "", still = 0, rehomedFor = "";
  function hiddenPx() {
    if (!pip || !pip.screen) return 0;
    const s = pip.screen;
    const L = Number(s.availLeft) || 0, T = Number(s.availTop) || 0, R = L + (Number(s.availWidth) || 0), B = T + (Number(s.availHeight) || 0);
    if (!(R > L && B > T)) return 0;
    const x = pip.screenX, y = pip.screenY, w = pip.outerWidth, h = pip.outerHeight;
    return Math.max(0, L - x) + Math.max(0, T - y) + Math.max(0, x + w - R) + Math.max(0, y + h - B);
  }
  function rehome() {
    if (!pip) return false;
    chrome.storage.local.set({ floatPlaceHome: Date.now() }).catch(() => {});
    try { pip.close(); } catch (e) {}
    send({ type: "FLOAT_REOPEN" });
    return true;
  }
  function watchPlacement() {
    if (!pip || expanded || xPanel) { still = 0; return; }
    const pos = pip.screenX + "," + pip.screenY + "," + pip.outerWidth + "," + pip.outerHeight;
    if (pos !== lastPos) { lastPos = pos; still = 0; return; }
    if (++still !== 2) return; // stopped moving for ~2 s: judge it once
    if (hiddenPx() <= 30 || rehomedFor === pos) return;
    const s = data.settings || {};
    if (s.floatAutoAnywhere === false || s.floatTracker === false) return;
    rehomedFor = pos;
    rehome();
  }
  setInterval(watchPlacement, 1000);
  if (window.PcmFloat) { window.PcmFloat.rehome = rehome; window.PcmFloat.hiddenPx = hiddenPx; }
  // The shortcut's "hide it" (background toggleFloat).
  try { chrome.runtime.onMessage.addListener((msg) => { if (msg && msg.type === "FLOAT_CLOSE" && pip) { try { pip.close(); } catch (e) {} } }); } catch (e) {}
  setInterval(() => { pollComments(false); }, 30000); // each task is checked at most every 3 minutes
  // A timer started or stopped in ClickUp itself shows up within a minute.
  setInterval(() => { if (pip) send({ type: "CLICKUP_SYNC_RUNNING" }); }, 60000);
})();
