//! ClickUp's API through the system's own web functions (its certificates, nothing bundled).
#[cfg(windows)]
use crate::win::wide;
use crate::{rules::{self, Task}, win};
use serde_json::{json, Value};
#[cfg(windows)]
use std::{ffi::c_void, ptr::{null, null_mut}};
use std::{collections::{HashMap, HashSet}, sync::{Mutex, OnceLock}, time::Duration};
#[cfg(windows)]
use windows_sys::Win32::Networking::WinHttp::*;

pub struct Fail { pub status: u32, pub text: String }
type Res<T> = Result<T, Fail>;
fn fail<T>(status: u32, text: &str) -> Res<T> { Err(Fail { status, text: text.into() }) }

#[cfg(windows)]
struct Handle(*mut c_void);
#[cfg(windows)]
impl Drop for Handle { fn drop(&mut self) { if !self.0.is_null() { unsafe { WinHttpCloseHandle(self.0); } } } }

/// (status, body, seconds to wait when ClickUp is busy)
fn http(method: &str, path: &str, token: &str, kind: &str, body: &[u8]) -> Option<(u32, String, u64)> {
    // the sign-in goes to ClickUp's address and nowhere else: never sent on
    let r = web(method, "api.clickup.com", &format!("/api/v2{path}"), &format!("Authorization: {token}\r\nContent-Type: {kind}\r\n"), body, false, 32 * 1024 * 1024)?;
    Some((r.status, String::from_utf8_lossy(&r.body).into_owned(), r.wait))
}
/// A file by its https address: (status, content). With the sign-in, only the first address gets it.
pub fn download(url: &str, token: Option<&str>, max: usize) -> Option<(u32, Vec<u8>)> {
    let rest = url.get(..8).filter(|s| s.eq_ignore_ascii_case("https://")).map(|_| &url[8..])?.split('#').next()?;
    let (host, path) = rest.split_once('/')?;
    if host.is_empty() || !host.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-') { return None; }
    let path: String = path.bytes().map(|b| if b.is_ascii_graphic() { (b as char).to_string() } else { format!("%{b:02X}") }).collect();
    let r = web("GET", host, &if win::hidden() { format!("/get/{host}/{path}") } else { format!("/{path}") }, &token.map(|t| format!("Authorization: {t}\r\n")).unwrap_or_default(), &[], token.is_none(), max)?;
    if token.is_some() && (300..400).contains(&r.status) { return download(&r.to, None, max); }
    Some((r.status, r.body))
}
struct Got { status: u32, body: Vec<u8>, wait: u64, to: String }
#[cfg(not(windows))]
fn web(method: &str, host: &str, path: &str, head: &str, body: &[u8], follow: bool, max: usize) -> Option<Got> {
    use std::io::Read;
    use ureq::{http, tls::{RootCerts, TlsConfig, TlsProvider}, Agent};
    static AGENT: OnceLock<Agent> = OnceLock::new();
    // tests only: a pretend ClickUp on this computer
    let local: Option<u16> = if win::hidden() { std::env::var("PCM_API").ok().and_then(|p| p.parse().ok()) } else { None };
    let agent = AGENT.get_or_init(|| Agent::config_builder().http_status_as_error(false).max_redirects_will_error(false).https_only(local.is_none())
        .tls_config(TlsConfig::builder().provider(TlsProvider::NativeTls).root_certs(RootCerts::PlatformVerifier).build())
        .user_agent("ClickUpTracker").timeout_connect(Some(Duration::from_secs(10))).timeout_recv_response(Some(Duration::from_secs(30))).timeout_global(Some(Duration::from_secs(120))).build().into());
    let mut q = http::Request::builder().method(method).uri(match local { Some(p) => format!("http://127.0.0.1:{p}{path}"), None => format!("https://{host}{path}") });
    for (k, v) in head.lines().filter_map(|l| l.split_once(':')) { q = q.header(k.trim(), v.trim()); }
    let q = agent.configure_request(q.body(body).ok()?).max_redirects(if follow { 10 } else { 0 }).build();
    let mut r = agent.run(q).ok()?;
    let text = |r: &http::Response<ureq::Body>, k: &str| r.headers().get(k).and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
    let (status, wait, to) = (r.status().as_u16() as u32, text(&r, "retry-after").parse().unwrap_or(0), text(&r, "location"));
    let mut out = Vec::new();
    r.body_mut().as_reader().take(max as u64 + 1).read_to_end(&mut out).ok()?;
    if out.len() > max { return None; }
    Some(Got { status, body: out, wait, to: if (300..400).contains(&status) { to } else { String::new() } })
}
#[cfg(windows)]
fn web(method: &str, host: &str, path: &str, head: &str, body: &[u8], follow: bool, max: usize) -> Option<Got> {
    let since = std::time::Instant::now();
    static SESSION: OnceLock<usize> = OnceLock::new();
    // tests only: a pretend ClickUp on this computer
    let local: Option<u16> = if win::hidden() { std::env::var("PCM_API").ok().and_then(|p| p.parse().ok()) } else { None };
    unsafe {
        let s = *SESSION.get_or_init(|| {
            let s = WinHttpOpen(wide("ClickUpTracker").as_ptr(), WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY, null(), null(), 0);
            if !s.is_null() { WinHttpSetTimeouts(s, 10_000, 10_000, 20_000, 30_000); }
            s as usize
        }) as *mut c_void;
        let c = Handle(WinHttpConnect(s, wide(if local.is_some() { "127.0.0.1" } else { host }).as_ptr(), local.unwrap_or(443), 0));
        if c.0.is_null() { return None; }
        let r = Handle(WinHttpOpenRequest(c.0, wide(method).as_ptr(), wide(path).as_ptr(), null(), null(), null(), if local.is_some() { 0 } else { WINHTTP_FLAG_SECURE }));
        if r.0.is_null() { return None; }
        if !follow { WinHttpSetOption(r.0, WINHTTP_OPTION_REDIRECT_POLICY, &WINHTTP_OPTION_REDIRECT_POLICY_NEVER as *const u32 as _, 4); }
        let h = wide(head);
        if WinHttpSendRequest(r.0, if head.is_empty() { null() } else { h.as_ptr() }, if head.is_empty() { 0 } else { u32::MAX }, body.as_ptr() as _, body.len() as u32, body.len() as u32, 0) == 0 || WinHttpReceiveResponse(r.0, null_mut()) == 0 { return None; }
        let number = |what: u32| { let (mut v, mut n) = (0u32, 4u32); if WinHttpQueryHeaders(r.0, what | WINHTTP_QUERY_FLAG_NUMBER, null(), &mut v as *mut u32 as _, &mut n, null_mut()) == 0 { 0 } else { v } };
        let (status, wait) = (number(WINHTTP_QUERY_STATUS_CODE), number(WINHTTP_QUERY_RETRY_AFTER));
        let mut to = String::new();
        if (300..400).contains(&status) {
            let (mut w, mut n) = (vec![0u16; 4096], 8192u32);
            if WinHttpQueryHeaders(r.0, WINHTTP_QUERY_LOCATION, null(), w.as_mut_ptr() as _, &mut n, null_mut()) != 0 { to = String::from_utf16_lossy(&w[..n as usize / 2]); }
        }
        let (mut out, mut buf) = (Vec::new(), vec![0u8; 32 * 1024]);
        loop {
            let mut n = 0;
            if WinHttpReadData(r.0, buf.as_mut_ptr() as _, buf.len() as u32, &mut n) == 0 { return None; }
            if n == 0 { break; }
            out.extend_from_slice(&buf[..n as usize]);
            if out.len() > max || since.elapsed().as_secs() > 120 { return None; }
        }
        Some(Got { status, body: out, wait: wait as u64, to })
    }
}

