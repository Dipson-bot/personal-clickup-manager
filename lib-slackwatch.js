// Ranky watching Slack: how important a message looks, whether it is about the task being worked
// on, and the "what did I miss" list. Pure (no chrome.*, no storage): background.js keeps the feed
// (storage rankyFeed), pet.js shows it. Tested in dev-tools/t_slackwatch.js.
(() => {
  "use strict";
  // Each rule: words that make a message matter, how much, and the reason shown with it.
  const RULES = [
    [/\b(urgent|asap|immediately|right away|emergency|critical|high priority)\b/i, 3, "urgent"],
    [/\b(do not|don'?t|stop|hold off|on hold|pause|wait before|revert|roll ?back|cancel|undo)\b/i, 3, "stop or hold"],
    [/\b(site|website|page|form|checkout|server)\b[^.?!\n]{0,40}\b(down|broken|not working|crash(ed)?|error|blank)\b|\b(is down|went down|not loading|500 error|404)\b/i, 3, "something broken"],
    [/\b(deadline|due (today|tomorrow)|by (today|tomorrow|eod|end of (the )?day|monday|tuesday|wednesday|thursday|friday)|before (noon|lunch|eod)|(needed|need it|needs to be done|finish(ed)?|done|ready|live) today)\b/i, 2, "deadline"],
    [/\b(client (message|response|says|said|wants|asked|feedback|complain\w*)|complain\w*|unhappy|not happy|escalat\w*)\b/i, 2, "from the client"],
    [/\b(approve[ds]?|approval|sign[- ]?off|go live|publish|launch)\b/i, 1, "approval or launch"],
    [/\?\s*$|\b(can you|could you|please (check|look|confirm|update|fix|send))\b/i, 1, "asks for something"],
  ];
  const key = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
  // { score, why: [...] }. ctx: { kind: "dm" | "client" | "team", tagged: "you" | "channel" | "" }
  function score(text, ctx) {
    const t = String(text || "");
    let s = 0;
    const why = [];
    for (const [re, n, label] of RULES) if (re.test(t)) { s += n; why.push(label); }
    const c = ctx || {};
    if (c.tagged === "you") { s += 3; why.push("tags you"); }
    else if (c.tagged === "channel") { s += 1; why.push("@channel"); }
    if (c.kind === "dm") { s += 2; why.push("to you"); }
    if (t.trim().length < 12 && s < 3) s = 0; // "ok", "thanks 👍": never important
    return { score: s, why };
  }
  const IMPORTANT = 3;
  // Is this message about what I'm working on? Same client (its list / channel), or the task's
  // site or a distinctive word of its name in the text.
  function relatedTo(item, work) {
    if (!item || !work) return false;
    const ck = key(work.client);
    const ik = key(item.client);
    if (ck.length >= 3 && ik.length >= 3 && (ik === ck || ik.startsWith(ck) || ck.startsWith(ik))) return true;
    if (ck.length >= 5 && key(item.channel).includes(ck.slice(0, 6))) return true;
    const t = String(item.text || "").toLowerCase();
    if (work.site && t.includes(String(work.site).toLowerCase().replace(/^https?:\/\/(www\.)?/, "").replace(/\/.*$/, ""))) return true;
    return false;
  }
  // The catch-up: messages since `since`, important ones first. { total, important: [...], rest, byKind }
  function missed(items, since, now) {
    const list = (items || []).filter((x) => x && Number(x.at) > Number(since || 0) && Number(x.at) <= (now || Date.now()));
    const imp = list.filter((x) => Number(x.score) >= IMPORTANT).sort((a, b) => b.score - a.score || b.at - a.at);
    const byKind = { dm: 0, client: 0, team: 0 };
    for (const x of list) byKind[x.kind] = (byKind[x.kind] || 0) + 1;
    return { total: list.length, important: imp, rest: list.length - imp.length, byKind };
  }
  // A team's own channels: "team-a", "team_a_updates", "teama"; Global -> "global-team"... (never "general").
  function teamChannel(name, team) {
    const w = String(name || "").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean), t = key(team);
    if (!w.length || !t) return false;
    for (let i = 0; i < w.length; i++) {
      if (w[i] === "team" + t || w[i] === t + "team") return true;
      if (w[i] === "team" && w[i + 1] === t) return true;
      if (w[i] === t && w[i + 1] === "team") return true;
    }
    return false;
  }
  // A followed message (Slack tab › Follow) and a new one in the same channel: about the same thing when they
  // share at least 3 distinctive words (5+ letters, not everyday words) - "weekly delivery thursday" yes, "please team" no.
  const COMMON = new Set("about after again also because before being could every first from have here into just like make many more most much need only other over please really should since some still than thank thanks that their them then there these they thing think this those through today tomorrow under until using very want what when where which while will with would your yours hello everyone guys team".split(" "));
  const words = (t) => new Set(String(t || "").toLowerCase().replace(/<[^>]*>/g, " ").match(/[a-z]{5,}/g)?.filter((w) => !COMMON.has(w)) || []);
  function sameTopic(text, followed) {
    const a = words(text), b = words(followed);
    let n = 0;
    for (const w of a) if (b.has(w) && ++n >= 3) return true;
    return false;
  }
  globalThis.PcmSlackWatch = { score, relatedTo, missed, teamChannel, sameTopic, IMPORTANT, key };
})();
