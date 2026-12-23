//! Ranky's window: a see-through ("layered") Windows window. Windows keeps the picture itself and lets clicks through
//! wherever it is empty; moving him only moves the window. No timer runs while he has nothing to do.
use crate::{art::{self, Frame}, bubble, link, page, pc, pill, strip, win::{self, wide, write}, work, Look};
use serde_json::{json, Value};
use std::{cell::{Cell, RefCell}, fs, ptr::{null, null_mut}, sync::{atomic::{AtomicIsize, Ordering}, Mutex}, time::{Duration, Instant, SystemTime, UNIX_EPOCH}};
use windows_sys::Win32::{
    Foundation::*, Graphics::{Dwm::DwmFlush, Gdi::*}, System::LibraryLoader::GetModuleHandleW,
    UI::{HiDpi::*, Input::KeyboardAndMouse::*, WindowsAndMessaging::*},
};

const TICK: usize = 1;
const EYES: usize = 2;
const TURN: usize = 3;
/// news from the extension / the screen's size changed (handled once nothing else is going on)
const WM_NEWS: u32 = WM_APP + 1;
const WM_SCREEN: u32 = WM_APP + 2;
const SIZES: [(&str, f32); 4] = [("Small", 0.8), ("Normal", 1.0), ("Large", 1.5), ("Extra large", 2.0)];
const M_SPECIAL: usize = 1;
const M_JUMP: usize = 2;
const M_BOUNCE: usize = 3;
const M_RESET: usize = 4;
const M_HIDE: usize = 5;
const M_STRIP: usize = 6;
const M_TIME: usize = 7;
const M_PC: usize = 8;
const M_PC_STOP: usize = 9;
const M_SIZE: usize = 10;
const M_LOOK: usize = 1000;

static NEWS: Mutex<Vec<Value>> = Mutex::new(Vec::new());
static HWND_OF: AtomicIsize = AtomicIsize::new(0);

const SMOOTH_STEP: u32 = 1;

struct Pet {
    look: Look,
    frame: Frame,
    dpi: f32,
    /// where he stands (the window is this plus the bounce)
    home: (i32, i32),
    lift: i32,
    since: Instant,
    jump: Option<Instant>,
    special: Option<Instant>,
    special_s: f32,
    /// the head's height in the picture
    head: Cell<i32>,
    calm: bool,
    /// Take turns: how long each look stays (ms) and the looks
    turn: (u64, Vec<String>),
    looks: Vec<(String, String)>,
    worn: String,
    look_key: String,
    /// he reads his answers aloud (the extension does the talking)
    voice: bool,
    act_at: u64,
    move_every: u64,
    drag: Option<(POINT, (i32, i32), bool)>,
}
thread_local! {
    static PET: RefCell<Option<Pet>> = const { RefCell::new(None) };
    /// in the air: every frame of the screen, not a timer's uneven steps
    static SMOOTH: Cell<bool> = const { Cell::new(false) };
    static CLICKED: Cell<Option<Instant>> = const { Cell::new(None) };
    /// shown / hidden here, when
    static WANT: RefCell<Option<(bool, u64)>> = const { RefCell::new(None) };
}

fn now() -> u64 { SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64) }