/// ClickUp writes numbers as text about half the time.
pub fn num(v: &Value) -> i64 { v.as_i64().or_else(|| v.as_f64().map(|f| f as i64)).or_else(|| v.as_str().and_then(|s| s.trim().parse().ok())).unwrap_or(0) }
pub fn text(v: &Value) -> String { v.as_str().map(String::from).unwrap_or_else(|| if v.is_number() { v.to_string() } else { String::new() }) }
fn list(v: &Value) -> &[Value] { v.as_array().map_or(&[], |a| a) }

#[derive(Clone, Default, Debug)]
pub struct Run { pub task: String, pub name: String, pub start: i64, pub entry: String, pub note: String }
/// The lists a new task can go to, kept 6 hours.
static LISTS: Mutex<(i64, Vec<Value>)> = Mutex::new((0, Vec::new()));
pub fn good_id(s: &str) -> bool { (1..=40).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_') }
/// Too long is said, never cut off without a word.
fn fits<'a>(s: &'a str, max: usize, what: &str) -> Res<&'a str> {
    let n = s.chars().count();
    if n > max { fail(0, &format!("{what} is too long ({n} characters, {max} at most here) - nothing was saved.")) } else { Ok(s) }
}

/// One of my open tasks.
#[derive(Clone, Debug)]
pub struct Mine { pub id: String, pub name: String, pub client: String, pub due: i64 }

