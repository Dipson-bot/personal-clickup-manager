// lib-drive.js
// -----------------------------------------------------------------------------
// OPTIONAL Google Drive sync. The extension works fully without it (status is
// always kept in chrome.storage.local). If you sign in with Google, two things
// are mirrored to a tiny hidden file in your Drive appData folder:
//
//   1. Per-account STATUS (login timestamps, done/pending/needs-attention) so
//      another browser signed in with the same Google account sees today's
//      login is already done.
//
//   2. The encrypted ACCOUNTS blob (username, password, TOTP secret) so you
//      don't have to re-add accounts on a new machine. The accounts are
//      encrypted with an AES key that is ALSO stored in Drive (in a separate
//      hidden file). This is OBFUSCATION across machines, not real security -
//      anyone with read access to your Drive appData can recover them. Same
//      threat model as the local at-rest obfuscation; documented in the README.
//
// This only ever touches the extension's own hidden appDataFolder files - it
// cannot see or modify any of your real Drive files.
// -----------------------------------------------------------------------------

// Google OAuth client ID from your Google Cloud project (for Drive sync only).
export const GOOGLE_CLIENT_ID =
  "580516811198-4bmkp6engsi6bbousfip7g5lrqstfnie.apps.googleusercontent.com";

const SCOPE = "https://www.googleapis.com/auth/drive.appdata";
const STATE_FILENAME = "daily-login-state.json";
const ACCOUNTS_FILENAME = "daily-login-accounts.json";
const KEY_FILENAME = "daily-login-key.json";

function buildAuthUrl({ prompt = "", scope = SCOPE, loginHint = "", clientId = GOOGLE_CLIENT_ID } = {}) {
  const redirectUri = chrome.identity.getRedirectURL();
  const params = new URLSearchParams({
    client_id: clientId,
    response_type: "token",
    redirect_uri: redirectUri,
    scope,
  });
  if (prompt) params.set("prompt", prompt);
  // Which account to renew for. Without it, a browser signed into several Google
  // accounts can't refresh silently ("account selection required") and the user
  // looks signed out every hour.
  if (loginHint) params.set("login_hint", loginHint);
  return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
}

export async function launchAuth({ interactive = false, prompt = "", scope = SCOPE, loginHint = "", clientId = GOOGLE_CLIENT_ID, why = null } = {}) { // why: an object that gets .reason when it fails
  try {
    const opts = { url: buildAuthUrl({ prompt, scope, loginHint, clientId }), interactive };
    // A silent sign-in that Google doesn't finish at once (needs consent, picks an
    // account…) used to wait with no end - and everything waiting on it with it.
    // Give it up after the page has loaded / 8 seconds instead.
    if (!interactive) Object.assign(opts, { abortOnLoadForNonInteractive: true, timeoutMsForNonInteractive: 8000 });
    let redirectedTo;
    try { redirectedTo = await chrome.identity.launchWebAuthFlow(opts); }
    catch (e) {
      if (interactive || !/propert|unexpected/i.test(String(e && e.message))) throw e;
      redirectedTo = await chrome.identity.launchWebAuthFlow({ url: opts.url, interactive: false }); // an older Chrome
    }
    const hash = new URL(redirectedTo).hash.substring(1);
    const params = new URLSearchParams(hash);
    const token = params.get("access_token");
    const expiresIn = parseInt(params.get("expires_in") || "3600", 10);
    if (!token && why) why.reason = params.get("error") || new URL(redirectedTo).searchParams.get("error") || "no answer";
    return token ? { token, expiresIn, scope: params.get("scope") || "" } : null;
  } catch (e) {
    if (why) why.reason = String((e && e.message) || e);
    return null;
  }
}

