// Special days (festivals, Christmas, new years) and the futsal day's earlier check-out. No page code: the
// calendar (calendar.js), Reminders (reminders.js) and the background use the same list and the same rule.
(function (g) {
  "use strict";
  // date: [full name, short label, group, main day (named in its box and greeted), greeting]
  // The team calendar can add more or correct a day with entries of kind "festival" ({ from, title, short, group, main }), which win.
  const BUILTIN = {
    "2026-08-28": ["Janai Purnima / Raksha Bandhan", "Janai Purnima", "", true, "Happy Janai Purnima & Raksha Bandhan! 🎗️"],
    "2026-10-11": ["Ghatasthapana (Dashain begins)", "Ghatasthapana", "Dashain", false],
    "2026-10-17": ["Fulpati", "Fulpati", "Dashain", false],
    "2026-10-18": ["Maha Ashtami", "Ashtami", "Dashain", false],
    "2026-10-20": ["Maha Navami", "Navami", "Dashain", false],
    "2026-10-21": ["Vijaya Dashami - Dashain Tika", "Tika", "Dashain", true, "Happy Dashain! 🪁"],
    "2026-10-22": ["Papankusha Ekadashi", "Ekadashi", "Dashain", false],
    "2026-10-25": ["Kojagrat Purnima (Dashain ends)", "Purnima", "Dashain", false],
    "2026-11-07": ["Kag Tihar (Tihar begins)", "Kag Tihar", "Tihar", false],
    "2026-11-08": ["Kukur Tihar · Gai Tihar · Laxmi Puja", "Laxmi Puja", "Tihar", true, "Happy Tihar! 🪔"],
    "2026-11-10": ["Govardhan Puja · Mha Puja (Nepal Sambat new year)", "Govardhan", "Tihar", false],
    "2026-11-11": ["Bhai Tika (Tihar ends)", "Bhai Tika", "Tihar", true, "Happy Bhai Tika! 🌼"],
    "2026-12-25": ["Christmas Day", "Christmas", "", true, "Merry Christmas! 🎄"],
    "2026-12-30": ["Tamu Lhosar", "Tamu Lhosar", "", true, "Happy Tamu Lhosar! 🎊"],
    "2027-01-01": ["New Year's Day", "New Year", "", true, "Happy New Year 2027! 🎆"],
    "2027-01-15": ["Maghe Sankranti / Maghi", "Maghe Sankranti", "", true, "Happy Maghe Sankranti! 🍠"],
    "2027-02-07": ["Sonam Lhosar", "Sonam Lhosar", "", true, "Happy Sonam Lhosar! 🎊"],
    "2027-03-06": ["Maha Shivaratri", "Shivaratri", "", true, "Happy Maha Shivaratri! 🔱"],
    "2027-03-09": ["Gyalpo Lhosar", "Gyalpo Lhosar", "", true, "Happy Gyalpo Lhosar! 🎊"],
    "2027-03-21": ["Fagu Purnima - Holi (hills)", "Holi", "Holi", true, "Happy Holi! 🎨"],
    "2027-03-22": ["Fagu Purnima - Holi (Terai)", "Holi (Terai)", "Holi", false],
    "2027-04-14": ["Nepali New Year 2084", "New Year 2084", "", true, "Happy Nepali New Year 2084! 🎉"],
  };
  function festivals(company) {
    const out = { ...BUILTIN };
    for (const e of company || []) {
      if (!e || e.kind !== "festival" || !e.from) continue;
      out[e.from] = [e.title || "Festival", e.short || e.title || "Festival", e.group || "", !!e.main];
    }
    return out;
  }
  // The greeting for a day ("2026-12-25"), or null. A day inside a group (Dashain) greets only when it is a main one.
  function greetingOn(ymd, company) {
    const f = festivals(company)[ymd];
    return f && (f[3] || !f[2]) ? { title: f[4] || f[0] + " 🎉", name: f[0] } : null;
  }
  // The office's calendar with the days off announced in Slack (storage slackHols) added. A possible one is shown but is
  // still a working day; a day the office's calendar already has off stays as it is there.
  function withSlack(company, hols) {
    const list = Array.isArray(company) ? company : [], off = (e) => e && (e.kind === "holiday" || e.kind === "half");
    return list.concat((Array.isArray(hols) ? hols : []).filter((h) => h && !h.off && !list.some((e) => off(e) && h.from >= e.from && h.from <= (e.to || e.from))).map((h) => {
      const f = festivals(list)[h.from], name = (h.kind === "half" ? "half day" : "holiday") + (f ? ": " + f[1] : "");
      return { from: h.from, to: h.to, kind: h.maybe ? "event" : h.kind, title: h.maybe ? "Possible " + name : name[0].toUpperCase() + name.slice(1), ...(h.maybe && h.kind !== "half" ? { maybeOff: true } : {}), slack: h.id, link: h.link || "",
        note: (h.by ? (h.maybe ? "If the planned work is done by " : "Finish your work by ") + new Date(h.by + "T12:00:00").toLocaleDateString([], { weekday: "long" }) + ". " : "") + "From Slack" + (h.who ? ", " + h.who : "") + ": " + (h.text || "") };
    }));
  }
  // "holiday for Dashain" with no date: that festival's main day, when it is within 60 days.
  function namedDay(text, at, company) {
    const t = String(text || "").toLowerCase(), d0 = new Date(at).setHours(0, 0, 0, 0);
    for (const [k, v] of Object.entries(festivals(company)).sort()) { const d = new Date(k + "T00:00:00").getTime(); if (v[3] && d >= d0 && d < d0 + 60 * 864e5 && [v[1], v[2]].some((n) => n && t.includes(String(n).toLowerCase()))) return d; }
    return 0;
  }
  // The team's breaks (tea 9:30-10:00, lunch 12:00-1:00): nobody is asked for a timer then.
  const onBreak = (ts) => { const d = new Date(ts), m = d.getHours() * 60 + d.getMinutes(); return (m >= 570 && m < 600) || (m >= 720 && m < 780); };
  const isCheckOut = (r) => !!r && !!r.repeat && r.repeat !== "none" && (r.id === "default-checkout" || /^check[\s-]?out\b/i.test(String(r.text || "").trim()));
  // When a reminder due at `at` really rings: the check-out one comes earlier on the futsal day. The reminder keeps
  // its own time (5:00 PM), so every other day stays as it is. s: settings { futsalDay 0-6 or "", futsalTime "16:45" }
  // half "pm" (only the morning is worked that day): at noon.
  function ringAt(r, at, s, half) {
    if (half === "pm" && Number(at) > 0 && isCheckOut(r)) return Math.min(Number(at), new Date(Number(at)).setHours(12, 0, 0, 0));
    const day = s && s.futsalDay != null ? s.futsalDay : 3, m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec((s && s.futsalTime) || "16:45"), d = new Date(Number(at));
    if (day === "" || !m || !(Number(at) > 0) || !isCheckOut(r) || d.getDay() !== Number(day)) return Number(at) || 0;
    return Math.min(Number(at), d.setHours(Number(m[1]), Number(m[2]), 0, 0));
  }
  // When Wrap up the day comes on the day of ts: my set time (4:49 PM), the futsal time on the futsal day, 11:59 AM on a
  // day with only the morning worked (half: "pm" = afternoon off). Never later than my set time.
  function wrapUpAt(ts, s, half) {
    const at = (v, def) => { const m = /^(\d{1,2}):(\d{2})$/.exec(String(v || "").trim()), ok = m && +m[1] < 24 && +m[2] < 60; return new Date(Number(ts)).setHours(ok ? +m[1] : def[0], ok ? +m[2] : def[1], 0, 0); };
    const day = s && s.futsalDay != null ? s.futsalDay : 3, own = at(s && s.clickupWrapUpTime, [16, 49]);
    if (half === "pm") return Math.min(own, at("11:59"));
    return day !== "" && new Date(Number(ts)).getDay() === Number(day) ? Math.min(own, at(s && s.futsalTime, [16, 45])) : own;
  }
  const api = { withSlack, namedDay, festivals, greetingOn, isCheckOut, ringAt, wrapUpAt, onBreak };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  g.PcmDays = api;
})(typeof globalThis !== "undefined" ? globalThis : this);

