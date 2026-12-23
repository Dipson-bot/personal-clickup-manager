//! Ranky's chat and the bigger view (Task / New task): the full tracker's own pages in Windows' built-in web view.
//! A page exists only while its window is open and for a minute after, so nothing of a browser stays in memory.
use crate::{ask, auto, link, menu, pet, strip, win::{self, wide}, work::{self, Act, Job}};
use serde_json::{json, Value};
use std::{cell::{Cell, RefCell}, ptr::{null, null_mut}, sync::{atomic::{AtomicBool, AtomicIsize, Ordering}, Mutex}};
use webview2_com::{take_pwstr, CoreWebView2EnvironmentOptions, Microsoft::Web::WebView2::Win32::*, *};
use windows::{core::{Interface, Result as Res, HSTRING, PCWSTR, PWSTR}, Win32::{Foundation as wf, UI::Shell::SHCreateMemStream}};
use windows_sys::Win32::{
    Foundation::*, Graphics::{Dwm::*, Gdi::*}, System::{LibraryLoader::GetModuleHandleW, Threading::GetCurrentProcessId},
    UI::{HiDpi::GetDpiForWindow, WindowsAndMessaging::*},
};

const HOME: &str = "https://tracker.localhost/";
const WM_RUN: u32 = WM_APP + 1;
const T_BLUR: usize = 1;
const T_DROP: usize = 2;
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
    hwnd: isize,
    /// counts its pages, so nothing meant for an old one reaches the next
    gen: u32,
    making: bool,
    ctl: Option<ICoreWebView2Controller>,
    web: Option<ICoreWebView2>,
    ready: bool,
    /// for when it is ready
    early: Vec<Value>,
    shown: bool,
    /// something half written is in it: the page stays
    keep: bool,
}
thread_local! {
    static PAGES: RefCell<[Page; 2]> = RefCell::default();
    static ENV: RefCell<Option<ICoreWebView2Environment>> = const { RefCell::new(None) };
    static NEAR: Cell<Near> = const { Cell::new(Near::Ranky) };
    /// the chat's file picker is open
    static PICKING: Cell<bool> = const { Cell::new(false) };
    static KEPT: RefCell<Value> = const { RefCell::new(Value::Null) };
}
type Todo = Box<dyn FnOnce() + Send>;
static TODO: Mutex<Vec<Todo>> = Mutex::new(Vec::new());
static HOST: AtomicIsize = AtomicIsize::new(0);
static CHAT: AtomicBool = AtomicBool::new(false);

/// From any thread: done on the windows' own thread, in this order.
pub fn on_main(f: impl FnOnce() + Send + 'static) {
    TODO.lock().unwrap().push(Box::new(f));
    let h = HOST.load(Ordering::Relaxed);
    if h != 0 { unsafe { PostMessageW(h as HWND, WM_RUN, 0, 0); } }
}
fn with<T>(k: Kind, f: impl FnOnce(&mut Page) -> T) -> T { PAGES.with_borrow_mut(|p| f(&mut p[k as usize])) }

