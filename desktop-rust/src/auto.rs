//! The extension's Automation choices for the running task: shown and changed in the menu, carried out by the extension.
//! Only while the extension says its own tab is on.
use crate::{rules, win};
use serde_json::{json, Value};
use std::{collections::HashMap, sync::{LazyLock, Mutex}};

/// what the extension keeps
static EXT: Mutex<Value> = Mutex::new(Value::Null);
/// picked here, until the extension has it (or 3 minutes)
static WANT: LazyLock<Mutex<HashMap<String, (Value, i64)>>> = LazyLock::new(Default::default);
static CMDS: Mutex<Vec<Value>> = Mutex::new(Vec::new());

pub fn on() -> bool { win::is("cheatAuto", false) && EXT.lock().unwrap()["tab"] == true }
/// "/automation [on|off]" in the comment box; unknown to anyone whose extension doesn't have that tab on.
pub fn command(c: &str) -> Value {
    let c = c.trim().to_lowercase();
    let w: Vec<&str> = c.split_whitespace().collect();
    if EXT.lock().unwrap()["tab"] != true || !matches!(w[..], ["/automation"] | ["/automation", "on" | "off"]) { return json!({ "ok": false, "error": "Unknown command" }); }
    let on = w.last() != Some(&"off");
    win::put("cheatAuto", json!(on));
    json!({ "ok": true, "msg": if on { "Automation is in the ▾ menu ✓" } else { "Automation hidden" } })
}
fn ext_setup(id: &str) -> Value {
    let e = EXT.lock().unwrap();
    let s = &e["setup"][id];
    if s.is_object() { let mut s = s.clone(); if s["mode"].is_null() { s["mode"] = json!("complete"); } return s; }
    if e["ids"].as_array().is_some_and(|i| i.iter().any(|x| x == id)) { json!({ "mode": "complete", "when": "est", "start": "keep", "due": "keep" }) } else { Value::Null }
}
fn key(s: &Value) -> String {
    if !s.is_object() { return String::new(); }
    let stop = s["mode"] == "stop";
    let day = |k: &str| if stop { String::new() } else { s[k].to_string() };
    format!("{}|{}|{}|{}|{}", s["mode"], s["when"], if s["when"] == "clock" { &s["atMs"] } else if s["when"] == "after" { &s["ms"] } else { &Value::Null }, day("start"), day("due"))
}
pub fn heard(m: &Value) {
    if !m["ids"].is_array() { return; }
    *EXT.lock().unwrap() = m.clone();
    let mut w = WANT.lock().unwrap();
    w.retain(|id, (v, at)| key(&ext_setup(id)) != key(v) && win::now() - *at < 180_000);
}
pub fn take() -> Vec<Value> { let mut c = CMDS.lock().unwrap(); let n = c.len().min(20); c.drain(..n).collect() }
pub fn setup(id: &str) -> Value { WANT.lock().unwrap().get(id).map(|w| w.0.clone()).unwrap_or_else(|| ext_setup(id)) }
pub fn saving(id: &str) -> bool { WANT.lock().unwrap().contains_key(id) }
pub fn stops() -> bool { EXT.lock().unwrap()["v"].as_i64().unwrap_or(0) >= 2 }
pub fn lead() -> String {
    let l = EXT.lock().unwrap()["lead"].clone();
    match l["min"].as_f64() { Some(m) if m > 0.0 => format!(" ({m}m early{})", if l["vary"].as_bool().unwrap_or(false) { ", varied" } else { "" }), _ => String::new() }
}
/// null = off
pub fn set(id: &str, name: &str, next: Value) {
    let mut c = json!({ "type": "autoComplete", "taskId": id, "name": name.chars().take(200).collect::<String>(), "on": next.is_object() });
    if let Some(o) = next.as_object() { for (k, v) in o { c[k] = v.clone(); } }
    WANT.lock().unwrap().insert(id.into(), (next, win::now()));
    CMDS.lock().unwrap().push(c);
}
pub fn when(s: &Value) -> String {
    match s["when"].as_str() {
        Some("clock") => format!("at {}", win::clock(s["atMs"].as_i64().unwrap_or(0))),
        Some("after") => format!("after {}{}", rules::dur(s["ms"].as_i64().unwrap_or(0)), match s["scope"].as_str() { Some("total") => " in all", Some("mine") => " of your time", _ => " today" }),
        _ => "at its estimate".into(),
    }
}
pub fn day(v: &Value) -> String { if v == "today" { "today".into() } else if let Some(ms) = v.as_i64().filter(|m| *m > 0) { win::weekday_date(ms) } else { "keep as it is".into() } }
/// For the hover card.
pub fn summary(id: &str) -> String {
    let s = if on() { setup(id) } else { Value::Null };
    if !s.is_object() { return String::new(); }
    format!("{} {}", if s["mode"] == "stop" { "stops" } else { "auto" }, when(&s))
}
/// Today's half-hours still ahead, up to 9 PM.
pub fn times(now: i64) -> Vec<i64> {
    let l = win::local(now + 1_800_000);
    let up = if l.wMinute <= 30 { 30 - l.wMinute as i64 } else { 60 - l.wMinute as i64 };
    let first = now + 1_800_000 + up * 60_000 - (l.wSecond as i64) * 1000 - l.wMilliseconds as i64;
    (0..48).map(|i| first + i * 1_800_000).take_while(|t| win::local(*t).wDay == win::local(now).wDay && win::local(*t).wHour < 21).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_choice_waits_until_the_extension_has_it() {
        heard(&json!({ "ids": ["t1"], "setup": {}, "tab": true, "v": 2 }));
        assert_eq!(setup("t1")["when"], "est");
        let c = json!({ "mode": "stop", "when": "after", "ms": 1_800_000 });
        set("t1", "Fake", c.clone());
        assert!(saving("t1") && setup("t1") == c && take()[0]["on"] == true);
        heard(&json!({ "ids": ["t1"], "setup": {}, "tab": true }));
        assert!(saving("t1"));
        heard(&json!({ "ids": ["t1"], "setup": { "t1": { "mode": "stop", "when": "after", "ms": 1_800_000, "scope": "today", "start": "keep", "due": "keep" } }, "tab": true }));
        assert!(!saving("t1"));
        for t in times(win::now()) { assert!(matches!(win::local(t).wMinute, 0 | 30) && t >= win::now() + 1_735_000); } // in minute :00 / :30 the first one is up to a minute nearer
    }
}
