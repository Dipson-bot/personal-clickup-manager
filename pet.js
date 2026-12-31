// The RankMeTop pet ("Ranky"): a small animated mascot in the sidebar's empty bottom corner of the
// main page. It nudges (a meeting soon, Slack waiting, overdue tasks, the timer), shows a mood from
// the day, answers "how do I..." through the Ctrl K search, and plays when clicked.
// Reads only what the extension already keeps (no extra ClickUp / Slack / Google calls).
// settings.petOff hides it (its card's Hide, or General › Ranky › Show Ranky).
// storage petSnooze { [nudgeKey]: until } - a nudge closed with × stays quiet for 2 hours.
(() => {
  "use strict";
  if (typeof document === "undefined" || window.__pcmPet) return;
  window.__pcmPet = true;

  // ---- the rules (pure: dev-tools/t_pet.js) ----
  const HOUR = 3600000;
  const onBreak = (ts) => !!(window.PcmDays && window.PcmDays.onBreak(ts));
  function nudgesFrom(g, now) {
    const out = [], d = new Date(now), h = d.getHours(), wk = d.getDay() >= 1 && d.getDay() <= 5 && !(g.clickupState && g.clickupState.dayOff), work = wk && h >= 8 && h < 17;
    const t0 = new Date(now); t0.setHours(0, 0, 0, 0);
    const meet = ((g.gcalEvents && g.gcalEvents.items) || []).filter((x) => x && !x.allDay && x.end > now && x.start - now <= 15 * 60000).sort((a, b) => a.start - b.start)[0];
    if (g.gcalAuth && meet) {
      const mins = Math.round((meet.start - now) / 60000);
      out.push({ key: "meet|" + meet.id + "|" + meet.start, ico: "📅", text: (mins > 0 ? "In " + mins + " min: " : "Now: ") + meet.title, act: meet.meet || meet.link ? { url: meet.meet || meet.link } : null, kind: "alert" });
    }
    const nd = (g.cuNoDue && g.cuNoDue.list) || [];
    if (nd.length) out.push({ key: "nodue|" + nd.map((x) => x.id).join(","), ico: "🚨", text: "Critical: missing due date on " + (nd.length === 1 ? "\u201c" + (nd[0].name.length > 60 ? nd[0].name.slice(0, 59) + "\u2026" : nd[0].name) + "\u201d" : nd.length + " tasks") + ". It can be missed - click to set it", act: { tab: "insights", sub: "health", drill: "nodue" }, kind: "alert" });
    const slack = (((g.slackMentions && g.slackMentions.items) || []).filter((x) => x && !x.answeredAt && !x.doneAt && (x.kind === "you" || x.kind === "dm")));
    if (slack.length) out.push({ key: "slack|" + slack.length, ico: "💬", text: slack.length + " Slack message" + (slack.length === 1 ? " is" : "s are") + " waiting for your reply", act: { tab: "slack" }, kind: "worry" });
    // Ranky watching Slack (background rankyFeed): a heads-up on what I'm working on, then the important ones I haven't looked at.
    const SW = globalThis.PcmSlackWatch, rf = g.rankyFeed, rOn = !(g.settings && g.settings.rankySlackOff);
    if (rOn && rf && rf.alert && now - Number(rf.alert.at) < 30 * 60000) {
      const it = (rf.items || []).find((x) => x.k === rf.alert.k);
      if (it) out.push({ key: "ranky-alert|" + it.k, ico: "🐾", text: "Heads-up on " + rf.alert.client + ": " + (it.whoName ? it.whoName + " - " : "") + String(it.text || "").slice(0, 90), act: { url: it.link }, kind: "alert" });
    }
    if (rOn && rf && SW) {
      const m = SW.missed((rf.items || []).filter((x) => !x.old), Number(g.rankySeen) || now - 8 * HOUR, now);
      if (m.important.length) out.push({ key: "ranky-missed|" + m.important.length + "|" + m.important[0].k, ico: "📣", text: m.important.length + " important Slack message" + (m.important.length === 1 ? "" : "s") + " you may have missed - ask me", act: { ranky: "missed" }, kind: "worry" });
    }
    // Slack messages Ranky follows (Slack tab › 🐾 Follow) with updates not shown yet
    const fu = ((g.rankyFollow && g.rankyFollow.list) || []).filter((x) => Number(x.unseen) > 0);
    if (fu.length) { const n = fu.reduce((a, x) => a + Number(x.unseen), 0); out.push({ key: "ranky-follow|" + n + "|" + fu[0].k, ico: "🐾", text: n + " update" + (n === 1 ? "" : "s") + " on " + (fu.length === 1 ? "\u201c" + (String(fu[0].title || "").length > 48 ? String(fu[0].title).slice(0, 48).replace(/\s+\S*$/, "") + "\u2026" : String(fu[0].title || "")) + "\u201d" : fu.length + " Slack messages you follow") + " - ask me", act: { ranky: "follow" }, kind: "worry" }); }
    const od = (((g.insOpenCache && g.insOpenCache.tasks) || []).filter((t) => t && !t.done && Number(t.dueDateMs) > 0 && Number(t.dueDateMs) < t0.getTime()));
    if (od.length) out.push({ key: "overdue|" + od.length, ico: "🔥", text: od.length + " task" + (od.length === 1 ? " is" : "s are") + " overdue", act: { tab: "insights", sub: "health", drill: "overdue" }, kind: "worry" });
    const st = g.clickupState || {}, run = st.running;
    if (run && !work && (h >= 17 || h < 8)) out.push({ key: "late-timer|" + run.taskId, ico: "⏱", text: "Your timer is still running on " + (run.taskName || "a task") + " - stop it when you step away", act: { tab: "dashboard" }, kind: "worry" });
    else if (!run && work && !onBreak(d) && Array.isArray(st.tasks) && st.tasks.length) out.push({ key: "no-timer|" + t0.getTime() + "|" + h, ico: "⏱", text: "No timer running - start one on what you're working on", act: { tab: "dashboard" }, kind: "" });
    return out;
  }
  // Ranky's face from the day: party (a task done), alert (something needs you now), sleepy (night / weekend),
  // tired (after 5 PM), relax (today's target reached), anxious (3+ things to worry about), worried, sad (afternoon,
  // under half the target), annoyed (work hours, no timer running), else happy.
  function moodFrom(nudges, now, partyUntil, g) {
    if (partyUntil > now) return "party";
    if (nudges.some((n) => n.kind === "alert")) return "alert";
    const h = new Date(now).getHours(), d = new Date(now).getDay();
    const st = (g && g.clickupState) || {};
    if (h >= 19 || h < 8 || d === 0 || d === 6 || st.dayOff) return "sleepy";
    const spent = Number(st.spentMs) || 0, target = Number(st.targetMs) || 0;
    if (target && spent >= target) return "relax";
    if (h >= 17) return "tired";
    const worries = nudges.filter((n) => n.kind === "worry").length;
    if (worries >= 3) return "anxious";
    if (worries) return "worried";
    if (target && h >= 15 && spent < target * 0.5) return "sad";
    if (!st.running && h >= 9 && h < 17 && !onBreak(now)) return "annoyed"; // no timer in work hours
    return "happy";
  }
  const doneCount = (st) => ((st && st.tasks) || []).filter((t) => t && t.done).length;
  // ---- Ranky's chat: facts about my day, and the three quick answers (no AI needed) ----
  const isDone = (t) => !!(t && (t.done || /^(complete|completed|closed|done)$/i.test(String(t.status || ""))));
  const PRIO = { urgent: 0, high: 1, normal: 2, low: 3 };
  const hmOf = (ms) => { const m = Math.max(0, Math.round((Number(ms) || 0) / 60000)); return (m >= 60 ? Math.floor(m / 60) + "h " : "") + (m % 60) + "m"; };
  function dayFacts(g, now) {
    const st = g.clickupState || {}, t0 = new Date(now); t0.setHours(0, 0, 0, 0);
    const today = (Array.isArray(st.tasks) ? st.tasks : []).filter(Boolean);
    const left = today.filter((t) => !isDone(t)).sort((a, b) => (PRIO[a.priority] ?? 2) - (PRIO[b.priority] ?? 2) || (Number(a.dueDateMs) || 9e15) - (Number(b.dueDateMs) || 9e15));
    const overdue = (((g.insOpenCache && g.insOpenCache.tasks) || []).filter((t) => t && !isDone(t) && Number(t.dueDateMs) > 0 && Number(t.dueDateMs) < t0.getTime()))
      .sort((a, b) => a.dueDateMs - b.dueDateMs);
    const meet = ((g.meetMine && g.meetMine.items) || []).concat(g.gcalAuth ? ((g.gcalEvents && g.gcalEvents.items) || []).filter((x) => x && !x.allDay) : [])
      .filter((x) => x && Number(x.end || x.start) > now).sort((a, b) => a.start - b.start)[0] || null;
    const slack = (((g.slackMentions && g.slackMentions.items) || []).filter((x) => x && !x.answeredAt && !x.doneAt && (x.kind === "you" || x.kind === "dm"))).length;
    const SW = globalThis.PcmSlackWatch, missedSince = Number(g.rankySeen) || now - 8 * HOUR;
    const missed = SW && g.rankyFeed && !(g.settings && g.settings.rankySlackOff) ? SW.missed((g.rankyFeed.items || []).filter((x) => !x.old), missedSince, now) : null;
    return { missed, missedSince, spent: Number(st.spentMs) || 0, est: Number(st.estimateMs) || 0, target: Number(st.targetMs) || 0, done: today.length - left.length, total: today.length,
      left, overdue, running: st.running ? { ...st.running, name: st.running.taskName || st.running.name || (today.concat((g.insOpenCache && g.insOpenCache.tasks) || []).find((t) => t && t.id === st.running.taskId) || {}).name || "" } : null, meet, slack };
  }
  const nm = (t) => { const s = String((t && (t.name || t.taskName)) || "a task").replace(/\s+/g, " ").trim(); return s.length <= 70 ? s : s.slice(0, 70).replace(/\s+\S*$/, "") + "…"; };
  const when = (ms, now) => {
    const d = new Date(ms), t = new Date(now), same = d.toDateString() === t.toDateString(), tm = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    if (same) { const m = Math.round((ms - now) / 60000); return m <= 0 ? "now (" + tm + ")" : m < 60 ? "in " + m + " min (" + tm + ")" : "today at " + tm; }
    const tm1 = new Date(now + 86400000);
    return (d.toDateString() === tm1.toDateString() ? "tomorrow" : d.toLocaleDateString([], { weekday: "long", day: "numeric", month: "short" })) + " at " + tm;
  };
  const dot = (x) => (/[.!?…]$/.test(x) ? x : x + "."); // "…" from a cut name already ends the sentence
  // A client named in a question: the team-doc client whose letters match a word (or the whole
  // question run together) - "koiralahc", "Koirala HC" and "koirala" all find "Koirala HC".
  function clientIn(q, names) {
    const k = (x) => String(x || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
    const all = k(q), words = String(q || "").toLowerCase().split(/[^a-z0-9.]+/).map((w) => k(w.replace(/\.(com|net|org|co|io)$/, ""))).filter((w) => w.length >= 4);
    let best = "", bestN = 0;
    for (const n of new Set(names || [])) {
      const c = k(n);
      if (c.length < 3) continue;
      let hit = c.length >= 4 && all.includes(c) ? c.length : 0;
      for (const w of words) { let i = 0; while (i < w.length && i < c.length && w[i] === c[i]) i++; if (i >= Math.min(6, c.length, w.length) && i >= 4) hit = Math.max(hit, i); }
      if (hit > bestN) { best = n; bestN = hit; }
    }
    return best;
  }
  // A client's KPI targets doc (team docs from Slack, the one Site monitor › KPI targets shows) -> answer lines.
  function kpiFacts(T, doc, now) {
    const k = doc && doc.text && T && T.parseKpi ? T.parseKpi(doc.text) : null;
    if (!k) return null;
    const ci = T.kpiCol(k, new Date(now));
    const cur = k.cols[ci] || "target", lines = [];
    let ok = 0, behind = 0;
    for (const g of k.groups) for (const r of g.rows) {
      const n = T.kpiNum(r.vals[0]), w = T.kpiNum(r.vals[ci]);
      const st = n == null || w == null || !w ? "" : n >= w ? "on track" : "behind";
      if (st === "on track") ok++; else if (st) behind++;
      lines.push(r.label + ": now " + (r.vals[0] || "-") + ", " + cur + " target " + (r.vals[ci] || "-") + (st ? " (" + st + ")" : ""));
    }
    return { main: k.main, lines, cur, ok, behind };
  }
  function intentOf(q) {
    const s = String(q || "").toLowerCase();
    if (/\bkpis?\b|\btargets?\b|\bgoals?\b/.test(s) && !/\bhow (do|can|to)\b/.test(s)) return "kpi";
    // a question about one task: what it is, how to finish it, a comment to leave, what it depends on
    if (/\b(task|it)\b/.test(s) && !/\bnext task\b|\bhow (do|can) i (add|make|create|set|change|find|turn)\b/.test(s) &&
      /\babout\b|\bcomment|\bdepend|\bblock|waiting on|held up|\bsubtasks?\b|\bparent\b|\bexplain|\bsummar|what (can|should|needs to) be done|how (do|can|to) i (finish|complete|do)|steps to|to complete it|to finish it/.test(s)) return "task";
    if (/\b(docs?|documents?|reports?|sheets?|files?)\b.{0,30}\b(shared|posted|sent|slack)|\bslack\b.{0,30}\b(docs?|reports?|sheets?|files?)\b/.test(s)) return "docs";
    if (/\bi follow\b|\bfollow(ed|ing)\b|keep(ing)? (notes|track)|notes? on/.test(s) && !/\bhow (do|can|to)\b/.test(s)) return "follow";
    if (/what (did|have) i miss|catch me up|missed|(new|happening|important).{0,20}\b(on|in) slack|slack.{0,20}\b(update|summary|catch)/.test(s)) return "missed";
    if (/\b(meeting|meet|call|standup|stand-up)s?\b/.test(s) && !/\bhow (do|can|to)\b/.test(s)) return "meet";
    if (/what (should|do|can) i (do|work|start|pick)|what('?s| is)? next|next task|what to (do|work)|where (do|should) i start|priorit/.test(s)) return "next";
    if (/how('?s| is| am i)( my)? (day|doing|going)|my (day|progress)|how much (time|have i)|tracked today|on track|summary of (my|today)/.test(s)) return "day";
    return "";
  }
  function quickAnswer(kind, f, now) {
    if (kind === "day") {
      if (!f.total && !f.spent) return "I don't see any tasks due today yet. Refresh ClickUp on the dashboard if that looks wrong.";
      const goal = f.target || f.est;
      let a = "Today: " + hmOf(f.spent) + " tracked" + (goal ? " of " + hmOf(goal) + (f.target ? " target" : " planned") : "") + ", " + f.done + " of " + f.total + " tasks done.";
      if (f.running) a += " Your timer is on " + dot(nm(f.running));
      if (f.overdue.length) a += " " + f.overdue.length + " overdue task" + (f.overdue.length === 1 ? "" : "s") + " still open.";
      if (f.slack) a += " " + f.slack + " Slack message" + (f.slack === 1 ? "" : "s") + " waiting for you.";
      if (goal && f.spent >= goal) a += " Target met, nice work! 🎉";
      return a;
    }
    if (kind === "next") {
      if (f.overdue.length) { const t = f.overdue[0]; return "Start with the oldest overdue one: " + nm(t) + (t.client ? " (" + t.client + ")" : "") + ", due " + new Date(t.dueDateMs).toLocaleDateString([], { day: "numeric", month: "short" }) + "." + (f.left[0] ? " Then " + dot(nm(f.left[0])) : ""); }
      if (f.left.length) { const t = f.left[0], rest = Math.max(0, (Number(t.estimateMs) || 0) - (Number(t.spentMs) || 0)); return "Next: " + nm(t) + (t.client ? " (" + t.client + ")" : "") + (rest ? ", about " + hmOf(rest) + " left on it" : "") + "." + (f.left.length > 1 ? " " + (f.left.length - 1) + " more due today after that." : ""); }
      return "Everything due today is done. 🎉 Look at What's Next or this week's tasks for what comes after.";
    }
    if (kind === "missed") {
      const m = f.missed;
      if (!m) return "I'm not watching Slack right now (General › Ranky › Ranky watches Slack), or Slack isn't connected.";
      if (!m.total) return "Nothing new in your DMs, team channels or client channels since " + when(f.missedSince, now).replace(/^today at /, "") + ". 🌟";
      const k = m.byKind, parts = [k.dm && k.dm + " in DMs", k.team && k.team + " in your team's channels", k.client && k.client + " in client channels"].filter(Boolean);
      return m.total + " new message" + (m.total === 1 ? "" : "s") + " (" + parts.join(", ") + ")" + (m.important.length ? ". These look important:" : ", nothing that looks urgent.") +
        m.important.slice(0, 5).map((x) => "\n• " + (x.client || (x.kind === "dm" ? "DM" : "#" + x.channel)) + " - " + (x.whoName || "someone") + ": " + String(x.text || "").replace(/\s+/g, " ").slice(0, 110) + (x.why && x.why.length ? " [" + x.why.slice(0, 2).join(", ") + "]" : "")).join("") +
        (m.important.length > 5 ? "\n…and " + (m.important.length - 5) + " more." : "");
    }
    if (kind === "meet") return f.meet ? "Next meeting: " + String(f.meet.title || "a meeting") + ", " + when(f.meet.start, now) + "." : "No meetings coming up that I know of.";
    return "";
  }
  // ---- Things Ranky can do when asked in plain words (pure, so the rules are testable) ----
  const { durOf, clockOf, parseCmd } = globalThis.PcmRankyCmd; // ranky-cmd.js (shared with the background for the desktop chat and Hi Ranky)
  const { svg, COSTUMES, costumeFor, tricks, TRICKS, ownSvg, ownIdx: ownIdxArt, ownChain: ownChainArt } = window.PcmRankyArt, PA = window.PcmRankyArt; // the drawing (ranky-art.js, shared with the background for the desktop Ranky)
  window.PcmPetRules = { nudgesFrom, moodFrom, doneCount, dayFacts, intentOf, quickAnswer, clientIn, kpiFacts, parseCmd, durOf, clockOf, costumes: Object.keys(COSTUMES) };
  if (!document.getElementById("sideNav")) return; // the main page only (it has the sidebar)

  const LINES = {
    happy: ["Looking good today!", "Rank up, one task at a time.", "I'm watching your meetings and Slack for you.", "Click me and ask how to do anything."],
    worried: ["A few things need you - see below.", "Let's clear the oldest one first."],
    sleepy: ["It's past 5... time to wrap up?", "Zzz... see you tomorrow at 8."],
    alert: ["Meeting soon - grab your notes!"],
    party: ["Task done! 🎉", "Nice one!", "Another one off the list!"],
  };
  const pick = (a) => a[Math.floor(Math.random() * a.length)];
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

  const css = document.createElement("style");
  css.textContent = `
  .pet { position: fixed; left: 14px; bottom: 80px; z-index: 900; width: 236px; display: flex; flex-direction: column; align-items: flex-start; pointer-events: none; font-size: 12px; }
  .pet > * { pointer-events: auto; }
  .pet[hidden] { display: none; }
  .pet-bub { position: relative; flex: 1; min-width: 0; margin: 0 0 6px 4px; padding: 7px 22px 7px 9px; font-size: 11.5px; border: 1px solid var(--border, #e4e4e7); border-radius: 12px; background: var(--card, #fff); color: var(--text, #18181b); box-shadow: 0 6px 18px rgba(0,0,0,.12); line-height: 1.35; cursor: pointer; animation: petPop .25s ease-out; }
  .pet-bub[hidden] { display: none; }
  .pet-bub::after { content: ""; position: absolute; left: -6px; bottom: 14px; width: 10px; height: 10px; background: inherit; border-left: 1px solid var(--border, #e4e4e7); border-bottom: 1px solid var(--border, #e4e4e7); transform: rotate(45deg); }
  #sideNav .pet-row button { all: unset; box-sizing: border-box; cursor: pointer; } /* drop the sidebar's tab-button look */
  #sideNav .pet-bub .x { position: absolute; top: 3px; right: 4px; width: 18px; height: 18px; padding: 0; border: 0; border-radius: 50%; background: transparent; color: var(--muted, #71717a); cursor: pointer; font-size: 12px; line-height: 1; }
  #sideNav .pet-bub .x:hover { background: rgba(127,127,127,.15); }
  /* The palette's main colour (RankMeTop: its yellow; studio --st-brand), darker for edges, paler for the belly. */
  .pet-row { --pet-body: var(--st-brand, #fac724); --pet-edge: color-mix(in srgb, var(--pet-body) 70%, #000); --pet-belly: color-mix(in srgb, var(--pet-body) 22%, #fffdf2); --pet-size: 64px; }
  html[data-theme="dark"] .pet-row { --pet-belly: color-mix(in srgb, var(--pet-body) 30%, #fff8e0); }
  .pet-me .pb { fill: var(--pet-body); } .pet-me .pe { fill: var(--pet-edge); } .pet-me .ps { stroke: var(--pet-edge); } .pet-me .pl { fill: var(--pet-belly); }
  .pet-row { order: 99; display: flex; align-items: flex-end; gap: 8px; margin: auto 0 0; padding: 12px 8px 10px; border-radius: 14px; background: color-mix(in srgb, var(--pet-body) 9%, transparent); border: 1px solid color-mix(in srgb, var(--pet-body) 26%, transparent); } /* after every sidebar group (orders 1-89) */
  .pet-row.big { --pet-size: 92px; flex-direction: column; align-items: stretch; gap: 10px; padding: 12px 10px 10px; }
  .pet-row.big .pet-mw { align-self: center; order: 2; }
  .pet-row.big .pet-bub { margin: 0; }
  .pet-row.big .pet-bub::after { left: calc(50% - 5px); bottom: -6px; transform: rotate(-45deg); }
  #sideNav .pet-row { --pet-over: calc(var(--pet-size) * .42); } /* the tallest costume's hair, same for every look */
  #sideNav .pet-mw { margin-top: var(--pet-over); }
  #sideNav .pet-row .pet-n { top: calc(-2px - var(--pet-over)); }
  .pet-mw::after { content: ""; position: absolute; left: 14%; right: 14%; bottom: -3px; height: 7px; border-radius: 50%; background: rgba(0,0,0,.14); z-index: -1; }
  html[data-theme="dark"] .pet-mw::after { background: rgba(0,0,0,.45); }
  html[data-theme="dark"] .pet-me svg:not(.rk-osvg) { filter: drop-shadow(0 0 8px color-mix(in srgb, var(--pet-body) 35%, transparent)); }
  .pet-big { position: fixed; z-index: 2147483000; width: 150px; display: flex; flex-direction: column; align-items: center; gap: 10px; pointer-events: none; animation: petPop .3s ease-out; --pet-body: var(--st-brand, #fac724); --pet-edge: color-mix(in srgb, var(--pet-body) 70%, #000); --pet-belly: color-mix(in srgb, var(--pet-body) 22%, #fffdf2); }
  .pet-big .pb { fill: var(--pet-body); } .pet-big .pe { fill: var(--pet-edge); } .pet-big .ps { stroke: var(--pet-edge); } .pet-big .pl { fill: var(--pet-belly); }
  .pet-big-me { width: 132px; height: 132px; animation: petBob 2.2s ease-in-out infinite; }
  .pet-big-me svg { width: 132px; height: 132px; overflow: visible; filter: drop-shadow(0 8px 14px rgba(0,0,0,.25)); }
  .pet-big .eye { transform-origin: center; transform-box: fill-box; animation: petBlink 4.5s infinite; }
  .pet-big .look { animation: petLook 2.6s ease-in-out infinite; }
  .pet-big .mag { transform-origin: 45px 47px; transform-box: view-box; animation: petMag 1.6s ease-in-out infinite; }
  .pet-big .tail { transform-origin: 45px 47px; transform-box: view-box; animation: petWag .9s ease-in-out infinite; }
  .pet-big.found .pet-big-me { animation: petJump .7s ease-out; }
  .pet-big .pet-drop { display: none; }
  .pet-big-bub { position: relative; max-width: 150px; padding: 8px 10px; border-radius: 12px; background: var(--card, #fff); color: var(--text, #18181b); border: 1px solid var(--border, #e4e4e7); box-shadow: 0 6px 18px rgba(0,0,0,.15); font-size: 12px; line-height: 1.35; text-align: center; }
  .pet-big-bub::after { content: ""; position: absolute; left: calc(50% - 5px); bottom: -6px; width: 10px; height: 10px; background: inherit; border-right: 1px solid var(--border, #e4e4e7); border-bottom: 1px solid var(--border, #e4e4e7); transform: rotate(45deg); }
  /* the chat card's resize grip (top-right corner: drag up / right for a bigger card, double-click = normal) */
  .pet-card .pet-grip { position: absolute; top: 2px; right: auto; left: 2px; width: 16px; height: 16px; cursor: nesw-resize; opacity: .45; touch-action: none; border: 0; padding: 0; color: inherit; background:
    linear-gradient(45deg, transparent 45%, currentColor 45% 52%, transparent 52% 64%, currentColor 64% 71%, transparent 71%); }
  .pet-card .pet-grip:hover { opacity: .9; }
  /* Ranky picked up: stretches into the dash, speed lines behind, then glides home */
  .pet-fly { position: fixed; z-index: 2600; pointer-events: none; transform: translate(-50%, -50%) scale(var(--st, 1), var(--sq, 1)); filter: drop-shadow(0 14px 14px rgba(0,0,0,.25)); transition: transform .08s linear; }
  .pet-fly .pet-lines { position: absolute; top: 18%; bottom: 18%; width: 70%; right: 78%; display: flex; flex-direction: column; justify-content: space-around; opacity: 0; transform: scaleX(var(--dir, 1)); transform-origin: 140% 50%; transition: opacity .12s; }
  .pet-fly .pet-lines i { height: 3px; border-radius: 3px; background: linear-gradient(90deg, transparent, var(--pet-edge)); }
  .pet-fly .pet-lines i:nth-child(2) { margin-left: 25%; } .pet-fly .pet-lines i:nth-child(3) { margin-left: 45%; }
  .pet-fly.fast .pet-lines { opacity: .7; }
  .pet-fly.fast svg { animation: petDash .22s ease-in-out infinite; }
  .pet-fly.home { transition: left .55s cubic-bezier(.34,1.56,.64,1), top .55s cubic-bezier(.34,1.56,.64,1); }
  #sideNav .pet-me.land { animation: petLand .55s cubic-bezier(.3,1.6,.5,1); }
  @keyframes petDash { 0%, 100% { transform: translateY(0); } 50% { transform: translateY(-6%); } }
  @keyframes petLand { 0% { transform: scale(1.18, .78); } 55% { transform: scale(.94, 1.08); } 100% { transform: none; } }
  .pet-fly svg { width: 100%; height: 100%; overflow: visible; }
  .pet-fly .pb { fill: var(--pet-body); } .pet-fly .pe { fill: var(--pet-edge); } .pet-fly .ps { stroke: var(--pet-edge); } .pet-fly .pl { fill: var(--pet-belly); } .pet-fly .pet-drop { display: none; }
  .pet-fly.home { transition: left .5s cubic-bezier(.34,1.56,.64,1), top .5s cubic-bezier(.34,1.56,.64,1), transform .5s; }
  #sideNav .pet-row.away .pet-me { visibility: hidden; }
  /* power-up hair: a soft glow that breathes, a flickering flame, lightning that flashes, sparkles */
  .pet-aura { opacity: .5; filter: blur(2.5px); transform-origin: center; transform-box: fill-box; animation: petAura 1.8s ease-in-out infinite alternate; }
  .pet-aura.flame { opacity: .45; animation-duration: .5s; }
  .pet-bolt { animation: petBolt 1.4s steps(1) infinite; }
  .pet-sparkle { transform-origin: center; transform-box: fill-box; animation: petAura 1.2s ease-in-out infinite alternate; }
  @keyframes petAura { from { transform: scale(.94); opacity: .38; } to { transform: scale(1.05); opacity: .65; } }
  @keyframes petBolt { 0%, 70% { opacity: 0; } 72%, 82% { opacity: 1; } 84% { opacity: 0; } 90% { opacity: .9; } }
  @keyframes petLook { 0%, 100% { transform: translateX(0); } 25% { transform: translateX(-2.2px); } 60% { transform: translateX(2.2px); } }
  @keyframes petMag { 0%, 100% { transform: rotate(0) translate(0, 0); } 50% { transform: rotate(-14deg) translate(-3px, -2px); } }
  .pet-bub .sub { display: block; margin-top: 3px; color: var(--muted, #71717a); font-size: 11px; }
  .pet-row[hidden] { display: none; }
  #sideNav .pet-me { display: block; position: relative; width: var(--pet-size); height: var(--pet-size); padding: 0; border: 0; background: transparent; cursor: pointer; animation: petBob 3s ease-in-out infinite; }
  .pet-me svg { width: var(--pet-size); height: var(--pet-size); overflow: visible; filter: none; }
  .pet-me .eye { transform-origin: center; transform-box: fill-box; animation: petBlink 4.5s infinite; }
  .pet-mw { position: relative; flex: none; }
  .pet-n { position: absolute; top: -2px; right: -4px; min-width: 18px; height: 18px; padding: 0 5px; border-radius: 9px; background: var(--red, #dc2626); color: #fff; font-size: 11px; font-weight: 700; line-height: 18px; text-align: center; }
  .pet-n[hidden] { display: none; }
  #sideNav .pet-me.bounce { animation: petJump .6s ease-out; }
  #sideNav .pet-row:not(.party) .pet-me:has(svg.rk-mv-poses):not(.bounce):not(.land):not([class*="rk-"]) { animation: none; } /* a full-character picture stays still while idle: a moving picture is redrawn soft */
  #sideNav .pet-row.party .pet-me { animation: petJump .7s ease-out 3; }
  .pet-row .pet-z { position: absolute; right: -4px; top: -6px; font-size: 12px; font-weight: 700; color: var(--muted, #71717a); opacity: 0; }
  .pet-row.calm .pet-me:not([class*="rk-"]) *, .pet-row.calm .pet-me:not([class*="rk-"]) { animation-play-state: paused !important; } /* Calm Ranky: still until you play with it (Light Ranky) */
  .pet-row.sleepy .pet-z { animation: petZ 2.4s ease-in infinite; }
  .pet-row .pet-drop { opacity: 0; }
  .pet-row.worried .pet-drop { opacity: 1; animation: petDrop 2s ease-in infinite; }
  .pet-row .pet-conf { position: absolute; inset: -10px; pointer-events: none; }
  .pet-row .pet-conf i { position: absolute; left: 50%; top: 40%; font-style: normal; font-size: 12px; opacity: 0; }
  .pet-row.party .pet-conf i { animation: petConf 1.2s ease-out 2; }
  .pet-card { position: relative; width: var(--pc-w, 288px); max-width: calc(100vw - 24px); margin: 0 0 8px; padding: 0; overflow: hidden; border: 1px solid var(--border, #e4e4e7); border-radius: 16px; background: var(--card, #fff); color: var(--text, #18181b); box-shadow: 0 14px 36px rgba(0,0,0,.18), 0 2px 6px rgba(0,0,0,.06); }
  .pet-card[hidden] { display: none; }
  .pet-card h4 { margin: 0 0 6px; font-size: 13px; }
  /* the card's top: title, then New chat / Saved chats / Save / Full screen (the resize grip sits right of them) */
  .pet-card .pc-hd { display: flex; align-items: center; gap: 8px; padding: 10px 8px 10px 18px; background: color-mix(in srgb, var(--st-brand, #fac724) 13%, var(--card, #fff)); border-bottom: 1px solid var(--border, #e4e4e7); }
  .pet-card .pc-av { flex: none; width: 32px; height: 32px; border-radius: 50%; background: var(--card, #fff); box-shadow: inset 0 0 0 1px var(--border, #e4e4e7); display: grid; place-items: center; overflow: hidden; }
  .pet-card .pc-av svg { width: 30px; height: 30px; margin-top: 4px; } .pet-card .pc-av .pet-drop { display: none; }
  .pet-card .pc-tt { flex: 1; min-width: 0; display: grid; line-height: 1.2; } .pet-card:not(.full) .pc-tt small { display: none; } .pet-card .pc-tt small { font-size: 10.5px; color: var(--muted, #71717a); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .pet-card .pc-hd h4 { margin: 0; font-size: 13.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .pet-card .pc-hb { display: inline-flex; gap: 2px; flex: none; }
  .pet-card .pc-hb button { position: relative; width: 24px; height: 24px; padding: 0; border: 1px solid transparent; border-radius: 6px; background: transparent; color: inherit; font: inherit; font-size: 13px; line-height: 1; cursor: pointer; }
  .pet-card .pc-hb button:hover, .pet-card .pc-hb button[aria-pressed="true"] { border-color: var(--border, #e4e4e7); background: var(--card, #fff); }
  .pet-card .pc-hb button i { position: absolute; top: -4px; right: -4px; min-width: 14px; height: 14px; padding: 0 3px; border-radius: 7px; background: #f59e0b; color: #fff; font: 700 9px/14px system-ui, sans-serif; font-style: normal; }
  
  /* saved chats list */
  .pet-card.sv .qk, .pet-card.sv form, .pet-card.sv .nl, .pet-card.sv .pick { display: none; }
  .pet-card .pick { display: grid; grid-template-columns: repeat(auto-fill, minmax(52px, 1fr)); gap: 4px; padding: 10px 12px; border-bottom: 1px solid var(--border, #e4e4e7); background: rgba(127,127,127,.04); }
  .pet-card .pick[hidden] { display: none !important; }
  /* the card fits the room above Ranky: its header, box and buttons stay put; the chat and the look list shrink and scroll */
  .pet-card:not(.full):not([hidden]) { display: flex; flex-direction: column; max-height: var(--pc-room, 85vh); }
  .pet-card:not(.full) > * { flex-shrink: 0; }
  .pet-card:not(.full) > .chat { flex-shrink: 1; min-height: 60px; }
  .pet-card:not(.full) > .pick { flex-shrink: 1; min-height: 120px; grid-auto-rows: max-content; align-content: start; overflow-y: auto; overflow-x: hidden; overscroll-behavior: contain; }
  .pet-card .pick input[type="checkbox"], .pet-card .pick input[type="radio"] { flex: 0 0 auto; width: 14px; height: 14px; min-width: 14px; padding: 0; margin: 2px 0 0; border: 0; }
  .pet-card .pick .rk-ownmode label { margin: 0; }
  .pet-card .pick .rk-ownform label.rk-ownstep { display: flex; flex-wrap: wrap; justify-content: center; align-items: center; gap: 2px 4px; padding: 2px 0 0; font-size: 10.5px; line-height: 1.15; white-space: normal; text-align: center; }
  .pet-card .pick .rk-ownmode { display: grid; gap: 6px; margin: 0 0 8px; }
  .pet-card .pick .rk-ownmode label { display: grid; grid-template-columns: auto 1fr; column-gap: 8px; align-items: start; padding: 8px 10px; border: 1px solid var(--border, #e4e4e7); border-radius: 10px; cursor: pointer; font-size: 12.5px; font-weight: 400; }
  .pet-card .pick .rk-ownmode label:has(input:checked) { border-color: var(--st-brand, #fac724); background: color-mix(in srgb, var(--st-brand, #fac724) 12%, transparent); }
  .pet-card .pick .rk-ownmode label.off { opacity: .55; cursor: default; }
  .pet-card .pick .rk-ownmode input { margin: 2px 0 0; grid-row: span 2; }
  .pet-card .pick .rk-ownmode small { grid-column: 2; font-size: 11.5px; opacity: .8; white-space: normal; }
  .pet-card .pick button { min-width: 0; overflow: hidden; display: flex; flex-direction: column; align-items: center; gap: 1px; padding: 6px 0 3px; border: 1px solid var(--border, #e4e4e7); border-radius: 8px; background: transparent; cursor: pointer; color: inherit; }
  .pet-card .pick button[aria-pressed="true"] { border-color: var(--st-brand, #fac724); background: color-mix(in srgb, var(--st-brand, #fac724) 16%, transparent); }
  .pet-card .pick svg { width: 30px; height: 30px; overflow: visible; }
  .pet-card .pick .rk-ownpick { width: 34px; height: 34px; object-fit: contain; }
  .pet-card .pick [data-pin] { position: relative; }
  .pet-card .rk-ownq { width: 100%; box-sizing: border-box; margin: 4px 0 6px; padding: 5px 9px; border: 1px solid var(--border, #e4e4e7); border-radius: 8px; font-size: 12px; }
  .pet-card .rk-ownit[hidden], .pet-card .rk-owngrp[hidden] { display: none; }
  .pet-card .rk-listname { display: inline-flex; gap: 6px; }
  .pet-card .rk-share { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin: 8px 0; }
  .pet-card .rk-pmake { margin: 8px 0; font-size: 12px; }
  .pet-card .rk-pmimg { display: block; max-width: 100%; margin: 6px 0; border-radius: 6px; }
  .pet-card .rk-share button, .pet-card .rk-linkimp button, .pet-card .rk-pmform > button, .pet-card .rk-pmout button { padding: 5px 12px; font-size: 12px; font-weight: 600; border: 1px solid color-mix(in srgb, var(--text, #18181b) 35%, transparent); border-radius: 8px; background: var(--card, #fff); color: var(--text, #18181b); cursor: pointer; line-height: 1.3; flex: none; }
  .pet-card .rk-share button:hover, .pet-card .rk-linkimp button:hover, .pet-card .rk-pmform > button:hover, .pet-card .rk-pmout button:hover { background: color-mix(in srgb, var(--st-brand, #fac724) 22%, var(--card, #fff)); }
  .pet-card .rk-pmform > button[data-pmgo] { background: #f5c518; border-color: #e0b000; color: #3a2a00; align-self: flex-start; }
  .pet-card .rk-pmbox { position: relative; }
  .pet-card .rk-pmbox .rk-pmcopy { position: absolute; top: 6px; right: 18px; z-index: 1; }
  .pet-card .rk-pmout input[data-pmmodel] { flex: 1; min-width: 220px; font-size: 12px; padding: 4px 8px; }
  .pet-card .rk-btnmsg { font-size: 12px; font-weight: 600; margin-left: 8px; color: var(--text, #18181b); align-self: center; }
  .pet-card .rk-syncmsg { font-size: 12px; font-weight: 600; margin-left: 6px; }
  .pet-card .rk-cutas { display: flex; gap: 6px; align-items: center; font-size: 12px; margin: 6px 0; }
  .pet-card .rk-cutas select { max-width: 100%; min-width: 0; flex: 1; }
  .pet-card .rk-pmake summary { cursor: pointer; font-weight: 600; }
  .pet-card .rk-pmform { display: flex; flex-direction: column; gap: 6px; margin-top: 6px; }
  .pet-card .rk-pmform button { align-self: flex-start; }
  .pet-card .rk-pmout pre { white-space: pre-wrap; max-height: 180px; overflow: auto; font-size: 11px; background: rgba(0,0,0,.04); padding: 6px; border-radius: 6px; margin: 4px 0 0; }
  .pet-card .rk-teamhow { flex-basis: 100%; font-size: 12px; }
  .pet-card .rk-teamhow ol { margin: 4px 0 0 18px; padding: 0; }
  .pet-card .rk-linkimp { display: inline-flex; gap: 6px; flex: 1; min-width: 240px; }
  .pet-card .rk-linkimp input { flex: 1; min-width: 0; }
  .pet-card .rk-had { font-style: normal; font-size: 10.5px; color: var(--muted, #71717a); }
  .pet-card .rk-owngrp .rk-setuse { display: inline-flex; align-items: center; gap: 5px; margin-left: 12px; padding: 2px 10px; border: 1px solid var(--border, #d4d4d8); border-radius: 999px; font-size: 11.5px; font-weight: 500; cursor: pointer; vertical-align: middle; }
  .pet-card .rk-owngrp .rk-setuse:has(input:checked) { border-color: var(--st-brand, #e0a800); background: color-mix(in srgb, var(--st-brand, #fac724) 16%, transparent); }
  .pet-card .rk-ctl .rk-hint { flex-basis: 100%; font-size: 11px; color: var(--muted, #71717a); margin: 0; }
  .pet-card .rk-panel { display: grid; gap: 0; margin: 8px 0; border: 1px solid var(--border, #e4e4e7); border-radius: 10px; background: var(--card, #fff); overflow: hidden; }
  .pet-card .rk-row { display: grid; grid-template-columns: 108px 1fr; align-items: center; gap: 10px; padding: 8px 12px; }
  .pet-card .rk-row + .rk-row { border-top: 1px solid var(--border, #e4e4e7); }
  .pet-card .rk-lbl { font-size: 12px; font-weight: 600; color: var(--muted, #52525b); }
  .pet-card .rk-ctl { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; min-width: 0; }
  .pet-card .pick .rk-ctl select, .pet-card .pick .rk-ctl button, .pet-card .pick .rk-ctl input[type=text] { height: 30px; box-sizing: border-box; font-size: 12.5px; padding: 0 10px; margin: 0; border: 1px solid var(--border, #d4d4d8); border-radius: 8px; background: var(--card, #fff); color: inherit; width: auto; max-width: 100%; cursor: pointer; }
  .pet-card .pick .rk-ctl button { display: inline-flex; align-items: center; justify-content: center; line-height: 1; white-space: nowrap; }
  .pet-card .pick .rk-ownmode label { align-content: start; } .pet-card .pick .rk-ownmode label > small { grid-column: 2; margin: 2px 0 0; }
  .pet-card .pick .rk-ctl button.pri { background: var(--st-brand, #fac724); border-color: var(--st-brand, #fac724); color: #3a2a00; font-weight: 600; }
  .pet-card .pick .rk-ctl button:hover { filter: brightness(.96); }
  .pet-card .rk-chip { display: inline-flex; align-items: center; gap: 5px; height: 30px; padding: 0 10px; border: 1px solid var(--border, #d4d4d8); border-radius: 999px; font-size: 12px; font-weight: 400; margin: 0; cursor: pointer; }
  .pet-card .rk-chip:has(input:checked) { border-color: var(--st-brand, #e0a800); background: color-mix(in srgb, var(--st-brand, #fac724) 14%, transparent); }
  @media (max-width: 520px) { .pet-card .rk-row { grid-template-columns: 1fr; gap: 4px; } }
  .pet-card:not(.full) .rk-row { grid-template-columns: 1fr; gap: 4px; }
  .pet-card.full .rk-ownmode { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; } .pet-card .rk-lists input { font-size: 12px; padding: 3px 7px; border: 1px solid var(--border, #e4e4e7); border-radius: 6px; }
  .pet-card .rk-moves label { display: inline-flex; align-items: center; gap: 3px; font-size: 11px; font-weight: 400; margin: 0; }
  .pet-card .pick [data-pin].turn { border: 2px dashed var(--st-brand, #e0a800); }
  .pet-card .pick [data-pin].turn::after, .pet-card .pick .rk-ownit.turn::after { content: attr(data-turn); position: absolute; top: 3px; right: 3px; min-width: 17px; padding: 0 3px; box-sizing: border-box; height: 17px; border-radius: 50%; display: flex; align-items: center; justify-content: center; font-size: 11px; font-weight: 700; background: var(--st-brand, #fac724); color: #3a2a00; }
  .pet-card .pick .rk-ownit { position: relative; }
  .pet-card .pick .rk-ownit.turn:not(.on) { border: 2px dashed var(--st-brand, #e0a800); }
  .pet-card .rk-ownlist.dragging { user-select: none; cursor: copy; }
  .pet-card .rk-ownhelp { font-size: 11.5px; line-height: 1.45; padding: 7px 9px; margin: 6px 0; border-radius: 8px; background: color-mix(in srgb, var(--st-brand, #fac724) 10%, transparent); }
  .pet-card .rk-ownhelp .rk-ownnow { display: block; margin-top: 4px; }
  .pet-card .pick .rk-ownit span button[data-ownpin].on { color: var(--st-brand, #e0a800); }
  .pet-card .pick .rk-ownplus { font-size: 20px; line-height: 34px; height: 34px; font-weight: 400; }
  .pet-card .rk-ownform { grid-column: 1 / -1; display: flex; flex-direction: column; gap: 6px; padding-top: 6px; }
  .pet-card .rk-ownform[hidden] { display: none; }
  .pet-card .pick .rk-ownform small { white-space: normal; text-overflow: clip; font-size: 11px; opacity: .8; }
  .pet-card .rk-ownform textarea { width: 100%; box-sizing: border-box; font: 11px ui-monospace, monospace; resize: vertical; }
  .pet-card .rk-ownbtns { display: flex; gap: 6px; align-items: center; justify-content: flex-end; flex-wrap: wrap; }
  .pet-card .rk-ownbtns .rk-ownmsg { flex: 1; font-size: 11px; color: var(--danger, #dc2626); }
  .pet-card .pick .rk-ownbtns button, .pet-card .pick .rk-ownform label { flex-direction: row; padding: 4px 10px; font-size: 12px; }
  .pet-card .rk-ownlist { display: grid; grid-template-columns: repeat(auto-fill, minmax(84px, 1fr)); gap: 6px; }
  .pet-card.full .rk-ownlist, .pet-card.full .rk-sheet .rk-ownlist { grid-template-columns: repeat(auto-fill, minmax(128px, 1fr)); gap: 8px; }
  .pet-card.full .pick .rk-ownit img { width: 112px; height: 112px; }
  .pet-card.full .pick .rk-ownit { font-size: 12px; }
  .pet-card .rk-owngrp { grid-column: 1 / -1; font-size: 11px; margin: 4px 0 0; }
  .pet-card .rk-owntick { display: flex; flex-wrap: wrap; gap: 4px; align-items: center; margin: 2px 0 4px; }
  .pet-card .pick .rk-owntick select, .pet-card .pick .rk-owntick button { font-size: 11px; padding: 2px 6px; }
  .pet-card .pick .rk-ownmode select, .pet-card .pick .rk-owntick select { width: auto; max-width: 100%; display: inline-block; font-size: 11px; padding: 0 2px; margin: 0 2px; }
  .pet-card .pick .rk-ownform small.rk-ownmv { white-space: nowrap; font-size: 10px; }
  .pet-card .pick .rk-ownstep { display: flex; align-items: center; gap: 2px; font-size: 10px; }
  .pet-card .pick .rk-ownit select { width: 100%; max-width: 64px; font-size: 10px; padding: 0; border-radius: 4px; }
  .pet-card .pick .rk-ownit { display: flex; flex-direction: column; align-items: center; gap: 1px; border: 1px solid var(--border, #e4e4e7); border-radius: 8px; padding: 3px 2px; }
  .pet-card .pick .rk-ownit.on { border-color: var(--st-brand, #fac724); background: color-mix(in srgb, var(--st-brand, #fac724) 16%, transparent); }
  .pet-card .pick .rk-ownit > button { border: 0; padding: 0; background: none; }
  .pet-card .pick .rk-ownit img { width: 72px; height: 72px; object-fit: contain; display: block; }
  .pet-card .pick .rk-ownit span { display: flex; gap: 4px; justify-content: center; margin: 2px 0; }
  .pet-card .pick .rk-ownit span button { border: 1px solid var(--border, #e4e4e7); border-radius: 6px; padding: 0; width: 26px; height: 24px; font-size: 13px; line-height: 1; background: var(--card, #fff); min-width: 0; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; }
  .pet-card .pick .rk-ownit span button[data-ownpin] { font-size: 17px; }
  .pet-card .pick .rk-ownit span button:hover { border-color: var(--st-brand, #e0a800); }
  .pet-card.full .pick .rk-ownit span button { width: 32px; height: 28px; font-size: 15px; } .pet-card.full .pick .rk-ownit span button[data-ownpin] { font-size: 20px; }
  .pet-card .pick .rk-ownday { display: flex; gap: 6px; align-items: flex-start; font-size: 11.5px; font-weight: 400; margin: 2px 0; }
  .pet-card .pick .rk-ownday input { flex: 0 0 auto; width: 14px; height: 14px; margin: 1px 0 0; }
  .pet-card .rk-sheet { display: flex; flex-direction: column; gap: 6px; border: 1px dashed var(--border, #e4e4e7); border-radius: 8px; padding: 6px; }
  .pet-card .pick .rk-sheet label.rk-ownit { cursor: pointer; font-weight: 400; margin: 0; }
  .pet-card .rk-sheet label.rk-ownit { display: flex; flex-direction: column; align-items: center; text-align: center; }
  .pet-card .pick .rk-sheet label.rk-ownit small, .pet-card .rk-sheet label.rk-ownit small { display: flex; align-items: center; justify-content: center; gap: 3px; flex-wrap: wrap; line-height: 1.2; }
  .pet-card .pick button[data-ownx].sure { border-color: #dc2626; color: #dc2626; }
  .pet-card .pick small { font-size: 10px; opacity: .75; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 100%; }
  .pet-card .pick .pet-drop { display: none; }
  .pet-card .sv-h { display: flex; align-items: center; gap: 8px; margin-bottom: 4px; }
  .pet-card .sv-all { margin-left: auto; padding: 2px 8px; border: 1px solid var(--border, #e4e4e7); border-radius: 8px; background: transparent; color: var(--red, #dc2626); font-size: 11.5px; cursor: pointer; }
  .pet-card .sv-back { padding: 2px 8px; border: 1px solid var(--border, #e4e4e7); border-radius: 999px; background: transparent; color: inherit; font: inherit; font-size: 11.5px; cursor: pointer; }
  .pet-card .sv-row { display: flex; align-items: stretch; gap: 4px; }
  .pet-card .sv-open { flex: 1; min-width: 0; display: grid; text-align: left; gap: 1px; padding: 6px 8px; border: 1px solid var(--border, #e4e4e7); border-radius: 8px; background: transparent; color: inherit; font: inherit; font-size: 12px; cursor: pointer; }
  .pet-card .sv-open:hover { background: rgba(245,158,11,.1); }
  .pet-card .sv-open span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; }
  .pet-card .sv-open small { color: var(--muted, #71717a); font-size: 10.5px; }
  .pet-card .sv-del { flex: none; width: 26px; border: 1px solid transparent; border-radius: 8px; background: transparent; color: var(--muted, #71717a); font-size: 15px; cursor: pointer; }
  .pet-card .sv-del:hover { border-color: #fca5a5; color: #dc2626; }
  .pet-card .sv-none { color: var(--muted, #71717a); padding: 8px 2px; }
  /* full screen: the card fills the window, the chat takes the height */
  /* full screen: a centred reading column like a chat app - header on top, messages fill the middle,
     the box to type in at the bottom; the look picker and the small links stay out of the way */
  .pet-card.full { position: fixed; inset: 28px max(28px, calc((100vw - 980px) / 2)); width: auto !important; max-width: none; z-index: 2400; display: flex; flex-direction: column; padding: 0; overflow: hidden; border-radius: 16px; box-shadow: 0 30px 80px rgba(0,0,0,.35), 0 0 0 100vmax rgba(15,18,30,.45); }
  .pet-card.full > * { margin-left: 0; margin-right: 0; }
  .pet-card.full > .pc-hd { margin: 0; padding: 14px 20px; } .pet-card.full .pc-av { width: 40px; height: 40px; } .pet-card.full .pc-av svg { width: 38px; height: 38px; } .pet-card.full .pc-tt small { font-size: 12px; }
  .pet-card.full .pc-hd h4 { font-size: 16px; }
  .pet-card.full .pc-hb { gap: 6px; }
  .pet-card.full .pc-hb button { width: 34px; height: 34px; font-size: 16px; border-color: var(--border, #e4e4e7); border-radius: 9px; }
  .pet-card.full .chat { flex: 1; max-height: none; min-height: 0; margin: 0; padding: 20px 24px; gap: 10px; }
  .pet-card.full .msg { max-width: min(78%, 640px); padding: 9px 13px; border-radius: 14px; font-size: 14px; line-height: 1.55; }
  .pet-card.full .qk { padding: 12px 24px 0; margin: 0; border-top: 1px solid var(--border, #e4e4e7); flex-wrap: wrap; mask-image: none; }
  .pet-card.full .qk button { font-size: 12.5px; padding: 5px 11px; }
  .pet-card.full form { padding: 10px 24px 6px; margin: 0; gap: 8px; }
  .pet-card.full input { padding: 12px 18px; font-size: 14px; border-radius: 999px; }
  .pet-card.full .go { width: 44px; height: 44px; font-size: 17px; border-radius: 50%; }
  .pet-card.full .nl { padding: 4px 24px 0; margin: 0; flex-direction: row; flex-wrap: wrap; }
  .pet-card.full .nl button { font-size: 12px; }
  .pet-card.full .pick { grid-auto-rows: max-content; align-content: start; flex: 0 1 auto; min-height: 140px; max-height: 64vh; overflow-y: auto; overscroll-behavior: contain; }
  .pet-card.full .pet-grip { display: none; } .pet-card.full .pick { padding: 12px 24px; grid-template-columns: repeat(auto-fill, minmax(76px, 1fr)); gap: 8px; } .pet-card.full .pick svg { width: 40px; height: 40px; }
  .pet-card.full .ft { padding: 6px 24px 14px; gap: 16px; } .pet-card.full .ft button { font-size: 12.5px; }
  .pet-card.cards:not(.full) { width: min(var(--pc-w, 400px), calc(100vw - 80px)); } .pet-card.cards:not(.full) .chat { max-height: max(var(--pc-h, 0px), min(520px, 58vh)); }
  .pet-card.full.sv .chat { padding-top: 16px; }
  /* full screen: one readable column in the middle */
  .pet-card.full .chat, .pet-card.full .qk, .pet-card.full form, .pet-card.full .nl, .pet-card.full .ft { padding-left: max(24px, calc((100% - 780px) / 2)) !important; padding-right: max(24px, calc((100% - 780px) / 2)) !important; }
  .pet-card.full .qk { border-top: 0; padding-top: 14px !important; } .pet-card.full .ft { border-top: 1px solid var(--border, #e4e4e7); padding-top: 10px; }
  .pet-card.full .sv-row { max-width: 720px; }
  .pet-card.full .sv-open { padding: 10px 12px; font-size: 13.5px; }
  .pet-card form { display: flex; align-items: center; gap: 6px; margin: 0; padding: 8px 12px 6px; }
  .pet-card input { flex: 1; min-width: 0; padding: 8px 13px; border: 1px solid var(--border, #d4d4d8); border-radius: 999px; background: rgba(127,127,127,.06); color: inherit; font: inherit; outline: none; }
  .pet-card input:focus { border-color: var(--st-brand, #f59e0b); background: var(--card, #fff); box-shadow: 0 0 0 3px color-mix(in srgb, var(--st-brand, #f59e0b) 22%, transparent); }
  .pet-card .go { flex: none; width: 34px; height: 34px; padding: 0; border: 0; border-radius: 50%; background: var(--st-brand, #f59e0b); color: var(--st-on-brand, #fff); font-size: 14px; cursor: pointer; transition: transform .12s; } .pet-card .go:hover { transform: scale(1.07); }
  .pet-card .chat { display: flex; flex-direction: column; gap: 6px; max-height: var(--pc-h, 230px); overflow-y: auto; margin: 0; padding: 12px; }
  .pet-card .chat[hidden] { display: none; }
  .pet-card .msg { max-width: 86%; padding: 7px 11px; border-radius: 14px; font-size: 12.5px; line-height: 1.45; white-space: pre-wrap; overflow-wrap: anywhere; }
  .pet-card .msg.me { align-self: flex-end; background: var(--st-brand, #f59e0b); color: var(--st-on-brand, #fff); border-bottom-right-radius: 4px; }
  .pet-card .msg.rk { align-self: flex-start; background: rgba(127,127,127,.11); border-bottom-left-radius: 4px; }
  .pet-card .msg.wait { opacity: .7; font-style: italic; }
  .pet-card .msg .og { display: block; margin-top: 5px; padding: 3px 8px; border: 1px solid var(--border, #d4d4d8); border-radius: 7px; background: var(--card, #fff); color: inherit; font: inherit; font-weight: 600; cursor: pointer; text-align: left; }
  .pet-card .qk { display: flex; flex-wrap: nowrap; gap: 5px; margin: 0; padding: 8px 12px 0; overflow-x: auto; scrollbar-width: none; mask-image: linear-gradient(90deg, #000 85%, transparent); }
  .pet-card .qk::-webkit-scrollbar { display: none; }
  .pet-card .qk button { flex: none; white-space: nowrap; padding: 4px 10px; border: 1px solid var(--border, #e4e4e7); border-radius: 999px; background: transparent; color: inherit; font: inherit; font-size: 11.5px; cursor: pointer; }
  .pet-card .qk button:hover, .pet-card .msg .og:hover { background: rgba(245,158,11,.12); }
  .pet-card .nl { display: flex; flex-direction: column; gap: 4px; margin: 0; padding: 4px 12px 0; } .pet-card .nl:empty { display: none; }
  .pet-card .nl button { text-align: left; padding: 5px 7px; border: 1px solid var(--border, #e4e4e7); border-radius: 8px; background: transparent; color: inherit; font: inherit; cursor: pointer; }
  .pet-card .nl button:hover { background: rgba(245,158,11,.1); }
  .pet-card .nl .nl-sum { border: 0; padding: 2px 4px; font-size: 12px; opacity: .75; align-self: flex-start; } .pet-card .nl .nl-sum:hover { opacity: 1; background: transparent; }
  .pet-card .ok { color: var(--muted, #71717a); }
  .pet-card .ft { display: flex; align-items: center; gap: 12px; padding: 6px 12px 10px; border-top: 1px solid var(--border, #e4e4e7); margin-top: 8px; } .pet-card .ft span { flex: 1; }
  .pet-card .pc-hb button { display: inline-grid; place-items: center; color: var(--muted, #71717a); } .pet-card .pc-hb button:hover { color: var(--text, #18181b); }
  .pet-card .pc-hb .pc-sep { width: 1px; height: 16px; margin: 0 3px; align-self: center; background: var(--border, #e4e4e7); }
  .pet-card .pc-hb .pc-x:hover { color: var(--red, #dc2626); }
  .pet-card .qk { flex-wrap: wrap !important; overflow: visible !important; mask-image: none !important; -webkit-mask-image: none !important; padding-top: 10px !important; }
  .pet-card .mic { flex: none; display: inline-grid; place-items: center; width: 34px; height: 34px; padding: 0; border: 1px solid var(--border, #d4d4d8); border-radius: 50%; background: transparent; color: var(--muted, #71717a); cursor: pointer; }
  .pet-card .atts { display: flex; flex-wrap: wrap; gap: 6px; padding: 6px 12px 0; }
  .pet-card .atts span { display: inline-flex; align-items: center; gap: 4px; max-width: 160px; padding: 2px 4px 2px 6px; border: 1px solid var(--border, #e4e4e7); border-radius: 8px; font-size: 11px; }
  .pet-card .atts img { width: 28px; height: 28px; object-fit: cover; border-radius: 4px; }
  .pet-card .atts em { font-style: normal; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .pet-card .atts button { border: 0; background: none; color: inherit; cursor: pointer; font-size: 14px; line-height: 1; padding: 0 2px; }
  .pet-card .mic:hover { color: var(--text, #18181b); border-color: var(--st-brand, #f59e0b); }
  .pet-card .go { display: inline-grid; place-items: center; }
  .pet-card.full .mic { width: 44px; height: 44px; }
  .pet-card .mic.on { border-color: #dc2626; background: rgba(220,38,38,.12); animation: petMic 1.2s ease-in-out infinite; }
  @keyframes petMic { 0%, 100% { box-shadow: 0 0 0 0 rgba(220,38,38,.35); } 50% { box-shadow: 0 0 0 6px rgba(220,38,38,0); } }
  .pet-card .chat { gap: 8px; padding: 14px 14px 10px; } .pet-card .nl { padding: 8px 12px 0; gap: 6px; }
  .pet-card .ft button { display: inline-flex; align-items: center; gap: 4px; } .pet-card .ft svg { width: 13px; height: 13px; }
  .pet-card .ft button[aria-pressed="true"] { color: var(--text, #18181b); font-weight: 600; }
  .pet-card .ft button { padding: 0; border: 0; background: transparent; color: var(--muted, #71717a); font: inherit; font-size: 11px; cursor: pointer; } .pet-card .ft button:hover { color: var(--text, #18181b); text-decoration: underline; }
  .pet-me .tail { transform-origin: 45px 47px; transform-box: view-box; animation: petWag 1.8s ease-in-out infinite; }
  .pet-row.sleepy .pet-me .tail { animation: none; }
  .pet-row.party .pet-me .tail { animation-duration: .5s; }
  @keyframes petWag { 0%, 100% { transform: rotate(-7deg); } 50% { transform: rotate(9deg); } }
  @keyframes petBob { 0%, 100% { transform: translateY(0); } 50% { transform: translateY(-3px); } }
  @keyframes petBlink { 0%, 92%, 100% { transform: scaleY(1); } 95% { transform: scaleY(.1); } }
  @keyframes petJump { 0% { transform: translateY(0); } 35% { transform: translateY(-16px) scale(.96, 1.05); } 70% { transform: translateY(0) scale(1.05, .95); } 100% { transform: none; } }
  @keyframes petPop { from { transform: scale(.85); opacity: 0; } to { transform: none; opacity: 1; } }
  @keyframes petZ { 0% { opacity: 0; transform: translate(0, 0); } 30% { opacity: 1; } 100% { opacity: 0; transform: translate(8px, -16px); } }
  @keyframes petDrop { 0% { transform: translateY(0); opacity: 1; } 100% { transform: translateY(6px); opacity: 0; } }
  @keyframes petConf { 0% { opacity: 1; transform: translate(-50%, 0); } 100% { opacity: 0; transform: translate(calc(-50% + var(--dx)), -34px); } }
  html.st-rail:not(.st-hovering) .pet-row { --pet-size: 40px; flex-direction: row; padding: 8px 0; justify-content: center; background: none; border-color: transparent; }
  html.st-rail:not(.st-hovering) .pet-bub { display: none; }
  html.st-rail:not(.st-hovering) #sideNav .pet-me, html.st-rail:not(.st-hovering) .pet-me svg { width: 40px; height: 40px; }
  @media (max-width: 820px) { .pet-row, .pet { display: none !important; } } /* the sidebar turns into a top bar there */`;
  document.head.appendChild(css);
  const Voice = (() => {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    let rec = null;
    const clean = (t) => String(t || "").replace(/[*_#`>]|https?:\/\/\S+/g, " ").replace(/[\u{1F300}-\u{1FAFF}\u2600-\u27BF]/gu, "").slice(0, 1200);
    return {
      canSpeak: true, canHear: !!SR,
      on: () => !!(G.settings && G.settings.rankyVoice), // General › Ranky › Ranky's voice (the desktop Ranky follows it too)
      set: (v) => { G.settings = { ...(G.settings || {}), rankyVoice: !!v }; try { chrome.runtime.sendMessage({ type: "SET_SETTINGS", patch: { rankyVoice: !!v } }, () => void chrome.runtime.lastError); } catch (e) {} },
      say(t) { try { chrome.runtime.sendMessage({ type: "RANKY_SPEAK", text: clean(t) }, () => void chrome.runtime.lastError); } catch (e) {} },
      stop() { try { chrome.runtime.sendMessage({ type: "RANKY_SPEAK", stop: true }, () => void chrome.runtime.lastError); } catch (e) {} },
      hear(onText, onEnd) {
        if (!SR) return onEnd("Voice input needs Chrome's speech recognition, which this browser doesn't have.");
        try { rec = new SR(); } catch (e) { return onEnd("Voice input couldn't start."); }
        rec.lang = (G.settings && G.settings.rankyLang) || navigator.language || "en-US"; rec.interimResults = true; rec.maxAlternatives = 1;
        let said = "", err = "";
        rec.onresult = (e) => { said = Array.from(e.results).map((r) => r[0].transcript).join(""); onText(said, e.results[e.results.length - 1].isFinal); };
        rec.onerror = (e) => { err = e.error === "not-allowed" || e.error === "service-not-allowed" ? "I can't hear you yet: allow the microphone for this page (the camera/mic icon in the address bar), then press 🎤 again." : e.error === "no-speech" ? "I didn't hear anything. Press 🎤 and speak." : e.error === "network" ? "Voice input needs an internet connection (Chrome sends the audio to Google to turn it into text)." : e.error === "aborted" ? "" : "Voice input stopped (" + e.error + ")."; };
        rec.onend = () => { rec = null; onEnd(err); };
        try { rec.start(); } catch (e) { rec = null; onEnd("Voice input couldn't start."); }
      },
      stopHear() { if (rec) try { rec.stop(); } catch (e) {} },
    };
  })();
  const trickCss = document.createElement("style"); trickCss.textContent = window.PcmRankyArt.css; document.head.appendChild(trickCss); // tricks + glancing eyes + the no-logo switch
  // A trick (jump, wave, dance): a random one, or the one named.
  let trickT = 0;
  function trick(name) {
    const k = name || pick(Object.keys(TRICKS));
    for (const t of Object.keys(TRICKS)) me.classList.remove("rk-" + t);
    void me.offsetWidth; me.classList.add("rk-" + k);
    const mv = k === "special" ? moveMs() : TRICKS[k]; me.style.setProperty("--rk-mvs", moveMs() / 1000 + "s");
    clearTimeout(trickT); trickT = setTimeout(() => me.classList.remove("rk-" + k), mv);
    return k;
  }

  // Your own looks (＋ My own): any number of pictures in "petOwnLook" {list, byDay, pick}, this computer only. With byDay the
  // look steps up with the day: the first at 0h, the last when today's tracked time reaches the target (else the estimate).
  const OK_SRC = /^data:image\/(png|gif|webp|jpeg|svg\+xml)[;,]/;
  let deskSyncMsg = ""; // Sync desktop Ranky now: its progress, shown next to the button
  const deskSyncSay = (t) => { deskSyncMsg = t; document.querySelectorAll(".pet-card .rk-syncmsg").forEach((e) => { e.textContent = t; }); };
  try { chrome.storage.onChanged.addListener((ch, area) => { const v = area === "local" && ch.deskSyncProgress && ch.deskSyncProgress.newValue; if (v && !v.done) deskSyncSay("Desktop has " + v.have + " of " + v.total + " looks\u2026"); }); } catch (e) {}
  let pmImg = []; // hidden test: pictures NVIDIA made from the sheet prompts
  let sheetAs = -1; // Split a sheet of looks: index into the remembered prompt sheets, -1 = a plain sheet
  const nvMax = {}; // a model's prompt limit, learned from its first "too long" answer
  let nvLive = [], nvChecked = false, nvChecking = false; // NVIDIA picture models that answer this key (checked once per page)
  const NV_TRY = ["black-forest-labs/flux-3-image-klein", "black-forest-labs/flux.2-klein-4b", "black-forest-labs/flux.1-dev", "black-forest-labs/flux.1-schnell", "black-forest-labs/flux.1-kontext-dev", "stabilityai/stable-diffusion-3-medium", "stabilityai/stable-diffusion-xl"]; // shortcut: a fixed list of names to try; add new ones here when NVIDIA publishes them
  // Your NVIDIA key, whether it is the AI in use or a saved backup.
  const nvOwn = (o) => { const b = o && [o.base, ...Object.keys(o.saved || {})].find((x) => /nvidia/i.test(String(x || ""))); const s = b && (b === o.base ? o : o.saved[b]); return s && s.key ? s : null; };
  async function nvCheck() { if (nvChecked || nvChecking) return; nvChecking = true; try { const o = nvOwn((await chrome.storage.local.get("aiOwn")).aiOwn); if (!o) return;
      const ok = await Promise.all(NV_TRY.map((m) => fetch("https://ai.api.nvidia.com/v1/genai/" + m, { method: "POST", headers: { Authorization: "Bearer " + o.key, "Content-Type": "application/json" }, body: "{}" }).then((r) => r.status === 422 || r.ok, () => false))); // an empty request: a live model answers "prompt missing", a retired one 410, an unknown one 404
      nvLive = NV_TRY.filter((m, k) => ok[k]); } finally { nvChecked = true; nvChecking = false; paintCard(); } }
  let pmBusy = false, ownMsgAt = "", pmTick = 0, ownMsgT = "", ownMsgTo = 0, lastSwitchAt = 0, teamPackAskAt = 0, pmOpen = false, pmSeries = "", pmChars = "", pmOut = [];
  // Look prompt maker: the AI only fills facts (as JSON); the sheet wording is fixed here, the same layout Split a sheet of looks reads
  const pmSheet = (series, rows) => "Character sheet, 4 columns x " + rows.length + (rows.length === 1 ? " row = " : " rows = ") + rows.length * 4 + " figures. Each ROW is ONE character from " + series + ", drawn as a cute chibi figure (about 2.5 heads tall) in the " + series + " art style: bold black ink outlines, flat cel shading, bright saturated colours, expressive faces. Every figure has exactly TWO arms and TWO legs, ONE head, ONE body, full body visible, same size, centred in its cell. The 4 figures in a row are the SAME character in 4 poses, left to right: idle, wind-up, attack, power-up. No writing, numbers or logos on any clothing.\n\n"
    + rows.map((c, i) => "ROW " + (i + 1) + " - " + c.name + ": " + c.look + (/green/i.test(c.look) ? " (draw every green part in a dark teal or olive green, never bright green)" : "") + "\n 1 idle: " + c.idle + " 2 wind-up: " + c.windup + " 3 attack: " + c.attack + " 4 power-up: " + c.power).join("\n\n")
    + "\n\nBackground: one flat, pure green colour #00FF00 filling the whole image. Nothing on the characters or their effects is bright green (dark or muted greens are fine). No gradient, no floor, no ground shadow, no glow or smoke spilling onto the background. Effects and auras have hard cel-shaded edges and stay close to the figure, never touching another cell. Wide empty green gaps between all figures. No text, no letters, no numbers, no borders, no extra characters. High resolution, clean sharp lines.";
  const pmShort = (t, max) => { const head = t.match(/from (.+?), drawn/), rows = [...t.matchAll(/ROW (\d+) - ([^:]+): ([^\n]*)/g)];
    const pre = "Chibi character sheet, 4 columns x " + rows.length + " rows, " + (head ? head[1] + " style, " : "") + "bold outlines, flat cel shading. Each row is one character in 4 poses: idle, wind-up, attack, power-up. ", post = " Flat pure green #00FF00 background, wide gaps, no text.";
    const room = Math.max(40, Math.floor((max - pre.length - post.length) / Math.max(1, rows.length)) - 12);
    return (pre + rows.map((r) => "Row " + r[1] + " " + r[2] + ": " + r[3].replace(/\.\s*$/, "").slice(0, room) + ".").join(" ") + post).slice(0, max); };
  const moveMs = () => [900, 1500, 2500, 4000].includes(Number((G.settings || {}).petMoveMs)) ? Number(G.settings.petMoveMs) : 4000; // Move speed (Very slow unless chosen)
  const ownNowInner = () => { const o = ownSet(G), n = o.list.length, cur = ownIdx(G), tn = !o.byDay && o.turns > 0 && n > 1, marked = o.list.filter((x) => x.day).length, nm = cur >= 0 && o.list[cur] ? String(o.list[cur].name || "look " + (cur + 1)) : "", p = (o.turns || 1) * 60000, left = Math.max(1, Math.ceil((p - (Date.now() % p)) / 1000));
    return "Now: <b>" + esc(nm) + "</b> \u00b7 " + (tn ? "next switch in " + (left < 60 ? left + " sec" : Math.ceil(left / 60) + " min") : "changes as your tracked time grows") + " \u00b7 " + (marked ? marked + " looks marked" : "none marked, so all " + n + " take part"); };
  const ownKey = (x) => (x.set || "") + "|" + (x.name || "");
  const ownSet = (g) => { const o = (g && g.petOwnLook) || {}, list = (Array.isArray(o.list) ? o.list : o.src ? [{ src: o.src, name: o.name }] : []).filter((x) => x && PA.isPic(String(x.src))); return { list, byDay: !!o.byDay, turnsMove: !!o.turnsMove, lists: Array.isArray(o.lists) ? o.lists.slice(0, 30) : [], listOn: Number.isInteger(o.listOn) && o.listOn >= 0 && Array.isArray(o.lists) && o.listOn < Math.min(30, o.lists.length) ? o.listOn : -1, turns: Math.max(0, Math.min(240, Number(o.turns) || 0)), pick: Math.min(Math.max(0, Number(o.pick) || 0), Math.max(0, list.length - 1)) }; };
  const dayGoal = (g) => { const st = (g && g.clickupState) || {}; return Number(st.targetMs) || Number(st.estimateMs) || 0; };
  const ownIdx = (g) => ownIdxArt((g && g.petOwnLook) || {}, g && g.clickupState);
  const ownSrc = (g) => { const i = ownIdx(g); return i < 0 ? "" : String(ownSet(g).list[i].src); };
  // Only the look Ranky wears (and the next one) has its pictures loaded; the small copies are for the Tracker only.
  const worn = new Map(); let lastWorn = null;
  const wear = (it, soon) => { if (!it) return null; const bare = Object.assign({}, it, { small: "", smallPoses: null, smallBody: "", smallAura: "", mini: "" }), refs = PA.refsIn(bare), k = refs.join();
    if (refs.length && !(worn.get(k) || {}).ok) { if (!worn.has(k)) { worn.set(k, {}); PA.picsOf(refs).then((p) => { worn.set(k, { ok: true, p }); while (worn.size > 3) worn.delete(worn.keys().next().value); paint(); }).catch(() => { worn.delete(k); }); } return null; }
    const f = refs.length ? PA.fillWith(bare, worn.get(k).p) : bare; if (refs.length) { const w = worn.get(k); worn.delete(k); worn.set(k, w); } if (!soon) lastWorn = f; return f; };
  const wearNext = () => { const o = ownSet(G); if (!(o.turns > 0) || o.byDay) return; const ch = ownChainArt(o); wear(o.list[ch[(ch.indexOf(ownIdx(G)) + 1) % ch.length]], true); };
  // Pictures in the card load when they scroll into view and are let go when it closes.
  const thumbs = new Map();
  const picAttr = (s) => (PA.isRef(s) ? 'data-pic="' + s + '"' + (thumbs.has(s) ? ' src="' + esc(thumbs.get(s)) + '"' : "") : 'src="' + esc(s) + '"');
  let picQ = new Set(), picT = 0;
  const picIO = new IntersectionObserver((es) => { for (const e of es) if (e.isIntersecting) { picIO.unobserve(e.target); picQ.add(e.target); } if (picQ.size && !picT) picT = setTimeout(async () => { picT = 0; const l = [...picQ]; picQ = new Set(); const p = await PA.picsOf(l.map((i) => i.dataset.pic)).catch(() => ({})); if (card.hidden) return; for (const i of l) if (p[i.dataset.pic]) { thumbs.set(i.dataset.pic, p[i.dataset.pic]); i.src = p[i.dataset.pic]; } }, 30); });
  const picsIn = () => { picIO.disconnect(); if (card.hidden) { thumbs.clear(); card.querySelectorAll("img[data-pic]").forEach((i) => i.removeAttribute("src")); } else card.querySelectorAll("img[data-pic]:not([src])").forEach((i) => picIO.observe(i)); };
  const ownCur = (g) => { const i = ownIdx(g); return i < 0 ? null : ownSet(g).list[i]; };
  // Eyes on your own picture: the largest dark patch (the visor) in the top part, and the two bright spots inside it.
  // Returned in % of a square (the picture is shown fitted in a square): {lid colour, s = how far they may look, e = [x,y,w,h,patch]}.
  async function findEyes(src) {
    try {
      const img = new Image(); img.src = src; await img.decode();
      const W = img.naturalWidth || 512, H = img.naturalHeight || 512, k = Math.min(1, 256 / Math.max(W, H)), w = Math.max(1, Math.round(W * k)), h = Math.max(1, Math.round(H * k));
      const c = document.createElement("canvas"); c.width = w; c.height = h; const x = c.getContext("2d", { willReadFrequently: true }); x.drawImage(img, 0, 0, w, h);
      const D = x.getImageData(0, 0, w, h).data, N = w * h;
      const isDark = (p) => { const i = p * 4; return D[i + 3] > 200 && D[i] * 0.3 + D[i + 1] * 0.59 + D[i + 2] * 0.11 < 70 && Math.max(D[i], D[i + 1], D[i + 2]) < 130; }; // dark navy visors count
      const bright = new Uint8Array(N); for (let p = 0; p < N; p++) { const i = p * 4; if (D[i + 3] > 200 && (D[i] + D[i + 1] + D[i + 2]) / 3 > 140) bright[p] = 1; }
      const lab = new Int32Array(N).fill(-1), blobs = [], st = [];
      for (let p0 = 0; p0 < N; p0++) { if (!bright[p0] || lab[p0] >= 0) continue; const C = { n: 0, x0: w, y0: h, x1: 0, y1: 0 }; lab[p0] = blobs.length; st.push(p0);
        while (st.length) { const p = st.pop(), px = p % w, py = (p / w) | 0; C.n++; if (px < C.x0) C.x0 = px; if (px > C.x1) C.x1 = px; if (py < C.y0) C.y0 = py; if (py > C.y1) C.y1 = py;
          for (const q of [p - 1, p + 1, p - w, p + w]) if (q >= 0 && q < N && Math.abs((q % w) - px) <= 1 && bright[q] && lab[q] < 0) { lab[q] = blobs.length; st.push(q); } }
        blobs.push(C); }
      // an eye: a bright spot, not too big, in the top part, with dark visor all around it (ring outside its glow)
      const eyes = [];
      for (const C of blobs) { const bw = C.x1 - C.x0 + 1, bh = C.y1 - C.y0 + 1; if (C.n < 5 || bw > w * 0.16 || bh > h * 0.2 || (C.y0 + C.y1) / 2 > h * 0.75) continue;
        for (const f of [0.4, 0.8, 1.2]) { // wide glows (blue eyes) need the ring further out
        const m = Math.max(2, Math.round(Math.max(bw, bh) * f)); let dk = 0, all = 0, r = 0, g = 0, b = 0;
        for (let y = C.y0 - m; y <= C.y1 + m; y++) for (let x = C.x0 - m; x <= C.x1 + m; x++) { if (y >= C.y0 - m + 1 && y <= C.y1 + m - 1 && x >= C.x0 - m + 1 && x <= C.x1 + m - 1) continue;
          all++; if (x < 0 || y < 0 || x >= w || y >= h) continue; const p = y * w + x; if (isDark(p)) { dk++; r += D[p * 4]; g += D[p * 4 + 1]; b += D[p * 4 + 2]; } }
        if (dk / all >= 0.75) { eyes.push(Object.assign(C, { m, lid: [r / dk, g / dk, b / dk] })); break; } } }
      let best = null;
      for (let i = 0; i < eyes.length; i++) for (let j = 0; j < eyes.length; j++) { const A = eyes[i], B = eyes[j]; if (A.x1 >= B.x0) continue;
        const aw = (A.x1 - A.x0 + B.x1 - B.x0 + 2) / 2, ah = (A.y1 - A.y0 + B.y1 - B.y0 + 2) / 2, gap = B.x0 - A.x1;
        if (A.n > B.n * 2.2 || B.n > A.n * 2.2 || Math.abs((A.y0 + A.y1) - (B.y0 + B.y1)) / 2 > ah * 0.6 || gap < aw * 0.2 || gap > aw * 3.5) continue;
        if (!best || A.n + B.n > best[0].n + best[1].n) best = [A, B]; }
      if (!best) return null;
      const [A, B] = best, lc = A.lid.map((v, i) => Math.round((v + B.lid[i]) / 2)), lid = "rgb(" + lc.join(",") + ")";
      // room to look: dark pixels beside each eye, after its glow
      const run = (x, y, dx) => { let n = 0, skip = A.m; for (let X = x + dx; X >= 0 && X < w && n < 40; X += dx) { if (isDark(y * w + X)) { n++; skip = 0; } else if (skip-- > 0) continue; else break; } return n; };
      const spots = [A, B];
      const S = Math.max(w, h), ox = (S - w) / 2, oy = (S - h) / 2, pc = (v) => Math.round(v * 10000 / S) / 100;
      const full = document.createElement("canvas"), fx = full.getContext("2d");
      const e = spots.map((C) => { const m = Math.max(1, C.m), x0 = Math.max(0, C.x0 - m), y0 = Math.max(0, C.y0 - m), x1 = Math.min(w - 1, C.x1 + m), y1 = Math.min(h - 1, C.y1 + m);
        const sx = x0 / k, sy = y0 / k, sw = (x1 - x0 + 1) / k, sh = (y1 - y0 + 1) / k; full.width = Math.max(1, Math.round(sw)); full.height = Math.max(1, Math.round(sh));
        fx.clearRect(0, 0, full.width, full.height); fx.drawImage(img, sx, sy, sw, sh, 0, 0, full.width, full.height);
        return [pc(x0 + ox), pc(y0 + oy), pc(x1 - x0 + 1), pc(y1 - y0 + 1), full.toDataURL("image/webp", 0.9)]; });
      // how far the eyes may look before they leave the visor
      const room = Math.min(run(A.x0, Math.round((A.y0 + A.y1) / 2), -1), run(B.x1, Math.round((B.y0 + B.y1) / 2), 1)) - Math.round(A.m * 0.6);
      let cr = 0, cg = 0, cb = 0, cn = 0; const ia = blobs.indexOf(A), ib = blobs.indexOf(B);
      for (let p = 0; p < N; p++) if (lab[p] === ia || lab[p] === ib) { cr += D[p * 4]; cg += D[p * 4 + 1]; cb += D[p * 4 + 2]; cn++; }
      const col = "rgb(" + [cr, cg, cb].map((v) => Math.round(v / cn)).join(",") + ")";
      return { lid, c: col, s: Math.round(Math.max(0, Math.min(3, pc(room) - 0.6)) * 100) / 100, e };
    } catch { return null; }
  }
  async function findBadge(src, eyes, hint) { // hint {c: [x, y] %, d}: where the other looks of the sheet have their logo
    try {
      const img = new Image(); img.src = src; await img.decode();
      const W = img.naturalWidth || 512, H = img.naturalHeight || 512, k = Math.min(1, 256 / Math.max(W, H)), w = Math.max(1, Math.round(W * k)), h = Math.max(1, Math.round(H * k));
      const c = document.createElement("canvas"); c.width = w; c.height = h; const x = c.getContext("2d", { willReadFrequently: true }); x.drawImage(img, 0, 0, w, h);
      const D = x.getImageData(0, 0, w, h).data, N = w * h, S = Math.max(w, h), ox = (S - w) / 2, oy = (S - h) / 2;
      const E = eyes && eyes.e, mx = E ? ((E[0][0] + E[1][0] + E[1][2]) / 2) / 100 * S - ox : w / 2, ey = E ? (E[0][1] + E[0][3]) / 100 * S - oy : h * 0.35;
      const light = new Uint8Array(N); for (let p = 0; p < N; p++) { const i = p * 4; if (D[i + 3] > 200 && D[i] * 0.3 + D[i + 1] * 0.59 + D[i + 2] * 0.11 > 200 && Math.max(D[i], D[i + 1], D[i + 2]) - Math.min(D[i], D[i + 1], D[i + 2]) < 70) light[p] = 1; }
      const lab = new Int32Array(N).fill(-1), st = []; let best = null, bd = Infinity;
      for (let p0 = 0; p0 < N; p0++) { if (!light[p0] || lab[p0] >= 0) continue; const C = { n: 0, x0: w, y0: h, x1: 0, y1: 0 }; lab[p0] = 1; st.push(p0);
        while (st.length) { const p = st.pop(), px = p % w, py = (p / w) | 0; C.n++; if (px < C.x0) C.x0 = px; if (px > C.x1) C.x1 = px; if (py < C.y0) C.y0 = py; if (py > C.y1) C.y1 = py;
          for (const q of [p - 1, p + 1, p - w, p + w]) if (q >= 0 && q < N && Math.abs((q % w) - px) <= 1 && light[q] && lab[q] < 0) { lab[q] = 1; st.push(q); } }
        const bw = C.x1 - C.x0 + 1, bh = C.y1 - C.y0 + 1, cx = (C.x0 + C.x1) / 2, cy = (C.y0 + C.y1) / 2, fill = C.n / (bw * bh);
        if (bw < S * 0.06 || bw > S * 0.3 || bh / bw < 0.75 || bh / bw > 1.33 || fill < 0.3 || fill > 0.92 || cy < ey + S * 0.04 || cy > h * 0.95 || Math.abs(cx - mx) > S * 0.1) continue;
        const d = Math.abs(cx - mx) + Math.abs(cy - (ey + S * 0.22)) * 0.5; if (d < bd) { bd = d; best = C; } }
      const pc = (v) => Math.round(v * 10000 / S) / 100, R = (v) => Math.round(v * 100) / 100;
      const found = best && [pc(best.x0 + ox), pc(best.y0 + oy), pc(best.x1 - best.x0 + 1), pc(best.y1 - best.y0 + 1)]; // the inner disc: the logo goes inside the badge's ring
      // the badge already shows the RankMeTop logo (yellow disc, black arrow): leave it as drawn
      const hasLogo = (q) => { let dk = 0, ye = 0, n = 0; const x0 = (q[0] - q[2] * 0.15) / 100 * S - ox, y0 = (q[1] - q[3] * 0.15) / 100 * S - oy, x1 = (q[0] + q[2] * 1.15) / 100 * S - ox, y1 = (q[1] + q[3] * 1.15) / 100 * S - oy;
        for (let y = Math.max(0, Math.round(y0)); y <= Math.min(h - 1, Math.round(y1)); y++) for (let xx = Math.max(0, Math.round(x0)); xx <= Math.min(w - 1, Math.round(x1)); xx++) { const i = (y * w + xx) * 4; n++;
          if (D[i] * 0.3 + D[i + 1] * 0.59 + D[i + 2] * 0.11 < 60) dk++; else if (D[i] > 200 && D[i + 1] > 150 && D[i + 2] < 90) ye++; }
        return n > 4 && dk / n > 0.05 && ye / n > 0.12; };
      if (!E && !hint) return null; // no eyes to place it by: leave the picture as it is (a guess could land on the hair)
      // with eyes the badge is where it is on every look: a little left of their middle, 1.6 eye-gaps below, 1.4 gaps wide
      const ax = E ? E[0][0] + E[0][2] / 2 : 0, bx = E ? E[1][0] + E[1][2] / 2 : 0, eyc = E ? (E[0][1] + E[0][3] / 2 + E[1][1] + E[1][3] / 2) / 2 : 0, d = hint ? hint.d : bx - ax;
      const px = hint ? hint.c[0] : (ax + bx) / 2 - 0.18 * d, py = hint ? hint.c[1] : eyc + 1.62 * d, ps = 1.38 * d;
      const guess = [R(px - ps * 0.39), R(py - ps * 0.39), R(ps * 0.78), R(ps * 0.78)];
      // the logo is drawn in the picture: remember where and its yellow, so "RankMeTop logo on Ranky" off can cover the arrow
      const yellowAt = (cx, cy, r) => { let rr = 0, gg = 0, bb = 0, n = 0;
        for (let y = Math.round((cy - r) / 100 * S - oy); y <= Math.round((cy + r) / 100 * S - oy); y++) for (let xx = Math.round((cx - r) / 100 * S - ox); xx <= Math.round((cx + r) / 100 * S - ox); xx++) {
          if (y < 0 || y >= h || xx < 0 || xx >= w) continue; const i = (y * w + xx) * 4; if (D[i] > 200 && D[i + 1] > 150 && D[i + 2] < 90) { rr += D[i]; gg += D[i + 1]; bb += D[i + 2]; n++; } }
        return n ? "rgb(" + [rr, gg, bb].map((v) => Math.round(v / n)).join(",") + ")" : "#f6c21c"; };
      // the badge = the yellow pixels near where it should be; its middle is their centre, the cover just spans the black arrow
      const toPx = (v, o) => v / 100 * S - o, gx = toPx(px, ox), gy = toPx(py, oy), win = (hint ? 1.1 : 0.6) * d / 100 * S;
      let sx = 0, sy = 0, sn = 0;
      for (let y = Math.max(0, Math.round(gy - win)); y <= Math.min(h - 1, Math.round(gy + win)); y++) for (let xx = Math.max(0, Math.round(gx - win)); xx <= Math.min(w - 1, Math.round(gx + win)); xx++) {
        if ((xx - gx) ** 2 + (y - gy) ** 2 > win * win) continue; const i = (y * w + xx) * 4; if (D[i] > 200 && D[i + 1] > 150 && D[i + 2] < 90) { sx += xx; sy += y; sn++; } }
      let spot = null;
      const cxq = sn ? (sx / sn + ox) / S * 100 : 0, cyq = sn ? (sy / sn + oy) / S * 100 : 0;
      if (sn > 12 && hasLogo([R(cxq - ps * 0.39), R(cyq - ps * 0.39), R(ps * 0.78), R(ps * 0.78)])) {
        const cxp = sx / sn, cyp = sy / sn, inner = Math.sqrt(sn / Math.PI) * 0.8; let far = 0, dn = 0;
        for (let y = Math.max(0, Math.round(cyp - inner)); y <= Math.min(h - 1, Math.round(cyp + inner)); y++) for (let xx = Math.max(0, Math.round(cxp - inner)); xx <= Math.min(w - 1, Math.round(cxp + inner)); xx++) {
          const dd = Math.hypot(xx - cxp, y - cyp); if (dd > inner) continue; const i = (y * w + xx) * 4; if (D[i] * 0.3 + D[i + 1] * 0.59 + D[i + 2] * 0.11 < 70) { dn++; if (dd > far) far = dd; } }
        if (dn > 3) spot = [(cxp + ox) / S * 100, (cyp + oy) / S * 100, (Math.min(far, inner) + 1.2) / S * 100];
      }
      if (spot) { const cx = R(spot[0]), cy = R(spot[1]), r = R(spot[2]); return { logo: [cx, cy, r], fill: yellowAt(cx, cy, r * 0.9), d: R(d) }; }
      if (hint) return null;
      if (hasLogo(guess)) return null; // a logo is already drawn there: no second badge
      if (found && Math.hypot(found[0] + found[2] / 2 - px, found[1] + found[3] / 2 - py) < 0.3 * d && found[2] > ps * 0.6 && found[2] < ps * 1.05) return found;
      return guess;
    } catch { return null; }
  }
  // Looks cut from one sheet share their size and place, so a look whose eyes weren't found can use a neighbour's eye spots,
  // but only when this picture really has bright eyes on a dark visor there (a mask over one eye fails the check).
  async function eyesAt(src, from) {
    try {
      const img = new Image(); img.src = src; await img.decode();
      const W = img.naturalWidth || 512, H = img.naturalHeight || 512; if (W !== H) return null;
      const c = document.createElement("canvas"); c.width = c.height = 256; const x = c.getContext("2d", { willReadFrequently: true }); x.drawImage(img, 0, 0, 256, 256);
      const D = x.getImageData(0, 0, 256, 256).data, at = (X, Y) => { X = Math.max(0, Math.min(255, Math.round(X))); Y = Math.max(0, Math.min(255, Math.round(Y))); const i = (Y * 256 + X) * 4; return [D[i], D[i + 1], D[i + 2], D[i + 3]]; };
      const lum = (p) => p[0] * 0.3 + p[1] * 0.59 + p[2] * 0.11; let lr = 0, lg = 0, lb = 0, ln = 0, cr = 0, cg = 0, cb = 0, cn = 0;
      let bestS = -1, bestO = null;
      for (let oy = -6; oy <= 6; oy += 1.5) for (let ox = -6; ox <= 6; ox += 1.5) { let sc = 0, ok = true;
        for (const q of from) { const k = 2.56, x0 = (q[0] + ox) * k, y0 = (q[1] + oy) * k, w = q[2] * k, h = q[3] * k; let br = 0, n = 0, dk = 0, rn = 0;
          for (let Y = y0 + h * 0.3; Y <= y0 + h * 0.7; Y++) for (let X = x0 + w * 0.3; X <= x0 + w * 0.7; X++) { n++; if (lum(at(X, Y)) > 130) br++; }
          for (let Y = y0 - h * 0.5; Y <= y0 + h * 1.5; Y += 2) for (let X = x0 - w * 0.5; X <= x0 + w * 1.5; X += 2) { if (X >= x0 && X <= x0 + w && Y >= y0 && Y <= y0 + h) continue; const p = at(X, Y); rn++; if (p[3] > 200 && lum(p) < 70) dk++; }
          if (!n || br / n < 0.5 || !rn || dk / rn < 0.5) { ok = false; break; } sc += br / n + dk / rn; }
        if (ok && sc > bestS) { bestS = sc; bestO = [ox, oy]; } }
      if (!bestO) return null;
      from = from.map((q) => [q[0] + bestO[0], q[1] + bestO[1], q[2], q[3]]);
      for (const q of from) { const k = 2.56, x0 = q[0] * k, y0 = q[1] * k, w = q[2] * k, h = q[3] * k; let br = 0, n = 0, dk = 0, rn = 0;
        for (let Y = y0 + h * 0.3; Y <= y0 + h * 0.7; Y++) for (let X = x0 + w * 0.3; X <= x0 + w * 0.7; X++) { const p = at(X, Y); n++; if (lum(p) > 130) { br++; cr += p[0]; cg += p[1]; cb += p[2]; cn++; } }
        for (let Y = y0 - h * 0.5; Y <= y0 + h * 1.5; Y++) for (let X = x0 - w * 0.5; X <= x0 + w * 1.5; X++) { if (X >= x0 && X <= x0 + w && Y >= y0 && Y <= y0 + h) continue; const p = at(X, Y); rn++; if (p[3] > 200 && lum(p) < 70) { dk++; lr += p[0]; lg += p[1]; lb += p[2]; ln++; } }
        if (!n || br / n < 0.5 || !rn || dk / rn < 0.5) return null; }
      const cv2 = document.createElement("canvas"), cx = cv2.getContext("2d");
      const e = from.map((q) => { const sx = q[0] / 100 * W, sy = q[1] / 100 * H, sw = q[2] / 100 * W, sh = q[3] / 100 * H; cv2.width = Math.max(1, Math.round(sw)); cv2.height = Math.max(1, Math.round(sh)); cx.clearRect(0, 0, cv2.width, cv2.height); cx.drawImage(img, sx, sy, sw, sh, 0, 0, cv2.width, cv2.height); return [q[0], q[1], q[2], q[3], cv2.toDataURL("image/webp", 0.9)]; });
      const rgb = (r, g, b, n) => "rgb(" + [r, g, b].map((v) => Math.round(v / n)).join(",") + ")";
      return { lid: rgb(lr, lg, lb, ln), c: rgb(cr, cg, cb, cn), s: 1.5, e, borrowed: true };
    } catch { return null; }
  }
  // The aura layer has holes where the body sits; when the aura flickers bigger they slide out from behind the body and the
  // page shows through as jagged lines. Spread the aura colour inward behind the body (body area only) to close them.
  async function fillAura(aura, body) {
    try {
      const load = async (s) => { const im = new Image(); im.src = s; await im.decode(); const c = document.createElement("canvas"); c.width = c.height = 512; const x = c.getContext("2d", { willReadFrequently: true }); x.drawImage(im, 0, 0, 512, 512); return { c, x, d: x.getImageData(0, 0, 512, 512) }; };
      const A = await load(aura), B = await load(body), a = A.d.data, b = B.d.data, W = 512;
      let edge = [];
      for (let i = 0; i < W * W; i++) if (a[i * 4 + 3] > 40) edge.push(i);
      for (let pass = 0; pass < 48 && edge.length; pass++) {
        const next = [];
        for (const i of edge) {
          const x = i % W, y = (i / W) | 0;
          for (const j of [x > 0 ? i - 1 : -1, x < W - 1 ? i + 1 : -1, y > 0 ? i - W : -1, y < W - 1 ? i + W : -1]) {
            if (j < 0 || b[j * 4 + 3] < 20 || a[j * 4 + 3] >= a[i * 4 + 3] * 0.9) continue;
            for (let k = 0; k < 3; k++) a[j * 4 + k] = a[i * 4 + k];
            a[j * 4 + 3] = Math.max(a[j * 4 + 3], Math.round(a[i * 4 + 3] * 0.97)); next.push(j);
          }
        }
        edge = next;
      }
      A.x.putImageData(A.d, 0, 0); return A.c.toDataURL("image/webp", 0.92);
    } catch (e) { return aura; }
  }
  async function smallOf(src, px = 320, q = 0.82) {
    try { const img = new Image(); img.src = src; await img.decode(); const c = document.createElement("canvas"); c.width = c.height = px; const x = c.getContext("2d"); x.imageSmoothingQuality = "high"; x.drawImage(img, 0, 0, px, px); return c.toDataURL("image/webp", q); } catch { return ""; } }
  async function toneOf(src) {
    try { const img = new Image(); img.src = src; await img.decode(); const c = document.createElement("canvas"); c.width = c.height = 64; const x = c.getContext("2d", { willReadFrequently: true }); x.drawImage(img, 0, 0, 64, 64);
      const D = x.getImageData(0, 0, 64, 64).data; let r = 0, g = 0, b = 0, n = 0;
      for (let i = 0; i < D.length; i += 4) if (D[i + 3] > 60 && Math.max(D[i], D[i + 1], D[i + 2]) - Math.min(D[i], D[i + 1], D[i + 2]) > 60) { r += D[i]; g += D[i + 1]; b += D[i + 2]; n++; }
      if (n <= 20) return "#fac724"; const av = [r / n, g / n, b / n], lo = Math.min(...av), hi = Math.max(...av); // vivid: full brightness and strong colour, same hue
      return "rgb(" + av.map((v) => Math.round(hi - lo < 1 ? 230 : 60 + (v - lo) / (hi - lo) * 195)).join(",") + ")"; } catch { return "#fac724"; } }
  // looks added before eyes were found get them once, in the background
  let eyesBusy = false;
  async function fillEyes() {
    const need = (x) => !("eyes" in x) || (x.eyes && !x.eyes.c) || x.bv !== 29 || (!x.eyes && !x.eyesTried); // bv 5: logo only on a bar-chart badge (inside its ring), tone, small copy for the desktop Ranky // bv 2: badge placed from the eyes (the first finder could land on the hair)
    if (eyesBusy) return; const o = ownSet(G); if (!o.list.some(need)) return;
    eyesBusy = true;
    try { for (const [i, x] of o.list.entries()) if (need(x)) o.list[i] = await PA.fillPics(x); // the finders read the pictures themselves
      for (const x of o.list) if (need(x)) { if (!("eyes" in x) || (x.eyes && !x.eyes.c)) x.eyes = await findEyes(x.src); x.badge = await findBadge(x.src, x.eyes); if (x.aura && x.body && (x.bv || 0) < 22) x.aura = await fillAura(x.aura, x.body); x.tone = x.aura ? await toneOf(x.aura) : "#fac724"; if (x.tone === "#fac724") x.tone = await toneOf(x.src); x.mini = await smallOf(x.src, 128, 0.7); x.small = await smallOf(x.src, 256, 0.8); if (x.body && x.aura) { for (const [px, q] of [[320, 0.82], [256, 0.75], [200, 0.7]]) { x.smallBody = await smallOf(x.body, px, q); x.smallAura = await smallOf(x.aura, 200, 0.7); if (x.smallBody.length + x.smallAura.length + String((x.tail && x.tail.src) || "").length < 46000) break; } } x.bv = 29; }
      for (let i = 0; i < o.list.length; i++) { const x = o.list[i]; if (x.eyes || x.eyesTried) continue; x.eyesTried = 1;
        const near = o.list.map((y, j) => ({ y, d: Math.abs(j - i) })).filter((r) => r.y.eyes && !r.y.eyes.borrowed).sort((a, b) => a.d - b.d)[0];
        if (near) { x.eyes = await eyesAt(x.src, (await PA.fillPics(near.y.eyes)).e); if (x.eyes) x.badge = await findBadge(x.src, x.eyes); } }
      const sheet = o.list.filter((x) => /^Sheet look /.test(String(x.name || "")));
      const got = sheet.filter((x) => x.badge && x.badge.logo && x.badge.d), med = (a) => a.sort((m, n) => m - n)[a.length >> 1];
      if (got.length >= 3) { const hint = { c: [med(got.map((x) => x.badge.logo[0])), med(got.map((x) => x.badge.logo[1]))], d: med(got.map((x) => x.badge.d)) };
        for (const x of sheet) if (!(x.badge && x.badge.logo)) { const f = await PA.fillPics(x), b2 = await findBadge(f.body || f.src, f.eyes, hint); if (b2) x.badge = b2; } }
      if (sheet.filter((x) => x.badge && x.badge.logo).length > sheet.filter((x) => Array.isArray(x.badge)).length) sheet.forEach((x) => { if (Array.isArray(x.badge)) x.badge = null; });
      const v = Object.assign({}, G.petOwnLook, { list: o.list }); G.petOwnLook = await PA.saveLooks(v); }
    finally { eyesBusy = false; } }
  const avOf = (g) => (g && g.settings && g.settings.petLook === "own" && ownSrc(g) ? "own" : costumeFor(g && g.settings)); // "ranky", a costume, or "own"
  // An own look is shown only as an <img>, so code inside a pasted SVG never runs.
  let shineKey = "";
  const draw = (m, wx, av, hs) => { if (av !== "own") return svg(m, wx, av, hs); const it = wear(ownCur(G)) || lastWorn, k = it ? ownIdx(G) + ":" + String(it.src).length : "", sh = !!k && k !== shineKey; shineKey = k; return ownSvg(it, m, { shine: sh }) || svg(m, wx, "ranky", hs); }; // ranky-art.js; a shine sweeps over a newly worn look // ranky-art.js: the same picture as the desktop Ranky
  // Task weather (weather.js, when it is on): sunglasses in the sun, an umbrella in rain or storms, a beanie in snow, sweat by the volcano.
  function wxKind() {
    const W = window.PcmWeather;
    if (!W || !W.on || typeof W.forecast !== "function") return "";
    try {
      const f = W.forecast(), w = f.w || {};
      if (f.g && f.g.p == null && !f.g.preview) return ""; // no timer: the night sky, nothing to wear
      return w.volc > 0.5 ? "hot" : w.rain > 0.3 || w.light > 0.3 ? "rain" : w.snow > 0.4 ? "snow" : w.sun > 0.8 ? "sun" : "";
    } catch (e) { return ""; }
  }
  window.PcmPetRules.wxKind = wxKind;

  const root = document.createElement("div");
  root.className = "pet";
  root.hidden = true;
  root.innerHTML = '<div class="pet-card" hidden role="dialog" aria-label="RankMeTop pet"></div>';
  // The mascot sits at the end of the sidebar list (never over a button); its bubble and card float above it.
  const row = document.createElement("div");
  row.className = "pet-row";
  row.hidden = true;
  row.innerHTML = '<div class="pet-mw"><button type="button" class="pet-me" aria-label="RankMeTop pet - click to ask me something"></button><span class="pet-n" hidden></span></div><div class="pet-bub" hidden></div>';
  const nav = document.getElementById("sideNav");
  const me = row.querySelector(".pet-me"), bub = row.querySelector(".pet-bub"), card = root.querySelector(".pet-card"), badge = row.querySelector(".pet-n");
  function sizeUp() {
    if (row.hidden) return;
    const was = row.classList.contains("big");
    row.classList.remove("big"); row.style.removeProperty("--pet-size");
    let above = 0;
    for (const c of nav.children) if (c !== row && c.offsetParent) above = Math.max(above, c.getBoundingClientRect().bottom);
    const room = row.getBoundingClientRect().top - above, small = row.offsetHeight; // empty sidebar space above the small panel
    // Try the bigger looks and keep the largest that still fits in that space (measured, not guessed).
    let size = "";
    if (!document.documentElement.classList.contains("st-rail")) for (const px of ["124px", "92px"]) {
      row.classList.add("big"); row.style.setProperty("--pet-size", px);
      if (row.offsetHeight - small + 16 <= room) { size = px; break; }
    }
    row.classList.toggle("big", !!size);
    if (size) row.style.setProperty("--pet-size", size); else row.style.removeProperty("--pet-size");
    try { localStorage.setItem("pcmPetSize", size); } catch (e) {}
    if (!!size !== was) place();
  }
  // Start at the size it settled on last time (no big-then-small jump while the sidebar
  // fills in after a reload), and measure again whenever anything in the sidebar changes.
  try { const s0 = localStorage.getItem("pcmPetSize"); if (s0) { row.classList.add("big"); row.style.setProperty("--pet-size", s0); } } catch (e) {}
  let sizeQ = 0;
  const sizeSoon = () => { if (!sizeQ) sizeQ = requestAnimationFrame(() => { sizeQ = 0; sizeUp(); }); };
  try {
    new MutationObserver((ms) => { if (ms.some((m) => !row.contains(m.target) && m.target !== row)) sizeSoon(); })
      .observe(nav, { childList: true, subtree: true, attributes: true, attributeFilter: ["hidden", "class", "style"] });
    new ResizeObserver(sizeSoon).observe(nav);
  } catch (e) {}
  function place() {
    const r = me.getBoundingClientRect(), row1 = getComputedStyle(nav).flexDirection === "row"; // narrow window: the sidebar is a top bar
    const seen = !row.hidden && !row1 && !card.hidden && r.height > 0 && r.top >= 0 && r.bottom <= innerHeight; // the root only holds the open card
    root.hidden = !seen && !(card.classList.contains("full") && !card.hidden); // full screen doesn't depend on where Ranky sits
    if (seen) { root.style.left = Math.max(8, r.left - 4) + "px"; root.style.bottom = (innerHeight - r.top + 4) + "px"; root.style.setProperty("--pc-room", Math.max(220, r.top - 16) + "px"); } // the card never grows past the top of the window
  }
  const conf = '<span class="pet-z">z</span><span class="pet-conf">' + ["🎉", "⭐", "✨", "🎊", "⭐"].map((c, i) => '<i style="--dx:' + (i * 14 - 28) + 'px;animation-delay:' + i * 0.08 + 's">' + c + "</i>").join("") + "</span>";

  const hm = (ms) => { const m = Math.round(ms / 60000); return (m >= 60 ? Math.floor(m / 60) + "h " : "") + (m % 60) + "m"; };
  let idleLine = "", idleMood = "";
  let sentMood = "", sentAt = 0;
  let G = {}, nudges = [], mood = "", partyUntil = 0, lastOver = 0, lastDone = null, shownKey = "", line = "", lineUntil = 0;
  const goto = (a) => {
    if (!a) return;
    if (a.url) { window.open(a.url, "_blank", "noopener"); return; }
    if (a.ranky) { card.hidden = false; place(); paintCard(); ask(a.ranky === "follow" ? "What's new on what I follow?" : "What did I miss on Slack?", a.ranky); return; }
    const b = document.querySelector('#sideNav [data-tab="' + a.tab + '"]'); if (b) b.click();
    // a section inside the tab: its sub-tab (Insights › Health), then the list itself opened and scrolled to
    if (a.sub) { const s = document.querySelector('#insSubNav [data-sub="' + a.sub + '"]'); if (s && !s.classList.contains("on")) s.click(); }
    if (a.drill) {
      let n = 0;
      const find = () => {
        const d = document.querySelector('details[data-drill="' + a.drill + '"]');
        if (!d) { if (++n < 40) setTimeout(find, 150); return; } // the list is drawn a moment after the tab
        d.open = true;
        d.scrollIntoView({ behavior: "smooth", block: "start" });
        d.classList.remove("sd-flash"); void d.offsetWidth; d.classList.add("sd-flash");
      };
      setTimeout(find, 50);
    }
  };
  const snoozed = (k) => Number(((G.petSnooze || {})[k]) || 0) > Date.now();
  // The look picker on Ranky's card: plain Ranky or a costume.
  function setLook(v) {
    const patch = { petLook: v };
    G.settings = { ...(G.settings || {}), ...patch }; mood = ""; paint();
    try { chrome.runtime.sendMessage({ type: "SET_SETTINGS", patch }, () => void chrome.runtime.lastError); } catch (e) {}
  }
  const lookNow = () => { const c = avOf(G); return c === "own" ? "own" : c === "ranky" ? "plain" : "c:" + c; };
  // ＋ My own look: attach a picture (PNG, GIF, WebP, JPEG or SVG) or paste SVG code. 1 MB at most.
  const OWN_MAX = 1048576;
  // one section per set (its men, then its women): a look added later joins its set instead of starting a second section
  const ownGroup = (o) => { const pk = o.list[o.pick], sets = [...new Set(o.list.map((x) => x.set || ""))], out = [];
    for (const k of sets) { const xs = o.list.filter((x) => (x.set || "") === k); for (const g of [...new Set(xs.map((x) => x.group || ""))]) out.push(...xs.filter((x) => (x.group || "") === g)); }
    o.list = out; if (pk) o.pick = Math.max(0, out.indexOf(pk)); };
  // a look from a sheet that is already in your looks (same name in the same set, or the same picture)
  const ownHas = (c) => ownSet(G).list.some((x) => (c.poses && x.poses && x.name && x.name === c.name && (!x.set || x.set === c.set)) || PA.samePic(x.src, c.src));
  async function putOwn(o) {
    ownGroup(o);
    if (!o.list.length) { await chrome.storage.local.remove("petOwnLook"); G.petOwnLook = null; setLook("plain"); ownOpen = true; paintCard(); return; }
    if (o.list.reduce((a, x) => a + PA.picLen(x.src), 0) > OWN_MAX * 5) throw new Error("Your looks together are over about 4 MB. Use smaller pictures (WebP or PNG under 300 KB each).");
    const v = { list: o.list, byDay: !!o.byDay, turns: Number(o.turns) || 0, turnsMove: !!o.turnsMove && Number(o.turns) > 0, lists: o.lists || [], listOn: Number.isInteger(o.listOn) ? o.listOn : -1, pick: o.pick, at: Date.now() };
    G.petOwnLook = await PA.saveLooks(v); setLook("own"); ownOpen = true; paintCard(); // the picker shows the new list
  }
  async function saveOwn(src, name) {
    if (!OK_SRC.test(src)) throw new Error("Use a PNG, GIF, WebP, JPEG or SVG picture.");
    if (src.length > OWN_MAX * 1.4) throw new Error("That picture is over 1 MB. Use a smaller one.");
    const o = ownSet(G);
    o.list.push({ src, name: String(name || "My look").slice(0, 40) }); o.pick = o.list.length - 1; // eyes and badge: fillEyes after saving
    await putOwn(o);
  }
  // A looks file (Export my looks): its looks, checked and cleaned.
  function readLooks(txt) { let d; try { d = JSON.parse(txt); } catch (e) { throw new Error("That isn\u2019t a looks file."); }
    const L = d && d.pcmLooks === 1 && d.look && Array.isArray(d.look.list) ? d.look : null; if (!L) throw new Error("That isn\u2019t a looks file (use Export my looks to make one).");
    const img = (v) => typeof v === "string" && OK_SRC.test(v), txt40 = (v) => (typeof v === "string" ? v.slice(0, 120) : undefined);
    const clean = L.list.slice(0, 2000).filter((x) => x && img(x.src)).map((x) => { const y = { src: x.src, name: txt40(x.name), set: txt40(x.set), group: txt40(x.group), note: txt40(x.note), day: false, pin: false };
      for (const k of ["mini", "small", "body", "aura"]) if (img(x[k])) y[k] = x[k];
      for (const k of ["poses", "smallPoses"]) if (Array.isArray(x[k]) && x[k].every(img)) y[k] = x[k].slice(0, 8);
      for (const k of ["eyes", "badge", "tail", "move", "tone", "bv", "eyesTried", "stay"]) if (x[k] !== undefined && JSON.stringify(x[k]).length < 2000000) y[k] = x[k];
      return y; });
    return { d, L, clean };
  }
  const sameLook = (x, y) => (y.poses && x.poses && x.name && x.name === y.name && (!x.set || x.set === y.set)) || PA.samePic(x.src, y.src);
  const packGet = (id, head) => fetch("https://drive.usercontent.google.com/download?id=" + encodeURIComponent(id) + "&export=download&confirm=t", { credentials: "omit", cache: "no-store", headers: head ? { Range: "bytes=0-15" } : {} });
  // Team looks arrive by themselves for anyone who has used Get team looks. A 16-byte request tells when the shared file last changed;
  // only then is it downloaded. teamLooksGot.keys = every look offered so far, so one you removed stays removed.
  async function teamLooksAuto() {
    const g = await chrome.storage.local.get(["teamLooksAsk"]); if (Date.now() - (Number(g.teamLooksAsk) || 0) < 3 * 3600000) return;
    await chrome.storage.local.set({ teamLooksAsk: Date.now() });
    await new Promise((ok) => chrome.runtime.sendMessage({ type: "LOOKS_PACK_GET" }, () => { void chrome.runtime.lastError; ok(); })); // the team may have a new link
    const { teamLooksPack: p, teamLooksGot: got, petOwnLook: mine } = await chrome.storage.local.get(["teamLooksPack", "teamLooksGot", "petOwnLook"]);
    if (!p || !p.id || (!got && !ownSet({ petOwnLook: mine }).list.length)) return; // never used it
    const h = await packGet(p.id, true), mod = h.headers.get("last-modified") || "";
    if (!h.ok || !mod || !/^\s*\{/.test((await h.text()).slice(0, 16)) || (got && got.id === p.id && got.mod === mod)) return;
    const r = await packGet(p.id); if (!r.ok) return;
    const { clean } = readLooks(await r.text());
    const g2 = await chrome.storage.local.get(["petOwnLook", "teamLooksGot"]), o = ownSet({ petOwnLook: g2.petOwnLook }), was = g2.teamLooksGot; // read again: the download takes a while
    const has = (y) => o.list.some((x) => sameLook(x, y)), used = was ? !was.no : clean.filter(has).length >= 3; // older versions kept no note: having 3 of the team's looks means it was used
    const keys = new Set(((was && was.keys) || []).concat(clean.map(ownKey))), old = new Set((was && was.keys) || []);
    const add = used ? clean.filter((y) => !old.has(ownKey(y)) && !has(y)) : [];
    const room = OWN_MAX * 5 - o.list.reduce((n, x) => n + PA.picLen(x.src), 0); while (add.length && add.reduce((n, x) => n + x.src.length, 0) > room) keys.delete(ownKey(add.pop())); // the same limit as adding by hand
    const put = { teamLooksGot: { id: p.id, mod, keys: [...keys], no: !used } };
    if (add.length) await PA.saveLooks(Object.assign({}, g2.petOwnLook, { list: o.list.concat(add), at: Date.now() }), put); else await chrome.storage.local.set(put);
    if (add.length) say(add.length + " new team look" + (add.length === 1 ? "" : "s") + " added: " + add.slice(0, 3).map((x) => x.name).join(", ") + (add.length > 3 ? "\u2026" : ""), 8000);
  }
  const teamLooksTick = () => { if (navigator.onLine !== false) navigator.locks.request("pcm-team-looks", { ifAvailable: true }, (l) => (l ? teamLooksAuto() : null)).catch(() => {}); }; // one tab at a time
  // Split a sheet: one picture with several looks on a plain light background -> one transparent square per character,
  // row by row, left to right. All on this computer (canvas), no AI. Text labels, titles and frame lines are left out.
  async function sliceSheet(src) {
    const img = new Image(); img.src = src; await img.decode();
    const W0 = img.naturalWidth, H0 = img.naturalHeight, sc = Math.min(1, 1000 / W0), w = Math.max(1, Math.round(W0 * sc)), h = Math.max(1, Math.round(H0 * sc));
    const cv = (cw, ch) => { const c = document.createElement("canvas"); c.width = cw; c.height = ch; return c; };
    const lo = cv(w, h), lx = lo.getContext("2d", { willReadFrequently: true }); lx.drawImage(img, 0, 0, w, h);
    const D = lx.getImageData(0, 0, w, h).data;
    // the background colour: the median of the outer edge
    const edge = []; for (let x = 0; x < w; x++) edge.push((x) * 4, ((h - 1) * w + x) * 4); for (let y = 0; y < h; y++) edge.push((y * w) * 4, (y * w + w - 1) * 4);
    const med = (k) => edge.map((i) => D[i + k]).sort((a, b) => a - b)[edge.length >> 1], bg = [med(0), med(1), med(2)], lightPaper = Math.min(...bg) > 200;
    const ck = bg.indexOf(Math.max(...bg)), ckO = [0, 1, 2].filter((j) => j !== ck), ckBg = bg[ck] - Math.max(bg[ckO[0]], bg[ckO[1]]), chroma = !lightPaper && ckBg > 80;
    const keyA = (A, i) => Math.max(0, Math.min(1, 1 - (A[i + ck] - Math.max(A[i + ckO[0]], A[i + ckO[1]]) - ckBg * 0.08) / (ckBg * 0.72))); // green-screen key: only how much greener than its red and blue counts, so solid colours stay solid
    const unmix = (A, i, al) => { if (al < 0.98) for (let k = 0; k < 3; k++) A[i + k] = Math.max(0, Math.min(255, Math.round((A[i + k] - (1 - al) * bg[k]) / al))); }; // its own colour, the screen taken out
    const despill = (A, i) => { const m = Math.max(A[i + ckO[0]], A[i + ckO[1]]); if (A[i + ck] > m) A[i + ck] = m; }; // light paper: white art and white glow look alike, so lighter = paper; a coloured (green) background separates them fully
    const dist = (A, i) => Math.max(Math.abs(A[i] - bg[0]), Math.abs(A[i + 1] - bg[1]), Math.abs(A[i + 2] - bg[2]));
    // white hair or clouds on a cream sheet: close in colour, but white has no yellow tint (blue minus red higher than the background's)
    const tint = bg[2] - bg[0], isWhite = (A, i) => Math.min(A[i], A[i + 1], A[i + 2]) >= 225 && (A[i + 2] - A[i]) - tint >= 7 && tint <= -4;
    const fg = new Uint8Array(w * h); for (let p = 0; p < w * h; p++) fg[p] = dist(D, p * 4) > 38 || isWhite(D, p * 4) ? 1 : 0;
    // frame and divider lines: long straight runs no character has
    const clearRuns = (horiz) => { const L = horiz ? w : h, M = horiz ? h : w, min = L * 0.22;
      for (let a = 0; a < M; a++) { let run = 0; for (let b = 0; b <= L; b++) { const p = b < L ? (horiz ? a * w + b : b * w + a) : -1; if (p >= 0 && fg[p]) run++; else { if (run > min) { let side = 0, all = 0; for (let k = b - run; k < b; k += 2) for (const o of [-4, 4]) { const A = a + o; if (A < 0 || A >= M) continue; all++; if (fg[horiz ? A * w + k : k * w + A]) side++; }
            if (!all || side / all < 0.4) for (let k = b - run; k < b; k++) fg[horiz ? a * w + k : k * w + a] = 0; } run = 0; } } } };
    clearRuns(true); clearRuns(false);
    // pieces: 8-connected
    const lab = new Int32Array(w * h).fill(-1), comps = [], st = [];
    for (let p0 = 0; p0 < w * h; p0++) { if (!fg[p0] || lab[p0] >= 0) continue;
      const c = { id: comps.length, x0: w, y0: h, x1: 0, y1: 0, n: 0, wn: 0 }; lab[p0] = c.id; st.push(p0);
      while (st.length) { const p = st.pop(), x = p % w, y = (p / w) | 0; c.n++; if (isWhite(D, p * 4)) c.wn++; if (x < c.x0) c.x0 = x; if (x > c.x1) c.x1 = x; if (y < c.y0) c.y0 = y; if (y > c.y1) c.y1 = y;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const X = x + dx, Y = y + dy; if (X < 0 || Y < 0 || X >= w || Y >= h) continue; const q = Y * w + X; if (fg[q] && lab[q] < 0) { lab[q] = c.id; st.push(q); } } }
      comps.push(c); }
    // characters: tall pieces with real substance; the rest (sparkles, floating bits) join the character they sit beside,
    // but never one they sit under (that's a name label)
    // (a mostly white piece is a name or title box, not a look)
    let big = comps.filter((c) => c.y1 - c.y0 >= h * 0.12 && c.n >= w * h * 0.002 && c.x1 - c.x0 >= (c.y1 - c.y0) * 0.3 && c.wn < c.n * 0.6).map((c) => ({ x0: c.x0, y0: c.y0, x1: c.x1, y1: c.y1, top: c.y0, cx0: 0, cx1: w - 1, parts: [c.id] }));
    if (!big.length) return [];
    // two (or more) characters touching through their glow: cut at the emptiest column between them
    const colCount = (b, x) => { let n = 0; for (let y = b.y0; y <= b.y1; y++) { const l = lab[y * w + x]; if (l >= 0 && b.parts.includes(l)) n++; } return n; };
    // the cuts go in the deepest valleys of the column profile (the dimmer glow between two characters), far enough apart
    const medW = [...big.map((b) => b.x1 - b.x0)].sort((p, q) => p - q)[big.length >> 1] || w;
    for (let i = 0; i < big.length; i++) {
      const b = big[i], H = b.y1 - b.y0, W = b.x1 - b.x0, one = Math.min(H * 1.05, medW * 1.1); if (W <= one * 1.55) continue; // wider than one look: two (or more) glued by hair or glow
      const want = Math.max(1, Math.round(W / one) - 1), prof = [];
      for (let x = b.x0; x <= b.x1; x++) prof.push(colCount(b, x));
      const sm = prof.map((_, k) => { let t = 0, n = 0; for (let j = k - 3; j <= k + 3; j++) if (j >= 0 && j < prof.length) { t += prof[j]; n++; } return t / n; });
      const minGap = one * 0.6, cands = [];
      for (let k = 1; k < sm.length - 1; k++) if (sm[k] <= sm[k - 1] && sm[k] <= sm[k + 1] && k > minGap * 0.8 && sm.length - k > minGap * 0.8) cands.push(k);
      cands.sort((p, q) => sm[p] - sm[q]);
      const cuts = []; for (const k of cands) { if (cuts.length >= want) break; if (cuts.every((c) => Math.abs(c - k) >= minGap)) cuts.push(k); }
      if (!cuts.length) continue;
      cuts.sort((p, q) => p - q);
      const xs = [b.x0 - 1, ...cuts.map((k) => b.x0 + k), b.x1], pieces = [];
      for (let j = 0; j < xs.length - 1; j++) pieces.push({ ...b, x0: xs[j] + 1, x1: xs[j + 1], cx0: xs[j] + 1, cx1: xs[j + 1], parts: [...b.parts] });
      big.splice(i, 1, ...pieces); i += pieces.length - 1;
    }
    // one character in two pieces (a scarf, a half mask): side by side, close, and together still one character wide
    big.sort((a, c) => a.x0 - c.x0);
    for (let changed = true; changed;) { changed = false;
      for (let i = 0; i < big.length && !changed; i++) for (let j = 0; j < big.length && !changed; j++) { if (i === j) continue;
        const a = big[i], c = big[j], sameRow = Math.abs((a.y0 + a.y1) - (c.y0 + c.y1)) / 2 < h * 0.12, gap = c.x0 - a.x1, H = Math.max(a.y1 - a.y0, c.y1 - c.y0), wd = Math.max(a.x1, c.x1) - Math.min(a.x0, c.x0);
        if (sameRow && gap >= -2 && gap < w * 0.02 && wd < H * 1.25 && a.cx1 === w - 1 && c.cx0 === 0) {
          big.splice(Math.max(i, j), 1); big.splice(Math.min(i, j), 1, { x0: Math.min(a.x0, c.x0), y0: Math.min(a.y0, c.y0), x1: Math.max(a.x1, c.x1), y1: Math.max(a.y1, c.y1), top: Math.min(a.top, c.top), cx0: 0, cx1: w - 1, parts: a.parts.concat(c.parts) }); changed = true; } } }
    const bodyX = (b) => { let t = 0, n = 0; for (let y = Math.round(b.y1 - (b.y1 - b.y0) * 0.3); y <= b.y1; y++) for (let x = Math.max(b.x0, b.cx0); x <= Math.min(b.x1, b.cx1); x++) { const l = lab[y * w + x]; if (l >= 0 && b.parts.includes(l)) { t += x; n++; } } return n ? t / n : (b.x0 + b.x1) / 2; };
    const byRow = []; for (const b of big) { const m = (b.y0 + b.y1) / 2, r = byRow.find((R) => Math.abs(R.m - m) < h * 0.12); if (r) r.items.push(b); else byRow.push({ m, items: [b] }); }
    for (const r of byRow) { r.items.sort((a, c) => bodyX(a) - bodyX(c)); const cx = r.items.map(bodyX);
      for (let i = 0; i + 1 < r.items.length; i++) { const a = r.items[i], c = r.items[i + 1]; if (a.x1 < c.x0 - 2) continue;
        const parts = [...new Set(a.parts.concat(c.parts))], half = Math.round((cx[i] + cx[i + 1]) / 2), y0 = Math.min(a.y0, c.y0), y1 = Math.max(a.y1, c.y1), prof = [];
        for (let x = Math.round(cx[i]); x <= Math.round(cx[i + 1]); x++) { let n = 0; for (let y = y0; y <= y1; y++) { const p = y * w + x, l = lab[p]; if (l >= 0 && parts.includes(l) && dist(D, p * 4) > 110) n++; } prof.push(n); }
        let mid = half, low = Infinity; prof.forEach((_, j) => { let t = 0, k = 0; for (let q = j - 2; q <= j + 2; q++) if (q >= 0 && q < prof.length) { t += prof[q]; k++; } const x = Math.round(cx[i]) + j, v = t / k + Math.abs(x - half) * 0.02; if (j > prof.length * 0.15 && j < prof.length * 0.85 && v < low) { low = v; mid = x; } });
        a.parts = parts; c.parts = [...parts]; a.cx1 = Math.min(a.cx1, mid); c.cx0 = Math.max(c.cx0, mid + 1); a.x1 = Math.min(Math.max(a.x1, mid), mid); c.x0 = Math.max(Math.min(c.x0, mid + 1), mid + 1);
        // each keeps its own height
        for (const b of [a, c]) { let y0 = h, y1 = 0; for (let y = 0; y < h; y++) for (let x = b.cx0; x <= Math.min(b.cx1, w - 1); x++) { const l = lab[y * w + x]; if (l >= 0 && b.parts.includes(l)) { if (y < y0) y0 = y; if (y > y1) y1 = y; } } if (y1 >= y0) { b.y0 = Math.max(y0, Math.round(r.m - h * 0.3)); b.y1 = Math.min(y1, Math.round(r.m + h * 0.3)); } } } }
    const owner = new Int32Array(comps.length).fill(-1); big.forEach((b, i) => b.parts.forEach((p) => { if (owner[p] < 0) owner[p] = i; }));
    const isMine = (b, l, x) => l >= 0 && b.parts.includes(l) && x >= b.cx0 && x <= b.cx1;
    for (const c of comps) { if (owner[c.id] >= 0 || (c.y1 - c.y0 >= h * 0.12 && c.x1 - c.x0 >= (c.y1 - c.y0) * 0.3)) continue;
      const cx = (c.x0 + c.x1) / 2, cy = (c.y0 + c.y1) / 2; let best = -1, bd = Infinity;
      big.forEach((b, i) => { const bh = b.y1 - b.y0, pad = Math.max(b.x1 - b.x0, bh) * 0.15; if (cy > b.y1 - bh * 0.08 || cx < b.x0 - pad || cx > b.x1 + pad || cy < b.top - bh * 0.06) return; const d = Math.hypot(cx - (b.x0 + b.x1) / 2, cy - (b.y0 + b.y1) / 2); if (d < bd) { bd = d; best = i; } });
      if (best >= 0) { const b = big[best]; b.parts.push(c.id); b.x0 = Math.min(b.x0, c.x0); b.y0 = Math.min(b.y0, c.y0); b.x1 = Math.max(b.x1, c.x1); b.y1 = Math.max(b.y1, c.y1); } }
    // order: rows (by the middle of each piece), then left to right
    const rows = []; for (const b of [...big].sort((a, c) => (a.y0 + a.y1) - (c.y0 + c.y1))) { const m = (b.y0 + b.y1) / 2, r = rows.find((R) => Math.abs(R.m - m) < h * 0.12); if (r) r.items.push(b); else rows.push({ m, items: [b] }); }
    const order = rows.flatMap((r) => r.items.sort((a, c) => a.x0 - c.x0));
    const full = cv(W0, H0).getContext("2d", { willReadFrequently: true }); full.drawImage(img, 0, 0);
    const out = [], made = [];
    for (const b of order) {
      // inside = the character's pieces plus everything they enclose (the white body), found by filling the outside
      const pad = 8, bx0 = Math.max(0, b.x0 - pad), by0 = Math.max(0, b.y0 - pad), bx1 = Math.min(w - 1, b.x1 + pad), by1 = Math.min(h - 1, b.y1 + pad), bw = bx1 - bx0 + 1, bh = by1 - by0 + 1;
      const mine = new Uint8Array(bw * bh); for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) { const l = lab[(by0 + y) * w + bx0 + x]; if (isMine(b, l, bx0 + x)) mine[y * bw + x] = 1; }
      // a loose piece that touches a cut line is a neighbour's hair or glow sliced off: dropped (floating bits elsewhere stay)
      { const seen = new Int32Array(bw * bh).fill(-1), isl = [], stk = [];
        for (let p0 = 0; p0 < bw * bh; p0++) { if (!mine[p0] || seen[p0] >= 0) continue; const I = { n: 0, cut: false }; seen[p0] = isl.length; stk.push(p0);
          while (stk.length) { const p = stk.pop(), x = p % bw, y = (p / bw) | 0, gx = bx0 + x; I.n++; if ((b.cx0 > 0 && gx <= b.cx0 + 1) || (b.cx1 < w - 1 && gx >= b.cx1 - 1)) I.cut = true;
            for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const X = x + dx, Y = y + dy; if (X < 0 || Y < 0 || X >= bw || Y >= bh) continue; const q2 = Y * bw + X; if (mine[q2] && seen[q2] < 0) { seen[q2] = isl.length; stk.push(q2); } } }
          isl.push(I); }
        const top = isl.reduce((m, I, i) => (I.n > isl[m].n ? i : m), 0);
        for (let p = 0; p < bw * bh; p++) if (mine[p] && seen[p] !== top && isl[seen[p]].cut) mine[p] = 0; }
      { const strong = new Uint8Array(bw * bh); for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) { const p = y * bw + x; if (mine[p] && dist(D, ((by0 + y) * w + bx0 + x) * 4) > 110) strong[p] = 1; }
        const seen = new Int32Array(bw * bh).fill(-1), isl = [], stk = [];
        for (let p0 = 0; p0 < bw * bh; p0++) { if (!strong[p0] || seen[p0] >= 0) continue; const I = { n: 0, cut: false, x0: bw, y0: bh, x1: 0, y1: 0 }; seen[p0] = isl.length; stk.push(p0);
          while (stk.length) { const p = stk.pop(), x = p % bw, y = (p / bw) | 0, gx = bx0 + x; I.n++; if (x < I.x0) I.x0 = x; if (x > I.x1) I.x1 = x; if (y < I.y0) I.y0 = y; if (y > I.y1) I.y1 = y;
            if ((b.cx0 > 0 && gx <= b.cx0 + 1) || (b.cx1 < w - 1 && gx >= b.cx1 - 1)) I.cut = true;
            for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const X = x + dx, Y = y + dy; if (X < 0 || Y < 0 || X >= bw || Y >= bh) continue; const q2 = Y * bw + X; if (strong[q2] && seen[q2] < 0) { seen[q2] = isl.length; stk.push(q2); } } }
          isl.push(I); }
        if (isl.length) { const top = isl.reduce((m, I, i) => (I.n > isl[m].n ? i : m), 0);
          isl.forEach((I, i) => { if (i === top || !I.cut) return; const m = 3;
            for (let y = Math.max(0, I.y0 - m); y <= Math.min(bh - 1, I.y1 + m); y++) for (let x = Math.max(0, I.x0 - m); x <= Math.min(bw - 1, I.x1 + m); x++) { const p = y * bw + x; if (seen[p] !== top) mine[p] = 0; } }); } }
      const outside = new Uint8Array(bw * bh); const q = []; for (let x = 0; x < bw; x++) q.push(x, (bh - 1) * bw + x); for (let y = 0; y < bh; y++) q.push(y * bw, y * bw + bw - 1);
      while (q.length) { const p = q.pop(); if (outside[p] || mine[p]) continue; outside[p] = 1; const x = p % bw, y = (p / bw) | 0; if (x > 0) q.push(p - 1); if (x < bw - 1) q.push(p + 1); if (y > 0) q.push(p - bw); if (y < bh - 1) q.push(p + bw); }
      // near = within a few pixels of the character (its soft glow); anything further (a neighbour's glow) is dropped
      const other = new Uint8Array(bw * bh); for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) { const l = lab[(by0 + y) * w + bx0 + x]; if (l >= 0 && !mine[y * bw + x]) other[y * bw + x] = 1; }
      const dm = new Float32Array(bw * bh).fill(1e9); for (let p2 = 0; p2 < bw * bh; p2++) if (mine[p2]) dm[p2] = 0;
      for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) { const p2 = y * bw + x; if (x) dm[p2] = Math.min(dm[p2], dm[p2 - 1] + 1); if (y) dm[p2] = Math.min(dm[p2], dm[p2 - bw] + 1); if (x && y) dm[p2] = Math.min(dm[p2], dm[p2 - bw - 1] + 1.41); if (y && x < bw - 1) dm[p2] = Math.min(dm[p2], dm[p2 - bw + 1] + 1.41); }
      for (let y = bh - 1; y >= 0; y--) for (let x = bw - 1; x >= 0; x--) { const p2 = y * bw + x; if (x < bw - 1) dm[p2] = Math.min(dm[p2], dm[p2 + 1] + 1); if (y < bh - 1) dm[p2] = Math.min(dm[p2], dm[p2 + bw] + 1); if (x < bw - 1 && y < bh - 1) dm[p2] = Math.min(dm[p2], dm[p2 + bw + 1] + 1.41); if (y < bh - 1 && x) dm[p2] = Math.min(dm[p2], dm[p2 + bw - 1] + 1.41); }
      const fade = (m2) => Math.max(0, Math.min(1, (14 - dm[m2]) / 10)); // full up to 4 px from the glow's strong part, gone by 14
      // reach = can be got to from the edge without crossing an outline (strong colour, dark or white): the aura and glow.
      // Everything the outline encloses is the solid character.
      const strongLo = (p2) => { const i = ((by0 + ((p2 / bw) | 0)) * w + bx0 + (p2 % bw)) * 4; return D[i] * 0.3 + D[i + 1] * 0.59 + D[i + 2] * 0.11 < 190 || dist(D, i) > 110; }; // any drawn line (a light grey outline too): the robot's white shell is fenced in, not paper
      const wall = new Uint8Array(bw * bh); for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) { const p2 = y * bw + x; if (!mine[p2] || !strongLo(p2)) continue; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const X = x + dx, Y = y + dy; if (X >= 0 && Y >= 0 && X < bw && Y < bh && mine[Y * bw + X]) wall[Y * bw + X] = 1; } }
      const reach = new Uint8Array(bw * bh); { const q2 = []; for (let x = 0; x < bw; x++) q2.push(x, (bh - 1) * bw + x); for (let y = 0; y < bh; y++) q2.push(y * bw, y * bw + bw - 1);
        while (q2.length) { const p2 = q2.pop(); if (reach[p2] || wall[p2]) continue; reach[p2] = 1; const x = p2 % bw, y = (p2 / bw) | 0; if (x > 0) q2.push(p2 - 1); if (x < bw - 1) q2.push(p2 + 1); if (y > 0) q2.push(p2 - bw); if (y < bh - 1) q2.push(p2 + bw); } }
      const fx0 = Math.floor(bx0 / sc), fy0 = Math.floor(by0 / sc), fw = Math.min(W0 - fx0, Math.ceil(bw / sc)), fh = Math.min(H0 - fy0, Math.ceil(bh / sc));
      const id = full.getImageData(fx0, fy0, fw, fh), P = id.data, au = new ImageData(fw, fh), AU = au.data, en = new ImageData(fw, fh), EN = en.data;
      for (let y = 0; y < fh; y++) for (let x = 0; x < fw; x++) {
        const lxp = Math.min(bw - 1, Math.floor(x * sc)), lyp = Math.min(bh - 1, Math.floor(y * sc)), m = lyp * bw + lxp, i = (y * fw + x) * 4;
        if (other[m]) { P[i + 3] = 0; continue; }
        if (!reach[m] && !chroma) { EN[i + 3] = 255; continue; } // a green screen keys cleanly everywhere, fenced in or not // inside the outline: solid (checked against the shared robot below)
        let a0 = 0; for (let k = 0; k < 3; k++) { const c = P[i + k], b = bg[k]; a0 = Math.max(a0, c < b ? (b - c) / Math.max(1, b) : lightPaper ? 0 : (c - b) / Math.max(1, 255 - b)); } // lighter than the paper = paper (a white glow on cream cannot be told from it)
        const al = (chroma ? keyA(P, i) : Math.max(0, Math.min(1, (a0 - 0.08) / 0.92))) * fade(m); // 0.08: the paper's own texture stays clear
        if (al < 0.02) { P[i + 3] = 0; continue; }
        if (chroma) { unmix(P, i, al / Math.max(1e-3, fade(m))); despill(P, i); if (al >= 0.92) { P[i + 3] = Math.round(al * 255); continue; } for (let k = 0; k < 3; k++) AU[i + k] = P[i + k]; AU[i + 3] = Math.round(al * 255); P[i + 3] = 0; continue; }
        const un = (k) => (P[i + k] >= bg[k] && lightPaper ? P[i + k] : Math.max(0, Math.round(bg[k] + (P[i + k] - bg[k]) / al))); // its colour without the sheet's cream mixed in
        if (al >= 0.92) { for (let k = 0; k < 3; k++) P[i + k] = un(k); P[i + 3] = Math.round(al * 255); continue; }
        for (let k = 0; k < 3; k++) AU[i + k] = un(k); AU[i + 3] = Math.round(al * 255); P[i + 3] = 0;
      }
      const piece = cv(fw, fh); piece.getContext("2d").putImageData(id, 0, 0);
      const apiece = cv(fw, fh); apiece.getContext("2d").putImageData(au, 0, 0); const epiece = cv(fw, fh); epiece.getContext("2d").putImageData(en, 0, 0);
      { const A = id.data; let t = fh, bt = -1; for (let y = 0; y < fh; y++) for (let x = 0; x < fw; x++) if (A[(y * fw + x) * 4 + 3] > 40 || AU[(y * fw + x) * 4 + 3] > 60) { if (y < t) t = y; bt = y; }
        if (bt < 0) continue; const th = bt - t + 1, tc = cv(fw, th), ta = cv(fw, th), te = cv(fw, th); tc.getContext("2d").drawImage(piece, 0, t, fw, th, 0, 0, fw, th); ta.getContext("2d").drawImage(apiece, 0, t, fw, th, 0, 0, fw, th); te.getContext("2d").drawImage(epiece, 0, t, fw, th, 0, 0, fw, th);
        made.push({ piece: tc, apiece: ta, epiece: te, fw, fh: th, bx: bodyX(b) / sc - fx0 }); }
    }
    const S = 512, K = Math.min(...made.map((m) => Math.min((S * 0.94) / fm(m), (S * 0.92) / m.fh)));
    function fm(m) { return 2 * Math.max(m.bx, m.fw - m.bx); }
    const lays = made.map((m) => { const at = [S / 2 - m.bx * K, S * 0.96 - m.fh * K, m.fw * K, m.fh * K], lay = (pc) => { const o = cv(S, S), ox = o.getContext("2d"); ox.imageSmoothingQuality = "high"; ox.drawImage(pc, ...at); return o; };
      return { body: lay(m.piece), aura: lay(m.apiece), en: lay(m.epiece).getContext("2d").getImageData(0, 0, S, S).data }; });
    // The shared robot: where most looks are solid (same mascot, same size, lined up). Anything fenced in outside it
    // (a pocket of pale glow between aura streaks) is aura: see-through by how far it is from the paper colour.
    if (lays.length >= 4 && !chroma) {
      const cnt = new Uint16Array(S * S); for (const L of lays) for (let p2 = 0; p2 < S * S; p2++) if (L.en[p2 * 4 + 3] > 127) cnt[p2]++;
      let core = new Uint8Array(S * S); for (let p2 = 0; p2 < S * S; p2++) core[p2] = cnt[p2] >= lays.length * 0.6 ? 1 : 0;
      for (let r = 0; r < 3; r++) { const c2 = core.slice(); for (let y = 1; y < S - 1; y++) for (let x = 1; x < S - 1; x++) { const p2 = y * S + x; if (!core[p2] && (core[p2 - 1] || core[p2 + 1] || core[p2 - S] || core[p2 + S])) c2[p2] = 1; } core = c2; } // + 3 px
      for (const L of lays) {
        const bx = L.body.getContext("2d"), B = bx.getImageData(0, 0, S, S), Bd = B.data, ax2 = L.aura.getContext("2d"), Au = ax2.getImageData(0, 0, S, S), Ad = Au.data;
        // fenced-in pockets outside the robot; one sitting inside solid colour (a highlight in the hair) is drawn art and stays
        const cand = new Int32Array(S * S).fill(-1), comps = []; const isC = (p2) => !core[p2] && L.en[p2 * 4 + 3] >= 128 && Bd[p2 * 4 + 3] >= 200;
        for (let p0 = 0; p0 < S * S; p0++) { if (cand[p0] >= 0 || !isC(p0)) continue; const id2 = comps.length, st = [p0]; let sc2 = 0, n2 = 0, pix = 0; cand[p0] = id2;
          while (st.length) { const p2 = st.pop(), x = p2 % S, y = (p2 / S) | 0; pix++;
            if (pix % 3 === 0) for (const [dx, dy] of [[5, 0], [-5, 0], [0, 5], [0, -5], [4, 4], [-4, 4], [4, -4], [-4, -4]]) { const X = x + dx, Y = y + dy; if (X < 0 || Y < 0 || X >= S || Y >= S) { n2++; continue; } const q2 = Y * S + X; if (isC(q2)) continue; n2++; if (Bd[q2 * 4 + 3] >= 230 || core[q2]) sc2++; }
            for (const q2 of [p2 - 1, p2 + 1, p2 - S, p2 + S]) if (q2 >= 0 && q2 < S * S && Math.abs((q2 % S) - x) <= 1 && cand[q2] < 0 && isC(q2)) { cand[q2] = id2; st.push(q2); } }
          comps.push(n2 ? sc2 / n2 : 1); }
        for (let p2 = 0; p2 < S * S; p2++) { const i = p2 * 4; if (cand[p2] < 0 || comps[cand[p2]] >= 0.6) continue;
          let a0 = 0; for (let k = 0; k < 3; k++) a0 = Math.max(a0, Bd[i + k] < bg[k] ? (bg[k] - Bd[i + k]) / Math.max(1, bg[k]) : lightPaper ? 0 : (Bd[i + k] - bg[k]) / Math.max(1, 255 - bg[k]));
          const al = chroma ? keyA(Bd, i) : Math.max(0, Math.min(1, (a0 - 0.08) / 0.92)); if (al >= 0.92) continue;
          if (chroma) { unmix(Bd, i, al); despill(Bd, i); if (al >= 0.02) { for (let k = 0; k < 3; k++) Ad[i + k] = Bd[i + k]; Ad[i + 3] = Math.max(Ad[i + 3], Math.round(al * 255)); } Bd[i + 3] = 0; continue; }
          if (al >= 0.02) { for (let k = 0; k < 3; k++) Ad[i + k] = Bd[i + k] >= bg[k] && lightPaper ? Bd[i + k] : Math.max(0, Math.round(bg[k] + (Bd[i + k] - bg[k]) / al)); Ad[i + 3] = Math.max(Ad[i + 3], Math.round(al * 255)); }
          Bd[i + 3] = 0; }
        bx.putImageData(B, 0, 0); ax2.putImageData(Au, 0, 0); }
    }
    for (const L of lays) tidy(L, S, bg, lightPaper);
    const tail = findTail(lays, S);
    if (chroma) for (const L of lays) for (const c of [L.body, L.aura]) { const x = c.getContext("2d"), d = x.getImageData(0, 0, S, S); for (let i = 0; i < d.data.length; i += 4) if (d.data[i + 3] && keyA(d.data, i) < 0.999) despill(d.data, i); x.putImageData(d, 0, 0); }
    for (const L of lays) { const body = L.body, aura = L.aura, all = cv(S, S), ax = all.getContext("2d"); ax.drawImage(aura, 0, 0); ax.drawImage(body, 0, 0);
      const th = cv(256, 256); th.getContext("2d").drawImage(all, 0, 0, 256, 256); // the combined picture is only a thumbnail: Ranky draws the body and aura layers
      out.push({ src: th.toDataURL("image/webp", 0.9), body: body.toDataURL("image/webp", 0.95), aura: aura.toDataURL("image/webp", 0.9), tail: L.tail || null }); }
    return out;
  }
  // After the cut: small see-through holes inside the body (a white highlight in the hair, a white strip on the tail, both
  // the paper's colour) are filled with the paper white; loose specks and thin lines (label letters, frame lines) are dropped.
  function tidy(L, S, bg, lightPaper) {
    const bx = L.body.getContext("2d"), B = bx.getImageData(0, 0, S, S), Bd = B.data, ax = L.aura.getContext("2d"), A = ax.getImageData(0, 0, S, S), Ad = A.data, N = S * S;
    let sol = new Uint8Array(N); for (let p = 0; p < N; p++) sol[p] = Bd[p * 4 + 3] >= 160 ? 1 : 0;
    if (lightPaper) {
      const cl = sol.slice(); for (let y = 2; y < S - 2; y++) for (let x = 2; x < S - 2; x++) { const p = y * S + x; if (sol[p]) for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) cl[p + dy * S + dx] = 1; } // close 2 px gaps
      const out = new Uint8Array(N), st = []; for (let x = 0; x < S; x++) st.push(x, N - S + x); for (let y = 0; y < S; y++) st.push(y * S, y * S + S - 1);
      while (st.length) { const p = st.pop(); if (out[p] || cl[p]) continue; out[p] = 1; const x = p % S; if (x > 0) st.push(p - 1); if (x < S - 1) st.push(p + 1); if (p >= S) st.push(p - S); if (p < N - S) st.push(p + S); }
      // a hole = not reachable from outside and not solid; filled only when small (a big one may be glow fenced in by aura streaks)
      const seen = new Uint8Array(N);
      for (let p0 = 0; p0 < N; p0++) { if (seen[p0] || out[p0] || sol[p0]) continue; const st2 = [p0], px = []; seen[p0] = 1;
        while (st2.length) { const p = st2.pop(); px.push(p); const x = p % S; for (const q of [x > 0 ? p - 1 : -1, x < S - 1 ? p + 1 : -1, p - S, p + S]) if (q >= 0 && q < N && !seen[q] && !out[q] && !sol[q]) { seen[q] = 1; st2.push(q); } }
        if (px.length > 700) continue;
        for (const p of px) { const i = p * 4, a = Bd[i + 3] / 255; for (let k = 0; k < 3; k++) Bd[i + k] = Math.round(Bd[i + k] * a + bg[k] * (1 - a)); Bd[i + 3] = 255; Ad[i + 3] = 0; sol[p] = 1; } }
    }
    // keep only what is joined to the character: specks under ~0.4% of it and thin lines go
    const vis = new Uint8Array(N); for (let p = 0; p < N; p++) vis[p] = Bd[p * 4 + 3] > 40 || Ad[p * 4 + 3] > 60 ? 1 : 0;
    const lab = new Int32Array(N).fill(-1), comp = [];
    for (let p0 = 0; p0 < N; p0++) { if (lab[p0] >= 0 || !vis[p0]) continue; const id = comp.length, st = [p0], px = []; lab[p0] = id; let x0 = S, x1 = 0, y0 = S, y1 = 0;
      while (st.length) { const p = st.pop(); px.push(p); const x = p % S, y = (p / S) | 0; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const X = x + dx, Y = y + dy; if (X < 0 || Y < 0 || X >= S || Y >= S) continue; const q = Y * S + X; if (lab[q] < 0 && vis[q]) { lab[q] = id; st.push(q); } } }
      comp.push({ px, w: x1 - x0 + 1, h: y1 - y0 + 1 }); }
    const big = Math.max(1, ...comp.map((c) => c.px.length));
    for (const c of comp) if (c.px.length < big * 0.004 || (c.px.length < big * 0.05 && (c.h <= 4 || c.w <= 4))) for (const p of c.px) { Bd[p * 4 + 3] = 0; Ad[p * 4 + 3] = 0; }
    bx.putImageData(B, 0, 0); ax.putImageData(A, 0, 0);
  }
  // The tail: the same gold arrow sits in the same place in every look of a sheet (same mascot, lined up). Where most looks
  // are gold on the right is the tail; it is cut out of each look (kept near where it joins, so wagging opens no hole).
  function findTail(lays, S) {
    const n = lays.length; if (n < 4) return null;
    const N = S * S, cnt = new Uint16Array(N), datas = lays.map((L) => L.body.getContext("2d").getImageData(0, 0, S, S));
    for (const d of datas) { const A = d.data; for (let y = Math.round(S * 0.3); y < Math.round(S * 0.97); y++) for (let x = Math.round(S * 0.55); x < S; x++) { const i = (y * S + x) * 4, r = A[i], g = A[i + 1], b = A[i + 2];
      if (A[i + 3] > 200 && r > 140 && g > 80 && b < 120 && r - b > 80 && r >= g && r - g < 110) cnt[y * S + x]++; } }
    const on = new Uint8Array(N); for (let p = 0; p < N; p++) on[p] = cnt[p] >= n * 0.5 ? 1 : 0;
    const lab = new Int32Array(N).fill(-1); let best = null;
    for (let p0 = 0; p0 < N; p0++) { if (!on[p0] || lab[p0] >= 0) continue; const st = [p0], px = []; lab[p0] = 1;
      while (st.length) { const q = st.pop(); px.push(q); const x = q % S; for (const r of [x > 0 ? q - 1 : -1, x < S - 1 ? q + 1 : -1, q - S, q + S]) if (r >= 0 && r < N && on[r] && lab[r] < 0) { lab[r] = 1; st.push(r); } }
      if (!best || px.length > best.length) best = px; }
    if (!best || best.length < S * S * 0.002) return null;
    const m = new Uint8Array(N); for (const q of best) { const x = q % S, y = (q / S) | 0; for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) { const X = x + dx, Y = y + dy; if (X >= 0 && Y >= 0 && X < S && Y < S) m[Y * S + X] = 1; } }
    let x0 = S, x1 = 0, y0 = S, y1 = 0; for (let q = 0; q < N; q++) if (m[q]) { const x = q % S, y = (q / S) | 0; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    let sx = 0, sy = 0, sn = 0; for (const q of best) { const x = q % S; if (x <= x0 + (x1 - x0) * 0.15) { sx += x; sy += (q / S) | 0; sn++; } }
    const px = sx / sn, py = sy / sn, keep = S * 0.05, w = x1 - x0 + 1, h = y1 - y0 + 1, pc = (v) => Math.round(v / S * 10000) / 100;
    lays.forEach((L, li) => { const A = datas[li].data, t = new ImageData(w, h), T = t.data; let has = 0;
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) { const q = y * S + x; if (!m[q]) continue; const i = q * 4, j = ((y - y0) * w + x - x0) * 4;
        for (let k = 0; k < 4; k++) T[j + k] = A[i + k]; if (A[i + 3] > 40) has++; if (Math.hypot(x - px, y - py) > keep) A[i + 3] = 0; }
      if (has < best.length * 0.5) { L.tail = null; return; } // this look's tail isn't there (covered or different): leave it still
      L.body.getContext("2d").putImageData(datas[li], 0, 0);
      const c = document.createElement("canvas"); c.width = w; c.height = h; c.getContext("2d").putImageData(t, 0, 0);
      L.tail = { src: c.toDataURL("image/webp", 0.92), box: [pc(x0), pc(y0), pc(w), pc(h)], piv: [pc(px), pc(py)] }; });
    return true;
  }
  // A sheet that lists its own looks: a "pcm-looks" note inside the PNG gives the grid (4 cells a row, each row one look:
  // the look, then the 3 poses its move plays) and each row's name, group and what its move does. No guessing where looks are.
  function sheetList(src) {
    try {
      if (!/^data:image\/png;base64,/.test(src)) return null;
      const bin = atob(src.slice(src.indexOf(",") + 1)), u32 = (i) => ((bin.charCodeAt(i) << 24) >>> 0) + (bin.charCodeAt(i + 1) << 16) + (bin.charCodeAt(i + 2) << 8) + bin.charCodeAt(i + 3);
      let p = 8, meta = null;
      while (p + 12 <= bin.length && !meta) { const n = u32(p), t = bin.slice(p + 4, p + 8); if (t === "IEND") break;
        if (t === "tEXt") { const d = bin.slice(p + 8, p + 8 + n), z = d.indexOf("\0"); if (d.slice(0, z) === "pcm-looks") meta = JSON.parse(d.slice(z + 1)); }
        p += 12 + n; }
      if (!meta || Math.round(meta.cols) !== 4 || !(meta.cell >= 64 && meta.cell <= 2048) || !Array.isArray(meta.looks)) return null;
      const looks = meta.looks.slice(0, 200).map((l) => ({ name: String(l.name || "").slice(0, 40), group: String(l.group || "").slice(0, 20), note: String(l.move || "").slice(0, 120), y: Math.round(Number(l.y)) })).filter((l) => l.y >= 0);
      return looks.length ? { cols: 4, cell: Math.round(meta.cell), looks, title: String(meta.title || "").replace(/\s*anime avatars\s*$/i, "").slice(0, 40) } : null;
    } catch (e) { return null; } }
  async function cutPoses(src, meta) {
    const img = new Image(); img.src = src; await img.decode();
    const S = 384, N = S * S, R = 3, c = document.createElement("canvas"); c.width = c.height = S;
    const x = c.getContext("2d", { willReadFrequently: true }); x.imageSmoothingQuality = "high";
    const out = [];
    for (const l of meta.looks) {
      if (!l.figs && (l.y + meta.cell > img.naturalHeight || meta.cols * meta.cell > img.naturalWidth)) continue;
      const pics = [];
      for (let i = 0; i < meta.cols; i++) {
        x.clearRect(0, 0, S, S);
        if (l.figs) { const f = l.figs[i], z = S * 0.94 / Math.max(f.w, f.h), t = document.createElement("canvas"); t.width = f.w; t.height = f.h; t.getContext("2d").putImageData(new ImageData(f.data, f.w, f.h), 0, 0);
          x.drawImage(t, (S - f.w * z) / 2, (S - f.h * z) / 2, f.w * z, f.h * z); pics.push(c.toDataURL("image/webp", 0.85)); continue; } // already cut out (cutGreen)
        x.drawImage(img, i * meta.cell, l.y, meta.cell, meta.cell, 0, 0, S, S);
        const d = x.getImageData(0, 0, S, S), A = d.data, bg = new Uint8Array(N), nh = new Uint8Array(N), near = new Uint8Array(N);
        for (let q = 0; q < N; q++) { const p = q * 4; if (A[p + 3] > 60 && A[p + 1] > 200 && A[p + 1] - Math.max(A[p], A[p + 2]) > 170) bg[q] = 1; }
        // only pixels within 3 px of the screen are keyed (edges mixed with it); further in the picture stays solid, green hair too
        for (let y = 0; y < S; y++) for (let X = 0; X < S; X++) { let f = 0; for (let k = -R; k <= R && !f; k++) { const Z = X + k; if (Z >= 0 && Z < S && bg[y * S + Z]) f = 1; } nh[y * S + X] = f; }
        for (let y = 0; y < S; y++) for (let X = 0; X < S; X++) { let f = 0; for (let k = -R; k <= R && !f; k++) { const Z = y + k; if (Z >= 0 && Z < S && nh[Z * S + X]) f = 1; } near[y * S + X] = f; }
        for (let q = 0; q < N; q++) { const p = q * 4; if (bg[q]) { A[p + 3] = 0; continue; } if (!near[q]) continue;
          const r = A[p], g = A[p + 1], b = A[p + 2], al = Math.max(0, Math.min(1, 1 - (g - Math.max(r, b) - 20) / 180));
          if (al < 0.03) { A[p + 3] = 0; continue; }
          A[p] = Math.min(255, Math.round(r / al)); A[p + 2] = Math.min(255, Math.round(b / al));
          A[p + 1] = Math.min(Math.max(0, Math.round((g - (1 - al) * 255) / al)), Math.max(A[p], A[p + 2])); A[p + 3] = Math.round(al * 255); }
        x.putImageData(d, 0, 0); pics.push(c.toDataURL("image/webp", 0.85));
      }
      // the desktop Ranky gets a small copy of the look and its poses (the Tracker takes pictures up to 60,000 characters)
      let small = "", smallPoses = [];
      for (const [px, q] of [[200, 0.75], [160, 0.7], [128, 0.65]]) { small = await smallOf(pics[0], px, q); smallPoses = []; for (const s of pics.slice(1)) smallPoses.push(await smallOf(s, px, q));
        if (small.length + smallPoses.reduce((a, s) => a + s.length, 0) < 44000) break; }
      out.push({ src: pics[0], poses: pics.slice(1, 4), set: meta.title || "", name: l.name, group: l.group, note: l.note, mini: await smallOf(pics[0], 128, 0.7), small, smallPoses });
    }
    return out;
  }
  // A 4-poses-a-row sheet on a green screen, cut into its figures. The green is measured, not assumed; a glow painted over it
  // becomes a see-through glow; a figure that reaches over its cell's line (a beam, antlers) is kept whole.
  function cutGreen(A, w, h, rows) {
    const N = w * h, med = (k) => { const v = []; for (let X = 0; X < w; X += 3) for (const Y of [1, 2, h - 3, h - 2]) v.push(A[(Y * w + X) * 4 + k]); return v.sort((p, q) => p - q)[v.length >> 1]; };
    const bg = [med(0), med(1), med(2)], G = bg[1] - Math.max(bg[0], bg[2]); if (G < 90) return null; // not a green screen
    const sp = new Int16Array(N), al = new Uint8Array(N).fill(255), seen = new Uint8Array(N), st = new Int32Array(N), lv = Array.from({ length: 256 }, () => []); let n = 0;
    const nb = (q) => { const X = q % w; return [X ? q - 1 : -1, X < w - 1 ? q + 1 : -1, q - w, q + w < N ? q + w : -1]; };
    for (let q = 0; q < N; q++) { const p = q * 4; sp[q] = A[p + 1] - Math.max(A[p], A[p + 2]); if (sp[q] > G * 0.7 && A[p + 1] > bg[1] * 0.75) { seen[q] = 1; lv[Math.min(255, sp[q])].push(q); } }
    // from the screen inwards, greenest first, only while the green keeps fading and not through a dark outline:
    // a glow fades, a green leaf behind its outline does not
    for (let v = 255; v > 8; v--) while (lv[v].length) { const q = lv[v].pop(), p = q * 4; if (Math.max(A[p], A[p + 1], A[p + 2]) < 110) continue;
      for (const t of nb(q)) if (t >= 0 && !seen[t] && sp[t] > 8 && sp[t] <= v + 4) { seen[t] = 1; lv[Math.min(v, sp[t])].push(t); } }
    // each mixed pixel = the nearest solid colour over the screen; how much of each gives how see-through it is
    const from = new Int32Array(N).fill(-1); let ring = [];
    for (let q = 0; q < N; q++) if (!seen[q]) { from[q] = q; ring.push(q); }
    while (ring.length) { const nx = []; for (const q of ring) for (const t of nb(q)) if (t >= 0 && from[t] < 0) { from[t] = from[q]; nx.push(t); } ring = nx; }
    const C = A.slice();
    for (let q = 0; q < N; q++) { if (!seen[q]) continue; const p = q * 4, f = from[q] * 4, sf = f < 0 ? 0 : Math.min(0, Math.max(-60, C[f + 1] - Math.max(C[f], C[f + 2]))), a = Math.max(0, Math.min(1, 1 - (sp[q] - sf) / (G * 0.95 - sf)));
      if (a < 0.08) { al[q] = 0; continue; }
      for (let k = 0; k < 3; k++) A[p + k] = Math.max(0, Math.min(255, Math.round((C[p + k] - (1 - a) * bg[k]) / a)));
      const m = Math.max(A[p], A[p + 2]); A[p + 1] = Math.min(A[p + 1], Math.max(0, m + sf)); al[q] = Math.round(a * 255); }
    // dark lines next to the screen (whiskers, outlines) lose its green tint
    ring = []; for (let q = 0; q < N; q++) if (seen[q]) ring.push(q);
    const near = seen.slice(); for (let d = 0; d < 4; d++) { const nx = []; for (const q of ring) for (const t of nb(q)) if (t >= 0 && !near[t]) { near[t] = 1; nx.push(t); const p = t * 4, m = Math.max(A[p], A[p + 2]); if (m < 80 && A[p + 1] < 115) A[p + 1] = Math.min(A[p + 1], m); } ring = nx; }
    // the separate pieces (faint glow does not join two figures)
    const id = new Int32Array(N), parts = [null];
    for (let s0 = 0; s0 < N; s0++) { if (id[s0] || al[s0] < 110) continue; const P = { n: 0, x: 0, y: 0, a: w, b: h, e: 0, f: 0 }, k = parts.length; id[s0] = k; st[0] = s0; n = 1;
      while (n) { const q = st[--n], X = q % w, Y = (q - X) / w; P.n++; P.x += X; P.y += Y; P.a = Math.min(P.a, X); P.e = Math.max(P.e, X); P.b = Math.min(P.b, Y); P.f = Math.max(P.f, Y);
        for (const t of [X ? q - 1 : -1, X < w - 1 ? q + 1 : -1, q - w, q + w]) if (t >= 0 && t < N && !id[t] && al[t] >= 110) { id[t] = k; st[n++] = t; } }
      parts.push(P); }
    const cw = w / 4, ch = h / rows, cellOf = (X, Y) => Math.min(rows - 1, Math.floor(Y / ch)) * 4 + Math.min(3, Math.floor(X / cw)), main = Array(rows * 4).fill(null);
    // two figures that touch make one piece: that one is shared out by the cell lines
    for (const P of parts.slice(1)) { P.big = P.e - P.a > cw * 1.5 || P.f - P.b > ch * 1.5; P.c = P.big ? -1 : cellOf(P.x / P.n, P.y / P.n); if (!P.big && (!main[P.c] || P.n > main[P.c].n)) main[P.c] = P; }
    // small pieces (petals, drops) go with the nearest figure
    for (const P of parts.slice(1)) { if (P.big || main[P.c] === P || P.n > cw * ch * 0.05) continue; const X = P.x / P.n, Y = P.y / P.n; let best = 1e9;
      main.forEach((M, c) => { if (!M || M.n < cw * ch * 0.05) return; const d = Math.hypot(Math.max(M.a - X, 0, X - M.e), Math.max(M.b - Y, 0, Y - M.f)); if (d < best) { best = d; P.c = c; } }); }
    // the faint glow joins the piece it surrounds
    const own = new Int8Array(N).fill(-1); let cur = [];
    for (let q = 0; q < N; q++) if (id[q]) { const P = parts[id[q]]; own[q] = P.big ? cellOf(q % w, Math.floor(q / w)) : P.c; cur.push(q); }
    while (cur.length) { const nx = []; for (const q of cur) { const X = q % w; for (const t of [X ? q - 1 : -1, X < w - 1 ? q + 1 : -1, q - w, q + w]) if (t >= 0 && t < N && own[t] < 0 && al[t]) { own[t] = own[q]; nx.push(t); } } cur = nx; }
    const figs = [];
    for (let c = 0; c < rows * 4; c++) { let a0 = w, b0 = h, e0 = -1, f0 = -1; for (let q = 0; q < N; q++) if (own[q] === c) { const X = q % w, Y = (q - X) / w; if (X < a0) a0 = X; if (X > e0) e0 = X; if (Y < b0) b0 = Y; if (Y > f0) f0 = Y; }
      if (e0 < 0) { figs.push(null); continue; }
      const W = e0 - a0 + 1, H = f0 - b0 + 1, D = new Uint8ClampedArray(W * H * 4);
      for (let Y = 0; Y < H; Y++) for (let X = 0; X < W; X++) { const q = (Y + b0) * w + X + a0; if (own[q] !== c) continue; const i = (Y * W + X) * 4; D[i] = A[q * 4]; D[i + 1] = A[q * 4 + 1]; D[i + 2] = A[q * 4 + 2]; D[i + 3] = al[q]; }
      figs.push({ w: W, h: H, data: D }); }
    return figs;
  }
  async function gridMeta(src, sheet) {
    const img = new Image(); img.src = src; await img.decode();
    const W = img.naturalWidth, H = img.naturalHeight, rows = sheet.names.length, k = Math.min(1, 2400 / Math.max(W, H)), w = Math.round(W * k), h = Math.round(H * k);
    const c = document.createElement("canvas"); c.width = w; c.height = h; const x = c.getContext("2d", { willReadFrequently: true }); x.drawImage(img, 0, 0, w, h);
    const figs = cutGreen(x.getImageData(0, 0, w, h).data, w, h, rows);
    if (!figs) throw new Error("This sheet needs one flat green background (#00FF00). Ask the image AI for it again, or choose Plain sheet in Cut as.");
    const looks = [];
    for (let r = 0; r < rows; r++) { const four = figs.slice(r * 4, r * 4 + 4), nm = String(sheet.names[r] || "Look " + (r + 1)).slice(0, 40); if (four[0]) looks.push({ name: nm, group: "", note: "", y: 0, figs: four.map((f) => f || four[0]) }); }
    return { cols: 4, cell: 0, looks, title: String(sheet.series || "").slice(0, 40) };
  }
  window.PcmRankySheet = { sliceSheet, sheetList, cutPoses, gridMeta };
  let ownOpen = false; // the My own form stays open while you add several looks
  let drag = null, dragDone = false, dragUpOn = false, ownQ = "", sheetCuts = null, sheetPick = new Set(), sheetBusy = ""; // Split a sheet: the looks found, which are ticked
  const sheetBox = () => sheetBusy ? '<div class="rk-sheet"><small>' + esc(sheetBusy) + "</small></div>" : !sheetCuts ? "" : '<div class="rk-sheet"><small>' + (sheetCuts.length ? sheetCuts.length + " looks found, in order (row by row, left to right). Tick the ones to add:" : "No looks found. The sheet needs a plain light background with space between the looks.") + '</small><div class="rk-ownlist">'
    + sheetCuts.map((c, i) => '<label class="rk-ownit' + (sheetPick.has(i) ? " on" : "") + '"><img src="' + esc(c.src) + '" alt="" /><small><input type="checkbox" data-sheetpick="' + i + '"' + (sheetPick.has(i) ? " checked" : "") + " /> " + (c.name ? esc(c.name) : i + 1) + (ownHas(c) ? ' <em class="rk-had">already added</em>' : "") + "</small></label>").join("")
    + '</div><div class="rk-ownbtns"><button type="button" data-sheetno>Cancel</button>' + (sheetCuts.length ? '<button type="button" data-sheetadd>Add ticked (' + sheetPick.size + ")</button>" : "") + "</div></div>";
  const svgSrc = (code) => { const t = String(code || "").trim().replace(/^<\?xml[^>]*>\s*/i, ""); if (!/^<svg[\s>]/i.test(t) || !/<\/svg>\s*$/i.test(t)) throw new Error("Paste SVG code that starts with <svg and ends with </svg>."); if (t.length > OWN_MAX) throw new Error("That code is over 1 MB."); return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(t); };
  // pinned looks: one click wears it, Ctrl+click adds/removes it from the looks Ranky takes turns through
  const pinPicks = () => { const o = ownSet(G), cur = avOf(G) === "own" ? ownIdx(G) : -1, rot = o.byDay || o.turns > 0;
    const chain = rot ? ownChainArt(o).filter((i) => o.list[i]) : [], show = chain.concat(o.list.map((x, i) => i).filter((i) => o.list[i].pin && !chain.includes(i))); // every marked look (in switching order), then pinned ones
    return show.map((i) => { const x = o.list[i]; return '<button type="button" data-pin="' + i + '" class="' + (rot && x.day ? "turn" : "") + '"' + (rot && x.day ? ' data-turn="' + (ownChainArt(o).indexOf(i) + 1) + '"' : "") + ' title="' + esc((x.name || "Pinned look") + " - click to wear, Ctrl+click to mark or unmark it for switching") + '" aria-pressed="' + (i === cur) + '"><img class="rk-ownpick" ' + picAttr(x.mini || x.src) + ' alt="" /><small>' + esc(String(x.name || "Pinned").split(" ")[0].slice(0, 12)) + "</small></button>"; }).join(""); };
  const ownPick = () => pinPicks() + (ownSrc(G) ? '<button type="button" data-look="own" title="Your own look' + (ownSet(G).byDay ? "s (they change with your day)" : "") + '" aria-pressed="' + (lookNow() === "own") + '"><img class="rk-ownpick" ' + picAttr(ownSrc(G)) + ' alt="" /><small>Mine</small></button><button type="button" data-ownx title="Remove all your own looks (asks once more)"><b class="rk-ownplus">\u2715</b><small>Remove</small></button>' : "")
    + '<button type="button" data-ownadd title="Use your own pictures or SVG for Ranky (stays on this computer)"><b class="rk-ownplus">＋</b><small>My own</small></button>';
  // The list of your looks: Stay on one look / Change through my day, then the looks: click one to wear it, ◀ earlier, ✕ remove, In my day.
  const ownList = () => { const o = ownSet(G), n = o.list.length, goal = dayGoal(G), cur = ownIdx(G), ch = ownChainArt(o); if (!n) return "";
    const owngrp = (l, i) => { const x = l[i], p = l[i - 1] || {}, sc = !!x.set && x.set !== (p.set || ""), gc = !!x.group && (sc || x.group !== p.group); const inSet = sc && l.length > 1 && l.some((y) => (y.set || "") !== (x.set || "")) ? l.filter((y) => (y.set || "") === (x.set || "")) : null;
      return sc || gc ? '<b class="rk-owngrp">' + esc([sc ? x.set : "", gc ? x.group : ""].filter(Boolean).join(" \u00b7 ")) + (inSet ? '<label class="rk-setuse" title="Mark every look in this set, so it takes part in Take turns or Through my day"><input type="checkbox" data-ownsetuse="' + esc(x.set || "") + '"' + (inSet.every((y) => y.day) ? " checked" : "") + " /> Use this set</label>" : "") + "</b>" : ""; };
    const day = !!o.byDay && n > 1, turns = !day && Number(o.turns) > 0 && n > 1, tgt = goal ? hm(goal) + " target" : "day's target";
    const rot = day || turns, marked = o.list.filter((x) => x.day).length, nowName = cur >= 0 && o.list[cur] ? String(o.list[cur].name || "look " + (cur + 1)) : "";
    const tsel = '<select data-ownturns aria-label="Minutes between looks">' + [["move", "each Move, then 1 sec"], [0.5, "30 sec"], [1, "1 min"], [2, "2 min"], [3, "3 min"], [5, "5 min"], [10, "10 min"], [15, "15 min"], [30, "30 min"], [60, "60 min"]].map(([m, t]) => '<option value="' + m + '"' + ((m === "move" ? o.turnsMove : !o.turnsMove && Math.abs((Number(o.turns) || 5) - m) < 1e-6) ? " selected" : "") + ">" + t + "</option>").join("") + "</select>";
    const two = "Add 2 or more looks first.";
    const mode = '<div class="rk-ownmode" role="radiogroup" aria-label="How Ranky uses your looks">'
      + '<label><input type="radio" name="rkownmode" data-ownmode="stay"' + (rot ? "" : " checked") + ' /> <b>One look</b><small>Ranky wears the look you click.</small></label>'
      + '<label' + (n < 2 ? ' class="off"' : "") + '><input type="radio" name="rkownmode" data-ownmode="turns"' + (turns ? " checked" : "") + (n < 2 ? " disabled" : "") + ' /> <b>Take turns</b><small>' + (n < 2 ? two : "Ranky switches between your marked looks in their number order. Choose how often in <i>Switch looks every</i> below.") + "</small></label>"
      + '<label' + (n < 2 ? ' class="off"' : "") + '><input type="radio" name="rkownmode" data-ownmode="day"' + (day ? " checked" : "") + (n < 2 ? " disabled" : "") + ' /> <b>Through my day</b><small>' + (n < 2 ? two : "Ranky moves through your marked looks in number order as your tracked time grows: the first at the start of the day, the last at your " + esc(tgt) + ". \u25C0 moves a look earlier.") + "</small></label></div>"
      + (n > 1 ? '<div class="rk-ownhelp"><b>Mark the looks to switch between:</b> Ctrl+click a look, or hold the mouse on a look and drag across others, or mark a whole group below. Marked looks get a gold number: the order Ranky switches in (\u25C0 moves a look one place earlier). A plain click wears just that one look.'
        + (rot ? '<span class="rk-ownnow">' + ownNowInner() + "</span>" : "") + "</div>" : "");
    const st = G.settings || {}, every = Number(st.petMoveEvery) || 0;
    const spd = '<select data-movespeed aria-label="Move speed">' + [[900, "Fast"], [1500, "Normal"], [2500, "Slow"], [4000, "Very slow"]].map(([v, t]) => '<option value="' + v + '"' + (moveMs() === v ? " selected" : "") + ">" + t + "</option>").join("") + "</select>";
    const row = (lbl, ctl) => '<div class="rk-row"><span class="rk-lbl">' + lbl + '</span><div class="rk-ctl">' + ctl + "</div></div>";
    const lon = o.listOn >= 0 && o.lists[o.listOn] ? o.listOn : -1;
    const lists = n > 1 ? row("Saved lists", '<select data-ownlist aria-label="Saved switch lists"><option value="">' + (o.lists.length ? "Use a saved list\u2026" : "None saved yet") + "</option>" + o.lists.map((l, k) => '<option value="' + k + '"' + (k === lon ? " selected" : "") + ">" + esc(l.name) + " (" + l.marks.length + ")</option>").join("") + '</select><button type="button" class="pri" data-ownlistnew title="Clears every mark, so you can mark this list\u2019s looks from scratch">+ New empty list</button><button type="button" data-ownlistsave>Save marks as a new list</button>' + (lon >= 0 ? '<button type="button" data-ownlistupd>Save changes to \u201c' + esc(o.lists[lon].name) + '\u201d</button><button type="button" data-ownlistren>Rename</button><button type="button" data-ownlistdel>Delete \u201c' + esc(o.lists[lon].name) + "\u201d</button>" : "") + '<span class="rk-listname" hidden><input type="text" data-ownlistname maxlength="40" placeholder="Name, e.g. Work week" aria-label="List name" /><button type="button" class="pri" data-ownlistok>Save</button></span><small class="rk-hint">' + (lon >= 0 ? "Using <b>" + esc(o.lists[lon].name) + "</b>. Change its marks, then Save changes. " : "") + "<b>+ New empty list</b> clears all marks: then mark the looks you want (Ctrl+click, drag, or Use this set) and press Save.</small>") : "";
    const chip = (k, t) => '<label class="rk-chip"><input type="checkbox" data-moveopt="' + k + '"' + (st[k] !== false ? " checked" : "") + " /> " + t + "</label>";
    const moves = '<div class="rk-panel">' + lists + "__TICK__" + (turns ? row("Switch looks every", tsel + (G.settings && G.settings.petDesktop ? ' <button type="button" data-desksync title="Sends every marked look to the desktop Ranky again, so both switch together">Sync desktop Ranky now</button> <span class="rk-syncmsg" aria-live="polite">' + esc(deskSyncMsg) + "</span>" : "") + '<small class="rk-hint">How long each marked look stays before the next one comes in.</small>') : "") + row("Move speed", spd + '<small class="rk-hint">How fast a look plays its pictures during a Move.</small>') + row("Play Moves", '<select data-moveevery aria-label="Play moves">' + [[0, "only when something happens"], [-1, "non-stop: each Move, then 1 sec"], [0.5, "every 30 sec"], [1, "every 1 min"], [2, "every 2 min"], [3, "every 3 min"], [5, "every 5 min"], [10, "every 10 min"], [15, "every 15 min"], [30, "every 30 min"], [60, "every 60 min"]].map(([v, t]) => '<option value="' + v + '"' + (every === v ? " selected" : "") + ">" + t + "</option>").join("") + "</select>" + chip("petMoveDone", "when a task is done") + chip("petMoveOver", "when a task passes its estimate") + '<small class="rk-hint">Plays the current look\u2019s Move. It does not change the look.</small>') + "</div>";
    const sets = [...new Set(o.list.map((x) => x.set || ""))];
    const tick = n > 1 ? row("Mark a group", '<select data-owntickset aria-label="Which looks"><option value="*">All sets</option>' + sets.map((s) => '<option value="' + esc(s) + '">' + esc(s || "My other looks") + "</option>").join("") + '</select><select data-owntickwho aria-label="Who"><option value="*">Everyone</option><option>Men</option><option>Women</option><option value="pin">Pinned \u2605</option></select><button type="button" class="pri" data-owntick>Mark these</button><button type="button" data-owntickno>Clear marks</button>') : "";
    const find = o.list.length > 6 ? '<input type="search" class="rk-ownq" data-ownq placeholder="Search your looks (name, set, men, women)" aria-label="Search your looks" value="' + esc(ownQ) + '" />' : "";
    return mode + moves.replace("__TICK__", () => tick) + find + '<div class="rk-ownlist">' + o.list.map((x, i) => owngrp(o.list, i) + '<div class="rk-ownit' + (i === cur ? " on" : "") + (rot && x.day ? " turn" : "") + '"' + (rot && x.day ? ' data-turn="' + (ownChainArt(o).indexOf(i) + 1) + '"' : "") + ' data-find="' + esc([x.name, x.set, x.group, x.note].filter(Boolean).join(" ").toLowerCase()) + '"><button type="button" data-ownuse="' + i + '" title="' + esc((x.name || "My look") + (x.note ? ": " + x.note : "")) + '"><img ' + picAttr(x.src) + ' alt="" draggable="false" /></button><small>' + (day && ch.length > 1 && ch.includes(i) ? (ch.indexOf(i) ? "from " + (goal ? hm(goal * ch.indexOf(i) / (ch.length - 1)) : Math.round(100 * ch.indexOf(i) / (ch.length - 1)) + "%") : "start") : esc(x.group ? String(x.name || i + 1) : String(i + 1))) + "</small><span>" + (i && (o.list[i - 1].set || "") === (x.set || "") ? '<button type="button" data-ownup="' + i + '" title="Move one place earlier (switching order)">\u25C0</button>' : "") + '<button type="button" data-ownpin="' + i + '" class="' + (x.pin ? "on" : "") + '" title="' + (x.pin ? "Unpin" : "Pin to the top of this card and the desktop Look menu") + '">' + (x.pin ? "\u2605" : "\u2606") + '</button><button type="button" data-owndel="' + i + '" title="Remove this look">\u2715</button></span>' + (x.poses ? '<select data-ownstay="' + i + '" title="' + esc(x.note || "Plays its poses") + '">' + [[0, "Poses: all 4"], [1, "Pose: 1 only"], [2, "Pose: 2 only"], [3, "Pose: 3 only"], [4, "Pose: 4 only"]].map(([v, t]) => '<option value="' + v + '"' + ((Number(x.stay) || 0) === v ? " selected" : "") + ">" + t + "</option>").join("") + "</select>" : '<select data-ownmove="' + i + '" title="What this look does for its special move">' + [["power", "Power up"], ["jump", "Jump"], ["ball", "Energy ball"], ["orbit", "Orbit"], ["sparks", "Sparks"]].map(([v, t]) => '<option value="' + v + '"' + ((x.move || "power") === v ? " selected" : "") + ">" + t + "</option>").join("") + "</select>") + (day || turns ? "<label class=\"rk-ownstep\" title=\"Use this look when Ranky changes looks\"><input type=\"checkbox\" data-ownstep=\"" + i + "\"" + (x.day ? " checked" : "") + " /> " + (day ? "In my day" : "In turns") + "</label>" : "") + "</div>").join("") + "</div>"; };
  const ownForm = () => '<div class="rk-ownform"' + (ownOpen ? "" : " hidden") + '>' + ownList() + '<small>Your own looks for Ranky, as many as you like. With Drive Sync signed in they are saved to your Google Drive, so a new computer or a reinstall gets them back (removed ones stay removed). Not shared with the team hub. Use only pictures you made or have the right to use.</small>'
    + (Array.isArray(G.rankyPromptSheets) && G.rankyPromptSheets.length ? '<label class="rk-cutas">Cut as <select data-sheetas aria-label="Which prompt the picture was made from"><option value="-1">Plain sheet</option>' + G.rankyPromptSheets.map((p, i) => '<option value="' + i + '"' + (sheetAs === i ? " selected" : "") + ">" + esc(p.series + ": " + p.names.join(", ")) + "</option>").join("") + "</select></label>" : "")
    + '<label class="rk-ownfile">Split a sheet of looks <input type="file" data-ownsheet multiple accept="image/png,image/gif,image/webp,image/jpeg,.zip,application/zip" /></label>' + sheetBox()
    + '<div class="rk-share">' + (ownSet(G).list.length ? '<button type="button" data-ownexport title="Saves all your looks and saved lists in one file you can share">Export my looks</button>' : "") + '<label class="rk-ownfile">Import looks <input type="file" data-ownimport accept=".json,application/json" /></label>'
    + (G.automationTab ? '<span class="rk-linkimp"><input type="url" data-owndrive placeholder="Google Drive link" aria-label="Google Drive link to looks" /><button type="button" data-owndrivego>Import from link</button></span>' : "") + "</div>"
    + '<details class="rk-pmake"' + (pmOpen ? " open" : "") + '><summary>Make a look prompt (for an image AI)</summary><div class="rk-pmform"><input type="text" data-pmseries placeholder="Series or set name" aria-label="Series or set name" value="' + esc(pmSeries) + '" />'
      + '<textarea rows="3" data-pmchars placeholder="Characters, one per line (3 make one sheet)" aria-label="Characters">' + esc(pmChars) + "</textarea>"
      + '<button type="button" data-pmgo' + (pmBusy ? " disabled" : "") + '>Make prompt</button><small>Your AI looks up each character\u2019s hair, eyes, outfit and four poses. Check the details, then paste each sheet into your image AI and add the picture here with Split a sheet of looks.</small>'
      + pmOut.map((t, i) => '<div class="rk-pmout"><b>Sheet ' + (i + 1) + "</b>"
        + (G.automationTab ? ' <select data-pmmodel="' + i + '" aria-label="NVIDIA image model">' + (nvLive.length ? nvLive.map((m) => '<option value="' + esc(m) + '"' + (m === G.rankyNvImgModel ? " selected" : "") + ">" + esc(m.split("/")[1]) + "</option>").join("") : '<option value="">' + (nvChecked ? "No NVIDIA picture model answers your key" : "Checking NVIDIA\u2019s picture models\u2026") + "</option>") + '</select> <button type="button" data-pmimg="' + i + '">Try NVIDIA picture</button>' : "")
        + '<div class="rk-pmbox"><button type="button" class="rk-pmcopy" data-pmcopy="' + i + '">Copy</button><pre>' + esc(t) + "</pre></div>" + (pmImg[i] ? '<img class="rk-pmimg" src="' + esc(pmImg[i]) + '" alt="" /><button type="button" data-pmuse="' + i + '">Use this picture</button>' : "") + "</div>").join("") + "</div></details>"
    + (G.teamLooksPack && G.teamLooksPack.id ? '<div class="rk-share"><button type="button" data-teamlooks title="Adds the looks your team shares that you don\u2019t have yet. After that, new ones are added by themselves">Get team looks</button><small>' + esc(G.teamLooksPack.name || "") + (G.teamLooksPack.at ? " \u00b7 updated " + esc(new Date(G.teamLooksPack.at).toLocaleDateString()) : "") + "</small></div>" : "")
    + (G.automationTab ? '<div class="rk-share"><span class="rk-linkimp"><input type="url" data-teamlink placeholder="Google Drive link for your team" aria-label="Team looks link" value="' + esc(G.teamLooksPack && G.teamLooksPack.id ? "https://drive.google.com/file/d/" + G.teamLooksPack.id + "/view" : "") + '" /><button type="button" data-teamlinksave>Save for my team</button></span><details class="rk-teamhow"><summary>How to update the team looks later</summary><ol>'
        + "<li>Ranky \u203a palette icon \u203a \uff0b My own \u203a <b>Export my looks</b> (ranky-looks.json goes to Downloads).</li>"
        + "<li>drive.google.com: right-click your shared looks file \u203a <b>File information</b> \u203a <b>Manage versions</b> \u203a <b>Upload new version</b> \u203a pick the new ranky-looks.json \u203a Close.</li>"
        + "<li>The link stays the same. Teammates who pressed <b>Get team looks</b> before get the new looks by themselves within a few hours; others press it once.</li></ol></details></div>" : "")
    + (G.automationTab ? (() => { const p = G.rankyPackFile, url = p && p.id ? "https://drive.google.com/file/d/" + p.id + "/view" : "";
        return '<div class="rk-share"><label class="rk-ownfile">' + (url ? "Replace shared file" : "Upload a file to share") + ' <input type="file" data-packup accept=".zip,application/zip,.json,application/json,image/png,image/webp,image/jpeg,image/gif" /></label>'
          + (url ? '<span class="rk-linkimp"><input type="text" readonly value="' + esc(url) + '" aria-label="Shared file link" /><button type="button" data-packcopy>Copy link</button></span><small>' + esc(p.name || "") + (p.at ? " \u00b7 updated " + esc(new Date(p.at).toLocaleString()) : "") + "</small>" : "") + "</div>"; })() : "")
    + '<label class="rk-ownfile">Attach a picture <input type="file" accept="image/png,image/gif,image/webp,image/jpeg,image/svg+xml,.svg" /></label>'
    + '<textarea rows="3" spellcheck="false" placeholder="…or paste SVG code (&lt;svg …&gt; … &lt;/svg&gt;)"></textarea>'
    + '<div class="rk-ownbtns"><span class="rk-ownmsg" aria-live="polite">' + esc(ownMsgT) + "</span>" + (ownSrc(G) ? '<button type="button" data-ownrm>Remove all mine</button>' : "") + '<button type="button" data-ownsave>Add this look</button></div></div>';
  const costumePicks = () => Object.keys(COSTUMES).map((k) => '<button type="button" data-look="c:' + k + '" title="' + esc(COSTUMES[k].name) + '" aria-pressed="' + (lookNow() === "c:" + k) + '">' + svg("happy", "", k, 0) + "<small>" + esc(COSTUMES[k].name) + "</small></button>").join("");
  let sizeKey = "";
  function paint() {
    const now = Date.now(), off = !!(G.settings && G.settings.petOff);
    row.hidden = off;
    place();
    if (off) return;
    nudges = nudgesFrom(G, now);
    const live = nudges.filter((n) => !snoozed(n.key));
    const m0 = moodFrom(nudges, now, partyUntil, G), fl = G.rankyFeel || {};
    const m = m0 === "party" || !(Number(fl.until) > now) || !fl.mood ? m0 : fl.mood; // a reaction to news (background rankyFeel), the same face as the desktop Ranky
    document.documentElement.classList.toggle("rk-nologo", !!(G.settings && G.settings.petLogo === false)); // General › Ranky: no RankMeTop logo
    const wx = wxKind(), av = avOf(G), hs = 0, look = m + "|" + wx + "|" + av + (av === "own" ? ownIdx(G) + ":" + !!((ownCur(G) || {}).eyes) : ""); // an own look redraws when the day moves it on
    row.classList.toggle("calm", !!(G.settings && G.settings.petCalm)); // Calm Ranky (General › Ranky), at once
    if (m0 !== sentMood || now - sentAt > 600000) { sentMood = m0; sentAt = now; chrome.storage.local.set({ rankyMood: { mood: m0, at: now } }).catch(() => {}); } // the desktop Ranky shows the same face
    if (look !== mood && (av !== "own" || wear(ownCur(G)))) { // its pictures are still loading: the look before stays until they are in
      mood = look; me.innerHTML = draw(m, wx, av, hs) + conf; if (av === "own") wearNext();
      me.title = (av === "ranky" ? "" : "Look: " + (av === "own" ? "your own" : COSTUMES[av].name) + " - change it on my card\n") + "Drag me around, double-click for a trick"; for (const k of ["happy", "worried", "alert", "sleepy", "party", "anxious", "sad", "angry", "annoyed", "tired", "relax"]) row.classList.toggle(k, k === m); 
    }
    const put = (e, h) => { if (e._h !== h) { e._h = h; e.innerHTML = h; } }; // only real changes: every redraw wakes the page's watchers
    badge.hidden = !live.length; put(badge, String(live.length));
    // The bubble: a fresh line (a click, a party), else the top nudge that isn't snoozed.
    const top = live[0];
    if (lineUntil > now) { bub.hidden = false; put(bub, esc(line) + '<button type="button" class="x" aria-label="Close">×</button>'); bub.dataset.key = ""; }
    else if (top) { bub.hidden = false; put(bub, esc(top.ico + " " + top.text) + '<button type="button" class="x" aria-label="Quiet for 2 hours" title="Quiet for 2 hours">×</button>'); bub.dataset.key = top.key; shownKey = top.key; }
    else { // nothing needs you: a line from Ranky and today's numbers
      if (!idleLine || idleMood !== m) { idleLine = pick(LINES[m] || LINES.happy); idleMood = m; }
      const st = G.clickupState || {}, sp = Number(st.spentMs) || 0, es = Number(st.estimateMs) || 0;
      bub.hidden = false; bub.dataset.key = "";
      put(bub, esc(idleLine) + (sp || es ? '<span class="sub">Today: ' + esc(hm(sp)) + " tracked" + (es ? " of " + esc(hm(es)) + " planned" : "") + "</span>" : ""));
    }
    const sk = [nav.clientHeight, bub._h, badge.hidden, document.documentElement.className].join("|"); if (sk !== sizeKey) { sizeKey = sk; sizeUp(); } // the sidebar's own changes are watched separately
    if (!card.hidden) paintNudges();
  }
  function say(t, ms) { line = t; lineUntil = Date.now() + (ms || 5000); paint(); setTimeout(paint, (ms || 5000) + 50); }
  // A big Ranky beside the search box while it looks (any search), gone when the search closes.
  function bigPet(q) {
    const box = document.querySelector(".pcs-back .pcs-box"), back = box && box.closest(".pcs-back"); // other pop-ups reuse .pcs-back
    if (!back || !box || back.querySelector(".pet-big")) return;
    const el = document.createElement("div");
    el.className = "pet-big";
    el.innerHTML = '<div class="pet-big-bub">' + esc(q ? "Let me look that up…" : "What shall we find?") + '</div><div class="pet-big-me">' + draw("search", wxKind(), avOf(G), 0) + "</div>";
    back.appendChild(el);
    const bub = el.querySelector(".pet-big-bub"), input = back.querySelector("input"), res = back.querySelector(".pcs-res");
    const spot = () => { // left of the box, or under it when the window is narrow
      const b = box.getBoundingClientRect();
      if (b.left > 175) { el.style.left = b.left - 165 + "px"; el.style.top = b.top + 8 + "px"; }
      else { el.style.left = Math.max(8, b.left + b.width / 2 - 75) + "px"; el.style.top = Math.min(innerHeight - 200, b.bottom + 12) + "px"; }
    };
    spot();
    let t = 0;
    const said = () => {
      clearTimeout(t);
      const v = (input && input.value.trim()) || "";
      el.classList.remove("found");
      bub.textContent = v ? "Looking for \u201C" + (v.length > 40 ? v.slice(0, 40) + "…" : v) + "\u201D…" : "What shall we find?";
      t = setTimeout(() => {
        if (!el.isConnected) return;
        const n = res ? res.querySelectorAll(".pcs-it:not(.ai)").length : 0;
        bub.textContent = !v ? "What shall we find?" : n ? "Here's what I found 👉" : "Nothing here - try Ask AI below 👉";
        void el.offsetWidth; el.classList.add("found");
      }, 900);
    };
    if (input) input.addEventListener("input", said);
    addEventListener("resize", spot);
    new MutationObserver((m, o) => { if (!back.isConnected) { o.disconnect(); removeEventListener("resize", spot); clearTimeout(t); } }).observe(document.body, { childList: true });
    if (q || (input && input.value.trim())) said();
  }
  // ---- the card: chat with Ranky ----
  const chat = []; // { who: "me" | "rk", text, guides, links } - the chat now, kept across reloads (storage rankyChat)
  // Saved chats (⭐ on the card): storage rankySaved [{ id, title, at, msgs }], newest first, up to 40.
  let saved = [], view = "chat", savedId = ""; // savedId: the saved chat this one came from (⭐ updates it)
  const slim = (m) => ({ who: m.who, text: String(m.text || "").slice(0, 4000), links: m.links || undefined, guides: m.guides ? m.guides.map((g) => ({ id: g.id, title: g.title })) : undefined, task: m.task || undefined });
  let chatSaveQ = 0;
  const keepChat = () => { clearTimeout(chatSaveQ); chatSaveQ = setTimeout(() => chrome.storage.local.set({ rankyChat: { at: Date.now(), from: savedId, msgs: chat.filter((m) => !m.tmp).slice(-80).map(slim) } }).catch(() => {}), 400); };
  chrome.storage.local.get(["rankyChat", "rankySaved"]).then((g) => {
    saved = Array.isArray(g.rankySaved) ? g.rankySaved : [];
    const c = g.rankyChat;
    if (c && Array.isArray(c.msgs) && !chat.length) { chat.push(...c.msgs); savedId = c.from || ""; }
  }).catch(() => {});
  const titleOf = (msgs) => { const q = (msgs.find((m) => m.who === "me") || {}).text || "Chat with Ranky"; return q.length > 60 ? q.slice(0, 60).replace(/\s+\S*$/, "") + "…" : q; };
  async function saveChat() {
    const msgs = chat.filter((m) => !m.tmp).map(slim);
    if (!msgs.length) return;
    const g = await chrome.storage.local.get("rankySaved").catch(() => ({}));
    let list = Array.isArray(g.rankySaved) ? g.rankySaved : [];
    const old = savedId && list.find((x) => x.id === savedId);
    const it = { id: old ? old.id : "c" + Date.now().toString(36), title: old ? old.title : titleOf(msgs), at: Date.now(), msgs };
    list = [it].concat(list.filter((x) => x.id !== it.id)).slice(0, 40);
    savedId = it.id; saved = list;
    await chrome.storage.local.set({ rankySaved: list }).catch(() => {});
    keepChat();
  }
  // 🗑: wipe the chat on screen (its saved copy too, if it came from Saved chats).
  async function deleteChat() {
    if (!chat.some((m) => !m.tmp)) return;
    const fromSaved = savedId && saved.some((x) => x.id === savedId);
    if (!confirm("Delete this chat" + (fromSaved ? " and its saved copy" : "") + "? This can't be undone.")) return;
    if (fromSaved) { saved = saved.filter((x) => x.id !== savedId); await chrome.storage.local.set({ rankySaved: saved }).catch(() => {}); }
    newChat();
  }
  function newChat() { chat.length = 0; savedId = ""; if (busy) busy.abort(); keepChat(); view = "chat"; paintCard(); }
  let busy = null; // AbortController of the answer being written
  let atts = []; // pictures / text files waiting to be sent with the next question
  // Ranky answers anything; about the user's own day and the extension it sticks to what it is given (shared with ranky-desk-ask.js)
  const RANKY_SYSTEM = "You are Ranky, the friendly AI helper inside a Chrome extension that manages ClickUp tasks and time for an SEO team member. " +
    "You can answer anything: work, SEO, websites, writing, code, general knowledge, and what is in attached pictures and files. " +
    "For questions about the user's day, tasks, meetings, Slack or the extension itself, use ONLY the facts and how-to entries given; never invent extension features, buttons, tasks, numbers or names, and say you don't know if they don't cover it. The current date and time are in the facts: use them for anything about today or now. Never guess anything that changes or that you can't know for sure (the time in another place, today's news, prices, exchange rates, weather, scores, live website data): say you don't have that information. If you aren't sure a fact is right, say so instead of making one up. You can't do things yourself (start, stop or pause a timer, complete or change a task, set reminders or rules): those are done by the app before you're asked, so never say you did one. If asked to do one, say you couldn't do that." +
    "For anything else, answer from your own knowledge. Be clear and plain: one to three sentences for a simple question, short steps or lines starting with - when more is needed. No markdown headings, no tables. Reply in the language the user writes in (for example Nepali in Devanagari), keeping task names, client names and the extension's button names as they are.";
  const IC = (d) => '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + d + "</svg>";
  const ICON = {
    look: IC('<circle cx="13.5" cy="6.5" r="1.2"/><circle cx="17.5" cy="10.5" r="1.2"/><circle cx="8.5" cy="7.5" r="1.2"/><circle cx="6.5" cy="12.5" r="1.2"/><path d="M12 2a10 10 0 0 0 0 20c.9 0 1.6-.7 1.6-1.6 0-.4-.2-.8-.4-1.1-.3-.3-.4-.7-.4-1.1 0-.9.7-1.6 1.6-1.6H16a6 6 0 0 0 6-6c0-4.9-4.5-8.6-10-8.6z"/>'),
    plus: IC('<path d="M12 5v14M5 12h14"/>'),
    saved: IC('<path d="M4 4h6l2 2h8v13H4z"/>'),
    star: IC('<path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1 6.2L12 17.3 6.5 20.2l1-6.2L3 9.6l6.2-.9z"/>'),
    starOn: IC('<path fill="currentColor" d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1 6.2L12 17.3 6.5 20.2l1-6.2L3 9.6l6.2-.9z"/>'),
    full: IC('<path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/>'),
    small: IC('<path d="M4 14h6v6M20 10h-6V4M14 10l7-7M3 21l7-7"/>'),
    close: IC('<path d="M18 6 6 18M6 6l12 12"/>'),
    mic: IC('<rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10v1a7 7 0 0 0 14 0v-1M12 18v4M8 22h8"/>'),
    search: IC('<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>'),
    trash: IC('<path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14"/>'),
    vol: IC('<path d="M11 5 6 9H2v6h4l5 4zM15.5 8.5a5 5 0 0 1 0 7M19 5a10 10 0 0 1 0 14"/>'),
    volOff: IC('<path d="M11 5 6 9H2v6h4l5 4zM22 9l-6 6M16 9l6 6"/>'),
    send: IC('<path d="M22 2 11 13M22 2l-7 20-4-9-9-4z"/>'),
  };
  const QUICK = [["cards", "My cards"], ["day", "How's my day?"], ["next", "What should I do next?"], ["meet", "Next meeting?"], ["missed", "What did I miss on Slack?"], ["docs", "Docs shared on Slack"], ["follow", "What's new on what I follow?"]];
  let spokeLast; // the last answer read aloud (undefined until the first paint, so an old chat isn't read out)
  function paintChat() {
    const box = card.querySelector(".chat");
    if (!box) return;
    if (view === "cards") { view = "chat"; card.classList.remove("sv", "cards"); }
    box.hidden = !chat.length && !busy;
    box.innerHTML = chat.map((m, i) => '<div class="msg ' + m.who + '">' + esc(m.text) +
      (m.guides || []).map((g, j) => '<button type="button" class="og" data-g="' + i + "." + j + '">Open: ' + esc(g.title) + " ›</button>").join("") +
      (m.links || []).map((l) => '<a class="og"' + (l.view ? "" : " data-noview") + ' href="' + esc(l.href) + '" target="_blank" rel="noopener">' + esc(l.t) + " ↗</a>").join("") + "</div>").join("") +
      (busy ? '<div class="msg rk wait">Thinking…</div>' : "");
    box.querySelectorAll("[data-g]").forEach((b) => { b.onclick = () => { const [i, j] = b.dataset.g.split(".").map(Number), g = chat[i].guides[j]; card.hidden = true; if (window.PcmSearch && window.PcmSearch.goGuide) window.PcmSearch.goGuide(g.id); }; });
    box.scrollTop = box.scrollHeight;
    keepChat();
    const last = chat[chat.length - 1];
    if (last && last.who === "rk" && last !== spokeLast && !busy) { if (spokeLast !== undefined && Voice.on()) Voice.say(last.text); spokeLast = last; }
    const st = card.querySelector("[data-save]");
    if (st) { const on = !!savedId && saved.some((x) => x.id === savedId); st.innerHTML = on ? ICON.starOn : ICON.star; st.title = on ? "Saved - press again to save what's new in it" : "Save this chat (it stays in Saved chats)"; }
  }
  // The cards of the home page (home-cards.js), one under the other. The next question goes back to the chat.
  function paintCards() {
    const box = card.querySelector(".chat");
    if (!box) return;
    box.hidden = false;
    box.innerHTML = '<div class="sv-h"><button type="button" class="sv-back" title="Back (Esc)">‹ Back</button><b>My cards</b><button type="button" class="sv-all" style="color:inherit" aria-pressed="false" title="Choose the cards, their order and the task statuses">Customise</button></div><div id="rankyCards"></div>';
    box.scrollTop = 0;
    box.querySelector(".sv-back").onclick = () => { view = "chat"; paintCard(); };
    window.PcmHome.mount(box.lastElementChild, { small: true }).then((h) => { const b = box.querySelector(".sv-all"); if (b) b.onclick = () => { const on = b.getAttribute("aria-pressed") !== "true"; b.setAttribute("aria-pressed", String(on)); b.textContent = on ? "Done" : "Customise"; h.edit(on); }; });
  }
  // Saved chats: the list (open one to read it or carry on; × deletes it).
  function paintSaved() {
    const box = card.querySelector(".chat");
    if (!box) return;
    box.hidden = false;
    box.innerHTML = '<div class="sv-h"><button type="button" class="sv-back" title="Back (Esc)">‹ Back</button><b>Saved chats</b>' + (saved.length ? '<button type="button" class="sv-all" title="Delete every saved chat">Delete all</button>' : "") + "</div>" +
      (saved.length ? saved.map((x, i) => '<div class="sv-row"><button type="button" class="sv-open" data-i="' + i + '"><span>' + esc(x.title) + "</span><small>" + esc(new Date(x.at).toLocaleString([], { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })) + " · " + x.msgs.length + " messages</small></button>" +
        '<button type="button" class="sv-del" data-i="' + i + '" title="Delete this saved chat" aria-label="Delete">×</button></div>').join("")
        : '<div class="sv-none">Nothing saved yet. Press ☆ at the top of a chat to keep it here.</div>');
    box.querySelector(".sv-back").onclick = () => { view = "chat"; paintCard(); };
    const all = box.querySelector(".sv-all");
    if (all) all.onclick = async () => {
      if (!confirm("Delete all " + saved.length + " saved chats? This can't be undone.")) return;
      saved = []; savedId = ""; await chrome.storage.local.set({ rankySaved: [] }).catch(() => {}); paintCard();
    };
    box.querySelectorAll(".sv-open").forEach((b) => { b.onclick = () => { const x = saved[Number(b.dataset.i)]; if (!x) return; chat.length = 0; chat.push(...x.msgs); savedId = x.id; view = "chat"; paintCard(); }; });
    box.querySelectorAll(".sv-del").forEach((b) => { b.onclick = async () => {
      const x = saved[Number(b.dataset.i)]; if (!x) return;
      if (!confirm("Delete the saved chat \u201c" + x.title + "\u201d? This can't be undone.")) return;
      saved = saved.filter((y) => y.id !== x.id); if (savedId === x.id) savedId = "";
      await chrome.storage.local.set({ rankySaved: saved }).catch(() => {}); paintSaved();
    }; });
  }
  // Full screen: the chat fills the window (⤢ / Esc goes back to the small card).
  const setFull = (on) => { card.classList.toggle("full", on); place(); paintNudges(); const b = card.querySelector("[data-full]"); if (b) { b.innerHTML = on ? ICON.small : ICON.full; b.title = on ? "Back to the small chat (Esc)" : "Full screen"; } };
  function paintNudges() {
    const nl = card.querySelector(".nl");
    if (!nl) return;
    // one folded line under the chat ("4 things need you ▸"); the list opens on click (remembered), full screen shows it all
    const open = card.classList.contains("full") || localStorage.getItem("rkNudgesOpen") === "1";
    nl.innerHTML = nudges.length ? '<button type="button" class="nl-sum" data-nltog aria-expanded="' + open + '">' + (nudges.length === 1 ? "1 thing needs you" : nudges.length + " things need you") + ' <span>' + (open ? "\u25BE" : "\u25B8") + "</span></button>"
      + (open ? nudges.map((n, i) => '<button type="button" data-n="' + i + '">' + esc(n.ico + " " + n.text) + "</button>").join("") : "") : "";
    nl.querySelectorAll("[data-n]").forEach((b) => { b.onclick = () => { card.hidden = true; goto(nudges[Number(b.dataset.n)].act); }; });
    const tog = nl.querySelector("[data-nltog]"); if (tog) tog.onclick = () => { localStorage.setItem("rkNudgesOpen", open ? "0" : "1"); paintNudges(); };
  }
  function openSearch(q) {
    card.hidden = true;
    if (!window.PcmSearch) return;
    Promise.resolve(window.PcmSearch.open()).catch(() => {});
    // open() keeps loading tasks after the box shows: fill it in as soon as the box is there.
    let tries = 0;
    const fill = () => {
      const box = document.querySelector(".pcs-back .pcs-box input");
      if (!box) { if (++tries < 40) setTimeout(fill, 50); return; }
      bigPet(q);
      if (q) { box.value = q; box.dispatchEvent(new Event("input", { bubbles: true })); }
    };
    fill();
  }
  // A question: my day / next / meeting are answered from what the extension already
  // knows (instant). Anything else goes to Chrome's built-in AI, on this computer only,
  // with today's facts and the closest How-to entries; it may only point at those entries.
  // ---- Ranky acting on a request, and answering about one task ----
  const sendBg = (m, ms) => new Promise((ok) => {
    const to = setTimeout(() => ok(null), ms || 20000);
    try { chrome.runtime.sendMessage(m, (r) => { clearTimeout(to); void chrome.runtime.lastError; ok(r || null); }); } catch (e) { clearTimeout(to); ok(null); }
  });
  const knownTasks = () => { const st = G.clickupState || {}; return [].concat(st.tasks || [], st.deadlineTasks || [], st.trackedTasks || [], (G.insOpenCache && G.insOpenCache.tasks) || []).filter((t) => t && t.id); };
  const WORD_SKIP = /^(this|that|task|tasks|what|which|about|could|would|should|leave|comment|complete|finish|timer|stop|done|with|from|there|their|them|have|need|does|into|it's|make)$/;
  // "This task": one named in the question, else the task open in the panel, else the one my timer is on.
  function taskFor(q) {
    const all = knownTasks(), words = String(q || "").toLowerCase().match(/[a-z0-9]{4,}/g) || [];
    const quoted = (String(q || "").match(/["“]([^"”]{4,})["”]/) || [])[1];
    let best = null, bestN = 1;
    for (const t of all) {
      const n0 = String(t.name || "").toLowerCase();
      if (quoted && n0.includes(quoted.toLowerCase())) return { id: String(t.id), name: t.name, how: "named" };
      const n = words.filter((w) => !WORD_SKIP.test(w) && n0.includes(w)).length;
      if (n > bestN) { best = t; bestN = n; }
    }
    if (best) return { id: String(best.id), name: best.name, how: "named" };
    const p = [...document.querySelectorAll(".pcm-panel[data-task-id]")].filter((x) => x.offsetParent).pop();
    if (p) { const id = p.dataset.taskId, t = all.find((x) => String(x.id) === String(id)); return { id: String(id), name: (t && t.name) || (p.querySelector("b, h3, h4") || {}).textContent || "this task", how: "open" }; }
    const run = (G.clickupState || {}).running;
    if (run && run.taskId) return { id: String(run.taskId), name: run.taskName || run.name || "the running task", how: "running" };
    return null;
  }
  const clockTxt = (t) => new Date(t).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) + (new Date(t).toDateString() === new Date().toDateString() ? "" : " tomorrow");
  // A request Ranky can carry out. true = handled (answered in the chat).
  async function runCommand(q, now) {
    // "cancel it" / "undo that" right after Ranky set something automatic: that one
    const lastRk = chat.slice(0, -1).reverse().find((m) => m.who === "rk");
    const c = /^\s*(please\s+)?(cancel|undo|remove)(\s+(it|that|this))?\W*$/i.test(q) && lastRk && /cancel it" to undo/.test(lastRk.text) ? { act: "cancel", task: lastRk.task } : parseCmd(q, now);
    if (!c || c.slash) return false; // /commands: the background runs them (the console's own, same as the desktop chat)
    const say = (text, links) => { chat.push({ who: "rk", text, links: links || [] }); paintChat(); return true; };
    if (c.act === "wait") return say(globalThis.PcmRankyCmd.CANT_WAIT);
    if (c.act === "follow") {
      const k = (s) => String(s || "").toLowerCase();
      const pool = [].concat(((G.slackMentions || {}).items) || [], ((G.rankyFeed || {}).items) || []).filter((x) => x && x.k && x.text);
      const hits = pool.filter((x) => (!c.who || k(x.whoName).split(/\s+/).some((w) => w && (w === c.who.split(/\s+/)[0] || w.startsWith(c.who.split(/\s+/)[0])))))
        .map((x) => ({ x, n: c.about.filter((w) => k(x.text).includes(w)).length })).filter((h) => !c.about.length || h.n > 0 || c.who)
        .sort((a, b) => b.n - a.n || b.x.at - a.x.at);
      if (!hits.length) return say(c.who ? "I couldn't find a recent Slack message from " + c.who + (c.about.length ? " about " + c.about.join(" ") : "") + ". Open the Slack tab and press 🐾 Follow on it." : "Which message? Say who sent it, like \"keep notes of the message from Sam\", or press 🐾 Follow on it in the Slack tab.");
      const it = hits[0].x;
      const r = await sendBg({ type: "SLACK_FOLLOW", k: it.k, on: true });
      if (!r || !r.ok) return say((r && r.error) || "I couldn't follow that one.");
      return say("Following " + (it.whoName || "that") + "'s message: \u201c" + String(it.text).replace(/\s+/g, " ").slice(0, 90) + "\u2026\u201d. I'll keep notes on its replies and updates and tell you when one comes in. Ask \"What's new on what I follow?\" any time.", it.link ? [{ t: "Open the message", href: it.link }] : []);
    }
    const t = taskFor(q), run = (G.clickupState || {}).running;
    if (c.act === "stopnow") {
      if (!run || !run.taskId) return say("No timer is running.");
      const r = await sendBg({ type: "CLICKUP_TASK_STOP", taskId: String(run.taskId) }, 30000);
      return say(r && r.ok !== false ? "Stopped the timer on \u201c" + nm(run) + "\u201d." : "I couldn't stop it" + (r && r.error ? " (" + r.error + ")" : "") + " - press Stop on the task.");
    }
    if (!G.automationTab) return false; // the timed actions belong to a part of the extension that isn't switched on: answered like any other question
    const target = c.task || (c.act === "stop" ? (run && run.taskId ? { id: String(run.taskId), name: run.taskName || nm(run) } : null) : t);
    if (!target) return say(c.act === "stop" ? "No timer is running - start the task first, then ask me again." : "Which task? Open it (click its name), start its timer, or put its name in the question.");
    const id = target.id, name = String(target.name || "the task").slice(0, 200);
    const g = await chrome.storage.local.get(["autoCompleteTasks", "autoStopTasks"]).catch(() => ({}));
    const marks = { ...(g.autoCompleteTasks || {}) }, stops = { ...(g.autoStopTasks || {}) };
    if (c.act === "cancel") {
      const had = marks[id] || stops[id];
      delete marks[id]; delete stops[id];
      await chrome.storage.local.set({ autoCompleteTasks: marks, autoStopTasks: stops });
      return say(had ? "Cancelled: nothing automatic on \u201c" + name + "\u201d any more." : "There was nothing automatic set on \u201c" + name + "\u201d.");
    }
    // One automatic action per task (the same rule as everywhere else).
    delete marks[id]; delete stops[id];
    let text;
    if (c.act === "autoest") { marks[id] = { name, at: Date.now(), start: "keep", due: "keep" }; text = "\u201c" + name + "\u201d will complete itself when its tracked time reaches its estimate."; }
    else {
      const action = c.act === "complete" ? "complete" : "stop";
      stops[id] = c.when.scope === "clock" ? { name, atMs: c.when.atMs, scope: "clock", action, daily: false, firedDay: "" } : { name, ms: Math.min(c.when.ms, 24 * 3600000), scope: "today", action, daily: false, firedDay: "" };
      const when = c.when.scope === "clock" ? "at " + clockTxt(c.when.atMs) : "when today's time on it reaches " + hmOf(c.when.ms);
      text = action === "complete" ? "\u201c" + name + "\u201d: the timer stops and the task completes " + when + "." : "The timer on \u201c" + name + "\u201d stops " + when + ".";
    }
    await chrome.storage.local.set({ autoCompleteTasks: marks, autoStopTasks: stops });
    sendBg({ type: "TRACKER_PROGRESS" }, 8000); // worked out (and its alarm set) at once
    chat.push({ who: "rk", text: text + " Say \"cancel it\" to undo.", task: { id, name } }); paintChat(); return true;
  }
  // "What is this task about / how do I finish it / what comment can I leave / what does it depend on?"
  async function askTask(q) {
    const s = String(q || "").toLowerCase();
    const sub = /depend|block|waiting|held|wait on|relat|parent|subtask/.test(s) ? "deps" : /comment|reply|update (to|for|on)|what (should|can) i (write|say|post)/.test(s) ? "comment" : /complete|finish|done|steps|how (do|can|to) i (do|start)|what (should|can|needs to) be done|what to do/.test(s) ? "howto" : "about";
    const t = taskFor(q);
    if (!t) { chat.push({ who: "rk", text: "Which task? Open it (click its name), start its timer, or put its name in the question." }); paintChat(); return; }
    chat.push({ who: "rk", text: "Reading \u201c" + String(t.name).slice(0, 80) + "\u201d\u2026", tmp: true }); paintChat();
    const r = await sendBg({ type: "CLICKUP_TASK_PANEL", taskId: t.id }, 30000);
    { const i0 = chat.findIndex((m) => m.tmp); if (i0 >= 0) chat.splice(i0, 1); }
    if (!r || !r.ok || !r.data) { chat.push({ who: "rk", text: "I couldn't read that task from ClickUp" + (r && r.error ? " (" + r.error + ")" : "") + "." }); paintChat(); return; }
    const d = r.data, link = d.url ? [{ t: "Open in ClickUp", href: d.url }] : [];
    const names = new Map(knownTasks().map((x) => [String(x.id), x.name]));
    const nameOf = (id) => names.get(String(id)) || "task " + id;
    if (sub === "deps") {
      const open = (d.subtasks || []).filter((x) => !x.done);
      const lines = [];
      if (d.parentId) lines.push("Part of: " + nameOf(d.parentId));
      if ((d.waitsOn || []).length) lines.push("Waiting on: " + d.waitsOn.map(nameOf).join("; "));
      if ((d.blocks || []).length) lines.push("Blocking: " + d.blocks.map(nameOf).join("; "));
      if ((d.linked || []).length) lines.push("Linked: " + d.linked.map(nameOf).join("; "));
      if (open.length) lines.push(open.length + " open subtask" + (open.length === 1 ? "" : "s") + ": " + open.slice(0, 6).map((x) => x.name + (x.status ? " (" + x.status + ")" : "")).join("; "));
      chat.push({ who: "rk", text: "\u201c" + d.name + "\u201d" + (lines.length ? ":\n" + lines.map((l) => "• " + l).join("\n") : ": no dependencies, links or open subtasks in ClickUp - nothing holds it up there."), links: link });
      paintChat(); return;
    }
    const facts = ["Task: " + d.name, "Status: " + (d.status || "-"), "Site / list: " + (d.list || "-"),
      "Estimate: " + (d.estimateMs ? hmOf(d.estimateMs) : "none") + ", tracked: " + hmOf(d.spentMs),
      d.dueDateMs ? "Due: " + new Date(d.dueDateMs).toDateString() : "",
      "Description:\n" + String(d.description || "(empty)").slice(0, 3500),
      (d.subtasks || []).length ? "Subtasks: " + d.subtasks.slice(0, 10).map((x) => x.name + (x.done ? " (done)" : "")).join("; ") : "",
      (d.comments || []).length ? "Latest comments (newest first):\n" + d.comments.slice(0, 5).map((c) => "- " + (c.who || "someone") + ": " + String(c.text).slice(0, 300)).join("\n") : ""].filter(Boolean).join("\n");
    let engine = "online";
    try { engine = window.PcmAI ? await window.PcmAI.engine() : "online"; } catch (e) {}
    if (engine !== "builtin") { // no AI on this computer: what the task itself says
      chat.push({ who: "rk", text: "\u201c" + d.name + "\u201d (" + (d.status || "-") + "):\n" + (String(d.description || "").trim() ? String(d.description).replace(/\n{3,}/g, "\n\n").slice(0, 700) : "Its description is empty.") + (sub !== "about" ? "\n\nI can only write " + (sub === "comment" ? "a comment" : "the steps") + " with Chrome's built-in AI." : ""), links: link });
      paintChat(); return;
    }
    if (busy) busy.abort();
    const ac = busy = new AbortController(), stopT = setTimeout(() => ac.abort(), 45000);
    chat.push({ who: "rk", text: "Thinking\u2026", tmp: true }); paintChat();
    const ask1 = { about: "In 2 or 3 short sentences, say what this task asks for and why.",
      howto: "List 3 to 5 short, concrete steps to finish this task, from its description, subtasks and comments. If they don't say enough, say what is missing.",
      comment: "Write one short ClickUp comment (2 to 4 sentences, first person) the user could post on this task now: what was done or where it stands, and what's next or what is needed. Base it only on the details given; leave a [blank] for anything you don't know." }[sub];
    const system = "You are Ranky, a helper inside a Chrome extension for an SEO team that works in ClickUp. Use ONLY the task details given; never invent facts, numbers, links or names. Never use the words client or customer: name the website or business instead. Plain words, no greeting.";
    let out = "";
    try { out = String(await window.PcmAI.generate(system, facts + "\n\n" + ask1 + "\nQuestion: " + q.slice(0, 300), { signal: ac.signal, engine: "builtin" }) || "").trim().slice(0, 1500); } catch (e) { if (ac.signal.aborted && busy !== ac) return; }
    finally { clearTimeout(stopT); if (busy === ac) busy = null; }
    const i = chat.findIndex((m) => m.tmp); if (i >= 0) chat.splice(i, 1);
    chat.push({ who: "rk", text: out ? (t.how === "named" ? "" : "\u201c" + d.name + "\u201d: ") + out : "I couldn't write that just now - try again.", links: link });
    paintChat();
  }
  // files: Ranky's chat attachments (PcmAi.readFile): pictures go to the AI with the question, text files in the prompt.
  async function ask(q, kind, files) {
    const now = Date.now(), f = dayFacts(G, now);
    files = (files || []).filter(Boolean);
    chat.push({ who: "me", text: q + (files.length ? "\n\u{1F4CE} " + files.map((x) => x.name).join(", ") : "") });
    if (!kind && !files.length && await runCommand(q, now).catch(() => false)) return;
    if (!kind && !files.length) { // start / complete / the next task / remind me / open / search, and yes / no to Ranky's question (background rankyCmd)
      const r = await sendBg({ type: "RANKY_CMD", q }, 60000).catch(() => null);
      if (r && r.text) { chat.push({ who: "rk", text: r.text }); paintChat(); return; }
    }
    const k = files.length ? "" : kind || intentOf(q);
    if (k === "missed") return askMissed(f, now);
    if (k === "task") return askTask(q);
    if (k === "follow") { // the Slack messages I follow: what's new on each (new first), then they count as seen
      const fl = (G.rankyFollow && G.rankyFollow.list) || [];
      if (!fl.length) chat.push({ who: "rk", text: "You don't follow any Slack message yet. In the Slack tab, press 🐾 Follow on a message (a meeting plan, a client request...) and I'll keep notes on every reply and update about it." });
      else for (const x of fl.slice().sort((a, b) => (Number(b.unseen) || 0) - (Number(a.unseen) || 0))) {
        const ns = (x.notes || []).slice(-Math.max(2, Math.min(5, Number(x.unseen) || 0))).reverse();
        chat.push({ who: "rk", text: "\u201c" + x.title + "\u201d" + (x.by ? " (" + x.by + ")" : "") + ": " + (Number(x.unseen) ? x.unseen + " new" : "nothing new") +
          (ns.length ? "\n" + ns.map((n) => "• " + (n.whoName || "Someone") + ": " + String(n.text || "").slice(0, 200)).join("\n") : "\nNo replies or updates yet."),
          links: (x.link ? [{ t: "Open the message", href: x.link }] : []).concat(ns[0] && ns[0].link ? [{ t: "Open the newest update", href: ns[0].link }] : []) });
      }
      try { chrome.runtime.sendMessage({ type: "SLACK_FOLLOW_SEEN" }, () => void chrome.runtime.lastError); } catch (e) {}
      paintChat(); return;
    }
    const T = window.PcmTeamDocs, docs = ((G.teamDocs || {}).list || []);
    const who = T ? clientIn(q, docs.map((d) => d.client)) : "";
    const kd = who ? (T.forClient(docs, who).find((d) => d.kind === "kpi") || null) : null;
    const kf = kd ? kpiFacts(T, kd, now) : null;
    if (k === "kpi") {
      if (!who) chat.push({ who: "rk", text: "Which site? Ask like \"what's the KPI of <site name>\". I read the KPI targets doc the team sent in Slack (the same one Site monitor › a site › KPI targets shows)." });
      else if (!kf) chat.push({ who: "rk", text: "I haven't seen a KPI targets doc for " + who + " in Slack yet, so there's nothing to read. Once a teammate sends it, it shows in Site monitor › " + who + " › KPI targets and I can answer." });
      else chat.push({ who: "rk", text: who + " KPI targets" + (kd.byName ? " (sent by " + kd.byName + ")" : "") + ":\n" +
        (kf.main.length ? "Main target: " + kf.main.join(" ") + "\n" : "") +
        kf.lines.slice(0, 10).map((l) => "• " + l).join("\n") + (kf.lines.length > 10 ? "\n…and " + (kf.lines.length - 10) + " more in Site monitor." : "") +
        (kf.ok + kf.behind ? "\n" + kf.ok + " on track, " + kf.behind + " behind for " + kf.cur + "." : ""),
        links: kd.url ? [{ t: "Open the KPI doc", href: kd.url, view: true }] : [] });
      paintChat(); return;
    }
    if (k === "docs") { const d = docsShared(G, now); chat.push({ who: "rk", text: d.length ? "Docs and reports shared on Slack in the last 3 days:" : "No docs, sheets or files shared in your Slack channels in the last 3 days.", links: d.slice(0, 8).map((x) => ({ t: x.t + (x.client ? " · " + x.client : x.channel ? " · #" + x.channel : ""), href: x.href, view: true })) }); paintChat(); return; }
    if (k) { chat.push({ who: "rk", text: quickAnswer(k, f, now) }); paintChat(); return; }
    const ranked = window.PcmSearch && window.PcmSearch.rankGuides ? window.PcmSearch.rankGuides(q).filter((x) => x.s > 0).slice(0, 6).map((x) => x.g) : [];
    const fallback = () => ranked[0]
      ? { who: "rk", text: ranked[1] ? "These look closest:" : "This looks like the closest how-to:", guides: ranked.slice(0, 2) }
      : { who: "rk", text: "I'm not sure about that one. Try other words, or press Search to look through everything." };
    let engine = "online";
    try { engine = window.PcmAI ? await window.PcmAI.engine() : "online"; } catch (e) {}
    if (engine !== "builtin") { chat.push(files.length ? { who: "rk", text: "To read pictures and files I need an AI: Chrome's built-in AI, or your own AI key (General › AI and work › AI)." } : fallback()); paintChat(); return; } // your day stays on this computer: no online AI here
    if (busy) busy.abort();
    const ac = busy = new AbortController();
    paintChat();
    const stopT = setTimeout(() => ac.abort(), files.length ? 120000 : 60000);
    const facts = ["Now: " + new Date(now).toString() + " (UTC " + new Date(now).toISOString().slice(0, 16).replace("T", " ") + ")",
      "Time tracked today: " + hmOf(f.spent) + (f.target ? ", daily target " + hmOf(f.target) : "") + (f.est ? ", planned " + hmOf(f.est) : ""),
      "Tasks due today: " + f.total + " (" + f.done + " done)" + (f.left.length ? ". Not done: " + f.left.slice(0, 5).map((t) => nm(t) + (t.estimateMs ? " [" + hmOf(t.estimateMs) + "]" : "")).join("; ") : ""),
      "Overdue: " + f.overdue.length + (f.overdue.length ? " (oldest: " + nm(f.overdue[0]) + ")" : ""),
      "Timer: " + (f.running ? "running on " + nm(f.running) : "not running"),
      "Next meeting: " + (f.meet ? String(f.meet.title) + ", " + when(f.meet.start, now) : "none known"),
      "Slack messages waiting for a reply: " + f.slack,
    ].concat(kf ? ["KPI targets for " + who + ": " + (kf.main.length ? "main target: " + kf.main.join(" ") + "; " : "") + kf.lines.slice(0, 12).join("; ")] : []).join("\n");
    const past = chat.slice(-7, -1).map((m) => (m.who === "me" ? "User: " : "Ranky: ") + m.text).join("\n");
    const ids = ranked.map((g) => g.id);
    const system = RANKY_SYSTEM + " If the question is how to do something in the extension, answer from the closest how-to entry and put its id in guide; otherwise set guide to \"none\". " +
      "Reply ONLY with JSON {\"reply\": \"...\", \"guide\": \"id or none\"}.";
    const prompt = "Facts about my day:\n" + facts + "\n\nHow-to entries (id: title - answer):\n" +
      (ranked.length ? ranked.map((g) => g.id + ": " + g.title + " - " + String(g.a || "").slice(0, 260)).join("\n") : "(none)") +
      (past ? "\n\nEarlier in this chat:\n" + past : "") + (files.length ? "\n\n" + (window.PcmAi ? window.PcmAi.filesNote(files) : "") : "") + "\n\nQuestion: " + q.slice(0, 2000);
    let out;
    try {
      const text = await window.PcmAI.generate(system, prompt, { signal: ac.signal, engine: "builtin", task: "chat", images: files.filter((x) => x.kind === "image").map((x) => x.blob),
        schema: { type: "object", properties: { reply: { type: "string" }, guide: { type: "string", enum: ids.concat("none") } }, required: ["reply", "guide"] } });
      let j = {};
      try { j = JSON.parse((String(text).match(/\{[\s\S]*\}/) || ["{}"])[0]); } catch (e) {}
      const reply = String(j.reply || "").trim().slice(0, 4000);
      const g = ranked.find((x) => x.id === j.guide) || null;
      out = reply ? { who: "rk", text: reply, guides: g ? [g] : [] } : fallback();
    } catch (e) {
      if (ac.signal.aborted && busy !== ac) return; // a newer question replaced this one
      out = fallback();
    } finally { clearTimeout(stopT); if (busy === ac) busy = null; }
    chat.push(out);
    paintChat();
  }
  // Docs / sheets / files shared in my Slack (newest first, each once).
  function docsShared(g, now) {
    const seen = new Set(), out = [];
    for (const x of ((g.rankyFeed && g.rankyFeed.items) || []).slice().sort((a, b) => b.at - a.at)) for (const d of x.docs || []) if (!seen.has(d.href) && now - x.at < 3 * 86400000) { seen.add(d.href); out.push({ ...d, client: x.client, channel: x.channel }); }
    return out;
  }
  // "What did I miss?": the list at once (with Open links), marked as seen; with Chrome's built-in AI
  // a two-sentence summary follows (on this computer only).
  async function askMissed(f, now) {
    const m = f.missed;
    chat.push({ who: "rk", text: quickAnswer("missed", f, now), links: m ? m.important.slice(0, 5).map((x) => ({ t: "Open: " + (x.whoName || "message") + (x.client ? " · " + x.client : ""), href: x.link })) : [] });
    paintChat();
    if (!m || !m.total) return;
    G.rankySeen = now; chrome.storage.local.set({ rankySeen: now }).catch(() => {});
    paint();
    let engine = "online";
    try { engine = window.PcmAI ? await window.PcmAI.engine() : "online"; } catch (e) {}
    if (engine !== "builtin" || m.total < 3) return;
    const list = m.important.concat(((G.rankyFeed && G.rankyFeed.items) || []).filter((x) => !x.old && x.at > f.missedSince && x.score < 3)).slice(0, 15);
    const ac = busy = new AbortController(), stopT = setTimeout(() => ac.abort(), 30000);
    paintChat();
    try {
      const text = await window.PcmAI.generate("You summarise Slack messages for a busy SEO team member. In at most 2 short plain sentences, say what matters and what they should do. Use only the messages given; never invent names, clients or facts. Never use the words client or customer: name the business instead.",
        list.map((x) => "[" + (x.client || (x.kind === "dm" ? "DM" : "#" + x.channel)) + "] " + (x.whoName || "someone") + ": " + String(x.text || "").replace(/\s+/g, " ").slice(0, 300)).join("\n"), { signal: ac.signal, engine: "builtin" });
      const t = String(text || "").trim().slice(0, 500);
      if (t) chat.push({ who: "rk", text: "In short: " + t });
    } catch (e) {} finally { clearTimeout(stopT); if (busy === ac) busy = null; }
    paintChat();
  }
  let lookOpen = false; // the look picker stays folded until 🎨 is pressed
  // a repaint (another look picked, a pin) keeps the look list where it was scrolled
  function paintCard() { const pk0 = card.querySelector(".pick"), keep = [card.scrollTop, pk0 ? pk0.scrollTop : 0]; paintCard0(); picsIn(); card.scrollTop = keep[0]; const pk1 = card.querySelector(".pick"); if (pk1) pk1.scrollTop = keep[1]; }
  function paintCard0() {
    card.innerHTML = '<button type="button" class="pet-grip" title="Drag to make the chat bigger (double-click: normal size)" aria-label="Resize the chat"></button>' + '<div class="pc-hd"><span class="pc-av" aria-hidden="true">' + svg("happy", "", avOf(G), 0) + '</span><div class="pc-tt"><h4>Ranky</h4><small>Your work helper</small></div><span class="pc-hb">' +
      '<button type="button" data-looks title="Change my look" aria-label="Change my look" aria-pressed="' + lookOpen + '">' + ICON.look + "</button>" +
      '<button type="button" data-new title="New chat" aria-label="New chat">' + ICON.plus + "</button>" +
      '<button type="button" data-saved title="Saved chats" aria-label="Saved chats">' + ICON.saved + (saved.length ? "<i>" + saved.length + "</i>" : "") + "</button>" +
      '<button type="button" data-save title="Save this chat" aria-label="Save this chat">' + ICON.star + "</button>" +
      '<button type="button" data-full title="Full screen" aria-label="Full screen">' + ICON.full + "</button>" +
      '<span class="pc-sep"></span><button type="button" data-close class="pc-x" title="Close (Esc)" aria-label="Close">' + ICON.close + "</button></span></div>" +
      '<div class="chat" aria-live="polite" hidden></div>' +
      '<div class="qk">' + QUICK.map(([k, t]) => '<button type="button" data-q="' + k + '">' + esc(t) + "</button>").join("") + "</div>" +
      '<div class="atts" hidden></div>' +
      '<form><button type="button" class="mic" data-att title="Attach pictures or text files (or paste a screenshot with Ctrl+V, or drop files here)" aria-label="Attach files">\u{1F4CE}</button><input type="file" data-file hidden multiple accept="image/*,.txt,.md,.csv,.tsv,.json,.html,.htm,.css,.js,.xml,.log,.php,.py,.yml,.yaml" />' +
      '<input type="text" placeholder="Ask me anything…" aria-label="Ask Ranky about your day or how to do something" />' + (Voice.canHear ? '<button type="button" class="mic" data-mic title="Speak your question" aria-label="Speak your question">' + ICON.mic + "</button>" : "") + '<button type="submit" class="go" title="Ask" aria-label="Ask">' + ICON.send + "</button></form>" +
      '<div class="nl"></div>' +
      '<div class="pick" role="group" aria-label="Ranky\u2019s look"' + (lookOpen ? "" : " hidden") + '><button type="button" data-look="plain" title="Plain Ranky" aria-pressed="' + (lookNow() === "plain") + '">' + svg("happy", "", "ranky", 0) + "<small>Ranky</small></button>" + costumePicks() + ownPick() + ownForm() + "</div>" +
      '<div class="ft"><button type="button" data-srch title="Search tasks, settings and how-tos (Ctrl K)">' + ICON.search + ' Search</button><button type="button" data-del title="Delete this chat">' + ICON.trash + " Delete</button><span></span>" +
      (Voice.canSpeak ? '<button type="button" data-voice aria-pressed="' + Voice.on() + '" title="Read Ranky\u2019s answers aloud">' + (Voice.on() ? ICON.vol + " Voice on" : ICON.volOff + " Voice off") + "</button>" : "") +
      '<button type="button" data-hide title="Hide Ranky (General › Ranky brings it back)">Hide</button></div>';
    const inp = card.querySelector('input[type="text"]');
    const paintAtts = () => {
      const box = card.querySelector(".atts"); if (!box) return;
      box.hidden = !atts.length;
      box.innerHTML = atts.map((a, i) => "<span>" + (a.kind === "image" ? '<img alt="" src="' + esc(a.url) + '">' : "\u{1F4C4}") + "<em>" + esc(a.name) + '</em><button type="button" data-rm="' + i + '" title="Remove" aria-label="Remove ' + esc(a.name) + '">×</button></span>').join("");
      box.querySelectorAll("[data-rm]").forEach((b) => { b.onclick = () => { atts.splice(Number(b.dataset.rm), 1); paintAtts(); }; });
    };
    const addFiles = async (list) => {
      const fs = [...(list || [])];
      if (!fs.length || !window.PcmAi) return;
      for (const f of fs) { if (atts.length >= 4) break; const a = await window.PcmAi.readFile(f); if (a) atts.push(a); else chat.push({ who: "rk", text: "I can read pictures and text files (txt, csv, md, json, html…), not " + (f.name || "that file") + ". For a PDF or Word file, paste its text." }); }
      paintAtts(); paintChat(); inp.focus();
    };
    paintAtts();
    card.querySelector("[data-att]").onclick = () => card.querySelector("[data-file]").click();
    card.querySelector("[data-file]").onchange = (e) => { addFiles(e.target.files); e.target.value = ""; };
    inp.addEventListener("paste", (e) => { const fl = e.clipboardData && e.clipboardData.files; if (fl && fl.length) { e.preventDefault(); addFiles(fl); } });
    card.ondragover = (e) => { if (e.dataTransfer && [...e.dataTransfer.types].includes("Files")) e.preventDefault(); };
    card.ondrop = (e) => { if (e.dataTransfer && e.dataTransfer.files.length) { e.preventDefault(); addFiles(e.dataTransfer.files); } };
    card.querySelector("form").onsubmit = (e) => {
      e.preventDefault();
      const q = inp.value.trim() || (atts.length ? "What's in this, and anything I should know?" : "");
      if (!q) return;
      inp.value = "";
      const files = atts; atts = []; paintAtts();
      ask(q, undefined, files);
    };
    card.querySelectorAll("[data-pin]").forEach((b) => { b.onclick = async (e) => { const i = Number(b.dataset.pin), o = ownSet(G), x = o.list[i]; if (!x) return;
      if (e.ctrlKey || e.metaKey) { x.day = !x.day; if (!o.byDay && !(o.turns > 0)) o.turns = 5; const ch = ownChainArt(o); if (!ch.includes(o.pick)) o.pick = ch[0]; await putOwn(o).catch(() => {}); return; }
      o.pick = i; o.turns = 0; if (!ownChainArt(o).includes(i)) o.byDay = false; await putOwn(o).catch(() => {}); setTimeout(() => trick("special"), 350); }; });
    card.querySelectorAll("[data-look]").forEach((b) => { b.onclick = () => { setLook(b.dataset.look); card.querySelectorAll("[data-look]").forEach((x) => x.setAttribute("aria-pressed", String(x.dataset.look === lookNow()))); }; });
    const of = card.querySelector(".rk-ownform");
    // A message shows on the line of the button (or box) that was used; the form is redrawn often, so it is put back after each redraw
    const msgAt = (f) => { const el = ownMsgAt && f ? f.querySelector(ownMsgAt) : null; return el ? el.closest(".rk-share,.rk-linkimp,.rk-pmout,.rk-pmform,.rk-row,.rk-ownbtns,label") || el : null; };
    const msgPut = () => { const f = card.querySelector(".rk-ownform"); if (!f) return; f.querySelectorAll(".rk-btnmsg").forEach((e) => e.remove()); const at = msgAt(f), bot = card.querySelector(".rk-ownform .rk-ownmsg"); if (bot) bot.textContent = at ? "" : ownMsgT; if (!at || !ownMsgT) return; const m = document.createElement("span"); m.className = "rk-btnmsg"; m.setAttribute("aria-live", "polite"); m.textContent = ownMsgT; at.appendChild(m); };
    const om = (t) => { ownMsgT = String(t || ""); msgPut(); clearTimeout(ownMsgTo); ownMsgTo = setTimeout(() => { ownMsgT = ""; msgPut(); }, 15000); };
    if (of) { const mark = (e) => { const el = e.target.closest("button,select,input[type=file]"); if (!el) return; if (el.closest(".rk-ownit")) { ownMsgAt = ""; return; } /* no room in a look's small buttons: the bottom line shows it */ const a = [...el.attributes].find((x) => x.name.startsWith("data-")); ownMsgAt = a ? "[" + a.name + (a.value ? '="' + a.value.replace(/"/g, "") + '"' : "") + "]" : ""; };
      of.addEventListener("click", mark, true); of.addEventListener("change", mark, true); msgPut(); }
    card.querySelector("[data-ownadd]").onclick = () => { ownOpen = of.hidden; of.hidden = !of.hidden; };
    const ownDo = (fn) => async () => { try { const o = ownSet(G); fn(o); await putOwn(o); } catch (e) { om(String((e && e.message) || e)); } };
    of.querySelectorAll("[data-ownuse]").forEach((b) => { b.onclick = async (e) => { const i = Number(b.dataset.ownuse);
      if (dragDone) { dragDone = false; return; } // the end of a drag-select, not a click
      if (e.ctrlKey || e.metaKey) return ownDo((o) => { if (o.list[i]) o.list[i].day = !o.list[i].day; if (!o.byDay && !(Number(o.turns) > 0)) o.turns = 5; const ch = ownChainArt(o); if (o.byDay && !ch.includes(Number(o.pick) || 0)) o.pick = ch[0]; })();
      await ownDo((o) => { o.pick = i; o.turns = 0; if (!ownChainArt(o).includes(o.pick)) o.byDay = false; })(); setTimeout(() => trick("special"), 350); }; }); // a look outside the day steps is worn as it is
    const ol = of.querySelector(".rk-ownlist");
    if (ol) {
      ol.onpointerdown = (e) => { const b = e.target.closest("[data-ownuse]"); if (!b || e.button !== 0 || e.ctrlKey || e.metaKey) return; const i = +b.dataset.ownuse, x = ownSet(G).list[i]; if (x) drag = { set: !x.day, hit: new Set([i]), moved: false }; };
      ol.onpointerover = (e) => { if (!drag) return; const b = e.target.closest("[data-ownuse]"); if (!b) return; const i = +b.dataset.ownuse; if (drag.hit.has(i)) return; drag.hit.add(i); drag.moved = true; ol.classList.add("dragging");
        for (const j of drag.hit) { const it = ol.querySelector('[data-ownuse="' + j + '"]'); if (it) it.closest(".rk-ownit").classList.toggle("turn", drag.set); } };
      if (!dragUpOn) dragUpOn = true, window.addEventListener("pointerup", () => { const d = drag; drag = null; document.querySelectorAll(".rk-ownlist.dragging").forEach((l) => l.classList.remove("dragging")); if (!d || !d.moved) return; dragDone = true; setTimeout(() => { dragDone = false; }, 400);
        ownDo((o) => { for (const j of d.hit) if (o.list[j]) o.list[j].day = d.set; if (!o.byDay && !(Number(o.turns) > 0)) o.turns = 5; const ch = ownChainArt(o); if (o.byDay && !ch.includes(Number(o.pick) || 0)) o.pick = ch[0]; })(); }, { once: false });
    }
    of.querySelectorAll("[data-ownstep]").forEach((c) => { c.onchange = ownDo((o) => { o.list[+c.dataset.ownstep].day = c.checked; }); });
    of.querySelectorAll("[data-ownup]").forEach((b) => { b.onclick = ownDo((o) => { const i = Number(b.dataset.ownup); [o.list[i - 1], o.list[i]] = [o.list[i], o.list[i - 1]]; if (o.pick === i) o.pick = i - 1; else if (o.pick === i - 1) o.pick = i; }); });
    of.querySelectorAll("[data-owndel]").forEach((b) => { b.onclick = ownDo((o) => { const i = Number(b.dataset.owndel); o.list.splice(i, 1); if (o.pick >= i && o.pick > 0) o.pick--; if (o.list.length < 2) o.byDay = false; }); });
    const sh = of.querySelector("[data-ownsheet]");
    // one or many sheets at once: every sheet's looks go into the same tick list
    if (Date.now() - teamPackAskAt > 600000) { teamPackAskAt = Date.now(); chrome.runtime.sendMessage({ type: "LOOKS_PACK_GET" }, () => void chrome.runtime.lastError); } // the team's shared looks link, from the Team hub
    const takeSheets = async (fls0) => { let fls = [...fls0]; if (!fls.length) return;
      // a .zip: every picture inside is a sheet (folders and Mac "__MACOSX" copies skipped)
      if (fls.some((fl) => /\.zip$/i.test(fl.name))) {
        sheetBusy = "Opening the zip\u2026"; ownOpen = true; paintCard();
        try { const unzip = (await import(chrome.runtime.getURL("lib-unzip.js"))).unzip, TYPE = { png: "image/png", gif: "image/gif", webp: "image/webp", jpg: "image/jpeg", jpeg: "image/jpeg" }, out = [];
          for (const fl of fls) {
            if (!/\.zip$/i.test(fl.name)) { out.push(fl); continue; }
            if (fl.size > 300 * 1048576) throw new Error(fl.name + " is over 300 MB.");
            for (const e of await unzip(await fl.arrayBuffer())) { const ext = (e.path.match(/\.([a-z]+)$/i) || [])[1]; if (!ext || !TYPE[ext.toLowerCase()] || /(^|\/)(__MACOSX|\.)/.test(e.path)) continue;
              out.push(new File([e.data], e.path.split("/").pop(), { type: TYPE[ext.toLowerCase()] })); } }
          fls = out.sort((a, b) => a.name.localeCompare(b.name)); }
        catch (e) { sheetBusy = ""; paintCard(); return om(String((e && e.message) || e)); }
        if (!fls.length) { sheetBusy = ""; sh.value = ""; paintCard(); return om("No pictures in that zip."); } }
      const big = fls.find((fl) => fl.size > 25 * 1048576); if (big) { sheetBusy = ""; sh.value = ""; paintCard(); return om(big.name + " is over 25 MB."); }
      sheetCuts = null; ownOpen = true; const all = [], bad = [];
      try { for (const [k, fl] of fls.entries()) {
          sheetBusy = "Finding the looks" + (fls.length > 1 ? " on sheet " + (k + 1) + " of " + fls.length : " on the sheet") + "\u2026"; paintCard();
          try { const src = await new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result)); r.onerror = () => no(new Error("Couldn\u2019t read that file.")); r.readAsDataURL(fl); });
            const pp = Array.isArray(G.rankyPromptSheets) && sheetAs >= 0 ? G.rankyPromptSheets[sheetAs + k] : null;
            const meta = sheetList(src) || (pp ? await gridMeta(src, pp) : null), set = fl.name.replace(/\.[a-z0-9]+$/i, "").replace(/[-_]+/g, " ").replace(/\s*anime avatars\s*$/i, "").trim().slice(0, 40), set0 = /\d{6}|[0-9a-f]{8}|^(image|img|screenshot|untitled|download)\b/i.test(set) || !/[a-z]{3}/i.test(set) ? "My looks" : set;
            all.push(...(meta ? await cutPoses(src, meta) : (await sliceSheet(src)).map((c, k) => Object.assign(c, { set: set0.charAt(0).toUpperCase() + set0.slice(1), name: set0 + " " + (k + 1) })))); }
          catch (e) { bad.push(fl.name + (/green background/.test(String(e && e.message)) ? " (" + e.message.replace(/\.$/, "") + ")" : "")); } }
        sheetCuts = all; sheetPick = new Set(all.map((_, i) => i).filter((i) => !ownHas(all[i]))); if (!sheetPick.size && all.length) om("All of these looks are already added. Tick any you want to replace."); if (bad.length) om("Couldn\u2019t read " + bad.join(", ") + "."); }
      finally { sheetBusy = ""; sh.value = ""; paintCard(); } };
    sh.onchange = () => takeSheets(sh.files);
    const sas = of.querySelector("[data-sheetas]"); if (sas) sas.onchange = () => { sheetAs = Number(sas.value); };
    // Export my looks / Import looks: one file with every look and saved list; importing adds only what you don't have
    const ex = of.querySelector("[data-ownexport]"); if (ex) ex.onclick = async () => { const o = await PA.fillPics(ownSet(G)); if (PA.refsIn(o).length) return om("Some pictures could not be read. Reload the page and try again."); const S0 = G.settings || {}, data = { pcmLooks: 1, at: Date.now(), look: { list: o.list.map((x) => Object.assign({}, x, { day: false, pin: false })), lists: o.lists, turns: o.turns, turnsMove: o.turnsMove },
        prefs: { byDay: o.byDay, turns: o.turns, turnsMove: o.turnsMove, list: o.lists[o.listOn] ? o.lists[o.listOn].name : "", moveMs: S0.petMoveMs, moveEvery: S0.petMoveEvery, moveDone: S0.petMoveDone, moveOver: S0.petMoveOver } };
      const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: "application/json" })); a.download = "ranky-looks.json"; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000); om("Saved ranky-looks.json (" + o.list.length + " looks). Share it: others use Import looks."); };
    const takeLooks = async (txt) => { const { d, L, clean } = readLooks(txt);
      let added = 0, lists = 0; const fresh = !ownSet(G).list.length, P = fresh && d.prefs && typeof d.prefs === "object" ? d.prefs : null; // starting settings only for someone with no looks yet
      await ownDo((o) => { for (const y of clean) if (!o.list.some((x) => sameLook(x, y))) { o.list.push(y); added++; }
        for (const l of Array.isArray(L.lists) ? L.lists : []) if (l && typeof l.name === "string" && Array.isArray(l.marks) && o.lists.length < 30 && !o.lists.some((m) => m.name.toLowerCase() === l.name.toLowerCase())) { o.lists.push({ name: l.name.slice(0, 40), marks: l.marks.filter((k) => typeof k === "string").slice(0, 2000), turns: Number(l.turns) || 0, turnsMove: !!l.turnsMove, byDay: !!l.byDay }); lists++; }
        if (P) { o.byDay = !!P.byDay; o.turnsMove = !!P.turnsMove; o.turns = Math.max(0, Math.min(1440, Number(P.turns) || 0)); const k = o.lists.findIndex((l) => typeof P.list === "string" && l.name.toLowerCase() === P.list.toLowerCase()); if (k >= 0) { o.listOn = k; const m = new Set(o.lists[k].marks); o.list.forEach((x) => { x.day = m.has(ownKey(x)); }); } } })();
      if (P) { const patch = { petLook: "own" }; if ([900, 1500, 2500, 4000].includes(Number(P.moveMs))) patch.petMoveMs = Number(P.moveMs); if (Number.isFinite(Number(P.moveEvery))) patch.petMoveEvery = Math.max(-1, Math.min(240, Number(P.moveEvery))); if (typeof P.moveDone === "boolean") patch.petMoveDone = P.moveDone; if (typeof P.moveOver === "boolean") patch.petMoveOver = P.moveOver;
        G.settings = { ...(G.settings || {}), ...patch }; try { chrome.runtime.sendMessage({ type: "SET_SETTINGS", patch }, () => void chrome.runtime.lastError); } catch (e) {} }
      om(added || lists ? "Added " + added + " look" + (added === 1 ? "" : "s") + (lists ? " and " + lists + " saved list" + (lists === 1 ? "" : "s") : "") + "." + (P ? " Set up the same way as your team: change anything below." : "") : "You already have all of these looks."); };
    const im = of.querySelector("[data-ownimport]"); if (im) im.onchange = async () => { const fl = im.files[0]; im.value = ""; if (!fl) return; if (fl.size > 300 * 1048576) return om("That file is over 300 MB."); try { await takeLooks(await fl.text()); } catch (e) { om(String((e && e.message) || e)); } };
    // Shared file on Drive (Automation only): first upload makes an "Anyone with the link" file; Replace overwrites the same file, so the link never changes
    const pu = of.querySelector("[data-packup]"); if (pu && G.automationTab) pu.onchange = async () => { const fl = pu.files[0]; pu.value = ""; if (!fl) return; if (fl.size > 300 * 1048576) return om("That file is over 300 MB.");
      try { om("Uploading " + fl.name + "\u2026"); const D = await import(chrome.runtime.getURL("lib-drive.js")), tok = await D.getFileToken(true); if (!tok) throw new Error("Sign in to Google Drive to upload.");
        const prev = G.rankyPackFile && G.rankyPackFile.id, type = fl.type || (/\.zip$/i.test(fl.name) ? "application/zip" : "application/octet-stream");
        const send = async (id) => { const st = await fetch("https://www.googleapis.com/upload/drive/v3/files" + (id ? "/" + encodeURIComponent(id) : "") + "?uploadType=resumable&fields=id", { method: id ? "PATCH" : "POST", headers: { Authorization: "Bearer " + tok, "Content-Type": "application/json; charset=UTF-8", "X-Upload-Content-Type": type }, body: JSON.stringify({ name: fl.name }) });
          if (id && (st.status === 404 || st.status === 403)) return null; if (!st.ok) throw new Error("Google Drive refused the upload (HTTP " + st.status + ").");
          const r = await fetch(st.headers.get("Location"), { method: "PUT", headers: { "Content-Type": type }, body: fl }); if (!r.ok) throw new Error("Google Drive refused the upload (HTTP " + r.status + ")."); return (await r.json()).id; };
        let id = prev ? await send(prev) : null, fresh = false; if (!id) { id = await send(null); fresh = true; if (!(await D.shareAnyoneWithLink(tok, id))) throw new Error("Uploaded, but Drive wouldn\u2019t share it. Set it to Anyone with the link in Drive."); }
        await chrome.storage.local.set({ rankyPackFile: { id, name: fl.name, at: Date.now() } });
        chrome.runtime.sendMessage({ type: "LOOKS_PACK_SET", id, name: fl.name.replace(/\.[a-z0-9]+$/i, "") }, () => void chrome.runtime.lastError);
        om(fresh ? (prev ? "The old file was gone, so this is a NEW link: share it again." : "Uploaded. Copy the link and share it.") : "Replaced. The link stays the same: others press Import from link again to get the new looks.");
      } catch (e) { om(String((e && e.message) || e)); } };
    const pc = of.querySelector("[data-packcopy]"); if (pc) pc.onclick = () => { navigator.clipboard.writeText(pc.previousElementSibling.value).then(() => om("Link copied."), () => om("Couldn\u2019t copy: select the link and copy it.")); };
    const driveId = (u) => (String(u || "").trim().match(/\/d\/([\w-]{20,})/) || String(u || "").match(/[?&]id=([\w-]{20,})/) || [])[1];
    const pmd = of.querySelector(".rk-pmake"); if (pmd) pmd.ontoggle = () => { pmOpen = pmd.open; };
    const pms = of.querySelector("[data-pmseries]"), pmc = of.querySelector("[data-pmchars]"); if (pms) pms.oninput = () => { pmSeries = pms.value; }; if (pmc) pmc.oninput = () => { pmChars = pmc.value; };
    of.querySelectorAll("[data-pmcopy]").forEach((b) => { b.onclick = () => navigator.clipboard.writeText(pmOut[Number(b.dataset.pmcopy)] || "").then(() => om("Copied sheet " + (Number(b.dataset.pmcopy) + 1) + "."), () => om("Couldn\u2019t copy: select the text and copy it.")); });
    const pmg = of.querySelector("[data-pmgo]"); if (pmg) pmg.onclick = async () => { const series = pmSeries.trim().slice(0, 80), names = pmChars.split(/\r?\n|,/).map((x) => x.trim()).filter(Boolean).slice(0, 12);
      if (!series || !names.length) return om("Type the series name and at least one character.");
      if (!window.PcmAI) return om("AI isn\u2019t available here: set up AI in General, or use Chrome\u2019s built-in AI.");
      if (pmBusy) return; pmBusy = true; pmg.disabled = true; const rows = []; const ai = (await chrome.storage.local.get("aiOwn")).aiOwn; const who = ai && ai.on && ai.key && ai.model ? String(ai.model).slice(0, 60) + " (your AI key)" : "Chrome\u2019s built-in AI (slow: a few minutes)"; const t0 = Date.now(); let done = 0;
      clearInterval(pmTick); pmTick = setInterval(() => om("Looking up " + names.length + " character" + (names.length === 1 ? "" : "s") + " with " + who + ": " + done + " of " + names.length + " done \u00b7 " + Math.round((Date.now() - t0) / 1000) + " s"), 1000);
      const sys = "You describe how a fictional character looks, for an artist drawing a small chibi figure. Answer ONLY with one JSON object, no other text: {\"name\":\"full name\",\"look\":\"hair colour and style, eye colour, build, outfit with colours, one signature item\",\"idle\":\"one sentence pose\",\"windup\":\"one sentence getting ready for their signature move\",\"attack\":\"one sentence doing their signature move with a simple effect\",\"power\":\"one sentence powered-up or finishing pose with an aura colour\"}. Use what the character is known for. If you don't know the character, set look to UNKNOWN.";
      try { const raws = await Promise.all(names.map((n) => window.PcmAI.generate(sys, "Character: " + n + "\nFrom: " + series, { engine: "builtin" }).then((x) => { done++; return String(x || ""); }, () => { done++; return ""; })));
        for (const [k, n] of names.entries()) { const raw = raws[k], m = raw.match(/\{[\s\S]*\}/);
          let c = null; try { c = m ? JSON.parse(m[0]) : null; } catch (e) {}
          const t = (v, d) => String(v || d).replace(/\s+/g, " ").trim().slice(0, 400);
          if (!c || /UNKNOWN/i.test(String(c.look || ""))) { rows.push({ name: n, look: "(describe hair, eyes and outfit here - the AI didn't know this character)", idle: "standing relaxed, small smile.", windup: "getting ready for their signature move.", attack: "doing their signature move with a simple effect.", power: "powered-up pose with a coloured aura." }); continue; }
          rows.push({ name: t(c.name, n), look: t(c.look, ""), idle: t(c.idle, "standing relaxed."), windup: t(c.windup, "getting ready."), attack: t(c.attack, "attacking."), power: t(c.power, "powered-up pose.") }); }
        pmOut = []; pmImg = []; const made = []; for (let i = 0; i < rows.length; i += 3) { pmOut.push(pmSheet(series, rows.slice(i, i + 3))); made.push({ series, names: rows.slice(i, i + 3).map((c) => c.name), at: Date.now() }); }
        const sk = (p) => (String(p.series) + "|" + p.names.join("|")).toLowerCase().replace(/[^a-z0-9|]+/g, ""), seen = new Set();
        await chrome.storage.local.set({ rankyPromptSheets: made.concat(Array.isArray(G.rankyPromptSheets) ? G.rankyPromptSheets : []).filter((p) => !seen.has(sk(p)) && seen.add(sk(p))).slice(0, 12) }); sheetAs = 0; // the same sheet made again replaces the old one; Split a sheet of looks cuts the picture from these rows
        pmOpen = true; om("Made " + pmOut.length + " sheet prompt" + (pmOut.length === 1 ? "" : "s") + " in " + Math.round((Date.now() - t0) / 1000) + " s with " + who + ". Check each character's details before using it."); paintCard();
      } catch (e) { om("The AI didn\u2019t answer: " + String((e && e.message) || e)); } finally { clearInterval(pmTick); pmBusy = false; pmg.disabled = false; const b = card.querySelector("[data-pmgo]"); if (b) b.disabled = false; } };
    // hidden (Automation on): try an NVIDIA image model with the key saved in General › AI and work › AI
    if (of && of.querySelector("[data-pmmodel]") && !nvChecked) nvCheck();
    of.querySelectorAll("[data-pmimg]").forEach((b) => { b.onclick = async () => { const i = Number(b.dataset.pmimg), model = String(of.querySelector('[data-pmmodel="' + i + '"]').value || "");
      if (!model) return om(nvChecked ? "None of NVIDIA\u2019s picture models answer your key right now. Copy the prompt into your image AI instead." : "Still checking NVIDIA\u2019s picture models, try again in a few seconds.");
      await chrome.storage.local.set({ rankyNvImgModel: model }); G.rankyNvImgModel = model;
      const o = nvOwn((await chrome.storage.local.get("aiOwn")).aiOwn); if (!o) return om("Save your NVIDIA key in General \u203a AI and work \u203a AI first.");
      b.disabled = true; om("Asking NVIDIA " + model + " for sheet " + (i + 1) + "\u2026 (up to a minute)");
      try { const t0 = Date.now(); let r, j;
        for (const [w, h] of [[1344, 1024], [1024, 1024]]) {
          r = await fetch("https://ai.api.nvidia.com/v1/genai/" + model, { method: "POST", headers: { Authorization: "Bearer " + o.key, "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify({ prompt: nvMax[model] ? pmShort(pmOut[i], nvMax[model]) : pmOut[i], width: w, height: h, steps: /schnell|klein/i.test(model) ? 4 : 30 }) });
          if (r.status === 422) { const tx = await r.clone().text(), lim = tx.match(/at most (\d+) characters/); if (lim && !nvMax[model]) { nvMax[model] = Number(lim[1]); r = await fetch("https://ai.api.nvidia.com/v1/genai/" + model, { method: "POST", headers: { Authorization: "Bearer " + o.key, "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify({ prompt: pmShort(pmOut[i], nvMax[model]), width: w, height: h, steps: /schnell|klein/i.test(model) ? 4 : 30 }) }); } }
          if (r.ok || ![400, 422].includes(r.status)) break; }
        if (!r.ok) throw new Error("NVIDIA said " + r.status + ": " + (await r.text()).slice(0, 200));
        j = await r.json(); const b64 = (j.artifacts && j.artifacts[0] && j.artifacts[0].base64) || (j.data && j.data[0] && j.data[0].b64_json) || j.image || "";
        if (/FILTER/i.test(String(j.artifacts && j.artifacts[0] && j.artifacts[0].finishReason || ""))) throw new Error("NVIDIA\u2019s safety filter blocked the picture (it currently blocks even plain test pictures). Copy the prompt into your image AI instead.");
        if (!b64) throw new Error("NVIDIA answered without a picture.");
        pmImg[i] = /^data:/.test(b64) ? b64 : "data:image/" + (b64.startsWith("/9j") ? "jpeg" : "png") + ";base64," + b64; om("Made in " + Math.round((Date.now() - t0) / 1000) + " s. Check it, then Use this picture or try again."); paintCard();
      } catch (e) { om(String((e && e.message) || e)); } finally { b.disabled = false; } }; });
    of.querySelectorAll("[data-pmuse]").forEach((b) => { b.onclick = async () => { const i = Number(b.dataset.pmuse), bl = await (await fetch(pmImg[i])).blob(); sheetAs = i; takeSheets([new File([bl], "nvidia-sheet-" + (i + 1) + ".png", { type: bl.type || "image/png" })]); }; });
    const tl = of.querySelector("[data-teamlooks]"); if (tl) tl.onclick = () => getDrive(G.teamLooksPack.id, tl);
    const ts = of.querySelector("[data-teamlinksave]"); if (ts && G.automationTab) ts.onclick = async () => { const v = of.querySelector("[data-teamlink]").value.trim(), id = v ? driveId(v) : "";
      if (v && !id) return om("Paste a Google Drive file link (Share > Copy link)."); ts.disabled = true;
      const r = await new Promise((ok) => chrome.runtime.sendMessage({ type: "LOOKS_PACK_SET", id, name: "Team looks" }, ok)).catch(() => null); ts.disabled = false;
      om(r && r.ok ? (id ? "Saved. Everyone on your team now sees Get team looks (set the file to Anyone with the link)." : "Removed the team link.") : "Couldn\u2019t save: " + ((r && r.error) || "the Team hub didn\u2019t answer") + "."); };
    const dg = of.querySelector("[data-owndrivego]"); if (dg && G.automationTab) dg.onclick = () => { const id = driveId(of.querySelector("[data-owndrive]").value); if (!id) return om("Paste a Google Drive file link (Share > Copy link)."); getDrive(id, dg); };
    async function getDrive(id, dg) {
      dg.disabled = true; om("Downloading\u2026");
      try { const r = await packGet(id); if (!r.ok) throw new Error("Drive said " + r.status + ".");
        const b = await r.blob(), head = new Uint8Array(await b.slice(0, 8).arrayBuffer()), t = String.fromCharCode(...head);
        if (/^\s*\{/.test(t)) { const txt = await b.text(); await takeLooks(txt); if (dg.hasAttribute("data-teamlooks")) await chrome.storage.local.set({ teamLooksGot: { id, mod: r.headers.get("last-modified") || "", keys: readLooks(txt).clean.map(ownKey), no: false } }); } // from now on new team looks come by themselves
        else if (t.startsWith("PK")) await takeSheets([new File([b], "looks.zip", { type: "application/zip" })]);
        else if (t.startsWith("\x89PNG") || t.startsWith("RIFF") || t.startsWith("GIF8") || t.startsWith("\xff\xd8")) await takeSheets([new File([b], (r.headers.get("content-disposition") || "").match(/filename="?([^";]+)/)?.[1] || "looks.png", { type: b.type || "image/png" })]);
        else throw new Error("Couldn\u2019t download it: set the file to \u201cAnyone with the link\u201d in Drive.");
      } catch (e) { om(String((e && e.message) || e)); } finally { dg.disabled = false; } };
    of.querySelectorAll("[data-sheetpick]").forEach((b) => { b.onchange = () => { const i = Number(b.dataset.sheetpick); if (b.checked) sheetPick.add(i); else sheetPick.delete(i); paintCard(); }; });
    const shNo = of.querySelector("[data-sheetno]"); if (shNo) shNo.onclick = () => { sheetCuts = null; sheetPick.clear(); paintCard(); };
    const shAdd = of.querySelector("[data-sheetadd]");
    if (shAdd) shAdd.onclick = ownDo((o) => {
      const add = [...sheetPick].sort((a, c) => a - c).map((i) => { const c = sheetCuts[i]; // eyes: fillEyes after saving; a look with poses keeps its own face (no eyes, badge or tail)
        return c.poses ? { src: c.src, poses: c.poses, set: c.set, name: c.name || "Look " + (i + 1), group: c.group, note: c.note, mini: c.mini, small: c.small, smallPoses: c.smallPoses, eyes: null, eyesTried: 1, badge: null, tone: "#fac724", bv: 29 }
          : { src: c.src, body: c.body, aura: c.aura, tail: c.tail || null, set: c.set || "", name: c.name || "Sheet look " + (i + 1) }; });
      if (!add.length) throw new Error("Tick at least one look.");
      const fresh = []; for (const a of add) { const j = a.poses ? o.list.findIndex((x) => x.poses && x.name === a.name && (!x.set || x.set === a.set)) : -1; if (j >= 0) o.list[j] = Object.assign({}, o.list[j], a); else fresh.push(a); }
      o.list.push(...fresh); if (fresh.length) o.pick = o.list.length - fresh.length; sheetCuts = null; sheetPick.clear(); });
    of.querySelectorAll("[data-ownmode]").forEach((r) => { r.onchange = ownDo((o) => { o.byDay = r.dataset.ownmode === "day"; o.turns = r.dataset.ownmode === "turns" ? 5 : 0; o.turnsMove = false; const ch = ownChainArt(o); if (o.byDay && !ch.includes(Number(o.pick) || 0)) o.pick = ch[0]; }); });
    const dsy = of.querySelector("[data-desksync]"); if (dsy) dsy.onclick = () => { dsy.disabled = true; deskSyncSay("Sending your looks\u2026");
      chrome.runtime.sendMessage({ type: "DESK_RESEND_LOOKS" }, (r) => { void chrome.runtime.lastError; dsy.disabled = false;
        deskSyncSay(!r ? "No answer from the extension: reload it and try again." : r.why === "noanswer" ? "ClickUp Tracker didn\u2019t answer: is it running?" : r.why === "timeout" ? "ClickUp Tracker took over 20 s to take the looks." : r.why === "noturn" ? "Not sent: Take turns is off here, or ClickUp Tracker is older than 0.6.2." : r.have >= r.total ? "Done: the desktop Ranky has all " + r.total + " looks." : "The desktop Ranky keeps only " + r.have + " of " + r.total + " looks. Not taken: " + (r.missing || []).join(", ") + ". Messages: " + (r.log || []).map((x) => x.n + " looks, " + x.kb + " KB, " + x.ms + " ms, kept " + x.kept + (x.err ? ", " + x.err : "")).join(" | ")); }); };
    const ot = of.querySelector("[data-ownturns]"); if (ot) ot.onchange = ownDo((o) => { o.turnsMove = ot.value === "move"; o.turns = o.turnsMove ? (moveMs() + 1000) / 60000 : Number(ot.value) || 5; });
    const tk = of.querySelector("[data-owntick]");
    if (tk) tk.onclick = ownDo((o) => { const s = of.querySelector("[data-owntickset]").value, w = of.querySelector("[data-owntickwho]").value; let k = 0;
      o.list.forEach((x) => { x.day = (s === "*" || (x.set || "") === s) && (w === "*" || (w === "pin" ? !!x.pin : x.group === w)); if (x.day) k++; });
      if (!k) throw new Error("No looks match that."); if (!o.byDay && !(Number(o.turns) > 0)) o.turns = 5; const ch = ownChainArt(o); if (o.byDay && !ch.includes(Number(o.pick) || 0)) o.pick = ch[0]; });
    of.querySelectorAll("[data-ownsetuse]").forEach((cb) => { cb.onchange = ownDo((o) => { const st = cb.dataset.ownsetuse; o.list.forEach((x) => { if ((x.set || "") === st) x.day = cb.checked; }); if (cb.checked && !o.byDay && !(Number(o.turns) > 0)) o.turns = 5; const ch = ownChainArt(o); if (o.byDay && !ch.includes(Number(o.pick) || 0)) o.pick = ch[0]; }); });
    const tn = of.querySelector("[data-owntickno]"); if (tn) tn.onclick = ownDo((o) => { o.list.forEach((x) => { x.day = false; }); });
    const setOpt = (p0) => { G.settings = { ...(G.settings || {}), ...p0 }; const S0 = G.settings, patch = { petMoveEvery: Number(S0.petMoveEvery) || 0, petMoveDone: S0.petMoveDone !== false, petMoveOver: S0.petMoveOver !== false }; try { chrome.runtime.sendMessage({ type: "SET_SETTINGS", patch }, () => void chrome.runtime.lastError); } catch (e) {} };
    const ms0 = of.querySelector("[data-movespeed]"); if (ms0) ms0.onchange = async () => { const v = Number(ms0.value) || 4000; G.settings = { ...(G.settings || {}), petMoveMs: v }; try { chrome.runtime.sendMessage({ type: "SET_SETTINGS", patch: { petMoveMs: v } }, () => void chrome.runtime.lastError); } catch (e) {} const o = ownSet(G); if (o.turnsMove) { o.turns = (v + 1000) / 60000; await putOwn(o).catch(() => {}); } trick("special"); };
    const ls = of.querySelector("[data-ownlist]"), lsn = of.querySelector(".rk-listname");
    if (ls) ls.onchange = ownDo((o) => { const l = ls.value === "" ? null : o.lists[Number(ls.value)]; if (!l) { o.listOn = -1; return; } o.listOn = Number(ls.value); const m = new Set(l.marks); o.list.forEach((x) => { x.day = m.has(ownKey(x)); }); o.byDay = !!l.byDay; o.turnsMove = !!l.turnsMove; o.turns = l.byDay ? 0 : o.turnsMove ? (moveMs() + 1000) / 60000 : Number(l.turns) || 5; if (!o.list.some((x) => x.day)) throw new Error("None of that list's looks are here any more."); });
    const lren = of.querySelector("[data-ownlistren]"); if (lren) lren.onclick = () => { const o = ownSet(G), l = o.lists[o.listOn]; if (!l) return; lsn.hidden = false; lsn.dataset.ren = "1"; const ip = lsn.querySelector("input"); ip.value = l.name; ip.focus(); ip.select(); };
    const lsv = of.querySelector("[data-ownlistsave]"); if (lsv) lsv.onclick = () => { delete lsn.dataset.ren; lsn.hidden = !lsn.hidden; if (!lsn.hidden) lsn.querySelector("input").focus(); };
    const lok = of.querySelector("[data-ownlistok]"); if (lok) lok.onclick = ownDo((o) => { const nm = String(of.querySelector("[data-ownlistname]").value || "").trim().slice(0, 40); if (!nm) throw new Error("Give the list a name."); if (lsn.dataset.ren) { const l = o.lists[o.listOn]; if (!l) throw new Error("Choose the list to rename first."); if (o.lists.some((x, k) => k !== o.listOn && x.name.toLowerCase() === nm.toLowerCase())) throw new Error("Another list already has that name."); l.name = nm; delete lsn.dataset.ren; return; } const marks = o.list.filter((x) => x.day).map(ownKey); if (!marks.length) throw new Error("Mark some looks first."); const l = { name: nm, marks, turns: o.turns, turnsMove: o.turnsMove, byDay: o.byDay }; const k = o.lists.findIndex((x) => x.name.toLowerCase() === nm.toLowerCase()); if (k >= 0) o.lists[k] = l; else o.lists.push(l); o.listOn = k >= 0 ? k : o.lists.length - 1; });
    const lnew = of.querySelector("[data-ownlistnew]"); if (lnew) lnew.onclick = async () => { await ownDo((o) => { o.list.forEach((x) => { x.day = false; }); o.listOn = -1; })(); const f2 = card.querySelector(".rk-listname"); if (f2) { f2.hidden = false; const ip = f2.querySelector("input"); if (ip) ip.focus(); } };
    const lupd = of.querySelector("[data-ownlistupd]"); if (lupd) lupd.onclick = ownDo((o) => { const l = o.lists[o.listOn]; if (!l) throw new Error("Choose a list first."); const marks = o.list.filter((x) => x.day).map(ownKey); if (!marks.length) throw new Error("Mark some looks first."); o.lists[o.listOn] = { name: l.name, marks, turns: o.turns, turnsMove: o.turnsMove, byDay: o.byDay }; });
    const ldel = of.querySelector("[data-ownlistdel]"); if (ldel) ldel.onclick = ownDo((o) => { const k = o.listOn; if (!o.lists[k]) throw new Error("Choose the list to delete in the box first."); o.lists.splice(k, 1); o.listOn = -1; });
    const me2 = of.querySelector("[data-moveevery]"); if (me2) me2.onchange = () => setOpt({ petMoveEvery: Number(me2.value) || 0 });
    of.querySelectorAll("[data-moveopt]").forEach((c) => { c.onchange = () => setOpt({ [c.dataset.moveopt]: c.checked }); });
    const oq = of.querySelector("[data-ownq]");
    const ownFilter = () => { const w = ownQ.toLowerCase().split(/\s+/).filter(Boolean), list = of.querySelector(".rk-ownlist"); if (!list) return;
      for (const it of list.querySelectorAll(".rk-ownit")) it.hidden = !w.every((t) => (it.dataset.find || "").includes(t));
      for (const h of list.querySelectorAll(".rk-owngrp")) { let e = h.nextElementSibling, any = false; while (e && !e.classList.contains("rk-owngrp")) { if (!e.hidden) { any = true; break; } e = e.nextElementSibling; } h.hidden = !any; } };
    if (oq) { oq.oninput = () => { ownQ = oq.value; ownFilter(); }; ownFilter(); }
    of.querySelectorAll("[data-ownpin]").forEach((b) => { b.onclick = ownDo((o) => { const x = o.list[Number(b.dataset.ownpin)]; if (x) x.pin = !x.pin; }); });
    of.querySelectorAll("[data-ownstay]").forEach((sel) => { sel.onchange = ownDo((o) => { const x = o.list[Number(sel.dataset.ownstay)]; if (x) { if (Number(sel.value)) x.stay = Number(sel.value); else delete x.stay; } }); });
    of.querySelectorAll("[data-ownmove]").forEach((sel) => { sel.onchange = ownDo((o) => { const x = o.list[Number(sel.dataset.ownmove)]; if (x) x.move = sel.value; }); });
    of.querySelector("[data-ownsave]").onclick = async () => {
      try {
        const f = of.querySelector("input[type=file]").files[0], code = of.querySelector("textarea").value;
        if (f) {
          if (f.size > OWN_MAX) throw new Error("That picture is over 1 MB. Use a smaller one.");
          const src = /svg/i.test(f.type) || /\.svg$/i.test(f.name) ? svgSrc(await f.text()) : await new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result)); r.onerror = () => no(new Error("Couldn\u2019t read that file.")); r.readAsDataURL(f); });
          await saveOwn(src, f.name);
        } else if (code.trim()) await saveOwn(svgSrc(code), "Pasted SVG");
        else throw new Error("Attach a picture or paste SVG code first.");
      } catch (e) { om(String((e && e.message) || e)); }
    };
    const ox = card.querySelector("[data-ownx]");
    if (ox) ox.onclick = async () => {
      if (!ox.classList.contains("sure")) { ox.classList.add("sure"); ox.querySelector("small").textContent = "Sure?"; ox.title = "Click again to remove all your own looks"; setTimeout(() => { if (ox.isConnected) { ox.classList.remove("sure"); ox.querySelector("small").textContent = "Remove"; } }, 4000); return; }
      await chrome.storage.local.remove("petOwnLook"); G.petOwnLook = null; ownOpen = false; setLook("plain"); paintCard(); };
    const rm = of.querySelector("[data-ownrm]");
    if (rm) rm.onclick = async () => { await chrome.storage.local.remove("petOwnLook"); G.petOwnLook = null; ownOpen = false; setLook("plain"); paintCard(); };
    card.querySelectorAll("[data-q]").forEach((b) => { b.onclick = () => { if (b.dataset.q === "cards") { view = "cards"; paintCard(); } else ask(b.textContent, b.dataset.q); }; });
    card.querySelector("[data-looks]").onclick = () => { lookOpen = !lookOpen; card.querySelector(".pick").hidden = !lookOpen; card.querySelector("[data-looks]").setAttribute("aria-pressed", String(lookOpen)); };
    card.querySelector("[data-srch]").onclick = () => openSearch(inp.value.trim());
    card.querySelector("[data-close]").onclick = () => { card.hidden = true; setFull(false); Voice.stop(); };
    card.querySelector("[data-new]").onclick = () => newChat();
    card.querySelector("[data-del]").onclick = () => deleteChat();
    card.querySelector("[data-save]").onclick = () => saveChat().then(paintChat);
    card.querySelector("[data-saved]").onclick = () => { view = view === "saved" ? "chat" : "saved"; paintCard(); };
    card.querySelector("[data-full]").onclick = () => setFull(!card.classList.contains("full"));
    const vb = card.querySelector("[data-voice]");
    if (vb) vb.onclick = () => { const on = !Voice.on(); Voice.set(on); vb.setAttribute("aria-pressed", String(on)); vb.innerHTML = on ? ICON.vol + " Voice on" : ICON.volOff + " Voice off"; if (!on) Voice.stop(); else Voice.say("Voice is on. I'll read my answers out loud."); };
    const mic = card.querySelector("[data-mic]");
    if (mic) mic.onclick = () => {
      if (mic.classList.contains("on")) { Voice.stopHear(); return; }
      Voice.stop(); mic.classList.add("on"); inp.placeholder = "Listening… speak now";
      Voice.hear((t, final) => { inp.value = t; if (final && t.trim()) { inp.value = ""; ask(t.trim()); } }, (err) => {
        mic.classList.remove("on"); inp.placeholder = "Ask me anything…";
        if (err) { chat.push({ who: "rk", text: err }); paintChat(); }
      });
    };
    setFull(card.classList.contains("full"));
    card.classList.toggle("sv", view !== "chat"); card.classList.toggle("cards", view === "cards");
    card.querySelector("[data-hide]").onclick = async () => {
      const r = await new Promise((ok) => { try { chrome.runtime.sendMessage({ type: "SET_SETTINGS", patch: { petOff: true } }, (x) => { void chrome.runtime.lastError; ok(x); }); } catch (e) { ok(null); } });
      void r; row.hidden = true; place(); // back from General › Ranky › Show Ranky
    };
    paintNudges();
    if (view === "saved") paintSaved(); else if (view === "cards") paintCards(); else paintChat();
    gripOn(card.querySelector(".pet-grip"));
    setTimeout(() => inp.focus(), 0);
  }
  // ---- the chat card: resized by its corner grip, the size kept (localStorage pcmPetCard {w, h}) ----
  const cardSize = (w, h) => { card.style.setProperty("--pc-w", w + "px"); card.style.setProperty("--pc-h", h + "px"); };
  try { const z = JSON.parse(localStorage.getItem("pcmPetCard") || "null"); if (z && z.w && z.h) cardSize(z.w, z.h); } catch (e) {}
  function gripOn(g) {
    if (!g) return;
    g.ondblclick = () => { card.style.removeProperty("--pc-w"); card.style.removeProperty("--pc-h"); try { localStorage.removeItem("pcmPetCard"); } catch (e) {} place(); };
    g.onpointerdown = (e) => {
      e.preventDefault();
      try { g.setPointerCapture(e.pointerId); } catch (e2) {}
      const box = card.querySelector(".chat");
      const x0 = e.clientX, y0 = e.clientY, w0 = card.offsetWidth, h0 = (box && !box.hidden && box.clientHeight) || 230, left = card.getBoundingClientRect().left;
      let w = w0, h = h0;
      g.onpointermove = (ev) => {
        w = Math.round(Math.max(260, Math.min(innerWidth - left - 16, w0 + ev.clientX - x0)));
        h = Math.round(Math.max(150, Math.min(innerHeight - 330, h0 - (ev.clientY - y0))));
        cardSize(w, h);
        if (box) { box.hidden = false; box.style.minHeight = h + "px"; } // the chat area shows the size while dragging
      };
      g.onpointerup = () => {
        g.onpointermove = g.onpointerup = null;
        if (box) box.style.minHeight = "";
        try { localStorage.setItem("pcmPetCard", JSON.stringify({ w, h })); } catch (e2) {}
        paintChat();
      };
    };
  }
  // ---- pick Ranky up: it dashes after the pointer (leaning and stretching into the
  // run, speed lines behind, wide-eyed), then glides back home and lands with a squash ----
  let dragged = false;
  me.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    const x0 = e.clientX, y0 = e.clientY, home = me.getBoundingClientRect();
    let fly = null, lx = x0, ly = y0, lt = performance.now(), vx = 0, vy = 0;
    const move = (ev) => {
      if (!fly) {
        if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < 6) return; // a click, not a drag
        fly = document.createElement("div");
        fly.className = "pet-fly rk-carry";
        fly.style.width = home.width + "px"; fly.style.height = home.height + "px";
        const cs = getComputedStyle(me);
        for (const v of ["--pet-body", "--pet-edge", "--pet-belly"]) fly.style.setProperty(v, cs.getPropertyValue(v));
        fly.innerHTML = '<span class="pet-lines" aria-hidden="true"><i></i><i></i><i></i></span>' + draw("alert", "", avOf(G), 0);
        document.body.appendChild(fly);
        row.classList.add("away"); card.hidden = true; place();
      }
      const now = performance.now(), dt = Math.max(8, now - lt);
      vx = vx * 0.6 + ((ev.clientX - lx) / dt) * 0.4; vy = vy * 0.6 + ((ev.clientY - ly) / dt) * 0.4; // smoothed speed (px/ms)
      lx = ev.clientX; ly = ev.clientY; lt = now;
      const sp = Math.min(1, Math.hypot(vx, vy) / 2.2);
      fly.style.left = ev.clientX + "px"; fly.style.top = ev.clientY + "px";
      fly.style.setProperty("--st", (1 + sp * 0.16).toFixed(3)); fly.style.setProperty("--sq", (1 - sp * 0.12).toFixed(3));
      fly.style.setProperty("--dir", vx < 0 ? "-1" : "1");
      fly.classList.toggle("fast", sp > 0.18);
    };
    const up = () => {
      removeEventListener("pointermove", move); removeEventListener("pointerup", up); removeEventListener("pointercancel", up);
      if (!fly) return;
      dragged = true; setTimeout(() => { dragged = false; }, 0); // the click after a drag is ignored
      const back = me.getBoundingClientRect(), f = fly;
      f.classList.remove("fast"); f.classList.add("home");
      f.style.left = (back.left + back.width / 2) + "px"; f.style.top = (back.top + back.height / 2) + "px";
      setTimeout(() => { f.remove(); row.classList.remove("away"); me.classList.remove("land"); void me.offsetWidth; me.classList.add("land"); setTimeout(() => me.classList.remove("land"), 900); say(pick(["Wheee! What a ride 😄", "Again? 😆", "Home sweet home!", "Zoom zoom! ⚡"]), 3000); setTimeout(() => { const k = trick(); if (k === "wave") say("Hi there! 👋", 3000); }, 560); }, 560);
    };
    addEventListener("pointermove", move); addEventListener("pointerup", up); addEventListener("pointercancel", up);
  });
  const moveLine = () => { const it = avOf(G) === "own" ? ownCur(G) : null; return it && it.note ? String(it.note) : window.PcmRankyArt.moveOf(avOf(G))[1]; };
  me.ondblclick = () => { const k = trick(); say({ jump: "Boing! 🦘", wave: "Hi there! 👋", dance: "Dance break! 🕺", special: moveLine() }[k], 3000); };
  me.addEventListener("click", (e) => { if (e.detail === 3) { trick("special"); say(moveLine(), 3000); } }); // triple-click: the look's own move, every time
  me.onclick = (e) => {
    if (dragged || (e && e.detail === 3)) return; // the end of a drag isn't a click
    me.classList.remove("bounce"); void me.offsetWidth; me.classList.add("bounce"); setTimeout(() => me.classList.remove("bounce"), 900);
    card.hidden = !card.hidden;
    place();
    if (!card.hidden) paintCard(); else say(pick(LINES[mood.split("|")[0]] || LINES.happy), 4000);
  };
  bub.addEventListener("click", async (e) => {
    const k = bub.dataset.key;
    if (e.target.closest(".x")) {
      e.stopPropagation();
      if (!k) { lineUntil = 0; paint(); return; }
      const s = { ...(G.petSnooze || {}) }; s[k] = Date.now() + 2 * HOUR;
      for (const x of Object.keys(s)) if (s[x] < Date.now()) delete s[x];
      G.petSnooze = s; await chrome.storage.local.set({ petSnooze: s }).catch(() => {}); paint(); return;
    }
    const n = nudges.find((x) => x.key === k); if (n) goto(n.act);
  });
  // Esc steps back one level: the saved list -> the chat -> the small card -> closed.
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || e.defaultPrevented || card.hidden) return;
    e.preventDefault();
    if (view !== "chat") { view = "chat"; paintCard(); }
    else if (card.classList.contains("full")) setFull(false);
    else card.hidden = true;
  });

  const KEYS = ["rankyAct", "petOwnLook", "automationTab", "rankyPackFile", "teamLooksPack", "rankyPromptSheets", "rankyNvImgModel", "rankyFollow", "teamDocs", "settings", "gcalAuth", "gcalEvents", "slackMentions", "insOpenCache", "cuNoDue", "clickupState", "petSnooze", "meetMine", "rankyFeed", "rankySeen", "rankyFeel"];
  async function load() {
    G = await chrome.storage.local.get(KEYS).catch(() => ({}));
    react();
  }
  function react() {
    const dc = doneCount(G.clickupState);
    if (lastDone != null && dc > lastDone) { partyUntil = Date.now() + 4000; say(pick(LINES.party), 4000); if ((G.settings || {}).petMoveDone !== false) setTimeout(() => trick("special"), 300); setTimeout(paint, 4100); }
    lastDone = dc;
    const ra = G.rankyAct || {}; if (ra.kind === "over" && Number(ra.at) > lastOver) { if (lastOver && (G.settings || {}).petMoveOver !== false) setTimeout(() => trick("special"), 300); lastOver = Number(ra.at); } // a task crossed its estimate: its Move
    paint();
    fillEyes();
  }
  chrome.storage.onChanged.addListener((ch, area) => { const ks = area === "local" && G.settings ? KEYS.filter((k) => ch[k]) : []; if (ks.length) { G = Object.assign({}, G); for (const k of ks) G[k] = ch[k].newValue; react(); } else if (area === "local" && KEYS.some((k) => ch[k])) load(); }); // only what changed is taken over, not everything read again
  new MutationObserver(picsIn).observe(card, { attributes: true, attributeFilter: ["hidden"] });
  setInterval(paint, 30000); // minutes to a meeting, work hours
  let turnIdx = -2; // Take turns (as short as 30 sec): repaint the moment the next look is due, not at the 30 s paint
  setInterval(() => { if (avOf(G) !== "own") return; const o = ownSet(G); if (!(Number(o.turns) > 0) || o.byDay) { turnIdx = -2; return; } const k = ownIdx(G); const nw = card.querySelector(".rk-ownnow"); if (nw) { const h = ownNowInner(); if (nw.innerHTML !== h) nw.innerHTML = h; }
    if (turnIdx !== -2 && k !== turnIdx) { card.querySelectorAll(".rk-ownit").forEach((it) => { const b = it.querySelector("[data-ownuse]"); it.classList.toggle("on", !!b && +b.dataset.ownuse === k); }); card.querySelectorAll("[data-pin]").forEach((b) => b.setAttribute("aria-pressed", String(+b.dataset.pin === k))); paint(); lastSwitchAt = Date.now(); if (!(G.settings || {}).petCalm && document.hasFocus()) setTimeout(() => trick("special"), 50); } turnIdx = k; }, 250); // each switch plays the new look's Move
  let autoMoveAt = 0; // Moves › Play its moves every N minutes (0 = off)
  setInterval(() => { const st = G.settings || {}, e = Number(st.petMoveEvery) || 0, m = e === -1 ? (moveMs() + 1000) / 60000 : e, slot = m > 0 ? Math.floor(Date.now() / (m * 60000)) : 0; const ow = ownSet(G); if (!m || st.petCalm || document.hidden || !document.hasFocus() || (avOf(G) === "own" && ow.turnsMove && ow.turns > 0 && !ow.byDay)) { autoMoveAt = slot; return; } if (slot !== autoMoveAt) { if (autoMoveAt) setTimeout(() => { if (Date.now() - lastSwitchAt > 1500) trick("special"); }, 300); autoMoveAt = slot; } }, 200); // a look switch on the same moment already plays the Move // switching each Move already plays it: a second start would restart it mid-Move
  document.body.appendChild(root);
  nav.appendChild(row);
  // Any search (Ctrl K, the search bar, Ranky's Ask): the big Ranky joins it, unless the pet is hidden.
  new MutationObserver(() => { if (!(G.settings && G.settings.petOff) && document.querySelector(".pcs-back .pcs-box") && !document.querySelector(".pet-big")) bigPet(""); }).observe(document.body, { childList: true });
  nav.addEventListener("scroll", place, { passive: true });
  window.addEventListener("resize", () => { sizeUp(); place(); });
  // The palette's colour, for the desktop Ranky (background.js sends it to the ClickUp Tracker).
  const keepColor = () => { const c = getComputedStyle(row).getPropertyValue("--pet-body").trim(); if (/^(#[0-9a-f]{3,8}|rgba?\([\d.,\s%]+\))$/i.test(c)) chrome.storage.local.get("rankyColor").then((g) => { if (g.rankyColor !== c) chrome.storage.local.set({ rankyColor: c }); }).catch(() => {}); };
  setTimeout(keepColor, 1500);
  new MutationObserver(() => { mood = ""; paint(); setTimeout(keepColor, 100); }).observe(document.documentElement, { attributes: true, attributeFilter: ["class", "data-theme", "data-pal-light", "data-pal-dark"] }); // theme, palette, rail, weather on/off
  load();
  setTimeout(teamLooksTick, 20000); setInterval(teamLooksTick, 30 * 60000); // it asks Drive at most every 3 hours
  // Ranky waves hello, then waves again every 20 to 35 s (now and then another trick) - the same as the desktop Ranky.
  // Calm Ranky (General › Ranky) skips all of this: it only moves when something happens or when you play with it.
  const calm = () => !!(G.settings && G.settings.petCalm);
  // Ranky is drawn 15 times a second (20 while he does something) instead of at the screen's full rate, which kept a whole
  // CPU core busy on fast screens. Each animation is paused and moved along by hand, so it lasts as long as before.
  // Every step makes Chrome redraw the page, so while nothing happens he moves for 2.5 s, then rests 7.5 s (never with his
  // eyes shut), and rests all the time while you work in another window.
  let drawnAt = performance.now(), movedAt = 0, restAt = 0;
  const drawn = ["pet-row", "pet-big", "pet-fly", "pet-card"].map((c) => document.getElementsByClassName(c)); // live lists: no search through the whole page on every step
  (function draw15() {
    const now = performance.now(), d = Math.min(1000, now - drawnAt); drawnAt = now;
    let any = false;
    const busy = /\b(rk-(?!nologo)|bounce|land)/.test(me.className) || !!drawn[1].length || !!drawn[2].length || row.classList.contains("party");
    const awake = busy || (!(G.settings || {}).petCalm && document.hasFocus() && (row.matches(":hover") || now - restAt > 7500));
    let shut = false;
    // Everything is read first and moved after: a read between two moves makes Chrome work out the whole page's styles again (it did, 150 times a second).
    const step = [];
    if (!document.hidden) for (const l of drawn) for (const box of l) if (!box.hidden) for (const a of box.getAnimations({ subtree: true })) {
      if (!a.animationName) continue; // transitions
      const paused = a.playState === "paused", tm = a.effect.getComputedTiming();
      // Paused by us, Chrome no longer ends it when its style goes away (another look or mood): end it here
      const gone = paused && !getComputedStyle(a.effect.target, a.effect.pseudoElement).animationName.split(", ").includes(a.animationName);
      step.push([a, tm, gone, paused, Number(a.currentTime) || 0]);
    }
    for (const [a, tm, gone, paused, t] of step) {
      if (gone) { a.cancel(); continue; }
      if (t >= tm.endTime) continue; // over (it only holds its last picture)
      if (!paused) a.pause();
      if (/^rkOP\d$/.test(a.animationName)) { // 4 pictures one after another: a step only when the picture changes
        any = true; a._at = (a._at || 0) + d; const f = a._at / tm.duration, ph = f < .195 ? .1 : f < .455 ? .3 : f < .725 ? .6 : f < 1 ? .85 : 1;
        if (a._ph !== ph) { a._ph = ph; a.currentTime = ph * tm.duration; }
        continue;
      }
      if (/Blink$/.test(a.animationName) && tm.progress > .9) shut = true; // not even Light Ranky stays with his eyes shut
      else if (!awake) continue;
      any = true;
      a.currentTime = t + d;
    }
    if (busy || !awake) movedAt = now; else if (now - movedAt > 2500 && !shut && !row.matches(":hover")) restAt = movedAt = now;
    setTimeout(draw15, document.hidden ? 1000 : !any ? 200 : !busy ? 66 : me.querySelector(".rk-mv-poses") && !drawn[1].length && !drawn[2].length ? 120 : 50); // a look with poses only swaps pictures
  })();
  const HELLO = ["Hi, I'm Ranky! 👋", "Hey! Click me if you need anything 🙂", "Still here, keeping an eye on your day 👀", "Hi again! 👋", "Need a hand? Just ask 🙂"];
  let helloN = 0;
  setTimeout(() => { if (!calm()) { trick("wave"); say(HELLO[0], 4000); } }, 1200);
  (function waveOn() { setTimeout(() => { if (!calm() && !row.hidden && !row.classList.contains("away") && !document.hidden && document.hasFocus()) { const k = trick(Math.random() < 0.6 ? "wave" : ""); if (k === "wave" && ++helloN % 2 === 0 && Date.now() > lineUntil) say(HELLO[1 + (helloN / 2) % (HELLO.length - 1)], 4000); } waveOn(); }, 20000 + Math.random() * 15000); })();
})();
