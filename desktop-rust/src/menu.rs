//! The menu of the icon by the clock, and of the strip's arrow: the same lines as the full tracker's.
#[cfg(not(windows))]
use crate::w32::{self, *};
use crate::{auto, page, pet, rules, selfup, strip, win::{self, wide}, work::{self, Act, Job, State}};
use serde_json::{json, Value};
use std::ptr::null;
#[cfg(windows)]
use windows_sys::Win32::{Foundation::*, UI::WindowsAndMessaging::*};

/// Which menu: the strip's arrow, the icon by the clock, or the arrow in the chat and the bigger view.
#[derive(Clone, Copy, PartialEq)]
pub enum Full { Strip, Tray, Page }
#[derive(Clone)]
enum Cmd { None, Do(Act), Auto(Value), Ranky, Strip, Put(&'static str, Value), Big(&'static str), Open(String), Refresh, Login, Connect, Reconnect, Update, Restart, Quit }
/// `id` = place in `cmds` + 1, so a line can never do another line's work.
struct Lines { cmds: Vec<Cmd>, names: Vec<String> }
impl Lines {
    fn add(&mut self, m: HMENU, name: &str, on: Option<bool>, cmd: Cmd) {
        let grey = if matches!(cmd, Cmd::None) { MF_GRAYED } else { 0 };
        self.cmds.push(cmd);
        self.names.push(format!("{}{name}", if on == Some(true) { "[x] " } else { "" }));
        unsafe { AppendMenuW(m, MF_STRING | grey | if on == Some(true) { MF_CHECKED } else { 0 }, self.cmds.len(), wide(&name.replace('&', "&&")).as_ptr()); }
    }
    fn line(&self, m: HMENU) { unsafe { AppendMenuW(m, MF_SEPARATOR, 0, null()); } }
    fn sub(&self, m: HMENU, name: &str) -> HMENU { unsafe { let s = CreatePopupMenu(); AppendMenuW(m, MF_POPUP, s as usize, wide(&name.replace('&', "&&")).as_ptr()); s } }
}
const START: &str = if cfg!(windows) { "Start with Windows" } else if cfg!(target_os = "macos") { "Start with the Mac" } else { "Start with the computer" };
fn short(s: &str) -> String { if s.chars().count() > 60 { s.chars().take(58).collect::<String>() + "…" } else { s.into() } }

fn build(m: HMENU, full: Full) -> Lines {
    let (st, mut l) = (work::state(), Lines { cmds: Vec::new(), names: Vec::new() });
    if st.signed { 
        actions(&mut l, m, &st);
        l.line(m);
        if st.run.is_some() && full != Full::Page { l.add(m, "⤢ Bigger view (note, comments, files)", None, Cmd::Big("task")); }
        if st.run.is_some() && !st.task.url.is_empty() { l.add(m, "Open in ClickUp", None, Cmd::Open(st.task.url.clone())); }
        l.add(m, "＋ New task…", None, Cmd::Big("new"));
        automation(&mut l, m, &st);
    } else {
        l.add(m, "Waiting for the extension to connect ClickUp (keep Chrome open)", None, Cmd::None);
        l.add(m, "Connect ClickUp here, without the extension…", None, Cmd::Connect);
    }
    l.line(m);
    if full != Full::Tray {
        l.add(m, "Refresh now", None, Cmd::Refresh);
        l.add(m, "Show Ranky on the desktop", Some(pet::shown()), Cmd::Ranky);
        return l;
    }
    l.add(m, "Show Ranky on the desktop", Some(pet::shown()), Cmd::Ranky);
    l.add(m, "Show taskbar tracker", Some(!win::is("hiddenByExt", false)), Cmd::Strip);
    let dock = win::is("dock", true);
    l.add(m, "On the taskbar", Some(dock && strip::can_dock()), if strip::can_dock() { Cmd::Put("dock", json!(!dock)) } else { Cmd::None });
    l.add(m, "Refresh now", None, Cmd::Refresh);
    l.line(m);
    let s = l.sub(m, "Size (when it isn't on the taskbar)");
    for (k, name) in [("slim", "Slim strip"), ("normal", "Normal"), ("compact", "Compact")] { l.add(s, name, Some(strip::size() == k), Cmd::Put("size", json!(k))); }
    let s = l.sub(m, "See-through (when not pointed at)");
    let see = win::get("opacity").as_f64().unwrap_or(1.0);
    for v in [1.0, 0.9, 0.8, 0.7, 0.6, 0.5] { l.add(s, &format!("{:.0}%", v * 100.0), Some((see - v).abs() < 0.01), Cmd::Put("opacity", json!(v))); }
    let h = strip::target() / 3_600_000;
    let s = l.sub(m, &format!("Daily target: {}", rules::dur(strip::target())));
    for v in 4..=9 { l.add(s, &format!("{v} hours"), Some(h == v), Cmd::Put("targetHours", json!(v))); }
    l.add(m, START, Some(win::at_login()), Cmd::Login);
    l.add(m, "Update by itself", Some(selfup::on()), Cmd::Put("autoUpdate", json!(!selfup::on())));
    l.add(m, &selfup::line(), None, Cmd::Update);
    l.line(m);
    l.add(m, "Connect ClickUp again (from the extension)", None, Cmd::Reconnect);
    l.add(m, "Restart", None, Cmd::Restart);
    l.add(m, "Quit", None, Cmd::Quit);
    l.add(m, selfup::NAME, None, Cmd::None);
    l
}

