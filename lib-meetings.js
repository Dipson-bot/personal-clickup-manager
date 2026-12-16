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
      best[key] = { ...o, key, at, link: x.link || "" };
    }
    return Object.values(best).sort((a, b) => (a.day + a.start).localeCompare(b.day + b.start));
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
  globalThis.PcmMeetings = { parseOneOff, oneOffs, matchEvent, evKey, parse, dates, mine, occurrences, teamOf, builtIn, builtInText: () => BUILT_IN.text };
})();
