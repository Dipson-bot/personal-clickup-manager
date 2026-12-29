// Team meetings posted in Slack: read the schedule out of the message, list the dates, and pick
// the ones for my team. Shared by background.js (reminders 5 min before) and calendar.js (the
// calendar). Pure: no storage, no chrome.* - tested in dev-tools/t_meetings.js.
//
// The message looks like (headings may be *bold*, bullets "•", times local):
//   Strategy (monthly, 1 hour, with ...)
//   • Team C: 2nd Monday, 10:00–11:00. Next: 14 Dec, 11 Jan
//   Weekly delivery (every Thursday from 17 Dec, 30 min)
//   • Team A 11:00, Team B 11:30, Team C 14:00, Global 14:30
//   KPI check (every 2 weeks on Wednesday from 23 Dec, 45 min, with ...)
//   Team feedback (every 2 weeks on Monday from 21 Dec, 30 min)
//   • Team A lead 11:00, Team B lead 11:30, Team C lead 14:00, Global team 14:30
(() => {
  "use strict";
  const DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
  const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
  const DAY = 86400000;
  const dow = (s) => DAYS.findIndex((d) => d.startsWith(String(s || "").toLowerCase().slice(0, 3)));
  const clean = (t) => String(t || "").replace(/<[^>|]*\|([^>]*)>/g, "$1").replace(/<[^>]*>/g, "").replace(/[*_]/g, "").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
  const hhmm = (s) => { const m = /^(\d{1,2})[:.](\d{2})$/.exec(String(s).trim()); return m && +m[1] < 24 && +m[2] < 60 ? String(+m[1]).padStart(2, "0") + ":" + m[2] : ""; };
  // "17 Dec" -> the next 17 Dec on/after a month before `ref` (a schedule talks about now and later).
  function dayMonth(s, ref) {
    const m = /(\d{1,2})\s+([A-Za-z]{3})/.exec(s || ""); if (!m) return null;
    const mo = MONTHS.indexOf(m[2].toLowerCase()); if (mo < 0) return null;
    const r = new Date(ref); let d = new Date(r.getFullYear(), mo, +m[1]);
    if (d.getTime() < ref - 31 * DAY) d = new Date(r.getFullYear() + 1, mo, +m[1]);
    return d.getTime();
  }
  const NTH = { "1st": 1, first: 1, "2nd": 2, second: 2, "3rd": 3, third: 3, "4th": 4, fourth: 4, last: -1 };

  // Text -> { meetings: [{ key, title, team, lead, rule: {kind, dow, nth?, anchor?, every?}, start, min }] } or null.
  function parse(text, postedAt) {
    const ref = Number(postedAt) || Date.now();
    const lines = clean(text).split(/\r?\n/).map((l) => l.trim());
    const out = [];
    let cur = null;
    for (const line of lines) {
      const h = /^([A-Z][A-Za-z &/-]{2,40}?)\s*\(([^)]*(?:monthly|every|weekly)[^)]*)\)/i.exec(line);
      if (h) {
        const p = h[2].toLowerCase();
        const min = /(\d+)\s*min/.test(p) ? +/(\d+)\s*min/.exec(p)[1] : /(\d+(?:\.\d+)?)\s*hour/.test(p) ? Math.round(+/(\d+(?:\.\d+)?)\s*hour/.exec(p)[1] * 60) : /an? hour/.test(p) ? 60 : 30;
        const every2 = /every\s+(2|two|other)\s+weeks?|fortnight|biweekly/.test(p);
        const day = /(?:on|every)\s+(sunday|monday|tuesday|wednesday|thursday|friday|saturday)/.exec(p);
        const from = /from\s+(\d{1,2}\s+[a-z]{3})/.exec(p);
        cur = { title: h[1].trim(), min, kind: /monthly/.test(p) ? "monthly" : every2 ? "biweekly" : "weekly", dow: day ? dow(day[1]) : -1, anchor: from ? dayMonth(from[1], ref) : null };
        continue;
      }
      if (!cur) continue;
      if (!/^[•\-–·*]/.test(line)) { if (line && !/^next\b/i.test(line)) cur = null; continue; } // a plain line ends the section
      const body = line.replace(/^[•\-–·*]\s*/, "");
      if (/^next\b/i.test(body)) continue;
      // "Team C: 2nd Monday, 10:00–11:00" (monthly, own day per team)
      const mo = /^(Team\s+[A-Z]|Global)(\s+(?:lead|leads|team))?\s*:\s*(1st|2nd|3rd|4th|first|second|third|fourth|last)\s+([A-Za-z]+)\s*,?\s*(\d{1,2}[:.]\d{2})\s*(?:[–-]\s*(\d{1,2}[:.]\d{2}))?/i.exec(body);
      if (mo) {
        const st = hhmm(mo[5]), en = mo[6] ? hhmm(mo[6]) : "";
        const len = en ? (+en.slice(0, 2) * 60 + +en.slice(3)) - (+st.slice(0, 2) * 60 + +st.slice(3)) : cur.min;
        const d = dow(mo[4]);
        if (st && d >= 0) out.push({ title: cur.title, team: teamKey(mo[1]), lead: /lead/i.test(mo[2] || ""), rule: { kind: "monthly", dow: d, nth: NTH[mo[3].toLowerCase()] }, start: st, min: len > 0 ? len : cur.min });
        continue;
      }
      // "Team A 11:00, Team B lead 11:30, Global team 14:30"
      const re = /(Team\s+[A-Z]|Global)(\s+(?:lead|leads|team))?\s*:?\s*(\d{1,2}[:.]\d{2})/gi;
      let m;
      while ((m = re.exec(body))) {
        const st = hhmm(m[3]);
        if (!st || cur.dow < 0) continue;
        out.push({ title: cur.title, team: teamKey(m[1]), lead: /lead/i.test(m[2] || ""), rule: { kind: cur.kind, dow: cur.dow, anchor: cur.anchor }, start: st, min: cur.min });
      }
    }
    if (out.length < 3) return null; // not a meeting schedule
    out.forEach((x) => { x.key = [x.title, x.team, x.lead ? "lead" : "", x.rule.kind, x.rule.dow, x.rule.nth || "", x.start].join("|"); });
    return { meetings: out };
  }
  function teamKey(s) { const m = /team\s+([a-z])/i.exec(s); return m ? m[1].toUpperCase() : /global/i.test(s) ? "Global" : ""; }
  // A team's name ("Team A", "team-b", "Global team") -> "A" / "B" / "Global".
  function teamOf(name) { return teamKey(String(name || "").replace(/[-_]/g, " ")); }

  // The meeting's start times (ms) in [from, to), local time.
  function dates(m, from, to) {
    const out = [], [hh, mm] = m.start.split(":").map(Number), r = m.rule;
    const at = (d) => { const x = new Date(d); x.setHours(hh, mm, 0, 0); return x.getTime(); };
    if (r.kind === "monthly") {
      const a = new Date(from); a.setDate(1); a.setHours(0, 0, 0, 0);
      for (let i = 0; i < 26 && a.getTime() < to; i++, a.setMonth(a.getMonth() + 1)) {
        let d;
        if (r.nth > 0) { d = new Date(a); d.setDate(1 + ((r.dow - d.getDay() + 7) % 7) + (r.nth - 1) * 7); if (d.getMonth() !== a.getMonth()) continue; }
        else { d = new Date(a.getFullYear(), a.getMonth() + 1, 0); d.setDate(d.getDate() - ((d.getDay() - r.dow + 7) % 7)); }
        const t = at(d); if (t >= from && t < to) out.push(t);
      }
      return out;
    }
    const step = r.kind === "biweekly" ? 14 : 7;
    let d = new Date(r.anchor || from); d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() + ((r.dow - d.getDay() + 7) % 7)); // first one on its weekday
    const start = d.getTime();
    if (start < from) { const k = Math.floor((from - start) / (step * DAY)); d = new Date(start); d.setDate(d.getDate() + k * step); }
    for (let i = 0; i < 400; i++) {
      const t = at(d); if (t >= to) break;
      if (t >= from && t >= at(new Date(start))) out.push(t);
      d.setDate(d.getDate() + step);
    }
    return out;
  }

  // My meetings: my teams (letters / "Global"), and the lead-only ones only if I lead.
  function mine(sched, teams, lead) {
    const ms = (sched && sched.meetings) || [];
    if (!teams || !teams.length) return [];
    return ms.filter((m) => teams.includes(m.team) && (!m.lead || lead));
  }
  // [{ id, title, start, end, team }] between from and to.
  function occurrences(list, from, to) {
    const out = [];
    for (const m of list) for (const t of dates(m, from, to)) out.push({ id: "tm-" + m.key + "|" + t, title: m.title + " (" + (m.team === "Global" ? "Global" : "Team " + m.team) + (m.lead ? " leads" : "") + ")", start: t, end: t + m.min * 60000, team: m.team, lead: !!m.lead });
    return out.sort((a, b) => a.start - b.start);
  }
  // ---- One meeting announced in Slack ("RankMeTop - Biweekly (Strategy Meeting) / Time : 3.15 PM / Team A") ----
  // Only words that name a meeting: "can you sync the sheet by 4 pm" or "call them before 3 PM" are not meetings.
  const MEET_RE = /\b(meetings?|stand-?ups?|catch[- ]?ups?|huddles?)\b/i;
  const ymdOf = (d) => d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  const GENERIC = new Set(["meeting", "meet", "call", "sync", "session", "team", "the", "a", "an", "of", "and", "with", "for", "rankmetop", "time", "today", "tomorrow", "moved", "move", "cancelled", "canceled", "cancel", "postponed", "rescheduled", "now", "new", "updated", "update", "will", "be", "has", "been", "from"]);
  const words = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9 ]+/g, " ").split(/\s+/).filter((w) => w.length > 2 && !GENERIC.has(w));
  // Text -> { title, day: "YYYY-MM-DD", start: "HH:MM", min, teams: ["A"], cancelled } or null.
  function parseOneOff(text, postedAt) {
    const ref = Number(postedAt) || Date.now();
    const t = clean(text).replace(/@(channel|here|everyone)\b/gi, " ");
    if (!MEET_RE.test(t)) return null;
    let hh, mm, m = /\b(\d{1,2})(?:[:.](\d{2}))?\s*([ap])\.?\s?m\.?(?![a-z])/i.exec(t);
    if (m) { hh = (+m[1] % 12) + (/p/i.test(m[3]) ? 12 : 0); mm = +(m[2] || 0); if (+m[1] > 12) return null; }
    else { m = /\b(?:time|at)\s*[:\-]?\s*(\d{1,2})[:.](\d{2})\b/i.exec(t); if (!m) return null; hh = +m[1]; mm = +m[2]; }
    if (hh > 23 || mm > 59) return null;
    const day = new Date(ref); day.setHours(0, 0, 0, 0);
    const dm = /\b(\d{1,2})(?:st|nd|rd|th)?\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b/i.exec(t) || /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b/i.exec(t);
    const wd = /\b(?:on|this|next)?\s*(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/i.exec(t);
    if (/\btomorrow\b/i.test(t)) day.setDate(day.getDate() + 1);
    else if (dm) { const a = /^\d/.test(dm[1]) ? dm : [dm[0], dm[2], dm[1]]; const x = dayMonth(a[1] + " " + a[2].slice(0, 3), ref); if (x) day.setTime(x); }
    else if (wd && !/\btoday\b/i.test(t)) day.setDate(day.getDate() + ((dow(wd[1]) - day.getDay() + 7) % 7));
    const lines = t.split(/\r?\n/).map((l) => l.replace(/\s+/g, " ").trim()).filter((l) => l && !/^(cc|time|date|when|where|link)\b/i.test(l));
    const head = lines.find((l) => MEET_RE.test(l)) || lines[0] || "Meeting";
    const title = head.replace(/[,;]?\s*\b(?:is\s+|has\s+been\s+)?(?:moved|rescheduled|postponed|cancel+ed|called off)\b.*$/i, "").replace(/[,;]?\s*\b(?:(?:today|tomorrow|on\s+[a-z]+day|at|time\s*[:\-]?)\s*)*\d{1,2}(?:[:.]\d{2})?\s*(?:[ap]\.?\s?m\.?)?(?![\w:.]).*$/i, "").replace(/\s*\(\s*/g, " (").replace(/\s*\)/g, ")").replace(/\(\s*/g, "(").replace(/\s+-\s+/g, " - ").replace(/\s{2,}/g, " ").trim().slice(0, 80) || "Meeting";
    const teams = [...new Set([...t.matchAll(/\bteam\s+([a-z])\b|\bglobal\b/gi)].map((x) => (x[1] ? x[1].toUpperCase() : "Global")))];
    const len = /(\d+)\s*min/i.exec(t), hr = /(\d+(?:\.\d+)?)\s*(?:hour|hr)/i.exec(t);
    return { title, day: ymdOf(day), start: String(hh).padStart(2, "0") + ":" + String(mm).padStart(2, "0"), min: len ? +len[1] : hr ? Math.round(+hr[1] * 60) : 60, teams, cancelled: /\b(cancel+ed|cancel|postponed|called off)\b/i.test(t) };
  }
  // Slack messages [{ raw, ts, link }] -> the newest announcement per day + meeting (a later one moves or cancels it).
  function oneOffs(items, now) {
    const best = {}, d0 = new Date(Number(now) || Date.now()); d0.setHours(0, 0, 0, 0); d0.setDate(d0.getDate() - 1);
    for (const x of items || []) {
      if (!x || !x.raw) continue;
      const at = (parseFloat(x.ts) || 0) * 1000 || Number(x.at) || 0;
      if (parse(x.raw, at)) continue; // a whole schedule, read by parse()
      const o = parseOneOff(x.raw, at); if (!o || o.day < ymdOf(d0)) continue;
      const w = words(o.title), key = o.day + "|" + (w.slice().sort().join(" ") || o.title.toLowerCase());
      // The same meeting = the same day and a title word in common; the newer message wins.
      const same = Object.keys(best).find((k) => best[k].day === o.day && (k === key || words(best[k].title).some((y) => w.includes(y))));
      if (same && best[same].at >= at) continue;
      if (same) delete best[same];
      best[key] = { ...o, key, at, ts: String(x.ts || ""), link: x.link || "" };
    }
    return Object.values(best).sort((a, b) => (a.day + a.start).localeCompare(b.day + b.start));
  }
  // ---- A regular meeting put on another day, without a time ("We have team KPI meetings, scheduled for tomorrow") ----
  // Only from a message to the whole channel, or one that says it is moved. -> { title words, day, teams, at, link } or null.
  const VAGUE = new Set(["check", "checks", "weekly", "monthly", "biweekly", "regular"]);
  function parseDayMove(text, postedAt) {
    const ref = Number(postedAt) || Date.now(), raw = String(text || "");
    if (!/<!(channel|here|everyone)|@(channel|here|everyone)\b|\b(moved|rescheduled|shifted|preponed|postponed)\s+(to|for|on)\b/i.test(raw)) return null;
    for (const s of clean(raw.replace(/<!(channel|here|everyone)[^>]*>/gi, " ")).split(/\r?\n|(?<=[.!?])\s+/)) {
      if (!MEET_RE.test(s) || /\?\s*$/.test(s) || /\b\d{1,2}([:.]\d{2})?\s*[ap]\.?m\b|\b\d{1,2}:\d{2}\b/i.test(s)) continue; // a time: parseOneOff reads it
      const m = /\b(?:is|are|be|scheduled|moved|rescheduled|shifted|preponed|postponed|held)\s+(?:to\s+|for\s+|on\s+|this\s+|next\s+)*(today|tomorrow|sunday|monday|tuesday|wednesday|thursday|friday|saturday|\d{1,2}(?:st|nd|rd|th)?\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*)\b/i.exec(s);
      if (!m) continue;
      const w = m[1].toLowerCase(), day = new Date(ref); day.setHours(0, 0, 0, 0);
      if (w === "tomorrow") day.setDate(day.getDate() + 1);
      else if (/^\d/.test(w)) { const x = dayMonth(w.replace(/(st|nd|rd|th)\b/, ""), ref); if (!x) continue; day.setTime(x); }
      else if (w !== "today") day.setDate(day.getDate() + ((dow(w) - day.getDay() + 7) % 7));
      const before = s.slice(0, m.index), after = (/^\s*(?:for|with)\s+((?:(?:team\s+[a-z]|global)\b[\s,&]*(?:and\s+)?)+)/i.exec(s.slice(m.index + m[0].length)) || [])[1] || "";
      const teams = [...new Set([...(before + " " + after).matchAll(/\bteam\s+([a-z])\b|\bglobal\b/gi)].map((x) => (x[1] ? x[1].toUpperCase() : "Global")))];
      return { words: words(before), day: day.getTime(), teams };
    }
    return null;
  }
  // My meetings (occurrences) with those put on another day in Slack (up to 3 days away) on that day, same time.
  function moveDays(list, items) {
    const mv = (items || []).filter((x) => x && x.raw).map((x) => { const at = (parseFloat(x.ts) || 0) * 1000 || Number(x.at) || 0; const o = parse(x.raw, at) ? null : parseDayMove(x.raw, at); return o && { ...o, at, link: x.link || "" }; }).filter(Boolean).sort((a, b) => b.at - a.at); // newest first
    if (!mv.length) return list;
    const floor = (t) => new Date(t).setHours(0, 0, 0, 0), gap = (a, b) => Math.round(Math.abs(floor(a) - floor(b)) / DAY);
    return list.map((x) => {
      if (x.timed) return x; // its new time was said in the meetings channel
      const tw = words(x.title.replace(/\(.*$/, "")).filter((w) => !VAGUE.has(w));
      const o = mv.find((v) => gap(x.start, v.day) <= 3 && x.start > v.at - DAY && (!v.teams.length || v.teams.includes(x.team)) && tw.length && tw.every((w) => v.words.includes(w)));
      if (!o || floor(x.start) === o.day) return x;
      const was = new Date(x.start), s = new Date(o.day); s.setHours(was.getHours(), was.getMinutes(), 0, 0);
      return { ...x, id: x.id + ">" + s.getTime(), start: s.getTime(), end: s.getTime() + (x.end - x.start), movedFrom: x.start, link: o.link };
    }).sort((a, b) => a.start - b.start);
  }
  // ---- A regular team meeting given a new time, or cancelled, in the meetings channel ----
  // "Team A – KPI check / Wednesday, December 23⋅1:15 – 1:45pm" · "Team B weekly delivery moved to 3 PM today" ·
  // "this week's team feedback meetings are cancelled". Minutes, questions, requests and deadlines are left alone.
  const MOVED_RE = /\b(moved|shifted|rescheduled|preponed|postponed|changed|pushed)\b/i;
  const DATE_RE = /\b\d{1,2}(?:st|nd|rd|th)?\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b|\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d{1,2}(?:st|nd|rd|th)?\b/gi;
  const weekOf = (t) => { const d = new Date(t); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return d.getTime(); };
  const dayOf = (t) => new Date(t).setHours(0, 0, 0, 0);
  function dayIn(t, ref) {
    const day = new Date(ref); day.setHours(0, 0, 0, 0);
    const dm = (t.match(DATE_RE) || [])[0], wd = /\b(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/i.exec(t);
    if (dm) return dayMonth(/\d+/.exec(dm)[0] + " " + /[a-z]{3,}/i.exec(dm.replace(/\d+(st|nd|rd|th)?/i, " "))[0].slice(0, 3), ref);
    if (/\btomorrow\b/i.test(t)) return day.setDate(day.getDate() + 1);
    if (/\btoday\b/i.test(t)) return day.getTime();
    if (wd && /\bnext week\b/i.test(t)) { day.setTime(weekOf(weekOf(ref) + 8 * DAY)); return day.setDate(day.getDate() + ((dow(wd[1]) + 6) % 7)); }
    return wd ? day.setDate(day.getDate() + ((dow(wd[1]) - day.getDay() + 7) % 7)) : null;
  }
  // The times in a text: [{ h, m, min }]. "1:15 – 1:45pm", "11 am", "from 10:30 to 1:15" (moved: the second one).
  // loose: "from 2-3", "session 2 to 3" too (only in the meetings channel).
  function timesIn(text, loose) {
    const t = text.replace(DATE_RE, " "), out = [];
    const re = /(?<![\d:.$#])(\d{1,2})(?:[:.](\d{2}))?(?:\s*([ap])\.?m\b\.?)?(?:\s*(?:([–—-])|to)\s*(\d{1,2})(?:[:.](\d{2}))?(?:\s*([ap])\.?m\b\.?)?)?(?![\d%])/gi;
    const mins = (h, m, ap) => (ap ? (h % 12) + (/p/i.test(ap) ? 12 : 0) : h < 8 ? h + 12 : h) * 60 + m; // no am/pm: working hours
    for (const x of t.matchAll(re)) {
      const h1 = +x[1], m1 = +(x[2] || 0), hours = !!loose && x[5] != null && !x[2] && !x[6] && h1 > 0 && h1 < 13 && +x[5] > 0 && +x[5] < 13 && /\b(from|between|sessions?|meetings?|class|occupied|today|tomorrow)\s*$/i.test(t.slice(0, x.index));
      const end = x[5] != null && (x[6] || x[7] || hours) ? [+x[5], +(x[6] || 0)] : null;
      if (!(x[2] || x[3] || (end && x[7]) || hours) || h1 > 23 || m1 > 59 || (end && (end[0] > 23 || end[1] > 59))) continue;
      const pre = t.slice(0, x.index);
      if (/\b(by|before|until|till|after|deadline:?)\s*$/i.test(pre)) continue;
      const e = end && mins(end[0], end[1], x[7]);
      let s = mins(h1, m1, x[3] || (end && x[7]));
      if (end && !x[4] && MOVED_RE.test(pre) && /\bfrom\s*$/i.test(pre)) { out.push({ h: Math.floor(e / 60), m: e % 60, min: 0 }); continue; }
      if (end && !x[3] && s >= e) s = mins(h1, m1, "a"); // "11:30 – 12:00pm"
      out.push({ h: Math.floor(s / 60), m: s % 60, min: end && e > s ? e - s : 0 });
    }
    return out;
  }
  // titles: the regular meetings' names. -> [{ title, teams, cancel | h, m, min, day (null: the next one), week, all, moved }]
  function teamMoves(text, postedAt, titles) {
    const ref = Number(postedAt) || Date.now(), raw = clean(String(text || "").replace(/<!(channel|here|everyone)[^>]*>/gi, " ")), out = [];
    if (/^\W*(?:meeting\s+)?minutes?\b\s*(?:[:\n-]|of\b|$)/im.test(raw)) return out;
    const us = raw.split(/\r?\n|(?<=[.!?])\s+/).map((s) => s.replace(/\s+/g, " ").trim()).filter(Boolean);
    const named = (s) => titles.filter((n) => { const k = words(n).filter((w) => !VAGUE.has(w)), w = words(s);
      return k.length && k.every((y) => w.includes(y)) && ((/\s/.test(n) && s.toLowerCase().includes(n.toLowerCase())) || MEET_RE.test(s) || new RegExp("(?:\\bteam\\s+[a-z]|\\bglobal)\\s*[–—-]\\s*" + n.replace(/[^\w ]/g, "."), "i").test(s)); });
    const asks = (s) => /\?|\b(can|could|shall|should|may|would)\s+(we|you|i|it|this)\b|\b(need|want|like|have)\s+to\s+(shift|move|change|reschedule|cancel)|\bplease\s+(shift|move|change|reschedule|cancel)|\bif\s+(possible|needed|required)\b/i.test(s);
    us.forEach((s, i) => {
      const hit = named(s);
      if (hit.length !== 1 || asks(s)) return;
      const teams = [...new Set([...s.matchAll(/\bteam\s+([a-z])\b|\bglobal\b/gi)].map((x) => (x[1] ? x[1].toUpperCase() : "Global")))];
      const moved = MOVED_RE.test(s);
      if (/\b(cancel+ed|called off|won'?t happen|(?:is|are) off)\b/i.test(s.replace(/’/g, "'")) && !/\b(?:not|won['’]?t)\s+(?:be\s+)?cancel+ed\b/i.test(s) && !moved) {
        out.push({ title: hit[0], teams, cancel: true, day: dayIn(s, ref), week: /\bthis week/i.test(s) ? weekOf(ref) : /\bnext week/i.test(s) ? weekOf(weekOf(ref) + 8 * DAY) : null });
        return;
      }
      if (!teams.length || (!moved && /\b(done|sent|started|finished|completed|was|were)\b/i.test(s))) return; // about one that took place, not a new time
      let seg = s, ts = timesIn(s);
      for (let j = i + 1; !ts.length && j <= i + 2 && j < us.length && !named(us[j]).length && !asks(us[j]); j++) { seg += " " + us[j]; ts = timesIn(us[j]); }
      // "moved from Wednesday to Thursday 2 PM": what comes after "to" is the new day and time
      const to = moved && (/\b(?:moved|shifted|rescheduled|preponed|postponed|changed|pushed)\b.*?\bto\b(.*)$/i.exec(seg) || [])[1];
      if (to) { const t2 = timesIn(to); if (t2.length) ts = t2; if (dayIn(to, ref) != null) seg = to; }
      if (!ts.length || (teams.length > 1 && ts.length > 1)) return;
      out.push({ title: hit[0], teams, ...ts[0], day: dayIn(seg, ref), moved, all: /\b(from now on|onwards?|going forward|every week)\b/i.test(seg) });
    });
    return out;
  }
  // The typed-in meetings with what the channel's messages changed: the same meeting moves (never a second one), a
  // cancelled one goes; the newest message wins. msgs: [{ raw, ts, link }]. -> { list, used: [ts], changes }
  function slackMoves(list, msgs, sched, titles) {
    const base = (x) => x.title.replace(/\s*\(.*$/, ""), now = new Map(), used = new Set();
    const from = sched ? parseFloat(sched.ts) * 1000 || Number(sched.at) || 0 : 0; // a newer schedule already has them
    const cur = (x) => now.get(x.id) || x;
    for (const v of (msgs || []).filter((x) => x && x.raw).map((x) => ({ ...x, at: (parseFloat(x.ts) || 0) * 1000 || Number(x.at) || 0 })).filter((x) => x.at > from).sort((a, b) => a.at - b.at)) {
      if (parse(v.raw, v.at)) continue;
      for (const o of teamMoves(v.raw, v.at, titles)) {
        const all = list.filter((x) => base(x) === o.title && (!o.teams.length || o.teams.includes(x.team)));
        for (const team of new Set(all.map((x) => x.team + (x.lead ? "*" : "")))) {
          const occ = all.filter((x) => x.team + (x.lead ? "*" : "") === team);
          const onDay = (d) => occ.find((x) => dayOf(cur(x).start) === d) || occ.find((x) => dayOf(x.start) === d);
          const next = occ.find((x) => cur(x).start > v.at - 30 * 60000);
          let hits;
          if (o.cancel) hits = o.day != null ? [onDay(o.day)] : o.week != null ? occ.filter((x) => weekOf(x.start) === o.week) : [next];
          else if (o.all) hits = occ.filter((x) => x.start > v.at);
          else if (o.day == null) hits = [next];
          else hits = [onDay(o.day) || (o.moved && next && Math.abs(dayOf(next.start) - o.day) < 7 * DAY ? next : occ.find((x) => weekOf(x.start) === weekOf(o.day)))];
          for (const x of hits.filter(Boolean)) {
            used.add(String(v.ts));
            if (o.cancel) { now.set(x.id, { ...x, gone: true, ts: v.ts, at: v.at, link: v.link || "" }); continue; }
            const s = new Date(o.day == null || o.all ? cur(x).start : o.day); s.setHours(o.h, o.m, 0, 0);
            const t = s.getTime(), end = t + (o.min ? o.min * 60000 : x.end - x.start);
            now.set(x.id, { ...x, id: t === x.start ? x.id : x.id + ">" + t, start: t, end, ...(t === x.start ? {} : { movedFrom: x.start }), timed: true, ts: v.ts, at: v.at, link: v.link || "" });
          }
        }
      }
    }
    const changes = [...now.entries()].map(([id, x]) => ({ ...x, was: list.find((y) => y.id === id).start })).filter((x) => x.gone || x.start !== x.was);
    return { list: list.map(cur).filter((x) => !x.gone).sort((a, b) => a.start - b.start), used: [...used], changes };
  }
  // ---- Any other meeting written in the meetings channel ----
  // People write these freely: "Meeting room will be occupied from 1:30 to 2:00 For Team C / Agenda: ...", "technical session
  // from 2-3", "Meeting with <@U1> from 4:00 to 4:30". In this channel a time next to a meeting word is a meeting; minutes,
  // recordings and messages without a time are left alone. A line per team ("• Team C: 10:00 AM") is a meeting per line.
  const ROOM_RE = /\b(meetings?|meet|sessions?|class|stand-?ups?|catch[- ]?ups?|huddles?|sync|training|workshop|occupied|strategy|delivery|kpi|call)\b/i;
  const teamsIn = (s) => [...new Set([...s.matchAll(/\bteam[\s-]+([a-z])\b(?!['’])|\bglobal\b/gi)].map((x) => (x[1] ? x[1].toUpperCase() : "Global")))];
  const bare = (s) => !words(s).filter((w) => !["room", "having", "have", "lets", "let", "quick", "occupied", "scheduled", "today", "our", "this", "reminder"].includes(w)).length;
  const tidy = (s) => { const x = s.replace(/\s+/g, " ").replace(/^[\s•·*–—:,.-]+|[\s•·–—:,.(-]+$/g, "").replace(/\s+(with|about|for|from|at|on|and|in|to)$/i, "").trim().slice(0, 80); return x && x[0].toUpperCase() + x.slice(1); };
  // text -> [{ title, day: ms, h, m, min, teams, who: [Slack ids asked to come], room, cancel, moved }]
  function parseRoom(text, postedAt) {
    const ref = Number(postedAt) || Date.now(), today = new Date(ref).setHours(0, 0, 0, 0);
    const rows = String(text || "").replace(/<!(channel|here|everyone)[^>]*>|@(channel|here|everyone)\b/gi, " ").split(/\r?\n/).map((r) => ({ who: /^\W*cc\b/i.test(r) ? [] : [...r.split(/\bcc\s*:/i)[0].matchAll(/<@(\w+)/g)].map((x) => x[1]), t: clean(r).replace(/\bcc\s*:.*$/i, "").replace(/\s+/g, " ").trim() })).filter((r) => r.t || r.who.length);
    const all = rows.map((r) => r.t).join("\n");
    if (!ROOM_RE.test(all) || /\bminutes?\b\s*(?:[:\n-]|of\b|$)|\b(?:materials?|recordings?)\s*(?:[:.]|$)/im.test(all.split("\n").slice(0, 2).join("\n"))) return [];
    const who = [...new Set(rows.flatMap((r) => r.who))], cancel = /\b(cancel+ed|called off|won['’]?t happen)\b/i.test(all) && !/\bnot\s+cancel/i.test(all), moved = MOVED_RE.test(all), room = /\broom\b[^\n]*\boccupied\b/i.test(all);
    const agenda = tidy(((/\bagenda\s*:[ \t]*(.+)/i.exec(all) || [])[1] || "")), head = rows.map((r) => r.t).find((t) => ROOM_RE.test(t)) || "";
    const make = (t, title, teams, day) => ({ title: title || "Meeting", day: day == null ? today : day, h: t.h, m: t.m, min: t.min || +(/(\d+)\s*min/i.exec(all) || [])[1] || 60, teams, who, room, cancel, moved });
    const cutTime = (s) => tidy(s.replace(DATE_RE, " ").replace(/\b(?:sun|mon|tues|wednes|thurs|fri|satur)day\b[\s,]*/gi, " ").replace(/⋅/g, " ").replace(/\b(?:today|tomorrow|this|next)?\s*(?:is\s+|are\s+|will\s+be\s+)?(?:scheduled\s+|occupied\s+|moved\s+|rescheduled\s+)?(?:at|from|between|on|for|to|time\s*:)?\s*\d{1,2}(?:[:.]\d{2})?\s*(?:[ap]\.?m\b|[-–—]|to\b|(?<=[:.]\d{2}\s*)).*$/i, "")
      .replace(/^(?:hi|hello|good\s+\w+)\b[\s,!-]*/i, "").replace(/^.*?\b(?:we(?:['’]?ll| will| are)?|let['’]?s)\s+(?:be\s+)?(?:have|having|catch up for)\s+(?:an?\s+|the\s+|our\s+|this\s+)?/i, "").replace(/^meeting update\b\W*/i, "").replace(/^reminder\b\W*/i, "").replace(/\s*\b(?:today|tomorrow)\b\s*$/i, "").replace(/\s*\(\s*/g, " (").replace(/\s*\)/g, ")"));
    const per = rows.map((r) => ({ t: r.t, ts: timesIn(r.t, true), teams: teamsIn(r.t) })).filter((r) => r.ts.length === 1 && r.teams.length === 1);
    if (per.length > 1 && new Set(per.map((r) => r.teams[0])).size === per.length) {
      const name = agenda || (/\b(strategy|weekly delivery|kpi check|team feedback|catch[- ]up|delivery|sync)\b/i.exec(all) || [])[1] || "Meeting";
      return per.map((r) => make(r.ts[0], tidy(name), r.teams, dayIn(r.t, ref) ?? dayIn(all, ref)));
    }
    const us = rows.flatMap((r) => r.t.split(/(?<=[.!?])\s+(?=[A-Z@])/)).filter((s) => s && !/^note\b/i.test(s)), i = us.findIndex((s) => timesIn(s, true).length);
    if (i < 0) return cancel ? [{ title: tidy(head), day: dayIn(all, ref), teams: teamsIn(all), who, cancel, bare: bare(head) }] : [];
    const s = us[i], ts = timesIn(s, true), to = moved && (/\b(?:moved|shifted|rescheduled|preponed|postponed|changed|pushed)\b.*?\bto\b(.*)$/i.exec(s) || [])[1], t = (to && timesIn(to, true)[0]) || ts[0];
    const why = room && tidy((/\bfor\s+(?!team\b|global\b|\d)(?:an?\s+|the\s+)?([^.]+)/i.exec(us.slice(i).join(" ").replace(/\b(?:today|tomorrow)\b/gi, "")) || [])[1] || "");
    let title = agenda && (room || bare(cutTime(s))) ? agenda : why || cutTime(s);
    if (!title || bare(title)) title = [us[i - 1], us[i + 1], head].filter(Boolean).map(cutTime).find((x) => x && x.length > 3 && !bare(x) && !/^(agenda|please|members|involved|from every)\b/i.test(x)) || "Meeting";
    return [make(t, title, teamsIn(all), dayIn(to || s, ref) ?? [us[i - 1], us[i + 1]].filter((u) => u && !/\bupdated? from\b|\btoday\b.*\btomorrow\b/i.test(u)).map((u) => dayIn(u, ref)).find((d) => d != null))];
  }
  // The channel's messages [{ raw, ts, link, p: the message it replies to }] -> the meetings from today on, each once: a reply or a
  // later message about the same one (same day, same teams and a word or the time in common) moves or cancels it.
  function roomMeets(items, now) {
    const out = [], t0 = new Date(Number(now) || Date.now()).setHours(0, 0, 0, 0);
    for (const x of (items || []).filter((x) => x && x.raw).sort((a, b) => parseFloat(a.ts) - parseFloat(b.ts))) {
      const at = parseFloat(x.ts) * 1000;
      if (parse(x.raw, at)) continue;
      const parent = x.p && out.filter((o) => o.ts === String(x.p));
      // A reply never starts a meeting of its own ("I'll join at 2:30"): it only changes the one above it.
      if (x.p && !(parent.length === 1 && (MOVED_RE.test(x.raw) || /\bcancel|called off/i.test(x.raw)))) continue;
      const got = parseRoom(x.p ? "Meeting: " + x.raw : x.raw, at).map((o) => ({ ...o, by: x.by || "", everyone: /<!(channel|here|everyone)|@(channel|here|everyone)\b/i.test(x.raw) }));
      for (const o of got) {
        const w = words(o.title), sameTeams = (y) => y.teams.join() === o.teams.join() || !o.teams.length || !y.teams.length;
        const old = parent ? parent[0] : out.find((y) => (o.day == null || y.day === o.day) && sameTeams(y) && (words(y.title).some((k) => w.includes(k)) || (y.h === o.h && y.m === o.m && o.h != null) || (o.cancel && o.bare && y.at > at - DAY)));
        if (o.h == null) { if (old && o.cancel) old.cancel = true; continue; }
        if (old) { Object.assign(old, { h: o.h, m: o.m, min: x.p ? old.min : o.min, cancel: o.cancel, at, link: x.link || old.link, ...(x.p ? (/\btomorrow\b|day\b/i.test(x.raw) ? { day: o.day } : {}) : { day: o.day }) }); continue; }
        out.push({ ...o, at, ts: String(x.ts), link: x.link || "" });
      }
    }
    return out.filter((o) => o.day >= t0).map(({ h, m, day, ...o }) => { const s = new Date(day); s.setHours(h, m, 0, 0); return { ...o, start: s.getTime(), end: s.getTime() + o.min * 60000 }; }).sort((a, b) => a.start - b.start);
  }
  // Google Calendar first: a regular team meeting that is also in Google Calendar is left to Google, so a time
  // changed or a week cancelled there never shows (or reminds) next to the old one. A repeating Google event
  // covers the whole series; a single one covers that week's meeting. One moved in Slack stays (said on both).
  // g: [{ title, start, allDay, rec }] (gcalEvents.items)
  function googleFirst(list, g) {
    const ev = (g || []).filter((e) => e && !e.allDay && e.start).map((e) => ({ ...e, w: words(e.title), teams: [...String(e.title).matchAll(/\bteam\s+([a-z])\b|\bglobal\b/gi)].map((m) => (m[1] ? m[1].toUpperCase() : "Global")) }));
    if (!ev.length) return list;
    const base = (x) => x.title.replace(/\s*\(.*$/, ""), clock = (t) => new Date(t).toTimeString().slice(0, 5);
    const week = (t) => { const d = new Date(t); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return d.getTime(); };
    return list.filter((x) => {
      if (x.movedFrom && !x.timed) return true;
      const tw = words(base(x)).filter((w) => !VAGUE.has(w));
      if (!tw.length) return true;
      const alone = new Set(list.filter((y) => base(y) === base(x)).map((y) => y.team)).size < 2; // only one of my teams has this meeting
      const fits = ev.filter((e) => tw.every((w) => e.w.includes(w)) && (e.teams.length ? e.teams.includes(x.team) : alone || clock(e.start) === clock(x.start)));
      if (!String(x.id).startsWith("tm-")) return !fits.some((e) => e.start === x.start); // announced once in Slack
      return !fits.some((e) => e.rec || week(e.start) === week(x.start));
    });
  }
  // A Google Calendar event that is a team's own meeting by its title: "Team A – KPI check", "Team A leads - Feedback",
  // "Team A & B: Strategy". -> { teams, lead } or null ("Lunch with Team A" and everything personal: null).
  function teamEvent(title) {
    const m = /^(.+?)(?:\s+[–—-]\s*|\s*:\s*|\s*[–—]\s*)\S/.exec(String(title || "").trim());
    if (!m) return null;
    const teams = [...new Set([...m[1].matchAll(/\bteams?\s+([a-z])\b|\bglobal\b|(?:&|,|\+|\band\b)\s*([a-z])\b(?!\w)/gi)].map((x) => (x[1] || x[2] ? (x[1] || x[2]).toUpperCase() : "Global")))];
    const rest = m[1].replace(/\bteams?\s+[a-z]\b|\bglobal\b|(?:&|,|\+|\band\b)\s*[a-z]\b(?!\w)|\b(leads?|team|and)\b|[&,+\s]/gi, "");
    return teams.length && !rest ? { teams, lead: /\bleads?\b/i.test(m[1]) } : null;
  }
  // What goes to the team hub from my Google Calendar: only the team meetings, and only these fields. { A: [...], Global: [...] }
  function shareable(events) {
    const out = {};
    for (const e of events || []) {
      if (!e || e.allDay || !e.start) continue;
      const t = teamEvent(e.title); if (!t) continue;
      const x = { id: String(e.id || ""), title: e.title, start: e.start, end: e.end, ...(t.lead ? { lead: true } : {}), ...(e.rec ? { rec: true } : {}), ...(e.meet ? { meet: e.meet } : {}), ...(e.where ? { where: e.where } : {}) };
      for (const k of t.teams) (out[k] = out[k] || []).push(x);
    }
    for (const k of Object.keys(out)) out[k] = out[k].sort((a, b) => a.start - b.start).slice(0, 60);
    return out;
  }
  // Google's title may not say a meeting is for leads ("Team B – Team feedback"): the schedule in use does.
  function markLeads(events, team, sched) {
    const leads = ((sched && sched.meetings) || []).filter((m) => m.team === team && m.lead).map((m) => words(m.title)).filter((w) => w.length);
    return (events || []).map((e) => { const w = words(e.title); return e.lead || !leads.some((l) => l.every((x) => w.includes(x))) ? e : { ...e, lead: true }; });
  }
  // The typed-in schedule steps aside for every team whose regular meetings come from Google (byTeam: { A: [...] }).
  // A lead-only meeting stays until Google has a lead one: whoever shares may not be a lead.
  function dropTyped(list, byTeam, now) {
    const has = (t, lead) => ((byTeam && byTeam[t]) || []).some((e) => e.rec && e.end > now && !!e.lead === lead);
    return list.filter((x) => !String(x.id).startsWith("tm-") || !has(x.team, !!x.lead));
  }
  // The company calendar event a Slack announcement is about: same day, and a word of the title in common.
  function matchEvent(o, events) {
    const w = new Set(words(o.title));
    // two words in common, or every word of the event's title ("RankMeTop biweekly meeting" -> biweekly)
    const fits = (e) => { const ew = [...new Set(words(e.title))], hit = ew.filter((x) => w.has(x)).length; return hit >= 2 || (hit > 0 && hit === ew.length); };
    return (events || []).find((e) => e && e.kind === "event" && e.from <= o.day && (e.to || e.from) >= o.day && fits(e)) || null;
  }
  const evKey = (e) => e.id || e.from + "|" + e.title;
  // The schedule posted on 10 Dec 2026 (Nepal time), used until a newer one is read from Slack.
  const BUILT_IN = { at: new Date(2026, 11, 10).getTime(), text: [
    "Strategy (monthly, 1 hour)", "• Team C: 2nd Monday, 10:00–11:00", "• Team A: 2nd Monday, 13:00–14:00", "• Team B: 3rd Tuesday, 13:00–14:00",
    "Weekly delivery (every Thursday from 17 Dec, 30 min)", "• Team A 11:00, Team B 11:30, Team C 14:00, Global 14:30",
    "KPI check (every 2 weeks on Wednesday from 23 Dec, 45 min)", "• Team A 10:30, Team B 11:15, Team C 14:00, Global 14:45",
    "Team feedback (every 2 weeks on Monday from 21 Dec, 30 min)", "• Team A lead 11:00, Team B lead 11:30, Team C lead 14:00, Global team 14:30"].join("\n") };
  const builtIn = () => { const p = parse(BUILT_IN.text, BUILT_IN.at); return { ts: "0", at: BUILT_IN.at, link: "", meetings: p.meetings }; };
  // ---- A day off for the whole office, announced to a channel ----
  // "We can plan for a holiday this Friday for New Year if each team's planned work is fully completed by the end of
  // Thursday" -> { from, to (day starts), kind: "holiday" | "half", maybe, by (day start or 0), named } · "No holiday
  // this Friday" -> { from, to, cancel: true } · null: not about a day off, a question, one person's leave, or no day in it.
  const OFF_RE = /\bholidays?\b(?!\s+(?:posts?|campaigns?|banners?|sales?|season|schedules?|hours|promos?|promotions?|content|themes?|greetings?|e?-?mails?|offers?|marketing|lists?|pages?|calendars?|blogs?|specials?|lights?|graphics?|designs?|creatives?))|\bhalf[- ]?day\b|\b(?:day off|off day|no work)\b|\boffice\b[^.?!\n]{0,40}\b(?:closed|off)\b|\b(?:we|everyone)\b[^.?!\n]{0,25}\b(?:closed|off)\b/i;
  const CANCEL_RE = /\b(?:no|not (?:be )?an?|isn'?t an?|won'?t be an?) (?:holiday|day off|half[- ]?day)\b|\b(?:holiday|day off|half[- ]?day)\b[^.?!\n]{0,40}\b(?:cancel|called off|not (?:possible|happening|approved))|\boffice\b[^.?!\n]{0,25}\b(?:open|as usual)\b|\b(?:regular|normal|usual) working day\b/i;
  const IF_RE = /\b(?:if|unless|might|possibl[ey]|possibility|tentative(?:ly)?|could|depend(?:s|ing)?|consider(?:ing)?|propos(?:e|ed|ing)|(?:can|to) (?:plan|have|take|get)|planning)\b/i;
  const SOLO_RE = /\b(?:I|I'm|I'll|[Mm]y|[Hh]e|[Ss]he|[Hh]is|[Hh]er)\b/;
  const DAYISH = "(?:(?:this|next|coming)\\s+)?(?:sunday|monday|tuesday|wednesday|thursday|friday|saturday)\\b|\\btoday\\b|\\btomorrow\\b|" + DATE_RE.source;
  function parseHoliday(text, postedAt, named) {
    const t = clean(text).replace(/\b([a-z]{3,9}\.?\s+\d{1,2})(?:st|nd|rd|th)?\s*[-–—]\s*(\d{1,2})(?:st|nd|rd|th)?\b/gi, (m, a, b) => (DATE_RE.lastIndex = 0, DATE_RE.test(a) ? a + " to " + a.replace(/\d+/, b) : m));
    if (!OFF_RE.test(t)) return null;
    const day = (s) => { const n = /^next\s/i.test(s); return dayIn(s + (n ? " next week" : ""), postedAt); };
    // "by the end of Thursday": when the work must be done, never the day off itself.
    const BY = new RegExp("\\b(?:by|before|until|till)\\s+(?:the\\s+)?(?:end\\s+of\\s+)?(?:the\\s+)?(?:day\\s+)?(?:on\\s+)?(" + DAYISH + ")", "gi");
    let by = 0; for (const m of t.matchAll(BY)) by = by || day(m[1]) || 0;
    const rest = t.replace(BY, " "), days = (s) => [...s.matchAll(new RegExp(DAYISH, "gi"))].map((m) => ({ s: m[0], i: m.index, d: day(m[0]) })).filter((x) => x.d);
    const lines = rest.split(/(?<=[.!?])\s+|\n+/).filter((l) => OFF_RE.test(l) && !SOLO_RE.test(l) && !/\b(?:after|since|during|back from)\s+(?:the\s+|our\s+)?(?:\w+\s+)?(?:holidays?|day off)\b/i.test(l));
    if (!lines.length) return null;
    const line = lines.find((l) => days(l).length) || lines[0], cancel = CANCEL_RE.test(line);
    if (/\?\s*$/.test(line) && !IF_RE.test(line)) return null;
    let ds = days(line), src = line;
    if (!ds.length) { ds = days(rest); src = rest; if (new Set(ds.map((x) => x.d)).size !== 1) ds = []; } // named elsewhere in the message, and only one
    if (!ds.length && named) { const d = named(t); if (d) ds = [{ s: "", i: 0, d }]; }
    if (!ds.length) return null;
    // Two days joined ("Thursday and Friday", "Jan 1 to Jan 3") are a range; "Friday, January 1" is one day.
    const joined = ds.slice(1).some((x, i) => x.d > ds[i].d && /^[\s,]*(?:to|and|&|through|[-–—])\s*$/i.test(src.slice(ds[i].i + ds[i].s.length, x.i)));
    const all = ds.map((x) => x.d), dated = ds.find((x) => /\d/.test(x.s)) || ds[0], from = joined ? Math.min(...all) : dated.d, to = joined ? Math.max(...all) : dated.d;
    if (from < dayOf(postedAt) || from > postedAt + 60 * DAY || to > from + 14 * DAY) return null;
    if (cancel) return { from, to, cancel: true };
    const maybe = IF_RE.test(line) || /\bmay\b/.test(line) || /\b(?:to be confirmed|not confirmed|will confirm|can be done or not|tbc)\b/i.test(t);
    return { from, to, kind: /\bhalf[- ]?day\b/i.test(line) ? "half" : "holiday", maybe, by: by && by < from ? by : 0 };
  }
  globalThis.PcmMeetings = { parseHoliday, parseRoom, roomMeets, parseDayMove, moveDays, teamMoves, slackMoves, googleFirst, teamEvent, shareable, markLeads, dropTyped, parseOneOff, oneOffs, matchEvent, evKey, parse, dates, mine, occurrences, teamOf, builtIn, builtInText: () => BUILT_IN.text };
})();