impl Pet {
    fn size(&self) -> f32 { let v = win::get("petScale").as_f64().unwrap_or(1.0) as f32; if SIZES.iter().any(|s| s.1 == v) { v } else { 1.0 } }
    fn scale(&self) -> f32 { self.size() * self.dpi }
    fn px(&self) -> (i32, i32) { ((art::ROOM.0 * self.scale()).round() as i32, (art::ROOM.1 * self.scale()).round() as i32) }
    fn bounce(&self) -> bool { win::is("petBounce", false) && !self.calm }
    /// Keeps him on the usable part of the screen he is on.
    fn clamp(&mut self) {
        let (w, h) = self.px();
        let r = RECT { left: self.home.0, top: self.home.1, right: self.home.0 + w, bottom: self.home.1 + h };
        let a = work_area(&r);
        self.home = (self.home.0.min(a.right - w).max(a.left), self.home.1.min(a.bottom - h - self.under()).max(a.top));
    }
    /// The room the time takes under his feet.
    fn under(&self) -> i32 { if pill::on() { (pill::ROOM * self.scale()) as i32 } else { 0 } }
    fn reset(&mut self) {
        let (w, h) = self.px();
        let a = work_area(&RECT { left: 0, top: 0, right: 1, bottom: 1 });
        self.home = (a.right - w - (24.0 * self.dpi) as i32, a.bottom - h - (90.0 * self.dpi) as i32);
    }
    /// Hands the current frame to Windows (only when the picture itself changes).
    fn show(&self, hwnd: HWND) {
        self.place_time();
        let Ok(p) = art::draw(&self.look.svg, &self.look.color, self.frame, self.scale()) else { return };
        if win::hidden() { if let Some(d) = std::env::var_os("PCM_SHOTS") { let _ = p.save_png(std::path::PathBuf::from(d).join("ranky.png")); } }
        let (w, h) = (p.width() as i32, p.height() as i32);
        self.head.set(p.data().chunks_exact(4).position(|c| c[3] > 200).map_or(0, |i| i as i32 / w));
        unsafe {
            let mut bi: BITMAPINFO = std::mem::zeroed();
            bi.bmiHeader = BITMAPINFOHEADER { biSize: size_of::<BITMAPINFOHEADER>() as u32, biWidth: w, biHeight: -h, biPlanes: 1, biBitCount: 32, biCompression: BI_RGB, ..std::mem::zeroed() };
            let mut bits = null_mut();
            let dc = CreateCompatibleDC(null_mut());
            let bmp = CreateDIBSection(dc, &bi, DIB_RGB_COLORS, &mut bits, null_mut(), 0);
            if !bmp.is_null() {
                let out = std::slice::from_raw_parts_mut(bits as *mut u8, (w * h * 4) as usize);
                for (o, i) in out.chunks_exact_mut(4).zip(p.data().chunks_exact(4)) { o.copy_from_slice(&[i[2], i[1], i[0], i[3]]); }
                let old = SelectObject(dc, bmp);
                let (pos, size, zero) = (POINT { x: self.home.0, y: self.home.1 + self.lift }, SIZE { cx: w, cy: h }, POINT { x: 0, y: 0 });
                let blend = BLENDFUNCTION { BlendOp: AC_SRC_OVER as u8, BlendFlags: 0, SourceConstantAlpha: 255, AlphaFormat: AC_SRC_ALPHA as u8 };
                UpdateLayeredWindow(hwnd, null_mut(), &pos, &size, dc, &zero, 0, &blend, ULW_ALPHA);
                SelectObject(dc, old);
                DeleteObject(bmp);
            }
            DeleteDC(dc);
        }
    }
    fn place(&self, hwnd: HWND) { unsafe { SetWindowPos(hwnd, null_mut(), self.home.0, self.home.1 + self.lift, 0, 0, SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE); } self.place_time(); self.place_bubble(); }
    fn place_time(&self) {
        let (w, h) = self.px();
        let a = work_area(&RECT { left: self.home.0, top: self.home.1, right: self.home.0 + w, bottom: self.home.1 + h });
        pill::follow(self.home.0 + w / 2, self.home.1 + h, a.bottom, self.scale());
    }
    fn place_bubble(&self) {
        if !bubble::open() { return; }
        let (w, h) = self.px();
        let a = work_area(&RECT { left: self.home.0, top: self.home.1, right: self.home.0 + w, bottom: self.home.1 + h });
        bubble::place(self.home.0 + w / 2, self.home.1 + self.head.get(), self.home.1 + h + self.under(), &a);
    }
    /// One step of whatever is moving. Returns how long until the next one, 0 = nothing moves.
    fn step(&mut self, hwnd: HWND) -> u32 {
        let mut frame = if self.frame == Frame::Blink { Frame::Blink } else { Frame::Idle };
        let mut next = 0;
        if let Some(t) = self.special {
            let k = t.elapsed().as_secs_f32() / self.special_s; // the pose times of the page: 19, 45, 72 %
            if k >= 1.0 { self.special = None } else { next = 100; frame = if k < 0.19 { Frame::Idle } else { Frame::Pose(if k < 0.45 { 1 } else if k < 0.72 { 2 } else { 3 }) }; }
        }
        let mut lift = 0.0;
        if let Some(t) = self.jump {
            let k = t.elapsed().as_secs_f32() / 0.75;
            if k >= 1.0 { self.jump = None } else { next = SMOOTH_STEP; lift = -35.0 * 4.0 * k * (1.0 - k); }
        } else if self.bounce() && self.drag.is_none() {
            next = if next == 0 { 66 } else { next };
            lift = -2.0 * (1.0 - (self.since.elapsed().as_secs_f32() / 2.6 * std::f32::consts::TAU).cos());
        }
        let lift = (lift * self.scale()).round() as i32;
        if frame != self.frame { self.frame = frame; self.lift = lift; self.show(hwnd); } else if lift != self.lift { self.lift = lift; self.place(hwnd); }
        next
    }
}

