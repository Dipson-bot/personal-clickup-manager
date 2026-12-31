// ClickUp API for the desktop tracker (runs in the main process only; the
// window never sees the token). Mirrors what the extension does for its
// floating tracker: running timer, the task's estimate and time today, today's
// tasks, the recurring Extra Task, start / stop / complete, comments + files.
"use strict";

const API = "https://api.clickup.com/api/v2";
const DONE_RE = /^(closed|done|complete|completed|resolved|shipped|approved)$/i;
const EXTRA_RE = /extra\s{0,3}\(?\s{0,3}s?\s{0,3}\)?\s{0,3}-?\s{0,3}tasks?\b(?!\s+(?:for|of|on|in|to|the|a|an|and|section|page|list|feature|button|field|column|code|events?|setup|script|pixel|tags?)\b)|^\W*(?:(?:daily|weekly|recurring|monthly)\s+)?extras?\s+(?:time\s+)?tracking\b(?!\s+(?:for|of|on|in|to|the|a|an|and|section|page|list|feature|button|field|column|code|events?|setup|script|pixel|tags?)\b)/i;
const PRIO = { urgent: 0, high: 1, normal: 2, low: 3 };

class ClickUp {
  constructor(token) {
    this.token = token;
    this.userId = null;
    this.username = "";
    this.teamId = null;
    this.teams = [];
    this.extra = null; // { id, name, at }
    this.taskCache = new Map(); // id -> { at, t }
    this.totalCache = new Map(); // task id + timer start -> { at, ms }
  }