// ---------- talking to the pages ----------
pub fn tell(kind: Kind, ch: &str, v: Value) { let m = json!({ "ch": ch, "v": v }); on_main(move || post(kind, None, m)); }
fn post(kind: Kind, gen: Option<u32>, m: Value) {
    let web = with(kind, |p| {
        if gen.is_some_and(|g| g != p.gen) || p.hwnd == 0 { return None; }
        if gen.is_none() && !p.ready { p.early.push(m.clone()); return None; } // an answer goes at once, news waits
        p.web.clone()
    });
    if let Some(w) = web { unsafe { let _ = w.PostWebMessageAsJson(&HSTRING::from(m.to_string())); } }
}
pub fn chat_open() -> bool { CHAT.load(Ordering::Relaxed) }
/// The chat or the bigger view is on the screen. On the main thread.
pub fn any_open() -> bool { chat_open() || with(Kind::Big, |p| p.shown) }
pub fn front() { on_main(|| if chat_open() { focus(Kind::Chat); }); }
/// Something changed in ClickUp or here.
pub fn changed() { on_main(|| if with(Kind::Big, |p| p.hwnd != 0) { if work::state().signed { tell(Kind::Big, "state", state()); } else { hide(Kind::Big); } }); }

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
    if !st.signed || !st.ready { return Value::Null; }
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
        (_, "menu") => { menu::open(with(kind, |p| p.hwnd) as HWND, menu::Full::Page); Value::Null }
        (_, "tab") => { tab(&s(0)); Value::Null }
        (Kind::Chat, "keep") => { KEPT.set(a[0].clone()); return; }
        (Kind::Chat, "pet") => pet::voice(),
        (Kind::Chat, "chat") => { hide(Kind::Chat); Value::Null }
        (Kind::Chat, "ask") => json!(ask::chat(&s(0), &s(1), &a[2])),
        (Kind::Chat, "run") => run_card(),
        (Kind::Chat, "open") => { win::open_task(&s(0)); Value::Null }
        (Kind::Chat, "listen") => ask::listen().map_or(json!({ "ok": false }), |id| json!({ "ok": true, "id": id })),
        (Kind::Chat, "voice") => { link::push(json!({ "type": "petVoice", "on": a[0] == true })); Value::Null }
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
/// Chat, Task and New task: one at a time.
pub fn tab(t: &str) {
    match t {
        "chat" => { hide(Kind::Big); if !chat_open() { open_chat(); } }
        "task" | "new" => {
            if !work::state().signed { return; }
            hide(Kind::Chat);
            show(Kind::Big);
            tell(Kind::Big, "rankypanel", json!(t));
        }
        _ => hide(Kind::Big),
    }
}
/// From the strip or the icon by the clock.
pub fn open_big(t: &'static str) { NEAR.set(Near::Strip); tab(t); }
/// A click on the time under Ranky.
pub fn ranky_task() { NEAR.set(Near::Ranky); if with(Kind::Big, |p| p.shown) { hide(Kind::Big) } else { tab("task") } }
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
    let (was, hwnd, ctl) = with(kind, |p| (std::mem::replace(&mut p.shown, false), p.hwnd as HWND, p.ctl.clone()));
    if !was { return; }
    if kind == Kind::Big { tell(kind, "hidden", Value::Null); }
    unsafe {
        ShowWindow(hwnd, SW_HIDE);
        if let Some(c) = ctl { let _ = c.SetIsVisible(false); }
        KillTimer(hwnd, T_BLUR);
        let ms = if win::hidden() { std::env::var("PCM_KEPT").ok().and_then(|v| v.parse().ok()).unwrap_or(KEPT_MS) } else { KEPT_MS };
        SetTimer(hwnd, T_DROP, ms, None);
    }
}
fn drop_page(kind: Kind) {
    let old = with(kind, |p| { let gen = p.gen + 1; std::mem::replace(p, Page { gen, ..Default::default() }) });
    if kind == Kind::Chat && CHAT.swap(false, Ordering::Relaxed) { link::chat(false); }
    unsafe {
        if let Some(c) = &old.ctl { let _ = c.Close(); }
        if old.hwnd != 0 { DestroyWindow(old.hwnd as HWND); }
    }
    if PAGES.with_borrow(|p| p.iter().all(|p| p.hwnd == 0)) { ENV.set(None); } // the last one: the web view ends too
}
fn focus(kind: Kind) {
    if win::hidden() { return; }
    let (hwnd, ctl) = with(kind, |p| (p.hwnd as HWND, p.ctl.clone()));
    unsafe { SetForegroundWindow(hwnd); if let Some(c) = ctl { let _ = c.MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC); } }
}
/// Beside Ranky or the strip, always whole on that screen.
fn spot(kind: Kind) -> RECT {
    let big = with(Kind::Big, |p| p.hwnd as HWND);
    let (r, head, a, k) = if NEAR.get() == Near::Ranky && pet::shown() { pet::spot() } else {
        let mut r = strip::spot();
        if kind == Kind::Chat && !big.is_null() { unsafe { GetWindowRect(big, &mut r.0); } }
        r
    };
    let (w, h) = if kind == Kind::Chat { (340.0, 540.0) } else { (460.0, 640.0) };
    let (w, h) = (((w * k) as i32).min(a.right - a.left), ((h * k) as i32).min(a.bottom - a.top));
    let gap = (6.0 * k) as i32;
    let (x, y) = if kind == Kind::Chat {
        ((r.left + r.right - w) / 2, if head - h - gap >= a.top { head - h - gap } else { r.bottom + gap })
    } else if NEAR.get() == Near::Ranky && pet::shown() {
        (if r.left - a.left > a.right - r.right { r.left - w - gap } else { r.right + gap }, r.bottom - h)
    } else { (r.left, if r.top - h - gap >= a.top { r.top - h - gap } else { r.bottom + gap }) };
    let (x, y) = (x.min(a.right - w).max(a.left), y.min(a.bottom - h).max(a.top));
    RECT { left: x, top: y, right: x + w, bottom: y + h }
}
fn show(kind: Kind) {
    if with(kind, |p| p.shown) { focus(kind); return; }
    unsafe {
        let mut hwnd = with(kind, |p| p.hwnd) as HWND;
        if hwnd.is_null() {
            let title = wide(if kind == Kind::Chat { "Ask Ranky" } else { "ClickUp Tracker task" });
            hwnd = CreateWindowExW(WS_EX_TOPMOST | WS_EX_TOOLWINDOW, wide("PcmPage").as_ptr(), title.as_ptr(), WS_POPUP | WS_CLIPCHILDREN, 0, 0, 10, 10, null_mut(), null_mut(), GetModuleHandleW(null()), null());
            if hwnd.is_null() { return; }
            let round = DWMWCP_ROUND;
            DwmSetWindowAttribute(hwnd, DWMWA_WINDOW_CORNER_PREFERENCE as _, &round as *const _ as _, 4);
            with(kind, |p| p.hwnd = hwnd as isize);
        }
        let r = spot(kind);
        let far = if win::hidden() { -30000 } else { 0 }; // tests: off every screen
        for _ in 0..2 { SetWindowPos(hwnd, HWND_TOPMOST, r.left + far, r.top, r.right - r.left, r.bottom - r.top, SWP_NOACTIVATE); } // twice: the first may bring it to a screen with another scaling
        KillTimer(hwnd, T_DROP);
        let ctl = with(kind, |p| { p.shown = true; p.ctl.clone() });
        ShowWindow(hwnd, if win::hidden() { SW_SHOWNOACTIVATE } else { SW_SHOW });
        if let Some(c) = ctl { let _ = c.SetIsVisible(true); }
        focus(kind);
        let (gen, make) = with(kind, |p| (p.gen, !std::mem::replace(&mut p.making, true)));
        if make && start_web(kind, gen).is_err() { no_web(kind, gen); }
    }
}
fn no_web(kind: Kind, gen: u32) {
    on_main(move || {
        if with(kind, |p| p.gen != gen || p.hwnd == 0) { return; }
        drop_page(kind);
        win::tell("The chat and the bigger view need Microsoft Edge WebView2, and it didn't start on this computer.\n\nIt comes with Windows 11 and with Microsoft Edge; on an older Windows, search for \"WebView2 Runtime\" on microsoft.com and install it, then try again. The taskbar timer works without it.");
    });
}