fn work_area(r: &RECT) -> RECT {
    unsafe {
        let mut m = MONITORINFO { cbSize: size_of::<MONITORINFO>() as u32, ..std::mem::zeroed() };
        GetMonitorInfoW(MonitorFromRect(r, MONITOR_DEFAULTTONEAREST), &mut m);
        m.rcWork
    }
}
/// The timer runs only while something moves.
fn go(hwnd: HWND) {
    let next = PET.with_borrow_mut(|p| p.as_mut().map_or(0, |p| p.step(hwnd)));
    SMOOTH.set(next == SMOOTH_STEP);
    unsafe { if next > 0 && next != SMOOTH_STEP { SetTimer(hwnd, TICK, next, None); } else { KillTimer(hwnd, TICK); } }
}

pub fn open_menu() { menu(HWND_OF.load(Ordering::Relaxed) as HWND); }
fn menu(hwnd: HWND) {
    let Some((poses, bounce, size, looks, worn)) = PET.with_borrow(|p| p.as_ref().map(|p| (art::has_poses(&p.look.svg), p.bounce(), p.size(), p.looks.clone(), p.worn.clone()))) else { return };
    unsafe {
        let (m, sub) = (CreatePopupMenu(), CreatePopupMenu());
        for (i, (name, v)) in SIZES.iter().enumerate() { AppendMenuW(sub, MF_STRING | if *v == size { MF_CHECKED } else { 0 }, M_SIZE + i, wide(name).as_ptr()); }
        if poses { AppendMenuW(m, MF_STRING, M_SPECIAL, wide("Special move").as_ptr()); }
        AppendMenuW(m, MF_STRING, M_JUMP, wide("Jump").as_ptr());
        AppendMenuW(m, MF_STRING | if bounce { MF_CHECKED } else { 0 }, M_BOUNCE, wide("Bounce").as_ptr());
        AppendMenuW(m, MF_POPUP, sub as usize, wide("Size").as_ptr());
        let lm = CreatePopupMenu();
        for (i, (id, name)) in looks.iter().enumerate() { AppendMenuW(lm, MF_STRING | if *id == worn { MF_CHECKED } else { 0 }, M_LOOK + i, wide(&name.replace('&', "&&")).as_ptr()); }
        AppendMenuW(m, MF_POPUP | if looks.is_empty() { MF_GRAYED } else { 0 }, lm as usize, wide("Look").as_ptr());
        AppendMenuW(m, MF_STRING | if win::is("hiddenByExt", false) { 0 } else { MF_CHECKED }, M_STRIP, wide("Show taskbar tracker").as_ptr());
        // the taskbar tracker shows it already: nothing to add while that is there
        let bar = !win::is("hiddenByExt", false);
        AppendMenuW(m, MF_STRING | if win::is("petTime", true) { MF_CHECKED } else { 0 }, M_TIME, wide(if bar { "Show time under Ranky (when the taskbar tracker is hidden)" } else { "Show time under Ranky" }).as_ptr());
        AppendMenuW(m, MF_STRING | if win::is("pcCmds", false) { MF_CHECKED } else { 0 }, M_PC, wide("Allow PC commands (lock, volume, open apps, shut down…)").as_ptr());
        if let Some((what, s)) = pc::counting(win::now()) { AppendMenuW(m, MF_STRING, M_PC_STOP, wide(&format!("Cancel: {what} ({s} s)")).as_ptr()); }
        AppendMenuW(m, MF_STRING, M_RESET, wide("Reset position").as_ptr());
        AppendMenuW(m, MF_SEPARATOR, 0, null());
        AppendMenuW(m, MF_STRING, M_HIDE, wide("Hide Ranky").as_ptr());
        let mut at = POINT { x: 0, y: 0 };
        GetCursorPos(&mut at);
        SetForegroundWindow(hwnd); // else the menu stays open after a click elsewhere
        let pick = TrackPopupMenu(m, TPM_RETURNCMD | TPM_RIGHTBUTTON, at.x, at.y, 0, hwnd, null()) as usize;
        DestroyMenu(m);
        if pick == M_HIDE { set_shown(false); return; }
        if pick == M_STRIP { strip::toggle(); return; }
        if pick == M_PC { win::put("pcCmds", json!(!win::is("pcCmds", false))); pc::cancel(); return; }
        if pick == M_PC_STOP { pc::cancel(); say("Okay, cancelled."); return; }
        if pick == M_TIME { win::put("petTime", json!(!win::is("petTime", true))); pill::look(); return; }
        PET.with_borrow_mut(|p| {
            let Some(p) = p.as_mut() else { return };
            match pick {
                n if n >= M_LOOK && n < M_LOOK + looks.len() => { p.worn = looks[n - M_LOOK].0.clone(); link::push(json!({ "type": "petLook", "look": p.worn })); } // the extension answers with its picture
                M_SPECIAL => p.special = Some(Instant::now()),
                M_JUMP => p.hop(),
                M_BOUNCE => { win::put("petBounce", json!(!bounce)); p.since = Instant::now(); }
                M_RESET => { p.reset(); win::put("petBounds", Value::Null); p.place(hwnd); }
                n if n >= M_SIZE && n < M_SIZE + SIZES.len() => {
                    let (w, h) = p.px();
                    win::put("petScale", json!(SIZES[n - M_SIZE].1));
                    let (w2, h2) = p.px(); // his feet stay where they were
                    p.home = (p.home.0 + (w - w2) / 2, p.home.1 + h - h2);
                    p.clamp(); p.remember(); p.show(hwnd);
                }
                _ => {}
            }
        });
        go(hwnd);
    }
}
impl Pet {
    /// A click during a jump doesn't start it over in mid-air.
    fn hop(&mut self) { if self.jump.is_none() { self.jump = Some(Instant::now()); } }
    fn remember(&mut self) { win::put("petBounds", json!({ "x": self.home.0, "y": self.home.1 })); }
}

