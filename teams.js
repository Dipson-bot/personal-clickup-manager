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
  const periodRange = (kind, now) => PcmFair.periodRange(kind, now), prevRange = (kind, now) => PcmFair.prevRange(kind, now);
  const ymd = (ts) => { const d = new Date(ts); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); };
  // Working days from `from` up to today (or the period's end, if that's earlier).
  function workdaysSoFar(from, to, now, isOff, isHalf) { // a half day for the office counts 0.5
    let n = 0;
    const end = Math.min(to, now);
    for (let d = new Date(from); d.getTime() <= end; d.setDate(d.getDate() + 1)) {
      const g = d.getDay();
      if (g !== 0 && g !== 6 && !(isOff && isOff(d.getTime()))) n += isHalf && isHalf(d.getTime()) ? 0.5 : 1;
    }
    return n;
  }
  const isLate = (t, now) => !t.done && !!t.due && weekEnd(t.due) <= now;
  // 3. A parent and its subtasks both in the list: the subtasks are the work, so the parent is left out.
  // "This week" can't have a late task before its Friday is over: last week's tasks still open are its late ones.
  const lateBefore = (period, t, pt, now) => (period === "week" && pt ? pt.tasks.filter((x) => isLate(x, now) && !t.tasks.some((y) => y.id === x.id)) : []);
  const noFileOf = (list) => list.filter((x) => x.done && x.file === 2); // finished with a File: line that has no link in it
  // Per person (a shared task is under each of them), most missing first; people: [[uid, name]] of a task.
  function missByPerson(list, people) {
    const m = new Map();
    for (const x of list) for (const [u, n] of (people(x).length ? people(x) : [[NONE, "Unassigned"]])) { if (!m.has(u)) m.set(u, { uid: u, name: n, tasks: [] }); m.get(u).tasks.push(x); }
    return [...m.values()].sort((a, b) => (a.uid === NONE) - (b.uid === NONE) || b.tasks.length - a.tasks.length || a.name.localeCompare(b.name));
  }
  function cleanTasks(list) {
    const parents = new Set((list || []).map((t) => t.parent).filter(Boolean));
    return (list || []).filter((t) => !parents.has(t.id));
  }
  const NONE = "_none"; // the "Unassigned" row
  const ofPerson = (t, uid) => (uid === NONE ? !t.who.length : t.who.includes(String(uid)));
  function blank() { return { due: 0, done: 0, onTime: 0, late: 0, est: 0, estDone: 0, files: 0, fileOk: 0, tracked: 0, trackedKnown: true, target: 0, plan: 0, extra: 0 }; }
  // Finished after its due week. For one person on a shared task: by their own last day on it, so a teammate closing it late isn't theirs.
  // 0 = others tracked it and this person never did: not theirs either. Nobody's time known: the closing day counts.
  const doneLateBy = (t, uid) => !!(t.done && t.due && t.closed && t.closed >= weekEnd(t.due)) && !(uid && t.last && t.last[uid] != null && t.last[uid] < weekEnd(t.due));
  function addTask(s, t, now, uid) {
    s.due++; s.est += t.est;
    if (t.file) { s.files++; if (t.file === 1) s.fileOk++; } // finished tasks that have a File line, and those with a link in it
    if (t.done) { s.done++; s.estDone += t.est; if (!doneLateBy(t, uid)) s.onTime++; }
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
  // the team named X or ending in X. "Roles A: On-Page = Ann, Content = Bo" says who does which work there; with only
  // Roles lines (a role named twice: the first person gets its tasks, the next ones only show it) each entry is { name, roles, only: true }, for the teams already in the list.
  const roleName = (s) => { const k = key(s); return /^dev/.test(k) ? "Developer" : /^tech/.test(k) ? "Technical" : /^on/.test(k) ? "On-Page" : /^(off|local)/.test(k) ? "Off-Page" : /^content/.test(k) ? "Content" : /^design/.test(k) ? "Design" : /^strateg/.test(k) ? "Strategist" : ""; };
  function parseTeamList(text) {
    let lines = String(text || "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (lines.length > 1 && lines[0].includes("\t")) { // a table copied from a sheet: one column each
      const head = lines[0].split("\t").map((x) => x.trim()), rows = lines.slice(1).map((l) => l.split("\t"));
      lines = head.map((hd, c) => hd + ": " + rows.map((r) => (r[c] || "").trim()).filter(Boolean).join(", ")).filter((l) => !/^:/.test(l));
    }
    const teams = [], projs = [], roles = [];
    for (const l of lines) {
      const m = l.match(/^([^:]{1,40}):\s*(.*)$/);
      if (!m) continue;
      const list = m[2].split(/[,;]/).map((x) => x.trim()).filter(Boolean);
      const pm = m[1].trim().match(/^projects?\s+(.+)$/i);
      const rm = m[1].trim().match(/^roles?\s+(.+)$/i);
      if (rm) roles.push([rm[1].trim(), list.map((x) => x.split("=").map((y) => y.trim())).map(([r, who]) => [roleName(r), who]).filter((x) => x[0] && x[1]).reduce((o, [r, who]) => { o[r === "Strategist" || o[r] ? "@" + who : r] = r === "Strategist" || o[r] ? r : who; return o; }, {})]);
      else if (pm) projs.push([pm[1].trim(), list]); else teams.push({ name: m[1].trim(), names: list, projects: [] });
    }
    const teamOf = (tag) => teams.find((x) => key(x.name) === key(tag)) || teams.find((x) => key(x.name).endsWith(key(tag)) && !/^in[\s-]?house/i.test(x.name));
    for (const [tag, list] of projs) {
      const t = teamOf(tag);
      if (t) t.projects.push(...list); else teams.push({ name: "Projects " + tag, names: [], projects: list });
    }
    const only = !teams.length;
    for (const [tag, r] of roles) { const t = only ? null : teamOf(tag); if (t) t.roles = { ...t.roles, ...r }; else if (only) teams.push({ name: tag, names: [], projects: [], roles: r, only: true }); }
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
    const now = opt.now, tasks = cleanTasks([...merged.values()]), tracked = data && data.tracked, cover = data && data.trackedFor;
    // Hours shared by an admin's copy a while ago: the target counts the days up to then, not the ones since.
    const seenTo = data && data.trackedAt ? Math.min(now, data.trackedAt) : now;
    const projTasks = cleanTasks(data && data.projTasks), projLists = data && data.projLists;
    const perDay = opt.targetMs || 7 * H;
    // someone's own leave: a day off for them alone, half a day for a half-day leave
    const lvOn = (uid, d) => { const l = opt.leave && opt.leave[uid]; if (!l || !l.length) return null; const k = ymd(d); return l.find((e) => k >= e.f && k <= e.t) || null; };
    const person = (uid) => {
      const off = (d) => { const lv = lvOn(uid, d); return !!(opt.isOff && opt.isOff(d)) || !!(lv && !lv.h); }, half = (d) => !!(opt.isHalf && opt.isHalf(d)) || !!lvOn(uid, d);
      const days = workdaysSoFar(opt.from, opt.to, seenTo, off, half);
      const s = blank(), own = tasks.filter((t) => t.who.includes(uid));
      for (const t of own) addTask(s, t, now, uid);
      // all of a week's tasks done early: the rest of that week expects no hours
      const free = PcmFair.freeDays(own), count = workdaysSoFar(opt.from, opt.to, seenTo, (d) => off(d) || free(d), half);
      s.early = days - count; s.days = count;
      s.trackedKnown = !!tracked && (!cover || cover.includes(String(uid)));
      s.tracked = tracked ? tracked[uid] || 0 : 0;
      s.extra = (tracked && data.extra && data.extra[uid]) || 0; // on the weekly Extra Task: no task here, but part of the week's work
      s.less = (tracked && data.less && data.less[uid]) || 0; // shared finished tasks: the part of their estimates others worked
      s.target = count * perDay;
      s.plan = workdaysSoFar(opt.from, opt.to, opt.to, off, half) * perDay; // the whole period: what its estimates should add up to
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
      s.trackedKnown = !!tracked && (!people.length || people.some((p) => p.trackedKnown));
      const seenPpl = s.trackedKnown ? people.filter((p) => p.trackedKnown) : people; // hours and target of the same people
      s.tracked = seenPpl.reduce((a, p) => a + p.tracked, 0);
      s.target = seenPpl.reduce((a, p) => a + p.target, 0);
      s.plan = people.reduce((a, p) => a + p.plan, 0);
      s.extra = people.reduce((a, p) => a + p.extra, 0);
      s.early = people.reduce((a, p) => a + p.early, 0);
      // People not on this team with tasks in its own clients' lists (another team's, or no team's), and client tasks with
      // nobody on them. Sharing a task with a member elsewhere (another team's client, an internal list) doesn't list them.
      const ext = new Map(), inClients = new Set(projects.flatMap((pj) => pj.tasks.map((t) => t.id)));
      for (const t of mine.filter((x) => inClients.has(x.id))) { if (!t.who.length) ext.set(NONE, "Unassigned"); t.who.forEach((u, i) => { if (!tm.members.includes(u) && !ext.has(u)) ext.set(u, (t.people || [])[i] || ""); }); }
      const extPeople = [...ext].map(([uid, name]) => {
        const ps = blank(); for (const t of mine) if (inClients.has(t.id) && ofPerson(t, uid)) addTask(ps, t, now, uid);
        const home = teams.find((o) => o.id !== tm.id && (o.members || []).includes(uid));
        return { uid, name, ext: true, home: home ? home.name : "", ...ps, trackedKnown: false };
      }).sort((a, b) => (a.uid === NONE) - (b.uid === NONE) || b.due - a.due);
      return { ...tm, ...s, people, extPeople, projects, tasks: mine, skipped };
    });
    const totalEst = out.reduce((a, t) => a + t.est, 0);
    out.forEach((t) => { t.share = totalEst ? t.est / totalEst : 0; });
    return { teams: out, totalEst, workdays: workdaysSoFar(opt.from, opt.to, now, opt.isOff, opt.isHalf) };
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
    if (F && F.roles && F.roles["@" + uid]) T.roles = { ...T.roles, ["@" + uid]: F.roles["@" + uid] }; // the role they show goes along
    if (F) { F.members = F.members.filter((u) => u !== uid); if (!F.out.includes(uid)) F.out.push(uid); }
    T.out = T.out.filter((u) => u !== uid); if (!T.members.includes(uid)) T.members.push(uid);
    return L;
  }
  // A client handed to another team. raw = as written in the list ("Name" or "Name = ClickUp list"); null when nothing changes.
  function moveProject(list, raw, from, to) {
    const L = list.map((x) => ({ ...x, projects: (x.projects || []).slice() }));
    const F = L.find((x) => String(x.id) === String(from)), T = L.find((x) => String(x.id) === String(to));
    if (!F || !T || F === T || !F.projects.includes(raw)) return null;
    F.projects = F.projects.filter((p) => p !== raw); if (!T.projects.includes(raw)) T.projects.push(raw);
    return L;
  }
  // Paused for everyone (Admin › Clients › Paused clients; same name rule as paused-clients.js). A project is paused when every
  // ClickUp list it was matched to is; one with no list matched yet, by its own name.
  const pausedName = (n, keys) => { const k = key(n); return !!k && keys.some((p) => k === p || (k.length >= 4 && p.length >= 4 && (k.startsWith(p) || p.startsWith(k)))); };
  function pausedProject(raw, paused, data) {
    if (!paused.length) return false;
    const keys = paused.map(key).filter((k) => k.length >= 3), ids = (data && data.projLists && data.projLists[raw]) || [];
    const names = ids.map((id) => (data.listNames || {})[id]).filter(Boolean), target = String(raw).split("=").pop().trim();
    return names.length ? names.every((n) => pausedName(n, keys)) : pausedName(target, keys) || paused.some((p) => nameMatch(target, p));
  }
  // Their open tasks are nobody's work now; what was finished before still counts for the people who did it.
  const dropPaused = (d, paused) => { if (!d || !paused.length) return d; const keys = paused.map(key).filter((k) => k.length >= 3), keep = (t) => t.done || !(t.where || []).some((w) => pausedName(w, keys)); return { ...d, tasks: (d.tasks || []).filter(keep), projTasks: (d.projTasks || []).filter(keep) }; };
  // "Update every": 2, 10 or 60 minutes, or "auto": 10 minutes, and longer when reading ClickUp takes long (a big
  // team list, or a busy account): twenty times the read, at most an hour.
  const EVERY = ["auto", "2", "10", "60"];
  const everyMs = (pick, readMs) => (pick === "auto" || !EVERY.includes(pick) ? Math.min(60, Math.max(10, (Number(readMs) || 0) * 20 / 60000)) : Number(pick)) * 60000;
  // Overall, 0-100, from a person's (or team's) own tasks, so having many tasks is no advantage by itself. A part with
  // nothing to go on (tracked time not visible, no File lines) is left out and the rest fill the 100.
  // A task still open is counted only once it is late (after its due week's Friday): the week isn't over before that.
  // Estimates are a guide for planning (Planned), never part of it; they only settle equal scores (gapOf).
  const SCORE = [["Tasks done", 35], ["On time", 30], ["File link added", 20], ["Tracked", 15]];
  function scoreOf(x) {
    const judged = x.done + (x.late || 0);
    if (!judged) return { v: -1, got: [], tip: x.due ? "Nothing finished or late yet: open tasks don't count until their due week is over" : "No tasks due in this period" };
    const cap = (a, b) => Math.min(1, a / b);
    const got = [x.done / judged, x.done ? x.onTime / x.done : null, x.files ? x.fileOk / x.files : null, x.trackedKnown && x.target ? cap(x.tracked, x.target) : null];
    let sum = 0, of = 0;
    got.forEach((g, i) => { if (g != null) { sum += g * SCORE[i][1]; of += SCORE[i][1]; } });
    return { v: Math.round((sum / of) * 100), got, tip: SCORE.map(([n, w], i) => n + " " + (got[i] == null ? "not counted" : Math.round(got[i] * 100) + "%") + " (counts " + w + ")").join(" · ") + (x.due > judged ? " · " + (x.due - judged) + " still open, not late: not counted" : "") };
  }
  // Equal scores: who planned and tracked the full target (within 3%; leave, half days and events lower it) comes first,
  // then the smaller gap between the hours planned and tracked, so estimating far more than the work took can't lead.
  // Days that don't count (still to come, or after finishing the week early) scale the plan down too.
  // On a finished task shared by several people only their own part is compared (less); whether the full target was planned still looks at all their estimates.
  // { ms, planned, full, by, reached, tie }: by = the plan for the days that count, when that is what was compared; tie is 0 (no gap) down to -1, a part of the target so a person with leave compares fairly.
  function gapOf(x) {
    if (!x.trackedKnown) return { ms: null, reached: false, tie: -0.99 };
    const full = (x.est || 0) + (x.extra || 0), planned = Math.max(0, full - (x.less || 0)), tr = x.tracked || 0, plan = x.plan || 0, tg = x.target || 0;
    const by = plan && tg < plan ? planned * tg / plan : planned, part = Math.abs(by - tr) < Math.abs(planned - tr), ms = Math.abs((part ? by : planned) - tr);
    const okP = full >= plan * 0.97, okT = tr >= tg * 0.97, short = Math.max(0, plan * 0.97 - full) + Math.max(0, tg * 0.97 - tr), f = (ms + short) / (plan || tr || 36e5);
    return { ms, planned, full, by: part ? by : null, okP, okT, reached: !short, tie: (short ? -0.5 : 0) - 0.49 * f / (1 + f) };
  }
  // Each part of the score as points of the 100 (null: not counted).
  function pointsOf(x) { const g = scoreOf(x).got, of = SCORE.reduce((a, [, w], i) => a + (g[i] == null ? 0 : w), 0); return SCORE.map(([n, w], i) => ({ n, of: g[i] == null ? null : w * 100 / of, v: g[i] == null ? null : g[i] * w * 100 / of })); }
  // What put a above b: { by: "score" (part = where most of it came from) | "target" | "gap" | "close" | "same" }.
  function whyOver(a, b) {
    const sa = scoreOf(a), sb = scoreOf(b), ga = gapOf(a), gb = gapOf(b);
    if (sa.v !== sb.v) { const pa = pointsOf(a), pb = pointsOf(b), d = pa.map((p, i) => (p.v == null || pb[i].v == null ? 0 : p.v - pb[i].v)), m = Math.max(...d); return { by: "score", part: m > 0 ? pa[d.indexOf(m)].n : "" }; }
    if (ga.tie === gb.tie) return { by: "same" };
    return { by: ga.reached !== gb.reached ? "target" : ga.reached ? "gap" : "close" };
  }
  // One leaderboard for everyone. Worked out on each computer it differed: people see different tasks in ClickUp, have read it
  // at different moments, and near-equal scores swap places over minutes. An admin's copy works it out after each read and
  // sends it with the tracked hours (background.js teamTimePut); every copy shows that one (applyBoard).
  // The hub keeps whole numbers per id only, in little space: _b1 = due, done, on time, late; _b2 = files, files with a link,
  // plan and target in half days; _b3 = minutes estimated, and of the finished ones; _bs = who and what each team counted.
  const TARGET = 7 * H, HALF = TARGET / 2, B = 8192, M = 2 ** 26;
  const packN = (base, l) => l.reduce((a, n) => a * base + Math.max(0, Math.min(base - 1, Math.round(n || 0))), 0);
  const openN = (base, n, len) => { const o = []; for (let i = 0; i < len; i++) { o.unshift(n % base); n = Math.floor(n / base); } return o; };
  const teamSig = (t) => { let h = 7; for (const c of [...(t.members || []).map(String)].sort().join() + "|" + [...(t.projects || [])].sort().join()) h = (h * 31 + c.codePointAt(0)) % 2147483647; return h + 1; };
  const activeTeams = (teams, paused, data) => (paused.length ? teams.map((t) => (t.projects ? { ...t, projects: t.projects.filter((p) => !pausedProject(p, paused, data)) } : t)) : teams);
  function makeBoard(teams, groups, paused, data, opt) {
    const E = withGroups(activeTeams(teams, paused, data), groups), st = teamStats(E.teams, dropPaused(data, paused), { ...opt, targetMs: TARGET, outside: E.outside });
    const o = { _b1: {}, _b2: {}, _b3: {}, _bs: {} };
    const put = (id, x) => { o._b1[id] = packN(B, [x.due, x.done, x.onTime, x.late]); o._b2[id] = packN(B, [x.files, x.fileOk, x.plan / HALF, x.target / HALF]); o._b3[id] = packN(M, [x.est / 6e4, x.estDone / 6e4]); };
    for (const t of st.teams) { put(t.id, t); o._bs[t.id] = teamSig(t); for (const p of t.people) put(p.uid, p); }
    return o;
  }
  // board: { at, ids, t, x, l } as the hub keeps it. Someone it doesn't cover, or a team changed since, keeps this copy's own numbers.
  function applyBoard(st, board) {
    const l = board && board.l; if (!l || !l._b2 || !l._bs) return st;
    const read = (x, id) => { const n = (k) => (l[k] && l[k][id]) || 0; [x.due, x.done, x.onTime, x.late] = openN(B, n("_b1"), 4); const b = openN(B, n("_b2"), 4); [x.files, x.fileOk] = b; x.plan = b[2] * HALF; x.target = b[3] * HALF; [x.est, x.estDone] = openN(M, n("_b3"), 2).map((m) => m * 6e4); x.trackedKnown = true; };
    const ids = new Set((board.ids || []).map(String)), of = (k, uid) => (board[k] && board[k][uid]) || 0;
    for (const t of st.teams) {
      for (const p of t.people) if (ids.has(String(p.uid))) { read(p, p.uid); p.tracked = of("t", p.uid); p.extra = of("x", p.uid); p.less = (l._less && l._less[p.uid]) || 0; }
      if (l._bs[t.id] !== teamSig(t)) continue;
      read(t, t.id); t.tracked = t.people.reduce((a, p) => a + p.tracked, 0); t.extra = t.people.reduce((a, p) => a + p.extra, 0);
    }
    return st;
  }
  globalThis.PcmTeamsCalc = { makeBoard, applyBoard, activeTeams, pointsOf, whyOver, gapOf, scoreOf, everyMs, movePerson, moveProject, pausedProject, dropPaused, withGroups, ofPerson, periodRange, prevRange, workdaysSoFar, teamStats, parseTeamList, resolveName, projectHas, nameMatch, cleanTasks, isLate, lateBefore, noFileOf, missByPerson };
  if (typeof document === "undefined") return; // node test

  // ---- page ----
  const esc = (s) => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  const hrs = (ms) => { const h = (Number(ms) || 0) / H; return (h >= 10 ? Math.round(h) : Math.round(h * 10) / 10) + "h"; };
  const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);
  const initials = (n) => String(n || "?").trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join("").toUpperCase();
  // A person's round picture from ClickUp, their initials behind it (no picture, or it doesn't load).
  const badPics = new Set();
  // Active now: a green dot on their picture (ClickUp, else Slack, else their extension; hover says which). Grey = not now.
  let pres = {}, presAsk = 0;
  const dot = (uid) => { const p = pres[uid]; return p ? '<i class="tm-on' + (p.on ? " on" : "") + '" role="img" aria-label="' + esc(p.label) + '"></i>' : ""; };
  function readPres() {
    if (!seen() || Date.now() - presAsk < 115000) return;
    const people = roster().filter((m) => m.name).map((m) => ({ id: String(m.id), name: m.name })); if (!people.length) return;
    presAsk = Date.now();
    ask({ type: "TEAM_PRESENCE", people }, 60000).then((r) => { if (r && r.ok && JSON.stringify(r.map) !== JSON.stringify(pres)) { pres = r.map || {}; if (seen() && !edit && (!document.activeElement || document.activeElement.tagName !== "SELECT")) paint(); } });
  }
  const pic = (uid, name, cls) => { const u = uid !== NONE && data && data.pics && data.pics[uid]; return '<span class="tm-av' + (cls ? " " + cls : "") + '"' + (pres[uid] ? ' title="' + esc((name || nameOf(uid)) + " · " + pres[uid].label) + '"' : "") + ">" + esc(uid === NONE ? "–" : initials(name)) + (u && !badPics.has(u) ? '<img src="' + esc(u) + '" alt="" loading="lazy" referrerpolicy="no-referrer">' : "") + dot(uid) + "</span>"; };
  const stack = (ppl, max) => '<span class="tm-faces" title="' + esc(ppl.map((p) => p[1]).join(", ")) + '">' + ppl.slice(0, max).map((p) => pic(p[0], p[1])).join("") + (ppl.length > max ? '<span class="tm-av more">+' + (ppl.length - max) + "</span>" : "") + "</span>";
  // What someone does (Edit teams › Who does), on any team: ["On-Page"], [] when not set.
  const rolesOf = (uid) => { const main = PcmFair.ROLES.filter((r) => teamsNow.some((t) => String((t.roles || {})[r] || "") === String(uid))); return main.length ? main : teamsNow.map((t) => (t.roles || {})["@" + uid]).filter(Boolean).slice(0, 1); };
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
  const targetMs = () => TARGET; // the team's, not this person's own setting: everyone is measured alike
  const isHalf = (ts) => { try { return !!window.PcmCalendar.isHalfDay(ts); } catch (e) { return false; } };
  const isOff = (ts) => { try { return !!(window.PcmCalendar && window.PcmCalendar.isHoliday(ts)); } catch (e) { return false; } };

  // Everyone's leave from the team hub (dates only), plus my own from Settings › My leave.
  let hubLeave = {}, myLv = [];
  const readMyLv = (s) => { myLv = ((s && s.myLeave) || []).filter((e) => e && e.from); };
  try { chrome.storage.local.get("settings").then((g) => readMyLv(g.settings)).catch(() => {}); chrome.storage.onChanged.addListener((c, area) => { if (area === "local" && c.settings) readMyLv(c.settings.newValue); }); } catch (e) {}
  function leaveMap() {
    const mine = myLv, me = data && data.me != null ? String(data.me) : "";
    return me && mine.length ? { ...hubLeave, [me]: mine.map((e) => ({ f: e.from, t: e.to || e.from, ...(e.half ? { h: e.half } : {}) })).concat(hubLeave[me] || []) } : hubLeave;
  }

  let host = null, teams = null, period = localStorage.getItem("teamsPeriod") || "week", data = null, busy = false, err = "";
  let ihOpen = {}; try { ihOpen = JSON.parse(localStorage.getItem("teamsIhOpen") || "{}") || {}; } catch (e) {} // a team's In-house section shown
  const prjOpen = {}; // side by side: a team's finished projects shown
  let extOpen = {}; try { extOpen = JSON.parse(localStorage.getItem("teamsExtOpen2") || "{}") || {}; } catch (e) {} // "Not on this team" shown, per team
  let moveMsg = "", dragP = null, dragJ = null;
  let edit = null, open = {}, saveMsg = "", paste = null, prevData = null, drill = null, detail = null;
  let sortBy = {}, tables = {}, summaryText = "", exportRows = [], copyMsg = "", warnMsg = "", repBusy = "", teamsNow = [], smSites = [], baseline = {};
  const traffic = { loading: false, loadingM: false, by: {}, mon: {}, mv: {} }; // mv: Key insights per site and dates
  let winsOn = false, mvUp = false; // ★ Show wins open; a win was clicked: Key insights opens on what went up
  const VIEWS = [["side", "Side by side", "All teams next to each other, as many as fit"], ["compare", "Compare", "One row per team, the same numbers in columns"], ["people", "People", "Everyone from every team in one list"], ["projects", "Projects", "Every project from every team in one list"]];
  let cardsView = (VIEWS.find((v) => v[0] === localStorage.getItem("teamsView")) || VIEWS[0])[0];
  let backTo = null; // the all-clients view a client was opened from: { range, cmp, metric, y, name }
  let mvDir = {}; // Key insights: "down" | "up" picked by hand, per view
  let hist = {}, projOpen = "", projPerson = "", personOpen = "", pcTab = "", glance = "", pane = "over", pFilter = "all", cFilter = "all", tkQ = "", tkC = "", tkP = "", trafExport = [], dailyExport = [];
  const roTasks = new Map(), roOpen = new Set(); // person panel rows: their task (row._cuTask) and the descriptions shown
  let shared = { source: "local", by: "", at: 0 }, hubAdmin = false;
  if (!PERIODS.some((p) => p[0] === period)) period = "week";

  let cuGroups = null;
  let pausedAll = []; // names of the clients paused for everyone: not shown in Teams, kept in the team list
  const readPausedAll = (l) => { pausedAll = (Array.isArray(l) ? l : []).map((p) => String((p && p.name) || "")).filter(Boolean); if (host && teams && !edit) paint(); };
  try { chrome.storage.local.get("pausedClients").then((g) => readPausedAll(g.pausedClients)).catch(() => {}); chrome.storage.onChanged.addListener((c, area) => { if (area === "local" && c.pausedClients) readPausedAll(c.pausedClients.newValue); }); } catch (e) {}
  const eff = () => withGroups(activeTeams(teams || [], pausedAll, data), cuGroups);
  async function loadTeams(force) {
    ask({ type: "CU_GROUPS" }, 30000).then((r) => { const was = JSON.stringify(cuGroups); if (r && r.ok) cuGroups = r.groups || []; if (JSON.stringify(cuGroups) !== was && teams && teams.length) again(); }).catch(() => {});
    const [g, hub, info] = await Promise.all([chrome.storage.local.get("pcmTeams"), ask({ type: "TEAMS_SHARED", force: !!force }, 30000), ask({ type: "HUB_INFO" }, 15000)]);
    hubAdmin = !!(info && info.ok && (info.adminKey || (info.me && (info.me.role === "admin" || info.me.role === "owner"))));
    try { localStorage.setItem("teamsHubAdmin", hubAdmin ? "1" : ""); } catch (e) {}
    if (hub && hub.leave) hubLeave = hub.leave;
    // 4. The team hub's list is everyone's; this browser's own list is only the fallback.
    if (hub && hub.ok && Array.isArray(hub.teams) && hub.teams.length) { teams = JSON.parse(JSON.stringify(hub.teams)); shared = { source: "hub", by: hub.by || "", at: hub.setAt || 0 }; }
    else { teams = (g.pcmTeams && Array.isArray(g.pcmTeams.teams)) ? g.pcmTeams.teams : []; shared = { source: "local", by: "", at: 0, hubOk: !!(hub && hub.ok) }; }
    teams = PcmFair.withRoles(PcmFair.foldInhouse(teams), g.pcmTeams && g.pcmTeams.teams); teams.forEach(norm);
    if (settle(teams) && shared.source === "local") chrome.storage.local.set({ pcmTeams: { teams, at: Date.now() } });
  }
  // Without the shared leaderboard (and not an admin's own numbers) no places are shown: they would differ from everyone else's.
  const noRank = () => !!data && !data.board && (!data.tracked || !!data.trackedAt);
  const cleanTeam = (t) => ({ id: t.id, name: String(t.name || "").trim() || "Team", color: t.color, members: [...new Set(t.members.map(String))], pending: t.pending || [], projects: [...new Set((t.projects || []).map((p) => String(p).trim()).filter(Boolean))], out: [...new Set((t.out || []).map(String))], roles: Object.fromEntries(Object.entries(t.roles || {}).filter((x) => { const u = x[0][0] === "@" ? x[0].slice(1) : String(x[1]); return x[1] && !(t.out || []).map(String).includes(u) && !(x[0][0] === "@" && PcmFair.ROLES.some((r) => String((t.roles || {})[r]) === u)); }).sort((a, b) => (a[0][0] === "@") - (b[0][0] === "@"))) });
  let hubKeepsOut = true, hubKeepsRoles = true;
  // Saves the team list (this browser, and the team hub for its admins). true, or the message to show.
  async function persistTeams(clean) {
    clean = PcmFair.foldInhouse(clean);
    await chrome.storage.local.set({ pcmTeams: { teams: clean, at: Date.now() } });
    if (hubAdmin) {
      const r = await ask({ type: "TEAMS_SHARED", put: true, teams: clean }, 60000);
      if (!(r && r.ok)) return "Saved in this browser only - the team hub said: " + ((r && r.error) || "no answer") + (/unknown action/i.test((r && r.error) || "") ? " (update the team hub script)" : "");
      hubKeepsOut = !clean.some((x) => x.out.length) || (Array.isArray(r.teams) && r.teams.some((x) => Array.isArray(x.out)));
      hubKeepsRoles = !clean.some((x) => Object.keys(x.roles || {}).length) || (Array.isArray(r.teams) && r.teams.some((x) => x.roles));
      shared = { source: "hub", by: r.by || "", at: r.at || Date.now() };
    }
    teams = clean.map(norm);
    return true;
  }
  function norm(t) { t.out = t.out || []; t.roles = t.roles || {}; t.members = t.members || []; t.pending = t.pending || []; t.projects = t.projects || []; return t; }
  // Names typed or pasted before the member list was there: match them now. True when any moved.
  function settle(list) {
    const all = roster();
    if (!all.length) return false;
    let moved = false;
    for (const t of list) t.pending = t.pending.filter((n) => { const id = resolveName(n, all); if (!id) return true; if (!t.members.includes(id)) t.members.push(id); moved = true; return false; });
    return moved;
  }
  let every = localStorage.getItem("teamsEvery") || "auto", readMs = 0, triedAt = 0, failed = "", shownFrom = 0, freshAt = 0; // freshAt: a pressed Refresh just finished, say so for 4 seconds
  if (!EVERY.includes(every)) every = "auto";
  // While the tab is on screen: read again when the numbers are older than the choice, behind everything else that asks ClickUp.
  const seen = () => !!host && host.isConnected && host.offsetParent !== null && !document.hidden;
  let boardAsk = 0;
  // The shared leaderboard is looked at every 2 minutes, between this copy's own reads of ClickUp.
  function readBoard() {
    if (!seen() || busy || edit || !data || !data.at || Date.now() - boardAsk < 115000) return;
    boardAsk = Date.now(); const d = data, r = periodRange(period, Date.now());
    ask({ type: "TEAM_BOARD", from: r.from, to: r.to }, 60000).then((x) => { if (data !== d || !x || !x.board || (d.board && d.board.at === x.board.at)) return; d.board = x.board; if (seen() && !edit && (!document.activeElement || document.activeElement.tagName !== "SELECT")) paint(); });
  }
  function tick() {
    readPres(); readBoard();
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
    if (!ids.length && !projects.length) { data = null; busy = false; return paint(); }
    const r = periodRange(period, Date.now()), pr = prevRange(period, Date.now()), want = period;
    busy = true; err = "";
    // Left open over the weekend: "This week" is a new week now, so last week's numbers go.
    if (data && shownFrom && shownFrom !== want + r.from) { data = null; prevData = null; timed = false; }
    shownFrom = want + r.from;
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
    busy = false; triedAt = Date.now(); failed = "";
    if (res && res.ok) { if (force) { freshAt = Date.now(); setTimeout(paint, 4100); } if (res.at >= asked) readMs = res.at - asked; if (!data || !(res.at < data.at)) data = res; }
    else if (timed || (data && data.at && res && res.reason !== "not-configured")) { failed = (res && res.error) || "no answer"; triedAt = Date.now() - everyMs(every, readMs) + 120000; } // the kept numbers stay; again in 2 minutes
    else err = res && res.reason === "not-configured" ? "Connect ClickUp first (ClickUp setup)." : ((res && res.error) || "Couldn't read ClickUp.");
    paint();
    // 5. The period before, for the ▲▼ trend: it hardly changes, so a timed update leaves it alone.
    // This week's card counts last week's open tasks as late, so those are kept fresh.
    if (!pr || (timed && prevData && want !== "week")) return;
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
    const E = eff(), st = applyBoard(teamStats(E.teams, dropPaused(data, pausedAll), { from: r.from, to: r.to, now: Date.now(), targetMs: targetMs(), isOff, isHalf, leave: leaveMap(), outside: E.outside }), data && data.board);
    const pr = prevRange(period, Date.now());
    const pst = prevData && pr ? teamStats(E.teams, dropPaused(prevData, pausedAll), { from: pr.from, to: pr.to, now: Date.now(), targetMs: targetMs(), isOff, isHalf, leave: leaveMap(), outside: E.outside }) : null;
    const fmtD = (ts) => new Date(ts).toLocaleDateString(undefined, { weekday: period === "month" || period === "all" ? undefined : "short", month: "short", day: "numeric" });
    // 6. Per-person numbers and tracked time, the same for everyone.
    const seePeople = canSeePeople();
    const trend = (now, before, has) => { if (!pst || !has) return ""; const d = now - before; return d === 0 ? '<span class="tm-tr" title="Same as the period before">=</span>' : '<span class="tm-tr ' + (d > 0 ? "up" : "dn") + '" title="' + (d > 0 ? "Up " : "Down ") + Math.abs(d) + ' points on the period before">' + (d > 0 ? "▲" : "▼") + Math.abs(d) + "</span>"; };
    teamsNow = st.teams;
    const canDrag = !edit && !(shared.source === "hub" && !hubAdmin);
    // Share of the team's done tasks (a task shared by two people counts for both, so shares can add past 100%).
    // One person: their own tasks done (n/m, % and bar say the same thing), tracked hours, and a tag only when something is late.
    const pRow = (pp, id, color, tot, tn, o) => { const nm = o.nm || nameOf(pp.uid), q = pct(pp.done, pp.due);
      const tip = pp.done + " of their own " + pp.due + " tasks done (" + q + "%). By estimated time: " + hrs(pp.estDone) + " of " + hrs(pp.est) + "." + (tot ? " That is " + pct(pp.done, tot) + "% of all tasks " + tn + " finished." : "");
      const left = pp.due - pp.done, who = ' data-person="' + esc(pp.uid) + '" data-tid="' + esc(id) + '"', st = !pp.due ? ["", "—", "No tasks in this period"] : pp.late ? ["bad", pp.late + " late", pp.late + " late, " + left + " left in all"] : left ? ["", left + " left", left + " still to do, none late"] : ["ok", "✓", "All done"];
        return '<div class="tm-p' + (o.ext ? " ext" : "") + '"' + (o.drag || "") + '>' + pic(pp.uid, nm) + '<button type="button" class="tm-pn"' + who + ' title="' + esc(o.title || "Show " + nm + "’s tasks") + '">' + esc(nm) + '</button><button type="button" class="tm-lf ' + st[0] + '"' + who + ' title="' + esc(st[2]) + '">' + st[1] + '</button><small title="' + esc(tip) + '">' + (rolesOf(pp.uid).length ? '<span class="rl">' + esc(rolesOf(pp.uid).join(", ")) + "</span> " : "") + "<span>" + pp.done + "/" + pp.due + " done" + (!o.ext && pp.trackedKnown ? " · " + hrs(pp.tracked) + " tracked" : "") + (o.ext && pp.home ? " · " + esc(pp.home) : "") + "</span></small>" + bar(q, color) + "</div>"; };
    // Side by side: who still has work first (late, then most left), the finished ones after, by name.
    const byLeft = (l) => (l.slice().sort((a, b) => b.late - a.late || (b.due - b.done) - (a.due - a.done) || (b.due > 0) - (a.due > 0) || pName(a).localeCompare(pName(b))));
    const dg = (uid, from) => (canDrag ? ' draggable="true" data-dragp="' + esc(uid) + '" data-from="' + esc(from) + '" title="Drag to another team or Not on this team"' : "");
    // "In-house A": the company's own work done by Team A people, shown inside Team A's card in its own
    // section and kept out of Team A's numbers (a team of its own in the data, so it is counted apart).
    const ihKid = new Map(), ihKids = new Set();
    for (const k of st.teams) { const pa = ihParent(k, st.teams); if (pa && !ihKid.has(pa.id)) { ihKid.set(pa.id, k); ihKids.add(k); } }
    const ihHtml = (t) => {
      const k = ihKid.get(t.id); if (!k) return "";
      const isOn = !!ihOpen[t.id];
      return '<div class="tm-dz" data-drop="in" data-tid="' + esc(k.id) + '"><button type="button" class="tm-exth" data-ihopen="' + esc(t.id) + '" aria-expanded="' + isOn + '" title="Our own company\'s work (' + esc(k.projects.map((pj) => pj.name).join(", ") || "no projects") + ') that only In-house people have. Not counted in this team\'s numbers; everyone else\'s tasks in those lists count for the team as usual. Click to show or hide.">' + (isOn ? "▾" : "▸") + " In-house · " + k.members.length + " · " + k.done + "/" + k.due + " done</button>" + (!isOn ? "" :
        (k.projects.length ? '<div class="tm-prj">' + k.projects.map((pj) => '<span class="tm-pj' + (!pj.found ? " nf" : pj.late ? " late" : pj.due && pj.done === pj.due ? " ok" : "") + '">' + "<span>" + esc(pj.name) + "</span> <b>" + pj.done + "/" + pj.due + "</b></span>").join("") + "</div>" : "") +
        k.people.map((pp) => pRow(pp, k.id, t.color, k.done, "In-house", { drag: dg(pp.uid, k.id) })).join("")) + "</div>";
    };
    if (detail) { const dt = st.teams.find((x) => x.id === detail.tid); if (dt) return detailHtml(dt, pst && pst.teams.find((x) => x.id === dt.id), r); detail = null; }
    const others = data && teams.some((t) => t.members.some((u) => String(u) !== data.me));
    let h = '<div class="tm-dist ip-card"><div class="tm-ch"><h3>How the work is spread</h3><span class="ip-meta">Estimated hours of tasks due ' + fmtD(r.from) + " – " + fmtD(r.to) + "</span></div>";
    const visT = st.teams.filter((t) => !ihKids.has(t)), visEst = visT.reduce((a, t) => a + t.est, 0);
    if (visEst) {
      h += '<div class="tm-stack">' + visT.filter((t) => t.est).map((t) => '<b style="flex:' + t.est + ";background:" + t.color + '" title="' + esc(t.name) + ": " + hrs(t.est) + " (" + pct(t.est, visEst) + '%)"></b>').join("") + "</div>";
      h += '<div class="tm-legend">' + visT.map((t) => '<span><i style="background:' + t.color + '"></i>' + esc(t.name) + " <b>" + hrs(t.est) + "</b> <em>" + pct(t.est, visEst) + "%</em></span>").join("") + "</div>";
    } else h += '<p class="ip-meta" style="margin:6px 0 0">' + (busy ? "Reading ClickUp…" : "No estimated tasks due in this period yet.") + "</p>";
    h += "</div>";
    if (others && data.tasks && !data.board && !busy) h += '<div class="tm-note">' + (data.trackedNo ? "The leaderboard and tracked time are shown once an admin approves this copy on the Team hub (Admin › Users › your row › Approve). Until then this is a plain list, without places." : noRank() ? "The leaderboard for this period hasn't been shared yet. It comes from an admin's computer through the Team hub. Until then this is a plain list, without places." : "This ranking is only on this computer: the shared one couldn't be sent. " + esc(data.boardErr || "The team hub hasn't answered yet; it is tried again with the next update.")) + "</div>";
    if (teams.length > 1 && cardsView !== "side") return h + '<div class="tm-all' + (!data ? " tm-wait" : "") + '">' + allHtml(cardsView, st.teams) + "</div>";
    h += '<div class="tm-grid side' + (!data ? " tm-wait" : "") + '">' + (() => { const card = (t) => {
      const ihk = ihKid.get(t.id), extP = ihk ? t.extPeople.filter((pp) => !ihk.members.includes(pp.uid)) : t.extPeople;
      const p = pct(t.done, t.due), on = pct(t.onTime, t.done), tp = pct(t.tracked, t.target);
      const isOpen = seePeople && open[t.id] !== false, pt = pst && pst.teams.find((x) => x.id === t.id), lb = lateBefore(period, t, pt, Date.now()).length, late = t.late + lb;
      const miss = noFileOf(t.tasks), mp = missByPerson(miss, whoOf);
      const dOpen = (kind, key) => drill && drill.tid === t.id && drill.kind === kind && String(drill.key || "") === String(key || "");
      const stat = (k, label, v, c, sub, tip) => '<button type="button" class="tm-st" data-drill="' + k + '" data-tid="' + esc(t.id) + '" title="' + esc(tip) + '"><span>' + label + '</span><b' + (c ? ' class="c-' + c + '"' : "") + ">" + v + "</b><em>" + sub + "</em></button>";
      return '<div class="tm-card" data-card="' + esc(t.id) + '" tabindex="0" role="button" aria-label="Open ' + esc(t.name) + ' in full" style="--tc:' + t.color + '"><div class="tm-head"><span class="tm-dot"></span><h3>' + esc(t.name) + '</h3><span class="ip-meta">' + t.members.length + (t.members.length === 1 ? " person" : " people") + "</span></div>" +
        '<button type="button" class="tm-big" data-drill="all" data-tid="' + esc(t.id) + '" aria-expanded="' + dOpen("all") + '" title="Show this team’s tasks"><span class="tm-pct">' + p + '<small>%</small></span><span class="tm-pl">done ' + trend(p, pt ? pct(pt.done, pt.due) : 0, pt && pt.due && t.due) + '<br><b>' + t.done + " of " + t.due + "</b> tasks " + (dOpen("all") ? "▾" : "▸") + "</span></button>" + bar(p, t.color) +
        (dOpen("all") ? drillHtml(t.tasks, "No tasks due in this period") : "") +
        '<div class="tm-stats">' +
          stat("ontime", "On time", t.done ? on + "%" : "—", t.done ? tone(on) : "mut", trend(on, pt ? pct(pt.onTime, pt.done) : 0, pt && pt.done && t.done), "Open the team page at Done late (why on time is what it is)") +
          stat("late", "Late, still open", late, late ? "bad" : "good", period === "week" ? (pt ? "from last week" : "reading…") : "", "A task is late when the Friday of its due week is over and it is still open." + (period === "week" ? " This week's tasks can't be late yet, so this counts last week's that are still open." : "") + " Click for the tasks") +
          stat("files", "File link missing", t.files ? miss.length : "—", !t.files ? "mut" : miss.length ? "bad" : "good", t.files ? "of " + t.files + " finished" : "none finished", "Finished tasks whose File: line in the description has no link." + (seePeople && miss.length ? " " + mp.map((x) => x.name + " " + x.tasks.length).join(", ") + "." : "") + " Click for who, which client and which task") +
          stat("person", "Tracked", seePeople && t.trackedKnown ? hrs(t.tracked) : "—", "", !seePeople ? "admins only" : t.trackedKnown && t.target ? "of " + hrs(t.target) : t.trackedKnown ? "" : "not shared yet", (seePeople && t.trackedKnown && t.target ? tp + "% of the team's hours so far. " : "") + "Open the team page at By person") +
          stat("todo", "Work done", hrs(t.estDone), "", "of " + hrs(t.est), "Estimated hours of the finished tasks, of all tasks. Open the team page at Still to do") +
        "</div>" +
        (t.projects.length ? '<div class="tm-sec"><b>Projects</b><span>tasks left</span></div><div class="tm-prj">' + ((one) => { // The unfinished ones, most left first; finished, nothing due and not found behind one button.
          const left = (pj) => (pj.found ? pj.due - pj.done : 0), todo = t.projects.filter((pj) => left(pj) > 0).sort((a, b) => b.late - a.late || left(b) - left(a)), rest = t.projects.filter((pj) => !todo.includes(pj)), fin = rest.filter((pj) => pj.due).length, sh = !!prjOpen[t.id] || rest.some((pj) => dOpen("proj", pj.name));
          return todo.map(one).join("") + (rest.length ? '<button type="button" class="tm-pj tm-pjx" data-prjx="' + esc(t.id) + '" aria-expanded="' + sh + '" title="' + esc(rest.map((pj) => pj.name).join(", ")) + '">' + (fin ? "✓ " + fin + " finished" : "") + (fin && rest.length > fin ? " · " : "") + (rest.length > fin ? rest.length - fin + " with no tasks" : "") + (sh ? " ▾" : " ▸") + "</button>" + (sh ? rest.map(one).join("") : "") : "");
        })((pj) => '<button type="button" class="tm-pj' + (!pj.found ? " nf" : pj.late ? " late" : pj.due && pj.done === pj.due ? " ok" : "") + (dOpen("proj", pj.name) ? " on" : "") + '" data-drill="proj" data-tid="' + esc(t.id) + '" data-key="' + esc(pj.name) + '"' + (pj.found ? ' data-clientp="' + esc(pj.name) + '"' : "") + (canDrag ? ' draggable="true" data-dragj="' + esc(pj.raw) + '" data-from="' + esc(t.id) + '"' : "") + ' title="' + esc(pj.name) + ": " + (!pj.found ? "no ClickUp list with this name - in ✎ Edit teams rename it, or write it as Name = ClickUp list name" : pj.due ? pj.done + " of " + pj.due + " done" + (pj.late ? ", " + pj.late + " late" : "") + " - click for the tasks" : "nothing due in this period") + (canDrag ? ". Drag it to another team's card to move the client there." : "") + '"><span>' + esc(pj.name) + "</span>" + (pj.due ? " <b>" + (pj.done < pj.due ? (pj.late ? pj.late + " late" : pj.due - pj.done) : "✓") + "</b>" : "") + "</button>") + "</div>" : "") +
        ((pj) => (pj ? drillHtml(pj.tasks, "Nothing due for " + pj.name + " in this period") : ""))(t.projects.find((pj) => dOpen("proj", pj.name))) +
        (t.pending && t.pending.length ? '<div class="tm-pend">Not found in ClickUp: ' + esc(t.pending.join(", ")) + " - add them in ✎ Edit teams.</div>" : "") +
        (seePeople ? '<button type="button" class="tm-tog" data-open="' + esc(t.id) + '" aria-expanded="' + isOpen + '">' + "<b>People</b><span>" + (isOpen ? "Hide" : "Show " + t.people.length) + "</span></button>" : "") +
        (isOpen ? '<div class="tm-people"><div class="tm-dz" data-drop="in" data-tid="' + esc(t.id) + '">' + (t.people.length ? byLeft(t.people).map((pp) => {
          return pRow(pp, t.id, t.color, t.done, t.name, { drag: dg(pp.uid, t.id) });
        }).join("") : '<p class="ip-meta">No people yet - ✎ Edit teams.</p>') + "</div>" +
          '<div class="tm-dz' + (extP.length ? "" : " empty") + '" data-drop="out" data-tid="' + esc(t.id) + '">' + (extP.length ? '<button type="button" class="tm-exth" data-extopen="' + esc(t.id) + '" aria-expanded="' + !!extOpen[t.id] + '" title="People who aren\'t on this team but have tasks in its clients\' lists this period. Their tasks count for this team. Click to show or hide them.">' + (extOpen[t.id] ? "▾" : "▸") + " Not on this team · " + extP.length + (!extOpen[t.id] ? stack(extP.map((pp) => [pp.uid, pName(pp)]), 5) : "") + "</button>" + (!extOpen[t.id] ? "" : byLeft(extP).map((pp) => {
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
  function detailHtml(t, pt, r) {
    const now = Date.now(), seePeople = canSeePeople();
    const dd = (ts) => (ts ? new Date(ts).toLocaleDateString(undefined, { month: "short", day: "numeric" }) : "");
    const endOf = (x) => weekEnd(x.due);
    const doneLate = t.tasks.filter((x) => x.done && x.due && x.closed && x.closed >= endOf(x));
    const lateOpen = t.tasks.filter((x) => isLate(x, now));
    const lateAll = lateOpen.concat(lateBefore(period, t, pt, now)), miss = noFileOf(t.tasks);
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
    // Finished without a link in File: who, for which client, which task
    const filesSec = (l) => '<section class="td-sec" id="td-files"><details' + (l.length ? " open" : "") + '><summary><h4>File link missing <span class="td-n">' + l.length + '</span></h4><span class="ip-meta">finished, but the File: line in the description has no link' + (seePeople && l.length ? "; a shared task is under each person on it" : "") + "</span></summary>" +
      (!l.length ? '<p class="ip-meta">' + (tkOn ? "Nothing here matches the filters." : t.files ? "Every finished task has its File link." : "No finished task has a File line yet.") + "</p>" : '<div class="td-list">' + (seePeople ? missByPerson(l, whoOf).map((m) => '<div class="td-fh">' + pic(m.uid, m.name) + "<b>" + esc(m.name) + '</b><span class="ip-meta">' + m.tasks.length + (m.tasks.length === 1 ? " task" : " tasks") + "</span></div>" + m.tasks.map(row).join("")).join("") : l.map(row).join("")) + "</div>") + "</details></section>";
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
    if (lateAll.length) tips.push(lateAll.length + (lateAll.length === 1 ? " task is" : " tasks are") + " past due and still open" + ((a) => (a.length ? ", mostly " + a.map((b) => b[0] + " (" + b[1] + ")").join(", ") : ""))(top(lateAll, projOf)) + ". Finish or re-date these first.");
    if (toDo.length) tips.push(toDo.length + " more " + (toDo.length === 1 ? "is" : "are") + " due later in this period (" + hrs(toDo.reduce((a, x) => a + (x.est || 0), 0)) + " estimated).");
    if (seePeople && t.trackedKnown && t.target && tp < 80) tips.push("Tracked time is " + tp + "% of the daily target so far (" + hrs(t.tracked) + " of " + hrs(t.target) + ").");
    if (t.skipped && t.skipped.length) { const who = top(t.skipped, (x) => x.people || []); tips.push(t.skipped.length + (t.skipped.length === 1 ? " task" : " tasks") + " in this team's clients' lists " + (t.skipped.length === 1 ? "is" : "are") + " not counted: only people on no team (such as the marketing team) are on " + (t.skipped.length === 1 ? "it" : "them") + (seePeople && who.length ? " (" + who.map((a) => a[0]).join(", ") + ")" : "") + ". Add a person to a team (Edit teams) to count their work."); }
    if (!tips.length || (tips.length === 1 && t.skipped && t.skipped.length)) tips.push(t.due ? "Everything due is done on time. Nothing to fix." : "Nothing is due for this team in this period.");
    const pbtn = (pj, c) => (pj.found ? { ...c, h: '<button type="button" class="td-numbtn" data-projtasks="' + esc(pj.name) + '" title="Show the tasks behind this number">' + c.h + "</button>" } : c);
    const dlOf = (l, uid) => l.filter((x) => doneLateBy(x, uid)), noFile = (l) => l.some((x) => x.file === 2);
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
      const ALL = po.tasks, L = projPerson ? ALL.filter((x) => isMine(x, projPerson)) : ALL, dl = L.filter((x) => doneLateBy(x, projPerson)), lo = L.filter((x) => isLate(x, now)), td = L.filter((x) => !x.done && !isLate(x, now)), ok = L.filter((x) => x.done && !dl.includes(x));
      const { grp } = roKit({ row, endOf, dd, daysLate, projOf, now });
      // Everyone with a task of this client in the period (from the tasks Teams already read: no ClickUp call).
      const known = t.people.concat(t.extPeople), by = new Map();
      for (const x of ALL) (x.who && x.who.length ? x.who : [NONE]).forEach((uid, k) => {
        const m = by.get(uid) || { uid, name: "", n: 0, done: 0, late: 0, dl: 0 }; by.set(uid, m);
        m.name = m.name || (uid === NONE ? "No one assigned" : ((o) => (o ? pName(o) : ""))(known.find((o) => String(o.uid) === String(uid))) || (x.people || [])[k] || "Someone");
        m.n++; if (x.done) m.done++; if (isLate(x, now)) m.late++; if (doneLateBy(x, uid)) m.dl++;
      });
      const ppl = [...by.values()].sort((a, b) => b.n - a.n);
      const pick = projPerson ? ppl.find((m) => String(m.uid) === String(projPerson)) || null : null;
      const pbox = ppl.length ? '<div class="td-cppl">' + ppl.map((m) => '<button type="button" class="td-cp' + (String(projPerson) === String(m.uid) ? " on" : "") + '" data-cpperson="' + esc(m.uid) + '" aria-pressed="' + (String(projPerson) === String(m.uid)) + '" title="' + esc(m.name) + ": " + m.done + " of " + m.n + " done" + (m.late ? ", " + m.late + " late and still open" : "") + (m.dl ? ", " + m.dl + " done late" : "") + '">' + pic(m.uid, m.name) + "<span>" + esc(m.name) + "</span><b>" + m.done + "/" + m.n + "</b>" + (m.late ? '<em class="c-bad">' + m.late + " late</em>" : "") + (m.done ? '<span class="td-badge ' + tone(pct(m.done - m.dl, m.done)) + '">' + pct(m.done - m.dl, m.done) + "%</span>" : "") + "</button>").join("") + "</div>" : "";
      return '<section class="td-sec td-projpanel" id="td-projpanel"><div class="td-sh"><h4>' + esc(po.name) + (pick ? " · " + esc(pick.name) : "") + " · " + L.length + (L.length === 1 ? " task" : " tasks") + " this period</h4>" +
        '<span class="ip-meta">' + (L.length - td.length - lo.length) + " done, " + lo.length + " late and still open, " + td.length + " still to do · on time " + (ok.length + dl.length ? pct(ok.length, ok.length + dl.length) + "% (" + ok.length + " of " + (ok.length + dl.length) + ")" : "—") + " · every task due this period in its ClickUp list" + (po.target !== po.name ? " (" + esc(po.target) + ")" : "") + ', whoever it\'s assigned to</span><span class="sp"></span><button type="button" class="ip-btn sm" data-traf="' + esc(po.name) + '" title="This client\'s site page with Search Console and Analytics">Site ↗</button><button type="button" class="ip-btn sm" data-projtasks="' + esc(po.name) + '" title="Close">✕ Close</button></div>' +
        (ppl.length ? '<p class="td-cph">People on this client · ' + (pick ? "showing <b>" + esc(pick.name) + "</b>'s tasks here only · click again for everyone" : "click one to see only their tasks here") + "</p>" + pbox : "") +
        grp("Late, still open", lo, "Nothing overdue.", false, "time", projPerson) + grp("Still to do", td, "Nothing else due.", false, "", projPerson) + grp("Done late", dl, "None - every finished task was on time.", false, "time", projPerson) + grp("Done on time", ok, "Nothing finished yet.", true, "", projPerson) + "</section>";
    })();
    const tasksOf = new Map(t.people.concat(t.extPeople).map((p) => [p, t.tasks.filter((x) => ofPerson(x, p.uid))]));
    const pLook = (p) => p.late > 0 || dlOf(tasksOf.get(p), p.uid).length > 0 || noFile(tasksOf.get(p)), pAll = t.people.concat(t.extPeople);
    const pKinds = [["all", "Everyone", pAll.length], ["team", "This team", t.people.length], ["ext", "Helping out", t.extPeople.length, "Not on this team, but with tasks in its clients' lists"], ["look", "Needs a look", pAll.filter(pLook).length, "Late work, work finished late, or a finished task with no link in File"], ["open", "Work left", pAll.filter((p) => p.done < p.due).length, "Tasks of this period not done yet"]];
    const pShow = pAll.filter((p) => pFilter === "team" ? !p.ext : pFilter === "ext" ? p.ext : pFilter === "look" ? pLook(p) : pFilter === "open" ? p.done < p.due : true);
    const pPanel = seePeople && personOpen ? personPanel(t, { row, endOf, dd, daysLate, projOf, now }) : "";
    const pplTab = seePeople && pAll.length ? tableHtml("people", "By person", "click someone for their clients and tasks", [["name", "Person"], ["done", "Done"], ["left", "Still to do"], ["late", "Late, open"], ["dl", "Done late"], ["on", "On time"], ["file", "No File link"], ["tr", "Tracked"]],
      pShow.map((pp) => {
        const nm = pName(pp), L = tasksOf.get(pp), isOpen = personOpen === String(pp.uid), tag = pp.ext ? (pp.uid === NONE ? "no one assigned" : pp.home ? "on " + pp.home : "not on a team") : "";
        const nc = new Set(L.map(projOf).filter(Boolean)).size;
        const pgo = (k, c) => (c.v === -1 ? c : { ...c, h: '<button type="button" class="td-link td-go" data-person="' + esc(pp.uid) + '" data-pcgo="' + PCGO[k][0] + '" title="' + esc(nm + ": " + PCGO[k][1]) + '">' + c.h + "</button>" });
        return { ext: !!pp.ext, cls: (isOpen ? "sel" : "") + (pp.ext ? " ext" : ""), under: isOpen ? pPanel : "", cells: { name: { v: nm, t: nm + (tag ? " (" + tag + ")" : ""), h: '<button type="button" class="td-link td-who" aria-expanded="' + isOpen + '" data-person="' + esc(pp.uid) + '" title="Show ' + esc(nm) + '’s tasks"><i class="td-chev" aria-hidden="true">▸</i>' + pic(pp.uid, nm, "big") + '<span class="td-nm">' + esc(nm) + "<small>" + esc([rolesOf(pp.uid).join(", "), tag, nc + (nc === 1 ? " client" : " clients")].filter(Boolean).join(" · ")) + "</small></span></button>" },
          done: pgo("done", progCell(pp.done, pp.due)), left: pgo("left", numCell(pp.due - pp.done - pp.late)), late: pgo("late", numCell(pp.late, true)), dl: pgo("on", numCell(dlOf(L, pp.uid).length, true)), on: pgo("on", onCell(pp.onTime, pp.done)), file: pgo("fl", fileCell(L)),
          tr: pgo("tr", { v: pp.trackedKnown ? pp.tracked : -1, t: pp.trackedKnown ? hrs(pp.tracked) : "", h: pp.trackedKnown ? '<span class="td-prog sm" title="' + pct(pp.tracked, pp.target) + '% of the daily target so far"><i style="width:' + Math.min(100, pct(pp.tracked, pp.target)) + '%"></i></span><b>' + hrs(pp.tracked) + "</b>" + (pp.target ? ' <span class="ip-meta">of ' + hrs(pp.target) + "</span>" : "") : '<span class="ip-meta">—</span>' }) } };
      }), { tools: chips("pfilter", pFilter, pKinds), split: "Helping out: not on this team, but with tasks in its clients' lists", none: "No one matches this filter." }) : "";
    const others = teamsNow.filter((x) => x.id !== t.id), part = (k) => '<div class="td-pane" role="tabpanel" data-part="' + k + '"' + (pane === k ? "" : " hidden") + ">";
    summaryText = [t.name + " · " + PERIODS.find((x) => x[0] === period)[1] + " (" + dd(r.from) + " – " + dd(r.to) + ")",
      "Done: " + p + "% (" + t.done + " of " + t.due + ")", "On time: " + (t.done ? on + "%" : "—"), "Late, still open: " + lateAll.length, "File link missing: " + miss.length + " of " + t.files + " finished", "Still to do: " + toDo.length,
      seePeople && t.trackedKnown ? "Tracked: " + hrs(t.tracked) + (t.target ? " of " + hrs(t.target) : "") : "", "Work done: " + hrs(t.estDone) + " of " + hrs(t.est) + " estimated", "", "What to work on:"].filter((x, i) => x || i > 7).concat(tips.map((x) => "- " + x)).join("\n");
    exportRows = [["Section", "Task", "Project", "People", "Due", "Done", "Status"]].concat(
      [["Done late", doneLate], ["Late, still open", lateAll], ["Still to do", toDo], ["Done on time", doneOk], ["File link missing", miss]].flatMap(([s, l]) => l.map((x) => [s, x.name, projOf(x), seePeople ? (x.people || []).join(", ") : "", dd(x.due), x.done ? dd(x.closed) : "", x.done ? (doneLate.includes(x) ? daysLate(x) + " days late" : "on time") : isLate(x, now) ? daysLate(x) + " days overdue" : "open"])));
    return '<div class="td" style="--tc:' + t.color + '">' +
      '<div class="td-bar"><button type="button" class="td-back" data-back title="Back to all teams (Esc)">← All teams</button>' +
        '<span class="td-switch">' + others.map((o) => '<button type="button" data-goteam="' + esc(o.id) + '" style="--oc:' + o.color + '"><i></i>' + esc(o.name) + "</button>").join("") + "</span>" +
        '<span class="sp"></span><button type="button" class="ip-btn" data-copysum title="Copy the numbers and What to work on">⧉ Copy summary</button><button type="button" class="ip-btn" data-xlsx title="Download everything on this page as an Excel workbook">⬇ Excel</button><button type="button" class="ip-btn" data-export title="Download every task on this page as a CSV file">⬇ CSV</button>' + repBtn("") +
        (repBusy || warnMsg || copyMsg ? '<div class="td-note' + (repBusy ? "" : warnMsg ? " warn" : " ok") + '" role="status">' + (repBusy ? '<i class="td-spin" aria-hidden="true"></i><span>' + esc("Reading the rest of " + repBusy + "'s numbers for the report…") + "</span>" : warnMsg ? "<span>" + esc(warnMsg) + '</span><button type="button" data-warnx aria-label="Close">✕</button>' : "<span>✓ " + esc(copyMsg) + "</span>") + "</div>" : "") + "</div>" +
      '<div class="td-top"><span class="tm-dot"></span><h3>' + esc(t.name) + '</h3><span class="ip-meta">' + t.members.length + (t.members.length === 1 ? " person" : " people") + " · " + esc(PERIODS.find((x) => x[0] === period)[1]) + " (" + dd(r.from) + " – " + dd(r.to) + ") · Esc goes back</span>" + "</div>" +
      '<div class="td-panes" role="tablist" aria-label="Parts of this page">' + PANES.map(([k, l]) => { const n = { tasks: t.tasks.length, clients: t.projects.length, people: seePeople ? t.people.length : 0 }[k];
        return '<button type="button" role="tab" data-pane="' + k + '" class="' + (pane === k ? "on" : "") + '" aria-selected="' + (pane === k) + '">' + esc(l) + (n ? " <span>" + n + "</span>" : "") + (k === "tasks" && lateAll.length ? ' <em title="Late and still open">' + lateAll.length + " late</em>" : "") + "</button>"; }).join("") + "</div>" +
      part("over") + overHtml(t, r, { row, endOf, dd, daysLate, projOf, now, doneOk, doneLate, toDo, lateOpen, lateAll, on, lastDone: pt && pt.due ? pct(pt.done, pt.due) : null, note: tips.find((x) => /not counted: only people on no team/.test(x)) }) + "</div>" +
      part("tasks") + tkBar + sec("ontime", "Done late", "why on time is " + (t.done ? on + "%" : "—") + ": finished after the due week (Friday)", F(doneLate), tkNone("None - every finished task was on time.")) +
      sec("late", "Late, still open", period === "week" ? "last week's tasks that are not done; this week's are late only after Friday" : "past the due week and not done", F(lateAll), tkNone("Nothing overdue.")) +
      filesSec(F(miss)) +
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
  // Ways to rank the People and Compare lists: [column, button, what it means].
  const RANKS = [["score", "Overall", "Score out of 100: tasks done 35, on time 30 (a shared task a teammate finished late isn't late for you), File link added on finished tasks 20, tracked time against the daily target 15. Holidays, half days, leave and days after finishing the week early expect fewer hours or none. Planned (the estimates of their tasks, plus the time spent on their Extra Task) isn't scored, but settles equal scores: first who planned and tracked the full target (about 7h a day), then the smallest gap between planned and tracked (on a finished task shared by several people, only their own part counts). Hover a score for its parts."],
    ["done", "Tasks done", "Most tasks finished; the same number: the higher % done first."],
    ["p", "% done", "Share of their own tasks finished; the same %: the higher Overall first."], ["on", "On time", "Share of finished tasks done by the end of their due week; the same %: the higher Overall first."],
    ["tr", "Tracked", "Most hours tracked."]];
  const RANKED = ["allpeople", "allteams"], RANK0 = () => ({ k: "score", dir: -1 });
  let byTeam = false, rankOpen = "", teamAs = "cards"; // by team: cards side by side, or one table
  try { if (localStorage.getItem("tmTeamAs") === "table") teamAs = "table"; } catch (e) {}
  try { byTeam = localStorage.getItem("tmByTeam") === "1"; } catch (e) {}
  RANKED.forEach((id) => { try { const s = JSON.parse(localStorage.getItem("tmRank-" + id) || "null"); sortBy[id] = s && s.k && s.k !== "n" && s.k !== "fl" && s.k !== "est" && (s.dir === 1 || s.dir === -1) ? s : RANK0(); } catch (e) { sortBy[id] = RANK0(); } });
  function setSort(id, s) {
    if (s) sortBy[id] = s; else if (RANKED.includes(id)) sortBy[id] = RANK0(); else delete sortBy[id];
    if (RANKED.includes(id)) try { localStorage.setItem("tmRank-" + id, JSON.stringify(sortBy[id])); } catch (e) {}
  }
  // Highest first (dir -1) or lowest first; equal values by v2; a dash (-1) is always last.
  const none = (c) => c.v === -1;
  const cmpCells = (x, y, dir) => (typeof x.v === "string" ? x.v.localeCompare(y.v) * dir || (y.v2 || 0) - (x.v2 || 0) : none(x) !== none(y) ? none(x) - none(y) : ((x.v - y.v) || ((x.v2 || 0) - (y.v2 || 0))) * dir);
  // The # column: the place from the best, whichever way the list is turned; only a real tie shares a place.
  // Names, the number of tasks and "Late, open" (more isn't better) are just counted from the top.
  function number(rows, s) {
    rows.forEach((r, i) => {
      const c = r.cells[s.k], plain = typeof c.v === "string" || s.k === "late" || s.k === "n";
      const n = plain ? i + 1 : none(c) ? 0 : 1 + rows.filter((o) => cmpCells(o.cells[s.k], c, -1) < 0).length;
      r.cells.no = { v: n, t: n ? String(n) : "", h: n ? '<span class="td-no' + (!plain && n <= 3 ? " top" : "") + '">' + (!plain && n <= 3 && r.cls !== "grp" ? medal(n) : n) + "</span>" : '<span class="ip-meta">—</span>' };
    });
  }
  // Gold, silver and bronze for the first three places.
  const medal = (n) => '<svg class="td-medal m' + n + '" viewBox="0 0 28 34" role="img" aria-label="Place ' + n + '"><path class="r1" d="M6 0h7l4 13h-7z"/><path class="r2" d="M22 0h-7l-4 13h7z"/><circle cx="14" cy="21" r="12"/><circle class="in" cx="14" cy="21" r="9"/><text x="14" y="25.5" text-anchor="middle">' + n + "</text></svg>";
  // The gap in words, so nobody has to guess what was compared with what.
  const gapSay = (x, g) => (g.by == null ? hrs(g.planned) + " planned" : hrs(g.planned) + " planned in all, " + hrs(g.by) + " of it for the days counted so far") + (g.full - g.planned >= 6e4 ? " (without " + hrs(g.full - g.planned) + " that others worked on shared tasks)" : "") + ", " + hrs(x.tracked) + " tracked: a gap of " + hrs(g.ms);
  // The parts of the score as little bars, as wide as each part counts.
  const scoreBar = (s) => '<span class="td-sb" aria-hidden="true">' + SCORE.map(([, w], i) => '<i style="flex:' + w + '"' + (s.got[i] == null ? ' class="no"' : "") + '><i style="width:' + Math.round((s.got[i] || 0) * 100) + '%"></i></i>').join("") + "</span>";
  // A short burst over the first three, once a day for the same three in the same order: 24 dots moved by the graphics
  // card for under two seconds, then removed. Nothing keeps running, and it is off with Celebrations or reduced motion.
  let cheered = "", cheerOn = false;
  try { chrome.storage.local.get("settings").then((g) => { cheerOn = !(g.settings && g.settings.celebrations === false); }).catch(() => {}); } catch (e) {}
  function podCheer() {
    const pod = host.querySelector(".pod"); if (!pod || !cheerOn || busy || !data || document.hidden) return;
    const id = [new Date().toDateString(), period, ...[...pod.querySelectorAll(".pod-c")].map((c) => c.dataset.rankp + ":" + (/ g(\d)/.exec(c.className) || [])[1])].join("|");
    if (cheered === id) return;
    const r = pod.getBoundingClientRect(); if (!r.width || r.bottom < 0 || r.top > innerHeight) return; // not in sight yet: when it is
    cheered = id;
    let last = {}; try { last = JSON.parse(localStorage.getItem("podCheerDay") || "{}") || {}; } catch (e) {}
    if (last[period] === id) return;
    last[period] = id; try { localStorage.setItem("podCheerDay", JSON.stringify(last)); } catch (e) {}
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const box = document.createElement("div"); box.setAttribute("aria-hidden", "true"); box.style.cssText = "position:fixed;inset:0;pointer-events:none;overflow:hidden;z-index:50;contain:strict";
    const col = ["#f5b301", "#aab4c4", "#cd7f32", "#6366f1", "#16a34a", "#ec4899"];
    [...pod.querySelectorAll(".pod-c")].forEach((c, n) => { const b = c.getBoundingClientRect(), x = b.left + b.width / 2, y = b.top + 46;
      for (let i = 0; i < 8; i++) { const d = document.createElement("i"), a = Math.PI * (1.1 + 0.8 * (i / 7)), go = 90 + (i * 37 % 60);
        d.style.cssText = "position:absolute;left:" + x + "px;top:" + y + "px;width:7px;height:" + (i % 2 ? 7 : 11) + "px;border-radius:" + (i % 2 ? "50%" : "2px") + ";opacity:0;background:" + col[(i + n) % col.length];
        d.animate([{ transform: "translate(0,0)", opacity: 1 }, { transform: "translate(" + Math.cos(a) * go + "px," + Math.sin(a) * go + "px) rotate(160deg)", opacity: 1, offset: .3, easing: "ease-in-out" }, { transform: "translate(" + Math.cos(a) * go * 1.15 + "px," + (Math.sin(a) * go + 70) + "px) rotate(300deg)", opacity: 1, offset: .75 }, { transform: "translate(" + Math.cos(a) * go * 1.25 + "px," + (Math.sin(a) * go + 130) + "px) rotate(420deg)", opacity: 0 }], { duration: 4500, delay: 500 + n * 350 });
        box.append(d); } });
    document.body.append(box); setTimeout(() => box.remove(), 6000);
  }
  function podiumHtml(rows, s) {
    const top = rows.filter((r) => r.pp && r.cells.no.v && r.cells.no.v <= 3).slice(0, 3), rk = RANKS.find((x) => x[0] === s.k);
    if (top.length < 3 || !rk || s.dir > 0) return "";
    return '<div class="pod">' + top.map((r, i) => { const pp = r.pp, sc = scoreOf(pp), gp = gapOf(pp), nm = pName(pp), c = r.cells;
      return '<button type="button" class="pod-c p' + (i + 1) + " g" + c.no.v + (rankOpen === String(pp.uid) ? " on" : "") + '" style="--tc:' + r.tc + '" data-rankp="' + esc(pp.uid) + '" aria-expanded="' + (rankOpen === String(pp.uid)) + '" title="Show ' + esc(nm) + '’s tasks">' + medal(c.no.v) + '<span class="pod-av">' + pic(pp.uid, nm) + "</span>" +
        '<span class="pod-n">' + esc(nm) + '</span><span class="tm-tn"><i></i>' + esc([r.team, ...rolesOf(pp.uid)].join(" · ")) + '</span><span class="pod-v"><b>' + esc(c[s.k].t) + "</b> " + (s.k === "score" ? "of 100" : s.k === "p" ? "done" : esc(rk[1].toLowerCase())) + "</span>" + scoreBar(sc) +
        '<span class="pod-s"><span><b>' + pp.done + "/" + pp.due + "</b> done</span><span><b>" + (pp.done ? pct(pp.onTime, pp.done) + "%" : "—") + "</b> on time</span>" + (pp.trackedKnown ? "<span><b>" + hrs(pp.tracked) + "</b> tracked</span>" : "") + (gp.ms != null ? '<span class="pod-g" title="' + esc(gapSay(pp, gp) + ". With equal scores, the smaller gap is ahead") + '"><b>' + hrs(gp.ms) + "</b> gap</span>" : "") + "</span></button>"; }).join("") + "</div>";
  }
  // By team, as cards next to each other: the team's place and numbers, then its people ranked. rows: a team row, its people, the next team row...
  function teamCards(rows, s) {
    const k = RANKS.some((x) => x[0] === s.k) ? s.k : "score", unit = { score: "of 100", p: "done", on: "on time", tr: "tracked", done: "done" }[k], val = (r) => r.cells[k].t || "—", st = (r, c, l) => (r.cells[c].t ? "<span><b>" + esc(r.cells[c].t) + "</b> " + l + "</span>" : "");
    const teams = []; rows.forEach((r) => { if (r.cls === "grp") teams.push({ h: r, l: [] }); else if (teams.length) teams[teams.length - 1].l.push(r); });
    const open = rows.find((r) => r.under);
    return '<div class="tc-g">' + teams.map(({ h, l }) => '<article class="tc" style="--tc:' + h.tc + '"><header>' + (h.cells.no.v ? '<span class="tc-no" title="Place ' + h.cells.no.v + '">' + h.cells.no.v + "</span>" : "") + '<div class="tc-t">' + h.cells.name.h + h.cells.team.h + '</div><span class="tc-v"><b>' + esc(val(h)) + "</b> " + unit + "</span></header>" + (h.x && scoreOf(h.x).v >= 0 ? scoreBar(scoreOf(h.x)) : "") +
      '<div class="tc-s"><span><b>' + h.x.done + "/" + h.x.due + "</b> done</span>" + st(h, "on", "on time") + st(h, "tr", "tracked") + (h.x.late ? '<span class="c-bad"><b>' + h.x.late + "</b> late</span>" : "") + "</div><ol>" +
      l.map((r) => { const pp = r.pp, nm = pName(pp), n = r.cells.no.v, on = rankOpen === String(pp.uid), sc = scoreOf(pp);
        return '<li><button type="button" class="tc-p' + (/\bme\b/.test(r.cls) ? " me" : "") + (on ? " on" : "") + '" data-rankp="' + esc(pp.uid) + '" aria-expanded="' + on + '" title="Show ' + esc(nm) + '’s tasks"><span class="tc-m">' + (n && n <= 3 ? medal(n) : n || "—") + "</span>" + pic(pp.uid, nm) + '<span class="tc-n"><b>' + esc(nm) + (/\bme\b/.test(r.cls) ? '<span class="td-you">You</span>' : "") + "</b><small>" + esc(rolesOf(pp.uid).map((r) => r + " · ").join("")) + (pp.due ? pp.done + "/" + pp.due + " done" : "no tasks") + (pp.trackedKnown ? " · " + hrs(pp.tracked) + " tracked" : "") + (pp.late ? ' · <em class="c-bad">' + pp.late + " late</em>" : "") + "</small>" + (sc.v < 0 ? "" : scoreBar(sc)) + '</span><span class="tc-x">' + esc(val(r)) + "</span></button></li>"; }).join("") + "</ol></article>").join("") + "</div>" + (open ? '<div class="tc-u" style="--tc:' + open.tc + '">' + open.under + "</div>" : "");
  }
  // 💡 Why this order?: one person (or team) next to the one they are compared with, in bars. whyAt = { id, k: who }.
  let whyAt = null;
  const whyKey = (r) => String((r.pp && r.pp.uid) || (r.x && r.x.id) || "");
  function whyHtml(id, rows) {
    const l = rows.filter((r) => r.cells.no.v && (r.pp || r.x)).sort((a, b) => a.cells.no.v - b.cells.no.v); if (!l.length) return "";
    const at = Math.max(0, l.findIndex((r) => whyKey(r) === whyAt.k)), A = l[at], B = l[at ? at - 1 : 1], nm = (r) => r.cells.name.t, X = (r) => r.pp || r.x, first = !at;
    const chips = '<div class="wy-l" role="group" aria-label="Whose place">' + l.map((r) => '<button type="button" data-whyp="' + esc(whyKey(r)) + '" class="' + (r === A ? "on" : "") + '" aria-pressed="' + (r === A) + '" style="--tc:' + r.tc + '"><i>' + r.cells.no.v + "</i>" + esc(nm(r)) + "</button>").join("") + "</div>";
    const done = (h) => '<div class="wy" id="td-why"><div class="wy-h"><b>Why this order?</b><span class="ip-meta">Pick anyone to see what put them there.</span><button type="button" class="ip-btn sm" data-why="' + id + '">✕ Close</button></div>' + chips + h + "</div>";
    if (!B) return done("");
    const up = first ? A : B, dn = first ? B : A, w = whyOver(X(up), X(dn)), ga = gapOf(X(A)), gb = gapOf(X(B)), sa = scoreOf(X(A)).v, sb = scoreOf(X(B)).v, n1 = (v) => String(Math.round(v * 10) / 10);
    const said = { score: "has the higher score" + (w.part ? ", mostly from " + w.part.toLowerCase() : ""), target: "planned and tracked the full target", gap: "has the smaller gap between planned and tracked", close: "came closer to the full target and to their plan", same: "" }[w.by];
    const say = w.by === "same" ? "<b>" + esc(nm(A)) + "</b> and <b>" + esc(nm(B)) + "</b> are exactly equal, so they share place " + A.cells.no.v + "." : "<b>" + esc(nm(up)) + "</b> is ahead of <b>" + esc(nm(dn)) + "</b>: " + (w.by === "score" ? "" : "the same score, but ") + esc(nm(up)) + " " + esc(said) + ".";
    const bar = (cls, v, of, txt) => '<span class="wy-b ' + cls + '"><i><i style="width:' + Math.max(0, Math.min(100, of ? v / of * 100 : 0)) + '%"></i></i><em>' + txt + "</em></span>";
    const pa = pointsOf(X(A)), pb = pointsOf(X(B)), pts = (cls, p) => (p.v == null ? '<span class="wy-b ' + cls + ' no"><i></i><em>not counted</em></span>' : bar(cls, p.v, p.of, "<b>" + n1(p.v) + "</b> of " + n1(p.of)));
    const step = (n, t, on, h) => '<div class="wy-s' + (on ? " on" : "") + '"><p><i>' + n + "</i><b>" + t + "</b>" + (on ? "<em>decides</em>" : "") + "</p>" + h + "</div>";
    const mark = (r, g) => { const x = X(r), li = (ok, t) => '<li class="' + (ok ? "ok" : "bad") + '">' + (ok ? "✓ " : "✕ ") + t + "</li>"; return '<div class="wy-c"><small>' + esc(nm(r)) + "</small>" + (g.ms == null ? '<ul><li class="bad">Tracked time not visible</li></ul>' : "<ul>" + li(g.okP, "Planned <b>" + hrs(g.full) + "</b> of " + hrs(x.plan)) + li(g.okT, "Tracked <b>" + hrs(x.tracked) + "</b> of " + hrs(x.target)) + "</ul>") + "</div>"; };
    const most = Math.max(...[[A, ga], [B, gb]].flatMap(([r, g]) => (g.ms == null ? [0] : [g.by == null ? g.planned : g.by, X(r).tracked || 0])), 1);
    const gap = (r, g, cls) => '<div class="wy-c"><small>' + esc(nm(r)) + "</small>" + (g.ms == null ? "" : bar(cls + " pl", g.by == null ? g.planned : g.by, most, "<b>" + hrs(g.by == null ? g.planned : g.by) + "</b> planned" + (g.by == null ? "" : " so far") + (g.full - g.planned >= 6e4 ? " <small>without " + hrs(g.full - g.planned) + " others worked on shared tasks</small>" : "")) + bar(cls, X(r).tracked || 0, most, "<b>" + hrs(X(r).tracked) + "</b> tracked") + '<span class="wy-g">Gap <b>' + hrs(g.ms) + "</b></span>") + "</div>";
    return done('<p class="wy-say" role="status">' + say + '</p><div class="wy-k" style="--tc:' + A.tc + '"><span><i class="a"></i>' + esc(nm(A)) + '</span><span><i class="b"></i>' + esc(nm(B)) + "</span></div>" +
      '<div class="wy-g3" style="--tc:' + A.tc + '">' + step(1, "Score", w.by === "score", '<div class="wy-t"><b>' + sa + '</b><span>of 100</span><b class="b">' + sb + "</b></div>" + pa.map((p, i) => '<div class="wy-p"><small>' + p.n + "</small>" + pts("a", p) + pts("b", pb[i]) + "</div>").join("")) +
      (sa !== sb ? "" : step(2, "Same score: was the full target reached?", w.by === "target" || w.by === "close", '<div class="wy-2">' + mark(A, ga) + mark(B, gb) + "</div>") + step(3, "Still equal: the smaller gap wins", w.by === "gap", '<div class="wy-2">' + gap(A, ga, "a") + gap(B, gb, "b") + "</div>")) + "</div>" +
      '<p class="ip-meta">The target is about 7h a day. Leave, half days, holidays, and days after finishing the week early lower it. Estimates never change the score itself.</p>');
  }
  // Compare, People and Projects: every team in one sortable table. An In-house team follows its own team.
  function allHtml(view, all) {
    const list = all.filter((t) => !ihParent(t, all)).flatMap((t) => [t].concat(all.filter((k) => { const p = ihParent(k, all); return p && p.id === t.id; })));
    const share = (d, n) => ({ v: n ? d / n : -1, t: n ? pct(d, n) + "%" : "", h: n ? "<b>" + pct(d, n) + "%</b>" : '<span class="ip-meta">—</span>' });
    const time = (v, ok, of) => ({ v: ok ? v : -1, t: ok ? hrs(v) : "", h: ok ? hrs(v) + (of ? ' <span class="ip-meta">of ' + hrs(of) + "</span>" : "") : '<span class="ip-meta">—</span>' });
    const txt = (v, h) => ({ v, t: v, h: h || esc(v) });
    const team = (t) => txt(t.name, '<span class="tm-tn"><i></i>' + esc(t.name) + "</span>");
    const link = (attrs, inner, tip) => '<button type="button" class="td-link" ' + attrs + ' title="' + esc(tip) + '">' + inner + "</button>";
    const planCell = (x, some) => { const c = time(x.est + (x.extra || 0), some, x.plan); return { ...c, v2: x.estDone, h: x.extra ? '<span title="' + esc(hrs(x.est) + " estimated for tasks + " + hrs(x.extra) + " spent on the Extra Task") + '">' + c.h + "</span>" : c.h }; };
    // The numbers of a person or a team, the same columns for both; v2 settles equal values.
    const nums = (x) => { const s = scoreOf(x), gp = gapOf(x), sv = s.v < 0 ? s.v : s.v + gp.tie, some = x.due ? 1 : 0;
      if (s.v >= 0 && gp.ms != null) s.tip += " · Equal scores: " + (gp.reached ? "planned and tracked the full target" : "under the target in planned or tracked hours") + ", " + gapSay(x, gp);
      return { score: { v: s.v, v2: gp.tie, t: s.v < 0 ? "" : String(s.v), h: s.v < 0 ? '<span class="ip-meta" title="' + esc(s.tip) + '">—</span>' : '<span class="td-sc" title="' + esc(s.tip) + '"><b class="td-score">' + s.v + "</b>" + scoreBar(s) + "</span>" },
        n: { ...numCell(x.due), v2: x.done }, done: { v: some ? x.done : -1, v2: some && x.done / x.due, t: String(x.done), h: '<span class="td-mini"><i style="width:' + pct(x.done, x.due) + '%"></i></span>' + x.done },
        p: { ...share(x.done, x.due), v2: sv }, on: { ...onCell(x.onTime, x.done), v2: sv }, fl: { ...onCell(x.fileOk || 0, x.files), v2: sv }, late: numCell(x.late, true), tr: time(x.tracked, x.trackedKnown, x.target), est: planCell(x, some) }; };
    const COLS = [["score", "Overall"], ["n", "Tasks"], ["done", "Done"], ["p", "% done"], ["on", "On time"], ["fl", "File link"], ["late", "Late, open"], ["tr", "Tracked"], ["est", "Planned"]];
    // every number opens what is behind it: { column: where it goes }
    const go = (cells, attrs, to, who) => { for (const k of Object.keys(to)) if (cells[k] && cells[k].v !== -1) cells[k] = { ...cells[k], h: '<button type="button" class="td-link td-go" ' + attrs(to[k][0]) + ' title="' + esc(who + ": " + to[k][1]) + '">' + cells[k].h + "</button>" }; return cells; };
    const goTeam = (t) => go(nums(t), (x) => 'data-drill="' + x + '" data-tid="' + esc(t.id) + '"', { n: ["all", "open the team"], done: ["all", "open the team"], p: ["all", "open the team"], on: ["ontime", "what was finished late"], fl: ["all", "open the team"], late: ["late", "the late tasks"], tr: ["person", "time per person"], est: ["proj", "work per client"] }, t.name);
    const goPerson = (pp) => go(nums(pp), (x) => 'data-rankp="' + esc(pp.uid) + '" data-pcgo="' + x + '"', PCGO, pName(pp));
    const teamLink = (t) => '<span class="tm-tn"><i></i>' + link('data-drill="all" data-tid="' + esc(t.id) + '"', esc(t.name), "Open " + t.name) + "</span>";
    const plain = COLS.filter((c) => c[0] !== "score"), abc = (l) => l.sort((a, b) => a.cells.name.t.localeCompare(b.cells.name.t));
    if (view === "compare" && noRank()) return tableHtml("teamslist", "Teams", "click a team to open it", [["name", "Team"]].concat(plain), abc(list.map((t) => ({ x: t, tc: t.color, cells: { name: txt(t.name, teamLink(t)), ...goTeam(t) } }))));
    if (view === "compare") return tableHtml("allteams", "Teams compared", "click a team to open it", [["no", "#"], ["name", "Team"]].concat(COLS, [["ppl", "People"]]),
      list.map((t) => ({ x: t, tc: t.color, cells: { name: txt(t.name, teamLink(t)), ...goTeam(t), ppl: numCell(t.members.length) } })), { rank: true });
    if (view === "people") {
      const seen = new Set(), rows = [];
      for (const t of list) for (const pp of t.people) { if (seen.has(String(pp.uid))) continue; seen.add(String(pp.uid)); const nm = pName(pp), isOpen = rankOpen === String(pp.uid), me = !!data && String(pp.uid) === String(data.me);
        rows.push({ pp, team: t.name, tc: t.color, cls: (me ? "me" : "") + (isOpen ? " sel" : ""), under: isOpen ? '<div id="tm-rankcard">' + personCard(t, pp, cardCtx(t), 'data-rankp=""', true) + "</div>" : "",
          cells: { name: txt(nm, link('data-rankp="' + esc(pp.uid) + '" aria-expanded="' + isOpen + '"', '<i class="td-chev" aria-hidden="true">▸</i>' + pic(pp.uid, nm) + esc(nm) + (me ? '<span class="td-you">You</span>' : ""), "Show " + nm + "’s tasks here")), team: { ...((c) => ({ ...c, h: c.h + (rolesOf(pp.uid).length ? ' <span class="ip-meta">' + esc(rolesOf(pp.uid).join(", ")) + "</span>" : "") }))(team(t)), v2: scoreOf(pp).v + gapOf(pp).tie }, ...goPerson(pp) }, g: t.id }); }
      if (noRank()) return tableHtml("peoplelist", "Everyone", "each person's own tasks · click a name for their tasks", [["name", "Person"], ["team", "Team"]].concat(plain), abc(rows));
      const heads = byTeam ? list.filter((t) => rows.some((r) => r.g === t.id)).map((t) => ({ x: t, tc: t.color, cls: "grp", g: t.id, cells: { name: txt(t.name, teamLink(t)), team: txt(t.name, '<span class="ip-meta">' + t.members.length + (t.members.length === 1 ? " person" : " people") + "</span>"), ...goTeam(t) } })) : null;
      return tableHtml("allpeople", "Everyone", "each person's own tasks · click a name for their tasks" + (data && data.board ? " · same for everyone, counted " + new Date(data.board.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : ""), [["no", "#"], ["name", "Person"], ["team", "Team"]].concat(COLS), rows, { rank: true, heads, podium: !byTeam });
    }
    return tableHtml("allprojects", "Every project", "late work first · click a project for its tasks, or a heading to sort", [["name", "Project"], ["team", "Team"], ["done", "Done"], ["p", "%"], ["on", "On time"], ["late", "Late, open"], ["left", "Still to do"], ["est", "Work done"]],
      list.flatMap((t) => t.projects.map((pj) => ({ t, pj }))).sort((x, y) => y.pj.late - x.pj.late || y.pj.due - x.pj.due).map(({ t, pj }) => ({ tc: t.color, cls: pj.found ? "" : "nf", cells: { name: txt(pj.name, pj.found ? link('data-clientp="' + esc(pj.name) + '" data-drill="proj" data-tid="' + esc(t.id) + '"', esc(pj.name), "Show " + pj.name + "’s tasks") : '<span title="No ClickUp list with this name">' + esc(pj.name) + "</span>"), team: team(t), done: doneCell(pj.done, pj.due), p: share(pj.done, pj.due), on: onCell(pj.onTime, pj.done), late: numCell(pj.late, true), left: numCell(pj.due - pj.done - pj.late), est: time(pj.estDone, true, pj.est) } })));
  }
  // opt.rank: a # column and the Rank by buttons; opt.heads: one row per team, its people ranked under it.
  function tableHtml(id, title, sub, cols, rows, opt) {
    const o = opt || {}, under = (r) => (r.under ? '<tr class="td-under"' + (r.tc ? ' style="--tc:' + r.tc + '"' : "") + '><td colspan="' + cols.length + '"><div>' + r.under + "</div></td></tr>" : ""), s = o.rank && sortBy[id] && !(rows[0] && rows[0].cells[sortBy[id].k]) ? RANK0() : sortBy[id];
    const order = (l) => (s ? l.slice().sort((a, b) => cmpCells(a.cells[s.k], b.cells[s.k], s.dir)) : l);
    // first click on a heading: names A to Z, numbers highest first
    const first = (k) => (rows[0] && typeof rows[0].cells[k].v === "string" ? 1 : -1);
    rows = order(rows);
    if (o.heads) rows = (() => { const hs = order(o.heads); number(hs, s); return hs.flatMap((hd) => { const l = rows.filter((r) => r.g === hd.g); number(l, s); return [hd].concat(l); }); })();
    else if (o.rank) number(rows, s);
    if (o.split) rows = rows.filter((r) => !r.ext).concat(rows.filter((r) => r.ext));
    const splitAt = o.split ? rows.findIndex((r) => r.ext) : -1;
    const rk = o.rank && RANKS.find((x) => x[0] === s.k), whyOn = rk && s.k === "score" && !o.heads && rows.filter((r) => r.cells.no.v).length > 1;
    const tools = o.rank ? '<div class="td-rank"><span class="ip-meta">Rank by</span><div class="td-rk" role="group" aria-label="Rank by">' + RANKS.map(([k, l, tip]) => '<button type="button" data-rankby="' + id + ":" + k + '" class="' + (s.k === k ? "on" : "") + '" aria-pressed="' + (s.k === k) + '" title="' + esc(tip) + '">' + l + "</button>").join("") + "</div>" +
      (id === "allpeople" ? '<div class="tm-seg td-grp" role="group" aria-label="Show">' + [["all", "Everyone", "One list of everybody"], ["cards", "Team cards", "A card for each team, side by side, with its people ranked"], ["table", "Team table", "The teams under each other, with its people ranked and every column"]].map(([v, l, t]) => { const on = (byTeam ? teamAs : "all") === v; return '<button type="button" data-grp="' + v + '" class="' + (on ? "on" : "") + '" aria-pressed="' + on + '" title="' + t + '">' + l + "</button>"; }).join("") + "</div>" : "") + (whyOn ? '<button type="button" class="td-whyb' + (whyAt && whyAt.id === id ? " on" : "") + '" data-why="' + id + '" aria-expanded="' + !!(whyAt && whyAt.id === id) + '">💡 Why this order?</button>' : "") +
      (rk && s.dir < 0 ? "" : '<p class="ip-meta">' + (rk ? "Turned around: the last place is on top." : esc("Sorted by " + (cols.find((c) => c[0] === s.k) || ["", ""])[1].toLowerCase() + ".")) + "</p>") + "</div>" + (whyOn && whyAt && whyAt.id === id ? whyHtml(id, rows) : "") : "";
    tables[id] = [cols.map((c) => c[1])].concat(rows.map((r) => cols.map((c) => r.cells[c[0]].t)));
    return '<section class="td-sec' + foldCls(id) + '" id="td-' + id + '" data-fold="' + id + '"><div class="td-sh"><h4>' + foldBtn(id, title) + "</h4>" + (sub ? '<span class="ip-meta">' + esc(sub) + "</span>" : "") + '<span class="sp"></span><button type="button" class="ip-btn sm" data-copytab="' + id + '" title="Copy this table (pastes into a sheet)">⧉ Copy</button></div>' + tools + (o.podium ? podiumHtml(rows, s) : "") + (o.tools || "") +
      (o.heads && teamAs === "cards" ? teamCards(rows, s) + "</section>" : '<div class="td-tw"><table class="td-tab' + (o.rank ? " rank" : "") + '"><thead><tr>' + cols.map((c) => (c[0] === "no" ? '<th class="k-no" title="Place">#</th>' : '<th class="k-' + c[0] + (s && s.k === c[0] ? " by" : "") + '" aria-sort="' + (s && s.k === c[0] ? (s.dir > 0 ? "ascending" : "descending") : "none") + '"><button type="button" data-sort="' + id + ":" + c[0] + '" data-first="' + first(c[0]) + '" title="Sort by ' + esc(c[1].toLowerCase()) + '">' + esc(c[1]) + (s && s.k === c[0] ? (s.dir > 0 ? " ▲" : " ▼") : "") + "</button></th>")).join("") + "</tr></thead><tbody>" +
      (rows.length ? "" : '<tr class="td-none"><td colspan="' + cols.length + '">' + esc(o.none || "Nothing to show.") + "</td></tr>") +
      rows.map((r, n) => (n === splitAt ? '<tr class="td-split"><td colspan="' + cols.length + '">' + esc(o.split) + "</td></tr>" : "") + '<tr class="' + (r.cls || "") + '"' + (r.tc ? ' style="--tc:' + r.tc + '"' : "") + ">" + cols.map((c) => '<td class="k-' + c[0] + (o.rank && s.k === c[0] ? " by" : "") + '">' + r.cells[c[0]].h + "</td>").join("") + "</tr>" + under(r)).join("") + "</tbody></table></div></section>");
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
  // everyone: names, tasks and counts come from each user's own key; only other people's tracked time comes from an admin's copy, through the Team hub (trackedKnown)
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
    // Why a task counts the way it does, in words: { time, file, hours }
    const facts = (x, uid) => {
      const wd = (ts) => new Date(ts).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" }), n = (d) => d + (d === 1 ? " day" : " days");
      const until = x.due ? "Due " + h.dd(x.due) + ", so it had until " + wd(weekEnd(x.due) - 1) : "";
      const mate = x.done && doneLateBy(x) && !doneLateBy(x, uid); // shared: a teammate closed it late, this person was in time
      return {
        time: !x.due ? "No due date, so it can't be late" + (x.done && x.closed ? ". Finished " + wd(x.closed) : "") :
          !x.done ? until + (isLate(x, now) ? ". Still open, " + n(h.daysLate(x)) + " late" : ". Still open, not late yet") :
          !x.closed ? until + ". Finished" : mate ? until + (x.last[uid] ? ". They last worked on it " + wd(x.last[uid]) + ", in time; someone else closed it " : ". They tracked no time on it, so it isn't late for them; someone else did the work and closed it ") + wd(x.closed) :
          until + ". Finished " + wd(x.closed) + (doneLateBy(x, uid) ? ", " + n(h.daysLate(x)) + " late" : ", in time"),
        file: !x.done ? "Checked once the task is finished" : x.file === 2 ? "The File: line in the description has no link" : x.file === 1 ? "The File: line has a link" : "No File: line in the description, so it isn't counted",
        hours: (x.est ? hrs(x.est) + " estimated" : "No estimate") + (x.spent ? ", " + hrs(x.spent) + " tracked in total" : ", nothing tracked"),
      };
    };
    const prow = (x, why, uid) => {
      const f = facts(x, uid), late = isLate(x, now), ppl = x.people || [], client = h.projOf(x) || (x.where || [])[0] || "";
      roTasks.set(String(x.id), { id: String(x.id), name: x.name, url: x.url, done: x.done, client, dueDateMs: x.due || 0, estimateMs: x.est || 0, status: x.status,
        assignees: (x.who || []).map((id, k) => ({ id, username: ppl[k] || "" })) });
      const av = ppl.slice(0, 2).map((n, k) => '<span class="av" title="' + esc(n) + '" style="background:hsl(' + hue(n) + ',45%,42%)">' + pic((x.who || [])[k], n) + "</span>").join("") +
        (ppl.length > 2 ? '<span class="av more" title="' + esc(ppl.slice(2).join(", ")) + '">+' + (ppl.length - 2) + "</span>" : "");
      const dueTxt = x.due ? (day(x.due) === day(now) ? "Today" : h.dd(x.due)) : "No due";
      const dueTip = (x.start && x.due && h.dd(x.start) !== h.dd(x.due) ? "Start " + h.dd(x.start) + " · " : "") + (x.due ? "Due " + new Date(x.due).toDateString() : "No due date") +
        (x.done && x.closed ? " · done " + h.dd(x.closed) : late ? " · " + h.daysLate(x) + " days late" : "");
      const open = roOpen.has(String(x.id));
      return '<div class="cu-task cu-ro' + (open ? " ro-open" : "") + '" data-tk="' + esc(x.id) + '">' +
        '<button type="button" class="pcm-chev" data-tdesc="' + esc(x.id) + '" aria-expanded="' + open + '" title="Show the details and description">▶</button>' +
        '<span class="nmwrap">' + (x.done ? '<span class="ro-tick" title="Done">✓</span>' : "") + '<a class="nm" href="' + esc(x.url) + '" target="_blank" rel="noopener" title="' + esc(x.name + " - click for its details, middle-click to open it in ClickUp") + '">' + esc(x.name) + "</a>" +
        (x.status ? '<span class="td-st">' + esc(x.status) + "</span>" : "") +
        '<span class="cu-who">' + av + "</span>" + '<span class="cu-client" title="' + esc(client) + '">' + esc(client) + "</span>" +
        '<span class="cu-due' + (!x.due ? " nodue" : !x.done && late ? " overdue" : !x.done && day(x.due) === day(now) ? " today" : "") + '" title="' + esc(dueTip) + '">' + esc(dueTxt) + "</span></span>" +
        '<span class="estpairs"><span class="est' + (x.est ? "" : " zero") + '" title="Estimate">' + (x.est ? hrs(x.est) : "no est") + "</span></span>" +
        (why && !open ? '<div class="ro-why">' + esc(f[why]) + "</div>" : "") +
        (open ? '<div class="ro-desc"><b>On time:</b> ' + esc(f.time) + "\n<b>File link:</b> " + esc(f.file) + "\n<b>Time:</b> " + esc(f.hours) + "\n\n" + (x.desc ? esc(x.desc) : "Nothing is filled in in the description.") + "</div>" : "") + "</div>";
    };
    const listOf = (list, none, why, uid) => (list.length ? '<div class="td-list td-rolist">' + list.slice().sort((a, b) => (a.due || 0) - (b.due || 0)).slice(0, 200).map((x) => prow(x, why, uid)).join("") + "</div>" : '<p class="ip-meta">' + none + "</p>");
    const grp = (title, list, none, closed, why, uid) => '<details class="td-pg"' + (closed ? "" : " open") + "><summary><b>" + title + '</b> <span class="td-n">' + list.length + "</span></summary>" + listOf(list, none, why, uid) + "</details>";
    return { grp, list: listOf };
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
  // Done against what was due by today (a period that is running): + ahead, - behind.
  function paceOf(tasks, from, to, now) {
    if (now < from || now > to) return null;
    const end = new Date(now); end.setHours(23, 59, 59, 999);
    const due = tasks.filter((x) => x.due && x.due <= end.getTime()).length, done = tasks.filter((x) => x.done).length;
    return { due, done, diff: done - due };
  }
  // The Overview tab: how far the team is, what to do about it, the work per day, who and which client has what left.
  function overHtml(t, r, h) {
    if (!t.tasks.length) return '<div class="ov-box ov-empty"><b>Nothing is due for this team in this period.</b><span class="ip-meta">Pick another period on the Teams page, or add clients with Edit teams.</span></div>';
    const g = glanceData(t.tasks, r.from, r.to, h.now), seePeople = canSeePeople(), known = t.people.concat(t.extPeople), n = t.tasks.length, per = (a, b) => (b ? (a / b) * 100 : 0);
    const kind = (x) => (x.done ? "ok" : isLate(x, h.now) ? "late" : "open"), split = (l) => ["ok", "open", "late"].map((k) => [k, l.filter((x) => kind(x) === k).length]);
    const say = (l) => split(l).filter((s) => s[1]).map((s) => s[1] + " " + ({ ok: "done", open: "still to do", late: "late, still open" })[s[0]]).join(", ") || "nothing due";
    const who = (uid) => { const o = known.find((p) => String(p.uid) === uid); return uid === NONE ? "No one assigned" : o ? pName(o) : ((x) => (x ? x.people[x.who.indexOf(uid)] : ""))(t.tasks.find((x) => x.who.includes(uid))) || "Someone"; };
    const btn = (key, cls, tip, inner) => '<button type="button" class="ov-b ' + cls + (glance === key ? " on" : "") + '" data-glance="' + esc(key) + '" aria-pressed="' + (glance === key) + '" title="' + esc(tip) + '">' + inner + "</button>";
    const go = (attr, cls, tip, inner) => '<button type="button" class="ov-b ' + cls + '" ' + attr + ' title="' + esc(tip) + '">' + inner + "</button>";
    const segs = (l, max, side) => split(l).filter((s) => s[1]).map((s) => '<i class="' + s[0] + '" style="' + side + ":" + per(s[1], max) + '%"></i>').join("");
    const meter = (v, cls) => '<span class="ov-m"><i class="' + (cls || "") + '" style="width:' + Math.min(100, Math.max(0, v)) + '%"></i></span>';
    const faces = (l) => (seePeople ? stack([...l.flatMap(whoOf).reduce((m, p) => m.set(p[0], [p[0], p[1], ((m.get(p[0]) || [])[2] || 0) + 1]), new Map()).values()].sort((a, b) => b[2] - a[2]), 4) : "");
    // 1. the ring: every task once
    let at = 0; const C = 2 * Math.PI * 52;
    const parts = [["ok", h.doneOk.length, "Done on time", "done"], ["dl", h.doneLate.length, "Done late", "ontime"], ["open", h.toDo.length, "Still to do", "todo"], ["late", h.lateOpen.length, "Late, still open", "late"]];
    const ring = '<svg viewBox="0 0 128 128" class="ov-ring" role="img" aria-label="' + esc(parts.map((p) => p[1] + " " + p[2].toLowerCase()).join(", ")) + '"><circle cx="64" cy="64" r="52"/>' + parts.filter((p) => p[1]).map((p) => { const len = (p[1] / n) * C, s = '<circle class="' + p[0] + '" cx="64" cy="64" r="52" stroke-dasharray="' + Math.max(1.5, len - (n === p[1] ? 0 : 2)) + " " + C + '" stroke-dashoffset="' + -at + '" transform="rotate(-90 64 64)"/>'; at += len; return s; }).join("") + "</svg>";
    const pc = paceOf(t.tasks, r.from, r.to, h.now);
    const pace = pc ? '<p class="ov-pace ' + (pc.diff < 0 ? "behind" : "") + '"><b>' + (pc.diff > 0 ? "▲ " + pc.diff + " ahead of plan" : pc.diff < 0 ? "▼ " + -pc.diff + " behind plan" : "✓ Right on plan") + "</b>" + pc.due + (pc.due === 1 ? " was" : " were") + " due by today, " + pc.done + " done</p>" : h.lastDone != null ? '<p class="ov-pace"><b>' + h.lastDone + "%</b>done in the period before</p>" : "";
    const hero = '<div class="ov-box ov-hero"><div class="ov-rw">' + ring + "<span><b>" + pct(t.done, n) + "%</b><small>" + t.done + " of " + n + '</small></span></div><div class="ov-leg">' + parts.map((p) => go('data-jump="' + p[3] + '"', "", "Show these tasks", '<i class="' + p[0] + '"></i><span>' + p[2] + "</span><b>" + p[1] + "</b>")).join("") + pace + "</div></div>";
    const kpi = (label, big, sub, v, cls, b) => b("ov-kpi", '<span class="l">' + label + '</span><b class="v">' + big + "</b>" + meter(v, cls) + "<small>" + sub + "</small>");
    const fOk = g.checked - g.miss.length, fp = pct(fOk, g.checked), tone2 = (v) => (v >= 90 ? "ok" : v >= 70 ? "dl" : "late"), T = seePeople && t.trackedKnown;
    const kpis = '<div class="ov-kpis">' +
      kpi("On time", t.done ? h.on + "%" : "—", t.done ? t.onTime + " of " + t.done + " finished in their due week" : "nothing finished yet", h.on, tone2(h.on), (c, i) => go('data-jump="ontime"', c, "Show what was finished late", i)) +
      kpi("File link added", g.checked ? fp + "%" : "—", g.checked ? fOk + " of " + g.checked + " finished tasks" : "no finished task has a File line yet", g.checked ? fp : 0, tone2(fp), (c, i) => btn("f:", c, "Show the finished tasks without a link", i)) +
      kpi("Tracked", T ? hrs(t.tracked) : "—", !seePeople ? "for admins" : !t.trackedKnown ? "not shared yet" : t.target ? "of " + hrs(t.target) + " expected by today" : t.early ? "all done early, no hours expected" : "no working day yet", T ? pct(t.tracked, t.target) : 0, "", (c, i) => go('data-jump="people"', c, "Show it per person", i)) +
      kpi("Work done", hrs(t.estDone), "of " + hrs(t.est) + " estimated", pct(t.estDone, t.est), "", (c, i) => go('data-jump="proj"', c, "Show it per client", i)) + "</div>";
    // 2. what to work on
    const today = new Date(h.now).toDateString(), open = h.toDo.concat(h.lateOpen), dToday = h.toDo.filter((x) => x.due && new Date(x.due).toDateString() === today), noEst = open.filter((x) => !x.est), alone = open.filter((x) => !x.who.length);
    const avg = h.doneLate.length ? Math.round((h.doneLate.reduce((a, x) => a + h.daysLate(x), 0) / h.doneLate.length) * 10) / 10 : 0;
    const act = (key, tone, list, title, sub) => (!list.length ? "" : btn(key, "ov-act " + tone, "List these tasks", '<b class="n">' + list.length + "</b><span><b>" + title + "</b><small>" + sub + "</small></span>" + faces(list)));
    const acts = [act("w:late", "late", h.lateAll, "late and still open", "finish or re-date these first"), act("w:today", "open", dToday, "due today, still open", hrs(dToday.reduce((a, x) => a + (x.est || 0), 0)) + " estimated"),
      act("w:dl", "dl", h.doneLate, "finished after their week", avg + (avg === 1 ? " day" : " days") + " late on average"), act("w:est", "dl", noEst, "without an estimate", "add one to plan the week"),
      act("f:", "dl", g.miss, "without a File link", "finished: add the link"), act("w:alone", "dl", alone, "with no one assigned", "pick who does it")].filter(Boolean);
    const work = '<h4 class="ov-t">What to work on</h4>' + (acts.length ? '<div class="ov-acts">' + acts.join("") + "</div>" : '<p class="ov-fine">✓ Everything due so far is done, on time and with its File link.</p>') + (h.note ? '<p class="ip-meta">' + esc(h.note) + "</p>" : "");
    // 3. per day, and who has what left
    const topDay = Math.max(1, ...g.days.map((d) => d[1].length)), every = Math.ceil(g.days.length / 8);
    const isNow = (ts) => (g.weekly ? h.now >= ts && h.now < ts + 7 * DAY : new Date(ts).toDateString() === today), label = (ts) => (isNow(ts) && !g.weekly ? "Today" : g.weekly || g.days.length > 7 ? h.dd(ts) : new Date(ts).toLocaleDateString(undefined, { weekday: "short" }) + " " + new Date(ts).getDate());
    const key = '<span class="ov-key"><i class="ok"></i>Done</span><span class="ov-key"><i class="open"></i>Still to do</span>' + (h.lateOpen.length ? '<span class="ov-key"><i class="late"></i>Late</span>' : "");
    const days = '<div class="ov-box ov-chart"><div class="ov-h"><h4>Work per ' + (g.weekly ? "week" : "day") + '</h4><span class="ip-meta">by due date</span><span class="sp"></span>' + key + '</div><div class="ov-days">' +
      g.days.map(([ts, l], i) => { const left = l.filter((x) => !x.done).length; return btn("d:" + ts, "ov-day" + (isNow(ts) ? " now" : ""), (g.weekly ? "Week of " : "") + h.dd(ts) + ": " + say(l), '<span class="c">' + (l.length ? "<b>" + l.length + "</b>" : "") + segs(l, topDay, "height") + "</span><em>" + (i % every && !isNow(ts) ? "" : esc(label(ts))) + "</em>" + (g.days.length > 8 ? "" : "<small>" + (!l.length ? "nothing due" : left ? left + " left" : "all done") + "</small>")); }).join("") + "</div></div>";
    const line = (attr, pre, name, l, tip) => { const left = l.filter((x) => !x.done).length; return { left, n: l.length, h: go(attr, "ov-row", tip + ": " + say(l), pre + '<span class="nm">' + esc(name) + '</span><span class="ov-m">' + segs(l, l.length, "width") + '</span><span class="r">' + (left ? "<b>" + left + "</b> left" : "✓ done") + "</span>") }; };
    const rowsBox = (title, sub, rows, max, pane, all) => '<div class="ov-box"><div class="ov-h"><h4>' + title + '</h4><span class="ip-meta">' + sub + '</span><span class="sp"></span>' + go('data-pane="' + pane + '"', "ov-all", "Open the tab", all + " ›") + "</div>" + (rows.length ? rows.sort((a, b) => b.left - a.left || b.n - a.n).slice(0, max).map((x) => x.h).join("") : '<p class="ip-meta">Nothing here yet.</p>') + "</div>";
    const ppl = seePeople ? rowsBox("Who has work left", "this team", t.people.map((p) => { const l = t.tasks.filter((x) => ofPerson(x, p.uid)); return l.length ? line('data-person="' + esc(p.uid) + '"', pic(p.uid, pName(p)), pName(p), l, pName(p)) : null; }).filter(Boolean), 7, "people", "All people") : "";
    const cli = rowsBox("Clients", "most left first", t.projects.filter((p) => p.found && p.tasks.length).map((p) => line('data-projtasks="' + esc(p.name) + '"', "", p.name, p.tasks, p.name)), 7, "clients", "All clients");
    // 4. statuses and missing links
    const st = '<div class="ov-box"><div class="ov-h"><h4>By status</h4></div><div class="ov-st">' + g.status.map(([s, l]) => btn("s:" + s, "ov-chip", s + ": " + say(l), '<i class="' + kind(l.find((x) => !x.done) || l[0]) + '"></i>' + esc(s) + " <b>" + l.length + "</b>")).join("") + "</div>" +
      (g.miss.length && seePeople ? '<div class="ov-h ov-h2"><h4>No File link, per person</h4><span class="ip-meta">missing of finished</span></div><div class="ov-st">' + g.file.map((f) => btn("f:" + f.uid, "ov-chip", who(f.uid) + ": " + f.miss.length + " of " + f.n + " finished tasks have no link in File", pic(f.uid, who(f.uid)) + esc(who(f.uid)) + " <b>" + f.miss.length + "</b>/" + f.n)).join("") + "</div>" : "") + "</div>";
    const find = (l, k, f) => { const x = l.find((y) => k + (y.uid || y[0]) === glance); return x ? f(x) : null; };
    const picked = ({ "w:late": ["Late and still open", h.lateAll], "w:today": ["Due today, not done yet", dToday], "w:dl": ["Finished after their due week", h.doneLate], "w:est": ["Open without an estimate", noEst], "w:alone": ["Open with no one assigned", alone], "f:": ["Finished without a File link", g.miss] })[glance] ||
      (glance[0] === "d" ? find(g.days, "d:", (d) => [(g.weekly ? "Week of " : "Due ") + h.dd(d[0]), d[1]]) : glance[0] === "s" ? find(g.status, "s:", (s) => ["Status: " + s[0], s[1]]) : glance[0] === "f" ? find(g.file, "f:", (f) => [who(f.uid) + " · finished without a File link", f.miss]) : null);
    const list = picked ? '<div class="ov-box ov-list" role="status">' + go('data-glance="' + esc(glance) + '"', "ov-x", "Close this list", "✕ Close") + roKit(h).grp(esc(picked[0]), picked[1], "No tasks.", false, glance[0] === "f" ? "file" : /^w:(late|dl)$/.test(glance) ? "time" : "") + "</div>" : "";
    // the list opens right under what was clicked
    const up = /^(w:|f:$)/.test(glance), mid = glance[0] === "d";
    return '<div class="ov">' + '<div class="ov-top">' + hero + kpis + "</div>" + work + (up ? list : "") + '<div class="ov-two' + (ppl ? "" : " one") + '">' + days + ppl + "</div>" + (mid ? list : "") + '<div class="ov-two">' + cli + st + "</div>" + (up || mid ? "" : list) + "</div>";
  }
  function personPanel(t, h) {
    const pp = personOpen && t.people.concat(t.extPeople).find((x) => String(x.uid) === personOpen);
    return pp ? '<section class="td-projpanel" id="td-personpanel">' + personCard(t, pp, h, 'data-person=""') + "</section>" : "";
  }
  // What a card needs when no team page is open around it (the People ranking).
  function cardCtx(t) {
    const now = Date.now(), endOf = (x) => weekEnd(x.due);
    return { now, endOf, dd: (ts) => (ts ? new Date(ts).toLocaleDateString(undefined, { month: "short", day: "numeric" }) : ""), daysLate: (x) => Math.max(1, Math.ceil(((x.done ? x.closed : now) - endOf(x)) / DAY)),
      projOf: (x) => { const pj = t.projects.find((p) => (p.tasks || []).some((y) => y.id === x.id)); return pj ? pj.name : (x.where && x.where[0]) || ""; } };
  }
  // One person: picture in a done ring, their numbers, clients, and one list of tasks at a time.
  // A number in a table -> the part of the person's card it opens.
  const PCGO = { n: ["all", "all their tasks"], done: ["all", "all their tasks"], p: ["all", "all their tasks"], left: ["todo", "what is left"], late: ["late", "the late tasks"], on: ["dl", "what was finished late"], fl: ["file", "finished tasks without a File link"], tr: ["time", "every time entry"], est: ["est", "their tasks with an estimate"] };
  const times = new Map(); // a person's time entries, read when asked for: "uid|from|to" -> { at, busy, error, entries }
  let pcTime = false; // the Tracked details are open in the person's card
  const LONG = 10 * H; // one entry longer than any working day: most likely a timer left running
  function timeKey(uid) { const r = periodRange(period, Date.now()); return { k: uid + "|" + r.from + "|" + r.to, from: r.from, to: r.to }; }
  async function loadTimes(uid) {
    const q = timeKey(uid), c = times.get(q.k);
    if (c && (c.busy || (!c.error && Date.now() - c.at < 120000))) return;
    times.set(q.k, { at: Date.now(), busy: true, entries: (c && c.entries) || null }); paint();
    const r = await ask({ type: "TEAM_TIME", userId: uid, from: q.from, to: q.to }, 90000);
    times.set(q.k, r && r.ok ? { at: Date.now(), entries: r.entries || [] } : { at: Date.now(), error: (r && r.error) || "no answer from ClickUp" }); paint();
  }
  function timeHtml(uid, note) {
    const c = times.get(timeKey(uid).k), box = (x) => '<section class="pc-time" aria-label="Tracked time">' + note + '<div class="pc-th">' + x + "</section>", x = '<span class="sp"></span><button type="button" class="ip-btn sm" data-pcgo="time">✕ Close</button></div>';
    if (!c || (c.busy && !c.entries)) return box("<b>Tracked time</b><span class=\"ip-meta\" role=\"status\">Reading the time entries from ClickUp…</span>" + x);
    if (c.error) return box("<b>Tracked time</b><span class=\"ip-meta\" role=\"status\">Couldn't read it: " + esc(c.error) + "</span>" + x);
    const E = c.entries.slice().sort((a, b) => b.start - a.start), sum = (l) => l.reduce((a, e) => a + e.ms, 0), long = E.filter((e) => e.ms > LONG).sort((a, b) => b.ms - a.ms);
    const day = (ts) => new Date(ts).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" }), clock = (ts) => new Date(ts).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    const dur = (ms) => { const m = Math.round(ms / 60000); return (m >= 60 ? Math.floor(m / 60) + "h " : "") + (m % 60 || m < 60 ? (m % 60) + "m" : ""); };
    const span = (e) => clock(e.start) + " – " + (day(e.end) === day(e.start) ? "" : day(e.end) + ", ") + clock(e.end);
    const row = (e, withDay) => '<div class="pc-tr' + (e.ms > LONG ? " long" : "") + '"><span class="pc-tw">' + esc((withDay ? day(e.start) + ", " : "") + span(e)) + "</span>" + (e.taskId ? '<a href="https://app.clickup.com/t/' + encodeURIComponent(e.taskId) + '" target="_blank" rel="noopener" title="Open in ClickUp">' + esc(e.name || "(no name)") + "</a>" : "<span>" + esc(e.name || "No task") + "</span>") + "<b>" + dur(e.ms) + "</b></div>";
    const days = [...E.reduce((m, e) => m.set(day(e.start), (m.get(day(e.start)) || []).concat(e)), new Map())];
    return box("<b>" + dur(sum(E)) + " tracked</b><span class=\"ip-meta\">" + E.length + (E.length === 1 ? " time entry" : " time entries") + " on " + days.length + (days.length === 1 ? " day" : " days") + "</span>" + x +
      (long.length ? '<div class="pc-tl"><b>⚠ ' + long.length + (long.length === 1 ? " entry is" : " entries are") + " longer than 10 hours</b><span>Most likely a timer that was left running. Without " + (long.length === 1 ? "it" : "them") + ": " + (dur(sum(E) - sum(long)) || "0m") + ".</span>" + long.map((e) => row(e, true)).join("") + '<span class="ip-meta">To correct it, open the task in ClickUp and change the entry under Time tracked.</span></div>' : "") +
      (E.length ? '<div class="pc-tds">' + days.map(([d, l]) => '<div class="pc-td"><h5>' + esc(d) + "<b>" + dur(sum(l)) + "</b></h5>" + l.map((e) => row(e)).join("") + "</div>").join("") + "</div>" : '<p class="ip-meta">No time entries in this period.</p>'));
  }
  function personCard(t, pp, h, closeAttr, inRank) {
    const nm = pName(pp), L = t.tasks.filter((x) => ofPerson(x, pp.uid)), n = L.length, now = h.now;
    const dl = L.filter((x) => doneLateBy(x, pp.uid)), lo = L.filter((x) => isLate(x, now)), td = L.filter((x) => !x.done && !isLate(x, now)), ok = L.filter((x) => x.done && !dl.includes(x));
    const est = L.reduce((a, x) => a + (x.est || 0), 0), done = ok.length + dl.length, fl = L.filter((x) => x.file), miss = fl.filter((x) => x.file === 2);
    const tabs = [["all", "All", L], ["late", "Late, open", lo], ["todo", "Still to do", td], ["dl", "Done late", dl], ["file", "No File link", miss], ["ok", "Done on time", ok], ["est", "With an estimate", L.filter((x) => x.est)], ["link", "With a File link", fl.filter((x) => x.file !== 2)]];
    // nothing late or missing behind the number clicked: the good ones instead
    const cur = tabs.find((x) => x[0] === pcTab && x[2].length) || tabs.find((x) => x[0] === { file: "link", dl: "ok" }[pcTab] && x[2].length) || tabs.find((x) => x[0] === "late" && x[2].length) || tabs.find((x) => x[0] === "todo" && x[2].length) || tabs[0];
    const stat = (label, big, sub, v, cls, to, tip) => '<button type="button" class="pc-st' + ((to === "time" ? pcTime : cur[0] === to && pcTab === to) ? " on" : "") + '"' + (to ? ' data-pcgo="' + to + '"' : " disabled") + ' title="' + tip + '"><span>' + label + (to ? " ›" : "") + "</span><b>" + big + "</b>" + (v == null ? "" : '<i class="pc-m"><i class="' + (cls || "") + '" style="width:' + Math.min(100, v) + '%"></i></i>') + "<small>" + sub + "</small></button>";
    const col = (v) => (v >= 90 ? "ok" : v >= 70 ? "dl" : "late"), onP = pct(ok.length, done), fp = pct(fl.length - miss.length, fl.length);
    const cs = [...L.reduce((m, x) => { const k = h.projOf(x) || "Other"; return m.set(k, (m.get(k) || []).concat(x)); }, new Map())].sort((a, b) => b[1].length - a[1].length);
    // How the number clicked is worked out, in one line above its tasks.
    const s = (k, w) => k + " " + w + (k === 1 ? "" : "s"), k = cur[2].length, noLine = done - fl.length, before = cur[2].filter((x) => x.done && x.due && x.due < periodRange(period, now).from).length;
    const older = before ? " " + (before === k ? (k === 1 ? "It was" : "All were") : before + (before === 1 ? " was" : " were")) + " due before this period, but finished in it, so " + (before === 1 ? "it counts" : "they count") + " here." : "";
    const onT = "On time " + onP + "% = " + ok.length + " of " + s(done, "finished task") + " done by the Friday of the week they were due. ";
    const fileT = "File link " + fp + "% = " + (fl.length - miss.length) + " of " + s(fl.length, "finished task") + " with a link in the File: line of the description. ", fileN = noLine > 0 ? " " + s(noLine, "finished task") + (noLine === 1 ? " has" : " have") + " no File: line at all and " + (noLine === 1 ? "isn't" : "aren't") + " counted." : "";
    const basis = !n ? "" : { all: "Done " + pct(done, n) + "% = " + done + " of " + s(n, "task") + " due or finished in this period." + older,
      dl: onT + (k === 1 ? "This one was" : "These " + k + " were") + " finished later." + older, ok: onT + (k === 1 ? "This one was" : "These " + k + " were") + " in time." + older,
      late: (k === 1 ? "This one is" : "These " + k + " are") + " still open after the Friday of the week they were due.", todo: "Still open, and the week they are due isn't over yet.",
      file: fileT + (k === 1 ? "This one has" : "These " + k + " have") + " none." + fileN, link: fileT + (k === 1 ? "This is the one with a link." : "These " + k + " have one.") + fileN,
      est: "Planned " + hrs(est + (pp.extra || 0)) + " = the estimates of " + (k === 1 ? "this task" : "these " + k + " tasks") + (pp.extra ? " (" + hrs(est) + ") + " + hrs(pp.extra) + " tracked on the Extra Task" : "") + "." + (n > k ? " " + s(n - k, "task") + (n - k === 1 ? " has" : " have") + " no estimate." : "") }[cur[0]];
    const timeWhy = '<p class="pc-why">' + esc("Tracked " + hrs(pp.tracked) + " = every time entry below added together." + (pp.target ? " Expected " + hrs(pp.target) + " = " + s(pp.days, "working day") + " so far × " + hrs(pp.target / pp.days) + "; holidays, leave" + (pp.early ? " and " + s(pp.early, "day") + " after finishing early" : "") + " aren't counted." : "")) + "</p>";
    const home = pp.uid === NONE ? null : pp.ext ? teamsNow.find((x) => x.name === pp.home) : t;
    const tags = (home ? '<span class="pc-tag tm" style="--tc:' + home.color + '"><i></i>' + esc(home.name) + "</span>" : pp.uid === NONE ? "" : '<span class="pc-tag">Not on a team</span>') + rolesOf(pp.uid).map((r) => '<span class="pc-tag">' + esc(r) + "</span>").join("");
    const where = n + (n === 1 ? " task" : " tasks") + (pp.uid === NONE ? " in " + t.name + "'s client lists" : pp.ext ? " for " + t.name : "") + " this period";
    return '<div class="pc"><div class="pc-top"><span class="pc-ring" style="--p:' + pct(done, n) + '" title="' + done + " of " + n + ' done">' + pic(pp.uid, nm) + "</span>" +
      '<div class="pc-who"><div class="pc-nm"><b>' + esc(nm) + "</b>" + tags + '</div><div class="pc-nm"><span>' + esc(where) + "</span>" + (n && done === n && !dl.length ? '<em>✓ Everything done, on time</em>' : lo.length ? '<em class="bad">' + lo.length + " late and still open</em>" : td.length ? "<em class=\"left\">" + td.length + " left, nothing late</em>" : "") + "</div></div>" +
      '<div class="pc-act">' + (inRank ? '<button type="button" class="ip-btn sm" data-person="' + esc(pp.uid) + '" data-tid="' + esc(t.id) + '" title="Open the team page at this person">Open in ' + esc(t.name) + " ›</button>" : "") + '<button type="button" class="ip-btn sm" ' + closeAttr + ' title="Close">✕ Close</button></div></div>' +
      '<div class="pc-sts">' + stat("Done", pct(done, n) + "%", done + " of " + n + " tasks", pct(done, n), "", "all", "Show all their tasks") + stat("On time", done ? onP + "%" : "—", done ? ok.length + " of " + done + " finished" : "nothing finished yet", done ? onP : 0, col(onP), dl.length ? "dl" : ok.length ? "ok" : "", dl.length ? "Show what was finished late" : "Show what was finished on time") +
        stat("Tracked", pp.trackedKnown ? hrs(pp.tracked) : "—", pp.trackedKnown ? (pp.target ? "of " + hrs(pp.target) + " expected by today" : pp.early ? "no hours expected" : "this period") + (pp.early ? " · " + pp.early + (pp.early === 1 ? " day" : " days") + " after finishing early not counted" : "") : "not shared yet", pp.trackedKnown && pp.target ? pct(pp.tracked, pp.target) : 0, "", pp.trackedKnown ? "time" : "", "Time the ClickUp timer really ran. Click for every time entry, day by day") + 
        stat("Planned", hrs(est + (pp.extra || 0)), (pp.extra ? hrs(est) + " tasks + " + hrs(pp.extra) + " Extra Task" : "estimated for their tasks") + (pp.plan ? " · guide " + hrs(pp.plan) : ""), pp.plan ? pct(est + (pp.extra || 0), pp.plan) : null, "", est ? "est" : "", "The estimates of their tasks, plus the time spent on their Extra Task. Not part of the score, but its gap to tracked settles equal scores: there, a finished task shared by several people counts only with their own part. Click for the tasks behind it") + stat("File link added", fl.length ? fp + "%" : "—", fl.length ? fl.length - miss.length + " of " + fl.length + " finished tasks" : "no File line yet", fl.length ? fp : 0, col(fp), miss.length ? "file" : fl.length ? "link" : "", miss.length ? "Show the finished tasks without a link" : "Show the tasks with a link") + "</div>" + (pcTime ? timeHtml(String(pp.uid), timeWhy) : "") +
      (cs.length ? '<p class="td-cph">Works on</p><div class="pc-cs">' + cs.map(([k, l]) => { const real = t.projects.some((p) => p.found && p.name === k), dn = l.filter((x) => x.done).length; return '<button type="button" class="pc-c"' + (!real ? " disabled" : inRank ? ' data-clientp="' + esc(k) + '" data-tid="' + esc(t.id) + '"' : ' data-projtasks="' + esc(k) + '"') + ' title="' + esc(k + ": " + dn + " of " + l.length + " done" + (real ? ". Click to open the client" : "")) + '"><span>' + esc(k) + "</span><b>" + dn + "/" + l.length + '</b><i class="pc-m"><i style="width:' + pct(dn, l.length) + '%"></i></i></button>'; }).join("") + "</div>" : "") +
      '<div class="pc-tabs" role="tablist" aria-label="Tasks">' + tabs.filter((x) => (x[2].length && !["est", "link"].includes(x[0])) || x[0] === "all" || x === cur).map((x) => '<button type="button" role="tab" data-pctab="' + x[0] + '" class="' + (x === cur ? "on " : "") + "k-" + x[0] + '" aria-selected="' + (x === cur) + '">' + x[1] + " <b>" + x[2].length + "</b></button>").join("") + "</div>" +
      (basis ? '<p class="pc-why">' + esc(basis) + "</p>" : "") +
      roKit(h).list(cur[2], "No tasks in this period.", { dl: "time", ok: "time", late: "time", file: "file", link: "file" }[cur[0]], String(pp.uid)) + "</div>";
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
          '<div class="ip-meta" title="What\'s Next gives a new task to the person picked here for its department, for this team\'s projects. A team without projects (such as Global) helps out where a team has nobody.">Who does:</div><div class="tm-roles">' + PcmFair.ROLES.map((r) => { const cur = String(t.roles[r] || ""), ids = [...new Set(t.members.concat(((eff().teams.find((x) => x.id === t.id)) || { members: [] }).members, cur || []).map(String))].filter((u) => !t.out.includes(u)); return '<label class="tm-role"><span class="ip-meta">' + r + '</span><select class="tm-in" data-i="' + i + '" data-role="' + r + '"><option value="">nobody</option>' + ids.map((u) => '<option value="' + esc(u) + '"' + (u === cur ? " selected" : "") + ">" + esc(nameOf(u)) + "</option>").join("") + "</select></label>"; }).join("") + "</div>" +
          ((l) => (!l.length ? "" : '<div class="ip-meta" title="Shown on their card and in the lists. New tasks still go to the person picked above.">Everyone else, the role to show:</div><div class="tm-roles fill">' + l.map((u) => '<label class="tm-role"><span class="ip-meta">' + esc(nameOf(u)) + '</span><select class="tm-in" data-i="' + i + '" data-role="@' + esc(u) + '"><option value="">not set</option>' + PcmFair.ROLES.concat("Strategist").map((r) => "<option" + (t.roles["@" + u] === r ? " selected" : "") + ">" + r + "</option>").join("") + "</select></label>").join("") + "</div>"))([...new Set(t.members.concat(((eff().teams.find((x) => x.id === t.id)) || { members: [] }).members).map(String))].filter((u) => !t.out.map(String).includes(u) && !PcmFair.ROLES.some((r) => String(t.roles[r] || "") === u))) +
          '<div class="tm-chips tm-pjs"><span class="ip-meta">Projects:</span>' + t.projects.map((p) => '<span class="tm-chip pj">' + (pausedProject(p, pausedAll, data) ? '<span title="Paused for everyone in Admin › Clients, so it isn\'t shown in Teams. Resume it there and it is back on this team.">⏸ </span>' : "") + esc(p) + '<button type="button" data-i="' + i + '" data-rmj="' + esc(p) + '" aria-label="Remove ' + esc(p) + '">×</button></span>').join("") +
          '<input class="tm-in tm-pin" data-i="' + i + '" data-k="pq" value="' + esc(t.pq || "") + '" placeholder="+ project, Enter" aria-label="Add a project" /></div>' +
          "</div>";
      }).join("") +
      (paste != null ? '<div class="tm-paste"><b>Paste a list</b><span class="ip-meta">One line per team, e.g. <code>Team A: Ann Lee, Bo Park</code> and <code>Projects A: Acme, Zed Heating</code> - or a table copied from a sheet with those headings. It replaces the teams above. <code>Roles A: On-Page = Ann Lee, Content = Bo Park</code> says who does which work; only Roles lines keep the teams as they are. A role named twice: the first person gets its tasks, the next one only shows it.</span><textarea class="tm-in" data-k="paste" rows="7" placeholder="Team A: Ann Lee, Bo Park\nTeam B: Cy Dahl\nProjects A: Acme, Zed Heating">' + esc(paste) + '</textarea><div class="tm-eb"><span class="sp"></span><button type="button" class="ip-btn" data-pastex>Close</button><button type="button" class="ip-btn pri" data-pastego>Use this list</button></div></div>' : "") +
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
    const has = !edit && teams && teams.length;
    let h = '<div class="tm-hd"><div><h2>Teams</h2><p>Weeks run Monday to Friday' + (teams && teams.length ? " · " + (shared.source === "hub" ? "teams set for everyone" + (shared.by ? " by " + esc(shared.by) : "") : "teams kept in this browser") : "") + '</p></div><span class="sp"></span>' +
      (has ? '<div class="tm-sync' + (busy ? " busy" : "") + '"><i aria-hidden="true"></i><span role="status">' + (busy ? (data && data.at ? "Numbers from " + ago(data.at) : "Reading ClickUp…") : data && data.at ? (failed ? "Numbers from " : "Updated ") + ago(data.at) : "Not read yet") + "</span>" + (failed && !busy ? '<span class="c-bad" title="' + esc(failed) + '">· last refresh failed, trying again in 2 min</span>' : "") + (data && data.trackedAt ? '<span class="ip-meta" title="ClickUp shows other people\'s time only to its admins, so it comes from ' + esc(data.trackedBy || "an admin") + '\'s computer through the Team hub">· tracked time ' + ago(data.trackedAt) + "</span>" : "") +
        '<label class="tm-every" title="While this tab is open. Auto picks the pace itself (now every ' + Math.round(everyMs("auto", readMs) / 60000) + ' min): 10 minutes or more, longer when ClickUp answers slowly, so its request limit is left for your own work. 2 min, 10 min and 1 hour stay fixed. Refresh always reads at once.">Update every <select data-every>' +
        [["auto", "Auto"], ["2", "2 min"], ["10", "10 min"], ["60", "1 hour"]].map(([v, l]) => '<option value="' + v + '"' + (v === every ? " selected" : "") + ">" + l + "</option>").join("") + "</select></label>" +
        '<button type="button" class="ip-btn tm-ref' + (busy ? " busy" : Date.now() - freshAt < 4000 ? " ok" : "") + '" data-refresh' + (busy ? ' disabled aria-busy="true"' : "") + ' title="Read the teams\' tasks and tracked time from ClickUp again">' + (busy ? '<i class="tm-spin" aria-hidden="true"></i>Refreshing…' : Date.now() - freshAt < 4000 ? "✓ Updated" : "↻ Refresh") + "</button></div>" : "") +
      (edit || detail || teams.length < 2 ? "" : '<span class="brk"></span><div class="tm-seg tm-cards" role="group" aria-label="How the teams are shown">' + VIEWS.map(([v, l, tip]) => '<button type="button" data-cards="' + v + '" class="' + (cardsView === v ? "on" : "") + '" aria-pressed="' + (cardsView === v) + '" title="' + tip + '">' + l + "</button>").join("") + '</div><span class="sp"></span>') +
      '<div class="tm-seg" role="tablist" aria-label="Period">' + PERIODS.map((p) => '<button type="button" role="tab" data-period="' + p[0] + '" class="' + (p[0] === period ? "on" : "") + '" aria-selected="' + (p[0] === period) + '">' + p[1] + "</button>").join("") + "</div>" +
      (edit || (shared.source === "hub" && !hubAdmin) ? "" : '<button type="button" class="ip-btn" data-edit>✎ Edit teams</button>') + "</div>";
    if (err) h += '<div class="tm-note bad">' + esc(err) + "</div>";
    if (moveMsg && !edit) h += '<div class="tm-note">' + esc(moveMsg) + "</div>";
    if (edit) h += editorHtml();
    else if (!teams.length) h += '<div class="ip-card tm-empty"><h3>No teams yet</h3><p class="ip-meta">Make Team A, Team B, Team C… and tick who is on each. You\'ll then see every team\'s progress side by side.</p><button type="button" class="ip-btn pri" data-edit>+ Create teams</button></div>';
    else h += viewHtml();
    patchHtml(host, h);
    const find = host.querySelector("[data-tkq]"); if (find && find.value !== tkQ) find.value = tkQ;
    host.querySelectorAll(".cu-ro[data-tk]").forEach((r) => { r._cuTask = roTasks.get(r.dataset.tk) || null; });
    podCheer(); readPres();
    if (keep) { const el = host.querySelector('[data-i="' + keep.i + '"][data-k="' + keep.k + '"]'); if (el) { el.focus(); try { el.setSelectionRange(keep.s, keep.s); } catch (e) {} } }
  }

  // Open a team in full; a number clicked on its card jumps to that part.
  // A tile on the team page: open its section and bring it into view.
  // The team page shows one part at a time; a jump opens the part it goes to.
  const PANES = [["over", "Overview"], ["tasks", "Tasks"], ["clients", "Clients"], ["people", "People"], ["traffic", "Search & traffic"]];
  const PANE_OF = { late: "tasks", files: "tasks", ontime: "tasks", todo: "tasks", done: "tasks", proj: "clients", projpanel: "clients", person: "people", people: "people", personpanel: "people" };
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
    const id = { late: "td-late", files: "td-files", proj: "td-proj", person: "td-people", ontime: "td-ontime", todo: "td-todo", personpanel: "td-personpanel", projpanel: "td-projpanel" }[kind];
    const sec = id && host.querySelector("#" + id + " details"); if (sec) sec.open = true;
    const el = (id && host.querySelector("#" + id)) || host.querySelector(".td");
    if (el) el.scrollIntoView({ block: "start", behavior: "smooth" });
  }
  function wire() {
    host.addEventListener("change", (e) => {
      if (edit && e.target.dataset && e.target.dataset.role) { const t = edit[Number(e.target.dataset.i)]; if (e.target.value) t.roles[e.target.dataset.role] = e.target.value; else delete t.roles[e.target.dataset.role]; return paint(); }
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
      if (d.prjx) { prjOpen[d.prjx] = b.getAttribute("aria-expanded") !== "true"; if (!prjOpen[d.prjx] && drill && drill.kind === "proj" && drill.tid === d.prjx) drill = null; return paint(); }
      if (d.extopen) { extOpen[d.extopen] = !extOpen[d.extopen]; try { localStorage.setItem("teamsExtOpen2", JSON.stringify(extOpen)); } catch (x) {} return paint(); }
      if ("back" in d) { const tid = detail && detail.tid; detail = null; personOpen = ""; paint(); const c = tid && host.querySelector('[data-card="' + tid + '"]'); if (c) { c.scrollIntoView({ block: "center" }); c.focus(); } return; }
      if ("refresh" in d) return window.PcmTeams.refresh();
      if (d.pctab) { pcTab = d.pctab; return paint(); }
      // a number: opens that person's card (when it isn't open yet) at what is behind the number
      if (d.pcgo) {
        const uid = d.rankp || d.person || rankOpen && !detail && rankOpen || personOpen, was = d.rankp ? rankOpen === d.rankp : d.person ? personOpen === d.person : true;
        if (d.rankp) rankOpen = d.rankp; else if (d.person) { personOpen = d.person; pane = "people"; }
        if (d.pcgo === "time") { pcTime = was && !d.rankp && !d.person ? !pcTime : true; if (!was) pcTab = ""; if (pcTime) loadTimes(uid); }
        else { pcTab = d.pcgo; if (!was) pcTime = false; }
        paint();
        const el = host.querySelector(d.pcgo === "time" ? ".pc-time" : d.rankp || d.person ? ".pc" : ".pc-tabs"); if (el) el.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "nearest" });
        return;
      }
      if (d.rankp != null) { rankOpen = rankOpen === d.rankp ? "" : d.rankp; pcTab = ""; pcTime = !!rankOpen && b.classList.contains("pod-c") && (sortBy.allpeople || {}).k === "tr"; if (pcTime) loadTimes(rankOpen); paint(); const el = rankOpen && host.querySelector("#tm-rankcard"); if (el) el.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "nearest" }); return; }
      if (d.person != null) {
        pcTab = ""; pcTime = false;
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
      if (d.glance != null) { glance = glance === d.glance ? "" : d.glance; paint(); const l = glance && host.querySelector(".ov-list"); if (l) l.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "nearest" }); return; }
      if (d.goteam) { glance = ""; personOpen = ""; openDetail(d.goteam, "all"); return; }
      if (d.sort) { const [id, k] = d.sort.split(":"), cur = sortBy[id], one = Number(d.first) || 1; setSort(id, !cur || cur.k !== k ? { k, dir: one } : cur.dir === one ? { k, dir: -one } : RANKED.includes(id) ? { k, dir: one } : null); return paint(); }
      if (d.why) { whyAt = whyAt && whyAt.id === d.why ? null : { id: d.why, k: "" }; return paint(); }
      if (d.whyp != null) { whyAt = { ...whyAt, k: d.whyp }; paint(); const f = host.querySelector(".wy-l .on"); if (f) f.focus({ preventScroll: true }); return; }
      if (d.rankby) { const [id, k] = d.rankby.split(":"); setSort(id, { k, dir: -1 }); return paint(); }
      if (d.grp) { byTeam = d.grp !== "all"; if (byTeam) teamAs = d.grp; try { localStorage.setItem("tmByTeam", byTeam ? "1" : ""); localStorage.setItem("tmTeamAs", teamAs); } catch (e2) {} return paint(); }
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
      if ("edit" in d) { edit = JSON.parse(JSON.stringify(teams)).map(norm); settle(edit); if (!edit.length) edit.push(newTeam(0)); saveMsg = ""; moveMsg = ""; return paint(); }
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
        const bad = [], ids = (o) => Object.fromEntries(Object.entries(o || {}).map(([r, w]) => { const also = r[0] === "@", n = also ? r.slice(1) : w, u = resolveName(n, roster()); if (!u) bad.push(n); return !u ? [r, ""] : also ? ["@" + u, w] : [r, u]; }).filter((x) => x[1]));
        if (got[0].only) {
          for (const g of got) { const t = edit.find((x) => key(x.name) === key(g.name)) || edit.find((x) => key(x.name).endsWith(key(g.name))); if (t) t.roles = { ...t.roles, ...ids(g.roles) }; else bad.push("team " + g.name); }
          paste = null; saveMsg = (bad.length ? "Not found: " + bad.join(", ") + " - pick them, then" : "Roles filled in -") + " press Save teams"; return paint();
        }
        edit = got.map((g, n) => norm({ ...newTeam(n), name: g.name, pending: g.names, projects: g.projects, roles: ids(g.roles) }));
        settle(edit); paste = null;
        const miss = edit.reduce((a, t) => a + t.pending.length, 0);
        saveMsg = miss ? miss + " name" + (miss === 1 ? "" : "s") + " not matched (amber) - pick them, then Save" : "All names matched - press Save teams";
        return paint();
      }
      if (d.rm) { edit[i].members = edit[i].members.filter((u) => u !== d.rm); for (const r in edit[i].roles) if (String(edit[i].roles[r]) === d.rm || r === "@" + d.rm) delete edit[i].roles[r]; return paint(); }
      if ("cancel" in d) { edit = null; return paint(); }
      if ("save" in d) {
        saveMsg = hubAdmin ? "Saving to the team hub…" : "Saving…"; paint();
        const r = await persistTeams(edit.map(cleanTeam));
        if (r !== true) { saveMsg = r; paint(); return; }
        edit = null; saveMsg = ""; if (!hubKeepsRoles) moveMsg = "Teams saved. Who does which work stays in this browser until the team hub script is updated.";
        return fetchData(false);
      }
    });
    // Drag a person row onto another team's people, its In-house or its "Not on this team"
    host.addEventListener("dragstart", (e) => {
      const j = e.target.closest && e.target.closest("[data-dragj]");
      if (j) { dragJ = { raw: j.dataset.dragj, from: j.dataset.from }; e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", dragJ.raw); host.classList.add("tm-dragj"); return; }
      const r = e.target.closest && e.target.closest("[data-dragp]"); if (!r) return;
      dragP = { uid: r.dataset.dragp, from: r.dataset.from || "" };
      e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", nameOf(dragP.uid));
      host.classList.add("tm-drag");
    });
    const zoneOf = (e) => (e.target.closest && (dragP ? e.target.closest(".tm-dz") : dragJ ? e.target.closest(".tm-card") : null)) || null;
    const dragOff = () => { dragP = dragJ = null; host.classList.remove("tm-drag", "tm-dragj"); host.querySelectorAll(".over").forEach((z) => z.classList.remove("over")); };
    host.addEventListener("dragend", dragOff);
    host.addEventListener("dragover", (e) => {
      const z = zoneOf(e); if (!z) return;
      e.preventDefault(); e.dataTransfer.dropEffect = "move";
      host.querySelectorAll(".tm-dz.over, .tm-card.over").forEach((o) => { if (o !== z) o.classList.remove("over"); }); z.classList.add("over");
    });
    host.addEventListener("drop", async (e) => {
      const z = zoneOf(e); if (!z) return;
      e.preventDefault(); const d = dragP, j = dragJ; dragOff();
      const next = j ? moveProject(teams, j.raw, j.from, z.dataset.card) : movePerson(teams, d.uid, d.from, z.dataset.tid, z.dataset.drop);
      if (!next) return;
      const to = next.find((x) => String(x.id) === String(j ? z.dataset.card : z.dataset.tid));
      teams = next.map(norm); moveMsg = (j ? j.raw.split("=")[0].trim() + " moved to " : z.dataset.drop === "out" ? nameOf(d.uid) + " taken off " : nameOf(d.uid) + " moved to ") + (to ? to.name : "the team") + (hubAdmin ? " · saving to the team hub…" : " · saving…"); paint();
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
    // Esc (the open card first, then back to all teams) is esc-back.js.
    host.addEventListener("keydown", (e) => {
      const el = e.target;
      if (!edit && (e.key === "Enter" || e.key === " ") && el.dataset && el.dataset.card) { e.preventDefault(); return openDetail(el.dataset.card, "all"); }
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
  #insTeamView .tm-roles { display: grid; grid-template-columns: repeat(auto-fit, minmax(100px, 1fr)); gap: 8px 12px; }
  #insTeamView .tm-roles.fill { grid-template-columns: repeat(auto-fill, minmax(140px, 1fr)); }
  #insTeamView .tm-role { display: grid; gap: 4px; margin: 0; } #insTeamView .tm-role select { width: 100%; margin: 0; }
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
  #insTeamView .td-sec { scroll-margin-top: 130px; } #insTeamView #td-personpanel, #insTeamView .pc { scroll-margin-top: calc(var(--st-toph, 0px) + 120px); } /* below the sticky bars, with the person's row still in view */
  #insTeamView .td-fh { display: flex; align-items: center; gap: 8px; padding: 9px 12px; border-top: 1px solid var(--border); background: color-mix(in srgb, var(--tc) 6%, var(--card)); } #insTeamView .td-fh:first-child { border-top: 0; } #insTeamView .td-fh b { font-weight: 600; font-size: 13px; }
  #insTeamView .td-row { display: grid; grid-template-columns: 18px minmax(0, 1fr) auto; column-gap: 10px; row-gap: 1px; padding: 7px 12px; border-top: 1px solid var(--border); align-items: baseline; }
  #insTeamView .td-row:first-child { border-top: 0; }
  #insTeamView .td-rolist { padding: 0 10px; }
  #insTeamView .td-rolist .cu-task:last-child { border-bottom: 0; }
  /* view only: one short number, so the Time heading sits over it */
  #insTeamView .td-rolist .cu-task .estpairs { width: 60px !important; min-width: 60px !important; } #insTeamView .pcs-sorthead:has(+ .td-rolist) { margin: 10px 0 4px; border-bottom: 0; } #insTeamView .pcs-sorthead:has(+ .td-rolist) .pcs-grip[data-col="time"] { display: none; }
  /* narrow window: the name keeps room and wraps under itself instead of shrinking to a few letters */
  #insTeamView .td-rolist .nmwrap { flex-wrap: wrap; row-gap: 4px; }
  #insTeamView .td-rolist .nmwrap .nm { flex: 1 1 180px; min-width: 180px; }
  #insTeamView .cu-ro .td-st { flex: 0 0 auto; font-size: 10.5px; padding: 0 6px; border-radius: 999px; background: var(--bg2); color: var(--muted); text-transform: capitalize; white-space: nowrap; }
  #insTeamView .cu-ro .ro-tick { color: var(--green); font-weight: 700; margin-right: 4px; }
  #insTeamView .cu-ro .ro-desc, #insTeamView .cu-ro .ro-why { flex-basis: 100%; white-space: pre-wrap; overflow-wrap: anywhere; font-size: 12px; color: var(--muted); padding: 0 0 4px 22px; } #insTeamView .cu-ro .ro-desc b { color: var(--text); }
  #insTeamView .pc-why { margin: 0 0 10px; font-size: 12.5px; color: var(--text); }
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
  #insTeamView .tm-av { position: relative; flex: none; } #insTeamView .tm-on { position: absolute; right: -2px; bottom: -2px; width: 9px; height: 9px; border-radius: 50%; border: 2px solid var(--card); box-sizing: content-box; background: #9ca3af; } #insTeamView .tm-on.on { background: #22c55e; } #insTeamView .tm-faces .tm-on { display: none; } #insTeamView .cu-who .tm-on { width: 6px; height: 6px; } #insTeamView .tm-av img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; border-radius: 50%; background: var(--card); } #insTeamView .tm-av img[hidden] { display: none; }
  #insTeamView .td-who .tm-av.big, #insTeamView .td-sh .tm-av.big { width: 34px; height: 34px; font-size: 12px; margin: 0; } #insTeamView .td-sh .tm-av { display: inline-grid; place-items: center; color: var(--text); background: color-mix(in srgb, var(--tc) 18%, transparent); }
  #insTeamView .tm-faces { display: inline-flex; vertical-align: middle; } #insTeamView .tm-faces .tm-av { display: inline-grid; place-items: center; width: 24px; height: 24px; margin: 0 0 0 -6px; border-radius: 50%; font-size: 9.5px; font-weight: 700; color: var(--text); background: color-mix(in srgb, var(--tc) 22%, var(--card)); box-shadow: 0 0 0 2px var(--card); } #insTeamView .tm-faces .tm-av:first-child { margin-left: 0; } #insTeamView .tm-faces .more { background: var(--bg2, #eee); }
  #insTeamView .cu-who .av { position: relative; } #insTeamView .cu-who .av .tm-av { all: unset; } #insTeamView .cu-who .av .tm-av img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; border-radius: 50%; } #insTeamView .cu-who .av .tm-av img[hidden] { display: none; }
  #insTeamView .ov .tm-av { display: inline-grid; place-items: center; width: 20px; height: 20px; font-size: 8.5px; margin-right: 6px; vertical-align: middle; color: var(--text); background: color-mix(in srgb, var(--tc) 18%, transparent); } #insTeamView .td-cp .tm-av { width: 22px; height: 22px; font-size: 9px; }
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
  /* ---- a team's Overview ---- */
  #insTeamView .ov { display: grid; gap: 12px; } #insTeamView .ov > * { margin: 0; min-width: 0; }
  #insTeamView .ov i.ok { background: var(--green); } #insTeamView .ov i.open { background: #3b82f6; } #insTeamView .ov i.dl { background: var(--amber, #d97706); } #insTeamView .ov i.late { background: var(--red); }
  #insTeamView button.ov-b { all: unset; box-sizing: border-box; cursor: pointer; color: var(--text); border-radius: 8px; transition: background .12s, border-color .12s, box-shadow .12s; }
  #insTeamView button.ov-b:hover { background: color-mix(in srgb, var(--tc) 9%, transparent); } #insTeamView button.ov-b:focus-visible { outline: 2px solid var(--tc); outline-offset: 1px; } #insTeamView button.ov-b.on { background: color-mix(in srgb, var(--tc) 14%, transparent); box-shadow: inset 0 0 0 1.5px var(--tc); }
  #insTeamView .ov-box { border: 1px solid var(--border); border-radius: 14px; background: var(--card); padding: 14px 16px; min-width: 0; } #insTeamView .ov-empty { display: grid; gap: 4px; padding: 28px; text-align: center; }
  #insTeamView .ov h4 { margin: 0; font-size: 14px; } #insTeamView .ov .ov-t { margin-top: 6px; } #insTeamView .ov-h { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 10px; margin-bottom: 8px; } #insTeamView .ov-h .sp { flex: 1; } #insTeamView .ov-h2 { margin-top: 16px; }
  #insTeamView .ov-top { display: grid; grid-template-columns: minmax(380px, 5fr) 6fr; gap: 12px; }
  #insTeamView .ov-hero { display: flex; align-items: center; gap: 20px; background: linear-gradient(135deg, color-mix(in srgb, var(--tc) 13%, var(--card)), var(--card) 70%); border-color: color-mix(in srgb, var(--tc) 30%, var(--border)); }
  #insTeamView .ov-rw { position: relative; width: 156px; flex: none; } #insTeamView .ov-rw > span { position: absolute; inset: 0; display: grid; place-content: center; text-align: center; } #insTeamView .ov-rw b { font-size: 32px; line-height: 1.1; } #insTeamView .ov-rw small { color: var(--muted); font-size: 12.5px; }
  #insTeamView .ov-ring { display: block; width: 100%; } #insTeamView .ov-ring circle { fill: none; stroke-width: 13; stroke: color-mix(in srgb, var(--muted) 16%, transparent); } #insTeamView .ov-ring .ok { stroke: var(--green); } #insTeamView .ov-ring .dl { stroke: var(--amber, #d97706); } #insTeamView .ov-ring .open { stroke: #3b82f6; } #insTeamView .ov-ring .late { stroke: var(--red); }
  #insTeamView .ov-leg { flex: 1; min-width: 0; display: grid; gap: 1px; } #insTeamView .ov-leg button { display: flex; align-items: center; gap: 9px; padding: 5px 8px; font-size: 13px; } #insTeamView .ov-leg button span { flex: 1; } #insTeamView .ov-leg i, #insTeamView .ov-key i, #insTeamView .ov-chip i { width: 9px; height: 9px; border-radius: 3px; flex: none; }
  #insTeamView .ov-pace { margin: 8px 0 0; padding: 8px 8px 0; border-top: 1px solid var(--border); font-size: 12px; color: var(--muted); } #insTeamView .ov-pace b { display: block; font-size: 13.5px; color: var(--green); } #insTeamView .ov-pace.behind b { color: var(--amber, #d97706); }
  #insTeamView .ov-kpis { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; } #insTeamView button.ov-kpi { display: flex; flex-direction: column; justify-content: flex-start; gap: 3px; padding: 12px 16px; border: 1px solid var(--border); border-radius: 14px; background: var(--card); } #insTeamView button.ov-kpi:hover { border-color: var(--tc); background: var(--card); box-shadow: 0 4px 14px rgba(0, 0, 0, .07); }
  #insTeamView .ov-kpi .l, #insTeamView .ov-kpi small { font-size: 12px; color: var(--muted); } #insTeamView .ov-kpi .v { font-size: 24px; line-height: 1.2; }
  #insTeamView .ov-m { display: flex; gap: 2px; height: 7px; border-radius: 99px; overflow: hidden; background: color-mix(in srgb, var(--muted) 16%, transparent); } #insTeamView .ov-m i { display: block; background: var(--tc); min-width: 2px; } #insTeamView .ov-kpi .ov-m { margin: 3px 0; }
  #insTeamView .ov-acts { display: grid; grid-template-columns: repeat(auto-fit, minmax(290px, 1fr)); gap: 10px; } #insTeamView button.ov-act { --c: var(--amber, #d97706); display: flex; align-items: center; gap: 12px; padding: 10px 14px; border: 1px solid var(--border); border-left: 4px solid var(--c); border-radius: 12px; background: var(--card); } #insTeamView .ov-act.late { --c: var(--red); } #insTeamView .ov-act.open { --c: #3b82f6; }
  #insTeamView button.ov-act:hover { border-color: var(--c); background: color-mix(in srgb, var(--c) 6%, var(--card)); } #insTeamView .ov-act .n { font-size: 22px; min-width: 26px; text-align: center; } #insTeamView .ov-act > span:not(.tm-faces) { flex: 1; min-width: 0; display: grid; font-size: 13px; } #insTeamView .ov-act small { color: var(--muted); font-size: 12px; } #insTeamView .ov-fine { padding: 11px 14px; border-radius: 12px; background: color-mix(in srgb, var(--green) 12%, var(--card)); }
  #insTeamView .ov-two { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; align-items: stretch; } #insTeamView .ov-two.one { grid-template-columns: 1fr; } #insTeamView .ov-key { display: inline-flex; align-items: center; gap: 5px; font-size: 12px; color: var(--muted); }
  #insTeamView .ov-chart { display: flex; flex-direction: column; } #insTeamView .ov-days { display: flex; gap: 6px; flex: 1; } #insTeamView button.ov-day { flex: 1 1 0; min-width: 0; padding: 6px 4px; display: flex; flex-direction: column; align-items: center; gap: 4px; } #insTeamView .ov-day.now { background: color-mix(in srgb, var(--tc) 8%, transparent); }
  #insTeamView .ov-day .c { width: 100%; max-width: 64px; flex: 1 0 158px; display: flex; flex-direction: column-reverse; justify-content: flex-start; gap: 2px; border-bottom: 1px solid var(--border); padding-top: 20px; box-sizing: border-box; } #insTeamView .ov-day .c b { order: 9; text-align: center; font-size: 12.5px; flex: none; } #insTeamView .ov-day .c i { display: block; min-height: 3px; border-radius: 3px; flex: 0 1 auto; } #insTeamView .ov-day em { font-style: normal; font-size: 12px; font-weight: 600; white-space: nowrap; height: 17px; } #insTeamView .ov-day small { font-size: 11.5px; color: var(--muted); white-space: nowrap; }
  #insTeamView button.ov-row { display: grid; grid-template-columns: auto minmax(90px, 34%) minmax(0, 1fr) 58px; gap: 10px; align-items: center; width: 100%; padding: 6px 8px; font-size: 13px; } #insTeamView .ov-row > .nm:first-child { grid-column: 1 / 3; } #insTeamView .ov-row .nm { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; } #insTeamView .ov-row .r { text-align: right; font-size: 12px; color: var(--muted); white-space: nowrap; } #insTeamView .ov-row .r b { color: var(--text); font-size: 13.5px; }
  #insTeamView .ov .tm-av { width: 24px; height: 24px; font-size: 9.5px; } #insTeamView button.ov-all { font-size: 12px; font-weight: 600; color: var(--indigo); padding: 2px 7px; }
  #insTeamView .ov-st { display: flex; flex-wrap: wrap; gap: 7px; } #insTeamView button.ov-chip { display: inline-flex; align-items: center; gap: 6px; padding: 5px 11px; border: 1px solid var(--border); border-radius: 99px; font-size: 12.5px; } #insTeamView .ov-chip .tm-av { width: 20px; height: 20px; font-size: 8.5px; margin: 0 0 0 -5px; }
  #insTeamView .ov-list { position: relative; border-color: var(--tc); } #insTeamView button.ov-x { position: absolute; right: 12px; top: 12px; z-index: 1; font-size: 12px; padding: 3px 9px; border: 1px solid var(--border); background: var(--card); }
  @media (max-width: 1080px) { #insTeamView .ov-top, #insTeamView .ov-two { grid-template-columns: minmax(0, 1fr); } }
  @media (max-width: 560px) { #insTeamView .ov-hero { flex-direction: column; align-items: stretch; } #insTeamView .ov-rw { align-self: center; } #insTeamView .ov-acts { grid-template-columns: minmax(0, 1fr); } #insTeamView .ov-day em { font-size: 10.5px; } }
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
  #insTeamView.tm-dragj .tm-card { outline: 2px dashed var(--border); outline-offset: 3px; } #insTeamView.tm-dragj .tm-card.over { outline-color: var(--tc); background: color-mix(in srgb, var(--tc) 8%, var(--card)); }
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
  #insTeamView .td-rk button { font: inherit; font-size: 12px; margin: 0; padding: 5px 12px; border-radius: 999px; border: 1px solid var(--border); background: var(--card); color: var(--text); box-shadow: none; cursor: pointer; }
  #insTeamView .td-rk button:hover, #insTeamView .td-whyb:hover { border-color: var(--indigo); } #insTeamView .td-rk button.on { background: var(--indigo); border-color: var(--indigo); color: #fff; }
  #insTeamView .td-whyb { order: 1; font: inherit; font-size: 12px; font-weight: 600; margin: 0; padding: 5px 12px; border-radius: 8px; border: 1px solid var(--border); background: var(--card); color: var(--text); box-shadow: none; cursor: pointer; } #insTeamView .td-whyb.on { border-color: var(--indigo); box-shadow: inset 0 0 0 1px var(--indigo); } #insTeamView .pod-g { cursor: help; border-bottom: 1px dotted var(--muted); } #insTeamView .td-folded > .wy { display: none; }
  #insTeamView .wy { border: 1px solid var(--border); border-radius: 14px; background: var(--card); padding: 14px 16px; margin: 0 0 16px; } #insTeamView .wy-h { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 10px; } #insTeamView .wy-h > b { font-size: 15px; } #insTeamView .wy-h button { margin: 0 0 0 auto; }
  #insTeamView .wy-l { display: flex; gap: 6px; overflow-x: auto; padding: 10px 2px; } #insTeamView .wy-l button { flex: none; display: inline-flex; align-items: center; gap: 6px; font: inherit; font-size: 12.5px; margin: 0; padding: 4px 11px 4px 4px; border: 1px solid var(--border); border-radius: 99px; background: var(--card); color: var(--text); box-shadow: none; cursor: pointer; } #insTeamView .wy-l i { width: 20px; height: 20px; display: grid; place-items: center; border-radius: 50%; font-style: normal; font-size: 11px; font-weight: 700; background: color-mix(in srgb, var(--tc) 20%, var(--card)); } #insTeamView .wy-l .on { border-color: var(--tc); box-shadow: inset 0 0 0 1px var(--tc); font-weight: 700; }
  #insTeamView .wy-say { margin: 4px 0 10px; font-size: 14.5px; } #insTeamView .wy-k { display: flex; flex-wrap: wrap; gap: 4px 16px; font-size: 12.5px; margin-bottom: 8px; } #insTeamView .wy-k i { display: inline-block; width: 10px; height: 10px; border-radius: 3px; margin-right: 6px; } #insTeamView .wy-k .a { background: var(--tc); } #insTeamView .wy-k .b { background: color-mix(in srgb, var(--muted) 60%, var(--card)); }
  #insTeamView .wy-g3 { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 270px), 1fr)); gap: 10px; margin-bottom: 10px; } #insTeamView .wy-s { border: 1px solid var(--border); border-radius: 12px; padding: 12px 14px; min-width: 0; } #insTeamView .wy-s.on { border-color: #16a34a; box-shadow: inset 0 0 0 1px #16a34a; } #insTeamView .wy-s > p { display: flex; align-items: center; gap: 8px; margin: 0 0 10px; font-size: 13px; } #insTeamView .wy-s > p i { flex: none; width: 20px; height: 20px; display: grid; place-items: center; border-radius: 50%; background: color-mix(in srgb, var(--muted) 18%, var(--card)); font-style: normal; font-size: 11px; font-weight: 700; } #insTeamView .wy-s.on > p i { background: #15803d; color: #fff; } #insTeamView .wy-s > p em { margin-left: auto; font-style: normal; font-size: 11px; font-weight: 700; padding: 2px 8px; border-radius: 99px; background: #15803d; color: #fff; }
  #insTeamView .wy-t { display: flex; align-items: baseline; gap: 10px; } #insTeamView .wy-t b { font-size: 24px; line-height: 1.1; color: var(--text); } #insTeamView .wy-t b.b { color: var(--muted); margin-left: auto; } #insTeamView .wy-t span, #insTeamView .wy small { font-size: 12px; color: var(--muted); } #insTeamView .wy-p { margin-top: 9px; } #insTeamView .wy-b { display: flex; align-items: center; gap: 8px; margin-top: 3px; } #insTeamView .wy-b > i { flex: 1; min-width: 40px; height: 8px; border-radius: 4px; overflow: hidden; background: color-mix(in srgb, var(--muted) 16%, transparent); } #insTeamView .wy-b > i > i { display: block; height: 100%; border-radius: 4px; background: var(--tc); transform-origin: left; animation: wy-in .5s ease-out; } #insTeamView .wy-b.b > i > i { background: color-mix(in srgb, var(--muted) 60%, var(--card)); } #insTeamView .wy-b.pl > i > i { opacity: .45; } #insTeamView .wy-b em { flex: none; min-width: 78px; font-style: normal; font-size: 12px; color: var(--muted); } #insTeamView .wy-b em b { color: var(--text); }
  #insTeamView .wy-2 { display: grid; gap: 12px; } #insTeamView .wy-c small { font-weight: 600; } #insTeamView .wy-c ul { list-style: none; margin: 4px 0 0; padding: 0; display: grid; gap: 3px; font-size: 13px; } #insTeamView .wy-c .ok { color: #15803d; } #insTeamView .wy-c .bad { color: #c2410c; } #insTeamView .wy-g { display: inline-block; margin-top: 5px; font-size: 12.5px; padding: 2px 9px; border-radius: 99px; border: 1px solid var(--border); } @keyframes wy-in { from { transform: scaleX(0); } } @media (prefers-reduced-motion: reduce) { #insTeamView .wy-b > i > i { animation: none; } }
  #insTeamView .td-grp { margin-left: auto; } #insTeamView .td-folded > .tc-g, #insTeamView .td-folded > .tc-u { display: none; }
  #insTeamView .tc-g { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 300px), 1fr)); gap: 14px; align-items: start; margin: 4px 0 14px; } #insTeamView .tc { min-width: 0; border: 1px solid var(--border); border-top: 4px solid var(--tc); border-radius: 14px; background: var(--card); padding: 14px 12px 8px; } #insTeamView .tc header { display: flex; align-items: center; gap: 10px; margin: 0 4px 10px; } #insTeamView .tc-no { flex: none; width: 32px; height: 32px; display: grid; place-items: center; border-radius: 10px; background: var(--tc); color: #fff; font-size: 16px; font-weight: 800; }
  #insTeamView .tc-t { flex: 1; min-width: 0; display: grid; gap: 1px; } #insTeamView .tc-t .tm-tn { font-size: 15px; font-weight: 700; } #insTeamView .tc-t .tm-tn > i { display: none; } #insTeamView .tc-v { flex: none; font-size: 12px; color: var(--muted); } #insTeamView .tc-v b { font-size: 24px; line-height: 1; color: var(--text); } #insTeamView .tc > .td-sb { margin: 0 4px; width: auto; }
  #insTeamView .tc-s { display: flex; flex-wrap: wrap; gap: 2px 14px; margin: 8px 4px 10px; font-size: 12px; color: var(--muted); } #insTeamView .tc-s b { color: var(--text); } #insTeamView .tc ol { list-style: none; margin: 0; padding: 6px 0 0; border-top: 1px solid var(--border); display: grid; gap: 2px; }
  #insTeamView button.tc-p { width: 100%; display: grid; grid-template-columns: 26px 32px minmax(0, 1fr) auto; align-items: center; gap: 9px; margin: 0; padding: 7px 8px 7px 4px; border: 0; border-radius: 10px; background: none; color: var(--text); font: inherit; text-align: left; box-shadow: none; cursor: pointer; } #insTeamView button.tc-p:hover { background: color-mix(in srgb, var(--tc) 8%, transparent); } #insTeamView button.tc-p.me { background: color-mix(in srgb, var(--tc) 13%, transparent); } #insTeamView button.tc-p.on { box-shadow: inset 0 0 0 2px var(--tc); }
  #insTeamView .tc-m { display: grid; place-items: center; font-size: 12.5px; color: var(--muted); } #insTeamView .tc-p .tm-av { width: 32px; height: 32px; margin: 0; display: grid; place-items: center; color: var(--text); background: color-mix(in srgb, var(--tc) 18%, transparent); } #insTeamView .tc-n { min-width: 0; display: grid; gap: 2px; } #insTeamView .tc-n > b { display: flex; align-items: center; gap: 6px; font-size: 13.5px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; } #insTeamView .tc-n small { font-size: 12px; color: var(--muted); } #insTeamView .tc-n em { font-style: normal; } #insTeamView .tc-n .td-sb { height: 4px; margin-top: 2px; } #insTeamView .tc-x { font-size: 16px; font-weight: 700; } #insTeamView .tc-u { margin-bottom: 14px; } #insTeamView .td-folded > .td-rank { display: none; }
  #insTeamView .rank td.k-name .td-link { display: inline-flex; align-items: center; vertical-align: middle; } #insTeamView .rank td { vertical-align: middle; }
  #insTeamView .grp .td-no, #insTeamView .grp .td-no.top { background: var(--tc); color: #fff; border-radius: 7px; font-weight: 800; }
  @media (max-width: 700px) { #insTeamView .td-grp { margin-left: 0; } }
  #insTeamView .tm-all .td-tab tbody tr.grp.grp td { background: color-mix(in srgb, var(--tc) 13%, var(--card)); font-weight: 700; border-top: 2px solid color-mix(in srgb, var(--tc) 45%, var(--card)); }
  #insTeamView .tm-all .td-tab tbody td { background: var(--card); } #insTeamView .tm-all .td-tab tbody tr:nth-child(even) td { background: color-mix(in srgb, var(--bg2, #f6f6f6) 35%, var(--card)); }
  #insTeamView .tm-all .td-tab tbody tr:hover td { background: color-mix(in srgb, var(--tc) 9%, var(--card)); }
  #insTeamView .tm-all .td-link:not(:hover) { border-bottom-color: transparent; }
  #insTeamView .tm-all .td-tab tr.nf td:not(.k-name) { text-decoration: none; }
  #insTeamView .tm-all.tm-wait .td-tab td:not(.k-name) > * { opacity: .25; } #insTeamView .tm-all.tm-wait .td-tab td:not(.k-name) { color: var(--muted); }
  #insTeamView .tm-grid.side { grid-template-columns: repeat(auto-fit, minmax(min(100%, 300px), 1fr)); gap: 18px; }
  #insTeamView .side .tm-card { border-radius: 14px; padding: 18px 18px 14px; gap: 14px; }
  /* One set of columns per card, as wide as its longest number, so the time can't leave the card and only the name gives way. */
  #insTeamView .side .tm-dz { gap: 0; } #insTeamView .side .tm-people { gap: 0; padding: 0; border: 0; margin-top: -8px; }
  #insTeamView .side .tm-p { grid-template-columns: 34px minmax(0, 1fr) auto; gap: 2px 11px; padding: 10px 0; border-radius: 0; } #insTeamView .side .tm-p + .tm-p { box-shadow: 0 -1px 0 color-mix(in srgb, var(--border) 65%, transparent); } #insTeamView .side .tm-p:hover { background: color-mix(in srgb, var(--tc) 7%, transparent); }
  #insTeamView .side .tm-p > .tm-av { grid-area: 1 / 1 / 4 / 2; width: 34px; height: 34px; font-size: 12px; } #insTeamView .side .tm-p > .tm-pn { grid-area: 1 / 2; font-size: 13px; font-weight: 600; } #insTeamView .side .tm-p > .tm-lf { grid-area: 1 / 3 / 3 / 4; } #insTeamView .side .tm-p > small { grid-area: 2 / 2; margin: 0; font-size: 12px; color: var(--muted); display: flex; flex-wrap: wrap; column-gap: 8px; } #insTeamView .tm-p .rl { color: var(--text); } #insTeamView .side .tm-p > .tm-bar { grid-area: 3 / 2 / 4 / -1; height: 4px; margin-top: 5px; }
  #insTeamView button.tm-lf { all: unset; box-sizing: border-box; cursor: pointer; font-size: 12px; font-weight: 700; white-space: nowrap; padding: 2px 8px; border-radius: 99px; color: var(--text); background: color-mix(in srgb, var(--muted) 14%, transparent); } #insTeamView button.tm-lf.ok { color: var(--green); background: none; font-size: 14px; } #insTeamView button.tm-lf.bad { color: var(--red); background: color-mix(in srgb, var(--red) 12%, transparent); } #insTeamView button.tm-lf:focus-visible { outline: 2px solid var(--tc); }
  #insTeamView .side .tm-exth { margin-top: 4px; padding: 9px 6px 5px; font-size: 12px; font-weight: 600; text-transform: none; letter-spacing: 0; } #insTeamView .side .tm-exth .tm-faces { float: right; padding-left: 6px; } #insTeamView .side .tm-exth .tm-av { width: 22px; height: 22px; font-size: 9px; }
  /* one line per number: name, figure, what it is out of - the same columns down the card */
  #insTeamView .side .tm-stats { display: grid; grid-template-columns: minmax(0, 1fr) auto auto; gap: 0; border: 1px solid var(--border); border-radius: 10px; overflow: hidden; }
  #insTeamView .side button.tm-st { display: grid; grid-template-columns: subgrid; grid-column: 1 / -1; align-items: baseline; column-gap: 8px; padding: 8px 12px; background: none; border-radius: 0; } #insTeamView .side .tm-st + .tm-st { border-top: 1px solid var(--border); }
  #insTeamView .side button.tm-st:hover, #insTeamView .side button.tm-st:focus-visible { box-shadow: none; background: color-mix(in srgb, var(--tc) 9%, transparent); }
  #insTeamView .side .tm-st > span { font-size: 12.5px; } #insTeamView .side .tm-st > b { font-size: 15px; text-align: right; } #insTeamView .side .tm-st > em { font-size: 12px; min-width: 62px; }
  #insTeamView .side .tm-sec, #insTeamView .side .tm-tog { display: flex; align-items: baseline; justify-content: space-between; align-self: stretch; margin: 4px 0 -6px; padding: 0; font-size: 12px; color: var(--muted); } #insTeamView .side .tm-sec b, #insTeamView .side .tm-tog b { font-size: 13.5px; font-weight: 700; color: var(--text); } #insTeamView .side .tm-tog span { font-weight: 600; color: var(--indigo); } #insTeamView .side .tm-tog:hover span { text-decoration: underline; }
  #insTeamView .side .tm-prj { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px; }
  #insTeamView .side .tm-pj { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; box-sizing: border-box; width: 100%; max-width: none; margin: 0; font-size: 12.5px; font-weight: 400; text-align: left; padding: 6px 10px; border-radius: 8px; background: color-mix(in srgb, var(--text) 5%, var(--card)); } #insTeamView .side .tm-pj > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; } #insTeamView .side .tm-pj b { flex: none; font-weight: 700; color: var(--text); } #insTeamView .side .tm-pj.ok b { color: var(--green); } #insTeamView .side .tm-pj.late { box-shadow: inset 0 0 0 1px rgba(220,38,38,.45); } #insTeamView .side .tm-pj.late b { color: var(--red); } #insTeamView .side button.tm-pj:hover, #insTeamView .side button.tm-pj.on { box-shadow: inset 0 0 0 1px var(--tc); } #insTeamView .side .tm-pjx { grid-column: 1 / -1; justify-content: center; color: var(--muted); background: none; padding: 3px; font-size: 12px; } #insTeamView .side button.tm-pjx:hover { box-shadow: none; color: var(--text); }
  #insTeamView .side .tm-head h3 { font-size: 16px; } #insTeamView .side .tm-more { align-self: stretch; text-align: center; padding: 8px; border-radius: 9px; box-shadow: inset 0 0 0 1px var(--border); color: var(--text); } #insTeamView .side .tm-more:hover { text-decoration: none; background: color-mix(in srgb, var(--tc) 9%, transparent); }
  #insTeamView .side .tm-dz.empty { display: none; } #insTeamView.tm-drag .side .tm-dz.empty { display: grid; }
  #insTeamView .side .tm-dz > * { grid-column: 1 / -1; }
  /* ---- header, people ranking and the person card ---- */
  #insTeamView .tm-hd { display: flex; flex-wrap: wrap; align-items: center; gap: 10px 14px; margin: 0 0 16px; } #insTeamView .tm-hd > .sp { flex: 1; } #insTeamView .tm-hd > .brk { flex-basis: 100%; height: 0; margin-top: -6px; } #insTeamView .tm-hd .tm-seg { flex-wrap: wrap; } #insTeamView .tm-hd p { margin: 2px 0 0; font-size: 12px; color: var(--muted); }
  #insTeamView .tm-sync { display: inline-flex; align-items: center; gap: 8px; padding: 3px 4px 3px 12px; border: 1px solid var(--border); border-radius: 10px; background: var(--card); font-size: 12px; color: var(--muted); white-space: nowrap; } #insTeamView .tm-sync > i { width: 8px; height: 8px; border-radius: 50%; background: var(--green); } #insTeamView .tm-sync.busy > i { background: var(--amber, #d97706); animation: tmPulse 1s ease-in-out infinite alternate; } @keyframes tmPulse { to { opacity: .3; } }
  #insTeamView .tm-sync .tm-every { padding-left: 8px; border-left: 1px solid var(--border); } #insTeamView .tm-sync .ip-btn { border: 0; background: color-mix(in srgb, var(--indigo) 12%, transparent); color: var(--text); font-weight: 600; }
  #insTeamView .tm-ref { min-width: 118px; justify-content: center; text-align: center; } #insTeamView .tm-ref:active { transform: scale(.96); } #insTeamView .tm-ref.busy, #insTeamView .tm-ref.busy:disabled { background: var(--indigo); color: #fff; opacity: 1; cursor: progress; } #insTeamView .tm-ref.ok { background: var(--green); color: #fff; }
  #insTeamView .tm-spin { display: inline-block; width: 11px; height: 11px; margin-right: 7px; vertical-align: -1px; border: 2px solid rgba(255,255,255,.4); border-top-color: #fff; border-radius: 50%; animation: tdspin .7s linear infinite; }
  @media (prefers-reduced-motion: reduce) { #insTeamView .tm-spin { animation-duration: 2.5s; } }
  #insTeamView .tm-hd .tm-seg { padding: 3px; gap: 2px; border-radius: 10px; background: var(--card); } #insTeamView .tm-hd .tm-seg button { border: 0; border-radius: 7px; font-weight: 600; background: none; } #insTeamView .tm-hd .tm-seg button:hover:not(.on) { color: var(--text); background: var(--bg2, rgba(0,0,0,.05)); } #insTeamView .tm-hd .tm-seg button.on { background: var(--indigo); color: #fff; }
  #insTeamView .td-medal { display: inline-block; width: 26px; height: 32px; vertical-align: middle; flex: none; } #insTeamView .td-medal .r1 { fill: #4f6bed; } #insTeamView .td-medal .r2 { fill: #e0475b; } #insTeamView .td-medal .in { fill: none; stroke: rgba(255,255,255,.65); stroke-width: 1.4; } #insTeamView .td-medal text { font: 800 13px system-ui, sans-serif; fill: #3a2a05; }
  #insTeamView .m1 circle { fill: #f5b921; } #insTeamView .m2 circle { fill: #b9c2cf; } #insTeamView .m3 circle { fill: #d08a4e; } #insTeamView .rank .td-no.top:has(.td-medal) { background: none; }
  #insTeamView .td-sb { display: flex; gap: 2px; width: 100%; height: 6px; } #insTeamView .td-sb > i { display: block; min-width: 0; border-radius: 3px; overflow: hidden; background: color-mix(in srgb, var(--muted) 20%, transparent); } #insTeamView .td-sb > i > i { display: block; height: 100%; background: var(--tc); } #insTeamView .td-sb > .no { opacity: .35; }
  #insTeamView td .td-sc { display: flex; align-items: center; gap: 9px; min-width: 116px; } #insTeamView .td-sc .td-score { min-width: 24px; }
  #insTeamView .pod { display: grid; grid-template-columns: 1fr 1.12fr 1fr; gap: 12px; align-items: end; margin: 6px 0 16px; } #insTeamView .pod-c.p1 { order: 2; } #insTeamView .pod-c.p2 { order: 1; } #insTeamView .pod-c.p3 { order: 3; }
  #insTeamView button.pod-c { all: unset; box-sizing: border-box; order: 1; cursor: pointer; position: relative; min-width: 0; display: flex; flex-direction: column; align-items: center; gap: 5px; padding: 18px 16px 14px; border-radius: 16px; border: 1px solid color-mix(in srgb, var(--mc) 55%, var(--border)); background: linear-gradient(180deg, color-mix(in srgb, var(--mc) 22%, var(--card)), var(--card) 62%); color: var(--text); text-align: center; transition: transform .14s, box-shadow .14s; }
  #insTeamView .pod-c.g1 { --mc: #f5b921; } #insTeamView .pod-c.g2 { --mc: #b9c2cf; } #insTeamView .pod-c.g3 { --mc: #d08a4e; } #insTeamView button.pod-c.p1 { padding-top: 26px; padding-bottom: 22px; } #insTeamView button.pod-c.p2 { order: 0; } #insTeamView button.pod-c.p3 { order: 2; }
  #insTeamView button.pod-c:hover { transform: translateY(-3px); box-shadow: 0 10px 24px rgba(0,0,0,.12); } #insTeamView button.pod-c:focus-visible { outline: 2px solid var(--tc); outline-offset: 2px; } #insTeamView button.pod-c.on { box-shadow: 0 0 0 2px var(--tc); }
  #insTeamView .pod-c > .td-medal { position: absolute; left: 14px; top: 0; width: 34px; height: 42px; } #insTeamView .pod-av .tm-av { width: 60px; height: 60px; font-size: 19px; background: var(--tc); color: #fff; box-shadow: 0 0 0 3px var(--card), 0 0 0 6px var(--mc); margin: 4px 0 8px; } #insTeamView .p1 .pod-av .tm-av { width: 78px; height: 78px; font-size: 24px; }
  #insTeamView .pod-n { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 15px; font-weight: 700; } #insTeamView .pod-c .tm-tn { font-size: 12px; color: var(--muted); } #insTeamView .pod-v { font-size: 12px; color: var(--muted); } #insTeamView .pod-v b { font-size: 28px; line-height: 1.15; color: var(--text); } #insTeamView .pod-c .td-sb { max-width: 230px; } #insTeamView .pod-s { display: flex; flex-wrap: wrap; justify-content: center; gap: 2px 14px; margin-top: 5px; font-size: 12px; color: var(--muted); } #insTeamView .pod-s b { color: var(--text); }
  #insTeamView .td-you, #insTeamView .td-link .td-you { margin-left: 7px; padding: 1px 7px; border-radius: 99px; font-size: 10.5px; font-weight: 700; background: var(--tc); color: #fff; } #insTeamView .tm-all .td-tab tbody tr.me td { background: color-mix(in srgb, var(--tc) 12%, var(--card)); } #insTeamView .tm-all .td-tab tbody tr.sel td { background: color-mix(in srgb, var(--tc) 9%, var(--card)); }
  #insTeamView .rank .td-link .td-chev { display: inline-block; font-style: normal; font-size: 10px; color: var(--muted); margin-right: 6px; transition: transform .12s; } #insTeamView .rank .td-link[aria-expanded=true] .td-chev { transform: rotate(90deg); }
  #insTeamView .td-tab tbody .td-under > td { padding: 0; white-space: normal; text-align: left; } #insTeamView .tm-all .td-tw { container-type: inline-size; } #insTeamView .tm-all .td-tab tbody tr.td-under.td-under td { background: color-mix(in srgb, var(--tc) 5%, var(--card)); }
  #insTeamView .pc { padding: 14px 10px 6px; font-weight: 400; } #insTeamView .td-under .td-projpanel { padding: 0; margin: 0; } #insTeamView .pc-top { display: flex; flex-wrap: wrap; align-items: center; gap: 12px 16px; }
  #insTeamView .pc-ring { display: grid; place-items: center; width: 76px; height: 76px; flex: none; border-radius: 50%; background: radial-gradient(closest-side, var(--card) 86%, transparent 87%), conic-gradient(var(--tc) calc(var(--p) * 1%), color-mix(in srgb, var(--muted) 22%, transparent) 0); } #insTeamView .pc-ring .tm-av { width: 60px; height: 60px; font-size: 19px; margin: 0; background: var(--tc); color: #fff; }
  #insTeamView .pc-who { flex: 1; min-width: 180px; display: grid; gap: 7px; } #insTeamView .pc-nm { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; } #insTeamView .pc-nm > .pc-tag { display: inline-flex; align-items: center; gap: 6px; padding: 2px 10px; border: 1px solid var(--border); border-radius: 99px; background: var(--card); color: var(--text); font-size: 12px; font-weight: 600; white-space: nowrap; } #insTeamView .pc-tag.tm i { width: 8px; height: 8px; border-radius: 50%; background: var(--tc); } #insTeamView .pc-who b { font-size: 18px; } #insTeamView .pc-who span { font-size: 12.5px; color: var(--muted); } #insTeamView .pc-who em { font-style: normal; font-size: 12px; font-weight: 600; padding: 2px 10px; border-radius: 99px; color: var(--green); background: color-mix(in srgb, var(--green) 14%, transparent); } #insTeamView .pc-who em.bad { color: var(--red); background: color-mix(in srgb, var(--red) 12%, transparent); } #insTeamView .pc-who em.left { color: var(--text); background: color-mix(in srgb, #3b82f6 16%, transparent); } #insTeamView .pc-act { display: flex; gap: 8px; align-self: flex-start; }
  #insTeamView .pc-st:disabled { cursor: default; } #insTeamView .pc-st:not(:disabled):hover, #insTeamView .pc-st.on { border-color: var(--tc, var(--indigo)); box-shadow: 0 2px 8px rgba(0,0,0,.08); }
  #insTeamView .td-go { font: inherit; color: inherit; text-decoration: none; display: inline-flex; align-items: center; gap: 4px; padding: 3px 5px; margin: -3px -5px; border-radius: 6px; } #insTeamView .td-go:hover { background: color-mix(in srgb, var(--tc, var(--indigo)) 14%, transparent); }
  #insTeamView .pc-time { border: 1px solid var(--border); border-radius: 12px; background: var(--card); padding: 12px 14px; margin: 0 0 14px; } #insTeamView .pc-th { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 10px; } #insTeamView .pc-th > b { font-size: 15px; } #insTeamView .pc-th .sp { flex: 1; }
  #insTeamView .pc-tds { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 420px), 1fr)); gap: 4px 28px; margin-top: 8px; max-height: 420px; overflow: auto; } #insTeamView .pc-td h5 { display: flex; justify-content: space-between; margin: 8px 0 2px; padding-bottom: 4px; border-bottom: 1px solid var(--border); font-size: 13px; }
  #insTeamView .pc-tr { display: grid; grid-template-columns: minmax(130px, auto) minmax(0, 1fr) auto; gap: 10px; align-items: baseline; padding: 4px 0; font-size: 13px; } #insTeamView .pc-tr a { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; } #insTeamView .pc-tw { color: var(--muted); font-size: 12px; } #insTeamView .pc-tr.long b { color: var(--red); }
  #insTeamView .pc-tl { display: grid; gap: 3px; margin-top: 10px; padding: 10px 12px; border: 1px solid color-mix(in srgb, var(--red) 45%, var(--border)); border-radius: 10px; background: color-mix(in srgb, var(--red) 7%, var(--card)); font-size: 13px; } #insTeamView .pc-tl > b { color: var(--red); }
  @media (max-width: 560px) { #insTeamView .pc-tr { grid-template-columns: 1fr auto; } #insTeamView .pc-tr .pc-tw { grid-column: 1 / -1; } }
  #insTeamView .pc-sts { display: grid; grid-template-columns: repeat(auto-fit, minmax(118px, 1fr)); gap: 10px; margin: 14px 0; } #insTeamView .pc-st { font: inherit; color: inherit; text-align: left; cursor: pointer; display: grid; gap: 3px; align-content: start; padding: 10px 13px; border: 1px solid var(--border); border-radius: 12px; background: var(--card); } #insTeamView .pc-st span, #insTeamView .pc-st small { font-size: 12px; color: var(--muted); } #insTeamView .pc-st b { font-size: 20px; line-height: 1.2; }
  #insTeamView .pc-m { display: block; height: 6px; border-radius: 99px; overflow: hidden; background: color-mix(in srgb, var(--muted) 18%, transparent); } #insTeamView .pc-m > i { display: block; height: 100%; border-radius: 99px; background: var(--tc); } #insTeamView .pc-m > i.ok { background: var(--green); } #insTeamView .pc-m > i.dl { background: var(--amber, #d97706); } #insTeamView .pc-m > i.late { background: var(--red); }
  #insTeamView .pc-cs { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 8px; margin: 0 0 14px; } #insTeamView button.pc-c { all: unset; box-sizing: border-box; cursor: pointer; display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 6px 8px; padding: 8px 12px 9px; border: 1px solid var(--border); border-radius: 10px; background: var(--card); color: var(--text); font-size: 12.5px; } #insTeamView .pc-c span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; } #insTeamView .pc-c .pc-m { grid-column: 1 / -1; height: 4px; } #insTeamView button.pc-c:hover:not(:disabled) { border-color: var(--tc); box-shadow: 0 3px 10px rgba(0,0,0,.08); } #insTeamView button.pc-c:disabled { cursor: default; } #insTeamView button.pc-c:focus-visible, #insTeamView .pc-tabs button:focus-visible { outline: 2px solid var(--tc); outline-offset: 1px; }
  #insTeamView .pc-tabs { display: flex; flex-wrap: wrap; gap: 6px; margin: 0 0 10px; } #insTeamView .pc-tabs button { all: unset; box-sizing: border-box; cursor: pointer; padding: 5px 13px; border: 1px solid var(--border); border-radius: 99px; background: var(--card); color: var(--text); font-size: 12.5px; } #insTeamView .pc-tabs button:hover { border-color: var(--tc); } #insTeamView .pc-tabs button.on { border-color: var(--tc); background: color-mix(in srgb, var(--tc) 18%, var(--card)); font-weight: 600; } #insTeamView .pc-tabs .k-late b { color: var(--red); }
  @media (max-width: 560px) { #insTeamView .tm-sync { flex-wrap: wrap; white-space: normal; padding: 8px 12px; } #insTeamView .tm-sync .tm-every { padding-left: 0; border-left: 0; } }
  @media (max-width: 760px) { #insTeamView .pod { grid-template-columns: minmax(0, 1fr); } #insTeamView button.pod-c.p1 { order: -1; } }
  @media (prefers-reduced-motion: reduce) { #insTeamView button.pod-c, #insTeamView .td-chev { transition: none !important; } #insTeamView button.pod-c:hover { transform: none; } #insTeamView .tm-sync.busy > i { animation: none; } }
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
    if (h && h.leave) hubLeave = h.leave;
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
  window.PcmTeams = { teamOfName, teamList, clientKind, loadMine, spark, chg, fmtN, render, refresh: async () => { busy = true; err = ""; if (teams) paint(); /* at once: the team list is read first and can take seconds */ try { await loadTeams(true); } catch (e) {} prevData = null; if (teams && teams.length) await fetchData(true); else { busy = false; paint(); } } };
})();