  async req(path, opts = {}) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const res = await fetch(API + path, {
        ...opts,
        headers: { Authorization: this.token, ...(opts.body && !(opts.body instanceof FormData) ? { "Content-Type": "application/json" } : {}), ...(opts.headers || {}) },
      });
      if (res.status === 429) {
        const wait = Math.min(60, Number(res.headers.get("retry-after")) || 15);
        await new Promise((z) => setTimeout(z, wait * 1000));
        continue;
      }
      const text = await res.text();
      let j = null;
      try { j = text ? JSON.parse(text) : null; } catch (e) {}
      if (!res.ok) {
        const e = new Error((j && (j.err || j.error)) || "ClickUp HTTP " + res.status);
        e.status = res.status;
        throw e;
      }
      return j;
    }
    throw new Error("ClickUp is busy (rate limit). Try again in a minute.");
  }

  // Check the token and pick the workspace (the saved one, else the first).
  async init(teamId) {
    const u = await this.req("/user");
    this.userId = u && u.user ? String(u.user.id) : null;
    this.username = (u && u.user && (u.user.username || u.user.email)) || "";
    const t = await this.req("/team");
    this.teams = ((t && t.teams) || []).map((x) => ({ id: String(x.id), name: x.name || "Workspace" }));
    this.teamId = (teamId && this.teams.some((x) => x.id === String(teamId)) ? String(teamId) : (this.teams[0] && this.teams[0].id)) || null;
    if (!this.teamId) throw new Error("This token has no ClickUp workspace.");
    return { userId: this.userId, username: this.username, teams: this.teams, teamId: this.teamId };
  }

  static dayBounds(now = Date.now()) {
    const s = new Date(now); s.setHours(0, 0, 0, 0);
    return { start: s.getTime(), end: s.getTime() + 86400000 - 1 };
  }

  async task(id, force) {
    const hit = this.taskCache.get(String(id));
    if (!force && hit && Date.now() - hit.at < 120000) return hit.t;
    const j = await this.req("/task/" + encodeURIComponent(id) + "?include_subtasks=true");
    // A parent whose estimate is for the whole job goes on from its subtasks'
    // time (ClickUp keeps it on each subtask; the parent's own starts at 0) -
    // only when its estimate is at least its subtasks' estimates together, the
    // same rule as the extension (lib-clickup.js subtaskTimeFor).
    const kids = (Array.isArray(j.subtasks) ? j.subtasks : []).filter((s) => s && String(s.id) !== String(j.id) && (s.parent == null || String(s.parent) === String(j.id)));
    let subMs = 0, subEst = 0;
    for (const s of kids) { subMs += Number(s.time_spent) || 0; subEst += Number(s.time_estimate) || 0; }
    const est0 = Number(j.time_estimate) || 0;
    const subtasksMs = subMs >= 60000 && est0 > 0 && est0 >= subEst ? subMs : 0;
    const t = {
      subtasksMs,
      id: String(j.id), name: j.name || "(task)", url: j.url || "https://app.clickup.com/t/" + j.id,
      estimateMs: Number(j.time_estimate) || 0, status: (j.status && j.status.status) || "",
      spentAllMs: Number(j.time_spent) || 0, // everyone's time on it (the estimate is the task's)
      dueDateMs: j.due_date ? Number(j.due_date) : null, startDateMs: j.start_date ? Number(j.start_date) : null, client: (j.list && j.list.name) || "",
      assigneeCount: Array.isArray(j.assignees) ? j.assignees.length : 0, listId: j.list && j.list.id ? String(j.list.id) : "",
      description: String(j.text_content || j.description || "").trim(),
    };
    this.taskCache.set(String(id), { at: Date.now(), t });
    return t;
  }

  async running() {
    const j = await this.req("/team/" + this.teamId + "/time_entries/current");
    const d = j && j.data;
    if (!d || !d.task) return null;
    let description = d.description || "";
    // Notes are only what the person writes: an old auto-run label on the running entry is cleared.
    if (d.id != null && /^Auto-run queue \(\d+ of \d+\)$/.test(description.trim())) { await this.setEntryNote(String(d.id), "").then(() => { description = ""; }).catch(() => {}); }
    return { entryId: d.id != null ? String(d.id) : null, taskId: String(d.task.id), taskName: d.task.name || "", startMs: Number(d.start) || Date.now(), description };
  }

  // My time entries today: total, and per task.
  async todayEntries() {
    const { start, end } = ClickUp.dayBounds();
    const j = await this.req("/team/" + this.teamId + "/time_entries?start_date=" + start + "&end_date=" + end + "&assignee=" + this.userId);
    const byTask = new Map();
    let total = 0;
    for (const e of (j && j.data) || []) {
      const dur = Number(e.duration) || 0;
      if (dur <= 0 || !Number(e.end)) continue; // the running one is added live
      total += dur;
      const id = e.task && e.task.id ? String(e.task.id) : "";
      if (id) byTask.set(id, (byTask.get(id) || 0) + dur);
    }
    return { total, byTask };
  }

  // My time on one task over the last year, without the running entry (the
  // strip adds that live). For the hover card's "Overall 11h 39m / 7h". Cached
  // 5 minutes per task and timer.
  async trackedTotal(taskId, runStartMs) {
    const key = String(taskId) + ":" + (runStartMs || "");
    const hit = this.totalCache.get(key);
    if (hit && Date.now() - hit.at < 300000) return hit.ms;
    const { end } = ClickUp.dayBounds();
    const j = await this.req("/team/" + this.teamId + "/time_entries?start_date=" + (end - 365 * 86400000) + "&end_date=" + end + "&task_id=" + encodeURIComponent(String(taskId)) + "&assignee=" + this.userId);
    let ms = 0;
    for (const e of (j && j.data) || []) {
      const dur = Number(e.duration) || 0;
      if (dur <= 0 || !Number(e.end) || (runStartMs && Number(e.start) === Number(runStartMs))) continue;
      ms += dur;
    }
    this.totalCache.set(key, { at: Date.now(), ms });
    if (this.totalCache.size > 40) this.totalCache.delete(this.totalCache.keys().next().value);
    return ms;
  }

  // Open tasks assigned to me that are due today (for "Next" suggestions).
  async dueToday() {
    const { start, end } = ClickUp.dayBounds();
    const j = await this.req("/team/" + this.teamId + "/task?subtasks=true&include_closed=false&assignees[]=" + this.userId +
      "&due_date_gt=" + (start - 1) + "&due_date_lt=" + (end + 1));
    return ((j && j.tasks) || [])
      .filter((t) => !DONE_RE.test(String((t.status && t.status.status) || "")) && !EXTRA_RE.test(t.name || "") && (t.assignees || []).length <= 1)
      .map((t) => ({ id: String(t.id), name: t.name || "(task)", prio: PRIO[String((t.priority && t.priority.priority) || "").toLowerCase()] ?? 4, due: Number(t.due_date) || 0, client: (t.list && t.list.name) || "" }))
      .sort((a, b) => a.prio - b.prio || a.due - b.due);
  }

  // The recurring "Extra Task(s)" assigned to me (looked up once an hour).
  async extraTask() {
    const d0 = new Date().setHours(0, 0, 0, 0), rank = (t) => { const d = Number(t.due_date) || 0; return d >= d0 ? d : d ? 9e15 - d : 8e15; }; // this week's, not last week's still open one
    if (this.extra && Date.now() - this.extra.at < 3600000) return this.extra;
    let found = null;
    for (let page = 0; page < 3 && !found; page++) {
      const j = await this.req("/team/" + this.teamId + "/task?page=" + page + "&subtasks=true&include_closed=false&assignees[]=" + this.userId);
      const tasks = (j && j.tasks) || [];
      const hit = tasks.filter((t) => EXTRA_RE.test(t.name || "")).sort((a, b) => rank(a) - rank(b))[0];
      if (hit) found = { id: String(hit.id), name: hit.name };
      if (tasks.length < 100) break;
    }
    this.extra = { ...(found || { id: null, name: "" }), at: Date.now() };
    return this.extra;
  }

  async setStatus(taskId, status) {
    const path = "/task/" + encodeURIComponent(taskId);
    // Completing moves the due date to the completion day (same rule as the extension); a refused date never blocks it.
    if (/^(complete|completed|done|closed|resolved)$/i.test(String(status || "").trim())) {
      try { await this.req(path, { method: "PUT", body: JSON.stringify({ status, due_date: Date.now(), due_date_time: false }) }); }
      catch (e) { await this.req(path, { method: "PUT", body: JSON.stringify({ status }) }); }
    } else await this.req(path, { method: "PUT", body: JSON.stringify({ status }) });
    this.taskCache.delete(String(taskId));
  }
  // A date-only due date ("Done today" sets today's).
  async setDue(taskId, ms) {
    await this.req("/task/" + encodeURIComponent(taskId), { method: "PUT", body: JSON.stringify({ due_date: Number(ms), due_date_time: false }) });
    this.taskCache.delete(String(taskId));
  }
  // The task as the details panel shows it (fresh, with the Markdown description and the list's statuses).
  async details(taskId) {
    const j = await this.req("/task/" + encodeURIComponent(taskId) + "?include_markdown_description=true");
    let statuses = [];
    const listId = j.list && j.list.id;
    if (listId) {
      const hit = (this.statusCache || (this.statusCache = new Map())).get(String(listId));
      if (hit && Date.now() - hit.at < 600000) statuses = hit.s;
      else {
        const l = await this.req("/list/" + encodeURIComponent(listId)).catch(() => null);
        statuses = ((l && l.statuses) || []).map((x) => ({ name: x.status, color: x.color || "" }));
        this.statusCache.set(String(listId), { at: Date.now(), s: statuses });
      }
    }
    return {
      id: String(j.id), name: j.name || "", url: j.url || "", status: (j.status && j.status.status) || "", statuses,
      priority: j.priority && j.priority.id ? Number(j.priority.id) : 0,
      startMs: j.start_date ? Number(j.start_date) : null, dueMs: j.due_date ? Number(j.due_date) : null,
      estimateMs: Number(j.time_estimate) || 0, spentMs: Number(j.time_spent) || 0,
      description: String(j.markdown_description || j.text_content || j.description || ""),
      assignees: (j.assignees || []).map((a) => a.username || a.email || "").filter(Boolean),
      tags: (j.tags || []).map((t) => t.name).filter(Boolean), client: (j.list && j.list.name) || "",
    };
  }
  // Edit fields from the tracker: name, status, priority (1-4, 0 = none), start / due date (ms or null),
  // time estimate (ms) and the description (Markdown, so its line breaks and format stay).
  async update(taskId, f) {
    const body = {};
    if (typeof f.name === "string" && f.name.trim()) body.name = f.name.trim().slice(0, 500);
    if (typeof f.status === "string" && f.status) body.status = f.status;
    if (f.priority !== undefined) body.priority = Number(f.priority) || null;
    if (f.startMs !== undefined) { body.start_date = f.startMs ? Number(f.startMs) : null; body.start_date_time = false; }
    if (f.dueMs !== undefined) { body.due_date = f.dueMs ? Number(f.dueMs) : null; body.due_date_time = false; }
    if (f.estimateMs !== undefined) body.time_estimate = Math.max(0, Math.round(Number(f.estimateMs) || 0));
    if (typeof f.description === "string") body.markdown_content = notTooLong(f.description, 20000, "The description");
    if (!Object.keys(body).length) return;
    await this.req("/task/" + encodeURIComponent(taskId), { method: "PUT", body: JSON.stringify(body) });
    this.taskCache.delete(String(taskId));
  }
  // Every list in the workspace, for New task (spaces -> folders with their lists + folderless lists).
  // About two calls per space; kept 6 hours.
  async lists(force) {
    if (!force && this.listCache && Date.now() - this.listCache.at < 6 * 3600000) return this.listCache.list;
    const out = new Map(), seenF = new Set();
    const add = (l, where) => { if (l && l.id != null && !out.has(String(l.id))) out.set(String(l.id), { id: String(l.id), name: String(l.name || ""), where: String(where || "") }); };
    const soft = (e) => { if (e && e.status === 429) throw e; };
    const doFolder = async (id, name) => {
      id = String(id); if (seenF.has(id)) return; seenF.add(id);
      try { const lj = await this.req("/folder/" + encodeURIComponent(id) + "/list?archived=false"); for (const l of (lj && lj.lists) || []) add(l, name || (l.folder && l.folder.name) || ""); } catch (e) { soft(e); }
    };
    // Shared with me (a client folder shared with the team isn't in any of my spaces).
    try {
      const sj = await this.req("/team/" + this.teamId + "/shared");
      const sh = (sj && sj.shared) || {};
      for (const l of sh.lists || []) add(l, "");
      for (const f of sh.folders || []) if (f && f.id != null) await doFolder(f.id, f.name);
    } catch (e) { soft(e); }
    // My spaces: their folders (each with its lists) and folderless lists.
    try {
      const sp = await this.req("/team/" + this.teamId + "/space?archived=false");
      await Promise.all(((sp && sp.spaces) || []).map(async (s) => {
        try {
          const f = await this.req("/space/" + s.id + "/folder?archived=false");
          for (const fo of (f && f.folders) || []) { seenF.add(String(fo.id)); for (const l of fo.lists || []) add(l, fo.name); }
          const fl = await this.req("/space/" + s.id + "/list?archived=false");
          for (const l of (fl && fl.lists) || []) add(l, s.name);
        } catch (e) { soft(e); }
      }));
    } catch (e) { soft(e); }
    // The folders my own open tasks are in.
    try {
      const tj = await this.req("/team/" + this.teamId + "/task?assignees[]=" + encodeURIComponent(this.userId || "") + "&subtasks=true&page=0");
      for (const t of (tj && tj.tasks) || []) {
        if (t.list && t.list.id && !out.has(String(t.list.id))) add({ id: t.list.id, name: t.list.name }, t.folder && !t.folder.hidden ? t.folder.name : "");
        if (t.folder && t.folder.id && !t.folder.hidden) await doFolder(t.folder.id, t.folder.name);
      }
    } catch (e) { soft(e); }
    const list = [...out.values()].sort((a, b) => a.name.localeCompare(b.name));
    if (!list.length) throw new Error("ClickUp gave no clients (lists) for this account.");
    this.listCache = { at: Date.now(), list };
    return list;
  }
  // New task (the dashboard's New task, from the tracker): assigned to me unless told otherwise.
  async createTask(listId, f) {
    const body = { name: String(f.name || "").trim().slice(0, 500) };
    if (!body.name) throw new Error("Give the task a name.");
    if (f.description) body.markdown_content = notTooLong(f.description, 20000, "The description");
    if (f.me !== false && this.userId) body.assignees = [Number(this.userId)];
    if (f.priority) body.priority = Number(f.priority);
    if (f.startMs) { body.start_date = Number(f.startMs); body.start_date_time = false; }
    if (f.dueMs) { body.due_date = Number(f.dueMs); body.due_date_time = false; }
    if (f.estimateMs) body.time_estimate = Math.round(Number(f.estimateMs));
    const j = await this.req("/list/" + encodeURIComponent(listId) + "/task", { method: "POST", body: JSON.stringify(body) });
    return { id: String(j.id), url: j.url || "https://app.clickup.com/t/" + j.id, name: j.name || body.name };
  }
  // Time worked but not tracked: one entry ending now.
  async addTime(taskId, ms, description) {
    const dur = Math.round(Number(ms) || 0);
    if (dur < 60000) throw new Error("Add at least 1 minute.");
    const body = { tid: String(taskId), start: Date.now() - dur, duration: dur, description: String(description || "Added from the tracker").slice(0, 500) };
    await this.req("/team/" + this.teamId + "/time_entries", { method: "POST", body: JSON.stringify(body) });
    this.taskCache.delete(String(taskId));
    for (const k of [...this.totalCache.keys()]) if (k.startsWith(String(taskId) + ":")) this.totalCache.delete(k);
  }
  async stopTimer() { await this.req("/team/" + this.teamId + "/time_entries/stop", { method: "POST" }); }
  async startTimer(taskId, description) {
    const body = { tid: String(taskId) };
    if (description) body.description = String(description).slice(0, 500);
    await this.req("/team/" + this.teamId + "/time_entries/start", { method: "POST", body: JSON.stringify(body) });
  }
  async setEntryNote(entryId, description) {
    await this.req("/team/" + this.teamId + "/time_entries/" + encodeURIComponent(entryId), { method: "PUT", body: JSON.stringify({ description: String(description || "").slice(0, 500) }) });
  }

  async comments(taskId) {
    const j = await this.req("/task/" + encodeURIComponent(taskId) + "/comment");
    return ((j && j.comments) || []).map((c) => ({
      who: (c.user && (c.user.username || c.user.email)) || "Someone",
      userId: c.user && c.user.id != null ? String(c.user.id) : "",
      at: Number(c.date) || 0,
      text: (c.comment_text || (Array.isArray(c.comment) ? c.comment.map((x) => x.text || "").join("") : "") || "").trim(),
    })).filter((c) => c.text).sort((a, b) => b.at - a.at);
  }
  // Files go to the task as attachments (ClickUp can't put files in a comment),
  // then the comment lists them.
  async comment(taskId, text, files) {
    notTooLong(text, 5000, "The comment"); // before any file goes up
    const links = [];
    for (const f of (files || []).slice(0, 10)) {
      const fd = new FormData();
      fd.append("attachment", new Blob([Buffer.from(f.b64 || "", "base64")], { type: f.type || "application/octet-stream" }), String(f.name || "file").slice(0, 120));
      const j = await this.req("/task/" + encodeURIComponent(taskId) + "/attachment", { method: "POST", body: fd });
      links.push((f.name || "file") + (j && j.url ? ": " + j.url : ""));
    }
    const body = [String(text || "").trim(), links.length ? "Attached: " + links.join("\n") : ""].filter(Boolean).join("\n\n");
    if (body) await this.req("/task/" + encodeURIComponent(taskId) + "/comment", { method: "POST", body: JSON.stringify({ comment_text: body, notify_all: false }) });
  }
}

// Too long is said, never cut off without a word.
function notTooLong(s, max, what) {
  s = String(s || "");
  if (s.length > max) throw new Error(what + " is too long (" + s.length.toLocaleString() + " characters, " + max.toLocaleString() + " at most here) - nothing was saved.");
  return s;
}
module.exports = { ClickUp, EXTRA_RE, DONE_RE };