// ---------- "create files in Drive" (export to Google Sheets / Docs) ----------
// Kept apart from the sync scope above: the extension only asks for it the first
// time someone exports, and the sync token is untouched.
const SCOPE_FILE = "https://www.googleapis.com/auth/drive.file";
export async function getFileToken(interactive = true) {
  const now = Date.now();
  const { driveFileToken: c } = await chrome.storage.local.get("driveFileToken");
  if (c && c.token && c.expiresAt > now + 60000) return c.token;
  // The same Google account as Drive Sync (login_hint), and checked: a token for
  // another account would put the client folders in the wrong Drive.
  const hint = await getDriveAccount();
  let r = await launchAuth({ interactive: false, scope: SCOPE_FILE, loginHint: hint });
  if (!r && interactive) r = await launchAuth({ interactive: true, scope: SCOPE_FILE, loginHint: hint, prompt: hint ? "" : "select_account" });
  if (!r || !r.token) return null;
  if (hint) {
    try {
      const res = await fetch("https://www.googleapis.com/drive/v3/about?fields=user(emailAddress)", { headers: { Authorization: "Bearer " + r.token } });
      const j = res.ok ? await res.json() : null;
      const email = j && j.user && j.user.emailAddress;
      if (email && email.toLowerCase() !== hint.toLowerCase()) return null;
    } catch (e) {}
  }
  await chrome.storage.local.set({ driveFileToken: { token: r.token, expiresAt: now + (r.expiresIn - 60) * 1000 } });
  return r.token;
}
// ---------- a token for a NAMED Google account (two-account Drive Sync) ----------
// The spare Drive and "Move everything to another Google account" need a token
// for an account other than the connected one, without touching it.
//  email: the account (silent renewal with login_hint); pick: show Google's
//  account chooser instead. The token's account is always checked.
export const SCOPE_APPDATA = SCOPE;
export const SCOPE_DRIVE_FILE = SCOPE_FILE;
export const SCOPE_BOTH = SCOPE + " " + SCOPE_FILE;
const acctTokens = new Map();
async function whoIs(token) {
  try {
    const res = await fetch("https://www.googleapis.com/drive/v3/about?fields=user(emailAddress,displayName)", { headers: { Authorization: "Bearer " + token } });
    const j = res.ok ? await res.json() : null;
    return { email: (j && j.user && j.user.emailAddress) || "", name: (j && j.user && j.user.displayName) || "" };
  } catch (e) { return { email: "", name: "" }; }
}
export async function accountToken({ email = "", scope = SCOPE_BOTH, interactive = false, pick = false } = {}) {
  const key = (e) => String(e || "").toLowerCase() + "|" + scope;
  const c = email && !pick ? acctTokens.get(key(email)) : null;
  if (c && c.expiresAt > Date.now() + 60000) return c;
  let r = email && !pick ? await launchAuth({ interactive: false, prompt: "none", scope, loginHint: email }) : null;
  if (!r && interactive) r = await launchAuth({ interactive: true, scope, loginHint: pick ? "" : email, prompt: pick || !email ? "select_account" : "" });
  if (!r || !r.token) return null;
  const who = await whoIs(r.token);
  if (!who.email) return null;
  if (email && !pick && who.email.toLowerCase() !== String(email).toLowerCase()) return null;
  const out = { token: r.token, expiresAt: Date.now() + (r.expiresIn - 60) * 1000, email: who.email, name: who.name };
  acctTokens.set(key(who.email), out);
  return out;
}
// Make another Google account THE Drive Sync account (after a move, or when the
// other computer moved): no sign-out, nothing on this computer is wiped.
// t = accountToken(...) with SCOPE_BOTH.
export async function adoptDriveAccount(t) {
  memToken = t.token;
  memTokenExpiresAt = t.expiresAt;
  lastSilentFailAt = 0;
  await chrome.storage.local.set({
    driveAccount: { email: t.email, name: t.name || "" },
    authCache: { accessToken: t.token, expiresAt: t.expiresAt },
    driveFileToken: { token: t.token, expiresAt: t.expiresAt },
  });
  await chrome.storage.local.remove("driveExportToken"); // re-made for the new account when next needed
}

// Exports to Google Sheets / Docs sign in with their OWN Google client (the
// "Personal ClickUp Manager" project made for exports), whose project has the
// Google Sheets API on - so every link in an exported sheet can be made
// clickable. Drive sync and the Clients' Drive folders keep GOOGLE_CLIENT_ID:
// what they stored belongs to that client, and switching would lose it.
export const EXPORT_CLIENT_ID = "242888253676-9293n9r0reqgnd2u5gur2e8u8nkks5s1.apps.googleusercontent.com";
export async function getExportToken(interactive = true) {
  const now = Date.now();
  const { driveExportToken: c } = await chrome.storage.local.get("driveExportToken");
  if (c && c.token && c.clientId === EXPORT_CLIENT_ID && c.expiresAt > now + 60000) return c.token;
  const hint = await getDriveAccount().catch(() => "");
  let r = await launchAuth({ interactive: false, scope: SCOPE_FILE, clientId: EXPORT_CLIENT_ID, loginHint: hint });
  if (!r && interactive) r = await launchAuth({ interactive: true, scope: SCOPE_FILE, clientId: EXPORT_CLIENT_ID, loginHint: hint });
  if (!r || !r.token) return null;
  await chrome.storage.local.set({ driveExportToken: { token: r.token, clientId: EXPORT_CLIENT_ID, expiresAt: now + (r.expiresIn - 60) * 1000 } });
  return r.token;
}
// Upload an HTML table and let Drive convert it into a Google Sheet / Doc,
// which keeps the bold "main" rows and the header row.
// Let anyone with the link view the file (only ever applied to files we create).
export async function shareAnyoneWithLink(token, fileId) {
  const res = await fetch("https://www.googleapis.com/drive/v3/files/" + encodeURIComponent(fileId) + "/permissions", {
    method: "POST",
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify({ role: "reader", type: "anyone" }),
  });
  return res.ok;
}