unsafe extern "system" fn on(hwnd: HWND, msg: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    match msg {
        WM_TIMER if w == TICK => go(hwnd),
        WM_TIMER if w == EYES => { // open for 4.4 s, shut for 0.12 s
            let shut = PET.with_borrow_mut(|p| {
                let Some(p) = p.as_mut() else { return false };
                if p.special.is_some() || p.drag.is_some() { return false; }
                let shut = p.frame != Frame::Blink;
                p.frame = if shut { Frame::Blink } else { Frame::Idle };
                p.show(hwnd);
                shut
            });
            SetTimer(hwnd, EYES, if shut { 120 } else { 4400 }, None);
        }
        WM_TIMER if w == TURN => { turn(hwnd, false); }
        WM_NEWS => { let news = std::mem::take(&mut *NEWS.lock().unwrap()); for n in news { hear(hwnd, n); } }
        WM_SCREEN => PET.with_borrow_mut(|p| if let Some(p) = p {
            p.dpi = GetDpiForWindow(hwnd) as f32 / 96.0;
            if p.drag.is_none() { p.clamp(); }
            p.show(hwnd);
        }),
        WM_LBUTTONDOWN => {
            let mut at = POINT { x: 0, y: 0 };
            GetCursorPos(&mut at);
            SetCapture(hwnd);
            PET.with_borrow_mut(|p| if let Some(p) = p { p.drag = Some((at, p.home, false)); });
        }
        WM_MOUSEMOVE => {
            let mut at = POINT { x: 0, y: 0 };
            GetCursorPos(&mut at);
            PET.with_borrow_mut(|p| {
                let Some(p) = p else { return };
                let Some((from, home, moved)) = p.drag else { return };
                let (dx, dy) = (at.x - from.x, at.y - from.y);
                if !moved && dx.abs() + dy.abs() < 5 { return; }
                if !moved && page::chat_open() { page::on_main(page::close_chat); }
                p.drag = Some((from, home, true));
                p.home = (home.0 + dx, home.1 + dy);
                p.lift = 0;
                p.place(hwnd);
            });
        }
        WM_LBUTTONUP => {
            let clicked = PET.with_borrow_mut(|p| {
                let Some(p) = p else { return false };
                match p.drag.take() {
                    Some((_, _, true)) => { p.clamp(); p.place(hwnd); p.remember(); p.since = Instant::now(); }
                    Some(_) => return true,
                    None => {}
                }
                false
            });
            ReleaseCapture();
            // the second click of a double one doesn't close what the first opened
            if clicked && CLICKED.replace(Some(Instant::now())).is_none_or(|t| t.elapsed().as_millis() > GetDoubleClickTime() as u128) { page::ranky_clicked(); }
            go(hwnd);
        }
        WM_CAPTURECHANGED => PET.with_borrow_mut(|p| if let Some(p) = p { if p.drag.take().is_some_and(|d| d.2) { p.clamp(); p.remember(); } }),
        WM_RBUTTONUP => menu(hwnd),
        WM_DPICHANGED | WM_DISPLAYCHANGE => { PostMessageW(hwnd, WM_SCREEN, 0, 0); } // can arrive in the middle of a move

        WM_DESTROY => PostQuitMessage(0),
        _ => return DefWindowProcW(hwnd, msg, w, l),
    }
    0
}