// ---------- the web view ----------
fn start_web(kind: Kind, gen: u32) -> Res<()> {
    let hwnd = wf::HWND(with(kind, |p| p.hwnd) as _);
    let window = move |env: ICoreWebView2Environment| -> Res<()> {
        let e = env.clone();
        unsafe { env.CreateCoreWebView2Controller(hwnd, &CreateCoreWebView2ControllerCompletedHandler::create(Box::new(move |err, c| {
            if with(kind, |p| p.gen != gen) { if let Some(c) = c { let _ = c.Close(); } return Ok(()); } // closed meanwhile
            if err.and_then(|_| c.map_or(Err(wf::E_POINTER.into()), |c| set_up(kind, gen, e, c))).is_err() { no_web(kind, gen); }
            Ok(())
        }))) }
    };
    if let Some(env) = ENV.with_borrow(Option::clone) { return window(env); }
    let o = CoreWebView2EnvironmentOptions::default();
    unsafe {
        o.set_additional_browser_arguments("--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,CalculateNativeWinOcclusion --disable-gpu --disable-background-networking".into());
        o.set_target_compatible_browser_version("109.0.1518.140".into());
        CreateCoreWebView2EnvironmentWithOptions(PCWSTR::null(), &HSTRING::from(crate::dir().join("web").as_os_str()), &ICoreWebView2EnvironmentOptions::from(o), &CreateCoreWebView2EnvironmentCompletedHandler::create(Box::new(move |err, env| {
            let ok = err.and_then(|_| env.ok_or(wf::E_POINTER.into())).and_then(|env| { ENV.set(Some(env.clone())); window(env) });
            if ok.is_err() { no_web(kind, gen); }
            Ok(())
        })))
    }
}
fn text(f: impl FnOnce(*mut PWSTR) -> Res<()>) -> Res<String> { let mut s = PWSTR::null(); f(&mut s)?; Ok(take_pwstr(s)) }

