//! Ranky's chat and the bigger view (Task / New task): the full tracker's own pages in the system's built-in web view.
//! What is the same everywhere; the windows and their web view are in page_windows.rs and page_mac.rs.
//! A page exists only while its window is open and for a minute after, so nothing of a browser stays in memory.
#[cfg(target_os = "macos")]
use crate::w32::RECT;
use crate::{ask, auto, link, menu, pet, strip, win, work::{self, Act, Job}};
use serde_json::{json, Value};
use std::{cell::{Cell, RefCell}, sync::atomic::{AtomicBool, Ordering}};
#[cfg(windows)]
use windows_sys::Win32::Foundation::RECT;

#[cfg(windows)]
#[path = "page_windows.rs"]
mod web;
#[cfg(target_os = "macos")]
#[path = "page_mac.rs"]
mod web;
pub use web::{on_main, start};

/// how long a closed page is kept, for a quick second look
const KEPT_MS: u32 = 60_000;

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Kind { Chat, Big }
/// Where the bigger view opens.
#[derive(Clone, Copy, PartialEq)]
pub enum Near { Ranky, Strip }
/// The answer to one question of a page; a page that is gone by then gets nothing.
pub struct Reply { kind: Kind, gen: u32, id: i64 }
impl Reply {
    pub fn send(self, v: Value) { if self.id > 0 { on_main(move || post(self.kind, Some(self.gen), json!({ "id": self.id, "v": v }))); } }
}

#[derive(Default)]
struct Page {
    os: web::Os,
    /// counts its pages, so nothing meant for an old one reaches the next
    gen: u32,
    ready: bool,
    /// for when it is ready
    early: Vec<Value>,
    shown: bool,
    /// something half written is in it: the page stays
    keep: bool,
}
thread_local! {
    static PAGES: RefCell<[Page; 2]> = RefCell::default();
    static NEAR: Cell<Near> = const { Cell::new(Near::Ranky) };
    /// the chat's file picker is open
    static PICKING: Cell<bool> = const { Cell::new(false) };
    static KEPT: RefCell<Value> = const { RefCell::new(Value::Null) };
}
static CHAT: AtomicBool = AtomicBool::new(false);

fn with<T>(k: Kind, f: impl FnOnce(&mut Page) -> T) -> T { PAGES.with_borrow_mut(|p| f(&mut p[k as usize])) }

// ---------- talking to the pages ----------
pub fn tell(kind: Kind, ch: &str, v: Value) { let m = json!({ "ch": ch, "v": v }); on_main(move || post(kind, None, m)); }
fn post(kind: Kind, gen: Option<u32>, m: Value) {
    let os = with(kind, |p| {
        if gen.is_some_and(|g| g != p.gen) || !p.os.alive() { return None; }
        if gen.is_none() && !p.ready { p.early.push(m.clone()); return None; } // an answer goes at once, news waits
        Some(p.os.clone())
    });
    if let Some(o) = os { o.send(&m.to_string()); }
}
pub fn chat_open() -> bool { CHAT.load(Ordering::Relaxed) }
/// The chat or the bigger view is on the screen. On the main thread.
pub fn any_open() -> bool { chat_open() || with(Kind::Big, |p| p.shown) }
pub fn front() { on_main(|| if chat_open() { focus(Kind::Chat); }); }
/// Something changed in ClickUp or here.
pub fn changed() { on_main(|| if with(Kind::Big, |p| p.os.alive()) { tell(Kind::Big, "state", state()); }); }