export async function createGoogleFile(token, { name, html, csv, xlsx, kind }) {
  // Drive imports HTML as a DOC only; Sheets accepts csv/tsv/xls(x)/ods. Sending
  // HTML with a spreadsheet target produced an empty Google Doc, so each target
  // gets the source format it actually supports.
  const docs = kind === "docs";
  const mimeType = docs ? "application/vnd.google-apps.document" : "application/vnd.google-apps.spreadsheet";
  // A formatted .xlsx (base64) keeps its fonts, wrapping and widths in the Sheet.
  const useX = !docs && !!xlsx;
  const srcType = docs ? "text/html" : useX ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" : "text/csv";
  const content = docs ? html : useX ? Uint8Array.from(atob(xlsx), (c) => c.charCodeAt(0)) : csv;
  if (!content || !content.length) throw new Error("Nothing to export.");
  const boundary = "pcm" + Math.random().toString(36).slice(2);
  const body = new Blob([
    "--" + boundary + "\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n" +
    JSON.stringify({ name, mimeType }) + "\r\n" +
    "--" + boundary + "\r\nContent-Type: " + srcType + (useX ? "" : "; charset=UTF-8") + "\r\n\r\n",
    content,
    "\r\n--" + boundary + "--",
  ]);
  const res = await fetch("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,webViewLink,mimeType", {
    method: "POST",
    headers: { Authorization: "Bearer " + token, "Content-Type": "multipart/related; boundary=" + boundary },
    body,
  });
  if (res.status === 401) {
    await chrome.storage.local.remove(["driveFileToken", "driveExportToken"]);
    throw new Error("Google sign-in expired - try the export again.");
  }
  if (!res.ok) throw new Error("Google Drive refused the file (HTTP " + res.status + ").");
  const j = await res.json();
  const id = j && j.id;
  if (!id) throw new Error("Google Drive returned no file id.");
  if (j.mimeType && j.mimeType !== mimeType) {
    throw new Error("Google Drive created a " + (j.mimeType.includes("document") ? "Doc" : j.mimeType) + " instead - try the other format.");
  }
  return { id, url: (j && j.webViewLink) || (docs ? "https://docs.google.com/document/d/" : "https://docs.google.com/spreadsheets/d/") + id + "/edit" };
}