/// Wears a look; a picture that can't be drawn is left out.
fn wear(hwnd: HWND, look: Look) -> bool {
    PET.with_borrow_mut(|p| {
        let Some(p) = p.as_mut() else { return false };
        if p.look == look { return false; }
        if art::draw(&look.svg, &look.color, Frame::Idle, 0.2).is_err() { return false; }
        p.look = look;
        p.frame = Frame::Idle;
        p.show(hwnd);
        unsafe { if art::has_eyes(&p.look.svg) { SetTimer(hwnd, EYES, 4400, None); } else { KillTimer(hwnd, EYES); } }
        true
    })
}
fn special(hwnd: HWND) {
    PET.with_borrow_mut(|p| if let Some(p) = p { if !p.calm { if art::has_poses(&p.look.svg) { p.special = Some(Instant::now()); } else { p.hop(); } } });
    go(hwnd);
}
/// Take turns / Play its moves every N minutes: on the clock, the same moment as the sidebar Ranky.
fn turn(hwnd: HWND, first: bool) {
    let Some(((ms, keys), every, color)) = PET.with_borrow(|p| p.as_ref().map(|p| (p.turn.clone(), p.move_every, p.look.color.clone()))) else { return };
    let (t, mut next, mut moved) = (now(), u64::MAX, false);
    if keys.len() > 1 {
        if let Ok(svg) = fs::read_to_string(link::look_file(&crate::dir(), &keys[(t / ms) as usize % keys.len()])) { moved = wear(hwnd, Look { svg, color }); }
        next = ms - t % ms;
    }
    if every > 0 { let e = every * 60000; moved |= t % e < 1000; next = next.min(e - t % e); }
    if moved && !first { special(hwnd); }
    unsafe { if next < u64::MAX { SetTimer(hwnd, TURN, next.min(3_600_000) as u32 + 20, None); } else { KillTimer(hwnd, TURN); } }
}
fn hide(hwnd: HWND) {
    link::UP.store(false, Ordering::Relaxed);
    win::put("petUp", json!(false));
    bubble::close();
    page::close_chat();
    unsafe { ShowWindow(hwnd, SW_HIDE); }
    pill::look();
}
pub fn shown() -> bool { win::is("petUp", true) }
/// Hidden or called back here; the extension follows.
pub fn set_shown(on: bool) {
    let hwnd = HWND_OF.load(Ordering::Relaxed) as HWND;
    WANT.set(Some((on, now())));
    link::push(json!({ "type": "petDesktop", "on": on }));
    if on { win::put("petUp", json!(true)); up(hwnd); } else { hide(hwnd); }
}
fn up(hwnd: HWND) { pill::look(); if !win::hidden() { unsafe { ShowWindow(hwnd, SW_SHOWNOACTIVATE); } link::UP.store(true, Ordering::Relaxed); } }
/// His place on the screen (px), his head's height, that screen's free part, its scaling.
pub fn spot() -> (RECT, i32, RECT, f32) {
    PET.with_borrow(|p| p.as_ref().map(|p| {
        let (w, h) = p.px();
        let r = RECT { left: p.home.0, top: p.home.1, right: p.home.0 + w, bottom: p.home.1 + h };
        (r, p.home.1 + p.head.get(), work_area(&r), p.dpi)
    })).unwrap_or_else(strip::spot)
}
pub fn voice() -> Value { json!({ "voice": PET.with_borrow(|p| p.as_ref().is_some_and(|p| p.voice)) }) }
/// From any thread: an answer that came after the chat was closed.
pub fn say(text: &str) {
    let text = text.to_string();
    page::on_main(move || {
        if !shown() || bubble::waiting() { return; }
        let dpi = PET.with_borrow(|p| p.as_ref().map_or(1.0, |p| p.dpi));
        bubble::say(&text, "", "", dpi, 8000);
        PET.with_borrow(|p| if let Some(p) = p { p.place_bubble(); });
    });
}
/// The palette colour the strip's face wears too.
pub fn color() -> String { PET.with_borrow(|p| p.as_ref().map_or(String::new(), |p| p.look.color.clone())) }
/// What the extension sent (background.js deskPet).
fn hear(hwnd: HWND, v: Value) {
    let text = |k: &str, n: usize| v[k].as_str().unwrap_or("").chars().take(n).collect::<String>();
    // shown or hidden here a moment ago: that holds until the extension has it too
    let want = WANT.with_borrow_mut(|w| { if w.is_some_and(|(on, at)| on == (v["on"] == true) || now() > at + 120_000) { *w = None; } w.map(|w| w.0) });
    if v["on"] != true || want == Some(false) {
        if want != Some(true) { hide(hwnd); }
        return;
    }
    let svg = v["svg"].as_str().filter(|s| s.len() <= 1_500_000).unwrap_or("");
    let turning = v["turn"]["keys"].as_array().is_some_and(|k| k.len() > 1);
    let look = Look { svg: svg.into(), color: text("color", 60) };
    let Some((changed, act_new, dpi)) = PET.with_borrow_mut(|p| p.as_mut().map(|p| {
        let key = text("lookKey", 90);
        let changed = !p.look_key.is_empty() && !key.is_empty() && key != p.look_key;
        p.look_key = key;
        p.calm = v["calm"] == true;
        p.voice = v["voice"] == true;
        p.move_every = v["moveEvery"].as_u64().unwrap_or(0).min(240);
        p.special_s = v["moveMs"].as_f64().filter(|m| (500.0..=10000.0).contains(m)).unwrap_or(4000.0) as f32 / 1000.0;
        p.turn = if turning { (v["turn"]["ms"].as_u64().unwrap_or(0).clamp(1000, 3_600_000), v["turn"]["keys"].as_array().unwrap().iter().filter_map(|k| k.as_str().map(String::from)).take(500).collect()) } else { (0, Vec::new()) };
        p.looks = v["looks"].as_array().into_iter().flatten().filter_map(|l| Some((l["id"].as_str()?.to_string(), l["name"].as_str()?.chars().take(40).collect()))).take(60).collect();
        p.worn = text("look", 30);
        let at = v["actAt"].as_u64().unwrap_or(0);
        let new = at > p.act_at && now().saturating_sub(at) < 90_000;
        p.act_at = p.act_at.max(at);
        (changed, new, p.dpi)
    })) else { return };
    page::tell(page::Kind::Chat, "pet", voice());
    // remembered, so he is himself at the next start, before the extension's first word
    let turned = win::get("petTurn").is_object();
    win::put("petTurn", if turning { json!({ "ms": v["turn"]["ms"], "keys": v["turn"]["keys"], "color": look.color }) } else { Value::Null });
    if turning { PET.with_borrow_mut(|p| if let Some(p) = p { p.look.color = look.color.clone(); }); }
    else if !svg.is_empty() && (wear(hwnd, look.clone()) || (turned && PET.with_borrow(|p| p.as_ref().is_some_and(|p| p.look == look)))) { write("look.json", &json!({ "svg": look.svg, "color": look.color }).to_string()); }
    win::put("petUp", json!(true));
    up(hwnd);
    turn(hwnd, true);
    if changed && !turning { special(hwnd); }
    if !act_new { return; }
    let (kind, say) = (text("act", 20), text("actText", 2000));
    match kind.as_str() {
        "done" if v["moveDone"] != false => special(hwnd),
        "over" if v["moveOver"] != false => special(hwnd),
        "reminder" | "slack" | "meeting" | "note" => { PET.with_borrow_mut(|p| if let Some(p) = p { if !p.calm { p.hop(); } }); go(hwnd); }
        "done" | "over" => {}
        _ => return,
    }
    if say.is_empty() || bubble::waiting() { return; }
    let id = |r: &str| r.starts_with("rem-") && r.len() <= 84 && r.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_');
    let rem = if kind == "reminder" { text("actRem", 90) } else { String::new() };
    let rem = if id(&rem) { rem } else { String::new() };
    let url = text("actUrl", 500);
    let url = if url.starts_with("https://app.clickup.com/") { url } else { String::new() };
    bubble::say(&say, &url, &rem, dpi, if rem.is_empty() { (6000 + say.chars().count() as u32 * 40).min(15000) } else { 0 });
    PET.with_borrow(|p| if let Some(p) = p { p.place_bubble(); });
}

