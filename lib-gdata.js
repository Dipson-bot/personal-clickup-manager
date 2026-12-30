// Google data for Site monitor: each client's Search Console and Google Analytics 4,
// read-only, with the user's own Google sign-ins - SEVERAL accounts can be connected
// (clients split across Google accounts). Used by a site's page (site-detail.js) for its
// Search & traffic card: last 28 days against the 28 before, daily lines, top searches.
//
// Sign-in: GDATA_CLIENT_ID below. Its project needs the Google Search Console API, the Google Analytics Data API and
// the Google Analytics Admin API turned on, and the two read-only scopes below on its
// OAuth consent screen. Tokens last an hour and are renewed silently (login_hint).
//
// storage gdataAccounts [{ email, token, expiresAt }] (was gdataAuth, one account),
// gdataProps { at, gsc: [siteUrl], gscAcct: { siteUrl: email }, ga: [{ id, name, account,
// uris, acct }] }, gdataMap { [siteUrl]: { gsc, ga } } (picked by hand), gdataCache
// { [siteUrl]: { at, gsc, ga, err } } (kept 12 hours).
import { launchAuth } from "./lib-drive.js";
// Its own Google client (the company Google Cloud project): Search Console API,
// Analytics Data API and Analytics Admin API on; consent screen External / Testing with
// the read-only scopes below; redirect https://<extension id>.chromiumapp.org/.
const GDATA_CLIENT_ID = "615908688836-tdgdsoea1mjdr07nsqk533u2rbd38394.apps.googleusercontent.com";

const SCOPES = "https://www.googleapis.com/auth/webmasters.readonly https://www.googleapis.com/auth/analytics.readonly openid email";
const CACHE_MS = 12 * 3600000;
const PROPS_MS = 24 * 3600000;

export async function gdataAccounts() {
  const g = await chrome.storage.local.get(["gdataAccounts", "gdataAuth"]);
  if (Array.isArray(g.gdataAccounts)) return g.gdataAccounts;
  const list = g.gdataAuth && g.gdataAuth.email ? [g.gdataAuth] : []; // the one-account version
  await chrome.storage.local.set({ gdataAccounts: list });
  await chrome.storage.local.remove("gdataAuth");
  return list;
}
async function saveAccount(acc) {
  const list = (await gdataAccounts()).filter((a) => a.email !== acc.email);
  list.push(acc);
  await chrome.storage.local.set({ gdataAccounts: list });
}
// A fresh token for one connected account (renewed silently), or null.
export async function gdataToken(email) {
  const now = Date.now(), a = (await gdataAccounts()).find((x) => x.email === email);
  if (!a) return null;
  if (a.token && a.expiresAt > now + 60000) return a.token;
  const r = await launchAuth({ interactive: false, scope: SCOPES, clientId: GDATA_CLIENT_ID, loginHint: email });
  if (!r || !r.token) return null;
  await saveAccount({ email, token: r.token, expiresAt: now + (r.expiresIn - 60) * 1000 });
  return r.token;
}
// Connect another Google account (Google's own account picker and consent window).
export async function gdataConnect() {
  const now = Date.now();
  const r = await launchAuth({ interactive: true, scope: SCOPES, clientId: GDATA_CLIENT_ID, prompt: "select_account consent" });
  if (!r || !r.token) return null;
  let email = "";
  try { const u = await fetch("https://www.googleapis.com/oauth2/v3/userinfo", { headers: { Authorization: "Bearer " + r.token } }); if (u.ok) email = String((await u.json()).email || ""); } catch (e) {}
  if (!email) return null;
  await saveAccount({ email, token: r.token, expiresAt: now + (r.expiresIn - 60) * 1000 });
  return email;
}
// Disconnect one account (or all when no email is given).
export async function gdataDisconnect(email) {
  const list = await gdataAccounts(), gone = list.filter((a) => !email || a.email === email);
  for (const a of gone) if (a.token) { try { await fetch("https://oauth2.googleapis.com/revoke?token=" + encodeURIComponent(a.token), { method: "POST" }); } catch (e) {} }
  await chrome.storage.local.set({ gdataAccounts: list.filter((a) => !gone.includes(a)) });
  await chrome.storage.local.remove(["gdataProps", "gdataCache"]);
}

