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
      desc: descParts(desc, fmt), descRaw: desc, category: customVal(t, "category"), taskType: customVal(t, "task type"),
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
      rows.push({ n: r + 1, week, id: cI != null ? cell(r, "clickuptaskid") : "", task, get: (k) => cell(r, k) });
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
  function diffRow(row, n, tab, fmt) {
    // Client Description is the team's own column: never filled or compared from ClickUp.
    const out = [], has = (k) => k !== "clientdescription" && tab.col[k] != null;
    const add = (field, label, sv, cv, sheet, cu) => out.push({ field, label, sheetVal: sv, cuVal: cv, sheet, cu });
    if (has("task") && nameKey(row.get("task")) !== n.name) add("name", "Task", row.get("task"), n.name, { Task: n.name }, { kind: "name", value: nameKey(row.get("task")) });
    if (has("statu") && row.get("statu").toLowerCase() !== n.status.toLowerCase()) add("status", "Status", row.get("statu"), title(n.status), { Status: title(n.status) }, { kind: "status", value: row.get("statu").toLowerCase() });
    if (has("priority")) { const sp = (row.get("priority") || "normal").toLowerCase(), cp = (n.priority || "normal").toLowerCase(); if (sp !== cp) add("priority", "Priority", row.get("priority"), title(cp), { Priority: title(cp) }, { kind: "priority", value: sp }); }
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
      }
    }
    return out;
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
    }).map((r) => ({ n: r.n, week: r.week, task: r.task }));
  }

  const api = { weekStartOf, unsentRows, shown, diffWords, MONTHS, ymd, msYmd, hkey, title, monday, weekLabel, weekFor, fmtEst, parseEst, parseDay, customVal, descParts, composeDesc, normTask, rowFor, readTab, diffRow, people };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  g.PcmWnSync = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
