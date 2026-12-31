// Personal ClickUp Manager - team hub (Google Apps Script web app).
//
// The extension's "Help & issues" tab and the Admin tab talk to this script.
// Everything is kept in YOUR Google account: one "PCM team hub" spreadsheet
// (Users, Threads, Messages) plus a Drive folder for screenshots and files.
//
// Setup (about 3 minutes):
//   1. script.google.com > New project > replace everything with this file > Save.
//   2. Pick "setup" in the function list at the top > Run > allow access
//      (it's your own script). The log at the bottom shows your ADMIN KEY.
//   3. Deploy > New deployment > type: Web app > Execute as: Me,
//      Who has access: Anyone > Deploy. Copy the Web app URL (ends in /exec).
//   4. Extension > Admin > Team hub: paste the URL and the admin key > Save & test.
// After changing this script later: Deploy > Manage deployments > edit > New version.
//
// Without the admin key, a copy of the extension can only: check in (name,
// photo, version), read the threads, post, reply, "me too", and delete its own
// messages - all rate-limited and blocked for muted / banned installs.
// Diagnostics and full-size files are only ever returned with the admin key.

const MAX_FILES = 8;
const MAX_TOTAL_B64 = 27 * 1024 * 1024; // ~20 MB of files per message
const MSG_MAX = 4000;
const TITLE_MAX = 150;
const POSTS_PER_HOUR = 30; // per install (slow mode can tighten it)
const ALL_CALLS_PER_MIN = 240; // whole hub, a safety valve

const SHEETS = {
  Users: ["install", "cuUserId", "name", "avatar", "color", "initials", "version", "firstSeen", "lastSeen", "status", "mutedUntil", "role", "perf"],
  Threads: ["id", "title", "status", "pinned", "locked", "fixedIn", "byInstall", "byName", "byAvatar", "createdAt", "lastAt", "lastRole", "count", "metoo", "deleted"],
  Messages: ["id", "threadId", "install", "name", "avatar", "color", "initials", "role", "text", "at", "editedAt", "files", "diag", "deleted", "reactions", "replyTo"],
  // Announcements from the admin (maintenance break, sudden holiday...), shown to everyone until "until".
  Notices: ["id", "title", "text", "level", "createdAt", "until", "ended"],
  // Task reminders one teammate sends another (both on the same task); collected by the recipient's extension.
  Nudges: ["id", "toUser", "fromInstall", "fromUser", "fromName", "taskId", "taskName", "taskUrl", "text", "at", "deliveredAt"],
  // Client instructions found in the clients' Slack channels by someone's extension
  // ("hold off changes from Wednesday"...), so the whole team sees them.
  ClientNotes: ["id", "client", "channel", "at", "text", "permalink", "fromMs", "untilMs", "kind", "summary", "important", "onsite", "ai", "byInstall", "byName", "addedAt"],
  // Every change made to the client reports sheet from the extension (Insights › Reports): who, what, before and after.
  ReportLog: ["id", "at", "byInstall", "byName", "what", "tab", "gid", "client", "column", "row", "col", "before", "after"],
};
const CNOTES_KEEP_MS = 45 * 86400000;
const NUDGES_PER_HOUR = 20; // per install
const REACTIONS = ["👍", "❤️", "😂", "🎉", "😮", "🙏", "✅", "👀"];

// ---------- storage ----------
function props() { return PropertiesService.getScriptProperties(); }
function adminKey() {
  let k = props().getProperty("ADMIN_KEY");
  if (!k) { k = Utilities.getUuid().replace(/-/g, ""); props().setProperty("ADMIN_KEY", k); }
  return k;
}
function setup() {
  folder();
  for (const n of Object.keys(SHEETS)) table(n);
  const k = adminKey();
  Logger.log("Your ADMIN KEY (paste it into the extension's Admin > Team hub): " + k);
  return k;
}
function folder() {
  const id = props().getProperty("FOLDER_ID");
  if (id) { try { return DriveApp.getFolderById(id); } catch (e) {} }
  const f = DriveApp.createFolder("PCM team hub files");
  props().setProperty("FOLDER_ID", f.getId());
  return f;
}
function book() {
  const id = props().getProperty("BOOK_ID");
  if (id) { try { return SpreadsheetApp.openById(id); } catch (e) {} }
  const ss = SpreadsheetApp.create("PCM team hub");
  try { DriveApp.getFileById(ss.getId()).moveTo(folder()); } catch (e) {}
  props().setProperty("BOOK_ID", ss.getId());
  return ss;
}
function table(name) {
  const ss = book();
  let sh = ss.getSheetByName(name);
  if (!sh) {
    const first = ss.getSheets()[0];
    sh = first && first.getLastRow() === 0 && first.getName() === "Sheet1" ? first.setName(name) : ss.insertSheet(name);
    sh.appendRow(SHEETS[name]);
    sh.setFrozenRows(1);
  } else if (sh.getLastColumn && sh.getLastColumn() < SHEETS[name].length) {
    sh.getRange(1, 1, 1, SHEETS[name].length).setValues([SHEETS[name]]); // columns added in a newer version
  }
  return sh;
}
// Rows as objects (with _row = sheet row number).
function readAll(name) {
  const sh = table(name);
  const v = sh.getDataRange().getValues();
  const h = SHEETS[name];
  return v.slice(1).map((r, i) => { const o = { _row: i + 2 }; h.forEach((k, j) => { o[k] = r[j]; }); return o; });
}
// Text from anyone (a message, a name) goes in as text: "=..." would run as a formula and could read the other tabs.
const cellText = (v) => (typeof v === "string" && /^[=+\-@]/.test(v) ? "'" + v : v);
function writeRow(name, o) {
  const h = SHEETS[name];
  const row = h.map((k) => (o[k] === undefined ? "" : cellText(o[k])));
  const sh = table(name);
  if (o._row) sh.getRange(o._row, 1, 1, h.length).setValues([row]);
  else { sh.appendRow(row); o._row = sh.getLastRow(); }
}
// Drop a row for good. Only for rows that came from readAll (they carry _row);
// deleting shifts every row below it, so the caller must re-read before touching
// another one - which it does, since each request reads the sheet fresh.
function deleteRow(name, o) {
  if (!o || !Number(o._row)) return false;
  table(name).deleteRow(Number(o._row));
  return true;
}
const js = (s, d) => { try { const v = JSON.parse(s); return v == null ? d : v; } catch (e) { return d; } };
const now = () => Date.now();
const setting = (k, d) => { const v = props().getProperty(k); return v == null ? d : v; };

