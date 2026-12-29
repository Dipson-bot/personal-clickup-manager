// Ranky's commands in plain words, shared by the sidebar chat (pet.js), the desktop chat and "Hi Ranky"
// (background.js runs them). Pure functions, so the rules are testable.
(function (g) {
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
    s = String(s || "").toLowerCase();
    const m = s.match(/\b(?:at|by)\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b|\b(?:at|by)\s+(\d{1,2}):(\d{2})\b/);
    if (!m) return 0;
    let h = Number(m[1] || m[4]), min = Number(m[2] || m[5] || 0);
    if (m[3] === "pm" && h < 12) h += 12;
    if (m[3] === "am" && h === 12) h = 0;
    if (h > 23 || min > 59) return 0;
    const d = new Date(now); d.setHours(h, min, 0, 0);
    // only a "tomorrow" that belongs to the time: "at 5pm to prepare tomorrow's report" is today
    if (/\btomorrow(?: (?:morning|afternoon|evening|night))?,? (?:at|by) \d|\b(?:at|by) \d{1,2}(?::\d{2})? ?(?:am|pm)?,? tomorrow\b(?!')|\b(?:remind|tell|ping|wake|notify) me tomorrow\b(?!')|^\W*tomorrow\b(?!')/.test(s)) { d.setDate(d.getDate() + 1); return d.getTime(); }
    // "5:30" said in the afternoon is this afternoon, not tomorrow morning ("05:30" and a named day stay as said)
    if (!m[3] && !/^0/.test(m[4]) && !/\b(morning|(mon|tues|wednes|thurs|fri|satur|sun)day)\b/.test(s) && h >= 1 && h < 12 && d.getTime() <= now && d.getTime() + 12 * 3600000 > now) d.setHours(h + 12);
    if (d.getTime() <= now) d.setDate(d.getDate() + 1);
    return d.getTime();
  }
  // A request -> { act, when?, who?, about? } or null.
  //   act: stopnow | stop | complete | autoest | cancel | follow
  //   when: { scope: "today", ms } (its time today reaches ms) | { scope: "clock", atMs } (a time of day / from now)
  const LATER = /\b(once|when|whenever|after|before|until|till|unless|if|as soon as)\b/;
  function parseCmd(q, now) {
    const s = String(q || "").toLowerCase().replace(/[’']/g, "'");
    if (/\bhow (do|can|to)\b/.test(s)) return null; // a how-to question, not a request
    if (/\b(follow|keep (notes|track|an eye)|take notes|notes? (on|of|for)|track (the )?updates|follow ?-?up)\b/.test(s) && /\b(message|msg|post|announcement|thread|sent|said|from|by)\b/.test(s)) {
      const w = s.match(/\b(?:sent by|posted by|from|by)\s+([a-z][a-z.-]+(?:\s+(?!about|on|in|regarding|today|yesterday)[a-z][a-z.-]+)?)/);
      const about = s.replace(/\b(can you|could you|please|keep|notes?|track|follow(\s*-?up)?|of|on|for|the|this|that|a|an|message|msg|post|sent|by|from|about|regarding|ranky|me|updates?|an eye|take)\b/g, " ").replace(w ? w[1] : "\u0000", " ").replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter((x) => x.length >= 4);
      return { act: "follow", who: w ? w[1].trim() : "", about };
    }
    const sl = s.trim().match(/^\/(stopat|doneat|completeat)\b\s*(.*)$/); // the console's commands typed in the chat
    if (sl) {
      if (/^(off|clear|cancel)\b/.test(sl[2])) return { act: "cancel", slash: 1 };
      const at = /^\d{1,2}(:\d{2})?\s*(am|pm)\b/.test(sl[2]) ? clockOf("at " + sl[2], now) : 0, d = at ? 0 : durOf(sl[2]) || (/^(\d{1,2}):(\d{2})$/.test(sl[2].trim()) ? (Number(RegExp.$1) * 60 + Number(RegExp.$2)) * 60000 : 0);
      if (!at && !d) return sl[2].trim() ? null : { act: "ask", slash: 1 }; // "/stopat list", "… daily": the console's own words
      return { act: sl[1] === "stopat" ? "stop" : "complete", slash: 1, when: at ? { scope: "clock", atMs: at } : { scope: "today", ms: d } };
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
    if (!timer && !(when && /^\s*(please )?(stop|pause) (at|when|after)\b/.test(s)) && !/\bstop (it|this|tracking|the task|my task)\b/.test(s)) return null; // "stop at 1h 10m" is about the timer too
    if (!when && LATER.test(s)) return { act: "wait" }; // "stop my timer once the release is done" is not now
    return when ? { act: "stop", when } : { act: "stopnow" };
  }

  // Everyday requests: start / complete a task, the next task, a reminder, open or search something, and yes / no
  // to a question Ranky asked. -> { act, name?, text?, atMs?, target?, q? } or null (then Ranky answers it as a question).
  const SITES = { youtube: "https://www.youtube.com", gmail: "https://mail.google.com", mail: "https://mail.google.com", google: "https://www.google.com",
    drive: "https://drive.google.com", "google drive": "https://drive.google.com", docs: "https://docs.google.com", "google docs": "https://docs.google.com",
    sheets: "https://sheets.google.com", "google sheets": "https://sheets.google.com", "google calendar": "https://calendar.google.com",
    "search console": "https://search.google.com/search-console", analytics: "https://analytics.google.com", "google analytics": "https://analytics.google.com",
    chatgpt: "https://chatgpt.com", github: "https://github.com", facebook: "https://www.facebook.com", linkedin: "https://www.linkedin.com", clickup: "https://app.clickup.com", slack: "https://app.slack.com" };
  const PAGES = { dashboard: "dashboard", home: "dashboard", insights: "insights", teams: "teams", "slack tab": "slack", "what's next": "whatsnext", "whats next": "whatsnext",
    clients: "clients", reminders: "reminders", sites: "sites", "site monitor": "sites", settings: "general", options: "general", calendar: "calendar", "my calendar": "calendar" };
  function parseAct(q, now) {
    let s = String(q || "").toLowerCase().replace(/[’']/g, "'").replace(/[.!?।]+\s*$/, "").trim();
    s = s.replace(/^(hey |hi |ok |okay )?ranky[, ]*/, "").replace(/^(please |can you |could you |would you |will you )+/, "").replace(/ please$/, "").trim();
    if (/^(yes|yeah|yep|yup|sure|ok|okay|do it|go ahead|go for it|confirm|please do|हो|हुन्छ|हुन्छन्|ho|hunchha|haan|ha)$/.test(s)) return { act: "yes" };
    if (/^(no|nope|nah|cancel|don't|do not|never mind|leave it|होइन|पर्दैन|नाई|hoina|pardaina)$/.test(s)) return { act: "no" };
    if (/\bhow (do|can|to|does)\b|^(what|why|when|who|where|which|is|are|does|do)\b/.test(s)) return null; // a question, not a request
    if (/\bremind me\b/.test(s)) {
      const atMs = clockOf(s, now) || (durOf(s) && /\b(in|after)\b/.test(s) ? now + durOf(s) : 0);
      const text = (s.match(/\bremind me\b.*?\b(?:to|about|that|of)\s+(.+)/) || [])[1] || s.replace(/\bremind me\b/, "");
      return { act: "remind", atMs, text: text.replace(/\b(?:at|by)\s+\d{1,2}(?::\d{2})?\s*(?:am|pm)?\b|\b(?:in|after)\s+(?:\d+(?:\.\d+)?\s*(?:hours?|hrs|hr|h|minutes?|mins?|m)\b\s*)+|\b(?:in )?half an hour\b|\bin an hour\b/g, " ").replace(/\s+/g, " ").trim() };
    }
    if (/^(start|begin|resume|pick up|work on|complete|finish|close|mark)\b/.test(s) && (/\b(once|when|whenever|until|unless|as soon as)\b/.test(s) || (/\bnext\b/.test(s) && LATER.test(s))) && !durOf(s) && !clockOf(s, now)) return { act: "wait" };
    if (/^(start|begin|pick up|work on)\b.*\bnext\b/.test(s)) return { act: "next" };
    let m = s.match(/^(?:start|begin|resume)\s+(?:working on |work on |tracking |the timer (?:on|for) |my timer (?:on|for) |a timer (?:on|for) |timer (?:on|for) )?(.+)$/);
    if (m) { const n = m[1].replace(/^(the |my )?(task|timer|tracking|it|that|this)( task)?$/, "").replace(/^(the |my )?task (called |named )?/, "").replace(/^(the|my) /, "").replace(/ task$/, "").replace(/["“”]/g, "").trim(); return { act: "start", name: n }; }
    m = s.match(/^(?:complete|finish|close)\s+(.*)$/) || s.match(/^mark\s+(.*?)\s+(?:as )?(?:done|complete|completed|finished)$/);
    if (m && !durOf(s) && !clockOf(s, now)) { const n = m[1].replace(/^(the |my )?(task|it|that|this|current task|this task|my task)( task)?$/, "").replace(/^(the |my )?task (called |named )?/, "").replace(/^(the|my) /, "").replace(/ task$/, "").replace(/["“”]/g, "").trim(); return { act: "done", name: n }; }
    m = s.match(/^(?:search google for|search the web for|search for|look up|google|search)\s+(?:for\s+)?(.+)$/);
    if (m) return { act: "search", q: m[1].trim() };
    m = s.match(/^(?:open|go to|show me|show|launch|take me to)\s+(?:the |my )?(.+?)(?:\s+(?:page|tab|site|website|app))?$/);
    if (m) {
      const k = m[1].trim();
      if (/\b(tab|page)$/.test(s) && (k === "slack" || k === "clickup")) return { act: "open", target: "page", page: k === "slack" ? "slack" : "dashboard" }; // the extension's own tab
      if (PAGES[k]) return { act: "open", target: "page", page: PAGES[k] };
      if (SITES[k]) return { act: "open", target: "url", url: SITES[k] };
      if (/^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}(\/\S*)?$/.test(k)) return { act: "open", target: "url", url: "https://" + k };
      return { act: "open", target: "task", name: k.replace(/^(the |my )?task (called |named )?/, "").replace(/^(the|my) /, "").replace(/ task$/, "") };
    }
    return null;
  }
  // The best match for a spoken / typed task name in a list of tasks ({ id, name }), or null.
  function findTask(all, name) {
    const q = String(name || "").toLowerCase().trim();
    if (!q) return null;
    const ex = all.find((t) => String(t.name || "").toLowerCase() === q) || all.find((t) => String(t.name || "").toLowerCase().includes(q));
    if (ex) return ex;
    const words = q.match(/[a-z0-9\u0900-\u097f]{3,}/g) || [];
    let best = null, bestN = 0;
    for (const t of all) {
      const n0 = String(t.name || "").toLowerCase(), n = words.filter((w) => !/^(the|and|for|task|with|from|this|that)$/.test(w) && n0.includes(w)).length;
      if (n > bestN) { best = t; bestN = n; }
    }
    return bestN >= Math.min(2, words.length) ? best : null;
  }
  // "what time is it in Nepal?", "date in Sydney", "what time is it?" -> the answer from this computer's clock and the place's
  // real time zone (an AI guesses times wrong); "" when it isn't a time / date question
  const COUNTRY = { nepal: "Asia/Kathmandu", kathmandu: "Asia/Kathmandu", katmandu: "Asia/Kathmandu", pokhara: "Asia/Kathmandu", delhi: "Asia/Kolkata", "new delhi": "Asia/Kolkata", mumbai: "Asia/Kolkata", bangalore: "Asia/Kolkata", kolkata: "Asia/Kolkata",
    "ho chi minh city": "Asia/Ho_Chi_Minh", "new york": "America/New_York", "los angeles": "America/Los_Angeles", "san francisco": "America/Los_Angeles", washington: "America/New_York", texas: "America/Chicago", california: "America/Los_Angeles", florida: "America/New_York", india: "Asia/Kolkata", bangladesh: "Asia/Dhaka", pakistan: "Asia/Karachi", "sri lanka": "Asia/Colombo", bhutan: "Asia/Thimphu",
    china: "Asia/Shanghai", japan: "Asia/Tokyo", korea: "Asia/Seoul", "south korea": "Asia/Seoul", singapore: "Asia/Singapore", malaysia: "Asia/Kuala_Lumpur", thailand: "Asia/Bangkok",
    vietnam: "Asia/Ho_Chi_Minh", philippines: "Asia/Manila", indonesia: "Asia/Jakarta", "hong kong": "Asia/Hong_Kong", taiwan: "Asia/Taipei", uae: "Asia/Dubai", dubai: "Asia/Dubai",
    "united arab emirates": "Asia/Dubai", qatar: "Asia/Qatar", "saudi arabia": "Asia/Riyadh", israel: "Asia/Jerusalem", turkey: "Europe/Istanbul", russia: "Europe/Moscow",
    uk: "Europe/London", "united kingdom": "Europe/London", england: "Europe/London", britain: "Europe/London", ireland: "Europe/Dublin", france: "Europe/Paris", germany: "Europe/Berlin",
    spain: "Europe/Madrid", italy: "Europe/Rome", netherlands: "Europe/Amsterdam", switzerland: "Europe/Zurich", sweden: "Europe/Stockholm", norway: "Europe/Oslo", poland: "Europe/Warsaw",
    portugal: "Europe/Lisbon", greece: "Europe/Athens", egypt: "Africa/Cairo", "south africa": "Africa/Johannesburg", nigeria: "Africa/Lagos", kenya: "Africa/Nairobi",
    canada: "America/Toronto", mexico: "America/Mexico_City", brazil: "America/Sao_Paulo", argentina: "America/Argentina/Buenos_Aires", australia: "Australia/Sydney", "new zealand": "Pacific/Auckland",
    utc: "UTC", gmt: "UTC", "eastern time": "America/New_York", est: "America/New_York", edt: "America/New_York", "central time": "America/Chicago", cst: "America/Chicago", cdt: "America/Chicago",
    "mountain time": "America/Denver", mst: "America/Denver", "pacific time": "America/Los_Angeles", pst: "America/Los_Angeles", pdt: "America/Los_Angeles" };
  const US = ["America/New_York", "America/Chicago", "America/Denver", "America/Los_Angeles"];
  function zoneOf(place) {
    const p = String(place || "").toLowerCase().replace(/^the /, "").replace(/[^a-z ]+/g, " ").replace(/\s+/g, " ").trim();
    if (!p) return null;
    if (/^(us|usa|america|united states|the us|the usa|united states of america)$/.test(p)) return US;
    if (COUNTRY[p]) return [COUNTRY[p]];
    let all = []; try { all = Intl.supportedValuesOf("timeZone"); } catch (e) {}
    const z = all.find((x) => x.split("/").pop().replace(/_/g, " ").toLowerCase() === p);
    return z ? [z] : null;
  }
  function timeAnswer(q, now) {
    const s = String(q || "").toLowerCase().replace(/[’']/g, "'").replace(/[?.!]+/g, " ").replace(/\s+/g, " ").trim();
    // only a plain "what time is it" or the time word followed straight by in / at / of <place> ("time estimate for this task" isn't one)
    const t = s.replace(/^(hey |hi |ok |okay )?(ranky,? )?(please |can you tell me |could you tell me |tell me |do you know )*/, "").replace(/ please$/, "");
    const LEAD = "(?:what(?:'s|s| is)? (?:the )?(?:current |local |exact )?|the (?:current |local )?|current |local )?";
    const tm = t.match(new RegExp("^" + LEAD + "time(?: is it| now| right now)?(?:\\s+(?:is it\\s+)?(?:in|at|of|for)\\s+([a-z][a-z .-]*?))?(?:\\s+(?:right now|now|currently|at the moment))?$"))
      || t.match(/^what time is it(?:\s+(?:in|at|for)\s+([a-z][a-z .-]*?))?(?:\s+(?:right now|now|currently))?$/);
    const dm = !tm && t.match(/^(?:what(?:'s|s| is)? (?:the |today's )?(?:date|day)(?: today| is it| is it today)?|today's date|what day is (?:it|today))(?:\s+(?:in|at)\s+([a-z][a-z .-]*?))?(?:\s+(?:today|now))?$/);
    const isTime = !!tm, isDate = !!dm;
    if (!isTime && !isDate) return "";
    const place = ((tm || dm)[1] || "").trim();
    const opt = isTime ? { hour: "numeric", minute: "2-digit", weekday: "long", day: "numeric", month: "long" } : { weekday: "long", day: "numeric", month: "long", year: "numeric" };
    const fmt = (tz) => { const o = tz ? { ...opt, timeZone: tz } : opt; const off = tz ? new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: "shortOffset" }).formatToParts(now).find((x) => x.type === "timeZoneName") : null;
      return new Date(now).toLocaleString("en-US", o) + (off && isTime ? " (" + off.value.replace("GMT", "UTC") + ")" : ""); };
    if (!place) return (isTime ? "It's " : "Today is ") + fmt(null) + " here.";
    const zs = zoneOf(place);
    if (!zs) return "I couldn't find the time zone for \"" + place + "\", so I won't guess. Try a country or a big city, for example \"time in Kathmandu\".";
    const name = /^(us|usa|america|united states|the us|the usa)$/.test(place) ? "the US" : place.length <= 3 ? place.toUpperCase() : place.replace(/\b[a-z]/g, (c) => c.toUpperCase());
    if (zs.length > 1) return name.charAt(0).toUpperCase() + name.slice(1) + " has several time zones: " + zs.map((z) => z.split("/").pop().replace(/_/g, " ") + " " + fmt(z)).join("; ") + ".";
    return (isTime ? "In " + name + " it's " : "In " + name + " it's ") + fmt(zs[0]) + ".";
  }
  g.PcmRankyCmd = { CANT_WAIT: "I can't wait for that yet, so I've left your timer and tasks as they are. Ask me again when it's time.", durOf, clockOf, parseCmd, parseAct, findTask, timeAnswer, zoneOf };
})(globalThis);
