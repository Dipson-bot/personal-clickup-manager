//! The taskbar timer: one line on the taskbar (or floating), and a card above it while the pointer is there.
//! Its window is also the one Windows tells about the icon by the clock.
#[cfg(not(windows))]
use crate::w32::{self, *};
#[cfg(windows)]
use crate::win::wide;
use crate::{auto, page, draw::{self, at, Mood, Panel, Side}, menu, pet, pill, rules::{self, Now}, win, work::{self, Act, State}};
use serde_json::{json, Value};
use std::{cell::RefCell, ptr::null_mut, sync::atomic::{AtomicIsize, Ordering}};
#[cfg(windows)]
use windows_sys::{core::BOOL, Win32::{
    Foundation::*, Graphics::Gdi::*,
    UI::{Accessibility::*, HiDpi::*, Input::KeyboardAndMouse::*, Shell::*, WindowsAndMessaging::*},
}};

/// something changed: look again
const WM_LOOK: u32 = WM_APP + 1;
#[cfg(windows)]
const WM_TRAY: u32 = WM_APP + 2;
/// tests: choose the menu's n-th line
const WM_PICK: u32 = WM_APP + 9;
const T_TICK: usize = 1;
const T_TOP: usize = 2;
const T_HOVER: usize = 3;
const W: f32 = 300.0;
static HOST: AtomicIsize = AtomicIsize::new(0);

#[derive(Clone, Debug, PartialEq)]
pub enum Hit { Do(Act), Menu, Ranky, Open(String), Cal(bool), CalNav(i32), CalPick(i64), CalClear, Big }

#[derive(Default)]
struct Strip {
    card: isize,
    /// the strip's place on the screen, its scaling, on the taskbar or floating
    r: RECT,
    k: f32,
    docked: bool,
    panel: Option<Panel>,
    top: Option<Panel>,
    hot: (Option<usize>, Option<usize>),
    hover: bool,
    /// the card: opened (and closed) by a press on the strip, closed when the pointer leaves
    open: bool,
    /// the calendar: start date (else due date), months from now
    cal: Option<(bool, i32)>,
    drag: Option<(POINT, RECT, bool)>,
    tip: String,
    seen: bool,
}
thread_local! { static S: RefCell<Strip> = RefCell::new(Strip::default()); }

/// From any thread.
pub fn look() { let h = HOST.load(Ordering::Relaxed); if h != 0 { unsafe { PostMessageW(h as HWND, WM_LOOK, 0, 0); } } }
fn host() -> HWND { HOST.load(Ordering::Relaxed) as HWND }
/// Where it is (or would be), its top, that screen's free part, its scaling.
pub fn spot() -> (RECT, i32, RECT, f32) { let (r, k, _) = place(); (r, r.top, screen_at(POINT { x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 }).work, k) }
pub fn wanted() -> bool { work::state().signed && !win::is("hiddenByExt", false) }
pub fn toggle() { win::put("hiddenByExt", json!(!win::is("hiddenByExt", false))); look(); }