// Every link in every cell of a Sheet this extension just made becomes clickable
// (a cell can hold several - Excel files can only link the whole cell to one).
// Uses the Sheets API with the same "files this extension created" permission;
// it has to be turned on for the Google Cloud project (status 403 when it isn't).
export function sheetLinkRuns(text) {
  const t = String(text || "");
  const re = /https?:\/\/[^\s"<>]+/g;
  const runs = [];
  let m;
  while ((m = re.exec(t))) {
    const u = m[0].replace(/[.,;:!?)\]]+$/, "");
    if (/^https?:\/\/[^/]*@/i.test(u)) continue; // an email address, not a page
    const s0 = m.index, e0 = s0 + u.length;
    if (!runs.length && s0 > 0) runs.push({ startIndex: 0, format: {} });
    runs.push({ startIndex: s0, format: { link: { uri: u }, underline: true, foregroundColorStyle: { rgbColor: { red: 0.067, green: 0.333, blue: 0.8 } } } });
    if (e0 < t.length) runs.push({ startIndex: e0, format: {} });
  }
  return runs.some((r) => r.format.link) ? runs : null;
}
export async function linkifySheet(token, id) {
  const base = "https://sheets.googleapis.com/v4/spreadsheets/" + encodeURIComponent(id);
  const g = await fetch(base + "?includeGridData=true&fields=" + encodeURIComponent("sheets(properties(sheetId),data(rowData(values(formattedValue))))"), { headers: { Authorization: "Bearer " + token } });
  if (!g.ok) return { ok: false, status: g.status };
  const j = await g.json();
  const requests = [];
  for (const sh of (j && j.sheets) || []) {
    const sheetId = sh.properties && sh.properties.sheetId;
    for (const d of sh.data || []) (d.rowData || []).forEach((row, r) => (row.values || []).forEach((v, c) => {
      const text = v && v.formattedValue;
      const runs = text ? sheetLinkRuns(text) : null;
      if (!runs) return;
      requests.push({ updateCells: {
        range: { sheetId, startRowIndex: r, endRowIndex: r + 1, startColumnIndex: c, endColumnIndex: c + 1 },
        rows: [{ values: [{ userEnteredValue: { stringValue: text }, textFormatRuns: runs }] }],
        fields: "userEnteredValue,textFormatRuns",
      } });
    }));
  }
  if (!requests.length) return { ok: true, linked: 0 };
  const u = await fetch(base + ":batchUpdate", { method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" }, body: JSON.stringify({ requests }) });
  return u.ok ? { ok: true, linked: requests.length } : { ok: false, status: u.status };
}

// ---- normal (visible) Drive folders + uploads, with the drive.file token ----
// Only sees folders this extension created, which is all it needs.
export async function driveFolder(token, name, parentId) {
  const q = "name = '" + String(name).replace(/\\/g, "\\\\").replace(/'/g, "\\'") + "' and mimeType = 'application/vnd.google-apps.folder' and '" + parentId + "' in parents and trashed = false";
  const res = await fetch("https://www.googleapis.com/drive/v3/files?fields=files(id)&q=" + encodeURIComponent(q), { headers: { Authorization: "Bearer " + token } });
  if (res.status === 401) { await chrome.storage.local.remove("driveFileToken"); throw new Error("Google sign-in expired - try again."); }
  if (!res.ok) throw new Error("Google Drive said HTTP " + res.status + ".");
  const j = await res.json();
  if (j.files && j.files[0]) return j.files[0].id;
  const mk = await fetch("https://www.googleapis.com/drive/v3/files?fields=id", {
    method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify({ name, mimeType: "application/vnd.google-apps.folder", parents: [parentId] }),
  });
  if (!mk.ok) throw new Error("Couldn't create the Drive folder (HTTP " + mk.status + ").");
  return (await mk.json()).id;
}
export async function uploadDriveFile(token, { name, type, blob, parentId }) {
  const boundary = "pcm" + Math.random().toString(36).slice(2);
  const body = new Blob([
    "--" + boundary + "\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n" + JSON.stringify({ name, parents: [parentId] }) + "\r\n" +
    "--" + boundary + "\r\nContent-Type: " + (type || "application/octet-stream") + "\r\n\r\n",
    blob,
    "\r\n--" + boundary + "--",
  ]);
  const res = await fetch("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id", {
    method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "multipart/related; boundary=" + boundary }, body,
  });
  if (res.status === 403 || res.status === 507) throw new Error("Google Drive is full or refused the file (HTTP " + res.status + ").");
  if (!res.ok) throw new Error("Google Drive refused " + name + " (HTTP " + res.status + ").");
  return (await res.json()).id;
}

// Cached token so we don't re-auth on every check.
// Two-tier cache:
//  1. In-memory (this service-worker session)
//  2. chrome.storage.local (persists across restarts)
// If the cached token is expired or rejected, try silent re-auth first
// (prompt=none) before bothering the user with an interactive prompt.
let lastSilentFailAt = 0;
let memToken = null;
let memTokenExpiresAt = 0;

export async function getValidToken(allowInteractive) {
  const now = Date.now();

  // 1. In-memory
  if (memToken && memTokenExpiresAt > now + 60000) return memToken;

  // 2. chrome.storage.local
  const { authCache } = await chrome.storage.local.get("authCache");
  if (authCache && authCache.accessToken && authCache.expiresAt > now + 60000) {
    memToken = authCache.accessToken;
    memTokenExpiresAt = authCache.expiresAt;
    return memToken;
  }

  // A silent attempt that just failed is not worth repeating on every poll.
  if (!allowInteractive && Date.now() - lastSilentFailAt < 60000) return null;
  // One silent re-sign-in at a time: every caller waits for the same one.
  if (!allowInteractive) {
    if (!silentTokenP) silentTokenP = tokenRefresh(false).finally(() => { silentTokenP = null; });
    return silentTokenP;
  }
  return tokenRefresh(true);
}
let silentTokenP = null;
async function tokenRefresh(allowInteractive) {
  const now = Date.now();
  // 3. Silent re-auth, naming the account that was connected (see login_hint).
  const hint = await getDriveAccount();
  let result = await launchAuth({ interactive: false, prompt: "none", loginHint: hint });
  if (!result && hint) result = await launchAuth({ interactive: false, prompt: "none" }); // stale hint
  // 4. Last resort: interactive (only if caller allows it)
  // No account connected yet (first sign-in, or after Sign out to switch): Google's
  // account chooser, so a second Google account can be picked.
  if (!result && allowInteractive) result = await launchAuth({ interactive: true, loginHint: hint, prompt: hint ? "" : "select_account" });
  if (!result) { lastSilentFailAt = Date.now(); return null; }
  lastSilentFailAt = 0;

  const expiresAt = now + result.expiresIn * 1000;
  memToken = result.token;
  memTokenExpiresAt = expiresAt;
  await chrome.storage.local.set({
    authCache: { accessToken: result.token, expiresAt },
  });
  rememberDriveAccount(result.token).catch(() => {});
  return result.token;
}

// The connected Google account's email, used as login_hint above. Looked up once
// (Drive's own "about" endpoint, no extra scope) and kept until sign-out.
export async function getDriveAccount() {
  const { driveAccount } = await chrome.storage.local.get("driveAccount");
  return (driveAccount && driveAccount.email) || "";
}
async function rememberDriveAccount(token) {
  if (await getDriveAccount()) return;
  try {
    const res = await fetch("https://www.googleapis.com/drive/v3/about?fields=user(emailAddress,displayName)", {
      headers: { Authorization: "Bearer " + token },
    });
    if (!res.ok) return;
    const j = await res.json();
    const email = j && j.user && j.user.emailAddress;
    if (email) await chrome.storage.local.set({ driveAccount: { email, name: (j.user && j.user.displayName) || "" } });
  } catch (e) {}
}

// Invalidate the cached token WITHOUT revoking the grant. Used to self-heal a
// rejected/expired token: we drop it so the next getValidToken() silently
// re-mints one (the grant is still valid, so prompt=none succeeds). This is the
// key to NOT having to re-sign-in every hour - an expired implicit-flow token
// no longer bricks sync; it just triggers a silent refresh.
export function invalidateToken() {
  memToken = null;
  memTokenExpiresAt = 0;
  return chrome.storage.local.remove("authCache");
}

// Clear both in-memory and persisted tokens. Also tell Google's authorization
// server to forget the grant so a re-sign-in is required.
export async function signOut() {
  await chrome.storage.local.remove(["driveAccount", "driveFileToken"]);
  // Read the cached token BEFORE clearing it, so the server-side revoke can run
  // (previously we removed authCache first, so the revoke never had a token).
  let cachedToken = memToken;
  try {
    const { authCache } = await chrome.storage.local.get("authCache");
    if (authCache && authCache.accessToken) cachedToken = authCache.accessToken;
  } catch (e) {}
  memToken = null;
  memTokenExpiresAt = 0;
  await chrome.storage.local.remove("authCache");
  // Best-effort: revoke the grant server-side.
  try {
    if (cachedToken) {
      await fetch(
        `https://accounts.google.com/o/oauth2/revoke?token=${encodeURIComponent(cachedToken)}`,
        { method: "GET", mode: "no-cors" }
      );
    }
  } catch (e) {}
}

async function driveFetch(path, token, options = {}, _retried = false) {
  const res = await fetch(`https://www.googleapis.com${path}`, {
    ...options,
    headers: { ...(options.headers || {}), Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    // 401/403 = the token was rejected (expired or revoked mid-flight). Drop the
    // cached token and silently re-mint one, then retry ONCE. This means a token
    // that expired between operations self-heals instead of surfacing as "Drive
    // sync off" and forcing a manual sign-in.
    if ((res.status === 401 || res.status === 403) && !_retried) {
      await invalidateToken();
      const fresh = await getValidToken(false);
      if (fresh) return driveFetch(path, fresh, options, true);
    }
    const text = await res.text().catch(() => "");
    // Google Drive is full: flag it so the background tells the user (once a day).
    if (/storageQuotaExceeded|quotaExceeded|insufficient.?storage/i.test(text)) {
      try { await chrome.storage.local.set({ driveFullAt: Date.now() }); } catch (e) {}
    }
    throw new Error(`Drive API error ${res.status}: ${text.slice(0, 200)}`);
  }
  return res;
}

// How full the user's Google Drive is: { limit, usage } in bytes (limit 0 =
// unlimited). Used before backing up Task files and in "Where is it saved?".
export async function driveQuota(token) {
  const res = await driveFetch("/drive/v3/about?fields=storageQuota(limit,usage)", token);
  const j = await res.json().catch(() => ({}));
  const q = (j && j.storageQuota) || {};
  return { limit: Number(q.limit) || 0, usage: Number(q.usage) || 0 };
}

async function findFileId(token, name) {
  const res = await driveFetch(
    `/drive/v3/files?spaces=appDataFolder&q=name='${name}'&fields=files(id)`,
    token
  );
  const data = await res.json();
  return data.files && data.files.length ? data.files[0].id : null;
}

// What the sync keeps in the hidden app-data area (names, sizes, dates only),
// so the Drive Sync card can show the user exactly what is saved.
export async function listDriveFiles(token) {
  const res = await driveFetch("/drive/v3/files?spaces=appDataFolder&pageSize=50&fields=files(name,size,modifiedTime)", token);
  const data = await res.json();
  return Array.isArray(data.files) ? data.files : [];
}

async function readFile(token, name) {
  const id = await findFileId(token, name);
  if (!id) return null;
  const res = await driveFetch(`/drive/v3/files/${id}?alt=media`, token);
  const text = await res.text();
  if (!text.trim()) return null;
  // Cut off on the way: an error, never "nothing saved" (the next save would replace it).
  try { return JSON.parse(text); } catch (e) { throw new Error("Google Drive sent an unreadable copy of " + name + " - tried again next time."); }
}

// Over about 4.5 MB Drive wants a resumable upload (simple and multipart uploads stop at 5 MB).
async function bigUpload(token, path, method, meta, data) {
  const r = await driveFetch(path, token, { method, headers: { "Content-Type": "application/json; charset=UTF-8", "X-Upload-Content-Type": "application/json" }, body: JSON.stringify(meta) });
  const loc = r.headers.get("Location"); if (!loc) throw new Error("Drive did not start the upload.");
  const p = await fetch(loc, { method: "PUT", headers: { "Content-Type": "application/json" }, body: data });
  if (!p.ok) throw new Error("Drive upload failed (" + p.status + ").");
}

async function writeFile(token, name, body) {
  const id = await findFileId(token, name);
  const data = JSON.stringify(body);
  if (data.length > 4500000) {
    if (id) await bigUpload(token, `/upload/drive/v3/files/${id}?uploadType=resumable`, "PATCH", {}, data);
    else await bigUpload(token, `/upload/drive/v3/files?uploadType=resumable`, "POST", { name, parents: ["appDataFolder"] }, data);
    return id || null;
  }
  if (id) {
    await driveFetch(`/upload/drive/v3/files/${id}?uploadType=media`, token, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return id;
  }
  const metadata = { name, parents: ["appDataFolder"] };
  const form = new FormData();
  form.append("metadata", new Blob([JSON.stringify(metadata)], { type: "application/json" }));
  form.append("file", new Blob([JSON.stringify(body)], { type: "application/json" }));
  await driveFetch(`/upload/drive/v3/files?uploadType=multipart`, token, {
    method: "POST",
    body: form,
  });
  return null;
}

// Task files backup (Options > Task files): the files' text, one JSON file in
// the hidden app-data area. Screenshots aren't included (they stay local).
const TASKFILES_FILENAME = "pcm-task-files.json";
export async function pushTaskFiles(token, payload) { return writeFile(token, TASKFILES_FILENAME, payload); }
export async function pullTaskFiles(token) { return readFile(token, TASKFILES_FILENAME); }

// Built-in tracking (Options > Built-in tracking): the kept time entries, one JSON file in
// the hidden app-data area, merged both ways (newest change per entry wins).
const BUILTIN_FILENAME = "pcm-builtin-time.json";
export async function pushBuiltinTime(token, payload) { return writeFile(token, BUILTIN_FILENAME, payload); }
export async function pullBuiltinTime(token) { return readFile(token, BUILTIN_FILENAME); }

// Ranky's own looks (pictures, poses, names, sets): one JSON file in the hidden app-data area.
const RANKYLOOKS_FILENAME = "pcm-ranky-looks.json";
export async function pushRankyLooks(token, payload) { return writeFile(token, RANKYLOOKS_FILENAME, payload); }
export async function pullRankyLooks(token) { return readFile(token, RANKYLOOKS_FILENAME); }

// True if we currently hold (or can silently get) a Google token.
export async function isSignedIn() {
  const token = await getValidToken(false);
  return !!token;
}

// ---------- KEY (used to encrypt accounts) ----------
// We store an AES-GCM key in Drive as raw base64. Anyone with read access to
// the Drive appData folder can recover it, so this is OBFUSCATION, not security.
// This is consistent with the README's threat model.
async function getOrCreateDriveKey(token) {
  const existing = await readFile(token, KEY_FILENAME);
  if (existing && existing.keyB64) {
    return existing.keyB64;
  }
  // Create a new 256-bit AES key, base64-encoded.
  const keyBytes = crypto.getRandomValues(new Uint8Array(32));
  let bin = "";
  for (let i = 0; i < keyBytes.length; i++) bin += String.fromCharCode(keyBytes[i]);
  const keyB64 = btoa(bin);
  await writeFile(token, KEY_FILENAME, { keyB64, createdAt: Date.now() });
  return keyB64;
}

async function importKeyB64(keyB64) {
  const bin = atob(keyB64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt", "decrypt"]);
}

// ---------- ACCOUNTS (encrypted) ----------
// Format on Drive: { v: 5, iv: <b64>, data: <b64>, updatedAt: <ms> }
// v5 payload: { accounts: [...], clickup: {...}|null, departments: [...]|null,
//               settings: {...}|null, settingsAt: <ms> }
//   - settings carries ALL user prefs (target hours, deadline task URLs,
//     notification toggles, Agent Router URL, ClickUp prefs, departments) so a
//     new machine / reinstall restores everything, not just credentials.
//   - settingsAt is settings._updatedAt so the puller can tell whose settings
//     are newer and avoid clobbering fresh local changes with a stale remote.
// (v4 blobs stored accounts+clickup+departments; v3 accounts+clickup; v2 just
// the accounts array - pull still reads all of them.)
export async function pushAccountsToDrive(token, accounts, clickup = null, departments = null, settings = null, extras = null, admin = null) {
  const keyB64 = await getOrCreateDriveKey(token);
  const key = await importKeyB64(keyB64);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const settingsAt = settings && Number(settings._updatedAt) ? Number(settings._updatedAt) : 0;
  const plaintext = new TextEncoder().encode(
    JSON.stringify({
      accounts: accounts || [],
      clickup: clickup || null,
      departments: departments || null,
      settings: settings || null,
      settingsAt,
      extras: extras || null, // { values: {key: value}, stamps: {key: ms} } - site list, theme, filters, sounds
      admin: admin || null, // { token } for publishing releases, only when the owner allows it
    })
  );
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, plaintext);
  const toB64 = (u8) => {
    let s = "";
    for (let i = 0; i < u8.length; i++) s += String.fromCharCode(u8[i]);
    return btoa(s);
  };
  await writeFile(token, ACCOUNTS_FILENAME, {
    v: 5,
    iv: toB64(iv),
    data: toB64(new Uint8Array(ct)),
    updatedAt: Date.now(),
  });
}

export async function pullAccountsFromDrive(token) {
  const blob = await readFile(token, ACCOUNTS_FILENAME);
  if (!blob || !blob.data || !blob.iv) return null;
  // The AES key lives in Drive too - read it.
  const keyBlob = await readFile(token, KEY_FILENAME);
  if (!keyBlob || !keyBlob.keyB64) return null;
  const key = await importKeyB64(keyBlob.keyB64);
  const fromB64 = (s) => {
    const bin = atob(s);
    const u8 = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    return u8;
  };
  try {
    const pt = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: fromB64(blob.iv) },
      key,
      fromB64(blob.data)
    );
    const arr = JSON.parse(new TextDecoder().decode(pt));
    if (Array.isArray(arr)) {
      // v2 blob: just the accounts array.
      return { accounts: arr, clickup: null, departments: null, settings: null, settingsAt: 0, updatedAt: blob.updatedAt || 0 };
    }
    return {
      accounts: Array.isArray(arr.accounts) ? arr.accounts : [],
      clickup: arr.clickup || null,
      departments: Array.isArray(arr.departments) ? arr.departments : null,
      settings: arr.settings && typeof arr.settings === "object" ? arr.settings : null,
      settingsAt: Number(arr.settingsAt) || 0,
      extras: arr.extras && typeof arr.extras === "object" ? arr.extras : null,
      admin: arr.admin && typeof arr.admin === "object" ? arr.admin : null,
      updatedAt: blob.updatedAt || 0,
    };
  } catch (e) {
    return null;
  }
}

// ---------- STATUS (clear JSON, just timestamps) ----------
export async function readRemoteState(token) {
  const blob = await readFile(token, STATE_FILENAME);
  return blob ? blob.accounts || {} : {};
}

export async function writeRemoteState(token, statusByAccount) {
  await writeFile(token, STATE_FILENAME, {
    version: 4,
    accounts: statusByAccount || {},
    updatedAt: Date.now(),
  });
}

// The Agent Router $25 daily credit is earned once per rolling 24h window, at the
// FIRST successful login of that window. `lastDoneAt` is that earning checkpoint;
// `lastRunAt` is merely the most recent attempt. A naive "newest lastRunAt wins"
// merge loses the checkpoint the moment a new machine (or a reinstall) does a
// fresh Run - its later lastRunAt outranks the good remote record and the real
// credit time is overwritten. So merge the two concerns SEPARATELY.
const RESET_MS = 24 * 3600000;
function doneAtOf(r) {
  if (!r) return 0;
  if (r.lastDoneAt) return r.lastDoneAt;
  if (r.lastDone && r.lastRunAt) return r.lastRunAt; // legacy records w/o lastDoneAt
  return 0;
}
// Merge two status records for the SAME account (order-agnostic):
//  - activity fields (lastRunAt/lastResult/note): newest lastRunAt wins.
//  - checkpoint fields (lastDone/lastDoneAt): if both sides were credited within
//    the same 24h window, keep the EARLIER checkpoint (the true first-login time);
//    across different windows, keep the later window's credit.
function mergeStatusRec(a, b) {
  if (!a) return b;
  if (!b) return a;
  const newest = (a.lastRunAt || 0) >= (b.lastRunAt || 0) ? a : b;
  const merged = { ...newest };
  const da = doneAtOf(a);
  const db = doneAtOf(b);
  if (da && db) {
    if (Math.abs(da - db) < RESET_MS) {
      const earlier = da <= db ? a : b; // same window -> earliest credit is the checkpoint
      merged.lastDone = earlier.lastDone;
      merged.lastDoneAt = doneAtOf(earlier);
    } else {
      const later = da >= db ? a : b; // different windows -> newest credit
      merged.lastDone = later.lastDone;
      merged.lastDoneAt = doneAtOf(later);
    }
  } else if (da || db) {
    const only = da ? a : b;
    merged.lastDone = only.lastDone;
    merged.lastDoneAt = doneAtOf(only);
  }
  return merged;
}

// Best-effort mirror of local status to Drive. Silent (won't prompt). Merges
// local status onto whatever is in Drive, preserving each account's earning
// checkpoint (see mergeStatusRec).
export async function mirrorToDrive(localStatus) {
  const token = await getValidToken(false);
  if (!token) return { ok: false, reason: "not signed in" };
  try {
    const remoteStatus = await readRemoteState(token);
    const merged = { ...remoteStatus };
    for (const [id, rec] of Object.entries(localStatus || {})) {
      merged[id] = mergeStatusRec(rec, merged[id]);
    }
    await writeRemoteState(token, merged);
    return { ok: true, statusByAccount: merged };
  } catch (e) {
    return { ok: false, reason: String(e && e.message ? e.message : e) };
  }
}

// Pull remote status and merge into local, preserving each account's earning
// checkpoint (see mergeStatusRec). Used to hydrate a fresh install / new browser
// with the real credit time BEFORE the first Run, so a manual Run isn't mistaken
// for a first-time login and doesn't move the checkpoint.
export async function pullFromDrive(localStatus) {
  const token = await getValidToken(false);
  if (!token) return { ok: false, reason: "not signed in", status: localStatus };
  try {
    const remoteStatus = await readRemoteState(token);
    const merged = { ...(localStatus || {}) };
    for (const [id, rec] of Object.entries(remoteStatus || {})) {
      merged[id] = mergeStatusRec(merged[id], rec);
    }
    return { ok: true, status: merged };
  } catch (e) {
    return { ok: false, reason: String(e && e.message ? e.message : e), status: localStatus };
  }
}
