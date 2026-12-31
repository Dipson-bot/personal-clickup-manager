// lib-clickup.js
// -----------------------------------------------------------------------------
// A tiny read-only client for the ClickUp API (v2). It answers two questions:
//   1. "How much time estimate is on the tasks due today that are assigned to
//       me, and how does that compare to my daily target?"
//   2. "How much of a specific deadline task's estimate should count toward
//       today?" (divided by 5 for Mon-Fri weekly tasks)
//
// Auth is a ClickUp *personal API token* (starts with `pk_`), which ANY member
// can generate (ClickUp → avatar → Settings → Apps → API Token) - no admin /
// team-lead role required. It is passed in the Authorization header and, in this
// extension, stored obfuscated at rest exactly like the other secrets.
//
// Runs from the background service worker, which has `https://api.clickup.com/*`
// in host_permissions, so these cross-origin fetches are not subject to CORS.
// -----------------------------------------------------------------------------

const API = "https://api.clickup.com/api/v2";

// time_estimate / time_spent come back from ClickUp in MILLISECONDS.
const MS_PER_HOUR = 3600000;

// Safety cap so a misconfiguration can never spin the pager forever. 100 tasks
// per page × 20 = 2000 tasks due in a single day would be absurd already.
const MAX_PAGES = 20;

// How many team-task pages the roster harvest scans when building the member
// directory (up to 2000 accessible tasks → every assignee on them).
const ROSTER_SCAN_PAGES = 20;

// Number of weekdays to divide a weekly deadline task's estimate across.
const WEEKDAY_COUNT = 5;

// Request meter: when ClickUp answers 429, say how many requests went out in the
// last minute and to which endpoints, so a rate-limit report comes with numbers.
// Visible in the service-worker console (chrome://extensions -> service worker).
const reqLog = []; // [at, endpoint]
function meterRequest(path) {
  const now = Date.now();
  reqLog.push([now, String(path).replace(/\/[0-9a-z]{6,}(?=\/|$)/gi, "/:id")]);
  while (reqLog.length && now - reqLog[0][0] > 60000) reqLog.shift();
}
function reportRateLimit() {
  const by = {};
  for (const [, p] of reqLog) by[p] = (by[p] || 0) + 1;
  const top = Object.entries(by).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([p, n]) => n + " x " + p).join(", ");
  console.warn("[ClickUp] 429 after " + reqLog.length + " requests in the last minute: " + top);
  return top;
}

// Rate record (ClickUp setup shows it): per day, how often ClickUp itself said 429
// ("hit"), how often the guard below had to hold requests back ("slowed"), how
// long, and the busiest minute. Kept 14 days in storage cuRateStats.
export const RATE_DAYS = 14;
export function rateBump(stats, kind, now, extra) {
  const d = new Date(now), day = d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  const out = { days: { ...((stats && stats.days) || {}) }, last429: (stats && stats.last429) || null };
  const t = { hit: 0, slowed: 0, waitMs: 0, peak: 0, ...(out.days[day] || {}) };
  if (kind === "hit") { t.hit++; out.last429 = { at: now, top: (extra && extra.top) || "" }; }
  else if (kind === "slowed") { t.slowed++; t.waitMs += Math.round((extra && extra.ms) || 0); }
  else if (kind === "peak") t.peak = Math.max(t.peak, (extra && extra.n) || 0);
  out.days[day] = t;
  for (const k of Object.keys(out.days).sort().slice(0, -RATE_DAYS)) delete out.days[k];
  return out;
}
let rateQ = [], rateT = 0;
function rateNote(kind, extra) {
  rateQ.push([kind, Date.now(), extra]);
  if (rateT || typeof chrome === "undefined" || !chrome.storage) return;
  rateT = setTimeout(async () => {
    rateT = 0;
    const q = rateQ; rateQ = [];
    try {
      const g = await chrome.storage.local.get("cuRateStats");
      let st = g.cuRateStats || null;
      for (const [k, at, x] of q) st = rateBump(st, k, at, x);
      await chrome.storage.local.set({ cuRateStats: st });
    } catch (e) {}
  }, 3000);
}

// ---------- low-level fetch ----------
// Build a typed 429 error, reading ClickUp's Retry-After / X-RateLimit-Reset
// headers so callers can back off for exactly the window the API asks for
// (falling back to ~1 min, clamped to a sane range).
function rateLimitError(res) {
  let ms = 0;
  try {
    const ra = res && res.headers && res.headers.get("Retry-After");
    if (ra != null && ra !== "") {
      const secs = Number(ra);
      if (Number.isFinite(secs)) ms = secs * 1000;
    }
    if (!ms) {
      const reset = res && res.headers && res.headers.get("X-RateLimit-Reset");
      if (reset) {
        const deltaMs = Number(reset) * 1000 - Date.now(); // ClickUp: epoch seconds
        if (Number.isFinite(deltaMs) && deltaMs > 0) ms = deltaMs;
      }
    }
  } catch (e) {}
  if (!ms || !Number.isFinite(ms)) ms = 60000;
  ms = Math.max(1000, Math.min(120000, ms));
  const err = new Error("ClickUp rate limit hit - try again in a minute.");
  err.status = 429;
  err.retryAfterMs = ms;
  return err;
}

// ---------- one guard in front of EVERY ClickUp request ----------
// ClickUp allows about 100 requests a minute per token, shared by everything the
// extension does. Bursts (a refresh, Explore, the weekly rebuild, many task
// details at once) used to go out all together and tip it over, and after a 429
// further requests kept going out and stretched the penalty. Every request now
// passes through guardedFetch (per token):
//  - at most RL_CONCURRENT in flight; the rest queue;
//  - at most RL_PER_MIN started in any 60 s; the next waits for a slot;
//  - ClickUp's own X-RateLimit-Remaining, which also counts what the ClickUp Tracker,
//    another Chrome profile or another computer sent with the same token, and what went
//    out before this worker was restarted: at RL_LOW or less everything waits for its
//    X-RateLimit-Reset, background work already at RL_BG_LEAVE;
//  - after a 429, nothing goes out for that token until the wait ClickUp asked for.
// A short wait is simply waited out; one longer than RL_MAX_WAIT_MS fails at once
// with the usual rate-limit error (status 429) instead of hanging the caller.
const RL_PER_MIN = 90, RL_CONCURRENT = 4, RL_LOW = 5, RL_BG_LEAVE = 35, RL_MAX_WAIT_MS = 20000;
// Two lanes. Background work (the timed refresh, getting recently used views
// ready ahead of time) carries a "bg" token: it never goes ahead of a request
// someone is waiting for, keeps one of the 4 slots free for them, uses at most
// RL_BG_PER_MIN of the minute, and waits longer instead of failing. Everything
// else (what you clicked, an open page loading) is the fast lane, as before.
const RL_BG_PER_MIN = 60, RL_BG_MAX_WAIT_MS = 90000;
export function bgToken(t) {
  if (t == null || (typeof t === "object" && t.bg)) return t;
  const s = new String(String(t)); // still a token everywhere it's used as text
  s.bg = true;
  return s;
}
const isBg = (t) => !!(t && typeof t === "object" && t.bg);
// A request someone asked for but that runs in the background while the page
// waits for it (Explore tasks): it goes in the fast lane, but may wait as long
// as background work for a free slot instead of failing after 20 seconds - right
// after the extension starts, the refresh uses most of the minute.
export function patientToken(t) {
  if (t == null || (typeof t === "object" && (t.bg || t.patient))) return t;
  const s = new String(String(t));
  s.patient = true;
  return s;
}
const isPatient = (t) => !!(t && typeof t === "object" && t.patient);
const rlState = new Map(); // token -> { sent: [startedAt], inFlight, waiters: [], pausedUntil }
function rlOf(token) {
  const k = String(token || "");
  let st = rlState.get(k);
  if (!st) { st = { sent: [], inFlight: 0, waiters: [], pausedUntil: 0, fgWaiting: 0, left: Infinity, resetAt: 0 }; rlState.set(k, st); }
  return st;
}
const rlSleep = (ms) => new Promise((r) => setTimeout(r, ms));
function rlPausedError(waitMs) {
  const err = new Error("ClickUp rate limit hit - try again in a minute.");
  err.status = 429;
  err.retryAfterMs = Math.max(1000, Math.min(120000, Math.round(waitMs)));
  return err;
}
async function guardedFetch(token, url, init) {
  const st = rlOf(token);
  const bg = isBg(token);
  const t0 = Date.now();
  let slowNoted = false;
  if (!bg) st.fgWaiting++;
  try {
    for (;;) {
      const now = Date.now();
      let wait = 0;
      if (st.pausedUntil > now) wait = st.pausedUntil - now;
      else {
        while (st.sent.length && now - st.sent[0] >= 60000) st.sent.shift();
        if (st.resetAt <= now) st.left = Infinity; // a new minute at ClickUp: its next answer says how many
        if (st.left <= (bg ? RL_BG_LEAVE : RL_LOW)) wait = st.resetAt - now + 50;
        else if (st.sent.length >= RL_PER_MIN) wait = 60000 - (now - st.sent[0]) + 50;
        else if (bg && st.sent.length >= RL_BG_PER_MIN) wait = 60000 - (now - st.sent[st.sent.length - RL_BG_PER_MIN]) + 50;
        else if (bg && (st.fgWaiting > 0 || st.inFlight >= RL_CONCURRENT - 1)) wait = 250; // someone is waiting: after them
      }
      if (wait > 0) {
        if (wait >= 2000 && !slowNoted) { slowNoted = true; rateNote("slowed", { ms: wait }); }
        if (now + wait - t0 > (bg || isPatient(token) ? RL_BG_MAX_WAIT_MS : RL_MAX_WAIT_MS)) {
          const w = st.waiters.shift(); // giving up: pass the turn on, or the ones behind wait forever
          if (w) w();
          throw rlPausedError(wait);
        }
        await rlSleep(wait);
        continue;
      }
      if (st.inFlight >= RL_CONCURRENT) { await new Promise((r) => st.waiters.push(r)); continue; }
      break;
    }
  } finally { if (!bg) st.fgWaiting--; }
  st.inFlight++;
  st.sent.push(Date.now());
  st.left--;
  if (st.sent.length >= 40 && st.sent.length % 10 === 0) rateNote("peak", { n: st.sent.length }); // a busy minute
  try {
    // A read that never answers (the computer slept mid-request) would hold its slot, and whoever waits for it, forever.
    const res = await fetch(url, init && init.method === "GET" && !init.signal ? { ...init, signal: AbortSignal.timeout(90000) } : init);
    try {
      const h = res && res.headers;
      const remRaw = h && h.get ? h.get("X-RateLimit-Remaining") : null;
      const resetRaw = h && h.get ? h.get("X-RateLimit-Reset") : null;
      const until = Math.min(Number(resetRaw) * 1000, Date.now() + 65000); // epoch seconds
      if (remRaw != null && remRaw !== "" && Number.isFinite(Number(remRaw)) && until > Date.now()) {
        const left = Number(remRaw) - (st.inFlight - 1); // the ones still on their way count too
        st.left = Math.abs(st.resetAt - until) < 3000 ? Math.min(st.left, left) : left; // answers of the same minute may arrive out of order
        st.resetAt = until;
      }
    } catch (e) {}
    if (res && res.status === 429) {
      st.pausedUntil = Math.max(st.pausedUntil, Date.now() + rateLimitError(res).retryAfterMs);
      const by = {};
      for (const [, p] of reqLog) by[p] = (by[p] || 0) + 1;
      rateNote("hit", { top: Object.entries(by).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([p, n]) => n + "× " + p).join(", ") });
    }
    return res;
  } finally {
    st.inFlight--;
    const w = st.waiters.shift();
    if (w) w();
  }
}

// Any other ClickUp call (a page of tasks built by hand, an upload) through the
// same guard, so it counts against the same minute and waits its turn.
export function cuRawFetch(token, url, init) { meterRequest(String(url).replace(API, "")); return guardedFetch(token, url, init); }

// Wraps one ClickUp GET. Throws a typed-ish Error with a `.status` so callers
// can tell "bad token" (401) apart from "network died".
async function cuFetch(token, path, params) {
  meterRequest(path);
  const url = new URL(API + path);
  if (params) {
    for (const [k, v] of params) url.searchParams.append(k, v);
  }
  let res;
  try {
    res = await guardedFetch(token, url.toString(), {
      method: "GET",
      headers: { Authorization: token, "Content-Type": "application/json" },
    });
  } catch (e) {
    if (e && e.status === 429) throw e; // the guard said wait (see guardedFetch)
    const err = new Error("Couldn't reach ClickUp (network error).");
    err.status = 0;
    throw err;
  }
  if (res.status === 401 || res.status === 403) {
    const err = new Error("ClickUp rejected the token - check it's correct and not revoked.");
    err.status = res.status;
    throw err;
  }
  if (res.status === 429) {
    reportRateLimit();
    throw rateLimitError(res);
  }
  if (!res.ok) {
    const err = new Error("ClickUp API error (HTTP " + res.status + ").");
    err.status = res.status;
    throw err;
  }
  const j = await res.json();
  if (path.includes("/task")) await addKeptSpent(j);
  return j;
}

// Wraps one ClickUp POST (JSON body). Same typed-error mapping as cuFetch so
// callers can tell "bad token" (401/403) from rate-limit (429) from network (0),
// but also surfaces ClickUp's own error text (e.g. "Time entry already running")
// so the UI can show something actionable instead of a bare status code.
async function cuPost(token, path, body) {
  meterRequest(path);
  let res;
  try {
    res = await guardedFetch(token, API + path, {
      method: "POST",
      headers: { Authorization: token, "Content-Type": "application/json" },
      body: JSON.stringify(body || {}),
    });
  } catch (e) {
    if (e && e.status === 429) throw e; // the guard said wait (see guardedFetch)
    const err = new Error("Couldn't reach ClickUp (network error).");
    err.status = 0;
    throw err;
  }
  if (res.status === 401 || res.status === 403) {
    const err = new Error("ClickUp rejected the token - check it's correct and not revoked.");
    err.status = res.status;
    throw err;
  }
  if (res.status === 429) {
    reportRateLimit();
    throw rateLimitError(res);
  }
  if (!res.ok) {
    let detail = "";
    try {
      const j = await res.json();
      const m = j && (j.err || j.error || j.ECODE);
      if (m) detail = ": " + m;
    } catch (e2) {}
    const err = new Error("ClickUp API error (HTTP " + res.status + ")" + detail + ".");
    err.status = res.status;
    throw err;
  }
  return res.json();
}

// PUT sibling of cuPost - same auth + error mapping, used to mutate a task (e.g.
// change its status). ClickUp surfaces an invalid-status name as a 4xx with a
// message body, which we bubble up verbatim so the UI can show it in the row hint.
async function cuPut(token, path, body) {
  meterRequest(path);
  let res;
  try {
    res = await guardedFetch(token, API + path, {
      method: "PUT",
      headers: { Authorization: token, "Content-Type": "application/json" },
      body: JSON.stringify(body || {}),
    });
  } catch (e) {
    if (e && e.status === 429) throw e; // the guard said wait (see guardedFetch)
    const err = new Error("Couldn't reach ClickUp (network error).");
    err.status = 0;
    throw err;
  }
  if (res.status === 401 || res.status === 403) {
    const err = new Error("ClickUp rejected the token - check it's correct and not revoked.");
    err.status = res.status;
    throw err;
  }
  if (res.status === 429) {
    reportRateLimit();
    throw rateLimitError(res);
  }
  if (!res.ok) {
    let detail = "";
    try {
      const j = await res.json();
      const m = j && (j.err || j.error || j.ECODE);
      if (m) detail = ": " + m;
    } catch (e2) {}
    const err = new Error("ClickUp API error (HTTP " + res.status + ")" + detail + ".");
    err.status = res.status;
    throw err;
  }
  return res.json();
}

// Fetch team time entries, asking ClickUp server-side for `assigneeIds` when
// given. Without the `assignee` param this endpoint ONLY returns the token
// owner's own entries, so a department/single-user scope (e.g. a teammate's
// tracked time) requires it. That param is Owner/Admin-only; if ClickUp rejects
// it (403), retry without it and let the callers client-side-filter whatever
// the endpoint returns (best effort). 401/429 are rethrown untouched.
// The answer carries `__scoped`: true only when ClickUp accepted the `assignee`
// param, so the entries really are the people asked for. Callers MUST check it -
// an unscoped answer is the token owner's own time, and filtering that down to
// other people leaves nothing, which is where "tracked 0m" for a whole team came
// from (it looked like nobody had tracked anything, not like a refused request).
async function cuFetchTimeEntries(token, teamId, params, assigneeIds) {
  const want = assigneeIds && assigneeIds.length;
  if (want) {
    const scoped = params.concat([["assignee", assigneeIds.map(String).join(",")]]);
    try {
      const j = await cuFetch(token, "/team/" + teamId + "/time_entries", scoped);
      if (j && typeof j === "object") j.__scoped = true;
      return addKeptEntries(j, params, assigneeIds);
    } catch (e) {
      if (e.status === 401 || e.status === 429) throw e;
    }
  }
  const j = await cuFetch(token, "/team/" + teamId + "/time_entries", params);
  if (j && typeof j === "object") j.__scoped = !want; // unscoped request = nothing was asked for
  return addKeptEntries(j, params, null); // the token owner's own entries: all kept ones count
}

// ---------- identity + workspaces ----------
// The token's own user. Its `id` is what the task filter's assignees[] wants.
export async function getUser(token) {
  const j = await cuFetch(token, "/user");
  const u = (j && j.user) || {};
  // Profile bits for the team hub (who posted what): taken from ClickUp only.
  return { id: u.id, username: u.username || "", email: u.email || "", profilePicture: u.profilePicture || "", color: u.color || "", initials: u.initials || "" };
}

// Workspaces ("teams") the token can see. Most people have exactly one.
export async function getTeams(token) {
  const j = await cuFetch(token, "/team");
  const teams = Array.isArray(j && j.teams) ? j.teams : [];
  return teams.map((t) => ({ id: String(t.id), name: t.name || ("Workspace " + t.id) }));
}

// When each member was last active in ClickUp itself: { userId: ms }. Members ClickUp gives no time for are left out.
export async function getMembersActive(token, teamId) {
  const j = await cuFetch(token, "/team"), out = {};
  const t = ((j && j.teams) || []).find((x) => String(x && x.id) === String(teamId));
  for (const m of (t && t.members) || []) { const u = m && m.user; if (u && u.id != null && Number(u.last_active) > 0) out[u.id] = Number(u.last_active); }
  return out;
}

// All assignable users in a workspace (members + guests). This powers the
// Department Creator's search-as-you-type suggestion box AND the multi-assignee
// task queries in the Filter card.
//
// Importantly: there is NO documented v2 endpoint that reliably lists every,
// named, member for a plain (non-Enterprise) personal token - "Get User" is
// Enterprise-only, and the list/task member endpoints are per-item. POST the
// Authorized Teams response (GET /team) sometimes only carries {id, role} with no
// name. So the dependable, token-agnostic NAME source is the TEAM TASK query we
// already use elsewhere: GET /team/{id}/task returns the `assignees` array on
// every accessible task, carrying id + username + email. We probe the cheap roster
// shapes first, then always enrich with a task-assignee scan.
// ---- workspace tags (the "By tag" dropdown) ----
// Normalise whatever ClickUp calls a tag into a clean, de-duplicated, sorted list
// of NAMES. PURE and exported so the spelling rules are pinned down by a test:
// ClickUp matches tag names EXACTLY, so the name we send must be the name
// ClickUp gave us - never lower-cased, never trimmed of interior spaces. Only
// duplicates that differ by case collapse, and then the FIRST spelling wins,
// which is ClickUp's own.
export function cuTagNames(list) {
  const out = [];
  const seen = new Set();
  for (const raw of Array.isArray(list) ? list : []) {
    // Only a string or a {name} object is a tag. Anything else (a number, a
    // boolean, null) would otherwise be stringified into a tag called "false"
    // or "0" and offered to the user as if ClickUp had said so.
    let v = null;
    if (typeof raw === "string") v = raw;
    else if (raw && typeof raw === "object") v = raw.name != null ? raw.name : (raw.tag && raw.tag.name);
    if (typeof v !== "string") continue;
    const name = v.replace(/\s+/g, " ").trim();
    if (!name) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(name);
  }
  return out.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
}

// Every tag in the workspace, for the Bulk edit "By tag" dropdown: one cheap call,
// no paging in practice, and the names come straight from ClickUp so a typo in a
// tag name is impossible. Members can read their own workspace's tags; if a plan
// refuses the call the caller falls back to the tags seen on real tasks.
export async function fetchWorkspaceTags(token, teamId) {
  const j = await cuFetch(token, "/team/" + teamId + "/tag");
  const list = Array.isArray(j) ? j : (j && (j.tags || j.tag_names)) || [];
  return { tags: cuTagNames(list) };
}

// The workspace member directory. `adminToken` is optional and only ever used to
// make the list MORE complete: a workspace-wide list needs workspace-level
// access, so a personal member token can be refused (or come back with only the
// team they happen to be in) while an Admin API token sees everybody, guests
// included. Pass it and the two results are merged, so a partial answer from one
// token is topped up by the other instead of being thrown away.
export async function fetchTeamMembers(token, teamId, adminToken) {
  const map = new Map();
  await probeDirectRoster(token, teamId, map);
  const wide = typeof adminToken === "string" && adminToken.trim() ? adminToken.trim() : "";
  const isWide = wide && wide !== String(token || "").trim();
  if (isWide) await probeDirectRoster(wide, teamId, map);
  // Scan tasks with the widest token we have, since it is the only one guaranteed
  // to see another person's work - a member's personal token simply cannot.
  const scanToken = isWide ? wide : token;
  const anyRealName = [...map.values()].some((m) => !/^User \d+$/.test(m.name));
  if (!anyRealName) {
    // Roster endpoints gave nothing (or ids without names): the task scan is the
    // one source guaranteed to carry usernames - run it fully.
    await harvestAssigneesFromTasks(scanToken, teamId, map, ROSTER_SCAN_PAGES);
  } else {
    await harvestAssigneesFromTasks(scanToken, teamId, map, 4); // light enrichment only
  }
  return [...map.values()].sort((a, b) => (a.name || a.email || "").localeCompare(b.name || b.email || ""));
}

function addRosterEntry(map, user) {
  if (!user || user.id == null) return;
  const id = String(user.id);
  const name = String(user.username || user.name || user.email || ("User " + id)).trim() || ("User " + id);
  const email = typeof user.email === "string" ? user.email.trim() : "";
  // Workspace role, when the roster endpoint gave one: 1 = owner, 2 = admin,
  // 3 = member, 4 = guest. Some responses send a number, some {id, name}, and the
  // task-assignee scan (the name source) carries none at all - so this stays
  // null when ClickUp didn't say, and callers must not read "unknown" as "member".
  const role = cuRoleId(user.role);
  const prev = map.get(id);
  if (!prev) {
    map.set(id, { id, name, email, role });
  } else {
    if (/^User \d+$/.test(prev.name) && !/^User \d+$/.test(name)) prev.name = name;
    if (email && !prev.email) prev.email = email;
    if (role != null) prev.role = role;
  }
}

// Role -> the numeric id ClickUp uses (1 owner, 2 admin, 3 member, 4 guest),
// accepting either a number or an {id, name} object. null = not stated.
function cuRoleId(role) {
  const n = role && typeof role === "object" ? role.id : role;
  const byName = { owner: 1, admin: 2, member: 3, guest: 4 };
  if (typeof n === "number" && Number.isFinite(n)) return n;
  if (typeof n === "string" && /^\d+$/.test(n.trim())) return Number(n.trim());
  const name = role && typeof role === "object" ? String(role.name || "") : String(role || "");
  const key = name.trim().toLowerCase();
  return byName[key] != null ? byName[key] : null;
}

// A member-directory response arrives in two shapes: wrapped as {user:{...}}
// (workspace details, Authorized Teams) or as a bare user object, and the wrapper
// is where ClickUp puts `role`. Flatten both into bare users and KEEP the role -
// dropping it is how a real workspace owner ends up reading as a plain member,
// which is how the "Whose tasks" picker used to stay hidden from an admin.
function rosterEntries(list) {
  const out = [];
  for (const e of Array.isArray(list) ? list : []) {
    if (e && typeof e === "object" && e.user && typeof e.user === "object") {
      const u = e.user;
      out.push(u.role == null && e.role != null ? { ...u, role: e.role } : u);
    } else if (e && typeof e === "object") {
      out.push(e);
    }
  }
  return out;
}

// ...including the separate `guests` array some responses use for the same people.
function entriesFromMemberJson(j) {
  const out = [];
  for (const r of ["members", "guests"]) out.push(...rosterEntries(j && j[r]));
  return out;
}

function addUids(map, entries) {
  for (const u of entries) addRosterEntry(map, u);
}

async function probeDirectRoster(token, teamId, map) {
  // 1) GET WORKSPACE DETAILS (GET /team/{id}) - the documented workspace-wide
  //    member list, and the one shape that carries EVERY user with their role,
  //    guests included. This is the source that stops a colleague being "missing"
  //    from the picker: a team roster only knows the team, and a task scan only
  //    knows whoever has recent tasks. Read a few pages, because a big workspace
  //    is paginated and stopping at one page is the same bug in a smaller hat.
  for (let page = 0; page < 6; page++) {
    let batch = [];
    try {
      const j = await cuFetch(token, "/team/" + teamId, page ? [["page", String(page)]] : []);
      batch = entriesFromMemberJson(j);
      addUids(map, batch);
    } catch (e) {
      // 403 on a member token, 404, or an enterprise-only shape -> the other
      // probes below still get a turn.
      if (page === 0) console.warn("[ClickUp] workspace member list unavailable:", e && e.message ? e.message : e);
      break;
    }
    if (batch.length < 100) break; // a full-ish page means there may be more
  }
  // 2) The Authorized Teams response (GET /team) carries each team's members
  //    array ({user:{...}} wrappers) - a single cheap call, no pagination. It can
  //    come back name-less ({id, role}), so don't treat it as final.
  try {
    const j = await cuFetch(token, "/team");
    const teams = Array.isArray(j && j.teams) ? j.teams : [];
    for (const t of teams) {
      if (String(t && t.id) !== String(teamId)) continue;
      addUids(map, rosterEntries(t && t.members));
      break;
    }
  } catch (e) {
    /* fall through to the per-team shapes below */
  }
  // 3) Legacy per-team roster shapes (also used by some docs/examples).
  for (const path of ["/team/" + teamId + "/user", "/team/" + teamId + "/member"]) {
    try {
      const j = await cuFetch(token, path);
      addUids(map, entriesFromMemberJson(j));
    } catch (e) {
      /* 403/404/enterprise-only → try the next shape */
    }
  }
}

// Harvest every unique assignee from the workspace's accessible tasks. The scan
// is deliberately unfiltered (all statuses, subtasks included) so we cover as
// many people as possible; `maxPages` bounds how many 100-task pages we consume.
async function harvestAssigneesFromTasks(token, teamId, map, maxPages) {
  for (let page = 0; page < maxPages; page++) {
    const params = [
      ["include_closed", "true"],
      ["subtasks", "true"],
      ["page", String(page)],
    ];
    let tasks = [];
    let lastPage = false;
    try {
      const j = await cuFetch(token, "/team/" + teamId + "/task", params);
      tasks = Array.isArray(j && j.tasks) ? j.tasks : [];
      lastPage = j.last_page === true;
    } catch (e) {
      if (page === 0) console.warn("[ClickUp] roster task-scan failed:", e && e.message ? e.message : e);
      break;
    }
    for (const t of tasks) {
      for (const a of Array.isArray(t && t.assignees) ? t.assignees : []) addRosterEntry(map, a);
    }
    if (tasks.length < 100 || lastPage) break;
  }
}

// Look for people by NAME, for when the roster is incomplete. Scans tasks and
// keeps any assignee whose name or email contains the query. The point is that
// someone in ClickUp but absent from every directory we can read is still
// reachable: their own tasks name them, and a task's assignee is a real user id
// from ClickUp, never a guess built out of the typed text.
export async function harvestAssigneeMatches(token, teamId, query, seenMap, maxPages) {
  const q = String(query || "").trim().toLowerCase();
  if (!q) return [];
  const found = new Map();
  for (let page = 0; page < (maxPages || 4); page++) {
    let tasks = [];
    let lastPage = false;
    try {
      const j = await cuFetch(token, "/team/" + teamId + "/task", [
        ["include_closed", "true"],
        ["subtasks", "true"],
        ["page", String(page)],
      ]);
      tasks = Array.isArray(j && j.tasks) ? j.tasks : [];
      lastPage = j.last_page === true;
    } catch (e) {
      if (page === 0) console.warn("[ClickUp] name search task-scan failed:", e && e.message ? e.message : e);
      break;
    }
    for (const t of tasks) {
      for (const a of Array.isArray(t && t.assignees) ? t.assignees : []) {
        if (!a || a.id == null) continue;
        const id = String(a.id);
        if (seenMap && seenMap.has(id)) continue; // already in the roster
        const name = String((a && (a.username || a.name)) || "").toLowerCase();
        const mail = String((a && a.email) || "").toLowerCase();
        if (name.indexOf(q) < 0 && mail.indexOf(q) < 0) continue;
        const u = { id: a.id, name: a.username || a.name || a.email || "", email: a.email || "", role: null };
        found.set(id, u);
      }
    }
    if (tasks.length < 100 || lastPage) break;
  }
  return [...found.values()];
}

// Verify a freshly-entered token and hand back everything the options page needs
// to finish setup (which workspace to use, who the token belongs to).
export async function verifyToken(token) {
  const user = await getUser(token);
  const teams = await getTeams(token);
  return { user, teams };
}

// ---------- the day's tasks ----------
// Local-day bounds [00:00:00.000, 23:59:59.999] for the timestamp `now`.
function localDayBounds(now) {
  const d = new Date(now);
  const start = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0, 0).getTime();
  const end = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59, 999).getTime();
  return { start, end };
}

