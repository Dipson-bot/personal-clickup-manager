//! PC commands with a condition: "once my downloads are done, close everything and shut down my PC".
//! The extension understands the sentence (lib-pcplan.js) and sends { acts, when, plus }. It is checked again here, repeated
//! in fixed words, and only after a "yes" watched for. Then 15 s to change your mind. The same as desktop-tracker/src/pcplan.js.
//! Not kept over a restart of this app.
use crate::{clickup::{self, ClickUp}, pc::{self, Act, Cmd}, pet, rules, win, work};
use regex_lite::Regex;
use serde_json::Value;
use std::{sync::{atomic::{AtomicU64, Ordering}, LazyLock, Mutex}, time::Duration};

const MIN: i64 = 60_000;
const UNSURE: &str = "I'm not sure what you want me to do there, so I've set nothing.";
#[derive(Clone, PartialEq, Debug)]
enum When { Now, Time(i64), Timer, /** id, name */ Task(String, String), Download, Closed(String), /** the version out now */ Release(String) }
#[derive(Clone, PartialEq, Debug)]
struct Plan { acts: Vec<Cmd>, when: When, plus: i64 }
#[derive(Clone, PartialEq, Debug)]
struct On { n: u64, plan: Plan, at: i64, /** counting down to */ due: i64 }
static ASKED: Mutex<Option<(Plan, i64)>> = Mutex::new(None);
static ON: Mutex<Option<On>> = Mutex::new(None);
static NEXT: AtomicU64 = AtomicU64::new(0);

fn re(s: &str) -> Regex { Regex::new(s).unwrap() }
static LATER: LazyLock<Regex> = LazyLock::new(|| re(r"\b(once|when|whenever|after|before|until|till|unless|if|as soon as|later|tonight|tomorrow|then|and|don't|dont|do not|never)\b|\b(in|at|by) (\d|an?\b|half|noon|midnight|one|two|three|four|five|six|ten|fifteen|twenty|thirty)"));
static CALL_OFF: LazyLock<Regex> = LazyLock::new(|| re(r"\b(cancel|stop|call off|forget|undo|drop)\b.*\b(plan|shut ?down|shutting down|restart|reboot|sign(ing)? out|lock|sleep|closing|pc|computer|laptop)\b|\b(don't|dont|do not)\b.*\b(shut|turn|power|switch|restart|reboot|sign|log|lock|sleep|close|pc|computer)\b"));
static NAME: LazyLock<Regex> = LazyLock::new(|| re(r"^[a-z0-9][a-z0-9 .+-]{1,39}$"));
/// A sentence with a condition, or with more than one command, is never a plain command (pc.rs would do it at once).
pub fn later(plain: &str) -> bool { LATER.is_match(plain) }

