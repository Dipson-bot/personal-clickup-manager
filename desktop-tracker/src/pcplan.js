// PC commands with a condition: "once my downloads are done, close everything and shut down my PC".
// The extension understands the sentence (lib-pcplan.js) and sends { acts, when, plus }. It is checked again here, repeated
// in fixed words, and only after a "yes" watched for. Then 15 s to change your mind. Not kept over a restart of this app.
const { RISKY, WHAT, YES, NO } = require("./pc.js");
const MIN = 60000, DAY = 1440 * MIN;
const SAYS = { ...WHAT, lock: "lock the computer", sleep: "put the computer to sleep", mute: "mute the sound", unmute: "turn the sound back on", volup: "turn the volume up", voldown: "turn the volume down" };
const KINDS = ["now", "time", "timer", "task", "download", "closed", "release"];
const UNSURE = "I'm not sure what you want me to do there, so I've set nothing.";
// a sentence with a condition, or with more than one command, is never a plain command (pc.js would do it at once)
const LATER = /\b(once|when|whenever|after|before|until|till|unless|if|as soon as|later|tonight|tomorrow|then|and|don't|dont|do not|never)\b|\b(in|at|by) (\d|an?\b|half|noon|midnight|one|two|three|four|five|six|ten|fifteen|twenty|thirty)/;
const CALL_OFF = /\b(cancel|stop|call off|forget|undo|drop)\b.*\b(plan|shut ?down|shutting down|restart|reboot|sign(ing)? out|lock|sleep|closing|pc|computer|laptop)\b|\b(don't|dont|do not)\b.*\b(shut|turn|power|switch|restart|reboot|sign|log|lock|sleep|close|pc|computer)\b/;
const HALT = /\b(stop|cancel|wait|no)\b/;
const plain = (q) => String(q || "").toLowerCase().replace(/\u2019/g, "'").replace(/[^\w\s']/g, " ").replace(/\s+/g, " ").trim();

function clean(p, now) {
  if (!p || typeof p !== "object" || !Array.isArray(p.acts) || p.acts.length < 1 || p.acts.length > 4 || !p.when || !KINDS.includes(p.when.k)) return null;
  const acts = p.acts.map((a) => ({ act: String((a && a.act) || ""), arg: a && a.act === "open" ? String(a.arg || "") : "" }));
  if (acts.some((a, i) => a.act === "open" ? !/^[a-z0-9][a-z0-9 .+-]{1,39}$/.test(a.arg) : !Object.prototype.hasOwnProperty.call(SAYS, a.act) || (["shutdown", "restart", "signout"].includes(a.act) && i < acts.length - 1))) return null; // those end everything: only last
  const when = { k: p.when.k }, plus = Number(p.plus) || 0;
  if (!(plus >= 0 && plus <= 240)) return null;
  if (when.k === "time") { when.at = Number(p.when.at); if (!(when.at > now - MIN && when.at <= now + DAY + MIN)) return null; }
  if (when.k === "closed") { when.app = String(p.when.app || ""); if (!/^[a-z0-9][a-z0-9 .+-]{1,29}$/.test(when.app)) return null; }
  return { acts, when, plus: Math.round(plus) };
}
const clock = (ms) => { const d = new Date(ms), h = d.getHours(); return ((h + 11) % 12 + 1) + ":" + String(d.getMinutes()).padStart(2, "0") + (h < 12 ? " AM" : " PM"); };
const actsText = (p) => p.acts.map((a) => (a.act === "open" ? "open " + a.arg : SAYS[a.act])).join(", then ");
function whenText(p, now) {
  const w = p.when;
  if (w.k === "now") return "";
  if (w.k === "time") return "at " + clock(w.at) + (new Date(w.at).getDate() === new Date(now).getDate() ? "" : " tomorrow");
  const e = { timer: "your timer stops", task: "\u201c" + (p.name || "your task") + "\u201d is completed", download: "no download is running any more", closed: w.app + " is closed", release: "a new version of the extension is out" }[w.k];
  return p.plus ? p.plus + " minute" + (p.plus === 1 ? "" : "s") + " after " + e : "once " + e;
}
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const planText = (p, now) => { const w = whenText(p, now); return w ? cap(w) + ", I'll " + actsText(p) + "." : "I'll " + actsText(p) + "."; };

// how often each condition is looked at, and how long it has to hold
const TIMES = { every: { now: 0, time: 5000, timer: 5000, task: MIN, download: 10000, closed: 20000, release: 3 * MIN }, hold: { now: 0, time: 0, timer: MIN, task: 0, download: 30000, closed: 20000, release: 5 * MIN }, min: MIN, count: 15000, gap: 10000 };
// d: what this computer and ClickUp say (main.js): now(), alive(), running() -> { id, name } | false | null (unknown),
// done(id), parts() -> number | null, open(app) -> bool | null, latest() -> "4.9.9" | "", exec(cmd) -> { ok, say }, say(text)
function make(d, T = TIMES) {
  let asked = null, on = null; // on: the plan being watched { p, at, due (counting down to), left }
  const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
  const risky = (p) => p.acts.some((a) => RISKY[a.act]);
  // What the extension understood -> what Ranky answers.
  async function offer(raw) {
    const p = clean(raw, d.now()), k = p && p.when.k;
    if (!p) return UNSURE;
    if (k === "now" && !risky(p)) { const out = []; for (const a of p.acts) out.push((await d.exec(a)).say); return out.join(" "); }
    if (k === "timer" || k === "task") { const r = d.running(); if (!r) return r === null ? "I can't see your timer just now, so I've set nothing. Try again in a moment." : "No timer is running, so there's nothing to wait for. I've set nothing."; p.id = r.id; p.name = r.name; }
    if (k === "download") { const n = await d.parts(); if (!n) return "I don't see a download running in your Downloads folder, so I've set nothing."; }
    if (k === "closed" && (await d.open(p.when.app)) !== true) return "I don't see " + p.when.app + " open, so I've set nothing.";
    if (k === "release") { p.base = await d.latest(); if (!p.base) return "I can't check for a new version just now, so I've set nothing. Try again in a moment."; }
    asked = { p, at: d.now() };
    return planText(p, d.now()) + (on ? " This replaces the plan you have now." : "") + " Say or type yes to " + (k === "now" ? "confirm." : "set it.");
  }
  const met = async (p) => {
    const w = p.when, r = w.k === "timer" ? d.running() : 0;
    return w.k === "now" ? true : w.k === "time" ? d.now() >= w.at : w.k === "timer" ? (r === null ? null : !r) : w.k === "task" ? d.done(p.id) : w.k === "release" ? d.latest().then((v) => (v ? v !== p.base : null))
      : w.k === "download" ? d.parts().then((n) => (n == null ? null : n === 0)) : d.open(w.app).then((o) => (o == null ? null : !o));
  };
  async function watch(me) {
    const p = me.p, k = p.when.k, drop = (text) => { on = null; d.say(text); }, gone = () => on !== me || !d.alive() && ((on = null), true);
    for (let since = 0; ;) {
      if (gone()) return;
      if (k !== "time" && d.now() - me.at > 12 * 60 * T.min) return drop("I've waited 12 hours, so I've called this off: " + actsText(p) + ".");
      const yes = await Promise.resolve(met(p)).catch(() => null);
      if (gone()) return;
      if (yes === true && k === "time" && d.now() - p.when.at > 10 * T.min) return drop("The computer was asleep at " + clock(p.when.at) + ", so I've called this off: " + actsText(p) + ".");
      if (yes === false) since = 0;
      if (yes === true) { since = since || d.now(); if (d.now() - since >= T.hold[k] + p.plus * T.min) break; }
      await sleep(T.every[k]);
    }
    if (risky(p)) for (;;) {
      me.due = d.now() + T.count;
      d.say(cap(actsText(p)) + " in 15 seconds. Tell me to stop, or right-click me, to cancel.");
      await sleep(T.count / 2); if (gone()) return;
      d.say(cap(actsText(p)) + " in a few seconds. Tell me to stop, or right-click me, to cancel.");
      await sleep(T.count / 2); if (gone()) return;
      if (d.now() - me.due < 2 * T.count) break; // the computer slept in between: count again
    }
    me.due = me.due || d.now();
    for (const [i, a] of p.acts.entries()) {
      const r = await d.exec(a); if (!r.ok || !RISKY[a.act]) d.say(r.say);
      if (i < p.acts.length - 1) { await sleep(a.act === "closeall" ? T.gap : 1000); if (gone()) return; } // the apps close first
    }
    if (on === me) on = null;
  }
  // The answer to a question, or a word that calls the plan off: what Ranky says. "" = not about a plan.
  function take(q) {
    const t = plain(q), was = asked; asked = null;
    if (on && ((on.due && (NO.test(t) || HALT.test(t))) || (!was && CALL_OFF.test(t)))) { on = null; return "Okay, cancelled."; }
    if (!was || d.now() - was.at > 2 * MIN) return "";
    if (NO.test(t)) return "Okay, I won't.";
    if (!YES.test(t)) return "";
    on = { p: was.p, at: d.now(), due: 0 };
    watch(on);
    return was.p.when.k === "now" ? "Okay. You can still stop me for 15 seconds." : "Okay, it's set. Say \"cancel the plan\" to call it off (hiding me does too).";
  }
  return { offer, take,
    cancel: () => { const was = !!(asked || on); asked = on = null; return was; },
    busy: () => !!(asked || (on && on.due)), // a "yes" or a "stop" is for the plan
    wants: (q) => !!(asked || (on && (on.due || CALL_OFF.test(plain(q))))), // these words are for the plan
    label: () => (on ? actsText(on.p) + (on.due ? " (now)" : " " + whenText(on.p, d.now())) : "") };
}
module.exports = { make, clean, planText, LATER, CALL_OFF, TIMES, plain };