pub fn run(look: Look) {
    unsafe {
        SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
        win::load_settings();
        let port = std::env::var("PCM_PORT").ok().and_then(|p| p.parse().ok()).unwrap_or(47615);
        let link = || link::start(port, crate::dir(), |v| {
            NEWS.lock().unwrap().push(v);
            let h = HWND_OF.load(Ordering::Relaxed);
            if h != 0 { PostMessageW(h as HWND, WM_NEWS, 0, 0); }
        }, work::heard, work::says);
        let mut linked = link();
        // just updated: the version before is still closing
        if std::env::args().any(|a| a == "--updated") { for _ in 0..40 { if linked { break; } std::thread::sleep(Duration::from_millis(250)); linked = link(); } }
        if !linked {
            if std::env::var("PCM_HIDDEN").is_err() { MessageBoxW(null_mut(), wide("The ClickUp Tracker is already running, and only one can talk to the extension.\n\nQuit it first (right-click its icon by the clock, then Quit), and start this one again.").as_ptr(), wide("Ranky (light version)").as_ptr(), MB_OK | MB_ICONINFORMATION); }
            return;
        }
        let (class, title, inst) = (wide("PcmRanky"), wide("Ranky"), GetModuleHandleW(null()));
        RegisterClassW(&WNDCLASSW { lpfnWndProc: Some(on), hInstance: inst, lpszClassName: class.as_ptr(), hCursor: LoadCursorW(null_mut(), IDC_HAND), ..std::mem::zeroed() });
        let hwnd = CreateWindowExW(WS_EX_LAYERED | WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE, class.as_ptr(), title.as_ptr(), WS_POPUP, 0, 0, 10, 10, null_mut(), null_mut(), inst, null());
        if hwnd.is_null() { return; }
        let mut p = Pet { look, frame: Frame::Idle, dpi: GetDpiForWindow(hwnd) as f32 / 96.0, home: (0, 0), lift: 0, since: Instant::now(), jump: None, special: None, special_s: 4.0, head: Cell::new(0), calm: false, turn: (0, Vec::new()), looks: Vec::new(), worn: String::new(), look_key: String::new(), voice: false, act_at: 0, move_every: 0, drag: None };
        let t = win::get("petTurn");
        if let (Some(ms), Some(k)) = (t["ms"].as_u64(), t["keys"].as_array()) {
            p.turn = (ms.clamp(1000, 3_600_000), k.iter().filter_map(|k| k.as_str().map(String::from)).take(500).collect());
            p.look.color = t["color"].as_str().unwrap_or("").into();
        }
        let spot = win::get("petBounds");
        match (spot["x"].as_i64(), spot["y"].as_i64()) { (Some(x), Some(y)) => { p.home = (x as i32, y as i32); p.clamp(); } _ => p.reset() }
        p.show(hwnd);
        PET.set(Some(p));
        HWND_OF.store(hwnd as isize, Ordering::Relaxed);
        turn(hwnd, true);
        PostMessageW(hwnd, WM_NEWS, 0, 0); // what came in while the window was being made
        if shown() { up(hwnd); }
        page::start();
        pill::start();
        strip::start();
        crate::selfup::start();
        if PET.with_borrow(|p| p.as_ref().is_some_and(|p| art::has_eyes(&p.look.svg))) { SetTimer(hwnd, EYES, 4400, None); }
        go(hwnd);
        let mut m: MSG = std::mem::zeroed();
        loop {
            if !SMOOTH.get() {
                if GetMessageW(&mut m, null_mut(), 0, 0) <= 0 { return; }
                TranslateMessage(&m);
                DispatchMessageW(&m);
                continue;
            }
            while PeekMessageW(&mut m, null_mut(), 0, 0, PM_REMOVE) != 0 { if m.message == WM_QUIT { return; } DispatchMessageW(&m); }
            if SMOOTH.get() { go(hwnd); }
            if DwmFlush() < 0 { std::thread::sleep(Duration::from_millis(8)); } // waits for the screen's next frame
        }
    }
}
