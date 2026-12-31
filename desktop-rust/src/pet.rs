//! Ranky's window: a see-through one ("layered" on Windows). The system keeps the picture itself and lets clicks through
//! wherever it is empty; moving him only moves the window. No timer runs while he has nothing to do.
#[cfg(not(windows))]
use crate::w32::{self, *};
use crate::{art::{self, Frame}, bubble, files, link, page, pc, pill, plan, selfup, strip, win::{self, wide, write}, work, Look};
use serde_json::{json, Value};
use std::{cell::{Cell, RefCell}, fs, ptr::{null, null_mut}, sync::{atomic::{AtomicIsize, Ordering}, Mutex}, time::{Duration, Instant, SystemTime, UNIX_EPOCH}};
#[cfg(windows)]
use windows_sys::Win32::{
    Foundation::*, Graphics::Gdi::*,
    UI::{HiDpi::*, Input::KeyboardAndMouse::*, WindowsAndMessaging::*},
};

const TICK: usize = 1;
const EYES: usize = 2;
const TURN: usize = 3;
/// news from the extension / the screen's size changed (handled once nothing else is going on)
const WM_NEWS: u32 = WM_APP + 1;
const WM_SCREEN: u32 = WM_APP + 2;
const SIZES: [(&str, f32); 4] = [("Small", 0.8), ("Normal", 1.0), ("Large", 1.5), ("Extra large", 2.0)];
const VISIT: usize = 4;
/// tests: a line of his menu
const WM_PICK: u32 = WM_APP + 9;

static NEWS: Mutex<Vec<Value>> = Mutex::new(Vec::new());
static HWND_OF: AtomicIsize = AtomicIsize::new(0);

struct Row { id: String, name: String, set: String, pin: bool }
/// How he talks and brings notices: the extension's settings (it does the talking).
#[derive(Default)]
struct Talk { known: bool, on: bool, news: bool, notices: bool, voices: Vec<String>, voice: String, pitch: f64, rate: f64 }
struct Pet {
    look: Look,
    frame: Frame,
    dpi: f32,
    /// where he stands (the window is this plus the bounce)
    home: (i32, i32),
    lift: i32,
    since: Instant,
    special: Option<Instant>,
    special_s: f32,
    /// the head's height in the picture
    head: Cell<i32>,
    calm: bool,
    /// how long one bounce takes (s)
    beat: f32,
    /// Take turns: how long each look stays (ms) and the looks
    turn: (u64, Vec<String>),
    looks: Vec<Row>,
    worn: String,
    look_key: String,
    talk: Talk,
    kept: String,
    /// on a visit to the screen in use: where he lives
    from: Option<(i32, i32)>,
    act_at: u64,
    /// minutes; -1 = again and again, with a second between
    move_every: f64,
    drag: Option<(POINT, (i32, i32), bool)>,
}
thread_local! {
    static PET: RefCell<Option<Pet>> = const { RefCell::new(None) };
    static CLICKED: Cell<Option<Instant>> = const { Cell::new(None) };
    /// switched here, the extension doesn't have it yet: what, how, when
    static HOLD: RefCell<Vec<(&'static str, bool, u64)>> = const { RefCell::new(Vec::new()) };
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
        let w = p.width() as i32;
        self.head.set(p.data().chunks_exact(4).position(|c| c[3] > 200).map_or(0, |i| i as i32 / w));
        #[cfg(not(windows))]
        w32::picture(hwnd, &p, self.home.0, self.home.1 + self.lift, 255);
        #[cfg(windows)]
        unsafe {
            let mut bi: BITMAPINFO = std::mem::zeroed();
            let h = p.height() as i32;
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
    /// Only he moves, not the time under him or his bubble.
    fn moved(&self, hwnd: HWND) { unsafe { SetWindowPos(hwnd, null_mut(), self.home.0, self.home.1 + self.lift, 0, 0, SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE); } }
    fn place(&self, hwnd: HWND) { self.moved(hwnd); self.place_time(); self.place_bubble(); }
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
        if self.bounce() && self.drag.is_none() {
            next = 16; // he moves a whole pixel at a time: each one has to come on time
            lift = -2.0 * (1.0 - (self.since.elapsed().as_secs_f32() / self.beat * std::f32::consts::TAU).cos());
        }
        let lift = (lift * self.scale()).round() as i32;
        if frame != self.frame { self.frame = frame; self.lift = lift; self.show(hwnd); } else if lift != self.lift { self.lift = lift; self.moved(hwnd); }
        next
    }
}

#[cfg(not(windows))]
fn work_area(r: &RECT) -> RECT { w32::screen_at(POINT { x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 }).work }
#[cfg(windows)]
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
    unsafe { if next > 0 { SetTimer(hwnd, TICK, next, None); } else { KillTimer(hwnd, TICK); } }
}