// All tasks assigned to `userId` whose due date falls on the local day of `now`.
// We deliberately INCLUDE closed tasks (a task you finished today still counts
// toward the day's estimate) and subtasks (a lot of real work lives in them).
export async function getTasksDueToday(token, teamId, userId, now = Date.now()) {
  const { start, end } = localDayBounds(now);
  const out = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const params = [
      ["assignees[]", String(userId)],
      // ClickUp's filter is strictly greater/less-than, so nudge the bounds by 1ms.
      ["due_date_gt", String(start - 1)],
      ["due_date_lt", String(end + 1)],
      ["subtasks", "true"],
      ["include_closed", "true"],
      ["page", String(page)],
    ];
    const j = await cuFetch(token, "/team/" + teamId + "/task", params);
    const tasks = Array.isArray(j && j.tasks) ? j.tasks : [];
    for (const t of tasks) out.push(t);
    // v2 returns up to 100 per page; a short page (or last_page flag) means we're done.
    if (tasks.length < 100) break;
  }
  return out;
}

// Tasks assigned to the user that are due within [fromTs, toTs] (inclusive), any status.
export async function getTasksDueBetween(token, teamId, userId, fromTs, toTs) {
  const out = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const params = [
      ["assignees[]", String(userId)],
      ["due_date_gt", String(fromTs - 1)],
      ["due_date_lt", String(toTs + 1)],
      ["subtasks", "true"],
      ["include_closed", "true"],
      ["page", String(page)],
    ];
    const j = await cuFetch(token, "/team/" + teamId + "/task", params);
    const tasks = Array.isArray(j && j.tasks) ? j.tasks : [];
    for (const t of tasks) out.push(t);
    if (tasks.length < 100) break;
  }
  return out;
}
// How a multi-day task (start -> due) counts - ONE setting for every card and
// filter (Due today, This week, Due this week / next week / tomorrow / custom):
//   spread = false ("By due date", the default): its whole estimate on its due date.
//   spread = true  ("Spread across working days"): its estimate divided over the
//     working days it covers - also days before its due date - so a started task
//     due later counts its share today. Spread mode looks this far ahead for them.
// Recurring tasks configured by link (the Extra Task) keep their daily share in both.
export const SPAN_HORIZON_DAYS = 14;
function isSpread(t) {
  const st = Number(t && t.start_date) || 0, d = Number(t && t.due_date) || 0;
  return !!(st && d && d > st);
}

