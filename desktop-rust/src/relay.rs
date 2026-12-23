//! Jobs passed between copies of the extension in several Chrome profiles (the WordPress helper, screenshots):
//! same rules as desktop-tracker/src/main.js. In memory only, nothing is saved.
use crate::{files::txt, win::now};
use serde_json::{json, Map, Value};
use std::sync::Mutex;

const FRESH: i64 = 5 * 60_000;
struct Helper { id: String, at: i64, account: String, wp: bool }
struct Php { id: String, from: String, urls: Vec<String>, at: i64, taken: i64, results: Map<String, Value> }
struct Job { id: String, from: String, kind: String, account: String, params: Value, at: i64, taken: i64, result: Option<Value> }
struct State { helpers: Vec<Helper>, php: Option<Php>, jobs: Vec<Job>, n: u32 }
static ST: Mutex<State> = Mutex::new(State { helpers: Vec::new(), php: None, jobs: Vec::new(), n: 0 });

fn keep(s: &str, max: usize, ok: impl Fn(char) -> bool) -> String { s.chars().filter(|c| ok(*c)).take(max).collect() }
fn account(v: &Value) -> String { keep(&txt(v).trim().to_lowercase(), 120, |c| c.is_ascii_lowercase() || c.is_ascii_digit() || "@._+-".contains(c)) }
fn number(v: &Value) -> String { keep(&txt(v), 12, |c| c.is_ascii_digit() || c == '.') }
fn short(v: &Value, n: usize) -> String { txt(v).chars().take(n).collect() }
fn helpers(s: &State, from: &str, now: i64) -> Vec<Value> {
    s.helpers.iter().filter(|h| now - h.at < 86_400_000).map(|h| json!({ "account": h.account, "wp": h.wp, "at": h.at, "fresh": now - h.at < FRESH, "isYou": h.id == from })).collect()
}

/// None: not one of these requests.
pub fn op(m: &Value) -> Option<Value> {
    let what = m["op"].as_str().unwrap_or("");
    if !what.starts_with("php") && !what.starts_with("job") { return None; }
    let (now, from, id) = (now(), keep(&txt(&m["install"]), 40, |c| c.is_ascii_alphanumeric()), txt(&m["id"]));
    let mut s = ST.lock().unwrap();
    let s = &mut *s;
    if what.starts_with("job") { s.jobs.retain(|j| now - j.at <= 15 * 60_000); }
    s.n += 1;
    let fresh_id = format!("{now:x}x{:x}", s.n);
    Some(match what {
        "phpStatus" => json!({ "ok": true, "helperAt": s.helpers.iter().filter(|h| h.wp).map(|h| h.at).max().unwrap_or(0),
            "helperIsYou": s.helpers.iter().any(|h| h.id == from && h.wp), "helpers": helpers(s, &from, now) }),
        "phpJob" => {
            let web = |u: &String| (u.starts_with("http://") || u.starts_with("https://")) && !u.ends_with("//") && !u.chars().any(char::is_whitespace);
            let urls: Vec<String> = m["urls"].as_array().into_iter().flatten().map(txt).filter(web).take(100).collect();
            if urls.is_empty() { return Some(json!({ "ok": false, "error": "no sites" })); }
            s.php = Some(Php { id: fresh_id.clone(), from, urls, at: now, taken: 0, results: Map::new() });
            json!({ "ok": true, "id": fresh_id })
        }
        "phpTake" => {
            let none = json!({ "ok": true, "job": null });
            if from.is_empty() { return Some(none); }
            let wp = m["wp"] != false; // older helpers don't say: they were WordPress helpers
            s.helpers.retain(|h| now - h.at < 86_400_000);
            let me = Helper { id: from.clone(), at: now, account: account(&m["account"]), wp };
            match s.helpers.iter_mut().find(|h| h.id == from) { Some(h) => *h = me, None => s.helpers.push(me) }
            match &mut s.php {
                // being read: taken again only when its helper has stopped for 15 minutes
                Some(p) if wp && p.from != from && now - p.at <= 3_600_000 && (p.taken == 0 || now - p.taken >= 15 * 60_000) => {
                    p.taken = now;
                    json!({ "ok": true, "job": { "id": p.id, "urls": p.urls.iter().filter(|u| !p.results.contains_key(*u)).collect::<Vec<_>>() } })
                }
                _ => none,
            }
        }
        "phpDone" => {
            let Some(p) = s.php.as_mut().filter(|p| p.id == id) else { return Some(json!({ "ok": false })) };
            for (u, r) in m["results"].as_object().into_iter().flatten().filter(|(_, r)| r.is_object()) {
                if !p.urls.contains(u) { continue; }
                p.results.insert(u.clone(), json!({ "ok": r["ok"] == true, "php": number(&r["php"]), "wp": number(&r["wp"]), "error": short(&r["error"], 120), "reason": short(&r["reason"], 20) }));
            }
            p.taken = now;
            json!({ "ok": true })
        }
        "phpResults" => match s.php.as_ref().filter(|p| p.id == id) {
            Some(p) => json!({ "ok": true, "total": p.urls.len(), "takenAt": p.taken, "results": p.results }),
            None => json!({ "ok": true, "gone": true }),
        },
        "jobPut" => {
            let (kind, account) = (txt(&m["kind"]), account(&m["account"]));
            if !(2..=20).contains(&kind.len()) || !kind.bytes().all(|b| b.is_ascii_lowercase() || b == b'-') || account.is_empty() { return Some(json!({ "ok": false, "error": "bad job" })); }
            if !s.helpers.iter().any(|h| h.id != from && h.account == account && now - h.at < FRESH) { return Some(json!({ "ok": false, "why": "nohelper", "helpers": helpers(s, &from, now) })); }
            s.jobs.push(Job { id: fresh_id.clone(), from, kind, account, params: if m["params"].is_object() { m["params"].clone() } else { json!({}) }, at: now, taken: 0, result: None });
            json!({ "ok": true, "id": fresh_id })
        }
        "jobTake" => {
            let mine = s.helpers.iter().find(|h| h.id == from && !h.account.is_empty()).map(|h| h.account.clone());
            match s.jobs.iter_mut().find(|j| j.result.is_none() && j.from != from && Some(&j.account) == mine.as_ref() && (j.taken == 0 || now - j.taken >= 3 * 60_000)) {
                Some(j) => { j.taken = now; json!({ "ok": true, "job": { "id": j.id, "kind": j.kind, "params": j.params } }) }
                None => json!({ "ok": true, "job": null }),
            }
        }
        "jobDone" => {
            let mine = s.helpers.iter().find(|h| h.id == from).map(|h| h.account.clone());
            match s.jobs.iter_mut().find(|j| j.id == id && Some(&j.account) == mine.as_ref()) {
                Some(j) => { j.result = Some(if m["result"].is_object() { m["result"].clone() } else { json!({ "ok": false }) }); json!({ "ok": true }) }
                None => json!({ "ok": false }),
            }
        }
        "jobGet" => match s.jobs.iter().position(|j| j.id == id && j.from == from) {
            None => json!({ "ok": true, "gone": true }),
            Some(i) if s.jobs[i].result.is_some() => { let j = s.jobs.remove(i); json!({ "ok": true, "done": true, "takenAt": j.taken, "result": j.result }) }
            Some(i) => json!({ "ok": true, "done": false, "takenAt": s.jobs[i].taken, "result": null }),
        },
        _ => json!({ "ok": false, "error": "Unknown request - update the ClickUp Tracker app." }),
    })
}