fn set_up(kind: Kind, gen: u32, env: ICoreWebView2Environment, ctl: ICoreWebView2Controller) -> Res<()> {
    unsafe {
        let web = ctl.CoreWebView2()?;
        let s = web.Settings()?;
        s.SetAreDevToolsEnabled(false)?;
        s.SetAreDefaultContextMenusEnabled(false)?;
        s.SetIsStatusBarEnabled(false)?;
        s.SetIsZoomControlEnabled(false)?;
        if let Ok(s) = s.cast::<ICoreWebView2Settings3>() { s.SetAreBrowserAcceleratorKeysEnabled(false)?; }
        if let Ok(s) = s.cast::<ICoreWebView2Settings4>() { s.SetIsGeneralAutofillEnabled(false)?; s.SetIsPasswordAutosaveEnabled(false)?; }
        if let Ok(s) = s.cast::<ICoreWebView2Settings8>() { s.SetIsReputationCheckingRequired(false)?; } // only the app's own pages are ever shown
        if let Ok(s) = s.cast::<ICoreWebView2Settings9>() { s.SetIsNonClientRegionSupportEnabled(true)?; } // the bigger view is dragged by its top
        if let Ok(w) = web.cast::<ICoreWebView2_13>() { w.Profile()?.SetPreferredColorScheme(if win::dark() { COREWEBVIEW2_PREFERRED_COLOR_SCHEME_DARK } else { COREWEBVIEW2_PREFERRED_COLOR_SCHEME_LIGHT })?; }
        if let Ok(c) = ctl.cast::<ICoreWebView2Controller2>() { let b = ground(); c.SetDefaultBackgroundColor(COREWEBVIEW2_COLOR { A: 255, R: (b >> 16) as u8, G: (b >> 8) as u8, B: b as u8 })?; }
        let mut t = 0;
        // the pages come out of this program; nothing is fetched from anywhere
        web.AddWebResourceRequestedFilter(windows::core::w!("*"), COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL)?;
        web.add_WebResourceRequested(&WebResourceRequestedEventHandler::create(Box::new(move |_, a| {
            let Some(a) = a else { return Ok(()) };
            let r = a.Request()?;
            let uri = text(|s| r.Uri(s))?;
            if uri.starts_with("data:") || uri.starts_with("blob:") { return Ok(()); }
            let file = match uri.strip_prefix(HOME) {
                Some("chat.html") => Some(("text/html", include_str!("../../desktop-tracker/src/chat.html"))),
                Some("index.html") => Some(("text/html", include_str!("../../desktop-tracker/src/index.html"))),
                Some("app.js") => Some(("text/javascript", include_str!("../../desktop-tracker/src/app.js"))),
                Some("fps.js") => Some(("text/javascript", include_str!("../../desktop-tracker/src/fps.js"))),
                _ => None,
            };
            let (code, (mime, body)) = (if file.is_some() { 200 } else { 404 }, file.unwrap_or(("text/plain", "")));
            let head = HSTRING::from(format!("Content-Type: {mime}; charset=utf-8\r\nCache-Control: no-store"));
            a.SetResponse(&env.CreateWebResourceResponse(SHCreateMemStream(Some(body.as_bytes())).as_ref(), code, windows::core::w!("OK"), &head)?)
        })), &mut t)?;
        web.add_NavigationStarting(&NavigationStartingEventHandler::create(Box::new(|_, a| { if let Some(a) = a { if !text(|s| a.Uri(s))?.starts_with(HOME) { a.SetCancel(true)?; } } Ok(()) })), &mut t)?;
        web.add_NewWindowRequested(&NewWindowRequestedEventHandler::create(Box::new(|_, a| a.map_or(Ok(()), |a| a.SetHandled(true)))), &mut t)?;
        web.add_PermissionRequested(&PermissionRequestedEventHandler::create(Box::new(|_, a| a.map_or(Ok(()), |a| a.SetState(COREWEBVIEW2_PERMISSION_STATE_DENY)))), &mut t)?;
        web.add_ProcessFailed(&ProcessFailedEventHandler::create(Box::new(move |_, a| {
            let mut k = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
            if let Some(a) = a { a.ProcessFailedKind(&mut k)?; }
            let whole = k == COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED;
            if whole || k == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED { on_main(move || { if whole { ENV.set(None); } if with(kind, |p| p.gen == gen) { drop_page(kind); } }); } // the next click makes a new one
            Ok(())
        })), &mut t)?;
        web.add_WebMessageReceived(&WebMessageReceivedEventHandler::create(Box::new(move |_, a| {
            let Some(a) = a else { return Ok(()) };
            if !text(|s| a.Source(s))?.starts_with(HOME) { return Ok(()); }
            let Ok(m) = serde_json::from_str::<Value>(&text(|s| a.WebMessageAsJson(s))?) else { return Ok(()) };
            // after this event is over: a menu or a question box can't hold up the web view
            on_main(move || if with(kind, |p| p.gen == gen) { asked(kind, Reply { kind, gen, id: m["id"].as_i64().unwrap_or(0) }, m["ch"].as_str().unwrap_or(""), &m["args"]); });
            Ok(())
        })), &mut t)?;
        let js = format!("{}\n{}", if kind == Kind::Big { include_str!("../../desktop-tracker/src/descfmt.js") } else { "" }, include_str!("bridge.js"));
        web.AddScriptToExecuteOnDocumentCreated(&HSTRING::from(js), &AddScriptToExecuteOnDocumentCreatedCompletedHandler::create(Box::new(|_, _| Ok(()))))?;
        web.Navigate(&HSTRING::from(format!("{HOME}{}", if kind == Kind::Chat { "chat.html" } else { "index.html" })))?;
        let shown = with(kind, |p| { p.ctl = Some(ctl.clone()); p.web = Some(web); p.shown });
        fit(kind);
        ctl.SetIsVisible(shown)?;
        if shown { focus(kind); }
        Ok(())
    }
}
/// The page fills its window.
fn fit(kind: Kind) {
    let Some((hwnd, c)) = PAGES.with(|p| { let p = p.try_borrow().ok()?; let p = &p[kind as usize]; Some((p.hwnd as HWND, p.ctl.clone()?)) }) else { return };
    unsafe { let mut r: RECT = std::mem::zeroed(); GetClientRect(hwnd, &mut r); let _ = c.SetBounds(wf::RECT { left: 0, top: 0, right: r.right, bottom: r.bottom }); }
}