pub fn open_menu() { menu(HWND_OF.load(Ordering::Relaxed) as HWND); }
/// What a line of his menu does.
#[derive(Clone)]
enum Pick { None, Dashboard, Look(String), Voice, News, Hush, Sound(String, f64, f64), Calm, Bounce, Notices, Visit, Special, Size(f32), Strip, Time, Pc, PcStop, PlanStop, Reset, Hide, Update, Auto, Restart, Quit }
/// The four styles of General › Ranky talks.
const STYLES: [(&str, f64, f64); 4] = [("Bright", 1.3, 1.05), ("Tiny robot", 1.6, 1.12), ("Friendly", 1.1, 1.0), ("Calm", 0.95, 0.9)];
struct Lines { picks: Vec<Pick>, names: Vec<String> }
impl Lines {
    fn add(&mut self, m: HMENU, name: &str, on: Option<bool>, live: bool, pick: Pick) {
        self.picks.push(pick);
        self.names.push(format!("{}{name}", if on == Some(true) { "[x] " } else { "" }));
        let how = MF_STRING | if live { 0 } else { MF_GRAYED } | if on == Some(true) { MF_CHECKED } else { 0 };
        unsafe { AppendMenuW(m, how, self.picks.len(), wide(&name.replace('&', "&&")).as_ptr()); }
    }
    fn sub(&self, m: HMENU, name: &str, live: bool) -> HMENU { unsafe { let s = CreatePopupMenu(); AppendMenuW(m, MF_POPUP | if live { 0 } else { MF_GRAYED }, s as usize, wide(&name.replace('&', "&&")).as_ptr()); s } }
    fn line(&self, m: HMENU) { unsafe { AppendMenuW(m, MF_SEPARATOR, 0, null()); } }
}
fn nice(voice: &str) -> String {
    let v = voice.strip_prefix("Microsoft ").unwrap_or(voice);
    v.split(" - English").next().unwrap_or(v).replace(" Online (Natural)", " (natural)")
}
fn build(m: HMENU, p: &Pet) -> Lines {
    let mut l = Lines { picks: Vec::new(), names: Vec::new() };
    l.add(m, "Open dashboard", None, !link::main_ext(&crate::dir()).is_empty(), Pick::Dashboard);
    if art::has_poses(&p.look.svg) { l.add(m, "Special move", None, !p.calm, Pick::Special); }
    looks(&mut l, m, p);
    let s = l.sub(m, "Size", true);
    for (name, v) in SIZES { l.add(s, name, Some(v == p.size()), true, Pick::Size(v)); }
    l.line(m);
    // the extension does the talking: nothing to switch before it has said how things stand
    let t = &p.talk;
    if !t.known { l.add(m, "Waiting for the extension (up to a minute, keep Chrome open)…", None, false, Pick::None); }
    l.add(m, "Voice", Some(t.on), t.known, Pick::Voice);
    l.add(m, "Say notifications out loud", Some(t.on && t.news), t.on, Pick::News);
    if t.on { l.add(m, "Stop talking now", None, true, Pick::Hush); }
    let s = l.sub(m, "Choose voice", t.known);
    for v in &t.voices { l.add(s, &nice(v), Some(t.on && *v == t.voice), true, Pick::Sound(v.clone(), t.pitch, t.rate)); }
    if !t.voices.is_empty() { l.line(s); }
    for (name, pitch, rate) in STYLES { l.add(s, name, Some(t.on && (t.pitch - pitch).abs() < 0.01 && (t.rate - rate).abs() < 0.01), true, Pick::Sound(t.voice.clone(), pitch, rate)); }
    l.line(m);
    l.add(m, "Bring my notifications (instead of pop-ups)", Some(t.notices), t.known, Pick::Notices);
    l.add(m, "Come to my screen for notices", Some(win::is("petVisit", true)), true, Pick::Visit);
    l.add(m, "Light Ranky (still, no animations)", Some(p.calm), t.known, Pick::Calm);
    l.add(m, "Bounce", Some(p.bounce()), !p.calm, Pick::Bounce);
    l.line(m);
    let bar = !win::is("hiddenByExt", false);
    l.add(m, "Show taskbar tracker", Some(bar), true, Pick::Strip);
    // the taskbar tracker shows it already: nothing to add while that is there
    l.add(m, if bar { "Show time under Ranky (when the taskbar tracker is hidden)" } else { "Show time under Ranky" }, Some(win::is("petTime", true)), true, Pick::Time);
    l.add(m, "Allow PC commands (lock, volume, open apps, shut down…)", Some(win::is("pcCmds", false)), true, Pick::Pc);
    if let Some((what, s)) = pc::counting(win::now()) { l.add(m, &format!("Cancel: {what} ({s} s)"), None, true, Pick::PcStop); }
    if let Some(what) = plan::label() { l.add(m, &format!("Cancel the plan: {what}"), None, true, Pick::PlanStop); }
    l.add(m, "Reset position", None, true, Pick::Reset);
    l.line(m);
    l.add(m, "Hide Ranky", None, true, Pick::Hide);
    l.line(m);
    l.add(m, selfup::NAME, None, false, Pick::None);
    l.add(m, &selfup::line(), None, true, Pick::Update);
    l.add(m, "Update by itself", Some(selfup::on()), true, Pick::Auto);
    l.line(m);
    l.add(m, "Restart ClickUp Tracker", None, true, Pick::Restart);
    l.add(m, "Quit ClickUp Tracker", None, true, Pick::Quit);
    l
}
/// Ranky and his costumes, the pinned looks, then the own ones, a menu per set when there are several.
fn looks(l: &mut Lines, m: HMENU, p: &Pet) {
    let lm = l.sub(m, "Look", !p.looks.is_empty());
    let own = |x: &&Row| x.id.starts_with("pin:");
    let add = |l: &mut Lines, m: HMENU, x: &Row, star: &str| l.add(m, &format!("{star}{}", x.name), Some(x.id == p.worn), true, Pick::Look(x.id.clone()));
    for x in p.looks.iter().filter(|x| !own(x)) { add(l, lm, x, ""); }
    if p.looks.iter().any(|x| x.pin) { l.line(lm); for x in p.looks.iter().filter(|x| x.pin) { add(l, lm, x, "★ "); } }
    let mut sets: Vec<&str> = Vec::new();
    for x in p.looks.iter().filter(own) { if !sets.contains(&x.set.as_str()) { sets.push(&x.set); } }
    if !sets.is_empty() { l.line(lm); }
    if sets.len() > 1 {
        for s in sets { let sm = l.sub(lm, s, true); for x in p.looks.iter().filter(own).filter(|x| x.set == s) { add(l, sm, x, ""); } }
    } else { for x in p.looks.iter().filter(own).filter(|x| !x.pin) { add(l, lm, x, ""); } }
}
fn menu(hwnd: HWND) {
    unsafe {
        let m = CreatePopupMenu();
        let Some(l) = PET.with_borrow(|p| p.as_ref().map(|p| build(m, p))) else { DestroyMenu(m); return };
        let mut at = POINT { x: 0, y: 0 };
        GetCursorPos(&mut at);
        if win::hidden() { DestroyMenu(m); return; }
        SetForegroundWindow(hwnd); // else the menu stays open after a click elsewhere
        let n = TrackPopupMenu(m, TPM_RETURNCMD | TPM_RIGHTBUTTON, at.x, at.y, 0, hwnd, null()) as usize;
        DestroyMenu(m);
        picked(hwnd, l.picks.get(n.wrapping_sub(1)).cloned().unwrap_or(Pick::None));
    }
}
/// Tests: writes the lines down, then does the n-th (0 = none).
fn test_pick(hwnd: HWND, n: usize) {
    unsafe {
        let m = CreatePopupMenu();
        let l = PET.with_borrow(|p| p.as_ref().map(|p| build(m, p)));
        DestroyMenu(m);
        let Some(l) = l else { return };
        if let Some(d) = std::env::var_os("PCM_SHOTS") { let _ = fs::write(std::path::PathBuf::from(d).join("petmenu.json"), json!(l.names).to_string()); }
        picked(hwnd, l.picks.get(n.wrapping_sub(1)).cloned().unwrap_or(Pick::None));
    }
}
fn picked(hwnd: HWND, pick: Pick) {
    let is = |f: fn(&Pet) -> bool| PET.with_borrow(|p| p.as_ref().is_some_and(f));
    if matches!(pick, Pick::Sound(..)) && !is(|p| p.talk.on) { switch("voice", true); } // a voice picked while he is off: he talks again
    match pick {
        Pick::None => return,
        Pick::Dashboard => { files::dashboard(&link::main_ext(&crate::dir())); return; }
        Pick::Voice => { switch("voice", !is(|p| p.talk.on)); return; }
        Pick::News => { switch("voiceNotify", !is(|p| p.talk.news)); return; }
        Pick::Notices => { switch("notify", !is(|p| p.talk.notices)); return; }
        Pick::Calm => switch("calm", !is(|p| p.calm)),
        Pick::Hush => { link::push(json!({ "type": "rankyHush" })); return; }
        Pick::Visit => { win::put("petVisit", json!(!win::is("petVisit", true))); if !win::is("petVisit", true) { home(hwnd); } return; }
        Pick::Restart => { selfup::again(); return; }
        Pick::Quit => { strip::quit(); return; }
        Pick::Hide => { set_shown(false); return; }
        Pick::Update => { selfup::check(); return; }
        Pick::Auto => { win::put("autoUpdate", json!(!selfup::on())); return; }
        Pick::Strip => { strip::toggle(); return; }
        Pick::Pc => { win::put("pcCmds", json!(!win::is("pcCmds", false))); pc::cancel(); plan::cancel(); return; }
        Pick::PlanStop => { plan::cancel(); say("Okay, cancelled."); return; }
        Pick::PcStop => { pc::cancel(); say("Okay, cancelled."); return; }
        Pick::Time => { win::put("petTime", json!(!win::is("petTime", true))); pill::look(); return; }
        _ => PET.with_borrow_mut(|p| {
            let Some(p) = p.as_mut() else { return };
            match pick {
                Pick::Look(id) => { link::push(json!({ "type": "petLook", "look": id })); p.worn = id; } // the extension answers with its picture
                Pick::Sound(name, pitch, rate) => { link::push(json!({ "type": "rankyVoice", "name": name, "pitch": pitch, "rate": rate })); (p.talk.voice, p.talk.pitch, p.talk.rate) = (name, pitch, rate); } // and says a word in it
                Pick::Special => p.special = Some(Instant::now()),
                Pick::Bounce => { win::put("petBounce", json!(!p.bounce())); p.since = Instant::now(); }
                Pick::Reset => { p.from = None; p.reset(); win::put("petBounds", Value::Null); p.place(hwnd); }
                Pick::Size(v) => {
                    let (w, h) = p.px();
                    win::put("petScale", json!(v));
                    let (w2, h2) = p.px(); // his feet stay where they were
                    p.home = (p.home.0 + (w - w2) / 2, p.home.1 + h - h2);
                    p.clamp(); p.remember(); p.show(hwnd);
                }
                _ => {}
            }
        }),
    }
    go(hwnd);
}
/// A switch the extension keeps too: changed here at once, and what it says about it is ignored until it has it (two minutes at most).
pub fn switch(key: &'static str, on: bool) {
    HOLD.with_borrow_mut(|h| { h.retain(|x| x.0 != key); h.push((key, on, now())); });
    PET.with_borrow_mut(|p| if let Some(p) = p { match key { "voice" => p.talk.on = on, "voiceNotify" => p.talk.news = on, "notify" => p.talk.notices = on, _ => p.calm = on } });
    // every Chrome profile has its own copy of these: said in each answer, not only to the one that asks first
    if key != "notify" {
        let mut all = win::get("petSaid");
        if !all.is_object() { all = json!({}); }
        all[key] = json!({ "on": on, "at": now() });
        win::put("petSaid", all);
    }
    link::push(match key {
        "voice" => json!({ "type": "petVoice", "on": on }),
        "voiceNotify" => json!({ "type": "petVoiceNotify", "on": on }),
        "notify" => json!({ "type": "petNotify", "on": on }),
        _ => json!({ "type": "petCalm", "calm": on }),
    });
    if key == "voice" { if !on { link::push(json!({ "type": "rankyHush" })); } page::tell(page::Kind::Chat, "pet", voice()); } // silent now, not after this sentence
}
fn held(key: &str, said: bool) -> bool {
    HOLD.with_borrow_mut(|h| { h.retain(|x| x.0 != key || (x.1 != said && now() < x.2 + 120_000)); h.iter().find(|x| x.0 == key).map_or(said, |x| x.1) })
}

