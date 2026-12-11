// The RankMeTop pet ("Ranky"): a small animated mascot in the sidebar's empty bottom corner of the
// main page. It nudges (a meeting soon, Slack waiting, overdue tasks, the timer), shows a mood from
// the day, answers "how do I..." through the Ctrl K search, and plays when clicked.
// Reads only what the extension already keeps (no extra ClickUp / Slack / Google calls).
// settings.petOff hides it (its card's Hide, or General › Show the RankMeTop pet).
// storage petSnooze { [nudgeKey]: until } - a nudge closed with × stays quiet for 2 hours.
(() => {
  "use strict";
  if (typeof document === "undefined" || window.__pcmPet) return;
  window.__pcmPet = true;

  // ---- the rules (pure: dev-tools/t_pet.js) ----
  const HOUR = 3600000;
  function nudgesFrom(g, now) {
    const out = [], d = new Date(now), h = d.getHours(), wk = d.getDay() >= 1 && d.getDay() <= 5, work = wk && h >= 8 && h < 17;
    const t0 = new Date(now); t0.setHours(0, 0, 0, 0);
    const meet = ((g.gcalEvents && g.gcalEvents.items) || []).filter((x) => x && !x.allDay && x.end > now && x.start - now <= 15 * 60000).sort((a, b) => a.start - b.start)[0];
    if (g.gcalAuth && meet) {
      const mins = Math.round((meet.start - now) / 60000);
      out.push({ key: "meet|" + meet.id + "|" + meet.start, ico: "📅", text: (mins > 0 ? "In " + mins + " min: " : "Now: ") + meet.title, act: meet.meet || meet.link ? { url: meet.meet || meet.link } : null, kind: "alert" });
    }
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
    else if (!run && work && Array.isArray(st.tasks) && st.tasks.length) out.push({ key: "no-timer|" + t0.getTime() + "|" + h, ico: "⏱", text: "No timer running - start one on what you're working on", act: { tab: "dashboard" }, kind: "" });
    return out;
  }
  function moodFrom(nudges, now, partyUntil) {
    if (partyUntil > now) return "party";
    if (nudges.some((n) => n.kind === "alert")) return "alert";
    const h = new Date(now).getHours(), d = new Date(now).getDay();
    if (h >= 17 || h < 8 || d === 0 || d === 6) return "sleepy";
    if (nudges.some((n) => n.kind === "worry")) return "worried";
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
    const mon = new Date(now).toLocaleString("en", { month: "short" }).toLowerCase();
    const ci = Math.max(1, k.cols.findIndex((c, i) => i > 0 && c.toLowerCase().startsWith(mon)));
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
      if (!m) return "I'm not watching Slack right now (General › Features › Ranky watches Slack), or Slack isn't connected.";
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
  // "1h 30m", "90 min", "half an hour", "an hour" -> ms (0 when none)
  function durOf(s) {
    s = String(s || "").toLowerCase();
    if (/half an? hour/.test(s)) return 30 * 60000;
    const h = s.match(/(\d+(?:\.\d+)?)\s*(?:h|hr|hrs|hours?)\b/), m = s.match(/(\d+)\s*(?:m|mins?|minutes?)\b/);
    if (h || m) return Math.round(((h ? Number(h[1]) * 60 : 0) + (m ? Number(m[1]) : 0)) * 60000);
    if (/\ban hour\b/.test(s)) return 3600000;
    return 0;
  }
  // "at 5pm", "at 5:30 pm", "at 17:30" -> that time today (tomorrow when already past), else 0
  function clockOf(s, now) {
    const m = String(s || "").toLowerCase().match(/\b(?:at|by)\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b|\b(?:at|by)\s+(\d{1,2}):(\d{2})\b/);
    if (!m) return 0;
    let h = Number(m[1] || m[4]), min = Number(m[2] || m[5] || 0);
    if (m[3] === "pm" && h < 12) h += 12;
    if (m[3] === "am" && h === 12) h = 0;
    if (h > 23 || min > 59) return 0;
    const d = new Date(now); d.setHours(h, min, 0, 0);
    if (d.getTime() <= now) d.setDate(d.getDate() + 1);
    return d.getTime();
  }
  // A request -> { act, when?, who?, about? } or null.
  //   act: stopnow | stop | complete | autoest | cancel | follow
  //   when: { scope: "today", ms } (its time today reaches ms) | { scope: "clock", atMs } (a time of day / from now)
  function parseCmd(q, now) {
    const s = String(q || "").toLowerCase().replace(/[’']/g, "'");
    if (/\bhow (do|can|to)\b/.test(s)) return null; // a how-to question, not a request
    if (/\b(follow|keep (notes|track|an eye)|take notes|notes? (on|of|for)|track (the )?updates|follow ?-?up)\b/.test(s) && /\b(message|msg|post|announcement|thread|sent|said|from|by)\b/.test(s)) {
      const w = s.match(/\b(?:sent by|posted by|from|by)\s+([a-z][a-z.-]+(?:\s+(?!about|on|in|regarding|today|yesterday)[a-z][a-z.-]+)?)/);
      const about = s.replace(/\b(can you|could you|please|keep|notes?|track|follow(\s*-?up)?|of|on|for|the|this|that|a|an|message|msg|post|sent|by|from|about|regarding|ranky|me|updates?|an eye|take)\b/g, " ").replace(w ? w[1] : "\u0000", " ").replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter((x) => x.length >= 4);
      return { act: "follow", who: w ? w[1].trim() : "", about };
    }
    const timer = /\b(timer|tracking|time tracking|clock)\b/.test(s), stopW = /\b(stop|pause|end|turn off)\b/.test(s);
    const compW = /\b(auto ?-?complete|complete|finish|close|mark (it |this |the task )?(as )?(done|complete))\b/.test(s);
    if (!stopW && !compW) return null;
    if (/\b(cancel|don't|do not|never mind|remove|undo|forget)\b/.test(s)) return { act: "cancel" };
    if (compW && /\b(its|the|at|when it reaches|on) (time )?estimate|\bestimate\b/.test(s)) return { act: "autoest" };
    const atMs = clockOf(s, now), ms = durOf(s);
    let when = null;
    if (atMs) when = { scope: "clock", atMs };
    else if (ms) when = /\b(after|in|from now|another|more)\b/.test(s) && !/\b(reaches|hits|at)\b/.test(s) ? { scope: "clock", atMs: now + ms } : { scope: "today", ms };
    if (compW) return when ? { act: "complete", when } : null; // "complete this task" alone: the normal Complete button, not Ranky
    if (!timer && !/\bstop (it|this|tracking|the task|my task)\b/.test(s)) return null;
    return when ? { act: "stop", when } : { act: "stopnow" };
  }
  window.PcmPetRules = { nudgesFrom, moodFrom, doneCount, dayFacts, intentOf, quickAnswer, clientIn, kpiFacts, parseCmd, durOf, clockOf };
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
  .pet-mw::after { content: ""; position: absolute; left: 14%; right: 14%; bottom: -3px; height: 7px; border-radius: 50%; background: rgba(0,0,0,.14); z-index: -1; }
  html[data-theme="dark"] .pet-mw::after { background: rgba(0,0,0,.45); }
  html[data-theme="dark"] .pet-me svg { filter: drop-shadow(0 0 8px color-mix(in srgb, var(--pet-body) 35%, transparent)); }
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
  .pet-card .pet-grip { position: absolute; top: 2px; right: 2px; width: 16px; height: 16px; cursor: nesw-resize; opacity: .45; touch-action: none; border: 0; padding: 0; color: inherit; background:
    linear-gradient(45deg, transparent 45%, currentColor 45% 52%, transparent 52% 64%, currentColor 64% 71%, transparent 71%); }
  .pet-card .pet-grip:hover { opacity: .9; }
  /* Ranky picked up and carried around: a laughing copy follows the pointer with a smoke trail, then flies home */
  .pet-fly { position: fixed; z-index: 2600; pointer-events: none; transform: translate(-50%, -50%) rotate(var(--tilt, 0deg)); filter: drop-shadow(0 10px 16px rgba(0,0,0,.28)); }
  .pet-fly svg { width: 100%; height: 100%; overflow: visible; }
  .pet-fly .pb { fill: var(--pet-body); } .pet-fly .pe { fill: var(--pet-edge); } .pet-fly .ps { stroke: var(--pet-edge); } .pet-fly .pl { fill: var(--pet-belly); } .pet-fly .pet-drop { display: none; }
  .pet-fly.home { transition: left .5s cubic-bezier(.34,1.56,.64,1), top .5s cubic-bezier(.34,1.56,.64,1), transform .5s; }
  .pet-fly .ha { position: absolute; left: 70%; top: -18px; white-space: nowrap; font: 700 13px/1 system-ui, sans-serif; color: var(--text, #18181b); background: var(--card, #fff); border: 1px solid var(--border, #e4e4e7); border-radius: 10px; padding: 4px 7px; animation: petHa .5s ease-in-out infinite alternate; }
  /* white smoke with a soft grey edge, so it shows on white and cream pages too */
  .pet-puff { position: fixed; z-index: 2590; pointer-events: none; width: 26px; height: 26px; margin: -13px 0 0 -13px; border-radius: 50%; background: radial-gradient(circle at 40% 38%, #fff 0 38%, #eceef2 60%, #c9ccd4 100%); box-shadow: 0 2px 8px rgba(60,64,80,.28), inset 0 -3px 5px rgba(120,125,140,.25); animation: petPuff 1.1s ease-out forwards; }
  #sideNav .pet-row.away .pet-me { visibility: hidden; }
  @keyframes petPuff { 0% { transform: scale(.5); opacity: 1; } 60% { opacity: .85; } 100% { transform: scale(2.2) translateY(-14px); opacity: 0; } }
  @keyframes petHa { from { transform: translateY(0) rotate(-4deg); } to { transform: translateY(-3px) rotate(4deg); } }
  @keyframes petLook { 0%, 100% { transform: translateX(0); } 25% { transform: translateX(-2.2px); } 60% { transform: translateX(2.2px); } }
  @keyframes petMag { 0%, 100% { transform: rotate(0) translate(0, 0); } 50% { transform: rotate(-14deg) translate(-3px, -2px); } }
  .pet-bub .sub { display: block; margin-top: 3px; color: var(--muted, #71717a); font-size: 11px; }
  .pet-row[hidden] { display: none; }
  #sideNav .pet-me { display: block; position: relative; width: var(--pet-size); height: var(--pet-size); padding: 0; border: 0; background: transparent; cursor: pointer; animation: petBob 3s ease-in-out infinite; }
  .pet-me svg { width: var(--pet-size); height: var(--pet-size); overflow: visible; filter: drop-shadow(0 3px 4px rgba(0,0,0,.18)); }
  .pet-me .eye { transform-origin: center; transform-box: fill-box; animation: petBlink 4.5s infinite; }
  .pet-mw { position: relative; flex: none; }
  .pet-n { position: absolute; top: -2px; right: -4px; min-width: 18px; height: 18px; padding: 0 5px; border-radius: 9px; background: var(--red, #dc2626); color: #fff; font-size: 11px; font-weight: 700; line-height: 18px; text-align: center; }
  .pet-n[hidden] { display: none; }
  #sideNav .pet-me.bounce { animation: petJump .6s ease-out; }
  #sideNav .pet-row.party .pet-me { animation: petJump .7s ease-out 3; }
  .pet-row .pet-z { position: absolute; right: -4px; top: -6px; font-size: 12px; font-weight: 700; color: var(--muted, #71717a); opacity: 0; }
  .pet-row.sleepy .pet-z { animation: petZ 2.4s ease-in infinite; }
  .pet-row .pet-drop { opacity: 0; }
  .pet-row.worried .pet-drop { opacity: 1; animation: petDrop 2s ease-in infinite; }
  .pet-row .pet-conf { position: absolute; inset: -10px; pointer-events: none; }
  .pet-row .pet-conf i { position: absolute; left: 50%; top: 40%; font-style: normal; font-size: 12px; opacity: 0; }
  .pet-row.party .pet-conf i { animation: petConf 1.2s ease-out 2; }
  .pet-card { position: relative; width: var(--pc-w, 272px); max-width: calc(100vw - 24px); margin: 0 0 8px; padding: 10px; border: 1px solid var(--border, #e4e4e7); border-radius: 12px; background: var(--card, #fff); color: var(--text, #18181b); box-shadow: 0 10px 28px rgba(0,0,0,.18); }
  .pet-card[hidden] { display: none; }
  .pet-card h4 { margin: 0 0 6px; font-size: 13px; }
  /* the card's top: title, then New chat / Saved chats / Save / Full screen (the resize grip sits right of them) */
  .pet-card .pc-hd { display: flex; align-items: center; gap: 6px; padding-right: 16px; }
  .pet-card .pc-hd h4 { margin: 0; flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .pet-card .pc-hb { display: inline-flex; gap: 2px; flex: none; }
  .pet-card .pc-hb button { position: relative; width: 24px; height: 24px; padding: 0; border: 1px solid transparent; border-radius: 6px; background: transparent; color: inherit; font: inherit; font-size: 13px; line-height: 1; cursor: pointer; }
  .pet-card .pc-hb button:hover { border-color: var(--border, #e4e4e7); background: rgba(245,158,11,.12); }
  .pet-card .pc-hb button i { position: absolute; top: -4px; right: -4px; min-width: 14px; height: 14px; padding: 0 3px; border-radius: 7px; background: #f59e0b; color: #fff; font: 700 9px/14px system-ui, sans-serif; font-style: normal; }
  .pet-card > .pc-hd { margin-bottom: 6px; }
  /* saved chats list */
  .pet-card.sv .qk, .pet-card.sv form, .pet-card.sv .nl, .pet-card.sv .pick { display: none; }
  .pet-card .sv-h { display: flex; align-items: center; gap: 8px; margin-bottom: 4px; }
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
  .pet-card.full > .pc-hd { margin: 0; padding: 14px 20px; border-bottom: 1px solid var(--border, #e4e4e7); }
  .pet-card.full .pc-hd h4 { font-size: 16px; }
  .pet-card.full .pc-hb { gap: 6px; }
  .pet-card.full .pc-hb button { width: 34px; height: 34px; font-size: 16px; border-color: var(--border, #e4e4e7); border-radius: 9px; }
  .pet-card.full .chat { flex: 1; max-height: none; min-height: 0; margin: 0; padding: 20px 24px; gap: 10px; }
  .pet-card.full .msg { max-width: min(78%, 640px); padding: 9px 13px; border-radius: 14px; font-size: 14px; line-height: 1.55; }
  .pet-card.full .qk { padding: 10px 24px 0; margin: 0; border-top: 1px solid var(--border, #e4e4e7); }
  .pet-card.full .qk button { font-size: 12.5px; padding: 5px 11px; }
  .pet-card.full form { padding: 10px 24px 6px; margin: 0; gap: 8px; }
  .pet-card.full input { padding: 11px 14px; font-size: 14px; border-radius: 12px; }
  .pet-card.full .go { padding: 0 20px; font-size: 14px; border-radius: 12px; }
  .pet-card.full .nl { padding: 4px 24px 0; margin: 0; flex-direction: row; flex-wrap: wrap; }
  .pet-card.full .nl button { font-size: 12px; }
  .pet-card.full .pick, .pet-card.full .pet-grip { display: none; }
  .pet-card.full .ft { padding: 8px 24px 12px; justify-content: flex-end; gap: 16px; }
  .pet-card.full.sv .chat { padding-top: 16px; }
  .pet-card.full .sv-row { max-width: 720px; }
  .pet-card.full .sv-open { padding: 10px 12px; font-size: 13.5px; }
  .pet-card form { display: flex; gap: 6px; margin-bottom: 8px; }
  .pet-card input { flex: 1; min-width: 0; padding: 5px 8px; border: 1px solid var(--border, #d4d4d8); border-radius: 8px; background: transparent; color: inherit; font: inherit; }
  .pet-card .go { padding: 4px 9px; border: 0; border-radius: 8px; background: var(--st-brand, #f59e0b); color: var(--st-on-brand, #fff); font: inherit; font-weight: 700; cursor: pointer; }
  .pet-card .chat { display: flex; flex-direction: column; gap: 5px; max-height: var(--pc-h, 230px); overflow-y: auto; margin: 0 0 8px; padding: 2px; }
  .pet-card .chat[hidden] { display: none; }
  .pet-card .msg { max-width: 88%; padding: 6px 8px; border-radius: 10px; font-size: 12px; line-height: 1.4; white-space: pre-wrap; overflow-wrap: anywhere; }
  .pet-card .msg.me { align-self: flex-end; background: var(--st-brand, #f59e0b); color: var(--st-on-brand, #fff); border-bottom-right-radius: 3px; }
  .pet-card .msg.rk { align-self: flex-start; background: rgba(127,127,127,.12); border-bottom-left-radius: 3px; }
  .pet-card .msg.wait { opacity: .7; font-style: italic; }
  .pet-card .msg .og { display: block; margin-top: 5px; padding: 3px 8px; border: 1px solid var(--border, #d4d4d8); border-radius: 7px; background: var(--card, #fff); color: inherit; font: inherit; font-weight: 600; cursor: pointer; text-align: left; }
  .pet-card .qk { display: flex; flex-wrap: wrap; gap: 4px; margin-bottom: 6px; }
  .pet-card .qk button { padding: 3px 8px; border: 1px solid var(--border, #e4e4e7); border-radius: 999px; background: transparent; color: inherit; font: inherit; font-size: 11.5px; cursor: pointer; }
  .pet-card .qk button:hover, .pet-card .msg .og:hover { background: rgba(245,158,11,.12); }
  .pet-card .nl { display: flex; flex-direction: column; gap: 4px; margin-bottom: 8px; }
  .pet-card .nl button { text-align: left; padding: 5px 7px; border: 1px solid var(--border, #e4e4e7); border-radius: 8px; background: transparent; color: inherit; font: inherit; cursor: pointer; }
  .pet-card .nl button:hover { background: rgba(245,158,11,.1); }
  .pet-card .ok { color: var(--muted, #71717a); }
  .pet-card .pick { display: flex; gap: 4px; margin-bottom: 8px; --pet-body: var(--st-brand, #fac724); --pet-edge: color-mix(in srgb, var(--pet-body) 70%, #000); --pet-belly: color-mix(in srgb, var(--pet-body) 22%, #fffdf2); }
  .pet-card .pick button { flex: 1; padding: 4px 0 2px; border: 1px solid var(--border, #e4e4e7); border-radius: 8px; background: transparent; cursor: pointer; }
  .pet-card .pick button[aria-pressed="true"] { border-color: var(--pet-body); background: color-mix(in srgb, var(--pet-body) 16%, transparent); }
  .pet-card .pick svg { width: 30px; height: 30px; overflow: visible; }
  .pet-card .pick .pb { fill: var(--pet-body); } .pet-card .pick .pe { fill: var(--pet-edge); } .pet-card .pick .ps { stroke: var(--pet-edge); } .pet-card .pick .pl { fill: var(--pet-belly); } .pet-card .pick .pet-drop { display: none; }
  .pet-card .ft { display: flex; justify-content: space-between; gap: 8px; }
  .pet-card .ft button { padding: 0; border: 0; background: transparent; color: var(--muted, #71717a); font: inherit; font-size: 11px; cursor: pointer; text-decoration: underline; }
  .pet-me .tail { transform-origin: 45px 47px; transform-box: view-box; animation: petWag 1.8s ease-in-out infinite; }
  .pet-row.sleepy .pet-me .tail { animation: none; }
  .pet-row.party .pet-me .tail { animation-duration: .5s; }
  @keyframes petWag { 0%, 100% { transform: rotate(-7deg); } 50% { transform: rotate(9deg); } }
  @keyframes petBob { 0%, 100% { transform: translateY(0); } 50% { transform: translateY(-3px); } }
  @keyframes petBlink { 0%, 92%, 100% { transform: scaleY(1); } 95% { transform: scaleY(.1); } }
  @keyframes petJump { 0% { transform: translateY(0); } 35% { transform: translateY(-16px) rotate(-6deg); } 70% { transform: translateY(0) rotate(4deg); } 100% { transform: none; } }
  @keyframes petPop { from { transform: scale(.85); opacity: 0; } to { transform: none; opacity: 1; } }
  @keyframes petZ { 0% { opacity: 0; transform: translate(0, 0); } 30% { opacity: 1; } 100% { opacity: 0; transform: translate(8px, -16px); } }
  @keyframes petDrop { 0% { transform: translateY(0); opacity: 1; } 100% { transform: translateY(6px); opacity: 0; } }
  @keyframes petConf { 0% { opacity: 1; transform: translate(-50%, 0); } 100% { opacity: 0; transform: translate(calc(-50% + var(--dx)), -34px); } }
  html.st-rail:not(.st-hovering) .pet-row { --pet-size: 40px; flex-direction: row; padding: 8px 0; justify-content: center; background: none; border-color: transparent; }
  html.st-rail:not(.st-hovering) .pet-bub { display: none; }
  html.st-rail:not(.st-hovering) #sideNav .pet-me, html.st-rail:not(.st-hovering) .pet-me svg { width: 40px; height: 40px; }
  @media (prefers-reduced-motion: reduce) { .pet-big, .pet-big * { animation: none !important; } }
  @media (max-width: 820px) { .pet-row, .pet { display: none !important; } } /* the sidebar turns into a top bar there */
  @media (prefers-reduced-motion: reduce) { .pet *, .pet-row * { animation: none !important; } }`;
  document.head.appendChild(css);

  // An original mascot in the RankMeTop colours (yellow #fac724, gold #b8890a, charcoal #1f2124): a round
  // critter with tall ears, a rising bar chart on its belly and a "rank up" arrow for a tail; face per mood.
  const INK = "#1f2124";
  const MOUTH = { laugh: "M22 38 Q29 50 36 38 Z", happy: "M24 40 Q29 44.5 34 40", party: "M23 38.5 Q29 47 35 38.5 Z", worried: "M25 42 Q29 38.5 33 42", sleepy: "M26 41 L32 41", alert: "M27 41 a2 2 0 1 0 4 0 a2 2 0 1 0 -4 0" };
  const eye = (x, mood) => mood === "laugh" ? '<path d="M' + (x - 3.5) + ' 32 Q' + x + ' 26.5 ' + (x + 3.5) + ' 32" stroke="' + INK + '" stroke-width="2.2" fill="none" stroke-linecap="round"/>' : '<g class="eye"><ellipse cx="' + x + '" cy="31" rx="3.3" ry="' + (mood === "alert" ? 4.6 : 4) + '" fill="' + INK + '"/><circle cx="' + (x + (mood === "worried" ? -1.1 : 1.1)) + '" cy="29.4" r="1.25" fill="#fff"/></g>';
  const WX = {
    sun: '<g class="wx"><rect x="15.5" y="27" width="11" height="7.5" rx="3" fill="' + INK + '"/><rect x="31.5" y="27" width="11" height="7.5" rx="3" fill="' + INK + '"/><path d="M26.5 30 L31.5 30" stroke="' + INK + '" stroke-width="1.6"/><path d="M18 28.6 L21 28.6" stroke="#fff" stroke-width="1" opacity=".7"/></g>',
    rain: '<g class="wx"><path d="M5 9 Q29 -15 53 9 Q47 5 41 9 Q35 5 29 9 Q23 5 17 9 Q11 5 5 9 Z" fill="#3e7bfa"/><path d="M29 -3 L29 -6" stroke="#2f5fd0" stroke-width="2" stroke-linecap="round"/><path d="M2 16 l-1.5 4 M56 15 l-1.5 4 M6 24 l-1.5 4" stroke="#6b9cff" stroke-width="1.4" stroke-linecap="round"/></g>',
    snow: '<g class="wx"><path d="M16 23 Q17 9 29 9 Q41 9 42 23 Z" fill="#dc3d43"/><rect x="15" y="20.5" width="28" height="4.5" rx="2.2" fill="#fff"/><circle cx="29" cy="8.5" r="3.2" fill="#fff"/></g>',
    hot: '<g class="wx"><path d="M47 20 C49 24 50 26 48 27.5 C46 29 44 27 45 25 Z" fill="#60a5fa"/><path d="M10 22 C11.5 25 12 27 10.6 28 C9.2 29 7.8 27.6 8.5 26 Z" fill="#60a5fa"/></g>',
  };
  // Avatars (settings.petAvatar): original animals on the same face, so moods, weather and palette colours work for all.
  // back = drawn behind the body (tail, ears, wings), front = over the face (whiskers, floppy ears, nose).
  const AV = {
    ranky: { name: "Ranky", back: '<g class="tail"><path d="M45 47 Q55 45 54.5 30" class="ps" stroke-width="4" fill="none" stroke-linecap="round"/><path d="M54.5 21 L60 30 L49 30 Z" class="pe ps" stroke-width="1.5" stroke-linejoin="round"/></g>' +
    '<path d="M14 27 C8 15 9 5 13 1.5 C19 6 21.5 16 21.5 23 Z" class="pb ps" stroke-width="1.2"/><path d="M14.8 21 C12.6 14 13 8.5 14.3 5.5 C17 9 18.4 14.5 18.6 19.5 Z" class="pe" opacity=".75"/>' +
    '<path d="M44 27 C50 15 49 5 45 1.5 C39 6 36.5 16 36.5 23 Z" class="pb ps" stroke-width="1.2"/><path d="M43.2 21 C45.4 14 45 8.5 43.7 5.5 C41 9 39.6 14.5 39.4 19.5 Z" class="pe" opacity=".75"/>', front: () => "" },
    cat: { name: "Cat",
      back: '<g class="tail"><path d="M45 48 C57 46 49 34 56 25" class="ps" stroke-width="4.5" fill="none" stroke-linecap="round"/></g>' +
        '<path d="M10 27 L13 5 L25 18 Z" class="pb ps" stroke-width="1.2" stroke-linejoin="round"/><path d="M13.6 20 L15 10.5 L20.5 17 Z" class="pe" opacity=".75"/>' +
        '<path d="M48 27 L45 5 L33 18 Z" class="pb ps" stroke-width="1.2" stroke-linejoin="round"/><path d="M44.4 20 L43 10.5 L37.5 17 Z" class="pe" opacity=".75"/>',
      front: () => '<path d="M14 37 L4 35 M14 39.5 L4 41 M44 37 L54 35 M44 39.5 L54 41" stroke="' + INK + '" stroke-width="1" opacity=".5" stroke-linecap="round"/>' },
    dog: { name: "Dog",
      back: '<g class="tail"><path d="M45 47 Q55 45 53 33" class="ps" stroke-width="5" fill="none" stroke-linecap="round"/></g>',
      front: (mood) => '<path d="M15 19 C6 19 3 32 7 41 C11.5 42.5 15 35 17.5 26 Z" class="pe ps" stroke-width="1"/><path d="M43 19 C52 19 55 32 51 41 C46.5 42.5 43 35 40.5 26 Z" class="pe ps" stroke-width="1"/>' +
        '<ellipse cx="29" cy="36.6" rx="2.4" ry="1.7" fill="' + INK + '"/>' + (mood === "happy" || mood === "party" ? '<path d="M27.4 42 Q29 47 30.6 42 Z" fill="#f472b6"/>' : "") },
    dragon: { name: "Dragon",
      back: '<path d="M11 31 L-3 15 L1 25 L-5 29 L4 33 L1 37 L9 37 Z" class="pe ps" stroke-width="1" stroke-linejoin="round"/><path d="M47 31 L61 15 L57 25 L63 29 L54 33 L57 37 L49 37 Z" class="pe ps" stroke-width="1" stroke-linejoin="round"/>' +
        '<g class="tail"><path d="M45 47 Q56 46 55.5 35" class="ps" stroke-width="4" fill="none" stroke-linecap="round"/><path d="M55.5 27 L60 36 L51 36 Z" class="pe ps" stroke-width="1.2" stroke-linejoin="round"/></g>' +
        '<path d="M19 19 L15 5 L24 15 Z" class="pe ps" stroke-width="1" stroke-linejoin="round"/><path d="M39 19 L43 5 L34 15 Z" class="pe ps" stroke-width="1" stroke-linejoin="round"/><path d="M25.5 16 L29 9.5 L32.5 16 Z" class="pe"/>',
      front: () => '<circle cx="27.6" cy="37" r=".8" fill="' + INK + '"/><circle cx="30.4" cy="37" r=".8" fill="' + INK + '"/>' },
    bunny: { name: "Bunny",
      back: '<g class="tail"><circle cx="50" cy="47" r="5" class="pl ps" stroke-width="1"/></g>' +
        '<path d="M17.5 22 C12 10 13 -6 19 -6 C25 -6 24.5 10 23.5 20 Z" class="pb ps" stroke-width="1.2"/><path d="M18.6 17 C16 8 16.6 -2.4 19.2 -2.6 C21.6 -2.4 21.6 8 21.2 16 Z" class="pe" opacity=".6"/>' +
        '<path d="M40.5 22 C46 10 45 -6 39 -6 C33 -6 33.5 10 34.5 20 Z" class="pb ps" stroke-width="1.2"/><path d="M39.4 17 C42 8 41.4 -2.4 38.8 -2.6 C36.4 -2.4 36.4 8 36.8 16 Z" class="pe" opacity=".6"/>',
      front: (mood) => mood === "happy" || mood === "party" ? '<rect x="27.4" y="40.6" width="3.2" height="2.8" rx=".5" fill="#fff" stroke="' + INK + '" stroke-width=".6"/>' : "" },
  };
  const avOf = (g) => (AV[g && g.settings && g.settings.petAvatar] ? g.settings.petAvatar : "ranky");
  const svg = (mood, wx, av) => '<svg viewBox="0 0 58 58" aria-hidden="true">' + (AV[av] || AV.ranky).back +
    '<ellipse cx="20.5" cy="54.2" rx="5.5" ry="2.6" class="pe"/><ellipse cx="37.5" cy="54.2" rx="5.5" ry="2.6" class="pe"/>' +
    '<path d="M29 15 C44 15 51 25 51 36 C51 47.5 42 54 29 54 C16 54 7 47.5 7 36 C7 25 14 15 29 15 Z" class="pb ps" stroke-width="1.2"/>' +
    '<ellipse cx="29" cy="47" rx="11" ry="6.3" class="pl"/>' +
    '<rect x="24" y="47.5" width="2.6" height="3" rx=".6" class="pe"/><rect x="27.7" y="45.5" width="2.6" height="5" rx=".6" class="pe"/><rect x="31.4" y="43.5" width="2.6" height="7" rx=".6" class="pe"/>' +
    (mood === "sleepy"
      ? '<path d="M18 31 Q21 33.5 24 31" stroke="' + INK + '" stroke-width="2" fill="none" stroke-linecap="round"/><path d="M34 31 Q37 33.5 40 31" stroke="' + INK + '" stroke-width="2" fill="none" stroke-linecap="round"/>'
      : mood === "search" ? '<g class="look">' + eye(21, mood) + eye(37, mood) + "</g>" : eye(21, mood) + eye(37, mood)) +
    (mood === "worried" ? '<path d="M17 24.5 L24.5 26" stroke="' + INK + '" stroke-width="1.6" stroke-linecap="round"/><path d="M41 24.5 L33.5 26" stroke="' + INK + '" stroke-width="1.6" stroke-linecap="round"/>' : "") +
    '<path d="M27.6 36 L30.4 36 L29 37.4 Z" fill="' + INK + '"/>' +
    '<path d="' + (MOUTH[mood] || MOUTH.happy) + '" stroke="' + INK + '" stroke-width="1.9" fill="' + (mood === "party" || mood === "laugh" ? "#7c2d12" : "none") + '" stroke-linecap="round" stroke-linejoin="round"/>' +
    (AV[av] || AV.ranky).front(mood) +
    '<path class="pet-drop" d="M47 20 C49 24 50 26 48 27.5 C46 29 44 27 45 25 Z" fill="#60a5fa"/>' +
    (WX[wx] || "") +
    (mood === "search" ? '<g class="mag"><path d="M45 47 L53 55" stroke="' + INK + '" stroke-width="3.2" stroke-linecap="round"/><circle cx="41" cy="43" r="6.5" fill="rgba(190,225,255,.55)" stroke="' + INK + '" stroke-width="2.4"/><path d="M38 40.5 Q39.5 39 41.5 39" stroke="#fff" stroke-width="1.3" fill="none" stroke-linecap="round"/></g>' : "") + "</svg>";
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
  window.PcmPetRules.avatars = Object.keys(AV).map((k) => [k, AV[k].name]);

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
    if (seen) { root.style.left = Math.max(8, r.left - 4) + "px"; root.style.bottom = (innerHeight - r.top + 4) + "px"; }
  }
  const conf = '<span class="pet-z">z</span><span class="pet-conf">' + ["🎉", "⭐", "✨", "🎊", "⭐"].map((c, i) => '<i style="--dx:' + (i * 14 - 28) + 'px;animation-delay:' + i * 0.08 + 's">' + c + "</i>").join("") + "</span>";

  const hm = (ms) => { const m = Math.round(ms / 60000); return (m >= 60 ? Math.floor(m / 60) + "h " : "") + (m % 60) + "m"; };
  let idleLine = "", idleMood = "";
  let G = {}, nudges = [], mood = "", partyUntil = 0, lastDone = null, shownKey = "", line = "", lineUntil = 0;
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
  function paint() {
    const now = Date.now(), off = !!(G.settings && G.settings.petOff);
    row.hidden = off;
    place();
    if (off) return;
    nudges = nudgesFrom(G, now);
    const live = nudges.filter((n) => !snoozed(n.key));
    const m = moodFrom(nudges, now, partyUntil);
    const wx = wxKind(), av = avOf(G), look = m + "|" + wx + "|" + av;
    if (look !== mood) { mood = look; me.innerHTML = svg(m, wx, av) + conf; for (const k of ["happy", "worried", "alert", "sleepy", "party"]) row.classList.toggle(k, k === m); }
    sizeUp();
    badge.hidden = !live.length; badge.textContent = String(live.length);
    // The bubble: a fresh line (a click, a party), else the top nudge that isn't snoozed.
    const top = live[0];
    if (lineUntil > now) { bub.hidden = false; bub.innerHTML = esc(line) + '<button type="button" class="x" aria-label="Close">×</button>'; bub.dataset.key = ""; }
    else if (top) { bub.hidden = false; bub.innerHTML = esc(top.ico + " " + top.text) + '<button type="button" class="x" aria-label="Quiet for 2 hours" title="Quiet for 2 hours">×</button>'; bub.dataset.key = top.key; shownKey = top.key; }
    else { // nothing needs you: a line from Ranky and today's numbers
      if (!idleLine || idleMood !== m) { idleLine = pick(LINES[m] || LINES.happy); idleMood = m; }
      const st = G.clickupState || {}, sp = Number(st.spentMs) || 0, es = Number(st.estimateMs) || 0;
      bub.hidden = false; bub.dataset.key = "";
      bub.innerHTML = esc(idleLine) + (sp || es ? '<span class="sub">Today: ' + esc(hm(sp)) + " tracked" + (es ? " of " + esc(hm(es)) + " planned" : "") + "</span>" : "");
    }
    if (!card.hidden) paintNudges();
  }
  function say(t, ms) { line = t; lineUntil = Date.now() + (ms || 5000); paint(); setTimeout(paint, (ms || 5000) + 50); }
  // A big Ranky beside the search box while it looks (any search), gone when the search closes.
  function bigPet(q) {
    const box = document.querySelector(".pcs-back .pcs-box"), back = box && box.closest(".pcs-back"); // other pop-ups reuse .pcs-back
    if (!back || !box || back.querySelector(".pet-big")) return;
    const el = document.createElement("div");
    el.className = "pet-big";
    el.innerHTML = '<div class="pet-big-bub">' + esc(q ? "Let me look that up…" : "What shall we find?") + '</div><div class="pet-big-me">' + svg("search", wxKind(), avOf(G)) + "</div>";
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
  function setAvatar(k) {
    G.settings = { ...(G.settings || {}), petAvatar: k }; mood = ""; paint();
    try { chrome.runtime.sendMessage({ type: "SET_SETTINGS", patch: { petAvatar: k } }, () => void chrome.runtime.lastError); } catch (e) {}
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
  function newChat() { chat.length = 0; savedId = ""; if (busy) busy.abort(); keepChat(); view = "chat"; paintCard(); }
  let busy = null; // AbortController of the answer being written
  const QUICK = [["day", "How's my day?"], ["next", "What should I do next?"], ["meet", "Next meeting?"], ["missed", "What did I miss on Slack?"], ["docs", "Docs shared on Slack"], ["follow", "What's new on what I follow?"]];
  function paintChat() {
    const box = card.querySelector(".chat");
    if (!box) return;
    box.hidden = !chat.length && !busy;
    box.innerHTML = chat.map((m, i) => '<div class="msg ' + m.who + '">' + esc(m.text) +
      (m.guides || []).map((g, j) => '<button type="button" class="og" data-g="' + i + "." + j + '">Open: ' + esc(g.title) + " ›</button>").join("") +
      (m.links || []).map((l) => '<a class="og"' + (l.view ? "" : " data-noview") + ' href="' + esc(l.href) + '" target="_blank" rel="noopener">' + esc(l.t) + " ↗</a>").join("") + "</div>").join("") +
      (busy ? '<div class="msg rk wait">Thinking…</div>' : "");
    box.querySelectorAll("[data-g]").forEach((b) => { b.onclick = () => { const [i, j] = b.dataset.g.split(".").map(Number), g = chat[i].guides[j]; card.hidden = true; if (window.PcmSearch && window.PcmSearch.goGuide) window.PcmSearch.goGuide(g.id); }; });
    box.scrollTop = box.scrollHeight;
    keepChat();
    const st = card.querySelector("[data-save]");
    if (st) { const on = !!savedId && saved.some((x) => x.id === savedId); st.textContent = on ? "★" : "☆"; st.title = on ? "Saved - press again to save what's new in it" : "Save this chat (it stays in Saved chats)"; }
  }
  // Saved chats: the list (open one to read it or carry on; × deletes it).
  function paintSaved() {
    const box = card.querySelector(".chat");
    if (!box) return;
    box.hidden = false;
    box.innerHTML = '<div class="sv-h"><button type="button" class="sv-back" title="Back (Esc)">‹ Back</button><b>Saved chats</b></div>' +
      (saved.length ? saved.map((x, i) => '<div class="sv-row"><button type="button" class="sv-open" data-i="' + i + '"><span>' + esc(x.title) + "</span><small>" + esc(new Date(x.at).toLocaleString([], { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })) + " · " + x.msgs.length + " messages</small></button>" +
        '<button type="button" class="sv-del" data-i="' + i + '" title="Delete this saved chat" aria-label="Delete">×</button></div>').join("")
        : '<div class="sv-none">Nothing saved yet. Press ☆ at the top of a chat to keep it here.</div>');
    box.querySelector(".sv-back").onclick = () => { view = "chat"; paintCard(); };
    box.querySelectorAll(".sv-open").forEach((b) => { b.onclick = () => { const x = saved[Number(b.dataset.i)]; if (!x) return; chat.length = 0; chat.push(...x.msgs); savedId = x.id; view = "chat"; paintCard(); }; });
    box.querySelectorAll(".sv-del").forEach((b) => { b.onclick = async () => {
      const x = saved[Number(b.dataset.i)]; if (!x) return;
      if (!confirm("Delete the saved chat \u201c" + x.title + "\u201d? This can't be undone.")) return;
      saved = saved.filter((y) => y.id !== x.id); if (savedId === x.id) savedId = "";
      await chrome.storage.local.set({ rankySaved: saved }).catch(() => {}); paintSaved();
    }; });
  }
  // Full screen: the chat fills the window (⤢ / Esc goes back to the small card).
  const setFull = (on) => { card.classList.toggle("full", on); place(); const b = card.querySelector("[data-full]"); if (b) { b.textContent = on ? "⤡" : "⤢"; b.title = on ? "Back to the small chat (Esc)" : "Full screen"; } };
  function paintNudges() {
    const nl = card.querySelector(".nl");
    if (!nl) return;
    nl.innerHTML = nudges.length ? nudges.map((n, i) => '<button type="button" data-n="' + i + '">' + esc(n.ico + " " + n.text) + "</button>").join("") : '<span class="ok">Nothing needs you right now. 🌟</span>';
    nl.querySelectorAll("[data-n]").forEach((b) => { b.onclick = () => { card.hidden = true; goto(nudges[Number(b.dataset.n)].act); }; });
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
    if (!c) return false;
    const say = (text, links) => { chat.push({ who: "rk", text, links: links || [] }); paintChat(); return true; };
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
  async function ask(q, kind) {
    const now = Date.now(), f = dayFacts(G, now);
    chat.push({ who: "me", text: q });
    if (!kind && await runCommand(q, now).catch(() => false)) return;
    const k = kind || intentOf(q);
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
    if (engine !== "builtin") { chat.push(fallback()); paintChat(); return; } // your day stays on this computer: no online AI here
    if (busy) busy.abort();
    const ac = busy = new AbortController();
    paintChat();
    const stopT = setTimeout(() => ac.abort(), 30000);
    const facts = [
      "Time tracked today: " + hmOf(f.spent) + (f.target ? ", daily target " + hmOf(f.target) : "") + (f.est ? ", planned " + hmOf(f.est) : ""),
      "Tasks due today: " + f.total + " (" + f.done + " done)" + (f.left.length ? ". Not done: " + f.left.slice(0, 5).map((t) => nm(t) + (t.estimateMs ? " [" + hmOf(t.estimateMs) + "]" : "")).join("; ") : ""),
      "Overdue: " + f.overdue.length + (f.overdue.length ? " (oldest: " + nm(f.overdue[0]) + ")" : ""),
      "Timer: " + (f.running ? "running on " + nm(f.running) : "not running"),
      "Next meeting: " + (f.meet ? String(f.meet.title) + ", " + when(f.meet.start, now) : "none known"),
      "Slack messages waiting for a reply: " + f.slack,
    ].concat(kf ? ["KPI targets for " + who + ": " + (kf.main.length ? "main target: " + kf.main.join(" ") + "; " : "") + kf.lines.slice(0, 12).join("; ")] : []).join("\n");
    const past = chat.slice(-7, -1).map((m) => (m.who === "me" ? "User: " : "Ranky: ") + m.text).join("\n");
    const ids = ranked.map((g) => g.id);
    const system = "You are Ranky, the small friendly helper inside a Chrome extension that manages ClickUp tasks and time for an SEO team member. " +
      "Answer in 1 to 3 short, plain sentences. Use ONLY the facts and how-to entries given; never invent features, buttons, tasks, numbers or names. " +
      "If the question is how to do something in the extension, answer from the closest how-to entry and put its id in guide. " +
      "If nothing given answers it, say you don't know and set guide to \"none\". Reply ONLY with JSON {\"reply\": \"...\", \"guide\": \"id or none\"}.";
    const prompt = "Facts about my day:\n" + facts + "\n\nHow-to entries (id: title - answer):\n" +
      (ranked.length ? ranked.map((g) => g.id + ": " + g.title + " - " + String(g.a || "").slice(0, 260)).join("\n") : "(none)") +
      (past ? "\n\nEarlier in this chat:\n" + past : "") + "\n\nQuestion: " + q.slice(0, 400);
    let out;
    try {
      const text = await window.PcmAI.generate(system, prompt, { signal: ac.signal, engine: "builtin",
        schema: { type: "object", properties: { reply: { type: "string" }, guide: { type: "string", enum: ids.concat("none") } }, required: ["reply", "guide"] } });
      let j = {};
      try { j = JSON.parse((String(text).match(/\{[\s\S]*\}/) || ["{}"])[0]); } catch (e) {}
      const reply = String(j.reply || "").trim().slice(0, 600);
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
  function paintCard() {
    card.innerHTML = '<button type="button" class="pet-grip" title="Drag to make the chat bigger (double-click: normal size)" aria-label="Resize the chat"></button>' + '<div class="pc-hd"><h4>Hi! I\'m Ranky 👋</h4><span class="pc-hb">' +
      '<button type="button" data-new title="New chat" aria-label="New chat">＋</button>' +
      '<button type="button" data-saved title="Saved chats" aria-label="Saved chats">🗂' + (saved.length ? "<i>" + saved.length + "</i>" : "") + "</button>" +
      '<button type="button" data-save title="Save this chat" aria-label="Save this chat">☆</button>' +
      '<button type="button" data-full title="Full screen" aria-label="Full screen">⤢</button></span></div>' +
      '<div class="chat" aria-live="polite" hidden></div>' +
      '<div class="qk">' + QUICK.map(([k, t]) => '<button type="button" data-q="' + k + '">' + esc(t) + "</button>").join("") + "</div>" +
      '<form><input type="text" placeholder="Ask me anything…" aria-label="Ask Ranky about your day or how to do something" /><button type="submit" class="go">Ask</button></form>' +
      '<div class="nl"></div>' +
      '<div class="pick" role="group" aria-label="Pick a look">' + Object.keys(AV).map((k) => '<button type="button" data-av="' + k + '" title="' + AV[k].name + '" aria-pressed="' + (k === avOf(G)) + '">' + svg("happy", "", k) + "</button>").join("") + "</div>" +
      '<div class="ft"><button type="button" data-srch title="Search tasks, settings and how-tos (Ctrl K)">Search</button><button type="button" data-hide>Hide the pet</button><button type="button" data-close>Close</button></div>';
    const inp = card.querySelector("input");
    card.querySelector("form").onsubmit = (e) => {
      e.preventDefault();
      const q = inp.value.trim();
      if (!q) return;
      inp.value = "";
      ask(q);
    };
    card.querySelectorAll("[data-q]").forEach((b) => { b.onclick = () => ask(b.textContent, b.dataset.q); });
    card.querySelector("[data-srch]").onclick = () => openSearch(inp.value.trim());
    card.querySelector("[data-close]").onclick = () => { card.hidden = true; setFull(false); };
    card.querySelector("[data-new]").onclick = () => newChat();
    card.querySelector("[data-save]").onclick = () => saveChat().then(paintChat);
    card.querySelector("[data-saved]").onclick = () => { view = view === "saved" ? "chat" : "saved"; paintCard(); };
    card.querySelector("[data-full]").onclick = () => setFull(!card.classList.contains("full"));
    setFull(card.classList.contains("full"));
    card.classList.toggle("sv", view === "saved");
    card.querySelectorAll("[data-av]").forEach((b) => { b.onclick = () => { setAvatar(b.dataset.av); card.querySelectorAll("[data-av]").forEach((x) => x.setAttribute("aria-pressed", String(x.dataset.av === avOf(G)))); }; });
    card.querySelector("[data-hide]").onclick = async () => {
      const r = await new Promise((ok) => { try { chrome.runtime.sendMessage({ type: "SET_SETTINGS", patch: { petOff: true } }, (x) => { void chrome.runtime.lastError; ok(x); }); } catch (e) { ok(null); } });
      void r; row.hidden = true; place(); // back from General › Show the RankMeTop pet
    };
    paintNudges();
    if (view === "saved") paintSaved(); else paintChat();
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
  // ---- pick Ranky up: drag it anywhere, it laughs and leaves a smoke trail, then flies back home ----
  let dragged = false;
  me.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    const x0 = e.clientX, y0 = e.clientY, home = me.getBoundingClientRect();
    let fly = null, lastPuff = 0, lx = x0;
    const move = (ev) => {
      if (!fly) {
        if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < 6) return; // a click, not a drag
        fly = document.createElement("div");
        fly.className = "pet-fly";
        fly.style.width = home.width + "px"; fly.style.height = home.height + "px";
        const cs = getComputedStyle(me);
        for (const v of ["--pet-body", "--pet-edge", "--pet-belly"]) fly.style.setProperty(v, cs.getPropertyValue(v));
        fly.innerHTML = svg("laugh", "", avOf(G)) + '<span class="ha">' + pick(["Hahaha! 😆", "Wheee! 🤣", "Hehe, put me down! 😂", "Weee! 😆"]) + "</span>";
        document.body.appendChild(fly);
        row.classList.add("away"); card.hidden = true; place();
      }
      fly.style.left = ev.clientX + "px"; fly.style.top = ev.clientY + "px";
      fly.style.setProperty("--tilt", Math.max(-25, Math.min(25, (ev.clientX - lx) * 2)) + "deg"); lx = ev.clientX;
      const now = performance.now();
      if (now - lastPuff > 45) { // a puff of white smoke where Ranky just was
        lastPuff = now;
        const p = document.createElement("i");
        p.className = "pet-puff";
        p.style.left = (ev.clientX + (Math.random() * 16 - 8)) + "px"; p.style.top = (ev.clientY + home.height * 0.35 + (Math.random() * 8 - 4)) + "px";
        document.body.appendChild(p);
        setTimeout(() => p.remove(), 1150);
      }
    };
    const up = () => {
      removeEventListener("pointermove", move); removeEventListener("pointerup", up); removeEventListener("pointercancel", up);
      if (!fly) return;
      dragged = true; setTimeout(() => { dragged = false; }, 0); // the click after a drag is ignored
      const back = me.getBoundingClientRect(), f = fly;
      f.classList.add("home"); f.style.setProperty("--tilt", "0deg");
      f.style.left = (back.left + back.width / 2) + "px"; f.style.top = (back.top + back.height / 2) + "px";
      setTimeout(() => { f.remove(); row.classList.remove("away"); me.classList.remove("bounce"); void me.offsetWidth; me.classList.add("bounce"); say(pick(["That was fun! 😄", "Again? 😆", "Home sweet home!"]), 3000); }, 520);
    };
    addEventListener("pointermove", move); addEventListener("pointerup", up); addEventListener("pointercancel", up);
  });
  me.onclick = () => {
    if (dragged) return; // the end of a drag isn't a click
    me.classList.remove("bounce"); void me.offsetWidth; me.classList.add("bounce");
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
    if (view === "saved") { view = "chat"; paintCard(); }
    else if (card.classList.contains("full")) setFull(false);
    else card.hidden = true;
  });

  const KEYS = ["automationTab", "rankyFollow", "teamDocs", "settings", "gcalAuth", "gcalEvents", "slackMentions", "insOpenCache", "clickupState", "petSnooze", "meetMine", "rankyFeed", "rankySeen"];
  async function load() {
    G = await chrome.storage.local.get(KEYS).catch(() => ({}));
    const dc = doneCount(G.clickupState);
    if (lastDone != null && dc > lastDone) { partyUntil = Date.now() + 4000; say(pick(LINES.party), 4000); setTimeout(paint, 4100); }
    lastDone = dc;
    paint();
  }
  chrome.storage.onChanged.addListener((ch, area) => { if (area === "local" && KEYS.some((k) => ch[k])) load(); });
  setInterval(paint, 30000); // minutes to a meeting, work hours
  document.body.appendChild(root);
  nav.appendChild(row);
  // Any search (Ctrl K, the search bar, Ranky's Ask): the big Ranky joins it, unless the pet is hidden.
  new MutationObserver(() => { if (!(G.settings && G.settings.petOff) && document.querySelector(".pcs-back .pcs-box") && !document.querySelector(".pet-big")) bigPet(""); }).observe(document.body, { childList: true });
  nav.addEventListener("scroll", place, { passive: true });
  window.addEventListener("resize", () => { sizeUp(); place(); });
  new MutationObserver(() => { mood = ""; paint(); }).observe(document.documentElement, { attributes: true, attributeFilter: ["class", "data-theme", "data-pal-light", "data-pal-dark"] }); // theme, palette, rail, weather on/off
  load();
})();