// ---------- where ----------
struct Screen { name: String, all: RECT, work: RECT, k: f32, main: bool }
#[cfg(not(windows))]
fn screen(s: w32::Screen) -> Screen { Screen { name: s.name, all: s.all, work: s.work, k: w32::scale(), main: s.main } }
#[cfg(not(windows))]
fn screens() -> Vec<Screen> { w32::screens().into_iter().map(screen).collect() }
#[cfg(not(windows))]
fn screen_at(p: POINT) -> Screen { screen(w32::screen_at(p)) }
#[cfg(windows)]
fn screen(m: HMONITOR) -> Screen {
    unsafe {
        let mut i: MONITORINFOEXW = std::mem::zeroed();
        i.monitorInfo.cbSize = size_of::<MONITORINFOEXW>() as u32;
        GetMonitorInfoW(m, &mut i as *mut _ as *mut MONITORINFO);
        let (mut x, mut y) = (96, 96);
        GetDpiForMonitor(m, MDT_EFFECTIVE_DPI, &mut x, &mut y);
        Screen { name: String::from_utf16_lossy(&i.szDevice).trim_end_matches('\0').into(), all: i.monitorInfo.rcMonitor, work: i.monitorInfo.rcWork, k: x as f32 / 96.0, main: i.monitorInfo.dwFlags & MONITORINFOF_PRIMARY != 0 }
    }
}
#[cfg(windows)]
fn screens() -> Vec<Screen> {
    unsafe extern "system" fn one(m: HMONITOR, _: HDC, _: *mut RECT, l: LPARAM) -> BOOL { (*(l as *mut Vec<Screen>)).push(screen(m)); 1 }
    let mut v: Vec<Screen> = Vec::new();
    unsafe { EnumDisplayMonitors(null_mut(), std::ptr::null(), Some(one), &mut v as *mut _ as LPARAM); }
    v
}
#[cfg(windows)]
fn screen_at(p: POINT) -> Screen { screen(unsafe { MonitorFromPoint(p, MONITOR_DEFAULTTONEAREST) }) }
impl Screen {
    /// The part outside the work area at the bottom or top. None: hidden by itself, or on a side.
    fn taskbar(&self) -> Option<RECT> {
        if !cfg!(windows) { return None; } // the Dock and Linux' panels are full of their own things: it floats there
        let (a, w) = (self.all, self.work);
        if w.bottom < a.bottom { Some(RECT { top: w.bottom, ..a }) } else if w.top > a.top { Some(RECT { bottom: w.top, ..a }) } else { None }
    }
}
fn dock_screen() -> Option<Screen> {
    let mut v: Vec<Screen> = screens().into_iter().filter(|s| s.taskbar().is_some()).collect();
    let name = win::get("dockScreen");
    let i = v.iter().position(|s| name == s.name.as_str()).or_else(|| v.iter().position(|s| s.main))?;
    Some(v.swap_remove(i))
}
pub fn can_dock() -> bool { dock_screen().is_some() }
pub fn size() -> &'static str { match win::get("size").as_str() { Some("slim") => "slim", Some("compact") => "compact", _ => "normal" } }
fn docked_at(s: &Screen, x: Option<i32>) -> RECT {
    let t = s.taskbar().unwrap();
    let (w, h) = ((W * s.k).round() as i32, ((((t.bottom - t.top) as f32 / s.k) - 6.0).clamp(26.0, 48.0) * s.k).round() as i32);
    let x = x.unwrap_or(t.left + (win::get("dockX").as_f64().unwrap_or(170.0) as f32 * s.k) as i32).min(t.right - w).max(t.left);
    let y = t.top + (t.bottom - t.top - h) / 2;
    RECT { left: x, top: y, right: x + w, bottom: y + h }
}
fn place() -> (RECT, f32, bool) {
    if win::is("dock", true) { if let Some(s) = dock_screen() { return (docked_at(&s, None), s.k, true); } }
    let saved = win::get("floatAt");
    let p = saved["x"].as_i64().zip(saved["y"].as_i64()).map(|(x, y)| POINT { x: x as i32, y: y as i32 });
    let s = screen_at(p.unwrap_or(POINT { x: 0, y: 0 }));
    let (w, h) = ((W * s.k).round() as i32, (match size() { "slim" => 46.0, "compact" => 60.0, _ => 78.0 } * s.k).round() as i32);
    let p = p.unwrap_or(POINT { x: s.work.right - w - 16, y: s.work.bottom - h - 16 });
    let (x, y) = (p.x.min(s.work.right - w).max(s.work.left), p.y.min(s.work.bottom - h).max(s.work.top));
    (RECT { left: x, top: y, right: x + w, bottom: y + h }, s.k, false)
}

// ---------- what ----------
pub fn target() -> i64 { (win::get("targetHours").as_f64().filter(|h| *h > 0.0).unwrap_or(7.0) * 3_600_000.0) as i64 }
pub fn numbers(st: &State) -> Now { rules::numbers(&st.task, st.run.as_ref().map_or(0, |r| r.start), st.today_closed, target(), win::now()) }
fn today_text(n: &Now) -> String { format!("Today {}/{}", rules::dur(n.today), rules::dur(n.target)) }
fn next(st: &State) -> Option<(Hit, String)> {
    st.last.as_ref().map(|l| (Hit::Do(Act::Resume), l.1.clone())).or_else(|| st.nexts.first().map(|n| (Hit::Do(Act::Start(n.0.clone())), n.1.clone())))
}

