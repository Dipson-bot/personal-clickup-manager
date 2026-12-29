// Finished the week early: days after the last of a week's tasks was closed don't add to the expected hours, so
// having nothing left to track never lowers anyone's score. One rule for Teams, Your rating and the hub's score.
(function (g) {
  "use strict";
  const EXTRA = /\bextra(?:\(s\)|s)?\s+task(?:\(s\)|s)?\b/i; // the weekly Extra Task is a time bucket, open all week
  const dayStart = (ts) => { const d = new Date(ts); d.setHours(0, 0, 0, 0); return d.getTime(); };
  const monday = (ts) => { const d = new Date(dayStart(ts)); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return d.getTime(); };
  // tasks [{ name, due, done, closed }] (ms) -> (day) => true when everything due that week was closed before that day.
  // A task added later is open work again, so its week counts in full again. A week with no tasks is never "finished".
  function freeDays(tasks) {
    const weeks = new Map();
    for (const t of tasks || []) {
      if (!t || !(Number(t.due) > 0) || EXTRA.test(t.name || "")) continue;
      const k = monday(Number(t.due)), w = weeks.get(k) || { last: 0, open: false };
      if (t.done && Number(t.closed) > 0) w.last = Math.max(w.last, dayStart(Number(t.closed))); else w.open = true;
      weeks.set(k, w);
    }
    return (day) => { const w = weeks.get(monday(day)); return !!w && !w.open && dayStart(day) > w.last; };
  }
  // The same from my finished tasks and my open tasks (ClickUp rows); a parent whose subtasks are open too is left out.
  function freeDaysOf(done, open) {
    const parents = new Set((open || []).map((t) => t && t.parentId).filter(Boolean).map(String));
    return freeDays((done || []).map((t) => ({ name: t.name, due: t.dueDateMs, done: true, closed: t.doneAt }))
      .concat((open || []).filter((t) => t && !t.done && !parents.has(String(t.id))).map((t) => ({ name: t.name, due: t.dueDateMs, done: false }))));
  }
  const DAY = 86400000;
  // How well one task's estimate held: 1 at or under it, falling to 0 at twice it.
  const estScore = (t) => { const r = t.spentMs / t.estimateMs; return r <= 1 ? 1 : Math.max(0, 2 - r); };
  // A finished task as the rating sees it: YOUR part. A task shared by several
  // people counts only your own tracked time against the estimate, and its
  // deadline by the last day YOU worked on it - someone else running over or
  // closing it late doesn't lower your rating. One you never tracked on isn't
  // rated for you at all.
  // Shared = several assignees now, OR other people tracked time on it (a dev task
  // you were added to only to review: the devs may have been unassigned since, but
  // ClickUp's total still holds their hours). Either way only your time counts.
  function myPart(t, hist) {
    if (!hist || !hist.taskMs) return t;
    const id = String(t.id);
    const mine = Number(hist.taskMs[id]) || 0;
    const shared = Number(t.na) > 1 || (Number(t.spentMs) || 0) > mine + 5 * 60000;
    if (!shared) return t;
    // None of its time is yours: no estimate to judge you on. Still yours alone
    // (only assignee) -> its deadline counts; shared with others -> not rated.
    if (!mine) return Number(t.na) > 1 ? null : { ...t, spentMs: 0, shared: true };
    let last = 0;
    for (const [d, m] of Object.entries(hist.byDay || {})) if (m && Number(m[id]) > 0 && Number(d) > last) last = Number(d);
    const doneAt = last ? Math.min(t.doneAt, last + DAY - 1) : t.doneAt;
    // Only a small part of it was yours (under half of everyone's time - a review,
    // say): left out of Estimates held, neither helping nor hurting; its deadline
    // still counts by your last day on it.
    if (mine < 0.5 * (Number(t.spentMs) || 0)) return { ...t, spentMs: 0, doneAt, shared: true, minor: true };
    return { ...t, spentMs: mine, doneAt, shared: true };
  }
  // Teams, Planned against Tracked: on a finished task several people share, only your part of its estimate was your plan
  // (5h, 1h of the 5h tracked yours = 1h; none of it yours = 0; two who both worked the full time keep it all; nobody
  // tracked = all of it). tasks as Teams reads them (spent = everyone's time), spent { taskId: { uid: ms } } ->
  // { uid: ms of the estimates that was others' work }.
  function notMine(tasks, spent) {
    const out = {}, seen = new Set(), parents = new Set((tasks || []).map((t) => t.parent).filter(Boolean));
    for (const t of tasks || []) {
      if (seen.has(t.id) || parents.has(t.id)) continue;
      seen.add(t.id);
      if (!t.done || !(t.est > 0) || t.who.length < 2) continue;
      const by = spent[t.id] || {}, all = Math.max(Number(t.spent) || 0, Object.values(by).reduce((a, b) => a + b, 0));
      if (!all) continue;
      for (const u of t.who) { const mine = by[u] || 0, less = Math.round(t.est - Math.min(t.est, Math.max(mine, t.est * mine / all))); if (less > 0) out[u] = (out[u] || 0) + less; }
    }
    return out;
  }
  // In-house sections are off for now: "In-house A" is part of Team A (its people and sites join the team). Every
  // place that stores the team list folds it, so all pages and the background agree. Set to true to split them again.
  const INHOUSE = false;
  const isIh = (n) => /^in[\s-]?house\b/i.test(String(n || ""));
  function foldInhouse(teams) {
    if (INHOUSE || !Array.isArray(teams)) return teams;
    const low = (x) => String(x || "").trim().toLowerCase(), site = (p) => low(String(p).split("=")[0]);
    const list = teams.map((t) => ({ ...t }));
    for (const k of list.filter((t) => isIh(t.name))) {
      const suf = low(String(k.name).replace(/^in[\s-]?house\b[\s:-]*/i, ""));
      const p = suf && list.find((t) => !isIh(t.name) && (low(t.name).split(/\s+/).pop() === suf || low(t.name) === suf));
      if (!p) continue; // no team to put it in: it stays a team of its own
      const add = (k.members || []).map(String), have = new Set((p.projects || []).map(site));
      p.members = [...new Set((p.members || []).map(String).concat(add))];
      p.pending = [...new Set((p.pending || []).concat(k.pending || []))];
      p.projects = (p.projects || []).concat((k.projects || []).filter((x) => !have.has(site(x))));
      p.out = (p.out || []).map(String).filter((u) => !add.includes(u));
      list.splice(list.indexOf(k), 1);
    }
    return list;
  }
  // ---- Who does which work: each team can name one person per role (Insights › Teams › Edit teams), roles: { role: ClickUp id } ----
  const ROLES = ["Technical", "Developer", "On-Page", "Off-Page", "Content", "Design"];
  // Everyone else's role is only shown, never assigned: roles["@" + id] = role (Strategist too).
  // shortcut: the hub keeps 12 entries a team (6 + 6 others), raise it in teamsPut when a team needs more.
  // A team hub script from before roles drops them: the ones kept in this browser are used then.
  const withRoles = (teams, own) => (teams || []).map((t) => (t.roles ? t : { ...t, roles: ((own || []).find((x) => String(x.id) === String(t.id)) || {}).roles || {} }));
  // The team a client belongs to, and who does a role there: that team's person, else one from a team without clients
  // (it helps everyone). Nobody for Developer: the team's Technical person. has(project) = is it this client?
  function roleFinder(teams, has) {
    const team = (teams || []).find((t) => (t.projects || []).some(has)) || null;
    const pick = (t, r) => { const u = t && t.roles && t.roles[r]; return u && !(t.out || []).map(String).includes(String(u)) ? String(u) : ""; };
    const all = (teams || []).filter((t) => t !== team && !(t.projects || []).length);
    const find = (r) => pick(team, r) || all.map((t) => pick(t, r)).find(Boolean) || "";
    return { team: team ? team.name : "", who: (r) => (team ? find(r) || (r === "Developer" ? find("Technical") : "") : "") };
  }
  // ---- The Teams periods (teams.js shows them, background.js gets them ready) ----
  function periodRange(kind, now) {
    const today = new Date(dayStart(now));
    // Overall: the last three calendar months, this one included (ClickUp reads stay a sensible size)
    if (kind === "all") return { from: new Date(today.getFullYear(), today.getMonth() - 2, 1).getTime(), to: new Date(today.getFullYear(), today.getMonth() + 1, 1).getTime() - 1 };
    if (kind === "month") {
      const a = new Date(today.getFullYear(), today.getMonth(), 1), b = new Date(today.getFullYear(), today.getMonth() + 1, 1);
      return { from: a.getTime(), to: b.getTime() - 1 };
    }
    const mon = new Date(today); mon.setDate(mon.getDate() - ((mon.getDay() + 6) % 7));
    if (kind === "last") mon.setDate(mon.getDate() - 7);
    const sat = new Date(mon); sat.setDate(sat.getDate() + 5); // team rule: Monday starts the week, Friday ends it
    return { from: mon.getTime(), to: sat.getTime() - 1 };
  }
  // The period before (for the trend): last week / the week before / last month.
  function prevRange(kind, now) {
    const r = periodRange(kind, now);
    if (kind === "all") return null; // no "before" for overall
    if (kind === "month") { const d = new Date(r.from); d.setDate(0); return periodRange("month", d.getTime()); }
    return periodRange("week", r.from - 7 * DAY + 12 * 3600000);
  }
  // Where someone is active now, for the dot on their picture. ClickUp's own "last active" comes first, then
  // Slack's green dot, then their own copy of the extension; the first one that has them active is named.
  // s: { cu: last active in ClickUp (ms), slack: "active" | "away" | "", onAt, actAt: the extension's check-in and last key or mouse use }
  const ago = (ms) => (ms < 90000 ? "just now" : ms < 3600000 ? Math.round(ms / 60000) + " min ago" : ms < DAY ? Math.round(ms / 3600000) + "h ago" : Math.round(ms / DAY) + " day" + (Math.round(ms / DAY) === 1 ? "" : "s") + " ago");
  function presence(s, now) {
    const cu = Number(s.cu) || 0, act = Number(s.actAt) || 0, on = [];
    if (cu && now - cu < 10 * 60000) on.push("ClickUp");
    if (s.slack === "active") on.push("Slack");
    if (act && now - act < 15 * 60000 && now - (Number(s.onAt) || 0) < 12 * 60000) on.push("the extension");
    if (on.length) return { on: true, from: on[0], label: "Active now in " + (on.length > 1 ? on.slice(0, -1).join(", ") + " and " + on[on.length - 1] : on[0]) + (on[0] !== "ClickUp" && cu ? " (last in ClickUp " + ago(now - cu) + ")" : "") };
    const last = [cu && "ClickUp " + ago(now - cu), act && "the extension " + ago(now - act)].filter(Boolean);
    if (!last.length && !s.slack) return null; // nothing known: no dot at all, rather than a wrong one
    return { on: false, from: "", label: "Not active now" + (last.length ? ". Last in " + last.join(", ") : "") };
  }
  // The Slack person with this ClickUp name: the full name, or the only one with the same first and last name.
  function slackIdFor(name, users) {
    const w = (s) => String(s || "").toLowerCase().replace(/@.*/, "").split(/[^\p{L}\p{N}]+/u).filter(Boolean), me = w(name);
    if (!me.length) return "";
    const names = (u) => [u.real, u.name].filter(Boolean).map(w), one = (l) => (l.length === 1 ? l[0].id : "");
    const same = users.filter((u) => names(u).some((n) => n.join(" ") === me.join(" ")));
    if (same.length || me.length < 2) return one(same);
    return one(users.filter((u) => names(u).some((n) => n.length > 1 && n[0] === me[0] && n[n.length - 1] === me[me.length - 1])));
  }
  const api = { presence, slackIdFor, periodRange, prevRange, freeDays, freeDaysOf, estScore, myPart, notMine, foldInhouse, ROLES, withRoles, roleFinder };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  g.PcmFair = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