fn act(s: &str) -> Option<Act> {
    use Act::*;
    Some(match s { "shutdown" => Shutdown, "restart" => Restart, "signout" => SignOut, "lock" => Lock, "sleep" => Sleep, "closeall" => CloseAll, "unmute" => Unmute, "mute" => Mute, "volup" => VolUp, "voldown" => VolDown, "open" => Open, _ => return None })
}
/// Only what is on the fixed lists.
fn clean(v: &Value, now: i64) -> Option<Plan> {
    let list = v["acts"].as_array().filter(|l| (1..=4).contains(&l.len()))?;
    let mut acts = Vec::new();
    for (i, a) in list.iter().enumerate() {
        let act = act(a["act"].as_str()?)?;
        let arg = if act == Act::Open { a["arg"].as_str().filter(|s| NAME.is_match(s))?.to_string() } else { String::new() };
        if act.counts() && i + 1 < list.len() { return None; } // those end everything: only last
        acts.push(Cmd { act, arg });
    }
    let plus = v["plus"].as_f64().unwrap_or(0.0).round() as i64;
    if !(0..=240).contains(&plus) { return None; }
    let w = &v["when"];
    let when = match w["k"].as_str()? {
        "now" => When::Now,
        "time" => When::Time(w["at"].as_f64().map(|f| f as i64).filter(|at| *at > now - MIN && *at <= now + 1441 * MIN)?),
        "timer" => When::Timer,
        "task" => When::Task(String::new(), String::new()),
        "download" => When::Download,
        "closed" => When::Closed(w["app"].as_str().filter(|s| s.len() <= 30 && NAME.is_match(s))?.into()),
        "release" => When::Release(String::new()),
        _ => return None,
    };
    Some(Plan { acts, when, plus })
}
fn cap(s: &str) -> String { let mut c = s.chars(); c.next().map_or(String::new(), |f| f.to_uppercase().chain(c).collect()) }
impl Plan {
    fn risky(&self) -> bool { self.acts.iter().any(|a| a.act.risky()) }
    fn what(&self) -> String { self.acts.iter().map(|a| if a.act == Act::Open { format!("open {}", a.arg) } else { a.act.what().into() }).collect::<Vec<_>>().join(", then ") }
    fn once(&self, now: i64) -> String {
        let e = match &self.when {
            When::Now => return String::new(),
            When::Time(at) => return format!("at {}{}", win::clock(*at), if win::day(*at, 0, 0) == win::day(now, 0, 0) { "" } else { " tomorrow" }),
            When::Timer => "your timer stops".into(),
            When::Task(_, name) => format!("\u{201c}{name}\u{201d} is completed"),
            When::Download => "no download is running any more".into(),
            When::Closed(app) => format!("{app} is closed"),
            When::Release(_) => "a new version of the extension is out".to_string(),
        };
        if self.plus > 0 { format!("{} minute{} after {e}", self.plus, if self.plus == 1 { "" } else { "s" }) } else { format!("once {e}") }
    }
    fn says(&self, now: i64) -> String { let w = self.once(now); if w.is_empty() { format!("I'll {}.", self.what()) } else { format!("{}, I'll {}.", cap(&w), self.what()) } }
    /// How often it is looked at, and how long it has to hold (ms).
    fn pace(&self) -> (i64, i64) { match self.when { When::Now => (0, 0), When::Time(_) => (5_000, 0), When::Timer => (5_000, MIN), When::Task(..) => (MIN, 0), When::Download => (10_000, 30_000), When::Closed(_) => (20_000, 20_000), When::Release(_) => (3 * MIN, 5 * MIN) } }
    /// None = not known just now.
    fn met(&self) -> Option<bool> {
        match &self.when {
            When::Now => Some(true),
            When::Time(at) => Some(win::now() >= *at),
            When::Timer => running().map(|r| r.is_none()),
            When::Task(id, _) => ClickUp::new(&win::token()?).task(id, true).ok().map(|t| rules::is_done(&t.status)),
            When::Download => parts().map(|n| n == 0),
            When::Closed(app) => pc::has_window(app).map(|o| !o),
            When::Release(base) => latest().map(|v| v != *base),
        }
    }
}

// ---------- what this computer and ClickUp say ----------
/// None = not known just now.
fn running() -> Option<Option<(String, String)>> {
    let s = work::state();
    (s.signed && s.ready && s.error.is_empty()).then(|| s.run.map(|r| (r.task, r.name.chars().take(120).collect())))
}
/// Files a browser is still writing; one left behind for more than a day isn't running.
fn parts() -> Option<usize> {
    let dir = if win::hidden() { std::env::var_os("PCM_SHOTS").map(|d| std::path::PathBuf::from(d).join("Downloads"))? } else { win::downloads() };
    Some(std::fs::read_dir(dir).ok()?.flatten().filter(|f| {
        let n = f.file_name().to_string_lossy().to_lowercase();
        [".crdownload", ".part", ".partial", ".download", ".opdownload"].iter().any(|e| n.ends_with(e)) && f.metadata().and_then(|m| m.modified()).is_ok_and(|t| t.elapsed().map_or(true, |a| a.as_secs() < 86_400))
    }).count())
}
fn latest() -> Option<String> {
    let (_, b) = clickup::download("https://raw.githubusercontent.com/Dipson-bot/personal-clickup-manager/main/update-policy.json", None, 2 << 20).filter(|(s, _)| *s == 200)?;
    let v: Value = serde_json::from_slice(&b).ok()?;
    v["latest"].as_str().filter(|s| (3..=12).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_digit() || b == b'.')).map(String::from)
}