fn strip_panel(st: &State, docked: bool, h: f32, hot: Option<usize>) -> Panel {
    let t = draw::theme();
    let n = numbers(st);
    let mut p = Panel::new(W, h, 8.0, hot);
    let color = pet::color();
    let slim = docked || size() == "slim";
    let mid = h / 2.0;
    let fs = if slim { 24.0 } else if size() == "compact" { 40.0 } else { 50.0 };
    let running = st.run.is_some();
    let part = if slim { (n.share > 0).then(|| n.task_today as f32 / n.share as f32) } else { (n.est > 0).then(|| n.tracked as f32 / n.est as f32) };
    // past its estimate with nothing left for today: an angry face, not the "no estimate" one
    let part = if n.over { Some((n.tracked as f32 / n.est as f32).max(1.08)) } else { part };
    p.raw(&draw::face(7.0, mid - fs / 2.0, fs, &color, if running { Mood::Part(part) } else { Mood::Sleep }));
    p.spot(at(4.0, 0.0, fs + 6.0, h), Hit::Ranky, "Ranky: click to let it out on your desktop, or call it back");
    let left = fs + 14.0;
    let button = |p: &mut Panel, i: f32, label: &str, c: u32, hit: Hit, hint: &str| p.button(at(W - 8.0 - 26.0 * (i + 1.0) - 4.0 * i + 1.0, mid - 11.0, 26.0, 22.0), label, 12.0, c, hit, hint);
    let mut b = 0.0;
    if running {
        if !st.task.extra { button(&mut p, b, "✓", t.green, Hit::Do(Act::DoneToday), "Done: stops the timer, sets the due date to today, completes the task"); b += 1.0; }
        else if let Some(l) = &st.last { button(&mut p, b, "↩", t.text, Hit::Do(Act::Resume), &format!("Back to {}", l.1)); b += 1.0; }
        button(&mut p, b, "■", t.text, Hit::Do(Act::Stop), "Stop the timer"); b += 1.0;
    } else {
        button(&mut p, b, "▾", t.text, Hit::Menu, "More"); b += 1.0;
        if let Some((hit, name)) = next(st) { button(&mut p, b, "▶", t.green, hit, &format!("Start: {name}")); b += 1.0; }
    }
    let room = at(left, 0.0, W - left - 8.0 - 30.0 * b, h);
    if !st.busy.is_empty() { p.text(room, &st.busy, 12.0, true, t.muted, Side::Left); return p; }
    if !st.ready { p.text(room, if st.error.is_empty() { "Reading ClickUp…" } else { &st.error }, 12.0, false, t.muted, Side::Left); return p; }
    if !slim {
        let (a, c) = if !running { (today_text(&n), t.muted) } else { (n.text(), if n.over { t.red } else { t.text }) };
        let y = mid - 19.0;
        if running {
            p.fill(at(left, y + 6.0, room.w - 96.0, 7.0), 1.0, 3.5, t.track, 1.0);
            p.fill(at(left, y + 6.0, room.w - 96.0, 7.0), part.unwrap_or(1.0), 3.5, part.map_or(t.blue, |v| if v > 1.07 { t.red } else if v >= 0.8 { t.green } else { t.blue }), if part.is_some() { 1.0 } else { 0.35 });
            p.text(at(left + room.w - 92.0, y, 92.0, 19.0), &a, 12.0, true, c, Side::Right);
            p.text(at(left, y + 19.0, room.w, 19.0), &format!("{} · {}", draw::mood(&n), today_text(&n)), 11.0, false, t.muted, Side::Left);
        } else {
            p.text(at(left, y, room.w, 19.0), "No timer running", 12.5, true, t.amber, Side::Left);
            p.text(at(left, y + 19.0, room.w, 19.0), &a, 11.5, false, c, Side::Left);
        }
        return p;
    }
    if !running { p.text(room, &today_text(&n), 12.0, false, t.muted, Side::Left); return p; }
    let room = news(&mut p, room, st.news);
    let day = n.today as f32 / n.target.max(1) as f32;
    let words = if n.over { format!("+{} over", rules::short(n.tracked - n.est)) } else if n.share > 0 { format!("{}/{}", rules::short(n.task_today), rules::short(n.share)) } else { rules::short(n.task_today) };
    let task = if n.over { (1.0, t.red) } else { part.map_or((1.0, t.blue), |v| (v, rules::colour(v, false))) };
    draw::strip_style(&mut p, at(room.x, 1.0, room.w - 2.0, h - 2.0), win::get("stripStyle").as_str().unwrap_or("B"), (task.0, task.1, &words), (day, rules::colour(day, true), &format!("{}/{}", rules::short(n.today), rules::short(n.target))), n.over);
    p
}