fn state() -> Value {
    let st = work::state();
    if !st.signed { return Value::Null; }
    let t = &st.task;
    let named = |n: &work::Named| json!({ "id": n.0, "name": n.1 });
    let date = |d: i64| if d > 0 { json!(d) } else { Value::Null };
    json!({
        "at": win::now(), "me": st.me, "error": if st.ready { &st.error } else { "Reading ClickUp…" },
        "running": st.run.as_ref().map(|r| json!({ "entryId": r.entry, "taskId": r.task, "taskName": r.name, "startMs": r.start, "description": r.note })),
        "task": st.run.as_ref().map(|r| json!({ "id": r.task, "estimateMs": t.estimate, "client": t.client, "url": t.url, "closedMs": t.closed_today, "totalClosedMs": t.closed_all, "othersMs": 0, "subtasksMs": t.subtasks,
            "dueDateMs": date(t.due), "startDateMs": date(t.start), "status": t.status, "listId": t.list, "isExtra": t.extra })),
        "today": { "closedMs": st.today_closed, "targetMs": strip::target() }, "extra": st.extra.as_ref().map(named), "last": st.last.as_ref().map(named),
        "nexts": st.nexts.iter().map(named).collect::<Vec<_>>(),
        "autoMode": st.run.as_ref().filter(|_| !t.extra).map_or(String::new(), |r| auto::summary(&r.task)),
    })
}
/// The card on top of the chat.
fn run_card() -> Value {
    let st = work::state();
    if !st.signed { return json!({ "off": true }); }
    if !st.ready { return Value::Null; }
    let t = &st.task;
    let last = st.last.as_ref().map(|l| json!({ "name": l.1 }));
    let mut v = json!({ "today": { "closedMs": st.today_closed, "targetMs": strip::target() }, "extra": st.extra.is_some(), "last": last });
    let more = match &st.run {
        None => json!({ "idle": true, "nexts": st.nexts.iter().take(2).map(|n| json!({ "id": n.0, "name": n.1 })).collect::<Vec<_>>() }),
        Some(r) => json!({ "isExtra": t.extra, "name": r.name, "startMs": r.start, "estimateMs": t.estimate, "client": t.client, "url": t.url, "dueDateMs": t.due, "startDateMs": t.start, "status": t.status,
            "autoMode": if t.extra { String::new() } else { auto::summary(&r.task) }, "baseMs": t.closed_all.unwrap_or(t.closed_today) + t.subtasks }),
    };
    for (k, x) in more.as_object().unwrap() { v[k] = x.clone(); }
    v
}

/// What a page asks for.
fn asked(kind: Kind, to: Reply, ch: &str, a: &Value) {
    let s = |i: usize| a[i].as_str().unwrap_or("").to_string();
    let v = match (kind, ch) {
        (_, "ready") => {
            let early = with(kind, |p| { p.ready = true; std::mem::take(&mut p.early) });
            if kind == Kind::Chat { post(kind, None, json!({ "ch": "keep", "v": KEPT.with_borrow(Value::clone) })); }
            for m in early { post(kind, None, m); }
            return;
        }
        (_, "menu") => { menu::open(with(kind, |p| p.os.handle()), menu::Full::Page); Value::Null }
        (_, "tab") => { tab(&s(0)); Value::Null }
        (Kind::Chat, "keep") => { KEPT.set(a[0].clone()); return; }
        (Kind::Chat, "pet") => pet::voice(),
        (Kind::Chat, "chat") => { hide(Kind::Chat); Value::Null }
        (Kind::Chat, "ask") => json!(ask::chat(&s(0), &s(1), &a[2])),
        (Kind::Chat, "run") => run_card(),
        (Kind::Chat, "cards") => return ask::cards(to),
        (Kind::Chat, "open") => { if meeting(&s(0)) { win::open_web(&s(0)) } else { win::open_task(&s(0)) } Value::Null }
        (Kind::Chat, "listen") => ask::listen().map_or(json!({ "ok": false }), |id| json!({ "ok": true, "id": id })),
        (Kind::Chat, "voice") => { pet::switch("voice", a[0] == true); Value::Null }
        (Kind::Chat, "picking") => { PICKING.set(true); Value::Null }
        (Kind::Chat, "do") => {
            let mut a = a[0].clone();
            let t = a["type"].as_str().unwrap_or("").to_string();
            let run = work::state().run;
            match t.as_str() {
                "stop" | "complete" | "doneToday" | "resume" | "start" | "extra" => return act(a, to),
                "update" if run.is_some() => { // only its two dates from here
                    let f = a["fields"].as_object().into_iter().flatten().filter(|(k, _)| matches!(k.as_str(), "startMs" | "dueMs")).map(|(k, v)| (k.clone(), v.clone())).collect::<serde_json::Map<_, _>>();
                    a = json!({ "type": t, "taskId": run.unwrap().task, "fields": f });
                    return act(a, to);
                }
                _ => json!({ "ok": false, "error": "Not available here." }),
            }
        }
        (Kind::Big, "state") => state(),
        (Kind::Big, "settings") => json!({ "size": "normal", "opacity": 1, "targetHours": strip::target() as f64 / 3_600_000.0, "dark": win::dark(), "dock": true, "slim": true }),
        (Kind::Big, "setup") => return ask::connect(&s(0), move |r| {
            let ok = r.is_ok();
            to.send(match r { Ok(user) => json!({ "ok": true, "username": user }), Err(e) => json!({ "ok": false, "error": e }) });
            if ok { tell(Kind::Big, "rankypanel", json!("task")); } // the running task in place of the sign-in
        }),
        (Kind::Big, "action") => return act(a[0].clone(), to),
        (Kind::Big, "expand") => { if a[0] == true { show(kind); } else { hide(kind); } json!(a[0] == true) }
        (Kind::Big, "keep") => { with(kind, |p| p.keep = a[0] == true); return; }
        (Kind::Big, "open") => { win::open_web(&s(0)); Value::Null }
        (Kind::Big, "comments") => { work::send(Job::Comments); Value::Null }
        (Kind::Big, "describe") => return ask::describe(&s(0), to),
        (Kind::Big, "seen") => { work::seen(&s(0)); Value::Null }
        (Kind::Big, "ranky") => { pet::set_shown(!pet::shown()); Value::Null }
        (Kind::Big, "rankyState") => json!({ "out": pet::shown(), "color": pet::color() }),
        _ => Value::Null,
    };
    to.send(v);
}
fn act(a: Value, to: Reply) {
    let s = |k: &str| a[k].as_str().unwrap_or("").to_string();
    work::act_for(match a["type"].as_str().unwrap_or("") {
        "stop" => Act::Stop,
        "complete" => Act::Done,
        "doneToday" => Act::DoneToday,
        "resume" => Act::Resume,
        "extra" => Act::Extra(s("note").trim().chars().take(200).collect()),
        "start" if crate::clickup::good_id(&s("taskId")) => Act::Start(s("taskId")),
        "cheat" => return to.send(auto::command(&s("cmd"))),
        _ => return work::send(Job::Page(a, to)),
    }, Some(to));
}

