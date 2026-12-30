//! What Ranky's chat does by itself while the extension isn't there (Chrome closed, or not installed): the timer and my tasks.
//! No AI: a few fixed sentences. With the extension connected every question goes to it, as before.
use crate::{clickup::Mine, rules, win, work::{Named, State}};
use regex_lite::Regex;
use std::sync::{LazyLock, Mutex};

#[derive(Clone, PartialEq, Debug)]
pub enum Want { Now, List, Stop, Done, Resume, Extra(String), Start(String), Help }

pub const HELP: &str = "The extension isn't connected (Chrome is closed, or it isn't installed), so I can't answer that one. Without it I can still do this:\n• what am I tracking\n• my tasks\n• track 2, or track and a part of the task's name\n• stop, done, resume\n• meeting, or extra and a note\nNew task, comments, dates and estimates are in the tabs above.";
#[cfg(not(any(windows, target_os = "macos")))]
pub const OFF: &str = "I'm not connected to ClickUp yet. Paste your ClickUp API token here. In ClickUp: your avatar › Settings › Apps › API Token.";
#[cfg(any(windows, target_os = "macos"))]
pub const OFF: &str = "I'm not connected to ClickUp yet. Press Connect ClickUp at the top of this chat (or in the menu of my icon by the clock), or paste your ClickUp API token here. In ClickUp: your avatar › Settings › Apps › API Token.";

/// The whole sentence has to fit: "how do I stop it" must not stop anything.
fn re(s: &str) -> Regex { Regex::new(&format!("^(?:please |ok |okay |ranky |hey ranky )?(?:{s})(?: please| now)?$")).unwrap() }
static STOP: LazyLock<Regex> = LazyLock::new(|| re(r"(?:stop|pause)(?: (?:the|my|this))?(?: (?:timer|tracking|task|it|this))?"));
static DONE: LazyLock<Regex> = LazyLock::new(|| re(r"(?:i'm |im |i am )?(?:done|finished)(?: with (?:it|this)(?: task)?)?|(?:complete|finish)(?: (?:it|this|my|the))?(?: task)?|mark (?:it|this)(?: task)?(?: as)? (?:done|complete)"));
static RESUME: LazyLock<Regex> = LazyLock::new(|| re(r"(?:resume|continue)(?: (?:it|the timer|my timer|my task|the last task|last|tracking))?|go back"));
static EXTRA: LazyLock<Regex> = LazyLock::new(|| re(r"(?:start |track |switch to )?(?:the |my |a )?(extra tasks?|extra|meeting)(?: (.{1,200}?))?"));
static START: LazyLock<Regex> = LazyLock::new(|| re(r"(?:start|track|begin|work on|switch to)(?: (.{1,200}?))?"));
static NOW: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\b(?:tracking|running|working on|how am i|how long|how much|status|progress|hours|timer)\b").unwrap());
static LIST: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\b(?:tasks?|next|to ?do|due|today|list|week)\b").unwrap());
static ASKS: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^(?:how (?:do|can|to)|why|can i|where)\b").unwrap());

pub fn parse(q: &str) -> Want {
    let t = crate::pc::plain(q);
    if ASKS.is_match(&t) { return Want::Help; }
    if STOP.is_match(&t) { return Want::Stop; }
    if DONE.is_match(&t) { return Want::Done; }
    if RESUME.is_match(&t) { return Want::Resume; }
    if let Some(c) = EXTRA.captures(&t) {
        let note = c.get(2).map_or("", |m| m.as_str());
        return Want::Extra(if &c[1] == "meeting" { if note.is_empty() { "Meeting".into() } else { format!("Meeting {note}") } } else { note.into() });
    }
    if let Some(c) = START.captures(&t) { return Want::Start(c.get(1).map_or("", |m| m.as_str()).into()); }
    if NOW.is_match(&t) { Want::Now } else if LIST.is_match(&t) { Want::List } else { Want::Help }
}