/// "3 new comments", in front of the numbers.
fn news(p: &mut Panel, r: draw::Box4, n: usize) -> draw::Box4 {
    if n == 0 { return r; }
    let b = at(r.x, r.y + r.h / 2.0 - 8.0, 17.0, 16.0);
    p.shape(b, 8.0, 0xef4444, None);
    p.text(b, &if n > 9 { "9+".into() } else { n.to_string() }, 10.0, true, 0xffffff, Side::Mid);
    p.spot(b, Hit::Big, &format!("{n} new comment{} on this task: click to read", if n == 1 { "" } else { "s" }));
    at(r.x + 21.0, r.y, r.w - 21.0, r.h)
}
fn card_panel(st: &State, cal: Option<(bool, i32)>, hint: &str, hot: Option<usize>) -> Panel {
    let t = draw::theme();
    let cal = cal.filter(|_| st.run.is_some() && !st.task.extra);
    let nexts = if st.run.is_some() { 0 } else { st.nexts.len().min(2) };
    let grid = cal.map(|c| Month::of(c.1));
    let h = 78.0 + nexts as f32 * 27.0 + grid.as_ref().map_or(0.0, |g| 74.0 + g.rows() as f32 * 24.0);
    let mut p = Panel::new(W, h, 10.0, hot);
    let (l, w) = (10.0, W - 20.0);
    let line = |p: &mut Panel, y: f32, usual: &str| {
        let (s, c) = if !st.busy.is_empty() { (st.busy.as_str(), t.muted) } else if !hint.is_empty() { (hint, t.muted) } else if !st.error.is_empty() { (st.error.as_str(), t.red) } else { (usual, t.muted) };
        p.text(at(l, y, w, 17.0), s, 11.5, false, c, Side::Left);
    };
    // a row of buttons, as wide as their words
    let row = |p: &mut Panel, y: f32, v: Vec<(&str, Hit, String)>| {
        let mut x = l;
        for (name, hit, hint) in v { let bw = draw::width(name, 11.5, false) + 17.0; p.button(at(x, y, bw, 23.0), name, 11.5, t.text, hit, &hint); x += bw + 5.0; }
        p.button(at(W - 10.0 - 26.0, y, 26.0, 23.0), "▾", 11.5, t.text, Hit::Menu, "More");
    };
    let Some(run) = &st.run else {
        p.text(at(l, 6.0, w, 18.0), "No timer running", 12.5, true, t.amber, Side::Left);
        line(&mut p, 24.0, &today_text(&numbers(st)));
        let mut y = 45.0;
        for (id, name) in st.nexts.iter().take(2) {
            p.button(at(l, y, w, 23.0), &format!("▶  {name}"), 11.5, t.text, Hit::Do(Act::Start(id.clone())), "Start this task (due today)");
            y += 27.0;
        }
        let mut v = Vec::new();
        if st.extra.is_some() {
            v.push(("Start Extra Task", Hit::Do(Act::extra("")), "Start the Extra Task now".to_string()));
            v.push(("Meeting", Hit::Do(Act::extra("Meeting")), "Track a meeting on the daily Extra Task".to_string()));
        }
        if let Some(last) = &st.last { v.push(("Resume last", Hit::Do(Act::Resume), format!("Resume {}", last.1))); }
        row(&mut p, y, v);
        return p;
    };
    let k = &st.task;
    let n = numbers(st);
    let client = if k.client.is_empty() { 0.0 } else { draw::width(&k.client, 12.0, true).min(w * 0.45) + 8.0 };
    p.button(at(W - 32.0, 6.0, 22.0, 18.0), "⤢", 11.5, t.text, Hit::Big, "Bigger view: note, comments, files");
    let w = w - 28.0;
    let title = draw::width(&run.name, 12.5, true).min(w - client - if client > 0.0 { 14.0 } else { 0.0 }) + 2.0;
    p.text(at(l, 6.0, title, 18.0), if run.name.is_empty() { "(task)" } else { &run.name }, 12.5, true, t.text, Side::Left);
    p.spot(at(l, 6.0, title, 18.0), Hit::Open(k.url.clone()), "Open the task in ClickUp");
    if client > 0.0 { p.text(at(l + title, 6.0, 12.0, 18.0), "|", 12.0, false, t.muted, Side::Mid); p.text(at(l + title + 12.0, 6.0, client, 18.0), &k.client, 12.0, true, t.muted, Side::Left); }
    let mut s = format!("Overall {} / {}", rules::dur(n.tracked), if n.est > 0 { rules::dur(n.est) } else { "no estimate".into() });
    if n.over { s += &format!(" · +{} over", rules::dur(n.tracked - n.est)); }
    if k.due > 0 { s += &format!(" · due {}", win::date(k.due)); }
    if k.subtasks > 0 { s += &format!(" · {} on its subtasks", rules::dur(k.subtasks)); }
    let a = if k.extra { String::new() } else { auto::summary(&run.task) };
    if !a.is_empty() { s += &format!(" · {a}"); }
    line(&mut p, 24.0, &s);
    let w = w + 28.0;
    let mut v = Vec::new();
    if k.extra {
        if let Some(last) = &st.last { v.push(("↩ Back to task", Hit::Do(Act::Resume), format!("Stop the Extra Task, go back to {}", last.1))); }
    } else {
        let now = |d: i64| if d > 0 { format!(" (now {})", win::date(d)) } else { String::new() };
        v.push(("Start", Hit::Cal(true), format!("Change the start date{}", now(k.start))));
        v.push(("Due", Hit::Cal(false), format!("Change the due date{}", now(k.due))));
        if st.extra.is_some() {
            v.push(("Extra", Hit::Do(Act::extra("")), "Stop this timer and start the Extra Task".into()));
            v.push(("Meeting", Hit::Do(Act::extra("Meeting")), "Stop this timer, track a meeting on the Extra Task".into()));
        }
    }
    row(&mut p, 46.0, v);
    if let (Some(g), Some((start, _))) = (grid, cal) {
        let y = 76.0;
        p.text(at(l, y, w - 60.0, 22.0), &format!("{} · {}", if start { "Start date" } else { "Due date" }, g.name), 12.0, true, t.text, Side::Left);
        p.button(at(W - 66.0, y, 26.0, 22.0), "‹", 13.0, t.text, Hit::CalNav(-1), "The month before");
        p.button(at(W - 36.0, y, 26.0, 22.0), "›", 13.0, t.text, Hit::CalNav(1), "The month after");
        let cw = w / 7.0;
        for (i, d) in ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"].iter().enumerate() { p.text(at(l + cw * i as f32, y + 23.0, cw, 18.0), d, 10.5, false, t.muted, Side::Mid); }
        let day = |ms: i64| win::day(ms, 0, 0);
        let (today, cur) = (day(win::now()), if start { k.start } else { k.due });
        let cur = if cur > 0 { day(cur) } else { 0 };
        for (i, ms) in g.days.iter().enumerate() {
            let c = i + g.lead;
            let r = at(l + cw * (c % 7) as f32 + 1.0, y + 42.0 + (c / 7) as f32 * 24.0, cw - 2.0, 22.0);
            let on = *ms == cur;
            if on { p.shape(r, 6.0, 0x4f46e5, None); } else if hot == Some(p.spots.len()) { p.shape(r, 6.0, t.track, None); }
            p.text(r, &(i + 1).to_string(), 11.5, on || *ms == today, if on { 0xffffff } else if *ms == today { t.blue } else { t.text }, Side::Mid);
            p.spot(r, Hit::CalPick(*ms), "");
        }
        let y = y + 45.0 + g.rows() as f32 * 24.0;
        p.button(at(l, y, 54.0, 22.0), "Today", 11.5, t.text, Hit::CalPick(today), "");
        p.button(at(l + 59.0, y, 50.0, 22.0), "Clear", 11.5, t.text, Hit::CalClear, "Take this date off the task");
    }
    p
}
struct Month { name: String, days: Vec<i64>, lead: usize }
impl Month {
    fn of(plus: i32) -> Self {
        let l = win::local(win::now());
        let mut first = win::day(win::now(), 1 - l.wDay as i64, 0);
        for _ in 0..plus.abs() {
            let d = win::day(first, if plus > 0 { 31 } else { -1 }, 0); // 31 days on is always in the next month
            first = win::day(d, 1 - win::local(d).wDay as i64, 0);
        }
        let f = win::local(first);
        let days: Vec<i64> = (0..31).map(|i| win::day(first, i, 0)).take_while(|d| win::local(*d).wMonth == f.wMonth).collect();
        Month { name: win::month(first), days, lead: (f.wDayOfWeek as usize + 6) % 7 }
    }
    fn rows(&self) -> usize { (self.lead + self.days.len()).div_ceil(7) }
}

