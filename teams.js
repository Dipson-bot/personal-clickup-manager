// Insights > Teams: group people into teams (Team A, B, C...) and see each
// team's progress for a week or month - done of due, on time, late and still
// open, tracked vs target - plus how the work is spread across the teams.
// Teams are kept in chrome.storage.local "pcmTeams"; the numbers come from the
// background TEAM_PROGRESS (one task read + one time-entries read, kept 10 min).
// Painted by options.js renderInsights into #insTeamView.
(() => {
  "use strict";
  const DAY = 86400000, H = 3600000;
  const COLORS = ["#6366f1", "#14b8a6", "#f59e0b", "#f43f5e", "#0ea5e9", "#8b5cf6", "#84cc16", "#f97316"];
  const PERIODS = [["week", "This week"], ["last", "Last week"], ["month", "This month"], ["all", "Overall"]];

  // ---- pure parts (tested in dev-tools/t_teams.js) ----
  const dayStart = (ts) => { const d = new Date(ts); d.setHours(0, 0, 0, 0); return d.getTime(); };
  // A task due in a week is on time if it's done within that week: late only after its week's Friday (a weekend due day is its own end).
  const weekEnd = (ts) => { const d = new Date(ts); d.setHours(0, 0, 0, 0); const g = d.getDay(); d.setDate(d.getDate() + (g >= 1 && g <= 5 ? 5 - g : 0) + 1); return d.getTime(); };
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
    return periodRange("week", r.from - 7 * DAY + 12 * H);
  }
  // Working days from `from` up to today (or the period's end, if that's earlier).
  function workdaysSoFar(from, to, now, isOff) {
    let n = 0;
    const end = Math.min(to, now);
    for (let d = new Date(from); d.getTime() <= end; d.setDate(d.getDate() + 1)) {
      const g = d.getDay();
      if (g !== 0 && g !== 6 && !(isOff && isOff(d.getTime()))) n++;
    }
    return n;
  }
  const isLate = (t, now) => !t.done && !!t.due && weekEnd(t.due) <= now;
  // 3. A parent and its subtasks both in the list: the subtasks are the work, so the parent is left out.
  function cleanTasks(list) {
    const parents = new Set((list || []).map((t) => t.parent).filter(Boolean));
    return (list || []).filter((t) => !parents.has(t.id));
  }
  const NONE = "_none"; // the "Unassigned" row
  const ofPerson = (t, uid) => (uid === NONE ? !t.who.length : t.who.includes(String(uid)));
  function blank() { return { due: 0, done: 0, onTime: 0, late: 0, est: 0, estDone: 0, tracked: 0, trackedKnown: true, target: 0 }; }
  function addTask(s, t, now) {
    s.due++; s.est += t.est;
    if (t.done) { s.done++; s.estDone += t.est; if (!t.closed || !t.due || t.closed < weekEnd(t.due)) s.onTime++; }
    else if (isLate(t, now)) s.late++;
  }
  const key = (x) => String(x || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
  // A project (client) is a task's ClickUp list or folder when one name holds the
  // other ("Acme" in "ACME HVAC"; "Zed Home - Fern Duct" holds "Fern Duct").
  // Same rule as projectMatchesName in lib-clickup.js (keep in step): either name
  // inside the other, or every project word in the list name in any order ("Home
  // Alliance - Fern Duct" = "Fern Air Duct Cleaning SEO - Zed Home"; "Bolt AU" =
  // "Bolt Furnishings Australia SEO"; a word may start a longer one).
  const CC = { au: "australia", ie: "ireland", uk: "kingdom", gb: "britain", us: "usa", nz: "zealand", ca: "canada", in: "india", np: "nepal", ae: "uae" };
  const matched = new Map(); // the same few names are asked for thousands of times: each pair is worked out once
  function nameMatch(project, name) {
    const k = project + "\n" + name;
    let v = matched.get(k);
    if (v === undefined) { if (matched.size > 20000) matched.clear(); matched.set(k, v = namesMatch(project, name)); }
    return v;
  }
  function namesMatch(project, name) {
    // "Agency - Client" (a parent business, then the brand): the brand part alone also counts
    const dash = String(project || "").split(/\s+[-–—]\s+/);
    if (dash.length > 1 && dash[dash.length - 1].trim().length >= 3 && nameMatch(dash[dash.length - 1].trim(), name)) return true;
    const p = key(project), n = key(name);
    if (p.length < 2 || !n) return false;
    if (n.includes(p) || (n.length >= 5 && p.includes(n))) return true;
    const words = (s) => String(s || "").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
    const pw = words(project), nw = words(name);
    return pw.length > 1 && pw.every((w) => nw.some((x) => x === w || x === CC[w] || (w.length >= 4 && x.startsWith(w))));
  }
  function projectHas(project, t) {
    return (t.where || []).some((w) => nameMatch(project, w));
  }
  // "Team A: Ann, Bo" / "Projects A: Acme, Zed" lines (or tab-separated columns
  // with those words as headers) -> [{ name, names, projects }]. Projects X go to
  // the team named X or ending in X.
  function parseTeamList(text) {
    let lines = String(text || "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (lines.length > 1 && lines[0].includes("\t")) { // a table copied from a sheet: one column each
      const head = lines[0].split("\t").map((x) => x.trim()), rows = lines.slice(1).map((l) => l.split("\t"));
      lines = head.map((hd, c) => hd + ": " + rows.map((r) => (r[c] || "").trim()).filter(Boolean).join(", ")).filter((l) => !/^:/.test(l));
    }
    const teams = [], projs = [];
    for (const l of lines) {
      const m = l.match(/^([^:]{1,40}):\s*(.*)$/);
      if (!m) continue;
      const list = m[2].split(/[,;]/).map((x) => x.trim()).filter(Boolean);
      const pm = m[1].trim().match(/^projects?\s+(.+)$/i);
      if (pm) projs.push([pm[1].trim(), list]); else teams.push({ name: m[1].trim(), names: list, projects: [] });
    }
    for (const [tag, list] of projs) {
      const t = teams.find((x) => key(x.name) === key(tag)) || teams.find((x) => key(x.name).endsWith(key(tag)) && !/^in[\s-]?house/i.test(x.name));
      if (t) t.projects.push(...list); else teams.push({ name: "Projects " + tag, names: [], projects: list });
    }
    return teams;
  }
  // A typed name -> the ClickUp member it means: full name, or first name (+ last
  // initial: "Sameer K"). Only a single match counts.
  function resolveName(typed, members) {
    const w = String(typed || "").toLowerCase().trim().split(/\s+/).filter(Boolean);
    if (!w.length) return null;
    const words = (m) => String(m.name || m.email || "").toLowerCase().replace(/@.*/, "").split(/[\s._-]+/).filter(Boolean);
    const full = members.filter((m) => words(m).join(" ") === w.join(" "));
    if (full.length === 1) return String(full[0].id);
    const hit = members.filter((m) => { const n = words(m); return n[0] === w[0] && (w.length < 2 || (n.length > 1 && n[n.length - 1].startsWith(w[w.length - 1]))); });
    return hit.length === 1 ? String(hit[0].id) : null;
  }
  // "In-house A" -> Team A (last word of the name, or the whole name): shown inside that team's card.
  const isIh = (n) => /^in[\s-]?house\b/i.test(String(n || ""));
  function ihParent(k, teams) {
    if (!k || !isIh(k.name)) return null;
    const suf = String(k.name).replace(/^in[\s-]?house\b[\s:-]*/i, "").trim().toLowerCase();
    return (suf && teams.find((o) => o !== k && !isIh(o.name) && (String(o.name).toLowerCase().split(/\s+/).pop() === suf || key(o.name) === key(suf)))) || null;
  }
  // teams: [{ id, name, color, members: [uid], projects: [name] }], data: { tasks, tracked }.
  function teamStats(teams, data, opt) {
    // ClickUp's by-assignee search can skip some of a person's tasks that its by-list search returns, so the
    // project lists' tasks fill in the people's (each task once): counts match ClickUp, not one search of it.
    const merged = new Map(); for (const t of [].concat((data && data.tasks) || [], (data && data.projTasks) || [])) if (!merged.has(t.id)) merged.set(t.id, t);
    const now = opt.now, tasks = cleanTasks([...merged.values()]), tracked = data && data.tracked;
    const projTasks = cleanTasks(data && data.projTasks), projLists = data && data.projLists;
    const days = workdaysSoFar(opt.from, opt.to, now, opt.isOff), perDay = opt.targetMs || 7 * H;
    const person = (uid) => {
      const s = blank();
      for (const t of tasks) if (t.who.includes(uid)) addTask(s, t, now);
      s.trackedKnown = !!tracked;
      s.tracked = tracked ? tracked[uid] || 0 : 0;
      s.target = days * perDay;
      return s;
    };
    // A task only people on no team have (the marketing team doing a client's posts) isn't the
    // teams' work: it isn't counted (shown as "not counted" instead). Shared with a team member, or
    // assigned to nobody, it counts.
    const onTeam = new Set(teams.flatMap((x) => (x.members || []).map(String)));
    const outG = opt.outside; // ClickUp groups that are no team: their people's own tasks don't count; everyone else working in a team's lists does
    // every task in a team's lists counts, whoever has it (guests, people on notice), unless all its people are in an outside ClickUp group
    const counted = (t) => !outG || !t.who.length || t.who.some((u) => onTeam.has(String(u)) || !outG.has(String(u)));
    const out = teams.map((tm) => {
      // A client list on both Team A and In-house A: a task only In-house people have is In-house's; the rest is Team A's.
      const kid = teams.find((k) => ihParent(k, teams) === tm), kidM = kid ? new Set(kid.members.map(String)) : null;
      const isKid = !!ihParent(tm, teams), myM = new Set(tm.members.map(String));
      const own = (t) => (kidM ? !(t.who.length && t.who.every((u) => kidM.has(String(u)))) : isKid ? t.who.some((u) => myM.has(String(u))) : true);
      const people = tm.members.map((uid) => ({ uid, ...person(uid) }));
      const projects = (tm.projects || []).map((raw) => {
        // "Name = ClickUp list": shown as Name, counted from that list
        const name = String(raw).split("=")[0].trim() || String(raw), target = String(raw).includes("=") ? String(raw).slice(String(raw).indexOf("=") + 1).trim() : name;
        const ps = blank(), lids = projLists ? projLists[raw] || [] : null;
        let src = lids ? projTasks.filter((t) => lids.includes(t.list)) : tasks.filter((t) => projectHas(target, t));
        // a website kept inside another client's list ("site.net = Acme SEO"): only its tasks that name the site
        // "rajukhadka.net" -> "rajukhadka"; a split name ("hvac-seo.com") keeps its ending, so "HVAC SEO tips" isn't it
        const dom = /\.[a-z]{2,}$/i.test(name), base = name.replace(/\.[a-z]{2,}$/i, "");
        const stem = !dom ? "" : /[^a-z0-9]/i.test(base) ? key(name) : key(base);
        const viaNames = !!(stem && lids && !lids.length); // no list of its own: look through the other project lists' tasks
        if (viaNames) src = projTasks;
        if (stem && (viaNames || !key(target).includes(stem))) src = src.filter((t) => key(t.name).includes(stem));
        src = src.filter(own);
        const skipped = src.filter((t) => !counted(t));
        src = src.filter(counted);
        for (const t of src) addTask(ps, t, now);
        return { ...ps, name, target, raw, lids: lids || [], found: viaNames || !lids || lids.length > 0, tasks: src, skipped };
      });
      // The team's work: its people's tasks and every task of its clients' lists, whoever it's assigned to (each once).
      const s = blank(), seen = new Set(), mine = [];
      const skipped = [], take = (t) => { if (seen.has(t.id)) return; seen.add(t.id); if (!own(t)) return; if (!counted(t)) { skipped.push(t); return; } addTask(s, t, now); mine.push(t); };
      for (const t of tasks) if (t.who.some((u) => tm.members.includes(u))) take(t);
      for (const pj of projects) for (const t of pj.tasks.concat(pj.skipped)) take(t);
      s.trackedKnown = !!tracked;
      s.tracked = people.reduce((a, p) => a + p.tracked, 0);
      s.target = people.reduce((a, p) => a + p.target, 0);
      // People not on this team with tasks in its own clients' lists (another team's, or no team's), and client tasks with
      // nobody on them. Sharing a task with a member elsewhere (another team's client, an internal list) doesn't list them.
      const ext = new Map(), inClients = new Set(projects.flatMap((pj) => pj.tasks.map((t) => t.id)));
      for (const t of mine.filter((x) => inClients.has(x.id))) { if (!t.who.length) ext.set(NONE, "Unassigned"); t.who.forEach((u, i) => { if (!tm.members.includes(u) && !ext.has(u)) ext.set(u, (t.people || [])[i] || ""); }); }
      const extPeople = [...ext].map(([uid, name]) => {
        const ps = blank(); for (const t of mine) if (inClients.has(t.id) && ofPerson(t, uid)) addTask(ps, t, now);
        const home = teams.find((o) => o.id !== tm.id && (o.members || []).includes(uid));
        return { uid, name, ext: true, home: home ? home.name : "", ...ps, trackedKnown: false };
      }).sort((a, b) => (a.uid === NONE) - (b.uid === NONE) || b.due - a.due);
      return { ...tm, ...s, people, extPeople, projects, tasks: mine, skipped };
    });
    const totalEst = out.reduce((a, t) => a + t.est, 0);
    out.forEach((t) => { t.share = totalEst ? t.est / totalEst : 0; });
    return { teams: out, totalEst, workdays: days };
  }
  // A team's people = the team list + the ClickUp user group with its name ("Team C"; "Global" = "Global pool"), so someone
  // added in ClickUp counts without editing the list. People in a group that matches no team are "outside" (not counted).
  function withGroups(teams, groups) {
    if (!Array.isArray(groups) || !groups.length) return { teams, outside: null };
    const listed = new Set(teams.flatMap((x) => (x.members || []).map(String)));
    const used = new Set();
    const eff = teams.map((tm) => {
      const g = groups.find((x) => key(x.name) === key(tm.name)) || groups.find((x) => key(tm.name).length >= 4 && key(x.name).startsWith(key(tm.name)));
      if (!g) return tm;
      used.add(g);
      const off = new Set((tm.out || []).map(String)); // dragged to "Not on this team"
      const add = g.users.map((u) => String(u.id)).filter((id) => !listed.has(id) && !off.has(id));
      return add.length ? { ...tm, members: tm.members.concat(add) } : tm;
    });
    const onTeam = new Set(eff.flatMap((x) => x.members.map(String)));
    const outside = new Set(groups.filter((g) => !used.has(g)).flatMap((g) => g.users.map((u) => String(u.id))).filter((id) => !onTeam.has(id)));
    return { teams: eff, outside };
  }
  // Returns the new team list, or null when nothing changes. Leaving a team also puts them on its "out" list
  // (so its ClickUp group can't add them back); joining one takes them off it.
  function movePerson(list, uid, from, to, kind) {
    uid = String(uid);
    const L = list.map((x) => ({ ...x, members: (x.members || []).map(String), out: (x.out || []).map(String) }));
    const T = L.find((x) => String(x.id) === String(to)); if (!T) return null;
    const F = from ? L.find((x) => String(x.id) === String(from)) : null;
    if (kind === "out") {
      if (String(from) !== String(to) && !T.members.includes(uid)) return null; // only this team's own people
      if (T.out.includes(uid) && !T.members.includes(uid)) return null;
      T.members = T.members.filter((u) => u !== uid); T.out.push(uid); return L;
    }
    if (F === T) return null;
    if (F) { F.members = F.members.filter((u) => u !== uid); if (!F.out.includes(uid)) F.out.push(uid); }
    T.out = T.out.filter((u) => u !== uid); if (!T.members.includes(uid)) T.members.push(uid);
    return L;
  }
  // "Update every": 2, 10 or 60 minutes, or "auto": 10 minutes, and longer when reading ClickUp takes long (a big
  // team list, or a busy account): twenty times the read, at most an hour.
  const EVERY = ["auto", "2", "10", "60"];
  const everyMs = (pick, readMs) => (pick === "auto" || !EVERY.includes(pick) ? Math.min(60, Math.max(10, (Number(readMs) || 0) * 20 / 60000)) : Number(pick)) * 60000;
  globalThis.PcmTeamsCalc = { everyMs, movePerson, withGroups, ofPerson, periodRange, prevRange, workdaysSoFar, teamStats, parseTeamList, resolveName, projectHas, nameMatch, cleanTasks, isLate };
  if (typeof document === "undefined") return; // node test

  // ---- page ----
  const esc = (s) => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  const hrs = (ms) => { const h = (Number(ms) || 0) / H; return (h >= 10 ? Math.round(h) : Math.round(h * 10) / 10) + "h"; };
  const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);
  const initials = (n) => String(n || "?").trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join("").toUpperCase();
  // A person's round picture from ClickUp, their initials behind it (no picture, or it doesn't load).
  const badPics = new Set();
  const pic = (uid, name, cls) => { const u = uid !== NONE && data && data.pics && data.pics[uid]; return '<span class="tm-av' + (cls ? " " + cls : "") + '">' + esc(uid === NONE ? "–" : initials(name)) + (u && !badPics.has(u) ? '<img src="' + esc(u) + '" alt="" loading="lazy" referrerpolicy="no-referrer">' : "") + "</span>"; };
  const stack = (ppl, max) => '<span class="tm-faces" title="' + esc(ppl.map((p) => p[1]).join(", ")) + '">' + ppl.slice(0, max).map((p) => pic(p[0], p[1])).join("") + (ppl.length > max ? '<span class="tm-av more">+' + (ppl.length - max) + "</span>" : "") + "</span>";
  const whoOf = (x) => (x.who || []).map((u, k) => [String(u), (x.people || [])[k] || nameOf(u)]);
  const chips = (key, cur, list) => '<div class="td-chips" role="group">' + list.map(([k, l, n, tip]) => '<button type="button" data-' + key + '="' + k + '" class="' + (cur === k ? "on" : "") + '" aria-pressed="' + (cur === k) + '"' + (tip ? ' title="' + esc(tip) + '"' : "") + ">" + esc(l) + " <span>" + n + "</span></button>").join("") + "</div>";
  const progCell = (d, n) => ({ v: n ? d / n : -1, t: d + " / " + n, h: '<span class="td-prog"><i style="width:' + pct(d, n) + '%"></i></span><b>' + (n ? pct(d, n) + "%" : "—") + '</b> <span class="ip-meta">' + d + "/" + n + "</span>" });
  const fileCell = (l) => { const c = l.filter((x) => x.file), m = c.filter((x) => x.file === 2).length; return { v: c.length ? m : -1, t: c.length ? m + " / " + c.length : "", h: c.length ? '<span class="' + (m ? "c-bad" : "ip-meta") + '" title="' + m + " of " + c.length + ' finished tasks have no link in File">' + m + "</span>" : '<span class="ip-meta">—</span>' }; };
  const ago = (at) => { const s = Math.max(0, (Date.now() - at) / 1000); return s < 90 ? "just now" : s < 3600 ? Math.round(s / 60) + " min ago" : Math.round(s / 3600) + "h ago"; };
  const ask = (msg, ms) => new Promise((res) => {
    const t = setTimeout(() => res({ ok: false, error: "No answer from the extension (timed out)." }), ms || 60000);
    try { chrome.runtime.sendMessage(msg, (r) => { clearTimeout(t); res(chrome.runtime.lastError ? { ok: false, error: chrome.runtime.lastError.message } : r || { ok: false, error: "No answer" }); }); }
    catch (e) { clearTimeout(t); res({ ok: false, error: String(e && e.message || e) }); }
  });
  const roster = () => { try { return ((typeof optClickup !== "undefined" && optClickup && optClickup.state && optClickup.state.members) || []).filter((m) => m && m.id != null); } catch (e) { return []; } };
  const pName = (pp) => (pp.uid === NONE ? "Unassigned" : roster().some((x) => String(x.id) === String(pp.uid)) || !pp.name ? nameOf(pp.uid) : pp.name);
  const nameOf = (uid) => { const m = roster().find((x) => String(x.id) === String(uid)); return m ? m.name || m.email || "User " + uid : "User " + uid; };
  const targetMs = () => { try { const h = Number(optClickup && optClickup.targetHours); return (h > 0 ? h : 7) * H; } catch (e) { return 7 * H; } };
  const isOff = (ts) => { try { return !!(window.PcmCalendar && window.PcmCalendar.isHoliday(ts)); } catch (e) { return false; } };

  let host = null, teams = null, period = localStorage.getItem("teamsPeriod") || "week", data = null, busy = false, err = "";
  let ihOpen = {}; try { ihOpen = JSON.parse(localStorage.getItem("teamsIhOpen") || "{}") || {}; } catch (e) {} // a team's In-house section shown
  let extOpen = {}; try { extOpen = JSON.parse(localStorage.getItem("teamsExtOpen") || "{}") || {}; } catch (e) {} // "Not on this team" shown, per team
  let moveMsg = "", dragP = null;
  let edit = null, open = {}, saveMsg = "", paste = null, prevData = null, drill = null, detail = null;
  let sortBy = {}, tables = {}, summaryText = "", exportRows = [], copyMsg = "", warnMsg = "", repBusy = "", teamsNow = [], smSites = [], baseline = {};
  const traffic = { loading: false, loadingM: false, by: {}, mon: {}, mv: {} }; // mv: Key insights per site and dates
  let winsOn = false, mvUp = false; // ★ Show wins open; a win was clicked: Key insights opens on what went up
  const VIEWS = [["side", "Side by side", "All teams next to each other, as many as fit"], ["wide", "Wide", "Bigger cards, two in a row"], ["compare", "Compare", "One row per team, the same numbers in columns"], ["people", "People", "Everyone from every team in one list"], ["projects", "Projects", "Every project from every team in one list"]];
  let cardsView = (VIEWS.find((v) => v[0] === localStorage.getItem("teamsView")) || VIEWS[0])[0];
  let backTo = null; // the all-clients view a client was opened from: { range, cmp, metric, y, name }
  let mvDir = {}; // Key insights: "down" | "up" picked by hand, per view
  let hist = {}, projOpen = "", projPerson = "", personOpen = "", glance = "", pane = "over", pFilter = "all", cFilter = "all", tkQ = "", tkC = "", tkP = "", trafExport = [], dailyExport = [];
  const roTasks = new Map(), roOpen = new Set(); // person panel rows: their task (row._cuTask) and the descriptions shown
  let shared = { source: "local", by: "", at: 0 }, hubAdmin = false;
  if (!PERIODS.some((p) => p[0] === period)) period = "week";

  let cuGroups = null;
  const eff = () => withGroups(teams || [], cuGroups);
  async function loadTeams(force) {
    ask({ type: "CU_GROUPS" }, 30000).then((r) => { const was = JSON.stringify(cuGroups); if (r && r.ok) cuGroups = r.groups || []; if (JSON.stringify(cuGroups) !== was && teams && teams.length) again(); }).catch(() => {});
    const [g, hub, info] = await Promise.all([chrome.storage.local.get("pcmTeams"), ask({ type: "TEAMS_SHARED", force: !!force }, 30000), ask({ type: "HUB_INFO" }, 15000)]);
    hubAdmin = !!(info && info.ok && (info.adminKey || (info.me && (info.me.role === "admin" || info.me.role === "owner"))));
    try { localStorage.setItem("teamsHubAdmin", hubAdmin ? "1" : ""); } catch (e) {}
    // 4. The team hub's list is everyone's; this browser's own list is only the fallback.
    if (hub && hub.ok && Array.isArray(hub.teams) && hub.teams.length) { teams = JSON.parse(JSON.stringify(hub.teams)); shared = { source: "hub", by: hub.by || "", at: hub.setAt || 0 }; }
    else { teams = (g.pcmTeams && Array.isArray(g.pcmTeams.teams)) ? g.pcmTeams.teams : []; shared = { source: "local", by: "", at: 0, hubOk: !!(hub && hub.ok) }; }
    teams.forEach(norm);
    if (settle(teams) && shared.source === "local") chrome.storage.local.set({ pcmTeams: { teams, at: Date.now() } });
  }
  const cleanTeam = (t) => ({ id: t.id, name: String(t.name || "").trim() || "Team", color: t.color, members: [...new Set(t.members.map(String))], pending: t.pending || [], projects: [...new Set((t.projects || []).map((p) => String(p).trim()).filter(Boolean))], out: [...new Set((t.out || []).map(String))] });
  let hubKeepsOut = true;
  // Saves the team list (this browser, and the team hub for its admins). true, or the message to show.
  async function persistTeams(clean) {
    await chrome.storage.local.set({ pcmTeams: { teams: clean, at: Date.now() } });
    if (hubAdmin) {
      const r = await ask({ type: "TEAMS_SHARED", put: true, teams: clean }, 60000);
      if (!(r && r.ok)) return "Saved in this browser only - the team hub said: " + ((r && r.error) || "no answer") + (/unknown action/i.test((r && r.error) || "") ? " (update the team hub script)" : "");
      hubKeepsOut = !clean.some((x) => x.out.length) || (Array.isArray(r.teams) && r.teams.some((x) => Array.isArray(x.out)));
      shared = { source: "hub", by: r.by || "", at: r.at || Date.now() };
    }
    teams = clean.map(norm);
    return true;
  }
  function norm(t) { t.out = t.out || []; t.members = t.members || []; t.pending = t.pending || []; t.projects = t.projects || []; return t; }
  // Names typed or pasted before the member list was there: match them now. True when any moved.
  function settle(list) {
    const all = roster();
    if (!all.length) return false;
    let moved = false;
    for (const t of list) t.pending = t.pending.filter((n) => { const id = resolveName(n, all); if (!id) return true; if (!t.members.includes(id)) t.members.push(id); moved = true; return false; });
    return moved;
  }
  let every = localStorage.getItem("teamsEvery") || "auto", readMs = 0, triedAt = 0;
  if (!EVERY.includes(every)) every = "auto";
  // While the tab is on screen: read again when the numbers are older than the choice, behind everything else that asks ClickUp.
  const seen = () => !!host && host.isConnected && host.offsetParent !== null && !document.hidden;
  function tick() {
    if (!seen() || busy || edit || !teams || !teams.length || !data || !data.at) return;
    const old = Date.now() - Math.max(data.at, triedAt);
    if (old >= everyMs(every, readMs)) fetchData(false, true); else if (!document.activeElement || document.activeElement.tagName !== "SELECT") paint(); // a list you have open stays open; "Updated 4 min ago" moves on
  }
  setInterval(tick, 30000);
  document.addEventListener("visibilitychange", tick);
  const who = () => ({ ids: [...new Set(eff().teams.flatMap((t) => t.members.map(String)))].sort(), projects: [...new Set(teams.flatMap((t) => t.projects || []))].sort() });
  let askedFor = "";
  // The team list or ClickUp's groups arrived: read ClickUp again only when that changes who or what is counted.
  function again() {
    const w = who();
    if (JSON.stringify([w.ids, w.projects, period]) === askedFor) return paint();
    data = null; prevData = null; paint(); fetchData(false);
  }
  async function fetchData(force, timed) {
    const { ids, projects } = who();
    askedFor = JSON.stringify([ids, projects, period]);
    if (!ids.length && !projects.length) { data = null; return paint(); }
    const r = periodRange(period, Date.now()), pr = prevRange(period, Date.now()), want = period;
    busy = true; err = "";
    const asked = Date.now();
    // the last numbers kept for this period show at once (marked Refreshing…) instead of 0s while ClickUp is read
    if (!data) {
      const [pk, pp] = await Promise.all([ask({ type: "TEAM_PROGRESS", userIds: ids, projects, from: r.from, to: r.to, peek: true }, 15000), pr ? ask({ type: "TEAM_PROGRESS", userIds: ids, projects, from: pr.from, to: pr.to, peek: true }, 15000) : null]);
      if (want !== period) return;
      if (pk && pk.ok && !data) data = pk;
      if (pp && pp.ok && !prevData) prevData = pp;
    }
    paint();
    const res = await ask({ type: "TEAM_PROGRESS", userIds: ids, projects, from: r.from, to: r.to, force: !!force, bg: !!timed, maxAge: everyMs(every, readMs) - 5000 }, 600000);
    if (want !== period) return;
    busy = false; triedAt = Date.now();
    if (res && res.ok) { if (res.at >= asked) readMs = res.at - asked; if (!data || !(res.at < data.at)) data = res; }
    else if (!timed) err = res && res.reason === "not-configured" ? "Connect ClickUp first (ClickUp setup)." : ((res && res.error) || "Couldn't read ClickUp.");
    paint();
    // 5. The period before, for the ▲▼ trend: it hardly changes, so a timed update leaves it alone.
    if (!pr || (timed && prevData)) return;
    const pv = await ask({ type: "TEAM_PROGRESS", userIds: ids, projects, from: pr.from, to: pr.to, bg: true }, 600000);
    if (want === period && pv && pv.ok) { prevData = pv; paint(); }
  }

  function bar(p, color) { return '<div class="tm-bar"><b style="width:' + Math.min(100, p) + "%;background:" + color + '"></b></div>'; }
  const doneCell = (d, n) => ({ v: n ? d / n : -1, t: d + " / " + n, h: '<span class="td-mini"><i style="width:' + pct(d, n) + '%"></i></span>' + d + " / " + n });
  const onCell = (o, d) => ({ v: d ? o / d : -1, t: d ? pct(o, d) + "%" : "", h: d ? '<span class="td-badge ' + tone(pct(o, d)) + '">' + pct(o, d) + "%</span>" : '<span class="ip-meta">—</span>' });
  const numCell = (n, bad) => ({ v: n, t: String(n), h: '<span class="' + (n && bad ? "c-bad" : n ? "" : "ip-meta") + '">' + n + "</span>" });
  function tone(p) { return p >= 90 ? "good" : p >= 70 ? "warn" : "bad"; }

  function viewHtml() {
    const r = periodRange(period, Date.now());
    const E = eff(), st = teamStats(E.teams, data, { from: r.from, to: r.to, now: Date.now(), targetMs: targetMs(), isOff, outside: E.outside });
    const pr = prevRange(period, Date.now());
    const pst = prevData && pr ? teamStats(E.teams, prevData, { from: pr.from, to: pr.to, now: Date.now(), targetMs: targetMs(), isOff, outside: E.outside }) : null;
    const fmtD = (ts) => new Date(ts).toLocaleDateString(undefined, { weekday: period === "month" || period === "all" ? undefined : "short", month: "short", day: "numeric" });
    // 6. Per-person numbers and tracked time: only for an Admin token holder or a hub admin.
    const seePeople = canSeePeople();
    const trend = (now, before, has) => { if (!pst || !has) return ""; const d = now - before; return d === 0 ? '<span class="tm-tr" title="Same as the period before">=</span>' : '<span class="tm-tr ' + (d > 0 ? "up" : "dn") + '" title="' + (d > 0 ? "Up " : "Down ") + Math.abs(d) + ' points on the period before">' + (d > 0 ? "▲" : "▼") + Math.abs(d) + "</span>"; };
    teamsNow = st.teams;
    const canDrag = !edit && !(shared.source === "hub" && !hubAdmin);
    // Share of the team's done tasks (a task shared by two people counts for both, so shares can add past 100%).
    // One person: their own tasks done (n/m, % and bar say the same thing), tracked hours, and a tag only when something is late.
    const pHead = cardsView === "side" ? "" : '<div class="tm-p tm-ph"><span></span><span></span><span class="tm-pv">Done</span><span class="tm-pv">%</span><span class="tm-pv">Tracked</span></div>';
    const pRow = (pp, id, color, tot, tn, o) => { const nm = o.nm || nameOf(pp.uid), q = pct(pp.done, pp.due);
      const tip = pp.done + " of their own " + pp.due + " tasks done (" + q + "%). By estimated time: " + hrs(pp.estDone) + " of " + hrs(pp.est) + "." + (tot ? " That is " + pct(pp.done, tot) + "% of all tasks " + tn + " finished." : "");
      if (cardsView === "side") return '<div class="tm-p' + (o.ext ? " ext" : "") + '"' + (o.drag || "") + '>' + pic(pp.uid, nm) + '<button type="button" class="tm-pn" data-person="' + esc(pp.uid) + '" data-tid="' + esc(id) + '" title="' + esc(o.title || "Show " + nm + "’s tasks") + '">' + esc(nm) + (pp.home && o.ext ? " <small>" + esc(pp.home) + "</small>" : "") + "</button>" + bar(q, color) +
        '<span class="tm-pv" title="' + esc(tip) + '">' + pp.done + "/" + pp.due + '</span><span class="tm-pv" title="' + esc(tip) + '">' + (pp.due ? q + "%" : "—") + "</span>" +
        (pp.late ? '<button type="button" class="chip c-bad" data-person="' + esc(pp.uid) + '" data-tid="' + esc(id) + '" title="' + esc("Show " + nm + "’s tasks") + '">' + pp.late + " late</button>" : '<span class="chip c-good">on track</span>') +
        '<span class="tm-pv" title="Tracked time">' + (!o.ext && pp.trackedKnown ? hrs(pp.tracked) : "—") + "</span></div>";
      return '<div class="tm-p' + (o.ext ? " ext" : "") + '"' + (o.drag || "") + '>' + pic(pp.uid, nm) + '<span class="tm-pw"><button type="button" class="tm-pn" data-person="' + esc(pp.uid) + '" data-tid="' + esc(id) + '" title="' + esc(o.title || "Show " + nm + "’s tasks") + '">' + esc(nm) + "</button>" + (pp.home && o.ext ? "<small>" + esc(pp.home) + "</small>" : "") +
        (pp.late ? '<button type="button" class="chip c-bad" data-person="' + esc(pp.uid) + '" data-tid="' + esc(id) + '" title="' + esc("Show " + nm + "’s tasks") + '">' + pp.late + " late</button>" : "") + "</span>" +
        '<span class="tm-pv" title="' + esc(tip) + '">' + pp.done + "/" + pp.due + '</span><b class="tm-pv" title="' + esc(tip) + '">' + (pp.due ? q + "%" : "—") + '</b><span class="tm-pv">' + (!o.ext && pp.trackedKnown ? hrs(pp.tracked) : "—") + "</span>" + bar(q, color) + "</div>"; };
    const dg = (uid, from) => (canDrag ? ' draggable="true" data-dragp="' + esc(uid) + '" data-from="' + esc(from) + '" title="Drag to another team, In-house or Not on this team"' : "");
    // "In-house A": the company's own work done by Team A people, shown inside Team A's card in its own
    // section and kept out of Team A's numbers (a team of its own in the data, so it is counted apart).
    const ihKid = new Map(), ihKids = new Set();
    for (const k of st.teams) { const pa = ihParent(k, st.teams); if (pa && !ihKid.has(pa.id)) { ihKid.set(pa.id, k); ihKids.add(k); } }
    const ihHtml = (t) => {
      const k = ihKid.get(t.id); if (!k) return "";
      const isOn = !!ihOpen[t.id];
      return '<div class="tm-dz" data-drop="in" data-tid="' + esc(k.id) + '"><button type="button" class="tm-exth" data-ihopen="' + esc(t.id) + '" aria-expanded="' + isOn + '" title="Our own company\'s work (' + esc(k.projects.map((pj) => pj.name).join(", ") || "no projects") + ') that only In-house people have. Not counted in this team\'s numbers; everyone else\'s tasks in those lists count for the team as usual. Click to show or hide.">' + (isOn ? "▾" : "▸") + " In-house · " + k.members.length + " · " + k.done + "/" + k.due + " done</button>" + (!isOn ? "" :
        (k.projects.length ? '<div class="tm-prj"><span class="tm-pl">Projects</span>' + k.projects.map((pj) => '<span class="tm-pj' + (!pj.found ? " nf" : pj.late ? " late" : pj.due && pj.done === pj.due ? " ok" : "") + '">' + esc(pj.name) + " " + pj.done + "/" + pj.due + "</span>").join("") + "</div>" : "") +
        k.people.map((pp) => pRow(pp, k.id, t.color, k.done, "In-house", { drag: dg(pp.uid, k.id) })).join("")) + "</div>";
    };
    if (detail) { const dt = st.teams.find((x) => x.id === detail.tid); if (dt) return detailHtml(dt, pst && pst.teams.find((x) => x.id === dt.id), trend, r); detail = null; }
    const others = data && teams.some((t) => t.members.some((u) => String(u) !== data.me));
    let h = '<div class="tm-dist ip-card"><div class="tm-ch"><h3>How the work is spread</h3><span class="ip-meta">Estimated hours of tasks due ' + fmtD(r.from) + " – " + fmtD(r.to) + "</span></div>";
    const visT = st.teams.filter((t) => !ihKids.has(t)), visEst = visT.reduce((a, t) => a + t.est, 0);
    if (visEst) {
      h += '<div class="tm-stack">' + visT.filter((t) => t.est).map((t) => '<b style="flex:' + t.est + ";background:" + t.color + '" title="' + esc(t.name) + ": " + hrs(t.est) + " (" + pct(t.est, visEst) + '%)"></b>').join("") + "</div>";
      h += '<div class="tm-legend">' + visT.map((t) => '<span><i style="background:' + t.color + '"></i>' + esc(t.name) + " <b>" + hrs(t.est) + "</b> <em>" + pct(t.est, visEst) + "%</em></span>").join("") + "</div>";
    } else h += '<p class="ip-meta" style="margin:6px 0 0">' + (busy ? "Reading ClickUp…" : "No estimated tasks due in this period yet.") + "</p>";
    h += "</div>";
    if (others && !data.admin && seePeople) h += '<div class="tm-note">Only tasks you can see are counted, and other people\'s tracked time needs the workspace Admin token: <b>ClickUp setup › Admin API token</b>.</div>';
    if (teams.length > 1 && cardsView !== "wide" && cardsView !== "side") return h + '<div class="tm-all' + (!data ? " tm-wait" : "") + '">' + allHtml(cardsView, st.teams) + "</div>";
    h += '<div class="tm-grid' + (cardsView === "side" ? " side" : "") + (!data ? " tm-wait" : "") + '">' + (() => { const card = (t) => {
      const ihk = ihKid.get(t.id), extP = ihk ? t.extPeople.filter((pp) => !ihk.members.includes(pp.uid)) : t.extPeople;
      const p = pct(t.done, t.due), on = pct(t.onTime, t.done), tp = pct(t.tracked, t.target);
      const isOpen = seePeople && open[t.id] !== false, pt = pst && pst.teams.find((x) => x.id === t.id);
      const dOpen = (kind, key) => drill && drill.tid === t.id && drill.kind === kind && String(drill.key || "") === String(key || "");
      return '<div class="tm-card" data-card="' + esc(t.id) + '" tabindex="0" role="button" aria-label="Open ' + esc(t.name) + ' in full" style="--tc:' + t.color + '"><div class="tm-head"><span class="tm-dot"></span><h3>' + esc(t.name) + '</h3><span class="ip-meta">' + t.members.length + (t.members.length === 1 ? " person" : " people") + "</span></div>" +
        '<button type="button" class="tm-big" data-drill="all" data-tid="' + esc(t.id) + '" aria-expanded="' + dOpen("all") + '" title="Show this team’s tasks"><span class="tm-pct">' + p + '<small>%</small></span><span class="tm-pl">done ' + trend(p, pt ? pct(pt.done, pt.due) : 0, pt && pt.due && t.due) + '<br><b>' + t.done + " of " + t.due + "</b> tasks " + (dOpen("all") ? "▾" : "▸") + "</span></button>" + bar(p, t.color) +
        (dOpen("all") ? drillHtml(t.tasks, "No tasks due in this period") : "") +
        '<div class="tm-stats">' +
          '<button type="button" class="tm-st" data-drill="ontime" data-tid="' + esc(t.id) + '" title="Open the team page at Done late (why on time is what it is)"><span>On time ›</span><b class="c-' + (t.done ? tone(on) : "mut") + '">' + (t.done ? on + "%" : "—") + " " + trend(on, pt ? pct(pt.onTime, pt.done) : 0, pt && pt.done && t.done) + "</b></button>" +
          (t.late ? '<button type="button" class="tm-st" data-drill="late" data-tid="' + esc(t.id) + '" aria-expanded="' + dOpen("late") + '" title="Show the late tasks"><span>Late, still open ' + (dOpen("late") ? "▾" : "▸") + '</span><b class="c-bad">' + t.late + "</b></button>" : '<div><span>Late, still open</span><b class="c-good">0</b></div>') +
          '<button type="button" class="tm-st" data-drill="person" data-tid="' + esc(t.id) + '" title="Open the team page at By person"><span>Tracked ›</span><b>' + (seePeople && t.trackedKnown ? hrs(t.tracked) : "—") + '</b><em>' + (!seePeople ? "admins only" : t.trackedKnown && t.target ? "of " + hrs(t.target) + " · " + tp + "%" : t.trackedKnown ? "" : "needs Admin token") + "</em></button>" +
          '<button type="button" class="tm-st" data-drill="todo" data-tid="' + esc(t.id) + '" title="Open the team page at Still to do"><span>Work done ›</span><b>' + hrs(t.estDone) + '</b><em>of ' + hrs(t.est) + " estimated</em></button>" +
        "</div>" +
        (dOpen("late") ? drillHtml(t.tasks.filter((x) => isLate(x, Date.now())), "No late tasks") : "") +
        (t.projects.length ? '<div class="tm-prj"><span class="tm-pl">Projects</span>' + t.projects.map((pj) => '<button type="button" class="tm-pj' + (!pj.found ? " nf" : pj.late ? " late" : pj.due && pj.done === pj.due ? " ok" : "") + (dOpen("proj", pj.name) ? " on" : "") + '" data-drill="proj" data-tid="' + esc(t.id) + '" data-key="' + esc(pj.name) + '"' + (pj.found ? ' data-clientp="' + esc(pj.name) + '"' : "") + ' title="' + esc(pj.name) + ": " + (!pj.found ? "no ClickUp list with this name - in ✎ Edit teams rename it, or write it as Name = ClickUp list name" : pj.due ? pj.done + " of " + pj.due + " done" + (pj.late ? ", " + pj.late + " late" : "") + " - click for the tasks" : "nothing due in this period") + '">' + esc(pj.name) + (pj.due ? " <b>" + pj.done + "/" + pj.due + "</b>" : "") + "</button>").join("") + "</div>" : "") +
        ((pj) => (pj ? drillHtml(pj.tasks, "Nothing due for " + pj.name + " in this period") : ""))(t.projects.find((pj) => dOpen("proj", pj.name))) +
        (t.pending && t.pending.length ? '<div class="tm-pend">Not found in ClickUp: ' + esc(t.pending.join(", ")) + " - add them in ✎ Edit teams.</div>" : "") +
        (seePeople ? '<button type="button" class="tm-tog" data-open="' + esc(t.id) + '" aria-expanded="' + isOpen + '">' + (isOpen ? "▾" : "▸") + " People</button>" : "") +
        (isOpen ? '<div class="tm-people"><div class="tm-dz" data-drop="in" data-tid="' + esc(t.id) + '">' + (t.people.length ? pHead + t.people.map((pp) => {
          return pRow(pp, t.id, t.color, t.done, t.name, { drag: dg(pp.uid, t.id) });
        }).join("") : '<p class="ip-meta">No people yet - ✎ Edit teams.</p>') + "</div>" +
          '<div class="tm-dz' + (extP.length ? "" : " empty") + '" data-drop="out" data-tid="' + esc(t.id) + '">' + (extP.length ? '<button type="button" class="tm-exth" data-extopen="' + esc(t.id) + '" aria-expanded="' + !!extOpen[t.id] + '" title="People who aren\'t on this team but have tasks in its clients\' lists this period. Their tasks count for this team. Click to show or hide them.">' + (extOpen[t.id] ? "▾" : "▸") + " Not on this team · " + extP.length + "</button>" + (!extOpen[t.id] ? "" : extP.map((pp) => {
            const nm = pName(pp);
            return pRow(pp, t.id, t.color, t.done, t.name, { ext: true, nm, drag: pp.uid === NONE ? "" : dg(pp.uid, ""), title: nm + (pp.uid === NONE ? "" : " (" + (pp.home ? "on " + pp.home : "not on a team") + ")") + " - show the tasks for this team" });
          }).join("")) : '<div class="tm-dzh">Drop here to take them off ' + esc(t.name) + "</div>") + "</div>" + ihHtml(t) + "</div>" : "") +
        '<button type="button" class="tm-more" data-drill="all" data-tid="' + esc(t.id) + '">Full details ›</button>' +
        "</div>";
    };
    return st.teams.filter((t) => !ihKids.has(t)).map(card).join("") + "</div>";
    })();
    return h;
  }

  // A team opened in full (click its card): the numbers, why on time is what it is,
  // what's late, what's next, and the same split by project and by person.
  function detailHtml(t, pt, trend, r) {
    const now = Date.now(), seePeople = canSeePeople();
    const dd = (ts) => (ts ? new Date(ts).toLocaleDateString(undefined, { month: "short", day: "numeric" }) : "");
    const endOf = (x) => weekEnd(x.due);
    const doneLate = t.tasks.filter((x) => x.done && x.due && x.closed && x.closed >= endOf(x));
    const lateOpen = t.tasks.filter((x) => isLate(x, now));
    const toDo = t.tasks.filter((x) => !x.done && !isLate(x, now));
    const doneOk = t.tasks.filter((x) => x.done && !doneLate.includes(x));
    const daysLate = (x) => Math.max(1, Math.ceil(((x.done ? x.closed : now) - endOf(x)) / DAY));
    const projOf = (x) => { const pj = t.projects.find((p) => p.tasks.some((y) => y.id === x.id)); return pj ? pj.name : (x.where && x.where[0]) || ""; };
    const top = (list, f) => { const m = new Map(); for (const x of list) for (const k of [].concat(f(x)).filter(Boolean)) m.set(k, (m.get(k) || 0) + 1); return [...m].sort((a, b) => b[1] - a[1]).slice(0, 3); };
    const p = pct(t.done, t.due), on = pct(t.onTime, t.done), tp = pct(t.tracked, t.target);
    const row = (x) => '<div class="td-row"><span class="tm-ds ' + (x.done ? (doneLate.includes(x) ? "dl" : "ok") : isLate(x, now) ? "late" : "") + '">' + (x.done ? "✓" : isLate(x, now) ? "!" : "•") + '</span><a href="' + esc(x.url) + '" target="_blank" rel="noopener" title="Open in ClickUp">' + esc(x.name) + "</a>" +
      '<span class="td-meta">' + (projOf(x) ? '<span class="td-cl">' + esc(projOf(x)) + "</span>" : "") + esc([x.due ? "due " + dd(x.due) : "", x.est ? hrs(x.est) : "", x.done ? "" : x.status].filter(Boolean).join(" · ")) + "</span>" +
      (seePeople ? stack(whoOf(x), 3) : "<span></span>") +
      '<span class="td-tag">' + (x.done ? (doneLate.includes(x) ? "done " + dd(x.closed) + " · " + daysLate(x) + (daysLate(x) === 1 ? " day" : " days") + " late" : "done " + dd(x.closed)) : isLate(x, now) ? daysLate(x) + (daysLate(x) === 1 ? " day" : " days") + " overdue" : "") + "</span></div>";
    const sec = (id, title, sub, list, none, closed) => '<section class="td-sec" id="td-' + id + '"><details' + (closed || !list.length ? "" : " open") + '><summary><h4>' + title + ' <span class="td-n">' + list.length + "</span></h4>" + (sub ? '<span class="ip-meta">' + sub + "</span>" : "") + "</summary>" +
      (list.length ? '<div class="td-list">' + list.slice().sort((a, b) => (a.due || 0) - (b.due || 0)).slice(0, 150).map(row).join("") + (list.length > 150 ? '<p class="ip-meta td-more">+ ' + (list.length - 150) + " more: narrow them down with the search or filters above.</p>" : "") + "</div>" : '<p class="ip-meta">' + none + "</p>") + "</details></section>";
    // Tasks: search, one client, one person
    const tkOn = !!(tkQ.trim() || tkC || tkP), words = tkQ.toLowerCase().split(/\s+/).filter(Boolean);
    const hit = (x) => (!tkC || projOf(x) === tkC) && (!tkP || ofPerson(x, tkP)) && words.every((w) => (x.name + " " + projOf(x) + " " + (seePeople ? (x.people || []).join(" ") : "") + " " + x.status).toLowerCase().includes(w));
    const F = (l) => (tkOn ? l.filter(hit) : l), tkNone = (s) => (tkOn ? "Nothing here matches the filters." : s);
    const opts = (first, cur, list) => '<option value=""' + (cur ? "" : " selected") + ">" + first + "</option>" + list.map(([v, l, n]) => '<option value="' + esc(v) + '"' + (v === cur ? " selected" : "") + ">" + esc(l) + " (" + n + ")</option>").join("");
    const cNames = [...t.tasks.reduce((m, x) => m.set(projOf(x), (m.get(projOf(x)) || 0) + 1), new Map())].filter((c) => c[0]).sort((a, b) => b[1] - a[1]).map(([k, n]) => [k, k, n]);
    if (tkC && !cNames.some((c) => c[0] === tkC)) cNames.unshift([tkC, tkC, 0]);
    const pNames = t.people.concat(t.extPeople).map((p) => [String(p.uid), pName(p), t.tasks.filter((x) => ofPerson(x, p.uid)).length]).filter((p) => p[2] || p[0] === tkP).sort((a, b) => b[2] - a[2]);
    if (tkP && !pNames.some((p) => p[0] === tkP)) pNames.unshift([tkP, nameOf(tkP), 0]);
    const tkBar = '<div class="td-find"><input type="search" data-tkq placeholder="Search these tasks" aria-label="Search these tasks"><select data-tkc aria-label="Client">' + opts("All clients", tkC, cNames) + "</select>" + (seePeople ? '<select data-tkp aria-label="Person">' + opts("Everyone", tkP, pNames) + "</select>" : "<span></span>") +
      '<span class="ip-meta" role="status">' + (tkOn ? t.tasks.filter(hit).length + " of " + t.tasks.length + " tasks" : t.tasks.length + " tasks") + '</span><button type="button" class="ip-btn sm" data-tkclear' + (tkOn ? "" : " disabled") + ">Clear</button></div>";
    // What to work on: plain sentences from the numbers above
    const tips = [];
    if (doneLate.length) {
      const avg = Math.round(doneLate.reduce((a, x) => a + daysLate(x), 0) / doneLate.length * 10) / 10;
      const tp2 = top(doneLate, projOf), pp = seePeople ? top(doneLate, (x) => x.people || []) : [];
      tips.push(doneLate.length + " of " + t.done + " finished tasks were closed after their due week (" + avg + (avg === 1 ? " day" : " days") + " late on average)" + (tp2.length ? ", mostly " + tp2.map((a) => a[0] + " (" + a[1] + ")").join(", ") : "") + (pp.length ? "; " + pp.map((a) => a[0] + " (" + a[1] + ")").join(", ") : "") + ". Closing a task within its due week, or moving the date before the week ends, keeps on time up.");
    }
    if (lateOpen.length) tips.push(lateOpen.length + (lateOpen.length === 1 ? " task is" : " tasks are") + " past due and still open" + ((a) => (a.length ? ", mostly " + a.map((b) => b[0] + " (" + b[1] + ")").join(", ") : ""))(top(lateOpen, projOf)) + ". Finish or re-date these first.");
    if (toDo.length) tips.push(toDo.length + " more " + (toDo.length === 1 ? "is" : "are") + " due later in this period (" + hrs(toDo.reduce((a, x) => a + (x.est || 0), 0)) + " estimated).");
    if (seePeople && t.trackedKnown && t.target && tp < 80) tips.push("Tracked time is " + tp + "% of the daily target so far (" + hrs(t.tracked) + " of " + hrs(t.target) + ").");
    if (t.skipped && t.skipped.length) { const who = top(t.skipped, (x) => x.people || []); tips.push(t.skipped.length + (t.skipped.length === 1 ? " task" : " tasks") + " in this team's clients' lists " + (t.skipped.length === 1 ? "is" : "are") + " not counted: only people on no team (such as the marketing team) are on " + (t.skipped.length === 1 ? "it" : "them") + (seePeople && who.length ? " (" + who.map((a) => a[0]).join(", ") + ")" : "") + ". Add a person to a team (Edit teams) to count their work."); }
    if (!tips.length || (tips.length === 1 && t.skipped && t.skipped.length)) tips.push(t.due ? "Everything due is done on time. Nothing to fix." : "Nothing is due for this team in this period.");
    const tile = (label, big, sub, cls, jump) => '<button type="button" class="td-tile" data-jump="' + jump + '" title="Show the details"><span>' + label + '</span><b class="' + (cls || "") + '">' + big + "</b>" + (sub ? "<em>" + sub + "</em>" : "") + "</button>";
    const pbtn = (pj, c) => (pj.found ? { ...c, h: '<button type="button" class="td-numbtn" data-projtasks="' + esc(pj.name) + '" title="Show the tasks behind this number">' + c.h + "</button>" } : c);
    const dlOf = (l) => l.filter((x) => x.done && x.due && x.closed && x.closed >= endOf(x)), noFile = (l) => l.some((x) => x.file === 2);
    const cLook = (pj) => pj.late > 0 || dlOf(pj.tasks).length > 0 || noFile(pj.tasks), cOpen = (pj) => pj.done < pj.due;
    const cKinds = [["all", "All clients", t.projects.length], ["look", "Needs a look", t.projects.filter(cLook).length, "Late work, work finished late, or a finished task with no link in File"], ["open", "Work left", t.projects.filter(cOpen).length, "Tasks of this period not done yet"], ["done", "All done", t.projects.filter((pj) => pj.due && !cOpen(pj)).length]];
    const cShow = t.projects.filter((pj) => cFilter === "look" ? cLook(pj) : cFilter === "open" ? cOpen(pj) : cFilter === "done" ? pj.due && !cOpen(pj) : true);
    const clientTable = () => tableHtml("proj", "By client", "click a client for its people and tasks · ↗ opens its Search Console and Analytics", [["name", "Client"]].concat(seePeople ? [["who", "People"]] : [], [["done", "Done"], ["left", "Still to do"], ["late", "Late, open"], ["dl", "Done late"], ["on", "On time"], ["file", "No File link"], ["est", "Work done"]]),
      cShow.map((pj) => {
        const by = new Map(); for (const x of pj.tasks) for (const [u, n] of whoOf(x)) by.set(u, [u, n, ((by.get(u) || [])[2] || 0) + 1]);
        const ppl = [...by.values()].sort((a, b) => b[2] - a[2]), isOpen = projOpen === pj.name;
        return { key: pj.name, cls: (pj.found ? "" : "nf") + (isOpen ? " sel" : ""), under: isOpen ? projPanel : "", cells: { name: { v: pj.name, t: pj.name, h: (pj.found ? '<button type="button" class="td-link td-who" aria-expanded="' + isOpen + '" data-projtasks="' + esc(pj.name) + '" title="Show this client\'s people and tasks"><i class="td-chev" aria-hidden="true">▸</i><span class="td-nm">' + esc(pj.name) + "<small>" + pj.due + (pj.due === 1 ? " task" : " tasks") + " this period</small></span></button>" : esc(pj.name)) + ' <button type="button" class="td-link" data-traf="' + esc(pj.name) + '" title="Open this client\'s site page with Search Console and Analytics" aria-label="Site page">↗</button>' },
          who: { v: ppl.length, t: ppl.map((p) => p[1]).join(", "), h: ppl.length ? stack(ppl, 5) : '<span class="ip-meta">—</span>' },
          done: pj.found ? pbtn(pj, progCell(pj.done, pj.due)) : { v: -2, t: "no list", h: '<span class="ip-meta">no ClickUp list</span>' }, left: numCell(pj.due - pj.done - pj.late), late: pbtn(pj, numCell(pj.late || 0, true)), dl: pbtn(pj, numCell(dlOf(pj.tasks).length, true)), on: onCell(pj.onTime, pj.done), file: fileCell(pj.tasks),
          est: { v: pj.estDone, t: hrs(pj.estDone) + " of " + hrs(pj.est), h: hrs(pj.estDone) + ' <span class="ip-meta">of ' + hrs(pj.est) + "</span>" } } };
      }), { tools: chips("cfilter", cFilter, cKinds), none: "No client matches this filter." });
    // One project's tasks for this period (the numbers in its row, task by task).
    const po = projOpen && t.projects.find((x) => x.name === projOpen);
    const projPanel = !po ? "" : (() => {
      const isMine = (x, uid) => (uid === NONE ? !(x.who && x.who.length) : (x.who || []).map(String).includes(String(uid)));
      const ALL = po.tasks, L = projPerson ? ALL.filter((x) => isMine(x, projPerson)) : ALL, dl = L.filter((x) => x.done && x.due && x.closed && x.closed >= endOf(x)), lo = L.filter((x) => isLate(x, now)), td = L.filter((x) => !x.done && !isLate(x, now)), ok = L.filter((x) => x.done && !dl.includes(x));
      const { grp } = roKit({ row, endOf, dd, daysLate, projOf, now });
      // Everyone with a task of this client in the period (from the tasks Teams already read: no ClickUp call).
      const known = t.people.concat(t.extPeople), by = new Map();
      for (const x of ALL) (x.who && x.who.length ? x.who : [NONE]).forEach((uid, k) => {
        const m = by.get(uid) || { uid, name: "", n: 0, done: 0, late: 0, dl: 0 }; by.set(uid, m);
        m.name = m.name || (uid === NONE ? "No one assigned" : ((o) => (o ? pName(o) : ""))(known.find((o) => String(o.uid) === String(uid))) || (x.people || [])[k] || "Someone");
        m.n++; if (x.done) m.done++; if (isLate(x, now)) m.late++; if (x.done && x.due && x.closed && x.closed >= endOf(x)) m.dl++;
      });
      const ppl = [...by.values()].sort((a, b) => b.n - a.n);
      const pick = projPerson ? ppl.find((m) => String(m.uid) === String(projPerson)) || null : null;
      const pbox = ppl.length ? '<div class="td-cppl">' + ppl.map((m) => '<button type="button" class="td-cp' + (String(projPerson) === String(m.uid) ? " on" : "") + '" data-cpperson="' + esc(m.uid) + '" aria-pressed="' + (String(projPerson) === String(m.uid)) + '" title="' + esc(m.name) + ": " + m.done + " of " + m.n + " done" + (m.late ? ", " + m.late + " late and still open" : "") + (m.dl ? ", " + m.dl + " done late" : "") + '">' + pic(m.uid, m.name) + "<span>" + esc(m.name) + "</span><b>" + m.done + "/" + m.n + "</b>" + (m.late ? '<em class="c-bad">' + m.late + " late</em>" : "") + (m.done ? '<span class="td-badge ' + tone(pct(m.done - m.dl, m.done)) + '">' + pct(m.done - m.dl, m.done) + "%</span>" : "") + "</button>").join("") + "</div>" : "";
      return '<section class="td-sec td-projpanel" id="td-projpanel"><div class="td-sh"><h4>' + esc(po.name) + (pick ? " · " + esc(pick.name) : "") + " · " + L.length + (L.length === 1 ? " task" : " tasks") + " this period</h4>" +
        '<span class="ip-meta">' + (L.length - td.length - lo.length) + " done, " + lo.length + " late and still open, " + td.length + " still to do · on time " + (ok.length + dl.length ? pct(ok.length, ok.length + dl.length) + "% (" + ok.length + " of " + (ok.length + dl.length) + ")" : "—") + " · every task due this period in its ClickUp list" + (po.target !== po.name ? " (" + esc(po.target) + ")" : "") + ', whoever it\'s assigned to</span><span class="sp"></span><button type="button" class="ip-btn sm" data-traf="' + esc(po.name) + '" title="This client\'s site page with Search Console and Analytics">Site ↗</button><button type="button" class="ip-btn sm" data-projtasks="' + esc(po.name) + '" title="Close">✕ Close</button></div>' +
        (ppl.length ? '<p class="td-cph">People on this client · ' + (pick ? "showing <b>" + esc(pick.name) + "</b>'s tasks here only · click again for everyone" : "click one to see only their tasks here") + "</p>" + pbox : "") +
        grp("Late, still open", lo, "Nothing overdue.") + grp("Still to do", td, "Nothing else due.") + grp("Done late", dl, "None - every finished task was on time.") + grp("Done on time", ok, "Nothing finished yet.", true) + "</section>";
    })();
    const tasksOf = new Map(t.people.concat(t.extPeople).map((p) => [p, t.tasks.filter((x) => ofPerson(x, p.uid))]));
    const pLook = (p) => p.late > 0 || dlOf(tasksOf.get(p)).length > 0 || noFile(tasksOf.get(p)), pAll = t.people.concat(t.extPeople);
    const pKinds = [["all", "Everyone", pAll.length], ["team", "This team", t.people.length], ["ext", "Helping out", t.extPeople.length, "Not on this team, but with tasks in its clients' lists"], ["look", "Needs a look", pAll.filter(pLook).length, "Late work, work finished late, or a finished task with no link in File"], ["open", "Work left", pAll.filter((p) => p.done < p.due).length, "Tasks of this period not done yet"]];
    const pShow = pAll.filter((p) => pFilter === "team" ? !p.ext : pFilter === "ext" ? p.ext : pFilter === "look" ? pLook(p) : pFilter === "open" ? p.done < p.due : true);
    const pPanel = seePeople && personOpen ? personPanel(t, { row, endOf, dd, daysLate, projOf, now }) : "";
    const pplTab = seePeople && pAll.length ? tableHtml("people", "By person", "click someone for their clients and tasks", [["name", "Person"], ["done", "Done"], ["left", "Still to do"], ["late", "Late, open"], ["dl", "Done late"], ["on", "On time"], ["file", "No File link"], ["tr", "Tracked"]],
      pShow.map((pp) => {
        const nm = pName(pp), L = tasksOf.get(pp), isOpen = personOpen === String(pp.uid), tag = pp.ext ? (pp.uid === NONE ? "no one assigned" : pp.home ? "on " + pp.home : "not on a team") : "";
        const nc = new Set(L.map(projOf).filter(Boolean)).size;
        return { ext: !!pp.ext, cls: (isOpen ? "sel" : "") + (pp.ext ? " ext" : ""), under: isOpen ? pPanel : "", cells: { name: { v: nm, t: nm + (tag ? " (" + tag + ")" : ""), h: '<button type="button" class="td-link td-who" aria-expanded="' + isOpen + '" data-person="' + esc(pp.uid) + '" title="Show ' + esc(nm) + '’s tasks"><i class="td-chev" aria-hidden="true">▸</i>' + pic(pp.uid, nm, "big") + '<span class="td-nm">' + esc(nm) + "<small>" + esc([tag, nc + (nc === 1 ? " client" : " clients")].filter(Boolean).join(" · ")) + "</small></span></button>" },
          done: progCell(pp.done, pp.due), left: numCell(pp.due - pp.done - pp.late), late: numCell(pp.late, true), dl: numCell(dlOf(L).length, true), on: onCell(pp.onTime, pp.done), file: fileCell(L),
          tr: { v: pp.trackedKnown ? pp.tracked : -1, t: pp.trackedKnown ? hrs(pp.tracked) : "", h: pp.trackedKnown ? '<span class="td-prog sm" title="' + pct(pp.tracked, pp.target) + '% of the daily target so far"><i style="width:' + Math.min(100, pct(pp.tracked, pp.target)) + '%"></i></span><b>' + hrs(pp.tracked) + "</b>" + (pp.target ? ' <span class="ip-meta">of ' + hrs(pp.target) + "</span>" : "") : '<span class="ip-meta">—</span>' } } };
      }), { tools: chips("pfilter", pFilter, pKinds), split: "Helping out: not on this team, but with tasks in its clients' lists", none: "No one matches this filter." }) : "";
    const others = teamsNow.filter((x) => x.id !== t.id), part = (k) => '<div class="td-pane" role="tabpanel" data-part="' + k + '"' + (pane === k ? "" : " hidden") + ">";
    summaryText = [t.name + " · " + PERIODS.find((x) => x[0] === period)[1] + " (" + dd(r.from) + " – " + dd(r.to) + ")",
      "Done: " + p + "% (" + t.done + " of " + t.due + ")", "On time: " + (t.done ? on + "%" : "—"), "Late, still open: " + lateOpen.length, "Still to do: " + toDo.length,
      seePeople && t.trackedKnown ? "Tracked: " + hrs(t.tracked) + (t.target ? " of " + hrs(t.target) : "") : "", "Work done: " + hrs(t.estDone) + " of " + hrs(t.est) + " estimated", "", "What to work on:"].filter((x, i) => x || i > 6).concat(tips.map((x) => "- " + x)).join("\n");
    exportRows = [["Section", "Task", "Project", "People", "Due", "Done", "Status"]].concat(
      [["Done late", doneLate], ["Late, still open", lateOpen], ["Still to do", toDo], ["Done on time", doneOk]].flatMap(([s, l]) => l.map((x) => [s, x.name, projOf(x), seePeople ? (x.people || []).join(", ") : "", dd(x.due), x.done ? dd(x.closed) : "", x.done ? (doneLate.includes(x) ? daysLate(x) + " days late" : "on time") : isLate(x, now) ? daysLate(x) + " days overdue" : "open"])));
    return '<div class="td" style="--tc:' + t.color + '">' +
      '<div class="td-bar"><button type="button" class="td-back" data-back title="Back to all teams (Esc)">← All teams</button>' +
        '<span class="td-switch">' + others.map((o) => '<button type="button" data-goteam="' + esc(o.id) + '" style="--oc:' + o.color + '"><i></i>' + esc(o.name) + "</button>").join("") + "</span>" +
        '<span class="sp"></span><button type="button" class="ip-btn" data-copysum title="Copy the numbers and What to work on">⧉ Copy summary</button><button type="button" class="ip-btn" data-xlsx title="Download everything on this page as an Excel workbook">⬇ Excel</button><button type="button" class="ip-btn" data-export title="Download every task on this page as a CSV file">⬇ CSV</button>' + repBtn("") +
        (repBusy || warnMsg || copyMsg ? '<div class="td-note' + (repBusy ? "" : warnMsg ? " warn" : " ok") + '" role="status">' + (repBusy ? '<i class="td-spin" aria-hidden="true"></i><span>' + esc("Reading the rest of " + repBusy + "'s numbers for the report…") + "</span>" : warnMsg ? "<span>" + esc(warnMsg) + '</span><button type="button" data-warnx aria-label="Close">✕</button>' : "<span>✓ " + esc(copyMsg) + "</span>") + "</div>" : "") + "</div>" +
      '<div class="td-top"><span class="tm-dot"></span><h3>' + esc(t.name) + '</h3><span class="ip-meta">' + t.members.length + (t.members.length === 1 ? " person" : " people") + " · " + esc(PERIODS.find((x) => x[0] === period)[1]) + " (" + dd(r.from) + " – " + dd(r.to) + ") · Esc goes back</span>" + "</div>" +
      '<div class="td-panes" role="tablist" aria-label="Parts of this page">' + PANES.map(([k, l]) => { const n = { tasks: t.tasks.length, clients: t.projects.length, people: seePeople ? t.people.length : 0 }[k];
        return '<button type="button" role="tab" data-pane="' + k + '" class="' + (pane === k ? "on" : "") + '" aria-selected="' + (pane === k) + '">' + esc(l) + (n ? " <span>" + n + "</span>" : "") + (k === "tasks" && lateOpen.length ? ' <em title="Late and still open">' + lateOpen.length + " late</em>" : "") + "</button>"; }).join("") + "</div>" +
      part("over") + '<div class="td-tiles">' +
        tile("Done", p + "%", t.done + " of " + t.due + " tasks " + trend(p, pt ? pct(pt.done, pt.due) : 0, pt && pt.due && t.due), "", "done") +
        tile("On time", t.done ? on + "%" : "—", t.onTime + " of " + t.done + " done on time " + trend(on, pt ? pct(pt.onTime, pt.done) : 0, pt && pt.done && t.done), "c-" + (t.done ? tone(on) : "mut"), "ontime") +
        tile("Late, still open", String(lateOpen.length), "past their due week", lateOpen.length ? "c-bad" : "c-good", "late") +
        tile("Still to do", String(toDo.length), "due later in this period", "", "todo") +
        tile("Tracked", seePeople && t.trackedKnown ? hrs(t.tracked) : "—", !seePeople ? "admins only" : t.trackedKnown && t.target ? "of " + hrs(t.target) + " · " + tp + "%" : "needs Admin token", "", "people") +
        tile("Work done", hrs(t.estDone), "of " + hrs(t.est) + " estimated", "", "proj") +
      "</div>" +
      '<div class="td-tips' + foldCls("tips") + '" data-fold="tips"><h4>' + foldBtn("tips", "What to work on") + '</h4><ul>' + tips.map((x) => '<li class="' + (/late on average/.test(x) ? "k-dl" : /past due/.test(x) ? "k-late" : /due later/.test(x) ? "k-todo" : /Tracked/.test(x) ? "k-tr" : "k-ok") + '">' + esc(x) + "</li>").join("") + "</ul></div>" +
      glanceHtml(t, r, { row, endOf, dd, daysLate, projOf, now }) + "</div>" +
      part("tasks") + tkBar + sec("ontime", "Done late", "why on time is " + (t.done ? on + "%" : "—") + ": finished after the due week (Friday)", F(doneLate), tkNone("None - every finished task was on time.")) +
      sec("late", "Late, still open", "past the due week and not done", F(lateOpen), tkNone("Nothing overdue.")) +
      sec("todo", "Still to do", "due later in this period", F(toDo), tkNone("Nothing else due."), !tkOn && doneLate.length + lateOpen.length > 0) +
      sec("done", "Done on time", "", F(doneOk), tkNone("Nothing finished yet."), !tkOn) + "</div>" +
      part("clients") + (t.projects.length ? clientTable() : '<p class="ip-meta">No clients on this team yet. Add them with Edit teams.</p>') + "</div>" +
      part("people") + (pplTab || '<p class="ip-meta">No people on this team yet. Add them with Edit teams.</p>') + "</div>" +
      part("traffic") + trafficHtml(t) + "</div>" +
      "</div>";
  }

  // A table you can sort (click a heading) and copy as rows for a sheet.
  // cols: [[key, label]]; rows: [{ cls, cells: { key: { v: sort value, t: text, h: html } } }]
  // What to work on / By project / By person fold away from their title (remembered).
  let folds = [];
  try { folds = JSON.parse(localStorage.getItem("tmFold") || "[]") || []; } catch (e) {}
  const foldCls = (id) => (folds.includes(id) ? " td-folded" : "");
  const foldBtn = (id, title) => '<button type="button" class="td-fold" data-foldbtn="' + id + '" aria-expanded="' + !folds.includes(id) + '" title="Show or hide"><span class="td-car" aria-hidden="true">▾</span>' + esc(title) + "</button>";
  document.addEventListener("click", (e) => {
    const b = e.target.closest && e.target.closest("[data-foldbtn]");
    if (!b) return;
    const id = b.getAttribute("data-foldbtn"), box = b.closest("[data-fold]");
    folds = folds.includes(id) ? folds.filter((x) => x !== id) : folds.concat(id);
    try { localStorage.setItem("tmFold", JSON.stringify(folds)); } catch (e2) {}
    if (box) box.classList.toggle("td-folded", folds.includes(id));
    b.setAttribute("aria-expanded", String(!folds.includes(id)));
  });
  // Overall, 0-100, from a person's (or team's) own tasks, so having many tasks is no advantage by itself. A part with
  // nothing to go on (nothing done yet, no estimates, tracked time not visible) is left out and the rest fill the 100.
  const SCORE = [["Tasks done", 35], ["On time", 25], ["Finished hours", 20], ["Tracked", 20]];
  function scoreOf(x) {
    if (!x.due) return { v: -1, tip: "No tasks due in this period" };
    const cap = (a, b) => Math.min(1, a / b);
    const got = [x.done / x.due, x.done ? x.onTime / x.done : null, x.target && x.est ? cap(x.estDone, x.target) : null, x.trackedKnown && x.target ? cap(x.tracked, x.target) : null];
    let sum = 0, of = 0;
    got.forEach((g, i) => { if (g != null) { sum += g * SCORE[i][1]; of += SCORE[i][1]; } });
    return { v: Math.round((sum / of) * 100), tip: SCORE.map(([n, w], i) => n + " " + (got[i] == null ? "not counted" : Math.round(got[i] * 100) + "%") + " (counts " + w + ")").join(" · ") };
  }
  // Ways to rank the People and Compare lists: [column, button, what it means].
  const RANKS = [["score", "Overall", "Score out of 100: tasks done 35, on time 25, finished estimated hours against the daily target 20, tracked time against the daily target 20. Hover a score for its parts."],
    ["n", "Most tasks", "Most tasks due in this period; the same number: more done first."], ["done", "Tasks done", "Most tasks finished; the same number: the higher % done first."],
    ["p", "% done", "Share of their own tasks finished; the same %: more tasks done first."], ["on", "On time", "Share of finished tasks done by the end of their due week; the same %: more tasks on time first."],
    ["tr", "Tracked", "Most hours tracked."], ["est", "Work done", "Most estimated hours finished."]];
  const RANKED = ["allpeople", "allteams"], RANK0 = () => ({ k: "score", dir: -1 });
  let byTeam = false;
  try { byTeam = localStorage.getItem("tmByTeam") === "1"; } catch (e) {}
  RANKED.forEach((id) => { try { const s = JSON.parse(localStorage.getItem("tmRank-" + id) || "null"); sortBy[id] = s && s.k && (s.dir === 1 || s.dir === -1) ? s : RANK0(); } catch (e) { sortBy[id] = RANK0(); } });
  function setSort(id, s) {
    if (s) sortBy[id] = s; else if (RANKED.includes(id)) sortBy[id] = RANK0(); else delete sortBy[id];
    if (RANKED.includes(id)) try { localStorage.setItem("tmRank-" + id, JSON.stringify(sortBy[id])); } catch (e) {}
  }
  // Highest first (dir -1) or lowest first; equal values by v2; a dash (-1) is always last.
  const none = (c) => c.v === -1;
  const cmpCells = (x, y, dir) => (typeof x.v === "string" ? x.v.localeCompare(y.v) * dir || (y.v2 || 0) - (x.v2 || 0) : none(x) !== none(y) ? none(x) - none(y) : ((x.v - y.v) || ((x.v2 || 0) - (y.v2 || 0))) * dir);
  // The # column: the place from the best, whichever way the list is turned; only a real tie shares a place.
  // Names and "Late, open" (more isn't better) are just counted from the top.
  function number(rows, s) {
    rows.forEach((r, i) => {
      const c = r.cells[s.k], plain = typeof c.v === "string" || s.k === "late";
      const n = plain ? i + 1 : none(c) ? 0 : 1 + rows.filter((o) => cmpCells(o.cells[s.k], c, -1) < 0).length;
      r.cells.no = { v: n, t: n ? String(n) : "", h: n ? '<span class="td-no' + (!plain && n <= 3 ? " top" : "") + '">' + n + "</span>" : '<span class="ip-meta">—</span>' };
    });
  }
  // Compare, People and Projects: every team in one sortable table. An In-house team follows its own team.
  function allHtml(view, all) {
    const list = all.filter((t) => !ihParent(t, all)).flatMap((t) => [t].concat(all.filter((k) => { const p = ihParent(k, all); return p && p.id === t.id; })));
    const share = (d, n) => ({ v: n ? d / n : -1, t: n ? pct(d, n) + "%" : "", h: n ? "<b>" + pct(d, n) + "%</b>" : '<span class="ip-meta">—</span>' });
    const time = (v, ok, of) => ({ v: ok ? v : -1, t: ok ? hrs(v) : "", h: ok ? hrs(v) + (of ? ' <span class="ip-meta">of ' + hrs(of) + "</span>" : "") : '<span class="ip-meta">—</span>' });
    const txt = (v, h) => ({ v, t: v, h: h || esc(v) });
    const team = (t) => txt(t.name, '<span class="tm-tn"><i></i>' + esc(t.name) + "</span>");
    const link = (attrs, inner, tip) => '<button type="button" class="td-link" ' + attrs + ' title="' + esc(tip) + '">' + inner + "</button>";
    // The numbers of a person or a team, the same columns for both; v2 settles equal values.
    const nums = (x) => { const s = scoreOf(x), some = x.due ? 1 : 0;
      return { score: { v: s.v, v2: x.done, t: s.v < 0 ? "" : String(s.v), h: s.v < 0 ? '<span class="ip-meta" title="' + esc(s.tip) + '">—</span>' : '<b class="td-score" title="' + esc(s.tip) + '">' + s.v + "</b>" },
        n: { ...numCell(x.due), v2: x.done }, done: { v: some ? x.done : -1, v2: some && x.done / x.due, t: String(x.done), h: '<span class="td-mini"><i style="width:' + pct(x.done, x.due) + '%"></i></span>' + x.done },
        p: { ...share(x.done, x.due), v2: x.done }, on: { ...onCell(x.onTime, x.done), v2: x.onTime }, late: numCell(x.late, true), tr: time(x.tracked, x.trackedKnown, x.target), est: { ...time(x.estDone, some, x.est), v2: x.est } }; };
    const COLS = [["score", "Overall"], ["n", "Tasks"], ["done", "Done"], ["p", "% done"], ["on", "On time"], ["late", "Late, open"], ["tr", "Tracked"], ["est", "Work done"]];
    const teamLink = (t) => '<span class="tm-tn"><i></i>' + link('data-drill="all" data-tid="' + esc(t.id) + '"', esc(t.name), "Open " + t.name) + "</span>";
    if (view === "compare") return tableHtml("allteams", "Teams compared", "click a team to open it", [["no", "#"], ["name", "Team"]].concat(COLS, [["ppl", "People"]]),
      list.map((t) => ({ tc: t.color, cells: { name: txt(t.name, teamLink(t)), ...nums(t), ppl: numCell(t.members.length) } })), { rank: true });
    if (view === "people") {
      const seen = new Set(), rows = [];
      for (const t of list) for (const pp of t.people) { if (seen.has(String(pp.uid))) continue; seen.add(String(pp.uid)); const nm = pName(pp);
        rows.push({ tc: t.color, cells: { name: txt(nm, link('data-person="' + esc(pp.uid) + '" data-tid="' + esc(t.id) + '"', pic(pp.uid, nm) + esc(nm), "Show " + nm + "’s tasks")), team: { ...team(t), v2: scoreOf(pp).v }, ...nums(pp) }, g: t.id }); }
      const heads = byTeam ? list.filter((t) => rows.some((r) => r.g === t.id)).map((t) => ({ tc: t.color, cls: "grp", g: t.id, cells: { name: txt(t.name, teamLink(t)), team: txt(t.name, '<span class="ip-meta">' + t.members.length + (t.members.length === 1 ? " person" : " people") + "</span>"), ...nums(t) } })) : null;
      return tableHtml("allpeople", "Everyone", "each person's own tasks · click a name for their tasks", [["no", "#"], ["name", "Person"], ["team", "Team"]].concat(COLS), rows, { rank: true, heads });
    }
    return tableHtml("allprojects", "Every project", "late work first · click a project for its tasks, or a heading to sort", [["name", "Project"], ["team", "Team"], ["done", "Done"], ["p", "%"], ["on", "On time"], ["late", "Late, open"], ["left", "Still to do"], ["est", "Work done"]],
      list.flatMap((t) => t.projects.map((pj) => ({ t, pj }))).sort((x, y) => y.pj.late - x.pj.late || y.pj.due - x.pj.due).map(({ t, pj }) => ({ tc: t.color, cls: pj.found ? "" : "nf", cells: { name: txt(pj.name, pj.found ? link('data-clientp="' + esc(pj.name) + '" data-drill="proj" data-tid="' + esc(t.id) + '"', esc(pj.name), "Show " + pj.name + "’s tasks") : '<span title="No ClickUp list with this name">' + esc(pj.name) + "</span>"), team: team(t), done: doneCell(pj.done, pj.due), p: share(pj.done, pj.due), on: onCell(pj.onTime, pj.done), late: numCell(pj.late, true), left: numCell(pj.due - pj.done - pj.late), est: time(pj.estDone, true, pj.est) } })));
  }
  // opt.rank: a # column and the Rank by buttons; opt.heads: one row per team, its people ranked under it.
  function tableHtml(id, title, sub, cols, rows, opt) {
    const o = opt || {}, under = (r) => (r.under ? '<tr class="td-under"><td colspan="' + cols.length + '"><div>' + r.under + "</div></td></tr>" : ""), s = o.rank && sortBy[id] && !(rows[0] && rows[0].cells[sortBy[id].k]) ? RANK0() : sortBy[id];
    const order = (l) => (s ? l.slice().sort((a, b) => cmpCells(a.cells[s.k], b.cells[s.k], s.dir)) : l);
    // first click on a heading: names A to Z, numbers highest first
    const first = (k) => (rows[0] && typeof rows[0].cells[k].v === "string" ? 1 : -1);
    rows = order(rows);
    if (o.heads) rows = (() => { const hs = order(o.heads); number(hs, s); return hs.flatMap((hd) => { const l = rows.filter((r) => r.g === hd.g); number(l, s); return [hd].concat(l); }); })();
    else if (o.rank) number(rows, s);
    if (o.split) rows = rows.filter((r) => !r.ext).concat(rows.filter((r) => r.ext));
    const splitAt = o.split ? rows.findIndex((r) => r.ext) : -1;
    const rk = o.rank && RANKS.find((x) => x[0] === s.k);
    const tools = o.rank ? '<div class="td-rank"><span class="ip-meta">Rank by</span><div class="td-rk" role="group" aria-label="Rank by">' + RANKS.map(([k, l, tip]) => '<button type="button" data-rankby="' + id + ":" + k + '" class="' + (s.k === k ? "on" : "") + '" aria-pressed="' + (s.k === k) + '" title="' + esc(tip) + '">' + l + "</button>").join("") + "</div>" +
      (id === "allpeople" ? '<button type="button" class="td-byteam' + (byTeam ? " on" : "") + '" data-byteam aria-pressed="' + byTeam + '" title="Rank the teams, and the people inside each team">Group by team</button>' : "") +
      '<p class="ip-meta">' + esc(rk ? rk[2] : "Sorted by " + (cols.find((c) => c[0] === s.k) || ["", ""])[1].toLowerCase() + ".") + (rk && s.dir > 0 ? " Turned around: the last place is on top." : "") + "</p></div>" : "";
    tables[id] = [cols.map((c) => c[1])].concat(rows.map((r) => cols.map((c) => r.cells[c[0]].t)));
    return '<section class="td-sec' + foldCls(id) + '" id="td-' + id + '" data-fold="' + id + '"><div class="td-sh"><h4>' + foldBtn(id, title) + "</h4>" + (sub ? '<span class="ip-meta">' + esc(sub) + "</span>" : "") + '<span class="sp"></span><button type="button" class="ip-btn sm" data-copytab="' + id + '" title="Copy this table (pastes into a sheet)">⧉ Copy</button></div>' + tools + (o.tools || "") +
      '<div class="td-tw"><table class="td-tab' + (o.rank ? " rank" : "") + '"><thead><tr>' + cols.map((c) => (c[0] === "no" ? '<th class="k-no" title="Place">#</th>' : '<th class="k-' + c[0] + (s && s.k === c[0] ? " by" : "") + '" aria-sort="' + (s && s.k === c[0] ? (s.dir > 0 ? "ascending" : "descending") : "none") + '"><button type="button" data-sort="' + id + ":" + c[0] + '" data-first="' + first(c[0]) + '" title="Sort by ' + esc(c[1].toLowerCase()) + '">' + esc(c[1]) + (s && s.k === c[0] ? (s.dir > 0 ? " ▲" : " ▼") : "") + "</button></th>")).join("") + "</tr></thead><tbody>" +
      (rows.length ? "" : '<tr class="td-none"><td colspan="' + cols.length + '">' + esc(o.none || "Nothing to show.") + "</td></tr>") +
      rows.map((r, n) => (n === splitAt ? '<tr class="td-split"><td colspan="' + cols.length + '">' + esc(o.split) + "</td></tr>" : "") + '<tr class="' + (r.cls || "") + '"' + (r.tc ? ' style="--tc:' + r.tc + '"' : "") + ">" + cols.map((c) => '<td class="k-' + c[0] + (o.rank && s.k === c[0] ? " by" : "") + '">' + r.cells[c[0]].h + "</td>").join("") + "</tr>" + under(r)).join("") + "</tbody></table></div></section>";
  }

  // Search & traffic per client site (Search Console + Analytics) for the last 7/14/28 days,
  // against the period before or against the first reading kept for that site (the
  // "starting point" of the team split). Reads go through GDATA_REPORT, like Site monitor.
  // names: the project's ClickUp list names, tried when the project's own name finds no site
  // ("Zed Home - Fern Duct" -> list "Fern Air Duct Cleaning SEO" -> site "Fern Air").
  function siteFor(target, names) {
    const host = (u) => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch (e) { return ""; } };
    const stem = (s) => host(s.url).replace(/\.[a-z.]+$/i, "");
    return (smSites || []).find((s) => nameMatch(target, s.name || "") || nameMatch(target, stem(s)))
      || (smSites || []).find((s) => (names || []).some((n) => (s.name && key(s.name).length >= 4 && nameMatch(s.name, n)) || (stem(s).length >= 5 && key(n).includes(key(stem(s))))))
      || null;
  }
  // A project's site: its own, else (a website kept inside another client's list, like
  // site.net in Acme SEO) the site of the project whose list holds its tasks.
  function projSite(pj, t) {
    const ln = (data && data.listNames) || {};
    const own = siteFor(pj.target || pj.name, (pj.lids || []).map((id) => ln[id]).filter(Boolean));
    if (own) return { site: own };
    const lists = new Set((pj.tasks || []).map((x) => x.list).filter(Boolean));
    const sf = (o) => siteFor(o.target || o.name, (o.lids || []).map((id) => ln[id]).filter(Boolean));
    const via = t.projects.find((o) => o !== pj && o.lids && o.lids.some((l) => lists.has(l)) && sf(o));
    return via ? { site: sf(via), via: via.name } : { site: null };
  }
  // Ranges: days from the 56 daily rows GDATA_REPORT keeps; months from GDATA_MONTHLY (24 months back).
  const RANGES = [["7d", "7 days"], ["14d", "14 days"], ["28d", "28 days"], ["3m", "3 months"], ["6m", "6 months"], ["12m", "12 months"]];
  const CMPS = [["prev", "Period before"], ["year", "Same time last year"], ["start", "Starting point"], ["none", "No comparison"]];
  const tfOpt = (() => {
    const d = { range: "28d", cmp: "prev", metric: "clicks" };
    let o; try { o = Object.assign(d, JSON.parse(localStorage.getItem("teamsTraffic") || "{}")); } catch (e) { o = d; }
    if (!RANGES.some((x) => x[0] === o.range)) o.range = [7, 14].includes(Number(o.days)) ? o.days + "d" : "28d";
    if (!CMPS.some((x) => x[0] === o.cmp)) o.cmp = "prev";
    o.client = ""; // opens on All clients: a client picked last time is not kept (it read as everyone's numbers)
    return o;
  })();
  const isMon = () => /m$/.test(tfOpt.range), rangeN = () => parseInt(tfOpt.range, 10);
  // Same time last year needs months; the starting point is a 28-day reading.
  const cmpOk = (c, R) => c === "none" || c === "prev" || (c === "year" ? /m$/.test(R) : R === "28d");
  const cmpWhy = (c) => (c === "year" ? "Same time last year is for 3, 6 or 12 months" : "The starting point is a 28-day reading: pick 28 days");
  const METRICS = [["clicks", "Search clicks"], ["imp", "Impressions"], ["organic", "Organic sessions"], ["keyEvents", "Key events (leads)"]];
  const ymBack = (k) => { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - k); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0"); };
  const ymdNow = () => { const d = new Date(); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); };
  // One site's numbers for the chosen window and the window before it, from the daily rows.
  function win(r, n) {
    const by = (a, b) => (a.d < b.d ? -1 : 1);
    const g = r && r.gsc, a = r && r.ga;
    const gs = g ? (g.prevDaily || []).concat(g.daily || []).slice().sort(by) : [], as = a ? (a.prevDaily || []).concat(a.daily || []).slice().sort(by) : [];
    const cut = (arr, from, to) => arr.slice(Math.max(0, arr.length - to), arr.length - from);
    const sum = (arr, k) => arr.reduce((s, x) => s + (Number(x[k]) || 0), 0);
    const pos = (arr) => { let w = 0, s = 0; for (const x of arr) if (x.pos != null && x.imp) { w += x.imp; s += x.pos * x.imp; } return w ? s / w : null; };
    const mk = (gA, aA) => ({ clicks: g ? sum(gA, "v") : null, imp: g ? sum(gA, "imp") : null, pos: g ? pos(gA) : null, organic: a ? sum(aA, "o") : null, keyEvents: null });
    const cur = mk(cut(gs, 0, n), cut(as, 0, n)), prev = mk(cut(gs, n, 2 * n), cut(as, n, 2 * n));
    if (n === 28) { if (g && g.cur) cur.pos = g.cur.pos; if (g && g.prev) prev.pos = g.prev.pos; if (a && a.cur) cur.keyEvents = a.cur.keyEvents; if (a && a.prev) prev.keyEvents = a.prev.keyEvents; }
    const ser = (gA, aA) => ({ clicks: gA.map((x) => Number(x.v) || 0), imp: gA.map((x) => Number(x.imp) || 0), organic: aA.map((x) => Number(x.o) || 0) });
    const src = gs.length ? gs : as;
    return { cur, prev, s: ser(cut(gs, 0, n), cut(as, 0, n)), ps: ser(cut(gs, n, 2 * n), cut(as, n, 2 * n)), dates: cut(src, 0, n).map((x) => x.d), pdates: cut(src, n, 2 * n).map((x) => x.d), gaDates: cut(as, 0, n).map((x) => x.d), gaPdates: cut(as, n, 2 * n).map((x) => x.d) }; // Analytics is 2 days ahead of Search Console
  }
  // The same from whole months (the last n complete months) and the n before, or the same months a year earlier.
  function monWin(m, n, cmp) {
    const g = m.gsc || null, a = m.ga || null, ks = [], bks = [];
    for (let k = n; k >= 1; k--) { ks.push(ymBack(k)); bks.push(ymBack(k + (cmp === "year" ? 12 : n))); }
    const kept = ymBack(16); // Search Console keeps 16 months: older months are unknown, not zero
    const sum = (arr, f) => arr.reduce((s, x) => s + (x ? Number(f(x)) || 0 : 0), 0);
    const agg = (keys) => {
      const gk = keys.map((k) => (g && g[k]) || null), ak = keys.map((k) => (a && a[k]) || null), gOk = !!g && keys.every((k) => k >= kept), imp = sum(gk, (x) => x.imp);
      return { clicks: gOk ? sum(gk, (x) => x.clicks) : null, imp: gOk ? imp : null, pos: gOk && imp ? sum(gk, (x) => x.posw) / imp : null, organic: a ? sum(ak, (x) => x.orgSessions) : null, keyEvents: a ? sum(ak, (x) => x.keyEvents) : null };
    };
    const ser = (keys) => ({ clicks: keys.map((k) => (g && g[k] ? g[k].clicks : 0)), imp: keys.map((k) => (g && g[k] ? g[k].imp : 0)), organic: keys.map((k) => (a && a[k] ? a[k].orgSessions : 0)), keyEvents: keys.map((k) => (a && a[k] ? a[k].keyEvents : 0)) });
    const prev = agg(bks), ps = ser(bks);
    if (prev.clicks == null) { ps.clicks = []; ps.imp = []; } // months Search Console no longer keeps: no line, not a line of zeros
    return { cur: agg(ks), prev, s: ser(ks), ps, dates: ks, pdates: bks };
  }
  // A site's window for the chosen range and comparison (null while it's being read).
  function V(u) {
    const n = rangeN();
    if (isMon()) { const x = traffic.mon[u]; if (!x || !x.m) return null; const w = monWin(x.m, n, tfOpt.cmp); if (tfOpt.cmp === "none") { w.prev = null; w.ps = {}; w.pdates = []; } return w; }
    const x = traffic.by[u]; if (!x || !x.r) return null;
    const w = win(x.r, n);
    if (tfOpt.cmp !== "prev") { w.prev = null; w.ps = {}; w.pdates = []; }
    return w;
  }
  const fmtN = (n) => (n == null ? "—" : n >= 999500 ? (n / 1e6).toFixed(n >= 9950000 ? 0 : 1) + "M" : n >= 10000 ? Math.round(n / 1000) + "k" : n >= 1000 ? (n / 1000).toFixed(1) + "k" : String(Math.round(n)));
  function chg(cur, base, lowerBetter) {
    if (cur == null || base == null) return "";
    if (!base) return cur ? '<em class="td-d up">new</em>' : "";
    const d = (cur - base) / Math.abs(base);
    if (Math.abs(d) < 0.005) return '<em class="td-d same" title="No change">± 0%</em>';
    const good = (d < 0) === !!lowerBetter;
    return '<em class="td-d ' + (good ? "up" : "dn") + '">' + (d > 0 ? "▲ " : "▼ ") + Math.abs(Math.round(d * 100)) + "%</em>";
  }
  const pctChg = (cur, base) => (cur == null || base == null || !base ? "" : Math.round(((cur - base) / Math.abs(base)) * 1000) / 10);
  // data-cx: hover a day / click for what the chart says (chart-explain.js; absent in exported reports)
  const cxA = (o) => (window.PcmChartExplain ? window.PcmChartExplain.attr(o) : "");
  function spark(cur, prev, o) {
    if (!cur || cur.length < 2) return "";
    o = o || {};
    const mx = Math.max(1, ...cur, ...(prev || [])), W = 96, Hh = 26, x = (i, l) => (i / (l - 1)) * W, y = (v) => Hh - 2 - (v / mx) * (Hh - 4);
    const line = (a) => a.map((v, i) => (i ? "L" : "M") + x(i, a.length).toFixed(1) + " " + y(v).toFixed(1)).join(" ");
    const s = (a) => a.reduce((p, v) => p + v, 0), up = !prev || !prev.length || s(cur) >= s(prev);
    return '<svg class="td-spark"' + cxA({ t: o.t || "Trend", d: o.d || [], s: [{ n: String(o.t || "Value").split(" · ")[0], v: cur, p: (prev || []).slice(-cur.length) }], g: [0, W, 2, Hh - 2, 0, mx, W] }) + ' viewBox="0 0 ' + W + " " + Hh + '" preserveAspectRatio="none" aria-hidden="true">' + (prev && prev.length > 1 ? '<path d="' + line(prev) + '" class="pv"/>' : "") + '<path d="' + line(cur) + '" class="' + (up ? "up" : "dn") + '"/></svg>';
  }
  // "2026-11" -> Nov 26, "2026-11-04" -> Nov 4
  const lab = (d, long) => (!d ? "" : /^\d{4}-\d{2}$/.test(d) ? new Date(d + "-15T12:00:00").toLocaleDateString(undefined, { month: "short", year: long ? "numeric" : "2-digit" }) : new Date(d + "T12:00:00").toLocaleDateString(undefined, { month: "short", day: "numeric", year: long ? "numeric" : undefined }));
  const span = (ds) => (ds && ds.length ? lab(ds[0], true) + (ds.length > 1 ? " – " + lab(ds[ds.length - 1], true) : "") : "");
  const niceTop = (mx) => { mx = Math.max(1, mx); const nice = Math.pow(10, Math.floor(Math.log10(mx))); return Math.ceil(mx / nice) * nice; };
  // A line chart; o.top fixes the scale (side-by-side charts share one), o.cmp draws it grey.
  function chart(cur, prev, dates, label, o) {
    o = o || {};
    if (!cur.length) return '<p class="ip-meta">No numbers for this period.</p>';
    const W = 720, Hh = 190, L = 44, B = 22, top = o.top || niceTop(Math.max(...cur, ...prev));
    const x = (i) => L + (i / Math.max(1, cur.length - 1)) * (W - L - 8), y = (v) => 8 + (1 - v / top) * (Hh - B - 8);
    const path = (a) => a.map((v, i) => (i ? "L" : "M") + x(i).toFixed(1) + " " + y(v).toFixed(1)).join(" ");
    const s = (a) => a.reduce((p, v) => p + v, 0), up = o.up != null ? o.up : !prev.length || s(cur) >= s(prev);
    let g = "";
    for (let k = 0; k <= 4; k++) { const v = (top / 4) * k; g += '<line x1="' + L + '" x2="' + (W - 8) + '" y1="' + y(v) + '" y2="' + y(v) + '" class="gl"/><text x="' + (L - 6) + '" y="' + (y(v) + 4) + '" class="ax" text-anchor="end">' + fmtN(v) + "</text>"; }
    const area = path(cur) + " L" + x(cur.length - 1) + " " + y(0) + " L" + x(0) + " " + y(0) + " Z";
    const dots = cur.map((v, i) => '<circle cx="' + x(i).toFixed(1) + '" cy="' + y(v).toFixed(1) + '" r="' + (cur.length <= 12 ? 4 : 7) + '" class="hit' + (cur.length <= 12 ? " pt" : "") + '"><title>' + lab(dates[i], true) + ": " + fmtN(v) + " " + label + (prev[i] != null ? " (before: " + fmtN(prev[i]) + ")" : "") + "</title></circle>").join("");
    const xl = cur.length <= 12 ? dates.map((d, i) => '<text x="' + x(i) + '" y="' + (Hh - 4) + '" class="ax" text-anchor="' + (i === 0 ? "start" : i === dates.length - 1 ? "end" : "middle") + '">' + lab(d) + "</text>").join("")
      : '<text x="' + L + '" y="' + (Hh - 4) + '" class="ax">' + lab(dates[0]) + '</text><text x="' + (W - 8) + '" y="' + (Hh - 4) + '" class="ax" text-anchor="end">' + lab(dates[dates.length - 1]) + "</text>";
    return '<svg class="td-chart ' + (o.cmp ? "cmp" : up ? "up" : "dn") + '"' + cxA({ t: label + (o.cmp ? " (the period before)" : ""), note: o.cmp ? "This is the earlier period, shown beside the current one for comparison." : undefined, d: dates, s: [{ n: label, v: cur, p: o.cmp ? [] : prev.slice(-cur.length) }], g: [L, W - 8, 8, Hh - B, 0, top, W] }) + ' viewBox="0 0 ' + W + " " + Hh + '" role="img" aria-label="' + esc(label) + '">' + g +
      '<path d="' + area + '" class="ar"/>' + (prev.length > 1 ? '<path d="' + path(prev.slice(-cur.length)) + '" class="pv"/>' : "") + '<path d="' + path(cur) + '" class="ln"/>' + dots + xl + "</svg>";
  }
  // Team totals per day (or month): each site once, lined up from the latest day.
  function sumSer(W, urls, key, which) {
    const n = Math.max(0, ...urls.map((u) => ((W[u][which] || {})[key] || []).length)), out = new Array(n).fill(0);
    for (const u of urls) { const a = (W[u][which] || {})[key] || []; a.forEach((v, i) => { out[i + (n - a.length)] += v; }); }
    return out;
  }
  // The starting point's progress: the 28-day totals kept once a day (teamHistory), all sites added up.
  function histSeries(urls, key, from) {
    const days = [...new Set(urls.flatMap((u) => Object.keys(hist[u] || {})))].filter((d) => d >= from).sort();
    return { dates: days, vals: days.map((d) => urls.reduce((s, u) => s + (Number(((hist[u] || {})[d] || {})[key]) || 0), 0)) };
  }
  function trafficState(t) {
    const mon = isMon(), n = rangeN(), R = tfOpt.range;
    const list = t.projects.map((pj) => ({ pj, ...projSite(pj, t) }));
    const urls = [...new Set(list.filter((x) => x.site).map((x) => x.site.url))];
    const W = {}; for (const u of urls) { const v = V(u); if (v) W[u] = v; }
    const useStart = tfOpt.cmp === "start" && R === "28d", startAt = Math.min(...urls.map((u) => (baseline[u] && baseline[u].at) || Infinity));
    const startFresh = useStart && isFinite(startAt) && Date.now() - startAt < 20 * H;
    const baseOf = (u) => (useStart ? (startFresh ? null : baseline[u] || null) : W[u] ? W[u].prev : null);
    // Client filter: the tiles and charts for one client's site; "" = all clients together. The table keeps every client.
    const only = tfOpt.client ? list.find((x) => x.pj.name === tfOpt.client && x.site) || null : null;
    const got = urls.filter((u) => W[u] && (!only || u === only.site.url));
    const sumOf = (fn, k) => { let any = false, s = 0; for (const u of got) { const o = fn(u); if (o && o[k] != null) { any = true; s += Number(o[k]) || 0; } } return any ? s : null; };
    const cmpName = tfOpt.cmp === "year" ? "Same time last year" : n + (mon ? " months" : " days") + " before";
    return { only, mon, n, R, list, urls, W, useStart, startAt, startFresh, baseOf, got, sumOf, cmpName, rl: RANGES.find((x) => x[0] === R)[1] };
  }
  // Key insights: what moved. One client: the searches and pages that lost / gained most (read when shown).
  // All clients together: which clients moved most, one click away (no extra Google reading).
  // Why a row moved, from its own numbers only.
  function moveWhy(r, k, up) {
    if (up && !r.ib) return "not shown in Google before";
    if (!up && !r.i) return "not shown in Google this time";
    const d = r.p != null && r.pb != null ? r.p - r.pb : 0, pos = Number(r.pb).toFixed(1) + " → " + Number(r.p).toFixed(1);
    if (up ? d <= -1 : d >= 1) return "ranks " + (up ? "higher" : "lower") + ": position " + pos;
    if (k === "imp") return "position about the same";
    const s = r.ib ? (r.i - r.ib) / r.ib : 0;
    if (up ? s >= 0.15 : s <= -0.15) return "shown " + (up ? "more" : "less") + " often: " + fmtN(r.ib) + " → " + fmtN(r.i) + " impressions";
    return "shown about as often, clicked " + (up ? "more" : "less");
  }
  // The dates a view compares, and the name its searches and pages are kept under.
  function mvView(u, w) {
    const end = (d) => { if (d.length > 7) return d; const x = new Date(Date.UTC(+d.slice(0, 4), +d.slice(5, 7), 0)); return x.toISOString().slice(0, 10); };
    const first = (d) => (d.length > 7 ? d : d + "-01"), rng = (ds) => [first(ds[0]), end(ds[ds.length - 1])];
    const a = rng(w.dates), b = rng(w.pdates); return { u, a, b, key: [u, ...a, ...b].join("|") };
  }
  async function readMoves(v) {
    traffic.mv[v.key] = { wait: true };
    const r = await ask({ type: "GDATA_MOVES", url: v.u, a: v.a, b: v.b }, 120000);
    traffic.mv[v.key] = r && r.ok ? r : { err: (r && (r.err || r.error)) || "Couldn't read Search Console" };
    if (detail) paint();
  }
  // The clients in the list are read before anyone clicks them: one at a time, after the wins search, while a team is open.
  let mvQueue = [], mvBusy = false;
  async function readAhead(list) {
    mvQueue = list;
    if (mvBusy) return;
    mvBusy = true;
    try { while (mvQueue.length && detail && !traffic.loading && !traffic.loadingM) { const v = mvQueue.shift(); if (!traffic.mv[v.key]) await readMoves(v); } } finally { mvBusy = false; }
  }
  const allBtn = '<button type="button" class="ip-btn sm" data-allclients title="Back to the list with every client">← All clients</button>';
  function insightsHtml(S, mt) {
    const k = mt === "imp" ? "imp" : "clicks", noun = k === "imp" ? "impressions" : "search clicks";
    const box = (title, sub, body) => '<div class="td-chartbox td-ki"><div class="td-sh">' + (S.only ? allBtn : "") + '<b>Key insights' + title + '</b><span class="ip-meta">' + sub + "</span></div>" + body + "</div>";
    if (tfOpt.cmp !== "prev" && tfOpt.cmp !== "year") return box("", "Compare with Period before" + (S.mon ? " or Same time last year" : "") + " to see what went down or up.", "");
    const num = (n) => Math.round(n).toLocaleString(), Noun = noun[0].toUpperCase() + noun.slice(1);
    if (!S.only) {
      const seen = new Set(), rows = S.list.filter((x) => x.site && !x.via && S.W[x.site.url] && !seen.has(x.site.url) && seen.add(x.site.url)).map((x) => { const w = S.W[x.site.url]; return { n: x.pj.name, u: x.site.url, w, c: w.cur[k], b: w.prev && w.prev[k] }; }).filter((x) => x.c != null && x.b != null);
      if (!rows.length) return "";
      const part = (s) => rows.filter((x) => (x.c - x.b) * s > 0).sort((x, y) => ((y.c - y.b) - (x.c - x.b)) * s).slice(0, 5);
      const col = (h, l, cls) => '<div><h5>' + h + "</h5>" + (l.length ? '<div class="td-kc td-kch"><span>Client</span><span>Change</span><span>' + (k === "imp" ? "Impressions" : "Clicks") + " before → now</span></div>" + l.map((x) => '<button type="button" class="td-kc" data-mvclient="' + esc(x.n) + '" title="Show which searches and pages moved"><span>' + esc(x.n) + '</span><em class="td-d ' + cls + '">' + (x.c > x.b ? "+" : "−") + num(Math.abs(x.c - x.b)) + '</em><span class="ip-meta">' + num(x.b) + " → " + num(x.c) + "</span></button>").join("") : '<p class="ip-meta">None</p>') + "</div>";
      const dn = part(-1), up = part(1), views = up.concat(dn).filter((x) => x.w.dates.length && x.w.pdates.length).map((x) => mvView(x.u, x.w)), ready = views.filter((v) => traffic.mv[v.key] && !traffic.mv[v.key].wait).length, todo = views.filter((v) => !traffic.mv[v.key]);
      if (todo.length && !traffic.loading && !traffic.loadingM) setTimeout(() => readAhead(todo), 0);
      return box("", "Which clients moved the " + noun + " most. The numbers are " + noun + ": before is " + esc(span(rows[0].w.pdates)) + ", now is " + esc(span(rows[0].w.dates)) + ". Click a client for its searches and pages.", '<div class="td-ki2">' + col("Went down most", dn, "dn") + col("Went up most", up, "up") + "</div>" +
        (views.length ? '<p class="ip-meta td-ahead" role="status">' + (ready < views.length ? '<i class="td-spin" aria-hidden="true"></i>Getting their searches and pages ready in the background: ' + ready + " of " + views.length + ". You can click any client now." : "✓ Every client here is ready to open.") + "</p>" : ""));
    }
    const u = S.only.site.url, w = S.W[u];
    if (!w || w.cur[k] == null) return ""; // still being read, or no Search Console
    if (!w.prev || w.prev[k] == null || !w.dates.length || !w.pdates.length) return box(" · " + esc(S.only.pj.name), "Search Console has no numbers for " + esc(S.cmpName.toLowerCase()) + (S.mon ? " (it keeps 16 months)" : "") + ", so searches and pages can't be compared. Pick a shorter period.", "");
    const v = mvView(u, w), key = v.key, m = traffic.mv[key];
    if (!m) setTimeout(() => { if (!traffic.mv[key]) readMoves(v); }, 0);
    const who = " · " + esc(S.only.pj.name);
    if (!m || m.wait) return box(who, "Reading searches and pages from Search Console…", "");
    if (m.err) return box(who, "", '<p class="td-why">' + esc(m.err) + ' <button type="button" class="ip-btn sm" data-mvretry="' + esc(key) + '">Try again</button></p>');
    const diff = w.cur[k] - w.prev[k], vk = key + "|" + k, dir = mvDir[vk] || (diff < 0 && !mvUp ? "down" : "up"), up = dir === "up";
    const path = (p) => { try { const x = new URL(p); return decodeURI(x.pathname + x.search) || "/"; } catch (e) { return p; } };
    const row = (r, page) => { const c = k === "imp" ? r.i : r.c, was = k === "imp" ? r.ib : r.cb, nm = page ? path(r.k) : r.k;
      return '<tr><td class="td-kn">' + (page && /^https?:\/\//i.test(r.k) ? '<a href="' + esc(r.k) + '" target="_blank" rel="noopener" title="' + esc(r.k) + '">' + esc(nm) + "</a>" : "<span title=\"" + esc(nm) + '">' + esc(nm) + "</span>") + "<small>" + esc(moveWhy(r, k, up)) + '</small></td><td><em class="td-d ' + (up ? "up" : "dn") + '">' + (up ? "+" : "−") + num(Math.abs(c - was)) + "</em></td><td>" + num(was) + " → " + num(c) + "</td></tr>"; };
    const tab = (h, l, page) => "<div><h5>" + h + "</h5>" + (l.length ? '<table class="td-kt"><thead><tr><th>' + (page ? "Page" : "Search") + '</th><th title="How many more or fewer ' + noun + '">Change</th><th title="' + Noun + ' in the earlier period, then in this one">' + (k === "imp" ? "Impressions" : "Clicks") + " before → now</th></tr></thead><tbody>" + l.slice(0, 5).map((r) => row(r, page)).join("") + "</tbody></table>" : '<p class="ip-meta">None ' + (up ? "went up" : "went down") + ".</p>") + "</div>";
    const btn = (v, l) => '<button type="button" data-mvdir="' + esc(vk + "|" + v) + '" class="' + (dir === v ? "on" : "") + '">' + l + "</button>";
    const head = Noun + (diff ? (diff < 0 ? " fell from " : " rose from ") + num(w.prev[k]) + " (" + span(w.pdates) + ") to " + num(w.cur[k]) + " (" + span(w.dates) + ")." : " stayed at " + num(w.cur[k]) + ".");
    return box(who, esc(head) + '</span><span class="sp"></span><span class="td-seg">' + btn("down", "▼ Went down") + btn("up", "▲ Went up"), '<div class="td-ki2">' + tab("Searches", m.q[k][dir], false) + tab("Pages", m.pg[k][dir], true) + '</div><p class="ip-meta">Google leaves out very rare searches, so the searches don\'t add up to the total.</p>');
  }
  // ★ Show wins: every period and comparison tried for you, only what went up (3% or more, and more than a
  // handful). A period with days or months missing on either side is skipped: it would look like growth.
  const WIN_MIN = { clicks: 5, imp: 50, organic: 5, keyEvents: 2, pos: 0.3 };
  function siteWins(u) {
    const out = [], d = (traffic.by[u] || {}).r, m = (traffic.mon[u] || {}).m;
    out.tried = {}; // range|cmp -> how many numbers could be compared there (7 and 14 days have no leads)
    const add = (w, range, cmp, ok) => { for (const k of Object.keys(WIN_MIN)) {
      const c = w.cur[k], b = w.prev[k]; if (c == null || !b || !c || !ok(k)) continue;
      out.tried[range + "|" + cmp] = (out.tried[range + "|" + cmp] || 0) + 1;
      const up = k === "pos" ? b - c : c - b, pct = up / b;
      if (up >= WIN_MIN[k] && pct >= 0.03) out.push({ k, range, cmp, c, b, pct });
    } };
    if (d) for (const n of [7, 14, 28]) { const w = win(d, n); add(w, n + "d", "prev", (k) => { const s = k === "organic" || k === "keyEvents" ? "organic" : "clicks"; return w.s[s].length === n && w.ps[s].length === n; }); }
    if (m) for (const n of [3, 6, 12]) for (const cmp of ["prev", "year"]) { const w = monWin(m, n, cmp), ks = w.dates.concat(w.pdates);
      if (n === 12 && cmp === "year") continue; // the same months as the 12 before
      add(w, n + "m", cmp, (k) => ks.every((x) => (k === "organic" || k === "keyEvents" ? m.ga && m.ga[x] && m.ga[x].sessions > 0 : m.gsc && m.gsc[x] && m.gsc[x].days >= 25))); }
    return out.sort((a, b) => b.pct - a.pct);
  }
  // The search for wins runs by itself: the days first, then the months, the picked client before the others,
  // never more than 3 sites at once. The line always says how far it is and what it found.
  let winFirst = ""; // the picked client's site: read next
  const NAMES = () => Object.fromEntries(METRICS.concat([["pos", "Average position"]]));
  const winNum = (k, v) => (k === "pos" ? v.toFixed(1) : Math.round(v).toLocaleString());
  function winsHtml(S) {
    winFirst = S.only ? S.only.site.url : "";
    const mine = S.only ? [S.only] : S.list.filter((x, i, l) => x.site && !x.via && l.findIndex((y) => y.site && !y.via && y.site.url === x.site.url) === i);
    if (!mine.length) return "";
    const left = (mon) => S.urls.some((u) => !(mon ? traffic.mon : traffic.by)[u]), busy = () => traffic.loading || traffic.loadingM;
    if (!busy() && (left(false) || left(true))) setTimeout(() => { if (!busy()) loadTraffic(S.urls, !left(false)); }, 0);
    const total = mine.length * 2, read = mine.reduce((n, x) => n + (traffic.by[x.site.url] ? 1 : 0) + (traffic.mon[x.site.url] ? 1 : 0), 0), wait = read < total;
    const failed = mine.filter((x) => (traffic.by[x.site.url] || {}).err || (traffic.mon[x.site.url] || {}).err).length;
    const NM = NAMES(), f = winNum;
    const per = (w) => RANGES.find((x) => x[0] === w.range)[1] + (w.cmp === "year" ? " vs last year" : ""), pc = (w) => Math.round(w.pct * 100) + "%";
    const all = mine.map((x) => { const l = siteWins(x.site.url); return { n: x.pj.name, raw: l, l: S.only ? l : l.filter((w, i) => l.findIndex((y) => y.k === w.k) === i) }; }).filter((x) => x.l.length), found = all.reduce((n, x) => n + x.l.length, 0);
    // where they were found: each period and comparison with a win, and how many (numbers for one client, clients for all)
    const spots = RANGES.flatMap(([range]) => (range === "3m" || range === "6m" ? ["prev", "year"] : ["prev"]).map((cmp) => { const hit = all.map((x) => x.raw.filter((w) => w.range === range && w.cmp === cmp)).filter((l) => l.length), one = S.only && hit[0] ? hit[0] : []; return { range, cmp, n: S.only ? one.length : hit.length, one }; }));
    // The best period: for one client the biggest rise in search clicks (else the first number that rose), for all clients the one where most went up.
    const inP = spots.filter((x) => x.n), topK = S.only && found ? Object.keys(NM).find((m) => all[0].l.some((w) => w.k === m)) : "", rise = (x) => (S.only ? (x.one.find((w) => w.k === topK) || { pct: 0 }).pct : x.n), most = Math.max(0, ...inP.map(rise)), isBest = (x) => inP.length > 1 && rise(x) === most && inP.some((y) => rise(y) < most) && (!S.only || inP.find((y) => rise(y) === most) === x); // one client: one Best, the shorter period on a tie
    const SHORT = { clicks: "clicks", imp: "impressions", organic: "organic sessions", keyEvents: "leads", pos: "position" };
    const inChip = (x) => { if (!S.only) return '<em class="td-d up">▲ ' + x.n + " of " + mine.length + " clients</em>"; const w = x.one.find((y) => y.k === topK); return (w ? '<em class="td-d up">▲ ' + SHORT[topK] + " " + pc(w) + "</em>" : "") + '<span class="ip-meta">' + x.n + " of " + (all[0].raw.tried[x.range + "|" + x.cmp] || x.n) + " numbers rose</span>"; };
    const chipTip = (x) => (S.only ? "Went up: " + x.one.map((w) => NM[w.k] + " " + pc(w) + " (" + f(w.k, w.b) + " → " + f(w.k, w.c) + ")").join(", ") + ". " : "") + "Show this period on the charts";
    const where = !inP.length ? "" : '<div class="td-winper"><span class="ip-meta">' + (inP.length === 1 ? "Found in one period only:" : "Found in " + inP.length + " of " + spots.length + " periods:") + "</span>" + inP.map((x) => '<button type="button" class="td-win' + (tfOpt.range === x.range && tfOpt.cmp === x.cmp ? " on" : "") + (isBest(x) ? " best" : "") + '" data-winper="' + x.range + "|" + x.cmp + '" title="' + esc(chipTip(x)) + '">' + (isBest(x) ? '<b class="td-best">★ ' + (S.only ? "Best" : "Most clients") + (wait ? " so far" : "") + "</b>" : "") + "<span>" + esc(per(x)) + "</span>" + inChip(x) + "</button>").join("") + "</div>" +
      (inP.some(isBest) ? '<p class="ip-meta td-winkey">' + (S.only ? "★ Best = the biggest rise in " + SHORT[topK] + " against the period before it (or last year)." : "★ Most clients = the period where the most clients went up.") + "</p>" : "");
    const nPer = (l) => new Set(l.map((w) => w.range + w.cmp)).size;
    // the first thing worth knowing: the most recent rise, and a longer period where it is even better
    let lead = "";
    if (S.only && found) {
      const l = all[0].l, k = Object.keys(NM).find((m) => l.some((w) => w.k === m)), same = l.filter((w) => w.k === k), ord = (w) => RANGES.findIndex((r) => r[0] === w.range) * 2 + (w.cmp === "year" ? 1 : 0);
      const near = same.slice().sort((a, b) => ord(a) - ord(b))[0], best = same[0];
      lead = best !== near && best.pct > near.pct ? "Best: " + NM[k].toLowerCase() + (k === "pos" ? " better by " : " up ") + pc(best) + " in " + per(best) + ". Most recent: " + pc(near) + " in " + per(near) + "." : NM[k] + (k === "pos" ? " better by " : " up ") + pc(near) + " in " + per(near) + (same.length > 1 && !wait ? ", the best of the periods checked" : "") + ".";
    } else if (found) lead = all.length + " of " + mine.length + " clients went up somewhere.";
    const n = found + (found === 1 ? " win" : " wins"), prog = S.only ? (traffic.by[S.only.site.url] ? "checking 3 to 12 months" : "checking the last 7 to 28 days") : read + " of " + total + " checks done";
    const msg = wait ? (found ? n + " found so far, still searching (" + prog + "). You can look at these now." : "Searching for wins: " + prog + ". None found yet.")
      : found ? n + " found." : failed === mine.length ? "Couldn't look for wins: the Google numbers couldn't be read." : "No wins found: nothing went up by 3% or more in any period.";
    const chip = (w, name, withK) => '<button type="button" class="td-win" data-win="' + esc([w.range, w.cmp, w.k, name].join("|")) + '" title="Show this on the charts and in Key insights"><span>' + esc((withK ? NM[w.k] + " · " : "") + per(w)) + '</span><em class="td-d up">▲ ' + pc(w) + '</em><span class="ip-meta">' + f(w.k, w.b) + " → " + f(w.k, w.c) + "</span></button>";
    const line = (h, chips, sub) => '<div class="td-winrow"><b>' + esc(h) + (sub ? "<small>" + sub + "</small>" : "") + "</b><div>" + chips + "</div></div>";
    const rows = !winsOn || !found ? "" : S.only ? Object.keys(NM).map((k) => { const x = all[0].l.filter((w) => w.k === k); return x.length ? line(NM[k], x.map((w) => chip(w, S.only.pj.name, false)).join("")) : ""; }).join("")
      : all.slice().sort((a, b) => b.l[0].pct - a.l[0].pct).map((x) => line(x.n, x.l.map((w) => chip(w, x.n, true)).join(""), "up in " + nPer(x.raw) + " of " + spots.length + " periods")).join("");
    return '<div class="td-chartbox td-wins' + (found ? " got" : "") + '"><div class="td-winhead">' + (wait ? '<i class="td-spin" aria-hidden="true"></i>' : '<span aria-hidden="true">' + (found ? "★" : "–") + "</span>") +
      '<span role="status"><b>' + esc(msg) + "</b>" + (lead ? " " + esc(lead) : "") + (failed && failed < mine.length ? ' <span class="ip-meta">' + failed + (failed === 1 ? " client" : " clients") + " couldn't be read in full.</span>" : failed && S.only && found ? ' <span class="ip-meta">Some periods couldn\'t be read.</span>' : "") + "</span>" +
      (found ? '<button type="button" class="ip-btn sm" data-wins aria-expanded="' + winsOn + '">' + (winsOn ? "Hide ▴" : "See wins ▾") + "</button>" : "") + (S.only ? allBtn : "") + "</div>" + where + (rows ? '<p class="ip-meta td-winkey">Each one shows ' + (S.only ? "the period" : "the number and period") + ", how much it went up (▲ %), and the number before → now. Click one to see it on the charts, with the searches and pages behind it.</p>" + rows : "") + "</div>";
  }
  function trafficHtml(t) {
    const S = trafficState(t), { mon, n, W, useStart, startAt, startFresh, baseOf, got, sumOf } = S;
    const who = S.only ? S.only.pj.name : "", whoTxt = who ? " · " + who : "";
    const box = mon ? traffic.mon : traffic.by, flag = mon ? "loadingM" : "loading";
    if (!traffic[flag] && S.urls.some((u) => !box[u])) setTimeout(() => loadTraffic(S.urls, mon), 0);
    const cell = (cur, base, f, lb) => ({ v: cur == null ? -1 : cur, t: cur == null ? "" : f(cur), h: cur == null ? '<span class="ip-meta">—</span>' : '<span class="td-num">' + f(cur) + "</span>" + chg(cur, base, lb) });
    const keOff = !mon && n !== 28, mt = tfOpt.metric === "keyEvents" && keOff ? "clicks" : tfOpt.metric;
    const seen = new Set();
    trafExport = [["Client", "Site", "Clicks", "Clicks (compared)", "Clicks change %", "Impressions", "Impressions (compared)", "Impressions change %", "Avg position", "Avg position (compared)", "Organic sessions", "Organic sessions (compared)", "Organic change %", "Key events", "Key events (compared)", "Note"]];
    dailyExport = [["Client", "Site", mon ? "Month" : "Day", "Clicks", "Impressions", "Organic sessions"].concat(mon ? ["Key events"] : [])];
    const rows = S.list.map(({ pj, site, via }) => {
      const g = site && box[site.url], w = site && W[site.url], b = site ? baseOf(site.url) : null;
      const why = !site ? "No site in Site monitor" : !g ? "Reading…" : g.err ? g.err : "";
      const tag = via ? '<span class="td-via" title="Counted on ' + esc(via) + '\'s site">on ' + esc(via) + "'s site</span>" : "";
      const name = { v: pj.name, t: pj.name + (via ? " (" + via + ")" : ""), h: '<button type="button" class="td-link" data-traf="' + esc(pj.name) + '">' + esc(pj.name) + ' <span aria-hidden="true">↗</span></button>' + tag + (w && !via ? '<button type="button" class="td-rep" data-clientrep="' + esc(pj.name) + '" title="Download a Word report of what went up for this site, to share"' + (repBusy ? " disabled" : "") + ">⬇ Report</button>" : "") };
      if (!w) { trafExport.push([pj.name, site ? site.url : "", "", "", "", "", "", "", "", "", "", "", "", "", "", why]); return { cls: "", cells: { name, clicks: { v: -1, t: why, h: '<span class="td-why">' + esc(why) + "</span>" }, imp: { v: -1, t: "", h: "" }, pos: { v: -1, t: "", h: "" }, org: { v: -1, t: "", h: "" }, ke: { v: -1, t: "", h: "" }, tr: { v: -1, t: "", h: "" } } }; }
      const m = w.cur, dup = seen.has(site.url), bb = b || {}; seen.add(site.url);
      const r1 = (v) => (v == null ? "" : Math.round(v * 10) / 10);
      trafExport.push([pj.name, site.url, m.clicks, bb.clicks, pctChg(m.clicks, bb.clicks), m.imp, bb.imp, pctChg(m.imp, bb.imp), r1(m.pos), r1(bb.pos), m.organic, bb.organic, pctChg(m.organic, bb.organic), m.keyEvents, bb.keyEvents, via ? "on " + via + "'s site" : ""]);
      if (!dup) w.dates.forEach((d, i) => dailyExport.push([pj.name, site.url, d, (w.s.clicks || [])[i], (w.s.imp || [])[i], (w.s.organic || [])[i]].concat(mon ? [(w.s.keyEvents || [])[i]] : [])));
      return { cls: dup ? "dup" : "", cells: { name, clicks: cell(m.clicks, bb.clicks, fmtN), imp: cell(m.imp, bb.imp, fmtN), pos: cell(m.pos, bb.pos, (x) => x.toFixed(1), true), org: cell(m.organic, bb.organic, fmtN), ke: cell(m.keyEvents, bb.keyEvents, fmtN),
        tr: { v: 0, t: "", h: spark(w.s[mt] || w.s.clicks || [], (w.ps || {})[mt] || [], { t: (METRICS.find(([k]) => k === mt) || [, "Search clicks"])[1] + " · " + (site.name || site.url), d: w.dates }) } } };
    });
    const tile = (k, label) => { const off = k === "keyEvents" && keOff, cur = sumOf((u) => W[u].cur, k), base = sumOf(baseOf, k);
      return '<button type="button" class="td-tile td-mt' + (mt === k ? " on" : "") + '" data-metric="' + k + '"' + (off ? " disabled" : "") + ' title="' + (off ? "Key events are read for 28 days or whole months" : "Show " + label + " on the charts") + '"><span>' + label + "</span><b>" + (off ? "—" : fmtN(cur)) + "</b><em>" + (off ? "28 days or months only" : base != null ? "was " + fmtN(base) + " " + chg(cur, base) : mon && cur != null && (k === "clicks" || k === "imp") && tfOpt.cmp !== "none" ? "earlier months: Search Console keeps 16" : startFresh ? "starting point: today" : got.length ? "" : traffic[flag] ? "reading…" : "no data") + "</em></button>"; };
    const label = (METRICS.find((x) => x[0] === mt) || [0, ""])[1], unit = mon ? "month" : "day";
    const dates = (got.map((u) => W[u].dates).sort((a, b) => b.length - a.length)[0]) || [], pdates = (got.map((u) => W[u].pdates || []).sort((a, b) => b.length - a.length)[0]) || [];
    const noBase = !useStart && tfOpt.cmp !== "none" && got.length && sumOf(baseOf, mt) == null;
    const curS = sumSer(W, got, mt, "s"), baseS = useStart || noBase ? [] : sumSer(W, got, mt, "ps");
    const sumA = (a) => a.reduce((x, v) => x + v, 0);
    let charts;
    if (baseS.length) {
      const top = niceTop(Math.max(...curS, ...baseS)), up = sumA(curS) >= sumA(baseS);
      charts = '<div class="td-charts2"><div class="td-chartbox"><div class="td-sh"><b>' + esc(label + whoTxt) + " · " + esc(S.rl) + "</b>" + chg(sumA(curS), sumA(baseS)) + '<span class="sp"></span><span class="ip-meta">' + esc(span(dates)) + "</span></div>" + chart(curS, [], dates, label, { top, up }) + "</div>" +
        '<div class="td-chartbox"><div class="td-sh"><b>' + esc(label + whoTxt) + " · " + esc(S.cmpName) + '</b><span class="sp"></span><span class="ip-meta">' + esc(span(pdates)) + "</span></div>" + chart(baseS, [], pdates, label, { top, cmp: true }) + "</div></div>";
    } else charts = '<div class="td-chartbox"><div class="td-sh"><b>' + esc(label) + " by " + unit + ", " + (who ? esc(who) : "all clients together") + "</b>" + '<span class="sp"></span><span class="ip-meta">' + esc(span(dates)) + "</span></div>" + chart(curS, [], dates, label) + (noBase ? '<p class="ip-meta">No ' + esc(label.toLowerCase()) + " for " + esc(S.cmpName.toLowerCase()) + (mon && mt !== "organic" && mt !== "keyEvents" ? ": Search Console keeps only the last 16 months." : ".") + "</p>" : "") + "</div>";
    if (useStart) {
      const hk = { clicks: "clicks", imp: "imp", organic: "organic", keyEvents: "keyEvents" }[mt], hs = histSeries(got, hk, isFinite(startAt) ? new Date(startAt).toISOString().slice(0, 10) : "0");
      charts += '<div class="td-chartbox"><div class="td-sh"><b>Since the starting point · ' + esc(label) + " (28-day total, read once a day)</b>" + '<span class="sp"></span><span class="ip-meta">' + (isFinite(startAt) ? "started " + esc(lab(new Date(startAt).toISOString().slice(0, 10), true)) : "") + "</span></div>" +
        (hs.vals.length > 1 ? chart(hs.vals, [], hs.dates, label + " (28 days)") : '<p class="ip-meta">One reading so far' + (hs.vals.length ? " (" + fmtN(hs.vals[0]) + ")" : "") + ". A point is added each day this page is opened, so the line shows how it moves from the starting point.</p>") + "</div>";
    }
    const cmpTxt = useStart ? (startFresh ? "the starting point was saved " + lab(new Date(startAt).toISOString().slice(0, 10), true) + ", so changes show from tomorrow" : "against the starting point of " + lab(new Date(startAt).toISOString().slice(0, 10), true))
      : tfOpt.cmp === "none" ? "no comparison" : "against " + (tfOpt.cmp === "year" ? "the same months last year" : "the " + n + (mon ? " months" : " days") + " before");
    const seg = (k, opts) => '<span class="td-seg">' + opts.map(([v, l]) => { const off = k === "cmp" && !cmpOk(v, tfOpt.range); return '<button type="button" data-tf="' + k + ":" + v + '" class="' + (String(tfOpt[k]) === String(v) ? "on" : "") + '"' + (off ? ' disabled title="' + esc(cmpWhy(v)) + '"' : "") + ">" + l + "</button>"; }).join("") + "</span>";
    return '<section class="td-traffic" id="td-trafficsec"><div class="td-sh"><h4>Search & traffic</h4><span class="ip-meta">Search Console and Analytics for this team\'s clients, ' + esc(S.rl) + " " + esc(cmpTxt) + (mon ? " (whole months, this month not counted yet)" : "") + '.</span><span class="sp"></span>' +
        '<button type="button" class="ip-btn sm" data-xlsx title="Download the numbers as an Excel workbook (clients, daily numbers, tasks)">⬇ Excel</button>' + repBtn(" sm") + "</div>" +
      '<div class="td-filters">' + seg("range", RANGES) + '<span class="ip-meta">compared with</span>' + seg("cmp", CMPS) +
        '<label class="td-clientsel ip-meta">Client <select data-tfclient title="See the numbers and charts for one client (zoom and click the charts as usual); the table below keeps every client"><option value="">All clients together</option>' +
        [...new Set(S.list.filter((x) => x.site).map((x) => x.pj.name))].sort((a, b) => a.localeCompare(b)).map((nm) => '<option value="' + esc(nm) + '"' + (nm === who ? " selected" : "") + ">" + esc(nm) + "</option>").join("") + "</select></label></div>" + winsHtml(S) +
      '<div class="td-tiles td-t4">' + METRICS.map(([k, l]) => tile(k, l)).join("") + "</div>" + charts + insightsHtml(S, mt) +
      tableHtml("traffic", "By client", "click a client for its full site page · ⬇ Report makes a page to share with that business · the line shows " + label.toLowerCase() + " by " + unit, [["name", "Client"], ["clicks", "Clicks"], ["imp", "Impressions"], ["pos", "Avg position"], ["org", "Organic sessions"], ["ke", "Key events"], ["tr", "Trend"]], rows) + "</section>";
  }
  // One site's days or months, asked for once even when the report wants it while the search is on it.
  const flying = {};
  function readSite(u, mon) {
    const box = mon ? traffic.mon : traffic.by, key = (mon ? "m|" : "d|") + u, today = ymdNow();
    if (box[u]) return Promise.resolve();
    return flying[key] || (flying[key] = (async () => {
        const r = await ask(mon ? { type: "GDATA_MONTHLY", url: u, from: ymBack(24), nowarm: true } : { type: "GDATA_REPORT", url: u }, 90000);
        const ok = r && (r.gsc || r.ga);
        box[u] = ok ? (mon ? { m: r } : { r }) : { err: r && r.err === "not connected" ? "Google not connected" : r && r.ok ? "No Search Console or Analytics for this site" : "Couldn't read Google data" };
        if (ok && !mon) {
          const w = win(r, 28).cur;
          if (!baseline[u]) baseline[u] = { at: Date.now(), ...w };
          // one reading a day, so the starting point has a line to show (about 13 months kept)
          const hh = hist[u] || (hist[u] = {}); hh[today] = { clicks: w.clicks, imp: w.imp, pos: w.pos, organic: w.organic, keyEvents: w.keyEvents };
          for (const d of Object.keys(hh).sort().slice(0, Math.max(0, Object.keys(hh).length - 400))) delete hh[d];
        }
    })().finally(() => { delete flying[key]; }));
  }
  async function loadTraffic(urls, mon) {
    const box = mon ? traffic.mon : traffic.by, flag = mon ? "loadingM" : "loading";
    traffic[flag] = true;
    const todo = urls.filter((u) => !box[u]);
    while (todo.length) {
      const f = todo.indexOf(winFirst); if (f > 0) todo.unshift(todo.splice(f, 1)[0]); // the client on screen first
      await Promise.all(todo.splice(0, 3).map((u) => readSite(u, mon)));
      if (detail) paint();
    }
    traffic[flag] = false;
    if (!mon) await chrome.storage.local.set({ teamBaseline: baseline, teamHistory: hist });
    if (detail) paint();
  }
  // ---- exports: Excel (.xlsx, built here with lib-zip.js) and a page with charts to share ----
  function xlsxBlob(sheets) {
    const enc = new TextEncoder(), x = (v) => String(v).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "");
    const col = (i) => { let s = ""; i++; while (i) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; };
    const ns = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"', hd = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
    const used = new Set(), names = sheets.map(([n]) => { let b = String(n).replace(/[\\/?*[\]:]/g, " ").slice(0, 28) || "Sheet", k = b, i = 2; while (used.has(k.toLowerCase())) k = b + " " + i++; used.add(k.toLowerCase()); return k; });
    const sheet = (rows) => hd + "<worksheet " + ns + "><sheetData>" + rows.map((r, ri) => '<row r="' + (ri + 1) + '">' + (r || []).map((c, ci) => (c == null || c === "" ? "" : '<c r="' + col(ci) + (ri + 1) + '"' + (ri === 0 ? ' s="1"' : "") + (typeof c === "number" && isFinite(c) ? "><v>" + c + "</v></c>" : ' t="inlineStr"><is><t xml:space="preserve">' + x(c) + "</t></is></c>"))).join("") + "</row>").join("") + "</sheetData></worksheet>";
    const files = [
      ["[Content_Types].xml", hd + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' + sheets.map((s, i) => '<Override PartName="/xl/worksheets/sheet' + (i + 1) + '.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>').join("") + "</Types>"],
      ["_rels/.rels", hd + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'],
      ["xl/workbook.xml", hd + "<workbook " + ns + ' xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>' + names.map((n, i) => '<sheet name="' + x(n) + '" sheetId="' + (i + 1) + '" r:id="rId' + (i + 1) + '"/>').join("") + "</sheets></workbook>"],
      ["xl/_rels/workbook.xml.rels", hd + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' + sheets.map((s, i) => '<Relationship Id="rId' + (i + 1) + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet' + (i + 1) + '.xml"/>').join("") + '<Relationship Id="rId' + (sheets.length + 1) + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>'],
      ["xl/styles.xml", hd + "<styleSheet " + ns + '><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs></styleSheet>'],
    ].concat(sheets.map(([, rows], i) => ["xl/worksheets/sheet" + (i + 1) + ".xml", sheet(rows)]));
    return new Blob([window.pcmZip.makeZip(files.map(([path, txt]) => ({ path, data: enc.encode(txt) })))], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
  }
  function downloadBlob(name, blob, ext) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = name.replace(/[^\w .-]+/g, " ").replace(/\s+/g, " ").trim() + "." + ext;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }
  // One client picked: a Word report of what went up. All clients: the page with every number, for the team.
  function repBtn(cls) {
    const one = tfOpt.client && (teamsNow.find((x) => detail && x.id === detail.tid) || { projects: [] }).projects.some((p) => p.name === tfOpt.client) ? tfOpt.client : "";
    return one ? '<button type="button" class="ip-btn' + cls + '" data-clientrep="' + esc(one) + '" title="' + esc("Download a Word report of what went up for " + one + ", to share") + '"' + (repBusy ? " disabled" : "") + ">" + (repBusy === one ? "Making it…" : "⬇ Word report") + "</button>"
      : '<button type="button" class="ip-btn' + cls + '" data-htmlrep title="Download this team\'s Search & traffic as a page with charts (every number, opens in any browser)">⬇ HTML report</button>';
  }
  // What went up for one site, as the Word report's parts (null: nothing did).
  function winsReport(name, url) {
    const l = siteWins(url), NM = NAMES(); if (!l.length) return null;
    const day = (traffic.by[url] || {}).r, mon = (traffic.mon[url] || {}).m, ord = (w) => RANGES.findIndex((x) => x[0] === w.range) * 2 + (w.cmp === "year" ? 1 : 0);
    const full = l.map((w) => { const n = parseInt(w.range, 10), v = /m$/.test(w.range) ? monWin(mon, n, w.cmp) : win(day, n); if (v.gaDates && (w.k === "organic" || w.k === "keyEvents")) { v.dates = v.gaDates; v.pdates = v.gaPdates; } return { ...w, last: "Last " + RANGES.find((x) => x[0] === w.range)[1], v }; });
    const against = (w) => (w.cmp === "year" ? "the same months last year" : "the " + RANGES.find((x) => x[0] === w.range)[1] + " before"), pc = (w) => Math.round(w.pct * 100) + "%";
    const ks = Object.keys(NM).filter((k) => l.some((w) => w.k === k)), google = ks.some((k) => ["clicks", "imp", "pos"].includes(k)), ga = ks.some((k) => ["organic", "keyEvents"].includes(k));
    let host = url; try { host = new URL(url).hostname.replace(/^www\./, ""); } catch (e) {}
    return {
      title: "Search growth: " + name,
      sub: host + " · " + lab(ymdNow(), true) + " · From " + [google && "Google Search Console", ga && "Google Analytics"].filter(Boolean).join(" and ") + ". This report lists the numbers that went up.",
      summary: ks.map((k) => { const w = full.find((x) => x.k === k); return NM[k] + (k === "pos" ? " improved from " + winNum(k, w.b) + " to " + winNum(k, w.c) : " went up " + pc(w) + ", from " + winNum(k, w.b) + " to " + winNum(k, w.c)) + ", in the " + w.last.toLowerCase() + " compared with " + against(w) + "."; }),
      sections: ks.map((k) => {
        const mine = full.filter((w) => w.k === k), c = mine.find((w) => (w.v.s[k] || []).length > 1 && (w.v.ps[k] || []).length > 1), d = c && c.v.dates;
        return { title: NM[k], note: k === "pos" ? "Where the site shows in Google on average. Lower is better: 1 is the top." : "",
          rows: mine.slice().sort((a, b) => ord(a) - ord(b)).map((w) => [w.last, span(w.v.dates), span(w.v.pdates), winNum(k, w.b), winNum(k, w.c), "▲ " + pc(w)]),
          chart: c ? { title: NM[k] + ", " + c.last.toLowerCase(), cur: c.v.s[k], prev: c.v.ps[k], first: lab(d[0], true), last: lab(d[d.length - 1], true), curName: span(d), prevName: span(c.v.pdates), top: niceTop(Math.max(...c.v.s[k], ...c.v.ps[k])), fmt: fmtN } : null };
      }),
    };
  }
  async function clientReport(t, name) {
    if (repBusy) return;
    const x = t.projects.filter((p) => p.name === name).map((pj) => ({ pj, ...projSite(pj, t) }))[0], say = (m) => { warnMsg = m; if (detail) paint(); };
    if (!x || !x.site) return say(name + " has no site in Site monitor, so there are no numbers to report.");
    if (x.via) return say(name + " has no site of its own: its numbers are " + x.via + "'s. Make the report for " + x.via + " instead.");
    if (!window.PcmReportExport) return say("The Word writer isn't loaded. Reload this page and try again.");
    const u = x.site.url, failed = () => (traffic.by[u] || {}).err || (traffic.mon[u] || {}).err || "";
    warnMsg = ""; copyMsg = ""; repBusy = name; paint();
    try {
      for (const box of [traffic.by, traffic.mon]) if (box[u] && box[u].err) delete box[u]; // couldn't be read before: try again
      await Promise.all([readSite(u, false), readSite(u, true)]);
      const r = winsReport(name, u);
      if (!r) return say(!failed() ? "Nothing positive to report for " + name + " yet: nothing went up by 3% or more in any period. No report was made."
        : (traffic.by[u] || {}).err && (traffic.mon[u] || {}).err ? "No report was made: " + name + "'s Google numbers couldn't be read. Try again in a moment."
        : "Nothing positive found for " + name + ", but some periods couldn't be read. No report was made. Try again in a moment.");
      downloadBlob(name + " - Search growth " + ymdNow(), await window.PcmReportExport.winsBlob(r), "docx");
      if (failed()) return say("The report for " + name + " was downloaded, but some periods couldn't be read, so they aren't in it.");
      copyMsg = "Word report for " + name + " downloaded (only what went up)"; okGone(5000);
    } catch (e) { say("The report couldn't be made: " + ((e && e.message) || e)); }
    finally { repBusy = ""; if (detail) paint(); }
  }
  // A page that opens in any browser: tiles, side-by-side charts for each number, the starting
  // point, and a sortable table: every number of the team's clients.
  function reportHtml(title, sub, t) {
    const S = trafficState(t), { mon, W, baseOf, useStart, startFresh } = S;
    const pick = S.list.filter((x) => x.site && W[x.site.url]);
    const urls = [...new Set(pick.map((x) => x.site.url))];
    const sumOf = (fn, k) => { let any = false, s = 0; for (const u of urls) { const o = fn(u); if (o && o[k] != null) { any = true; s += Number(o[k]) || 0; } } return any ? s : null; };
    const ms = METRICS.filter(([k]) => k !== "keyEvents" || mon || S.n === 28);
    const tiles = ms.map(([k, l]) => { const c = sumOf((u) => W[u].cur, k), b = sumOf(baseOf, k); return '<div class="tile"><span>' + esc(l) + "</span><b>" + fmtN(c) + "</b><em>" + (b != null ? "was " + fmtN(b) + " " + chg(c, b) : "") + "</em></div>"; }).join("");
    const sumA = (a) => a.reduce((x, v) => x + v, 0);
    const dates = (urls.map((u) => W[u].dates).sort((a, b) => b.length - a.length)[0]) || [], pdates = (urls.map((u) => W[u].pdates || []).sort((a, b) => b.length - a.length)[0]) || [];
    const charts = ms.filter(([k]) => k !== "keyEvents" || mon).map(([k, l]) => {
      const c = sumSer(W, urls, k, "s"), b = useStart || sumOf(baseOf, k) == null ? [] : sumSer(W, urls, k, "ps");
      if (!c.some((v) => v)) return "";
      if (!b.length) return '<div class="box"><h3>' + esc(l) + " <small>" + esc(span(dates)) + "</small></h3>" + chart(c, [], dates, l) + "</div>";
      const top = niceTop(Math.max(...c, ...b));
      return '<div class="pair"><div class="box"><h3>' + esc(l) + " · " + esc(S.rl) + " " + chg(sumA(c), sumA(b)) + " <small>" + esc(span(dates)) + "</small></h3>" + chart(c, [], dates, l, { top, up: sumA(c) >= sumA(b) }) + '</div><div class="box"><h3>' + esc(l) + " · " + esc(S.cmpName) + " <small>" + esc(span(pdates)) + "</small></h3>" + chart(b, [], pdates, l, { top, cmp: true }) + "</div></div>";
    }).join("");
    // the starting point: the first 28-day reading kept for each site, against the latest
    const st = urls.filter((u) => baseline[u]), stAt = Math.min(...st.map((u) => baseline[u].at));
    const lastOf = (u) => { const h = hist[u] || {}, k = Object.keys(h).sort().pop(); return k ? h[k] : null; };
    const stRows = st.length ? ms.map(([k, l]) => { const a = st.reduce((s, u) => s + (Number(baseline[u][k]) || 0), 0), z = st.reduce((s, u) => s + (Number((lastOf(u) || {})[k]) || 0), 0); return "<tr><td>" + esc(l) + " (28 days)</td><td>" + fmtN(a) + "</td><td>" + fmtN(z) + " " + chg(z, a) + "</td></tr>"; }).join("") : "";
    const hs = st.length ? histSeries(st, "clicks", new Date(stAt).toISOString().slice(0, 10)) : { vals: [] };
    const start = st.length ? '<div class="box"><h3>Since the starting point <small>' + esc(lab(new Date(stAt).toISOString().slice(0, 10), true)) + "</small></h3><table><thead><tr><th>Number</th><th>At the start</th><th>Latest</th></tr></thead><tbody>" + stRows + "</tbody></table>" + (hs.vals.length > 1 ? chart(hs.vals, [], hs.dates, "Search clicks (28 days)") : '<p class="m">Tracking started ' + esc(lab(new Date(stAt).toISOString().slice(0, 10), true)) + ". Each day adds a point to this line.</p>") + "</div>" : "";
    const tab = '<div class="box"><h3>By site</h3><table class="sort"><thead><tr>' + ["Site", "Clicks", "Impressions", "Avg position", "Organic sessions"].concat(mon || S.n === 28 ? ["Key events"] : []).map((h) => "<th>" + h + "</th>").join("") + "</tr></thead><tbody>" +
      pick.map(({ pj, site }) => { const w = W[site.url], m = w.cur, b = baseOf(site.url) || {}; const td = (v, bv, f, lb) => '<td data-v="' + (v == null ? -1 : v) + '">' + (v == null ? "—" : f(v)) + " " + chg(v, bv, lb) + "</td>"; return '<tr><td data-v="' + esc(pj.name) + '">' + esc(pj.name) + "<br><small>" + esc(site.url) + "</small></td>" + td(m.clicks, b.clicks, fmtN) + td(m.imp, b.imp, fmtN) + td(m.pos, b.pos, (x) => x.toFixed(1), true) + td(m.organic, b.organic, fmtN) + (mon || S.n === 28 ? td(m.keyEvents, b.keyEvents, fmtN) : "") + "</tr>"; }).join("") + "</tbody></table></div>";
    const css = "body{font:14px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;margin:0;background:#f6f7fb;color:#1f2937}main{max-width:1100px;margin:0 auto;padding:28px 20px}h1{margin:0;font-size:24px}h3{font-size:14px;margin:0 0 8px;display:flex;gap:8px;align-items:center;flex-wrap:wrap}h3 small,.m{color:#6b7280;font-weight:400}.sub{color:#6b7280;margin:4px 0 20px}.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:12px;margin-bottom:14px}.tile,.box{background:#fff;border:1px solid #e5e7eb;border-radius:12px;padding:14px 16px}.box{margin-bottom:14px}.tile span{color:#6b7280;font-size:12.5px}.tile b{display:block;font-size:26px;margin:2px 0}.tile em{font-style:normal;color:#6b7280;font-size:12.5px}.pair{display:grid;grid-template-columns:1fr 1fr;gap:14px}@media(max-width:800px){.pair{grid-template-columns:1fr}}.td-d{display:inline-block;font-style:normal;font-size:11.5px;font-weight:700;padding:1px 8px;border-radius:999px;background:#f3f4f6;color:#6b7280}.td-d.up{color:#15803d;background:#dcfce7}.td-d.dn{color:#b91c1c;background:#fee2e2}.td-chart{width:100%;height:auto;display:block}.td-chart .gl{stroke:#e5e7eb}.td-chart .ax{fill:#6b7280;font-size:11px}.td-chart .ln{fill:none;stroke:#6366f1;stroke-width:2.5}.td-chart .ar{fill:rgba(99,102,241,.12)}.td-chart.cmp .ln{stroke:#9ca3af}.td-chart.cmp .ar{fill:rgba(156,163,175,.12)}.td-chart .hit{fill:transparent;cursor:crosshair}.td-chart .hit.pt{fill:#6366f1}.td-chart.cmp .hit.pt{fill:#9ca3af}.td-chart .hit:hover{fill:#6366f1}table{width:100%;border-collapse:collapse}th,td{text-align:left;padding:8px 10px;border-bottom:1px solid #eef0f3;font-size:13px}th{font-size:11.5px;text-transform:uppercase;letter-spacing:.04em;color:#6b7280;cursor:pointer;user-select:none}td small{color:#6b7280}footer{color:#9ca3af;font-size:12px;margin-top:20px}";
    const js = "document.querySelectorAll('table.sort th').forEach(function(th,i){th.title='Sort';th.onclick=function(){var tb=th.closest('table').tBodies[0],d=th.dataset.d=th.dataset.d==='1'?'-1':'1';[].slice.call(tb.rows).sort(function(a,b){var x=a.cells[i].dataset.v,y=b.cells[i].dataset.v,nx=parseFloat(x),ny=parseFloat(y);return (isNaN(nx)||isNaN(ny)?String(x).localeCompare(y):nx-ny)*d;}).forEach(function(r){tb.appendChild(r);});};});";
    return "<!DOCTYPE html><html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>" + esc(title) + "</title><style>" + css + "</style></head><body><main><h1>" + esc(title) + '</h1><p class="sub">' + esc(sub) + '</p><div class="tiles">' + tiles + "</div>" + charts + start + tab +
      "<footer>Search Console (clicks, impressions, position) and Google Analytics (sessions, key events). Made " + esc(new Date().toLocaleString()) + ". Hover a chart for each " + (mon ? "month" : "day") + "'s number.</footer></main><script>" + js + "</script></body></html>";
  }
  function trafficSub() {
    const n = rangeN(), mon = isMon(), R = RANGES.find((x) => x[0] === tfOpt.range)[1];
    return R + (mon ? " (whole months)" : "") + ", " + (tfOpt.cmp === "none" ? "no comparison" : tfOpt.cmp === "year" ? "compared with the same months last year" : tfOpt.cmp === "start" && tfOpt.range === "28d" ? "compared with the starting point" : "compared with the " + n + (mon ? " months" : " days") + " before");
  }
  // A client's full site page (site-detail.js), opened right here over the team page.
  async function openTraffic(name) {
    const t = teamsNow.find((x) => detail && x.id === detail.tid), pj = t && t.projects.find((p) => p.name === name);
    if (!pj) return;
    const { site, via } = projSite(pj, t);
    if (!site) { warnMsg = name + " has no site in Site monitor, so there's no Search Console or Analytics to show. Add its site in Site monitor first."; return paint(); }
    const g = traffic.by[site.url];
    if (g && g.err) { warnMsg = name + ": " + g.err + "."; return paint(); }
    if (!window.PcmSiteDetail) { warnMsg = "The site page isn't loaded yet - try again in a moment."; return paint(); }
    const ctx = window.pcmSmCtx && window.pcmSmCtx.get(site.url);
    let c = ctx;
    if (!c) { const s = await chrome.storage.local.get(["siteMonitorState", "sitePsi", "sitePhp"]); c = { site, st: (s.siteMonitorState || {})[site.url] || {}, ps: (s.sitePsi || {})[site.url], rec: (s.sitePhp || {})[site.url] }; }
    if (via) warnMsg = name + " has no site of its own - showing " + via + "'s site.";
    paint();
    window.PcmSiteDetail.open(c);
  }
  let okT = 0;
  const okGone = (ms) => { clearTimeout(okT); okT = setTimeout(() => { copyMsg = ""; if (detail) paint(); }, ms); }; // a newer message gets its full time
  const copyText = async (txt, msg) => { try { await navigator.clipboard.writeText(txt); copyMsg = msg; } catch (e) { copyMsg = "Couldn't copy"; } paint(); okGone(2500); };
  const tsv = (rows) => rows.map((r) => r.map((c) => String(c == null ? "" : c).replace(/[\t\n]+/g, " ")).join("\t")).join("\n");
  function downloadCsv(name, rows) {
    const csv = rows.map((r) => r.map((c) => '"' + String(c == null ? "" : c).replace(/"/g, '""') + '"').join(",")).join("\r\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob(["﻿" + csv], { type: "text/csv" }));
    a.download = name.replace(/[^\w -]+/g, "") + ".csv";
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }

  // 8. The tasks behind a number, each linked to ClickUp.
  // everyone: names, tasks and counts come from each user's own key; only other people's tracked time needs the Admin token (trackedKnown)
  function canSeePeople() { return true; }
  // One person's tasks this period on the team page, grouped like the team's: status, list, due,
  // estimate and the start of the description, each opening in ClickUp.
  // The dashboard's task rows (view only), for the person and client panels.
  function roKit(h) {
    const now = h.now;
    // The dashboard's task rows, view only: no Start, Complete, estimate or due edits, and no drag. Made from what
    // Teams already read (no ClickUp call); the column header (task-sort.js) sorts them by row._cuTask.
    const hue = (v) => { let n = 0; for (const c of String(v)) n = (n * 31 + c.charCodeAt(0)) % 360; return n; };
    const day = (ts) => new Date(ts).toDateString();
    const prow = (x) => {
      const late = isLate(x, now), ppl = x.people || [], client = h.projOf(x) || (x.where || [])[0] || "";
      roTasks.set(String(x.id), { id: String(x.id), name: x.name, url: x.url, done: x.done, client, dueDateMs: x.due || 0, estimateMs: x.est || 0, status: x.status,
        assignees: (x.who || []).map((id, k) => ({ id, username: ppl[k] || "" })) });
      const av = ppl.slice(0, 2).map((n, k) => '<span class="av" title="' + esc(n) + '" style="background:hsl(' + hue(n) + ',45%,42%)">' + pic((x.who || [])[k], n) + "</span>").join("") +
        (ppl.length > 2 ? '<span class="av more" title="' + esc(ppl.slice(2).join(", ")) + '">+' + (ppl.length - 2) + "</span>" : "");
      const dueTxt = x.due ? (day(x.due) === day(now) ? "Today" : h.dd(x.due)) : "No due";
      const dueTip = (x.start && x.due && h.dd(x.start) !== h.dd(x.due) ? "Start " + h.dd(x.start) + " · " : "") + (x.due ? "Due " + new Date(x.due).toDateString() : "No due date") +
        (x.done && x.closed ? " · done " + h.dd(x.closed) : late ? " · " + h.daysLate(x) + " days late" : "");
      const open = roOpen.has(String(x.id));
      return '<div class="cu-task cu-ro' + (open ? " ro-open" : "") + '" data-tk="' + esc(x.id) + '">' +
        '<button type="button" class="pcm-chev" data-tdesc="' + esc(x.id) + '" aria-expanded="' + open + '" title="' + (x.desc ? "Show the description" : "No description") + '"' + (x.desc ? "" : ' style="visibility:hidden"') + ">▶</button>" +
        '<span class="nmwrap">' + (x.done ? '<span class="ro-tick" title="Done">✓</span>' : "") + '<a class="nm" href="' + esc(x.url) + '" target="_blank" rel="noopener" title="' + esc(x.name + " - open in ClickUp") + '">' + esc(x.name) + "</a>" +
        (x.status ? '<span class="td-st">' + esc(x.status) + "</span>" : "") +
        '<span class="cu-who">' + av + "</span>" + '<span class="cu-client" title="' + esc(client) + '">' + esc(client) + "</span>" +
        '<span class="cu-due' + (!x.due ? " nodue" : !x.done && late ? " overdue" : !x.done && day(x.due) === day(now) ? " today" : "") + '" title="' + esc(dueTip) + '">' + esc(dueTxt) + "</span></span>" +
        '<span class="estpairs"><span class="est' + (x.est ? "" : " zero") + '" title="Estimate">' + (x.est ? hrs(x.est) : "no est") + "</span></span>" +
        (x.desc ? '<div class="ro-desc">' + esc(x.desc) + "</div>" : "") + "</div>";
    };
    const grp = (title, list, none, closed) => '<details class="td-pg"' + (closed ? "" : " open") + "><summary><b>" + title + '</b> <span class="td-n">' + list.length + "</span></summary>" + (list.length ? '<div class="td-list td-rolist">' + list.slice().sort((a, b) => (a.due || 0) - (b.due || 0)).slice(0, 200).map(prow).join("") + "</div>" : '<p class="ip-meta">' + none + "</p>") + "</details>";
    return { grp };
  }
  // The period at a glance: work per day (by due date), by status, and finished tasks whose File has no link. A click lists the tasks.
  function glanceData(tasks, from, to, now) {
    const mid = (ts) => { const d = new Date(ts); d.setHours(0, 0, 0, 0); return d; }, weekly = to - from > 45 * DAY;
    const cell = (ts) => { const d = mid(ts); if (weekly) d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return d.getTime(); };
    const days = new Map(), status = new Map(), file = new Map();
    for (const d = new Date(cell(from)); d.getTime() <= to; d.setDate(d.getDate() + (weekly ? 7 : 1))) days.set(d.getTime(), []);
    for (const x of tasks) {
      if (x.due && x.due >= from && x.due <= to) { const l = days.get(cell(x.due)); if (l) l.push(x); }
      const st = x.status || (x.done ? "complete" : "no status"); status.set(st, (status.get(st) || []).concat(x));
      if (x.file) (x.who && x.who.length ? x.who : [NONE]).forEach((u) => { const f = file.get(String(u)) || { uid: String(u), n: 0, miss: [] }; f.n++; if (x.file === 2) f.miss.push(x); file.set(String(u), f); });
    }
    for (const [k, l] of [...days]) if (!weekly && !l.length && [0, 6].includes(new Date(k).getDay())) days.delete(k); // an empty weekend
    return { weekly, days: [...days], status: [...status].sort((a, b) => b[1].length - a[1].length), file: [...file.values()].filter((f) => f.miss.length).sort((a, b) => b.miss.length - a.miss.length || b.miss.length / b.n - a.miss.length / a.n),
      checked: tasks.filter((x) => x.file).length, miss: tasks.filter((x) => x.file === 2) };
  }
  function glanceHtml(t, r, h) {
    if (!t.tasks.length) return "";
    const g = glanceData(t.tasks, r.from, r.to, h.now), seePeople = canSeePeople(), known = t.people.concat(t.extPeople);
    const kind = (x) => (x.done ? "ok" : isLate(x, h.now) ? "late" : "open"), split = (l) => ["ok", "open", "late"].map((k) => [k, l.filter((x) => kind(x) === k).length]);
    const say = (l) => split(l).filter((s) => s[1]).map((s) => s[1] + " " + ({ ok: "done", open: "still to do", late: "late, still open" })[s[0]]).join(", ") || "nothing due";
    const who = (uid) => { const o = known.find((p) => String(p.uid) === uid); return uid === NONE ? "No one assigned" : o ? pName(o) : ((x) => (x ? x.people[x.who.indexOf(uid)] : ""))(t.tasks.find((x) => x.who.includes(uid))) || "Someone"; };
    const btn = (key, cls, tip, inner) => '<button type="button" class="' + cls + (glance === key ? " on" : "") + '" data-glance="' + esc(key) + '" aria-pressed="' + (glance === key) + '" title="' + esc(tip) + '">' + inner + "</button>";
    const segs = (l, max, side) => split(l).filter((s) => s[1]).map((s) => '<i class="' + s[0] + '" style="' + side + ":" + (s[1] / max) * 100 + '%"></i>').join("");
    const top = Math.max(1, ...g.days.map((d) => d[1].length)), most = Math.max(1, ...g.status.map((s) => s[1].length)), mm = Math.max(1, ...g.file.map((f) => f.miss.length));
    const label = (ts) => (g.weekly || g.days.length > 7 ? h.dd(ts) : new Date(ts).toLocaleDateString(undefined, { weekday: "short" }) + " " + new Date(ts).getDate());
    const every = Math.ceil(g.days.length / 8);
    const picked = glance.startsWith("d:") ? ((d) => d && [(g.weekly ? "Week of " : "Due ") + h.dd(d[0]), d[1]])(g.days.find((d) => "d:" + d[0] === glance))
      : glance.startsWith("s:") ? ((s) => s && ["Status: " + s[0], s[1]])(g.status.find((s) => "s:" + s[0] === glance))
      : glance === "f:" ? ["Finished without a File link", g.miss] : glance.startsWith("f:") ? ((f) => f && [who(f.uid) + " · finished without a File link", f.miss])(g.file.find((f) => "f:" + f.uid === glance)) : null;
    return '<section class="td-sec td-glance' + foldCls("glance") + '" data-fold="glance"><h4>' + foldBtn("glance", "Period at a glance") + '</h4><div class="tg-in"><p class="ip-meta">Click a day, a status or a person to list the tasks.</p>' +
      '<div class="tg-box"><div class="tg-h"><b>Work per ' + (g.weekly ? "week" : "day") + '</b><span class="ip-meta">by due date</span><span class="sp"></span><span class="tg-key"><i class="ok"></i>Done</span><span class="tg-key"><i class="open"></i>Still to do</span><span class="tg-key"><i class="late"></i>Late, still open</span></div>' +
        '<div class="tg-days">' + g.days.map(([ts, l], n) => btn("d:" + ts, "tg-day", (g.weekly ? "Week of " : "") + h.dd(ts) + ": " + say(l), "<b>" + (l.length || "") + '</b><span class="tg-col">' + segs(l, top, "height") + "</span><em>" + (n % every ? "" : esc(label(ts))) + "</em>")).join("") + "</div></div>" +
      '<div class="tg-two"><div class="tg-box"><div class="tg-h"><b>By status</b></div>' + g.status.slice(0, 8).map(([s, l]) => btn("s:" + s, "tg-row", s + ": " + say(l), "<span>" + esc(s) + '</span><span class="tg-bar">' + segs(l, most, "width") + "</span><b>" + l.length + "</b>")).join("") + "</div>" +
      '<div class="tg-box"><div class="tg-h"><b>Finished without a File link</b></div>' + (!g.checked ? '<p class="ip-meta">' + (t.tasks.some((x) => x.file != null) ? "No finished task here has a File line." : "Shows after the next read of ClickUp (Refresh).") + "</p>" : btn("f:", "tg-sum", "List them all", "<b class=\"" + (g.miss.length ? "c-bad" : "c-good") + '">' + g.miss.length + "</b> of " + g.checked + " finished tasks (" + pct(g.miss.length, g.checked) + "%)") +
        (seePeople ? g.file.slice(0, 8).map((f) => btn("f:" + f.uid, "tg-row", who(f.uid) + ": " + f.miss.length + " of " + f.n + " finished tasks have no link in File", "<span>" + pic(f.uid, who(f.uid)) + esc(who(f.uid)) + '</span><span class="tg-bar"><i class="late" style="width:' + (f.miss.length / mm) * 100 + '%"></i></span><b>' + f.miss.length + "<small>/" + f.n + "</small></b>")).join("") : "")) + "</div></div>" +
      (picked ? '<div class="tg-list" role="status">' + roKit(h).grp(esc(picked[0]), picked[1], "No tasks.") + "</div>" : "") + "</div></section>";
  }
  function personPanel(t, h) {
    const pp = personOpen && t.people.concat(t.extPeople).find((x) => String(x.uid) === personOpen);
    if (!pp) return "";
    const nm = pName(pp), L = t.tasks.filter((x) => ofPerson(x, pp.uid)), now = h.now;
    const dl = L.filter((x) => x.done && x.due && x.closed && x.closed >= h.endOf(x)), lo = L.filter((x) => isLate(x, now)), td = L.filter((x) => !x.done && !isLate(x, now)), ok = L.filter((x) => x.done && !dl.includes(x));
    const { grp } = roKit(h);
    const est = L.reduce((a, x) => a + (x.est || 0), 0);
    return '<section class="td-sec td-projpanel" id="td-personpanel"><div class="td-sh"><h4>' + pic(pp.uid, nm, "big") + esc(nm) + " · " + L.length + (L.length === 1 ? " task" : " tasks") + " this period" + (pp.ext ? (pp.uid === NONE ? " · in this team's clients' lists" : " · " + (pp.home ? "on " + esc(pp.home) : "not on a team") + ", tasks for this team only") : "") + "</h4>" +
      '<span class="ip-meta">' + pp.done + " done, " + lo.length + " late, " + td.length + " still to do · " + hrs(est) + " estimated" + (pp.trackedKnown ? " · " + hrs(pp.tracked) + " tracked" : "") + '</span><span class="sp"></span><button type="button" class="ip-btn sm" data-person="" title="Close">✕ Close</button></div>' +
      ((cs) => (cs.length ? '<p class="td-cph">Works on · click a client to open it</p><div class="td-cppl">' + cs.map(([k, l]) => { const real = t.projects.some((p) => p.found && p.name === k), dn = l.filter((x) => x.done).length; return '<button type="button" class="td-cp"' + (real ? ' data-projtasks="' + esc(k) + '"' : " disabled") + ' title="' + esc(k + ": " + dn + " of " + l.length + " done") + '"><span>' + esc(k) + "</span><b>" + dn + "/" + l.length + "</b></button>"; }).join("") + "</div>" : ""))([...L.reduce((m, x) => { const k = h.projOf(x) || "Other"; return m.set(k, (m.get(k) || []).concat(x)); }, new Map())].sort((a, b) => b[1].length - a[1].length)) +
      grp("Late, still open", lo, "Nothing overdue.") + grp("Still to do", td, "Nothing else due.") + grp("Done late", dl, "None - everything finished was on time.") + grp("Done on time", ok, "Nothing finished yet.", true) + "</section>";
  }
  function drillHtml(list, none) {
    const now = Date.now(), dd = (ts) => (ts ? new Date(ts).toLocaleDateString(undefined, { month: "short", day: "numeric" }) : "");
    if (!list.length) return '<div class="tm-drill"><p class="ip-meta">' + esc(none) + "</p></div>";
    const rows = list.slice().sort((a, b) => (a.done - b.done) || (a.due - b.due)).slice(0, 40);
    return '<div class="tm-drill">' + rows.map((x) => '<div class="tm-dr"><span class="tm-ds ' + (x.done ? "ok" : isLate(x, now) ? "late" : "") + '">' + (x.done ? "✓" : isLate(x, now) ? "!" : "•") + '</span><a href="' + esc(x.url) + '" target="_blank" rel="noopener" title="Open in ClickUp">' + esc(x.name) + '</a><span class="ip-meta">' + esc([canSeePeople() ? (x.people || []).join(", ") : "", x.due ? "due " + dd(x.due) : ""].filter(Boolean).join(" · ")) + "</span></div>").join("") +
      (list.length > rows.length ? '<p class="ip-meta">+ ' + (list.length - rows.length) + " more</p>" : "") + "</div>";
  }
  function editorHtml() {
    const all = roster();
    return '<div class="ip-card tm-ed"><div class="tm-ch"><h3>Edit teams</h3><span class="ip-meta">' + (hubAdmin ? "Saved to the team hub - everyone sees these teams" : shared.source === "hub" ? "Set for everyone on the team hub - your changes stay in this browser" : "Kept in this browser") + "</span></div>" +
      edit.map((t, i) => {
        const q = (t.q || "").toLowerCase();
        const pick = all.filter((m) => !t.members.includes(String(m.id)) && (!q || String(m.name || m.email || "").toLowerCase().includes(q))).slice(0, 8);
        return '<div class="tm-et" style="--tc:' + t.color + '"><div class="tm-er"><span class="tm-dot"></span><input class="tm-in" data-i="' + i + '" data-k="name" value="' + esc(t.name) + '" maxlength="40" aria-label="Team name" />' +
          '<span class="tm-sw">' + COLORS.map((c) => '<button type="button" data-i="' + i + '" data-color="' + c + '" class="' + (c === t.color ? "on" : "") + '" style="background:' + c + '" aria-label="Colour ' + c + '"></button>').join("") + "</span>" +
          '<button type="button" class="ip-btn tm-del" data-del="' + i + '">Remove team</button></div>' +
          '<div class="tm-chips">' + (t.members.length ? t.members.map((u) => '<span class="tm-chip">' + esc(nameOf(u)) + '<button type="button" data-i="' + i + '" data-rm="' + esc(u) + '" aria-label="Remove ' + esc(nameOf(u)) + '">×</button></span>').join("") : (t.pending.length ? "" : '<span class="ip-meta">No people yet</span>')) + t.pending.map((n) => '<span class="tm-chip warn" title="No single ClickUp member matches this name - pick the person below">' + esc(n) + ' ?<button type="button" data-i="' + i + '" data-rmp="' + esc(n) + '" aria-label="Remove ' + esc(n) + '">×</button></span>').join("") + "</div>" +
          '<input class="tm-in tm-q" data-i="' + i + '" data-k="q" value="' + esc(t.q || "") + '" placeholder="Add people: type a name" aria-label="Find people" />' +
          (q || !t.members.length ? '<div class="tm-picks">' + (pick.length ? pick.map((m) => '<button type="button" data-i="' + i + '" data-add="' + esc(m.id) + '">+ ' + esc(m.name || m.email) + ((o) => (o ? " <em>· in " + esc(o.name) + "</em>" : ""))(edit.find((o, j) => j !== i && o.members.includes(String(m.id)))) + "</button>").join("") : '<span class="ip-meta">' + (all.length ? "No one else matches" : "The ClickUp member list isn't loaded yet - open the Dashboard once, then come back.") + "</span>") + "</div>" : "") +
          '<div class="tm-chips tm-pjs"><span class="ip-meta">Projects:</span>' + t.projects.map((p) => '<span class="tm-chip pj">' + esc(p) + '<button type="button" data-i="' + i + '" data-rmj="' + esc(p) + '" aria-label="Remove ' + esc(p) + '">×</button></span>').join("") +
          '<input class="tm-in tm-pin" data-i="' + i + '" data-k="pq" value="' + esc(t.pq || "") + '" placeholder="+ project, Enter" aria-label="Add a project" /></div>' +
          "</div>";
      }).join("") +
      (paste != null ? '<div class="tm-paste"><b>Paste a list</b><span class="ip-meta">One line per team, e.g. <code>Team A: Ann Lee, Bo Park</code> and <code>Projects A: Acme, Zed Heating</code> - or a table copied from a sheet with those headings. It replaces the teams above.</span><textarea class="tm-in" data-k="paste" rows="7" placeholder="Team A: Ann Lee, Bo Park\nTeam B: Cy Dahl\nProjects A: Acme, Zed Heating">' + esc(paste) + '</textarea><div class="tm-eb"><span class="sp"></span><button type="button" class="ip-btn" data-pastex>Close</button><button type="button" class="ip-btn pri" data-pastego>Use this list</button></div></div>' : "") +
      '<div class="tm-eb"><button type="button" class="ip-btn" data-addteam>+ Add a team</button><button type="button" class="ip-btn" data-pasteopen>📋 Paste a list</button><span class="sp"></span><span class="ip-meta">' + esc(saveMsg) + '</span><button type="button" class="ip-btn" data-cancel>Cancel</button><button type="button" class="ip-btn pri" data-save>Save teams</button></div></div>';
  }

  // Insights repaints this tab on every ClickUp update and each batch of sites read: swap
  // only the parts whose HTML changed, so charts, hover, open sections and scroll stay put
  // (a full innerHTML each time made the tab flicker). A <details> keeps the user's open state.
  let painted = "";
  function patchHtml(root, html) {
    if (html === painted && root.childNodes.length) return;
    painted = html;
    const tpl = document.createElement("template"); tpl.innerHTML = html;
    const sameAttrs = (a, b) => {
      const an = a.getAttributeNames().filter((x) => x !== "open"), bn = b.getAttributeNames().filter((x) => x !== "open");
      return an.length === bn.length && an.every((x) => a.getAttribute(x) === b.getAttribute(x));
    };
    const patch = (cur, next) => {
      const cs = [...cur.childNodes], ns = [...next.childNodes];
      if (cs.length !== ns.length) { cur.replaceChildren(...ns); return; }
      ns.forEach((n, i) => {
        const c = cs[i];
        if (c.nodeType !== n.nodeType) { c.replaceWith(n); return; }
        if (n.nodeType === 3) { if (c.data !== n.data) c.data = n.data; return; }
        if (n.nodeType !== 1) { c.replaceWith(n); return; }
        if (c.tagName !== n.tagName || !sameAttrs(c, n)) { c.replaceWith(n); return; }
        if (c.tagName === "DETAILS" && n.hasAttribute("open")) c.open = true;
        if (c.tagName.toLowerCase() === "svg") { if (c.getAttribute("data-cx") !== n.getAttribute("data-cx") || c.innerHTML.length !== n.innerHTML.length) c.replaceWith(n); return; }
        patch(c, n);
      });
    };
    patch(root, tpl.content);
    // Options swapped in place leave the browser's pick on whichever came last (a client showed while the
    // numbers were for all clients): every dropdown shows what the page drew as selected, else its first option.
    if (!edit) root.querySelectorAll("select").forEach((s) => { const o = [...s.options].find((x) => x.hasAttribute("selected")) || s.options[0]; if (o && s.value !== o.value) s.value = o.value; });
  }
  function paint() {
    if (!host) return;
    const keep = document.activeElement && host.contains(document.activeElement) && document.activeElement.dataset.k ? { i: document.activeElement.dataset.i, k: document.activeElement.dataset.k, s: document.activeElement.selectionStart } : null;
    let h = '<div class="ip-head"><h2>Teams</h2><span class="sp"></span>' +
      '<div class="tm-seg" role="tablist">' + PERIODS.map((p) => '<button type="button" role="tab" data-period="' + p[0] + '" class="' + (p[0] === period ? "on" : "") + '" aria-selected="' + (p[0] === period) + '">' + p[1] + "</button>").join("") + "</div>" +
      (edit || detail || teams.length < 2 ? "" : '<div class="tm-seg tm-cards" role="group" aria-label="How the teams are shown">' + VIEWS.map(([v, l, tip]) => '<button type="button" data-cards="' + v + '" class="' + (cardsView === v ? "on" : "") + '" aria-pressed="' + (cardsView === v) + '" title="' + tip + '">' + l + "</button>").join("") + "</div>") +
      (edit || (shared.source === "hub" && !hubAdmin) ? "" : '<button type="button" class="ip-btn" data-edit>✎ Edit teams</button>') + "</div>" +
      '<p class="ip-sub">How each team is doing: tasks done of those due, on time, late and still open, and tracked time against the daily target. Weeks run Monday to Friday.' +
      (teams && teams.length ? ' <span class="ip-meta">' + (shared.source === "hub" ? "Teams set for everyone" + (shared.by ? " by " + esc(shared.by) : "") : "Teams kept in this browser") + " ·</span>" : "") +
      (data && data.at ? ' <span class="ip-meta">' + (busy ? "Showing the numbers from " + ago(data.at) + " · refreshing…" : "Updated " + ago(data.at)) + "</span>" : busy ? ' <span class="ip-meta">Reading ClickUp…</span>' : "") +
      (edit || !teams || !teams.length ? "" : ' <label class="tm-every" title="While this tab is open. Auto picks the pace itself (now every ' + Math.round(everyMs("auto", readMs) / 60000) + ' min): 10 minutes or more, longer when ClickUp answers slowly, so its request limit is left for your own work. 2 min, 10 min and 1 hour stay fixed. Refresh always reads at once.">Update every <select data-every>' +
        [["auto", "Auto"], ["2", "2 min"], ["10", "10 min"], ["60", "1 hour"]].map(([v, l]) => '<option value="' + v + '"' + (v === every ? " selected" : "") + ">" + l + "</option>").join("") + "</select></label>") + "</p>";
    if (err) h += '<div class="tm-note bad">' + esc(err) + "</div>";
    if (moveMsg && !edit) h += '<div class="tm-note">' + esc(moveMsg) + "</div>";
    if (edit) h += editorHtml();
    else if (!teams.length) h += '<div class="ip-card tm-empty"><h3>No teams yet</h3><p class="ip-meta">Make Team A, Team B, Team C… and tick who is on each. You\'ll then see every team\'s progress side by side.</p><button type="button" class="ip-btn pri" data-edit>+ Create teams</button></div>';
    else h += viewHtml();
    patchHtml(host, h);
    const find = host.querySelector("[data-tkq]"); if (find && find.value !== tkQ) find.value = tkQ;
    host.querySelectorAll(".cu-ro[data-tk]").forEach((r) => { r._cuTask = roTasks.get(r.dataset.tk) || null; });
    if (keep) { const el = host.querySelector('[data-i="' + keep.i + '"][data-k="' + keep.k + '"]'); if (el) { el.focus(); try { el.setSelectionRange(keep.s, keep.s); } catch (e) {} } }
  }

  // Open a team in full; a number clicked on its card jumps to that part.
  // A tile on the team page: open its section and bring it into view.
  // The team page shows one part at a time; a jump opens the part it goes to.
  const PANES = [["over", "Overview"], ["tasks", "Tasks"], ["clients", "Clients"], ["people", "People"], ["traffic", "Search & traffic"]];
  const PANE_OF = { late: "tasks", ontime: "tasks", todo: "tasks", done: "tasks", proj: "clients", projpanel: "clients", person: "people", people: "people", personpanel: "people" };
  function jumpTo(k) {
    if (PANE_OF[k] && host.querySelector("#td-" + k)) { pFilter = cFilter = "all"; tkQ = tkC = tkP = ""; pane = PANE_OF[k]; paint(); }
    const el = host.querySelector("#td-" + k);
    if (!el) { warnMsg = k === "people" ? "Per-person numbers are for admins (Admin token or hub admin)." : "Nothing to show for this yet."; return paint(); }
    const d = el.querySelector("details"); if (d) d.open = true;
    el.scrollIntoView({ behavior: "smooth", block: "start" });
    el.classList.add("td-flash"); setTimeout(() => el.classList.remove("td-flash"), 1200);
  }
  function openDetail(tid, kind) {
    warnMsg = "";
    pFilter = cFilter = "all"; // what was clicked must be in its list
    if (!detail || detail.tid !== tid) tkQ = tkC = tkP = "";
    pane = PANE_OF[kind] || (detail ? pane : "over"); // another team: the same part of its page
    detail = { tid };
    if (!smSites.length) chrome.storage.local.get(["siteMonitorConfig", "teamBaseline", "teamHistory"]).then((g) => { smSites = (g.siteMonitorConfig && g.siteMonitorConfig.sites) || []; baseline = g.teamBaseline || {}; hist = g.teamHistory || {}; if (detail) paint(); });
    paint();
    const id = { late: "td-late", proj: "td-proj", person: "td-people", ontime: "td-ontime", todo: "td-todo", personpanel: "td-personpanel", projpanel: "td-projpanel" }[kind];
    const sec = id && host.querySelector("#" + id + " details"); if (sec) sec.open = true;
    const el = (id && host.querySelector("#" + id)) || host.querySelector(".td");
    if (el) el.scrollIntoView({ block: "start", behavior: "smooth" });
  }
  function wire() {
    host.addEventListener("change", (e) => {
      if (e.target.matches && e.target.matches("select[data-every]")) { every = e.target.value; localStorage.setItem("teamsEvery", every); triedAt = 0; return tick(); }
      if (e.target.dataset && "tkc" in e.target.dataset) { tkC = e.target.value; return paint(); }
      if (e.target.dataset && "tkp" in e.target.dataset) { tkP = e.target.value; return paint(); }
      const sel = e.target.closest && e.target.closest("select[data-tfclient]");
      if (!sel) return;
      mvUp = false; backTo = null; tfOpt.client = sel.value; localStorage.setItem("teamsTraffic", JSON.stringify({ ...tfOpt, client: "" })); paint(); // the pick lasts while the page is open
    });
    // A redraw between press and release (fresh numbers arriving) swaps the pressed button for a new
    // one, and Chrome then reports the click on the card: remember the pressed button by its data-* so the
    // click still reaches it, and never open the card for a press that started on a button.
    let down = null;
    // a picture that doesn't load: the initials behind it stay
    host.addEventListener("error", (e) => { const i = e.target; if (i.tagName === "IMG" && i.parentNode.classList.contains("tm-av")) { badPics.add(i.getAttribute("src")); i.hidden = true; } }, true);
    host.addEventListener("pointerdown", (e) => {
      const pb = e.target.closest && e.target.closest("button, a, input, select, textarea, label");
      down = pb ? { at: Date.now(), el: pb, sel: pb.tagName === "BUTTON" ? [...pb.attributes].filter((x) => x.name.startsWith("data-")).map((x) => "[" + x.name + "=\"" + CSS.escape(x.value) + "\"]").join("") : "" } : null;
    }, true);
    host.addEventListener("click", async (e) => {
      const fromBtn = down && Date.now() - down.at < 3000 ? down : null; down = null;
      let b = e.target.closest("button");
      if (!b && fromBtn) { if (fromBtn.el.isConnected) return; b = fromBtn.sel ? host.querySelector("button" + fromBtn.sel) : null; if (!b) return; } // pressed button still there = released off it: cancelled
      if (!b && !edit && !e.target.closest("a")) { const c = e.target.closest("[data-card]"); if (c) return openDetail(c.dataset.card, "all"); }
      if (!b || !host.contains(b)) return;
      const d = b.dataset, i = Number(d.i);
      if (d.cards) { cardsView = d.cards; localStorage.setItem("teamsView", cardsView); return paint(); }
      if (d.period) { period = d.period; localStorage.setItem("teamsPeriod", period); data = null; prevData = null; drill = null; return fetchData(false); }
      if (d.open) { open[d.open] = open[d.open] === false; return paint(); }
      if (d.tdesc) { if (!roOpen.delete(d.tdesc)) roOpen.add(d.tdesc); return paint(); }
      if (d.ihopen) { ihOpen[d.ihopen] = !ihOpen[d.ihopen]; try { localStorage.setItem("teamsIhOpen", JSON.stringify(ihOpen)); } catch (x) {} return paint(); }
      if (d.extopen) { extOpen[d.extopen] = !extOpen[d.extopen]; try { localStorage.setItem("teamsExtOpen", JSON.stringify(extOpen)); } catch (x) {} return paint(); }
      if ("back" in d) { const tid = detail && detail.tid; detail = null; personOpen = ""; paint(); const c = tid && host.querySelector('[data-card="' + tid + '"]'); if (c) { c.scrollIntoView({ block: "center" }); c.focus(); } return; }
      if (d.person != null) {
        if (d.tid && (!detail || detail.tid !== d.tid)) { personOpen = d.person; openDetail(d.tid, "personpanel"); return; }
        personOpen = personOpen === d.person ? "" : d.person; if (personOpen) { if (pane !== "people") pFilter = "all"; pane = "people"; } paint();
        const el = personOpen && host.querySelector("#td-personpanel"); if (el) { el.scrollIntoView({ behavior: "smooth", block: "start" }); el.classList.add("td-flash"); setTimeout(() => el.classList.remove("td-flash"), 1200); }
        return;
      }
      if (d.clientp && d.tid) { projPerson = ""; projOpen = d.clientp; personOpen = ""; return openDetail(d.tid, "projpanel"); }
      if (d.drill) return openDetail(d.tid, d.drill);
      if (d.pane) { pane = d.pane; return paint(); }
      if (d.pfilter) { pFilter = d.pfilter; return paint(); }
      if (d.cfilter) { cFilter = d.cfilter; return paint(); }
      if ("tkclear" in d) { tkQ = tkC = tkP = ""; return paint(); }
      if (d.glance != null) { glance = glance === d.glance ? "" : d.glance; return paint(); }
      if (d.goteam) { glance = ""; personOpen = ""; openDetail(d.goteam, "all"); return; }
      if (d.sort) { const [id, k] = d.sort.split(":"), cur = sortBy[id], one = Number(d.first) || 1; setSort(id, !cur || cur.k !== k ? { k, dir: one } : cur.dir === one ? { k, dir: -one } : RANKED.includes(id) ? { k, dir: one } : null); return paint(); }
      if (d.rankby) { const [id, k] = d.rankby.split(":"); setSort(id, { k, dir: -1 }); return paint(); }
      if ("byteam" in d) { byTeam = !byTeam; try { localStorage.setItem("tmByTeam", byTeam ? "1" : ""); } catch (e2) {} return paint(); }
      if (d.copytab) return copyText(tsv(tables[d.copytab] || []), "Table copied - paste it into a sheet");
      if ("copysum" in d) return copyText(summaryText, "Summary copied");
      if ("export" in d) { const tt = teamsNow.find((x) => detail && x.id === detail.tid); downloadCsv((tt ? tt.name : "Team") + " " + PERIODS.find((x) => x[0] === period)[1], exportRows.concat([[]], ...["proj", "people", "traffic"].filter((k) => tables[k] && document.getElementById("td-" + k)).map((k) => [[]].concat(tables[k])))); return; }
      if (d.traf) return openTraffic(d.traf);
      if (d.cpperson != null) { projPerson = projPerson === d.cpperson ? "" : d.cpperson; return paint(); }
      if (d.projtasks != null) { projPerson = ""; projOpen = projOpen === d.projtasks ? "" : d.projtasks; if (projOpen) { if (pane !== "clients") cFilter = "all"; pane = "clients"; } paint(); const el = projOpen && host.querySelector("#td-projpanel"); if (el) { el.scrollIntoView({ behavior: "smooth", block: "start" }); el.classList.add("td-flash"); setTimeout(() => el.classList.remove("td-flash"), 1200); } return; }
      if (d.tf) { mvUp = false; backTo = null; const [k, v] = d.tf.split(":"); tfOpt[k] = v; if (!cmpOk(tfOpt.cmp, tfOpt.range)) tfOpt.cmp = "prev"; localStorage.setItem("teamsTraffic", JSON.stringify(tfOpt)); return paint(); }
      if ("xlsx" in d) {
        const tt = teamsNow.find((x) => detail && x.id === detail.tid), nm = (tt ? tt.name : "Team") + " " + PERIODS.find((x) => x[0] === period)[1];
        if (!window.pcmZip) { warnMsg = "The Excel writer isn't loaded - use CSV."; return paint(); }
        downloadBlob(nm, xlsxBlob([["Summary", summaryText.split("\n").map((l) => [l])], ["Search & traffic", [["Search & traffic: " + trafficSub()]].concat([[]], trafExport)], [isMon() ? "Monthly" : "Daily", dailyExport], ["Tasks", exportRows]].concat(["proj", "people"].filter((k) => tables[k] && document.getElementById("td-" + k)).map((k) => [k === "proj" ? "By project" : "By person", tables[k]]))), "xlsx");
        copyMsg = "Excel file downloaded"; paint(); okGone(2500); return;
      }
      if ("htmlrep" in d || d.clientrep) {
        const tt = teamsNow.find((x) => detail && x.id === detail.tid);
        if (!tt) return;
        if (d.clientrep) return clientReport(tt, d.clientrep);
        const title = tt.name + " · Search & traffic";
        downloadBlob(title + " " + ymdNow(), new Blob([reportHtml(title, trafficSub() + " · " + tt.projects.length + " clients", tt)], { type: "text/html" }), "html");
        return;
      }
      if ("wins" in d) { winsOn = !winsOn; return paint(); }
      const leave = (name) => { if (!tfOpt.client) backTo = { range: tfOpt.range, cmp: tfOpt.cmp, metric: tfOpt.metric, y: scrollY, name }; };
      if ("allclients" in d) {
        const b = backTo; backTo = null; mvUp = false; tfOpt.client = "";
        if (b) Object.assign(tfOpt, { range: b.range, cmp: b.cmp, metric: b.metric });
        localStorage.setItem("teamsTraffic", JSON.stringify(tfOpt)); paint();
        if (b) { scrollTo(0, b.y); const el = [...host.querySelectorAll("[data-mvclient]")].find((x) => x.dataset.mvclient === b.name); if (el) el.focus({ preventScroll: true }); }
        else { const el = host.querySelector(".td-traffic"); if (el) el.scrollIntoView({ block: "start" }); }
        return;
      }
      if (d.winper) { const [range, cmp] = d.winper.split("|"); Object.assign(tfOpt, { range, cmp }); backTo = null; mvUp = true; mvDir = {}; localStorage.setItem("teamsTraffic", JSON.stringify({ ...tfOpt, client: "" })); return paint(); }
      if (d.win) { const [range, cmp, k, ...nm] = d.win.split("|"); leave(nm.join("|")); Object.assign(tfOpt, { range, cmp, metric: k === "pos" ? "clicks" : k, client: nm.join("|") }); mvDir = {}; mvUp = true; localStorage.setItem("teamsTraffic", JSON.stringify({ ...tfOpt, client: "" })); return paint(); }
      if (d.metric || d.mvclient) mvUp = false;
      if (d.mvclient) { leave(d.mvclient); tfOpt.client = d.mvclient; paint(); const el = host.querySelector(".td-ki"); if (el) el.scrollIntoView({ block: "nearest", behavior: "smooth" }); return; }
      if (d.mvdir) { const p = d.mvdir.lastIndexOf("|"); mvDir[d.mvdir.slice(0, p)] = d.mvdir.slice(p + 1); return paint(); }
      if (d.mvretry) { delete traffic.mv[d.mvretry]; return paint(); }
      if (d.metric) { tfOpt.metric = d.metric; localStorage.setItem("teamsTraffic", JSON.stringify(tfOpt)); return paint(); }
      if (d.jump) return jumpTo(d.jump);
      if ("warnx" in d) { warnMsg = ""; return paint(); }
      if ("edit" in d) { edit = JSON.parse(JSON.stringify(teams)).map(norm); settle(edit); if (!edit.length) edit.push(newTeam(0)); saveMsg = ""; return paint(); }
      if (!edit) return;
      if ("addteam" in d) { edit.push(newTeam(edit.length)); return paint(); }
      if (d.del != null) { if (confirm("Remove " + (edit[d.del].name || "this team") + "?")) edit.splice(Number(d.del), 1); return paint(); }
      if (d.color) { edit[i].color = d.color; return paint(); }
      if (d.add) { edit[i].members.push(String(d.add)); edit[i].out = (edit[i].out || []).filter((u) => u !== String(d.add)); edit[i].q = ""; return paint(); }
      if (d.rmp) { edit[i].pending = edit[i].pending.filter((n) => n !== d.rmp); return paint(); }
      if (d.rmj) { edit[i].projects = edit[i].projects.filter((n) => n !== d.rmj); return paint(); }
      if ("pasteopen" in d) { paste = ""; return paint(); }
      if ("pastex" in d) { paste = null; return paint(); }
      if ("pastego" in d) {
        const got = parseTeamList(paste);
        if (!got.length) { saveMsg = "Nothing to use - write lines like Team A: Ann, Bo"; return paint(); }
        edit = got.map((g, n) => norm({ ...newTeam(n), name: g.name, pending: g.names, projects: g.projects }));
        settle(edit); paste = null;
        const miss = edit.reduce((a, t) => a + t.pending.length, 0);
        saveMsg = miss ? miss + " name" + (miss === 1 ? "" : "s") + " not matched (amber) - pick them, then Save" : "All names matched - press Save teams";
        return paint();
      }
      if (d.rm) { edit[i].members = edit[i].members.filter((u) => u !== d.rm); return paint(); }
      if ("cancel" in d) { edit = null; return paint(); }
      if ("save" in d) {
        saveMsg = hubAdmin ? "Saving to the team hub…" : "Saving…"; paint();
        const r = await persistTeams(edit.map(cleanTeam));
        if (r !== true) { saveMsg = r; paint(); return; }
        edit = null; saveMsg = "";
        return fetchData(false);
      }
    });
    // Drag a person row onto another team's people, its In-house or its "Not on this team"
    host.addEventListener("dragstart", (e) => {
      const r = e.target.closest && e.target.closest("[data-dragp]"); if (!r) return;
      dragP = { uid: r.dataset.dragp, from: r.dataset.from || "" };
      e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", nameOf(dragP.uid));
      host.classList.add("tm-drag");
    });
    const dragOff = () => { dragP = null; host.classList.remove("tm-drag"); host.querySelectorAll(".tm-dz.over").forEach((z) => z.classList.remove("over")); };
    host.addEventListener("dragend", dragOff);
    host.addEventListener("dragover", (e) => {
      const z = dragP && e.target.closest && e.target.closest(".tm-dz"); if (!z) return;
      e.preventDefault(); e.dataTransfer.dropEffect = "move";
      host.querySelectorAll(".tm-dz.over").forEach((o) => { if (o !== z) o.classList.remove("over"); }); z.classList.add("over");
    });
    host.addEventListener("drop", async (e) => {
      const z = dragP && e.target.closest && e.target.closest(".tm-dz"); if (!z) return;
      e.preventDefault(); const d = dragP; dragOff();
      const next = movePerson(teams, d.uid, d.from, z.dataset.tid, z.dataset.drop);
      if (!next) return;
      const to = next.find((x) => String(x.id) === String(z.dataset.tid));
      teams = next.map(norm); moveMsg = (z.dataset.drop === "out" ? nameOf(d.uid) + " taken off " : nameOf(d.uid) + " moved to ") + (to ? to.name : "the team") + (hubAdmin ? " · saving to the team hub…" : " · saving…"); paint();
      const r = await persistTeams(teams.map(cleanTeam));
      if (r !== true) { moveMsg = r; paint(); return; } // kept here and in this browser, like Save teams
      moveMsg = moveMsg.replace(/ · saving.*$/, "") + (shared.source === "hub" && next.some((x) => x.out.length) && !hubKeepsOut ? ". Update the team hub script, or the ClickUp group adds them back for others." : ".");
      data = null; fetchData(false);
    });
    host.addEventListener("input", (e) => {
      const el = e.target;
      if ("tkq" in el.dataset) { tkQ = el.value; return paint(); }
      if (!edit || !el.dataset.k) return;
      if (el.dataset.k === "paste") { paste = el.value; return; }
      edit[Number(el.dataset.i)][el.dataset.k] = el.value;
      if (el.dataset.k === "q") paint();
    });
  }
  function wireKeys() {
    // Esc anywhere on the page (not only inside the Teams area) goes back to all teams.
    document.addEventListener("keydown", (e) => {
      if (e.key !== "Escape" || !detail || !host || !host.isConnected || !host.offsetParent || e.defaultPrevented) return;
      if (document.querySelector(".sd-back")) return; // a site page or dialog is open: Esc closes that first
      if (e.target.closest && e.target.closest("input, textarea, select, [contenteditable]")) return;
      const bk = host.querySelector("[data-back]"); if (bk) { e.preventDefault(); bk.click(); }
    }, true); // capture: runs before the site page's own Esc, while it is still on screen
    host.addEventListener("keydown", (e) => {
      const el = e.target;
      if (!edit && (e.key === "Enter" || e.key === " ") && el.dataset && el.dataset.card) { e.preventDefault(); return openDetail(el.dataset.card, "all"); }
      if (detail && e.key === "Escape") { const bk = host.querySelector("[data-back]"); if (bk) bk.click(); return; }
      if (!edit || el.dataset.k !== "pq" || e.key !== "Enter") return;
      e.preventDefault();
      const t = edit[Number(el.dataset.i)], v = String(t.pq || "").trim();
      if (v && !t.projects.includes(v)) t.projects.push(v);
      t.pq = ""; paint();
    });
  }
  function newTeam(n) { return { id: "t" + Date.now().toString(36) + n, name: "Team " + String.fromCharCode(65 + (n % 26)), color: COLORS[n % COLORS.length], members: [], pending: [], projects: [] }; }

  const css = document.createElement("style");
  css.textContent = `
  #insTeamView { font-size: 13px; }
  #insTeamView h2 { margin: 0; font-size: 18px; }
  #insTeamView .ip-head { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; margin: 0 0 4px; }
  #insTeamView .sp { flex: 1; }
  #insTeamView .tm-every { white-space: nowrap; font-size: 12px; color: var(--muted); }
  #insTeamView .tm-every select { width: auto; padding: 1px 4px; font-size: 12px; }
  #insTeamView .ip-sub { color: var(--muted); margin: 0 0 16px; line-height: 1.5; max-width: 760px; }
  #insTeamView .ip-meta { color: var(--muted); font-size: 11.5px; }
  #insTeamView .ip-btn { font: inherit; font-size: 12px; padding: 5px 11px; border: 1px solid var(--border); border-radius: 7px; background: var(--card); color: var(--text); cursor: pointer; }
  #insTeamView .ip-btn:hover { border-color: var(--indigo); color: var(--indigo); }
  #insTeamView .ip-btn.pri { background: var(--indigo); border-color: var(--indigo); color: #fff; }
  #insTeamView .ip-card { background: var(--card); border: 1px solid var(--border); border-radius: 12px; padding: 16px 18px; margin: 0 0 14px; }
  #insTeamView h3 { margin: 0; font-size: 14px; }
  #insTeamView .tm-ch { display: flex; align-items: baseline; justify-content: space-between; gap: 10px; flex-wrap: wrap; margin-bottom: 10px; }
  #insTeamView .tm-seg { display: inline-flex; border: 1px solid var(--border); border-radius: 8px; overflow: hidden; }
  #insTeamView .tm-seg button { font: inherit; font-size: 12px; padding: 5px 12px; margin: 0; border-radius: 0; box-shadow: none; border: 0; background: var(--card); color: var(--muted); cursor: pointer; }
  #insTeamView .tm-seg button + button { border-left: 1px solid var(--border); }
  #insTeamView .tm-seg button.on { background: var(--indigo); color: #fff; }
  #insTeamView .tm-stack { display: flex; height: 14px; border-radius: 999px; overflow: hidden; gap: 2px; background: var(--bg2, rgba(0,0,0,.06)); }
  #insTeamView .tm-stack b { display: block; min-width: 4px; }
  #insTeamView .tm-legend { display: flex; flex-wrap: wrap; gap: 6px 18px; margin-top: 10px; font-size: 12px; }
  #insTeamView .tm-legend i { display: inline-block; width: 10px; height: 10px; border-radius: 3px; margin-right: 6px; vertical-align: -1px; }
  #insTeamView .tm-legend em { color: var(--muted); font-style: normal; }
  #insTeamView .tm-note { font-size: 12px; line-height: 1.5; padding: 8px 12px; border-radius: 8px; margin: 0 0 14px; background: rgba(217,119,6,.1); color: var(--text); border: 1px solid rgba(217,119,6,.3); }
  #insTeamView .tm-note.bad { background: rgba(220,38,38,.08); border-color: rgba(220,38,38,.3); }
  #insTeamView .tm-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 500px), 1fr)); gap: 20px; align-items: start; }
  #insTeamView .tm-card { background: var(--card); border: 1px solid var(--border); border-top: 4px solid var(--tc); border-radius: 14px; padding: 18px 22px 14px; display: flex; flex-direction: column; gap: 14px; container: tmcard / inline-size; min-width: 0; }
  #insTeamView .tm-head { display: flex; align-items: center; gap: 8px; }
  #insTeamView .tm-head .ip-meta { margin-left: auto; }
  #insTeamView .tm-dot { width: 10px; height: 10px; border-radius: 50%; background: var(--tc); flex: none; }
  #insTeamView .tm-big { display: flex; align-items: center; gap: 12px; }
  #insTeamView .tm-wait .tm-pct, #insTeamView .tm-wait .tm-pl b, #insTeamView .tm-wait .tm-stats b, #insTeamView .tm-wait .tm-stats em { color: transparent !important; border-radius: 6px; background: linear-gradient(90deg, var(--border) 25%, transparent 50%, var(--border) 75%); background-size: 200% 100%; animation: tmShim 1.2s linear infinite; }
  #insTeamView .tm-wait .tm-tr { display: none; }
  @keyframes tmShim { from { background-position: 200% 0; } to { background-position: -200% 0; } }
  #insTeamView button.tm-big { all: unset; box-sizing: border-box; display: flex; align-items: center; gap: 12px; cursor: pointer; border-radius: 8px; padding: 2px 6px; margin: 0 -6px; }
  #insTeamView button.tm-big:hover, #insTeamView button.tm-big[aria-expanded="true"] { background: var(--bg2, rgba(0,0,0,.05)); }
  #insTeamView .tm-pct { font-size: 34px; font-weight: 700; line-height: 1; color: var(--text); font-variant-numeric: tabular-nums; }
  #insTeamView .tm-pct small { font-size: 16px; color: var(--muted); font-weight: 600; margin-left: 1px; }
  #insTeamView .tm-pl { color: var(--muted); font-size: 12px; line-height: 1.35; }
  #insTeamView .tm-pl b { color: var(--text); }
  #insTeamView .tm-card > .tm-bar { flex: none; }
  #insTeamView .tm-bar { height: 8px; border-radius: 999px; background: var(--bg2, rgba(0,0,0,.07)); overflow: hidden; flex: 1; min-width: 40px; }
  #insTeamView .tm-bar b { display: block; height: 100%; border-radius: 999px; transition: width .4s; }
  #insTeamView .tm-stats { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
  #insTeamView .tm-stats > div { background: var(--bg2, rgba(0,0,0,.035)); border-radius: 8px; padding: 7px 10px; display: flex; flex-direction: column; gap: 1px; min-width: 0; }
  #insTeamView .tm-stats span { font-size: 11px; color: var(--muted); }
  #insTeamView .tm-stats b { font-size: 16px; font-variant-numeric: tabular-nums; }
  #insTeamView .tm-stats em { font-size: 11px; color: var(--muted); font-style: normal; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  #insTeamView .c-good { color: var(--green); } #insTeamView .c-warn { color: var(--amber); } #insTeamView .c-bad { color: var(--red); } #insTeamView .c-mut { color: var(--muted); }
  #insTeamView .tm-tog { align-self: flex-start; font: inherit; font-size: 12px; font-weight: 600; background: none; border: 0; padding: 2px 0; color: var(--indigo); cursor: pointer; }
  #insTeamView .tm-people { display: flex; flex-direction: column; gap: 6px; border-top: 1px solid var(--border); padding-top: 8px; }
  /* the same at every width: name and numbers on top (fixed columns, so they line up), the bar under them */
  #insTeamView .tm-p { display: grid; grid-template-columns: 24px minmax(0, 1fr) 42px 34px 46px; align-items: center; gap: 4px 8px; font-size: 12px; }
  #insTeamView .tm-p > .tm-av { grid-row: 1 / 3; } #insTeamView .tm-p > .tm-bar { grid-area: 2 / 2 / 3 / -1; height: 5px; }
  #insTeamView .tm-ph { font-size: 10.5px; } #insTeamView .tm-p > b.tm-pv { color: var(--text); font-weight: 600; }
  #insTeamView .tm-pw { display: flex; align-items: center; gap: 6px; min-width: 0; } #insTeamView .tm-pw .tm-pn { min-width: 0; } #insTeamView .tm-pw small, #insTeamView .tm-pw .chip { flex: none; } #insTeamView .tm-pw .chip { height: 17px; }
  #insTeamView .tm-av { width: 24px; height: 24px; border-radius: 50%; background: var(--tc); color: #fff; font-size: 10px; font-weight: 700; display: flex; align-items: center; justify-content: center; }
  #insTeamView .tm-pn { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  #insTeamView .tm-pv { color: var(--muted); font-variant-numeric: tabular-nums; text-align: right; min-width: 28px; }
  #insTeamView .chip { display: inline-flex; align-items: center; height: 20px; font-size: 10.5px; font-weight: 600; padding: 0 8px; border-radius: 999px; white-space: nowrap; }
  #insTeamView .chip.c-good { background: rgba(22,163,74,.14); } #insTeamView .chip.c-bad { background: rgba(220,38,38,.13); }
  #insTeamView .tm-empty { text-align: center; padding: 28px 18px; }
  #insTeamView .tm-empty p { margin: 6px auto 14px; max-width: 420px; line-height: 1.5; }
  #insTeamView .tm-et { border: 1px solid var(--border); border-left: 4px solid var(--tc); border-radius: 10px; padding: 10px 12px; margin: 0 0 10px; display: flex; flex-direction: column; gap: 8px; }
  #insTeamView .tm-er { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  #insTeamView .tm-in { font: inherit; font-size: 13px; padding: 5px 9px; border: 1px solid var(--border); border-radius: 7px; background: var(--bg, transparent); color: var(--text); }
  #insTeamView .tm-er .tm-in { font-weight: 600; width: 180px; }
  #insTeamView .tm-q { max-width: 320px; }
  #insTeamView .tm-sw { display: inline-flex; gap: 4px; }
  #insTeamView .tm-sw button { width: 18px; height: 18px; border-radius: 50%; border: 2px solid transparent; cursor: pointer; padding: 0; }
  #insTeamView .tm-sw button.on { border-color: var(--text); box-shadow: 0 0 0 2px var(--card) inset; }
  #insTeamView .tm-del { margin-left: auto; }
  #insTeamView .tm-chips, #insTeamView .tm-picks { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
  #insTeamView .tm-chip { display: inline-flex; align-items: center; gap: 4px; font-size: 12px; padding: 2px 4px 2px 10px; border-radius: 999px; background: var(--bg2, rgba(0,0,0,.06)); }
  #insTeamView .tm-chip button { border: 0; background: none; color: var(--muted); cursor: pointer; font-size: 14px; line-height: 1; padding: 0 4px; }
  #insTeamView .tm-chip button:hover { color: var(--red); }
  #insTeamView .tm-picks button { font: inherit; font-size: 12px; padding: 3px 10px; border: 1px dashed var(--border); border-radius: 999px; background: none; color: var(--text); cursor: pointer; }
  #insTeamView .tm-picks em { font-style: normal; color: var(--muted); }
  #insTeamView .tm-picks button:hover { border-color: var(--indigo); color: var(--indigo); }
  #insTeamView .tm-chip.warn { background: rgba(217,119,6,.16); color: var(--amber); }
  #insTeamView .tm-chip.pj { background: rgba(99,102,241,.1); }
  #insTeamView .tm-pjs { align-items: center; }
  #insTeamView .tm-pin { width: 150px; font-size: 12px; padding: 3px 8px; }
  #insTeamView .tm-paste { border: 1px dashed var(--border); border-radius: 10px; padding: 10px 12px; margin: 0 0 10px; display: flex; flex-direction: column; gap: 6px; }
  #insTeamView .tm-paste textarea { width: 100%; box-sizing: border-box; font: 12px/1.5 ui-monospace, Consolas, monospace; resize: vertical; }
  #insTeamView .tm-prj { display: flex; flex-wrap: wrap; align-items: center; gap: 5px; }
  #insTeamView .tm-prj .tm-pl { margin-right: 2px; }
  #insTeamView .td-cph { margin: 6px 0 4px; font-size: 12px; color: var(--muted); }
  #insTeamView .td-cppl { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 8px; }
  #insTeamView .td-cp { display: inline-flex; align-items: center; gap: 6px; padding: 4px 8px; border: 1px solid var(--border, rgba(0,0,0,.12)); border-radius: 8px; background: var(--bg2, rgba(0,0,0,.03)); font: inherit; font-size: 12px; color: var(--text); cursor: pointer; }
  #insTeamView .td-cp:hover:not(:disabled) { box-shadow: inset 0 0 0 1px var(--indigo); } #insTeamView .td-cp.on { box-shadow: inset 0 0 0 2px var(--indigo); background: rgba(99,102,241,.1); } #insTeamView .td-cp:disabled { cursor: default; }
  #insTeamView .td-cp b { font-variant-numeric: tabular-nums; } #insTeamView .td-cp em { font-style: normal; font-size: 11px; }
  #insTeamView .tm-pj { font-size: 11px; padding: 2px 8px; border-radius: 6px; background: var(--bg2, rgba(0,0,0,.05)); color: var(--text); white-space: nowrap; max-width: 180px; overflow: hidden; text-overflow: ellipsis; }
  #insTeamView .tm-pj b { font-weight: 600; color: var(--muted); font-variant-numeric: tabular-nums; }
  #insTeamView .tm-pj.ok b { color: var(--green); }
  #insTeamView .tm-pj.late { box-shadow: inset 0 0 0 1px rgba(220,38,38,.45); }
  #insTeamView .tm-pj.late b { color: var(--red); }
  #insTeamView .tm-tr { font-size: 11px; font-weight: 700; margin-left: 4px; color: var(--muted); }
  #insTeamView .tm-tr.up { color: var(--green); } #insTeamView .tm-tr.dn { color: var(--red); }
  #insTeamView button.tm-pj { border: 0; font: inherit; font-size: 11px; cursor: pointer; }
  #insTeamView button.tm-pj:hover, #insTeamView button.tm-pj.on { box-shadow: inset 0 0 0 1px var(--indigo); }
  #insTeamView .tm-pj.nf { color: var(--muted); text-decoration: line-through dotted; opacity: .75; }
  #insTeamView button.tm-st { all: unset; box-sizing: border-box; background: var(--bg2, rgba(0,0,0,.035)); border-radius: 8px; padding: 7px 10px; display: flex; flex-direction: column; gap: 1px; cursor: pointer; }
  #insTeamView button.tm-st:hover, #insTeamView button.tm-st[aria-expanded="true"] { box-shadow: inset 0 0 0 1px rgba(220,38,38,.45); }
  #insTeamView button.chip { border: 0; font: inherit; font-size: 10.5px; font-weight: 600; cursor: pointer; color: var(--red); }
  #insTeamView .tm-drill { border: 1px solid var(--border); border-radius: 8px; padding: 6px 8px; display: flex; flex-direction: column; gap: 4px; max-height: 260px; overflow: auto; background: var(--bg, transparent); }
  #insTeamView .tm-dr { display: grid; grid-template-columns: 16px 1fr; column-gap: 6px; font-size: 12px; line-height: 1.35; }
  #insTeamView .tm-dr a { color: var(--text); text-decoration: none; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  #insTeamView .tm-dr a:hover { color: var(--indigo); text-decoration: underline; }
  #insTeamView .tm-dr .ip-meta { grid-column: 2; font-size: 11px; }
  #insTeamView .tm-ds { font-weight: 700; text-align: center; color: var(--muted); }
  #insTeamView .tm-ds.ok { color: var(--green); } #insTeamView .tm-ds.late { color: var(--red); }
  #insTeamView .tm-ds.dl { color: var(--amber); }
  #insTeamView .tm-card[data-card] { cursor: pointer; transition: box-shadow .15s, transform .15s; }
  #insTeamView .tm-card[data-card]:hover { box-shadow: 0 6px 18px rgba(0,0,0,.08); transform: translateY(-1px); }
  #insTeamView .tm-card[data-card]:focus-visible { outline: 2px solid var(--tc); outline-offset: 2px; }
  #insTeamView .tm-more { all: unset; cursor: pointer; align-self: flex-end; font-size: 12px; font-weight: 600; color: var(--tc); padding: 2px 4px; border-radius: 6px; }
  #insTeamView .tm-more:hover { text-decoration: underline; }
  #insTeamView .td { background: var(--card); border: 1px solid var(--border); border-top: 5px solid var(--tc); border-radius: 14px; padding: 18px 22px 22px; display: flex; flex-direction: column; gap: 14px; }
  #insTeamView .td-top { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
  #insTeamView .td-top h3 { margin: 0; font-size: 20px; }
  #insTeamView .td-top .tm-dot { width: 12px; height: 12px; }
  #insTeamView .td-tiles { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 10px; }
  @media (max-width: 700px) { #insTeamView .td-tiles { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
  #insTeamView .td-tile { background: var(--bg2, rgba(0,0,0,.035)); border-radius: 10px; padding: 10px 14px; display: flex; flex-direction: column; gap: 2px; }
  #insTeamView .td-tile span { font-size: 12px; color: var(--muted); }
  #insTeamView .td-tile b { font-size: 24px; font-weight: 700; line-height: 1.2; }
  #insTeamView .td-tile em { font-style: normal; font-size: 12px; color: var(--muted); }
  #insTeamView .td-fold { display: inline-flex; align-items: center; gap: 6px; padding: 0; border: 0; background: none; color: inherit; font: inherit; cursor: pointer; }
  #insTeamView .td-fold:hover { color: var(--indigo, #4f46e5); }
  #insTeamView .td-car { display: inline-block; font-size: 11px; color: var(--muted); transition: transform .15s; }
  #insTeamView .td-folded .td-car { transform: rotate(-90deg); }
  #insTeamView .td-folded > ul, #insTeamView .td-folded > .td-tw { display: none; }
  #insTeamView .td-tips { border: 1px solid var(--border); border-left: 4px solid var(--tc); border-radius: 10px; padding: 10px 14px; }
  #insTeamView .td-tips h4, #insTeamView .td-sec h4 { margin: 0; font-size: 14px; display: inline-flex; align-items: center; gap: 8px; }
  #insTeamView .td-tips ul { margin: 6px 0 0; padding-left: 18px; display: flex; flex-direction: column; gap: 4px; font-size: 13px; line-height: 1.45; }
  #insTeamView .td-sec summary { cursor: pointer; display: flex; align-items: baseline; gap: 10px; flex-wrap: wrap; list-style: none; padding: 4px 0; }
  #insTeamView .td-sec summary::-webkit-details-marker { display: none; }
  #insTeamView .td-sec summary::before { content: "▸"; color: var(--muted); font-size: 11px; }
  #insTeamView .td-sec details[open] > summary::before { content: "▾"; }
  #insTeamView .td-n { font-size: 11px; font-weight: 700; background: var(--bg2, rgba(0,0,0,.06)); border-radius: 999px; padding: 1px 8px; color: var(--muted); }
  #insTeamView .td-list { border: 1px solid var(--border); border-radius: 10px; margin-top: 6px; max-height: 420px; overflow: auto; }
  #insTeamView .td-row { display: grid; grid-template-columns: 18px minmax(0, 1fr) auto; column-gap: 10px; row-gap: 1px; padding: 7px 12px; border-top: 1px solid var(--border); align-items: baseline; }
  #insTeamView .td-row:first-child { border-top: 0; }
  #insTeamView .td-rolist { padding: 0 10px; }
  #insTeamView .td-rolist .cu-task:last-child { border-bottom: 0; }
  /* narrow window: the name keeps room and wraps under itself instead of shrinking to a few letters */
  #insTeamView .td-rolist .nmwrap { flex-wrap: wrap; row-gap: 4px; }
  #insTeamView .td-rolist .nmwrap .nm { flex: 1 1 180px; min-width: 180px; }
  #insTeamView .cu-ro .td-st { flex: 0 0 auto; font-size: 10.5px; padding: 0 6px; border-radius: 999px; background: var(--bg2); color: var(--muted); text-transform: capitalize; white-space: nowrap; }
  #insTeamView .cu-ro .ro-tick { color: var(--green); font-weight: 700; margin-right: 4px; }
  #insTeamView .cu-ro .ro-desc { display: none; flex-basis: 100%; white-space: pre-wrap; font-size: 12px; color: var(--muted); padding: 0 0 4px 22px; }
  #insTeamView .cu-ro.ro-open .ro-desc { display: block; }
  #insTeamView .td-row a { color: var(--text); text-decoration: none; font-size: 13px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  #insTeamView .td-row a:hover { color: var(--indigo); text-decoration: underline; }
  #insTeamView .td-meta { grid-column: 2; font-size: 11.5px; color: var(--muted); }
  #insTeamView .td-tag { grid-column: 3; grid-row: 1 / span 2; align-self: center; font-size: 12px; font-weight: 600; color: var(--muted); white-space: nowrap; }
  #insTeamView .td-row .tm-ds.late ~ .td-tag { color: var(--red); } #insTeamView .td-row .tm-ds.dl ~ .td-tag { color: var(--amber); }
  #insTeamView .td-tab { width: 100%; border-collapse: collapse; margin-top: 6px; font-size: 13px; }
  #insTeamView .td-tab th { text-align: left; font-size: 11.5px; font-weight: 600; color: var(--muted); padding: 6px 10px; border-bottom: 1px solid var(--border); }
  #insTeamView .td-tab td { padding: 7px 10px; border-bottom: 1px solid var(--border); font-variant-numeric: tabular-nums; }
  #insTeamView .td-bar { position: sticky; top: var(--st-toph, 0px); z-index: 5; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin: -18px -22px 0; padding: 10px 22px; background: color-mix(in srgb, var(--card) 92%, transparent); backdrop-filter: blur(6px); border-bottom: 1px solid var(--border); border-radius: 12px 12px 0 0; }
  #insTeamView .td-back { all: unset; cursor: pointer; font-weight: 700; font-size: 14px; padding: 8px 16px; border-radius: 10px; background: var(--tc); color: #fff; box-shadow: 0 2px 8px color-mix(in srgb, var(--tc) 35%, transparent); }
  #insTeamView .td-back:hover { filter: brightness(1.08); } #insTeamView .td-back:focus-visible { outline: 2px solid var(--text); outline-offset: 2px; }
  #insTeamView .td-switch { display: inline-flex; gap: 6px; flex-wrap: wrap; }
  #insTeamView .td-switch button { all: unset; cursor: pointer; display: inline-flex; align-items: center; gap: 6px; font-size: 12.5px; font-weight: 600; padding: 6px 12px; border-radius: 999px; border: 1px solid var(--border); background: var(--bg2, transparent); }
  #insTeamView .td-switch button i { width: 8px; height: 8px; border-radius: 50%; background: var(--oc); }
  #insTeamView .td-switch button:hover { border-color: var(--oc); box-shadow: inset 0 0 0 1px var(--oc); }
  #insTeamView .td-bar .sp, #insTeamView .td-sh .sp { flex: 1; }
  #insTeamView .td-sh { display: flex; align-items: baseline; gap: 10px; flex-wrap: wrap; margin-bottom: 6px; }
  #insTeamView .ip-btn.sm { font-size: 11.5px; padding: 3px 10px; }
  #insTeamView .td-tw { border: 1px solid var(--border); border-radius: 12px; overflow: auto; }
  #insTeamView .td-tw .td-tab { margin: 0; }
  #insTeamView .td-tab th { position: sticky; top: 0; background: var(--bg2, #f6f6f6); padding: 0; }
  #insTeamView .td-tab th button { all: unset; cursor: pointer; display: block; width: 100%; box-sizing: border-box; padding: 9px 12px; font-size: 11.5px; font-weight: 700; color: var(--muted); text-transform: uppercase; letter-spacing: .03em; white-space: nowrap; }
  #insTeamView .td-tab th button:hover { color: var(--text); }
  #insTeamView .td-tab td { padding: 9px 12px; white-space: nowrap; }
  #insTeamView .td-tab tbody tr:nth-child(even) td { background: color-mix(in srgb, var(--bg2, #f6f6f6) 45%, transparent); }
  #insTeamView .td-tab tbody tr:hover td { background: color-mix(in srgb, var(--tc) 9%, transparent); }
  #insTeamView .td-tab tbody tr:last-child td { border-bottom: 0; }
  #insTeamView .td-tab .tm-av { display: inline-grid; place-items: center; width: 24px; height: 24px; border-radius: 50%; margin-right: 8px; font-size: 10px; font-weight: 700; background: color-mix(in srgb, var(--tc) 18%, transparent); color: var(--text); vertical-align: middle; }
  #insTeamView .td-mini { display: inline-block; width: 56px; height: 6px; border-radius: 99px; background: var(--bg2, rgba(0,0,0,.08)); margin-right: 8px; vertical-align: middle; overflow: hidden; }
  #insTeamView .td-mini i { display: block; height: 100%; background: var(--tc); border-radius: 99px; }
  #insTeamView .td-badge { margin: 0; border: 0; line-height: 1.5; display: inline-block; min-width: 44px; text-align: center; font-size: 11.5px; font-weight: 700; padding: 2px 8px; border-radius: 999px; }
  #insTeamView .td-badge.good { background: rgba(22,163,74,.14); color: var(--green); } #insTeamView .td-badge.warn { background: rgba(217,119,6,.15); color: var(--amber); } #insTeamView .td-badge.bad { background: rgba(220,38,38,.13); color: var(--red); }
  #insTeamView .td-link { all: unset; cursor: pointer; font-weight: 600; color: var(--text); border-bottom: 1px dashed color-mix(in srgb, var(--tc) 60%, transparent); }
  #insTeamView .td-link span { font-size: 11px; color: var(--tc); }
  #insTeamView .td-link:hover { color: var(--tc); border-bottom-style: solid; }
  #insTeamView .td-d { font-style: normal; font-size: 11px; font-weight: 700; margin-left: 4px; color: var(--muted); }
  #insTeamView .td-d.up { color: var(--green); } #insTeamView .td-d.dn { color: var(--red); }
  #insTeamView .td-traffic { display: flex; flex-direction: column; gap: 10px; padding-top: 6px; border-top: 1px dashed var(--border); }
  #insTeamView .tm-av { position: relative; overflow: hidden; flex: none; } #insTeamView .tm-av img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; border-radius: 50%; background: var(--card); } #insTeamView .tm-av img[hidden] { display: none; }
  #insTeamView .td-who .tm-av.big, #insTeamView .td-sh .tm-av.big { width: 34px; height: 34px; font-size: 12px; margin: 0; } #insTeamView .td-sh .tm-av { display: inline-grid; place-items: center; color: var(--text); background: color-mix(in srgb, var(--tc) 18%, transparent); }
  #insTeamView .tm-faces { display: inline-flex; vertical-align: middle; } #insTeamView .tm-faces .tm-av { display: inline-grid; place-items: center; width: 24px; height: 24px; margin: 0 0 0 -6px; border-radius: 50%; font-size: 9.5px; font-weight: 700; color: var(--text); background: color-mix(in srgb, var(--tc) 22%, var(--card)); box-shadow: 0 0 0 2px var(--card); } #insTeamView .tm-faces .tm-av:first-child { margin-left: 0; } #insTeamView .tm-faces .more { background: var(--bg2, #eee); }
  #insTeamView .cu-who .av { position: relative; } #insTeamView .cu-who .av .tm-av { all: unset; } #insTeamView .cu-who .av .tm-av img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; border-radius: 50%; } #insTeamView .cu-who .av .tm-av img[hidden] { display: none; }
  #insTeamView .tg-row .tm-av { display: inline-grid; place-items: center; width: 20px; height: 20px; font-size: 8.5px; margin-right: 6px; vertical-align: middle; color: var(--text); background: color-mix(in srgb, var(--tc) 18%, transparent); } #insTeamView .td-cp .tm-av { width: 22px; height: 22px; font-size: 9px; }
  #insTeamView .td-who { display: inline-flex; align-items: center; gap: 10px; border-bottom: 0; } #insTeamView .td-who .td-nm { font-size: 13.5px; color: var(--text); display: flex; flex-direction: column; line-height: 1.3; } #insTeamView .td-who:hover .td-nm { text-decoration: underline; text-decoration-color: var(--tc); } #insTeamView .td-nm small { font-size: 11.5px; font-weight: 400; color: var(--muted); }
  #insTeamView .td-who:focus-visible { outline: 2px solid var(--tc); outline-offset: 3px; border-radius: 6px; } #insTeamView .td-chev { font-style: normal; font-size: 11px; color: var(--muted); transition: transform .15s; } #insTeamView .td-who[aria-expanded="true"] .td-chev { transform: rotate(90deg); }
  #insTeamView .td-prog { display: inline-block; width: 110px; height: 8px; border-radius: 99px; background: color-mix(in srgb, var(--muted) 20%, transparent); margin-right: 8px; vertical-align: middle; overflow: hidden; } #insTeamView .td-prog.sm { width: 64px; } #insTeamView .td-prog i { display: block; height: 100%; background: var(--tc); border-radius: 99px; }
  #insTeamView .td-chips { display: flex; flex-wrap: wrap; gap: 6px; margin: 2px 0 10px; } #insTeamView .td-chips button { width: auto; margin: 0; padding: 4px 11px; border: 1px solid var(--border); border-radius: 999px; background: var(--card); box-shadow: none; font: inherit; font-size: 12.5px; color: var(--text); cursor: pointer; } #insTeamView .td-chips button span { color: var(--muted); font-size: 11.5px; } #insTeamView .td-chips button:hover { border-color: var(--tc); } #insTeamView .td-chips button.on { border-color: var(--tc); background: color-mix(in srgb, var(--tc) 12%, var(--card)); font-weight: 600; }
  #insTeamView .td-pane .td-tw { container-type: inline-size; } #insTeamView .td-pane .td-tab tbody tr:nth-child(even) td { background: none; } #insTeamView .td-pane .td-tab tbody tr:hover td { background: color-mix(in srgb, var(--tc) 6%, transparent); } #insTeamView .td-pane .td-tab tbody tr.sel td { background: color-mix(in srgb, var(--tc) 9%, transparent); border-bottom-color: transparent; }
  #insTeamView .td-pane .td-tab tbody .td-split td { padding: 14px 12px 6px; font-size: 12px; font-weight: 600; color: var(--muted); background: color-mix(in srgb, var(--bg2, #f6f6f6) 60%, transparent); white-space: normal; } #insTeamView .td-pane .td-tab tbody .td-none td { padding: 18px 12px; color: var(--muted); }
  #insTeamView .td-pane .td-tab tbody .td-under > td { padding: 0; background: color-mix(in srgb, var(--tc) 5%, var(--card)); white-space: normal; } #insTeamView .td-under > td > div { position: sticky; left: 0; box-sizing: border-box; width: 100cqw; padding: 4px 12px 14px; } #insTeamView .td-under .td-projpanel { border: 0; padding: 6px 4px 0; background: none; } #insTeamView .td-under .td-list { background: var(--card); }
  #insTeamView .td-find { display: grid; grid-template-columns: minmax(180px, 1fr) minmax(0, 210px) minmax(0, 210px) auto auto; gap: 8px; align-items: center; } #insTeamView .td-find input, #insTeamView .td-find select { width: 100%; margin: 0; min-width: 0; padding: 7px 10px; font-size: 13px; } #insTeamView .td-find button[disabled] { visibility: hidden; }
  #insTeamView .td-pane[data-part="tasks"] { container-type: inline-size; } @container (max-width: 720px) { #insTeamView .td-find { grid-template-columns: 1fr 1fr; } #insTeamView .td-find input { grid-column: 1 / -1; } }
  #insTeamView .td-row { grid-template-columns: 18px minmax(0, 1fr) auto auto; } #insTeamView .td-row > .tm-faces { grid-column: 3; grid-row: 1 / span 2; align-self: center; } #insTeamView .td-row > .td-tag { grid-column: 4; min-width: 90px; text-align: right; } #insTeamView .td-cl { display: inline-block; padding: 0 8px; margin-right: 8px; border-radius: 999px; background: color-mix(in srgb, var(--tc) 12%, transparent); color: var(--text); font-size: 11.5px; } #insTeamView .td-more { padding: 8px 12px; margin: 0; }
  #insTeamView .td-panes { display: flex; flex-wrap: wrap; gap: 2px 4px; border-bottom: 1px solid var(--border); }
  #insTeamView .td-panes button { width: auto; margin: 0 0 -1px; padding: 9px 14px; border: 0; border-bottom: 3px solid transparent; border-radius: 8px 8px 0 0; background: none; box-shadow: none; font: inherit; font-size: 13.5px; font-weight: 600; color: var(--muted); cursor: pointer; }
  #insTeamView .td-panes button:hover { color: var(--text); background: rgba(127,127,127,.08); } #insTeamView .td-panes button.on { color: var(--text); border-bottom-color: var(--tc); } #insTeamView .td-panes button:focus-visible { outline: 2px solid var(--tc); outline-offset: -2px; }
  #insTeamView .td-panes span { font-size: 11.5px; font-weight: 500; color: var(--muted); } #insTeamView .td-panes em { font-style: normal; font-size: 11px; color: var(--red); }
  #insTeamView .td-pane { display: flex; flex-direction: column; gap: 22px; min-width: 0; } #insTeamView .td-pane[hidden] { display: none; }
  #insTeamView .td-pane[data-part="traffic"] .td-traffic { border-top: 0; padding-top: 0; }
  #insTeamView .td-glance.td-folded .tg-in { display: none; } #insTeamView .tg-in { display: grid; gap: 10px; } #insTeamView .tg-in > p { margin: 0; }
  #insTeamView .tg-box { border: 1px solid var(--border); border-radius: 10px; padding: 10px 12px; min-width: 0; }
  #insTeamView .tg-two .tg-box { display: flex; flex-direction: column; gap: 1px; } #insTeamView .tg-h { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 10px; font-size: 13px; margin-bottom: 6px; } #insTeamView .tg-h .sp { flex: 1; }
  #insTeamView .tg-key { display: inline-flex; align-items: center; gap: 5px; font-size: 11.5px; color: var(--muted); } #insTeamView .tg-key i { width: 9px; height: 9px; border-radius: 3px; }
  #insTeamView .tg-in i.ok { background: var(--green); } #insTeamView .tg-in i.open { background: #3b82f6; } #insTeamView .tg-in i.late { background: var(--red); }
  #insTeamView .tg-in button { width: auto; margin: 0; border: 0; background: none; font: inherit; color: var(--text); cursor: pointer; box-shadow: none; }
  #insTeamView .tg-in button:hover { background: rgba(99,102,241,.08); } #insTeamView .tg-in button.on { background: rgba(99,102,241,.14); box-shadow: inset 0 0 0 1.5px var(--indigo); }
  #insTeamView .tg-days { display: flex; gap: 3px; } #insTeamView .tg-days .tg-day { flex: 1 1 0; min-width: 0; padding: 4px 2px; border-radius: 6px; display: flex; flex-direction: column; align-items: center; gap: 3px; }
  #insTeamView .tg-day b { font-size: 11.5px; height: 15px; line-height: 15px; font-variant-numeric: tabular-nums; } #insTeamView .tg-day em { font-style: normal; font-size: 11px; color: var(--muted); height: 15px; line-height: 15px; white-space: nowrap; }
  #insTeamView .tg-col { width: 100%; max-width: 120px; height: 96px; display: flex; flex-direction: column-reverse; gap: 2px; border-bottom: 1px solid var(--border); } #insTeamView .tg-col i { display: block; min-height: 3px; border-radius: 2px; } #insTeamView .tg-col i:last-child { border-radius: 4px 4px 0 0; }
  #insTeamView .tg-two { display: grid; grid-template-columns: repeat(auto-fit, minmax(250px, 1fr)); gap: 10px; }
  #insTeamView .tg-in .tg-row { display: grid; grid-template-columns: minmax(80px, 38%) minmax(0, 1fr) auto; gap: 8px; align-items: center; width: 100%; padding: 4px 6px; border-radius: 6px; text-align: left; font-size: 12.5px; }
  #insTeamView .tg-row > span:first-child { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; } #insTeamView .tg-row b { min-width: 28px; text-align: right; font-variant-numeric: tabular-nums; } #insTeamView .tg-row small { color: var(--muted); font-weight: 400; }
  #insTeamView .tg-bar { display: flex; gap: 2px; height: 10px; } #insTeamView .tg-bar i { display: block; min-width: 3px; border-radius: 2px; }
  #insTeamView .tg-in .tg-sum { padding: 3px 6px; border-radius: 6px; font-size: 12.5px; text-align: left; } #insTeamView .tg-sum b { font-size: 16px; }
  #insTeamView .td-tiles.td-t4 { grid-template-columns: repeat(4, minmax(0, 1fr)); }
  @media (max-width: 700px) { #insTeamView .td-tiles.td-t4 { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
  #insTeamView .td-tile { border: 1px solid transparent; transition: border-color .15s; } #insTeamView .td-tile:hover { border-color: color-mix(in srgb, var(--tc) 40%, transparent); }
  #insTeamView #td-ontime { --sc: #d97706; } #insTeamView #td-late { --sc: #dc2626; } #insTeamView #td-todo { --sc: #6366f1; } #insTeamView #td-done { --sc: #16a34a; }
  #insTeamView .td-sec > details > summary { padding: 9px 12px; border-radius: 10px; background: color-mix(in srgb, var(--sc, var(--tc)) 9%, transparent); border-left: 4px solid var(--sc, var(--tc)); transition: background .15s; }
  #insTeamView .td-sec > details > summary:hover { background: color-mix(in srgb, var(--sc, var(--tc)) 16%, transparent); }
  #insTeamView .td-sec > details > summary .td-n { background: var(--sc, var(--tc)); color: #fff; }
  #insTeamView .td-sec > details > .td-list { border-left: 4px solid color-mix(in srgb, var(--sc, var(--tc)) 45%, transparent); }
  #insTeamView .td-tips { background: color-mix(in srgb, var(--tc) 6%, var(--card)); }
  #insTeamView .td-tips ul { list-style: none; padding-left: 0; }
  #insTeamView .td-tips li { position: relative; padding: 6px 10px 6px 30px; border-radius: 8px; background: var(--card); border: 1px solid var(--border); }
  #insTeamView .td-tips li::before { position: absolute; left: 9px; top: 6px; font-weight: 800; }
  #insTeamView .td-tips li.k-dl::before { content: "⏱"; color: #d97706; } #insTeamView .td-tips li.k-late::before { content: "!"; color: #dc2626; left: 13px; }
  #insTeamView .td-tips li.k-todo::before { content: "→"; color: #6366f1; } #insTeamView .td-tips li.k-tr::before { content: "◔"; color: #8b5cf6; } #insTeamView .td-tips li.k-ok::before { content: "✓"; color: #16a34a; }
  #insTeamView .td-tiles .td-tile { border-top: 3px solid color-mix(in srgb, var(--tc) 55%, transparent); }
  #insTeamView .td-clientsel { margin-left: auto; display: inline-flex; align-items: center; gap: 6px; }
  #insTeamView .td-clientsel select { font: inherit; font-size: 12.5px; padding: 4px 8px; border-radius: 8px; border: 1px solid var(--border); background: var(--card); color: var(--text); max-width: 240px; }
  #insTeamView button.td-tile { all: unset; box-sizing: border-box; cursor: pointer; background: var(--bg2, rgba(0,0,0,.035)); border-radius: 10px; padding: 10px 14px; display: flex; flex-direction: column; gap: 2px; border: 1px solid transparent; border-top: 3px solid color-mix(in srgb, var(--tc) 55%, transparent); transition: transform .12s, box-shadow .12s, border-color .12s; }
  #insTeamView button.td-tile:hover { transform: translateY(-1px); box-shadow: 0 4px 14px rgba(0,0,0,.08); border-color: color-mix(in srgb, var(--tc) 45%, transparent); }
  #insTeamView button.td-tile:focus-visible { outline: 2px solid var(--tc); outline-offset: 2px; }
  #insTeamView button.td-tile[disabled] { cursor: default; opacity: .6; transform: none; box-shadow: none; }
  #insTeamView button.td-tile.on { background: color-mix(in srgb, var(--tc) 14%, var(--card)); border-color: var(--tc); }
  #insTeamView .td-flash { animation: tdFlash 1.2s ease; border-radius: 10px; }
  @keyframes tdFlash { 0%, 40% { box-shadow: 0 0 0 3px color-mix(in srgb, var(--tc) 45%, transparent); } 100% { box-shadow: 0 0 0 0 transparent; } }
  #insTeamView .td-note { position: absolute; top: calc(100% + 8px); left: 22px; right: 22px; margin: 0 auto; width: fit-content; max-width: 720px; box-sizing: border-box; display: flex; align-items: center; gap: 10px; padding: 10px 14px; border-radius: 10px; background: var(--card); border: 1px solid var(--border); color: var(--text); font-size: 13px; line-height: 1.45; box-shadow: 0 8px 24px rgba(0,0,0,.22); }
  @media (max-width: 760px) { /* no room for two bars: this one scrolls away, its messages stay */
    #insTeamView .td-bar { position: relative; top: 0; backdrop-filter: none; }
    #insTeamView .td-note { position: fixed; top: calc(var(--st-toph, 0px) + 8px); left: 12px; right: 12px; z-index: 30; }
  }
  #insTeamView .td-note.warn { background: linear-gradient(rgba(217,119,6,.14), rgba(217,119,6,.14)), var(--card); border-color: rgba(217,119,6,.5); }
  #insTeamView .td-note.ok { border-color: color-mix(in srgb, var(--green) 55%, transparent); }
  #insTeamView .td-note span { flex: 1; min-width: 0; overflow-wrap: anywhere; } #insTeamView .td-note button { all: unset; cursor: pointer; color: var(--muted); padding: 0 4px; } #insTeamView .td-note button:focus-visible { outline: 2px solid var(--text); }
  #insTeamView .td-rep:disabled { opacity: .5; cursor: default; }
  #insTeamView .td-filters { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
  #insTeamView .td-seg { display: inline-flex; flex-wrap: wrap; border: 1px solid var(--border); border-radius: 10px; overflow: hidden; background: var(--card); }
  #insTeamView .td-seg button { all: unset; cursor: pointer; font-size: 12.5px; font-weight: 600; padding: 6px 12px; color: var(--muted); border-left: 1px solid var(--border); }
  #insTeamView .td-seg button:first-child { border-left: 0; }
  #insTeamView .td-seg button:hover:not([disabled]) { color: var(--text); background: var(--bg2, rgba(0,0,0,.04)); }
  #insTeamView .td-seg button.on { background: var(--tc); color: #fff; }
  #insTeamView .td-seg button[disabled] { opacity: .45; cursor: default; }
  #insTeamView .td-chartbox { border: 1px solid var(--border); border-radius: 12px; padding: 12px 14px 6px; background: var(--card); }
  #insTeamView .td-chartbox .td-sh b { font-size: 13px; }
  #insTeamView .td-key { font-size: 11.5px; color: var(--muted); display: inline-flex; align-items: center; gap: 6px; }
  #insTeamView .td-key i { display: inline-block; width: 16px; height: 3px; border-radius: 2px; margin-left: 6px; }
  #insTeamView .td-key .k-cur { background: var(--tc); } #insTeamView .td-key .k-prev { background: repeating-linear-gradient(90deg, var(--muted) 0 4px, transparent 4px 7px); }
  #insTeamView .td-chart { width: 100%; height: auto; display: block; }
  #insTeamView .td-chart .gl { stroke: var(--border); stroke-width: 1; }
  #insTeamView .td-chart .ax { fill: var(--muted); font-size: 11px; }
  #insTeamView .td-chart .ln { fill: none; stroke: var(--tc); stroke-width: 2.5; stroke-linejoin: round; }
  #insTeamView .td-chart .ar { fill: color-mix(in srgb, var(--tc) 14%, transparent); stroke: none; }
  #insTeamView .td-chart .pv { fill: none; stroke: var(--muted); stroke-width: 1.6; stroke-dasharray: 5 4; opacity: .8; }
  #insTeamView .td-chart .hit { fill: transparent; cursor: crosshair; } #insTeamView .td-chart .hit:hover { fill: var(--tc); fill-opacity: .9; r: 4; }
  #insTeamView .td-spark { width: 96px; height: 26px; display: block; }
  #insTeamView .td-spark path { fill: none; stroke-width: 1.8; } #insTeamView .td-spark .up { stroke: #16a34a; } #insTeamView .td-spark .dn { stroke: #dc2626; } #insTeamView .td-spark .pv { stroke: var(--muted); stroke-dasharray: 3 3; stroke-width: 1.2; opacity: .6; }
  #insTeamView .td-num { font-weight: 600; }
  #insTeamView .td-d { display: inline-block; font-style: normal; font-size: 11px; font-weight: 700; margin-left: 6px; padding: 1px 7px; border-radius: 999px; background: var(--bg2, rgba(0,0,0,.05)); color: var(--muted); }
  #insTeamView .td-d.up { color: #15803d; background: rgba(22,163,74,.14); } #insTeamView .td-d.dn { color: #b91c1c; background: rgba(220,38,38,.12); }
  #insTeamView .td-via { display: inline-block; margin-left: 8px; font-size: 11px; color: var(--muted); background: var(--bg2, rgba(0,0,0,.05)); padding: 1px 7px; border-radius: 999px; }
  #insTeamView .td-why { font-size: 12px; color: var(--amber); }
  #insTeamView .td-numbtn { all: unset; cursor: pointer; display: inline-flex; align-items: center; gap: 4px; padding: 2px 6px; margin: -2px -6px; border-radius: 6px; }
  #insTeamView .td-numbtn:hover, #insTeamView .td-numbtn:focus-visible { background: color-mix(in srgb, var(--tc) 12%, transparent); outline: none; }
  #insTeamView .td-tab tr.sel td { background: color-mix(in srgb, var(--tc) 9%, transparent); }
  #insTeamView .td-projpanel { border: 1px solid color-mix(in srgb, var(--tc) 40%, var(--border)); border-radius: 12px; padding: 12px 14px; background: var(--card); }
  #insTeamView .td-pg { margin-top: 8px; } #insTeamView .td-pg summary { cursor: pointer; font-size: 13px; padding: 4px 0; }
  #insTeamView .td-charts2 { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
  @media (max-width: 900px) { #insTeamView .td-charts2 { grid-template-columns: 1fr; } }
  #insTeamView .td-chartbox + .td-chartbox, #insTeamView .td-charts2 + .td-chartbox { margin-top: 12px; }
  #insTeamView .td-charts2 .td-chartbox { margin-top: 0; }
  #insTeamView .td-wins.got { border-color: color-mix(in srgb, var(--tc) 55%, var(--border)); }
  #insTeamView .td-winhead { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; font-size: 13px; }
  #insTeamView .td-winhead > [role=status] { flex: 1 1 200px; min-width: 0; }
  #insTeamView .td-spin { flex: none; width: 13px; height: 13px; box-sizing: border-box; border: 2px solid var(--border); border-top-color: var(--tc); border-radius: 50%; animation: tdspin .9s linear infinite; }
  @keyframes tdspin { to { transform: rotate(360deg); } }
  @media (prefers-reduced-motion: reduce) { #insTeamView .td-spin { animation: none; } }
  #insTeamView .td-wins { padding-bottom: 12px; margin: 0 0 12px; }
  #insTeamView .td-wins p { margin: 8px 0 0; }
  #insTeamView .td-winrow { display: grid; grid-template-columns: 150px minmax(0, 1fr); gap: 6px 12px; align-items: baseline; padding: 7px 0; border-top: 1px solid var(--border); font-size: 12.5px; }
  #insTeamView .td-winrow > b { overflow-wrap: anywhere; }
  #insTeamView .td-winrow > div { display: flex; flex-wrap: wrap; gap: 6px; }
  @media (max-width: 800px) { #insTeamView .td-winrow { grid-template-columns: minmax(0, 1fr); } }
  #insTeamView .td-win { all: unset; cursor: pointer; display: inline-flex; flex-wrap: wrap; align-items: center; gap: 2px 7px; padding: 4px 10px; border: 1px solid var(--border); border-radius: 9px; }
  #insTeamView .td-win.on { border-color: var(--tc); box-shadow: inset 0 0 0 1px var(--tc); }
  #insTeamView .td-winper { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; margin-top: 8px; }
  #insTeamView .td-winrow b small { display: block; font-weight: 400; font-size: 11.5px; color: var(--muted); }
  #insTeamView .td-win:hover, #insTeamView .td-win:focus-visible { border-color: var(--tc); background: color-mix(in srgb, var(--tc) 10%, transparent); }
  #insTeamView .td-ki { padding-bottom: 12px; margin-bottom: 12px; container: tdki / inline-size; }
  #insTeamView .td-ki2 { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px 28px; }
  @container tdki (max-width: 720px) { #insTeamView .td-ki2 { grid-template-columns: minmax(0, 1fr); } }
  #insTeamView .td-ahead { display: flex; align-items: center; gap: 8px; }
  #insTeamView .td-traffic { scroll-margin-top: calc(var(--st-toph, 0px) + 64px); }
  #insTeamView .td-ki h5 { margin: 6px 0 4px; font-size: 12.5px; }
  #insTeamView .td-ki p { margin: 6px 0 0; }
  #insTeamView .td-kt { width: 100%; border-collapse: collapse; table-layout: fixed; font-size: 12.5px; }
  #insTeamView .td-kt th { text-align: right; font-size: 11px; font-weight: 600; color: var(--muted); padding: 2px 0 4px; }
  #insTeamView .td-kt th:first-child { text-align: left; }
  #insTeamView .td-kt th:nth-child(2) { width: 72px; }
  #insTeamView .td-kt th:nth-child(3) { width: 144px; }
  #insTeamView .td-kt td { padding: 6px 0; border-top: 1px solid var(--border); text-align: right; vertical-align: top; white-space: nowrap; font-variant-numeric: tabular-nums; }
  #insTeamView .td-kt td.td-kn { text-align: left; padding-right: 10px; }
  #insTeamView .td-kn a, #insTeamView .td-kn span { display: block; overflow: hidden; text-overflow: ellipsis; font-weight: 600; color: var(--text); }
  #insTeamView .td-kn small { display: block; color: var(--muted); white-space: normal; }
  #insTeamView .td-kc { all: unset; box-sizing: border-box; cursor: pointer; display: grid; grid-template-columns: minmax(0, 1fr) auto 144px; gap: 10px; align-items: center; width: 100%; padding: 6px 0; border-top: 1px solid var(--border); font-size: 12.5px; }
  #insTeamView .td-kch { cursor: default; border-top: 0; padding: 0 0 4px; font-size: 11px; color: var(--muted); }
  #insTeamView .td-best { font-size: 11px; font-weight: 700; padding: 1px 7px; border-radius: 999px; background: var(--indigo); color: #fff; white-space: nowrap; } #insTeamView .td-win.best { border-color: var(--indigo); }
  #insTeamView .td-winkey { margin: 10px 0 8px; }
  #insTeamView .td-kc > span:first-child { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; }
  #insTeamView .td-kc > span:last-child { text-align: right; }
  #insTeamView .td-kc:not(.td-kch):hover > span:first-child, #insTeamView .td-kc:focus-visible > span:first-child { text-decoration: underline; }
  #insTeamView .td-chart.cmp .ln { stroke: var(--muted); } #insTeamView .td-chart.cmp .ar { fill: color-mix(in srgb, var(--muted) 12%, transparent); }
  #insTeamView .td-chart.dn .ln { stroke: #dc2626; } #insTeamView .td-chart.dn .ar { fill: rgba(220,38,38,.10); }
  #insTeamView .td-chart .hit.pt { fill: var(--tc); } #insTeamView .td-chart.cmp .hit.pt { fill: var(--muted); }
  #insTeamView .td-rep { all: unset; cursor: pointer; margin-left: 8px; font-size: 11px; font-weight: 600; color: var(--tc); padding: 1px 7px; border-radius: 999px; border: 1px solid color-mix(in srgb, var(--tc) 40%, transparent); }
  #insTeamView .tm-exth { display: block; width: 100%; text-align: left; margin-top: 6px; padding: 6px 0 0; border: 0; border-top: 1px dashed var(--border); background: transparent; font: inherit; font-size: 11.5px; font-weight: 700; text-transform: uppercase; letter-spacing: .03em; color: var(--muted); cursor: pointer; }
  #insTeamView .tm-exth:hover { color: var(--text); }
  #insTeamView .tm-p[draggable="true"] { cursor: grab; }
  #insTeamView .tm-dz { display: flex; flex-direction: column; gap: 6px; border-radius: 8px; transition: background .12s, outline-color .12s; outline: 2px dashed transparent; outline-offset: 2px; }
  #insTeamView.tm-drag .tm-dz { outline-color: var(--border); }
  #insTeamView.tm-drag .tm-dz.over { outline-color: var(--accent, #f6c21c); background: color-mix(in srgb, var(--accent, #f6c21c) 10%, transparent); }
  #insTeamView .tm-dz.empty { display: none; }
  #insTeamView.tm-drag .tm-dz.empty { display: flex; }
  #insTeamView .tm-dzh { padding: 8px 6px; font-size: 12px; color: var(--muted); text-align: center; }
  #insTeamView .tm-p.ext { opacity: .85; } #insTeamView .tm-p.ext .tm-av { background: transparent; border: 1px dashed var(--muted); color: var(--muted); }
  #insTeamView .tm-p.ext small { font-weight: 500; color: var(--muted); margin-left: 4px; }
  #insTeamView .td-tab tr.ext td { background: color-mix(in srgb, var(--muted) 8%, transparent); } #insTeamView .td-ext { font-size: 11px; color: var(--muted); border: 1px dashed var(--border); border-radius: 999px; padding: 0 7px; margin-left: 4px; }
  #insTeamView .td-prow { display: flex; flex-direction: column; gap: 2px; padding: 4px 0; border-bottom: 1px solid color-mix(in srgb, var(--border) 60%, transparent); }
  #insTeamView .td-prow:last-child { border-bottom: 0; }
  #insTeamView .td-pmeta { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; padding-left: 26px; font-size: 12px; }
  #insTeamView .td-st { font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: .02em; padding: 1px 7px; border-radius: 999px; background: color-mix(in srgb, var(--tc) 14%, transparent); color: var(--text); }
  #insTeamView .td-desc { padding-left: 26px; font-size: 12.5px; color: var(--muted); white-space: pre-line; display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
  #insTeamView button.tm-pn { all: unset; cursor: pointer; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; } #insTeamView button.tm-pn:hover { color: var(--tc); text-decoration: underline; }
  /* Team cards: room to read. Wide card = the four numbers in one row and one line per person; narrow = stacked. */
  #insTeamView .tm-grid:not(.side) .tm-card .tm-head h3 { font-size: 16px; }
  #insTeamView .tm-grid:not(.side) .tm-card .tm-stats { gap: 14px 0; border-block: 1px solid var(--border); padding: 12px 0; }
  #insTeamView .tm-grid:not(.side) .tm-card .tm-stats > * { background: none; border-radius: 6px; padding: 2px 14px; gap: 3px; min-width: 0; }
  #insTeamView .tm-grid:not(.side) .tm-card .tm-stats > :nth-child(odd) { padding-left: 4px; }
  #insTeamView .tm-grid:not(.side) .tm-card .tm-stats > :nth-child(even) { border-left: 1px solid var(--border); border-radius: 0 6px 6px 0; }
  #insTeamView .tm-grid:not(.side) .tm-card .tm-stats span, #insTeamView .tm-grid:not(.side) .tm-card .tm-stats em { font-size: 12px; white-space: normal; } #insTeamView .tm-grid:not(.side) .tm-card .tm-stats b { font-size: 18px; }
  #insTeamView .tm-grid:not(.side) .tm-card .tm-prj { gap: 7px; }
  #insTeamView .tm-grid:not(.side) .tm-card .tm-prj .tm-pl { flex-basis: 100%; font-weight: 600; }
  #insTeamView .tm-grid:not(.side) .tm-card .tm-pj { font-size: 12px; padding: 4px 10px; border-radius: 8px; max-width: 100%; background: none; box-shadow: inset 0 0 0 1px var(--border); }
  #insTeamView .tm-grid:not(.side) .tm-card .tm-pj.late { box-shadow: inset 0 0 0 1px rgba(220,38,38,.45); }
  #insTeamView .tm-grid:not(.side) .tm-card button.tm-pj:hover, #insTeamView .tm-grid:not(.side) .tm-card button.tm-pj.on { box-shadow: inset 0 0 0 1px var(--indigo); }
  #insTeamView .tm-grid:not(.side) .tm-card .tm-people { border-top: 0; padding-top: 0; gap: 12px; margin-top: -6px; }
  #insTeamView .tm-grid:not(.side) .tm-card .tm-dz { gap: 2px; }
  #insTeamView .tm-grid:not(.side) .tm-card .tm-p { font-size: 13px; grid-template-columns: 28px minmax(0, 1fr) 46px 42px 50px; gap: 5px 10px; padding: 3px 4px; border-radius: 8px; }
  #insTeamView .tm-grid:not(.side) .tm-card .tm-p:not(.tm-ph):hover { background: color-mix(in srgb, var(--tc) 7%, transparent); }
  #insTeamView .tm-grid:not(.side) .tm-card .tm-ph { font-size: 11.5px; padding-block: 2px; }
  #insTeamView .tm-grid:not(.side) .tm-card .tm-p .tm-av { width: 28px; height: 28px; font-size: 10.5px; }
  #insTeamView .tm-grid:not(.side) .tm-card .tm-exth { margin: 0 0 4px; padding-top: 10px; font-size: 12px; text-transform: none; letter-spacing: 0; }
  #insTeamView .tm-grid:not(.side) .tm-card .tm-dz .tm-prj { margin-bottom: 8px; }
  @container tmcard (max-width: 439.9px) { #insTeamView .tm-grid:not(.side) .tm-card .tm-p.ext .tm-pw { flex-wrap: wrap; gap: 0 6px; } #insTeamView .tm-grid:not(.side) .tm-card .tm-p.ext small { margin-left: 0; } }
  #insTeamView .tm-cards { flex-wrap: wrap; }
  #insTeamView .tm-tn { display: inline-flex; align-items: center; gap: 8px; } #insTeamView .tm-tn i { width: 10px; height: 10px; border-radius: 3px; background: var(--tc); flex: none; }
  #insTeamView .tm-all .tm-av { background: var(--tc); color: #fff; } #insTeamView .tm-all .td-tab b { font-weight: 700; }
  #insTeamView .tm-all .td-tab .k-no, #insTeamView .tm-all .td-tab .k-name { position: sticky; left: 0; z-index: 1; } #insTeamView .tm-all .rank .k-name { left: 52px; }
  #insTeamView .td-tab .k-no { box-sizing: border-box; width: 52px; min-width: 52px; text-align: center; } #insTeamView .td-tab th.k-no { padding: 9px 0; text-align: center; font-size: 11.5px; font-weight: 700; color: var(--muted); } #insTeamView .td-tab td.k-no { padding-inline: 0; }
  #insTeamView .td-no { display: inline-grid; place-items: center; min-width: 26px; height: 26px; border-radius: 50%; font-size: 12.5px; font-weight: 600; color: var(--muted); }
  #insTeamView .td-no.top { background: color-mix(in srgb, var(--tc) 18%, var(--card)); color: var(--text); font-weight: 800; }
  #insTeamView .td-score { font-size: 14px; } #insTeamView .td-tab th.by button { color: var(--text); }
  #insTeamView .td-rank { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 10px; margin: 2px 0 10px; } #insTeamView .td-rank p { flex-basis: 100%; margin: 0; }
  #insTeamView .td-rk { display: inline-flex; flex-wrap: wrap; gap: 6px; }
  #insTeamView .td-rk button, #insTeamView .td-byteam { font: inherit; font-size: 12px; margin: 0; padding: 5px 12px; border-radius: 999px; border: 1px solid var(--border); background: var(--card); color: var(--text); box-shadow: none; cursor: pointer; }
  #insTeamView .td-rk button:hover, #insTeamView .td-byteam:hover { border-color: var(--indigo); } #insTeamView .td-rk button.on, #insTeamView .td-byteam.on { background: var(--indigo); border-color: var(--indigo); color: #fff; }
  #insTeamView .td-byteam { border-radius: 8px; margin-left: auto; } #insTeamView .td-folded > .td-rank { display: none; }
  #insTeamView .rank td.k-name .td-link { display: inline-flex; align-items: center; vertical-align: middle; } #insTeamView .rank td { vertical-align: middle; }
  #insTeamView .grp .td-no, #insTeamView .grp .td-no.top { background: var(--tc); color: #fff; border-radius: 7px; font-weight: 800; }
  @media (max-width: 700px) { #insTeamView .td-byteam { margin-left: 0; } }
  #insTeamView .tm-all .td-tab tbody tr.grp.grp td { background: color-mix(in srgb, var(--tc) 13%, var(--card)); font-weight: 700; border-top: 2px solid color-mix(in srgb, var(--tc) 45%, var(--card)); }
  #insTeamView .tm-all .td-tab tbody td { background: var(--card); } #insTeamView .tm-all .td-tab tbody tr:nth-child(even) td { background: color-mix(in srgb, var(--bg2, #f6f6f6) 35%, var(--card)); }
  #insTeamView .tm-all .td-tab tbody tr:hover td { background: color-mix(in srgb, var(--tc) 9%, var(--card)); }
  #insTeamView .tm-all .td-link:not(:hover) { border-bottom-color: transparent; }
  #insTeamView .tm-all .td-tab tr.nf td:not(.k-name) { text-decoration: none; }
  #insTeamView .tm-all.tm-wait .td-tab td:not(.k-name) > * { opacity: .25; } #insTeamView .tm-all.tm-wait .td-tab td:not(.k-name) { color: var(--muted); }
  #insTeamView .tm-grid.side { grid-template-columns: repeat(auto-fit, minmax(min(100%, 290px), 1fr)); gap: 14px; }
  #insTeamView .side .tm-card { border-radius: 12px; padding: 14px 16px 12px; gap: 10px; }
  /* One set of columns per card, as wide as its longest number, so the time can't leave the card and only the name gives way. */
  #insTeamView .side .tm-dz { display: grid; grid-template-columns: 24px minmax(0, 1fr) 32px repeat(4, auto); gap: 6px; }
  #insTeamView .side .tm-dz.empty { display: none; } #insTeamView.tm-drag .side .tm-dz.empty { display: grid; }
  #insTeamView .side .tm-dz > * { grid-column: 1 / -1; }
  #insTeamView .side .tm-p { display: grid; grid-template-columns: subgrid; gap: 0 6px; } #insTeamView .side .tm-p > :last-child { grid-column: -2 / -1; }
  #insTeamView .side .tm-p > .tm-av, #insTeamView .side .tm-p > .tm-bar { grid-area: auto; } #insTeamView .side .tm-p > .tm-bar { min-width: 0; height: 8px; }
  #insTeamView .side .tm-pv { min-width: 0; white-space: nowrap; } #insTeamView .side .tm-p .chip { justify-self: start; height: 19px; padding: 0 7px; font-size: 10px; }
  @container tmcard (max-width: 300px) { #insTeamView .side .tm-dz { grid-template-columns: 24px minmax(0, 1fr) repeat(4, auto); } #insTeamView .side .tm-p > .tm-bar { display: none; } }
  @container tmcard (max-width: 235px) { #insTeamView .side .tm-dz { grid-template-columns: 24px minmax(0, 1fr) repeat(4, auto); gap: 6px 4px; } #insTeamView .side .tm-p > .chip.c-good { display: none; } }
  @container tmcard (max-width: 330px) { /* four across on a laptop: the columns take less, the name keeps its room */
    #insTeamView .tm-grid:not(.side) .tm-card .tm-p { grid-template-columns: 26px minmax(0, 1fr) 40px 38px 42px; gap: 5px 7px; padding-inline: 2px; }
    #insTeamView .tm-grid:not(.side) .tm-card .tm-p .tm-av { width: 26px; height: 26px; font-size: 10px; }
    #insTeamView .tm-grid:not(.side) .tm-card .tm-stats > * { padding-inline: 10px 4px; }
  }
  @container tmcard (min-width: 440px) {
    #insTeamView .tm-grid:not(.side) .tm-card .tm-stats { grid-template-columns: repeat(4, minmax(0, 1fr)); }
    #insTeamView .tm-grid:not(.side) .tm-card .tm-stats > :nth-child(3) { padding-left: 14px; border-left: 1px solid var(--border); border-radius: 0 6px 6px 0; }
    #insTeamView .tm-grid:not(.side) .tm-card .tm-p { grid-template-columns: 28px minmax(0, 2fr) minmax(50px, 1fr) 46px 44px 50px; }
    #insTeamView .tm-grid:not(.side) .tm-card .tm-p > .tm-av { grid-row: auto; }
    #insTeamView .tm-grid:not(.side) .tm-card .tm-p > .tm-bar { grid-area: 1 / 3 / 2 / 4; height: 6px; min-width: 0; }
    #insTeamView .tm-grid:not(.side) .tm-card .tm-ph > :nth-child(3) { grid-column: 4; }
  }
  #insTeamView .td-link .tm-av { margin-right: 6px; }
  #insTeamView .td-rep:hover { background: color-mix(in srgb, var(--tc) 12%, transparent); }
  #insTeamView .td-tab tr.dup td .td-num { opacity: .7; }
  #insTeamView .td-tab tr.nf td { color: var(--muted); text-decoration: line-through dotted; }
  #insTeamView .tm-pend { font-size: 11.5px; color: var(--amber); }
  #insTeamView .tm-eb { display: flex; align-items: center; gap: 8px; margin-top: 4px; }
  `;
  document.head.appendChild(css);

  // The saved team list (the hub's last copy, else this browser's), so the tab draws at once instead of
  // waiting up to 30 s for the hub; the hub is asked behind (listBehind) and a change is redrawn.
  async function quickTeams() {
    const g = await chrome.storage.local.get(["teamsShared", "pcmTeams"]).catch(() => ({}));
    const h = g.teamsShared && Array.isArray(g.teamsShared.teams) && g.teamsShared.teams.length ? g.teamsShared : null;
    if (h) { teams = JSON.parse(JSON.stringify(h.teams)); shared = { source: "hub", by: h.by || "", at: h.setAt || 0 }; }
    else if (g.pcmTeams && Array.isArray(g.pcmTeams.teams) && g.pcmTeams.teams.length) { teams = g.pcmTeams.teams; shared = { source: "local", by: "", at: 0 }; }
    else return false;
    try { hubAdmin = localStorage.getItem("teamsHubAdmin") === "1"; } catch (e) {}
    teams.forEach(norm);
    return true;
  }
  let listChecked = false;
  async function listBehind() {
    if (listChecked) return; listChecked = true;
    const before = JSON.stringify(teams), keep = teams;
    await loadTeams().catch(() => {});
    if (edit) { teams = keep; return; } // never swap the list under an open editor
    if (JSON.stringify(teams) !== before && teams.length) again(); else paint();
  }
  async function render(el) {
    if (host !== el) { host = el; wire(); wireKeys(); }
    if (teams === null && !(await quickTeams())) { host.innerHTML = '<div class="ip-meta">Loading…</div>'; painted = ""; await loadTeams(); listChecked = true; }
    else listBehind();
    if (settle(teams)) chrome.storage.local.set({ pcmTeams: { teams, at: Date.now() } });
    paint();
    if (teams.length && !data && !busy) fetchData(false);
  }
  // Which team owns a client (site or list name), for Site monitor and Clients. Uses the
  // saved teams (team hub copy first), so it works before Insights › Teams is opened.
  let ownTeams = [];
  const loadOwn = () => chrome.storage.local.get(["teamsShared", "pcmTeams"]).then((g) => { const h = g.teamsShared && g.teamsShared.teams; ownTeams = h && h.length ? h : (g.pcmTeams && g.pcmTeams.teams) || []; }).catch(() => {});
  let myTeamIds = new Set(); // the teams I'm on (with projects), for green/orange in Site monitor
  const loadMine = () => ask({ type: "MY_TEAM_CLIENTS" }, 15000).then((r) => { myTeamIds = new Set((r && r.teamIds) || []); }).catch(() => {});
  loadOwn(); loadMine();
  try { chrome.storage.onChanged.addListener((c, area) => { if (area === "local" && (c.teamsShared || c.pcmTeams)) { loadOwn(); loadMine(); } }); } catch (e) {}
  function teamOfName(...names) {
    const ns = names.map((n) => String(n || "").replace(/^https?:\/\/(www\.)?/i, "").replace(/\/.*$/, "")).filter(Boolean);
    const t = ownTeams.find((tm) => (tm.projects || []).some((p) => { const tg = String(p).includes("=") ? String(p).slice(String(p).indexOf("=") + 1).trim() : String(p); return ns.some((n) => nameMatch(tg, n) || nameMatch(tg, n.replace(/\.[a-z.]+$/i, ""))); }));
    return t ? { id: t.id, name: t.name, color: t.color } : null;
  }
  const teamList = () => ownTeams.filter((t) => (t.projects || []).length).map((t) => ({ id: t.id, name: t.name, color: t.color }));
  // "own" = a client of a team I'm on, "prev" = another team's (a previous client), "" = I'm on no team with projects.
  const clientKind = (tm) => (!tm || !myTeamIds.size ? "" : myTeamIds.has(String(tm.id)) ? "own" : "prev");
  window.PcmTeams = { teamOfName, teamList, clientKind, loadMine, spark, chg, fmtN, render, refresh: async () => { await loadTeams(true); prevData = null; if (teams.length) await fetchData(true); else paint(); } };
})();