// ---------- the talk ----------
/// What the extension understood -> what he answers. Looks things up: not on the window's thread.
pub fn offer(v: &Value) -> String {
    let Some(mut p) = clean(v, win::now()) else { return UNSURE.into() };
    if p.when == When::Now && !p.risky() { return p.acts.iter().map(|a| pc::exec(a).1).collect::<Vec<_>>().join(" "); }
    match &mut p.when {
        w @ (When::Timer | When::Task(..)) => match running() {
            None => return "I can't see your timer just now, so I've set nothing. Try again in a moment.".into(),
            Some(None) => return "No timer is running, so there's nothing to wait for. I've set nothing.".into(),
            Some(Some((id, name))) => if *w != When::Timer { *w = When::Task(id, name) },
        },
        When::Download if parts().unwrap_or(0) == 0 => return "I don't see a download running in your Downloads folder, so I've set nothing.".into(),
        When::Closed(app) if pc::has_window(app) != Some(true) => return format!("I don't see {app} open, so I've set nothing."),
        When::Release(base) => match latest() { Some(v) => *base = v, None => return "I can't check for a new version just now, so I've set nothing. Try again in a moment.".into() },
        _ => {}
    }
    let now = win::now();
    let last = p.acts.last().map_or(Act::Mute, |a| a.act);
    if last.counts() { pc::permission(); }
    let s = format!("{}{}{} Say or type yes to {}", p.says(now), pc::warning(last), if ON.lock().unwrap().is_some() { " This replaces the plan you have now." } else { "" }, if p.when == When::Now { "confirm." } else { "set it." });
    *ASKED.lock().unwrap() = Some((p, now));
    s
}
/// The answer to a question, or a word that calls the plan off. `t` = pc::plain's words. None = not about a plan.
pub fn take(t: &str, now: i64) -> Option<String> {
    let was = ASKED.lock().unwrap().take();
    let mut on = ON.lock().unwrap();
    if on.as_ref().is_some_and(|o| o.due > 0 && pc::halts(t) || was.is_none() && CALL_OFF.is_match(t)) { *on = None; return Some("Okay, cancelled.".into()); }
    let (p, _) = was.filter(|a| now - a.1 < 2 * MIN)?;
    if pc::no(t) { return Some("Okay, I won't.".into()); }
    if !pc::yes(t) { return None; }
    let n = NEXT.fetch_add(1, Ordering::Relaxed) + 1;
    let said = if p.when == When::Now { "Okay. You can still stop me for 15 seconds." } else { "Okay, it's set. Say \"cancel the plan\" to call it off (hiding me does too)." };
    *on = Some(On { n, plan: p.clone(), at: now, due: 0 });
    std::thread::spawn(move || watch(n, p, now));
    Some(said.into())
}
pub fn cancel() { *ASKED.lock().unwrap() = None; *ON.lock().unwrap() = None; }
/// For the menu.
pub fn label() -> Option<String> { ON.lock().unwrap().as_ref().map(|o| format!("{} {}", o.plan.what(), if o.due > 0 { "(now)".into() } else { o.plan.once(win::now()) })) }