// ---------- showing ----------
/// Paints what changed; nothing is drawn when it looks the same.
fn refresh(hwnd: HWND, moved: bool) {
    let st = work::state();
    let want = wanted();
    let n = numbers(&st);
    let far = if win::hidden() { -30000 } else { 0 }; // tests: off every screen
    S.with_borrow_mut(|s| unsafe {
        if s.drag.is_none() { let (r, k, d) = place(); let same = (r.left, r.top, r.right, r.bottom, k) == (s.r.left, s.r.top, s.r.right, s.r.bottom, s.k); if !same || moved { s.panel = None; s.top = None; } (s.r, s.k, s.docked) = (r, k, d); }
        let see = if s.hover { 255 } else { (win::get("opacity").as_f64().unwrap_or(1.0).clamp(0.4, 1.0) * 255.0) as u8 };
        let p = strip_panel(&st, s.docked, (s.r.bottom - s.r.top) as f32 / s.k, s.hot.0);
        if want && s.panel.as_ref() != Some(&p) { p.show(hwnd, s.r.left + far, s.r.top, s.k, see, "strip"); }
        s.panel = Some(p);
        if want != s.seen {
            s.seen = want;
            ShowWindow(hwnd, if want { SW_SHOWNOACTIVATE } else { SW_HIDE });
            if want { SetTimer(hwnd, T_TOP, 1500, None); raise(hwnd); } else { KillTimer(hwnd, T_TOP); s.hover = false; }
        }
        let card = s.card as HWND;
        if s.hover && s.open && s.drag.is_none() {
            let hint = s.hot.1.and_then(|i| s.top.as_ref()?.spots.get(i)).or(s.hot.0.and_then(|i| s.panel.as_ref()?.spots.get(i))).map_or(String::new(), |x| x.hint.clone());
            let c = card_panel(&st, s.cal, &hint, s.hot.1);
            if s.top.as_ref() != Some(&c) {
                let r = card_rect(s, c.h);
                c.show(card, r.left + far, r.top, s.k, 255, "card");
                ShowWindow(card, SW_SHOWNOACTIVATE);
                raise(card);
            }
            s.top = Some(c);
        } else if s.top.take().is_some() { s.cal = None; s.hot.1 = None; ShowWindow(card, SW_HIDE); }
        // the icon's tooltip
        let tip = if !st.signed { "ClickUp Tracker - waiting for the extension".into() } else { format!("ClickUp Tracker{} · {}", st.run.as_ref().map_or(" - no timer running".into(), |r| { let name: String = r.name.chars().take(60).collect(); format!(" - {name} - {}", n.text()) }), today_text(&n)) };
        if tip != s.tip { s.tip = tip; tray(hwnd, false, &s.tip); }
    });
    pill::refresh();
}
/// Above the strip, or under it when there is no room.
fn card_rect(s: &Strip, h: f32) -> RECT {
    let h = (h * s.k).round() as i32;
    let gap = (4.0 * s.k) as i32;
    let sc = screen_at(POINT { x: (s.r.left + s.r.right) / 2, y: (s.r.top + s.r.bottom) / 2 });
    let top = if s.r.top - gap - h >= sc.all.top { s.r.top - gap - h } else { s.r.bottom + gap };
    RECT { left: s.r.left, top, right: s.r.right, bottom: top + h }
}
/// The taskbar is "always on top" too: whenever Windows puts it in front, the strip goes back above it.
fn raise(hwnd: HWND) { if !win::hidden() { unsafe { SetWindowPos(hwnd, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOOWNERZORDER | SWP_NOSENDCHANGING); } } }
#[cfg(windows)]
unsafe extern "system" fn front(_: HWINEVENTHOOK, _: u32, _: HWND, _: i32, _: i32, _: u32, _: u32) { if S.with_borrow(|s| s.seen) { raise(host()); } }

