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
    const od = (((g.insOpenCache && g.insOpenCache.tasks) || []).filter((t) => t && !t.done && Number(t.dueDateMs) > 0 && Number(t.dueDateMs) < t0.getTime()));
    if (od.length) out.push({ key: "overdue|" + od.length, ico: "🔥", text: od.length + " task" + (od.length === 1 ? " is" : "s are") + " overdue", act: { tab: "insights" }, kind: "worry" });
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
  window.PcmPetRules = { nudgesFrom, moodFrom, doneCount };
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
  .pet-card { width: 236px; margin: 0 0 8px; padding: 10px; border: 1px solid var(--border, #e4e4e7); border-radius: 12px; background: var(--card, #fff); color: var(--text, #18181b); box-shadow: 0 10px 28px rgba(0,0,0,.18); }
  .pet-card[hidden] { display: none; }
  .pet-card h4 { margin: 0 0 6px; font-size: 13px; }
  .pet-card form { display: flex; gap: 6px; margin-bottom: 8px; }
  .pet-card input { flex: 1; min-width: 0; padding: 5px 8px; border: 1px solid var(--border, #d4d4d8); border-radius: 8px; background: transparent; color: inherit; font: inherit; }
  .pet-card .go { padding: 4px 9px; border: 0; border-radius: 8px; background: var(--st-brand, #f59e0b); color: var(--st-on-brand, #fff); font: inherit; font-weight: 700; cursor: pointer; }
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
  const MOUTH = { happy: "M24 40 Q29 44.5 34 40", party: "M23 38.5 Q29 47 35 38.5 Z", worried: "M25 42 Q29 38.5 33 42", sleepy: "M26 41 L32 41", alert: "M27 41 a2 2 0 1 0 4 0 a2 2 0 1 0 -4 0" };
  const eye = (x, mood) => '<g class="eye"><ellipse cx="' + x + '" cy="31" rx="3.3" ry="' + (mood === "alert" ? 4.6 : 4) + '" fill="' + INK + '"/><circle cx="' + (x + (mood === "worried" ? -1.1 : 1.1)) + '" cy="29.4" r="1.25" fill="#fff"/></g>';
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
    '<path d="' + (MOUTH[mood] || MOUTH.happy) + '" stroke="' + INK + '" stroke-width="1.9" fill="' + (mood === "party" ? "#7c2d12" : "none") + '" stroke-linecap="round" stroke-linejoin="round"/>' +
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
    if (!!size !== was) place();
  }
  function place() {
    const r = me.getBoundingClientRect(), row1 = getComputedStyle(nav).flexDirection === "row"; // narrow window: the sidebar is a top bar
    const seen = !row.hidden && !row1 && !card.hidden && r.height > 0 && r.top >= 0 && r.bottom <= innerHeight; // the root only holds the open card
    root.hidden = !seen;
    if (seen) { root.style.left = Math.max(8, r.left - 4) + "px"; root.style.bottom = (innerHeight - r.top + 4) + "px"; }
  }
  const conf = '<span class="pet-z">z</span><span class="pet-conf">' + ["🎉", "⭐", "✨", "🎊", "⭐"].map((c, i) => '<i style="--dx:' + (i * 14 - 28) + 'px;animation-delay:' + i * 0.08 + 's">' + c + "</i>").join("") + "</span>";

  const hm = (ms) => { const m = Math.round(ms / 60000); return (m >= 60 ? Math.floor(m / 60) + "h " : "") + (m % 60) + "m"; };
  let idleLine = "", idleMood = "";
  let G = {}, nudges = [], mood = "", partyUntil = 0, lastDone = null, shownKey = "", line = "", lineUntil = 0;
  const goto = (a) => {
    if (!a) return;
    if (a.url) { window.open(a.url, "_blank", "noopener"); return; }
    const b = document.querySelector('#sideNav [data-tab="' + a.tab + '"]'); if (b) b.click();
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
    if (!card.hidden) paintCard();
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
  function paintCard() {
    card.innerHTML = "<h4>Hi! I'm Ranky 👋</h4>" +
      '<form><input type="text" placeholder="Ask me how to…" aria-label="Ask how to do something" /><button type="submit" class="go">Ask</button></form>' +
      '<div class="nl">' + (nudges.length ? nudges.map((n, i) => '<button type="button" data-n="' + i + '">' + esc(n.ico + " " + n.text) + "</button>").join("") : '<span class="ok">Nothing needs you right now. 🌟</span>') + "</div>" +
      '<div class="pick" role="group" aria-label="Pick a look">' + Object.keys(AV).map((k) => '<button type="button" data-av="' + k + '" title="' + AV[k].name + '" aria-pressed="' + (k === avOf(G)) + '">' + svg("happy", "", k) + "</button>").join("") + "</div>" +
      '<div class="ft"><button type="button" data-hide>Hide the pet</button><button type="button" data-close>Close</button></div>';
    const inp = card.querySelector("input");
    card.querySelector("form").onsubmit = (e) => {
      e.preventDefault();
      const q = inp.value.trim();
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
    };
    card.querySelectorAll("[data-n]").forEach((b) => { b.onclick = () => { card.hidden = true; goto(nudges[Number(b.dataset.n)].act); }; });
    card.querySelector("[data-close]").onclick = () => { card.hidden = true; };
    card.querySelectorAll("[data-av]").forEach((b) => { b.onclick = () => setAvatar(b.dataset.av); });
    card.querySelector("[data-hide]").onclick = async () => {
      const r = await new Promise((ok) => { try { chrome.runtime.sendMessage({ type: "SET_SETTINGS", patch: { petOff: true } }, (x) => { void chrome.runtime.lastError; ok(x); }); } catch (e) { ok(null); } });
      void r; row.hidden = true; place(); // back from General › Show the RankMeTop pet
    };
    setTimeout(() => inp.focus(), 0);
  }
  me.onclick = () => {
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
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !card.hidden) card.hidden = true; });

  const KEYS = ["settings", "gcalAuth", "gcalEvents", "slackMentions", "insOpenCache", "clickupState", "petSnooze"];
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