// ---------- the windows ----------
fn ground() -> u32 { if win::dark() { 0x181b21 } else { 0xffffff } }
fn kind_of(hwnd: HWND) -> Option<Kind> { PAGES.with(|p| { let p = p.try_borrow().ok()?; [Kind::Chat, Kind::Big].into_iter().find(|k| p[*k as usize].hwnd == hwnd as isize) }) }
unsafe extern "system" fn on(hwnd: HWND, msg: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    match msg {
        WM_RUN => { let todo = std::mem::take(&mut *TODO.lock().unwrap()); for f in todo { f(); } }
        WM_PAINT => { // until the page is there
            let mut ps: PAINTSTRUCT = std::mem::zeroed();
            let dc = BeginPaint(hwnd, &mut ps);
            let mut r: RECT = std::mem::zeroed();
            GetClientRect(hwnd, &mut r);
            let rgb = |v: u32| (v >> 16 & 255) | (v & 0xff00) | (v & 255) << 16;
            let b = CreateSolidBrush(rgb(ground()));
            FillRect(dc, &r, b);
            DeleteObject(b);
            let f = CreateFontW(-(13 * GetDpiForWindow(hwnd) as i32 / 96), 0, 0, 0, 400, 0, 0, 0, DEFAULT_CHARSET as _, 0, 0, CLEARTYPE_QUALITY as _, 0, wide("Segoe UI").as_ptr());
            let old = SelectObject(dc, f);
            SetBkMode(dc, TRANSPARENT as _);
            SetTextColor(dc, rgb(0x8b93a1));
            DrawTextW(dc, wide("Opening…").as_ptr(), -1, &mut r, DT_CENTER | DT_VCENTER | DT_SINGLELINE);
            SelectObject(dc, old);
            DeleteObject(f);
            EndPaint(hwnd, &ps);
        }
        WM_ERASEBKGND => return 1,
        WM_SIZE => if let Some(k) = kind_of(hwnd) { fit(k); },
        WM_DPICHANGED => { let r = &*(l as *const RECT); SetWindowPos(hwnd, null_mut(), r.left, r.top, r.right - r.left, r.bottom - r.top, SWP_NOZORDER | SWP_NOACTIVATE); }
        WM_SETFOCUS => if let Some(k) = kind_of(hwnd) { if let Some(c) = with(k, |p| p.ctl.clone()) { let _ = c.MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC); } },
        // the chat closes when another program is used; not while its file picker, Chrome's listening window or one of our questions is in front
        WM_ACTIVATE => { if w & 0xffff == 0 { SetTimer(hwnd, T_BLUR, 150, None); } else { KillTimer(hwnd, T_BLUR); PICKING.set(false); } return DefWindowProcW(hwnd, msg, w, l); }
        WM_TIMER if w == T_BLUR => {
            if kind_of(hwnd) != Some(Kind::Chat) { KillTimer(hwnd, T_BLUR); return 0; }
            let mut pid = 0;
            GetWindowThreadProcessId(GetForegroundWindow(), &mut pid);
            if !(PICKING.get() || ask::listening() || pid == GetCurrentProcessId()) { hide(Kind::Chat); }
        }
        WM_TIMER if w == T_DROP => {
            let Some(k) = kind_of(hwnd) else { return 0 };
            if with(k, |p| p.shown || p.keep) || k == Kind::Chat && ask::busy() { return 0; } // looked at again in a minute
            drop_page(k);
        }
        WM_CLOSE => if let Some(k) = kind_of(hwnd) { hide(k); },
        _ => return DefWindowProcW(hwnd, msg, w, l),
    }
    0
}
pub fn start() {
    unsafe {
        let _ = windows::Win32::System::Com::CoInitializeEx(None, windows::Win32::System::Com::COINIT_APARTMENTTHREADED);
        let (class, inst) = (wide("PcmPage"), GetModuleHandleW(null()));
        RegisterClassW(&WNDCLASSW { style: CS_DROPSHADOW, lpfnWndProc: Some(on), hInstance: inst, lpszClassName: class.as_ptr(), hCursor: LoadCursorW(null_mut(), IDC_ARROW), ..std::mem::zeroed() });
        let h = CreateWindowExW(0, class.as_ptr(), null(), 0, 0, 0, 0, 0, HWND_MESSAGE, null_mut(), inst, null());
        HOST.store(h as isize, Ordering::Relaxed);
        PostMessageW(h, WM_RUN, 0, 0); // what came in meanwhile
    }
}
/// Quit: nothing of it stays behind.
pub fn stop() { for k in [Kind::Chat, Kind::Big] { drop_page(k); } }