#[cfg(not(windows))]
fn tray(_: HWND, _: bool, tip: &str) {
    if win::hidden() { return; }
    let st = work::state();
    // the Mac: the time next to the icon, as in the full tracker
    let short = if st.run.is_some() { format!(" {}", rules::dur(numbers(&st).tracked)) } else { String::new() };
    w32::tray(&w32::Tray { tip: tip.into(), short }, |right| if right { menu::open(host(), menu::Full::Tray) } else { toggle() }, menu::tray_lines, menu::tray_pick);
}
#[cfg(windows)]
fn tray(hwnd: HWND, new: bool, tip: &str) { tray_icon(hwnd, if new { NIM_ADD } else { NIM_MODIFY }, tip); }
#[cfg(windows)]
fn tray_icon(hwnd: HWND, what: NOTIFY_ICON_MESSAGE, tip: &str) {
    if win::hidden() { return; }
    unsafe {
        let mut d: NOTIFYICONDATAW = std::mem::zeroed();
        (d.cbSize, d.hWnd, d.uID, d.uFlags, d.uCallbackMessage) = (size_of::<NOTIFYICONDATAW>() as u32, hwnd, 1, NIF_MESSAGE | NIF_TIP, WM_TRAY);
        if what == NIM_ADD { d.uFlags |= NIF_ICON; d.hIcon = draw::icon(); }
        for (o, c) in d.szTip.iter_mut().take(127).zip(tip.encode_utf16()) { *o = c; }
        Shell_NotifyIconW(what, &d);
        if !d.hIcon.is_null() { DestroyIcon(d.hIcon); }
    }
}
pub fn quit() {
    #[cfg(windows)]
    tray_icon(host(), NIM_DELETE, "");
    page::stop();
    unsafe { PostQuitMessage(0); }
}