fn actions(l: &mut Lines, m: HMENU, st: &State) {
    if !st.busy.is_empty() { l.add(m, &st.busy, None, Cmd::None); return; }
    let mut go = |name: &str, a: Act| l.add(m, name, None, Cmd::Do(a));
    if let Some(r) = &st.run {
        go(&format!("{}  ·  {}", short(&r.name), strip::numbers(st).text()), Act::Nothing);
        go("■ Stop", Act::Stop);
        if st.task.extra {
            if let Some(x) = &st.last { go(&format!("↩ Back to {}", short(&x.1)), Act::Resume); }
        } else {
            go("✓ Done", Act::Done);
            go("✓ Done today (due date set to today)", Act::DoneToday);
            if st.extra.is_some() { go("⇄ Switch to the Extra Task (Meeting)", Act::extra("Meeting")); go("⇄ Switch to the Extra Task", Act::extra("")); }
        }
    } else {
        go(if st.ready { "No timer running" } else { "Reading ClickUp…" }, Act::Nothing);
        for n in &st.nexts { go(&format!("▶ {}", short(&n.1)), Act::Start(n.0.clone())); }
        if st.extra.is_some() { go("▶ Start the Extra Task", Act::extra("")); }
        if let Some(x) = &st.last { go(&format!("▶ Resume {}", short(&x.1)), Act::Resume); }
    }
}

fn automation(l: &mut Lines, m: HMENU, st: &State) {
    let Some(run) = st.run.as_ref().filter(|_| auto::on() && !st.task.extra) else { return };
    let cur = auto::setup(&run.task);
    let (stop, completing) = (cur["mode"] == "stop", cur.is_object() && cur["mode"] != "stop");
    let keep = |k: &str, d: &str| if completing { cur[k].clone() } else { json!(d) };
    let (start, due) = (keep("start", "keep"), keep("due", "today"));
    let make = |mode: &str, w: Value| { let mut v = json!({ "mode": mode }); if mode == "complete" { v["start"] = start.clone(); v["due"] = due.clone(); } for (k, x) in w.as_object().unwrap() { v[k] = x.clone(); } Cmd::Auto(v) };
    l.line(m);
    l.add(m, &format!("⏱ Automation{}", if auto::saving(&run.task) { " - saving (within a minute)" } else { "" }), None, Cmd::None);
    l.add(m, "Off", Some(!cur.is_object()), Cmd::Auto(Value::Null));
    l.add(m, &format!("Auto-complete at its estimate{}", auto::lead()), Some(completing && cur["when"] == "est"), make("complete", json!({ "when": "est" })));
    for mode in ["complete", "stop"] {
        let on = if mode == "stop" { stop } else { completing && cur["when"] != "est" };
        if mode == "stop" && !on && !auto::stops() { continue; } // an older extension would complete the task instead
        let s = l.sub(m, &format!("{}{}{}", if on { "◉ " } else { "" }, if mode == "stop" { "Stop timer at…" } else { "Complete at…" }, if on { format!("  ({})", auto::when(&cur)) } else { String::new() }));
        l.add(s, "When today's time on it reaches", None, Cmd::None);
        for min in [15, 30, 45, 60, 90, 120, 150, 180, 240, 300, 360i64] { let ms = min * 60_000; l.add(s, &format!("    {}", rules::dur(ms)), Some(on && cur["when"] == "after" && cur["ms"].as_i64() == Some(ms)), make(mode, json!({ "when": "after", "ms": ms }))); }
        l.line(s);
        let times = auto::times(win::now());
        l.add(s, if times.is_empty() { "At an exact time today - none left" } else { "At an exact time today" }, None, Cmd::None);
        for ms in times { l.add(s, &format!("    {}", win::clock(ms)), Some(on && cur["when"] == "clock" && cur["atMs"].as_i64() == Some(ms)), make(mode, json!({ "when": "clock", "atMs": ms }))); }
    }
    if completing { dates(l, m, &cur); }
    l.add(m, "Hide Automation here", None, Cmd::Put("cheatAuto", json!(false)));
}
fn dates(l: &mut Lines, m: HMENU, cur: &Value) {
    for (k, name, first) in [("start", "Start date", ["keep", "today"]), ("due", "Due date", ["today", "keep"])] {
        let s = l.sub(m, &format!("    {name}: {}", auto::day(&cur[k])));
        let with = |v: Value| { let mut c = cur.clone(); c[k] = v; Cmd::Auto(c) };
        for v in first { l.add(s, if v == "keep" { "Keep as it is" } else { "Today" }, Some(cur[k] == v), with(json!(v))); }
        l.line(s);
        for i in 1..=14 {
            let d = win::day(win::now(), i, 0);
            l.add(s, &win::weekday_date(d), Some(cur[k].as_i64().is_some_and(|c| c > 0 && win::day(c, 0, 0) == d)), with(json!(d)));
        }
    }
}

