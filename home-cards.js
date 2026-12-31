// The cards of the home page (home.html), also shown in Ranky's chat ("My cards"): my tasks today,
// the timer, my week, my team, late tasks and meetings. One file, so both always show the same numbers.
// They come from what the extension already keeps (storage clickupState, insOpenCache, meetMine, gcalEvents);
// the team card is worked out by the background from the numbers the Teams tab keeps (HOME_TEAM).
// storage homePrefs { order: [card], off: [card], hideSt: [status], team: id }.
(() => {
  "use strict";
  const CARDS = [["tasks", "My tasks today"], ["timer", "Timer"], ["week", "My week"], ["team", "My team"], ["late", "Late tasks"], ["meet", "Meetings"]];
  const DAY = 864e5, PRIO = { urgent: 0, high: 1, normal: 2, low: 3 };
  const arr = (x) => (Array.isArray(x) ? x : []);
  const isDone = (t) => !!(t && (t.done || /^(complete|completed|closed|done)$/i.test(String(t.status || ""))));
  const statusOf = (t) => (isDone(t) ? "complete" : String((t && t.status) || "to do").trim().toLowerCase());
  const day0 = (ts) => new Date(ts).setHours(0, 0, 0, 0);
  // Late = still open after the Friday of its due week (a weekend due day is its own end), as in Teams.
  const weekEnd = (ts) => { const d = new Date(day0(ts)), g = d.getDay(); d.setDate(d.getDate() + (g >= 1 && g <= 5 ? 5 - g : 0) + 1); return d.getTime(); };

  // ---- what the cards show (pure: dev-tools/t_home_cards.js) ----
  const orderOf = (p) => { const all = CARDS.map((c) => c[0]), o = arr(p && p.order).filter((k, i, a) => all.includes(k) && a.indexOf(k) === i); return o.concat(all.filter((k) => !o.includes(k))); };
  const shownOf = (p) => orderOf(p).filter((k) => !arr(p && p.off).includes(k));
  // Puts a card one place earlier / later among the shown ones, or before another card (dragged).
  function moveCard(p, k, to) {
    const o = orderOf(p), on = shownOf(p), i = on.indexOf(k);
    const at = typeof to === "number" ? on[i + to] : to;
    if (i < 0 || !at || at === k) return o;
    const rest = o.filter((x) => x !== k), after = on.indexOf(at) > i;
    rest.splice(rest.indexOf(at) + (after ? 1 : 0), 0, k);
    return rest;
  }
  function view(g, now, pausedFor) {
    const st = g.clickupState || {}, p = g.homePrefs || {}, hide = arr(p.hideSt), seen = new Set();
    const src = st.todayFilter && Array.isArray(st.todayFilter.tasks) ? st.todayFilter.tasks : arr(st.tasks);
    const today = src.filter((t) => t && t.id != null && !seen.has(String(t.id)) && seen.add(String(t.id)));
    const late = arr(g.insOpenCache && g.insOpenCache.tasks).filter((t) => t && !isDone(t) && Number(t.dueDateMs) > 0 && weekEnd(Number(t.dueDateMs)) <= now && !(pausedFor && pausedFor(t))).sort((a, b) => a.dueDateMs - b.dueDateMs);
    const statuses = [...new Set(today.concat(late).map(statusOf).concat(hide))].sort((a, b) => (a === "complete") - (b === "complete") || a.localeCompare(b));
    const show = (t) => !hide.includes(statusOf(t)), paused = (t) => !!(pausedFor && !isDone(t) && pausedFor(t));
    const w = st.weekly, run = st.running && st.running.taskId ? st.running : null;
    // the running timer's minutes since the last read, as the dashboard's week card adds them
    const live = run && run.startMs ? Math.max(0, now - Math.max(Number(run.startMs), Number(st.at) || 0, day0(now))) : 0;
    const meets = arr(g.meetMine && g.meetMine.items).concat(g.gcalAuth ? arr(g.gcalEvents && g.gcalEvents.items).filter((x) => x && !x.allDay) : [])
      .filter((x) => x && Number(x.end || x.start) > now).sort((a, b) => a.start - b.start).slice(0, 5);
    return {
      connected: !!g.clickupState, paused, tag: (t) => (paused(t) ? "Client paused" : cap(statusOf(t))), statuses, hide, run, meets, todayAll: today.length, doneToday: today.filter(isDone).length,
      today: today.filter(show).sort((a, b) => isDone(a) - isDone(b) || (PRIO[a.priority] ?? 2) - (PRIO[b.priority] ?? 2) || (Number(a.dueDateMs) || 9e15) - (Number(b.dueDateMs) || 9e15)),
      late: late.filter(show), lateAll: late.length, lateRead: !!g.insOpenCache,
      week: w && w.friday && w.today ? { planned: Number(w.friday.estimateMs) || 0, tracked: (Number(w.today.spentMs) || 0) + live,
        days: arr(w.perDay).filter((d) => d && d.ts).map((d) => ({ ts: d.ts, est: Number(d.estimateMs) || 0, spent: (Number(d.spentMs) || 0) + (day0(d.ts) === day0(now) ? live : 0), now: day0(d.ts) === day0(now) })) } : null,
    };
  }
  // ---- words and numbers both drawings use ----
  const fmt = (ms) => { const m = Math.round(Math.max(0, Number(ms) || 0) / 60000), h = Math.floor(m / 60); return h ? h + "h" + (m % 60 ? " " + (m % 60) + "m" : "") : m + "m"; };
  const hrs = (ms) => { const h = (Number(ms) || 0) / 36e5; return (h >= 10 ? Math.round(h) : Math.round(h * 10) / 10) + "h"; };
  const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);
  const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
  const timeOf = (t) => { const e = Number(t.estimateMs != null ? t.estimateMs : t.dayEstimateMs) || 0, s = Number(t.spentMs) || 0; return s || e ? fmt(s) + (e ? " / " + fmt(e) : "") : "no estimate"; };
  const clientOf = (t) => t.client || (t.container && t.container.listName) || "";
  const urlOf = (t) => (/^https:\/\//.test(t.url || "") ? t.url : "https://app.clickup.com/t/" + encodeURIComponent(t.id));
  const dueOf = (t) => "Due " + new Date(t.dueDateMs).toLocaleDateString([], { day: "numeric", month: "short" });
  const whenOf = (m, now) => { const s = new Date(m.start), tm = s.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }), d = Math.round((day0(m.start) - day0(now)) / DAY);
    return (m.start <= now ? "Now, since " + tm : (d === 0 ? "Today" : d === 1 ? "Tomorrow" : s.toLocaleDateString([], { weekday: "long", day: "numeric", month: "short" })) + ", " + tm) + (m.team && !/team/i.test(m.title || "") ? " · " + (/^[A-Z]$/.test(m.team) ? "Team " + m.team : m.team) : ""); };
  const tilesOf = (t) => [[t.done ? pct(t.onTime, t.done) + "%" : "—", "On time"], [t.late, "Late, still open", t.late], [t.files ? t.miss : "—", "File link missing", t.files && t.miss], [t.trackedKnown ? hrs(t.tracked) : "—", t.trackedKnown ? "Tracked of " + hrs(t.target) : "Tracked, not shared yet"], [hrs(t.estDone), "Work done of " + hrs(t.est)]];
  const teamDone = (t) => "done, " + t.done + " of " + t.due + " tasks this week";
  const NONE = {
    tasks: (v) => (!v.connected ? "Connect ClickUp first: ClickUp setup in the extension." : v.todayAll ? "The statuses you chose hide today's " + v.todayAll + " tasks." : "Nothing is due today."),
    week: () => "This week's hours show here after the dashboard has read them once.",
    team: (r) => (!r ? "Reading the team's numbers…" : r.reason === "reading" ? "The team's numbers aren't on this computer yet. They are being read now and show here when they are ready." : r.reason === "no-teams" ? "No teams are set up yet." : "The team's numbers couldn't be read just now."),
    late: (v) => (!v.connected ? "Shows here once ClickUp is connected." : !v.lateRead ? "Reading your open tasks…" : v.lateAll ? "The statuses you chose hide your " + v.lateAll + " late tasks." : "Nothing is late."),
    meet: () => "No meetings coming up.",
  };
  // The same cards for the desktop Ranky's chat (chat.html in ClickUp Tracker draws them): plain words and numbers.
  // No timer card, the chat has the running task on top. again: something is still being read, ask again soon.
  const JOIN = /^https:\/\/(meet\.google\.com|teams\.microsoft\.com|([\w-]+\.)*zoom\.us)\//;
  function desk(g, team, now, pausedFor) {
    const v = view(g, now, pausedFor), run = v.run && String(v.run.taskId), txt = (s, n) => String(s || "").slice(0, n);
    const row = (t, b, bad) => ({ id: String(t.id), n: txt(t.name || "(task)", 160), s: txt(clientOf(t), 60), r: timeOf(t), b, url: urlOf(t), bad: bad ? 1 : 0, done: isDone(t) ? 1 : 0, start: !isDone(t) && !v.paused(t) && String(t.id) !== run ? 1 : 0 });
    const make = {
      tasks: () => ({ note: v.todayAll ? v.doneToday + " of " + v.todayAll + " done" : "", rows: v.today.slice(0, 40).map((t) => row(t, v.tag(t))), none: NONE.tasks(v) }),
      week: () => { const w = v.week; if (!w) return { none: NONE.week() }; const top = Math.max(1, ...w.days.map((d) => Math.max(d.est, d.spent)));
        return { big: fmt(w.tracked), sub: "tracked of " + fmt(w.planned) + " planned", pct: pct(w.tracked, w.planned), days: w.days.map((d) => ({ n: new Date(d.ts).toLocaleDateString([], { weekday: "short" }), h: hrs(d.spent), p: pct(d.spent, top), e: d.est ? pct(d.est, top) : 0, now: d.now ? 1 : 0 })) }; },
      team: () => { const t = team && team.ok && team.team; if (!t) return { none: NONE.team(team) };
        return { note: t.name, big: pct(t.done, t.due) + "%", sub: teamDone(t), pct: pct(t.done, t.due), tiles: tilesOf(t).map(([n, l, bad]) => ({ n: String(n), l, bad: bad ? 1 : 0 })), people: t.people.slice(0, 30).map((p) => ({ n: txt(p.name, 60), r: p.done + " of " + p.due + (p.trackedKnown ? " · " + hrs(p.tracked) : "") })) }; },
      late: () => ({ note: v.lateAll ? String(v.lateAll) : "", rows: v.late.slice(0, 40).map((t) => row(t, dueOf(t), true)), none: NONE.late(v) }),
      meet: () => ({ rows: v.meets.map((m) => ({ n: txt(m.title || "Meeting", 160), s: whenOf(m, now), join: [m.meet, m.link].find((u) => JOIN.test(u || "")) || "" })), none: NONE.meet() }),
    };
    return { ok: true, again: (!v.lateRead && v.connected) || !team || team.reason === "reading", cards: shownOf(g.homePrefs).filter((k) => make[k]).map((k) => ({ k, name: CARDS.find((c) => c[0] === k)[1], ...make[k]() })) };
  }
  globalThis.PcmHomeCalc = { CARDS, view, orderOf, shownOf, moveCard, weekEnd, desk };
  if (typeof document === "undefined" || typeof chrome === "undefined" || !chrome.storage) return; // node test

  // ---- drawing ----
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const bar = (p, c) => '<div class="hc-bar"><i style="width:' + Math.max(0, Math.min(100, p)) + "%" + (c ? ";background:" + esc(c) : "") + '"></i></div>';
  const send = (m) => new Promise((ok) => { try { chrome.runtime.sendMessage(m, (r) => { void chrome.runtime.lastError; ok(r || null); }); } catch (e) { ok(null); } });
  const page = (h) => chrome.runtime.getURL("options.html") + h;
  const link = (h, t) => '<a class="hc-more" href="' + esc(page(h)) + '">' + t + "</a>";
  const none = (t) => '<p class="hc-none">' + t + "</p>";
  const KEYS = ["clickupState", "insOpenCache", "meetMine", "gcalAuth", "gcalEvents", "homePrefs", "runningProgress"];
  let G = {}, team = null, teamBusy = false, stopping = false, stopErr = "", askedRun = 0;
  const hosts = new Set(); // { el, small }

  const css = document.createElement("style");
  css.textContent = `
  .hc { --hc-line: var(--border, #e0d7ca); --hc-mut: var(--muted, #7b7064); --hc-ac: var(--indigo, #4f46e5); display: grid; grid-auto-rows: 4px; grid-auto-flow: dense; column-gap: 16px; align-items: start; }
  .hc > .hc-none { grid-column: 1 / -1; }
  .hc-c { min-width: 0; box-sizing: border-box; display: flex; flex-direction: column; max-height: max(440px, 72vh); background: var(--card, #faf7f2); color: var(--text, #2e2a26); border: 1px solid var(--hc-line); border-radius: 14px; padding: 14px 16px; }
  .hc-c > header { display: flex; align-items: center; gap: 8px; margin: 0 0 10px; }
  .hc-c > header h2 { flex: none; margin: 0; font-size: 14px; font-weight: 600; letter-spacing: 0; text-transform: none; color: inherit; }
  .hc-c > header > span { color: var(--hc-mut); font-size: 12.5px; white-space: nowrap; } .hc-more { margin-left: auto; font-size: 12.5px; color: var(--hc-mut) !important; text-decoration: none; white-space: nowrap; }
  .hc-more:hover { text-decoration: underline; }
  .hc-b { flex: 1; min-height: 0; overflow-y: auto; padding-right: 4px; }
  .hc-none { margin: 0; color: var(--hc-mut); font-size: 13px; line-height: 1.5; }
  .hc .hc-l .hc-row.cu-task { display: grid; grid-template-columns: minmax(0, 1fr) auto; column-gap: 12px; row-gap: 2px; align-items: center; margin: 0; padding: 8px 6px; border: 0; border-top: 1px solid var(--hc-line); border-radius: 0; background: none; font-size: 13.5px; cursor: pointer; }
  .hc .hc-l .hc-row.cu-task:first-child { border-top: 0; } .hc .hc-l .hc-row.cu-task:hover { background: color-mix(in srgb, var(--hc-ac) 7%, transparent); }
  .hc .hc-row .nm { grid-column: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: inherit; font-weight: 400; text-decoration: none; }
  .hc .hc-row.done .nm { color: var(--hc-mut); } .hc .hc-row .hc-t { grid-column: 2; grid-row: 1; justify-self: end; font-size: 12.5px; color: var(--hc-mut); font-variant-numeric: tabular-nums; white-space: nowrap; }
  .hc .hc-row small { grid-column: 1; font-size: 12px; color: var(--hc-mut); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; } .hc .hc-row .hc-s { grid-column: 2; grid-row: 2; justify-self: end; font-size: 11.5px; color: var(--hc-mut); }
  .hc .hc-row .hc-s.done { color: var(--green, #16a34a); } .hc .hc-row .hc-s.bad, .hc .bad { color: var(--red, #dc2626); }
  .hc .hc-row > .pcm-chev { position: absolute; opacity: 0; pointer-events: none; } .hc .hc-row > .pcm-chev:focus-visible { opacity: 1; position: static; }
  .hc .hc-row > :not(.nm, .hc-t, .hc-s, small, .pcm-chev) { display: none !important; }
  .hc-bar { height: 7px; border-radius: 99px; background: color-mix(in srgb, currentColor 13%, transparent); overflow: hidden; } .hc-bar i { display: block; height: 100%; border-radius: 99px; background: var(--hc-ac); }
  .hc-big { display: flex; align-items: baseline; gap: 8px; margin: 0 0 8px; } .hc-big b { font-size: 26px; font-weight: 600; line-height: 1.1; font-variant-numeric: tabular-nums; } .hc-big span { font-size: 13px; color: var(--hc-mut); }
  .hc-run { margin: 0 0 8px; font-size: 14px; line-height: 1.4; overflow-wrap: anywhere; }
  .hc button.hc-btn { font: inherit; font-size: 13px; padding: 6px 13px; margin-top: 12px; border-radius: 8px; border: 1px solid var(--hc-line); background: transparent; color: inherit; cursor: pointer; } .hc button.hc-btn:hover:not(:disabled) { border-color: var(--hc-ac); } .hc button.hc-btn:disabled { opacity: .6; cursor: default; }
  .hc-days { display: flex; gap: 8px; margin-top: 14px; } .hc-days > div { flex: 1; min-width: 0; text-align: center; font-size: 12px; color: var(--hc-mut); font-variant-numeric: tabular-nums; } .hc-days .now { color: var(--text, inherit); font-weight: 600; }
  .hc-col { position: relative; height: 84px; margin: 0 auto 5px; max-width: 42px; border-radius: 6px; background: color-mix(in srgb, currentColor 9%, transparent); overflow: hidden; } .hc-col i { position: absolute; left: 0; right: 0; bottom: 0; background: var(--hc-ac); } .hc-col u { position: absolute; left: 0; right: 0; height: 0; border-top: 2px dashed var(--text, #2e2a26); opacity: .55; }
  .hc-key { margin: 8px 0 0; font-size: 12px; color: var(--hc-mut); }
  .hc-tiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(104px, 1fr)); gap: 10px 14px; margin: 14px 0 4px; } .hc-tiles div { min-width: 0; font-size: 12px; color: var(--hc-mut); } .hc-tiles b { display: block; font-size: 17px; font-weight: 600; color: var(--text, inherit); font-variant-numeric: tabular-nums; } .hc-tiles b.bad { color: var(--red, #dc2626); }
  .hc-sub { margin: 14px 0 4px; font-size: 12.5px; font-weight: 600; } .hc-pp { display: flex; gap: 10px; padding: 4px 0; font-size: 13px; } .hc-pp span:first-child { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; } .hc-pp span + span { color: var(--hc-mut); font-variant-numeric: tabular-nums; white-space: nowrap; }
  .hc select { font: inherit; font-size: 12.5px; max-width: 150px; padding: 3px 6px; border: 1px solid var(--hc-line); border-radius: 7px; background: var(--card, #fff); color: inherit; }
  .hc-m { display: flex; align-items: center; gap: 12px; padding: 8px 0; border-top: 1px solid var(--hc-line); font-size: 13.5px; } .hc-m:first-child { border-top: 0; } .hc-m > span { flex: 1; min-width: 0; overflow-wrap: anywhere; } .hc-m small { display: block; font-size: 12px; color: var(--hc-mut); } .hc-m a { flex: none; font-size: 13px; padding: 4px 11px; border: 1px solid var(--hc-line); border-radius: 8px; color: inherit; text-decoration: none; } .hc-m a:hover { border-color: var(--hc-ac); }
  .hc-ed { display: flex; align-items: center; gap: 4px; margin-left: auto; } .hc-ed + .hc-more, .hc.edit .hc-more { display: none; }
  .hc-ed button { font: inherit; font-size: 12.5px; padding: 3px 9px; border: 1px solid var(--hc-line); border-radius: 7px; background: transparent; color: inherit; cursor: pointer; } .hc-ed button:disabled { opacity: .35; cursor: default; }
  .hc.edit .hc-c { border-style: dashed; cursor: grab; } .hc-c.over { border-color: var(--hc-ac) !important; }
  .hc-bar2 { grid-column: 1 / -1; padding-bottom: 16px; display: flex; flex-wrap: wrap; gap: 8px; align-items: center; font-size: 13px; } .hc-bar2 b { font-weight: 600; } .hc-bar2 button { font: inherit; font-size: 12.5px; padding: 4px 11px; border-radius: 99px; border: 1px solid var(--hc-line); background: transparent; color: var(--hc-mut); cursor: pointer; } .hc-bar2 button[aria-pressed="true"] { color: inherit; border-color: var(--hc-ac); background: color-mix(in srgb, var(--hc-ac) 12%, transparent); } .hc-bar2 .gap { flex-basis: 100%; height: 0; }
  .hc-c:has(.pcm-panel) { max-height: none; }
  .hc.small { display: flex; flex-direction: column; align-items: stretch; gap: 10px; } .hc.small .hc-bar2 { padding: 0; } .hc.small .hc-c { flex: none; max-height: none; padding: 11px 12px; border-radius: 11px; }
  .hc :focus-visible { outline: 2px solid var(--hc-ac); outline-offset: 2px; }`;
  document.head.appendChild(css);

  const row = (t, right, tag, bad) => '<div class="cu-task hc-row' + (isDone(t) ? " done" : "") + '" data-tid="' + esc(t.id) + '"><a class="nm" href="' + esc(urlOf(t)) + '" target="_blank" rel="noopener" title="' + esc(t.name || "") + '">' + esc(t.name || "(task)") + '</a><span class="hc-t">' + right + "</span><small>" + esc(clientOf(t)) + '</small><span class="hc-s' + (bad ? " bad" : isDone(t) ? " done" : "") + '">' + esc(tag) + "</span></div>";
  const BODY = {
    tasks: (v) => [v.todayAll ? v.doneToday + " of " + v.todayAll + " done" : "", v.today.length ? '<div class="hc-l">' + v.today.map((t) => row(t, timeOf(t), v.tag(t))).join("") + "</div>" : none(NONE.tasks(v)), link("#dashboard", "Dashboard ›")],
    timer: (v, now) => {
      const r = v.run; if (!r) return ["", none("No timer is running.") , link("#dashboard", "Start one ›")];
      const rp = G.runningProgress && String(G.runningProgress.taskId) === String(r.taskId) ? G.runningProgress : null;
      if (!rp && now - askedRun > 60000) { askedRun = now; send({ type: "TRACKER_PROGRESS" }); } // fills runningProgress
      const tr = (rp ? Number(rp.closedMs) || 0 : 0) + Math.max(0, now - (Number(r.startMs) || now)), est = rp ? Number(rp.estimateMs) || 0 : 0;
      return ["", '<p class="hc-run">' + esc(r.taskName || "A task") + '</p><div class="hc-big"><b>' + fmt(tr) + "</b><span>" + (est ? (tr - est >= 60000 ? "of " + fmt(est) + ', <span class="bad">' + fmt(tr - est) + " over</span>" : "of " + fmt(est)) : "no estimate") + "</span></div>" + (est ? bar(pct(tr, est), tr - est >= 60000 ? "var(--red, #dc2626)" : "") : "") +
        '<button type="button" class="hc-btn" data-stop' + (stopping ? " disabled" : "") + ">" + (stopping ? "Stopping…" : "■ Stop timer") + "</button>" + (stopErr ? '<p class="hc-key bad" role="alert">' + esc(stopErr) + "</p>" : ""), link("#dashboard", "Dashboard ›")];
    },
    week: (v) => {
      const w = v.week; if (!w) return ["", none(NONE.week()), link("#dashboard", "Dashboard ›")];
      const top = Math.max(1, ...w.days.map((d) => Math.max(d.est, d.spent)));
      return ["", '<div class="hc-big"><b>' + fmt(w.tracked) + "</b><span>tracked of " + fmt(w.planned) + " planned</span></div>" + bar(pct(w.tracked, w.planned)) +
        '<div class="hc-days">' + w.days.map((d) => { const n = new Date(d.ts).toLocaleDateString([], { weekday: "short" }); return '<div class="' + (d.now ? "now" : "") + '" title="' + esc(n + ": " + fmt(d.spent) + " tracked, " + fmt(d.est) + " planned") + '"><div class="hc-col"><i style="height:' + pct(d.spent, top) + '%"></i>' + (d.est ? '<u style="bottom:calc(' + pct(d.est, top) + '% - 2px)"></u>' : "") + "</div>" + n + "<br>" + hrs(d.spent) + "</div>"; }).join("") + '</div><p class="hc-key">Bar: tracked. Dashed line: planned.</p>', link("#dashboard", "Dashboard ›")];
    },
    team: () => {
      const r = team, more = link("#teams", "Teams ›"); if (!r || !r.ok || !r.team) return ["", none(NONE.team(r)), more];
      const t = r.team;
      return ["", '<div class="hc-big"><b>' + pct(t.done, t.due) + "%</b><span>" + teamDone(t) + "</span></div>" + bar(pct(t.done, t.due), t.color) + '<div class="hc-tiles">' +
        tilesOf(t).map(([n, l, bad]) => "<div><b" + (bad ? ' class="bad"' : "") + ">" + n + "</b>" + l + "</div>").join("") + "</div>" +
        (t.projects.length ? '<p class="hc-sub">Projects, tasks left</p>' + t.projects.map((p) => '<div class="hc-pp"><span>' + esc(p.name) + "</span><span" + (p.late ? ' class="bad"' : "") + ">" + (p.left || "✓") + (p.late ? " (" + p.late + " late)" : "") + "</span></div>").join("") : "") +
        (t.people.length ? '<p class="hc-sub">People</p>' + t.people.map((p) => '<div class="hc-pp"><span>' + esc(p.name) + "</span><span>" + p.done + " of " + p.due + "</span>" + (p.trackedKnown ? "<span>" + hrs(p.tracked) + "</span>" : "") + "</div>").join("") : "") +
        '<p class="hc-key">Numbers from ' + new Date(r.at).toLocaleString([], day0(r.at) === day0(Date.now()) ? { hour: "numeric", minute: "2-digit" } : { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) + "</p>",
        (r.teams.length > 1 ? '<select data-team aria-label="Team">' + r.teams.map((x) => '<option value="' + esc(x.id) + '"' + (x.id === t.id ? " selected" : "") + ">" + esc(x.name) + "</option>").join("") + "</select>" : "<span>" + esc(t.name) + "</span>") + more];
    },
    late: (v, now) => [v.lateAll ? String(v.lateAll) : "", v.late.length ? '<div class="hc-l">' + v.late.map((t) => row(t, timeOf(t), dueOf(t), true)).join("") + "</div>" : none(NONE.late(v)), link("#insights/health", "Insights ›")],
    meet: (v, now) => ["", v.meets.length ? v.meets.map((m) => { const u = m.meet || m.link || "";
      return '<div class="hc-m"><span>' + esc(m.title || "Meeting") + "<small>" + esc(whenOf(m, now)) + "</small></span>" + (/^https:\/\//.test(u) ? '<a href="' + esc(u) + '" target="_blank" rel="noopener">' + (m.meet || /meet\.google|zoom|teams\.microsoft/.test(u) ? "Join" : "Open") + "</a>" : "") + "</div>"; }).join("") : none(NONE.meet()), link("#reminders", "Calendar ›")],
  };

  // Tiles: as many columns as fit, each card in the shortest one by its usual height (not the real one, so nothing jumps while numbers arrive).
  const ROOM = { tasks: 440, timer: 190, week: 270, team: 440, late: 300, meet: 200 };
  const span = (c) => { c.style.gridRowEnd = "span " + Math.ceil((c.offsetHeight + 16) / 4); };
  const sizes = new ResizeObserver((es) => es.forEach((e) => { if (!e.target.classList.contains("hc")) span(e.target); else for (const h of hosts) if (h.el === e.target) tile(h); }));
  function tile(h) {
    if (h.small) return;
    const cs = [...h.el.querySelectorAll(":scope > .hc-c")], n = Math.max(1, Math.min(cs.length, Math.floor((h.el.clientWidth + 16) / 356))), full = Array(n).fill(0);
    h.el.style.gridTemplateColumns = "repeat(" + n + ", minmax(0, 1fr))";
    for (const c of cs) { const i = full.indexOf(Math.min(...full)); full[i] += ROOM[c.dataset.c]; c.style.gridColumnStart = i + 1; }
    const b = h.el.querySelector(":scope > .hc-bar2"); if (b) sizes.observe(b), span(b);
  }
  const put = (patch) => { G.homePrefs = { ...(G.homePrefs || {}), ...patch }; paint(); return chrome.storage.local.set({ homePrefs: G.homePrefs }).catch(() => {}); };
  function paint() {
    const now = Date.now(), P = window.PcmPaused, v = view(G, now, P && P.pausedFor), p = G.homePrefs || {};
    const byId = new Map(v.today.concat(v.late).map((t) => [String(t.id), t]));
    for (const h of [...hosts]) {
      if (!h.el.isConnected) { hosts.delete(h); continue; }
      const on = shownOf(p), ed = !!h.edit;
      h.el.className = "hc" + (h.small ? " small" : "") + (ed ? " edit" : "");
      let top = h.el.querySelector(":scope > .hc-bar2");
      if (ed) {
        const html = "<b>Cards</b>" + CARDS.map(([k, n]) => '<button type="button" data-card="' + k + '" aria-pressed="' + on.includes(k) + '">' + n + "</button>").join("") + '<span class="gap"></span><b>Task statuses</b>' + (v.statuses.length ? v.statuses.map((s) => '<button type="button" data-st="' + esc(s) + '" aria-pressed="' + !v.hide.includes(s) + '">' + esc(cap(s)) + "</button>").join("") : "<span>none yet</span>");
        if (!top) { top = document.createElement("div"); top.className = "hc-bar2"; h.el.prepend(top); }
        if (top._h !== html) { const f = top.contains(document.activeElement) && document.activeElement.dataset; top._h = html; top.innerHTML = html; const again = f && [...top.querySelectorAll("button")].find((b) => (f.card ? b.dataset.card === f.card : b.dataset.st === f.st)); if (again) again.focus(); }
      } else if (top) top.remove();
      if (!on.length && !ed) { h.el.innerHTML = none("All cards are off. Press Customise to choose some."); continue; }
      h.el.querySelectorAll(":scope > .hc-none").forEach((x) => x.remove());
      for (const c of h.el.querySelectorAll(":scope > .hc-c")) if (!on.includes(c.dataset.c)) c.remove();
      on.forEach((k, i) => {
        let c = h.el.querySelector(':scope > .hc-c[data-c="' + k + '"]');
        if (!c) { c = document.createElement("section"); c.className = "hc-c"; c.dataset.c = k; c.innerHTML = '<header></header><div class="hc-b"></div>'; if (!h.small) sizes.observe(c); }
        const name = CARDS.find((x) => x[0] === k)[1], [note, body, extra] = BODY[k](v, now);
        const head = "<h2>" + name + "</h2>" + (note ? "<span>" + esc(note) + "</span>" : "") + (ed ? '<span class="hc-ed"><button type="button" data-mv="-1" aria-label="Move ' + name + ' earlier" title="Earlier"' + (i ? "" : " disabled") + '>←</button><button type="button" data-mv="1" aria-label="Move ' + name + ' later" title="Later"' + (i < on.length - 1 ? "" : " disabled") + ">→</button></span>" : extra || "");
        c.draggable = ed;
        // only what changed is redrawn, so an open task and the scroll position stay
        const hd = c.firstElementChild, bd = c.lastElementChild;
        if (hd._h !== head) { const mv = hd.contains(document.activeElement) && document.activeElement.dataset.mv; hd._h = head; hd.innerHTML = head; if (mv) { const b = hd.querySelector('[data-mv="' + mv + '"]:not(:disabled)') || hd.querySelector("[data-mv]:not(:disabled)"); if (b) b.focus(); } }
        if (bd._h !== body) {
          const y = bd.scrollTop; bd._h = body; bd.innerHTML = body;
          for (const r of bd.querySelectorAll(".hc-row")) { const t = byId.get(r.dataset.tid); if (!t) continue; r._cuTask = t; if (window.PcmTaskPanel) r.prepend(window.PcmTaskPanel.chevron(t)); }
          bd.scrollTop = y;
        }
        const was = h.el.querySelectorAll(":scope > .hc-c")[i];
        if (was !== c) h.el.insertBefore(c, was || null);
      });
      tile(h);
    }
  }
  async function readTeam() {
    if (teamBusy || shownOf(G.homePrefs).indexOf("team") < 0) return;
    teamBusy = true; teamAt = Date.now(); const want = (G.homePrefs && G.homePrefs.team) || "";
    team = (await send({ type: "HOME_TEAM", team: want })) || { ok: false }; teamBusy = false;
    if (((G.homePrefs && G.homePrefs.team) || "") !== want) return readTeam();
    paint();
  }
  // Late tasks come from the open-task list Insights and the calendar keep; older than half an hour it is asked for again, as they do.
  let openAt = 0;
  async function readOpen() {
    const c = G.insOpenCache; if (Date.now() - Math.max((c && c.at) || 0, openAt) < 30 * 60000) return;
    openAt = Date.now(); const r = await send({ type: "CLICKUP_OPEN_TASKS" });
    if (r && r.ok && r.data && Array.isArray(r.data.tasks)) { G.insOpenCache = { at: Date.now(), tasks: r.data.tasks }; paint(); chrome.storage.local.set({ insOpenCache: G.insOpenCache }).catch(() => {}); }
    else openAt = Date.now() - 28 * 60000; // again in 2 minutes
  }
  const live = () => !document.hidden && [...hosts].some((h) => h.el.isConnected);
  let teamAt = 0;
  function look() { if (!live()) return; paint(); readOpen(); if (Date.now() - teamAt > 5 * 60000) readTeam(); }
  setInterval(look, 20000);
  document.addEventListener("visibilitychange", look);
  chrome.storage.onChanged.addListener((ch, area) => {
    if (area !== "local" || !hosts.size) return;
    let hit = false; for (const k of KEYS) if (ch[k]) { G[k] = ch[k].newValue; hit = true; }
    if (hit) paint();
    if (ch.homePrefs || ch.teamProgIdx || ch.teamTimeHub || ch.teamsShared) readTeam();
  });
  function onClick(h, e) {
    const b = e.target.closest("button"); if (!b) return; const d = b.dataset, p = G.homePrefs || {}, flip = (l, x) => (l.includes(x) ? l.filter((y) => y !== x) : l.concat(x));
    if (d.card) { put({ off: flip(arr(p.off), d.card) }); readTeam(); }
    else if (d.st) put({ hideSt: flip(arr(p.hideSt), d.st) });
    else if (d.mv) put({ order: moveCard(p, b.closest(".hc-c").dataset.c, Number(d.mv)) });
    else if ("stop" in d) { stopping = true; stopErr = ""; paint(); send({ type: "CLICKUP_STOP_TIMER" }).then((r) => { stopping = false; stopErr = r && r.ok ? "" : "The timer couldn't be stopped" + (r && r.error ? ": " + r.error : ". Try again."); paint(); }); }
  }
  // Draws the cards into el and keeps them up to date. small: one under the other (Ranky's chat).
  async function mount(el, o) {
    const h = { el, small: !!(o && o.small), edit: false }; hosts.add(h); if (!h.small) sizes.observe(el);
    el.addEventListener("click", (e) => onClick(h, e));
    el.addEventListener("change", (e) => { if ("team" in e.target.dataset) { put({ team: e.target.value }); readTeam(); } });
    let drag = "";
    el.addEventListener("dragstart", (e) => { const c = e.target.closest && e.target.closest(".hc-c"); if (!h.edit || !c) return; drag = c.dataset.c; e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", drag); });
    el.addEventListener("dragover", (e) => { const c = e.target.closest(".hc-c"); if (!drag) return; e.preventDefault(); el.querySelectorAll(".over").forEach((x) => x !== c && x.classList.remove("over")); if (c && c.dataset.c !== drag) c.classList.add("over"); });
    el.addEventListener("dragend", () => { drag = ""; el.querySelectorAll(".over").forEach((x) => x.classList.remove("over")); });
    el.addEventListener("drop", (e) => { const c = e.target.closest(".hc-c"); if (!drag) return; e.preventDefault(); if (c) put({ order: moveCard(G.homePrefs, drag, c.dataset.c) }); });
    G = { ...G, ...(await chrome.storage.local.get(KEYS).catch(() => ({}))) };
    paint(); readTeam(); readOpen();
    return { edit: (on) => { h.edit = on; paint(); } };
  }
  window.PcmHome = { mount, refresh: async () => { openAt = 0; if (G.insOpenCache) G.insOpenCache = { ...G.insOpenCache, at: 0 }; const r = await send({ type: "CLICKUP_REFRESH", includeTasks: true }); await readOpen(); readTeam(); return r; } };

  // General › App › Home page
  const box = document.getElementById("homeCard");
  if (box) {
    const url = chrome.runtime.getURL("home.html"), say = (t) => { const m = document.getElementById("homeMsg"); m.textContent = t; };
    document.getElementById("homeUrl").value = url;
    document.getElementById("homeOpen").onclick = () => chrome.tabs.create({ url });
    document.getElementById("homeCopy").onclick = () => navigator.clipboard.writeText(url).then(() => say("Copied. Paste it in the browser's settings."), () => say("Couldn't copy it. Select the address and press Ctrl+C."));
    box.querySelectorAll("[data-bset]").forEach((b) => { b.onclick = () => chrome.tabs.create({ url: "chrome://settings/?search=" + encodeURIComponent(b.dataset.bset) }); });
  }
})();