pub struct ClickUp {
    token: String,
    /// The background read: a busy ClickUp isn't waited for (Stop would wait behind it), the next minute asks again.
    pub quick: bool,
    pub team: String,
    pub me: String,
    pub user: String,
    tasks: HashMap<String, (i64, Task)>,
    totals: HashMap<String, (i64, i64)>,
    extra: (i64, Option<(String, String)>),
}
impl ClickUp {
    pub fn new(token: &str) -> Self { ClickUp { token: token.trim().into(), quick: false, team: String::new(), me: String::new(), user: String::new(), tasks: HashMap::new(), totals: HashMap::new(), extra: (0, None) } }
    /// The same sign-in for a second thread, so a slow read never holds up Stop.
    pub fn twin(&self) -> Self { ClickUp { team: self.team.clone(), me: self.me.clone(), user: self.user.clone(), ..Self::new(&self.token) } }
    fn req(&self, method: &str, path: &str, body: Option<Value>) -> Res<Value> { self.send(method, path, "application/json", body.map(|b| b.to_string()).unwrap_or_default().as_bytes()) }
    fn send(&self, method: &str, path: &str, kind: &str, b: &[u8]) -> Res<Value> {
        for _ in 0..3 {
            let Some((status, t, wait)) = http(method, path, &self.token, kind, b) else { return fail(0, "ClickUp can't be reached. Is the internet on?") };
            if status == 429 { if self.quick { break; } std::thread::sleep(Duration::from_secs(if wait == 0 { 15 } else { wait.min(60) })); continue; }
            let j: Value = serde_json::from_str(&t).unwrap_or(Value::Null);
            if (200..300).contains(&status) { return Ok(j); }
            let said = text(&j["err"]);
            return fail(status, &if said.is_empty() { format!("ClickUp said no (HTTP {status})") } else { said });
        }
        fail(429, "ClickUp is busy. Try again in a minute.")
    }
    pub fn init(&mut self, team: &str) -> Res<()> {
        let u = self.req("GET", "/user", None)?;
        self.me = num(&u["user"]["id"]).to_string();
        self.user = text(&u["user"]["username"]);
        let t = self.req("GET", "/team", None)?;
        let ids: Vec<String> = list(&t["teams"]).iter().map(|x| text(&x["id"])).collect();
        self.team = ids.iter().find(|i| *i == team).or(ids.first()).cloned().unwrap_or_default();
        if self.team.is_empty() { return fail(0, "This sign-in has no ClickUp workspace."); }
        Ok(())
    }
    fn team_path(&self, rest: &str) -> String { format!("/team/{}{rest}", self.team) }
    pub fn task(&mut self, id: &str, fresh: bool) -> Res<Task> {
        if let Some((at, t)) = self.tasks.get(id) { if !fresh && win::now() - at < 120_000 { return Ok(t.clone()); } }
        let j = self.req("GET", &format!("/task/{id}?include_subtasks=true"), None)?;
        // a parent whose estimate covers its subtasks goes on from their time
        let kids = list(&j["subtasks"]).iter().filter(|s| text(&s["id"]) != text(&j["id"]) && (s["parent"].is_null() || text(&s["parent"]) == text(&j["id"])));
        let (ms, est) = kids.fold((0, 0), |a, s| (a.0 + num(&s["time_spent"]), a.1 + num(&s["time_estimate"])));
        let estimate = num(&j["time_estimate"]);
        let name = text(&j["name"]);
        let t = Task {
            url: text(&j["url"]), client: text(&j["list"]["name"]), estimate, start: num(&j["start_date"]), due: num(&j["due_date"]),
            status: text(&j["status"]["status"]), list: text(&j["list"]["id"]),
            subtasks: if ms >= 60_000 && estimate > 0 && estimate >= est { ms } else { 0 },
            desc: Some(text(&j["text_content"])).filter(|d| !d.is_empty()).unwrap_or_else(|| text(&j["description"])), extra: rules::is_extra(&name), name, ..Default::default()
        };
        if self.tasks.len() > 60 { self.tasks.clear(); }
        self.tasks.insert(id.into(), (win::now(), t.clone()));
        Ok(t)
    }
    pub fn running(&self) -> Res<Option<Run>> {
        let j = self.req("GET", &self.team_path("/time_entries/current"), None)?;
        let d = &j["data"];
        if !d["task"].is_object() { return Ok(None); }
        Ok(Some(Run { task: text(&d["task"]["id"]), name: text(&d["task"]["name"]), start: num(&d["start"]), entry: text(&d["id"]), note: text(&d["description"]) }))
    }
    fn entries(&self, from: i64, to: i64, more: &str) -> Res<Vec<(String, i64, i64)>> {
        let j = self.req("GET", &self.team_path(&format!("/time_entries?start_date={from}&end_date={to}&assignee={}{more}", self.me)), None)?;
        Ok(list(&j["data"]).iter().filter(|e| num(&e["duration"]) > 0 && num(&e["end"]) > 0).map(|e| (text(&e["task"]["id"]), num(&e["duration"]), num(&e["start"]))).collect())
    }
    /// Today's finished entries: (task, time).
    pub fn today(&self) -> Res<Vec<(String, i64)>> { let d = win::day(win::now(), 0, 0); Ok(self.entries(d, d + 86_399_999, "")?.into_iter().map(|e| (e.0, e.1)).collect()) }
    /// My time on one task over the last year, without the running entry. Kept 5 minutes.
    pub fn total(&mut self, id: &str, start: i64) -> Res<i64> {
        let key = format!("{id}:{start}");
        if let Some((at, ms)) = self.totals.get(&key) { if win::now() - at < 300_000 { return Ok(*ms); } }
        let end = win::day(win::now(), 0, 0) + 86_399_999;
        let ms = self.entries(end - 365 * 86_400_000, end, &format!("&task_id={id}"))?.iter().filter(|e| e.2 != start).map(|e| e.1).sum();
        if self.totals.len() > 40 { self.totals.clear(); }
        self.totals.insert(key, (win::now(), ms));
        Ok(ms)
    }
    /// My open tasks due today, most urgent first.
    pub fn due_today(&self) -> Res<Vec<(String, String)>> {
        let d = win::day(win::now(), 0, 0);
        let j = self.req("GET", &self.team_path(&format!("/task?subtasks=true&include_closed=false&assignees[]={}&due_date_gt={}&due_date_lt={}", self.me, d - 1, d + 86_400_000)), None)?;
        let mut v: Vec<(usize, i64, String, String)> = list(&j["tasks"]).iter()
            .filter(|t| !rules::is_done(&text(&t["status"]["status"])) && !rules::is_extra(&text(&t["name"])) && list(&t["assignees"]).len() <= 1)
            .map(|t| (["urgent", "high", "normal", "low"].iter().position(|p| *p == text(&t["priority"]["priority"]).to_lowercase()).unwrap_or(4), num(&t["due_date"]), text(&t["id"]), text(&t["name"]))).collect();
        v.sort_by(|a, b| (a.0, a.1).cmp(&(b.0, b.1)));
        Ok(v.into_iter().map(|t| (t.2, t.3)).collect())
    }
    /// All my open tasks but the Extra Task, the soonest due first.
    pub fn mine(&self) -> Res<Vec<Mine>> {
        let mut v = Vec::new();
        for page in 0..3 {
            let j = self.req("GET", &self.team_path(&format!("/task?page={page}&subtasks=true&include_closed=false&assignees[]={}", self.me)), None)?;
            let t = list(&j["tasks"]);
            v.extend(t.iter().filter(|t| !rules::is_done(&text(&t["status"]["status"])) && !rules::is_extra(&text(&t["name"])))
                .map(|t| Mine { id: text(&t["id"]), name: text(&t["name"]), client: text(&t["list"]["name"]), due: num(&t["due_date"]) }));
            if t.len() < 100 { break; }
        }
        v.sort_by_key(|t| if t.due > 0 { t.due } else { i64::MAX });
        Ok(v)
    }
    /// My recurring Extra Task (looked up once an hour): this week's, not last week's still open one.
    pub fn extra(&mut self) -> Res<Option<(String, String)>> {
        if self.extra.0 > 0 && win::now() - self.extra.0 < 3_600_000 { return Ok(self.extra.1.clone()); }
        let (mut hit, d0) = (None, win::day(win::now(), 0, 0));
        for page in 0..3 {
            let j = self.req("GET", &self.team_path(&format!("/task?page={page}&subtasks=true&include_closed=false&assignees[]={}", self.me)), None)?;
            let t = list(&j["tasks"]);
            hit = t.iter().filter(|t| rules::is_extra(&text(&t["name"]))).min_by_key(|t| match num(&t["due_date"]) { 0 => (1, 0), d if d >= d0 => (0, d), d => (2, -d) }).map(|t| (text(&t["id"]), text(&t["name"])));
            if hit.is_some() || t.len() < 100 { break; }
        }
        self.extra = (win::now(), hit.clone());
        Ok(hit)
    }
    fn put_task(&mut self, id: &str, body: Value) -> Res<()> { self.tasks.remove(id); self.req("PUT", &format!("/task/{id}"), Some(body)).map(|_| ()) }
    pub fn set_status(&mut self, id: &str, status: &str) -> Res<()> { self.put_task(id, json!({ "status": status })) }
    /// Stopped or switched away from: back to "to do", unless it was finished or given another status meanwhile.
    pub fn to_do(&mut self, id: &str) { if self.task(id, true).is_ok_and(|t| t.status.eq_ignore_ascii_case("in progress")) { let _ = self.set_status(id, "to do"); } }
    /// Completing moves the due date to the completion day; a refused date never blocks it.
    pub fn complete(&mut self, id: &str, due: i64) -> Res<()> {
        self.put_task(id, json!({ "status": "complete", "due_date": due, "due_date_time": false })).or_else(|_| self.set_status(id, "complete"))
    }
    /// ms 0 = no date
    pub fn set_date(&mut self, id: &str, start: bool, ms: i64) -> Res<()> {
        let k = if start { "start_date" } else { "due_date" };
        let mut b = json!({ (k): if ms > 0 { json!(ms) } else { Value::Null } });
        b[format!("{k}_time")] = json!(false);
        self.put_task(id, b)
    }
    pub fn stop(&mut self) -> Res<()> { self.totals.clear(); self.req("POST", &self.team_path("/time_entries/stop"), Some(json!({}))).map(|_| ()) }
    pub fn start(&self, id: &str, note: &str) -> Res<()> {
        let mut b = json!({ "tid": id });
        if !note.is_empty() { b["description"] = json!(note); }
        self.req("POST", &self.team_path("/time_entries/start"), Some(b)).map(|_| ())
    }
    // ---------- the bigger view, the chat's card, New task ----------
    pub fn set_note(&self, entry: &str, note: &str) -> Res<()> { self.req("PUT", &self.team_path(&format!("/time_entries/{entry}")), Some(json!({ "description": note.chars().take(500).collect::<String>() }))).map(|_| ()) }
    /// The task as the details panel shows it: always fresh, with the Markdown description and its list's statuses.
    pub fn details(&self, id: &str) -> Res<Value> {
        let j = self.req("GET", &format!("/task/{id}?include_markdown_description=true"), None)?;
        let l = self.req("GET", &format!("/list/{}", text(&j["list"]["id"])), None).unwrap_or(Value::Null);
        let date = |k: &str| match num(&j[k]) { 0 => Value::Null, d => json!(d) };
        let names = |k: &str, a: &str, b: &str| list(&j[k]).iter().map(|x| Some(text(&x[a])).filter(|s| !s.is_empty()).unwrap_or_else(|| text(&x[b]))).filter(|s| !s.is_empty()).collect::<Vec<_>>();
        let desc = ["markdown_description", "text_content", "description"].iter().map(|k| text(&j[*k])).find(|s| !s.is_empty()).unwrap_or_default();
        Ok(json!({
            "id": text(&j["id"]), "name": text(&j["name"]), "url": text(&j["url"]), "status": text(&j["status"]["status"]), "priority": num(&j["priority"]["id"]),
            "statuses": list(&l["statuses"]).iter().map(|s| json!({ "name": text(&s["status"]), "color": text(&s["color"]) })).collect::<Vec<_>>(),
            "startMs": date("start_date"), "dueMs": date("due_date"), "estimateMs": num(&j["time_estimate"]), "spentMs": num(&j["time_spent"]), "description": desc,
            "assignees": names("assignees", "username", "email"), "tags": names("tags", "name", "name"), "client": text(&j["list"]["name"]),
        }))
    }
    /// Only the fields given change.
    pub fn update(&mut self, id: &str, f: &Value) -> Res<()> {
        let mut b = json!({});
        if let Some(n) = f["name"].as_str().map(str::trim).filter(|n| !n.is_empty()) { b["name"] = json!(n.chars().take(500).collect::<String>()); }
        if let Some(s) = f["status"].as_str().filter(|s| !s.is_empty()) { b["status"] = json!(s); }
        let some = |v: &Value| match num(v) { n if n > 0 => json!(n), _ => Value::Null };
        if let Some(p) = f.get("priority") { b["priority"] = some(p); }
        for (k, to) in [("startMs", "start_date"), ("dueMs", "due_date")] { if let Some(d) = f.get(k) { b[to] = some(d); b[format!("{to}_time")] = json!(false); } }
        if let Some(e) = f.get("estimateMs") { b["time_estimate"] = json!(num(e).max(0)); }
        if let Some(d) = f["description"].as_str() { b["markdown_content"] = json!(fits(d, 20_000, "The description")?); }
        if b.as_object().is_some_and(|b| b.is_empty()) { return Ok(()); }
        self.put_task(id, b)
    }
    /// Time worked but not tracked: one entry ending now.
    pub fn add_time(&mut self, id: &str, ms: i64) -> Res<()> {
        if ms < 60_000 { return fail(0, "Add at least 1 minute."); }
        self.tasks.remove(id);
        self.totals.clear();
        self.req("POST", &self.team_path("/time_entries"), Some(json!({ "tid": id, "start": win::now() - ms, "duration": ms, "description": "Added from the tracker" }))).map(|_| ())
    }
    pub fn create(&self, to: &str, f: &Value) -> Res<Value> {
        let name: String = f["name"].as_str().unwrap_or("").trim().chars().take(500).collect();
        if name.is_empty() { return fail(0, "Give the task a name."); }
        let mut b = json!({ "name": name });
        if let Some(d) = f["description"].as_str().filter(|d| !d.is_empty()) { b["markdown_content"] = json!(fits(d, 20_000, "The description")?); }
        if f["me"] != false { b["assignees"] = json!([self.me.parse::<i64>().unwrap_or(0)]); }
        for (k, to) in [("priority", "priority"), ("startMs", "start_date"), ("dueMs", "due_date"), ("estimateMs", "time_estimate")] { let n = num(&f[k]); if n > 0 { b[to] = json!(n); if to.ends_with("_date") { b[format!("{to}_time")] = json!(false); } } }
        let j = self.req("POST", &format!("/list/{to}/task"), Some(b))?;
        let id = text(&j["id"]);
        Ok(json!({ "url": format!("https://app.clickup.com/t/{id}"), "id": id, "name": name }))
    }
    /// Every list I can reach: shared with me, in my spaces, and where my open tasks are. One refusal doesn't lose the rest.
    pub fn lists(&self, fresh: bool) -> Res<Vec<Value>> {
        { let c = LISTS.lock().unwrap(); if !fresh && !c.1.is_empty() && win::now() - c.0 < 6 * 3_600_000 { return Ok(c.1.clone()); } }
        let get = |path: &str| match self.req("GET", path, None) { Ok(j) => Ok(j), Err(e) if e.status == 429 || e.status == 0 => Err(e), Err(_) => Ok(Value::Null) };
        let (mut out, mut seen): (HashMap<String, (String, String)>, HashSet<String>) = Default::default();
        let mut add = |l: &Value, place: &str| { let id = text(&l["id"]); if !id.is_empty() { out.entry(id).or_insert_with(|| (text(&l["name"]), place.into())); } };
        let mut folders: Vec<(String, String)> = Vec::new(); // still to be read
        let j = get(&self.team_path("/shared"))?;
        for l in list(&j["shared"]["lists"]) { add(l, ""); }
        for f in list(&j["shared"]["folders"]) { folders.push((text(&f["id"]), text(&f["name"]))); }
        for s in list(&get(&self.team_path("/space?archived=false"))?["spaces"]) {
            let id = text(&s["id"]);
            for f in list(&get(&format!("/space/{id}/folder?archived=false"))?["folders"]) { seen.insert(text(&f["id"])); for l in list(&f["lists"]) { add(l, &text(&f["name"])); } }
            for l in list(&get(&format!("/space/{id}/list?archived=false"))?["lists"]) { add(l, &text(&s["name"])); }
        }
        for t in list(&get(&self.team_path(&format!("/task?assignees[]={}&subtasks=true&page=0", self.me)))?["tasks"]) {
            let f = if t["folder"]["hidden"] == true { (String::new(), String::new()) } else { (text(&t["folder"]["id"]), text(&t["folder"]["name"])) };
            add(&t["list"], &f.1);
            folders.push(f);
        }
        for (id, name) in folders { if !id.is_empty() && seen.insert(id.clone()) { for l in list(&get(&format!("/folder/{id}/list?archived=false"))?["lists"]) { add(l, &name); } } }
        let mut v: Vec<_> = out.into_iter().collect();
        v.sort_by_key(|l| l.1.0.to_lowercase());
        let v: Vec<Value> = v.into_iter().map(|(id, (name, place))| json!({ "id": id, "name": name, "where": place })).collect();
        if v.is_empty() { return fail(0, "ClickUp gave no clients (lists) for this account."); }
        *LISTS.lock().unwrap() = (win::now(), v.clone());
        Ok(v)
    }
    /// Newest first.
    pub fn comments(&self, id: &str) -> Res<Vec<Value>> {
        let j = self.req("GET", &format!("/task/{id}/comment"), None)?;
        let mut v: Vec<Value> = list(&j["comments"]).iter().map(|c| {
            let who = [&c["user"]["username"], &c["user"]["email"]].iter().map(|w| text(w)).find(|w| !w.is_empty()).unwrap_or("Someone".into());
            let words = Some(text(&c["comment_text"])).filter(|t| !t.is_empty()).unwrap_or_else(|| list(&c["comment"]).iter().map(|x| text(&x["text"])).collect());
            json!({ "who": who, "userId": text(&c["user"]["id"]), "at": num(&c["date"]), "text": words.trim() })
        }).filter(|c| c["text"] != "").collect();
        v.sort_by_key(|c| -num(&c["at"]));
        Ok(v)
    }
    /// ClickUp can't put files in a comment: they go to the task, and the comment lists them.
    pub fn comment(&self, id: &str, words: &str, files: &Value) -> Res<()> {
        fits(words, 5000, "The comment")?; // before any file goes up
        let mut links = Vec::new();
        for f in list(files).iter().take(10) {
            let name: String = f["name"].as_str().unwrap_or("file").chars().map(|c| if c == '"' || c.is_control() { '_' } else { c }).take(120).collect();
            let kind: String = f["type"].as_str().filter(|t| t.contains('/') && t.bytes().all(|b| b.is_ascii_graphic())).unwrap_or("application/octet-stream").into();
            let Some(data) = win::unbase64(f["b64"].as_str().unwrap_or("")) else { return fail(0, &format!("{name} couldn't be read.")) };
            let edge = format!("----tracker{}", win::now());
            let mut b = format!("--{edge}\r\nContent-Disposition: form-data; name=\"attachment\"; filename=\"{name}\"\r\nContent-Type: {kind}\r\n\r\n").into_bytes();
            b.extend(data);
            b.extend(format!("\r\n--{edge}--\r\n").bytes());
            let j = self.send("POST", &format!("/task/{id}/attachment"), &format!("multipart/form-data; boundary={edge}"), &b)?;
            links.push(match text(&j["url"]) { u if u.is_empty() => name, u => format!("{name}: {u}") });
        }
        let files = if links.is_empty() { String::new() } else { format!("Attached: {}", links.join("\n")) };
        let all = [words.trim(), &files].into_iter().filter(|s| !s.is_empty()).collect::<Vec<_>>().join("\n\n");
        if all.is_empty() { return Ok(()); }
        self.req("POST", &format!("/task/{id}/comment"), Some(json!({ "comment_text": all, "notify_all": false }))).map(|_| ())
    }
    pub fn has_comments(&self, id: &str) -> Res<bool> { Ok(!list(&self.req("GET", &format!("/task/{id}/comment"), None)?["comments"]).is_empty()) }
}