// ---------- opening and closing ----------
/// A link to join a meeting (My cards).
fn meeting(url: &str) -> bool {
    let host = url.strip_prefix("https://").and_then(|u| u.split('/').next()).unwrap_or("");
    host.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'.') && (matches!(host, "meet.google.com" | "teams.microsoft.com" | "zoom.us") || host.ends_with(".zoom.us"))
}
/// Chat, My cards, Task and New task: one at a time.
pub fn tab(t: &str) {
    match t {
        "chat" | "cards" => {
            hide(Kind::Big);
            if !chat_open() { open_chat(); }
            tell(Kind::Chat, "show", json!({ "open": true, "cards": t == "cards" }));
        }
        "task" | "new" => {
            hide(Kind::Chat);
            show(Kind::Big);
            tell(Kind::Big, "rankypanel", json!(if work::state().signed { t } else { "task" })); // not connected: the page shows Connect ClickUp
        }
        _ => hide(Kind::Big),
    }
}
/// From the strip or the icon by the clock.
pub fn open_big(t: &'static str) { NEAR.set(Near::Strip); tab(t); }
/// A click on the time under Ranky.
pub fn ranky_task() { NEAR.set(Near::Ranky); if with(Kind::Big, |p| p.shown) { hide(Kind::Big) } else { tab("task") } }
/// The Connect ClickUp page.
pub fn connect() { NEAR.set(Near::Ranky); tab("task"); }
/// A click on Ranky.
pub fn ranky_clicked() {
    if with(Kind::Big, |p| p.shown) && NEAR.get() == Near::Ranky { return hide(Kind::Big); }
    if chat_open() { hide(Kind::Chat) } else { open_chat() }
}
fn open_chat() {
    NEAR.set(Near::Ranky);
    CHAT.store(true, Ordering::Relaxed);
    link::chat(true);
    show(Kind::Chat);
    tell(Kind::Chat, "show", json!({ "open": true }));
}
pub fn close_chat() { hide(Kind::Chat); }
/// A notice from his bubble, whole (the bubble shows only its start).
pub fn notice(text: &str, url: &str) {
    if !chat_open() { open_chat(); }
    // an answer he said himself is in the chat already
    if KEPT.with_borrow(|k| k["lines"].as_array().and_then(|l| l.last()).is_some_and(|l| l["text"] == text)) { return; }
    tell(Kind::Chat, "notice", json!({ "text": text, "url": url }));
}
fn hide(kind: Kind) {
    if kind == Kind::Chat && CHAT.swap(false, Ordering::Relaxed) { link::chat(false); PICKING.set(false); tell(kind, "show", json!({ "open": false })); }
    let (was, os) = with(kind, |p| (std::mem::replace(&mut p.shown, false), p.os.clone()));
    if !was { return; }
    if kind == Kind::Big { tell(kind, "hidden", Value::Null); }
    os.hide(kind, if win::hidden() { std::env::var("PCM_KEPT").ok().and_then(|v| v.parse().ok()).unwrap_or(KEPT_MS) } else { KEPT_MS });
}
fn drop_page(kind: Kind) {
    let old = with(kind, |p| { let gen = p.gen + 1; std::mem::replace(p, Page { gen, ..Default::default() }) });
    if kind == Kind::Chat && CHAT.swap(false, Ordering::Relaxed) { link::chat(false); }
    old.os.close();
    if PAGES.with_borrow(|p| p.iter().all(|p| !p.os.alive())) { web::end(); } // the last one: the web view ends too
}
/// The minute is over. false = it has to stay, looked at again in a minute.
fn expired(kind: Kind) -> bool {
    if with(kind, |p| p.shown || p.keep) || kind == Kind::Chat && ask::busy() { return false; }
    drop_page(kind);
    true
}
fn focus(kind: Kind) {
    if win::hidden() && std::env::var("PCM_HIDDEN").is_ok_and(|v| v != "here") { return; } // tests
    with(kind, |p| p.os.clone()).focus();
}
/// Beside Ranky or the strip, always whole on that screen.
fn spot(kind: Kind) -> RECT {
    let (r, head, a, k) = if NEAR.get() == Near::Ranky && pet::shown() { pet::spot() } else {
        let mut r = strip::spot();
        if kind == Kind::Chat { if let Some(b) = with(Kind::Big, |p| p.os.clone()).rect() { r.0 = b; } }
        r
    };
    let (w, h) = if kind == Kind::Chat { (340.0, 540.0) } else { (460.0, 640.0) };
    let (w, h) = (((w * k) as i32).min(a.right - a.left), ((h * k) as i32).min(a.bottom - a.top));
    let gap = (6.0 * k) as i32;
    let near = NEAR.get() == Near::Ranky && pet::shown();
    // a low screen: with no room above or below Ranky, the chat goes beside it instead of over it
    let (x, y) = if kind == Kind::Chat && !(near && head - h - gap < a.top && r.bottom + gap + h > a.bottom) {
        ((r.left + r.right - w) / 2, if head - h - gap >= a.top { head - h - gap } else { r.bottom + gap })
    } else if near {
        (if r.left - a.left > a.right - r.right { r.left - w - gap } else { r.right + gap }, r.bottom - h)
    } else { (r.left, if r.top - h - gap >= a.top { r.top - h - gap } else { r.bottom + gap }) };
    let (x, y) = (x.min(a.right - w).max(a.left), y.min(a.bottom - h).max(a.top));
    RECT { left: x, top: y, right: x + w, bottom: y + h }
}
/// The pages come out of this program; nothing is fetched from anywhere.
fn file(uri: &str) -> Option<(&'static str, &'static str)> {
    Some(match uri.strip_prefix(web::HOME)? {
        "chat.html" => ("text/html", include_str!("../../desktop-tracker/src/chat.html")),
        "index.html" => ("text/html", include_str!("../../desktop-tracker/src/index.html")),
        "app.js" => ("text/javascript", include_str!("../../desktop-tracker/src/app.js")),
        "fps.js" => ("text/javascript", include_str!("../../desktop-tracker/src/fps.js")),
        _ => return None,
    })
}
/// Runs in a page before its own code.
fn first(kind: Kind) -> String { format!("{}\n{}", if kind == Kind::Big { include_str!("../../desktop-tracker/src/descfmt.js") } else { "" }, include_str!("bridge.js")) }
fn home(kind: Kind) -> String { format!("{}{}", web::HOME, if kind == Kind::Chat { "chat.html" } else { "index.html" }) }
fn title(kind: Kind) -> &'static str { if kind == Kind::Chat { "Ask Ranky" } else { "ClickUp Tracker task" } }
fn ground() -> u32 { if win::dark() { 0x181b21 } else { 0xffffff } }
fn show(kind: Kind) { if with(kind, |p| p.shown) { focus(kind) } else { web::show(kind) } }

/// Quit: nothing of it stays behind.
pub fn stop() { for k in [Kind::Chat, Kind::Big] { drop_page(k); } }

#[cfg(test)]
mod test {
    #[test]
    fn only_meeting_links() {
        for u in ["https://meet.google.com/abc-defg-hij", "https://teams.microsoft.com/l/x", "https://us02web.zoom.us/j/1", "https://zoom.us/j/1"] { assert!(super::meeting(u), "{u}"); }
        for u in ["http://meet.google.com/a", "https://meet.google.com@evil.com/", "https://evil.com\\.zoom.us/", "https://evilzoom.us/", "https://meet.google.com.evil.com/", "https://evil.com/?https://zoom.us/", "file:///c:/x", ""] { assert!(!super::meeting(u), "{u}"); }
    }
}