// ---------- web app ----------
function out(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
// Bumped whenever this script changes, so Admin › Team hub can say "your hub needs updating".
// The data hub script (Admin › Google data hubs) is built from this file; bump this only when
// the parts it copies change, so a team-hub-only update doesn't ask everyone to re-paste data hubs.
const DATA_HUB_BASE = "2026-12-31b";
const HUB_VERSION = "2026-12-31b";
function doGet() { return out({ ok: true, service: "pcm-hub", version: HUB_VERSION }); }
// Run once from the Apps Script editor (pick "authorize" next to Run): makes Google ask for every
// permission in appsscript.json - a new version doesn't always ask, and the hub then can't fetch.
function authorize() { ScriptApp.requireAllScopes(ScriptApp.AuthMode.FULL); return "Authorized - the hub can now read Google data and reach data hubs."; }
function doPost(e) {
  let q;
  try { q = JSON.parse(e.postData.contents); } catch (err) { return out({ ok: false, error: "bad request" }); }
  try {
    if (!flowOk()) return out({ ok: false, error: "The hub is busy - try again in a minute." });
    // Two kinds of admin. The OWNER holds the admin key (whoever set the hub
    // up); nobody can take that away. Other people can be made admins by the
    // owner (Users "role" = "admin"): they get the admin tools through their
    // own install id, but only the owner can change roles, and they can't
    // mute / ban / remove the owner or another admin.
    const owner = !!(q.key && String(q.key) === adminKey());
    if (q.key && !owner) return out({ ok: false, error: "wrong admin key" });
    const me = cleanInstall(q);
    if (owner && me && setting("OWNER_INSTALL", "") !== me) props().setProperty("OWNER_INSTALL", me);
    const meRow = !owner && me ? findUser(me) : null;
    const admin = owner || !!(meRow && meRow.role === "admin" && userState(meRow) === "ok");
    q._owner = owner;
    if (me) touchPresence(me, q.act, q.day); // Script Properties + cache only, no sheet
    // Reading needs no lock. Only writes take it, so one slow read (a thread's
    // picture thumbnails, a long list) can no longer make everyone else wait
    // until "Lock timeout" - which is what happened with a dozen copies calling.
    switch (q.action) {
      case "threads": return out(threads(q, admin));
      case "thread": return out(thread(q, admin));
      case "notices": return out(notices());
      case "probe": return out(probe(q, meRow, owner));
      case "gdataProps": return out(gdataPropsHub(q, meRow, owner));
      case "gdataReport": return out(gdataReportHub(q, meRow, owner));
      case "gdataPush": return out(gdataPush(q, meRow, owner));
      case "gdataMonthly": return out(gdataMonthlyHub(q, meRow, owner));
      case "recipes": return out(recipesGet(q, meRow, owner));
      case "gdataGscCheck": return out(gdataGscCheckHub(q, meRow, owner));
      case "gdataMoves": return out(gdataMovesHub(q, meRow, owner));
      case "techCfg": return out(techCfgGet(q, meRow, owner));
      case "techSheet": return out(techSheet(q, meRow, owner));
      case "techInitialDoc": return out(techInitialDoc(q, meRow, owner));
      case "techWinDoc": return out(techWinDoc(q, meRow, owner));
      case "techLeadsTab": return out(techLeadsTab(q, meRow, owner));
      case "techFindInitial": return out(techFindInitial(q, meRow, owner));
      case "wnFill": return out(wnFill(q, meRow, owner));
      case "wnUnfill": return out(wnUnfill(q, meRow, owner));
      case "wnStaging": return out(wnStagingGet(q, meRow, owner));
      case "wnFile": return out(wnFile(q, meRow, owner));
      case "wnClients": return out(wnClients(q, meRow, owner));
      case "wnCells": return out(wnCells(q, meRow, owner));
      case "wnTabs": return out(wnTabsGet(q, meRow, owner));
      case "schemaSrc": return out(schemaSrcGet(q, meRow, owner));
      case "psiGet": return out(psiGet(q, meRow, owner));
      case "teams": return out(gdataAllowed(meRow, owner) ? teamsGet(true) : { ok: false, error: "not allowed" });
      case "teamTime": return out(gdataAllowed(meRow, owner) ? { ok: true, by: js(bigPropGet("TEAM_TIME"), {}) } : { ok: false, error: "not allowed" });
      case "meets": return out(gdataAllowed(meRow, owner) ? { ok: true, teams: js(bigPropGet("MEETS"), {}) } : { ok: false, error: "not allowed" });
      case "looksPack": return out(gdataAllowed(meRow, owner) ? { ok: true, pack: js(setting("LOOKS_PACK", ""), null) } : { ok: false, error: "not allowed" });
      case "reports": return out(reportsGet(q, meRow, owner));
      case "cnotes": return out(cnotes(q));
      case "users": if (admin) { const r = users(); r.youOwner = !!q._owner; return out(r); } break;
      case "nudges": if (!nudgesWaiting(q)) return out({ ok: true, nudges: [] }); break; // most checks: nothing new, no lock
      case "hello": if (!helloNeedsWrite(q, meRow)) return out(helloReply(q, meRow)); break; // nothing changed: no write
      // Admin › data hubs: listing them, checking their versions and copying a key only read -
      // no lock, so the slow version check never waits behind (or blocks) everyone else's writes.
      case "gdataHubs": if (admin && !q.add && q.remove == null) return out(gdataHubs(q)); break;
    }
    const lock = LockService.getScriptLock();
    if (!lock.tryLock(25000)) return out({ ok: false, busy: true, error: "The hub is busy - try again in a minute." });
    try {
      switch (q.action) {
        case "hello": return out(hello(q));
        case "post": return out(post(q, admin));
        case "metoo": return out(metoo(q));
        case "deleteOwn": return out(deleteOwn(q));
        case "react": return out(react(q));
        case "cnotePost": return out(cnotePost(q));
        case "deliveredSave": return out(deliveredSave(q, meRow, owner));
        case "meetsPut": return out(meetsPut(q, meRow));
        case "wnTabsPut": return out(wnTabsPut(q, meRow, owner));
        case "wnStagingPut": return out(wnStagingPut(q, meRow, owner));
        case "schemaSrcPut": return out(schemaSrcPut(q, meRow, owner));
        case "psiPut": return out(psiPut(q, meRow, owner));
        case "nudge": return out(nudge(q));
        case "reportsPut": return out(reportsPut(q, meRow, owner, admin));
        case "reportsEdit": return out(reportsEdit(q, meRow, owner));
        case "nudges": return out(nudges(q));
      }
      if (!admin) return out({ ok: false, error: "admin only" });
      switch (q.action) {
        case "mod": return out(mod(q));
        case "settings": return out(saveSettings(q));
        case "notice": return out(notice(q));
        case "gdataHubs": return out(gdataHubs(q));
        case "recipesSave": return out(recipesSave(q));
        case "techCfgSave": return out(techCfgSave(q));
        case "teamsPut": return out(teamsPut(q, meRow, owner));
        case "teamTimePut": return out(teamTimePut(q, meRow, owner));
        case "looksPackPut": { const id = String(q.id || ""); if (id && !/^[\w-]{20,80}$/.test(id)) return out({ ok: false, error: "not a Drive file" });
          props().setProperty("LOOKS_PACK", id ? JSON.stringify({ id: id, name: String(q.name || "").slice(0, 80), at: now() }) : ""); return out({ ok: true }); }
        case "meetPut": return out(meetPut(q, meRow, owner));
      }
      return out({ ok: false, error: "unknown action" });
    } finally { lock.releaseLock(); }
  } catch (err) {
    return out({ ok: false, error: String((err && err.message) || err) });
  }
}
function flowOk() {
  const c = CacheService.getScriptCache();
  const k = "flow:" + Math.floor(now() / 60000);
  const n = Number(c.get(k) || 0);
  if (n >= ALL_CALLS_PER_MIN) return false;
  c.put(k, String(n + 1), 120);
  return true;
}
function cleanInstall(q) { return String(q.install || "").replace(/[^a-z0-9]/gi, "").slice(0, 40); }
// psiKey: the team's PageSpeed Insights API key (Admin › Team hub), used by every copy that has none of its own.
function pub() { return { slowMin: Number(setting("SLOW_MIN", "0")) || 0, filesPublic: setting("FILES_PUBLIC", "0") === "1" }; }
// The team PageSpeed key(s) go only to a check-in of a known copy in good standing, and to admins
// (never in pub(): thread lists and other replies answer anyone who has the hub link).
function pubWithKey(u) { return Object.assign(pub(), u && userState(u) === "ok" && isApproved(u) ? { psiKey: setting("PSI_KEY", "") } : {}); }

// ---------- presence ----------
// Every call a copy makes (notices every 10 min, reminders every 3) says it is
// running (on) and when its person last used the computer (act). Kept in Script
// Properties (pres_<install>), written at most every 5 minutes per copy - sooner
// only when they came back after a break or started another task - so it costs
// no extra requests. day: their Due today / This week numbers and running task
// (for the admin's card when a picture is clicked).
function touchPresence(install, act, day) {
  try {
    const c = CacheService.getScriptCache(), k = "pres_" + install, t = now();
    const a = Math.min(t, Number(act) || 0);
    const prev = js(c.get(k) || "", null);
    const d = typeof day === "string" && day.length <= 2000 ? js(day, null) : null;
    const runId = (x) => String((x && x.run && x.run.id) || "");
    const runMoved = !!d && !!prev && runId(d) !== runId(prev.day);
    if (prev && !runMoved && t - prev.on < 5 * 60000 && a - (Number(prev.act) || 0) < 5 * 60000) return;
    const v = JSON.stringify({ on: t, act: Math.max(a, (prev && Number(prev.act)) || 0), day: d || (prev && prev.day) || null });
    props().setProperty(k, v);
    c.put(k, v, 21600);
  } catch (e) {}
}

// ---------- site probe ----------
// Site monitor's second opinion: a site that doesn't open from someone's office
// is loaded once from Google's servers. Up from here = that office's network is
// blocked by the site's firewall, not an outage. Team members only, http(s) only,
// no private addresses. One answer per site is shared for 5 minutes, so a client
// site gets at most one extra request per 5 minutes however many copies ask.
// ---------- Google data for Site monitor (Search Console + GA4), read as the hub's owner ----------
// The hub runs as the Google account that deployed it, so the team never signs in to
// Google: the extension asks the hub, the hub reads with its owner's access (scopes in
// appsscript.json: webmasters.readonly, analytics.readonly). That account must be able
// to see every client's Search Console / Analytics property. Cached: the property list
// 6 hours, each report 6 hours (CacheService's maximum).
// Google Analytics through Apps Script's Analytics services when the script has them switched on
// (appsscript.json "enabledAdvancedServices"): those calls aren't counted against the account's daily
// limit of outside requests (UrlFetch), which other scripts on the same account can use up.
function gaService(url, body) {
  try {
    let m = url.match(/^https:\/\/analyticsdata\.googleapis\.com\/v1beta\/properties\/([^:\/]+):runReport$/);
    if (m && typeof AnalyticsData !== "undefined") return AnalyticsData.Properties.runReport(body, "properties/" + decodeURIComponent(m[1]));
    m = url.match(/^https:\/\/analyticsadmin\.googleapis\.com\/v1beta\/accountSummaries\?(.*)$/);
    if (m && typeof AnalyticsAdmin !== "undefined") { const o = {}; m[1].split("&").forEach(function (kv) { const p = kv.split("="); o[p[0]] = decodeURIComponent(p[1] || ""); }); return AnalyticsAdmin.AccountSummaries.list({ pageSize: Number(o.pageSize) || 200, pageToken: o.pageToken || undefined }); }
  } catch (e) { if (/not enabled|has not been used|is disabled/i.test(String(e.message))) return null; throw e; }
  return null;
}
function gfetch(url, body) {
  const viaService = gaService(url, body);
  if (viaService) return JSON.parse(JSON.stringify(viaService));
  const opt = { muteHttpExceptions: true, headers: { Authorization: "Bearer " + ScriptApp.getOAuthToken() } };
  if (body) { opt.method = "post"; opt.contentType = "application/json"; opt.payload = JSON.stringify(body); }
  const res = UrlFetchApp.fetch(url, opt), code = res.getResponseCode(), txt = res.getContentText();
  if (code >= 300) { let m = "HTTP " + code; try { const j = JSON.parse(txt); m = (j.error && (j.error.message || j.error.status)) || m; } catch (e) {} throw new Error(m); }
  return JSON.parse(txt);
}
function cacheBig(key, val, secs) { // CacheService keeps 100 KB a value: split longer ones
  const c = CacheService.getScriptCache(), s = JSON.stringify(val), parts = Math.ceil(s.length / 90000);
  const m = {}; for (let i = 0; i < parts; i++) m[key + ":" + i] = s.slice(i * 90000, (i + 1) * 90000);
  m[key] = String(parts);
  c.putAll(m, secs);
}
function cacheBigGet(key) {
  const c = CacheService.getScriptCache(), n = Number(c.get(key) || 0);
  if (!n) return null;
  const keys = []; for (let i = 0; i < n; i++) keys.push(key + ":" + i);
  const got = c.getAll(keys); let s = "";
  for (const k of keys) { if (got[k] == null) return null; s += got[k]; }
  try { return JSON.parse(s); } catch (e) { return null; }
}
function gdataAllowed(meRow, owner) { return owner || !!(meRow && userState(meRow) === "ok" && isApproved(meRow)); }
// Approval (Admin › Users › Approve): the clients' Google data, the technical reports and the team
// PageSpeed key go only to approved copies - the hub's link is public in the update file, so a copy
// made up by a stranger must not read them. The owner and admins are always approved; everyone on
// the list before approval arrived (APPROVAL_SINCE) is approved unless an admin unapproves them;
// anyone newer waits for Approve. APPROVED { [install]: true | false } (an admin's choice wins).
function isApproved(u) {
  if (!u) return false;
  const id = String(u.install || "");
  if (id && id === setting("OWNER_INSTALL", "")) return true;
  if (u.role === "admin") return true;
  const m = js(bigPropGet("APPROVED"), {});
  if (id in m) return m[id] === true;
  let since = Number(setting("APPROVAL_SINCE", "0"));
  if (!since) { since = now(); props().setProperty("APPROVAL_SINCE", String(since)); }
  return (Number(u.firstSeen) || 0) < since;
}
// Data hubs: small copies of this Google-data code running as OTHER Google accounts (the
// ones that can see the clients' properties), asked with their own secret key. The team
// hub merges what they see and forwards each report to the hub that owns the property,
// so the team hub's own account needs no client access. Script property GDATA_HUBS =
// [{ url, key }] (Admin › Team hub › Google data hubs).
function gdataRemotes() { const v = js(setting("GDATA_HUBS", "[]"), []); return Array.isArray(v) ? v : []; }
// ---- Last good answers + limit back-off (shared by everyone through this hub) ----
// Google allows each Google account a daily number of outside requests across ALL its Apps Scripts.
// When an account runs out, the last good answer is served (marked stale), and that account's data hub
// isn't asked again for an hour. Kept in a Drive file of this script's account: Drive isn't counted there.
const GD_LAST_FILE = "pcm-gdata-last.json";
function gdQuota(e) { return /too many times|quota|rate limit|429/i.test(String(e || "")); }
function gdLastFile() {
  const f = typeof folder === "function" ? folder() : DriveApp.getRootFolder(); // data hubs have no hub folder
  const it = f.getFilesByName(GD_LAST_FILE);
  return it.hasNext() ? it.next() : f.createFile(GD_LAST_FILE, "{}", "application/json");
}
function gdLastGet(k) { try { return (js(gdLastFile().getBlob().getDataAsString(), {}) || {})[k] || null; } catch (e) { return null; } }
function gdLastPut(k, v) { // never stops an answer: a failed save just isn't kept
  let lock = null;
  try { lock = LockService.getScriptLock(); lock.waitLock(10000); } catch (e) { return; }
  try { const f = gdLastFile(), m = js(f.getBlob().getDataAsString(), {}) || {}; m[k] = { at: now(), v: v }; f.setContent(JSON.stringify(m)); } catch (e) {}
  finally { try { lock.releaseLock(); } catch (e) {} }
}
// A report / monthly answer: kept when it came back whole; when Google refused part of it, the last
// good parts fill in (out.stale = when they were read). Returns how long to cache it.
function gdKeepOrFill(k, out, parts) {
  const bad = (out.errs || []).length > 0;
  if (!bad) { gdLastPut(k, out); return 21600; }
  const l = gdLastGet(k);
  if (l && l.v) {
    let used = false;
    parts.forEach(function (p) { if (!out[p] && l.v[p]) { out[p] = l.v[p]; used = true; } });
    if (used) { out.stale = l.at; out.staleWhy = out.errs.filter(gdQuota).length ? "limit" : "error"; }
  }
  return 600; // asked again in 10 minutes
}
function gdataAsk(h, body) {
  // An account that hit Google's daily limit isn't asked for Google data again for an hour.
  const qk = "gd:q:" + Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, String(h.url)));
  const isData = /^gdata/.test(String(body && body.action));
  if (isData && CacheService.getScriptCache().get(qk)) throw new Error((h.account || "that account") + ": Google's daily limit for reading data was reached (waiting until it resets)");
  const res = UrlFetchApp.fetch(h.url, { method: "post", contentType: "application/json", payload: JSON.stringify(Object.assign({}, body, { key: h.key })), muteHttpExceptions: true, followRedirects: true });
  let j = null; try { j = JSON.parse(res.getContentText()); } catch (e) {}
  if (!j) throw new Error("data hub said HTTP " + res.getResponseCode());
  if (isData && (gdQuota(j.error) || (j.errs || []).some(gdQuota))) CacheService.getScriptCache().put(qk, "1", 3600);
  if (!j.ok) throw new Error(j.error || "data hub error");
  return j;
}
function gdataPropsHub(q, meRow, owner) {
  if (!gdataAllowed(meRow, owner)) return { ok: false, error: "not allowed" };
  if (!q.force) { const hit = cacheBigGet("gd:props"); if (hit) return hit; }
  const out = { ok: true, at: now(), gsc: [], gscHub: {}, gscAcct: {}, ga: [], errs: [], account: Session.getEffectiveUser().getEmail(), accounts: [] };
  const remotes = gdataRemotes();
  // This hub's own account first (often sees nothing), then every data hub.
  const own = gdataPropsOwn();
  const addFrom = function (p, hubIdx, label) {
    let ng = 0, na = 0;
    (p.gsc || []).forEach(function (u) { if (!(u in out.gscHub)) { out.gsc.push(u); out.gscHub[u] = hubIdx; out.gscAcct[u] = label || ""; ng++; } });
    (p.ga || []).forEach(function (x) { if (!out.ga.some(function (y) { return y.id === x.id; })) { out.ga.push({ id: x.id, name: x.name, account: x.account, uris: x.uris || [], hub: hubIdx, acct: label || "" }); na++; } });
    // Google's daily limit is always passed on (half a list - e.g. Analytics fine, Search Console refused - must not be kept for 6 h).
    (p.errs || []).forEach(function (e) { if (ng + na === 0 || hubIdx >= 0 || gdQuota(e)) out.errs.push((label ? label + ": " : "") + e); });
    out.accounts.push({ email: label || p.account || "", gsc: ng, ga: na });
  };
  addFrom(own, -1, own.account);
  remotes.forEach(function (h, i) {
    try { const p = gdataAsk(h, { action: "gdataProps", force: !!q.force }); addFrom(p, i, p.account || "data hub " + (i + 1)); }
    catch (e) { out.errs.push("data hub " + (i + 1) + ": " + e.message); }
  });
  if (remotes.length && own.gsc.length + own.ga.length === 0) out.errs = out.errs.filter(function (e) { return e.indexOf(own.account) !== 0; });
  out.account = out.accounts.filter(function (a) { return a.gsc + a.ga > 0; }).map(function (a) { return a.email; }).join(", ") || out.account;
  // The Google data reader's list (read with a Chrome profile's own sign-in) joins in.
  // Every reader's list joins in (and the single list hubs before 2026-12-08d kept).
  const readers = ["gd:push:props"].concat(((gdLastGet("gd:push:readers") || {}).v || []).map(function (w) { return "gd:push:props:" + w; }));
  out.readers = [];
  readers.forEach(function (rk) { const pr = gdLastGet(rk); if (pr && pr.v) {
    const hubOf = function (acct) { const a = String(acct || "").toLowerCase(); for (let i = 0; i < remotes.length; i++) if (String(remotes[i].account || "").toLowerCase() === a) return i; return -1; };
    (pr.v.gsc || []).forEach(function (u) { if (!(u in out.gscHub)) { out.gsc.push(u); out.gscHub[u] = hubOf((pr.v.gscAcct || {})[u]); out.gscAcct[u] = (pr.v.gscAcct || {})[u] || ""; } });
    (pr.v.ga || []).forEach(function (x) { if (!out.ga.some(function (y) { return y.id === x.id; })) out.ga.push({ id: x.id, name: x.name, account: x.account, uris: x.uris || [], hub: hubOf(x.acct), acct: x.acct || "" }); });
    out.reader = { at: pr.at, by: pr.v.by || "" };
    out.readers.push({ at: pr.at, by: pr.v.by || "", who: pr.v.who || "", gsc: (pr.v.gsc || []).length, ga: (pr.v.ga || []).length });
  } });
  // A list built while some account failed (e.g. Google's daily limit): the last good list fills in that
  // account's properties (so every site still finds its own), and it's asked again in 10 minutes.
  if (!out.errs.length) gdLastPut("gd:props", out);
  else {
    const l = gdLastGet("gd:props");
    if (l && l.v) {
      (l.v.gsc || []).forEach(function (u) { if (!(u in out.gscHub)) { out.gsc.push(u); out.gscHub[u] = l.v.gscHub[u]; out.gscAcct[u] = (l.v.gscAcct || {})[u] || ""; } });
      (l.v.ga || []).forEach(function (x) { if (!out.ga.some(function (y) { return y.id === x.id; })) out.ga.push(x); });
      out.stale = l.at;
    }
  }
  cacheBig("gd:props", out, out.errs.length ? 600 : 21600);
  return out;
}
// What THIS script's own Google account can see.
function gdataPropsOwn() {
  const out = { ok: true, gsc: [], ga: [], errs: [], account: Session.getEffectiveUser().getEmail() };
  try { const j = gfetch("https://www.googleapis.com/webmasters/v3/sites"); out.gsc = (j.siteEntry || []).filter(function (x) { return x && x.siteUrl && x.permissionLevel !== "siteUnverifiedUser"; }).map(function (x) { return x.siteUrl; }); }
  catch (e) { out.errs.push("Search Console: " + e.message); }
  try {
    let page = "", n = 0;
    do {
      const j = gfetch("https://analyticsadmin.googleapis.com/v1beta/accountSummaries?pageSize=200" + (page ? "&pageToken=" + encodeURIComponent(page) : ""));
      (j.accountSummaries || []).forEach(function (a) { (a.propertySummaries || []).forEach(function (p) { out.ga.push({ id: String(p.property || "").replace("properties/", ""), name: String(p.displayName || ""), account: String(a.displayName || ""), uris: [] }); }); });
      page = j.nextPageToken || "";
    } while (page && ++n < 5);
    // Each property's website address(es): kept a day (they rarely change), so a refresh asks Google
    // only for new properties - this was most of the account's daily requests.
    const list = out.ga.slice(0, 200), tok = ScriptApp.getOAuthToken(), sc = CacheService.getScriptCache();
    const known = list.length ? sc.getAll(list.map(function (p) { return "gd:st:" + p.id; })) : {};
    const need = list.filter(function (p) { const v = known["gd:st:" + p.id]; if (v != null) { p.uris = js(v, []); return false; } return true; });
    if (need.length && typeof AnalyticsAdmin !== "undefined") { // the Analytics service: no outside requests
      const put = {};
      need.forEach(function (p) { try { const j = AnalyticsAdmin.Properties.DataStreams.list("properties/" + p.id, { pageSize: 20 }); p.uris = ((j && j.dataStreams) || []).map(function (d) { return d.webStreamData && d.webStreamData.defaultUri; }).filter(Boolean); put["gd:st:" + p.id] = JSON.stringify(p.uris); } catch (e) {} });
      if (Object.keys(put).length) sc.putAll(put, 86400);
    } else if (need.length) {
      const res = UrlFetchApp.fetchAll(need.map(function (p) { return { url: "https://analyticsadmin.googleapis.com/v1beta/properties/" + p.id + "/dataStreams?pageSize=20", headers: { Authorization: "Bearer " + tok }, muteHttpExceptions: true }; }));
      const put = {};
      res.forEach(function (r, i) { try { if (r.getResponseCode() < 300) { need[i].uris = (JSON.parse(r.getContentText()).dataStreams || []).map(function (d) { return d.webStreamData && d.webStreamData.defaultUri; }).filter(Boolean); put["gd:st:" + need[i].id] = JSON.stringify(need[i].uris); } } catch (e) {} });
      if (Object.keys(put).length) sc.putAll(put, 86400);
    }
  } catch (e) { out.errs.push("Analytics: " + e.message); }
  return out;
}
function gdYmd(d) { return Utilities.formatDate(d, "UTC", "yyyy-MM-dd"); }
function gdAgo(n) { const d = new Date(); d.setUTCDate(d.getUTCDate() - n); return d; }
function gdPeriods(lag) { return { cur: [gdYmd(gdAgo(lag + 27)), gdYmd(gdAgo(lag))], prev: [gdYmd(gdAgo(lag + 55)), gdYmd(gdAgo(lag + 28))] }; }
function gdSum(rows, k) { return rows.reduce(function (a, r) { return a + (Number(r[k]) || 0); }, 0); }
function gdGsc(site) {
  const p = gdPeriods(3), base = "https://www.googleapis.com/webmasters/v3/sites/" + encodeURIComponent(site) + "/searchAnalytics/query";
  const daily = gfetch(base, { startDate: p.prev[0], endDate: p.cur[1], dimensions: ["date"], rowLimit: 100 });
  const rows = (daily.rows || []).map(function (r) { return { d: r.keys[0], clicks: r.clicks, imp: r.impressions, pos: r.position }; });
  const inCur = rows.filter(function (r) { return r.d >= p.cur[0]; }), inPrev = rows.filter(function (r) { return r.d < p.cur[0]; });
  const agg = function (rs) { const imp = gdSum(rs, "imp"), clicks = gdSum(rs, "clicks"); return { clicks: clicks, imp: imp, ctr: imp ? clicks / imp : 0, pos: imp ? rs.reduce(function (a, r) { return a + r.pos * r.imp; }, 0) / imp : null }; };
  const q = gfetch(base, { startDate: p.cur[0], endDate: p.cur[1], dimensions: ["query"], rowLimit: 10 });
  const pg = gfetch(base, { startDate: p.cur[0], endDate: p.cur[1], dimensions: ["page"], rowLimit: 5 });
  return { range: p, cur: agg(inCur), prev: agg(inPrev),
    daily: inCur.map(function (r) { return { d: r.d, v: r.clicks, imp: r.imp, pos: r.pos }; }), prevDaily: inPrev.map(function (r) { return { d: r.d, v: r.clicks, imp: r.imp }; }),
    queries: (q.rows || []).map(function (r) { return { q: r.keys[0], clicks: r.clicks, imp: r.impressions, pos: r.position }; }),
    pages: (pg.rows || []).map(function (r) { return { p: r.keys[0], clicks: r.clicks, imp: r.impressions }; }) };
}
function gdGa(id) {
  const p = gdPeriods(1), url = "https://analyticsdata.googleapis.com/v1beta/properties/" + encodeURIComponent(id) + ":runReport";
  const day = function (v) { return v.slice(0, 4) + "-" + v.slice(4, 6) + "-" + v.slice(6); };
  const j = gfetch(url, { dateRanges: [{ startDate: p.prev[0], endDate: p.cur[1] }], dimensions: [{ name: "date" }], metrics: [{ name: "sessions" }, { name: "totalUsers" }, { name: "engagedSessions" }, { name: "keyEvents" }], limit: 100 });
  const rows = (j.rows || []).map(function (r) { return { d: day(r.dimensionValues[0].value), s: +r.metricValues[0].value, u: +r.metricValues[1].value, e: +r.metricValues[2].value, k: +r.metricValues[3].value }; }).sort(function (a, b) { return a.d < b.d ? -1 : 1; });
  const o = gfetch(url, { dateRanges: [{ startDate: p.prev[0], endDate: p.cur[1] }], dimensions: [{ name: "date" }], metrics: [{ name: "sessions" }], limit: 100, dimensionFilter: { filter: { fieldName: "sessionDefaultChannelGroup", stringFilter: { value: "Organic Search" } } } });
  const org = {}; (o.rows || []).forEach(function (r) { org[day(r.dimensionValues[0].value)] = +r.metricValues[0].value; });
  rows.forEach(function (r) { r.o = org[r.d] || 0; });
  const inCur = rows.filter(function (r) { return r.d >= p.cur[0]; }), inPrev = rows.filter(function (r) { return r.d < p.cur[0]; });
  const agg = function (rs) { const s = gdSum(rs, "s"); return { sessions: s, users: gdSum(rs, "u"), organic: gdSum(rs, "o"), engaged: s ? gdSum(rs, "e") / s : 0, keyEvents: gdSum(rs, "k") }; };
  let anomalies = [];
  try { anomalies = gdGaAnomalies(url, p); } catch (e) {}
  return { range: p, cur: agg(inCur), prev: agg(inPrev), daily: inCur.map(function (r) { return { d: r.d, v: r.s, o: r.o, u: r.u }; }), prevDaily: inPrev.map(function (r) { return { d: r.d, v: r.s, o: r.o }; }), anomalies: anomalies };
}
// Bot traffic that pollutes a period (often e-commerce sites: data-centre crawlers, many from
// Singapore): a country bringing a big share of the visits with almost nobody engaging. Known
// data-centre locations are flagged at a lower share. [{ period: cur|prev, country, sessions, share, engaged }]
const GD_DC_COUNTRIES = ["Singapore", "China", "Ireland", "Netherlands", "Hong Kong", "Vietnam", "Russia", "Seychelles"];
function gdGaAnomalies(url, p) {
  const j = gfetch(url, { dateRanges: [{ startDate: p.cur[0], endDate: p.cur[1], name: "cur" }, { startDate: p.prev[0], endDate: p.prev[1], name: "prev" }], dimensions: [{ name: "country" }], metrics: [{ name: "sessions" }, { name: "engagedSessions" }], limit: 250 });
  const by = { cur: [], prev: [] };
  (j.rows || []).forEach(function (r) {
    const dims = r.dimensionValues.map(function (d) { return d.value; }), per = dims.indexOf("prev") >= 0 ? "prev" : "cur";
    by[per].push({ country: dims.filter(function (v) { return v !== "cur" && v !== "prev" && !/^date_range_/.test(v); })[0] || "", s: +r.metricValues[0].value, e: +r.metricValues[1].value });
  });
  const out = [];
  ["cur", "prev"].forEach(function (per) {
    const total = by[per].reduce(function (a, x) { return a + x.s; }, 0);
    by[per].forEach(function (x) {
      if (!total || x.s < 100 || !x.country || x.country === "(not set)") return;
      const share = x.s / total, eng = x.e / x.s, dc = GD_DC_COUNTRIES.indexOf(x.country) >= 0;
      if (eng <= 0.2 && share >= (dc ? 0.05 : 0.25)) out.push({ period: per, country: x.country, sessions: x.s, share: Math.round(share * 100), engaged: Math.round(eng * 100), dc: dc });
    });
  });
  return out.sort(function (a, b) { return b.sessions - a.sessions; }).slice(0, 4);
}
// One report for the properties the extension picked (q.gsc: a Search Console site, q.ga:
// a GA4 property id) - each read here or by the data hub that can see it.
function gdRepKey(gsc, ga) { return "gd:r:" + Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, gsc + "|" + ga)); }
// A Google data reader (a Chrome profile signed in to Google, Site monitor › Google data) sends what it
// read with its own sign-in: no Apps Script requests at all. Everyone is then served from that.
// kind "props": { gsc, gscAcct, ga } · kind "report": { gsc, ga, out: { gsc, ga } }.
function gdataPush(q, meRow, owner) {
  if (!gdataAllowed(meRow, owner)) return { ok: false, error: "not allowed" };
  if (q.kind === "props") {
    const v = { gsc: (q.gsc || []).map(String).slice(0, 2000), gscAcct: q.gscAcct || {}, ga: (q.ga || []).slice(0, 2000).map(function (x) { return { id: String(x.id || ""), name: String(x.name || ""), account: String(x.account || ""), uris: (x.uris || []).map(String).slice(0, 10), acct: String(x.acct || "") }; }), by: String((meRow && meRow.name) || "") };
    // Each reader (a profile signed in to its own Google accounts) keeps its own list, so two
    // readers (e.g. two helper profiles) add up instead of the last one replacing the other.
    const who = Object.keys(v.gscAcct).map(function (k) { return v.gscAcct[k]; }).concat(v.ga.map(function (x) { return x.acct; })).filter(Boolean).map(function (x) { return String(x).toLowerCase(); }).filter(function (x, i, a) { return a.indexOf(x) === i; }).sort().join(",") || v.by || "reader";
    v.who = who;
    gdLastPut("gd:push:props:" + who, v);
    const ix = (gdLastGet("gd:push:readers") || {}).v || [];
    if (ix.indexOf(who) < 0) gdLastPut("gd:push:readers", ix.concat([who]).slice(-10));
    CacheService.getScriptCache().remove("gd:props");
    return { ok: true, gsc: v.gsc.length, ga: v.ga.length };
  }
  if (q.kind === "report") {
    const gsc = String(q.gsc || "").slice(0, 300), ga = String(q.ga || "").replace(/\D/g, "").slice(0, 20), o = q.out || {};
    if (!gsc && !ga) return { ok: false, error: "nothing to keep" };
    const out = { ok: true, at: now(), gsc: o.gsc || null, ga: o.ga || null, errs: [], via: "reader" };
    if (!out.gsc && !out.ga) return { ok: false, error: "no numbers" };
    const ck = gdRepKey(gsc, ga);
    cacheBig(ck, out, 21600);
    gdLastPut(ck, out);
    return { ok: true };
  }
  return { ok: false, error: "unknown kind" };
}
function gdataReportHub(q, meRow, owner) {
  if (!gdataAllowed(meRow, owner)) return { ok: false, error: "not allowed" };
  const gsc = String(q.gsc || "").slice(0, 300), ga = String(q.ga || "").replace(/\D/g, "").slice(0, 20);
  const ck = gdRepKey(gsc, ga);
  if (!q.force) { const hit = cacheBigGet(ck); if (hit) return hit; }
  // A reader's copy under 6 hours old is used as it is (no Google requests from here).
  { const l = gdLastGet(ck); if (l && l.v && l.v.via === "reader" && now() - l.at < 21600000) { cacheBig(ck, l.v, 21600 - Math.floor((now() - l.at) / 1000)); return l.v; } }
  const out = { ok: true, at: now(), gsc: null, ga: null, errs: [] };
  const remotes = gdataRemotes(), p = remotes.length ? (cacheBigGet("gd:props") || gdataPropsHub({ force: false }, meRow, true)) : null;
  const hubOf = function (kind) {
    if (!p) return -1;
    if (kind === "gsc") return gsc in (p.gscHub || {}) ? p.gscHub[gsc] : -1;
    const x = (p.ga || []).find(function (y) { return y.id === ga; }); return x ? x.hub : -1;
  };
  const hg = gsc ? hubOf("gsc") : -1, ha = ga ? hubOf("ga") : -1;
  if (gsc && hg >= 0 && remotes[hg]) { try { out.gsc = gdataAsk(remotes[hg], { action: "gdataReport", gsc: gsc, force: !!q.force }).gsc; } catch (e) { out.errs.push("Search Console: " + e.message); } }
  else if (gsc) { try { out.gsc = gdGsc(gsc); } catch (e) { out.errs.push("Search Console: " + e.message); } }
  if (ga && ha >= 0 && remotes[ha]) { try { out.ga = gdataAsk(remotes[ha], { action: "gdataReport", ga: ga, force: !!q.force }).ga; } catch (e) { out.errs.push("Analytics: " + e.message); } }
  else if (ga) { try { out.ga = gdGa(ga); } catch (e) { out.errs.push("Analytics: " + e.message); } }
  cacheBig(ck, out, gdKeepOrFill(ck, out, ["gsc", "ga"]));
  return out;
}
// ---- Monthly numbers for Client Wins (site-detail.js clientWins): whole calendar months
// from q.from ("YYYY-MM") up to this month (this month = month to date, not final). Per
// month: Search Console clicks / impressions / impression-weighted position, and GA4
// generate_lead by session source / medium (organic + all), organic sessions + page
// views, key events and all sessions (a month with no sessions = no GA data, never 0).
function gdMonthRange(from) {
  const m = /^(\d{4})-(\d{2})$/.exec(String(from || ""));
  const s = m ? new Date(Date.UTC(+m[1], +m[2] - 1, 1)) : gdAgo(480);
  return { start: Utilities.formatDate(s, "UTC", "yyyy-MM-dd"), end: gdYmd(new Date()) };
}
function gdGscMonthly(site, from) {
  const r = gdMonthRange(from), out = {};
  const j = gfetch("https://www.googleapis.com/webmasters/v3/sites/" + encodeURIComponent(site) + "/searchAnalytics/query", { startDate: r.start, endDate: r.end, dimensions: ["date"], rowLimit: 25000 });
  (j.rows || []).forEach(function (x) {
    const k = String(x.keys[0]).slice(0, 7), o = out[k] || (out[k] = { clicks: 0, imp: 0, posw: 0, days: 0 });
    o.clicks += x.clicks || 0; o.imp += x.impressions || 0; o.posw += (x.position || 0) * (x.impressions || 0); o.days++;
  });
  return out;
}
function gdGaMonthly(id, from) {
  const r = gdMonthRange(from), url = "https://analyticsdata.googleapis.com/v1beta/properties/" + encodeURIComponent(id) + ":runReport";
  const ym = function (v) { return String(v).slice(0, 4) + "-" + String(v).slice(4, 6); }, out = {};
  const get = function (k) { return out[k] || (out[k] = { leadsOrg: 0, leadsAll: 0, orgSessions: 0, orgViews: 0, keyEvents: 0, sessions: 0 }); };
  const range = [{ startDate: r.start, endDate: r.end }];
  const all = gfetch(url, { dateRanges: range, dimensions: [{ name: "yearMonth" }], metrics: [{ name: "sessions" }, { name: "keyEvents" }], limit: 100 });
  (all.rows || []).forEach(function (x) { const o = get(ym(x.dimensionValues[0].value)); o.sessions += +x.metricValues[0].value; o.keyEvents += +x.metricValues[1].value; });
  const org = gfetch(url, { dateRanges: range, dimensions: [{ name: "yearMonth" }], metrics: [{ name: "sessions" }, { name: "screenPageViews" }], limit: 100,
    dimensionFilter: { filter: { fieldName: "sessionDefaultChannelGroup", stringFilter: { value: "Organic Search" } } } });
  (org.rows || []).forEach(function (x) { const o = get(ym(x.dimensionValues[0].value)); o.orgSessions += +x.metricValues[0].value; o.orgViews += +x.metricValues[1].value; });
  const leads = gfetch(url, { dateRanges: range, dimensions: [{ name: "yearMonth" }, { name: "sessionSourceMedium" }], metrics: [{ name: "eventCount" }], limit: 10000,
    dimensionFilter: { filter: { fieldName: "eventName", stringFilter: { value: "generate_lead", matchType: "EXACT" } } } });
  (leads.rows || []).forEach(function (x) {
    const o = get(ym(x.dimensionValues[0].value)), sm = String(x.dimensionValues[1].value || "").trim().toLowerCase(), n = +x.metricValues[0].value;
    if (/^tagassistant\.google\.com\s*\/\s*referral$/.test(sm)) return;
    o.leadsAll += n;
    if (/\/\s*organic$/.test(sm)) { o.leadsOrg += n; o.srcOrg = o.srcOrg || {}; o.srcOrg[sm] = (o.srcOrg[sm] || 0) + n; }
  });
  return out;
}
function gdataMonthlyHub(q, meRow, owner) {
  if (!gdataAllowed(meRow, owner)) return { ok: false, error: "not allowed" };
  const gsc = String(q.gsc || "").slice(0, 300), ga = String(q.ga || "").replace(/\D/g, "").slice(0, 20), from = String(q.from || "").slice(0, 7);
  const ck = "gd:m:" + Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, gsc + "|" + ga + "|" + from));
  if (!q.force) { const hit = cacheBigGet(ck); if (hit) return hit; }
  const out = { ok: true, at: now(), from: from, today: gdYmd(new Date()), gsc: null, ga: null, errs: [] };
  const remotes = gdataRemotes(), p = remotes.length ? (cacheBigGet("gd:props") || gdataPropsHub({ force: false }, meRow, true)) : null;
  const hubOf = function (kind) {
    if (!p) return -1;
    if (kind === "gsc") return gsc in (p.gscHub || {}) ? p.gscHub[gsc] : -1;
    const x = (p.ga || []).find(function (y) { return y.id === ga; }); return x ? x.hub : -1;
  };
  const hg = gsc ? hubOf("gsc") : -1, ha = ga ? hubOf("ga") : -1;
  if (gsc && hg >= 0 && remotes[hg]) { try { out.gsc = gdataAsk(remotes[hg], { action: "gdataMonthly", gsc: gsc, from: from, force: !!q.force }).gsc; } catch (e) { out.errs.push("Search Console: " + e.message); } }
  else if (gsc) { try { out.gsc = gdGscMonthly(gsc, from); } catch (e) { out.errs.push("Search Console: " + e.message); } }
  if (ga && ha >= 0 && remotes[ha]) { try { out.ga = gdataAsk(remotes[ha], { action: "gdataMonthly", ga: ga, from: from, force: !!q.force }).ga; } catch (e) { out.errs.push("Analytics: " + e.message); } }
  else if (ga) { try { out.ga = gdGaMonthly(ga, from); } catch (e) { out.errs.push("Analytics: " + e.message); } }
  cacheBig(ck, out, gdKeepOrFill(ck, out, ["gsc", "ga"]));
  return out;
}
// ---- Technical checklist (Site monitor › Export report › Initial Technical Checklist): the two checks
// only Search Console can answer for one property - its submitted sitemaps, and low-value pages
// (last 90 days, 3-day delay: pages with at most 1 click and 10 impressions).
function gdGscCheck(site) {
  const base = "https://www.googleapis.com/webmasters/v3/sites/" + encodeURIComponent(site);
  const sm = gfetch(base + "/sitemaps");
  const day = function (n) { return Utilities.formatDate(new Date(Date.now() - n * 86400000), "UTC", "yyyy-MM-dd"); };
  const rows = gfetch(base + "/searchAnalytics/query", { startDate: day(93), endDate: day(3), dimensions: ["page"], rowLimit: 25000 }).rows || [];
  const low = rows.filter(function (r) { return (r.clicks || 0) <= 1 && (r.impressions || 0) <= 10; }).length;
  return { sitemaps: (sm.sitemap || []).map(function (x) { return String(x.path || ""); }), pages: rows.length, low: low };
}
function gdataGscCheckHub(q, meRow, owner) {
  if (!gdataAllowed(meRow, owner)) return { ok: false, error: "not allowed" };
  const gsc = String(q.gsc || "").slice(0, 300);
  if (!gsc) return { ok: false, error: "no Search Console property" };
  const remotes = gdataRemotes(), p = remotes.length ? (cacheBigGet("gd:props") || gdataPropsHub({ force: false }, meRow, true)) : null;
  const hi = p && gsc in (p.gscHub || {}) ? p.gscHub[gsc] : -1;
  try {
    if (hi >= 0 && remotes[hi]) return gdataAsk(remotes[hi], { action: "gdataGscCheck", gsc: gsc });
    return Object.assign({ ok: true }, gdGscCheck(gsc));
  } catch (e) { return { ok: false, error: e.message }; }
}
// ---- Key insights (Insights › Teams › Search & traffic): the searches and pages whose clicks or
// impressions fell / rose most between two date ranges. Same shape as gscMoves in lib-gdata.js.
function gdMoves(cur, prev) {
  const m = {};
  const put = function (rows, a) { (rows || []).forEach(function (r) { const k = String(r.keys[0]), o = m[k] || (m[k] = { k: k.slice(0, 500), c: 0, cb: 0, i: 0, ib: 0, p: null, pb: null }); if (a) { o.c = r.clicks || 0; o.i = r.impressions || 0; o.p = r.position; } else { o.cb = r.clicks || 0; o.ib = r.impressions || 0; o.pb = r.position; } }); };
  put(cur, true); put(prev, false);
  const all = Object.keys(m).map(function (k) { return m[k]; });
  const top = function (f, g, s) { return all.filter(function (x) { return (x[f] - x[g]) * s > 0; }).sort(function (x, y) { return ((y[f] - y[g]) - (x[f] - x[g])) * s || y.ib + y.i - x.ib - x.i; }).slice(0, 10); };
  return { clicks: { down: top("c", "cb", -1), up: top("c", "cb", 1) }, imp: { down: top("i", "ib", -1), up: top("i", "ib", 1) } };
}
function gdataMovesHub(q, meRow, owner) {
  if (!gdataAllowed(meRow, owner)) return { ok: false, error: "not allowed" };
  const gsc = String(q.gsc || "").slice(0, 300), a = q.a || [], b = q.b || [], day = /^\d{4}-\d{2}-\d{2}$/;
  if (!gsc || ![a[0], a[1], b[0], b[1]].every(function (d) { return day.test(String(d)); })) return { ok: false, error: "no Search Console property or dates" };
  const ck = "gd:v:" + Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, [gsc, a[0], a[1], b[0], b[1]].join("|")));
  const hit = cacheBigGet(ck); if (hit) return hit;
  const remotes = gdataRemotes(), p = remotes.length ? (cacheBigGet("gd:props") || gdataPropsHub({ force: false }, meRow, true)) : null;
  const hi = p && gsc in (p.gscHub || {}) ? p.gscHub[gsc] : -1;
  let res;
  try {
    if (hi >= 0 && remotes[hi]) {
      try { res = gdataAsk(remotes[hi], { action: "gdataMoves", gsc: gsc, a: a, b: b }); }
      catch (e) { return { ok: false, error: e.message === "unknown action" ? "old data hub: " + (remotes[hi].account || "") : e.message }; }
    } else {
      const url = "https://www.googleapis.com/webmasters/v3/sites/" + encodeURIComponent(gsc) + "/searchAnalytics/query";
      const get = function (r, dim) { return gfetch(url, { startDate: r[0], endDate: r[1], dimensions: [dim], rowLimit: 25000 }).rows; };
      res = { ok: true, at: now(), q: gdMoves(get(a, "query"), get(b, "query")), pg: gdMoves(get(a, "page"), get(b, "page")) };
    }
  } catch (e) { return { ok: false, error: e.message }; }
  cacheBig(ck, res, 21600);
  return res;
}
// Admin › Team hub › Google data hubs: add { url, key }, remove an index, or just list (keys never sent back).
function gdataHubs(q) {
  let list = gdataRemotes();
  if (q.add) {
    const url = String(q.add.url || "").trim(), key = String(q.add.key || "").trim();
    if (!/^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(url)) return { ok: false, error: "That isn't a web app link (https://script.google.com/macros/s/…/exec)." };
    if (!/^[A-Za-z0-9]{24,64}$/.test(key)) return { ok: false, error: "Missing the data hub's key - copy the data hub script again." };
    try { const t = gdataAsk({ url: url, key: key }, { action: "gdataProps", force: true }); list = list.filter(function (h) { return h.url !== url; }); list.push({ url: url, key: key, account: String(t.account || "") }); }
    catch (e) { return { ok: false, error: "The data hub didn't answer: " + e.message }; }
  }
  if (q.keyFor != null) { const h = list[Number(q.keyFor)]; return h ? { ok: true, key: h.key, account: h.account || "" } : { ok: false, error: "no such data hub" }; }
  if (q.remove != null) list = list.filter(function (h, i) { return i !== Number(q.remove); });
  // Admin › Check data hub versions: each data hub's own page says which script version it runs (no key needed).
  if (q.check) {
    const res = UrlFetchApp.fetchAll(list.map(function (h) { return { url: h.url, muteHttpExceptions: true, followRedirects: true }; }));
    const vers = res.map(function (r) { try { const j = JSON.parse(r.getContentText()); return { v: String(j.version || ""), e: "" }; } catch (e) { return { v: "", e: "HTTP " + r.getResponseCode() }; } });
    return { ok: true, checked: true, hubVersion: HUB_VERSION, hubs: list.map(function (h, i) { return { i: i, account: h.account || "", url: h.url.replace(/\/s\/(.{6}).*(.{4})\/exec$/, "/s/$1…$2/exec"), version: vers[i].v, verErr: vers[i].e }; }) };
  }
  if (q.add || q.remove != null) { props().setProperty("GDATA_HUBS", JSON.stringify(list)); CacheService.getScriptCache().remove("gd:props"); }
  return { ok: true, hubs: list.map(function (h, i) { return { i: i, account: h.account || "", url: h.url.replace(/\/s\/(.{6}).*(.{4})\/exec$/, "/s/$1…$2/exec") }; }) };
}
// ---------- Client report recipes (Site monitor › 📄 Export report) ----------
// Each client's fixed report recipe (format, title, Chrome profile, GA property, note,
// delivered history) lives HERE, never in the extension's public code. Admins save the
// list (Admin › Team hub › Report recipes); everyone's extension reads it. Delivered totals
// (what each month's client report printed) are recorded after every export, so next
// month's "rose from N" always matches what the client was sent. Script Properties keep 9
// KB a value, so both are stored in chunks.
function bigPropGet(name) {
  const p = props(), n = Number(p.getProperty(name + "_n") || 0);
  let s = ""; for (let i = 0; i < n; i++) s += p.getProperty(name + "_" + i) || "";
  return s;
}
function bigPropSet(name, s) {
  const p = props(), old = Number(p.getProperty(name + "_n") || 0), parts = [];
  for (let i = 0; i < s.length; i += 8000) parts.push(s.slice(i, i + 8000));
  const m = {}; parts.forEach(function (x, i) { m[name + "_" + i] = x; }); m[name + "_n"] = String(parts.length);
  p.setProperties(m);
  for (let i = parts.length; i < old; i++) p.deleteProperty(name + "_" + i);
}
function recipesGet(q, meRow, owner) {
  if (!gdataAllowed(meRow, owner)) return { ok: false, error: "not allowed" };
  return { ok: true, recipes: js(bigPropGet("REPORT_RECIPES"), []), delivered: js(bigPropGet("REPORT_DELIVERED"), {}) };
}
function recipesSave(q) {
  let list;
  try { list = JSON.parse(String(q.json || "")); } catch (e) { return { ok: false, error: "That isn't valid JSON: " + e.message }; }
  if (!Array.isArray(list)) return { ok: false, error: "Recipes must be a list [ … ]." };
  for (let i = 0; i < list.length; i++) { const r = list[i]; if (!r || !r.key || !r.name || !r.format) return { ok: false, error: "Recipe " + (i + 1) + " needs key, name and format." }; }
  const s = JSON.stringify(list);
  if (s.length > 200000) return { ok: false, error: "Too big (over 200 KB)." };
  bigPropSet("REPORT_RECIPES", s);
  return { ok: true, count: list.length };
}
// ---------- Technical reports (Site monitor › Export report: Initial Technical Checklist,
// Initial Technical Stats, Technical Win) ----------
// The extension runs the checks and takes the screenshots; the hub writes them into Google
// Sheets and Docs as ITS account, so share the checklist sheet and the Drive folder with it
// (Editor). TECH_CFG = the hidden settings admins edit (selectors, crops, sheet, folder,
// accounts and their domains). TECH_DOCS { [domain]: { initial, win, sheet, at } } remembers
// each site's Initial Technical Stats doc so its Technical Win can copy it.
function techCfgGet(q, meRow, owner) {
  if (!gdataAllowed(meRow, owner)) return { ok: false, error: "not allowed" };
  const cfg = js(bigPropGet("TECH_CFG"), {}), via = String(cfg.docs_account || "").toLowerCase();
  const writer = via && gdataRemotes().some(function (x) { return String(x.account || "").toLowerCase() === via; }) ? via : Session.getEffectiveUser().getEmail();
  return { ok: true, cfg: cfg, docs: js(bigPropGet("TECH_DOCS"), {}), account: writer, hubAccount: Session.getEffectiveUser().getEmail() };
}
function techCfgSave(q) {
  let c;
  try { c = JSON.parse(String(q.json || "")); } catch (e) { return { ok: false, error: "That isn't valid JSON: " + e.message }; }
  if (!c || typeof c !== "object" || Array.isArray(c)) return { ok: false, error: "The settings must be one { … } object." };
  const s2 = JSON.stringify(c);
  if (s2.length > 200000) return { ok: false, error: "Too big (over 200 KB)." };
  bigPropSet("TECH_CFG", s2);
  return { ok: true };
}
function techRemember(domain, patch) {
  const lock = LockService.getScriptLock();
  try { lock.waitLock(20000); } catch (e) { return; }
  try {
    const d = js(bigPropGet("TECH_DOCS"), {});
    d[domain] = Object.assign(d[domain] || {}, patch, { at: now() });
    bigPropSet("TECH_DOCS", JSON.stringify(d));
  } finally { lock.releaseLock(); }
}
function techDomain(q) { return String(q.domain || "").toLowerCase().replace(/[^a-z0-9.-]/g, "").slice(0, 100); }
function techDocId(v) { const m = String(v || "").match(/\/d\/([A-Za-z0-9_-]{20,})/) || String(v || "").match(/^([A-Za-z0-9_-]{20,})$/); return m ? m[1] : ""; }
function techFolder(q) { const fid = (String(q.folderId || "").match(/folders\/([A-Za-z0-9_-]{10,})/) || [])[1] || String(q.folderId || "").trim(); try { return fid ? DriveApp.getFolderById(fid) : null; } catch (e) { throw new Error("The Drive folder in the technical report settings can't be opened - share it with " + Session.getEffectiveUser().getEmail() + " (Editor)."); } }
// The checklist sheet. With a sheet link in Admin › Technical reports (optional): a tab per site in
// that sheet, as the earlier tool did. Without one (or if it can't be opened): like the Initial
// Technical Stats doc - each site gets its own "Initial Technical Checklist - <domain>" sheet in the
// reports folder, remembered (TECH_DOCS[domain].sheetId) so a re-run updates the same one.
function techSpreadsheet(q, domain) {
  const id = techDocId(q.sheetId);
  if (id) { try { return { ss: SpreadsheetApp.openById(id) }; } catch (e) {} }
  const known = String(q.knownSheetId || "") || (js(bigPropGet("TECH_DOCS"), {})[domain] || {}).sheetId;
  if (known) { try { return { ss: SpreadsheetApp.openById(known), own: true }; } catch (e) {} }
  const f = techFolder(q);
  const ss = SpreadsheetApp.create("Initial Technical Checklist - " + domain);
  if (f) DriveApp.getFileById(ss.getId()).moveTo(f);
  techSheetLayout(ss.getSheets()[0].setName(String(q.worksheet || "Checklist")), q.items);
  techRemember(domain, { sheetId: ss.getId() });
  return { ss: ss, own: true, made: true, why: id ? "the sheet link in Admin › Technical reports can't be opened by " + Session.getEffectiveUser().getEmail() : "" };
}
// The checklist layout: headers, the check names in Sub Checklist from row 3, widths.
function techSheetLayout(sh, items0) {
  const items = (items0 || []).map(String);
  sh.getRange(1, 1, 1, 6).setValues([["Checklist Elements", "Sub Checklist", "Status", "Remarks", "Links", "Recommendation"]]).setFontWeight("bold").setBackground("#1f3864").setFontColor("#ffffff");
  if (items.length) sh.getRange(3, 2, items.length, 1).setValues(items.map(function (x) { return [x]; }));
  sh.setColumnWidth(1, 220); sh.setColumnWidth(2, 300); sh.setColumnWidth(3, 80); sh.setColumnWidth(4, 380); sh.setColumnWidth(5, 260); sh.setColumnWidth(6, 340);
  sh.getRange(1, 1, Math.max(3, items.length + 2), 6).setWrap(true).setVerticalAlignment("top");
  sh.setFrozenRows(1);
}
// Initial Technical Checklist: the template tab duplicated per domain (or that domain's tab
// updated), URL in A2, each item row (Sub Checklist, from row 3) filled with its result.
// q.results { [check name]: { status, remarks, links, recommendation } }.
function techSheet(q, meRow, owner) {
  if (!gdataAllowed(meRow, owner)) return { ok: false, error: "not allowed" };
  const domain = techDomain(q);
  if (!domain) return { ok: false, error: "no domain" };
  const fw = techFwd("techSheet", q); if (fw) { if (fw.ok) techRemember(domain, Object.assign({ sheet: fw.url }, fw.sheetId ? { sheetId: fw.sheetId } : {})); return fw; }
  try {
    const got = techSpreadsheet(q, domain), ss = got.ss;
    let sh, tabName;
    if (got.own) { sh = ss.getSheets()[0]; tabName = sh.getName(); } // this site's own sheet
    else {
      const tplName = String(q.worksheet || "Checklist"), tpl = ss.getSheetByName(tplName);
      tabName = domain.replace(/[\/:?*\[\]]/g, "-").slice(0, 100);
      sh = ss.getSheetByName(tabName);
      if (!sh && tpl) sh = tpl.copyTo(ss).setName(tabName);
      if (!sh) { sh = ss.insertSheet(tabName); techSheetLayout(sh, q.items); } // a sheet of someone's own without the template tab
    }
    const vals = sh.getDataRange().getValues(), head = (vals[0] || []).map(function (h) { return String(h).toLowerCase(); });
    const col = {};
    head.forEach(function (h, i) {
      if (h.indexOf("checklist elements") >= 0) col.el = i;
      else if (h.indexOf("sub checklist") >= 0) col.sub = i;
      else if (h.indexOf("status") >= 0) col.status = i;
      else if (h.indexOf("remark") >= 0) col.remarks = i;
      else if (h.indexOf("link") >= 0) col.links = i;
      else if (h.indexOf("recommendation") >= 0) col.recommendation = i;
    });
    if (col.sub == null) return { ok: false, error: "The checklist tab has no \"Sub Checklist\" column." };
    sh.getRange(2, (col.el == null ? 0 : col.el) + 1).setValue(String(q.url || ""));
    const res = q.results || {}, names = Object.keys(res);
    let filled = 0;
    for (let r = 2; r < vals.length; r++) {
      const item = String(vals[r][col.sub] || "").trim();
      if (!item) continue;
      const k = res[item] ? item : names.find(function (n) { return item.toLowerCase().indexOf(n.toLowerCase()) >= 0; });
      if (!k) continue;
      const x = res[k];
      ["status", "remarks", "links", "recommendation"].forEach(function (f) { if (col[f] != null) sh.getRange(r + 1, col[f] + 1).setValue(String(x[f] == null ? "" : x[f]).slice(0, 5000)); });
      if (col.status != null) {
        const pass = x.status === "Pass", cell = sh.getRange(r + 1, col.status + 1);
        cell.setBackground(pass ? "#b3e6b3" : "#f2b3b3").setFontColor(pass ? "#008000" : "#cc0000").setFontWeight("bold");
      }
      filled++;
    }
    if (col.status != null && vals.length > 2) {
      try {
        const st = sh.getRange(3, col.status + 1, vals.length - 2, 1);
        if (!st.getDataValidation()) st.setDataValidation(SpreadsheetApp.newDataValidation().requireValueInList(["Pass", "Fail"], true).setAllowInvalid(true).build());
      } catch (e) {} // a dropdown is a nicety: never lose the results over it
    }
    const url = ss.getUrl() + "#gid=" + sh.getSheetId();
    techRemember(domain, { sheet: url });
    return { ok: true, url: url, tab: tabName, filled: filled, sheet: ss.getName(), made: !!got.made, why: got.why || "", sheetId: got.own ? ss.getId() : "" };
  } catch (e) { return { ok: false, error: e.message }; }
}
function techKey(t) { return String(t || "").trim().replace(/[:\s]+$/, ""); }
// A section heading as people write it in an Initial doc - any case, Heading / bold / plain text, with
// or without ":" - as its name here ("" = not a section heading). E.g. "pagespeed mobile", "PSI: Mobile",
// "Page Speed Insights - Mobile", "Core Web Vitals (Desktop)", "GSC Crawl Stats Score", "SEMRUSH".
function techSection(text) {
  const t = String(text || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  if (!t || t.length > 45) return ""; // a sentence, not a heading
  const dev = /\bmobile\b/.test(t) ? "Mobile" : /\bdesktop\b/.test(t) ? "Desktop" : "";
  if (dev) {
    const rest = t.replace(/\b(mobile|desktop)\b/, " ").replace(/\b(status|report|data|score|results?|for|on)\b/g, " ").replace(/\s+/g, " ").trim();
    if (/^(cwv|core web vitals?)$/.test(rest)) return "CWV: " + dev;
    if (/^(page ?speed|psi)( insights?)?$/.test(rest)) return "PageSpeed: " + dev;
    return "";
  }
  if (/^(gsc |google search console |search console )?crawl stats? (health )?score$/.test(t)) return "GSC: Crawl Stats Score";
  if (/^(gsc |google search console |search console )?crawl stats?$/.test(t)) return "GSC: Crawl Stats";
  if (/^semrush( site)?( audit| health( score)?)?$/.test(t)) return "Semrush";
  if (/^site structure$/.test(t)) return "Site Structure";
  return "";
}
function techIsInit(t) { return /^\s*initial (status|score)\b/i.test(String(t || "")); }
function techBlob(b64, name, mime) { return Utilities.newBlob(Utilities.base64Decode(String(b64)), mime || "image/png", name || "shot.png"); }
function techFit(img, w) { const W = img.getWidth(), H = img.getHeight(); if (W > 0) img.setWidth(w).setHeight(Math.round(H * w / W)); return img; }
// Initial Technical Stats: a new Doc in the folder, the Python tool's layout.
// q.sections [{ label, png }], q.psiLink, q.gscScore, q.gscStats.
function techInitialDoc(q, meRow, owner) {
  if (!gdataAllowed(meRow, owner)) return { ok: false, error: "not allowed" };
  const domain = techDomain(q);
  if (!domain) return { ok: false, error: "no domain" };
  const fw = techFwd("techInitialDoc", q); if (fw && fw.ok) { if (!fw.own) techRemember(domain, { initial: fw.id, scores: q.scores || null }); return fw; }
  const fwErr = fw ? fw.error : ""; // the "Make Docs as" account failed: this hub's own account tries
  try {
    if (q.myDoc) { const t = techMyTab(q); techWriteInitial(t.body, q); t.doc.saveAndClose(); return { ok: true, url: t.url, own: true, docId: t.docId, tabId: t.tabId }; }
    const folder = techFolder(q);
    const nd = techNewDoc("Initial Technical Stats -" + domain + "  ", folder), doc = nd.doc;
    doc.saveAndClose();
    try { techFormatInitial(doc.getId(), q, folder); } // the reference tool's own layout (stats_automation.py)
    catch (e) { try { DriveApp.getFileById(doc.getId()).setTrashed(true); } catch (e2) {} throw e; } // no half-made doc left behind
    techRemember(domain, { initial: doc.getId(), scores: q.scores || null });
    return { ok: true, url: doc.getUrl(), id: doc.getId(), ref: true, note: [fwErr ? "made as " + Session.getEffectiveUser().getEmail() + " because " + fwErr : "", nd.note].filter(function (x) { return x; }).join(" · ") };
  } catch (e) { return { ok: false, error: (fwErr ? fwErr + " · " + Session.getEffectiveUser().getEmail() + " couldn't either: " : "") + e.message }; }
}
function techWriteInitial(body, q) {
    const H2 = DocumentApp.ParagraphHeading.HEADING2, H3 = DocumentApp.ParagraphHeading.HEADING3;
    const first = body.getParagraphs()[0];
    first.setText("PageSpeed Insight:"); first.editAsText().setBold(true);
    const link = String(q.psiLink || "");
    if (link) { const lp = body.appendParagraph(link); lp.editAsText().setBold(false).setLinkUrl(link); }
    body.appendParagraph("").editAsText().setBold(false);
    (q.sections || []).forEach(function (s, i) {
      if (i > 0) body.appendPageBreak();
      body.appendParagraph(String(s.label)).setHeading(H2);
      if (s.label === "GSC: Crawl Stats Score") body.appendParagraph("Initial Score: " + (q.gscScore || "N")).setHeading(H3);
      else if (s.label === "GSC: Crawl Stats" && q.gscStats) { const t = body.appendParagraph(String(q.gscStats)); t.setHeading(DocumentApp.ParagraphHeading.NORMAL); t.editAsText().setBold(true); }
      if (s.png) techFit(body.appendParagraph("").setHeading(DocumentApp.ParagraphHeading.NORMAL).appendInlineImage(techBlob(s.png, s.label + ".png")), 624);
      body.appendParagraph("").setHeading(DocumentApp.ParagraphHeading.NORMAL);
    });
    body.appendPageBreak();
    body.appendParagraph("Semrush").setHeading(H2);
    body.appendParagraph("Initial Status - [X Health Score]").setHeading(H3);
    body.appendParagraph("\n\n").setHeading(DocumentApp.ParagraphHeading.NORMAL);
    body.appendPageBreak();
    body.appendParagraph("Site Structure").setHeading(H2);
    body.appendParagraph("Initial Status").setHeading(H3);
    body.appendParagraph("\n\n").setHeading(DocumentApp.ParagraphHeading.NORMAL);
}
// ---- The reference tool's own method (stats_automation.py _format_initial_report / _format_win_report),
// through the Docs API: Initial = a new doc written from index 1; Win = a COPY of the Initial doc edited
// in place (headings normalised, blank gaps removed, "Initial Status" added where missing, then under each
// section's initial screenshot: "Current Status" / "Current Score: N" + today's screenshot). Screenshots go
// in by link: each is saved in the reports folder, readable by anyone with the link, as the tool did.
function techDocGet(id) { return gfetch("https://docs.googleapis.com/v1/documents/" + id); }
function techDocUpd(id, reqs) { if (reqs && reqs.length) gfetch("https://docs.googleapis.com/v1/documents/" + id + ":batchUpdate", { requests: reqs }); }
function techContent(id) { return ((techDocGet(id).body || {}).content) || []; }
function techPText(el) { return ((el.paragraph && el.paragraph.elements) || []).map(function (r) { return r.textRun ? r.textRun.content : ""; }).join(""); }
function techPImg(el) { return ((el.paragraph && el.paragraph.elements) || []).some(function (r) { return !!r.inlineObjectElement; }); }
function techPst(si, ei, style, fields) { return { updateParagraphStyle: { range: { startIndex: si, endIndex: ei }, paragraphStyle: style, fields: fields } }; }
const TECH_PSF = "namedStyleType,keepWithNext,pageBreakBefore";
// A new Doc in the reports folder - or this account's My Drive when Drive won't let it put files there.
function techNewDoc(name, folder) {
  const doc = DocumentApp.create(name);
  let note = "";
  if (folder) { try { DriveApp.getFileById(doc.getId()).moveTo(folder); } catch (e) { note = "saved in " + Session.getEffectiveUser().getEmail() + "'s My Drive - it can't add files to the reports folder (" + e.message + "): share the folder with it as Editor"; } }
  return { doc: doc, note: note };
}
// Everything in a doc (or one tab) appended to another body: paragraphs (with their images), lists, tables.
function techCloneBody(src, dst) {
  const T = DocumentApp.ElementType, n = src.getNumChildren();
  for (let i = 0; i < n; i++) {
    const c = src.getChild(i), t = c.getType();
    if (t === T.PARAGRAPH) dst.appendParagraph(c.copy().asParagraph());
    else if (t === T.LIST_ITEM) dst.appendListItem(c.copy().asListItem());
    else if (t === T.TABLE) dst.appendTable(c.copy().asTable());
  }
  if (dst.getNumChildren() > 1) dst.getChild(0).removeFromParent(); // the new doc's own empty first line
}
// The Win's starting point, as the Python tool makes it: a copy of the Initial. When Drive won't copy it
// ("Access denied: DriveApp" - this account only views it and copying is off for viewers - or the Initial
// is a tab of a bigger doc), its content is copied into a new doc instead: reading it is enough for that.
function techCloneInitial(id, tab, name, folder) {
  const me = Session.getEffectiveUser().getEmail();
  let why = "";
  if (!tab) {
    let src = null;
    try { src = DriveApp.getFileById(id); } catch (e) { why = e.message; }
    if (src) {
      try { const c = folder ? src.makeCopy(name, folder) : src.makeCopy(name); return { id: c.getId(), url: c.getUrl(), how: "copy" }; } catch (e) { why = e.message; }
      if (folder) { try { const c = src.makeCopy(name); return { id: c.getId(), url: c.getUrl(), how: "copy", note: "saved in " + me + "'s My Drive - it can't add files to the reports folder: share the folder with it as Editor" }; } catch (e) {} }
    }
  }
  let sd;
  try { sd = DocumentApp.openById(id); } catch (e) { throw new Error("The Initial Technical Stats doc can't be opened by " + me + " - share it with that account (Viewer is enough)" + (why ? " (" + why + ")" : "") + "."); }
  const body = tab ? sd.getTab(tab).asDocumentTab().getBody() : sd.getBody();
  const nd = techNewDoc(name, folder);
  techCloneBody(body, nd.doc.getBody());
  nd.doc.saveAndClose();
  const notes = [tab ? "" : "Drive wouldn't copy the Initial doc (" + (why || "no access") + "), so its content was copied into a new doc", nd.note].filter(function (x) { return x; });
  return { id: nd.doc.getId(), url: nd.doc.getUrl(), how: "clone", note: notes.join(" · ") };
}
// Screenshots go into the doc from their own image data - never through a link shared with "anyone"
// (Drive may refuse that: "Access denied: DriveApp"). The Docs API edits put a one-line marker where each
// screenshot goes (same place, same styles); then DocumentApp swaps each marker for its image. No
// screenshot files are left in Drive and nothing is shared.
function techShotName(label) { return { "CWV: Mobile": "ps_mobile_cwv.png", "CWV: Desktop": "ps_desktop_cwv.png", "PageSpeed: Mobile": "ps_mobile_metrics.png", "PageSpeed: Desktop": "ps_desktop_metrics.png", "GSC: Crawl Stats Score": "gsc_crawl_near_top.png", "GSC: Crawl Stats": "gsc_crawl_breakdown.png" }[label] || String(label).replace(/[^A-Za-z0-9]+/g, "_") + ".png"; }
function techImgMark(list, s) { list.push(s); return "[[pcm-shot-" + (list.length - 1) + "]]"; }
function techPutImages(docId, list, widthPt) {
  if (!list.length) return 0;
  const doc = DocumentApp.openById(docId), body = doc.getBody(), px = Math.min(624, Math.round((Number(widthPt) || 450) * 4 / 3)); // pt -> px, at most the page width
  let n = 0;
  list.forEach(function (s, i) {
    const hit = body.findText("\\[\\[pcm-shot-" + i + "\\]\\]");
    if (!hit) return;
    const t = hit.getElement().asText(), p = t.getParent();
    t.deleteText(hit.getStartOffset(), hit.getEndOffsetInclusive());
    techFit(p.asParagraph().insertInlineImage(0, techBlob(s.png, techShotName(s.label), s.mime)), px);
    n++;
  });
  doc.saveAndClose();
  return n;
}
// _format_initial_report
function techFormatInitial(docId, q, folder) {
  const reqs = [], shots = []; let cursor = 1;
  const w = Number(q.imgWidthInitial) || 500;
  const addText = function (txt, o) {
    o = o || {};
    reqs.push({ insertText: { location: { index: cursor }, text: txt } });
    const ts = { bold: !!o.bold, fontSize: { magnitude: o.size || 11, unit: "PT" } };
    if (o.link) { ts.link = { url: o.link }; ts.foregroundColor = { color: { rgbColor: { red: 0, green: 0.36, blue: 0.75 } } }; }
    reqs.push({ updateTextStyle: { range: { startIndex: cursor, endIndex: cursor + txt.length }, textStyle: ts, fields: "bold,fontSize,link,foregroundColor" } });
    if (o.normal) reqs.push(techPst(cursor, cursor + txt.length, { namedStyleType: "NORMAL_TEXT" }, "namedStyleType"));
    cursor += txt.length;
  };
  const addHeading = function (txt, level, pb) {
    const c = txt + "\n";
    reqs.push({ insertText: { location: { index: cursor }, text: c } });
    const st = { namedStyleType: "HEADING_" + (level || 2), keepWithNext: true };
    if (pb) st.pageBreakBefore = true;
    reqs.push(techPst(cursor, cursor + c.length, st, TECH_PSF));
    cursor += c.length;
  };
  const psi = String(q.psiLink || "");
  addText("PageSpeed Insight:\n", { bold: true });
  addText(psi + "\n\n", { link: psi || null });
  (q.sections || []).forEach(function (s, i) {
    addHeading(String(s.label), 2, i > 0);
    if (s.label === "GSC: Crawl Stats Score") addHeading("Initial Score: " + (q.gscScore || "N"), 3);
    else if (s.label === "GSC: Crawl Stats" && q.gscStats) addText(String(q.gscStats) + "\n\n", { bold: true, normal: true });
    if (s.png) { const m = techImgMark(shots, s); reqs.push({ insertText: { location: { index: cursor }, text: m } }); cursor += m.length; }
    addText("\n");
  });
  addHeading("Semrush", 2, true);
  addHeading("Initial Status - [X Health Score]", 3);
  addText("\n\n\n");
  addHeading("Site Structure", 2, true);
  addHeading("Initial Status", 3);
  addText("\n\n\n");
  techDocUpd(docId, reqs);
  techPutImages(docId, shots, w);
}
// _format_win_report, on the copy.
function techFormatWin(docId, q, folder) {
  const isMain = function (t) { return !!techSection(t); };
  const w = Number(q.imgWidthWin) || 450;
  let content = techContent(docId);
  const paras = function () { return content.filter(function (el) { return !!el.paragraph; }); };
  // A. main headings -> Heading 2, a page break before all but the first (style only).
  let heads = paras().filter(function (el) { return isMain(techPText(el).trim()); });
  if (heads.length) {
    techDocUpd(docId, heads.map(function (el, i) { return techPst(el.startIndex, el.endIndex, { namedStyleType: "HEADING_2", keepWithNext: true, pageBreakBefore: i > 0 }, TECH_PSF); }));
    content = techContent(docId);
  }
  // B. blank paragraphs just before a later heading (they'd make a blank page), never an image's.
  if (heads.length > 1) {
    const ps = paras(), starts = ps.filter(function (el) { return isMain(techPText(el).trim()); }).map(function (el) { return el.startIndex; }).sort(function (a, b) { return a - b; });
    const del = [];
    starts.slice(1).forEach(function (hs) {
      for (let i = ps.length - 1; i >= 0; i--) {
        const p = ps[i];
        if (p.endIndex > hs) continue;
        if (techPImg(p)) break;
        if (techPText(p).trim() === "") del.push([p.startIndex, p.endIndex]); else break;
      }
    });
    if (del.length) {
      del.sort(function (a, b) { return b[0] - a[0]; });
      techDocUpd(docId, del.map(function (r) { return { deleteContentRange: { range: { startIndex: r[0], endIndex: r[1] } } }; }));
      content = techContent(docId);
    }
  }
  // Each section gets its "Initial Status" (GSC score: "Initial Score: N", Semrush: "... - [X Health Score]") when missing.
  const label0 = function (k) { return k === "GSC: Crawl Stats Score" ? "Initial Score: N" : k === "Semrush" ? "Initial Status - [X Health Score]" : "Initial Status"; };
  const flat = paras().map(function (el) { return [el.startIndex, el.endIndex, techPText(el).trim()]; });
  const miss = [];
  flat.forEach(function (f, i) {
    if (!isMain(f[2])) return;
    let found = false;
    for (let j = i + 1; j < flat.length; j++) { const t2 = flat[j][2]; if (isMain(t2)) break; if (techIsInit(t2)) { found = true; break; } }
    if (!found) miss.push([f[1], label0(techSection(f[2]))]);
  });
  if (miss.length) {
    miss.sort(function (a, b) { return b[0] - a[0]; });
    const r = [];
    miss.forEach(function (m) { const t = m[1] + "\n"; r.push({ insertText: { location: { index: m[0] }, text: t } }, techPst(m[0], m[0] + t.length, { namedStyleType: "HEADING_3", keepWithNext: true, pageBreakBefore: false }, TECH_PSF)); });
    techDocUpd(docId, r);
    content = techContent(docId);
  }
  // C. tighten: the initial screenshot right under its "Initial ..." line and under its heading.
  {
    const ps = paras(), styles = [], gaps = [];
    const imgStyle = function (p) { styles.push(techPst(p.startIndex, p.endIndex, { pageBreakBefore: false, keepWithNext: false }, "pageBreakBefore,keepWithNext")); };
    ps.forEach(function (p, i) {
      const t = techPText(p).trim();
      if (!techIsInit(t)) return;
      const blanks = [];
      for (let j = i + 1; j < ps.length; j++) {
        const f = ps[j];
        if (techPImg(f)) { imgStyle(f); blanks.forEach(function (b) { gaps.push(b); }); break; }
        if (techPText(f).trim() === "") blanks.push(f.startIndex + ":" + f.endIndex); else break;
      }
    });
    ps.forEach(function (p, i) {
      if (!isMain(techPText(p).trim())) return;
      const found = [];
      for (let j = i + 1; j < ps.length; j++) {
        const f = ps[j], els = f.paragraph.elements || [], t = techPText(f).trim();
        if (techPImg(f)) { imgStyle(f); found.forEach(function (b) { gaps.push(b); }); break; }
        if (isMain(t)) break;
        if (els.some(function (r) { return !!r.pageBreak; }) || t === "") found.push(f.startIndex + ":" + f.endIndex);
      }
    });
    if (styles.length) techDocUpd(docId, styles);
    const uniq = gaps.filter(function (g, i) { return gaps.indexOf(g) === i; }).map(function (g) { return g.split(":").map(Number); }).sort(function (a, b) { return b[0] - a[0]; });
    if (uniq.length) techDocUpd(docId, uniq.map(function (r) { return { deleteContentRange: { range: { startIndex: r[0], endIndex: r[1] } } }; }));
    if (styles.length || uniq.length) content = techContent(docId);
  }
  // Semrush / Site Structure: "Initial Status" as Heading 3 and a "Current Status" after its screenshot.
  {
    let bodyEnd = content.reduce(function (m, el) { return Math.max(m, el.endIndex || 0); }, 2);
    const stat = [];
    ["Site Structure", "Semrush"].forEach(function (name) {
      for (let i = 0; i < content.length; i++) {
        const el = content[i];
        if (!el.paragraph || techSection(techPText(el)) !== name) continue;
        for (let j = i + 1; j < content.length; j++) {
          if (!content[j].paragraph) continue;
          if (isMain(techPText(content[j]))) break; // its own Initial Status, never the next section's
          if (!/initial status/i.test(techPText(content[j]))) continue;
          let img = -1;
          for (let k = j + 1; k < Math.min(j + 50, content.length); k++) {
            const c = content[k];
            if (!c.paragraph) continue;
            if (isMain(techPText(c).trim())) break; // not into the next section (the tool could; a doc without this screenshot then got it in the wrong place)
            if (c.paragraph.positionedObjectIds || techPImg(c)) { img = c.endIndex; break; }
          }
          const raw = img !== -1 ? img : content[j].endIndex;
          stat.push({ si: content[j].startIndex, ei: content[j].endIndex, at: Math.min(raw, bodyEnd - 1), text: name === "Semrush" ? "Current Status - [X Health Score]\n" : "Current Status\n" });
          break;
        }
        break;
      }
    });
    stat.sort(function (a, b) { return b.at - a.at; });
    const r = [];
    stat.forEach(function (sd) {
      r.push(techPst(sd.si, sd.ei, { namedStyleType: "HEADING_3", keepWithNext: true, pageBreakBefore: false }, TECH_PSF));
      r.push({ insertText: { location: { index: sd.at }, text: sd.text } });
      r.push(techPst(sd.at, sd.at + sd.text.length, { namedStyleType: "HEADING_3", keepWithNext: true, pageBreakBefore: false }, TECH_PSF));
    });
    if (r.length) { techDocUpd(docId, r); content = techContent(docId); }
  }
  // Today's screenshots, each under its section's initial one (bottom of the doc first).
  const bodyEnd = content.reduce(function (m, el) { return Math.max(m, el.endIndex || 0); }, 2);
  const acts = [];
  (q.sections || []).forEach(function (s) {
    const label = String(s.label);
    for (let i = 0; i < content.length; i++) {
      const el = content[i];
      if (!el.paragraph || techSection(techPText(el)) !== label) continue;
      let placed = false, end = bodyEnd - 1;
      for (let j = i + 1; j < content.length; j++) {
        if (!content[j].paragraph) continue;
        if (isMain(techPText(content[j]))) { end = content[j].startIndex; break; } // the next section: never put it there
        const run = (content[j].paragraph.elements || []).find(function (x) { return !!x.inlineObjectElement; });
        if (!run) continue;
        let hasInit = false;
        for (let k = i + 1; k < j; k++) { if (content[k].paragraph && /initial (status|score)/i.test(techPText(content[k]))) hasInit = true; }
        acts.push({ s: s, label: label, init: Math.min(run.startIndex, bodyEnd - 1), cur: Math.min(content[j].endIndex, bodyEnd - 1), head: Math.min(el.endIndex, bodyEnd - 1), imgSi: content[j].startIndex, hasInit: hasInit });
        placed = true;
        break;
      }
      // The Initial has this section but no screenshot in it (e.g. its test failed then): today's at the end of the section.
      if (!placed) acts.push({ s: s, label: label, cur: Math.min(end, bodyEnd - 1), noInitImg: true });
      break;
    }
  });
  acts.sort(function (a, b) { return b.cur - a.cur; });
  const reqs = [], shots = [];
  const lineFor = function (label) {
    if (q.lines === false) return "";
    const sc = q.scores || {}, ini = q.initialScores || {};
    if (label === "PageSpeed: Mobile") return techPsiLine("mobile", ini.mobile, sc.mobile);
    if (label === "PageSpeed: Desktop") return techPsiLine("desktop", ini.desktop, sc.desktop);
    if (label === "GSC: Crawl Stats") return techCrawlLine(q.gscStats);
    if (label === "GSC: Crawl Stats Score") return techGscLine(q.gscScore, q.gscStats, "");
    return "";
  };
  acts.forEach(function (a) {
    if (!a.s.png) return;
    const mark = techImgMark(shots, a.s), idx = a.cur;
    const ln = lineFor(a.label); // inserted first, so it ends up after the screenshot
    if (ln) { const lt = ln + "\n"; reqs.push({ insertText: { location: { index: idx }, text: lt } }); reqs.push(techPst(idx, idx + lt.length, { namedStyleType: "NORMAL_TEXT", pageBreakBefore: false, keepWithNext: false }, TECH_PSF)); }
    reqs.push({ insertText: { location: { index: idx }, text: "\n" } });
    reqs.push(techPst(idx, idx + 1, { namedStyleType: "NORMAL_TEXT", pageBreakBefore: false, keepWithNext: false }, TECH_PSF));
    reqs.push({ insertText: { location: { index: idx }, text: mark } }); // today's screenshot goes here (techPutImages)
    reqs.push(techPst(idx, idx + 1, { pageBreakBefore: false, keepWithNext: false }, "pageBreakBefore,keepWithNext"));
    if (a.label === "GSC: Crawl Stats Score") {
      const st = "Current Score: " + (q.gscScore || "N") + "\n";
      reqs.push({ insertText: { location: { index: idx }, text: st } });
      reqs.push(techPst(idx, idx + st.length, { namedStyleType: "HEADING_3", keepWithNext: true, pageBreakBefore: false }, TECH_PSF));
      if (!a.noInitImg) reqs.push(techPst(a.head, a.init, { namedStyleType: "HEADING_3", keepWithNext: true, pageBreakBefore: false }, TECH_PSF));
    } else {
      if (a.label === "GSC: Crawl Stats" && q.gscStats) {
        const sx = String(q.gscStats) + "\n";
        reqs.push({ insertText: { location: { index: idx }, text: sx } });
        reqs.push({ updateTextStyle: { range: { startIndex: idx, endIndex: idx + sx.length }, textStyle: { bold: true }, fields: "bold" } });
        reqs.push(techPst(idx, idx + sx.length, { namedStyleType: "NORMAL_TEXT", pageBreakBefore: false, keepWithNext: true }, TECH_PSF));
      }
      const cl = "Current Status\n";
      reqs.push({ insertText: { location: { index: idx }, text: cl } });
      reqs.push(techPst(idx, idx + cl.length, { namedStyleType: "HEADING_3", keepWithNext: true, pageBreakBefore: a.label === "GSC: Crawl Stats" }, TECH_PSF));
      if (!a.noInitImg) reqs.push(techPst(a.imgSi, a.imgSi + 1, { pageBreakBefore: false, keepWithNext: false }, "pageBreakBefore,keepWithNext"));
      if (!a.noInitImg && !a.hasInit) {
        const il = "Initial Status\n";
        reqs.push({ insertText: { location: { index: a.imgSi }, text: il } });
        reqs.push(techPst(a.imgSi, a.imgSi + il.length, { namedStyleType: "HEADING_3", keepWithNext: true, pageBreakBefore: false }, TECH_PSF));
      }
    }
  });
  techDocUpd(docId, reqs);
  techPutImages(docId, shots, w);
  const found = acts.map(function (a) { return a.label; });
  return { placed: acts.length, missing: (q.sections || []).map(function (x) { return String(x.label); }).filter(function (l) { return found.indexOf(l) < 0; }) };
}
// Technical Win: a copy of the site's Initial Technical Stats doc (remembered, or q.initialDoc),
// with "Current Status" and today's screenshot under each section's initial one.
function techWinDoc(q, meRow, owner) {
  if (!gdataAllowed(meRow, owner)) return { ok: false, error: "not allowed" };
  const domain = techDomain(q);
  if (!domain) return { ok: false, error: "no domain" };
  let id = techDocId(q.initialDoc) || ((js(bigPropGet("TECH_DOCS"), {})[domain] || {}).initial || "");
  const tab = String(q.initialTab || (String(q.initialDoc || "").match(/[?&]tab=([A-Za-z0-9._-]+)/) || [])[1] || "");
  if (!id && !(q.initialFile && q.initialFile.b64)) return { ok: false, reason: "noinitial", error: "No Initial Technical Stats doc is known for " + domain + "." };
  const known = js(bigPropGet("TECH_DOCS"), {})[domain] || {};
  const initialScores = q.initialScores || (known.initial && known.initial === id ? known.scores : null) || null;
  // The tab goes along too: a bare doc id made the data hub copy the whole doc (its first tab).
  const fw = techFwd("techWinDoc", q, { initialDoc: id, initialTab: tab, initialScores: initialScores }); if (fw && fw.ok) { if (!q.myDoc) techRemember(domain, { win: fw.id, initial: fw.initial || id }); return fw; }
  const fwErr = fw ? fw.error : ""; // the "Make Docs as" account failed: this hub's own account tries
  q.initialScores = initialScores;
  // An attached Word file: made into a Google Doc first (that new Doc is the Initial from now on).
  if (q.initialFile && q.initialFile.b64) { try { id = techImportDocx(q); } catch (e) { return { ok: false, error: "The attached file couldn't be opened as a Google Doc: " + e.message }; } }
  if (q.myDoc) { try { const r0 = techWinTab(q, id, tab); r0.initial = id; return r0; } catch (e) { return { ok: false, error: e.message }; } }
  try {
    const folder = techFolder(q), name = "Win Report - " + domain; // the Python tool's name
    // The reference tool's method: a copy of the Initial Technical Stats doc (or its content copied into a
    // new doc when Drive won't copy it / it's a tab), edited in place. The Initial itself is never changed.
    const c = techCloneInitial(id, tab, name, folder);
    let fm;
    try { fm = techFormatWin(c.id, q, folder); }
    catch (e) { try { DriveApp.getFileById(c.id).setTrashed(true); } catch (e2) {} throw e; } // no half-made Win left behind
    techRemember(domain, { win: c.id, initial: id });
    const note = [fwErr ? "made as " + Session.getEffectiveUser().getEmail() + " because " + fwErr : "", c.note || ""].filter(function (x) { return x; }).join(" · ");
    return { ok: true, url: c.url, id: c.id, initial: id, placed: fm.placed, missing: fm.missing, note: note };
  } catch (e) { return { ok: false, error: (fwErr ? fwErr + " · " + Session.getEffectiveUser().getEmail() + " couldn't either: " : "") + e.message }; }
}
// ---- Someone's own reports doc (Export report, when they linked one): each export becomes a new
// tab under the client's tab (found by name; made if missing), e.g. "PCM · Technical Win · Nov 2026".
// Their own tabs are never edited. The doc must be shared with this hub's account (Editor).
function techNameKey(t) { return String(t || "").toLowerCase().replace(/\bseo\b/g, "").replace(/[^a-z0-9]+/g, ""); }
function techMyTab(q) {
  const id = techDocId(q.myDoc);
  if (!id) throw new Error("Your reports doc link isn't a Google Docs link.");
  let doc;
  try { doc = DocumentApp.openById(id); } catch (e) { throw new Error("Your reports doc can't be opened - share it with " + Session.getEffectiveUser().getEmail() + " (Editor)."); }
  const want = techNameKey(q.client);
  const same = function (t) { return !!want && techNameKey(t.getTitle()) === want; };
  const close = function (t) { const k = techNameKey(t.getTitle()), a = k.length < want.length ? k : want, b = k.length < want.length ? want : k; return a.length >= 6 && b.indexOf(a) === 0 && b.length - a.length <= 6; };
  let parent = null;
  const find = function (tabs, ok, deep) { (tabs || []).forEach(function (t) { if (parent) return; if (ok(t)) parent = t; else if (deep) find(t.getChildTabs(), ok, true); }); };
  find(doc.getTabs(), same, false); find(doc.getTabs(), close, false); // a client's own top-level tab first
  if (!parent) { find(doc.getTabs(), same, true); if (!parent) find(doc.getTabs(), close, true); }
  const add = function (title, parentId) {
    const props = { title: String(title).slice(0, 100) };
    if (parentId) props.parentTabId = parentId;
    const r = gfetch("https://docs.googleapis.com/v1/documents/" + id + ":batchUpdate", { requests: [{ addDocumentTab: { tabProperties: props } }] });
    return r.replies[0].addDocumentTab.tabProperties.tabId;
  };
  const parentId = parent ? parent.getId() : add(q.client || "Reports", "");
  const tabId = add(q.tabTitle || "PCM report", parentId);
  doc = DocumentApp.openById(id);
  return { doc: doc, docId: id, tabId: tabId, body: doc.getTab(tabId).asDocumentTab().getBody(), url: "https://docs.google.com/document/d/" + id + "/edit?tab=" + tabId };
}
// The initial screenshots (first image under each section) and "Initial Score: N" of an Initial doc or tab.
function techInitialParts(docId, tabId) {
  const doc = DocumentApp.openById(docId), body = tabId ? doc.getTab(tabId).asDocumentTab().getBody() : doc.getBody();
  const out = { imgs: {}, score: "", lines: {}, stats: "" };
  let cur = "";
  for (let i = 0; i < body.getNumChildren(); i++) {
    const el = body.getChild(i);
    if (el.getType() !== DocumentApp.ElementType.PARAGRAPH) continue;
    const p = el.asParagraph(), t = p.getText().trim(), k = techSection(t);
    if (k) { cur = k; continue; }
    if (/^(current status|current score)/i.test(t)) { cur = cur ? "-" + cur : cur; continue; } // past the initial part of this section
    const m = t.match(/^Initial Score:\s*(\S+)/); if (m) out.score = m[1];
    if (cur && /^Initial Status/i.test(t) && !out.lines[cur]) out.lines[cur] = t; // e.g. "Initial Status - [89 Health Score]"
    if (cur === "GSC: Crawl Stats" && /\((200|301|404)\)\s*:/.test(t) && !out.imgs[cur]) out.stats += (out.stats ? "\n" : "") + t;
    const im = p.findElement(DocumentApp.ElementType.INLINE_IMAGE);
    if (cur && im && !out.imgs[cur]) out.imgs[cur] = im.getElement().asInlineImage().getBlob();
  }
  return out;
}
function techWinTab(q, initialId, initialTab) {
  const parts = techInitialParts(initialId, initialTab);
  const t = techMyTab(q);
  techWriteWin(t.body, parts, q);
  t.doc.saveAndClose();
  return { ok: true, url: t.url, own: true, docId: t.docId, tabId: t.tabId };
}
// Technical Win laid out fresh: each section with its Initial (from the earlier doc / tab) and today's.
// The Technical Win layout of the team's monthly report: Semrush, PageSpeed: Mobile, PageSpeed:
// Desktop and Site Structure (each "Initial Status:" + screenshot, "Current Status:" + screenshot, one
// "Overall, ..." line), then the GSC Crawl Stats part (no "don't keep" line: that's the reader's call).
// Semrush / Site Structure screenshots and lines are added by hand (no Chrome profile reaches them);
// their initial screenshots come across from the Initial doc when it has them.
function techWriteWin(body, parts, q) {
  const H2 = DocumentApp.ParagraphHeading.HEADING2, H3 = DocumentApp.ParagraphHeading.HEADING3, N = DocumentApp.ParagraphHeading.NORMAL;
  const cur = {}; (q.sections || []).forEach(function (x) { cur[x.label] = x.png; });
  const sc = q.scores || {}, ini = Object.assign({}, q.initialScores || {}), lines = q.lines !== false;
  // The scores at the start, read off the Initial doc's PageSpeed screenshots (Drive's text recognition)
  // when no earlier export remembered them - so the line says "from 56 / 100", never "X".
  ["mobile", "desktop"].forEach(function (k) {
    const im = parts.imgs[k === "mobile" ? "PageSpeed: Mobile" : "PageSpeed: Desktop"];
    if (lines && im && !(ini[k] && ini[k].perf != null)) { try { const s = techOcrScores(im); if (s) ini[k] = s; } catch (e) {} }
  });
  let first = true;
  const head = function (t) { if (first) { const p = body.getParagraphs()[0]; p.setText(t); p.setHeading(H2); first = false; } else { body.appendPageBreak(); body.appendParagraph(t).setHeading(H2); } };
  const h3 = function (t) { body.appendParagraph(t).setHeading(H3); };
  const para = function (t) { body.appendParagraph(lines ? t || "" : "").setHeading(N); }; // lines off: the summaries are left out
  const img = function (blob) { techFit(body.appendParagraph("").setHeading(N).appendInlineImage(blob), 600); };
  const pair = function (label, iniLine, curLine, curImg, line) {
    head(label);
    h3(parts.lines[label] || iniLine);
    if (parts.imgs[label]) img(parts.imgs[label]); else para("");
    h3(curLine);
    if (curImg) img(techBlob(curImg, label + ".png")); else para("");
    para(line);
  };
  pair("Semrush", "Initial Status:", "Current Status:", "", "");
  pair("PageSpeed: Mobile", "Initial Status:", "Current Status:", cur["PageSpeed: Mobile"], techPsiLine("mobile", ini.mobile, sc.mobile));
  pair("PageSpeed: Desktop", "Initial Status:", "Current Status:", cur["PageSpeed: Desktop"], techPsiLine("desktop", ini.desktop, sc.desktop));
  pair("Site Structure", "Initial Status:", "Current Status:", "", "");
  body.appendPageBreak(); // the GSC part comes after (whoever copies the report decides whether to keep it)
  body.appendParagraph("GSC: Crawl Stats Score").setHeading(H2);
  h3("Initial Score: " + (parts.score || "N"));
  if (parts.imgs["GSC: Crawl Stats Score"]) img(parts.imgs["GSC: Crawl Stats Score"]);
  h3("Current Score: " + (q.gscScore || "N"));
  if (cur["GSC: Crawl Stats Score"]) img(techBlob(cur["GSC: Crawl Stats Score"], "crawl-score.png"));
  para(techGscLine(q.gscScore, q.gscStats, parts.score));
  body.appendParagraph("GSC: Crawl Stats").setHeading(H2);
  h3("Initial Status:");
  if (parts.stats) body.appendParagraph(parts.stats).setHeading(N).editAsText().setBold(true);
  if (parts.imgs["GSC: Crawl Stats"]) img(parts.imgs["GSC: Crawl Stats"]);
  h3("Current Status:");
  if (q.gscStats) body.appendParagraph(String(q.gscStats)).setHeading(N).editAsText().setBold(true);
  if (cur["GSC: Crawl Stats"]) img(techBlob(cur["GSC: Crawl Stats"], "crawl-stats.png"));
}
// The four PageSpeed scores (Performance, Accessibility, Best Practices, SEO) read off a screenshot:
// Drive turns the image into a temporary Doc with its text, which is read and deleted straight away.
function techOcrScores(blob) {
  const bd = "pcmocr" + Date.now(), meta = { name: "pcm-ocr-temp", mimeType: "application/vnd.google-apps.document" };
  const head = Utilities.newBlob("--" + bd + "\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n" + JSON.stringify(meta) + "\r\n--" + bd + "\r\nContent-Type: " + (blob.getContentType() || "image/png") + "\r\n\r\n").getBytes();
  const tail = Utilities.newBlob("\r\n--" + bd + "--").getBytes();
  const auth = { Authorization: "Bearer " + ScriptApp.getOAuthToken() };
  const res = UrlFetchApp.fetch("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&ocrLanguage=en&fields=id", { method: "post", contentType: "multipart/related; boundary=" + bd, payload: head.concat(blob.getBytes()).concat(tail), headers: auth, muteHttpExceptions: true });
  const id = (js(res.getContentText(), {}) || {}).id;
  if (!id) return null;
  let text = "";
  try { text = DocumentApp.openById(id).getBody().getText(); }
  finally { UrlFetchApp.fetch("https://www.googleapis.com/drive/v3/files/" + id, { method: "delete", headers: auth, muteHttpExceptions: true }); }
  return techScoresFromText(text);
}
function techScoresFromText(text) {
  const t = String(text || "").replace(/\s+/g, " "), ok = function (n) { return n != null && n >= 0 && n <= 100; };
  let m = t.match(/\b(\d{1,3}) (\d{1,3}) (\d{1,3}) (\d{1,3}) Performance Accessibility Best Practices SEO/i);
  if (m && ok(+m[1])) return { perf: +m[1], acc: +m[2], bp: +m[3], seo: +m[4] };
  const one = function (label) { const x = t.match(new RegExp("\\b(\\d{1,3}) " + label + "\\b", "i")); return x && ok(+x[1]) ? +x[1] : null; };
  const perf = one("Performance");
  return perf == null ? null : { perf: perf, acc: one("Accessibility"), bp: one("Best Practices"), seo: one("SEO") };
}
// The one-line summaries under each section's current screenshot, in the team's monthly-report wording,
// only from real numbers (none: no line). s = today's { perf, acc, bp }; i = the same at the start.
function techPsiLine(kind, i, s) {
  if (!s || s.perf == null) return "";
  const a = i && i.perf != null ? Number(i.perf) : null, b = Number(s.perf);
  const top = s.acc >= 90 && s.bp >= 90 ? " while achieving top-tier scores in accessibility and best practices" : "";
  const K = kind.charAt(0).toUpperCase() + kind.slice(1);
  if (a == null) return "Overall, " + kind + " page performance stands at a PageSpeed score of " + b + " / 100" + (top ? "," + top : "") + ".";
  if (b - a >= 10) return "Overall, " + kind + " page performance improved significantly, with the overall PageSpeed score rising from " + a + " / 100 to " + b + " / 100, driven by substantial speed optimizations" + top + ".";
  if (b > a) return "Overall, " + kind + " page performance improved, with the PageSpeed score rising from " + a + " / 100 to " + b + " / 100" + (top ? "," + top : "") + ".";
  if (b === a) return "Overall, " + kind + " page performance held steady at a PageSpeed score of " + b + " / 100" + (top ? "," + top : "") + ".";
  return K + " page performance is at a PageSpeed score of " + b + " / 100, compared with " + a + " / 100 at the start.";
}
function techCrawlPick(stats, code) { const m = String(stats || "").match(new RegExp("\\(" + code + "\\)\\s*:\\s*([\\d.]+%)")); return m ? m[1] : ""; }
// GSC: Crawl Stats - the response breakdown.
function techCrawlLine(stats) {
  const ok = techCrawlPick(stats, 200), mv = techCrawlPick(stats, 301), nf = techCrawlPick(stats, 404);
  if (!ok) return "";
  const rest = [mv && "redirects (301) at " + mv, nf && "broken pages (404) at " + nf].filter(function (x) { return x; });
  return "Overall, the site achieved a " + (parseFloat(ok) >= 80 ? "strong " : "") + ok + " success rate for crawl requests (200 OK)" + (rest.length ? ", with " + rest.join(" and ") : "") + " during search engine visits.";
}
// GSC: Crawl Stats Score.
function techGscLine(score, stats, initial) {
  if (!score || score === "N") return "";
  const ok = techCrawlPick(stats, 200), mv = techCrawlPick(stats, 301), nf = techCrawlPick(stats, 404);
  const a = /^\d+$/.test(String(initial || "")) ? Number(initial) : null, b = Number(score);
  const move = a == null ? (b >= 80 ? "maintained a strong performance at " : "stands at ") + b + " / 100" : b > a ? "improved from " + a + " / 100 to " + b + " / 100" : b === a ? "held at " + b + " / 100" : "is " + b + " / 100 (" + a + " / 100 at the start)";
  const parts = [ok && "a high success rate of " + ok + " 200 OK responses", mv && mv + " redirects", nf && nf + " not found (404) pages"].filter(function (x) { return x; });
  const list = parts.length > 1 ? parts.slice(0, -1).join(", ") + " and " + parts[parts.length - 1] : parts.join("");
  return "Overall, the site's GSC Crawl Stats Score " + move + (list ? ", with " + list : "") + " during search engine visits.";
}
// Find a site's Initial Technical Stats doc in this account's Drive: a Google Doc whose name has
// "Initial Technical Stats" and names the client, or sits (up to 4 folders up) in that client's folder.
function techFindInitial(q, meRow, owner) {
  if (!gdataAllowed(meRow, owner)) return { ok: false, error: "not allowed" };
  const fw = techFwd("techFindInitial", q); if (fw) return fw;
  // Typed words (Export report › Technical Win box): Google Docs whose name has every word, newest first.
  if (String(q.query || "").trim()) {
    const words = String(q.query).trim().split(/\s+/).slice(0, 6).map(function (w) { return 'title contains "' + w.replace(/["\\]/g, "") + '"'; });
    const it2 = DriveApp.searchFiles(words.join(" and ") + ' and mimeType = "application/vnd.google-apps.document" and trashed = false');
    const list = []; let k = 0;
    while (it2.hasNext() && k++ < 60) { const f = it2.next(); list.push({ name: f.getName(), url: f.getUrl(), at: f.getLastUpdated().getTime() }); }
    list.sort(function (a, b) { return b.at - a.at; });
    return { ok: true, list: list.slice(0, 10) };
  }
  const want = techNameKey(q.client), dk = techNameKey(String(techDomain(q)).replace(/\.[a-z.]+$/, ""));
  const near = function (k) { return !!k && [want, dk].some(function (w) { return w && (k === w || (Math.min(k.length, w.length) >= 5 && (w.indexOf(k) === 0 || k.indexOf(w) === 0))); }); };
  const it = DriveApp.searchFiles('title contains "Initial Technical Stats" and mimeType = "application/vnd.google-apps.document" and trashed = false');
  let best = null, n = 0;
  while (it.hasNext() && n++ < 300) {
    const f = it.next(), name = f.getName();
    let score = 0, where = "";
    if (near(techNameKey(name.replace(/initial\s*technical\s*stats/i, "")))) { score = 3; where = "named for the client"; }
    else {
      let ps = f.getParents(), lvl = 0;
      while (!score && ps.hasNext() && lvl++ < 4) { const p = ps.next(); if (near(techNameKey(p.getName()))) { score = 2; where = "in the folder “" + p.getName() + "”"; } ps = p.getParents(); }
    }
    const at = f.getLastUpdated().getTime();
    if (score && (!best || score > best.score || (score === best.score && at > best.at))) best = { score: score, at: at, id: f.getId(), name: name, url: f.getUrl(), where: where };
  }
  return best ? { ok: true, found: true, id: best.id, name: best.name, url: best.url, where: best.where } : { ok: true, found: false };
}
// An attached Word file (q.initialFile { name, b64 }) uploaded as a Google Doc into the reports folder.
function techImportDocx(q) {
  const f = q.initialFile, fid = (String(q.folderId || "").match(/folders\/([A-Za-z0-9_-]{10,})/) || [])[1] || String(q.folderId || "").trim();
  const b = "pcm" + Date.now(), meta = { name: String(f.name || "Initial Technical Stats").replace(/\.docx?$/i, "").slice(0, 120), mimeType: "application/vnd.google-apps.document" };
  if (fid) meta.parents = [fid];
  const head = Utilities.newBlob("--" + b + "\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n" + JSON.stringify(meta) + "\r\n--" + b + "\r\nContent-Type: application/vnd.openxmlformats-officedocument.wordprocessingml.document\r\n\r\n").getBytes();
  const tail = Utilities.newBlob("\r\n--" + b + "--").getBytes();
  const res = UrlFetchApp.fetch("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true&fields=id", { method: "post", contentType: "multipart/related; boundary=" + b, payload: head.concat(Utilities.base64Decode(String(f.b64)), tail), headers: { Authorization: "Bearer " + ScriptApp.getOAuthToken() }, muteHttpExceptions: true });
  const j = js(res.getContentText(), {});
  if (!j.id) throw new Error((j.error && j.error.message) || "Drive said HTTP " + res.getResponseCode());
  return j.id;
}
// "Make Docs and Sheets as" (Admin › Technical reports, TECH_CFG.docs_account): the team hub hands the
// writing to that account's data hub, so the files belong to it. null = write them here.
function techFwd(action, q, extra) {
  const acct = String((js(bigPropGet("TECH_CFG"), {}) || {}).docs_account || "").toLowerCase();
  if (!acct) return null;
  const h = gdataRemotes().find(function (x) { return String(x.account || "").toLowerCase() === acct; });
  if (!h) return null;
  const dom = techDomain(q), known = js(bigPropGet("TECH_DOCS"), {})[dom] || {};
  const body = Object.assign({}, q, extra || {}, { action: action, knownSheetId: known.sheetId || "" });
  delete body.key; delete body._owner;
  try { return gdataAsk(h, body); }
  catch (e) { return { ok: false, error: acct + " couldn't write it: " + e.message + (/unknown action|permission|insufficient|scope/i.test(e.message) ? " - update that data hub (Admin › Google data hubs › Copy updated script, its manifest, then run authorize)" : "") }; }
}
// The leads report (Export report › Leads report) as a tab in someone's own doc, in the report's
// style: Lexend, black, H1 20 pt, body 11 pt, navy table header. q: title, png, caption, intro,
// note, comparison, head, rows, tally.
function techLeadsTab(q, meRow, owner) {
  if (!gdataAllowed(meRow, owner)) return { ok: false, error: "not allowed" };
  const fw = techFwd("techLeadsTab", q); if (fw) return fw;
  try {
    const t = techMyTab(q), body = t.body, N = DocumentApp.ParagraphHeading.NORMAL;
    const f = function (p, size, bold, italic) { p.editAsText().setFontFamily("Lexend").setFontSize(size).setBold(!!bold).setItalic(!!italic).setForegroundColor("#000000"); return p; };
    const first = body.getParagraphs()[0];
    first.setText(String(q.title || "Report")); first.setHeading(DocumentApp.ParagraphHeading.HEADING1); f(first, 20, true);
    if (q.png) techFit(body.appendParagraph("").setHeading(N).appendInlineImage(techBlob(q.png, "screenshot.png")), 624);
    if (q.caption) f(body.appendParagraph(String(q.caption)).setHeading(N), 9, false, true);
    if (q.intro) f(body.appendParagraph(String(q.intro)).setHeading(N), 11);
    if (q.note) { f(body.appendParagraph("Note:").setHeading(N), 11, true); String(q.note).split(/\n\s*\n/).slice(0, 2).forEach(function (n) { f(body.appendParagraph(n.replace(/\s*\n\s*/g, " ")).setHeading(N), 11); }); }
    if (q.comparison) f(body.appendParagraph(String(q.comparison)).setHeading(N), 11, true);
    const rows = (q.rows || []).map(function (r) { return r.map(String); });
    if (q.head && rows.length) {
      const tbl = body.appendTable([q.head.map(String)].concat(rows));
      tbl.setBorderColor("#d9d9d9");
      for (let r = 0; r < tbl.getNumRows(); r++) for (let c = 0; c < tbl.getRow(r).getNumCells(); c++) {
        const cell = tbl.getCell(r, c);
        cell.editAsText().setFontFamily("Lexend").setFontSize(9).setBold(true).setForegroundColor(r ? "#000000" : "#ffffff");
        if (!r) cell.setBackgroundColor("#1f3864");
      }
    }
    if (q.tally) f(body.appendParagraph(String(q.tally)).setHeading(N), 11, true);
    t.doc.saveAndClose();
    return { ok: true, url: t.url };
  } catch (e) { return { ok: false, error: e.message }; }
}
// ---- What's Next creator (Export report ▾ › What's Next tasks from the technical audit) ----
// The team hub hands the work to the data hub whose Google account can open the sheet / the Drive file
// (the "Make Docs and Sheets as" account first), then tries its own account. SpreadsheetApp and DriveApp
// don't count against the daily outside-request limit.
function wnRoute(action, q) {
  const errs = [], acct = String((js(bigPropGet("TECH_CFG"), {}) || {}).docs_account || "").toLowerCase();
  const mine = function (h) { return String(h.account || "").toLowerCase() === acct ? 1 : 0; };
  const hubs = gdataRemotes().slice().sort(function (a, b) { return mine(b) - mine(a); });
  const body = Object.assign({}, q, { action: action }); delete body._owner;
  for (let i = 0; i < hubs.length; i++) {
    try { const r = gdataAsk(hubs[i], body); r.account = r.account || hubs[i].account || ""; return r; }
    catch (e) { errs.push((hubs[i].account || "a data hub") + ": " + e.message); }
  }
  try {
    const r = action === "wnFillHere" ? wnLocked(wnFillHere, q) : action === "wnUnfillHere" ? wnLocked(wnUnfillHere, q) : action === "wnClientsHere" ? wnClientsHere(q) : action === "wnCellsHere" ? wnLocked(wnCellsHere, q) : wnFileHere(q);
    if (r.ok) return r;
    errs.push(r.error);
  } catch (e) { errs.push(Session.getEffectiveUser().getEmail() + ": " + e.message); }
  const old = errs.some(function (e) { return /unknown action/i.test(e); });
  return { ok: false, error: errs.join("; ") + (old ? " - update the data hubs (Admin › Google data hubs › Copy updated script, New version)" : "") };
}
// q.mine: the staging workbook is the person's own (wnStaging): the client's tab from last time is used again
// (even if renamed), and a workbook or tab made by this fill is remembered for next time.
function wnFill(q, meRow, owner) {
  if (!gdataAllowed(meRow, owner)) return { ok: false, error: "not allowed" };
  const k = q.mine && String(q.out || "tabs") === "tabs" ? wnStagingKey(meRow, owner) : "", ck = wnTabKey(q.client);
  const d = k ? js(bigPropGet("WN_STAGING"), {}) : null, u = d && d.users && d.users[k];
  if (u && u.link && q.staging && techDocId(u.link) === techDocId(q.staging) && u.tabs && u.tabs[ck]) q.stagingGid = u.tabs[ck];
  const r = wnRoute("wnFillHere", q);
  if (k && r && r.ok && r.where === "staging" && r.staging && r.gid != null) {
    // shortcut: read-modify-write without the hub lock; two fills by the same person at the same second could lose one tab id.
    const d2 = js(bigPropGet("WN_STAGING"), {}); d2.users = d2.users || {};
    const me = d2.users[k] = d2.users[k] || { link: "", tabs: {} };
    if (!me.link || techDocId(me.link) !== techDocId(r.staging)) { me.link = r.staging; me.tabs = {}; }
    me.tabs = me.tabs || {}; me.tabs[ck] = String(r.gid); me.by = String((meRow && meRow.name) || (owner ? "admin" : "")).slice(0, 80); me.at = now();
    bigPropSet("WN_STAGING", JSON.stringify(d2));
  }
  return r;
}
// Take back a fill: the rows it marked (row metadata pcmFill = its id) are deleted, except rows already in ClickUp.
function wnUnfill(q, meRow, owner) { if (!gdataAllowed(meRow, owner)) return { ok: false, error: "not allowed" }; return wnRoute("wnUnfillHere", q); }
function wnCells(q, meRow, owner) { if (!gdataAllowed(meRow, owner)) return { ok: false, error: "not allowed" }; return wnRoute("wnCellsHere", q); }
function wnFile(q, meRow, owner) { if (!gdataAllowed(meRow, owner)) return { ok: false, error: "not allowed" }; return wnRoute("wnFileHere", q); }
// Each client's What's Next tabs, saved once by anyone on the team and seen by everyone:
// WN_TABS { [client key]: { name, link, staging, by, at } }.
function wnTabKey(s) { return String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "").replace(/s$/, ""); }
const WN_SHEET_LINK = /^https:\/\/docs\.google\.com\/spreadsheets\/d\/[A-Za-z0-9_-]{20,}[^\s"<>]*$/;
function wnTabsGet(q, meRow, owner) {
  if (!gdataAllowed(meRow, owner)) return { ok: false, error: "not allowed" };
  return { ok: true, tabs: js(bigPropGet("WN_TABS"), {}) };
}
function wnTabsPut(q, meRow, owner) {
  if (!gdataAllowed(meRow, owner)) return { ok: false, error: "not allowed" };
  const k = wnTabKey(q.name); if (!k) return { ok: false, error: "no client name" };
  const d = js(bigPropGet("WN_TABS"), {});
  if (q.remove) delete d[k];
  else {
    const link = String(q.link || "").trim(), stg = String(q.staging || "").trim();
    if (!WN_SHEET_LINK.test(link) || (stg && !WN_SHEET_LINK.test(stg))) return { ok: false, error: "not a Google Sheets link" };
    d[k] = { name: String(q.name).trim().slice(0, 80), link: link.slice(0, 500), staging: stg.slice(0, 500), by: String((meRow && meRow.name) || (owner ? "admin" : "")).slice(0, 80), at: now() };
  }
  const s = JSON.stringify(d);
  if (s.length > 200000) return { ok: false, error: "Too many clients (over 200 KB)." };
  bigPropSet("WN_TABS", s);
  return { ok: true, tabs: d };
}
// Each person's own What's Next staging workbook (and which tab each client went to), and a team default anyone
// may choose to use: WN_STAGING { users: { [who]: { link, tabs: { [client key]: gid }, by, at } }, team: { link, by, at } }.
function wnStagingKey(meRow, owner) { return meRow && meRow.cuUserId ? "c:" + String(meRow.cuUserId) : meRow && meRow.install ? "u:" + String(meRow.install) : owner ? "owner" : ""; }
function wnStagingGet(q, meRow, owner) {
  if (!gdataAllowed(meRow, owner)) return { ok: false, error: "not allowed" };
  const d = js(bigPropGet("WN_STAGING"), {}), k = wnStagingKey(meRow, owner);
  return { ok: true, mine: (k && d.users && d.users[k]) || null, team: d.team || null };
}
function wnStagingPut(q, meRow, owner) {
  if (!gdataAllowed(meRow, owner)) return { ok: false, error: "not allowed" };
  const k = wnStagingKey(meRow, owner), who = String((meRow && meRow.name) || (owner ? "admin" : "")).slice(0, 80);
  if (!k) return { ok: false, error: "no user" };
  const d = js(bigPropGet("WN_STAGING"), {}); d.users = d.users || {};
  const u = d.users[k] = d.users[k] || { link: "", tabs: {} };
  if (q.link != null) {
    const l = String(q.link).trim().slice(0, 500);
    if (l && !WN_SHEET_LINK.test(l)) return { ok: false, error: "not a Google Sheets link" };
    if (!l || !u.link || techDocId(l) !== techDocId(u.link)) u.tabs = {}; // another workbook: its tabs are found again by name
    u.link = l;
  }
  u.by = who; u.at = now();
  if (q.team === true) { if (!u.link) return { ok: false, error: "set your staging workbook first" }; d.team = { link: u.link, by: who, at: now() }; }
  if (q.team === false && d.team && (d.team.by === who || owner)) delete d.team;
  bigPropSet("WN_STAGING", JSON.stringify(d));
  return { ok: true, mine: u, team: d.team || null };
}
// Each client site's schema sources (where each page's schema is printed from: a theme file, a WPCode
// snippet, a page widget), pasted once by anyone on the team and seen by everyone, for edits and handovers:
// SCHEMA_SRC { [site key]: { site, rows: [{ page, src, note }], by, at } }.
function schemaKey(s) { return String(s || "").toLowerCase().trim().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/[\/?#].*$/, ""); }
function schemaSrcGet(q, meRow, owner) {
  if (!gdataAllowed(meRow, owner)) return { ok: false, error: "not allowed" };
  return { ok: true, map: js(bigPropGet("SCHEMA_SRC"), {}) };
}
// SITE_PSI { [site url]: PageSpeed result { score, m, crux, d: desktop, at } }: one copy tests a site, every copy shows it.
function psiGet(q, meRow, owner) {
  if (!gdataAllowed(meRow, owner)) return { ok: false, error: "not allowed" };
  return { ok: true, map: js(bigPropGet("SITE_PSI"), {}) };
}
function psiPut(q, meRow, owner) {
  if (!gdataAllowed(meRow, owner)) return { ok: false, error: "not allowed" };
  const url = String(q.url || "").trim();
  if (!/^https?:\/\//.test(url) || url.length > 300) return { ok: false, error: "no site" };
  const e = js(q.entry, null);
  if (!e || typeof e !== "object" || JSON.stringify(e).length > 4000) return { ok: false, error: "not a result" };
  const d = js(bigPropGet("SITE_PSI"), {});
  if (d[url] && Number(d[url].at || 0) >= Number(e.at || 0)) return { ok: true, kept: true }; // a newer test is there already
  d[url] = e;
  const cut = now() - 30 * 86400000;
  Object.keys(d).forEach(function (k) { if (Number(d[k].at || 0) < cut) delete d[k]; });
  const s = JSON.stringify(d);
  if (s.length > 60000) return { ok: false, error: "Too much saved (over 60 KB)." }; // script storage is 500 KB for everything
  bigPropSet("SITE_PSI", s);
  return { ok: true };
}
function schemaSrcPut(q, meRow, owner) {
  if (!gdataAllowed(meRow, owner)) return { ok: false, error: "not allowed" };
  const k = schemaKey(q.site); if (!k) return { ok: false, error: "no site" };
  const d = js(bigPropGet("SCHEMA_SRC"), {});
  if (q.remove) delete d[k];
  else {
    const str = (x, n) => String(x == null ? "" : x).slice(0, n);
    const rows = (js(q.rows, []) || []).slice(0, 80).map(function (r) { return { page: str(r && r.page, 200), src: str(r && r.src, 400), note: str(r && r.note, 600) }; }).filter(function (r) { return r.page || r.src; });
    d[k] = { site: k, rows: rows, by: str((meRow && meRow.name) || (owner ? "admin" : ""), 80), at: now() };
  }
  const s = JSON.stringify(d);
  if (s.length > 400000) return { ok: false, error: "Too much saved (over 400 KB)." };
  bigPropSet("SCHEMA_SRC", s);
  return { ok: true, entry: d[k] || null };
}
// Insights > Teams, the same for everyone: TEAMS { teams: [{ id, name, color, members: [ClickUp user id], pending: [names], projects: [names], roles: { role: ClickUp user id } }], by, at }.
// Anyone on the team reads it; only a hub admin saves it.
function teamsGet(known) { const d = js(bigPropGet("TEAMS"), {}); return { ok: true, teams: d.teams || [], by: d.by || "", at: d.at || 0, meet: d.meet || null, leave: known ? leaveDates() : {} }; }
// Who is or was on leave, by ClickUp id: dates (and "am" / "pm" for half a day) only, never the reason.
function leaveDates() {
  const o = {}, day = /^\d{4}-\d{2}-\d{2}$/;
  readAll("Users").forEach(function (u) {
    const p = js(String(u.perf || ""), null) || {}, id = String(u.cuUserId || "");
    [].concat(p.lp || [], p.lv || []).forEach(function (e) {
      if (!id || !e || !day.test(String(e.f)) || !day.test(String(e.t))) return;
      const v = { f: e.f, t: e.t }; if (e.h === "am" || e.h === "pm") v.h = e.h;
      const l = o[id] = o[id] || []; if (!l.some(function (x) { return JSON.stringify(x) === JSON.stringify(v); })) l.push(v);
    });
  });
  return o;
}
// Team meetings set by an admin (the same text as the Slack schedule message); empty text = back to Slack's.
function meetPut(q, meRow, owner) {
  const text = String(q.text == null ? "" : q.text).slice(0, 6000).trim();
  const d = js(bigPropGet("TEAMS"), {});
  d.meet = text ? { text: text, by: String((meRow && meRow.name) || (owner ? "admin" : "")).slice(0, 80), at: now() } : null;
  bigPropSet("TEAMS", JSON.stringify(d));
  return { ok: true, meet: d.meet };
}
// Team meetings read from a teammate's Google Calendar: MEETS { A: { who, by, at, items: [{ id, title, start, end, rec, lead, meet, where }] } }.
// Calendars are sent only when something changed (or twice a day), and the newest one counts: a changed time must not
// wait for the person who sent it last to open Chrome. Within half an hour the first one stays. What that person sends replaces all the teams they feed.
function meetsPut(q, meRow) {
  if (!gdataAllowed(meRow)) return { ok: false, error: "not allowed" };
  const inn = js(q.teams, null), t = now(), who = String(meRow.cuUserId || meRow.install), d = js(bigPropGet("MEETS"), {}), kept = [];
  if (!inn || typeof inn !== "object" || Array.isArray(inn)) return { ok: false, error: "not a meeting list" };
  const str = function (x, n) { return String(x == null ? "" : x).slice(0, n); };
  Object.keys(d).forEach(function (k) { if (d[k].who === who && !inn[k]) delete d[k]; });
  Object.keys(inn).forEach(function (k) {
    if (!/^([A-Z]|Global)$/.test(k) || !Array.isArray(inn[k])) return;
    if (d[k] && d[k].who !== who && t - d[k].at < 30 * 60000) { kept.push(k); return; }
    const items = inn[k].slice(0, 60).map(function (e) {
      const o = { id: str(e && e.id, 120), title: str(e && e.title, 120), start: Number(e && e.start) || 0, end: Number(e && e.end) || 0 };
      if (e && e.rec) o.rec = true;
      if (e && e.lead) o.lead = true;
      if (e && /^https:\/\/(meet\.google\.com|teams\.microsoft\.com|([\w-]+\.)?zoom\.us)\//.test(String(e.meet || ""))) o.meet = str(e.meet, 300);
      if (e && e.where) o.where = str(e.where, 120);
      return o;
    }).filter(function (e) { return e.id && e.title && e.start > t - 2 * 86400000 && e.start < t + 90 * 86400000 && e.end >= e.start; });
    if (items.length) d[k] = { who: who, by: str(meRow.name, 80), at: t, items: items };
    else if (d[k] && d[k].who === who) delete d[k];
  });
  bigPropSet("MEETS", JSON.stringify(d));
  return { ok: true, kept: kept };
}
// Tracked hours per person for one Teams period, sent by an admin's copy (ClickUp shows other people's time only to
// its admins) and read by every approved copy: TEAM_TIME { "from|to": { at, by, ids, t: { uid: ms }, x: { uid: ms on the
// Extra Task }, l: { taskId: { uid: last day on it } } } }. Totals only: no entries, no task names.
function teamTimePut(q, meRow, owner) {
  const v = js(q.v, null), k = String(q.k || ""), id = /^[\w-]{1,20}$/;
  if (!v || !/^\d{12,14}\|\d{12,14}$/.test(k)) return { ok: false, error: "not tracked time" };
  const nums = function (o) { const r = {}; Object.keys(o || {}).slice(0, 300).forEach(function (u) { const n = Math.round(Number(o[u])); if (id.test(u) && n > 0) r[u] = n; }); return r; };
  const l = {}; Object.keys(v.l || {}).slice(0, 600).forEach(function (t) { if (id.test(t)) l[t] = nums(v.l[t]); });
  const d = js(bigPropGet("TEAM_TIME"), {});
  d[k] = { at: Math.min(now(), Number(v.at) || now()), by: String((meRow && meRow.name) || (owner ? "admin" : "")).slice(0, 80), ids: (Array.isArray(v.ids) ? v.ids : []).map(String).filter(function (u) { return id.test(u); }).slice(0, 300), t: nums(v.t), x: nums(v.x), l: l };
  // The newest periods only, and never so much that the script's storage (500 KB for everything) fills up.
  const old = Object.keys(d).sort(function (a, b) { return d[a].at - d[b].at; });
  while (old.length > 9 || (old.length > 1 && JSON.stringify(d).length > 60000)) delete d[old.shift()];
  bigPropSet("TEAM_TIME", JSON.stringify(d));
  return { ok: true };
}
function teamsPut(q, meRow, owner) {
  const list = js(q.teams, null);
  if (!Array.isArray(list) || list.length > 30) return { ok: false, error: "not a team list" };
  const str = (x, n) => String(x == null ? "" : x).slice(0, n);
  const arr = (a, n) => (Array.isArray(a) ? a : []).slice(0, 200).map(function (x) { return str(x, n); }).filter(function (x) { return x; });
  const roles = function (o) { const r = {}; Object.keys(o && typeof o === "object" ? o : {}).slice(0, 12).forEach(function (k) { if (o[k]) r[str(k, 20)] = str(o[k], 20); }); return r; };
  const teams = list.map(function (t) { return { id: str(t.id, 40), name: str(t.name, 40) || "Team", color: /^#[0-9a-f]{6}$/i.test(t.color) ? t.color : "#6366f1", members: arr(t.members, 20), pending: arr(t.pending, 60), projects: arr(t.projects, 80), out: arr(t.out, 20), roles: roles(t.roles) }; });
  const d = { teams: teams, by: str((meRow && meRow.name) || (owner ? "admin" : ""), 80), at: now(), meet: js(bigPropGet("TEAMS"), {}).meet || null };
  bigPropSet("TEAMS", JSON.stringify(d));
  return { ok: true, teams: d.teams, by: d.by, at: d.at };
}
function wnClients(q, meRow, owner) { if (!gdataAllowed(meRow, owner)) return { ok: false, error: "not allowed" }; return wnRoute("wnClientsHere", q); }
// The "all clients' What's Next tabs" sheet: its tab (gid, else the first) as text plus each cell's link.
function wnClientsHere(q) {
  const me = Session.getEffectiveUser().getEmail(), id = techDocId(q.sheet), gid = (String(q.sheet || "").match(/[#&?]gid=(\d+)/) || [])[1];
  let ss; try { ss = SpreadsheetApp.openById(id); } catch (e) { return { ok: false, error: me + " can't open that sheet" }; }
  const tabs = ss.getSheets();
  // tabsOnly: the sheet's tabs and whether each has a Task header (one workbook can hold a tab per client).
  if (q.tabsOnly) return { ok: true, account: me, tabs: tabs.map(function (s) { const v = s.getRange(1, 1, Math.min(Math.max(s.getLastRow(), 1), 8), Math.min(Math.max(s.getLastColumn(), 1), 40)).getDisplayValues(); return { name: s.getName(), gid: s.getSheetId(), task: v.some(function (r) { return r.some(function (x) { return wnNorm(x) === "task"; }); }) }; }) };
  const sh = (gid != null && tabs.filter(function (s) { return String(s.getSheetId()) === gid; })[0]) || tabs[0];
  const n = Math.min(Math.max(sh.getLastRow(), 1), 2000), w = Math.min(Math.max(sh.getLastColumn(), 1), q.plain ? 30 : 15), g = sh.getRange(1, 1, n, w);
  // plain: just the values (the review shows the original's own tasks; no links needed).
  if (q.plain) return { ok: true, values: g.getDisplayValues(), tab: sh.getName(), gid: sh.getSheetId(), account: me };
  const links = g.getRichTextValues().map(function (r) { return r.map(function (c) { if (!c) return ""; const u = c.getLinkUrl(); if (u) return u; const runs = c.getRuns(); for (let i = 0; i < runs.length; i++) if (runs[i].getLinkUrl()) return runs[i].getLinkUrl(); return ""; }); });
  return { ok: true, values: g.getDisplayValues(), links: links, tab: sh.getName(), account: me };
}
// An audit file from Drive: .html / .xlsx as base64, or a Google Sheet's "Findings" tab as values.
function wnFileHere(q) {
  const me = Session.getEffectiveUser().getEmail(), s = String(q.link || "");
  const id = (s.match(/\/d\/([A-Za-z0-9_-]{20,})/) || s.match(/[?&]id=([A-Za-z0-9_-]{20,})/) || [])[1];
  if (!id) return { ok: false, error: "that isn't a Drive file link" };
  let f; try { f = DriveApp.getFileById(id); } catch (e) { return { ok: false, error: me + " can't open that file" }; }
  if (f.getMimeType() === MimeType.GOOGLE_SHEETS) {
    // A strategy tab (a header row with Task(s) and Department: the link's own #gid tab, else a tab named like "strategy"),
    // or an audit's Findings tab.
    const all = SpreadsheetApp.openById(id).getSheets(), gid = (s.match(/[#&?]gid=(\d+)/) || [])[1];
    const isStrat = function (v) { for (let i = 0; i < Math.min(v.length, 6); i++) { const h = v[i].map(wnNorm); if (h.indexOf("task") >= 0 && h.indexOf("department") >= 0) return true; } return false; };
    const own = gid != null ? all.filter(function (x) { return String(x.getSheetId()) === gid; })[0] : null;
    if (own) { const v = own.getDataRange().getDisplayValues(); if (isStrat(v)) return { ok: true, name: f.getName(), strategy: v, tab: own.getName(), account: me }; }
    const sh = all.filter(function (x) { return x.getName().trim().toLowerCase() === "findings"; })[0];
    if (sh) return { ok: true, name: f.getName(), table: sh.getDataRange().getDisplayValues(), account: me };
    for (const x of all) if (/strateg/i.test(x.getName())) { const v = x.getDataRange().getDisplayValues(); if (isStrat(v)) return { ok: true, name: f.getName(), strategy: v, tab: x.getName(), account: me }; }
    return { ok: false, error: "that Google Sheet has no strategy tab (Tasks and Department columns) and no Findings tab - open the strategy tab and copy its link (ending in #gid=…)" };
  }
  if (f.getSize() > 20 * 1048576) return { ok: false, error: f.getName() + " is over 20 MB" };
  return { ok: true, name: f.getName(), mime: f.getMimeType(), b64: Utilities.base64Encode(f.getBlob().getBytes()), account: me };
}
// Header names are matched loosely: case, spaces, punctuation and a plural "s" don't matter.
// The ClickUp Task ID in a cell: its first ID ("abc123x(old456y)" -> "abc123x").
// A tab is read once and then written by row number: two people writing at the same moment hit the wrong row.
function wnLocked(f, q) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(60000)) return { ok: false, error: "someone else is writing to a sheet - try again in a minute" };
  try { const r = f(q); SpreadsheetApp.flush(); return r; } finally { lock.releaseLock(); }
}
function wnId(v) { return String(v == null ? "" : v).trim().split(/[\s(]/)[0]; }
// A cell's chip options: its dropdown's list, or the values of the range it points at ('RMT Lists'!A2:A).
function wnOptions(dv) {
  if (!dv) return null;
  try {
    const t = dv.getCriteriaType(), cv = dv.getCriteriaValues();
    if (t === SpreadsheetApp.DataValidationCriteria.VALUE_IN_LIST) return (cv[0] || []).map(String);
    if (t === SpreadsheetApp.DataValidationCriteria.VALUE_IN_RANGE && cv[0]) return cv[0].getValues().map(function (r) { return String(r[0] == null ? "" : r[0]).trim(); }).filter(String);
  } catch (e) {}
  return null;
}
// A value -> the option it means, written the way the chip is ("Ann Lee" -> "ann lee"); several
// people comma-separated. Returns { v, bad } (bad = the parts that match no option, left as they were).
function wnCanon(v, opts) {
  const s = String(v == null ? "" : v).trim(); if (!s || !opts || !opts.length) return { v: v, bad: [] };
  const k = function (x) { return String(x).toLowerCase().replace(/[^a-z0-9]/g, ""); }, by = {};
  opts.forEach(function (o) { if (!(k(o) in by)) by[k(o)] = o; });
  if (by[k(s)] != null) return { v: by[k(s)], bad: [] };
  const parts = s.split(/\s*,\s*/).filter(String), bad = [];
  const out = parts.map(function (p) { if (by[k(p)] != null) return by[k(p)]; bad.push(p); return p; });
  return { v: out.join(", "), bad: bad };
}
// The Action chip from the workbook's 'RMT Chip Master' ("Action: Send" for rows not in ClickUp yet,
// "Action: Edit/Sync/Delete" for rows that are); a strict list of the same when the workbook has none.
function wnActionRule(ss, sent) {
  const cm = ss.getSheetByName("RMT Chip Master");
  if (cm && cm.getLastColumn() > 0) {
    const h = cm.getRange(1, 1, 1, cm.getLastColumn()).getValues()[0].map(wnNorm);
    const j = h.indexOf(sent ? "actioneditsyncdelete" : "actionsend");
    if (j >= 0) { const dv = cm.getRange(2, j + 1).getDataValidation(); if (dv) return dv; }
  }
  return SpreadsheetApp.newDataValidation().requireValueInList(sent ? ["Edit", "Sync", "Delete"] : ["Send"], true).setAllowInvalid(false).build();
}
// The dropdowns a sent row is missing, copied cell by cell from the newest row that has them (the workbook's own sync
// writes plain text). Action gets Edit/Sync/Delete. dvs = the validations of every row under the header. Returns how many.
function wnChipsBack(ss, sh, hr, col, vals, dvs, row) {
  const at = row - hr - 2, mine = dvs[at] || [], cA = col.action, cC = col.category, cI = col.clickuptaskid; let n = 0, t = -1;
  const txt = function (r, j) { return String(vals[r][j] == null ? "" : vals[r][j]).trim(); };
  const put = function (from, j) { sh.getRange(from + hr + 2, j + 1).copyTo(sh.getRange(row, j + 1), SpreadsheetApp.CopyPasteType.PASTE_DATA_VALIDATION, false); n++; };
  if (cC != null) for (let i = dvs.length - 1; i >= 0 && t < 0; i--) if (i !== at && dvs[i][cC]) t = i;
  if (t >= 0) dvs[t].forEach(function (dv, j) { if (dv && j !== cA && !mine[j]) put(t, j); });
  const sent = function (dv) { const o = wnOptions(dv); return !!o && o.some(function (x) { return /^(edit|sync)/i.test(x); }); };
  if (cA != null && /^(edit|sync|delete)?$/i.test(txt(row - 1, cA)) && !sent(mine[cA])) {
    let s = -1; for (let i = dvs.length - 1; i >= 0 && s < 0; i--) if (i !== at && cI != null && txt(i + hr + 1, cI) && sent(dvs[i][cA])) s = i;
    if (s >= 0) put(s, cA); else { sh.getRange(row, cA + 1).setDataValidation(wnActionRule(ss, true)); n++; }
  }
  return n;
}
function wnNorm(s) { return String(s == null ? "" : s).toLowerCase().replace(/[^a-z0-9]/g, "").replace(/s$/, ""); }
// "December 7 - 11", "Nov 30 - Dec 4", "Sep 28 - Oct 2" -> { m: 0-11, d } of its Monday (no year: the tab never writes one).
function wnLabel(v) {
  const m = String(v || "").trim().match(/^([A-Za-z]{3,9})\.?\s+(\d{1,2})\s*[-–]\s*(?:[A-Za-z]{3,9}\.?\s+)?\d{1,2}\b/);
  if (!m) return null;
  const mi = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"].indexOf(m[1].slice(0, 3).toLowerCase());
  return mi < 0 ? null : { m: mi, d: Number(m[2]) };
}
const wnKey = function (y, m, d) { return y * 10000 + (m + 1) * 100 + d; };
// Plan where each week's tasks go (pure: tested in dev-tools/t_whats_next.js). vals = the tab's values
// (Dates where the sheet has dates), rows = [{ week: { label, start, due }, cells: { header: value } }].
// Returns { hr, col, sep, ops: [{ type: "into"|"before"|"append", at (0-based row), week, rows }], skipped }.
function wnPlan(vals, rows, isSep) {
  let hr = -1;
  for (let i = 0; i < Math.min(8, vals.length); i++) if (vals[i].some(function (v) { return wnNorm(v) === "task"; })) { hr = i; break; }
  if (hr < 0) throw new Error("the tab has no Task column header");
  const col = {};
  vals[hr].forEach(function (v, j) { const k = wnNorm(v); if (k && !(k in col)) col[k] = j; });
  const cT = col.task, cD = col.daterange != null ? col.daterange : col.date != null ? col.date : col.week, cS = col.startdate;
  if (cD == null) throw new Error("the tab has no Date (Range) column");
  const blocks = [];
  const near = function (l, t) { const y = t.getFullYear(), off = function (v) { return Math.abs(new Date(v, l.m, l.d) - t); }; return [y - 1, y, y + 1].sort(function (p, q) { return off(p) - off(q); })[0]; }; // the year that puts a section nearest to a date
  for (let r = hr + 1; r < vals.length; r++) { const l = wnLabel(vals[r][cD]); if (l) blocks.push({ row: r, l: l, y: 0 }); }
  blocks.forEach(function (b, i) {
    const end = i + 1 < blocks.length ? blocks[i + 1].row : vals.length;
    b.last = b.row;
    for (let r = b.row; r < end; r++) {
      if (String(vals[r][cT] == null ? "" : vals[r][cT]).trim()) b.last = r;
      const sv = cS != null ? vals[r][cS] : null;
      if (!b.y && sv instanceof Date) b.y = near(b.l, sv);
    }
  });
  // shortcut: a block without a Start Date takes its year from its neighbours (month going back = a new year); fine for a tab kept in order.
  const first = rows[0] && rows[0].week.start ? new Date(rows[0].week.start + "T12:00:00") : new Date();
  for (let i = 0; i < blocks.length; i++) if (!blocks[i].y) { const p = blocks[i - 1]; if (p && p.y) blocks[i].y = p.y + (blocks[i].l.m < p.l.m ? 1 : 0); }
  for (let i = blocks.length - 1; i >= 0; i--) if (!blocks[i].y) { const n = blocks[i + 1]; blocks[i].y = n && n.y ? n.y - (blocks[i].l.m > n.l.m ? 1 : 0) : near(blocks[i].l, first); }
  // By its Monday: a week headed "Dec 29 - Jan 1" (Monday off) is still that week.
  blocks.forEach(function (b) { const d = new Date(b.y, b.l.m, b.l.d, 12), w = d.getDay(); d.setDate(d.getDate() + (w === 0 ? 1 : w === 6 ? 2 : 1 - w)); b.k = wnKey(d.getFullYear(), d.getMonth(), d.getDate()); });
  const have = {}, haveId = {}, cI = col.clickuptaskid;
  for (let r = hr + 1; r < vals.length; r++) {
    const t = String(vals[r][cT] == null ? "" : vals[r][cT]).trim().toLowerCase(); if (t) have[t] = 1;
    const id = cI != null ? wnId(vals[r][cI]) : ""; if (id && !haveId[id]) haveId[id] = r + 1;
  }
  const groups = {}, order = [], dupes = [];
  let skipped = 0;
  rows.forEach(function (x) {
    const t = String(x.cells.task || "").trim().toLowerCase(), id = String(x.cells["clickup task id"] || "").trim();
    // A row from ClickUp is a duplicate only when its task ID is already in the tab (weekly tasks share a name).
    if (!t || (id ? haveId[id] : have[t])) { skipped++; if (id && haveId[id] > 0) dupes.push({ row: haveId[id], x: x }); return; }
    have[t] = 1; if (id) haveId[id] = -1;
    if (!groups[x.week.start]) { groups[x.week.start] = { week: x.week, rows: [] }; order.push(x.week.start); }
    groups[x.week.start].rows.push(x);
  });
  const ops = order.sort().map(function (s) {
    const g = groups[s], k = Number(s.replace(/-/g, ""));
    const same = blocks.filter(function (b) { return b.k === k; })[0];
    if (same) return { type: "into", at: same.last, week: g.week, rows: g.rows };
    const later = blocks.filter(function (b) { return b.k > k; })[0];
    // Before a later week: above its separator row when it has one, so the order stays sep - label - tasks.
    if (later) { const at = isSep && later.row - 1 > hr && isSep(later.row - 1) ? later.row - 1 : later.row; return { type: "before", at: at, top: at === hr + 1, week: g.week, rows: g.rows }; }
    return { type: "append", at: vals.length, week: g.week, rows: g.rows };
  });
  // The label sits on its own row when the tab's first week does it that way (and in an empty tab).
  const sep = !blocks.length || !String(vals[blocks[0].row][cT] == null ? "" : vals[blocks[0].row][cT]).trim();
  return { hr: hr, col: col, sep: sep, ops: ops, skipped: skipped, dupes: dupes, blocks: blocks.length };
}
// A real fill colour, not white or a near-white the tab uses on plain rows.
function wnColoured(c) { const m = String(c || "").toLowerCase().match(/^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/); return !!m && [m[1], m[2], m[3]].some(function (x) { return parseInt(x, 16) < 0xf0; }); }
// A client's tab in a workbook with a tab per client ("Bolt Elec" = Bolt Electric, "Zed HC" = Zed Heating Co).
function wnTabScore(tab, client) {
  const t = wnNorm(tab), c = wnNorm(client), w = String(client || "").toLowerCase().split(/[^a-z0-9]+/).filter(String);
  const ini = w.length > 1 ? w[0] + w.slice(1).map(function (x) { return x[0]; }).join("") : "";
  if (t.length < 3 || /\(old /i.test(tab)) return 0;
  if (t === c) return 100;
  if (t === ini) return 80;
  return t.length >= 4 && c.length >= 4 && (t.indexOf(c) >= 0 || c.indexOf(t) >= 0) ? 40 + Math.min(t.length, 40) : 0;
}
function wnTabFor(ss, client) { let best = null, bs = 0; ss.getSheets().forEach(function (s) { const v = wnTabScore(s.getName(), client); if (v > bs) { bs = v; best = s; } }); return best; }
function wnHeader(sh) { const v = sh.getRange(1, 1, Math.min(Math.max(sh.getLastRow(), 1), 8), Math.max(sh.getLastColumn(), 1)).getDisplayValues(); const r = v.filter(function (x) { return x.some(function (c) { return wnNorm(c) === "task"; }); })[0]; return r ? r.map(wnNorm).join("|").replace(/\|+$/, "") : ""; }
// q.sheet = the client's ORIGINAL What's Next tab (read for its columns, order, formats and weeks).
// q.out: "tabs" (default) = a staging workbook (q.staging, made when empty) with a tab per client copied from
// the original; "copy" = a copy of the client's workbook (q.copy, made once); "write" = straight into the original.
function wnFillHere(q) {
  const me = Session.getEffectiveUser().getEmail(), id = techDocId(q.sheet), gid = (String(q.sheet || "").match(/[#&?]gid=(\d+)/) || [])[1], out = String(q.out || "tabs");
  let ss; try { ss = SpreadsheetApp.openById(id); } catch (e) { return { ok: false, error: me + " can't open the original sheet" }; }
  const tabs = ss.getSheets();
  const osh = (gid != null && tabs.filter(function (s) { return String(s.getSheetId()) === gid; })[0]) || tabs.filter(function (s) { return /what'?s?\s*next/i.test(s.getName()); })[0];
  if (!osh) return { ok: false, error: "no What's Next tab in the original sheet" };
  if (out === "write") { const r = wnFillSheet(ss, osh, q, me); r.where = "original"; return r; }
  if (out === "copy") {
    let cs = null, made = false;
    if (q.copy) try { cs = SpreadsheetApp.openById(techDocId(q.copy)); } catch (e) { cs = null; }
    if (!cs) { cs = SpreadsheetApp.openById(DriveApp.getFileById(ss.getId()).makeCopy(ss.getName() + " - What's Next staging").getId()); made = true; }
    const tsh = cs.getSheetByName(osh.getName()) || cs.getSheets().filter(function (s) { return /what'?s?\s*next/i.test(s.getName()); })[0];
    if (!tsh) return { ok: false, error: "the copy has no tab called " + osh.getName() };
    const r = wnFillSheet(cs, tsh, q, me); r.where = "copy"; r.copy = cs.getUrl(); r.made = made; return r;
  }
  let st = null, made = false, note = "";
  if (q.staging) { try { st = SpreadsheetApp.openById(techDocId(q.staging)); } catch (e) { return { ok: false, error: me + " can't open the staging workbook" }; } }
  if (!st) { st = SpreadsheetApp.create("What's Next staging"); made = true; }
  const name = String(q.client || osh.getName()).replace(/[\[\]*?:\/\\]/g, " ").trim().slice(0, 90) || "Client";
  let tsh = q.stagingGid ? st.getSheets().filter(function (s) { return String(s.getSheetId()) === String(q.stagingGid); })[0] || null : null;
  if (!tsh) tsh = wnTabFor(st, name);
  // The staging tab mirrors the original's columns; when the original's columns changed it is made again.
  if (tsh && wnHeader(tsh) !== wnHeader(osh)) { tsh.setName((tsh.getName() + " (old " + Utilities.formatDate(new Date(), "GMT", "yyyy-MM-dd HH:mm") + ")").slice(0, 99)); note = "The original's columns changed, so " + name + "'s tab was made again (the old one is kept as (old …))."; tsh = null; }
  if (!tsh) {
    tsh = osh.copyTo(st); tsh.setName(st.getSheetByName(name) ? name + " " + Date.now() % 1000 : name);
    if (made) { const blank = st.getSheets().filter(function (s) { return s.getSheetId() !== tsh.getSheetId() && s.getLastRow() === 0; }); blank.forEach(function (s) { st.deleteSheet(s); }); }
  }
  const r = wnFillSheet(st, tsh, q, me); r.where = "staging"; r.staging = st.getUrl(); r.made = made; if (note) r.note = note; return r;
}
function wnFillSheet(ss, sh, q, me) {
  const lastCol = Math.max(sh.getLastColumn(), 1), lastRow = Math.max(sh.getLastRow(), 1);
  const vals = sh.getRange(1, 1, lastRow, lastCol).getValues(), bgs = sh.getRange(1, 1, lastRow, lastCol).getBackgrounds();
  // A separator = an empty, coloured row (the tabs use one #cce5ff row above each week); the tab's own one is copied.
  const isSep = function (r) { return r > 0 && r < vals.length && vals[r].every(function (v) { return String(v == null ? "" : v).trim() === "" || v === false; }) && bgs[r].some(wnColoured); };
  const p = wnPlan(vals, (q.rows || []).slice(0, 500), isSep);
  const col = p.col, cD = col.daterange != null ? col.daterange : col.date != null ? col.date : col.week;
  // A task row and a week-label row to copy formats and checkboxes from.
  let tpl = 0, lab = 0;
  for (let r = vals.length - 1; r > p.hr && !tpl; r--) if (String(vals[r][col.task] || "").trim()) tpl = r + 1;
  for (let r = p.hr + 1; r < vals.length && !lab; r++) if (wnLabel(vals[r][cD])) lab = r + 1;
  let sepTpl = 0;
  for (let r = p.hr + 2; r < vals.length && !sepTpl; r++) if (isSep(r) && wnLabel(vals[r + 1] && vals[r + 1][cD])) sepTpl = r + 1;
  for (let r = p.hr + 1; r < vals.length && !sepTpl; r++) if (isSep(r)) sepTpl = r + 1;
  const paintSep = function (row1) { const g = sh.getRange(row1, 1, 1, lastCol); g.clearDataValidations(); if (sepTpl) sh.getRange(sepTpl, 1, 1, lastCol).copyTo(g, SpreadsheetApp.CopyPasteType.PASTE_FORMAT, false); else { g.clearFormat(); g.setBackground("#cce5ff"); } };
  // Rows put in above a template row move it down: the copies must keep pointing at the same rows.
  const ins = function (before1, n) { if (before1 > sh.getMaxRows()) sh.insertRowsAfter(sh.getMaxRows(), n); else sh.insertRowsBefore(before1, n); if (tpl >= before1) tpl += n; if (lab >= before1) lab += n; if (sepTpl >= before1) sepTpl += n; ranges.forEach(function (g) { if (g.a >= before1) g.a += n; }); };
  const blank = function (row1, n) { const g = sh.getRange(row1, 1, n, lastCol); g.clearFormat(); g.clearDataValidations(); };
  const boolCols = tpl ? vals[tpl - 1].map(function (v, j) { return typeof v === "boolean" ? j : -1; }).filter(function (j) { return j >= 0; }) : [];
  const day = function (s) { return Utilities.parseDate(String(s), ss.getSpreadsheetTimeZone(), "yyyy-MM-dd"); }; // midnight in the workbook, not here
  const ranges = []; // where the new rows ended up, to tell the user what to copy
  let marked = 0; // rows tagged with this fill's id, so it can be taken back
  // Only the newest fill of a tab can be taken back: older marks are cleared so they never reach Google's per-sheet metadata limit.
  if (q.fillId) { try { sh.createDeveloperMetadataFinder().withKey("pcmFill").find().forEach(function (m) { if (m.getValue() !== String(q.fillId)) m.remove(); }); } catch (e) {} }
  const labStyle = wnLabelStyles(sh, p.hr, col, vals.length);
  // The chips' options, read from the template row: Category, Priority, Status, Assignee...
  const tplDv = tpl ? sh.getRange(tpl, 1, 1, lastCol).getDataValidations()[0] : [], chipOpts = {}, unmatched = [];
  tplDv.forEach(function (dv, j) { if (j !== col.action) { const o = wnOptions(dv); if (o && o.length) chipOpts[j] = o; } });
  // The template row's colours belong to ITS category, status and moved due date: a new row gets the ones the tab mostly uses for its own values.
  const most = function (o) { return Object.keys(o || {}).sort(function (a, b) { return o[b] - o[a]; })[0]; };
  const usual = {}, dueBg = {};
  if (tpl) {
    [col.category, col.priority, col.statu].forEach(function (j) {
      if (j == null) return;
      const g = sh.getRange(p.hr + 2, j + 1, lastRow - p.hr - 1, 1), fc = g.getFontColors(), fw = g.getFontWeights(), by = usual[j] = {};
      fc.forEach(function (c, i) { const v = String(vals[p.hr + 1 + i][j] || "").trim(), k = c[0] + "|" + fw[i][0]; if (v) { by[v] = by[v] || {}; by[v][k] = (by[v][k] || 0) + 1; } });
    });
    if (col.duedate != null) for (let r = p.hr + 1; r < vals.length; r++) if (String(vals[r][col.task] || "").trim()) dueBg[bgs[r][col.duedate]] = (dueBg[bgs[r][col.duedate]] || 0) + 1;
  }
  const sendRule = col.action != null ? wnActionRule(ss, false) : null, sentRule = col.action != null ? wnActionRule(ss, true) : null;
  const write = function (at1, op) { // at1 = first 1-based row of the block, rows already there and empty
    const out = [];
    if (p.sep) { const r = new Array(lastCol).fill(""); r[cD] = op.week.label; out.push(r); }
    op.rows.forEach(function (x, i) {
      const r = new Array(lastCol).fill("");
      Object.keys(x.cells).forEach(function (k) {
        const j = col[wnNorm(k)]; if (j == null || x.cells[k] === "") return;
        const c = chipOpts[j] ? wnCanon(x.cells[k], chipOpts[j]) : { v: x.cells[k], bad: [] };
        r[j] = c.v; c.bad.forEach(function (b) { unmatched.push({ task: String(x.cells.task || ""), column: String(vals[p.hr][j] || k), value: b }); });
      });
      if (col.startdate != null) r[col.startdate] = day(x.start || op.week.start);
      if (col.duedate != null) r[col.duedate] = day(x.due || op.week.due);
      boolCols.forEach(function (j) { r[j] = false; });
      if (!p.sep && i === 0 && op.type !== "into") r[cD] = op.week.label;
      out.push(r);
    });
    const firstTask = at1 + (p.sep ? 1 : 0);
    if (tpl) {
      const src = sh.getRange(tpl, 1, 1, lastCol), dst = sh.getRange(firstTask, 1, op.rows.length, lastCol);
      src.copyTo(dst, SpreadsheetApp.CopyPasteType.PASTE_FORMAT, false); src.copyTo(dst, SpreadsheetApp.CopyPasteType.PASTE_DATA_VALIDATION, false);
      Object.keys(usual).forEach(function (j) { op.rows.forEach(function (x, i) {
        const v = String(out[(p.sep ? 1 : 0) + i][j] || "").trim(); if (!v) return;
        const s = (most(usual[j][v]) || "#000000|normal").split("|");
        sh.getRange(firstTask + i, Number(j) + 1).setFontColor(s[0]).setFontWeight(s[1]);
      }); });
      if (col.duedate != null) sh.getRange(firstTask, col.duedate + 1, op.rows.length, 1).setBackground(most(dueBg));
    }
    // As tall as the tab's other task rows, and enough for each assignee's line: a second name was hidden in a one-line row.
    op.rows.forEach(function (x, i) { try { const who = String(x.cells.assignee || "").split(",").length, r1 = firstTask + i; sh.setRowHeight(r1, Math.max(tpl ? sh.getRowHeight(tpl) : 21, 21 * who)); } catch (e) {} });
    // Not in ClickUp yet: the Action chip is Send (the template row is usually a sent one, with Edit/Sync/Delete).
    if (sendRule) sh.getRange(firstTask, col.action + 1, op.rows.length, 1).setDataValidation(sendRule);
    if (p.sep && lab) sh.getRange(lab, 1, 1, lastCol).copyTo(sh.getRange(at1, 1, 1, lastCol), SpreadsheetApp.CopyPasteType.PASTE_FORMAT, false);
    sh.getRange(at1, 1, out.length, lastCol).setValues(out);
    if (q.fillId) for (let i = 0; i < out.length; i++) { try { sh.getRange((at1 + i) + ":" + (at1 + i)).addDeveloperMetadata("pcmFill", String(q.fillId)); marked++; } catch (e) {} }
    op.rows.forEach(function (x, i) { [col.taskdescription, col.workfile].forEach(function (j) { const v = j == null ? "" : out[(p.sep ? 1 : 0) + i][j]; if (v) wnRich(sh.getRange(firstTask + i, j + 1), v, labStyle); }); });
    ranges.push({ a: at1, n: out.length });
  };
  // The task's row is already there but as plain text (the workbook's own ClickUp sync gets there first):
  // give it the tab's chips and formats, and fill it in. A row that already has its chips only gets missing ones back
  // and its doubled quotes cleaned.
  let fixed = 0;
  const cC = col.category;
  if (p.dupes.length && cC != null && lastRow > p.hr + 1) {
    const dv = sh.getRange(p.hr + 2, cC + 1, lastRow - p.hr - 1, 1).getDataValidations(), doubled = /""""|""[^"\s]|[^"\s]""|\u201c"|"\u201d/;
    let all = null;
    let vt = 0; for (let i = dv.length - 1; i >= 0 && !vt; i--) if (dv[i][0]) vt = p.hr + 2 + i;
    p.dupes.forEach(function (d) {
      if (!vt) return;
      const cur = vals[d.row - 1], cd = col.clientdescription, bare = cd != null && /^["\u201c\u201d\s]+$/.test(String(cur[cd] == null ? "" : cur[cd]));
      if (dv[d.row - p.hr - 2] && dv[d.row - p.hr - 2][0]) {
        all = all || sh.getRange(p.hr + 2, 1, lastRow - p.hr - 1, lastCol).getDataValidations();
        let n = wnChipsBack(ss, sh, p.hr, col, vals, all, d.row);
        [["task description", col.taskdescription], ["work file", col.workfile]].forEach(function (x) { const v = d.x.cells[x[0]]; if (x[1] != null && v && doubled.test(String(cur[x[1]]))) { wnRich(sh.getRange(d.row, x[1] + 1), v, labStyle); n++; } });
        if (bare) { sh.getRange(d.row, cd + 1).setValue(""); n++; }
        if (n) fixed++;
        return;
      }
      const src = sh.getRange(vt, 1, 1, lastCol), dst = sh.getRange(d.row, 1, 1, lastCol);
      src.copyTo(dst, SpreadsheetApp.CopyPasteType.PASTE_DATA_VALIDATION, false); // the chips only: the row keeps its own colours
      if (col.action != null && String(cur[col.action] == null ? "" : cur[col.action]).trim() === "") sh.getRange(d.row, col.action + 1).setDataValidation(sentRule); // in ClickUp already
      Object.keys(d.x.cells).forEach(function (k) {
        const j = col[wnNorm(k)], v = d.x.cells[k];
        if (j == null || v === "" || v == null || k === "sent status" || k === "clickup task id") return;
        const now = String(cur[j] == null ? "" : cur[j]);
        // descriptions: written when empty or carrying the sync's doubled quotes (""text""); anyone's own text stays
        if (j === col.taskdescription || j === col.workfile) { if (!now.trim() || doubled.test(now)) wnRich(sh.getRange(d.row, j + 1), v, labStyle); }
        else if (now.trim() === "") sh.getRange(d.row, j + 1).setValue(v);
      });
      boolCols.forEach(function (j) { if (cur[j] === "") sh.getRange(d.row, j + 1).setValue(false); });
      if (bare) sh.getRange(d.row, cd + 1).setValue("");
      fixed++;
    });
  }
  let added = 0;
  // New weeks after everything go first (nothing above moves), then the rest from the bottom up.
  p.ops.filter(function (o) { return o.type === "append"; }).forEach(function (o) {
    // After the last week: 4 empty rows, the separator row, then the new week (an empty tab starts right under the header).
    const used = sh.getLastRow(), first = used <= p.hr + 1, at1 = first ? p.hr + 2 : used + 6, need = at1 + (p.sep ? 1 : 0) + o.rows.length - 1;
    if (need > sh.getMaxRows()) sh.insertRowsAfter(sh.getMaxRows(), need - sh.getMaxRows());
    if (!first) { blank(used + 1, 4); paintSep(used + 5); }
    write(at1, o); added += o.rows.length;
  });
  p.ops.filter(function (o) { return o.type !== "append"; }).sort(function (a, b) { return b.at - a.at || (a.week.start < b.week.start ? 1 : -1); }).forEach(function (o) {
    if (o.type === "into") { ins(o.at + 2, o.rows.length); const keepSep = p.sep; p.sep = false; write(o.at + 2, o); p.sep = keepSep; }
    else { // [separator] week [4 empty rows] - at the very top: week [4 empty rows] [separator] so the old first week gets one
      const len = (p.sep ? 1 : 0) + o.rows.length, at1 = o.at + 1;
      ins(at1, len + 5);
      if (o.top) { blank(at1 + len, 4); paintSep(at1 + len + 4); write(at1, o); }
      else { paintSep(at1); blank(at1 + 1 + len, 4); write(at1 + 1, o); }
    }
    added += o.rows.length;
  });
  ranges.sort(function (a, b) { return a.a - b.a; });
  const rows = ranges.map(function (g) { return g.n > 1 ? g.a + "-" + (g.a + g.n - 1) : String(g.a); });
  return { ok: true, added: added, skipped: p.skipped, fixed: fixed, unmatched: unmatched.slice(0, 50), tab: sh.getName(), gid: sh.getSheetId(), book: ss.getUrl(), marked: marked, account: me, rows: rows, url: ss.getUrl() + "#gid=" + sh.getSheetId() + (ranges.length ? "&range=A" + ranges[0].a : "") };
}
// Change cells of rows already in a What's Next tab, found by their ClickUp Task ID (never by row number,
// so rows moved meanwhile are still right). q.sheet = the tab's link (#gid), q.edits = [{ id, set: { header: value }, was, chips }].
// was = what the person saw in those cells (a cell changed since isn't written); chips = put the row's missing dropdowns back too.
// The sheet's own sync columns are never written. "YYYY-MM-DD" goes into Start/Due Date as a date.
const WN_KEEP = { "send?": 1, "edit?": 1, "delete?": 1, "sync?": 1 };
// Task Description / Work File cells the way the tabs show them: each "Label:" in the tab's own label style
// (read from its newest rows, else bold blue / green) and every URL a link. ClickUp's [url](url) becomes the URL.
function wnLabelStyles(sh, hr, col, lastRow) {
  const out = {}, n = Math.min(lastRow - hr - 1, 60);
  if (n < 1) return out;
  [col.taskdescription, col.workfile].forEach(function (j) {
    if (j == null) return;
    const rts = sh.getRange(lastRow - n + 1, j + 1, n, 1).getRichTextValues();
    for (let r = rts.length - 1; r >= 0; r--) {
      const c = rts[r][0]; if (!c) continue;
      c.getRuns().forEach(function (run) { const m = run.getText().match(/^\s*(Pre Description|Pre File|Description|File):/); if (m && !out[m[1]]) out[m[1]] = run.getTextStyle(); });
    }
  });
  return out;
}
function wnRich(range, text, st) {
  const s = String(text == null ? "" : text).replace(/\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)/g, function (all, t, u) { return !t || t === u ? u : t + " " + u; });
  const color = { "Pre Description": "#1155cc", "Description": "#1155cc", "Pre File": "#38761d", "File": "#38761d" };
  const b = SpreadsheetApp.newRichTextValue().setText(s);
  const lab = /(^|\n)(Pre Description|Pre File|Description|File):/g; let m;
  while ((m = lab.exec(s))) { const a = m.index + m[1].length; b.setTextStyle(a, a + m[2].length + 1, (st && st[m[2]]) || SpreadsheetApp.newTextStyle().setBold(true).setForegroundColor(color[m[2]]).build()); }
  const url = /https?:\/\/[^\s"<>]+/g;
  while ((m = url.exec(s))) b.setLinkUrl(m.index, m.index + m[0].length, m[0]);
  range.setRichTextValue(b.build());
}
// q: { book, gid, fillId }. Deletes the rows that fill wrote (bottom up), keeping any row that has a ClickUp Task ID.
function wnUnfillHere(q) {
  const me = Session.getEffectiveUser().getEmail(), fid = String(q.fillId || "");
  if (!fid) return { ok: false, error: "no fill id" };
  let ss; try { ss = SpreadsheetApp.openById(techDocId(q.book)); } catch (e) { return { ok: false, error: me + " can't open the sheet" }; }
  const bySheet = {};
  ss.createDeveloperMetadataFinder().withKey("pcmFill").withValue(fid).find().forEach(function (m) {
    const loc = m.getLocation(); if (loc.getLocationType() !== SpreadsheetApp.DeveloperMetadataLocationType.ROW) return;
    const g = loc.getRow(), sh = g.getSheet(); if (q.gid != null && q.gid !== "" && String(sh.getSheetId()) !== String(q.gid)) return;
    const id = sh.getSheetId(); (bySheet[id] = bySheet[id] || { sh: sh, rows: [] }).rows.push(g.getRow());
  });
  let removed = 0; const kept = [];
  Object.keys(bySheet).forEach(function (id) {
    const sh = bySheet[id].sh, v = sh.getRange(1, 1, Math.max(sh.getLastRow(), 1), Math.max(sh.getLastColumn(), 1)).getDisplayValues();
    let hr = -1; for (let i = 0; i < Math.min(v.length, 8) && hr < 0; i++) if (v[i].some(function (c) { return wnNorm(c) === "task"; })) hr = i;
    const idc = hr < 0 ? -1 : v[hr].findIndex(function (c) { return wnNorm(c) === "clickuptaskid"; }), tc = hr < 0 ? -1 : v[hr].findIndex(function (c) { return wnNorm(c) === "task"; });
    const dc = hr < 0 ? -1 : v[hr].findIndex(function (c) { return /^(daterange|date|week)$/.test(wnNorm(c)); }), cell = function (r, j) { return j < 0 ? "" : String((v[r - 1] || [])[j] || "").trim(); }, stay = {}, all = bySheet[id].rows;
    // A week heading stays while one of its tasks does: on its own row it is kept, in a task's row it moves to the next one left.
    all.forEach(function (r) { if (!cell(r, dc) || cell(r, idc)) return; for (let n = r + 1; n <= v.length && !cell(n, dc); n++) if (cell(n, tc) && (all.indexOf(n) < 0 || cell(n, idc))) { if (cell(r, tc)) sh.getRange(n, dc + 1).setValue(cell(r, dc)); else stay[r] = 1; break; } });
    all.sort(function (a, b) { return b - a; }).forEach(function (r) {
      if (stay[r]) return;
      const row = v[r - 1] || [];
      if (idc >= 0 && String(row[idc] || "").trim()) { kept.push(String(tc >= 0 ? row[tc] : "row " + r)); return; } // in ClickUp already: delete it there first
      sh.deleteRow(r); removed++;
    });
  });
  return { ok: true, removed: removed, kept: kept.slice(0, 50), account: me };
}
// A row that isn't in ClickUp yet, found by its number and task name (e: { row, task, was }). Refused when it was sent,
// is gone, or a cell about to be written no longer reads the way the person saw it. Returns { row } or { error }.
function wnUnsentRow(vals, hr, col, e) {
  const flat = function (s) { return String(s == null ? "" : s).replace(/\r\n?/g, "\n").trim(); }, name = flat(e.task), cT = col.task, cI = col.clickuptaskid;
  if (!name) return { error: "gone" };
  const at = Number(e.row) - 1, is = function (r) { return r > hr && vals[r] && flat(vals[r][cT]) === name; }, sent = function (r) { return !!flat(vals[r][cI]); };
  let r = at;
  if (is(at)) { if (sent(at)) return { error: "sent" }; }
  else {
    const same = []; for (let i = hr + 1; i < vals.length; i++) if (is(i)) same.push(i);
    const free = same.filter(function (i) { return !sent(i); });
    if (free.length !== 1) return { error: free.length ? "moved" : same.length ? "sent" : "gone" };
    r = free[0];
  }
  const was = e.was || {}, diff = Object.keys(was).some(function (h) { const j = col[wnNorm(h)]; return j != null && flat(vals[r][j]) !== flat(was[h]); });
  return diff ? { error: "changed" } : { row: r + 1 };
}
function wnCellsHere(q) {
  const me = Session.getEffectiveUser().getEmail(), id = techDocId(q.sheet), gid = (String(q.sheet || "").match(/[#&?]gid=(\d+)/) || [])[1];
  let ss; try { ss = SpreadsheetApp.openById(id); } catch (e) { return { ok: false, error: me + " can't open that sheet" }; }
  const tabs = ss.getSheets(), sh = gid != null && tabs.filter(function (s) { return String(s.getSheetId()) === gid; })[0];
  if (!sh) return { ok: false, error: "the link has no tab (#gid=) in that sheet" };
  const lastCol = Math.max(sh.getLastColumn(), 1), lastRow = Math.max(sh.getLastRow(), 1), vals = sh.getRange(1, 1, lastRow, lastCol).getDisplayValues();
  let hr = -1; for (let i = 0; i < Math.min(8, vals.length); i++) if (vals[i].some(function (v) { return wnNorm(v) === "task"; })) { hr = i; break; }
  if (hr < 0) return { ok: false, error: "the tab has no Task column header" };
  const col = {}, raw = {}; vals[hr].forEach(function (v, j) { const k = wnNorm(v); if (k && !(k in col)) { col[k] = j; raw[k] = String(v).trim().toLowerCase(); } });
  const cI = col.clickuptaskid; if (cI == null) return { ok: false, error: "the tab has no ClickUp Task ID column" };
  const rowOf = {}; for (let r = hr + 1; r < vals.length; r++) { const v = wnId(vals[r][cI]); if (v && !(v in rowOf)) rowOf[v] = r + 1; }
  const day = function (s) { return Utilities.parseDate(String(s), ss.getSpreadsheetTimeZone(), "yyyy-MM-dd"); }; // midnight in the workbook, not here
  const flat = function (s) { return String(s == null ? "" : s).replace(/\r\n?/g, "\n").trim(); }, changed = [];
  let dvs = null, chips = 0;
  let done = 0, labStyle = null; const missing = [], refused = [], rowEdits = [];
  (q.edits || []).slice(0, 500).forEach(function (e) {
    let row;
    if (e && !e.id && e.row) { const f = wnUnsentRow(vals, hr, col, e); rowEdits.push(f); if (f.error) return; row = f.row; }
    else { row = rowOf[String(e && e.id || "").trim()]; if (!row) { missing.push(String(e && e.id || "")); return; }
      const was = e.was || {}; if (Object.keys(was).some(function (h) { const j = col[wnNorm(h)]; return j != null && flat(vals[row - 1][j]) !== flat(was[h]); })) { changed.push(String(e.id).trim()); return; }
      if (e.chips) { dvs = dvs || sh.getRange(hr + 2, 1, vals.length - hr - 1, lastCol).getDataValidations(); chips += wnChipsBack(ss, sh, hr, col, vals, dvs, row); } }
    Object.keys((e && e.set) || {}).forEach(function (h) {
      const k = wnNorm(h), j = col[k];
      if (j == null || j === cI || WN_KEEP[raw[k]] || k === "sentstatu" || k === "log") { refused.push(h); return; }
      let v = e.set[h]; if ((k === "startdate" || k === "duedate") && /^\d{4}-\d{2}-\d{2}$/.test(String(v))) v = day(v);
      if ((k === "taskdescription" || k === "workfile") && v) { if (!labStyle) labStyle = wnLabelStyles(sh, hr, col, vals.length); wnRich(sh.getRange(row, j + 1), v, labStyle); }
      else sh.getRange(row, j + 1).setValue(v);
      done++;
    });
  });
  return { ok: true, done: done, missing: missing, refused: refused, changed: changed, chips: chips, rowEdits: rowEdits, tab: sh.getName(), account: me };
}
// After an export: { key, ym, total } -> REPORT_DELIVERED[key][ym] = total (the client file's printed total).
function deliveredSave(q, meRow, owner) {
  if (!gdataAllowed(meRow, owner)) return { ok: false, error: "not allowed" };
  const key = String(q.key || "").slice(0, 60), ym = String(q.ym || ""), total = Number(q.total);
  if (!key || !/^\d{4}-\d{2}$/.test(ym) || !isFinite(total) || total < 0) return { ok: false, error: "bad delivered total" };
  const d = js(bigPropGet("REPORT_DELIVERED"), {});
  d[key] = d[key] || {}; d[key][ym] = { total: total, at: now(), by: String((meRow && meRow.name) || (owner ? "owner" : "")).slice(0, 60) };
  bigPropSet("REPORT_DELIVERED", JSON.stringify(d));
  return { ok: true };
}
function probe(q, meRow, owner) {
  if (!owner && !(meRow && userState(meRow) === "ok")) return { ok: false, error: "not allowed" };
  const url = String(q.url || "");
  if (url.length > 300 || !/^https?:\/\/[a-z0-9.-]+(?::\d+)?(?:[\/?#]|$)/i.test(url)) return { ok: false, error: "bad url" };
  const host = url.replace(/^https?:\/\//i, "").split(/[\/:?#]/)[0].toLowerCase();
  if (!/\.[a-z]{2,}$/.test(host) || /^(?:localhost|127\.|10\.|192\.168\.|169\.254\.|0\.)|\.(?:local|internal|lan)$/.test(host)) return { ok: false, error: "bad url" };
  const cache = CacheService.getScriptCache(), ck = "probe:" + url.slice(0, 200);
  const hit = cache.get(ck);
  if (hit) return JSON.parse(hit);
  const t0 = Date.now();
  let r;
  try {
    const res = UrlFetchApp.fetch(url, { muteHttpExceptions: true, followRedirects: true, headers: { "User-Agent": "Mozilla/5.0 (compatible; PCM site check)" } });
    const st = res.getResponseCode();
    r = { ok: true, status: st, up: st >= 200 && st < 400, ms: Date.now() - t0 };
  } catch (e) {
    r = { ok: true, status: 0, up: false, error: String((e && e.message) || e).slice(0, 120), ms: Date.now() - t0 };
  }
  cache.put(ck, JSON.stringify(r), 300);
  return r;
}

// ---------- users ----------
function findUser(install) { return readAll("Users").find((u) => String(u.install) === install) || null; }
function userState(u) {
  if (!u) return "ok";
  if (u.status === "banned") return "banned";
  if (Number(u.mutedUntil) > now()) return "muted";
  return "ok";
}
// A check-in rewrites the person's row only when something in it changed or
// 10 minutes passed (lastSeen), so the calls every few minutes cost no write.
function helloFields(q, u) {
  return {
    cuUserId: String(q.cuUserId || (u && u.cuUserId) || "").slice(0, 30),
    name: String(q.name || (u && u.name) || "").slice(0, 80),
    avatar: /^https:\/\//.test(String(q.avatar || "")) ? String(q.avatar).slice(0, 500) : String((u && u.avatar) || ""),
    version: String(q.version || (u && u.version) || "").slice(0, 20),
    perf: typeof q.perf === "string" && q.perf.length <= 900 ? q.perf : String((u && u.perf) || ""),
  };
}
function helloNeedsWrite(q, u) {
  if (!u) return true;
  if (now() - (Number(u.lastSeen) || 0) > 10 * 60000) return true;
  const f = helloFields(q, u);
  return Object.keys(f).some((k) => String(u[k] == null ? "" : u[k]) !== f[k]);
}
function helloReply(q, u) {
  const install = cleanInstall(q);
  return { ok: true, state: userState(u), mutedUntil: Number(u && u.mutedUntil) || 0, settings: pubWithKey(u), role: install === setting("OWNER_INSTALL", "") ? "owner" : (u && u.role === "admin" ? "admin" : "user") };
}
function hello(q) {
  const install = cleanInstall(q);
  if (!install) return { ok: false, error: "no install id" };
  let u = findUser(install);
  const t = now();
  if (!u) u = { install, firstSeen: t, status: "ok", mutedUntil: 0 };
  u.cuUserId = String(q.cuUserId || u.cuUserId || "").slice(0, 30);
  u.name = String(q.name || u.name || "").slice(0, 80);
  u.avatar = /^https:\/\//.test(String(q.avatar || "")) ? String(q.avatar).slice(0, 500) : (u.avatar || "");
  u.color = /^#[0-9a-f]{3,8}$/i.test(String(q.color || "")) ? String(q.color) : (u.color || "");
  u.initials = String(q.initials || u.initials || "").slice(0, 4);
  u.version = String(q.version || u.version || "").slice(0, 20);
  if (typeof q.perf === "string" && q.perf.length <= 900) u.perf = q.perf; // scores + counts, shown to admins
  u.lastSeen = t;
  writeRow("Users", u);
  return { ok: true, state: userState(u), mutedUntil: Number(u.mutedUntil) || 0, settings: pubWithKey(u), role: install === setting("OWNER_INSTALL", "") ? "owner" : (u.role === "admin" ? "admin" : "user") };
}
function users() {
  const t = now();
  let pr = {};
  try { pr = props().getProperties() || {}; } catch (e) {} // presence is an extra: the list works without it
  const pres = (u) => js(pr["pres_" + String(u.install)] || "", null) || {};
  const list = readAll("Users").map((u) => ({
    onAt: Number(pres(u).on) || 0, actAt: Number(pres(u).act) || 0, day: pres(u).day || null,
    install: String(u.install), cuUserId: String(u.cuUserId), name: String(u.name), avatar: String(u.avatar), color: String(u.color), initials: String(u.initials),
    version: String(u.version), firstSeen: Number(u.firstSeen) || 0, lastSeen: Number(u.lastSeen) || 0, state: userState(u), mutedUntil: Number(u.mutedUntil) || 0,
    role: String(u.install) === setting("OWNER_INSTALL", "") ? "owner" : (u.role === "admin" ? "admin" : "user"),
    perf: js(String(u.perf || ""), null), approved: isApproved(u),
  })).sort((a, b) => b.lastSeen - a.lastSeen);
  const day = 86400000;
  return { ok: true, presence: true, users: list, total: list.length, activeToday: list.filter((u) => t - u.lastSeen < day).length, activeWeek: list.filter((u) => t - u.lastSeen < 7 * day).length, settings: Object.assign(pub(), { psiKey: setting("PSI_KEY", "") }) };
}

// ---------- threads / messages ----------
function threads(q, admin) {
  const install = cleanInstall(q);
  const msgs = readAll("Messages").filter((m) => !m.deleted);
  const mineThreads = new Set(msgs.filter((m) => String(m.install) === install).map((m) => String(m.threadId)));
  const list = readAll("Threads").filter((t) => !t.deleted).map((t) => {
    const mt = js(t.metoo, []);
    return {
      id: String(t.id), title: String(t.title), status: String(t.status || "open"), pinned: !!t.pinned, locked: !!t.locked, fixedIn: String(t.fixedIn || ""),
      byName: String(t.byName), byAvatar: String(t.byAvatar), createdAt: Number(t.createdAt) || 0, lastAt: Number(t.lastAt) || 0, lastRole: String(t.lastRole || ""),
      count: Number(t.count) || 0, metoo: mt.length, metooMine: mt.indexOf(install) >= 0,
      mine: String(t.byInstall) === install || mineThreads.has(String(t.id)) || mt.indexOf(install) >= 0,
    };
  }).sort((a, b) => (b.pinned - a.pinned) || (b.lastAt - a.lastAt)).slice(0, 300);
  return { ok: true, threads: list, settings: pub(), admin: !!admin };
}
function thread(q, admin) {
  const id = String(q.id || "");
  const t = readAll("Threads").find((x) => String(x.id) === id && !x.deleted);
  if (!t) return { ok: false, error: "That thread was removed." };
  const install = cleanInstall(q);
  const showFiles = admin || pub().filesPublic;
  const names = {};
  for (const u of readAll("Users")) names[String(u.install)] = String(u.name || "");
  const all = readAll("Messages").filter((m) => String(m.threadId) === id);
  const byId = {};
  for (const m of all) byId[String(m.id)] = m;
  const msgs = all.filter((m) => !m.deleted).map((m) => {
    const rx = js(m.reactions, {});
    const reactions = REACTIONS.filter((e) => Array.isArray(rx[e]) && rx[e].length).map((e) => ({ emoji: e, count: rx[e].length, mine: rx[e].indexOf(install) >= 0, who: rx[e].slice(0, 12).map((i) => names[i] || "someone") }));
    const q2 = m.replyTo ? byId[String(m.replyTo)] : null;
    const replyTo = q2 ? { id: String(q2.id), name: String(q2.name || ""), text: q2.deleted ? "(deleted)" : String(q2.text || "").slice(0, 140) } : null;
    const files = js(m.files, []).map((f) => {
      const o = { name: String(f.name), type: String(f.type || "") };
      if (showFiles && /^image\//.test(o.type)) { try { const th = DriveApp.getFileById(f.id).getThumbnail(); if (th) o.thumb = "data:" + th.getContentType() + ";base64," + Utilities.base64Encode(th.getBytes()); } catch (e) {} }
      if (admin) o.url = "https://drive.google.com/file/d/" + f.id + "/view";
      return o;
    });
    return {
      id: String(m.id), name: String(m.name), avatar: String(m.avatar), color: String(m.color), initials: String(m.initials), role: String(m.role || "user"),
      text: String(m.text), at: Number(m.at) || 0, editedAt: Number(m.editedAt) || 0, files, mine: String(m.install) === install,
      diag: admin ? String(m.diag || "") : "", install: admin ? String(m.install) : "",
      reactions, replyTo,
    };
  }).sort((a, b) => a.at - b.at);
  const mt = js(t.metoo, []);
  return { ok: true, thread: { id, title: String(t.title), status: String(t.status || "open"), pinned: !!t.pinned, locked: !!t.locked, fixedIn: String(t.fixedIn || ""), metoo: mt.length, metooMine: mt.indexOf(install) >= 0 }, messages: msgs, settings: pub(), admin: !!admin };
}
function rateOk(install, admin) {
  if (admin) return true;
  const c = CacheService.getScriptCache();
  const k = "p:" + install;
  const n = Number(c.get(k) || 0);
  if (n >= POSTS_PER_HOUR) return false;
  const slow = pub().slowMin;
  if (slow > 0) {
    const last = Number(c.get("last:" + install) || 0);
    if (last && now() - last < slow * 60000) return "slow";
  }
  c.put(k, String(n + 1), 3600);
  c.put("last:" + install, String(now()), 6 * 3600);
  return true;
}
function saveFiles(files, label) {
  const list = Array.isArray(files) ? files.slice(0, MAX_FILES) : [];
  if (!list.length) return [];
  let total = 0;
  for (const f of list) total += String((f && f.b64) || "").length;
  if (total > MAX_TOTAL_B64) throw new Error("The files are too big (20 MB in total).");
  const dir = folder().createFolder(label.replace(/[\\/:*?"<>|]/g, " ").slice(0, 80));
  return list.map((f) => {
    const blob = Utilities.newBlob(Utilities.base64Decode(String(f.b64 || "")), String(f.type || "application/octet-stream"), String(f.name || "file").slice(0, 120));
    const file = dir.createFile(blob);
    return { id: file.getId(), name: file.getName(), type: blob.getContentType() };
  });
}
function post(q, admin) {
  const install = cleanInstall(q);
  if (!install && !admin) return { ok: false, error: "no install id" };
  const u = findUser(install);
  const st = admin ? "ok" : userState(u);
  if (st === "banned") return { ok: false, error: "You can't post here any more (ask your admin)." };
  if (st === "muted") return { ok: false, error: "You're muted until " + new Date(Number(u.mutedUntil)).toLocaleString() + "." };
  const text = String(q.text || "").trim().slice(0, MSG_MAX);
  const files = Array.isArray(q.files) ? q.files : [];
  if (!text && !files.length) return { ok: false, error: "Write something first." };
  const t = now();
  const who = admin && q.asAdmin !== false ? { role: "admin" } : { role: "user" };
  let th;
  if (q.threadId) {
    th = readAll("Threads").find((x) => String(x.id) === String(q.threadId) && !x.deleted);
    if (!th) return { ok: false, error: "That thread was removed." };
    if (th.locked && !admin) return { ok: false, error: "This thread is locked." };
  } else {
    const title = String(q.title || "").trim().slice(0, TITLE_MAX);
    if (!title) return { ok: false, error: "Give the issue a short title." };
    th = { id: "t" + t.toString(36) + Math.random().toString(36).slice(2, 5), title, status: "open", pinned: "", locked: "", fixedIn: "",
      byInstall: install, byName: String((u && u.name) || q.name || "").slice(0, 80), byAvatar: String((u && u.avatar) || ""), createdAt: t, metoo: "[]", count: 0, deleted: "" };
  }
  // Rate limits last, so a post refused for another reason doesn't use them up.
  const r = rateOk(install, admin);
  if (r === "slow") return { ok: false, error: "Slow mode is on: one message every " + pub().slowMin + " min." };
  if (!r) return { ok: false, error: "Too many messages - try again later." };
  const saved = saveFiles(files, th.id + " " + new Date(t).toISOString().slice(0, 16));
  const m = {
    id: "m" + t.toString(36) + Math.random().toString(36).slice(2, 5), threadId: th.id, install,
    name: String((u && u.name) || q.name || (admin ? "Admin" : "")).slice(0, 80), avatar: String((u && u.avatar) || ""), color: String((u && u.color) || ""), initials: String((u && u.initials) || ""),
    role: who.role, text, at: t, editedAt: "", files: JSON.stringify(saved), diag: String(q.diag || "").slice(0, 45000), deleted: "",
    reactions: "{}", replyTo: String(q.replyTo || "").slice(0, 40),
  };
  writeRow("Messages", m);
  th.lastAt = t; th.lastRole = who.role; th.count = (Number(th.count) || 0) + 1;
  writeRow("Threads", th);
  if (who.role !== "admin") {
    try {
      MailApp.sendEmail(Session.getEffectiveUser().getEmail(), "[PCM hub] " + (q.threadId ? "Reply: " : "New issue: ") + th.title,
        (m.name || "Someone") + ":\n\n" + text + (saved.length ? "\n\n(" + saved.length + " file(s) attached)" : "") + "\n\nOpen the extension's Help & issues tab to answer.");
    } catch (e) {}
  }
  return { ok: true, threadId: th.id, messageId: m.id };
}
// A reaction on a message: toggles this install's emoji (muted / banned can't).
function react(q) {
  const install = cleanInstall(q);
  const emoji = String(q.emoji || "");
  if (!install || REACTIONS.indexOf(emoji) < 0) return { ok: false, error: "not allowed" };
  const st = userState(findUser(install));
  if (st !== "ok") return { ok: false, error: st === "banned" ? "You can't react here any more." : "You're muted for now." };
  const m = readAll("Messages").find((x) => String(x.id) === String(q.id) && !x.deleted);
  if (!m) return { ok: false, error: "That message was removed." };
  const rx = js(m.reactions, {});
  const list = Array.isArray(rx[emoji]) ? rx[emoji] : [];
  const i = list.indexOf(install);
  if (i >= 0) list.splice(i, 1); else list.push(install);
  rx[emoji] = list;
  m.reactions = JSON.stringify(rx);
  writeRow("Messages", m);
  return { ok: true, count: list.length, mine: i < 0 };
}
function metoo(q) {
  const install = cleanInstall(q);
  const th = readAll("Threads").find((x) => String(x.id) === String(q.id) && !x.deleted);
  if (!th || !install) return { ok: false, error: "not found" };
  const mt = js(th.metoo, []);
  const i = mt.indexOf(install);
  if (i >= 0) mt.splice(i, 1); else mt.push(install);
  th.metoo = JSON.stringify(mt);
  writeRow("Threads", th);
  return { ok: true, metoo: mt.length, mine: i < 0 };
}
function deleteOwn(q) {
  const install = cleanInstall(q);
  const m = readAll("Messages").find((x) => String(x.id) === String(q.id) && !x.deleted);
  if (!m || String(m.install) !== install) return { ok: false, error: "You can only delete your own messages." };
  m.deleted = now();
  writeRow("Messages", m);
  bumpCount(String(m.threadId));
  return { ok: true };
}
function bumpCount(threadId) {
  const th = readAll("Threads").find((x) => String(x.id) === threadId);
  if (!th) return;
  const left = readAll("Messages").filter((m) => String(m.threadId) === threadId && !m.deleted);
  th.count = left.length;
  if (!left.length) th.deleted = now(); // nothing left: the thread goes too
  writeRow("Threads", th);
}

// ---------- admin ----------
function mod(q) {
  const op = String(q.op || "");
  // The person acted on. "install" is always the CALLER's own id (the extension
  // adds it to every call), so the target travels as "target".
  const target = String(q.target || "").replace(/[^a-z0-9]/gi, "").slice(0, 40);
  if (["editMsg", "deleteMsg"].indexOf(op) >= 0) {
    const m = readAll("Messages").find((x) => String(x.id) === String(q.id) && !x.deleted);
    if (!m) return { ok: false, error: "message not found" };
    if (op === "editMsg") { m.text = String(q.text || "").slice(0, MSG_MAX); m.editedAt = now(); writeRow("Messages", m); }
    else { m.deleted = now(); writeRow("Messages", m); bumpCount(String(m.threadId)); }
    return { ok: true };
  }
  // "forget": take a copy off the Users list. The Users sheet is keyed by install
  // id, so one person who reinstalled or uses a second Chrome profile holds two
  // rows and shows up twice in the admin panel; this is how the admin clears the
  // leftovers. Nothing on that computer changes, and the row comes back on its
  // next check-in - hello() recreates it.
  // Roles: the owner only. The owner's own row can't be changed.
  const ownerInstall = setting("OWNER_INSTALL", "");
  if (op === "role") {
    if (!q._owner) return { ok: false, error: "Only the hub's owner can make someone an admin." };
    if (target === ownerInstall) return { ok: false, error: "That's you - the owner stays an admin." };
    const u = findUser(target);
    if (!u) return { ok: false, error: "user not found" };
    u.role = q.role === "admin" ? "admin" : "";
    writeRow("Users", u);
    return { ok: true };
  }
  if (["forget", "mute", "unmute", "ban", "unban"].indexOf(op) >= 0 && !q._owner) {
    const t = findUser(target);
    if (target === ownerInstall || (t && t.role === "admin")) return { ok: false, error: "Only the owner can do that to an admin." };
  }
  if (op === "approve" || op === "unapprove") {
    if (!findUser(target)) return { ok: false, error: "user not found" };
    const m = js(bigPropGet("APPROVED"), {});
    m[target] = op === "approve";
    bigPropSet("APPROVED", JSON.stringify(m));
    return { ok: true };
  }
  if (op === "forget") {
    const u = findUser(target);
    if (!u) return { ok: true, gone: true }; // already off the list: nothing to do
    deleteRow("Users", u);
    return { ok: true };
  }
  if (["mute", "unmute", "ban", "unban"].indexOf(op) >= 0) {
    const u = findUser(target);
    if (!u) return { ok: false, error: "user not found" };
    if (op === "mute") u.mutedUntil = now() + Math.max(1, Math.min(24 * 30, Number(q.hours) || 24)) * 3600000;
    if (op === "unmute") u.mutedUntil = 0;
    if (op === "ban") u.status = "banned";
    if (op === "unban") u.status = "ok";
    writeRow("Users", u);
    return { ok: true };
  }
  const th = readAll("Threads").find((x) => String(x.id) === String(q.id) && !x.deleted);
  if (!th) return { ok: false, error: "thread not found" };
  if (op === "pin") th.pinned = 1;
  else if (op === "unpin") th.pinned = "";
  else if (op === "lock") th.locked = 1;
  else if (op === "unlock") th.locked = "";
  else if (op === "resolve") { th.status = "resolved"; th.fixedIn = String(q.fixedIn || "").slice(0, 20); th.lastAt = now(); th.lastRole = "admin"; }
  else if (op === "reopen") { th.status = "open"; th.fixedIn = ""; }
  else if (op === "rename") th.title = String(q.title || th.title).slice(0, TITLE_MAX);
  else if (op === "deleteThread") th.deleted = now();
  else return { ok: false, error: "unknown op" };
  writeRow("Threads", th);
  return { ok: true };
}
// ---------- notices ----------
// Everyone: the notices still showing (newest first, at most 10).
function notices() {
  const t = now();
  const list = readAll("Notices").filter((n) => !n.ended && Number(n.until) > t)
    .sort((a, b) => Number(b.createdAt) - Number(a.createdAt)).slice(0, 10)
    .map((n) => ({ id: String(n.id), title: String(n.title), text: String(n.text), level: String(n.level || "info"), createdAt: Number(n.createdAt) || 0, until: Number(n.until) || 0 }));
  return { ok: true, notices: list };
}
// ---------- task reminders between teammates ----------
// nudge { toUser (ClickUp user id), taskId, taskName, taskUrl, text }: only to
// someone whose extension has checked in (so it can actually show it).
function nudge(q) {
  const install = cleanInstall(q);
  const u = install ? findUser(install) : null;
  if (!u) return { ok: false, error: "Open the extension once more so the hub knows who you are, then try again." };
  const st = userState(u);
  if (st !== "ok") return { ok: false, error: st === "banned" ? "You can't send reminders (ask your admin)." : "You're muted for now." };
  if (!isApproved(u)) return { ok: false, error: "Your admin hasn't approved this copy yet (Admin › Users › Approve)." };
  const to = String(q.toUser || "").replace(/[^0-9]/g, "").slice(0, 30);
  if (!to) return { ok: false, error: "No person picked." };
  if (to === String(u.cuUserId)) return { ok: false, reason: "self", error: "That's you." };
  if (!readAll("Users").some((x) => String(x.cuUserId) === to && x.status !== "banned")) return { ok: false, reason: "no-extension" };
  const t = now();
  const all = readAll("Nudges");
  if (all.filter((n) => String(n.fromInstall) === install && t - Number(n.at) < 3600000).length >= NUDGES_PER_HOUR) return { ok: false, error: "That's a lot of reminders for one hour - try again later." };
  const url = /^https:\/\/app\.clickup\.com\//.test(String(q.taskUrl || "")) ? String(q.taskUrl).slice(0, 300) : "";
  writeRow("Nudges", { id: "n" + t.toString(36) + Math.random().toString(36).slice(2, 5), toUser: to, fromInstall: install, fromUser: String(u.cuUserId || ""), fromName: String(u.name || "").slice(0, 80),
    taskId: String(q.taskId || "").slice(0, 40), taskName: String(q.taskName || "").slice(0, 200), taskUrl: url, text: String(q.text || "").trim().slice(0, 300), at: t, deliveredAt: "" });
  return { ok: true };
}
// Is there anything for this install's user to collect? (read only, no lock)
function nudgesWaiting(q) {
  const install = cleanInstall(q);
  const u = install ? findUser(install) : null;
  if (!u || !u.cuUserId || !isApproved(u)) return false; // the ClickUp id is only what the copy says it is
  const t = now();
  return readAll("Nudges").some((n) => String(n.toUser) === String(u.cuUserId) && !n.deliveredAt && t - Number(n.at) < 7 * 86400000);
}
// nudges: this install's user's reminders not collected yet (marked collected now).
function nudges(q) {
  const install = cleanInstall(q);
  const u = install ? findUser(install) : null;
  if (!u || !u.cuUserId || !isApproved(u)) return { ok: true, nudges: [] };
  const t = now();
  const list = readAll("Nudges").filter((n) => String(n.toUser) === String(u.cuUserId) && !n.deliveredAt && t - Number(n.at) < 7 * 86400000);
  for (const n of list) { n.deliveredAt = t; writeRow("Nudges", n); }
  return { ok: true, nudges: list.map((n) => ({ id: String(n.id), fromName: String(n.fromName), taskId: String(n.taskId), taskName: String(n.taskName), taskUrl: String(n.taskUrl), text: String(n.text), at: Number(n.at) || 0 })) };
}

// ---------- client notices ----------
// cnotePost { notes: JSON [{ id, client, ... }] }: added once per Slack message (id);
// a later copy with the AI's reading (ai = when it was read) replaces the fields.
function cnotePost(q) {
  const install = cleanInstall(q);
  const u = install ? findUser(install) : null;
  if (!gdataAllowed(u)) return { ok: false, error: "not allowed" };
  const list = js(String(q.notes || ""), []);
  if (!Array.isArray(list)) return { ok: false, error: "bad notes" };
  const rows = readAll("ClientNotes");
  const str = (v, n) => { const s = String(v == null ? "" : v).slice(0, n); return /^[=+\-@]/.test(s) ? "'" + s : s; };
  let added = 0;
  for (const n of list.slice(0, 10)) {
    const id = str(n && n.id, 60).replace(/[^A-Za-z0-9-]/g, "");
    if (!id || !n.client) continue;
    const row = rows.find((r) => String(r.id) === id);
    const ai = Number(n.ai) || 0;
    if (row && !(ai && ai > (Number(row.ai) || 0))) continue;
    const o = row || { id, byInstall: install, byName: str(u.name, 80), addedAt: now() };
    Object.assign(o, { client: str(n.client, 120), channel: str(n.channel, 20), at: Number(n.at) || 0, text: str(n.text, 1500),
      permalink: /^https:\/\/[a-z0-9.-]+\.slack\.com\//.test(String(n.permalink || "")) ? str(n.permalink, 300) : "",
      fromMs: Number(n.fromMs) || 0, untilMs: Number(n.untilMs) || 0, kind: str(n.kind, 40), summary: str(n.summary, 300),
      important: n.important === "0" || n.important === "1" ? n.important : "", onsite: str(n.onsite, 900), ai });
    writeRow("ClientNotes", o);
    if (!row) { rows.push(o); added++; }
  }
  return { ok: true, added };
}
// cnotes: the last 45 days' notices (newest first, at most 60).
function cnotes(q) {
  const install = cleanInstall(q);
  const u = install ? findUser(install) : null;
  if (!gdataAllowed(u)) return { ok: false, error: "not allowed" };
  const t = now();
  const list = readAll("ClientNotes").filter((r) => t - (Number(r.at) || 0) < CNOTES_KEEP_MS || Number(r.untilMs || r.fromMs) > t)
    .sort((a, b) => Number(b.at) - Number(a.at)).slice(0, 60)
    .map((r) => ({ id: String(r.id), client: String(r.client), channel: String(r.channel), at: Number(r.at) || 0, text: String(r.text), permalink: String(r.permalink),
      fromMs: Number(r.fromMs) || 0, untilMs: Number(r.untilMs) || 0, kind: String(r.kind), summary: String(r.summary), important: String(r.important), onsite: String(r.onsite), ai: Number(r.ai) || 0, byName: String(r.byName) }));
  return { ok: true, notes: list };
}
// Admin: op "post" { title, text, level, until } or op "end" { id }.
function notice(q) {
  if (q.op === "end") {
    const n = readAll("Notices").find((x) => String(x.id) === String(q.id || ""));
    if (!n) return { ok: false, error: "notice not found" };
    n.ended = now(); writeRow("Notices", n);
    return notices();
  }
  const title = String(q.title || "").trim().slice(0, TITLE_MAX);
  const text = String(q.text || "").trim().slice(0, MSG_MAX);
  if (!title) return { ok: false, error: "Write a title for the notice." };
  const level = ["info", "important", "urgent"].includes(q.level) ? q.level : "info";
  const until = Math.min(Number(q.until) || 0, now() + 60 * 86400000);
  if (!(until > now())) return { ok: false, error: "Pick when the notice should stop showing (a time in the future)." };
  writeRow("Notices", { id: Utilities.getUuid().slice(0, 12), title, text, level, createdAt: now(), until, ended: "" });
  return notices();
}
function saveSettings(q) {
  if (q.slowMin != null) props().setProperty("SLOW_MIN", String(Math.max(0, Math.min(120, Number(q.slowMin) || 0))));
  if (q.filesPublic != null) props().setProperty("FILES_PUBLIC", q.filesPublic ? "1" : "0");
  if (q.psiKey != null) { // one or more keys, comma-separated: each copy moves to the next when one is used up
    const ks = String(q.psiKey).split(/[\s,;]+/).filter(function (k) { return k; });
    if (ks.some(function (k) { return !/^[A-Za-z0-9_-]{20,60}$/.test(k); })) return { ok: false, error: "That doesn't look like an API key." };
    props().setProperty("PSI_KEY", ks.slice(0, 10).join(","));
  }
  return { ok: true, settings: Object.assign(pub(), { psiKey: setting("PSI_KEY", "") }) };
}

// ---------- Client reports sheet (Clients › Reports) ----------
// REPORTS_CFG { sheet, by, at, notes: { [client key]: { name, kind: "internal" | "paused" | "note", text, by, at } } }.
// The sheet link is set by an admin and seen by everyone (each person reads the sheet with their own
// Google sign-in). Ticks and text edited in the extension are written HERE, as this hub's owner, after
// checking the cell still holds what the person saw; every change goes to the ReportLog tab of this
// hub's own book (who, when, before, after), so nothing changed or cleared from the extension is lost.
const REP_SHEET = /^https:\/\/docs\.google\.com\/spreadsheets\/(?:u\/\d+\/)?d\/([A-Za-z0-9_-]{20,})/;
function repKey(s) { return String(s || "").toLowerCase().replace(/[^a-z0-9]/g, ""); }
function repNorm(s) { return String(s == null ? "" : s).replace(/\s+/g, " ").trim(); }
function repCfg() { return js(bigPropGet("REPORTS_CFG"), {}) || {}; }
function repWho(meRow, owner) { return String((meRow && meRow.name) || (owner ? "admin" : "someone")).slice(0, 80); }
function repLog(q, meRow, owner, e) {
  const sh = table("ReportLog");
  sh.appendRow([Utilities.getUuid().slice(0, 8), now(), String(q.install || "").slice(0, 60), repWho(meRow, owner), e.what, e.tab || "", e.gid || "", e.client || "", e.column || "", e.row == null ? "" : e.row, e.col == null ? "" : e.col, String(e.before == null ? "" : e.before).slice(0, 2000), String(e.after == null ? "" : e.after).slice(0, 2000)].map(cellText));
}
function repLogRead(n) {
  const sh = table("ReportLog"), last = sh.getLastRow();
  if (last < 2) return [];
  const k = Math.min(n, last - 1), head = SHEETS.ReportLog;
  return sh.getRange(last - k + 1, 1, k, head.length).getValues().reverse().map(function (r) { const o = {}; head.forEach(function (h, i) { o[h] = r[i]; }); delete o.byInstall; return o; });
}
function reportsGet(q, meRow, owner) {
  if (!gdataAllowed(meRow, owner)) return { ok: false, error: "not allowed" };
  const c = repCfg();
  return { ok: true, sheet: c.sheet || "", by: c.by || "", at: c.at || 0, notes: c.notes || {}, log: q.log ? repLogRead(Math.min(200, Number(q.log) || 60)) : undefined };
}
function reportsPut(q, meRow, owner, admin) {
  if (!gdataAllowed(meRow, owner)) return { ok: false, error: "not allowed" };
  const c = repCfg(); c.notes = c.notes || {};
  if (q.sheet != null) {
    if (!admin) return { ok: false, error: "Only an admin can change the team's report sheet." };
    const v = String(q.sheet).trim();
    if (v && !REP_SHEET.test(v)) return { ok: false, error: "not a Google Sheets link" };
    repLog(q, meRow, owner, { what: "sheet", before: c.sheet || "", after: v });
    c.sheet = v.slice(0, 500); c.by = repWho(meRow, owner); c.at = now();
  }
  if (q.note) {
    const n = q.note, k = repKey(n.name);
    if (k.length < 2) return { ok: false, error: "no client name" };
    const old = c.notes[k], show = function (x) { return x ? x.kind + (x.text ? ": " + x.text : "") : ""; };
    if (n.remove) delete c.notes[k];
    else {
      const kind = ["internal", "paused", "note"].indexOf(n.kind) >= 0 ? n.kind : "note";
      c.notes[k] = { name: String(n.name).trim().slice(0, 80), kind: kind, text: String(n.text || "").trim().slice(0, 300), by: repWho(meRow, owner), at: now() };
    }
    repLog(q, meRow, owner, { what: "note", client: String(n.name).slice(0, 80), before: show(old), after: show(c.notes[k]) });
  }
  const str = JSON.stringify(c);
  if (str.length > 200000) return { ok: false, error: "Too many notes (over 200 KB)." };
  bigPropSet("REPORTS_CFG", str);
  return { ok: true, sheet: c.sheet || "", by: c.by || "", at: c.at || 0, notes: c.notes };
}
// q: { gid, row, col, head, crow?, ccol, chead, client, before: { t } | { chk }, after: { t } | { chk } }
// row / col are where the extension saw the cell (0-based); the column is checked by its heading and the
// row by its client name, and both are looked up again if the sheet moved, so a change never lands elsewhere.
function reportsEdit(q, meRow, owner) {
  if (!gdataAllowed(meRow, owner)) return { ok: false, error: "not allowed" };
  const c = repCfg(), m = REP_SHEET.exec(c.sheet || "");
  if (!m) return { ok: false, error: "No report sheet is set on the team hub." };
  let ss; try { ss = SpreadsheetApp.openById(m[1]); } catch (e) { return { ok: false, error: Session.getEffectiveUser().getEmail() + " (the hub) can't open the report sheet - share it with that account as an editor." }; }
  const sh = ss.getSheets().filter(function (x) { return String(x.getSheetId()) === String(q.gid); })[0];
  if (!sh) return { ok: false, error: "That tab isn't in the sheet any more - refresh." };
  const lastRow = Math.max(sh.getLastRow(), 1), lastCol = Math.max(sh.getLastColumn(), 1);
  const vals = sh.getRange(1, 1, lastRow, lastCol).getDisplayValues();
  // headings: the first row with text, plus the row under it (merged cells carried across)
  let hr = 0; while (hr < Math.min(6, vals.length - 1) && !vals[hr].some(function (v) { return repNorm(v); })) hr++;
  const carry = function (row) { const o = []; for (let i = 0; i < lastCol; i++) o.push(repNorm((vals[row] || [])[i])); return o; }; // merged headings are filled in just below
  try { sh.getRange(hr + 1, 1, 2, lastCol).getMergedRanges().forEach(function (mr) { const v = repNorm(mr.getDisplayValue()); for (let r = mr.getRow(); r <= mr.getLastRow(); r++) for (let k = mr.getColumn(); k <= mr.getLastColumn(); k++) if (vals[r - 1]) vals[r - 1][k - 1] = v; }); } catch (e) {}
  // a second heading row ("16 October" under "What's next Status") only when it looks like one, as the extension reads it
  const r2 = carry(hr + 1), twoRows = !r2[0] && !r2[1] && r2.some(function (v) { return v; }) && !r2.some(function (v) { return /^(TRUE|FALSE)$/.test(v); });
  const h1 = carry(hr), h2 = r2.map(function (v, i) { return twoRows && v !== h1[i] ? v : ""; });
  const headOf = function (i) { return [h1[i], h2[i]].filter(function (x) { return x; }).join(" · ") || "Notes"; };
  const findCol = function (col, head) {
    const want = repNorm(head);
    if (col >= 0 && col < lastCol && (headOf(col) === want || h1[col] === want)) return col;
    const hits = []; for (let i = 0; i < lastCol; i++) if (headOf(i) === want || h1[i] === want) hits.push(i);
    return hits.length === 1 ? hits[0] : -1;
  };
  const col = findCol(Number(q.col), q.head), ccol = findCol(Number(q.ccol), q.chead);
  if (col < 0) return { ok: false, changed: true, error: "Couldn't find the \"" + q.head + "\" column - the sheet changed, refresh." };
  let row = Number(q.row);
  const who = repNorm(q.client);
  if (ccol >= 0 && who) {
    if (!(row > hr && row < vals.length && repNorm(vals[row][ccol]) === who)) {
      const hits = []; for (let r = hr + 1; r < vals.length; r++) if (repNorm(vals[r][ccol]) === who) hits.push(r);
      if (!hits.length) return { ok: false, changed: true, error: "\"" + who + "\" isn't in that tab any more - refresh." };
      hits.sort(function (a, b) { return Math.abs(a - row) - Math.abs(b - row); }); row = hits[0];
    }
  } else if (!(row > hr && row < vals.length)) return { ok: false, changed: true, error: "That row isn't there any more - refresh." };
  const cell = sh.getRange(row + 1, col + 1);
  if (cell.getFormula()) return { ok: false, error: "That cell has a formula - change it in the sheet." };
  const b = q.before || {}, a = q.after || {};
  const isChk = a.chk != null;
  const nowV = isChk ? cell.getValue() === true : repNorm(cell.getDisplayValue());
  const was = isChk ? !!b.chk : repNorm(b.t);
  if (nowV !== was) return { ok: false, changed: true, now: isChk ? { chk: nowV } : { t: nowV }, error: "Someone changed this cell in the sheet since you loaded it - it now says " + (isChk ? (nowV ? "ticked" : "not ticked") : "\"" + nowV + "\"") + "." };
  cell.setValue(isChk ? !!a.chk : String(a.t == null ? "" : a.t).slice(0, 5000));
  repLog(q, meRow, owner, { what: q.undo ? "undo" : "edit", tab: sh.getName(), gid: String(q.gid), client: who, column: headOf(col), row: row, col: col, before: isChk ? (was ? "ticked" : "not ticked") : was, after: isChk ? (a.chk ? "ticked" : "not ticked") : repNorm(a.t) });
  return { ok: true, row: row, col: col };
}
