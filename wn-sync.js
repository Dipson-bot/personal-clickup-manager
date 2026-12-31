// What's Next <-> ClickUp: a ClickUp task as a row of a client's What's Next tab, the tab read back, and
// what differs between the two. Pure functions only (no chrome, no DOM): loaded as a plain script by the
// options page and the popup, as a side-effect import by the background, and by the tests (module.exports).
// The tab's own sync script (Send? / Edit? / Delete? / Sync?) is never asked to do anything: rows from
// ClickUp carry their ClickUp Task ID, so the script sees them as sent already.
(function (g) {
  "use strict";
  const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  const pad = (n) => String(n).padStart(2, "0");
  const ymd = (d) => d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
  const msYmd = (ms) => (Number(ms) > 0 ? ymd(new Date(Number(ms))) : "");
  // Same key as the hub's wnNorm: "Sent Status" -> "sentstatu", "ClickUp Task ID" -> "clickuptaskid".
  const hkey = (s) => String(s == null ? "" : s).toLowerCase().replace(/[^a-z0-9]/g, "").replace(/s$/, "");
  const title = (s) => String(s || "").trim().toLowerCase().replace(/(^|[\s/-])([a-z])/g, (m, a, b) => a + b.toUpperCase());
  function monday(d) { const x = new Date(d); x.setHours(12, 0, 0, 0); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return x; }
  function weekLabel(mon) {
    const fri = new Date(mon); fri.setDate(fri.getDate() + 4);
    return mon.getMonth() === fri.getMonth() ? MONTHS[mon.getMonth()] + " " + mon.getDate() + " - " + fri.getDate()
      : MONTHS[mon.getMonth()].slice(0, 3) + " " + mon.getDate() + " - " + MONTHS[fri.getMonth()].slice(0, 3) + " " + fri.getDate();
  }
  // The week a task belongs to: its start date's week; else its due date's; else this week.
  // Team rule: a week runs Monday (start) to Friday (end), so a Monday due date is that week's.
  function weekFor(startMs, dueMs, now) {
    let d;
    if (Number(startMs) > 0) d = new Date(Number(startMs));
    else if (Number(dueMs) > 0) d = new Date(Number(dueMs));
    else d = new Date(now || Date.now());
    const mon = monday(d), fri = new Date(mon); fri.setDate(fri.getDate() + 4);
    return { label: weekLabel(mon), start: ymd(mon), due: ymd(fri) };
  }
  function fmtEst(ms) { const m = Math.round((Number(ms) || 0) / 60000); if (!m) return ""; const h = Math.floor(m / 60); return (h ? h + "h" : "") + (m % 60 ? (h ? " " : "") + (m % 60) + "m" : ""); }
  // "1h 30m", "1.5h", "90m", "1:30", "2" (hours) -> ms; "" -> 0; unreadable -> null.
  function parseEst(s) {
    s = String(s == null ? "" : s).trim().toLowerCase(); if (!s) return 0;
    let m;
    if ((m = s.match(/^(\d+):(\d{1,2})$/))) return (Number(m[1]) * 60 + Number(m[2])) * 60000;
    if (/^\d+(\.\d+)?$/.test(s)) return Math.round(Number(s) * 3600000);
    const h = s.match(/(\d+(?:\.\d+)?)\s*h/), mi = s.match(/(\d+)\s*m(?!o)/);
    if (!h && !mi) return null;
    return Math.round(((h ? Number(h[1]) : 0) * 60 + (mi ? Number(mi[1]) : 0)) * 60000);
  }
  // "7 Dec 2026", "Dec 7, 2026", "2026-12-07", "12/7/2026" -> "2026-12-07"; "" -> ""; unreadable -> null.
  function parseDay(s) {
    s = String(s == null ? "" : s).trim(); if (!s) return "";
    let m;
    if ((m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/))) return m[1] + "-" + pad(m[2]) + "-" + pad(m[3]);
    if ((m = s.match(/^(\d{1,2})\s+([A-Za-z]{3,9})\.?,?\s+(\d{4})$/))) { const mi = MONTHS.findIndex((x) => x.slice(0, 3).toLowerCase() === m[2].slice(0, 3).toLowerCase()); return mi < 0 ? null : m[3] + "-" + pad(mi + 1) + "-" + pad(m[1]); }
    if ((m = s.match(/^([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})$/))) { const mi = MONTHS.findIndex((x) => x.slice(0, 3).toLowerCase() === m[1].slice(0, 3).toLowerCase()); return mi < 0 ? null : m[3] + "-" + pad(mi + 1) + "-" + pad(m[2]); }
    if ((m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/))) return m[3] + "-" + pad(m[1]) + "-" + pad(m[2]);
    return null;
  }
  const nameKey = (s) => String(s || "").replace(/\s+/g, " ").trim();
  const people = (s) => (Array.isArray(s) ? s : String(s || "").split(/\s*[,;\n]\s*/)).map((x) => String(x || "").trim().toLowerCase()).filter(Boolean).sort().join(", ");

  // A custom field's shown value (drop-down option name, labels, text, number).
  function customVal(t, name) {
    const f = ((t && t.custom_fields) || []).find((x) => String(x.name || "").trim().toLowerCase() === name);
    if (!f || f.value == null || f.value === "") return "";
    const opts = (f.type_config && f.type_config.options) || [];
    if (f.type === "drop_down") { const o = opts.find((o) => String(o.orderindex) === String(f.value) || o.id === f.value); return o ? String(o.name || o.label || "") : ""; }
    if (f.type === "labels") return (Array.isArray(f.value) ? f.value : []).map((v) => { const o = opts.find((o) => o.id === v); return o ? o.label || o.name : ""; }).filter(Boolean).join(", ");
    return typeof f.value === "object" ? "" : String(f.value);
  }
  // The description's closing fields. Text with no fields at all counts as the Pre Description.
  function descParts(text, fmt) {
    const src = String(text || "").trim();
    const c = fmt && src ? fmt.check(src) : { values: {}, present: [] };
    const v = c.values || {};
    if (!(c.present || []).length) return { cd: "", pd: src, pf: "", d: "", f: "" };
    return { cd: v.clientDescription || "", pd: v.preDescription || "", pf: v.preFile || "", d: v.description || "", f: v.file || "" };
  }
  const q = (v) => '"' + String(v == null ? "" : v).trim() + '"';
  const taskDescCell = (p) => "Pre Description: " + q(p.pd) + "\n\nPre File: " + q(p.pf);
  const workFileCell = (p) => "Description: " + q(p.d) + "\n\nFile: " + q(p.f);
  const composeDesc = (p) => "Client Description: " + q(p.cd) + "\n\n" + taskDescCell(p) + "\n\n" + workFileCell(p);

  // A ClickUp task (as /task or /list/…/task returns it, with markdown_description) -> the fields compared.
  function normTask(t, fmt) {
    const desc = String((t && (t.markdown_description || t.description || t.text_content)) || "");
    return {
      id: String(t.id || ""), name: nameKey(t.name), status: String((t.status && t.status.status) || ""), closed: !!(t.status && /^(closed|done)$/i.test(t.status.type || "")),
      priority: String((t.priority && t.priority.priority) || ""), assignees: (t.assignees || []).map((a) => a && (a.username || a.email)).filter(Boolean),
      assigneeIds: (t.assignees || []).map((a) => a && String(a.id)).filter(Boolean),
      startMs: Number(t.start_date) || 0, dueMs: Number(t.due_date) || 0, estimateMs: Number(t.time_estimate) || 0,
      desc: descParts(fmt && fmt.straight ? fmt.straight(desc) : desc, fmt), descRaw: desc, category: customVal(t, "category"), taskType: customVal(t, "task type"),
      listId: String((t.list && t.list.id) || ""), listName: String((t.list && t.list.name) || ""), parent: t.parent ? String(t.parent) : "",
      createdMs: Number(t.date_created) || 0, url: t.url || "https://app.clickup.com/t/" + (t.id || ""),
    };
  }
  // A task as a new row for the tab (keys as the hub reads them: lowercase header names).
  function rowFor(n, now) {
    const week = weekFor(n.startMs, n.dueMs, now), at = new Date(now || Date.now());
    const cells = {
      task: n.name, priority: title(n.priority || "normal"), assignee: n.assignees.join(", "), status: title(n.status || "to do"),
      "task description": taskDescCell(n.desc), "work file": workFileCell(n.desc),
      category: n.category, "task type": n.taskType, "estimated time": fmtEst(n.estimateMs), "clickup task id": n.id,
      "sent status": "🔄 From ClickUp (extension) " + at.getDate() + " " + MONTHS[at.getMonth()].slice(0, 3) + " " + at.getFullYear(),
    };
    return { week, start: msYmd(n.startMs) || week.start, due: msYmd(n.dueMs) || week.due, cells };
  }

  // The tab's values (display text) -> its header and every task row, with the ClickUp Task ID when sent.
  function readTab(values) {
    const v = values || [];
    let hr = -1; for (let i = 0; i < Math.min(8, v.length); i++) if ((v[i] || []).some((c) => hkey(c) === "task")) { hr = i; break; }
    if (hr < 0) return { ok: false, error: "no Task column" };
    const head = v[hr].map((c) => String(c || "").trim()), col = {};
    head.forEach((h, j) => { const k = hkey(h); if (k && !(k in col)) col[k] = j; });
    const cD = col.daterange != null ? col.daterange : col.date != null ? col.date : col.week, cI = col.clickuptaskid;
    const cell = (r, k) => (col[k] == null ? "" : String((v[r] || [])[col[k]] == null ? "" : v[r][col[k]]).trim());
    const rows = []; let week = "";
    for (let r = hr + 1; r < v.length; r++) {
      if (cD != null && String((v[r] || [])[cD] || "").trim()) week = String(v[r][cD]).trim();
      const task = cell(r, "task"); if (!task) continue;
      rows.push({ n: r + 1, week, id: cI != null ? cell(r, "clickuptaskid").split(/[\s(]/)[0] : "", task, get: (k) => cell(r, k) });
    }
    return { ok: true, hr, head, col, hasId: cI != null, rows };
  }
  const HEAD = { name: "Task", status: "Status", priority: "Priority", assignee: "Assignee", start: "Start Date", due: "Due Date", estimate: "Estimated Time", desc: "Task Description" };
  // What differs between a sheet row and its ClickUp task. Each difference says what to write either way:
  // sheet: { header: value } for the hub, cu: one change for ClickUp.
  // How a description part reads in both places: ClickUp's [url](url) is the bare URL in the tab (team hub wnRich),
  // and a closing quote ClickUp pulled into a link ("…png”") is not part of the address.
  // ClickUp also links a typed address by itself ("Schema.org" -> [Schema.org](http://Schema.org)): that is the typed text.
  // A "> " at the start of a line is ClickUp's quote block, formatting the tab doesn't have.
  const bareUrl = (u) => String(u || "").toLowerCase().replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "");
  const shown = (s) => String(s || "").replace(/^[ \t]*>[ \t]?/gm, "").replace(/\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)/g, (all, t, u) => (!t || t === u ? u : bareUrl(t) === bareUrl(u) ? t : t + " " + u)).replace(/(https?:\/\/\S*?)["\u201c\u201d']+(?=\s|$)/g, "$1");
  // The task's own row: by its ClickUp Task ID; by name only among rows without an ID (a row with another ID is another task).
  // By name only in the task's own week: a name that comes back every week ("GMB Post") must never hit another week's row.
  function findRow(tab, id, name, days) {
    const nk = (x) => String(x == null ? "" : x).toLowerCase().replace(/[^a-z0-9]/g, ""), row = tab.rows.find((r) => r.id && r.id === String(id));
    if (row) return { row, byName: false };
    const same = nk(name) ? tab.rows.filter((r) => !r.id && nk(r.task) === nk(name)) : [], wks = (days || []).filter((d) => Number(d) > 0).map((d) => ymd(monday(new Date(Number(d)))));
    const hit = wks.length ? same.find((r) => wks.includes(rowWeek(r, Number(days.find((d) => Number(d) > 0))))) || (same.length === 1 && !rowWeek(same[0]) ? same[0] : null) : same.length === 1 ? same[0] : null;
    return hit ? { row: hit, byName: true } : null;
  }
  // One entry of the mismatch list (storage wnDiff): null = no row for it, or the row matches.
  function rowDiff(tab, task, fmt) {
    const f = findRow(tab, task.id, task.name, [task.startMs, task.dueMs]), d = f ? diffRow(f.row, task, tab, fmt) : [];
    return d.length ? { n: f.row.n, week: f.row.week, byName: f.byName, what: d.map((x) => x.label).join(", ").slice(0, 300) } : null;
  }
  const diffText = (x) => "Differs from What's Next (row " + x.n + (x.week ? ", " + x.week : "") + "): " + x.what;
  // Word-by-word difference of two texts: { a: [{ t, d }], b: [...] }, d = this piece isn't in the other one.
  function diffWords(a, b) {
    const tok = (s) => String(s || "").match(/\S+|\s+/g) || [], key = (t) => (/^\s+$/.test(t) ? " " : t);
    const A = tok(a), B = tok(b), n = A.length, m = B.length;
    if (n * m > 250000) return { a: [{ t: A.join(""), d: true }], b: [{ t: B.join(""), d: true }] };
    const L = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = key(A[i]) === key(B[j]) ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
    const ra = [], rb = [], push = (r, t, d) => { const l = r[r.length - 1]; if (l && l.d === d) l.t += t; else r.push({ t, d }); };
    let i = 0, j = 0;
    while (i < n && j < m) { if (key(A[i]) === key(B[j])) { push(ra, A[i++], false); push(rb, B[j++], false); } else if (L[i + 1][j] >= L[i][j + 1]) push(ra, A[i++], true); else push(rb, B[j++], true); }
    while (i < n) push(ra, A[i++], true);
    while (j < m) push(rb, B[j++], true);
    return { a: ra, b: rb };
  }
  function usualCat(tab, who) {
    const me = new Set((who || []).map((x) => String(x).trim().toLowerCase())), c = {};
    for (const r of tab.rows) { const v = r.get("category"); if (v && String(r.get("assignee")).split(/[,;\n]/).some((x) => me.has(x.trim().toLowerCase()))) c[v] = (c[v] || 0) + 1; }
    return Object.keys(c).sort((a, b) => c[b] - c[a])[0] || "";
  }
  function diffRow(row, n, tab, fmt) {
    // Client Description is the team's own column: never filled or compared from ClickUp (only left-over quote marks are cleared).
    const out = [], has = (k) => k !== "clientdescription" && tab.col[k] != null;
    const add = (field, label, sv, cv, sheet, cu) => out.push({ field, label, sheetVal: sv, cuVal: cv, sheet, cu });
    if (has("task") && nameKey(row.get("task")) !== n.name) add("name", "Task", row.get("task"), n.name, { Task: n.name }, { kind: "name", value: nameKey(row.get("task")) });
    if (has("statu") && row.get("statu").toLowerCase() !== n.status.toLowerCase()) add("status", "Status", row.get("statu"), title(n.status), { Status: title(n.status) }, { kind: "status", value: row.get("statu").toLowerCase() });
    if (has("priority")) { const sp = (row.get("priority") || "normal").toLowerCase(), cp = (n.priority || "normal").toLowerCase(); if (!row.get("priority")) add("priority", "Priority", "", title(cp), { Priority: title(cp) }, null); else if (sp !== cp) add("priority", "Priority", row.get("priority"), title(cp), { Priority: title(cp) }, { kind: "priority", value: sp }); }
    if (has("assignee") && people(row.get("assignee")) !== people(n.assignees)) add("assignee", "Assignee", row.get("assignee"), n.assignees.join(", "), { Assignee: n.assignees.join(", ") }, { kind: "assignees", names: String(row.get("assignee") || "").split(/\s*[,;\n]\s*/).filter(Boolean) });
    for (const [k, f, ms, kind] of [["startdate", "start", n.startMs, "start"], ["duedate", "due", n.dueMs, "due"]]) {
      if (!has(k)) continue;
      const sv = parseDay(row.get(k)), cv = msYmd(ms);
      if (sv !== null && sv !== cv) add(f, HEAD[f], row.get(k), cv, { [HEAD[f]]: cv }, sv ? { kind, mode: "set", day: sv } : { kind, mode: "clear" });
    }
    if (has("estimatedtime")) { const sv = parseEst(row.get("estimatedtime")); if (sv !== null && Math.round(sv / 60000) !== Math.round(n.estimateMs / 60000)) add("estimate", "Estimated Time", row.get("estimatedtime"), fmtEst(n.estimateMs), { "Estimated Time": fmtEst(n.estimateMs) }, { kind: "estimate", ms: sv }); }
    if (has("taskdescription") || has("workfile") || has("clientdescription")) {
      const sp = descParts([has("clientdescription") ? "Client Description: " + q(row.get("clientdescription")) : "", row.get("taskdescription"), row.get("workfile")].filter(Boolean).join("\n\n"), fmt);
      const keys = [["cd", "Client Description", "clientdescription"], ["pd", "Pre Description", "taskdescription"], ["pf", "Pre File", "taskdescription"], ["d", "Description", "workfile"], ["f", "File", "workfile"]].filter((x) => has(x[2]));
      // ClickUp's markdown collapses runs of spaces, so whitespace alone is not a difference.
      // ClickUp's [url](url) is written into the tab as the bare URL (team hub wnRich), so it counts as the same.
      const ws = (s) => shown(s).replace(/\s+/g, " ").trim();
      const differ = keys.filter(([k]) => ws(sp[k]) !== ws(n.desc[k]));
      if (differ.length) {
        const set = {}; if (has("clientdescription")) set["Client Description"] = n.desc.cd; if (has("taskdescription")) set["Task Description"] = taskDescCell(n.desc); if (has("workfile")) set["Work File"] = workFileCell(n.desc);
        const full = { cd: has("clientdescription") ? sp.cd : n.desc.cd, pd: has("taskdescription") ? sp.pd : n.desc.pd, pf: has("taskdescription") ? sp.pf : n.desc.pf, d: has("workfile") ? sp.d : n.desc.d, f: has("workfile") ? sp.f : n.desc.f };
        const parts = differ.map(([k, l]) => ({ label: l, sheet: sp[k] || "", cu: n.desc[k] || "" }));
        add("desc", "Description (" + differ.map((x) => x[1]).join(", ") + ")", differ.map(([k, l]) => l + ": " + (sp[k] || "(empty)")).join("\n"), differ.map(([k, l]) => l + ": " + (n.desc[k] || "(empty)")).join("\n"), set, { kind: "description", text: composeDesc(full), expected: n.descRaw });
        out[out.length - 1].parts = parts;
        differ.forEach(([k], i) => { parts[i].k = k; });
      }
    }
    // Cells the sheet's own sync left empty, or with nothing but quote marks in them. cu: null = nothing to copy the other way.
    // ClickUp has no Category: what most of this person's rows in the tab have is offered.
    for (const [k, label, v] of [["category", "Category", n.category || (has("category") && !row.get("category") ? usualCat(tab, n.assignees) : "")], ["tasktype", "Task Type", n.taskType]]) if (has(k) && !row.get(k) && v) add(k, label, "", v, { [label]: v }, null);
    if (tab.col.clientdescription != null && /^["\u201c\u201d\s]+$/.test(row.get("clientdescription"))) add("cd", "Client Description", row.get("clientdescription"), "", { "Client Description": "" }, null);
    return out;
  }

  // One difference's sheet side written into ClickUp (ch = its cu). memo keeps the people list between calls.
  async function applyCu(send, task, ch, memo) {
    const id = task.id;
    try {
      if (!ch) return { ok: false, error: "nothing to copy into ClickUp" };
      if (ch.kind === "description") return await send({ type: "CLICKUP_TASK_DESCRIPTION", taskId: id, text: ch.text, expected: ch.expected });
      if (ch.kind !== "assignees") return await send({ type: "CLICKUP_BULK_ONE", taskId: id, change: (ch.kind === "start" || ch.kind === "due") && ch.mode === "set" ? { kind: ch.kind, mode: "set", dayMs: new Date(ch.day + "T12:00:00").getTime() } : ch });
      memo = memo || {};
      if (!memo.members) { const m = await send({ type: "CLICKUP_DEPT_DATA" }); memo.members = (m && m.members) || []; }
      const want = ch.names.map((nm) => ({ nm, m: memo.members.find((x) => String(x.name || x.username || "").trim().toLowerCase() === nm.trim().toLowerCase()) }));
      const unknown = want.filter((x) => !x.m).map((x) => x.nm);
      if (unknown.length) return { ok: false, error: "no ClickUp member named " + unknown.join(", ") };
      const ids = want.map((x) => String(x.m.id)), errs = [];
      for (const x of want) if (!task.assigneeIds.includes(String(x.m.id))) { const a = await send({ type: "CLICKUP_ADD_ASSIGNEE", taskId: id, userId: String(x.m.id), name: x.nm }); if (!a || !a.ok) errs.push((a && a.error) || "add failed"); }
      for (const u of task.assigneeIds) if (!ids.includes(u)) { const a = await send({ type: "CLICKUP_REMOVE_ASSIGNEE", taskId: id, userId: u, confirmSelf: true }); if (!a || !a.ok) errs.push((a && a.error) || "remove failed"); }
      return errs.length ? { ok: false, error: errs.join("; ") } : { ok: true };
    } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
  }
  // What "Fix" writes. items: [{ x (a difference), part (its description part, or null), pick: "cu" | "sheet" }] ->
  // { set (sheet cells), cu: [changes for ClickUp] }. The rest of a description cell, and of ClickUp's text, stays.
  function fixPlan(items, row, n, fmt) {
    const set = {}, cu = [], shP = {}, cuP = {}, L = { cd: "Client Description", pd: "Pre Description", pf: "Pre File", d: "Description", f: "File" };
    for (const it of items) {
      if (!it.part) { if (it.pick === "cu") Object.assign(set, it.x.sheet); else if (it.x.cu) cu.push(it.x.cu); continue; }
      const k = it.part.k, own = fmt.unwrap(it.part.sheet); // the sheet's own text without the doubled quotes
      shP[k] = it.pick === "cu" ? it.part.cu : own;
      if (it.pick !== "cu") cuP[L[k]] = own;
    }
    for (const [w, h, key, ks] of [["td", "Task Description", "taskdescription", ["pd", "pf"]], ["wf", "Work File", "workfile", ["d", "f"]]]) {
      if (!ks.some((k) => k in shP)) continue;
      const now = row.get(key), old = cellParts(w, now, fmt), v = cellWith(w, now, Object.fromEntries(ks.map((k) => [k, k in shP ? shP[k] : old[k]])), fmt);
      if (v !== now) set[h] = v;
    }
    const raw = String(n.descRaw || "").replace(/\r\n?/g, "\n");
    if (Object.keys(shP).length) {
      // ClickUp's curly quotes go too, or the sheet's sync doubles them again.
      const text = Object.keys(cuP).length ? fmt.apply(fmt.straight(raw), cuP, 1) : fmt.straight(raw);
      if (text !== raw) cu.push({ kind: "description", text, expected: n.descRaw, tidy: !Object.keys(cuP).length });
    }
    return { set, cu };
  }

  // A week heading ("December 14 - 18", "Dec 28 - Jan 1") has no year: the one nearest to now.
  function weekStartOf(label, now) {
    const m = String(label || "").trim().match(/^([A-Za-z]{3,9})\.?\s+(\d{1,2})\b/); if (!m) return "";
    const mi = MONTHS.findIndex((x) => x.slice(0, 3).toLowerCase() === m[1].slice(0, 3).toLowerCase()); if (mi < 0) return "";
    const t = Number(now) || Date.now(), y = new Date(t).getFullYear();
    const best = [y - 1, y, y + 1].map((yy) => new Date(yy, mi, Number(m[2]), 12)).sort((a, b) => Math.abs(a - t) - Math.abs(b - t))[0];
    return ymd(best);
  }
  // Rows of a What's Next tab that never reached ClickUp (no ClickUp Task ID), for this week or the
  // last four, not done, and assigned to me (by full name, or by first name when the sheet has only that).
  function unsentRows(tab, me, now) {
    if (!tab || !tab.ok || !tab.hasId || !String(me || "").trim()) return []; // my name unknown: list nothing rather than everyone's rows
    const t = Number(now) || Date.now(), mon = monday(t), fri = new Date(mon); fri.setDate(fri.getDate() + 4);
    const old = new Date(mon); old.setDate(old.getDate() - 28);
    const lastDay = ymd(fri), firstDay = ymd(old), m = String(me || "").trim().toLowerCase();
    const mine = (a) => {
      if (!m || tab.col.assignee == null) return true;
      return String(a || "").split(/\s*[,;\n&]\s*/).map((x) => x.trim().toLowerCase()).filter(Boolean)
        .some((p) => p === m || (!/\s/.test(p) && p === m.split(/\s+/)[0]));
    };
    return tab.rows.filter((r) => {
      if (r.id) return false;
      if (/complete|done|closed/i.test(r.get("statu"))) return false;
      const day = parseDay(r.get("startdate")) || parseDay(r.get("duedate")) || weekStartOf(r.week, t);
      return !!day && day <= lastDay && day >= firstDay && mine(r.get("assignee"));
    }).map((r) => { const start = parseDay(r.get("startdate")) || parseDay(r.get("duedate")) || weekStartOf(r.week, t); return { n: r.n, week: r.week, task: r.task, start, due: parseDay(r.get("duedate")) || start }; });
  }
  // Two spellings of one client ("Acme" / "Acme Roofing SEO").
  const nearClient = (x, y) => { x = wnKey(x).replace(/seo$/, ""); y = wnKey(y).replace(/seo$/, ""); return !!x && (x === y || (x.length >= 6 && y.length >= 6 && (x.includes(y) || y.includes(x)))); };
  // Rows the sheet shows as not sent that are in ClickUp after all (sent after the sheet was read, or made by hand):
  // same name and client, due in the row's own week(s) or no due date, so a task repeated every week isn't mixed up.
  // rows [{ client, task, start, due }] -> Map(row -> ClickUp task); one ClickUp task answers for one row.
  function cuTwins(rows, tasks) {
    const nk = (s) => String(s || "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ""), by = new Map(), out = new Map(), used = new Set();
    for (const t of tasks || []) { const k = t && t.id != null && !t.local ? nk(t.name) : ""; if (k) by.set(k, (by.get(k) || []).concat(t)); }
    for (const r of rows || []) {
      const l = by.get(nk(r.task)); if (!l || !r.start) continue;
      const from = ymd(monday(new Date(r.start + "T12:00:00"))), e = monday(new Date((r.due || r.start) + "T12:00:00")); e.setDate(e.getDate() + 6); const to = ymd(e);
      const hit = l.find((t) => { const d = Number(t.dueDateMs) > 0 ? ymd(new Date(Number(t.dueDateMs))) : ""; return !used.has(String(t.id)) && nearClient(t.client || (t.container && t.container.listName), r.client) && (!d || (d >= from && d <= to)); });
      if (hit) { used.add(String(hit.id)); out.set(r, hit); }
    }
    return out;
  }

  // ---- My rows from this week on that aren't in ClickUp yet (Dashboard › Not in ClickUp yet) ----
  // One cell's two parts ("Pre Description: … Pre File: …"). A cell without its labels is plain text: links only = the file part.
  const CELL = { td: { h: "Task Description", k: "taskdescription", a: ["pd", "Pre Description", "preDescription"], b: ["pf", "Pre File", "preFile"] }, wf: { h: "Work File", k: "workfile", a: ["d", "Description", "description"], b: ["f", "File", "file"] } };
  function cellParts(which, text, fmt) {
    const c = CELL[which], s = String(text || "").trim(), r = fmt.check(s);
    if (r.present.includes(c.a[1]) || r.present.includes(c.b[1])) return { [c.a[0]]: r.values[c.a[2]] || "", [c.b[0]]: r.values[c.b[2]] || "" };
    const links = s && /^(?:https?:\/\/\S+[\s,]*)+$/i.test(s);
    return { [c.a[0]]: links ? "" : s, [c.b[0]]: links ? s : "" };
  }
  // The cell with new parts. Anything else written in it stays; a cell without labels gets them.
  function cellWith(which, text, parts, fmt) {
    const c = CELL[which], old = cellParts(which, text, fmt), r = fmt.check(String(text || "")), set = {};
    // A quote ending a line would close the field there (lib-descfmt): a single one instead.
    const val = (k) => String(parts[k] == null ? "" : parts[k]).replace(/\r\n?/g, "\n").replace(/["\u201c\u201d](?=[ \t]*\n)/g, "'").trim();
    for (const [k, label] of [c.a, c.b]) if (val(k) !== old[k]) set[label] = val(k);
    if (r.present.includes(c.a[1]) || r.present.includes(c.b[1])) return fmt.apply(String(text || ""), set);
    return which === "td" ? taskDescCell({ pd: val("pd"), pf: val("pf") }) : workFileCell({ d: val("d"), f: val("f") });
  }
  function upcomingRows(tab, me, now, fmt) {
    if (!tab || !tab.ok || !tab.hasId || !String(me || "").trim() || tab.col.assignee == null) return [];
    const t = Number(now) || Date.now(), from = ymd(monday(t)), has = (k) => tab.col[k] != null;
    return tab.rows.map((r) => {
      if (r.id || /complete|done|closed/i.test(r.get("statu")) || !isMine(r.get("assignee"), me)) return null;
      const wk = weekStartOf(r.week, t), sd = parseDay(r.get("startdate")), dd = parseDay(r.get("duedate"));
      const mon = wk || (sd || dd ? ymd(monday(new Date((sd || dd) + "T12:00:00"))) : ""); if (!mon) return null;
      const fri = new Date(mon + "T12:00:00"); fri.setDate(fri.getDate() + 4);
      const start = sd || mon, due = dd || ymd(fri); if (due < from) return null;
      const cd = r.get("clientdescription"), td = r.get("taskdescription"), wf = r.get("workfile"), est = r.get("estimatedtime");
      return { n: r.n, task: r.task, week: r.week, start, due, sd: r.get("startdate"), dd: r.get("duedate"), est, ms: parseEst(est) || 0, status: r.get("statu"), priority: r.get("priority"), category: r.get("category"), type: r.get("tasktype"), assignee: r.get("assignee"),
        cols: { cd: has("clientdescription"), td: has("taskdescription"), wf: has("workfile"), est: has("estimatedtime"), asg: has("assignee"), prio: has("priority"), cat: has("category"), sd: has("startdate"), dd: has("duedate") }, cd, td, wf, p: { cd, ...cellParts("td", td, fmt), ...cellParts("wf", wf, fmt) } };
    }).filter(Boolean);
  }
  // What saving v (cd, pd, pf, d, f, est) writes: { set, was } by column name, or { error }. Nothing changed = empty set.
  const namesOf = (a) => String(a || "").split(/\s*[,;\n&]\s*/).map((x) => x.trim()).filter(Boolean);
  // What the tab's rows already use, for the pick lists: { asg: people, prio, cat }.
  // The dropdown choices of the What's Next tabs, in the sheet's own order.
  const LISTS = { cat: ["On-Page", "Off-Page", "Technical", "Developer", "Design", "Content", "Analysis"], prio: ["Urgent", "High", "Normal", "Low"], st: ["To Do", "Today's Plan", "In Progress", "Revision", "Review", "Roadblock", "Implemented - Need Review", "In Client Review", "Content Pending", "Ready To Implement", "Complete", "Rollover"] };
  // Those, then whatever else is used (each once, however it's typed).
  const choices = (kind, used) => { const m = new Map(LISTS[kind].map((x) => [x.toLowerCase(), x])); for (const v of used || []) { const x = String(v || "").trim(); if (x && !m.has(x.toLowerCase())) m.set(x.toLowerCase(), x); } return [...m.values()]; };
  // My mismatches (storage wnDiff) without the ones marked "Not a problem" (warnDismissed), in the order they're listed.
  const diffList = (d, off) => Object.keys((d && d.tasks) || {}).map((id) => ({ id, ...d.tasks[id] })).filter((x) => (off || {})["wn:" + x.id] !== diffText(x))
    .sort((a, b) => (a.done ? 1 : 0) - (b.done ? 1 : 0) || String(a.client).localeCompare(String(b.client)) || (a.n || 0) - (b.n || 0));
  function pickValues(tab) {
    const by = (k, split) => { const m = new Map(); for (const r of (tab && tab.rows) || []) for (const x of split ? namesOf(r.get(k)) : [String(r.get(k) || "").trim()]) if (x && !m.has(x.toLowerCase())) m.set(x.toLowerCase(), x); return [...m.values()]; };
    return { asg: by("assignee", true).sort((a, b) => a.localeCompare(b)).slice(0, 80), prio: choices("prio", by("priority").slice(0, 20)), cat: choices("cat", by("category").slice(0, 30)), st: choices("st", by("statu").slice(0, 20)), type: by("tasktype").slice(0, 40) };
  }
  // v: only the parts being changed ({ est }, { due: "2027-01-01" }, { cd, pd, pf, d, f }…).
  function rowEdit(row, v, fmt) {
    const set = {}, same = (a, b) => String(a || "").replace(/\r\n?/g, "\n").trim() === String(b || "").replace(/\r\n?/g, "\n").trim();
    const start = v.start || (row.sd ? row.start : ""), due = v.due || (row.dd ? row.due : "");
    if ((v.start || v.due) && start && due && due < start) return { error: "The due date would be before the start date." };
    for (const [k, col, h, now] of [["asg", "asg", "Assignee", row.assignee], ["prio", "prio", "Priority", row.priority], ["cat", "cat", "Category", row.category]]) if (v[k] !== undefined && row.cols[col] && !same(v[k], now)) set[h] = String(v[k] || "").trim();
    if (v.start && row.cols.sd && (!row.sd || v.start !== row.start)) set["Start Date"] = v.start;
    if (v.due && row.cols.dd && (!row.dd || v.due !== row.due)) set["Due Date"] = v.due;
    if (v.est !== undefined && row.cols.est) { const ms = parseEst(v.est); if (ms === null) return { error: "Write the time like 2h or 1h 30m." }; if (ms !== row.ms) set["Estimated Time"] = fmtEst(ms); }
    if (v.cd !== undefined && row.cols.cd && !same(v.cd, row.p.cd)) set["Client Description"] = String(v.cd || "").trim();
    if (v.pd !== undefined && row.cols.td && !(same(v.pd, row.p.pd) && same(v.pf, row.p.pf))) set["Task Description"] = cellWith("td", row.td, v, fmt);
    if (v.d !== undefined && row.cols.wf && !(same(v.d, row.p.d) && same(v.f, row.p.f))) set["Work File"] = cellWith("wf", row.wf, v, fmt);
    const all = { "Estimated Time": row.est, "Client Description": row.cd, "Task Description": row.td, "Work File": row.wf, Assignee: row.assignee, Priority: row.priority, Category: row.category, "Start Date": row.sd, "Due Date": row.dd }, was = {};
    for (const k of Object.keys(set)) was[k] = all[k];
    if (row.sd) was["Start Date"] = row.sd; if (row.dd) was["Due Date"] = row.dd;
    return { set, was };
  }

  // ---- What's Next links per client (saved by options › What's Next: wnCfg / wnClientList / the team's shared list) ----
  const safeUrl = (u) => /^https?:\/\//i.test(String(u || "")) ? String(u) : "";
  const wnKey = (s) => String(s == null ? "" : s).toLowerCase().replace(/[^a-z0-9]/g, "").replace(/s$/, "");
  const wnBare = (k) => k.replace(/seo$/, "").replace(/s$/, ""); // ClickUp lists are often "<Client> SEO"
  const wnWithGid = (u, gid) => String(u || "").replace(/#.*$/, "").replace(/([?&])gid=\d+&?/, "$1").replace(/[?&]$/, "") + "#gid=" + gid;
  // The tab's link, opening at that row.
  // n = a row number, or "12-13" for rows next to each other.
  const wnRowUrl = (url, n) => { const u = String(url || ""), m = /^([1-9]\d*)(?:-(\d+))?$/.exec(String(n)); return m && /#gid=\d+/.test(u) ? u.replace(/&range=[^&]*/, "") + "&range=" + m[1] + ":" + (m[2] || m[1]) : u; };
  // Rows a fill left out because the tab has them: where they are (["45", "47-48"]), by ClickUp Task ID, else by name
  // (the one in the task's own week first, else the lowest). added = the rows that fill just wrote.
  function rowsThere(tab, rows, added) {
    if (!tab || !tab.ok) return [];
    const skip = new Set(), out = new Set(), low = (s) => String(s || "").trim().toLowerCase();
    (added || []).forEach((x) => { const [a, b] = String(x).split("-").map(Number); for (let i = a; i <= (b || a); i++) skip.add(i); });
    const old = tab.rows.filter((r) => !skip.has(r.n));
    (rows || []).forEach((x) => {
      const c = (x && x.cells) || {}, id = String(c["clickup task id"] || "").trim(), same = old.filter((r) => (id ? r.id === id : low(c.task) && low(r.task) === low(c.task)));
      const hit = same.find((r) => rowWeek(r) === ((x.week && x.week.start) || "-")) || same[same.length - 1]; if (hit) out.add(hit.n);
    });
    return [...out].sort((a, b) => a - b).reduce((l, n) => { const p = l[l.length - 1]; if (p && p[1] === n - 1) p[1] = n; else l.push([n, n]); return l; }, []).map((p) => (p[0] === p[1] ? String(p[0]) : p[0] + "-" + p[1]));
  }
  function wnPick(client, cfg, list) {
    const k0 = wnKey(client), b0 = wnBare(k0); if (!k0) return null;
    const ent = {};
    for (const [k, v] of Object.entries(cfg || {})) ent[k] = { ...(ent[k] || {}), cfg: v || {} };
    for (const c of list || []) { const k = wnKey(c && c.name); if (k) ent[k] = { ...(ent[k] || {}), row: c }; }
    // Entries with a sheet link first: a note without one (a tab seen under the longer ClickUp name) must not hide the saved sheet.
    const all = Object.keys(ent), find = (keys) => keys.find((x) => x === k0) || keys.find((x) => wnBare(x) === b0)
      || keys.filter((x) => b0.length >= 6 && wnBare(x).length >= 6 && (b0.includes(wnBare(x)) || wnBare(x).includes(b0))).sort((a, b) => b.length - a.length)[0];
    const k = find(all.filter((x) => (ent[x].cfg && ent[x].cfg.sheet) || (ent[x].row && ent[x].row.link))) || find(all);
    if (!k) return null;
    const { tab, ...note } = (k !== k0 && ent[k0] && ent[k0].cfg) || {}, c = { ...ent[k].cfg, ...note }, r = ent[k].row || {};
    const gid = (c.pin && c.pin.gid) || (c.tab && c.tab.gid);
    let orig = c.sheet || r.link || "";
    if (orig && gid != null && gid !== "") orig = wnWithGid(orig, gid);
    const test = safeUrl(c.test || "");
    return { key: k, base: c.sheet || r.link || "", pin: c.pin || null, orig: safeUrl(orig), staging: safeUrl(c.stagingTab || c.staging || r.staging || ""), tab: (c.pin && c.pin.name) || (c.tab && c.tab.name) || "", test, useTest: c.target === "test" && !!test };
  }
  const wnIsWn = (n) => /^whats?next$/.test(String(n || "").toLowerCase().replace(/[^a-z]/g, ""));
  // tabs [{ name, gid, task }], gid = the link's tab, pin = { gid, name } picked by hand. Pure (tested).
  function wnTabFor(tabs, gid, pin) {
    const same = (a, b) => a != null && b != null && String(a) === String(b);
    const wn = tabs.filter((t) => t.task !== false && wnIsWn(t.name));
    const pinTab = pin ? tabs.find((t) => same(t.gid, pin.gid)) : null;
    if (pinTab && !(wn.length && wnIsWn(pin.name) && !wnIsWn(pinTab.name))) return { tab: pinTab }; // a hand pick wins unless it was renamed away from Whats next
    if (wn.length) return { tab: wn.find((t) => same(t.gid, gid)) || wn[0], dropPin: !!pin };
    const own = tabs.find((t) => same(t.gid, gid));
    return own ? { tab: own } : null;
  }
  // A client's name, not a sentence: a report's "Client Description" column once came in as client names.
  function clientNameOk(s) { const t = String(s || "").trim(); return !!t && t.length <= 60 && t.split(/\s+/).length <= 9; }

  // ---- Is next week / next month planned? One client's tab -> tasks per week: all, mine, and those of my
  // category (Technical…) with nobody on them. cat: my category when this tab has none of my rows.
  function planWeeksOf(now) {
    const t = Number(now) || Date.now(), nx = monday(t); nx.setDate(nx.getDate() + 7);
    const m0 = new Date(t), first = new Date(m0.getFullYear(), m0.getMonth() + 1, 1, 12), out = [{ start: ymd(nx), label: weekLabel(nx), next: true, month: nx.getMonth() === first.getMonth() }];
    const d = monday(first); if (d < first) d.setDate(d.getDate() + 7);
    for (; d.getMonth() === first.getMonth(); d.setDate(d.getDate() + 7)) if (ymd(d) !== out[0].start) out.push({ start: ymd(d), label: weekLabel(d), next: false, month: true });
    return { month: MONTHS[first.getMonth()], ym: first.getFullYear() + "-" + pad(first.getMonth() + 1), weeks: out };
  }
  function isMine(cell, me) {
    const m = String(me || "").trim().toLowerCase(); if (!m) return false;
    return String(cell || "").split(/\s*[,;\n&]\s*/).map((x) => x.trim().toLowerCase()).filter(Boolean).some((p) => p === m || (!/\s/.test(p) && p === m.split(/\s+/)[0]));
  }
  // A sheet's own column letter: 0 = A, 26 = AA.
  const colLetter = (i) => (i >= 26 ? colLetter(Math.floor(i / 26) - 1) : "") + String.fromCharCode(65 + (i % 26));
  // The Monday of the week a row belongs to: its week heading, or its own dates.
  function rowWeek(r, now) { const own = parseDay(r.get("startdate")) || parseDay(r.get("duedate")), day = weekStartOf(r.week, own ? new Date(own + "T12:00:00").getTime() : now) || own; return day ? ymd(monday(new Date(day + "T12:00:00"))) : ""; }
  // The rows of one week, in the sheet's order; mine = with my name.
  const rowsOfWeek = (tab, start, me, now) => (tab && tab.ok ? tab.rows : []).filter((r) => rowWeek(r, now) === start).map((r) => ({ ...r, mine: isMine(r.get("assignee"), me) }));
  function planTab(tab, me, now, cat) {
    const P = planWeeksOf(now); if (!tab || !tab.ok) return { ok: false, error: (tab && tab.error) || "not a What's Next tab" };
    const count = {}; for (const r of tab.rows) if (isMine(r.get("assignee"), me)) { const c = r.get("category"); if (c) count[c] = (count[c] || 0) + 1; }
    const mineCat = Object.keys(count).sort((a, b) => count[b] - count[a])[0] || cat || "";
    const weeks = P.weeks.map((w) => ({ ...w, all: 0, mine: 0, nobody: 0, n: 0, tasks: [] })), by = {}; weeks.forEach((w) => { by[w.start] = w; });
    for (const r of tab.rows) {
      const w = by[rowWeek(r, now)]; if (!w) continue;
      w.all++; if (!w.n) w.n = r.n; // n = the row a link opens at: my first one, else the week's first
      if (isMine(r.get("assignee"), me)) { if (!w.mine) w.n = r.n; w.mine++; if (w.tasks.length < 6) w.tasks.push(r.task.slice(0, 90)); }
      else if (!r.get("assignee") && mineCat && hkey(r.get("category")) === hkey(mineCat)) w.nobody++;
    }
    return { ok: true, cat: mineCat, weeks };
  }
  // ok = a task for me; nobody = tasks of my kind with no one on them; other = only other people's; none = nothing.
  const planState = (w) => (w.mine ? "ok" : w.nobody ? "nobody" : w.all ? "other" : "none");
  // Clients to tell me about: next week has nothing for me / no week of next month has.
  // A sheet gave no answer: asked again after 5 minutes, then 10, 20… at most every 3 hours.
  const planRetryDue = (p, now) => !!p && (p.clients || []).some((x) => x.error) && now - (p.tried || p.at || 0) >= Math.min(180, 5 * Math.pow(2, Math.min(8, Math.max(0, (p.tries || 1) - 1)))) * 60000;
  // What a client's row keeps when its sheet couldn't be read this time.
  const planKept = (old, at) => (old && old.weeks ? { cat: old.cat, weeks: old.weeks, read: old.read || at || 0 } : {});
  function planGaps(plan) {
    const list = ((plan && plan.clients) || []).filter((c) => c.weeks);
    return { week: list.filter((c) => { const w = c.weeks.find((x) => x.next); return w && !w.mine; }), month: list.filter((c) => { const l = c.weeks.filter((x) => x.month); return l.length && !l.some((w) => w.mine); }) };
  }
  // When to say so: next week from Wednesday and again on Friday; next month in this month's last 10 days and again in the last 3.
  function planStages(now) {
    const d = new Date(now), P = planWeeksOf(now), left = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate() - d.getDate(), out = [];
    if (d.getDay() >= 3 && d.getDay() <= 5) out.push({ kind: "week", key: "w|" + P.weeks[0].start + (d.getDay() === 5 ? "|2" : "|1") });
    if (left <= 9) out.push({ kind: "month", key: "m|" + P.ym + (left <= 2 ? "|2" : "|1") });
    return out;
  }

  const api = { nearClient, cuTwins, diffList, LISTS, choices, colLetter, rowsOfWeek, usualCat, findRow, rowDiff, diffText, applyCu, fixPlan, wnRowUrl, rowsThere, wnKey, wnWithGid, wnPick, wnIsWn, wnTabFor, clientNameOk, planWeeksOf, planTab, planState, planGaps, planRetryDue, planKept, planStages, weekStartOf, unsentRows, upcomingRows, rowEdit, pickValues, namesOf, cellParts, cellWith, shown, diffWords, MONTHS, ymd, msYmd, hkey, title, monday, weekLabel, weekFor, fmtEst, parseEst, parseDay, customVal, descParts, composeDesc, normTask, rowFor, readTab, diffRow, people };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  g.PcmWnSync = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
