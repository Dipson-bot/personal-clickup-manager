// Ranky's PC commands with a condition ("once my download is done, close everything and shut down my PC").
// The Tracker sends such a sentence here; it becomes { acts, when, plus }: only commands and conditions from the fixed
// lists below. Common sentences are read by rules, others by the AI, and clean() checks both the same way.
// Nothing is done here: the Tracker repeats the plan, waits for a yes, watches for the condition and counts down.
(() => {
  "use strict";
  const DAY = 86400000;
  const ACTS = ["lock", "sleep", "mute", "unmute", "volup", "voldown", "open", "closeall", "shutdown", "restart", "signout"];
  const LAST = ["lock", "sleep", "shutdown", "restart", "signout"]; // one of these, after everything else
  const KINDS = ["now", "time", "timer", "task", "download", "closed", "release"];
  const PC = "(?:pc|computer|laptop|machine|system|desktop|mac)";
  const MY = "(?:my |the |this )?";
  const R = (s) => new RegExp("^(?:" + s.replace(/PC/g, PC).replace(/MY/g, MY) + ")$");
  const WORDS = [
    ["closeall", R("(?:close|quit|exit|shut)(?: down)? (?:all|everything|every app|every window)(?: of)?(?: (?:my |the )?(?:open )?(?:apps?|programs?|windows?|stuffs?|things?|applications?|tabs and apps))?")],
    ["shutdown", R("(?:shut ?down|turn off|power off|switch off)(?: MYPC| it| everything)?|(?:shut|turn|power|switch) (?:MYPC|it|everything) (?:down|off)")],
    ["restart", R("(?:restart|reboot)(?: MYPC| it)?")],
    ["signout", R("(?:sign|log) (?:me )?(?:out|off)(?: of MYPC)?")],
    ["lock", R("lock(?: MY(?:PC|screen)| it| up)?")],
    ["sleep", R("(?:go to )?sleep|(?:put|send) (?:MYPC|it) to sleep|(?:sleep|suspend|hibernate) (?:MYPC|it)")],
    ["unmute", R("unmute(?: MY(?:PC|sound|volume)| it)?")],
    ["mute", R("mute(?: MY(?:PC|sound|volume)| it)?")],
    ["volup", R("(?:turn |make )?MY(?:volume|sound) (?:up|louder)|turn (?:it |up MY)?(?:up|volume|sound)|increase MYvolume")],
    ["voldown", R("(?:turn |make )?MY(?:volume|sound) (?:down|quieter)|turn (?:it down|down MY(?:volume|sound))|(?:decrease|lower) MYvolume")],
  ];
  const NUM = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, ten: 10, fifteen: 15, twenty: 20, thirty: 30, "forty five": 45, "half an": 0.5 };
  const N = "(\\d+(?:\\.\\d+)?|half an|forty five|an?|one|two|three|four|five|six|ten|fifteen|twenty|thirty) ?(m|mins?|minutes?|h|hrs?|hours?)";
  const mins = (n, u) => Math.round((NUM[n] != null ? NUM[n] : Number(n)) * (/^h/.test(u) ? 60 : 1));
  const ONCE = "(?:once|when|whenever|after|as soon as)";
  const EVENTS = [
    ["timer", "(?:(?:my |the )?(?:timer|tracking) (?:stops|ends|finishes|is (?:stopped|off|done))|i stop (?:my |the )?(?:timer|tracking))"],
    ["task", "(?:(?:this|my|the) (?:current )?task (?:is )?(?:marked )?(?:as )?(?:done|completed?|completes|finished|finishes)|i(?:'m| am)? (?:done with|finish|complete) (?:this|my|the) (?:current )?task)"],
    ["download", "(?:all )?(?:my |the |this )?downloads? (?:is |are |has |have )?(?:fully )?(?:done|finish(?:es|ed)?|complete[sd]?)"],
    ["release", "(?:the |this |a )?(?:new )?(?:release|version|update) (?:is |has been |gets )?(?:fully |completely )?(?:done|out|published|released|finished|live|completed?)"],
    ["closed", "(?:(?:i )?(?:close|quit|exit) ([a-z0-9][a-z0-9 .+-]{1,29})|([a-z0-9][a-z0-9 .+-]{1,29}?) (?:is closed|closes|has closed|quits|exits))"],
  ];
  const norm = (q) => String(q || "").toLowerCase().replace(/[’‘]/g, "'").replace(/\b([ap])\.m\b\.?/g, "$1m").replace(/[^\w\s.:,;'+-]/g, " ").replace(/[.;]+(?=\s|$)/g, " , ").replace(/\s+/g, " ").trim();

  // the next time the clock shows h:mm; without am / pm the nearer of the two
  function clock(h, m, half, now) {
    if (h > 23 || m > 59 || (half && (h < 1 || h > 12))) return 0;
    const at = (hour) => { const d = new Date(now); d.setHours(hour, m, 0, 0); if (d.getTime() <= now) d.setDate(d.getDate() + 1); return d.getTime(); };
    if (half) return at(h % 12 + (half === "pm" ? 12 : 0));
    return h >= 1 && h <= 12 ? Math.min(at(h % 12), at(h % 12 + 12)) : at(h);
  }
  // The only way a plan leaves this file: everything in it is from the fixed lists, else null.
  function clean(p, now) {
    if (!p || typeof p !== "object" || !Array.isArray(p.acts) || !p.when || !KINDS.includes(p.when.k)) return null;
    const acts = [];
    for (const a of p.acts) {
      const act = String((a && a.act) || ""), arg = act === "open" ? String(a.arg || "").toLowerCase().trim() : "";
      if (!ACTS.includes(act) || (act === "open" && !/^[a-z0-9][a-z0-9 .+-]{1,39}$/.test(arg))) return null;
      if (!acts.some((x) => x.act === act && x.arg === arg)) acts.push({ act, arg });
    }
    if (!acts.length || acts.length > 4 || acts.filter((a) => LAST.includes(a.act)).length > 1) return null;
    acts.sort((a, b) => (LAST.includes(a.act) ? 2 : a.act === "closeall" ? 1 : 0) - (LAST.includes(b.act) ? 2 : b.act === "closeall" ? 1 : 0));
    const when = { k: p.when.k }, plus = Math.round(Number(p.plus) || 0);
    if (plus < 0 || plus > 240) return null;
    if (when.k === "time") { when.at = Math.round(Number(p.when.at)); if (!(when.at > now && when.at <= now + DAY)) return null; }
    if (when.k === "closed") { when.app = String(p.when.app || "").toLowerCase().trim(); if (!/^[a-z0-9][a-z0-9 .+-]{1,29}$/.test(when.app)) return null; }
    return { acts, when, plus: when.k === "now" || when.k === "time" ? 0 : plus };
  }
  function actsOf(t) {
    const out = [];
    for (let s of t.split(/\s*,\s*|\s+(?:and then|and|then)\s+|^(?:and|then)\s+|\s+(?:and|then)$/)) {
      s = s.replace(/^(?:(?:please|hey|hi|ok|okay|ranky|can you|could you|just|also|then|and|now) )+/, "").replace(/(?: (?:please|for me|too|now|ranky|then))+$/, "").trim();
      if (!s || /^(?:please|ranky|hey|hi|ok|okay|hey ranky|hi ranky|then|and)$/.test(s)) continue;
      const w = WORDS.find((x) => x[1].test(s)), o = w || /\b(?:timer|task|tracking|tracker|break|meeting|day|work|next|report|focus)\b/.test(s) ? null : s.match(/^(?:open|launch) (?:up )?(?:my |the )?([a-z0-9][a-z0-9 .+-]{1,39})$/);
      if (!w && !o) return null; // a word that isn't understood: not for the rules
      out.push(w ? { act: w[0] } : { act: "open", arg: o[1] });
    }
    return out;
  }
  // The rules: null unless every word of the sentence is accounted for.
  function local(q, now) {
    const t = norm(q);
    const take = (re, f) => { const m = t.match(re); if (!m) return null; const w = f(m), acts = w && actsOf((t.slice(0, m.index) + " , " + t.slice(m.index + m[0].length)).trim()); return acts && acts.length ? clean({ acts, when: w.when, plus: w.plus }, now) : null; };
    for (const [k, re] of EVENTS) {
      const w = (m, i) => ({ when: { k, app: k === "closed" ? (m[i] || m[i + 1] || "").replace(/^(?:my|the) /, "") : undefined } });
      const p = take(new RegExp("\\b" + N + " after " + re + "(?= |$)"), (m) => ({ ...w(m, 3), plus: mins(m[1], m[2]) }))
        || take(new RegExp("\\b" + ONCE + " " + re + "(?= ,| ?,| |$)"), (m) => w(m, 1));
      if (p) return p;
    }
    return take(new RegExp("\\b(?:in|after) " + N + "(?: from now)?\\b"), (m) => ({ when: { k: "time", at: now + mins(m[1], m[2]) * 60000 } }))
      || take(/\bat (\d{1,2})(?::(\d\d))? ?(am|pm)?\b(?! ?(?:m|h|min|hour))/, (m) => ({ when: { k: "time", at: clock(Number(m[1]), Number(m[2] || 0), m[3], now) } }))
      || take(/\bat (noon|midnight)\b/, (m) => ({ when: { k: "time", at: clock(12, 0, m[1] === "noon" ? "pm" : "am", now) } }))
      || (() => { const acts = actsOf(t); return acts && acts.length > 1 ? clean({ acts, when: { k: "now" } }, now) : null; })(); // "mute and lock my pc"
  }
  const WAITS = /\b(once|when|whenever|after|before|until|till|unless|if|as soon as|later|tonight|tomorrow|in (?:\d|an?\b|one|two|three|five|ten|fifteen|twenty|thirty|half)|at (?:\d|noon|midnight)|by \d)/;
  const VERB = /\b(shut|turn|power|switch|restart|reboot|sign|log|lock|sleep|suspend|hibernate|close|quit|exit|mute|unmute|volume|sound|louder|quieter|open|launch|kill)\b/;
  const STRONG = new RegExp("\\b(shut ?down|(?:shut|turn|power|switch) (?:off|down)|(?:shut|turn|power|switch) (?:it|everything|" + MY + PC + ") (?:off|down)|restart|reboot|(?:sign|log) (?:me )?(?:out|off)|hibernate|(?:lock|sleep|suspend)\\b.*\\b" + PC + "|" + PC + "\\b.*\\bsleep|(?:close|quit) (?:all|every))\\b");
  const ASKS = /^(?:when|what|how|why|who|which|where) (?:is|are|was|were|do|does|did|will|would|should|can|could|to|time|happens|much|many)\b|^(?:is|are|do|does|did|was|were|should|what|how|why|who|which|where)\b/;
  const SURE = new RegExp("\\b(" + PC + "|everything|screen|apps?|programs?|windows|me (?:out|off))\\b"); // surely about this computer, not "turn off the ads when…"
  // worth a closer look? A question about something is not
  const maybe = (q) => { const t = norm(q).replace(/^(?:(?:hey|hi|ok|okay|ranky|please|,) ?)+/, ""); return !ASKS.test(t) && VERB.test(t) && (WAITS.test(t) || STRONG.test(t)); };

  const SCHEMA = { type: "object", required: ["acts", "when", "other"], properties: {
    acts: { type: "array", items: { type: "object", required: ["act"], properties: { act: { type: "string", enum: ACTS }, app: { type: "string" } } } },
    when: { type: "string", enum: KINDS.concat("other") }, time: { type: "string" }, minutes: { type: "number" }, app: { type: "string" }, other: { type: "boolean" } } };
  const SYSTEM = "You turn one sentence into a computer command as JSON. You never carry anything out. Reply ONLY with JSON:\n" +
    "{\"acts\": [{\"act\": \"...\", \"app\": \"\"}], \"when\": \"...\", \"time\": \"\", \"minutes\": 0, \"app\": \"\", \"other\": false}\n" +
    "act is one of: lock (the screen), sleep, mute, unmute, volup, voldown, open (app = the app or website), closeall (close all apps), shutdown, restart, signout.\n" +
    "when is one of: now (no condition), time (a time of day: put it in time as 24-hour HH:MM; or a wait: put the minutes in minutes and leave time empty), " +
    "timer (the user's work timer stops), task (the task being worked on is completed), download (downloads finish), closed (a program is closed: its name in app), " +
    "release (a new version / release / update of the extension is out), other (any other condition, including one you are not sure about).\n" +
    "For timer, task, download, closed and release, minutes = how many minutes to wait after it happens, else 0.\n" +
    "acts is [] when the sentence is a question, is not about controlling the computer, or says NOT to do it. " +
    "other is true when the sentence also asks for something that is not in the act list. Never drop or change a condition: if it doesn't fit, use other.";
  // the AI's answer -> { plan } | { no: "cond" | "more" } | null (not a PC command at all)
  function fromAi(text, now) {
    let j = null; try { j = JSON.parse((String(text).match(/\{[\s\S]*\}/) || [""])[0]); } catch (e) {}
    if (!j || !Array.isArray(j.acts)) return { no: "cond" };
    if (!j.acts.length) return null;
    if (j.other === true) return { no: "more" };
    const min = Number(j.minutes) || 0, when = { k: j.when };
    if (j.when === "time") { const m = String(j.time || "").match(/^(\d{1,2}):(\d\d)$/); when.at = m ? clock(Number(m[1]), Number(m[2]), Number(m[1]) >= 1 && Number(m[1]) <= 12 ? (Number(m[1]) === 12 ? "pm" : "am") : "", now) : min > 0 ? now + min * 60000 : 0; }
    if (j.when === "closed") when.app = j.app;
    const plan = clean({ acts: j.acts.map((a) => ({ act: a && a.act, arg: a && a.app })), when, plus: j.when === "time" ? 0 : min }, now);
    return plan ? { plan } : { no: "cond" };
  }
  const CAN = "I can wait for a time (\"in 30 minutes\", \"at 6 pm\"), your timer stopping, your current task being completed, a download finishing, a program closing, or a new version of this extension coming out.";
  const NO = {
    cond: "I'm not sure when you want that, so I've set nothing. " + CAN,
    more: "Part of that isn't something I can do on your computer, so I've set nothing. I can lock, sleep, change the volume, open an app, close all apps, sign out, restart or shut down.",
  };
  // askAi(system, question, schema) -> text, "" when there is no AI. Resolves { plan } | { text } | null = an ordinary question
  async function understand(q, now, askAi) {
    const plan = local(q, now);
    if (plan) return { plan };
    if (!maybe(q)) return null;
    const strong = STRONG.test(norm(q)) && SURE.test(norm(q)), d = new Date(now);
    const text = await askAi(SYSTEM, "Now it is " + String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0") + ".\nSentence: " + JSON.stringify(String(q).slice(0, 400)), SCHEMA).catch(() => "");
    if (!text) return strong ? { text: NO.cond } : null;
    const r = fromAi(text, Date.now());
    if (r && r.plan) return r;
    // never left to the chat's AI, which could say "okay, I will" to something nobody is going to do
    return strong ? { text: r ? NO[r.no] : "Okay, I'm not doing anything to your computer." } : null;
  }
  globalThis.PcmPcPlan = { understand, local, maybe, clean, fromAi, clock };
})();