/// Tests: a minute and the looking take less time.
fn quick(ms: i64) -> i64 { if win::hidden() { ms / 100 } else { ms } }
/// This very plan is still wanted: not called off, commands still allowed, Ranky still there to be told.
fn wanted(n: u64) -> bool {
    let mut on = ON.lock().unwrap();
    if on.as_ref().is_none_or(|o| o.n != n) { return false; }
    if !win::is("pcCmds", false) || !pet::shown() { *on = None; return false; }
    true
}
fn nap(ms: i64) { std::thread::sleep(Duration::from_millis(ms.max(0) as u64)); }
fn watch(n: u64, p: Plan, from: i64) {
    let drop = |s: String| { if wanted(n) { *ON.lock().unwrap() = None; pet::insist(&s); } };
    let (every, hold) = p.pace();
    let mut since = 0;
    loop {
        if !wanted(n) { return; }
        if !matches!(p.when, When::Time(_)) && win::now() - from > 720 * MIN { return drop(format!("I've waited 12 hours, so I've called this off: {}.", p.what())); }
        match p.met() {
            Some(false) => since = 0,
            Some(true) => {
                if let When::Time(at) = p.when { if win::now() - at > 10 * MIN { return drop(format!("The computer was asleep at {}, so I've called this off: {}.", win::clock(at), p.what())); } }
                if since == 0 { since = win::now(); }
                if win::now() - since >= quick(hold + p.plus * MIN) { break; }
            }
            None => {}
        }
        nap(quick(every));
    }
    while p.risky() {
        if !wanted(n) { return; }
        let all = pc::seconds();
        let due = win::now() + all;
        if let Some(o) = ON.lock().unwrap().as_mut() { o.due = due; }
        for s in ["15 seconds", "a few seconds"] {
            pet::insist(&format!("{} in {s}. Tell me to stop, or right-click me, to cancel.", cap(&p.what())));
            nap(all / 2);
            if !wanted(n) { return; }
        }
        if win::now() - due < 30_000 { break; } // else the computer slept in between: count again
    }
    for (i, a) in p.acts.iter().enumerate() {
        if !wanted(n) { return; }
        let (ok, s) = pc::exec(a);
        if !ok || !a.act.risky() { pet::insist(&s); }
        if i + 1 < p.acts.len() { nap(quick(if a.act == Act::CloseAll { 10_000 } else { 1_000 })); } // the apps close first
    }
    let mut on = ON.lock().unwrap();
    if on.as_ref().is_some_and(|o| o.n == n) { *on = None; }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    const NOW: i64 = 1_800_000_000_000;
    fn plan(acts: &[&str], when: Value, plus: i64) -> Option<Plan> { clean(&json!({ "acts": acts.iter().map(|a| { let (a, b) = a.split_once(':').unwrap_or((a, "")); json!({ "act": a, "arg": b }) }).collect::<Vec<_>>(), "when": when, "plus": plus }), NOW) }
    #[test]
    fn only_what_is_on_the_lists() {
        let k = |k: &str| json!({ "k": k });
        assert_eq!(plan(&["closeall", "shutdown"], k("release"), 0).unwrap().says(NOW), "Once a new version of the extension is out, I'll close all your apps, then shut down the computer.");
        assert_eq!(plan(&["lock"], k("timer"), 10).unwrap().says(NOW), "10 minutes after your timer stops, I'll lock the computer.");
        assert!(plan(&["lock"], json!({ "k": "time", "at": NOW + MIN }), 0).unwrap().says(NOW).starts_with("At "));
        assert_eq!(plan(&["open:youtube", "mute"], k("now"), 0).unwrap().says(NOW), "I'll open youtube, then mute the sound.");
        for (a, w, p) in [(vec![], k("now"), 0), (vec!["format"], k("now"), 0), (vec!["open:a & b"], k("now"), 0), (vec!["shutdown", "closeall"], k("now"), 0), (vec!["lock"], k("soon"), 0), (vec!["lock"], k("timer"), 999), (vec!["lock"], k("time"), 0),
            (vec!["lock"], json!({ "k": "time", "at": NOW + 3000 * MIN }), 0), (vec!["lock"], json!({ "k": "time", "at": NOW - 10 * MIN }), 0), (vec!["lock"], json!({ "k": "closed", "app": "a;b" }), 0), (vec!["lock"; 5], k("now"), 0)] {
            assert_eq!(plan(&a, w.clone(), p), None, "{a:?} {w}");
        }
        assert_eq!(offer(&json!("x")), UNSURE);
    }
    #[test]
    fn a_condition_is_never_now() {
        for q in ["shut down my pc when my timer stops", "close everything and shut down my pc", "don't shut down my pc", "lock in 5 minutes", "restart at 6"] { assert!(later(q), "{q}"); }
        for q in ["shut down my pc", "lock my computer", "open youtube", "turn it up", "mute", "restart now"] { assert!(!later(q), "{q}"); }
        for q in ["cancel the plan", "don't shut down my pc", "stop the shutdown"] { assert!(CALL_OFF.is_match(q), "{q}"); }
        for q in ["stop my timer", "no", "cancel", "how do i share my screen"] { assert!(!CALL_OFF.is_match(q), "{q}"); }
    }
}