// ---------- pointer ----------
fn click(hwnd: HWND, hit: Hit) {
    match hit {
        Hit::Do(a) => work::act(a),
        Hit::Menu => menu::open(hwnd, menu::Full::Strip),
        Hit::Big => page::open_big("task"),
        Hit::Ranky => pet::set_shown(!pet::shown()),
        Hit::Open(u) => win::open_task(&u),
        Hit::Cal(start) => S.with_borrow_mut(|s| s.cal = if s.cal.is_some_and(|c| c.0 == start) { None } else {
            let k = work::state().task;
            let d = if start { k.start } else { k.due };
            let (a, b) = (win::local(win::now()), win::local(if d > 0 { d } else { win::now() }));
            Some((start, ((b.wYear as i32 - a.wYear as i32) * 12 + b.wMonth as i32 - a.wMonth as i32).clamp(-60, 60)))
        }),
        Hit::CalNav(d) => S.with_borrow_mut(|s| if let Some(c) = &mut s.cal { c.1 = (c.1 + d).clamp(-60, 60); }),
        Hit::CalPick(_) | Hit::CalClear => {
            let Some((start, _)) = S.with_borrow_mut(|s| s.cal.take()) else { return };
            // the team's day: 8 AM in, 5 PM out
            let ms = if let Hit::CalPick(d) = hit { win::day(d, 0, if start { 8 } else { 17 }) } else { 0 };
            work::act(Act::Date(start, ms));
        }
    }
    refresh(hwnd, false);
}

unsafe extern "system" fn on(hwnd: HWND, msg: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    let main = host();
    let card = hwnd != main;
    #[cfg(windows)]
    static RESTARTED: std::sync::OnceLock<u32> = std::sync::OnceLock::new();
    #[cfg(windows)]
    if msg == *RESTARTED.get_or_init(|| RegisterWindowMessageW(wide("TaskbarCreated").as_ptr())) && !card && !main.is_null() { // Explorer started again: the icon is gone
        let tip = S.with_borrow(|s| s.tip.clone());
        tray(hwnd, true, &tip);
        look();
    }
    match msg {
        WM_LOOK => refresh(hwnd, w == 1),
        WM_TIMER if w == T_TICK => refresh(hwnd, false),
        WM_TIMER if w == T_TOP => raise(hwnd),
        WM_TIMER if w == T_HOVER => {
            let mut at = POINT { x: 0, y: 0 };
            GetCursorPos(&mut at);
            let gone = S.with_borrow_mut(|s| {
                if s.drag.is_some() { return false; }
                let c = s.top.as_ref().map(|c| card_rect(s, c.h));
                let mut r = s.r;
                if let Some(c) = c { r.top = r.top.min(c.top); r.bottom = r.bottom.max(c.bottom); }
                let gone = at.x < r.left || at.x >= r.right || at.y < r.top || at.y >= r.bottom;
                if gone { s.hover = false; s.hot = (None, None); s.panel = None; }
                gone
            });
            if gone { KillTimer(hwnd, T_HOVER); refresh(hwnd, false); }
        }
        WM_MOUSEMOVE => {
            let mut at = POINT { x: 0, y: 0 };
            GetCursorPos(&mut at);
            let (x, y) = ((l & 0xffff) as i16 as f32, (l >> 16 & 0xffff) as i16 as f32);
            let (enter, paint) = S.with_borrow_mut(|s| {
                if let Some((from, r, moved)) = s.drag {
                    let (dx, dy) = (at.x - from.x, at.y - from.y);
                    if !moved && dx.abs() + dy.abs() < 5 { return (false, false); }
                    s.drag = Some((from, r, true));
                    let mut to = RECT { left: r.left + dx, top: r.top + dy, right: r.right + dx, bottom: r.bottom + dy };
                    if s.docked { let sc = screen_at(at); if sc.taskbar().is_none() { return (false, false); } if sc.k != s.k { s.panel = None; } s.k = sc.k; to = docked_at(&sc, Some(to.left)); }
                    s.r = to;
                    SetWindowPos(main, null_mut(), to.left, to.top, 0, 0, SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE);
                    return (false, s.panel.is_none() || s.top.is_some());
                }
                let enter = !s.hover;
                if enter { s.hover = true; s.open = false; s.panel = None; }
                let p = if card { &s.top } else { &s.panel };
                let hot = p.as_ref().and_then(|p| p.hit(x / s.k, y / s.k));
                let new = if card { (None, hot) } else { (hot, None) };
                let paint = enter || new != s.hot;
                s.hot = new;
                (enter, paint)
            });
            if enter && !win::hidden() { SetTimer(main, T_HOVER, 150, None); }
            if paint { refresh(main, false); }
        }
        WM_LBUTTONDOWN if !card => {
            let mut at = POINT { x: 0, y: 0 };
            GetCursorPos(&mut at);
            let (x, y) = ((l & 0xffff) as i16 as f32, (l >> 16 & 0xffff) as i16 as f32);
            if S.with_borrow_mut(|s| { let free = s.panel.as_ref().is_some_and(|p| p.hit(x / s.k, y / s.k).is_none()); if free { s.drag = Some((at, s.r, false)); } free }) { SetCapture(hwnd); }
        }
        WM_LBUTTONUP => {
            let (x, y) = ((l & 0xffff) as i16 as f32, (l >> 16 & 0xffff) as i16 as f32);
            let (hit, dragged) = S.with_borrow_mut(|s| {
                if let Some((_, _, moved)) = s.drag.take() { s.open = !moved && !s.open; return (None, moved); }
                let p = if card { &s.top } else { &s.panel };
                (p.as_ref().and_then(|p| Some(p.spots[p.hit(x / s.k, y / s.k)?].hit.clone())), false)
            });
            if !card { ReleaseCapture(); }
            if dragged { dropped(); refresh(main, true); }
            if let Some(h) = hit { click(main, h); } else if !card && !dragged { refresh(main, false); }
        }
        WM_CAPTURECHANGED => { if S.with_borrow_mut(|s| s.drag.take().is_some_and(|d| d.2)) { dropped(); look(); } }
        WM_RBUTTONUP => menu::open(main, menu::Full::Strip),
        #[cfg(windows)]
        WM_TRAY => match l as u32 { WM_LBUTTONUP => toggle(), WM_RBUTTONUP => menu::open(hwnd, menu::Full::Tray), _ => {} },
        WM_PICK if win::hidden() => menu::pick(hwnd, w),
        #[cfg(windows)]
        WM_SETCURSOR => { SetCursor(LoadCursorW(null_mut(), IDC_HAND)); return 1; }
        WM_DPICHANGED | WM_DISPLAYCHANGE | WM_SETTINGCHANGE => { PostMessageW(main, WM_LOOK, 1, 0); } // the taskbar, the scaling or light / dark
        WM_CLOSE => {}
        _ => return DefWindowProcW(hwnd, msg, w, l),
    }
    0
}
fn dropped() {
    let (r, k, docked) = S.with_borrow(|s| (s.r, s.k, s.docked));
    if !docked { win::put("floatAt", json!({ "x": r.left, "y": r.top })); return; }
    let s = screen_at(POINT { x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 });
    win::put("dockX", json!(((r.left - s.all.left) as f32 / k).round() as i64));
    win::put("dockScreen", json!(s.name));
}