// The Daily Tasks Update text - one builder for the wrap-up page and for the
// scheduled send to Slack (background), so what's sent is what the page shows.
// Every task closed today (any project, subtasks too), grouped by project, each
// with the links from its File: field only as Click Here 1, Click Here 2 ... in
// Slack's <url|label> form (Pre File and other description links are left out). Loaded as a plain script (wrap-up page) and as a
// side-effect import (background); it only sets globalThis.PcmDailyUpdate.
(function (g) {
  "use strict";
  const EXTRA_RE = /extra\s{0,3}\(?\s{0,3}s?\s{0,3}\)?\s{0,3}-?\s{0,3}tasks?\b(?!\s+(?:for|of|on|in|to|the|a|an|and|section|page|list|feature|button|field|column|code|events?|setup|script|pixel|tags?)\b)|^\W*(?:(?:daily|weekly|recurring|monthly)\s+)?extras?\s+(?:time\s+)?tracking\b(?!\s+(?:for|of|on|in|to|the|a|an|and|section|page|list|feature|button|field|column|code|events?|setup|script|pixel|tags?)\b)/i;
  const isExtra = (t) => !!t && (t.type === "extra" || EXTRA_RE.test(t.name || ""));
  // "🔥 Acme Plumbing SEO" -> "Acme Plumbing", "NORTH STAR ROOFING SEO" -> "North Star Roofing".
  function projectName(client) {
    let n = String(client || "").replace(/^[^\p{L}\p{N}]+/u, "").replace(/\s+seo\s*$/i, "").trim();
    if (n && n === n.toUpperCase() && /[A-Z]{2}/.test(n)) n = n.toLowerCase().replace(/\b\p{L}/gu, (c) => c.toUpperCase());
    return n || "Other";
  }
  const byName = (a, b) => String(a.name || "").localeCompare(String(b.name || ""), undefined, { numeric: true, sensitivity: "base" });
  function linkPart(links) {
    const l = Array.isArray(links) ? links : [];
    if (!l.length) return "";
    return " : " + (l.length === 1 ? "<" + l[0] + "|Click Here>" : l.map((u, i) => "<" + u + "|Click Here " + (i + 1) + ">").join("  "));
  }
  // rows: the tasks closed today (null = still loading). opts: { error, now, inProgress (tasks left in progress) }.
  function build(rows, opts) {
    opts = opts || {};
    const when = new Date(opts.now || Date.now());
    const L = ["Daily Tasks Update", "Date: " + when.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" }), ""];
    if (rows === null || rows === undefined) { L.push("Loading the tasks you completed today…"); return L.join("\n"); }
    const list = rows.filter((t) => !isExtra(t));
    const doneIds = new Set(list.map((t) => String(t.id)));
    const prog = (Array.isArray(opts.inProgress) ? opts.inProgress : []).filter((t) => t && !isExtra(t) && !doneIds.has(String(t.id)));
    if (!list.length && !prog.length) {
      L.push(opts.error ? "Couldn't load today's completed tasks: " + opts.error : "No tasks completed today yet.");
      return L.join("\n");
    }
    const groups = new Map();
    const put = (t, k) => { const p = projectName(t.client); if (!groups.has(p)) groups.set(p, { done: [], prog: [] }); groups.get(p)[k].push(t); };
    for (const t of list) put(t, "done");
    for (const t of prog) put(t, "prog");
    const size = (g) => g.done.length + g.prog.length;
    const order = [...groups.entries()].sort((a, b) => b[1].done.length - a[1].done.length || size(b[1]) - size(a[1]) || a[0].localeCompare(b[0]));
    order.forEach(([p, g], i) => {
      if (i) L.push("");
      L.push("Project Name: " + p);
      if (g.done.length) { L.push("  Complete (" + g.done.length + ")"); for (const t of g.done.slice().sort(byName)) L.push("    · " + t.name + linkPart(t.fileLinks)); }
      // left in progress: carried on tomorrow
      if (g.prog.length) { L.push("  In Progress (" + g.prog.length + ")"); for (const t of g.prog.slice().sort(byName)) L.push("    · " + t.name + linkPart(t.fileLinks)); }
    });
    return L.join("\n");
  }
  // For Slack's API: <url|label> links stay links, a plain address becomes <url>, any other & < > is
  // escaped (Slack's rule), and the leading spaces stay (non-breaking) so the
  // indents look the same as a pasted message.
  const LINK_RE = /<(https?:\/\/[^|>\s]+)\|([^>]+)>|(https?:\/\/[^\s"“”<>,]+)/g;
  const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  function forSlack(text) {
    return String(text || "").split("\n").map((line) => {
      let out = "", last = 0;
      for (const m of line.matchAll(LINK_RE)) {
        out += esc(line.slice(last, m.index)) + (m[3] ? "<" + m[3] + ">" : "<" + m[1] + "|" + esc(m[2]).replace(/\|/g, "¦") + ">");
        last = m.index + m[0].length;
      }
      out += esc(line.slice(last));
      return out.replace(/^ +/, (sp) => " ".repeat(sp.length));
    }).join("\n");
  }
  g.PcmDailyUpdate = { build, forSlack, isExtra, projectName };
})(globalThis);