async function gget(token, url, body, method = "POST") {
  const res = await fetch(url, body ? { method, headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" }, body: JSON.stringify(body) } : { headers: { Authorization: "Bearer " + token } });
  if (!res.ok) {
    let msg = "HTTP " + res.status;
    try { const j = await res.json(); msg = (j && j.error && (j.error.message || j.error.status)) || msg; } catch (e) {}
    const err = new Error(msg); err.status = res.status; throw err;
  }
  return res.json();
}

// The host a property or site is about: "example.com" for https://www.example.com/,
// sc-domain:example.com or a GA stream's default URI.
export function gdataHost(u) {
  const s = String(u || "").trim().replace(/^sc-domain:/i, "https://");
  try { return new URL(/^https?:\/\//i.test(s) ? s : "https://" + s).hostname.replace(/^www\./i, "").toLowerCase(); } catch (e) { return ""; }
}

// Every Search Console property and GA4 property the connected accounts can see (once a
// day). A property both accounts can see is listed once (the first account reads it).
export async function gdataProps(force, onProgress) {
  const { gdataProps: c } = await chrome.storage.local.get("gdataProps");
  if (!force && c && c.gscAcct && Date.now() - (c.at || 0) < PROPS_MS) return c;
  const accounts = await gdataAccounts();
  if (!accounts.length) throw new Error("not connected");
  const out = { at: Date.now(), gsc: [], gscAcct: {}, ga: [], errs: [], accounts: [] };
  for (const acc of accounts) {
    const token = await gdataToken(acc.email);
    if (!token) { out.errs.push(acc.email + ": sign in again (Connect)"); continue; }
    let nG = 0, nA = 0;
    try {
      const j = await gget(token, "https://www.googleapis.com/webmasters/v3/sites");
      for (const x of j.siteEntry || []) if (x && x.siteUrl && x.permissionLevel !== "siteUnverifiedUser" && !out.gscAcct[x.siteUrl]) { out.gsc.push(x.siteUrl); out.gscAcct[x.siteUrl] = acc.email; nG++; }
    } catch (e) { out.errs.push(acc.email + " Search Console: " + e.message); }
    try {
      let page = "", n = 0;
      const mine = [];
      do {
        const j = await gget(token, "https://analyticsadmin.googleapis.com/v1beta/accountSummaries?pageSize=200" + (page ? "&pageToken=" + encodeURIComponent(page) : ""));
        for (const a of j.accountSummaries || []) for (const p of a.propertySummaries || []) {
          const id = String(p.property || "").replace("properties/", "");
          if (!out.ga.some((x) => x.id === id)) mine.push({ id, name: String(p.displayName || ""), account: String(a.displayName || ""), uris: [], acct: acc.email });
        }
        page = j.nextPageToken || "";
      } while (page && ++n < 5);
      // Each property's website (its web data stream), to match it to a client's site.
      for (const [k, p] of mine.slice(0, 150).entries()) {
        if (onProgress && k % 10 === 0) await onProgress(k + 1, Math.min(mine.length, 150));
        try { const j = await gget(token, "https://analyticsadmin.googleapis.com/v1beta/properties/" + p.id + "/dataStreams?pageSize=20"); p.uris = (j.dataStreams || []).map((d) => d.webStreamData && d.webStreamData.defaultUri).filter(Boolean); } catch (e) {}
      }
      out.ga.push(...mine); nA = mine.length;
    } catch (e) { out.errs.push(acc.email + " Analytics: " + e.message); }
    out.accounts.push({ email: acc.email, gsc: nG, ga: nA });
  }
  await chrome.storage.local.set({ gdataProps: out });
  return out;
}

// The properties for one site: picked by hand, else the one whose host matches.
export function gdataPick(siteUrl, props, map) {
  const m = (map && map[siteUrl]) || {}, host = gdataHost(siteUrl);
  const gsc = m.gsc !== undefined ? m.gsc : ((props.gsc || []).find((x) => x.startsWith("sc-domain:") && gdataHost(x) === host) || (props.gsc || []).find((x) => gdataHost(x) === host) || "");
  const ga = m.ga !== undefined ? m.ga : (((props.ga || []).find((p) => p.uris.some((u) => gdataHost(u) === host)) || {}).id || "");
  return { gsc, ga, auto: { gsc: m.gsc === undefined, ga: m.ga === undefined } };
}

const ymd = (d) => d.toISOString().slice(0, 10);
const daysAgo = (n) => { const d = new Date(); d.setUTCDate(d.getUTCDate() - n); return d; };
// Two 28-day periods; Search Console lags about 3 days, so it ends 3 days ago.
function periods(lag) { return { cur: [ymd(daysAgo(lag + 27)), ymd(daysAgo(lag))], prev: [ymd(daysAgo(lag + 55)), ymd(daysAgo(lag + 28))] }; }
const sum = (rows, k) => rows.reduce((a, r) => a + (Number(r[k]) || 0), 0);

async function gscReport(token, site) {
  const p = periods(3), base = "https://www.googleapis.com/webmasters/v3/sites/" + encodeURIComponent(site) + "/searchAnalytics/query";
  const daily = await gget(token, base, { startDate: p.prev[0], endDate: p.cur[1], dimensions: ["date"], rowLimit: 100 });
  const rows = (daily.rows || []).map((r) => ({ d: r.keys[0], clicks: r.clicks, imp: r.impressions, pos: r.position }));
  const inCur = rows.filter((r) => r.d >= p.cur[0]), inPrev = rows.filter((r) => r.d < p.cur[0]);
  const agg = (rs) => { const imp = sum(rs, "imp"), clicks = sum(rs, "clicks"); return { clicks, imp, ctr: imp ? clicks / imp : 0, pos: imp ? rs.reduce((a, r) => a + r.pos * r.imp, 0) / imp : null }; };
  const q = await gget(token, base, { startDate: p.cur[0], endDate: p.cur[1], dimensions: ["query"], rowLimit: 10 });
  const pg = await gget(token, base, { startDate: p.cur[0], endDate: p.cur[1], dimensions: ["page"], rowLimit: 5 });
  return { range: p, cur: agg(inCur), prev: agg(inPrev), daily: inCur.map((r) => ({ d: r.d, v: r.clicks, imp: r.imp, pos: r.pos })), prevDaily: inPrev.map((r) => ({ d: r.d, v: r.clicks, imp: r.imp, pos: r.pos })),
    queries: (q.rows || []).map((r) => ({ q: r.keys[0], clicks: r.clicks, imp: r.impressions, pos: r.position })),
    pages: (pg.rows || []).map((r) => ({ p: r.keys[0], clicks: r.clicks, imp: r.impressions })) };
}
async function gaReport(token, id) {
  const p = periods(1), url = "https://analyticsdata.googleapis.com/v1beta/properties/" + encodeURIComponent(id) + ":runReport";
  const mets = [{ name: "sessions" }, { name: "totalUsers" }, { name: "engagedSessions" }, { name: "keyEvents" }];
  const j = await gget(token, url, { dateRanges: [{ startDate: p.prev[0], endDate: p.cur[1] }], dimensions: [{ name: "date" }], metrics: mets, limit: 100 });
  const rows = (j.rows || []).map((r) => { const d = r.dimensionValues[0].value; return { d: d.slice(0, 4) + "-" + d.slice(4, 6) + "-" + d.slice(6), s: +r.metricValues[0].value, u: +r.metricValues[1].value, e: +r.metricValues[2].value, k: +r.metricValues[3].value }; }).sort((a, b) => (a.d < b.d ? -1 : 1));
  const o = await gget(token, url, { dateRanges: [{ startDate: p.prev[0], endDate: p.cur[1] }], dimensions: [{ name: "date" }], metrics: [{ name: "sessions" }], limit: 100,
    dimensionFilter: { filter: { fieldName: "sessionDefaultChannelGroup", stringFilter: { value: "Organic Search" } } } });
  const org = new Map((o.rows || []).map((r) => { const d = r.dimensionValues[0].value; return [d.slice(0, 4) + "-" + d.slice(4, 6) + "-" + d.slice(6), +r.metricValues[0].value]; }));
  for (const r of rows) r.o = org.get(r.d) || 0;
  const inCur = rows.filter((r) => r.d >= p.cur[0]), inPrev = rows.filter((r) => r.d < p.cur[0]);
  const agg = (rs) => { const s = sum(rs, "s"); return { sessions: s, users: sum(rs, "u"), organic: sum(rs, "o"), engaged: s ? sum(rs, "e") / s : 0, keyEvents: sum(rs, "k") }; };
  return { range: p, cur: agg(inCur), prev: agg(inPrev), daily: inCur.map((r) => ({ d: r.d, v: r.s, o: r.o, u: r.u, k: r.k })), prevDaily: inPrev.map((r) => ({ d: r.d, v: r.s, o: r.o, u: r.u, k: r.k })) };
}

// One site's report (cached 12 hours unless force). Never throws: errors come back in .err.
export async function gdataReport(siteUrl, force) {
  const g = await chrome.storage.local.get(["gdataCache", "gdataMap"]);
  const cache = g.gdataCache || {};
  if (!force && cache[siteUrl] && Date.now() - (cache[siteUrl].at || 0) < CACHE_MS) return { ...cache[siteUrl], cached: true };
  if (!(await gdataAccounts()).length) return { ok: false, err: "not connected" };
  let props;
  try { props = await gdataProps(false); } catch (e) { return { ok: false, err: e.message }; }
  const pick = gdataPick(siteUrl, props, g.gdataMap || {});
  const out = { ok: true, at: Date.now(), pick, gsc: null, ga: null, errs: [] };
  const tokFor = async (email) => { const t = email ? await gdataToken(email) : null; if (!t) throw new Error((email || "no connected account") + " needs to sign in again (Tools › Google data › Connect)"); return t; };
  if (pick.gsc) { try { out.gsc = await gscReport(await tokFor((props.gscAcct || {})[pick.gsc] || ((await gdataAccounts())[0] || {}).email), pick.gsc); } catch (e) { out.errs.push("Search Console: " + e.message); } }
  if (pick.ga) { try { out.ga = await gaReport(await tokFor(((props.ga || []).find((x) => x.id === pick.ga) || {}).acct || ((await gdataAccounts())[0] || {}).email), pick.ga); } catch (e) { out.errs.push("Analytics: " + e.message); } }
  const c2 = { ...((await chrome.storage.local.get("gdataCache")).gdataCache || {}) };
  // A part that failed this time keeps the last numbers (marked older) instead of emptying the charts.
  const old = cache[siteUrl];
  if (old) for (const p of ["gsc", "ga"]) if (!out[p] && old[p]) { out[p] = old[p]; out.stale = out.stale || old.stale || old.at || Date.now(); out.at = Date.now() - CACHE_MS + 10 * 60000; }
  c2[siteUrl] = out;
  for (const k of Object.keys(c2)) if (Date.now() - (c2[k].at || 0) > 7 * 86400000) delete c2[k];
  await chrome.storage.local.set({ gdataCache: c2 });
  return out;
}

// ---- Monthly numbers for Client Wins (same shape as team-hub.gs gdataMonthlyHub) ----
function monthRange(from) {
  const m = /^(\d{4})-(\d{2})$/.exec(String(from || ""));
  const s = m ? new Date(Date.UTC(+m[1], +m[2] - 1, 1)) : daysAgo(480);
  return { start: ymd(s), end: ymd(new Date()) };
}
async function gscMonthly(token, site, from) {
  const r = monthRange(from), out = {};
  const j = await gget(token, "https://www.googleapis.com/webmasters/v3/sites/" + encodeURIComponent(site) + "/searchAnalytics/query", { startDate: r.start, endDate: r.end, dimensions: ["date"], rowLimit: 25000 });
  for (const x of j.rows || []) {
    const k = String(x.keys[0]).slice(0, 7), o = out[k] || (out[k] = { clicks: 0, imp: 0, posw: 0, days: 0 });
    o.clicks += x.clicks || 0; o.imp += x.impressions || 0; o.posw += (x.position || 0) * (x.impressions || 0); o.days++;
  }
  return out;
}
async function gaMonthly(token, id, from) {
  const r = monthRange(from), url = "https://analyticsdata.googleapis.com/v1beta/properties/" + encodeURIComponent(id) + ":runReport", out = {};
  const ym = (v) => String(v).slice(0, 4) + "-" + String(v).slice(4, 6);
  const get = (k) => out[k] || (out[k] = { leadsOrg: 0, leadsAll: 0, orgSessions: 0, orgViews: 0, keyEvents: 0, sessions: 0 });
  const range = [{ startDate: r.start, endDate: r.end }];
  const all = await gget(token, url, { dateRanges: range, dimensions: [{ name: "yearMonth" }], metrics: [{ name: "sessions" }, { name: "keyEvents" }], limit: 100 });
  for (const x of all.rows || []) { const o = get(ym(x.dimensionValues[0].value)); o.sessions += +x.metricValues[0].value; o.keyEvents += +x.metricValues[1].value; }
  const org = await gget(token, url, { dateRanges: range, dimensions: [{ name: "yearMonth" }], metrics: [{ name: "sessions" }, { name: "screenPageViews" }], limit: 100, dimensionFilter: { filter: { fieldName: "sessionDefaultChannelGroup", stringFilter: { value: "Organic Search" } } } });
  for (const x of org.rows || []) { const o = get(ym(x.dimensionValues[0].value)); o.orgSessions += +x.metricValues[0].value; o.orgViews += +x.metricValues[1].value; }
  const leads = await gget(token, url, { dateRanges: range, dimensions: [{ name: "yearMonth" }, { name: "sessionSourceMedium" }], metrics: [{ name: "eventCount" }], limit: 10000, dimensionFilter: { filter: { fieldName: "eventName", stringFilter: { value: "generate_lead", matchType: "EXACT" } } } });
  for (const x of leads.rows || []) {
    const o = get(ym(x.dimensionValues[0].value)), sm = String(x.dimensionValues[1].value || "").trim().toLowerCase(), n = +x.metricValues[0].value;
    if (/^tagassistant\.google\.com\s*\/\s*referral$/.test(sm)) continue;
    o.leadsAll += n;
    if (/\/\s*organic$/.test(sm)) { o.leadsOrg += n; o.srcOrg = o.srcOrg || {}; o.srcOrg[sm] = (o.srcOrg[sm] || 0) + n; }
  }
  return out;
}
export async function gdataMonthly(siteUrl, from, force, gaId) {
  const g = await chrome.storage.local.get(["gdataMonthCache", "gdataMap"]);
  const ck = siteUrl + "|" + from + (gaId ? "|" + gaId : ""), hit = (g.gdataMonthCache || {})[ck];
  if (!force && hit && Date.now() - (hit.at || 0) < CACHE_MS) return { ...hit, cached: true };
  if (!(await gdataAccounts()).length) return { ok: false, err: "not connected" };
  let props;
  try { props = await gdataProps(false); } catch (e) { return { ok: false, err: e.message }; }
  const pick = { ...gdataPick(siteUrl, props, g.gdataMap || {}), ...(gaId ? { ga: gaId } : {}) }, first = ((await gdataAccounts())[0] || {}).email;
  const tokFor = async (email) => { const t = email ? await gdataToken(email) : null; if (!t) throw new Error((email || "no connected account") + " needs to sign in again"); return t; };
  const out = { ok: true, at: Date.now(), from, today: ymd(new Date()), pick, gsc: null, ga: null, errs: [] };
  if (pick.gsc) { try { out.gsc = await gscMonthly(await tokFor((props.gscAcct || {})[pick.gsc] || first), pick.gsc, from); } catch (e) { out.errs.push("Search Console: " + e.message); } }
  if (pick.ga) { try { out.ga = await gaMonthly(await tokFor(((props.ga || []).find((x) => x.id === pick.ga) || {}).acct || first), pick.ga, from); } catch (e) { out.errs.push("Analytics: " + e.message); } }
  const c2 = { ...((await chrome.storage.local.get("gdataMonthCache")).gdataMonthCache || {}), [ck]: out };
  for (const k of Object.keys(c2)) if (Date.now() - (c2[k].at || 0) > 7 * 86400000) delete c2[k];
  await chrome.storage.local.set({ gdataMonthCache: c2 });
  return out;
}

// ---- Key insights: the searches and pages that moved most between two date ranges (same as team-hub.gs gdMoves) ----
export function gscMoves(cur, prev) {
  const m = new Map();
  const put = (rows, a) => { for (const r of rows || []) { const k = String(r.keys[0]), o = m.get(k) || { k: k.slice(0, 500), c: 0, cb: 0, i: 0, ib: 0, p: null, pb: null }; if (a) { o.c = r.clicks || 0; o.i = r.impressions || 0; o.p = r.position; } else { o.cb = r.clicks || 0; o.ib = r.impressions || 0; o.pb = r.position; } m.set(k, o); } };
  put(cur, true); put(prev, false);
  const all = [...m.values()];
  const top = (f, g, s) => all.filter((x) => (x[f] - x[g]) * s > 0).sort((x, y) => ((y[f] - y[g]) - (x[f] - x[g])) * s || y.ib + y.i - x.ib - x.i).slice(0, 10);
  return { clicks: { down: top("c", "cb", -1), up: top("c", "cb", 1) }, imp: { down: top("i", "ib", -1), up: top("i", "ib", 1) } };
}
export async function gdataMoves(siteUrl, a, b) {
  if (!(await gdataAccounts()).length) return { ok: false, err: "not connected" };
  const props = await gdataProps(false), { gdataMap } = await chrome.storage.local.get("gdataMap");
  const site = gdataPick(siteUrl, props, gdataMap || {}).gsc;
  if (!site) return { ok: false, err: "No Search Console property for this site" };
  const email = (props.gscAcct || {})[site] || ((await gdataAccounts())[0] || {}).email, token = await gdataToken(email);
  if (!token) return { ok: false, err: email + " needs to sign in again (Tools › Google data › Connect)" };
  const url = "https://www.googleapis.com/webmasters/v3/sites/" + encodeURIComponent(site) + "/searchAnalytics/query";
  const get = async (r, dim) => (await gget(token, url, { startDate: r[0], endDate: r[1], dimensions: [dim], rowLimit: 25000 })).rows;
  const [q1, q0, p1, p0] = [await get(a, "query"), await get(b, "query"), await get(a, "page"), await get(b, "page")];
  return { ok: true, at: Date.now(), q: gscMoves(q1, q0), pg: gscMoves(p1, p0) };
}

// ---- Google Calendar: your own meetings in the extension's calendar, with a
// reminder before each. Same Google project as above (needs the Google Calendar API on and
// the calendar.readonly scope on its consent screen). Only your answer to an
// invite is ever written (gcalAnswer), with a permission of its own that is asked for the first time you answer here.
// storage gcalAuth { email, token, expiresAt } · gcalEvents { at, email, items, err } · gcalSeen { [id|start]: ms }
const GCAL_SCOPE = "https://www.googleapis.com/auth/calendar.readonly openid email";
const GCAL_EVERY_MS = 5 * 60000;
// email: the account to use (the ClickUp login's) - no account list, and no question at all when it said yes before.
// pick: choose another account. silent: only when Google needs to ask nothing.
// why: an object that gets .error, what to tell the user when it didn't work.
export function gcalWhy(reason) {
  const t = String(reason || "");
  if (/access_denied/i.test(t)) return "Google didn't get your permission. Press Connect again, then Continue and Allow.";
  if (/did not approve|closed|cancel/i.test(t)) return "The Google window was closed before it finished. If it said it hasn't verified this app: press Connect again, click Advanced, then \"Go to…\", then Continue. If it said Access blocked, take a screenshot of it: that has to be fixed in the Google app's settings, not on your computer.";
  if (/could not be loaded|network|timed? ?out/i.test(t)) return "Google's sign-in page couldn't be opened. Check the internet connection, or a VPN or blocker, then press Connect again.";
  return "Google sign-in didn't work" + (t ? " (" + t.slice(0, 120) + ")" : "") + ". Press Connect again.";
}
export async function gcalConnect({ email: want = "", pick = false, silent = false, why = {} } = {}) {
  const base = { scope: GCAL_SCOPE, clientId: GDATA_CLIENT_ID };
  let r = want && !pick ? await launchAuth({ ...base, interactive: false, prompt: "none", loginHint: want }) : null;
  if (!r && silent) return null;
  if (!r) r = await launchAuth({ ...base, why, interactive: true, ...(want && !pick ? { loginHint: want } : { prompt: "select_account consent" }) });
  if (!r || !r.token) { why.error = gcalWhy(why.reason); return null; }
  if (r.scope && !/calendar/.test(r.scope)) { why.error = "Google signed you in, but the calendar wasn't allowed. Press Connect again and tick the box about seeing your calendars before Continue."; return null; }
  let email = "";
  try { const u = await fetch("https://www.googleapis.com/oauth2/v3/userinfo", { headers: { Authorization: "Bearer " + r.token } }); if (u.ok) email = String((await u.json()).email || ""); } catch (e) {}
  const { gcalAuth: was } = await chrome.storage.local.get("gcalAuth");
  if (was && was.email !== email) await chrome.storage.local.remove(["gcalEvents", "gcalSeen"]); // another account: its meetings only
  await chrome.storage.local.remove("gcalOff");
  await chrome.storage.local.set({ gcalAuth: { email, token: r.token, expiresAt: Date.now() + (r.expiresIn - 60) * 1000 } });
  await gcalRefresh(true).catch(() => {});
  return email || "connected";
}
export async function gcalDisconnect() {
  const { gcalAuth } = await chrome.storage.local.get("gcalAuth");
  if (gcalAuth && gcalAuth.token) { try { await fetch("https://oauth2.googleapis.com/revoke?token=" + encodeURIComponent(gcalAuth.token), { method: "POST" }); } catch (e) {} }
  await chrome.storage.local.remove(["gcalAuth", "gcalEvents", "gcalSeen"]);
  await chrome.storage.local.set({ gcalOff: Date.now() }); // my choice: never connected again by itself
}
async function gcalToken(a, why) {
  if (a.token && a.expiresAt > Date.now() + 60000) return a.token;
  const r = await launchAuth({ interactive: false, prompt: "none", why, scope: GCAL_SCOPE, clientId: GDATA_CLIENT_ID, loginHint: a.email || "" }); // none: Google says yes or no at once
  if (!r || !r.token) return null;
  await chrome.storage.local.set({ gcalAuth: { ...a, token: r.token, expiresAt: Date.now() + (r.expiresIn - 60) * 1000 } });
  return r.token;
}
// Answering an invite needs more than reading. gcalAuth.reply { token, expiresAt }: kept apart, reading goes on without it.
const GCAL_REPLY = "https://www.googleapis.com/auth/calendar.events.owned";
async function gcalReplyToken(why) {
  const { gcalAuth: a } = await chrome.storage.local.get("gcalAuth");
  if (!a) { why.error = "Connect Google Calendar first."; return null; }
  if (a.reply && a.reply.expiresAt > Date.now() + 60000) return a.reply.token;
  const base = { scope: GCAL_SCOPE + " " + GCAL_REPLY, clientId: GDATA_CLIENT_ID, loginHint: a.email || "" }, may = (r) => !!(r && r.token && (!r.scope || r.scope.split(" ").includes(GCAL_REPLY)));
  let r = await launchAuth({ ...base, interactive: false, prompt: "none" });
  if (!may(r)) r = await launchAuth({ ...base, why, interactive: true });
  if (!r || !r.token) { why.error = gcalWhy(why.reason).replace(/Connect again/g, "your answer again"); return null; }
  if (!may(r)) { why.error = "Google didn't allow answering invites. Press your answer again and tick the box about changing events before Continue."; return null; }
  let email = "";
  try { email = String((await gget(r.token, "https://www.googleapis.com/oauth2/v3/userinfo")).email || ""); } catch (e) {}
  if (a.email && email.toLowerCase() !== a.email.toLowerCase()) { why.error = "That was another Google account" + (email ? " (" + email + ")" : "") + ". Press your answer again and pick " + a.email + "."; return null; }
  const { gcalAuth: b } = await chrome.storage.local.get("gcalAuth");
  if (!b || b.email !== a.email) { why.error = "Google Calendar was disconnected meanwhile."; return null; }
  await chrome.storage.local.set({ gcalAuth: { ...b, reply: { token: r.token, expiresAt: Date.now() + (r.expiresIn - 60) * 1000 } } });
  return r.token;
}
// The whole series an occurrence belongs to: "abc_20270211T034500Z" -> "abc".
const gcalSeries = (id) => String(id).replace(/_[^_]+$/, "");
// say: accepted | tentative | declined. ids: meetings of mine that ask; one: only that date, else the whole series.
export async function gcalAnswer({ ids = [], say = "", one = false } = {}) {
  if (!["accepted", "tentative", "declined"].includes(say)) return { ok: false, error: "Unknown answer." };
  const items = async () => (((await chrome.storage.local.get("gcalEvents")).gcalEvents || {}).items || []).filter((x) => x.ask);
  const want = new Set(ids.map(String)), jobs = new Map();
  for (const x of await items()) if (want.has(x.id)) { const k = x.rec && !one ? gcalSeries(x.id) : x.id; if (!jobs.has(k)) jobs.set(k, x.id); }
  if (!jobs.size) { await gcalRefresh(true); return { ok: false, error: "That invite was already answered or is gone." }; }
  const why = {}, token = await gcalReplyToken(why);
  if (!token) return { ok: false, error: why.error };
  const url = (id) => "https://www.googleapis.com/calendar/v3/calendars/primary/events/" + encodeURIComponent(id);
  // Only my own line is sent (attendeesOmitted): the other guests can't be changed by it.
  const put = async (id) => {
    const me = ((await gget(token, url(id))).attendees || []).find((x) => x && x.self);
    if (!me) { const e = new Error("You aren't on its guest list"); e.status = 404; throw e; }
    await gget(token, url(id) + "?sendUpdates=externalOnly", { attendeesOmitted: true, attendees: [{ email: me.email, responseStatus: say, ...(me.comment ? { comment: me.comment } : {}), ...(me.additionalGuests ? { additionalGuests: me.additionalGuests } : {}) }] }, "PATCH");
  };
  let done = 0, error = "";
  const run = async (list) => {
    for (const [k, id] of list) {
      try { try { await put(k); } catch (e) { if (k === id || (e.status !== 404 && e.status !== 403)) throw e; await put(id); } done++; } // invited to one date of a series only
      catch (e) {
        error = String((e && e.message) || e);
        if (e && e.status === 401) { const { gcalAuth: b } = await chrome.storage.local.get("gcalAuth"); if (b) { delete b.reply; await chrome.storage.local.set({ gcalAuth: b }); } error = "Google sign-in ran out. Press your answer again."; return; }
      }
    }
  };
  await run(jobs);
  await gcalRefresh(true).catch(() => {});
  // dates of a series that were changed on their own keep their own answer
  const left = one || error ? [] : (await items()).filter((x) => x.rec && jobs.has(gcalSeries(x.id))).slice(0, 30);
  if (left.length) { const n = done; await run(left.map((x) => [x.id, x.id])); done = n; await gcalRefresh(true).catch(() => {}); }
  return error ? { ok: false, done, error: (done ? done + " answered, but not all: " : "Your answer wasn't saved: ") + error } : { ok: true, done };
}
// One Calendar API event -> what the extension keeps. null: cancelled, declined, or not a meeting.
export function gcalItem(e) {
  if (!e || e.status === "cancelled" || e.eventType === "workingLocation") return null;
  if ((e.attendees || []).some((x) => x && x.self && x.responseStatus === "declined")) return null;
  const s = e.start || {}, en = e.end || {}, allDay = !s.dateTime;
  const day = (d) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(d || "")); return m ? new Date(+m[1], +m[2] - 1, +m[3]).getTime() : 0; };
  const start = allDay ? day(s.date) : Date.parse(s.dateTime), end = allDay ? day(en.date) : Date.parse(en.dateTime);
  if (!start) return null;
  const video = ((e.conferenceData && e.conferenceData.entryPoints) || []).find((p) => p && p.entryPointType === "video");
  return { id: String(e.id || ""), title: String(e.summary || "(no title)").slice(0, 120), start, end: end || start, allDay, ...(e.recurringEventId ? { rec: true } : {}), ...(e.organizer && e.organizer.self ? { own: true } : {}), ...((e.attendees || []).some((x) => x && x.self && x.responseStatus === "needsAction") ? { ask: true } : {}), // ask: an invite I haven't answered
    link: String(e.htmlLink || ""), meet: String(e.hangoutLink || (video && video.uri) || ""), where: String(e.location || "").slice(0, 120) };
}
// What changed between two reads: [{ kind: "new" | "moved" | "gone", x, was }]. Only meetings still to come, timed, not made
// by me, and inside the days both reads cover. A repeating meeting counts once. no: the ones I declined (not cancelled).
export function gcalNews(old, items, no, now) {
  if (!old || !old.at || !Array.isArray(old.items)) return [];
  const d0 = new Date(old.at); d0.setHours(0, 0, 0, 0);
  const until = d0.getTime() + 60 * 86400000, key = (x) => (x.rec ? String(x.id).split("_")[0] : String(x.id)), out = [];
  const by = (l) => { const m = new Map(); for (const x of l || []) if (x && !x.allDay && !x.own && x.start > now && x.start < until) m.set(key(x), (m.get(key(x)) || []).concat(x)); return m; };
  const A = by(old.items), B = by(items), had = new Set(old.items.concat(old.no || []).map(key)), here = new Set((items || []).map(key)), declined = new Set((no || []).map((x) => String(x.id))), declinedKeys = new Set((no || []).map(key));
  for (const [k, b] of B) {
    const a = A.get(k);
    if (!a) { if (!had.has(k)) out.push({ kind: "new", x: b[0] }); continue; }
    const add = b.filter((x) => !a.some((y) => y.start === x.start)), lost = a.filter((y) => !b.some((x) => x.start === y.start) && !declined.has(String(y.id)));
    if (lost.length) out.push(add.length ? { kind: "moved", x: add[0], was: lost[0].start } : { kind: "gone", x: lost[0] });
  }
  for (const [k, a] of A) if (!B.has(k) && !here.has(k) && !declinedKeys.has(k)) out.push({ kind: "gone", x: a[0] });
  return out.sort((p, q) => p.x.start - q.x.start);
}
// Today and the next 60 days, every 5 minutes (force: now). news: what changed since the last read.
export async function gcalRefresh(force) {
  const g = await chrome.storage.local.get(["gcalAuth", "gcalEvents"]), a = g.gcalAuth, old = g.gcalEvents || null;
  if (!a) return { ok: false, reason: "off" };
  if (!force && old && Date.now() - (old.at || 0) < GCAL_EVERY_MS) return { ok: true, skipped: true };
  const keep = (err) => chrome.storage.local.set({ gcalEvents: { ...(old || { items: [] }), okAt: (old && (old.okAt || (!old.err && old.at))) || 0, errAt: (old && old.err && old.errAt) || Date.now(), at: Date.now(), email: a.email, err } });
  const why = {}, token = await gcalToken(a, why).catch(() => null);
  // No internet for a moment (a laptop waking up) is not a lost sign-in: the next read, 5 minutes later, tries again.
  if (!token && /could not be loaded|network|timed? ?out/i.test(why.reason || "")) { await keep("Couldn't reach Google just now. It tries again by itself."); return { ok: false, error: "offline" }; }
  if (!token) { await keep("Google sign-in ran out: connect Google Calendar again."); return { ok: false, error: "signed out" }; }
  const d0 = new Date(); d0.setHours(0, 0, 0, 0);
  const q = new URLSearchParams({ timeMin: d0.toISOString(), timeMax: new Date(d0.getTime() + 60 * 86400000).toISOString(), singleEvents: "true", orderBy: "startTime", maxResults: "1000", showHiddenInvitations: "true" }); // hidden: an invite Google keeps out of the calendar until it is answered
  try {
    const j = await gget(token, "https://www.googleapis.com/calendar/v3/calendars/primary/events?" + q);
    const items = (j.items || []).map(gcalItem).filter(Boolean);
    // Declined by me: not in my calendar, but a team meeting still happens for my team (background meetsShare).
    const no = (j.items || []).filter((e) => e && (e.attendees || []).some((x) => x && x.self && x.responseStatus === "declined")).map((e) => gcalItem({ ...e, attendees: [] })).filter(Boolean);
    // The last 5 weeks, for the calendar's past days only (kept apart: everything else works from today on). Read once a day.
    let past = (old && old.past) || [], pastDay = (old && old.pastDay) || 0;
    if (pastDay !== d0.getTime()) {
      try {
        const pq = new URLSearchParams({ timeMin: new Date(d0.getTime() - 35 * 86400000).toISOString(), timeMax: d0.toISOString(), singleEvents: "true", orderBy: "startTime", maxResults: "1000" });
        past = ((await gget(token, "https://www.googleapis.com/calendar/v3/calendars/primary/events?" + pq)).items || []).map(gcalItem).filter((x) => x && x.start < d0.getTime()).map((x) => ({ start: x.start, end: x.end, title: x.title, allDay: !!x.allDay }));
        pastDay = d0.getTime();
      } catch (e) {} // the next read tries again
    }
    await chrome.storage.local.set({ gcalEvents: { at: Date.now(), email: a.email, items, no, past, pastDay, err: "" } });
    return { ok: true, n: items.length, news: old && old.email === a.email ? gcalNews({ ...old, at: old.okAt || old.at }, items, no, Date.now()) : [] };
  } catch (e) {
    const msg = e && e.status === 403 ? "Google Calendar isn't allowed for this sign-in yet (ask the admin to turn on the Calendar API)." : String((e && e.message) || e);
    await keep(msg);
    return { ok: false, error: msg };
  }
}
// Meetings starting within `min` minutes that weren't announced yet (each once).
export function gcalDue(items, seen, now, min) {
  return (items || []).filter((x) => x && !x.allDay && x.start > now - 60000 && x.start - now <= min * 60000 && !seen[x.id + "|" + x.start]);
}