// ---------- a notice: he comes to the screen in use, and goes back once it is dealt with ----------
/// Where he stands there; None = he is on that screen already.
fn beside(there: &RECT, here: &RECT, (w, h): (i32, i32), gap: i32) -> Option<(i32, i32)> {
    let same = (there.left, there.top, there.right, there.bottom) == (here.left, here.top, here.right, here.bottom);
    (!same).then_some((there.right - w - gap, there.bottom - h - gap))
}
fn visit(hwnd: HWND) {
    if !win::is("petVisit", true) || page::chat_open() { return; }
    let mut at = POINT { x: 0, y: 0 };
    unsafe { GetCursorPos(&mut at); }
    PET.with_borrow_mut(|p| {
        let Some(p) = p.as_mut().filter(|p| p.drag.is_none()) else { return };
        let (w, h) = p.px();
        let there = work_area(&RECT { left: at.x, top: at.y, right: at.x + 1, bottom: at.y + 1 });
        let here = work_area(&RECT { left: p.home.0, top: p.home.1, right: p.home.0 + w, bottom: p.home.1 + h });
        let Some(to) = beside(&there, &here, (w, h + p.under()), (24.0 * p.dpi) as i32) else { return };
        p.from.get_or_insert(p.home);
        p.home = to;
        p.place(hwnd);
        unsafe { SetTimer(hwnd, VISIT, 1500, None); }
    });
}
fn home(hwnd: HWND) {
    unsafe { KillTimer(hwnd, VISIT); }
    PET.with_borrow_mut(|p| if let Some(p) = p { if let Some(at) = p.from.take() { p.home = at; p.clamp(); p.place(hwnd); } });
}
/// What his menu shows of the extension's settings, kept for the next start: a switch works before the extension's first word.
fn told_text(v: &Value) -> String {
    let mut o = serde_json::Map::new();
    for k in ["voice", "voiceNotify", "notify", "calm", "voices", "voiceName", "voicePitch", "voiceRate", "look"] { o.insert(k.into(), v[k].clone()); }
    o.insert("looks".into(), v["looks"].as_array().into_iter().flatten().take(500).map(|l| json!({ "id": l["id"], "name": l["name"], "set": l["set"], "pin": l["pin"] })).collect());
    Value::Object(o).to_string()
}
impl Pet {
    fn told(&mut self, v: &Value) {
        let text = |v: &Value, n: usize| v.as_str().unwrap_or("").chars().take(n).collect::<String>();
        self.calm = held("calm", v["calm"] == true);
        self.talk = Talk {
            known: true, on: held("voice", v["voice"] == true), news: held("voiceNotify", v["voiceNotify"] == true), notices: held("notify", v["notify"] == true),
            voices: v["voices"].as_array().into_iter().flatten().map(|x| text(x, 120)).filter(|x| !x.is_empty()).take(25).collect(),
            voice: text(&v["voiceName"], 120), pitch: v["voicePitch"].as_f64().unwrap_or(1.3), rate: v["voiceRate"].as_f64().unwrap_or(1.05),
        };
        self.looks = v["looks"].as_array().into_iter().flatten().filter_map(|l| {
            let set = l["set"].as_str().filter(|s| !s.is_empty()).unwrap_or("My looks").chars().take(40).collect();
            Some(Row { id: l["id"].as_str()?.to_string(), name: text(&Value::from(l["name"].as_str()?), 40), set, pin: l["pin"] == true })
        }).take(500).collect();
        self.worn = text(&v["look"], 30);
    }
    fn remember(&mut self) { self.from = None; win::put("petBounds", json!({ "x": self.home.0, "y": self.home.1 })); }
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
        WM_TIMER if w == VISIT => if !bubble::open() && !page::chat_open() { home(hwnd); },
        WM_PICK if win::hidden() => test_pick(hwnd, w),
        WM_TIMER if w == TURN => { turn(hwnd, false); }
        WM_NEWS => { let news = std::mem::take(&mut *NEWS.lock().unwrap()); for n in news { hear(hwnd, n); } }
        WM_SCREEN => PET.with_borrow_mut(|p| if let Some(p) = p {
            p.dpi = GetDpiForWindow(hwnd) as f32 / 96.0;
            if p.drag.is_none() { p.clamp(); }
            p.show(hwnd);
            p.place_bubble();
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
        WM_CAPTURECHANGED => { PET.with_borrow_mut(|p| if let Some(p) = p { if p.drag.take().is_some_and(|d| d.2) { p.clamp(); p.remember(); } }); go(hwnd); } // the bounce stood still meanwhile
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
    PET.with_borrow_mut(|p| if let Some(p) = p { if !p.calm && art::has_poses(&p.look.svg) { p.special = Some(Instant::now()); } });
    go(hwnd);
}
/// Take turns / Play its moves every N minutes: on the clock, the same moment as the sidebar Ranky.
fn turn(hwnd: HWND, first: bool) {
    let Some(((ms, keys), every, color, long)) = PET.with_borrow(|p| p.as_ref().map(|p| (p.turn.clone(), p.move_every, p.look.color.clone(), (p.special_s * 1000.0) as u64))) else { return };
    let every = if keys.len() > 1 && ms <= long + 1500 { 0 } else if every < 0.0 { long + 1000 } else { (every * 60000.0) as u64 }; // each new look plays its move anyway
    let (t, mut next, mut moved) = (now(), u64::MAX, false);
    if keys.len() > 1 {
        if let Ok(svg) = fs::read_to_string(link::look_file(&crate::dir(), &keys[(t / ms) as usize % keys.len()])) { moved = wear(hwnd, Look { svg, color }); }
        next = ms - t % ms;
    }
    if every > 0 { moved |= t % every < 1000; next = next.min(every - t % every); }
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
fn up(hwnd: HWND) { pill::look(); if !win::hidden() || std::env::var("PCM_HIDDEN").is_ok_and(|v| v == "here") { unsafe { ShowWindow(hwnd, SW_SHOWNOACTIVATE); } link::UP.store(true, Ordering::Relaxed); } }
/// His place on the screen (px), his head's height, that screen's free part, its scaling.
pub fn spot() -> (RECT, i32, RECT, f32) {
    PET.with_borrow(|p| p.as_ref().map(|p| {
        let (w, h) = p.px();
        let r = RECT { left: p.home.0, top: p.home.1, right: p.home.0 + w, bottom: p.home.1 + h };
        (r, p.home.1 + p.head.get(), work_area(&r), p.dpi)
    })).unwrap_or_else(strip::spot)
}
pub fn voice() -> Value { json!({ "voice": PET.with_borrow(|p| p.as_ref().is_some_and(|p| p.talk.on)) }) }
/// From any thread: an answer that came after the chat was closed.
pub fn say(text: &str) { speak(text, false); }
/// Said even over a reminder: the computer is about to be shut down.
pub fn insist(text: &str) { speak(text, true); }
fn speak(text: &str, over: bool) {
    let text = text.to_string();
    page::on_main(move || {
        if !shown() || bubble::waiting() && !over { return; }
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
    // a drag whose end never came (the lock screen, a permission question)
    #[cfg(windows)]
    PET.with_borrow_mut(|p| if let Some(p) = p { if p.drag.is_some() && unsafe { GetCapture() } != hwnd { p.drag = None; } });
    if v["other"] == true { if v["on"] == true && shown() { notice(hwnd, &v); } return; }
    // shown or hidden here a moment ago: that holds until the extension has it too
    let want = WANT.with_borrow_mut(|w| { if w.is_some_and(|(on, at)| on == (v["on"] == true) || now() > at + 120_000) { *w = None; } w.map(|w| w.0) });
    if v["on"] != true || want == Some(false) {
        if want != Some(true) { hide(hwnd); }
        return;
    }
    let svg = v["svg"].as_str().filter(|s| s.len() <= 1_500_000).unwrap_or("");
    let turning = v["turn"]["keys"].as_array().is_some_and(|k| k.len() > 1);
    let look = Look { svg: svg.into(), color: text("color", 60) };
    let Some(changed) = PET.with_borrow_mut(|p| p.as_mut().map(|p| {
        let key = text("lookKey", 90);
        let changed = !p.look_key.is_empty() && !key.is_empty() && key != p.look_key;
        p.look_key = key;
        p.told(&v);
        let now_told = told_text(&v);
        if now_told != p.kept { write("menu.json", &now_told); p.kept = now_told; }
        let beat = if v["state"] == "over" { 0.8 } else { 1.1 }; // quicker over the estimate, as always
        if beat != p.beat { p.beat = beat; p.since = Instant::now(); }
        p.move_every = v["moveEvery"].as_f64().unwrap_or(0.0).clamp(-1.0, 240.0);
        p.special_s = v["moveMs"].as_f64().filter(|m| (500.0..=10000.0).contains(m)).unwrap_or(4000.0) as f32 / 1000.0;
        p.turn = if turning { (v["turn"]["ms"].as_u64().unwrap_or(0).clamp(1000, 3_600_000), v["turn"]["keys"].as_array().unwrap().iter().filter_map(|k| k.as_str().map(String::from)).take(500).collect()) } else { (0, Vec::new()) };
        changed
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
    go(hwnd); // Light Ranky switched off: the bounce goes on
    if changed && !turning { special(hwnd); }
    notice(hwnd, &v);
}
/// What just happened: his move, and the words in his bubble (each once).
fn notice(hwnd: HWND, v: &Value) {
    let text = |k: &str, n: usize| v[k].as_str().unwrap_or("").chars().take(n).collect::<String>();
    let at = v["actAt"].as_u64().unwrap_or(0);
    let new = PET.with_borrow_mut(|p| p.as_mut().and_then(|p| { let new = at > p.act_at && now().saturating_sub(at) < 90_000; p.act_at = p.act_at.max(at); new.then_some(p.dpi) }));
    let Some(dpi) = new else { return };
    let (kind, say) = (text("act", 20), text("actText", 2000));
    match kind.as_str() {
        "done" if v["moveDone"] != false => special(hwnd),
        "over" if v["moveOver"] != false => special(hwnd),
        "reminder" | "slack" | "meeting" | "note" | "done" | "over" => {}
        _ => return,
    }
    if say.is_empty() || bubble::waiting() { return; }
    visit(hwnd);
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
        #[cfg(windows)]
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
            win::tell("The ClickUp Tracker is already running, and only one can talk to the extension.\n\nQuit it first (right-click its icon by the clock, then Quit), and start this one again.");
            return;
        }
        let hwnd = win::window("PcmRanky", "Ranky", Some(on), null_mut());
        if hwnd.is_null() { return; }
        let mut p = Pet { look, frame: Frame::Idle, dpi: GetDpiForWindow(hwnd) as f32 / 96.0, home: (0, 0), lift: 0, since: Instant::now(), special: None, special_s: 4.0, head: Cell::new(0), calm: false, beat: 1.1, turn: (0, Vec::new()), looks: Vec::new(), worn: String::new(), look_key: String::new(), talk: Talk::default(), kept: String::new(), from: None, act_at: 0, move_every: 0.0, drag: None };
        if let Some(v) = fs::read_to_string(crate::dir().join("menu.json")).ok().and_then(|t| { p.kept = t; serde_json::from_str::<Value>(&p.kept).ok() }) { p.told(&v); }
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
        win::run();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn comes_only_from_another_screen() {
        let (one, two) = (RECT { left: 0, top: 0, right: 1920, bottom: 1040 }, RECT { left: 1920, top: -200, right: 3840, bottom: 840 });
        assert_eq!(beside(&one, &one, (180, 200), 24), None);
        assert_eq!(beside(&two, &one, (180, 200), 24), Some((3636, 616)));
    }
    #[test]
    fn a_switch_holds_until_the_extension_has_it() {
        HOLD.set(vec![("voice", false, now())]);
        assert!(!held("voice", true) && !held("voice", false) && held("voice", true)); // caught up, then changed there
        HOLD.set(vec![("voice", false, now() - 121_000)]);
        assert!(held("voice", true));
    }
    #[test]
    fn short_voice_names() { assert_eq!(nice("Microsoft Ava Online (Natural) - English (United States)"), "Ava (natural)"); assert_eq!(nice("Google US English"), "Google US English"); }
}