pub fn open(hwnd: HWND, full: Full) {
    unsafe {
        let m = CreatePopupMenu();
        let l = build(m, full);
        let mut at = POINT { x: 0, y: 0 };
        GetCursorPos(&mut at);
        if win::hidden() { DestroyMenu(m); return; }
        SetForegroundWindow(hwnd); // else the menu stays open after a click elsewhere
        let n = TrackPopupMenu(m, TPM_RETURNCMD | TPM_RIGHTBUTTON, at.x, at.y, 0, hwnd, null()) as usize;
        DestroyMenu(m);
        run(l.cmds.get(n.wrapping_sub(1)).cloned().unwrap_or(Cmd::None));
    }
}
/// Linux: the icon's own menu, kept ready.
#[cfg(not(windows))]
pub fn tray_lines() -> Vec<w32::Item> {
    unsafe {
        let m = CreatePopupMenu();
        let l = build(m, Full::Tray);
        let v = w32::lines(m);
        DestroyMenu(m);
        TRAY.set(l.cmds);
        v
    }
}
#[cfg(not(windows))]
thread_local! { static TRAY: std::cell::RefCell<Vec<Cmd>> = const { std::cell::RefCell::new(Vec::new()) }; }
#[cfg(not(windows))]
pub fn tray_pick(n: usize) { let c = TRAY.with_borrow(|t| t.get(n.wrapping_sub(1)).cloned()); run(c.unwrap_or(Cmd::None)); }
/// Tests: writes the lines down, then does the n-th (0 = none).
pub fn pick(_: HWND, n: usize) {
    unsafe {
        let m = CreatePopupMenu();
        let l = build(m, Full::Tray);
        DestroyMenu(m);
        if let Some(d) = std::env::var_os("PCM_SHOTS") { let _ = std::fs::write(std::path::PathBuf::from(d).join("menu.json"), json!(l.names).to_string()); }
        run(l.cmds.get(n.wrapping_sub(1)).cloned().unwrap_or(Cmd::None));
    }
}
fn run(c: Cmd) {
    match c {
        Cmd::None | Cmd::Do(Act::Nothing) => return,
        Cmd::Do(a) => work::act(a),
        Cmd::Auto(v) => if let Some(r) = work::state().run { if v.is_object() || auto::setup(&r.task).is_object() { auto::set(&r.task, &r.name, v); } },
        Cmd::Ranky => pet::set_shown(!pet::shown()),
        Cmd::Strip => strip::toggle(),
        Cmd::Put(k, v) => win::put(k, v),
        Cmd::Big(t) => page::open_big(t),
        Cmd::Open(u) => win::open_task(&u),
        Cmd::Refresh => work::send(Job::Refresh),
        Cmd::Login => win::set_at_login(!win::at_login()),
        Cmd::Connect => { page::connect(); return; }
        Cmd::Reconnect => work::send(Job::SignOut),
        Cmd::Update => { selfup::check(); return; }
        Cmd::Restart => { selfup::again(); return; }
        Cmd::Quit => { strip::quit(); return; }
    }
    strip::look();
}