/// A ClickUp personal token was pasted: it connects, and is never passed on.
pub fn token(q: &str) -> Option<&str> { let t = q.trim(); (t.starts_with("pk_") && t.len() >= 20 && t.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')).then_some(t) }

/// The tasks said last, for "track 2".
static SAID: Mutex<Vec<Named>> = Mutex::new(Vec::new());
pub fn lines(head: &str, l: &[Mine]) -> String {
    let l = &l[..l.len().min(8)];
    *SAID.lock().unwrap() = l.iter().map(|t| (t.id.clone(), t.name.clone())).collect();
    let day0 = win::day(win::now(), 0, 0);
    let due = |d: i64| if d == 0 { "no due date".into() } else if d < day0 { format!("overdue, {}", win::date(d)) } else if d < win::day(day0, 1, 0) { "due today".into() } else { format!("due {}", win::weekday_date(d)) };
    let rows: Vec<String> = l.iter().enumerate().map(|(i, t)| format!("{}. {} ({}{})", i + 1, t.name, due(t.due), if t.client.is_empty() { String::new() } else { format!(", {}", t.client) })).collect();
    format!("{head}\n{}\nSay track 1 to start one.", rows.join("\n"))
}
pub enum Found { One(Named), Many(Vec<Mine>), No }
/// "2" = the second one said last; else every word has to be in its name or its client's.
pub fn find(what: &str, all: &[Mine]) -> Found {
    if let Ok(n) = what.trim_start_matches("number ").parse::<usize>() {
        if n < 100 { return SAID.lock().unwrap().get(n.wrapping_sub(1)).cloned().map_or(Found::No, Found::One); }
    }
    let low = |s: &str| format!(" {} ", crate::pc::plain(s));
    let want = low(what);
    let words: Vec<&str> = want.split_whitespace().filter(|w| !["the", "my", "a", "on", "task", "timer", "tracking", "for"].contains(w)).collect();
    if words.is_empty() { return Found::Many(all.to_vec()); }
    let hit: Vec<Mine> = all.iter().filter(|t| { let n = low(&format!("{} {}", t.name, t.client)); words.iter().all(|w| n.contains(w)) }).cloned().collect();
    // the whole name typed: that one, though another task's name goes on from it
    if let Some(t) = hit.iter().find(|t| low(&t.name) == want) { return Found::One((t.id.clone(), t.name.clone())); }
    match hit.len() { 0 => Found::No, 1 => Found::One((hit[0].id.clone(), hit[0].name.clone())), _ => Found::Many(hit) }
}
pub fn now(st: &State) -> String {
    let n = crate::strip::numbers(st);
    let day = format!("Today: {} of {}.", rules::dur(n.today), rules::dur(n.target));
    match &st.run { Some(r) => format!("You're tracking “{}”: {}. {day}", r.name, n.text()), None => format!("No timer is running. {day} Say my tasks to see what's next.") }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn t(id: &str, name: &str, client: &str) -> Mine { Mine { id: id.into(), name: name.into(), client: client.into(), due: 0 } }
    #[test]
    fn what_is_meant() {
        for (q, w) in [("Stop", Want::Stop), ("please stop the timer", Want::Stop), ("I'm done", Want::Done), ("mark it as done", Want::Done), ("complete this task", Want::Done), ("resume", Want::Resume),
            ("meeting", Want::Extra("Meeting".into())), ("start the extra task", Want::Extra("".into())), ("extra call with Ben", Want::Extra("call with ben".into())),
            ("track 2", Want::Start("2".into())), ("Start redirect rule", Want::Start("redirect rule".into())), ("start timer", Want::Start("timer".into())),
            ("what am I tracking?", Want::Now), ("how am I doing", Want::Now), ("my tasks", Want::List), ("What's next?", Want::List),
            ("how do I stop the timer?", Want::Help), ("is the task done", Want::List), ("don't stop", Want::Help), ("write a poem", Want::Help)] { assert_eq!(parse(q), w, "{q}"); }
    }
    #[test]
    fn which_task() {
        let all = [t("a", "Fix the redirect rule", "Acme"), t("b", "Fix the redirect rule on blog", "Birch"), t("c", "Write the plan", "Acme")];
        assert!(matches!(find("plan", &all), Found::One(n) if n.0 == "c"));
        assert!(matches!(find("fix the redirect rule", &all), Found::One(n) if n.0 == "a"));
        assert!(matches!(find("redirect birch", &all), Found::One(n) if n.0 == "b"));
        assert!(matches!(find("redirect", &all), Found::Many(l) if l.len() == 2));
        assert!(matches!(find("timer", &all), Found::Many(l) if l.len() == 3));
        assert!(matches!(find("unicorn", &all), Found::No));
        assert!(lines("x", &all).contains("3. Write the plan (no due date, Acme)"));
        assert!(matches!(find("3", &all), Found::One(n) if n.0 == "c") && matches!(find("9", &all), Found::No) && matches!(find("0", &all), Found::No));
    }
    #[test]
    fn a_pasted_token() {
        assert!(token(" pk_12345_ABCDEFGHIJKLMNOP ").is_some());
        for q in ["pk_", "pk_short", "what is pk_12345_ABCDEFGHIJKLMNOP", "pk_12345_ABCDEFGH\r\nX: 1 2"] { assert!(token(q).is_none(), "{q}"); }
    }
}
