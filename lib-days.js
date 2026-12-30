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
  const api = { withSlack, namedDay, festivals, greetingOn, isCheckOut, ringAt, wrapUpAt };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  g.PcmDays = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