// All subtasks of a given parent task, across statuses. Subtasks frequently
// carry NO due date of their own (only the parent does), so the due-today filter
// in getTasksDueToday never surfaces them - this pulls a parent's breakdown work
// explicitly. `userId`, when given, drops subtasks assigned SOLELY to other
// people (unassigned subtasks are kept) so someone else's work can't inflate the
// viewer's day. Returns the raw task objects (time_estimate/time_spent/dates).
// A single task's export fields (ClickUp's subtask lists carry no description,
// so each subtask has to be asked for separately).
// Proof links (screenshots, files, pages) written in a task's description, in
// order, without duplicates. Reads ClickUp's MARKDOWN description where there is
// one: the plain-text version drops the address behind a linked word. Anything
// that isn't a real web address ("https:///locations/", half a sentence glued to
// "https://") is skipped, and trailing punctuation / markdown is trimmed off.
// The links in a description's File: field (daily update); [] when there's none.
export function fileFieldLinks(text) {
  const F = globalThis.PcmDescFmt;
  try { return F ? F.linksIn(F.check(text).values.file || "") : []; } catch (e) { return []; }
}
export function extractTaskLinks(text) {
  const out = [];
  const seen = new Set();
  for (const m of String(text || "").matchAll(/https?:\/\/[^\s<>()\[\]"'`|]+/gi)) {
    // ClickUp's markdown escapes characters inside plain links (my\_sheet for
    // my_sheet) - undo that, or the link is broken AND looks different from the
    // same link written normally, so it gets listed twice.
    const u = m[0].replace(/\\([\\`*_{}\[\]()#+\-.!~|>])/g, "$1").replace(/[.,;:!?*_~\\]+$/, "");
    let ok = false;
    try { const p = new URL(u); ok = /^https?:$/.test(p.protocol) && /^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/i.test(p.hostname); } catch (e) {}
    if (ok && !seen.has(u)) { seen.add(u); out.push(u); }
  }
  return out;
}

// Every task assigned to `userId` that was marked done/closed between fromTs and
// toTs (ClickUp's own date_done), in every project, subtasks included - for the
// wrap-up page's Daily Tasks Update. Rows that come back without a description
// (ClickUp leaves it off some subtasks) are flagged so the caller can fetch it.
export async function fetchDoneBetween(token, teamId, userId, fromTs, toTs) {
  const out = [];
  const seen = new Set();
  for (let page = 0; page < MAX_PAGES; page++) {
    const j = await cuFetch(token, "/team/" + teamId + "/task", [
      ["assignees[]", String(userId)], ["include_closed", "true"], ["subtasks", "true"],
      ["include_markdown_description", "true"],
      ["date_done_gt", String(fromTs - 1)], ["date_done_lt", String(toTs + 1)], ["page", String(page)],
    ]);
    const tasks = Array.isArray(j && j.tasks) ? j.tasks : [];
    for (const t of tasks) {
      if (!t || t.id == null || seen.has(String(t.id)) || !isTaskDone(t)) continue;
      seen.add(String(t.id));
      const text = t.markdown_description || t.description || t.text_content || "";
      out.push({
        id: String(t.id), name: t.name || "(untitled task)", url: taskUrlFor(t.id),
        parentId: t.parent != null ? String(t.parent) : null, container: taskContainer(t),
        doneAt: Number(t.date_done || t.date_closed) || 0, links: extractTaskLinks(text), fileLinks: fileFieldLinks(text),
        // A description but no formatted (markdown) copy: read the task itself, or
        // links behind linked words would be lost. No description = nothing to read.
        needDetail: !t.markdown_description && !!String(t.description || t.text_content || "").trim() || (!t.markdown_description && !t.description && !t.text_content && t.parent != null),
      });
    }
    if (tasks.length < 100) break;
  }
  return out;
}

// Finished tasks for Insights > Performance / Plan: the light version of
// fetchDoneBetween (no descriptions), at most 5 pages (500 tasks).
export async function fetchDoneLite(token, teamId, userId, fromTs, toTs) {
  const out = [];
  const seen = new Set();
  for (let page = 0; page < 5; page++) {
    const j = await cuFetch(token, "/team/" + teamId + "/task", [
      ["assignees[]", String(userId)], ["include_closed", "true"], ["subtasks", "true"],
      ["date_done_gt", String(fromTs - 1)], ["date_done_lt", String(toTs + 1)], ["page", String(page)],
    ]);
    const tasks = Array.isArray(j && j.tasks) ? j.tasks : [];
    for (const t of tasks) {
      if (!t || t.id == null || seen.has(String(t.id)) || !isTaskDone(t)) continue;
      seen.add(String(t.id));
      out.push({
        id: String(t.id), name: t.name || "(untitled task)", url: taskUrlFor(t.id),
        parentId: t.parent != null ? String(t.parent) : null, container: taskContainer(t),
        dueDateMs: Number(t.due_date) || 0, doneAt: Number(t.date_done || t.date_closed) || 0,
        estimateMs: Number(t.time_estimate) || 0, spentMs: Number(t.time_spent) || 0,
        na: Array.isArray(t.assignees) ? t.assignees.length : 0, // how many people share it (the rating judges your part)
      });
    }
    if (tasks.length < 100) break;
  }
  return out;
}

// Extra facts the export reads (tags, people, filled-in custom fields, files,
// where the task lives) - from the same task answer, no extra request.
function exportExtras(t) {
  const fields = [];
  for (const cf of Array.isArray(t && t.custom_fields) ? t.custom_fields : []) {
    const v = resolveCustomFieldValue(cf);
    if (v && cf && cf.name) fields.push({ name: String(cf.name), value: v });
  }
  return {
    tags: (Array.isArray(t && t.tags) ? t.tags : []).map((g) => g && g.name).filter(Boolean),
    assignees: (Array.isArray(t && t.assignees) ? t.assignees : []).filter((a) => a && a.id != null).map((a) => ({ id: String(a.id), name: a.username || a.email || "" })),
    fields,
    attachments: (Array.isArray(t && t.attachments) ? t.attachments : []).filter((a) => a && a.url).map((a) => ({ title: a.title || a.url, url: a.url })),
    listName: (t && t.list && t.list.name) || "",
    folderName: (t && t.folder && t.folder.hidden !== true && t.folder.name) || "",
  };
}
export async function getTaskDetail(token, taskId) {
  const t = await cuFetch(token, "/task/" + encodeURIComponent(String(taskId)), [["include_markdown_description", "true"]]);
  const rows = Array.isArray(t && t.dependencies) ? t.dependencies : [];
  const id = String((t && t.id) || "");
  return {
    dependsOn: rows.filter((d) => String(d.task_id) === id && d.depends_on).map((d) => String(d.depends_on)),
    blocks: rows.filter((d) => String(d.depends_on) === id && d.task_id).map((d) => String(d.task_id)),
    priority: cuPriorityName(t),
    id: t && t.id,
    name: (t && t.name) || "",
    description: String((t && (t.description || t.text_content)) || "").trim(),
    links: extractTaskLinks((t && (t.markdown_description || t.description || t.text_content)) || ""),
    fileLinks: fileFieldLinks((t && (t.markdown_description || t.description || t.text_content)) || ""),
    status: (t && t.status && t.status.status) || "",
    done: isTaskDone(t),
    dueDateMs: t && t.due_date ? Number(t.due_date) : null,
    estimateMs: Number(t && t.time_estimate) || 0,
    spentMs: Number(t && t.time_spent) || 0,
    url: taskUrlFor(t && t.id),
    xp: exportExtras(t),
  };
}

// ---------- Task details dropdown ----------
// Everything the per-task dropdown shows, in 2 requests: the task (with its
// markdown description and attachments) and its comments. Cached briefly so
// opening / closing the same task doesn't re-pay; a new comment clears it.
const PANEL_TTL_MS = 60000;
const panelCache = new Map(); // task id -> { at, data }
// An @mention piece of a comment. ClickUp leaves the mention OUT of the plain
// comment_text, so a comment that mentions someone is always read from its
// pieces, and the name falls back through everything ClickUp may send.
const isMention = (p) => !!(p && (p.type === "tag" || p.type === "mention") && (p.user || p.text));
function mentionText(p) {
  const t = String((p && p.text) || "").trim();
  if (t && t !== "@") return t.startsWith("@") ? t : "@" + t;
  const u = (p && p.user) || {};
  const nm = u.username || u.name || (u.email ? String(u.email).split("@")[0] : "") || (u.id != null ? "user " + u.id : "someone");
  return "@" + nm;
}
function commentText(c) {
  // Formatted comments (lists, bold, links…) come as pieces: keep the formatting as Markdown.
  const parts = Array.isArray(c && c.comment) ? c.comment : [];
  if (parts.some((p) => isMention(p) || (p && p.attributes && Object.keys(p.attributes).length))) {
    const md = commentOpsToMd(parts);
    if (md) return md;
  }
  if (c && typeof c.comment_text === "string" && c.comment_text.trim()) return c.comment_text.trim();
  return parts.map((p) => (isMention(p) ? mentionText(p) : (p && p.text) || "")).join("").trim();
}

// ---------- formatted comments: Markdown <-> ClickUp's comment pieces ----------
// ClickUp comments are a list of pieces { text, attributes } (Quill style):
// bold / italic / strike / code / link on a run of text, and list / header /
// blockquote / code-block on the "\n" that ends a line. Notes and pasted AI
// answers are Markdown, so a comment written in the extension is turned into
// pieces (ClickUp then shows it formatted) and read back the same way.
const MD_INLINE = /`([^`\n]+)`|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|\*\*([^*\n]+?)\*\*|__([^_\n]+?)__|~~([^~\n]+?)~~|(^|[^*\w])\*([^*\s][^*\n]*?)\*(?!\w)|(https?:\/\/[^\s<>"')]+[^\s<>"').,;:!?])/g;
function mdInlineOps(s) {
  const out = [];
  let at = 0, m;
  const push = (text, attributes) => { if (text) out.push(attributes ? { text, attributes } : { text }); };
  MD_INLINE.lastIndex = 0;
  while ((m = MD_INLINE.exec(s)) !== null) {
    let start = m.index;
    if (m[8] != null) start += m[7].length; // *em*: keep the character before it
    push(s.slice(at, start).replace(/\\([\\`*_~[\]()#>|-])/g, "$1"));
    if (m[1] != null) push(m[1], { code: true });
    else if (m[2] != null) push(m[2], { link: m[3] });
    else if (m[4] != null || m[5] != null) push(m[4] != null ? m[4] : m[5], { bold: true });
    else if (m[6] != null) push(m[6], { strike: true });
    else if (m[8] != null) push(m[8], { italic: true });
    else if (m[9] != null) push(m[9], { link: m[9] });
    at = MD_INLINE.lastIndex;
  }
  push(s.slice(at).replace(/\\([\\`*_~[\]()#>|-])/g, "$1"));
  return out;
}
export function mdToCommentOps(md) {
  const lines = String(md || "").replace(/\r\n?/g, "\n").split("\n");
  const ops = [];
  const line = (text, attrs) => { ops.push(...mdInlineOps(text)); ops.push(attrs ? { text: "\n", attributes: attrs } : { text: "\n" }); };
  let fence = false;
  for (const L of lines) {
    if (/^\s*```/.test(L)) { fence = !fence; continue; }
    if (fence) { if (L) ops.push({ text: L }); ops.push({ text: "\n", attributes: { "code-block": { "code-block": "plain" } } }); continue; }
    let m;
    if ((m = /^(#{1,6})\s+(.*)$/.exec(L))) { const n = m[1].length; if (n <= 3) line(m[2], { header: n }); else { ops.push({ text: m[2].replace(/\*\*/g, ""), attributes: { bold: true } }); ops.push({ text: "\n" }); } continue; }
    if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(L)) { ops.push({ text: "———" }, { text: "\n" }); continue; }
    if (/^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(L) && L.includes("-") && L.includes("|")) continue; // table divider
    if (/^\s*\|.*\|\s*$/.test(L)) { line(L.trim().replace(/^\||\|$/g, "").split(/(?<!\\)\|/).map((c) => c.trim()).join("  |  ")); continue; }
    if ((m = /^(\s*)(?:[-*+]|(\d+)[.)])\s+(?:\[( |x|X)\]\s+)?(.*)$/.exec(L))) {
      const ind = Math.min(4, Math.floor(m[1].replace(/\t/g, "  ").length / 2));
      const box = /^(\s*)(?:[-*+]|\d+[.)])\s+\[( |x|X)\]\s+/.exec(L);
      const kind = box ? (box[2] === " " ? "unchecked" : "checked") : m[2] != null ? "ordered" : "bullet";
      const a = { list: { list: kind } };
      if (ind) a.indent = ind;
      line(m[4], a);
      continue;
    }
    if ((m = /^\s*>\s?(.*)$/.exec(L))) { line(m[1], { blockquote: {} }); continue; }
    line(L);
  }
  while (ops.length && ops[ops.length - 1].text === "\n" && !ops[ops.length - 1].attributes) ops.pop();
  return ops;
}
export function commentOpsToMd(parts) {
  let out = "", cur = "", n = 0, inCode = false;
  const flush = (a) => {
    const at = a || {};
    const list = at.list && (at.list.list || at.list);
    const pad = "  ".repeat(Number(at.indent) || 0);
    if (at["code-block"]) { if (!inCode) { out += "```\n"; inCode = true; } out += cur + "\n"; cur = ""; return; }
    if (inCode) { out += "```\n"; inCode = false; }
    if (list === "bullet") out += pad + "- " + cur;
    else if (list === "ordered") out += pad + (++n) + ". " + cur;
    else if (list === "checked") out += pad + "- [x] " + cur;
    else if (list === "unchecked") out += pad + "- [ ] " + cur;
    else if (at.header) out += "#".repeat(Math.min(6, Number(at.header) || 1)) + " " + cur;
    else if (at.blockquote) out += "> " + cur;
    else out += cur;
    if (list !== "ordered") n = 0;
    out += "\n";
    cur = "";
  };
  for (const p of parts || []) {
    if (!p) continue;
    if (isMention(p)) { cur += mentionText(p); continue; }
    const text = String(p.text == null ? "" : p.text), a = p.attributes || {};
    const segs = text.split("\n");
    segs.forEach((seg, i) => {
      if (seg) {
        let s = seg;
        if (a.code) s = "`" + s + "`";
        if (a.bold) s = "**" + s + "**";
        if (a.italic) s = "*" + s + "*";
        if (a.strike) s = "~~" + s + "~~";
        if (a.link && typeof a.link === "string" && /^https?:\/\//.test(a.link)) s = s === a.link ? s : "[" + s + "](" + a.link + ")";
        cur += s;
      }
      if (i < segs.length - 1) flush(a);
    });
  }
  if (cur) flush({});
  if (inCode) out += "```\n";
  return out.replace(/\n{3,}/g, "\n\n").trim();
}
// Every link in a task's comments (typed addresses and linked text), for the
// client report's Reference column.
// A task's comments, light: who, when, a short plain text, and the people
// @mentioned in each - for "Unread comments" (background scanComments).
export async function getTaskCommentsLite(token, taskId) {
  const cj = await cuFetch(token, "/task/" + encodeURIComponent(String(taskId)) + "/comment");
  return (Array.isArray(cj && cj.comments) ? cj.comments : []).map((c) => {
    const parts = Array.isArray(c && c.comment) ? c.comment : [];
    const mentions = parts.filter((p) => isMention(p) && p.user && p.user.id != null).map((p) => String(p.user.id));
    const text = String(commentText(c) || "").replace(/\s+/g, " ").trim();
    return {
      id: String((c && c.id) || ""), at: Number(c && c.date) || 0,
      userId: c && c.user && c.user.id != null ? String(c.user.id) : "",
      who: String((c && c.user && (c.user.username || c.user.email)) || "Someone"),
      text: text.length > 220 ? text.slice(0, 218) + "…" : text, mentions,
      replies: Number(c && c.reply_count) || 0,
    };
  }).filter((c) => c.at > 0);
}
// Who answered in one comment's thread (ClickUp keeps thread replies apart from
// the task's comments): [{ userId, at }].
export async function getCommentRepliesLite(token, commentId) {
  const j = await cuFetch(token, "/comment/" + encodeURIComponent(String(commentId)) + "/reply");
  return (Array.isArray(j && j.comments) ? j.comments : []).map((c) => ({
    userId: c && c.user && c.user.id != null ? String(c.user.id) : "", at: Number(c && c.date) || 0,
  })).filter((c) => c.at > 0);
}
// Your own latest comment on a task, as text with its links written out - the
// export's Work File "File:" when the task's File: "..." field is empty (that
// is where the closing comment with the proof screenshots goes).
export async function getLatestCommentBy(token, taskId, userId) {
  const cj = await cuFetch(token, "/task/" + encodeURIComponent(String(taskId)) + "/comment");
  const mine = (Array.isArray(cj && cj.comments) ? cj.comments : [])
    .filter((c) => c && (!userId || String(c.user && c.user.id) === String(userId)))
    .sort((a, b) => (Number(b.date) || 0) - (Number(a.date) || 0));
  const c = mine[0];
  if (!c) return "";
  let text = String(c.comment_text || commentText(c) || "").replace(/\r/g, "").trim();
  const links = (Array.isArray(c.comment) ? c.comment : []).map((p) => p && p.attributes && p.attributes.link).filter((u) => u && text.indexOf(u) < 0);
  if (links.length) text += (text ? "\n" : "") + [...new Set(links)].join("\n");
  return text.slice(0, 4000);
}
export async function getTaskCommentLinks(token, taskId) {
  const cj = await cuFetch(token, "/task/" + encodeURIComponent(String(taskId)) + "/comment");
  const parts = [];
  for (const c of Array.isArray(cj && cj.comments) ? cj.comments : []) {
    parts.push(String((c && c.comment_text) || ""), commentText(c));
    for (const p of Array.isArray(c && c.comment) ? c.comment : []) if (p && p.attributes && p.attributes.link) parts.push(" " + p.attributes.link + " ");
  }
  return extractTaskLinks(parts.join("\n"));
}
// One task's own comments, in full (newest first, at most 20), each with the
// links it holds (typed, behind words, or attached files) - Insights >
// Descriptions reads them for the File links and the closing wording. Only this
// task's comments: ClickUp's /task/{id}/comment never includes the parent's or
// the subtasks'.
export async function getTaskCommentsFull(token, taskId) {
  const cj = await cuFetch(token, "/task/" + encodeURIComponent(String(taskId)) + "/comment");
  return (Array.isArray(cj && cj.comments) ? cj.comments : [])
    .filter((c) => c && Number(c.date) > 0)
    .sort((a, b) => (Number(b.date) || 0) - (Number(a.date) || 0))
    .slice(0, 20)
    .map((c) => {
      const text = String(c.comment_text || commentText(c) || "").replace(/\r/g, "").trim();
      const extra = [];
      for (const p of Array.isArray(c.comment) ? c.comment : []) {
        const u = p && ((p.attributes && p.attributes.link) || (p.type === "attachment" && p.attachment && p.attachment.url));
        if (u && !extra.includes(u)) extra.push(u);
      }
      return {
        at: Number(c.date) || 0,
        who: String((c.user && (c.user.username || c.user.email)) || "Someone"),
        text: text.slice(0, 3000),
        links: [...new Set(extractTaskLinks(text + "\n" + extra.join("\n")))],
      };
    });
}
// ---------- related tasks for an AI brief (open AND closed, read-only) ----------
// A brief about open tasks also needs the tasks they hang on - including ones
// already finished, where the answer to a question or an approval may sit in a
// comment ("approved - go with option B"). For one task: its dependencies and task
// links, its parent and siblings, tasks its description or comments mention (a
// ClickUp link or a reference ID such as Q-8 / AP-20 / ACT-070.S2 / BLOG 4), and
// tasks in the same List whose NAME carries the same reference ID. Only GETs;
// cached 10 minutes; capped per task.
const REL_TTL = 10 * 60000;
const relTaskCache = new Map(); // id -> { at, data }
const relListCache = new Map(); // listId -> { at, tasks: [{ id, name }] }
export const REF_ID_DEFAULT = "\\b[A-Z]{1,8}-\\d{1,4}(?:\\.[A-Z]{0,2}\\d{1,3})?(?![0-9])|\\bBLOG \\d{1,4}\\b";
// Reference IDs in a text, by the default pattern plus any the user added (one
// regular expression per line, or comma-separated).
export function refIds(text, extra) {
  const pats = [REF_ID_DEFAULT].concat(String(extra || "").split(/[\n,]+/).map((x) => x.trim()).filter(Boolean));
  const out = new Set();
  for (const p of pats) {
    let re; try { re = new RegExp(p, "g"); } catch (e) { continue; }
    for (const m of String(text || "").matchAll(re)) if (m[0]) out.add(m[0].toUpperCase());
  }
  return [...out];
}
// One spelling per ID: case, a "-" / "_" / space or nothing between letters and
// number, and leading zeros don't matter (tec06 = TEC_6 = TEC-06 -> TEC-6).
export function normId(id) {
  const m = /^([A-Za-z]{1,8})[-_ ]?0*(\d{1,4})((?:\.[A-Za-z]{0,2}\d{1,3})?)$/.exec(String(id || "").trim());
  return m ? m[1].toUpperCase() + "-" + m[2] + m[3].toUpperCase() : String(id || "").trim().toUpperCase();
}
const idBase = (n) => n.replace(/\.[A-Z]{0,2}\d{1,3}$/, ""); // ACT-70.S2 -> ACT-70
// The IDs a text mentions, normalised: the strict forms (and the user's own
// patterns), plus loose spellings (cro02, onp_2, Tec 06…) of the PREFIXES the
// client's own tasks use - learned from their names, so a random word with a
// number in it (mp3, h1, utf8) never counts.
export function idsIn(text, prefixes, extra) {
  const out = new Set(refIds(text, extra).map(normId));
  const pre = [...(prefixes || [])].filter((p) => /^[A-Z]{1,8}$/.test(p) && p !== "BLOG");
  if (pre.length) {
    const re = new RegExp("(^|[^A-Za-z0-9])(" + pre.join("|") + ")[-_ ]?(\\d{1,4})((?:\\.[A-Za-z]{0,2}\\d{1,3})?)(?![0-9])", "gi");
    for (const m of String(text || "").matchAll(re)) out.add(normId(m[2] + "-" + m[3] + (m[4] || "")));
  }
  return [...out];
}
const QUESTION_RE = /\bQ-\d|\?|\bquestion|\bconfirm|\bdecid|\bdecision|\bapprov|\bwhich\b|\bchoose|\bclarif|\bsign[- ]?off/i;
const DECISION_RE = /\b(approved?|go ahead|go with|confirmed?|decided|decision|publish|use the|yes[,.!]|no[,.!]|agreed|signed off|please (?:use|keep|remove|add))\b/i;
async function relTask(token, id) {
  const hit = relTaskCache.get(id);
  if (hit && Date.now() - hit.at < REL_TTL) return hit.data;
  const [t, cj] = await Promise.all([
    // Its description too: a review task's real instructions often live in the
    // task it is linked to (Copy for AI / Plan with AI read them from here).
    cuFetch(token, "/task/" + encodeURIComponent(id), [["include_markdown_description", "true"]]),
    cuFetch(token, "/task/" + encodeURIComponent(id) + "/comment").catch(() => ({ comments: [] })),
  ]);
  const comments = (Array.isArray(cj && cj.comments) ? cj.comments : []).map((c) => ({
    who: (c.user && (c.user.username || c.user.email)) || "Someone", at: Number(c.date) || 0, text: commentText(c),
  })).filter((c) => c.text).sort((a, b) => b.at - a.at);
  const data = {
    id: String((t && t.id) || id), name: (t && t.name) || "", url: (t && t.url) || taskUrlFor(id),
    status: (t && t.status && t.status.status) || "", closed: isTaskDone(t),
    closedAt: Number(t && (t.date_done || t.date_closed)) || 0,
    dueDateMs: t && t.due_date ? Number(t.due_date) : 0,
    assignees: (Array.isArray(t && t.assignees) ? t.assignees : []).map((a) => a && (a.username || a.email)).filter(Boolean),
    parentId: t && t.parent != null ? String(t.parent) : "",
    subtaskIds: (Array.isArray(t && t.subtasks) ? t.subtasks : []).map((s) => String(s.id)),
    description: String((t && (t.markdown_description || t.description || t.text_content)) || "").trim().slice(0, 8000),
    comments,
  };
  relTaskCache.set(id, { at: Date.now(), data });
  return data;
}
// Task names in a List, open and closed (a few pages), for "same reference ID".
async function relListTasks(token, listId) {
  const hit = relListCache.get(listId);
  if (hit && Date.now() - hit.at < REL_TTL) return hit.tasks;
  const tasks = [];
  for (let page = 0; page < 3; page++) {
    const j = await cuFetch(token, "/list/" + encodeURIComponent(listId) + "/task", [["page", String(page)], ["include_closed", "true"], ["subtasks", "true"], ["archived", "false"]]).catch(() => null);
    const batch = j && Array.isArray(j.tasks) ? j.tasks : [];
    for (const x of batch) tasks.push({ id: String(x.id), name: x.name || "" });
    if (batch.length < 100) break;
  }
  relListCache.set(listId, { at: Date.now(), tasks });
  return tasks;
}
// Task names across every List of a Folder (open and closed) - audit questions
// often live in another List of the same client. One paged search, cached.
const relFolderCache = new Map(); // folderId -> { at, tasks }
async function relFolderTasks(token, teamId, folderId) {
  const hit = relFolderCache.get(folderId);
  if (hit && Date.now() - hit.at < REL_TTL) return hit.tasks;
  const lj = await cuFetch(token, "/folder/" + encodeURIComponent(folderId) + "/list", [["archived", "false"]]);
  const listIds = (Array.isArray(lj && lj.lists) ? lj.lists : []).map((l) => String(l.id)).filter(Boolean).slice(0, 40);
  const tasks = [];
  if (listIds.length) {
    for (let page = 0; page < 5; page++) {
      const params = [["page", String(page)], ["include_closed", "true"], ["subtasks", "true"]].concat(listIds.map((id) => ["list_ids[]", id]));
      const j = await cuFetch(token, "/team/" + encodeURIComponent(teamId) + "/task", params).catch(() => null);
      const batch = j && Array.isArray(j.tasks) ? j.tasks : [];
      for (const x of batch) tasks.push({ id: String(x.id), name: x.name || "" });
      if (batch.length < 100) break;
    }
  }
  relFolderCache.set(folderId, { at: Date.now(), tasks });
  return tasks;
}
// New task › Client: every List the user can reach - their Spaces' Folders and
// folderless Lists, everything shared with them (a shared client Folder isn't in
// any Space they belong to) and the Folders their own tasks are in. A client is a
// List, so this is every client a task can be created for. [{ id, name, folder }]
export async function listAllLists(token, teamId, folderIds) {
  const out = new Map();
  const add = (l, folder) => { if (l && l.id != null && !out.has(String(l.id))) out.set(String(l.id), { id: String(l.id), name: String(l.name || ""), folder: String(folder || "") }); };
  const seenF = new Set();
  const soft = (e) => { if (e && e.status === 429) throw e; };
  const doFolder = async (id, name) => {
    id = String(id); if (seenF.has(id)) return; seenF.add(id);
    try { const lj = await cuFetch(token, "/folder/" + encodeURIComponent(id) + "/list", [["archived", "false"]]); for (const l of Array.isArray(lj && lj.lists) ? lj.lists : []) add(l, name); } catch (e) { soft(e); }
  };
  try {
    const sj = await cuFetch(token, "/team/" + encodeURIComponent(teamId) + "/shared");
    const sh = (sj && sj.shared) || {};
    for (const l of Array.isArray(sh.lists) ? sh.lists : []) add(l, "");
    for (const f of Array.isArray(sh.folders) ? sh.folders : []) if (f && f.id != null) await doFolder(f.id, f.name);
  } catch (e) { soft(e); }
  try {
    const spj = await cuFetch(token, "/team/" + encodeURIComponent(teamId) + "/space", [["archived", "false"]]);
    for (const s of Array.isArray(spj && spj.spaces) ? spj.spaces : []) {
      try {
        const fj = await cuFetch(token, "/space/" + encodeURIComponent(s.id) + "/folder", [["archived", "false"]]);
        for (const fo of Array.isArray(fj && fj.folders) ? fj.folders : []) {
          seenF.add(String(fo.id));
          for (const l of Array.isArray(fo.lists) ? fo.lists : []) add(l, fo.name);
        }
        const lj = await cuFetch(token, "/space/" + encodeURIComponent(s.id) + "/list", [["archived", "false"]]);
        for (const l of Array.isArray(lj && lj.lists) ? lj.lists : []) add(l, "");
      } catch (e) { soft(e); }
    }
  } catch (e) { soft(e); }
  for (const id of folderIds || []) if (id) await doFolder(id, "");
  return [...out.values()];
}
// Explore › Find these tasks: ClickUp's API has no text search, so the
// background keeps an index of every task the user can see (IndexedDB
// "pcm-taskindex") and pasted names are matched against it on this computer.
// One slim row per task - the fields Explore's rows and the export read.
export function slimIndexTask(x, level) {
  const id = String(x.id);
  const ctr = taskContainer(x);
  return {
    id, name: x.name || "", url: x.url || taskUrlFor(id),
    status: (x.status && x.status.status) || "", done: isTaskDone(x),
    doneAt: Number(x.date_done || x.date_closed) || 0,
    dueDateMs: x.due_date ? Number(x.due_date) : 0,
    startDateMs: x.start_date ? Number(x.start_date) : 0,
    createdAt: Number(x.date_created) || 0, updatedAt: Number(x.date_updated) || 0,
    assignees: cuRowAssignees(x),
    list: ctr.listName, listId: ctr.listId, folder: ctr.folderName,
    client: clientLabelFromContainer(ctr, level || "auto", null) || "",
    parentId: x.parent != null ? String(x.parent) : "", isSubtask: x.parent != null,
    priority: cuPriorityName(x),
    estimateMs: Number(x.time_estimate) || 0, spentMs: Number(x.time_spent) || 0,
  };
}
// One page (100) of every task the user can see - open and closed, subtasks too,
// anyone's. sinceMs: only the tasks changed after it (keeping the index fresh
// costs one request when little changed).
export async function fetchTeamTasksPage(token, teamId, page, sinceMs) {
  const params = [["page", String(page)], ["include_closed", "true"], ["subtasks", "true"], ["archived", "false"], ["order_by", sinceMs ? "updated" : "created"], ["reverse", "true"]];
  if (sinceMs) params.push(["date_updated_gt", String(Math.floor(sinceMs))]);
  const j = await cuFetch(token, "/team/" + encodeURIComponent(teamId) + "/task", params);
  const tasks = j && Array.isArray(j.tasks) ? j.tasks : [];
  return { tasks, last: tasks.length < 100 };
}
// The related tasks of one loaded task (getTaskPanel's data). opts: { cap, ids, teamId }.
export async function getRelatedTasks(token, d, opts = {}) {
  const cap = Math.max(1, Math.min(60, Number(opts.cap) || 25));
  const self = String(d.id);
  const want = new Map(); // id -> relation (first one wins: the strongest)
  const add = (id, rel) => { id = String(id || ""); if (id && id !== self && !want.has(id)) want.set(id, rel); };
  for (const x of d.waitsOn || []) add(x, "it waits on this (dependency)");
  for (const x of d.blocks || []) add(x, "this waits on it (dependency)");
  for (const x of d.linked || []) add(x, "linked task");
  if (d.parentId) add(d.parentId, "parent");
  // Its own subtasks: their comments ("done, see screenshot", "blocked by…") are
  // often what closes the task (their descriptions are in the brief already).
  for (const s of (Array.isArray(d.subtasks) ? d.subtasks : []).slice(0, 15)) add(s.id, "subtask");
  // ClickUp links in the description and comments.
  const text = [d.name, d.description].concat((d.comments || []).map((c) => c.text)).join("\n");
  for (const u of extractTaskLinks(text)) { const m = /app\.clickup\.com\/t\/(?:\d+\/)?([a-z0-9]+)/i.exec(u); if (m) add(m[1], "mentioned"); }
  // Reference IDs (Q-8, AP-20, cro02, TEC-06 …) -> tasks in the same List whose
  // name has the same ID (exact), or the same ID family (ACT-070 <-> ACT-070.S2).
  // Same ID: across the task's whole Folder when it has one, else its own List.
  let list = [];
  if (d.folderId && opts.teamId) list = await relFolderTasks(token, opts.teamId, d.folderId).catch(() => []);
  if (!list.length && d.listId) list = await relListTasks(token, d.listId).catch(() => []);
  const prefixes = new Set();
  for (const x of list) for (const id of refIds(x.name, opts.ids)) { const m = /^([A-Z]{1,8})-/.exec(normId(id)); if (m) prefixes.add(m[1]); }
  for (const id of refIds(text, opts.ids)) { const m = /^([A-Z]{1,8})-/.exec(normId(id)); if (m) prefixes.add(m[1]); }
  const ids = idsIn(text, prefixes, opts.ids);
  const own = new Set(idsIn(d.name, prefixes, opts.ids));
  if (ids.length && list.length) {
    const fam = [];
    for (const x of list) {
      if (x.id === self) continue;
      const xIds = idsIn(x.name, prefixes, opts.ids);
      const exact = ids.find((id) => xIds.includes(id));
      if (exact) { add(x.id, own.has(exact) ? "same ID " + exact : "mentioned by ID " + exact); continue; }
      const base = ids.find((id) => xIds.some((y) => idBase(y) === idBase(id)));
      if (base) fam.push([x.id, "same ID family " + idBase(base)]);
    }
    for (const [id, rel] of fam) add(id, rel); // after the exact matches
  }
  const missing = ids.filter((id) => !own.has(id)); // IDs it mentions that aren't its own
  // Siblings come last (several, no comments needed beyond their state).
  let parent = null;
  if (d.parentId) { try { parent = await relTask(token, d.parentId); } catch (e) {} }
  if (parent) for (const sid of parent.subtaskIds) add(sid, "sibling (same parent)");
  const out = [];
  const queue = [...want].slice(0, cap);
  let next = 0;
  const worker = async () => {
    while (next < queue.length) {
      const [id, rel] = queue[next++];
      try {
        const r = id === d.parentId && parent ? parent : await relTask(token, id);
        const lastC = r.comments.slice(0, 3);
        const decision = r.comments.slice(3).find((c) => DECISION_RE.test(c.text));
        const answer = QUESTION_RE.test(r.name) && r.comments[0] ? r.comments[0] : null;
        out.push({ ...r, rel, comments: lastC.concat(decision ? [{ ...decision, decision: true }] : []), answer, subtaskIds: undefined });
      } catch (e) { out.push({ id, rel, name: "", error: (e && e.status === 404) ? "not found or no access" : "couldn't load" }); }
    }
  };
  await Promise.all([worker(), worker()]); // two at a time (the request guard paces them too)
  const foundIds = new Set(out.flatMap((r) => idsIn(r.name || "", prefixes, opts.ids)));
  const notFound = missing.filter((id) => !foundIds.has(id));
  const order = (r) => (/dependency/.test(r.rel) ? 0 : /linked/.test(r.rel) ? 1 : r.rel === "parent" || r.rel === "subtask" ? 2 : /family/.test(r.rel) ? 4 : /mentioned|same ID/.test(r.rel) ? 3 : 5);
  out.sort((a, b) => order(a) - order(b));
  return { tasks: out, notFound, more: Math.max(0, want.size - cap) };
}
export async function getTaskPanel(token, taskId, force) {
  const key = String(taskId);
  const hit = panelCache.get(key);
  if (!force && hit && Date.now() - hit.at < PANEL_TTL_MS) return hit.data;
  const [t, cj] = await Promise.all([
    // include_subtasks: the same request also brings the subtasks, for the
    // Copy for AI brief (no extra call).
    cuFetch(token, "/task/" + encodeURIComponent(key), [["include_markdown_description", "true"], ["include_subtasks", "true"]]),
    cuFetch(token, "/task/" + encodeURIComponent(key) + "/comment").catch(() => ({ comments: [] })),
  ]);
  const who = (x) => (Array.isArray(x && x.assignees) ? x.assignees : []).map((a) => a && (a.username || a.email)).filter(Boolean);
  const deps = Array.isArray(t && t.dependencies) ? t.dependencies : [];
  const subtasks = (Array.isArray(t && t.subtasks) ? t.subtasks : [])
    .filter((s) => s && String(s.id) !== key && (s.parent == null || String(s.parent) === key))
    .slice(0, 40)
    .map((s) => {
      const sd = String((s.markdown_description || s.description || s.text_content) || "").trim();
      return {
        id: String(s.id), name: s.name || "", status: (s.status && s.status.status) || "", done: isTaskDone(s),
        assignees: who(s), dueDateMs: s.due_date ? Number(s.due_date) : null, url: s.url || taskUrlFor(s.id),
        description: sd, links: extractTaskLinks(sd),
      };
    });
  const text = String((t && (t.markdown_description || t.description || t.text_content)) || "").trim();
  const comments = (Array.isArray(cj && cj.comments) ? cj.comments : []).map((c) => ({
    id: String(c.id || ""),
    who: (c.user && (c.user.username || c.user.email)) || "Someone",
    userId: c.user && c.user.id != null ? String(c.user.id) : "", // tells my comments from others'
    initials: (c.user && c.user.initials) || "",
    color: (c.user && c.user.color) || "",
    at: Number(c.date) || 0,
    text: commentText(c),
  })).filter((c) => c.text).sort((a, b) => b.at - a.at);
  const data = {
    id: String((t && t.id) || key),
    name: (t && t.name) || "",
    url: (t && t.url) || taskUrlFor(key),
    status: (t && t.status && t.status.status) || "",
    startDateMs: t && t.start_date ? Number(t.start_date) : null,
    dueDateMs: t && t.due_date ? Number(t.due_date) : null,
    estimateMs: Number(t && t.time_estimate) || 0,
    spentMs: Number(t && t.time_spent) || 0, // everyone's tracked time (for the AI briefs)
    list: (t && t.list && t.list.name) || "",
    // The Folder too: a saved client can be named after it (task-panel matches both).
    folder: (t && t.folder && t.folder.hidden !== true && t.folder.name) || "",
    description: text,
    links: extractTaskLinks(text),
    attachments: (Array.isArray(t && t.attachments) ? t.attachments : [])
      .filter((a) => a && a.url)
      .map((a) => ({ title: a.title || a.url, url: a.url, ext: a.extension || "" })),
    comments,
    assignees: who(t),
    // The same people with their ClickUp ids, for the things that have to send
    // TO someone (a note sent to a co-assignee) rather than just name them.
    assigneePeople: (Array.isArray(t && t.assignees) ? t.assignees : [])
      .filter((a) => a && a.id != null && (a.username || a.email))
      .map((a) => ({ id: String(a.id), username: a.username || a.email })),
    tags: (Array.isArray(t && t.tags) ? t.tags : []).map((g) => g && g.name).filter(Boolean),
    priority: cuPriorityName(t),
    parentId: t && t.parent != null ? String(t.parent) : "",
    listId: (t && t.list && t.list.id != null) ? String(t.list.id) : "",
    // The Folder (not the hidden one of a folderless List): reference IDs are looked for across all its Lists.
    folderId: (t && t.folder && t.folder.hidden !== true && t.folder.id != null) ? String(t.folder.id) : "",
    // ClickUp "task links" (either direction): the other task's id.
    linked: (Array.isArray(t && t.linked_tasks) ? t.linked_tasks : []).map((l) => String(String(l.task_id) === key ? l.link_id : l.task_id)).filter((x) => x && x !== key),
    waitsOn: deps.filter((x) => String(x.task_id) === key && x.depends_on).map((x) => String(x.depends_on)),
    blocks: deps.filter((x) => String(x.depends_on) === key && x.task_id).map((x) => String(x.task_id)),
    subtasks,
  };
  // The parent, the tasks it waits on, the ones waiting on it and its ClickUp
  // "Related" (linked) tasks, by name with their state - shown in the ▸ panel
  // and used by briefs (a few small calls, only when there are any).
  const seenRel = new Set();
  const rel = [...(data.parentId ? [[data.parentId, "parent"]] : []), ...data.waitsOn.slice(0, 5).map((x) => [x, "waits"]),
    ...data.blocks.slice(0, 5).map((x) => [x, "blocks"]), ...data.linked.slice(0, 5).map((x) => [x, "linked"])]
    .filter(([id]) => (seenRel.has(String(id)) ? false : (seenRel.add(String(id)), true)));
  data.related = rel.length ? (await Promise.all(rel.map(async ([id, kind]) => {
    try {
      const r = await cuFetch(token, "/task/" + encodeURIComponent(id));
      return { id, kind, name: (r && r.name) || "", status: (r && r.status && r.status.status) || "", done: isTaskDone(r), url: (r && r.url) || taskUrlFor(id),
        assignees: (Array.isArray(r && r.assignees) ? r.assignees : []).map((a) => a && (a.username || a.email)).filter(Boolean),
        dueDateMs: r && r.due_date ? Number(r.due_date) : 0 };
    } catch (e) { return { id, kind, name: "", status: "", done: false, url: taskUrlFor(id) }; }
  }))) : [];
  panelCache.set(key, { at: Date.now(), data });
  return data;
}
// The comment itself, no re-read: the Bulk edit tab comments on a whole batch,
// where fetching each task's panel back would be pure rate-limit pressure.
// "@sam" -> the one workspace member it can only mean. Exact names first
// ("@Sam Rivera", any case/spacing), then a unique start of a first name,
// full name or email name (3+ letters). Returns the text with each found mention
// swapped for a marker, the people, and the words that matched no one.
const MENTION_RE = /(^|[\s(\[{,;:])@([\p{L}][\p{L}\p{N}._'-]*(?:[ \t]+[\p{L}][\p{L}\p{N}._'-]*){0,3})/gu;
const normName = (s) => String(s || "").toLowerCase().replace(/\s+/g, " ").trim();
export function matchMentions(text, members) {
  const people = (Array.isArray(members) ? members : []).filter((m) => m && m.id != null).map((m) => {
    const full = normName(m.name || m.username || "");
    return { id: m.id, name: String(m.name || m.username || m.email || "").trim(), full, first: full.split(" ")[0] || "", mail: normName(String(m.email || "").split("@")[0]) };
  }).filter((p) => p.full || p.mail);
  const found = [], unmatched = [];
  const out = String(text || "").replace(MENTION_RE, (all, lead, words) => {
    const parts = words.split(/[ \t]+/);
    // Longest run of words that IS someone's full name.
    for (let n = parts.length; n >= 1; n--) {
      const cand = normName(parts.slice(0, n).join(" "));
      const hit = people.filter((p) => p.full === cand);
      if (hit.length === 1) {
        found.push(hit[0]);
        return lead + "\u0000" + (found.length - 1) + "\u0000" + (n < parts.length ? " " + parts.slice(n).join(" ") : "");
      }
    }
    const w = normName(parts[0]).replace(/[.'-]+$/, "");
    if (w.length >= 3) {
      const hit = people.filter((p) => p.first.startsWith(w) || p.full.startsWith(w) || (p.mail && p.mail.startsWith(w)));
      if (hit.length === 1) {
        found.push(hit[0]);
        return lead + "\u0000" + (found.length - 1) + "\u0000" + (parts.length > 1 ? " " + parts.slice(1).join(" ") : "");
      }
      if (hit.length > 1) { unmatched.push("@" + parts[0] + " (" + hit.length + " people - type more of the name)"); return all; }
    }
    unmatched.push("@" + parts[0] + " (no one)");
    return all;
  });
  return { text: out, people: found, unmatched };
}
export async function postTaskComment(token, taskId, text, members) {
  // notify_all false: ClickUp still notifies assignees / watchers as usual.
  const path = "/task/" + encodeURIComponent(String(taskId)) + "/comment";
  const plain = String(text).slice(0, 5000);
  const mm = matchMentions(plain, members);
  // Formatted (lists, bold, headings, links…) or with a mention: send ClickUp's
  // pieces so it shows the same way there (a mention as a real @tag, which
  // notifies that person). Should ClickUp refuse them, post the text as is.
  let ops = mdToCommentOps(mm.text);
  if (mm.people.length) {
    const split = [];
    for (const op of ops) {
      const t = op && typeof op.text === "string" ? op.text : null;
      if (t == null || t.indexOf("\u0000") < 0) { split.push(op); continue; }
      t.split(/\u0000(\d+)\u0000/).forEach((seg, i) => {
        if (i % 2) { const p = mm.people[Number(seg)]; split.push({ type: "tag", user: { id: Number(p.id) } }); }
        else if (seg) split.push(op.attributes ? { text: seg, attributes: op.attributes } : { text: seg });
      });
    }
    ops = split;
  }
  const res = { mentioned: mm.people.map((p) => p.name), unmatched: mm.unmatched };
  if (mm.people.length || ops.some((p) => p.attributes)) {
    try { await cuPost(token, path, { comment: ops, notify_all: false }); return res; }
    catch (e) { if (!e || e.status === 401 || e.status === 403 || e.status === 429 || e.status === 0) throw e; }
  }
  await cuPost(token, path, { comment_text: plain, notify_all: false });
  return { mentioned: [], unmatched: mm.unmatched.concat(mm.people.map((p) => "@" + p.name)) };
}
// A comment assigned to one person: ClickUp notifies them (the reminder
// fallback for a teammate who doesn't use the extension).
export async function postAssignedComment(token, taskId, text, userId) {
  return cuPost(token, "/task/" + encodeURIComponent(String(taskId)) + "/comment", { comment_text: String(text).slice(0, 5000), assignee: Number(userId), notify_all: false });
}
export async function addTaskComment(token, taskId, text, members) {
  const key = String(taskId);
  const mm = await postTaskComment(token, key, text, members);
  const old = panelCache.get(key);
  panelCache.delete(key);
  // It IS posted: a failed re-read must not look like a failed post (it was posted again, up to 6 times).
  const data = await getTaskPanel(token, key, true).catch(() => ({ ...((old && old.data) || { id: key }) }));
  if (data && typeof data === "object" && mm) { data.mentioned = mm.mentioned; data.unmatched = mm.unmatched; }
  return data;
}
// Save a task's description (floating tracker's bigger view). Written as
// markdown so bold, lists and links keep their formatting. `expected` is the
// text the user started editing from: if someone changed the description in
// ClickUp since then, nothing is written and their version comes back
// (err.code "changed", err.current) instead of being overwritten.
const straightQuotes = (md) => (md && globalThis.PcmDescFmt && globalThis.PcmDescFmt.straight ? globalThis.PcmDescFmt.straight(md) : md); // lib-descfmt.js
export async function setTaskDescription(token, taskId, text, expected) {
  const key = String(taskId);
  const norm = (s) => String(s || "").replace(/\r\n/g, "\n").trim();
  if (expected != null) {
    const t = await cuFetch(token, "/task/" + encodeURIComponent(key), [["include_markdown_description", "true"]]);
    const current = norm(t && (t.markdown_description || t.description || t.text_content));
    if (current !== norm(expected)) {
      const err = new Error("This description was changed in ClickUp while you were editing.");
      err.code = "changed";
      err.current = current;
      throw err;
    }
  }
  const md = straightQuotes(norm(text));
  // ClickUp clears a description only with a single space (an empty value is ignored).
  await cuPut(token, "/task/" + encodeURIComponent(key), md ? { markdown_content: md, description: md } : { description: " " });
  panelCache.delete(key);
  return getTaskPanel(token, key, true);
}

// Create a task in a List (local-tasks.js "Apply to ClickUp"). f = { name, md,
// dueDateMs, estimateMs, priority ("urgent" | "high" | "normal" | "low"),
// assignees: [userId] }. Returns { id, url, name } of the new task.
// Relate two tasks, as ClickUp's "Relate a Task" does - from taskId's side:
// "related" = a task link (Related), "blocks" = taskId blocks otherId (otherId
// waits on it), "waits" = taskId is blocked by / waits on otherId.
export async function relateTasks(token, taskId, otherId, kind) {
  const a = encodeURIComponent(String(taskId)), b = encodeURIComponent(String(otherId));
  if (!a || !b || a === b) throw new Error("Pick another task.");
  if (kind === "related") return cuPost(token, "/task/" + a + "/link/" + b, {});
  if (kind === "blocks") return cuPost(token, "/task/" + b + "/dependency", { depends_on: String(taskId) });
  if (kind === "waits") return cuPost(token, "/task/" + a + "/dependency", { depends_on: String(otherId) });
  throw new Error("Unknown relation.");
}
export async function createTask(token, listId, f) {
  const body = { name: String(f.name || "").trim().slice(0, 1000) };
  const md = straightQuotes(String(f.md || "").replace(/\r\n/g, "\n").trim());
  if (md) { body.markdown_content = md; body.description = md; }
  if (Array.isArray(f.assignees) && f.assignees.length) body.assignees = f.assignees.map(Number).filter((n) => Number.isFinite(n));
  if (Number(f.dueDateMs) > 0) { body.due_date = Number(f.dueDateMs); body.due_date_time = false; }
  if (Number(f.startDateMs) > 0) { body.start_date = Number(f.startDateMs); body.start_date_time = false; }
  if (f.parentId && /^[a-z0-9]+$/i.test(String(f.parentId))) body.parent = String(f.parentId); // a subtask of that task
  if (Number(f.estimateMs) > 0) body.time_estimate = Math.round(Number(f.estimateMs));
  const pr = { urgent: 1, high: 2, normal: 3, low: 4 }[String(f.priority || "").toLowerCase()];
  if (pr) body.priority = pr;
  if (Array.isArray(f.customFields) && f.customFields.length) body.custom_fields = f.customFields; // [{ id, value }]
  const t = await cuPost(token, "/list/" + encodeURIComponent(listId) + "/task", body);
  if (!t || !t.id) throw new Error("ClickUp didn't return the new task.");
  return { id: String(t.id), url: t.url || taskUrlFor(t.id), name: t.name || body.name };
}

// Due today looks up EVERY due-today task's subtasks, one request each, on every
// refresh - 19 requests a time for a normal day, again on every popup open. A
// short cache stops repeated opens and overlapping refreshes from re-paying that.
// Anything changed FROM the extension clears it (background message router), so
// your own edits still show at once; edits made in ClickUp show within 2 minutes.
const TREE_TTL_MS = 2 * 60000;
const treeCache = new Map(); // task id -> { at, j: raw ClickUp task incl. subtasks }
export function clearTaskTreeCache() { treeCache.clear(); }

// One request: the task itself (so we learn ITS parent) plus its subtasks.
export async function getTaskTree(token, parentId, userId) {
  const uid = userId != null ? String(userId) : null;
  const key = String(parentId);
  const hit = treeCache.get(key);
  let j;
  if (hit && Date.now() - hit.at < TREE_TTL_MS) {
    j = hit.j;
  } else {
    try {
      j = await cuFetch(token, "/task/" + encodeURIComponent(key), [["include_subtasks", "true"], ["include_markdown_description", "true"]]);
    } catch (e) {
      if (e && e.status === 429) throw e; // let callers back off
      return { parent: null, subtasks: [] };
    }
    treeCache.set(key, { at: Date.now(), j });
    if (treeCache.size > 400) treeCache.delete(treeCache.keys().next().value); // oldest first
  }
  const subs = Array.isArray(j && j.subtasks) ? j.subtasks : [];
  const out = [];
  for (const t of subs) {
    if (!t || String(t.id) === String(parentId)) continue;
    if (t.parent != null && String(t.parent) !== String(parentId)) continue; // direct children only
    if (uid) {
      const who = Array.isArray(t.assignees) ? t.assignees : [];
      if (who.length && !who.some((a) => String(a && a.id) === uid)) continue;
    }
    out.push(t);
  }
  // ClickUp lists dependencies as { task_id, depends_on }: task_id waits for
  // depends_on. Split them per task so an export can say what blocks what.
  const deps = (t) => {
    const rows = Array.isArray(t && t.dependencies) ? t.dependencies : [];
    const id = String((t && t.id) || "");
    return {
      dependsOn: rows.filter((d) => String(d.task_id) === id && d.depends_on).map((d) => String(d.depends_on)),
      blocks: rows.filter((d) => String(d.depends_on) === id && d.task_id).map((d) => String(d.task_id)),
    };
  };
  const plain = (t) => ({
    ...deps(t),
    priority: cuPriorityName(t),
    id: t && t.id,
    name: (t && t.name) || "",
    description: String((t && (t.description || t.text_content)) || "").trim(),
    links: extractTaskLinks((t && (t.markdown_description || t.description || t.text_content)) || ""),
    fileLinks: fileFieldLinks((t && (t.markdown_description || t.description || t.text_content)) || ""),
    status: (t && t.status && t.status.status) || "",
    done: isTaskDone(t),
    dueDateMs: t && t.due_date ? Number(t.due_date) : null,
    estimateMs: Number(t && t.time_estimate) || 0,
    spentMs: Number(t && t.time_spent) || 0,
    url: taskUrlFor(t && t.id),
    xp: exportExtras(t),
  });
  return {
    parent: j && j.parent != null ? String(j.parent) : null,
    self: plain(j),
    subtasks: out,
    subtaskRows: out.map(plain),
  };
}

export async function getSubtasksOfParent(token, teamId, parentId, userId) {
  // The team /task endpoint ignores a "parent" filter (it returned hundreds of
  // unrelated tasks), so ask for the parent task itself WITH its subtasks - the
  // documented way, one request per parent.
  return (await getTaskTree(token, parentId, userId)).subtasks;
}

// ---------- auto-detected "Extra(s) Task(s)" ----------
// The daily extra is the assigned task whose NAME contains the daily-extra
// pattern (case-insensitive) - e.g. "...Extra(s) Task(s)...". Matching is
// intentionally loose about parens/apostrophes/plural "s". The search FIRST uses
// a due-date window (the same query the "Filter → This Week" card uses, which
// reliably surfaces the task) and only falls back to an unfiltered scan. An
// OPEN match is preferred, but a closed/completed occurrence still wins when
// nothing open matches; cancelled tasks are never picked. If the user's username
// (email/handle) is known, a match that includes it wins.
export const EXTRA_TASK_NAME_RE = /extra\s{0,3}\(?\s{0,3}s?\s{0,3}\)?\s{0,3}-?\s{0,3}tasks?\b(?!\s+(?:for|of|on|in|to|the|a|an|and|section|page|list|feature|button|field|column|code|events?|setup|script|pixel|tags?)\b)|^\W*(?:(?:daily|weekly|recurring|monthly)\s+)?extras?\s+(?:time\s+)?tracking\b(?!\s+(?:for|of|on|in|to|the|a|an|and|section|page|list|feature|button|field|column|code|events?|setup|script|pixel|tags?)\b)/i;

// Pick WHICH occurrence of the recurring Extra Task applies to the day being
// asked about. A recurring task exists as one occurrence at a time and ClickUp
// rolls it forward, so several copies are visible at once - last week's finished
// one and this week's live one. Taking whichever turned up first is how a
// COMPLETED occurrence from the previous week ended up shown against tomorrow.
// Order of preference: the name hint (so a shared list gives you YOUR row), then
// an occurrence whose span actually covers the target range, then one that is not
// finished, then the nearest - counting a past occurrence as twice as far away so
// an upcoming one wins when nothing covers the day (a weekend, or ClickUp has not
// created the next occurrence yet).
// For a range of several days (a week): the occurrence DUE inside it comes
// first, finished or not - by due date that week is its week. (Closing last
// week's task can make ClickUp create the next one starting that same day, so
// it overlaps the old week too; preferring the open one counted next week's task
// in this week, and the two "this week" cards disagreed.) A single day keeps
// preferring the open occurrence ("Start Extra Task" never starts a closed one).
export function chooseExtraOccurrence(found, hint, target) {
  if (!found.length) return null;
  let pool = found;
  if (hint && pool.some((m) => m.hasHint)) pool = pool.filter((m) => m.hasHint);
  if (!target) return pool.find((m) => !m.done) || pool[0];
  const covers = (m) => {
    const s = m.startDateMs || m.dueDateMs;
    const e = m.dueDateMs || m.startDateMs;
    if (!s || !e) return false;
    const sDay = new Date(s).setHours(0, 0, 0, 0);
    const eDay = new Date(e).setHours(23, 59, 59, 999);
    return sDay <= target.to && eDay >= target.from; // the two spans overlap
  };
  const multiDay = target.to - target.from > 36 * 3600000;
  const dueIn = (m) => !!m.dueDateMs && m.dueDateMs >= target.from && m.dueDateMs <= target.to;
  const rank = multiDay
    ? (m) => (dueIn(m) ? 0 : covers(m) ? 2 : 4) + (m.done ? 1 : 0)
    : (m) => (covers(m) ? 0 : 2) + (m.done ? 1 : 0);
  const dist = (m) => {
    const d = m.dueDateMs || m.startDateMs || 0;
    const gap = Math.abs(d - target.from);
    return d >= target.from ? gap : gap * 2 + 1;
  };
  return pool.slice().sort((a, b) => rank(a) - rank(b) || dist(a) - dist(b))[0];
}

// `fromTs`/`toTs` are the range the caller is asking about (today, tomorrow, a
// week). The due-date query is widened around it because the occurrence that
// COVERS that range is usually due at the end of its own week, outside it.
// `fullScan: false` skips the last-resort scan of the person's ENTIRE task list
// (up to MAX_PAGES requests). Used for teammates in a department view: a weekly
// task that is not in a three-week window does not exist for them, and paying
// 20 pages per teammate is what tipped department queries into the rate limit.
export async function findExtraTaskByName({ token, teamId, userId, usernameHint = "", fromTs, toTs, fullScan = true }) {
  const hint = String(usernameHint || "").toLowerCase();
  const from = Number(fromTs) || 0;
  const to = Number(toTs) || 0;
  const target = from && to ? { from, to } : null;
  const MS = 86400000;
  const windows = target
    ? [{ fromTs: from - 10 * MS, toTs: to + 10 * MS }].concat(fullScan ? [null] : [])
    : (fullScan ? [null] : []);
  const found = [];
  const seen = new Set();
  for (const win of windows) {
    for (let page = 0; page < MAX_PAGES; page++) {
      const params = [
        ["assignees[]", String(userId)],
        ["include_closed", "true"],
        ["subtasks", "true"],
        ["page", String(page)],
      ];
      if (win) {
        params.push(["due_date_gt", String(win.fromTs - 1)]);
        params.push(["due_date_lt", String(win.toTs + 1)]);
      }
      const j = await cuFetch(token, "/team/" + teamId + "/task", params);
      const tasks = Array.isArray(j && j.tasks) ? j.tasks : [];
      for (const t of tasks) {
        const name = t.name || "";
        if (!EXTRA_TASK_NAME_RE.test(name)) continue;
        const status = (t.status && t.status.status) || "";
        if (/(cancelled|canceled)/i.test(status)) continue;
        if (t.id == null || seen.has(t.id)) continue;
        seen.add(t.id);
        found.push({
          id: t.id,
          name,
          url: taskUrlFor(t.id),
          status,
          estimateMs: Number(t.time_estimate) || 0,
          startDateMs: Number(t.start_date) || 0,
          dueDateMs: Number(t.due_date) || 0,
          done: isTaskDone(t),
          listId: t.list && t.list.id != null ? String(t.list.id) : "", // where a new week's one is made (Weekly Extra Task rule)
          hasHint: !!(hint && name.toLowerCase().includes(hint)),
        });
      }
      if (tasks.length < 100) break;
    }
    // Every candidate in the window is collected before choosing - breaking out
    // at the first match is exactly what picked the wrong occurrence before.
    if (found.length) break;
  }
  const pick = chooseExtraOccurrence(found, hint, target), nm = (m) => m.name.trim().toLowerCase();
  // twins: other open ones with the same name (two for one week, see extraTwin in background.js)
  return pick ? { ...pick, twins: found.filter((m) => m !== pick && !m.done && nm(m) === nm(pick)) } : null;
}

// ---------- deadline task (weekly task divided across weekdays) ----------
// Parses a ClickUp task URL to extract the task ID.
// Supported formats:
//   https://app.clickup.com/t/36162007/86eyrpk3c  → "86eyrpk3c"
//   https://app.clickup.com/t/86eyrpk3c            → "86eyrpk3c"
export function parseTaskIdFromUrl(url) {
  if (!url || typeof url !== "string") return null;
  const trimmed = url.trim();
  // Match the last segment after /t/ which is the task ID
  const match = trimmed.match(/\/t\/(?:\d+\/)?([a-zA-Z0-9]+)/);
  return match ? match[1] : null;
}

// Build a user-facing ClickUp task URL for a single task id. Used so each task
// name in the UI is clickable and opens the task in ClickUp.
export function taskUrlFor(taskId) {
  if (!taskId) return "";
  return "https://app.clickup.com/t/" + encodeURIComponent(taskId);
}

// ClickUp priority is `{ priority:"urgent"|"high"|"normal"|"low", ... } | null`.
// Normalize to a lower-case name ("" when the task has no priority set) so the
// Status/Priority refine filters can match on it without new API calls.
export function cuPriorityName(t) {
  return (t && t.priority && t.priority.priority) ? String(t.priority.priority).toLowerCase() : "";
}

// ---------- client label (which "client" a task belongs to) ----------
// Some agencies store the client in a ClickUp CUSTOM FIELD (e.g. a "Client Name"
// dropdown) rather than in the Space/Folder/List hierarchy - so the hierarchy
// name (a folder like "All SEO Clients") is NOT the client. This resolves that
// field's display value straight from a raw task payload's custom_fields[]: no
// extra API call, because each field carries its own type_config.options. The
// field is matched by name, case-insensitively, against common client labels.
const CLIENT_FIELD_NAMES = ["client name", "client", "clientname", "client_name", "client (s)", "clients"];

// Resolve a custom field's human-readable value across the common field types.
// drop_down: value is the selected option's id OR orderindex -> its name/label.
// labels: value is an array of option ids -> names joined. text/url/number/etc:
// the primitive value as text. Anything unrecognised or empty -> "".
function resolveCustomFieldValue(cf) {
  if (!cf) return "";
  const v = cf.value;
  const type = String(cf.type || "").toLowerCase();
  const opts = (cf.type_config && Array.isArray(cf.type_config.options)) ? cf.type_config.options : [];
  const optName = (o) => (o && (o.name || o.label) != null) ? String(o.name || o.label).trim() : "";
  if (type === "drop_down" || type === "dropdown") {
    if (v == null || v === "") return "";
    const hit = opts.find((o) => o && String(o.id) === String(v))
      || opts.find((o) => o && o.orderindex != null && String(o.orderindex) === String(v));
    return hit ? optName(hit) : "";
  }
  if (type === "labels" || type === "label") {
    const arr = Array.isArray(v) ? v : (v != null && v !== "" ? [v] : []);
    const names = arr.map((el) => {
      const id = (el && typeof el === "object") ? el.id : el;
      const hit = opts.find((o) => o && String(o.id) === String(id));
      if (hit) return optName(hit);
      return (el && typeof el === "object") ? optName(el) : "";
    }).filter(Boolean);
    return names.join(" / ");
  }
  // text / short_text / url / email / phone / number and similar primitives.
  if (v == null || typeof v === "object") return "";
  return String(v).trim();
}

// The client name from a task's custom fields (the first client-named field with
// a non-empty value), or "" when the task has no such field.
// Paused clients (Admin › Paused clients, set by the background): an unfinished
// task of theirs adds no estimate beyond what was already tracked on it (countedEst) - today, the 7h target, the week,
// date ranges - while its tracked time still counts. Its row stays (struck
// through on the pages), marked paused: true. Same matching as paused-clients.js:
// letters and digits only, exact or one a prefix of the other.
let pausedKeys = [];
const pausedKeyOf = (n) => String(n || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
export function setPausedClients(list) {
  pausedKeys = (Array.isArray(list) ? list : []).map((p) => pausedKeyOf(p && p.name)).filter((k) => k.length >= 3);
}
export function isPausedTask(t) {
  if (!pausedKeys.length || !t || isTaskDone(t)) return false;
  const c = taskContainer(t) || {};
  let field = "";
  try { field = taskClientField(t) || ""; } catch (e) {}
  for (const n of [c.listName, field, c.folderName]) {
    const k = pausedKeyOf(n);
    if (!k) continue;
    if (pausedKeys.some((p) => k === p || (k.length >= 4 && p.length >= 4 && (k.startsWith(p) || p.startsWith(k))))) return true;
  }
  return false;
}
// What a paused client's unfinished task adds to the estimate totals: the part
// already worked (up to its tracked time), so the time tracked on it is matched
// by estimate and "tracked" can't look larger than the work it was for. Work not
// started yet still adds nothing.
export function countedEst(est, spent, paused) {
  const e = Number(est) || 0;
  return paused ? Math.min(e, Math.max(0, Number(spent) || 0)) : e;
}
export function taskClientField(t) {
  const cfs = t && Array.isArray(t.custom_fields) ? t.custom_fields : [];
  for (const cf of cfs) {
    const nm = String((cf && cf.name) || "").trim().toLowerCase();
    if (CLIENT_FIELD_NAMES.includes(nm)) {
      const val = resolveCustomFieldValue(cf);
      if (val) return val;
    }
  }
  return "";
}

// Every client in places the user can see but may not be a member of: the
// Lists of the Folders their tasks are in (e.g. a shared "All SEO Clients"
// Folder - one GET /folder/{id}/list each, at most 6), plus everything shared
// with them (GET /team/{id}/shared: shared Folders' and Lists' names). The
// workspace walk (listWorkspaceClients) only sees Spaces they belong to.
export async function listReachableClients(token, teamId, folderIds, level = "auto") {
  const names = new Set();
  const add = (ctr) => { const n = String(clientLabelFromContainer(ctr, level === "field" ? "list" : level, null) || "").trim(); if (n) names.add(n); };
  const folders = new Map(); // id -> name
  for (const id of folderIds || []) if (id) folders.set(String(id), "");
  try {
    const sj = await cuFetch(token, "/team/" + encodeURIComponent(teamId) + "/shared");
    const sh = (sj && sj.shared) || {};
    for (const f of Array.isArray(sh.folders) ? sh.folders : []) if (f && f.id != null) folders.set(String(f.id), f.name || "");
    for (const l of Array.isArray(sh.lists) ? sh.lists : []) if (l && l.name) add({ listName: l.name, folderName: "" });
  } catch (e) { if (e && e.status === 429) throw e; }
  let n = 0;
  for (const [id, fname] of folders) {
    if (++n > 6) break;
    try {
      const lj = await cuFetch(token, "/folder/" + encodeURIComponent(id) + "/list", [["archived", "false"]]);
      for (const l of Array.isArray(lj && lj.lists) ? lj.lists : []) if (l && l.name) add({ listName: l.name, folderName: fname });
    } catch (e) { if (e && e.status === 429) throw e; }
  }
  return [...names];
}

// Every option of the "Client Name" dropdown custom field - the full list of
// clients when the workspace keeps them in that field. Read from the fields of a
// few Lists the user's tasks are in (GET /list/{id}/field), so it costs at most
// that many requests; the first List that has the field answers.
export async function listClientFieldOptions(token, listIds) {
  const out = new Set();
  for (const id of (listIds || []).slice(0, 4)) {
    let j;
    try { j = await cuFetch(token, "/list/" + encodeURIComponent(id) + "/field"); } catch (e) { if (e && e.status === 429) throw e; continue; }
    for (const f of Array.isArray(j && j.fields) ? j.fields : []) {
      const nm = String((f && f.name) || "").trim().toLowerCase();
      if (!CLIENT_FIELD_NAMES.includes(nm)) continue;
      const opts = (f.type_config && Array.isArray(f.type_config.options)) ? f.type_config.options : [];
      for (const o of opts) { const n = String((o && (o.name || o.label)) || "").trim(); if (n) out.add(n); }
    }
    if (out.size) break;
  }
  return [...out];
}

// A ClickUp task lives in Space ▸ Folder ▸ List ▸ Task. Different agencies put
// the client name at different levels, so we capture all three from the raw task
// payload. `folder.name` and `list.name` come free in every task response; a
// space carries only its id (its name needs a separate, cacheable /space/{id}
// call - see getSpaceName). `folder.hidden === true` is ClickUp's "folderless
// list" marker (not a real client grouping), so we ignore a hidden folder.
// `clientField` captures a "Client Name"-style custom field when present - the
// most explicit signal, preferred by the "auto" level below.
export function taskContainer(t) {
  const folder = t && t.folder;
  const list = t && t.list;
  const space = t && t.space;
  return {
    folderName: folder && folder.hidden !== true ? (folder.name || "") : "",
    listName: (list && list.name) || "",
    // The List's id: where "Create a task" (local-tasks.js) can put a new task.
    listId: list && list.id != null ? String(list.id) : "",
    // The Folder's id: every List in it is a client to offer ("+ Add a client").
    folderId: folder && folder.hidden !== true && folder.id != null ? String(folder.id) : "",
    spaceId: space && space.id != null ? String(space.id) : "",
    clientField: taskClientField(t),
    // Who created the task (ClickUp doesn't say who assigned it; the creator
    // usually did). Carried here so every row built from a task has it.
    creator: t && t.creator && t.creator.id != null ? { id: String(t.creator.id), name: String(t.creator.username || t.creator.email || "").trim() } : null,
  };
}

// Every client name in the workspace, for the Explore Client dropdown. The client
// is the List name (see clientLabelFromContainer), so this walks Spaces -> Folders
// (ClickUp returns each folder WITH its lists) + folderless Lists: 1 + 2 x spaces
// requests. Returns null for level "field": a custom field's values can't be
// listed this way, so the caller keeps using the names found in its results.
export async function listWorkspaceClients(token, teamId, level = "auto") {
  if (level === "field") return null;
  const sj = await cuFetch(token, "/team/" + encodeURIComponent(teamId) + "/space", [["archived", "false"]]);
  const spaces = Array.isArray(sj && sj.spaces) ? sj.spaces : [];
  const names = new Set();
  const add = (ctr) => {
    const n = String(clientLabelFromContainer(ctr, level, null) || "").trim();
    if (n) names.add(n);
  };
  for (const s of spaces) {
    const spaceName = String((s && s.name) || "");
    if (level === "space") { if (spaceName) names.add(spaceName.trim()); continue; }
    const fj = await cuFetch(token, "/space/" + encodeURIComponent(s.id) + "/folder", [["archived", "false"]]);
    for (const fo of Array.isArray(fj && fj.folders) ? fj.folders : []) {
      const lists = Array.isArray(fo && fo.lists) ? fo.lists : [];
      if (level === "folder") { add({ folderName: fo.name, listName: "" }); continue; }
      for (const l of lists) add({ listName: l && l.name, folderName: fo.name });
    }
    if (level === "folder") continue; // folderless lists have no folder name
    const lj = await cuFetch(token, "/space/" + encodeURIComponent(s.id) + "/list", [["archived", "false"]]);
    for (const l of Array.isArray(lj && lj.lists) ? lj.lists : []) add({ listName: l && l.name });
  }
  return [...names].sort((x, y) => x.localeCompare(y));
}

// Resolve a display client name from a captured container + chosen level.
// `spaceNames` is a Map(spaceId → name) the caller pre-populates (see
// getSpaceName); an unresolved space id is simply skipped in the fallback chain.
//   auto   → List (breadcrumb direct parent), else field, else Folder, else Space
//   field  → Client-Name field, else List, else Folder, else Space
//   folder → Folder, else field, else List, else Space
//   space  → Space, else field, else Folder, else List
//   list   → List, else field, else Folder, else Space
// NOTE ON auto: the List is the task's DIRECT parent container (the breadcrumb),
// and in practice it is ALWAYS present and IS the client, whereas the "Client
// Name" custom field is frequently empty or inconsistently typed. So auto now
// treats the LIST as the PRIMARY client identity for every client (field is only
// a fallback when a task somehow has no list). Users whose field is the real
// signal can still pick the explicit "field" level in Advanced Settings.
export function clientLabelFromContainer(ctr, level, spaceNames) {
  if (!ctr) return "";
  const folder = ctr.folderName || "";
  const list = ctr.listName || "";
  const field = ctr.clientField || "";
  const space = (ctr.spaceId && spaceNames) ? (spaceNames.get(ctr.spaceId) || "") : "";
  switch (level) {
    case "list": return list || field || folder || space;
    case "space": return space || field || folder || list;
    case "folder": return folder || field || list || space;
    case "field": return field || list || folder || space;
    case "auto":
    default: return list || field || folder || space;
  }
}

// Fetch a Space's display name, cached in `spaceNames` (a Map). Spaces are
// stable, so once resolved we never re-fetch for the life of the cache - keeping
// the extra /space/{id} calls to at most one per distinct space.
export async function getSpaceName(token, spaceId, spaceNames) {
  const id = spaceId != null ? String(spaceId) : "";
  if (!id) return "";
  if (spaceNames && spaceNames.has(id)) return spaceNames.get(id);
  let name = "";
  try {
    const j = await cuFetch(token, "/space/" + encodeURIComponent(id));
    name = (j && j.name) || "";
  } catch (e) { name = ""; }
  if (spaceNames) spaceNames.set(id, name);
  return name;
}

// Resolve every space name still missing from `spaceNames` for a batch of
// captured containers - but only when the level actually needs them. In "auto"
// the Space is the LAST fallback (after field, list and folder), and a task's
// list name is always present in the payload, so auto effectively never needs a
// space lookup; "space" always needs them. Folder/list-only levels do no network
// work at all.
export async function resolveSpaceNamesFor(token, containers, level, spaceNames) {
  if (!spaceNames || (level !== "auto" && level !== "space")) return;
  const need = new Set();
  for (const c of containers || []) {
    if (!c || !c.spaceId || spaceNames.has(c.spaceId)) continue;
    if (level === "auto" && (c.clientField || c.listName || c.folderName)) continue; // field/list/folder wins → no lookup needed
    need.add(c.spaceId);
  }
  for (const id of need) await getSpaceName(token, id, spaceNames);
}

// Fetch a single task by its ID (including time_estimate, time_spent, dates).
// The workspace's Teams (ClickUp calls them user groups: Settings › Teams), as
// departments: [{ id: "cu:<id>", name, users: [{ id, name }], fromClickUp: true }].
export async function getUserGroups(token, teamId) {
  const j = await cuFetch(token, "/group?team_id=" + encodeURIComponent(String(teamId)));
  const groups = Array.isArray(j && j.groups) ? j.groups : [];
  return groups.filter((g) => g && g.id != null && g.name).map((g) => ({
    id: "cu:" + String(g.id),
    name: String(g.name).trim(),
    users: (Array.isArray(g.members) ? g.members : []).filter((m) => m && m.id != null)
      .map((m) => ({ id: String(m.id), name: String(m.username || m.email || ("User " + m.id)).trim() })),
    fromClickUp: true,
  })).sort((a, b) => a.name.localeCompare(b.name));
}
// Tasks assigned to me that are ARCHIVED in ClickUp, changed after sinceMs -
// newest first, a few pages at most. ClickUp's API says that a task is archived
// and when it last changed (date_updated - the archive is that change), but not
// WHO archived it: that is only in the task's Activity in ClickUp itself.
export async function fetchArchivedMine(token, teamId, userId, sinceMs) {
  const out = [];
  for (let page = 0; page < 3; page++) {
    const params = [["page", String(page)], ["archived", "true"], ["include_closed", "true"], ["subtasks", "true"],
      ["assignees[]", String(userId)], ["order_by", "updated"], ["reverse", "true"]];
    if (sinceMs) params.push(["date_updated_gt", String(Math.floor(sinceMs))]);
    const j = await cuFetch(token, "/team/" + encodeURIComponent(teamId) + "/task", params);
    const tasks = j && Array.isArray(j.tasks) ? j.tasks : [];
    for (const t of tasks) {
      if (!t || !t.archived) continue; // only the archived ones, whatever the filter returns
      const ctr = taskContainer(t);
      out.push({ id: String(t.id), name: t.name || "(untitled task)", url: t.url || taskUrlFor(t.id),
        parentId: t.parent != null ? String(t.parent) : "", client: ctr.listName || "", container: ctr,
        archivedAt: Number(t.date_updated) || Date.now(), dueDateMs: t.due_date ? Number(t.due_date) : 0,
        status: (t.status && t.status.status) || "", done: isTaskDone(t) });
    }
    if (tasks.length < 100) break;
  }
  return out;
}
// What says whether a task can go ahead yet (Insights "held up"): its name, plain
// description, status and parent. One small read; the caller caches it.
// opts.subs: also its subtasks (the parent read once gives all the steps).
export async function getTaskHoldInfo(token, taskId, opts) {
  const j = await cuFetch(token, "/task/" + encodeURIComponent(String(taskId)), opts && opts.subs ? [["include_subtasks", "true"]] : undefined);
  const t = j && j.task ? j.task : j;
  if (!t || !t.id) return null;
  // Who it's with and when it's due (a parent with someone else, due first, has to
  // come first), and the tasks it waits on in ClickUp (dependencies: this task
  // "waiting on" another).
  const id = String(t.id);
  const waitsOn = (Array.isArray(t.dependencies) ? t.dependencies : [])
    .filter((d) => d && String(d.task_id) === id && d.depends_on != null && String(d.depends_on) !== id).map((d) => String(d.depends_on));
  return { id, name: t.name || "", status: (t.status && t.status.status) || "", done: isTaskDone(t),
    parentId: t.parent != null ? String(t.parent) : "", listId: (t.list && t.list.id != null && String(t.list.id)) || "", text: String(t.text_content || t.description || "").slice(0, 3000),
    dueDateMs: Number(t.due_date) || 0,
    assignees: (Array.isArray(t.assignees) ? t.assignees : []).map((a) => ({ id: String(a && a.id), name: String((a && (a.username || a.email)) || "") })),
    waitsOn: [...new Set(waitsOn)].slice(0, 3),
    // ClickUp links to other tasks in its description (app.clickup.com/t/<id>).
    linksTo: [...new Set([...String(t.text_content || t.description || "").matchAll(/app\.clickup\.com\/t\/(?:\d+\/)?([a-z0-9]{6,12})\b/gi)].map((m) => m[1]).filter((x) => x !== id))].slice(0, 3),
    subs: opts && opts.subs && Array.isArray(t.subtasks) ? t.subtasks.slice(0, 40).map((x) => ({ id: String(x.id), name: x.name || "", status: (x.status && x.status.status) || "", done: isTaskDone(x),
      dueDateMs: Number(x.due_date) || 0, assignees: (Array.isArray(x.assignees) ? x.assignees : []).map((a) => ({ id: String(a && a.id), name: String((a && (a.username || a.email)) || "") })) })) : undefined };
}
// Bring an archived task back (ClickUp: update the task with archived false).
export async function unarchiveTask(token, taskId) {
  return cuPut(token, "/task/" + encodeURIComponent(String(taskId)), { archived: false });
}
// What's Next sync: tasks as ClickUp sends them (markdown description, custom fields).
export async function getTaskRaw(token, taskId) {
  const j = await cuFetch(token, "/task/" + encodeURIComponent(String(taskId)), [["include_markdown_description", "true"]]);
  return j && j.task ? j.task : j;
}
export async function getListTasksRaw(token, listId, page) {
  const j = await cuFetch(token, "/list/" + encodeURIComponent(String(listId)) + "/task", [["include_closed", "true"], ["subtasks", "true"], ["include_markdown_description", "true"], ["page", String(page || 0)]]);
  return { tasks: (j && j.tasks) || [], last: ((j && j.tasks) || []).length < 100 };
}
// Every open task of one list, whoever it is with (names, status, who, due): what a
// task on its own is compared with. 3 pages = 300 open tasks at most.
export async function getListOpenTasks(token, listId) {
  const out = [];
  for (let page = 0; page < 3; page++) {
    const j = await cuFetch(token, "/list/" + encodeURIComponent(String(listId)) + "/task", [["include_closed", "false"], ["subtasks", "true"], ["page", String(page)]]);
    const got = (j && j.tasks) || [];
    for (const t of got) if (!isTaskDone(t)) out.push({ id: String(t.id), name: t.name || "", status: (t.status && t.status.status) || "", done: false, parentId: t.parent != null ? String(t.parent) : "", dueDateMs: Number(t.due_date) || 0,
      assignees: (Array.isArray(t.assignees) ? t.assignees : []).map((a) => ({ id: String(a && a.id), name: String((a && (a.username || a.email)) || "") })) });
    if (got.length < 100) break;
  }
  return out;
}
export async function getTaskById(token, taskId) {
  const j = await cuFetch(token, "/task/" + encodeURIComponent(taskId));
  const t = j && j.task ? j.task : j;
  const assignees = (Array.isArray(t.assignees) ? t.assignees : []).map((a) => ({
    id: a && a.id,
    username: (a && (a.username || a.email)) || "",
  }));
  return {
    id: t.id || taskId,
    name: t.name || "(untitled task)",
    estimateMs: Number(t.time_estimate) || 0,
    spentMs: Number(t.time_spent) || 0,
    status: (t.status && t.status.status) || "",
    statusType: (t.status && t.status.type) || "",
    priority: cuPriorityName(t),
    hasEstimate: (Number(t.time_estimate) || 0) > 0,
    startDateMs: t.start_date ? Number(t.start_date) : null,
    dueDateMs: t.due_date ? Number(t.due_date) : null,
    dueDateHasTime: t.due_date_time == null ? null : !!t.due_date_time,
    doneAt: Number(t.date_done || t.date_closed) || 0,
    assignees,
    assigneeCount: assignees.length,
    listId: (t.list && t.list.id) || null,
    container: taskContainer(t),
    url: taskUrlFor(t.id || taskId),
  };
}

// Change a task's status (e.g. "to do" / "in progress" / "complete"). ClickUp
// matches the status name case-insensitively against the task's list; an unknown
// name comes back as a 4xx whose message cuPut surfaces so the caller can show it.
// A status name that closes the task (complete / done / closed ...).
export function isDoneStatusName(name) {
  return ["closed", "done", "complete", "completed", "resolved", "shipped", "approved"].includes(String(name || "").toLowerCase().trim());
}
// Completing a task also moves its due date to the day it was completed, whatever
// completed it (tick, auto-complete, tracker, Ranky, rules, Extra Tasks close).
// dueMs: auto-complete's own pick - a day (ms) to use instead, or false = keep the task's due date.
export async function setTaskStatus(token, taskId, statusName, dueMs) {
  const path = "/task/" + encodeURIComponent(taskId);
  if (!isDoneStatusName(statusName) || dueMs === false) return cuPut(token, path, { status: statusName });
  const due = Number(dueMs) > 0 ? Number(dueMs) : Date.now();
  try { return await cuPut(token, path, { status: statusName, due_date: due, due_date_time: Number(dueMs) > 0 }); }
  catch (e) { if (e && e.status === 429) throw e; return cuPut(token, path, { status: statusName }); } // a refused date never blocks the completion
}

// Whether a task counts as "completed" for the green ✓ marker. ClickUp reports
// the status TYPE on every task ("open" / "in progress" / "closed" / "custom");
// type "closed" is the canonical "done" signal, but we also accept common done-
// style status NAMES for workspaces that use a custom status of type "custom".
export function isTaskDone(t) {
  const s = t && t.status;
  const type = s && typeof s === "object" ? s.type : (t && t.statusType);
  if (type === "closed" || type === "done" || type === "complete") return true;
  const name = String((s && typeof s === "object" ? s.status : s) || "").toLowerCase().trim();
  return ["closed", "done", "complete", "completed", "resolved", "shipped", "approved"].includes(name);
}

// A per-run in-memory cache for task-by-id fetches so the same configured URL is
// never fetched twice in one refresh (today + weekly + filter all read the cache).
export function createTaskCache() {
  const map = new Map();
  return {
    map,
    async get(token, taskId) {
      if (!taskId) return null;
      if (map.has(taskId)) return map.get(taskId) || null;
      let task = null;
      try { task = await getTaskById(token, taskId); } catch (e) {}
      map.set(taskId, task);
      return task;
    },
  };
}

// getTaskById with an optional shared cache (used when several fetchers request
// the same configured task URLs within one refresh).
async function getTaskCached(token, taskId, cache) {
  return cache ? await cache.get(token, taskId) : getTaskById(token, taskId);
}

// Returns the day-of-week (1=Mon … 5=Fri, 6=Sat, 0=Sun) for a timestamp.
function dayOfWeek(ts) {
  return new Date(ts).getDay();
}

// Whether the given timestamp falls on a weekday (Mon-Fri).
function isWeekday(ts) {
  const dow = dayOfWeek(ts);
  return dow >= 1 && dow <= 5;
}

// ---------- currently running timer (task-level "about to hit estimate") ----------
// ClickUp's "current time entry" endpoint tells us which task (if any) has a
// live timer running right now for this token's user, and when it started.
// Returns null if nothing is currently running or it isn't attached to a task.
export async function getCurrentTimeEntry(token, teamId) {
  const lt = await localTimerGet();
  if (lt) return { taskId: lt.taskId, taskName: lt.taskName || "", startMs: lt.startMs, id: lt.id, description: lt.description || "", local: true };
  const j = await cuFetch(token, "/team/" + teamId + "/time_entries/current");
  const d = j && j.data;
  if (!d || !d.task || !d.task.id) return null;
  const startMs = Number(d.start) || 0;
  if (!startMs) return null;
  return { taskId: d.task.id, taskName: d.task.name || "", startMs, id: d.id != null ? String(d.id) : null, description: d.description || "" };
}

// ---------- timer control (start / stop the running timer for this token's user) ----------
// Start a timer on `taskId` for the token owner. ClickUp rejects this with an
// error if a timer is already running (even on a different task), so callers
// that want to switch tasks should stopTimer() first. Returns the started entry.
// A real no from ClickUp. A lost answer, a busy ClickUp or a 5xx may still have saved it, so keeping it here too would count it twice.
const cuRefused = (e) => e.status >= 400 && e.status < 500 && e.status !== 429;
export async function startTimer(token, teamId, taskId, description) {
  // Optional description shows on the time entry in ClickUp (e.g. "Meeting").
  const body = { tid: String(taskId) };
  if (description && String(description).trim()) body.description = String(description).trim().slice(0, 500);
  if (await localTimerGet()) await stopTimer(token, teamId).catch(() => {}); // one timer at a time
  const mode = await builtinMode();
  let why = "";
  if (mode !== "always") {
    try { const j = await cuPost(token, "/team/" + teamId + "/time_entries/start", body); return (j && j.data) || null; }
    catch (e) { if (mode !== "fallback" || !cuRefused(e)) throw e; why = String((e && e.message) || e).slice(0, 200); }
  }
  // Built-in tracking: ClickUp refused (e.g. the Free plan's limit), or "always" - the extension keeps the timer.
  const now = Date.now();
  const t = await getTaskById(token, taskId).catch(() => null);
  const me = await getUser(token).catch(() => null);
  const lt = { id: LOCAL_ENTRY + now, taskId: String(taskId), taskName: (t && t.name) || "", userId: me && me.id != null ? String(me.id) : "", startMs: now, description: body.description || "", why };
  await chrome.storage.local.set({ localTimer: lt });
  return { id: lt.id, start: now, task: { id: lt.taskId, name: lt.taskName }, local: true };
}

// ---------- Built-in tracking (Options › Built-in tracking) ----------
// Settings clickupInbuiltMode: "off" | "fallback" (when ClickUp refuses the timer) | "always".
// The running one is storage "localTimer"; getCurrentTimeEntry reports it like a ClickUp
// timer, so every screen shows it. Stopped ones go to storage "builtinTime" and STAY there
// (nothing is sent by itself) until they're sent from the Built-in tracking tab.
// Entry: { k, taskId, taskName, userId, startMs, durationMs, description, at (last change),
// sentAt + cuId once sent, del once deleted }. Deleted / sent ones are kept as markers so
// the copies (this Chrome, the extension folder, Drive) merge right: newest `at` wins.
// Not sent and not deleted = "kept": it counts in every total, like ClickUp's own time.
const LOCAL_ENTRY = "local-";
export const isLocalEntryId = (id) => String(id || "").startsWith(LOCAL_ENTRY);
async function localTimerGet() {
  try { const g = await chrome.storage.local.get("localTimer"); return (g && g.localTimer && g.localTimer.taskId) ? g.localTimer : null; } catch (e) { return null; }
}
async function builtinMode() {
  try {
    const g = await chrome.storage.local.get("settings");
    const m = g && g.settings && g.settings.clickupInbuiltMode;
    return m === "fallback" || m === "always" ? m : "off";
  } catch (e) { return "off"; }
}
export const builtinKept = (list) => (Array.isArray(list) ? list : []).filter((e) => e && e.k && !e.del && !e.sentAt);
// Merge two copies of the log: per entry the newest change wins. Markers (deleted / sent)
// older than 180 days are dropped. Pure - also used for the folder and Drive copies.
const BT_KEEP_MARKERS_MS = 180 * 86400000;
export function mergeBuiltin(a, b, now = Date.now()) {
  const m = new Map();
  for (const e of [].concat(Array.isArray(a) ? a : [], Array.isArray(b) ? b : [])) {
    if (!e || !e.k) continue;
    const had = m.get(e.k);
    if (!had || (Number(e.at) || 0) > (Number(had.at) || 0)) m.set(e.k, e);
  }
  return [...m.values()].filter((e) => !((e.del || e.sentAt) && now - (Number(e.at) || 0) > BT_KEEP_MARKERS_MS)).sort((x, y) => x.startMs - y.startMs);
}
export async function builtinGet() {
  try { const g = await chrome.storage.local.get("builtinTime"); return Array.isArray(g && g.builtinTime) ? g.builtinTime : []; } catch (e) { return []; }
}
let btChain = Promise.resolve();
// Every write goes through here, one after another (no lost updates).
export function builtinUpdate(fn) {
  const run = btChain.then(async () => {
    const list = await builtinGet();
    const next = await fn(list.slice());
    if (next) await chrome.storage.local.set({ builtinTime: next });
    return next || list;
  });
  btChain = run.catch(() => {});
  return run;
}
// Add or change one entry ({ k } changes that one; no k = new). Sent ones can't change here.
export async function builtinSave(e) {
  const now = Date.now();
  let out = null;
  await builtinUpdate((list) => {
    const i = e.k ? list.findIndex((x) => x.k === e.k) : -1;
    if (e.k && i < 0) throw new Error("That entry isn't in the extension any more.");
    const old = i >= 0 ? list[i] : null;
    if (old && (old.sentAt || old.del)) throw new Error(old.sentAt ? "It's already in ClickUp - change it there (task details › Time tracked)." : "That entry was deleted.");
    const startMs = Number(e.startMs != null ? e.startMs : old && old.startMs), durationMs = Number(e.durationMs != null ? e.durationMs : old && old.durationMs);
    if (!(startMs > 0) || !(durationMs >= 0) || durationMs > 24 * 3600000) throw new Error("Pick a start and an end (up to 24 hours apart).");
    out = { ...(old || { k: LOCAL_ENTRY + now + "-" + Math.random().toString(36).slice(2, 6) }),
      taskId: String(e.taskId || (old && old.taskId) || ""), taskName: String(e.taskName != null ? e.taskName : (old && old.taskName) || ""),
      userId: String(e.userId || (old && old.userId) || ""), startMs, durationMs,
      description: String(e.description != null ? e.description : (old && old.description) || "").slice(0, 500), at: now };
    if (!out.taskId) throw new Error("Pick a task.");
    if (i >= 0) list[i] = out; else list.push(out);
    return list;
  });
  return out;
}
export async function builtinDelete(keys) {
  const ks = new Set([].concat(keys || []).map(String)), now = Date.now();
  let n = 0;
  await builtinUpdate((list) => list.map((e) => (ks.has(e.k) && !e.del && !e.sentAt ? (n++, { k: e.k, startMs: e.startMs, taskId: e.taskId, del: true, at: now }) : e)));
  return n;
}
let finishingTimer = "";
async function finishLocalTimer(token, teamId, lt, endMs) {
  const durationMs = Math.max(0, endMs - lt.startMs);
  if (finishingTimer !== lt.id) {
    finishingTimer = lt.id;
    try {
      // Saved first, then the timer goes. An entry holds 24 hours at most: one left on longer becomes several.
      const DAY = 24 * 3600000;
      for (let at = 0; at < durationMs; at += DAY) {
        const part = Math.min(DAY, durationMs - at);
        if (part >= 1000) await builtinSave({ k: null, taskId: lt.taskId, taskName: lt.taskName || "", userId: lt.userId || "", startMs: lt.startMs + at, durationMs: part, description: lt.description || "" });
        // What is saved is off the timer, so a try after a failure doesn't save it twice.
        const c = (await chrome.storage.local.get("localTimer")).localTimer;
        if (at + part < durationMs && c && c.id === lt.id) await chrome.storage.local.set({ localTimer: { ...c, startMs: lt.startMs + at + part } });
      }
      const c = (await chrome.storage.local.get("localTimer")).localTimer;
      if (c && c.id === lt.id) await chrome.storage.local.remove("localTimer"); // not one started meanwhile
    } catch (e) { finishingTimer = ""; throw e; }
  }
  return { id: lt.id, start: lt.startMs, end: endMs, duration: durationMs, local: true, task: { id: lt.taskId, name: lt.taskName || "" } };
}
// Send the chosen kept entries to ClickUp as finished time entries, one by one. Each one is
// marked sent the moment ClickUp takes it (so a retry never sends it twice); the first
// refusal stops the run and says why.
let btSending = null;
export function builtinSend(token, teamId, keys) {
  if (btSending) return Promise.resolve({ sent: 0, ms: 0, error: "Already sending - wait a moment." });
  btSending = (async () => {
    const want = new Set([].concat(keys || []).map(String));
    const todo = builtinKept(await builtinGet()).filter((e) => want.has(e.k));
    let sent = 0, ms = 0;
    for (const e of todo) {
      let r;
      try { r = await addTimeEntry(token, teamId, e.taskId, e.startMs, e.durationMs, e.description); }
      catch (err) { return { sent, ms, left: todo.length - sent, error: String((err && err.message) || err).slice(0, 200) }; }
      const now = Date.now();
      await builtinUpdate((list) => list.map((x) => (x.k === e.k ? { ...x, sentAt: now, cuId: r && r.id != null ? String(r.id) : "", at: now } : x)));
      sent++; ms += e.durationMs;
    }
    return { sent, ms, left: 0 };
  })().finally(() => { btSending = null; });
  return btSending;
}
// "+ Add missed time": "always" keeps it in the extension; "fallback" tries ClickUp first.
export async function addTimeEntryOrKeep(token, teamId, taskId, startMs, durationMs, description) {
  const mode = await builtinMode();
  if (mode !== "always") {
    try { return await addTimeEntry(token, teamId, taskId, startMs, durationMs, description); }
    catch (err) { if (mode !== "fallback" || !cuRefused(err)) throw err; }
  }
  const t = await getTaskById(token, taskId).catch(() => null);
  const me = await getUser(token).catch(() => null);
  const e = await builtinSave({ taskId: String(taskId), taskName: (t && t.name) || "", userId: me && me.id != null ? String(me.id) : "", startMs: Number(startMs), durationMs: Number(durationMs), description: String(description || "") });
  return { id: e.k, kept: true };
}
// Kept time counts like ClickUp's own: added to time-entry lists (own entries, in the
// asked range / task) and to tasks' time_spent.
async function keptList() { return builtinKept(await builtinGet()); }
async function addKeptEntries(j, params, onlyUsers) {
  if (!j || typeof j !== "object") return j;
  const kept = await keptList();
  if (!kept.length) return j;
  const p = Object.fromEntries(params || []);
  const from = Number(p.start_date) || 0, to = Number(p.end_date) || Infinity;
  const who = Array.isArray(onlyUsers) && onlyUsers.length ? new Set(onlyUsers.map(String)) : null;
  const add = kept.filter((e) => e.startMs >= from && e.startMs <= to && (!p.task_id || String(p.task_id) === String(e.taskId)) && (!who || who.has(String(e.userId || ""))))
    .map((e) => ({ id: e.k, task: { id: e.taskId, name: e.taskName || "" }, user: { id: e.userId ? Number(e.userId) : undefined }, start: String(e.startMs), end: String(e.startMs + e.durationMs), duration: String(e.durationMs), description: e.description || "", kept: true }));
  if (add.length) j.data = (Array.isArray(j.data) ? j.data : []).concat(add);
  return j;
}
async function addKeptSpent(j) {
  if (!j || typeof j !== "object") return;
  const kept = await keptList();
  if (!kept.length) return;
  const by = new Map();
  for (const e of kept) by.set(String(e.taskId), (by.get(String(e.taskId)) || 0) + (Number(e.durationMs) || 0));
  const fix = (t) => { if (t && typeof t === "object" && t.id != null && by.has(String(t.id)) && ("time_spent" in t || "status" in t)) t.time_spent = (Number(t.time_spent) || 0) + by.get(String(t.id)); };
  const tasks = [].concat(Array.isArray(j.tasks) ? j.tasks : [], j.task ? [j.task] : [], j.tasks || j.task ? [] : [j]);
  for (const t of tasks) { fix(t); if (Array.isArray(t && t.subtasks)) t.subtasks.forEach(fix); }
}

// Add time afterwards (a meeting you forgot to track): a finished entry.
export async function addTimeEntry(token, teamId, taskId, startMs, durationMs, description) {
  const body = { tid: String(taskId), start: Number(startMs), duration: Number(durationMs), stop: Number(startMs) + Number(durationMs) };
  if (description && String(description).trim()) body.description = String(description).trim().slice(0, 500);
  const j = await cuPost(token, "/team/" + teamId + "/time_entries", body);
  return (j && j.data) || null;
}

// Edit a time entry (e.g. end it earlier to drop away-from-desk time).
export async function updateTimeEntry(token, teamId, entryId, body) {
  if (isLocalEntryId(entryId)) {
    const lt = await localTimerGet();
    const b = body || {};
    if (!lt || lt.id !== String(entryId)) {
      // A stopped one the extension still keeps: change it there.
      const old = (await builtinGet()).find((e) => e.k === String(entryId));
      if (!old) throw new Error("That entry isn't in the extension any more - refresh the list.");
      const st = Number(b.start) || old.startMs, en = Number(b.end) || (old.startMs + old.durationMs);
      await builtinSave({ k: old.k, startMs: st, durationMs: Math.max(0, en - st), description: b.description !== undefined ? String(b.description || "") : undefined, taskId: b.tid ? String(b.tid) : undefined });
      return { data: { id: entryId } };
    }
    if (b.description !== undefined) lt.description = String(b.description || "");
    if (Number(b.start)) lt.startMs = Number(b.start);
    if (Number(b.end)) return finishLocalTimer(token, teamId, lt, Number(b.end)); // ended earlier (e.g. away time removed)
    await chrome.storage.local.set({ localTimer: lt });
    return { data: lt };
  }
  return cuPut(token, "/team/" + teamId + "/time_entries/" + encodeURIComponent(entryId), body || {});
}
// DELETE sibling of cuPut (same auth + error mapping).
async function cuDelete(token, path) {
  meterRequest(path);
  let res;
  try {
    res = await guardedFetch(token, API + path, { method: "DELETE", headers: { Authorization: token } });
  } catch (e) {
    if (e && e.status === 429) throw e;
    const err = new Error("Couldn't reach ClickUp (network error).");
    err.status = 0;
    throw err;
  }
  if (res.status === 401 || res.status === 403) { const err = new Error("ClickUp refused (HTTP " + res.status + ") - you can only change your own time."); err.status = res.status; throw err; }
  if (res.status === 429) { reportRateLimit(); throw rateLimitError(res); }
  if (!res.ok) { const err = new Error("ClickUp API error (HTTP " + res.status + ")."); err.status = res.status; throw err; }
  try { return await res.json(); } catch (e) { return {}; }
}
// Your own time entries on one task over the last year, newest first (the
// task details' "Time tracked" list: edit or delete a wrong one).
export async function getTaskTimeEntries(token, teamId, taskId, now = Date.now()) {
  const end = now + 86400000, start = end - 366 * 86400000;
  const j = await cuFetchTimeEntries(token, teamId, [["start_date", String(start)], ["end_date", String(end)], ["task_id", String(taskId)]], null);
  return ((j && j.data) || []).map((e) => {
    const s = Number(e.start) || 0, en = Number(e.end) || 0, dur = Number(e.duration) || 0;
    return { id: String(e.id), startMs: s, endMs: en, durationMs: dur > 0 ? dur : en > s ? en - s : 0, running: !en || dur < 0, description: String(e.description || ""), kept: isLocalEntryId(e.id) };
  }).filter((e) => e.id && e.startMs).sort((a, b) => b.startMs - a.startMs);
}
export async function deleteTask(token, taskId) { // ClickUp keeps it in its Trash
  try { return await cuDelete(token, "/task/" + encodeURIComponent(String(taskId))); }
  catch (e) { if (e && (e.status === 401 || e.status === 403)) throw new Error("ClickUp didn't let you delete that task (HTTP " + e.status + ")."); throw e; }
}
export async function deleteTimeEntry(token, teamId, entryId) {
  if (isLocalEntryId(entryId)) {
    const lt = await localTimerGet();
    if (lt && lt.id === String(entryId)) await chrome.storage.local.remove("localTimer");
    else await builtinDelete([String(entryId)]);
    return {};
  }
  return cuDelete(token, "/team/" + teamId + "/time_entries/" + encodeURIComponent(entryId));
}

// Change a task's due date. hasTime null = leave ClickUp's date-only/timed flag alone.
// Take one person off a task (the ✕ next to an assignee).
export async function addTaskAssignee(token, taskId, userId) {
  return cuPut(token, "/task/" + encodeURIComponent(taskId), { assignees: { add: [Number(userId)], rem: [] } });
}
export async function removeTaskAssignee(token, taskId, userId) {
  return cuPut(token, "/task/" + encodeURIComponent(taskId), { assignees: { add: [], rem: [Number(userId)] } });
}

// Set a task's start AND due date (with their times of day) in one go.
export async function setTaskDates(token, taskId, startMs, dueMs) {
  return cuPut(token, "/task/" + encodeURIComponent(taskId), { start_date: Number(startMs), start_date_time: true, due_date: Number(dueMs), due_date_time: true });
}
export async function setTaskStartDate(token, taskId, startMs) {
  return cuPut(token, "/task/" + encodeURIComponent(taskId), { start_date: Number(startMs), start_date_time: true });
}
export async function setTaskDueDate(token, taskId, dueMs, hasTime) {
  // dueMs null/0 clears the due date.
  const body = { due_date: dueMs ? Number(dueMs) : null };
  if (dueMs && hasTime != null) body.due_date_time = !!hasTime;
  return cuPut(token, "/task/" + encodeURIComponent(taskId), body);
}

// The statuses of one List, in ClickUp's order ([{ status, color, type }]) - what a
// task in it can be set to. Cached an hour (they rarely change).
const listStatusCache = new Map();
export async function getListStatuses(token, listId) {
  const k = String(listId || "");
  if (!k) return [];
  const c = listStatusCache.get(k);
  if (c && Date.now() - c.at < 3600000) return c.v;
  const j = await cuFetch(token, "/list/" + encodeURIComponent(k));
  const v = (Array.isArray(j && j.statuses) ? j.statuses : []).slice().sort((a, b) => (Number(a.orderindex) || 0) - (Number(b.orderindex) || 0))
    .map((x) => ({ status: String((x && x.status) || ""), color: String((x && x.color) || ""), type: String((x && x.type) || "") })).filter((x) => x.status);
  listStatusCache.set(k, { at: Date.now(), v });
  return v;
}
// Stop the currently-running timer for the token owner. Only call when something
// is actually running - ClickUp errors ("no time entry running") otherwise.
export async function stopTimer(token, teamId) {
  const lt = await localTimerGet();
  if (lt) return finishLocalTimer(token, teamId, lt, Date.now());
  const j = await cuPost(token, "/team/" + teamId + "/time_entries/stop", {});
  return (j && j.data) || null;
}

// How close a currently-running task is to ITS OWN time_estimate: the task's
// already-closed entries (the last 365 days, so time from an earlier day or
// before a stop / complete and restart counts), plus the live segment.
// Separate from the daily-aggregate estimate/tracked numbers used elsewhere in
// this file. Returns null if the task has no estimate set (nothing to compare
// against).
// The estimate is the TASK's, not the person's: time someone else tracked on it
// (before it was handed over, or alongside) counts too, so a 30m task with 15m
// already on it starts at 15m / 30m. ClickUp's time-entry list only returns the
// token user's own entries, so the others' time is the task's own total
// (time_spent, everyone) minus ours. opts.meId = our user id; opts.tryOthers =
// also ask for the other assignees' entries (works for workspace admins) to see
// anyone tracking it RIGHT NOW - othersRefused comes back when ClickUp says no,
// so the caller can stop asking for a while.
// The subtasks' tracked time a parent's estimate covers: { ms, count } - zero
// when it has none, when none of them has time yet, or when the parent's own
// estimate is smaller than its subtasks' estimates together (then it is the
// estimate of the parent's own part, and the subtasks carry theirs).
export async function subtaskTimeFor(token, taskId, parentEstimateMs) {
  let subs = [];
  try { subs = (await getTaskTree(token, taskId, null)).subtasks || []; }
  catch (e) { if (e && e.status === 429) throw e; return { ms: 0, count: 0 }; }
  let ms = 0, est = 0;
  for (const t of subs) { ms += Number(t && t.time_spent) || 0; est += Number(t && t.time_estimate) || 0; }
  if (!(ms >= 60000)) return { ms: 0, count: 0 };
  if (!(Number(parentEstimateMs) > 0) || Number(parentEstimateMs) < est) return { ms: 0, count: 0 };
  return { ms, count: subs.length };
}
export async function getRunningTaskProgress(token, teamId, taskId, startMs, now = Date.now(), opts = {}) {
  const task = await getTaskById(token, taskId);
  // opts.anyway: worked out without an estimate too (a stop-at limit needs the time).
  if (!task || (!task.hasEstimate && !(opts && opts.anyway))) return null;
  const { start, end } = localDayBounds(now);
  const params = [
    ["start_date", String(start - 365 * 86400000)],
    ["end_date", String(end)],
    ["task_id", String(taskId)],
  ];
  const me = String((opts && opts.meId) || "");
  const otherIds = (task.assignees || []).map((a) => String(a && a.id || "")).filter((id) => id && id !== me);
  let j = null, withOthers = false, othersRefused = false;
  if (opts && opts.tryOthers && me && otherIds.length) {
    try { j = await cuFetch(token, "/team/" + teamId + "/time_entries", params.concat([["assignee", [me, ...otherIds].join(",")]])); withOthers = true; }
    catch (e) { if (e && e.status === 429) throw e; othersRefused = true; j = null; }
  }
  if (!j) {
    try { j = await cuFetchTimeEntries(token, teamId, params, null); }
    catch (e) {
      if (e && (e.status === 401 || e.status === 429)) throw e;
      // Fall back to today only if ClickUp refuses the long window.
      j = await cuFetchTimeEntries(token, teamId, [["start_date", String(start)], ["end_date", String(end)], ["task_id", String(taskId)]], null);
    }
  }
  const entries = (j && Array.isArray(j.data)) ? j.data : [];
  let closedMs = 0;
  let closedTodayMs = 0;
  let othersClosedMs = 0;
  const othersRunning = [];
  for (const e of entries) {
    const dur = Number(e.duration) || 0;
    const uid = String((e.user && e.user.id) || "");
    if (withOthers && uid && uid !== me) {
      // Someone else's entry: a running one (no end yet) is them tracking it now.
      if (!Number(e.end) || dur < 0) othersRunning.push({ id: uid, name: String((e.user && (e.user.username || e.user.email)) || "Someone"), startMs: Number(e.start) || 0 });
      else if (dur > 0) othersClosedMs += dur;
      continue;
    }
    if (dur <= 0) continue; // the live entry reports 0/negative while running - skip it here
    // ...and when it comes back with its time so far instead: it has no end yet
    // (or is the very entry that's running) - the page adds the live part itself,
    // so counting it here too doubled the running time ("+7h40" for 4h40 over).
    if (!Number(e.end) || (startMs && Number(e.start) === Number(startMs))) continue;
    closedMs += dur;
    // Today's own share, so a task tracked across several days can show both
    // figures. An entry counts for today when it OVERLAPS today and then counts
    // in full - the same rule fetchTodayTimeEntriesByTask gets from ClickUp for
    // a today-bounded query, so this matches the Today card's number instead of
    // disagreeing with it by an overnight entry.
    const eEnd = Number(e.end) || ((Number(e.start) || 0) + dur);
    if (eEnd > start) closedTodayMs += dur;
  }
  const liveMs = Math.max(0, now - startMs);
  // Everyone's total on the task minus ours = the others' (also catches someone
  // who tracked and was then taken off the task, whose entries we can't list).
  // A parent task: its subtasks' time, when the parent's estimate is for the
  // whole job. ClickUp keeps each subtask's time on the subtask (the parent's own
  // "Track time" starts at 0), so a 2h parent whose subtasks already took 30m and
  // 1h read "3m / 2h" instead of "1h 33m / 2h". Counted only when the parent's
  // estimate is at least what its subtasks are estimated at together - a parent
  // estimated for its own part only (30m, subtasks 1h 30m on top) keeps its own
  // time, or it would read as hours over. One cached request (getTaskTree).
  const sub = await subtaskTimeFor(token, taskId, task.estimateMs);
  // If ClickUp ever does put the subtasks' time into the parent's time_spent,
  // take it out there so it isn't counted twice (as "others" AND as subtasks).
  const spentOwn = (Number(task.spentMs) || 0) - (sub.ms && (Number(task.spentMs) || 0) >= closedMs + sub.ms - 60000 ? sub.ms : 0);
  let othersMs = Math.max(othersClosedMs, spentOwn - closedMs);
  if (othersMs < 60000) othersMs = 0;
  return { estimateMs: task.estimateMs, trackedMs: closedMs + othersMs + sub.ms + liveMs, subtasksMs: sub.ms, subtaskCount: sub.count, myTrackedMs: closedMs + liveMs, othersMs, othersRunning, othersRefused, closedTodayMs, taskName: task.name || "", startDateMs: task.startDateMs || null, dueDateMs: task.dueDateMs || null };
}

// ---------- time entries (today-only tracked time) ----------
// Fetch all time entries for the team during today's local day, grouped by task ID.
// Returns a Map<taskId, totalMs> of time tracked today per task. This is used
// instead of the cumulative `time_spent` field on tasks so that daily tasks only
// show the time tracked on the current day.
//
// When `assigneeIds` is given, only time entries logged BY those users count.
// ClickUp's time_entries response puts the person who logged each entry in the
// entry's `user` object, so a department/single-user scope gets that user's
// tracked time instead of the whole team's.
export async function fetchTodayTimeEntriesByTask(token, teamId, now = Date.now(), assigneeIds) {
  const { start, end } = localDayBounds(now);
  const params = [["start_date", String(start)], ["end_date", String(end)]];
  const j = await cuFetchTimeEntries(token, teamId, params, assigneeIds);
  const entries = (j && Array.isArray(j.data)) ? j.data : [];
  const who = (Array.isArray(assigneeIds) && assigneeIds.length)
    ? assigneeIds.map(String).reduce((s, id) => s.add(id), new Set())
    : null;
  const map = new Map();
  for (const e of entries) {
    if (who) {
      const uid = (e.user && e.user.id != null) ? String(e.user.id)
        : (e.assignee && e.assignee.id != null) ? String(e.assignee.id)
        : "";
      if (!uid || !who.has(uid)) continue;
    }
    const taskId = e.task && e.task.id;
    if (!taskId) continue;
    const dur = Number(e.duration) || 0;
    if (dur <= 0) continue;
    map.set(taskId, (map.get(taskId) || 0) + dur);
  }
  return map;
}

// Add the CURRENTLY RUNNING timer's live elapsed time into a per-task tracked
// map (Map<taskId, ms>), so today's tracked total reflects an in-progress timer
// instead of showing 0 until it's paused/stopped. The list time-entries endpoint
// omits the running entry (or reports a non-positive duration), so we read it
// explicitly via /time_entries/current and add (now - start), clamped to today's
// start so an overnight timer only contributes today's portion. Best-effort:
// any failure leaves the map unchanged. Scoped to the token's own user (which is
// exactly whose timer /current returns), so it only applies to personal totals.
export async function addRunningTimerToTodayMap(token, teamId, map, now = Date.now()) {
  try {
    const entry = await getCurrentTimeEntry(token, teamId);
    if (!entry || !entry.taskId || !entry.startMs) return map;
    const { start: todayStart } = localDayBounds(now);
    const liveFrom = Math.max(entry.startMs, todayStart);
    const liveMs = Math.max(0, now - liveFrom);
    if (liveMs <= 0) return map;
    map.set(entry.taskId, (map.get(entry.taskId) || 0) + liveMs);
  } catch (e) {
    // best-effort - don't let a failed running-timer lookup break the estimate
  }
  return map;
}

// Fetch time entries for a specific task during today's local day and sum them.
// Returns the total milliseconds tracked today for that single task. Scoped to
// the logged-in user when `assigneeIds` is provided.
export async function fetchTimeEntriesForTaskToday(token, teamId, taskId, now = Date.now(), assigneeIds) {
  const { start, end } = localDayBounds(now);
  const params = [
    ["start_date", String(start)],
    ["end_date", String(end)],
    ["task_id", String(taskId)],
  ];
  const j = await cuFetchTimeEntries(token, teamId, params, assigneeIds);
  const entries = (j && Array.isArray(j.data)) ? j.data : [];
  const who = (Array.isArray(assigneeIds) && assigneeIds.length)
    ? assigneeIds.map(String).reduce((s, id) => s.add(id), new Set())
    : null;
  let total = 0;
  for (const e of entries) {
    if (who) {
      const uid = (e.user && e.user.id != null) ? String(e.user.id)
        : (e.assignee && e.assignee.id != null) ? String(e.assignee.id)
        : "";
      if (!uid || !who.has(uid)) continue;
    }
    total += Number(e.duration) || 0;
  }
  return total;
}

// Fetch ALL time entries that fall within [fromTs, toTs], grouped by the LOCAL
// calendar day they started in → per-task totals. One API call covers a whole
// week, which the weekly summary needs to split tracked time across the days
// that tasks were actually worked on.
// Fetch time entries for a date range, grouped day → task. Returns
// Map<dayStartMs, Map<taskId, totalMs>>. Scoped to the logged users when
// `assigneeIds` is provided (a department, a single member, or the viewer).
// `selfId` is who the personal `token` belongs to: an unscoped answer from it is
// that person's own time, which legitimately covers a scope that is only ever
// them (so a normal member still sees their own tracked time).
export async function fetchTimeEntriesByDayTask(token, teamId, fromTs, toTs, assigneeIds, adminToken, selfId) {
  const startD = new Date(fromTs);
  startD.setHours(0, 0, 0, 0);
  const endD = new Date(toTs);
  endD.setHours(23, 59, 59, 999);
  const params = [
    ["start_date", String(startD.getTime())],
    ["end_date", String(endD.getTime())],
  ];
  // Department/single-user scopes need a token that can read OTHERS' entries. If
  // an `adminToken` is configured, try it FIRST with the assignee scope; if it
  // returns nothing (or isn't set), fall back to the personal token the same way.
  // An answer that came back UNSCOPED is only ever the token owner's own time -
  // ClickUp refuses the `assignee` param unless the token is an Owner/Admin - so
  // it must NOT be treated as the scope's time. Accepting one was the whole
  // "Explore shows an estimate but 0m tracked for everybody" bug: the admin's own
  // entries came back, the per-person filter below threw every one of them away,
  // and a refused request was reported as "nobody tracked anything".
  const want = (Array.isArray(assigneeIds) && assigneeIds.length) ? assigneeIds.map(String) : null;
  let j = null;
  let scoped = false;
  if (adminToken && want) {
    try {
      const aj = await cuFetchTimeEntries(adminToken, teamId, params, want);
      // A SCOPED answer is authoritative even when it's empty - that really is
      // "these people tracked nothing in this window". Only an answer ClickUp
      // refused to scope falls through to the personal token below.
      if (aj && aj.__scoped) { j = aj; scoped = true; }
    } catch (e) {
      if (e.status === 401 || e.status === 429) throw e;
    }
  }
  if (!j) {
    j = await cuFetchTimeEntries(token, teamId, params, want || undefined);
    const selfOnly = !!(want && selfId != null && want.every((id) => id === String(selfId)));
    scoped = !want || !!(j && j.__scoped) || selfOnly;
  }
  const entries = (j && Array.isArray(j.data)) ? j.data : [];
  const who = want ? want.reduce((s, id) => s.add(id), new Set()) : null;
  const byDay = new Map(); // dayStartMs -> Map<taskId, ms>
  for (const e of entries) {
    if (who) {
      const uid = (e.user && e.user.id != null) ? String(e.user.id)
        : (e.assignee && e.assignee.id != null) ? String(e.assignee.id)
        : "";
      if (!uid || !who.has(uid)) continue;
    }
    const taskId = e.task && e.task.id;
    if (!taskId) continue;
    const dur = Number(e.duration) || 0;
    if (dur <= 0) continue;
    const d = new Date(Number(e.start) || 0);
    const dayStart = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0, 0).getTime();
    if (!byDay.has(dayStart)) byDay.set(dayStart, new Map());
    const m = byDay.get(dayStart);
    m.set(taskId, (m.get(taskId) || 0) + dur);
  }
  // Whether these totals really cover the people asked for. When false, ClickUp
  // refused to read other people's time with the token(s) available, so anyone
  // else's tracked time is UNKNOWN - the callers say so instead of showing 0m.
  byDay.scoped = scoped;
  return byDay;
}

// Insights > Teams: every task due in [fromTs, toTs] for these people (closed
// ones too, so done vs due can be counted) plus each person's tracked time in
// that window. Other people's tasks and time need the workspace Admin token;
// tracked is null when ClickUp refused to scope the time entries (unknown, not 0).
// Three months of every team's tasks can pass 2,000 (20 pages): up to 6,000 per read here.
const TEAM_MAX_PAGES = 60;
export async function fetchTeamProgress(token, adminToken, teamId, userIds, fromTs, toTs, selfId, listIds, fileState, known, since) {
  const ids = [...new Set((userIds || []).map(String))].filter(Boolean);
  const lists = [...new Set((listIds || []).map(String))].filter(Boolean);
  const others = ids.some((id) => id !== String(selfId)) || lists.length > 0;
  const tk = others && adminToken ? adminToken : token;
  // The Extra Task and paused clients' work don't count for or against anyone as tasks. The hours on the Extra Task
  // are kept apart (extra): they are in Tracked, so Planned needs them too.
  const slim = (t) => ({
    id: String(t.id), name: t.name || "", url: taskUrlFor(t.id),
    due: Number(t.due_date) || 0, closed: Number(t.date_closed || t.date_done) || 0, done: isTaskDone(t),
    est: Number(t.time_estimate) || 0, spent: Number(t.time_spent) || 0, who: (t.assignees || []).map((a) => String(a.id)),
    people: (t.assignees || []).map((a) => a.username || a.email || "").filter(Boolean),
    where: [t.list && t.list.name, t.folder && t.folder.name].filter(Boolean),
    list: t.list && t.list.id != null ? String(t.list.id) : "", parent: t.parent ? String(t.parent) : "",
    status: (t.status && t.status.status) || "", start: Number(t.start_date) || 0,
    file: fileState && isTaskDone(t) ? fileState(t.markdown_description || t.description || "") : 0,
    // the team's 5-line format leaves empty fields (Pre File: “”): only the filled ones are kept
    desc: String(t.text_content || "").replace(/[ \t]+/g, " ").split("\n").filter((l) => !/^\s*[A-Za-z ]{2,30}:\s*["“”]{0,2}\s*["“”]?\s*$/.test(l)).join("\n").replace(/\n{3,}/g, "\n\n").trim().slice(0, 500),
  });
  const counts = (t) => !EXTRA_TASK_NAME_RE.test(t.name || "") && !isPausedTask(t);
  // Tasks due in the window AND tasks finished in it (no due date, due earlier, or done early): work
  // finished in the period counts in it whatever its due date says. One list, each task once.
  const pics = {}; // each assignee's ClickUp picture: it comes with the tasks
  // One page: a wait ClickUp asks for, or no answer, is tried again here, so the pages already read aren't thrown away.
  const getPage = async (key, params) => {
    for (let n = 0; ; n++) {
      try { return await cuFetch(key, "/team/" + teamId + "/task", params); } catch (e) {
        const st = Number(e && e.status) || 0;
        if (n >= 5 || (st && st !== 429 && st < 500)) throw e;
        await new Promise((r) => setTimeout(r, Math.min(60000, Math.max(1500 * (n + 1), Number(e && e.retryAfterMs) || 0))));
      }
    }
  };
  const touched = new Set(); // every task that came back, also the ones that don't count (any more)
  const read = async (scope) => {
    const out = [], seen = new Set();
    // The shared admin key only sees lists its account is in; the viewer's own key adds the lists they're in.
    for (const key of tk === token ? [tk] : [tk, token])
    for (const win of since ? [null] : [["due_date_gt", "due_date_lt"], ["date_done_gt", "date_done_lt"]]) {
      const got = new Set(); // ids this key + window already returned: a page with nothing new is the end
      for (let page = 0; page < TEAM_MAX_PAGES; page++) {
        const params = scope.concat(win ? [[win[0], String(fromTs - 1)], [win[1], String(toTs + 1)]] : [["date_updated_gt", String(Math.floor(since))]], [
          ["subtasks", "true"], ["include_closed", "true"], ["page", String(page)],
          ...(fileState ? [["include_markdown_description", "true"]] : []),
        ]);
        const j = await getPage(key, params);
        const batch = Array.isArray(j && j.tasks) ? j.tasks : [];
        let fresh = 0;
        for (const t of batch) { touched.add(String(t.id)); for (const a of t.assignees || []) if (/^https:\/\//.test(a.profilePicture || "")) pics[a.id] = a.profilePicture; if (!got.has(String(t.id))) { got.add(String(t.id)); fresh++; } if (counts(t) && !seen.has(String(t.id))) { seen.add(String(t.id)); out.push(slim(t)); } }
        // Read on until a page comes back empty (or repeats): ClickUp's last_page said "last" after the first 100
        // with hundreds more to come, so a team saw only its newest 100 tasks.
        if (!batch.length || !fresh) break;
      }
    }
    return out;
  };
  // known: a longer period that holds this one was just read, so its tasks are picked from it by the same rule
  // (due or finished in the window).
  const inWin = (t) => (t.due >= fromTs && t.due <= toTs) || (t.done && t.closed >= fromTs && t.closed <= toTs);
  if (known) Object.assign(pics, known.pics);
  let tasks = known ? known.tasks.filter(inWin) : ids.length ? await read(ids.map((id) => ["assignees[]", id])) : [];
  // Projects: every task of the projects' own lists, whoever it's assigned to.
  let projTasks = known ? known.projTasks.filter(inWin) : lists.length ? await read(lists.map((id) => ["list_ids[]", id])) : [];
  // known + since: the same period read before, and only what changed after `since` is asked for (a few requests
  // instead of a hundred). A changed task leaves the kept numbers and comes back as it is now, if it still belongs.
  // What this can't see (a deleted task, one taken off a person) is corrected by the next complete read.
  if (known && since) {
    const a = ids.length ? await read(ids.map((id) => ["assignees[]", id])) : [], b = lists.length ? await read(lists.map((id) => ["list_ids[]", id])) : [];
    const now = [...new Map(a.concat(b).map((t) => [t.id, t])).values()].filter(inWin), inList = new Set(b.map((t) => t.id));
    tasks = tasks.filter((t) => !touched.has(t.id)).concat(now.filter((t) => t.who.some((u) => ids.includes(u))));
    projTasks = projTasks.filter((t) => !touched.has(t.id)).concat(now.filter((t) => inList.has(t.id) || lists.includes(t.list)));
  }
  let tracked = null; const extra = {}, spent = {}; // spent: { taskId: { uid: ms } } in the window
  if (ids.length) {
    // A past period is read up to two weeks on: who still worked on a shared task after its week, and who had finished.
    const till = Math.max(toTs, Math.min(Date.now(), toTs + 14 * 864e5)), lastOn = {};
    const params = [["start_date", String(fromTs)], ["end_date", String(till)]];
    let j = null;
    try { j = await cuFetchTimeEntries(tk, teamId, params, ids); } catch (e) { if (e.status === 401 || e.status === 429) throw e; }
    const selfOnly = ids.length === 1 && ids[0] === String(selfId);
    if (j && (j.__scoped || selfOnly)) {
      tracked = {};
      for (const e of Array.isArray(j.data) ? j.data : []) {
        const uid = String((e.user && e.user.id) != null ? e.user.id : "");
        const dur = Number(e.duration) || 0;
        if (!ids.includes(uid) || dur <= 0) continue;
        const at = Number(e.start) || 0, tid = e.task && e.task.id;
        if (at <= toTs) tracked[uid] = (tracked[uid] || 0) + dur;
        if (at <= toTs && EXTRA_TASK_NAME_RE.test((e.task && e.task.name) || "")) extra[uid] = (extra[uid] || 0) + dur;
        if (tid && at <= toTs) { const m = spent[tid] = spent[tid] || {}; m[uid] = (m[uid] || 0) + dur; }
        if (tid) { const m = lastOn[tid] = lastOn[tid] || {}; m[uid] = Math.max(m[uid] || 0, at); }
      }
      // Closed after its due day by one of several people: each one's own last day on it (a person's "on time" uses it).
      for (const t of tasks.concat(projTasks)) if (t.done && t.who.length > 1 && t.due && t.closed > t.due && t.closed <= till && lastOn[t.id]) {
        t.last = { ...lastOn[t.id] };
        for (const u of t.who) if (ids.includes(u) && !t.last[u]) t.last[u] = 0; // on the task, but none of its time is theirs
      }
    }
  }
  return { tasks, projTasks, tracked, extra, spent, pics };
}

// Insights > Teams, a person's Tracked card: their time entries in a window, one by one (a timer left running shows here).
export async function fetchPersonTime(token, adminToken, teamId, userId, fromTs, toTs, selfId) {
  const uid = String(userId), self = uid === String(selfId);
  const j = await cuFetchTimeEntries(!self && adminToken ? adminToken : token, teamId, [["start_date", String(fromTs)], ["end_date", String(toTs)]], [uid]);
  if (!j || !(j.__scoped || self)) throw new Error("ClickUp shows another person's single time entries only to a workspace admin. Their total is in the Tracked card.");
  return (Array.isArray(j.data) ? j.data : []).filter((e) => String((e.user && e.user.id) != null ? e.user.id : "") === uid && Number(e.duration) > 0)
    .map((e) => ({ start: Number(e.start) || 0, end: Number(e.end) || (Number(e.start) || 0) + Number(e.duration), ms: Number(e.duration), taskId: e.task && e.task.id ? String(e.task.id) : "", name: String((e.task && e.task.name) || e.description || "") }));
}

// Insights > Performance: tracked time per day per task AND the task names,
// from ONE time-entries request (each entry carries its task's name), so the
// charts can list what's behind every bar without another read.
export async function fetchTrackedHistory(token, teamId, fromTs, toTs, userId) {
  const params = [["start_date", String(fromTs)], ["end_date", String(toTs)]];
  const scope = userId != null ? [String(userId)] : [];
  const j = await cuFetchTimeEntries(token, teamId, params, scope);
  const entries = (j && Array.isArray(j.data)) ? j.data : [];
  const byDay = {}, names = {};
  for (const e of entries) {
    if (scope.length) {
      const uid = (e.user && e.user.id != null) ? String(e.user.id) : (e.assignee && e.assignee.id != null) ? String(e.assignee.id) : "";
      if (!uid || uid !== scope[0]) continue;
    }
    const tid = e.task && e.task.id;
    const dur = Number(e.duration) || 0;
    if (!tid || dur <= 0) continue;
    const d = new Date(Number(e.start) || 0);
    const day = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    const m = byDay[day] || (byDay[day] = {});
    m[tid] = (m[tid] || 0) + dur;
    if (e.task.name && !names[tid]) names[tid] = String(e.task.name).slice(0, 200);
  }
  return { byDay, names };
}

// All calendar days (normalized to their 00:00 start) between two easy dates.
function dayStartsInRange(fromTs, toTs) {
  const out = [];
  const start = new Date(fromTs);
  start.setHours(0, 0, 0, 0);
  const end = new Date(toTs);
  end.setHours(23, 59, 59, 999);
  const cur = new Date(start.getTime());
  while (cur.getTime() <= end.getTime()) {
    out.push(cur.getTime());
    cur.setDate(cur.getDate() + 1);
  }
  return out;
}

// Which calendar days between start and due had ZERO tracked minutes, using the
// full week's per-day time map (from fetchTimeEntriesByDayTask). Used by the
// "exclude untracked days" extended-task strategy when building the weekly total.
function zeroTrackedDaysFromMap(taskId, startDateMs, dueDateMs, byDayTask) {
  const out = [];
  for (const ts of dayStartsInRange(Math.min(startDateMs, dueDateMs), Math.max(startDateMs, dueDateMs))) {
    const dayTime = byDayTask.get(ts);
    const spent = (dayTime && dayTime.get(taskId)) || 0;
    if (spent <= 0) out.push(ts);
  }
  return out;
}

// Fetch a deadline task's contribution to today's estimate. The task's total
// estimate is divided by 5 (WEEKDAY_COUNT) for Mon-Fri; Saturday/Sunday = 0.
// The tracked time is TODAY-ONLY (from the time-entries map passed in), so it
// does not include time tracked on previous days.
export async function fetchDeadlineTaskEstimate({ token, teamId, taskUrl, todayByTask, now = Date.now(), taskCache }) {
  const taskId = parseTaskIdFromUrl(taskUrl);
  if (!taskId) return { error: "invalid-url", taskUrl };
  try {
    const task = await getTaskCached(token, taskId, taskCache);
    if (!task) return { error: "task-unavailable", taskUrl };
    const weekday = isWeekday(now);
    const dayEstimateMs = weekday ? Math.round(task.estimateMs / WEEKDAY_COUNT) : 0;
    // Today-only tracked time, from the pre-fetched team time-entries map.
    // Falls back to the task's cumulative spent only when no time-entries map
    // is available (e.g. older callers) or the API didn't return an entry.
    let spentMs = (todayByTask instanceof Map && todayByTask.has(task.id) && todayByTask.get(task.id) > 0)
      ? todayByTask.get(task.id)
      : 0;
    if (!(todayByTask instanceof Map) && teamId) {
      spentMs = await fetchTimeEntriesForTaskToday(token, teamId, task.id, now);
    }
    return {
      taskId: task.id,
      name: task.name,
      totalEstimateMs: task.estimateMs,
      dayEstimateMs,
      dueDateMs: task.dueDateMs || null,
      spentMs,
      spentToday: true,
      hasEstimate: task.hasEstimate,
      isWeekday: weekday,
      dayOfWeek: dayOfWeek(now),
      assignees: task.assignees || [],
      url: task.url,
      status: task.status,
      priority: task.priority || "",
      done: isTaskDone(task),
      container: task.container,
    };
  } catch (e) {
    return { error: String(e && e.message ? e.message : e), taskUrl };
  }
}

// ---------- EXTENDED / multi-day tasks ----------
// Some tasks span many days (a "start" and a "due" date). Instead of counting
// the FULL estimate on the due day, we spread it across the working days between
// start and due. This avoids double-counting the whole estimate on a single day
// when the task legitimately occupies a whole week.
//
// Two division strategies (user toggle, defaults to `days` = exclude OFF):
//   • days  : spread equally across the WORKING days (Mon-Fri) inside the span.
//             A Mon→Fri task = estimate ÷ 5 and EVERY one of those weekdays
//             shows 1/5 of the estimate - regardless of how many days have
//             passed. The "up to today" total simply sums the days shown so far.
//   • excl0 : skip weekdays with 0 tracked minutes and re-divide the estimate
//             onto the remaining (tracked) days.
// Weekends NEVER count as days. A task with a DUE date but no START date is a
// single-day task: its whole estimate sits on the due date. Same-day dates (a
// daily-recurring occurrence) keep the historical weekly ÷5 rule.
// Returns a byDay Map<dayStartMs, share> plus the divisor info for display.
export function splitEstimateAcrossDays({ estimateMs, startDateMs, dueDateMs, mode = "days", excludedDays = [], singleDay = false }) {
  const empty = () => ({ totalDays: 0, divisor: 0, dayEstimateMs: 0, skippedDays: 0, byDay: new Map() });
  if (!estimateMs || estimateMs <= 0) return empty();
  const tStart = Number(startDateMs) || 0;
  const tDue = Number(dueDateMs) || 0;
  if (!tStart && !tDue) {
    // No date info at all → historical weekly rule (÷ weekdays).
    return { totalDays: 5, divisor: 5, dayEstimateMs: Math.round(estimateMs / 5), skippedDays: 0, byDay: new Map() };
  }
  const effStart = tStart || tDue;
  const effDue = tDue || tStart;
  const single = singleDay || effDue <= effStart;
  // Calendar days from the start day to the due day, whatever the times; weekends never count.
  const days = single ? [new Date(effStart).setHours(0, 0, 0, 0)] : dayStartsInRange(effStart, effDue).filter(isWeekday);
  // A span with no working day in it (e.g. Saturday -> Sunday): its due day, so it isn't lost.
  if (!days.length) days.push(new Date(effDue).setHours(0, 0, 0, 0));
  const excluded = new Set((excludedDays || []).map((d) => new Date(d).setHours(0, 0, 0, 0)));
  const totalDays = days.length;
  let divisor = totalDays;
  let fallbackAll = false;
  let skippedDays = 0;
  if (mode === "excl0") {
    divisor = days.filter((ts) => !excluded.has(ts)).length;
    if (divisor === 0 && totalDays > 1) {
      // A real multi-day span where EVERY day is untracked: fall back to a plain
      // all-days split (div-by-zero guard) instead of wiping out the task.
      divisor = totalDays;
      fallbackAll = true;
    }
    skippedDays = fallbackAll ? 0 : totalDays - divisor;
  }
  const share = divisor > 0 ? Math.round(estimateMs / divisor) : 0;
  const byDay = new Map();
  for (const ts of days) {
    if (mode === "excl0" && !fallbackAll && excluded.has(ts)) continue; // excluded/untracked days → 0
    byDay.set(ts, share);
  }
  return { totalDays, divisor, dayEstimateMs: share, skippedDays, byDay };
}

// Fetch an EXTENDED task's per-day estimate contribution for a given `now`
// (defaults to today). The task is fetched by URL; its estimate is spread across
// the WORKING days inside the start..due span using the chosen `mode`. A task
// with only a DUE date is treated as a single-day task (its whole estimate sits
// on the due date). In "excl0" mode, 0-tracked weekdays are skipped (their
// share is re-spread onto the tracked days), which needs a real per-day tracked
// map - one is fetched for the task's span when the caller didn't supply it.
// Returns the same shape as fetchDeadlineTaskEstimate, plus date info.
export async function fetchExtendedTaskEstimate({ token, teamId, taskUrl, todayByTask, byDayTracked, now = Date.now(), mode = "days", taskCache, userScope }) {
  const taskId = parseTaskIdFromUrl(taskUrl);
  if (!taskId) return { error: "invalid-url", taskUrl };
  try {
    const task = await getTaskCached(token, taskId, taskCache);
    if (!task) return { error: "task-unavailable", taskUrl };
    const tStart = Number(task.startDateMs) || 0;
    const tDue = Number(task.dueDateMs) || 0;
    if (!tStart && !tDue) {
      // No date span at all → the plain weekly ÷5 deadline task.
      return await fetchDeadlineTaskEstimate({ token, teamId, taskUrl, todayByTask, now, taskCache });
    }
    const singleBound = (!!tStart !== !!tDue);
    if (mode === "excl0" && !(byDayTracked instanceof Map)) {
      // Fetch the span's per-day tracked map so 0m days can be excluded properly
      // (a today-only map can't tell us about the other days in the span).
      try {
        byDayTracked = await fetchTimeEntriesByDayTask(token, teamId, tStart || tDue, tDue || tStart, userScope);
      } catch (e) {
        byDayTracked = new Map();
      }
    }
    const excluded = mode === "excl0"
      ? zeroTrackedDaysFromMap(task.id, tStart || tDue, tDue || tStart, byDayTracked)
      : [];
    const split = splitEstimateAcrossDays({
      estimateMs: task.estimateMs,
      startDateMs: tStart,
      dueDateMs: tDue,
      mode,
      excludedDays: excluded,
      singleDay: singleBound,
    });
    // Today-only tracked time (from the map, else the task's cumulative spent).
    let spentMs = (todayByTask instanceof Map && todayByTask.has(task.id) && todayByTask.get(task.id) > 0)
      ? todayByTask.get(task.id)
      : 0;
    if (!(todayByTask instanceof Map) && teamId) {
      spentMs = await fetchTimeEntriesForTaskToday(token, teamId, task.id, now, userScope);
    }
    const nowDay = new Date(now).setHours(0, 0, 0, 0);
    return {
      taskId: task.id,
      name: task.name,
      totalEstimateMs: task.estimateMs,
      dayEstimateMs: split.byDay.get(nowDay) || 0,
      divisor: split.divisor,
      totalDays: split.totalDays,
      skippedDays: split.skippedDays,
      startDateMs: (tStart || tDue) || null,
      dueDateMs: (tDue || tStart) || null,
      spentMs,
      spentToday: true,
      hasEstimate: task.hasEstimate,
      isWeekday: isWeekday(now),
      dayOfWeek: dayOfWeek(now),
      assignees: task.assignees || [],
      url: task.url,
      status: task.status,
      priority: task.priority || "",
      done: isTaskDone(task),
      container: task.container,
    };
  } catch (e) {
    return { error: String(e && e.message ? e.message : e), taskUrl };
  }
}

// The recurring "Extra(s) Task(s)" is a WEEKLY ALLOWANCE, not a one-off job: the
// same bucket of hours comes back every week, so every weekday owns
// estimate / 5 - including weekdays OUTSIDE the dates of the occurrence we
// happened to find. ClickUp rolls a recurring task forward one occurrence at a
// time, so while you are looking at next Monday the only copy that exists is
// still dated to this week, and reading the share straight out of its own span
// returned 0 (the "Extra Tasks" row missing from Due tomorrow / next week).
// Deliberately limited to the Extra Task by name: a one-off task you configured
// by URL must stay inside its own start-to-due span.
// The Extra Task is a weekly budget of hours, not a fixed slice per day: what a
// day ahead gets is what is LEFT of it, shared by the working days left - a heavy
// Monday leaves less for Thursday and Friday (it used to stay 1h 24m a day after
// 5h 18m of 7h was used). Today gets its part of what was left this morning; the
// days after today share what remains once today is counted (today's part, or
// what today has already used if that's more). Days before today aren't set here.
// days: the occurrence's working days (ms, midnight); spentBefore: used before today.
// ClickUp setup › "Split my Extra Task evenly": every working day keeps the plain
// estimate / 5 (7h -> 1h 24m) instead of the weekly-budget share above.
let extraEven = false;
export function setExtraEvenSplit(on) { extraEven = !!on; }
// Days not worked (holidays, my leave, possible holidays - set by the background): the Extra Task has no hours there,
// the working days of its week share them.
let extraOff = () => false;
export function setExtraDayOff(fn) { extraOff = fn; }
// shares: Map(day -> ms) of one occurrence -> the same total on its working days only.
export function extraOffDays(shares) {
  const off = [...shares.keys()].filter((ts) => extraOff(ts)), n = shares.size - off.length;
  for (const ts of off) shares.delete(ts);
  if (off.length && n) for (const [ts, v] of shares) shares.set(ts, Math.round((v * (n + off.length)) / n));
  return shares;
}
// One day of it: the plain share, raised for the days off in its span (its week when it has no span).
function extraOffShare(task, day, base) {
  if (extraOff(day)) return 0;
  const s = Number(task.startDateMs) || 0, e = Number(task.dueDateMs) || 0, mon = new Date(day); mon.setDate(mon.getDate() - ((mon.getDay() + 6) % 7));
  const span = (s && e > s ? dayStartsInRange(s, e) : dayStartsInRange(mon.getTime(), new Date(mon).setDate(mon.getDate() + 4))).filter(isWeekday), n = span.filter((ts) => !extraOff(ts)).length;
  return n && n < span.length ? Math.round((base * span.length) / n) : base;
}
export function extraLeftShares(days, estimateMs, spentBefore, spentToday, today) {
  const out = new Map();
  const live = [...new Set(days || [])].filter((d) => d >= today).sort((a, b) => a - b);
  if (!live.length) return out;
  const left = Math.max(0, (Number(estimateMs) || 0) - Math.max(0, Number(spentBefore) || 0));
  const hasToday = live[0] === today;
  const todayShare = hasToday ? left / live.length : 0;
  const min = (ms) => Math.round(ms / 60000) * 60000;
  if (hasToday) out.set(today, min(todayShare));
  const rest = hasToday ? live.slice(1) : live;
  const after = Math.max(0, left - (hasToday ? Math.max(todayShare, Number(spentToday) || 0) : 0));
  for (const d of rest) out.set(d, min(after / rest.length));
  return out;
}
// The working days of an Extra Task occurrence from today on: today .. its due day
// (or this week's Friday when it has none / it's already past).
function extraDaysLeft(task, today) {
  // From today - or the occurrence's own start when that's later (next week's copy).
  const startDay = Number(task && task.startDateMs) ? new Date(Number(task.startDateMs)).setHours(0, 0, 0, 0) : 0;
  const from = Math.max(today, startDay);
  const fri = new Date(from); fri.setDate(fri.getDate() + ((5 - fri.getDay() + 7) % 7)); fri.setHours(0, 0, 0, 0);
  const dueDay = Number(task && task.dueDateMs) ? new Date(Number(task.dueDateMs)).setHours(0, 0, 0, 0) : 0;
  const end = dueDay >= from ? dueDay : fri.getTime();
  const out = [];
  for (let d = new Date(from), i = 0; d.getTime() <= end && i < 14; d.setDate(d.getDate() + 1), i++) if (isWeekday(d.getTime()) && !extraOff(d.getTime())) out.push(new Date(d).setHours(0, 0, 0, 0));
  return out;
}
// One day's Extra Task share with what's already used taken off (see
// extraLeftShares). base: the plain share; spentToday: today's tracked time if known.
// spentToday: today's tracked time, or null when it isn't known (then what's left
// after everything tracked is shared evenly by the days left, today included).
function extraShareLeft(task, dayTs, base, spentToday) {
  if (!task || !EXTRA_TASK_NAME_RE.test(task.name || "") || task.done || isTaskDone(task) || !(Number(base) > 0)) return base;
  const today = new Date().setHours(0, 0, 0, 0), day = new Date(dayTs).setHours(0, 0, 0, 0);
  base = extraOffShare(task, day, base);
  if (extraEven || !base || day < today) return base;
  const days = extraDaysLeft(task, today);
  if (spentToday == null) {
    if (!days.includes(day)) return base;
    const left = Math.max(0, (Number(task.estimateMs) || 0) - (Number(task.spentMs) || 0));
    return Math.round(left / days.length / 60000) * 60000;
  }
  const tToday = Math.max(0, Number(spentToday) || 0);
  const before = Math.max(0, (Number(task.spentMs) || 0) - tToday);
  const left = extraLeftShares(days, task.estimateMs, before, tToday, today);
  return left.has(day) ? left.get(day) : base;
}
function extraTaskWeekdayShare(task, dayTs) {
  if (!task || !EXTRA_TASK_NAME_RE.test(task.name || "")) return 0;
  if (!isWeekday(dayTs)) return 0;
  // Never lend future hours to a FINISHED occurrence - that is exactly what made
  // last week's completed task show 1h 24m against tomorrow. Now that discovery
  // picks the occurrence covering the day, this net is only for the gap before
  // ClickUp creates the next one, and showing nothing there is the honest answer.
  if (task.done || isTaskDone(task)) return 0;
  // Only AFTER this occurrence (the gap before ClickUp makes the next one), never
  // before it starts: an Extra Task moved to next week (a holiday week, say) owns
  // nothing this week - it used to show 1h 24m a day for a week with none.
  const st = Number(task.startDateMs) || Number(task.dueDateMs) || 0;
  if (st && dayTs < new Date(st).setHours(0, 0, 0, 0)) return 0;
  const total = Number(task.estimateMs) || 0;
  return total > 0 ? Math.round(total / WEEKDAY_COUNT) : 0;
}

// Given an array of taskUrl strings (which may be a mix plain deadline/weekly
// tasks AND extended multi-day tasks), fetch each and compute the per-day
// estimate for `now`, respecting the configured `mode`.
export async function fetchConfiguredTasks({ token, teamId, taskUrls = [], todayByTask, now = Date.now(), extendedMode = "days", taskCache, userScope }) {
  const out = [];
  for (const url of taskUrls) {
    const taskId = parseTaskIdFromUrl(url);
    if (!taskId) {
      out.push({ error: "invalid-url", taskUrl: url });
      continue;
    }
    // Pre-fetch the task so we can tell whether it's extended (has date range).
    let task;
    try {
      task = await getTaskCached(token, taskId, taskCache);
    } catch (e) {
      out.push({ error: String(e && e.message ? e.message : e), taskUrl: url });
      continue;
    }
    // The task fetch may resolve to null (deleted / archived / no access) without
    // throwing - skip it so one dead URL can't sink the whole refresh.
    if (!task) {
      out.push({ error: "task-unavailable", taskUrl: url });
      continue;
    }
    // A task is "scaled" (divided by its span's working days) when it has a real
    // multi-day start→due range OR only a single bound (due-only = single day).
    const tStart = Number(task.startDateMs) || 0;
    const tDue = Number(task.dueDateMs) || 0;
    const scaled = !!(tStart && tDue && tDue > tStart) || (!!tStart !== !!tDue);
    const est = scaled
      ? await fetchExtendedTaskEstimate({ token, teamId, taskUrl: url, todayByTask, now, mode: extendedMode, taskCache, userScope })
      : await fetchDeadlineTaskEstimate({ token, teamId, taskUrl: url, todayByTask, now, taskCache });
    // A weekday outside this occurrence's own span still owns the Extra Task's
    // share (see extraTaskWeekdayShare); a one-off configured task gets nothing.
    if (est && !est.error && !(Number(est.dayEstimateMs) > 0)) {
      const share = extraTaskWeekdayShare(task, now);
      if (share > 0) { est.dayEstimateMs = share; est.isWeekday = true; }
    }
    // The Extra Task: today's part of what is left of the week's hours.
    if (est && !est.error && Number(est.dayEstimateMs) > 0) est.dayEstimateMs = extraShareLeft(task, now, est.dayEstimateMs, est.spentMs);
    out.push(est);
  }
  return out;
}

// Accumulate a "weekly" summary across Mon→Fri of the current week. Unlike the
// old version (which only counted the by-URL configured tasks), this also fetches
// the tasks due EACH weekday (assigned to the user) and sums their whole estimate
// + that day's tracked time, plus the configured task(s)' per-day share. It
// returns BOTH the Mon→today and Mon→Friday aggregates so the popup's ToToday /
// ToFriday toggle flips instantly with no extra network calls.
//
//   today  = { estimateMs, spentMs, fromTs, toTs, count } (Mon → today)
//   friday = { estimateMs, spentMs, fromTs, toTs, count } (Mon → Fri, full week)
// A task's estimate on day `ts`, by the rule Due today uses (fetchTodayEstimate):
// a multi-day (start -> due) or single-bound task counts that day's share; any
// other task its whole estimate.
function dayEstimateOf(t, ts, mode, byDayTask) {
  const full = Number(t && t.time_estimate) || 0;
  const tStart = Number(t && t.start_date) || 0, tDue = Number(t && t.due_date) || 0;
  const scaled = !!(tStart || tDue) && (!!(tStart && tDue && tDue > tStart) || (!!tStart !== !!tDue));
  if (!scaled) return full;
  const excluded = mode === "excl0" ? zeroTrackedDaysFromMap(t.id, tStart || tDue, tDue || tStart, byDayTask || new Map()) : [];
  const split = splitEstimateAcrossDays({ estimateMs: full, startDateMs: tStart, dueDateMs: tDue, mode, excludedDays: excluded, singleDay: !!tStart !== !!tDue });
  return split.byDay.get(new Date(ts).setHours(0, 0, 0, 0)) || 0;
}

// The week's TODAY column = exactly what Due today shows (fetchTodayEstimate's
// result, refreshed every few minutes): its estimate (with subtasks of today's
// tasks and the configured share), its tracked time (with the running timer) and
// its rows. The week itself is only rebuilt every ~30 minutes, so without this
// the two cards disagreed on the same day. Re-sums the To today / To Friday totals.
export function weeklyWithToday(weekly, today, now = Date.now()) {
  if (!weekly || !Array.isArray(weekly.perDay) || !weekly.perDay.length || !today || !weekly.today || !weekly.friday) return weekly;
  const ts = new Date(now).setHours(0, 0, 0, 0);
  const i = weekly.perDay.findIndex((p) => p && p.ts === ts);
  if (i < 0) return weekly; // a weekend day: not in the Mon-Fri week
  const rows = (Array.isArray(today.tasks) ? today.tasks : []).map((t) => ({ ...t, type: "due" }))
    .concat((Array.isArray(today.deadlineTasks) ? today.deadlineTasks : []).filter((d) => d && d.id).map((d) => ({
      id: d.id, name: d.name || "(configured task)", url: d.url || "", estimateMs: Number(d.dayEstimateMs) || 0, spentMs: Number(d.spentMs) || 0,
      done: !!d.done, status: d.status || "", priority: d.priority || "", type: EXTRA_TASK_NAME_RE.test(d.name || "") ? "extra" : "cfg", container: d.container,
    })));
  const perDay = weekly.perDay.slice();
  perDay[i] = { ...perDay[i], estimateMs: Number(today.estimateMs) || 0, spentMs: Number(today.spentMs) || 0, tasks: rows,
    trackedTasks: (Array.isArray(today.trackedTasks) ? today.trackedTasks : []).slice(), live: true };
  const sum = (arr) => arr.reduce((a, p) => ({ estimateMs: a.estimateMs + (Number(p.estimateMs) || 0), spentMs: a.spentMs + (Number(p.spentMs) || 0) }), { estimateMs: 0, spentMs: 0 });
  const upTo = perDay.filter((p) => p.ts <= ts);
  return { ...weekly, perDay, today: { ...weekly.today, ...sum(upTo) }, friday: { ...weekly.friday, ...sum(perDay) } };
}

export async function fetchWeeklySummary({ token, teamId, userId, taskUrls = [], fromTs, toTs, extendedMode = "days", now = Date.now(), taskCache, assigneeIds, spread = false }) {
  const MS = 86400000;
  const monday = new Date(fromTs);
  monday.setHours(0, 0, 0, 0);
  const friEnd = new Date(toTs);
  friEnd.setHours(23, 59, 59, 999);

  // Every day of the range (the Due this week filter's Sunday -> Saturday), so a
  // task due on a weekend is never missed. The working days (Mon-Fri) are the
  // ones that carry the configured shares and the daily target.
  const days = [];
  const weekdays = [];
  const cur = new Date(monday.getTime());
  while (cur.getTime() <= friEnd.getTime()) {
    days.push(cur.getTime());
    if (isWeekday(cur.getTime())) weekdays.push(cur.getTime());
    cur.setDate(cur.getDate() + 1);
  }
  if (!weekdays.length) {
    return { perDay: [], today: null, friday: null, fromTs: monday.getTime(), toTs: friEnd.getTime() };
  }

  // One call for tracked-time across the whole week, bucketed by day → task, and
  // scoped to the requested users (defaults to the signed-in user) so a
  // department/single-user view never counts the whole team's hours.
  const scopeUsers = (Array.isArray(assigneeIds) && assigneeIds.length)
    ? assigneeIds.map(String)
    : (userId != null ? [String(userId)] : []);
  // A failed read throws: callers keep the last good week instead of showing 0h.
  const byDayTask = await fetchTimeEntriesByDayTask(token, teamId, days[0], days[days.length - 1] + (MS - 1), scopeUsers);

  // Pre-fetch the configured (by-URL) tasks once and compute each one's per-day
  // contribution for every weekday of the current week, stored as a day→share map.
  //
  //   • A task with a genuine multi-day start→due range is an EXTENDED task: its
  //     estimate is spread across the weekdays inside that range.
  //   • A task with NO range (or a same-day range - e.g. ClickUp's rolling daily
  //     recurring occurrence, which only shows today's dates) contributes its
  //     estimate ÷ weekday-count EVERY weekday. That's the daily-extra rule:
  //     a 7h weekly task = 1h24m per weekday (Mon→Fri).
  const weekdayCount = Math.max(weekdays.length, 1);
  const configs = [];
  for (const url of Array.isArray(taskUrls) ? taskUrls : []) {
    const taskId = parseTaskIdFromUrl(url);
    if (!taskId) continue;
    try {
      const task = await getTaskCached(token, taskId, taskCache);
      const byDay = new Map();
      const tStart = Number(task.startDateMs) || 0;
      const tDue = Number(task.dueDateMs) || 0;
      // Scaled = real multi-day start→due range, or single-bound (due-only =>
      // its whole estimate sits on the due date). Equal/same-day dates (a daily
      // recurring occurrence) are NOT scaled → plain weekly ÷ weekday-count.
      const scaled = !!(tStart && tDue && tDue > tStart) || (!!tStart !== !!tDue);
      if (scaled) {
        const excluded = extendedMode === "excl0"
          ? zeroTrackedDaysFromMap(task.id, tStart || tDue, tDue || tStart, byDayTask)
          : [];
        const split = splitEstimateAcrossDays({
          estimateMs: task.estimateMs,
          startDateMs: tStart,
          dueDateMs: tDue,
          mode: extendedMode,
          excludedDays: excluded,
          singleDay: !!tStart !== !!tDue,
        });
        for (const ts of weekdays) {
          const share = split.byDay.get(ts);
          const eff = share != null ? share : extraTaskWeekdayShare(task, ts);
          if (eff) byDay.set(ts, eff);
        }
      } else {
        // Daily/recurring task → its weekly estimate spread over the weekdays.
        const share = Math.round(((Number(task.estimateMs) || 0) * 100) / weekdayCount) / 100;
        for (const ts of weekdays) byDay.set(ts, share);
      }
      configs.push({ estimateMs: Number(task.estimateMs) || 0, taskId: task.id, name: task.name || "", url: taskUrlFor(task.id), byDay, done: isTaskDone(task), status: task.status || "", priority: task.priority || "", container: task.container });
    } catch (e) {
      // A bad URL shouldn't sink the whole week; skip it.
    }
  }

  // Every task of the week up front: due on each day, plus - in spread mode -
  // started tasks due in the next two weeks, which count their share on the days
  // of this week they cover.
  //
  // ONE call for the whole week, not one per day. getTasksDueToday was called in
  // a loop over the days (up to 7 calls, each paginated up to MAX_PAGES) and it
  // is the same request as getTasksDueBetween with narrower bounds - so a
  // Sun→Sat week cost up to 7 x 20 = 140 requests for data a single paginated
  // call already covers. The bounds are the outer edges of the week (days[0] and
  // the last day, 23:59:59.999) and every day in between is inside them, so the
  // returned set is identical. Each day's rows are then picked out by due date
  // below (the `dueDayOf(t) === ts` test in the per-day loop), exactly as before.
  const weekFrom = days[0];
  const weekTo = days[days.length - 1] + (MS - 1);
  const weekFetched = await getTasksDueBetween(token, teamId, userId, weekFrom, weekTo);
  const dueDayOf = (t) => (Number(t.due_date) ? new Date(Number(t.due_date)).setHours(0, 0, 0, 0) : 0);
  let laterTasks = [];
  if (spread) {
    try { laterTasks = await getTasksDueBetween(token, teamId, userId, friEnd.getTime() + 1, friEnd.getTime() + SPAN_HORIZON_DAYS * MS); } catch (e) { laterTasks = []; }
  }
  const weekTasks = new Map();
  for (const t of weekFetched) if (t && t.id != null && !weekTasks.has(String(t.id))) weekTasks.set(String(t.id), t);
  for (const t of laterTasks) if (t && t.id != null && isSpread(t) && !weekTasks.has(String(t.id))) weekTasks.set(String(t.id), t);

  const perDay = [];
  let extraTask = null; // the auto-detected "Extra(s) Task(s)" (by name) - if found
  for (const ts of days) {
    const dayTime = byDayTask.get(ts) || new Map();
    const dayTasks = [];
    for (const t of weekTasks.values()) {
      if (dueDayOf(t) === ts) dayTasks.push(t);
      else if (spread && isSpread(t) && !EXTRA_TASK_NAME_RE.test(t.name || "") && dayEstimateOf(t, ts, extendedMode, byDayTask) > 0) dayTasks.push(t);
    }
    const dayRows = [];
    const dueIds = new Set();
    let dayEst = 0;
    for (const t of dayTasks) {
      const isExtraName = EXTRA_TASK_NAME_RE.test(t.name || "");
      if (!extraTask && isExtraName) {
        extraTask = {
          id: t.id,
          estimateMs: Number(t.time_estimate) || 0,
          name: t.name || "",
          url: taskUrlFor(t.id),
          startDateMs: Number(t.start_date) || 0,
          dueDateMs: Number(t.due_date) || 0,
          done: isTaskDone(t),
        };
      }
      // Any recurring occurrence of "Extra(s) Task(s)" is dropped from the raw
      // due-day rows; the single discovered extra is spread across the week below.
      if (isExtraName) continue;
      dueIds.add(t.id);
      // By due date: the whole estimate on its due day. Spread: this day's share.
      const est = spread ? dayEstimateOf(t, ts, extendedMode, byDayTask) : (Number(t.time_estimate) || 0);
      const sp = dayTime.get(t.id) || 0;
      const paused = isPausedTask(t);
      dayEst += countedEst(est, sp, paused);
      dayRows.push({ paused, id: t.id, name: t.name || "(untitled task)", url: taskUrlFor(t.id), estimateMs: est, totalEstimateMs: Number(t.time_estimate) || 0, totalSpentMs: Number(t.time_spent) || 0, dueDateMs: Number(t.due_date) || null, spentMs: sp, done: isTaskDone(t), doneAt: Number(t.date_done || t.date_closed) || 0, status: (t.status && t.status.status) || "", priority: cuPriorityName(t), type: "due", parentId: t.parent != null ? String(t.parent) : null, assignees: cuRowAssignees(t), container: taskContainer(t) });
    }
    // Configured tasks active on this day (skip the extra and anything already
    // counted in the due list). The auto-detected "Extra(s) Task(s)" is matched
    // BY NAME and always excluded here - it's rendered exactly once per day by
    // the dedicated block below. (A recurring occurrence can carry a different
    // task id than the configured URL's, so an id compare alone would let it
    // render twice.)
    for (const c of configs) {
      if (EXTRA_TASK_NAME_RE.test(c.name || "")) continue;
      if (dueIds.has(c.taskId)) continue;
      const share = c.byDay.get(ts);
      if (!share) continue;
      const spent = dayTime.get(c.taskId) || 0;
      dayEst += share;
      dayRows.push({ id: c.taskId, name: c.name || "(configured task)", url: c.url || "", estimateMs: share, spentMs: spent, done: c.done, status: c.status || "", priority: c.priority || "", type: "cfg", container: c.container });
    }
    // The day's TOTAL tracked time is every entry bucketed to this day - tracked
    // or manually added, on ANY task (due/config/otherwise) - not just the ones
    // listed above. Summing the full day map captures manual minutes on tasks
    // that aren't in the due/config lists.
    let daySpent = 0;
    for (const v of dayTime.values()) daySpent += v;
    // Tasks tracked this day that have NO start AND NO due date (and weren't
    // listed in the rows above). ClickUp won't surface them in the due/config
    // lists because they have no date bound, so surface them as their own
    // "tracked, no dates" section per day. Their minutes are already in daySpent.
    const surfacedIds = new Set(dueIds);
    for (const c of configs) surfacedIds.add(c.taskId);
    const trackedTasks = [];
    for (const [tid, mv] of dayTime) {
      if (!mv || surfacedIds.has(tid)) continue;
      let tt;
      try { tt = await getTaskCached(token, tid, taskCache); } catch (e) { continue; }
      if (!tt) continue;
      if (Number(tt.startDateMs) || 0) continue;
      if (Number(tt.dueDateMs) || 0) continue;
      if (EXTRA_TASK_NAME_RE.test(tt.name || "")) continue;
      trackedTasks.push({ id: tid, name: tt.name || "(untitled task)", url: tt.url || taskUrlFor(tid), estimateMs: Number(tt.estimateMs) || 0, spentMs: mv, done: isTaskDone(tt), status: tt.status || "", priority: tt.priority || "", startDateMs: null, dueDateMs: null, type: "tracked", assignees: tt.assignees || [], container: tt.container });
    }
    perDay.push({ ts, estimateMs: dayEst, spentMs: daySpent, tasks: dayRows, trackedTasks });
  }

  // A parent's estimate that includes its subtasks: own part only, looking for
  // its subtasks across the whole week (they can be due on another day).
  {
    const pool = [];
    for (const p of perDay) for (const t of p.tasks) if (t && t.type === "due") pool.push(t);
    for (const p of perDay) p.estimateMs -= ownShareOfParents(p.tasks.filter((t) => t && t.type === "due"), pool);
  }
  // "Extra(s) Task(s)" - rendered exactly ONCE per day, after perDay is complete.
  // Source of the per-day estimate: the local due-day occurrence (best - reflects
  // the current week) or, if no occurrence is due-today, the configured extra's
  // already-computed byDay shares. Both a multi-day span (start ≠ due) and a
  // same-day / no-range occurrence keep their own spread rule. Because extra-named
  // configs were skipped in the per-day loop above, nothing here duplicates.
  const extraCfg = configs.find((c) => EXTRA_TASK_NAME_RE.test(c.name || ""));
  if (extraTask || extraCfg) {
    const exId = extraTask ? extraTask.id : (extraCfg ? extraCfg.taskId : null);
    const exName = extraTask ? (extraTask.name || "(Extra(s) Task(s))") : (extraCfg ? (extraCfg.name || "(Extra(s) Task(s))") : "(Extra(s) Task(s))");
    const exUrl = extraTask ? (extraTask.url || "") : (extraCfg ? (extraCfg.url || "") : "");
    const extraByDay = new Map();
    if (extraTask) {
      const tStart = extraTask.startDateMs || 0;
      const tDue = extraTask.dueDateMs || 0;
      const scaled = !!(tStart && tDue && tDue > tStart) || (!!tStart !== !!tDue);
      if (scaled) {
        const excluded = extendedMode === "excl0"
          ? zeroTrackedDaysFromMap(extraTask.id, tStart || tDue, tDue || tStart, byDayTask)
          : [];
        const split = splitEstimateAcrossDays({
          estimateMs: extraTask.estimateMs,
          startDateMs: tStart,
          dueDateMs: tDue,
          mode: extendedMode,
          excludedDays: excluded,
          singleDay: !!tStart !== !!tDue,
        });
        // Weekdays outside this occurrence's own span still get the recurring
        // Extra Task's share - same rule as extraTaskWeekdayShare everywhere else.
        for (const p of perDay) {
          const share = split.byDay.has(p.ts) ? split.byDay.get(p.ts) : extraTaskWeekdayShare(extraTask, p.ts);
          if (share) extraByDay.set(p.ts, share);
        }
      } else {
        const share = Math.round(((extraTask.estimateMs || 0) * 100) / weekdayCount) / 100;
        for (const p of perDay) if (isWeekday(p.ts)) extraByDay.set(p.ts, share); // working days only
      }
    } else if (extraCfg) {
      for (const p of perDay) {
        const share = extraCfg.byDay.get(p.ts);
        if (share != null) extraByDay.set(p.ts, share);
      }
    }
    extraOffDays(extraByDay);
    const exDone = extraTask ? !!extraTask.done : !!(extraCfg && extraCfg.done);
    const today0 = new Date().setHours(0, 0, 0, 0);
    if (!exDone && !extraEven && perDay.some((p) => p.ts === today0)) {
      const spentOn = (ts) => (byDayTask.get(ts) && byDayTask.get(ts).get(exId)) || 0;
      const exEst = extraTask ? Number(extraTask.estimateMs) || 0 : (extraCfg && Number(extraCfg.estimateMs)) || [...extraByDay.values()].reduce((a, v) => a + v, 0);
      const days = perDay.filter((p) => (extraByDay.get(p.ts) || 0) > 0).map((p) => p.ts);
      const before = perDay.filter((p) => p.ts < today0).reduce((a, p) => a + spentOn(p.ts), 0);
      for (const [ts, v] of extraLeftShares(days, exEst, before, spentOn(today0), today0)) extraByDay.set(ts, v);
      for (const p of perDay) if (p.ts < today0 && extraByDay.has(p.ts)) extraByDay.set(p.ts, spentOn(p.ts)); // a day gone: what it used
    }
    for (const p of perDay) {
      const share = extraByDay.get(p.ts) || 0;
      const spent = (byDayTask.get(p.ts) && byDayTask.get(p.ts).get(exId)) || 0;
      if (share <= 0 && spent <= 0) continue; // not active this day → skip
      p.estimateMs += share;
      p.tasks.push({ id: exId, name: exName, url: exUrl, estimateMs: share, spentMs: spent, type: "extra" });
    }
  }

  // Safety: whatever the source (a recurring occurrence, a user-configured URL,
  // an auto-discovered one), never surface more than ONE Extra(s) Task(s) row
  // per day. Keep the first; drop any duplicate extra-named rows.
  for (const p of perDay) {
    let seenExtra = false;
    p.tasks = p.tasks.filter((t) => {
      if (!EXTRA_TASK_NAME_RE.test(t.name || "")) return true;
      if (seenExtra) return false;
      seenExtra = true;
      return true;
    });
  }

  // Slice: today's aggregate stops at the current day; friday's is the full week.
  const nowDay = new Date(now);
  nowDay.setHours(0, 0, 0, 0);
  const nowTs = nowDay.getTime();
  const upToNow = perDay.filter((p) => p.ts <= nowTs);
  const sum = (arr) =>
    arr.reduce(
      (a, p) => ({ estimateMs: a.estimateMs + (p.estimateMs || 0), spentMs: a.spentMs + (p.spentMs || 0) }),
      { estimateMs: 0, spentMs: 0 }
    );
  const t = upToNow.length ? upToNow : [perDay[0]];
  const tg = sum(t);
  const fg = sum(perDay);
  const todayTs = t[t.length - 1].ts;
  const fridayTs = perDay[perDay.length - 1].ts;

  return {
    perDay,
    // count = WORKING days (the daily target applies to those, not to a weekend).
    today: { estimateMs: tg.estimateMs, spentMs: tg.spentMs, fromTs: days[0], toTs: todayTs + (MS - 1), count: t.filter((p) => isWeekday(p.ts)).length },
    friday: { estimateMs: fg.estimateMs, spentMs: fg.spentMs, fromTs: days[0], toTs: fridayTs + (MS - 1), count: perDay.filter((p) => isWeekday(p.ts)).length },
    fromTs: days[0],
    toTs: friEnd.getTime(),
  };
}

// The headline number. Sums time_estimate (and time_spent, for context) across
// today's tasks, and reports whether the estimate has reached `targetHours`.
//
// When deadlineTaskUrls is provided, each deadline task's estimate is fetched
// separately and divided by 5 for weekdays, then added to the total.
//
// NOTE on multi-assignee tasks: if the workspace uses *per-assignee* time
// estimates, the filtered-task endpoint returns the task's ROLLED-UP estimate
// (all assignees), not just this user's slice. For solo-assigned tasks (the
// common case for "due today, assigned to me") this is exact.
// Who a task is assigned to, kept small ({ id, username }) on every task row so
// the list can mark multi-person tasks (▶ turns amber and warns on hover; it
// still starts). Same data ClickUp already
// sends with each task: no extra requests.
// Handover marking (Insights > Teams): a task whose client is another team's
// project, while I sit on a team with projects of my own (Global people work
// across every client, so nothing is marked for them). Matches the client the
// same way Insights > Teams matches projects. Returns { team, color, to: [names] }
// (to = that team's people on the task) or null.
// Does a team project ("Zed Home - Fern Duct", "Bolt AU") name this ClickUp
// list/client ("🔥 Fern Air Duct Cleaning SEO - Zed Home", "Bolt Furnishings
// Australia SEO")? Either name inside the other, or every word of the project in
// the name in any order (a word may be the start of a longer one, and a country
// code stands for the country). Keep in step with projectHas in teams.js.
const COUNTRY_CODES = { au: "australia", ie: "ireland", uk: "kingdom", gb: "britain", us: "usa", nz: "zealand", ca: "canada", in: "india", np: "nepal", ae: "uae" };
// strict: leave out "the list name is inside the project" (MockIt AI ~ "Mock It"),
// so a project with a list of its own doesn't also take a shorter one.
export function projectMatchesName(project, name, strict) {
  const low = (s) => String(s || "").toLowerCase();
  // "Agency - Client" (a parent business, then the brand): the brand part alone also counts
  const dash = String(project || "").split(/\s+[-–—]\s+/);
  if (dash.length > 1 && dash[dash.length - 1].trim().length >= 3 && projectMatchesName(dash[dash.length - 1].trim(), name, strict)) return true;
  const p = low(project).replace(/[^a-z0-9]+/g, ""), n = low(name).replace(/[^a-z0-9]+/g, "");
  if (p.length < 2 || !n) return false;
  if (n.includes(p) || (!strict && n.length >= 5 && p.includes(n))) return true;
  const pw = low(project).split(/[^a-z0-9]+/).filter(Boolean), nw = low(name).split(/[^a-z0-9]+/).filter(Boolean);
  return pw.length > 1 && pw.every((w) => nw.some((x) => x === w || x === COUNTRY_CODES[w] || (w.length >= 4 && x.startsWith(w))));
}
// "Mock It AI = Mock It SEO": a project may name its ClickUp list after "=".
export function projectListName(p) { const s = String(p || ""), i = s.indexOf("="); return (i >= 0 ? s.slice(i + 1) : s).trim(); }
export function taskHandover(t, teams, me) {
  me = String(me == null ? "" : me);
  if (!t || !me || !Array.isArray(teams) || !teams.length) return null;
  const c = t.container || {};
  const names = [t.client, c.listName, c.clientField].filter(Boolean);
  const has = (p) => names.some((n) => projectMatchesName(projectListName(p), n));
  const owns = (tm) => (tm.projects || []).some(has);
  const mine = teams.filter((tm) => (tm.members || []).map(String).includes(me));
  if (!mine.some((tm) => (tm.projects || []).length) || mine.some(owns)) return null;
  const owner = teams.find(owns);
  if (!owner) return null;
  const ids = new Set((owner.members || []).map(String));
  const to = (t.assignees || []).filter((a) => a && ids.has(String(a.id))).map((a) => a.username).filter(Boolean);
  return { team: String(owner.name || "another team"), color: /^#[0-9a-f]{3,8}$/i.test(owner.color || "") ? owner.color : "#f59e0b", to };
}
// My own team's client (one of the projects of a team I'm on): rows get .teamOwn so the
// lists show it in green, next to the orange of a previous client (taskHandover).
export function taskTeamOwn(t, teams, me) {
  me = String(me == null ? "" : me);
  if (!t || !me || !Array.isArray(teams) || !teams.length) return null;
  const c = t.container || {};
  const names = [t.client, c.listName, c.clientField].filter(Boolean);
  const has = (p) => names.some((n) => projectMatchesName(projectListName(p), n));
  const own = teams.find((tm) => (tm.members || []).map(String).includes(me) && (tm.projects || []).some(has));
  return own ? { team: String(own.name || "your team") } : null;
}
export function cuRowAssignees(t) {
  return (Array.isArray(t && t.assignees) ? t.assignees : []).map((a) => ({
    id: a && a.id != null ? String(a.id) : "",
    username: (a && (a.username || a.email)) || "",
  }));
}

// A parent task's estimate in ClickUp includes its subtasks' (ClickUp adds them
// up: a 30m parent with 1h + 30m subtasks reads 2h). When those subtasks are
// listed too, each with its own estimate, the day counted that 1h 30m twice -
// "8h 24m estimated" for 6h 54m of work, and the parent read "30m / 2h". So a
// parent whose estimate is at least its listed subtasks' together counts only
// its own part (2h - 1h 30m = 30m); its subtasks count on their own rows. A
// parent estimated for its own part only (smaller than its subtasks') is left
// as it is. rows: the rows to correct; pool: every row the subtasks may be in
// (a whole week, so a subtask due another day is still seen). Returns how much
// came off the counted (not paused) estimate of the rows.
export function ownShareOfParents(rows, pool) {
  const all = Array.isArray(pool) ? pool : rows;
  const kids = new Map(); // parent id -> its listed subtasks
  const seenKid = new Set();
  for (const c of all) {
    if (!c || c.parentId == null || c.id == null || seenKid.has(String(c.id))) continue;
    seenKid.add(String(c.id));
    const k = String(c.parentId);
    if (!kids.has(k)) kids.set(k, []);
    kids.get(k).push(c);
  }
  const estOf = (c) => Number(c.totalEstimateMs != null ? c.totalEstimateMs : c.estimateMs) || 0;
  const spentOf = (c) => Number(c.totalSpentMs != null ? c.totalSpentMs : c.spentMs) || 0;
  let off = 0;
  for (const p of Array.isArray(rows) ? rows : []) {
    if (!p || p.id == null || p.rollupEstimateMs) continue;
    const subs = kids.get(String(p.id)) || [];
    const subEst = subs.reduce((a, c) => a + estOf(c), 0);
    const whole = Number(p.totalEstimateMs != null ? p.totalEstimateMs : p.estimateMs) || 0;
    if (!(subEst > 0) || !(whole > 0) || whole < subEst) continue;
    const own = whole - subEst;
    const est = Number(p.estimateMs) || 0;
    // est can be a share of the whole (a task spread over its days): keep the share.
    const next = est === whole ? own : Math.round((est * own) / whole);
    off += countedEst(est, p.spentMs, p.paused) - countedEst(next, p.spentMs, p.paused);
    p.estimateMs = next;
    p.rollupEstimateMs = whole;
    p.subtasksEstimateMs = subEst;
    // For the "?" next to its time (rollup-help.js): what ClickUp shows, and why.
    p.subtasksSpentMs = subs.reduce((a, c) => a + spentOf(c), 0);
    p.ownSpentAllMs = spentOf(p);
    p.subtasksList = subs.slice(0, 12).map((c) => ({ id: String(c.id), url: c.url || taskUrlFor(c.id), name: String(c.name || ""), estimateMs: estOf(c), spentMs: spentOf(c), done: !!c.done }));
    p.selfUrl = p.url || taskUrlFor(p.id);
  }
  return off;
}
export async function fetchTodayEstimate({ token, teamId, userId, targetHours = 7, deadlineTaskUrls = [], now = Date.now(), extendedMode = "days", taskCache, spread = false }) {
  const rawTasks = await getTasksDueToday(token, teamId, userId, now);
  // Spread mode: started multi-day tasks due LATER count today's share too. They
  // list with their real due date; only today's share is in the estimate.
  if (spread) {
    const { end: todayEnd } = localDayBounds(now);
    const have = new Set(rawTasks.map((t) => String(t.id)));
    let later = [];
    try { later = await getTasksDueBetween(token, teamId, userId, todayEnd + 1, todayEnd + SPAN_HORIZON_DAYS * 86400000); } catch (e) { later = []; }
    for (const t of later) {
      if (!t || have.has(String(t.id)) || !isSpread(t) || Number(t.start_date) > todayEnd || EXTRA_TASK_NAME_RE.test(t.name || "")) continue;
      have.add(String(t.id));
      rawTasks.push({ ...t, _spanning: true });
    }
  }
  // Fetch today's tracked time per task ONCE (time entries API), so both the
  // regular tasks and the deadline tasks report time tracked today - not the
  // cumulative time_spent field (which includes previous days). Scoped to the
  // signed-in user so only their own tracked minutes count.
  const userScope = userId != null ? [String(userId)] : [];
  let todayByTask = new Map();
  // entriesOk: today's time entries were read. An EMPTY map then means nothing
  // tracked yet today (0m) - it used to be read as "couldn't load" and fall back
  // to each task's all-time time_spent, so right after starting the day (refresh
  // at the moment the timer starts) Tracked showed e.g. 5h 48m from earlier days.
  let entriesOk = false;
  try {
    todayByTask = await fetchTodayTimeEntriesByTask(token, teamId, now, userScope);
    entriesOk = true;
    // Fold in the live running timer so tracked time reflects an in-progress
    // timer instead of showing 0 until it's paused. Personal-token scope only.
    await addRunningTimerToTodayMap(token, teamId, todayByTask, now);
  } catch (e) {
    // If the time-entries endpoint fails, fall back to cumulative time_spent - but
    // not when ClickUp is only busy: the last good numbers stay up instead.
    if (e && e.status === 429) throw e;
  }

  let estimateMs = 0;
  let spentMs = 0;
  const tasks = [];
  for (const t of rawTasks) {
    // A due-today occurrence of the daily "Extra(s) Task(s)" carries the WEEKLY
    // estimate in the API - count estimate ÷ 5 (weekdays) so the day matches the
    // daily-extra rule, same as the ÷5 configured group below. Any task with a
    // real multi-day span (start ≠ due) or a due-only bound contributes its
    // per-day share instead (estimate ÷ working days of the span).
    const isExtra = EXTRA_TASK_NAME_RE.test(t.name || "");
    const tStart = Number(t.start_date) || 0;
    const tDue = Number(t.due_date) || 0;
    const hasBound = !!(tStart || tDue);
    const scaled = hasBound && (!!(tStart && tDue && tDue > tStart) || (!!tStart !== !!tDue));
    let est;
    // By due date (default): a task's whole estimate counts on its due date.
    // Spread: a multi-day task counts today's share. The Extra Task keeps its
    // daily share either way.
    if (scaled && (spread || isExtra)) {
      let spanMap = null;
      if (extendedMode === "excl0") {
        try { spanMap = await fetchTimeEntriesByDayTask(token, teamId, tStart || tDue, tDue || tStart, userScope); } catch (e) {}
      }
      const excluded = extendedMode === "excl0"
        ? zeroTrackedDaysFromMap(t.id, tStart || tDue, tDue || tStart, spanMap || new Map())
        : [];
      const split = splitEstimateAcrossDays({
        estimateMs: Number(t.time_estimate) || 0,
        startDateMs: tStart,
        dueDateMs: tDue,
        mode: extendedMode,
        excludedDays: excluded,
        singleDay: !!tStart !== !!tDue,
      });
      est = split.byDay.get(new Date(now).setHours(0, 0, 0, 0)) || 0;
    } else if (isExtra) {
      est = Math.round(((Number(t.time_estimate) || 0) * 100) / 5) / 100;
    } else {
      est = Number(t.time_estimate) || 0;
    }
    if (t._spanning && !(est > 0)) continue; // no share today: not today's work
    const spent = entriesOk ? (todayByTask.get(t.id) || 0) : (Number(t.time_spent) || 0);
    // The Extra Task: today's part of what is left of the week's hours (extraLeftShares).
    if (isExtra && entriesOk) est = extraShareLeft({ name: t.name, done: isTaskDone(t), estimateMs: Number(t.time_estimate) || 0, spentMs: Number(t.time_spent) || 0, startDateMs: tStart, dueDateMs: tDue }, now, est, spent);
    const paused = isPausedTask(t);
    estimateMs += countedEst(est, spent, paused);
    spentMs += spent;
    tasks.push({
      paused,
      id: t.id,
      name: t.name || "(untitled task)",
      estimateMs: est,
      totalEstimateMs: Number(t.time_estimate) || 0, // full task estimate (est may be today's share)
      startDateMs: tStart || null,
      dueDateMs: tDue || null,
      spentMs: spent,
      totalSpentMs: Number(t.time_spent) || 0,
      spentToday: entriesOk,
      status: (t.status && t.status.status) || "",
      priority: cuPriorityName(t),
      done: isTaskDone(t),
      // ClickUp's own completion time, when it gave one. Free - it rides along on
      // the task we already fetched - and it lets "Recently completed" show when
      // a task was really finished rather than when we happened to notice.
      doneAt: Number(t.date_done || t.date_closed) || 0,
      hasEstimate: est > 0,
      // Who this task hangs off, for the "group subtasks" filter - every other
      // view's rows carry it, and without it Due today could not group a
      // subtask that is itself due today (it stayed flat).
      parentId: t.parent != null ? String(t.parent) : null,
      assignees: cuRowAssignees(t),
      container: taskContainer(t),
      url: taskUrlFor(t.id),
      ...(t._spanning ? { spanning: true, extended: true } : {}),
    });
  }

  // Subtasks of due-today parents. ClickUp's due-date filter never returns a
  // subtask that carries no due date of its own (the common case), so a parent's
  // breakdown work is invisible in the Today view. Pull each parent's subtasks
  // explicitly and fold them in RIGHT AFTER their parent: they count toward the
  // day's estimate + tracked total and render as indented rows. Scoped to
  // subtasks assigned to the user (or unassigned) so someone else's subtask can't
  // inflate the day. `seenIds` also blocks re-listing a subtask that is itself
  // due today (already a parent row) and, later, tracked-not-due-today dupes.
  const seenIds = new Set(tasks.map((t) => String(t.id)));
  // Only parents DUE today (a later-due task's undated subtasks aren't today's work).
  const originalParentIds = tasks.filter((t) => !t.spanning).map((t) => t.id);
  const todayFloorMs = new Date(now).setHours(0, 0, 0, 0);
  for (const parentId of originalParentIds) {
    let subs = [];
    try { subs = await getSubtasksOfParent(token, teamId, parentId, userId); } catch (e) { subs = []; }
    if (!subs.length) continue;
    const parentPaused = tasks.some((x) => x.id === parentId && x.paused);
    const subRows = [];
    for (const s of subs) {
      if (seenIds.has(String(s.id))) continue;
      const sStart = Number(s.start_date) || 0;
      const sDue = Number(s.due_date) || 0;
      // A subtask that carries its OWN due date must obey it - only surface it in
      // the "due today" view when that due date actually falls today. ONLY
      // subtasks with NO due date of their own inherit the parent's due-today
      // slot (the common breakdown case, where only the parent is dated). Do NOT
      // mark a skipped subtask "seen" - if it was tracked today it still belongs
      // in the "Tracked · not due today" section built later.
      if (sDue && new Date(sDue).setHours(0, 0, 0, 0) !== todayFloorMs) continue;
      seenIds.add(String(s.id));
      const sScaled = spread && (!!(sStart && sDue && sDue > sStart) || (!!sStart !== !!sDue));
      let sEst;
      if (sScaled) {
        const split = splitEstimateAcrossDays({
          estimateMs: Number(s.time_estimate) || 0,
          startDateMs: sStart,
          dueDateMs: sDue,
          mode: extendedMode,
          singleDay: !!sStart !== !!sDue,
        });
        sEst = split.byDay.get(new Date(now).setHours(0, 0, 0, 0)) || 0;
      } else {
        // Subtasks normally have no dates - their full estimate counts today.
        sEst = Number(s.time_estimate) || 0;
      }
      const sSpent = entriesOk ? (todayByTask.get(s.id) || 0) : (Number(s.time_spent) || 0);
      const sPaused = isPausedTask(s) || parentPaused;
      estimateMs += countedEst(sEst, sSpent, sPaused);
      spentMs += sSpent;
      subRows.push({
        paused: sPaused,
        id: s.id,
        name: s.name || "(untitled subtask)",
        estimateMs: sEst,
        totalEstimateMs: Number(s.time_estimate) || 0,
        spentMs: sSpent,
        totalSpentMs: Number(s.time_spent) || 0,
        spentToday: entriesOk,
        status: (s.status && s.status.status) || "",
        priority: cuPriorityName(s),
        done: isTaskDone(s),
        hasEstimate: sEst > 0,
        container: taskContainer(s),
        url: taskUrlFor(s.id),
        isSubtask: true,
        parentId: parentId,
        assignees: cuRowAssignees(s),
        dueDateMs: sDue || null,
      });
    }
    if (subRows.length) {
      // Insert right after the parent so the list reads parent -> its subtasks.
      // findIndex re-locates the parent as earlier inserts shift the array; we
      // only iterate the ORIGINAL parents, so we never recurse into sub-subtasks.
      const at = tasks.findIndex((t) => t.id === parentId);
      tasks.splice(at + 1, 0, ...subRows);
    }
  }

  estimateMs -= ownShareOfParents(tasks);

  // Fetch the configured (deadline / extended / extra) tasks and add their
  // per-day estimate to the daily total. These are fetched BY URL and may be a
  // mix of weekly-÷5 tasks and extended multi-day tasks (divided by day count,
  // or by tracked days only when extendedMode === "excl0").
  const deadlineTasks = [];
  let deadlineEstimateMs = 0;
  let deadlineSpentMs = 0;
  if (Array.isArray(deadlineTaskUrls) && deadlineTaskUrls.length) {
    const configured = await fetchConfiguredTasks({ token, teamId, taskUrls: deadlineTaskUrls, todayByTask, now, extendedMode, taskCache, userScope });
    for (const dt of configured) {
      if (dt.error) {
        deadlineTasks.push({ error: dt.error, taskUrl: dt.taskUrl });
        continue;
      }
      // Only count if this task isn't already in the "due today" list (avoid double-counting).
      const alreadyCounted = tasks.some((t) => t.id === dt.taskId);
      if (!alreadyCounted) {
        estimateMs += dt.dayEstimateMs;
        spentMs += dt.spentMs;
        deadlineTasks.push({
          id: dt.taskId,
          name: dt.name,
          totalEstimateMs: dt.totalEstimateMs,
          dayEstimateMs: dt.dayEstimateMs,
          divisor: dt.divisor,
          totalDays: dt.totalDays,
          skippedDays: dt.skippedDays,
          spentMs: dt.spentMs,
          spentToday: true,
          isWeekday: dt.isWeekday,
          hasEstimate: dt.hasEstimate,
          url: dt.url,
          status: dt.status,
          priority: dt.priority || "",
          done: !!dt.done,
          startDateMs: dt.startDateMs,
          dueDateMs: dt.dueDateMs,
          fromDates: dt.startDateMs && dt.dueDateMs,
          assignees: dt.assignees || [],
          container: dt.container,
        });
        deadlineEstimateMs += dt.dayEstimateMs;
        deadlineSpentMs += dt.spentMs;
      }
    }
  }

  // Time tracked TODAY on tasks that are NOT due today (and aren't a configured
  // deadline task) - e.g. a task due yesterday that you logged time on today.
  // Those minutes are already in `todayByTask` but no due-today row consumed
  // them, so they'd silently vanish from the Today view. Surface them as their
  // own "Tracked · not due today" section and fold the minutes into the tracked
  // total. The estimate is deliberately untouched (estimateMs: 0) - the due-today
  // estimate is correct as-is; this only recovers otherwise-lost tracked time.
  for (const dt of deadlineTasks) if (dt && dt.id) seenIds.add(String(dt.id));
  const trackedTasks = [];
  if (todayByTask.size) {
    for (const [tid, ms] of todayByTask) {
      if (!(Number(ms) > 0)) continue;
      if (seenIds.has(String(tid))) continue;
      seenIds.add(String(tid));
      let t;
      try { t = await getTaskCached(token, tid, taskCache); } catch (e) { continue; }
      if (!t) continue;
      spentMs += Number(ms) || 0;
      trackedTasks.push({
        id: tid,
        name: t.name || "(untitled task)",
        url: t.url || taskUrlFor(tid),
        // Its own estimate, for the row only - not added to the day's total.
        estimateMs: Number(t.estimateMs) || 0,
        spentMs: Number(ms) || 0,
        spentToday: true,
        done: isTaskDone(t),
        status: t.status || "",
        priority: t.priority || "",
        assignees: t.assignees || [],
        hasEstimate: false,
        container: t.container,
        startDateMs: t.startDateMs || null,
        dueDateMs: t.dueDateMs || null,
        type: "tracked",
      });
    }
  }

  const targetMs = Math.max(0, Number(targetHours) || 0) * MS_PER_HOUR;
  return {
    estimateMs,
    spentMs,
    targetMs,
    targetHours: Number(targetHours) || 0,
    taskCount: tasks.length,
    noEstimateCount: tasks.filter((t) => !t.hasEstimate).length,
    targetMet: targetMs > 0 && estimateMs >= targetMs,
    tasks,
    deadlineTasks,
    trackedTasks,
    deadlineEstimateMs,
    deadlineSpentMs,
    at: now,
  };
}

// ---------- date-range filtering (Filter Tasks card) ----------
// Fetch tasks due within an arbitrary [fromTs, toTs] date range (inclusive) and
// sum their estimates + tracked time within that window. Used by the popup's
// "Filter Tasks" card for Today / This Week / Custom date views.
export async function fetchDateRangeEstimate({ token, teamId, userId, fromTs, toTs, deadlineTaskUrls = [], extendedMode = "days", taskCache, assigneeIds, adminToken, spread = false }) {
  const MS = 86400000;
  const start = new Date(fromTs);
  start.setHours(0, 0, 0, 0);
  const end = new Date(toTs);
  end.setHours(23, 59, 59, 999);

  // Who is in scope: the requested users (department / single member / all), else
  // the signed-in user. Used BOTH to filter the task queries AND to scope the
  // tracked-time map, so a "Dept ▸ one user" view only counts that user's hours.
  const scope = (Array.isArray(assigneeIds) && assigneeIds.length)
    ? assigneeIds.map(String)
    : (userId != null ? [String(userId)] : []);

  // Tracked time WITHIN the range (one call), bucketed day→task then summed to
  // task. This replaces the tasks' cumulative time_spent so "Today" in the Filter
  // card matches the daily view instead of showing all-time totals.
  const rangeByTask = new Map();
  let rangeByDay = new Map();
  // Whether those numbers really cover the people in scope. ClickUp only lets an
  // Owner/Admin token read someone ELSE's time; when it refuses, their hours are
  // UNKNOWN, not zero. Reporting that as "0m" for a whole team is exactly what
  // made Explore look like nobody had tracked anything, so the answer carries the
  // flag out and the view says what's actually missing.
  let trackedScoped = true;
  try {
    rangeByDay = await fetchTimeEntriesByDayTask(token, teamId, start.getTime(), end.getTime(), scope, adminToken, userId);
    trackedScoped = rangeByDay.scoped !== false;
    for (const dayMap of rangeByDay.values()) {
      for (const [tid, ms] of dayMap) rangeByTask.set(tid, (rangeByTask.get(tid) || 0) + ms);
    }
  } catch (e) {
    // Only a refusal is "needs an Admin token"; a rate limit or network blip isn't.
    if (e && (e.status === 401 || e.status === 403)) trackedScoped = false;
  }

  // Live running timer: ClickUp's list endpoint reports the still-open entry with
  // a non-positive duration, so it's excluded above and the day would read 0m
  // until the user pauses once. Fold the live segment (now - start, clamped to
  // today) into today's bucket so a running timer counts immediately. Only for
  // the signed-in user (the personal token reads THEIR current timer) and only
  // when the range actually includes today.
  const nowTs = Date.now();
  const includesToday = nowTs >= start.getTime() && nowTs <= end.getTime();
  const selfInScope = userId != null && (!scope.length || scope.includes(String(userId)));
  if (includesToday && selfInScope) {
    try {
      const running = await getCurrentTimeEntry(token, teamId);
      if (running && running.taskId && running.startMs) {
        const { start: todayStart } = localDayBounds(nowTs);
        const liveFrom = Math.max(running.startMs, todayStart);
        const liveMs = Math.max(0, nowTs - liveFrom);
        if (liveMs > 0) {
          rangeByTask.set(running.taskId, (rangeByTask.get(running.taskId) || 0) + liveMs);
          if (!rangeByDay.has(todayStart)) rangeByDay.set(todayStart, new Map());
          const dm = rangeByDay.get(todayStart);
          dm.set(running.taskId, (dm.get(running.taskId) || 0) + liveMs);
        }
      }
    } catch (e) {}
  }

  // 1) Tasks assigned to the scope that are DUE in range. Because ClickUp's task
  //    endpoint has no start-date filter, extended (multi-day) tasks whose span
  //    crosses the range but whose DUE lands AFTER it must also be surfaced: we
  //    pull a bounded "due just after the range" window (HORIZON_DAYS) and then
  //    keep only tasks whose working-day span actually overlaps the range. This
  //    is what makes a Mon→Tue task show on BOTH Monday and Tuesday with the
  //    estimate divided per day.
  const collected = new Set();
  const out = [];
  // Reading the TASKS in scope, and the same token for every read that follows
  // (the queries below and the deadline-task detail lookups). A personal token
  // can only answer for other people when that person is an owner/admin; a
  // member who saved a workspace Admin token needs it here, or the range comes
  // back empty. Self-only scopes keep the personal token untouched, which is the
  // accurate source for the signed-in user's own hours.
  const meId = userId != null ? String(userId) : "";
  const scopeIsOther = !!adminToken && scope.some((id) => String(id) !== meId);
  const taskToken = scopeIsOther ? String(adminToken).trim() : token;

  const collectTasks = async (params) => {
    for (let page = 0; page < MAX_PAGES; page++) {
      const p = params.concat([["page", String(page)]]);
      const j = await cuFetch(taskToken, "/team/" + teamId + "/task", p);
      const tasks = Array.isArray(j && j.tasks) ? j.tasks : [];
      for (const t of tasks) {
        if (!t || t.id == null || collected.has(t.id)) continue;
        collected.add(t.id);
        out.push(t);
      }
      if (tasks.length < 100) break;
    }
  };
  const baseParams = [["subtasks", "true"], ["include_closed", "true"]];
  for (const a of scope) baseParams.push(["assignees[]", a]);
  const HORIZON_DAYS = 14;
  await collectTasks(baseParams.concat([
    ["due_date_gt", String(start.getTime() - 1)],
    ["due_date_lt", String(end.getTime() + 1)],
  ]));
  // Spread mode only: started multi-day tasks due after the range count their
  // share of the days inside it. By due date, a task belongs to its due date.
  if (spread) {
    await collectTasks(baseParams.concat([
      ["due_date_gt", String(end.getTime() + 1)],
      ["due_date_lt", String(end.getTime() + HORIZON_DAYS * MS + 1)],
    ]));
  }

  let estimateMs = 0;
  let spentMs = 0;
  const tasks = [];
  const seen = new Set();
  for (const t of out) {
    const tStart = Number(t.start_date) || 0;
    const tDue = Number(t.due_date) || 0;
    const hasBounds = !!(tStart || tDue);
    const isExtra = EXTRA_TASK_NAME_RE.test(t.name || "");
    // "Extra(s) Task(s)" rows are handled by the configured/deadline branch below
    // (the ONE discovered extra per scoped user), so the recurring daily
    // occurrences don't each show up as a full-estimate row here.
    if (isExtra) continue;
    // Extended = genuine multi-day span (start < due) OR a single bound (due-only
    // single-day task). Same-day dates (the daily recurring occurrence) are NOT
    // extended - they keep the weekday ÷5 rule.
    const scaled = hasBounds && ((tStart && tDue && tDue > tStart) || (!!tStart !== !!tDue));
    const rawEst = Number(t.time_estimate) || 0;

    let est = rawEst;
    let divisor = 0;
    let totalDays = 0;
    if (scaled && spread) {
      // Spread across the span's working days; count ONLY the days inside the
      // range so a Mon→Tue task contributes its share on Monday AND Tuesday.
      const excluded = extendedMode === "excl0"
        ? zeroTrackedDaysFromMap(t.id, tStart || tDue, tDue || tStart, rangeByDay)
        : [];
      const split = splitEstimateAcrossDays({
        estimateMs: rawEst,
        startDateMs: tStart,
        dueDateMs: tDue,
        mode: extendedMode,
        excludedDays: excluded,
        singleDay: !!tStart !== !!tDue,
      });
      divisor = split.divisor;
      totalDays = split.totalDays;
      const winStart = start.getTime();
      const winEnd = end.getTime();
      est = 0;
      for (const [ts, share] of split.byDay) {
        const dayStart = new Date(ts).setHours(0, 0, 0, 0);
        if (dayStart >= winStart && dayStart <= winEnd) est += share;
      }
    }
    // Tasks pulled only by the after-range window must actually be active in the
    // range (a future single-day task acts on its own due day, which is outside).
    if (tDue > end.getTime() && (!scaled || est <= 0)) continue;

    const spent = rangeByTask.get(t.id) || 0;
    // The range-scoped time map is authoritative per-day tracked for the scope.
    // When it's empty for a department/single-user scope (token can't read that
    // user's entries), we show 0m - never a misleading cumulative÷span estimate.
    let spentRow = spent;
    const paused = isPausedTask(t);
    estimateMs += countedEst(est, spentRow, paused);
    spentMs += spentRow;
    seen.add(t.id);
    tasks.push({
      paused,
      id: t.id,
      name: t.name || "(untitled task)",
      estimateMs: est,
      totalEstimateMs: Number(t.time_estimate) || 0,
      spentMs: spentRow,
      totalSpentMs: Number(t.time_spent) || 0, // everything ever tracked on it (any day), for the "in all" note
      spentToday: false,
      status: (t.status && t.status.status) || "",
      priority: cuPriorityName(t),
      done: isTaskDone(t),
      doneAt: Number(t.date_done || t.date_closed) || 0, // see fetchTodayEstimate
      hasEstimate: est > 0,
      startDateMs: tStart || null,
      dueDateMs: tDue || null,
      // Who this task hangs off, for the "group subtasks" filter. Indentation
      // only happens when that filter is on, never from this field alone.
      parentId: t.parent != null ? String(t.parent) : null,
      assignees: cuRowAssignees(t),
      extended: !!scaled,
      divisor,
      totalDays,
      container: taskContainer(t),
      url: taskUrlFor(t.id),
    });
  }

  estimateMs -= ownShareOfParents(tasks);

  // 2) Configured (by-URL) tasks - include their per-day estimate for EACH
  //    weekday in the range, accumulated. This covers "Extra(s) Task(s)" and
  //    any extended multi-day tasks.
  const deadlineTasks = [];
  if (Array.isArray(deadlineTaskUrls) && deadlineTaskUrls.length) {
    let day = new Date(start.getTime());
    const weekdaySet = new Set();
    while (day.getTime() <= end.getTime()) {
      if (isWeekday(day.getTime())) weekdaySet.add(day.getTime());
      day.setDate(day.getDate() + 1);
    }
    for (const url of deadlineTaskUrls) {
      const taskId = parseTaskIdFromUrl(url);
      if (!taskId) continue;
      let task;
      try { task = await getTaskCached(taskToken, taskId, taskCache); } catch (e) { continue; }
      if (!task) continue;
      if (seen.has(task.id)) continue; // already counted as a range task
      const cStart = Number(task.startDateMs) || 0;
      const cDue = Number(task.dueDateMs) || 0;
      // Multi-day span, or single-bound (due-only → single day) → spread by the
      // span's working days; same-day / no-range → plain weekly ÷5 deadline.
      const scaled = !!(cStart && cDue && cDue > cStart) || (!!cStart !== !!cDue);
      let dayEst = 0;
      if (weekdaySet.size) {
        for (const ts of weekdaySet) {
          const r = scaled
            ? await fetchExtendedTaskEstimate({ token: taskToken, teamId, taskUrl: url, todayByTask: new Map(), byDayTracked: rangeByDay, now: ts, mode: extendedMode, taskCache })
            : await fetchDeadlineTaskEstimate({ token: taskToken, teamId, taskUrl: url, todayByTask: new Map(), now: ts, taskCache });
          let add = (r && !r.error) ? (r.dayEstimateMs || 0) : 0;
          // The flat "weekly ÷ 5" share is only for an Extra Task WITHOUT dates. One
          // with dates counts on the days inside its own span only - a day outside
          // it isn't that occurrence's day (next week's task added ~1h 24m to every
          // day of this week: "Configured +8h 52m" for a 7h task).
          const inSpan = (!cStart && !cDue) || (ts >= new Date(cStart || cDue).setHours(0, 0, 0, 0) && ts <= new Date(cDue || cStart).setHours(23, 59, 59, 999));
          if (!add && inSpan) add = extraTaskWeekdayShare(task, ts);
          // The Extra Task: its share of what's left (today's tracked time from this range's entries when it covers today).
          const t0 = new Date().setHours(0, 0, 0, 0);
          add = extraShareLeft(task, ts, add, rangeByDay instanceof Map && rangeByDay.has(t0) ? (rangeByDay.get(t0).get(task.id) || 0) : null);
          // A day already gone: what was used on it (the Extra Task is a weekly budget).
          const dts = new Date(ts).setHours(0, 0, 0, 0);
          if (dts < t0 && EXTRA_TASK_NAME_RE.test(task.name || "") && rangeByDay instanceof Map && rangeByDay.size) add = (rangeByDay.get(dts) && rangeByDay.get(dts).get(task.id)) || 0;
          dayEst += add;
        }
      }
      // The Extra Task is one weekly budget: past days' use + today's share of what's left can't add up to more than
      // its estimate (it showed "est 12h 21m" for a 12h task), unless more than that was already tracked.
      if (EXTRA_TASK_NAME_RE.test(task.name || "") && Number(task.estimateMs) > 0) dayEst = Math.min(dayEst, Math.max(Number(task.estimateMs), rangeByTask.get(task.id) || 0));
      if (dayEst > 0) {
        estimateMs += dayEst;
        const dSpent = rangeByTask.get(task.id) || 0; // range-scoped, not cumulative
        const dSpentRow = dSpent; // empty scope → 0m, never a misleading cumulative
        spentMs += dSpentRow;
        deadlineTasks.push({
          id: task.id,
          name: task.name,
          totalEstimateMs: task.estimateMs,
          dayEstimateMs: dayEst, // accumulated across the range
          accumulated: true,
          spentMs: dSpentRow,
          spentToday: false,
          isWeekday: true,
          hasEstimate: task.hasEstimate,
          url: task.url,
          status: task.status,
          priority: task.priority || "",
          done: isTaskDone(task),
          startDateMs: task.startDateMs,
          dueDateMs: task.dueDateMs,
          assignees: task.assignees || [],
          container: task.container,
        });
      }
    }
  }

  // Tasks that received tracked time within this range but weren't surfaced in
  // `tasks`/`deadlineTasks` above - including tasks whose due date falls OUTSIDE
  // the range (e.g. worked today but due yesterday). Their minutes are already in
  // the range total below; this makes the list match the total so no tracked time
  // goes unexplained. (Previously limited to no-date tasks, which hid worked-but-
  // not-in-range tasks - the exact "tracked, not due today" gap in the Today case.)
  for (const dt of deadlineTasks) if (dt.id) seen.add(dt.id);
  const trackedTasks = [];
  for (const [tid, ms] of rangeByTask) {
    if (!ms) continue;
    if (seen.has(tid)) continue;
    let t;
    try { t = await getTaskCached(token, tid, taskCache); } catch (e) { continue; }
    if (!t) continue;
    trackedTasks.push({
      id: tid,
      name: t.name || "(untitled task)",
      url: t.url || taskUrlFor(tid),
      // Its own estimate, for the row only - not added to the range's total.
      estimateMs: Number(t.estimateMs) || 0,
      spentMs: ms,
      done: isTaskDone(t),
      status: t.status || "",
      priority: t.priority || "",
      assignees: t.assignees || [],
      container: t.container,
      startDateMs: t.startDateMs || null,
      dueDateMs: t.dueDateMs || null,
      type: "tracked",
    });
  }

  // The day/range's TOTAL tracked time = every entry within the range for the
  // scope - tracked or manually added, on ANY task - not just the ones surfaced
  // in `tasks`/`deadlineTasks` above. Summing the full range map is what makes a
  // manually added minute on a task that isn't in today's due list still count.
  let rangeTotalSpent = 0;
  for (const v of rangeByTask.values()) rangeTotalSpent += v;
  spentMs = rangeTotalSpent;

  return {
    estimateMs,
    spentMs,
    // false = ClickUp wouldn't let the saved token(s) read the tracked time of
    // everyone in scope, so `spentMs` is only part of the story. The views show
    // "needs an Admin API token" rather than a plain, wrong "0m".
    trackedScoped,
    fromTs: start.getTime(),
    toTs: end.getTime(),
    tasks,
    deadlineTasks,
    trackedTasks,
    taskCount: tasks.length,
    noEstimateCount: tasks.filter((t) => !t.hasEstimate).length,
  };
}

// ---------- formatting helper (shared by popup + options) ----------
// 9000000 -> "2h 30m", 0 -> "0m". Kept here so both UIs format identically.
export function fmtDuration(ms) {
  const totalMin = Math.round((Number(ms) || 0) / 60000);
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h > 0 && m > 0) return h + "h " + m + "m";
  if (h > 0) return h + "h";
  return m + "m";
}

// Share these tasks (🔗 Share next to Tab group): what the shared page shows for
// one task - read from ClickUp so the description and people are current.
export async function getTaskShareInfo(token, taskId, maxDesc = 1500) {
  const t = await cuFetch(token, "/task/" + encodeURIComponent(String(taskId)), [["include_markdown_description", "true"]]);
  const desc = String((t && (t.markdown_description || t.text_content || t.description)) || "").trim();
  return {
    id: String((t && t.id) || taskId), name: (t && t.name) || "(untitled task)", url: (t && t.url) || taskUrlFor(taskId),
    status: (t && t.status && t.status.status) || "", color: (t && t.status && t.status.color) || "", done: isTaskDone(t),
    priority: (t && t.priority && t.priority.priority) || "",
    due: t && t.due_date ? Number(t.due_date) : 0, start: t && t.start_date ? Number(t.start_date) : 0,
    est: Number(t && t.time_estimate) || 0, spent: Number(t && t.time_spent) || 0,
    who: (Array.isArray(t && t.assignees) ? t.assignees : []).map((a) => a && (a.username || a.email)).filter(Boolean),
    list: (t && t.list && t.list.name) || "", parent: t && t.parent != null ? String(t.parent) : "",
    desc: desc.length > maxDesc ? desc.slice(0, maxDesc - 1) + "\u2026" : desc,
  };
}