/// What the extension decides: shown or not (only when that changes), the strip's look.
pub fn heard(m: &Value) {
    if let Some(show) = m["show"].as_bool() {
        let before = win::get("extShow").as_bool();
        win::put("extShow", json!(show));
        if before.is_some_and(|b| b != show) { win::put("hiddenByExt", json!(!show)); }
    }
    if let Some(s) = m["style"].as_str().filter(|s| ["B", "L", "F", "H", "J"].contains(s)) { win::put("stripStyle", json!(s)); }
    look();
}

/// Makes the two windows and the icon; the first message loop round fills them.
pub fn start() {
    unsafe {
        let hwnd = win::window("PcmStrip", "ClickUp Tracker", Some(on), null_mut());
        HOST.store(hwnd as isize, Ordering::Relaxed);
        let card = win::window("PcmStrip", "ClickUp Tracker card", Some(on), hwnd);
        S.with_borrow_mut(|s| s.card = card as isize);
        tray(hwnd, true, "ClickUp Tracker");
        SetTimer(hwnd, T_TICK, 15_000, None);
        #[cfg(windows)]
        SetWinEventHook(EVENT_SYSTEM_FOREGROUND, EVENT_SYSTEM_FOREGROUND, null_mut(), Some(front), 0, 0, WINEVENT_OUTOFCONTEXT);
    }
    work::start(|| { look(); page::changed(); });
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn months_are_whole() {
        for i in -14..15 {
            let m = Month::of(i);
            assert!((28..=31).contains(&m.days.len()) && win::local(m.days[0]).wDay == 1 && win::local(*m.days.last().unwrap()).wDay as usize == m.days.len(), "{i} {}", m.name);
        }
        assert_ne!(Month::of(0).name, Month::of(1).name);
    }
}
