//! Mac and Linux: the few Windows calls Ranky, the strip and their menus are written with, so there is one version of
//! those. The real windows, menus and words are in sys_mac.rs and sys_linux.rs.
//! Every place and size is in the picture's own pixels: the system's points times `scale()`.
#![allow(non_snake_case, clippy::too_many_arguments, clippy::missing_safety_doc)]
use resvg::tiny_skia::Pixmap;
use std::{cell::{Cell, RefCell}, collections::HashMap, ffi::c_void, sync::mpsc::channel};

#[cfg(target_os = "macos")]
#[path = "sys_mac.rs"]
mod sys;
#[cfg(not(target_os = "macos"))]
#[path = "sys_linux.rs"]
mod sys;
pub use sys::{boxed, dark, idle_secs, pick_folder, post, run, scale, screens, to_bin};

#[cfg(target_os = "macos")]
pub use sys::{activate, frame, mtm, place_of};

pub type HWND = *mut c_void;
pub type HMENU = *mut c_void;
pub type WPARAM = usize;
pub type LPARAM = isize;
pub type LRESULT = isize;
pub type Proc = unsafe extern "system" fn(HWND, u32, WPARAM, LPARAM) -> LRESULT;
#[derive(Clone, Copy, Default, PartialEq, Debug)]
pub struct POINT { pub x: i32, pub y: i32 }
#[derive(Clone, Copy, Default, PartialEq, Debug)]
pub struct RECT { pub left: i32, pub top: i32, pub right: i32, pub bottom: i32 }

pub const WM_DESTROY: u32 = 0x02;
pub const WM_CLOSE: u32 = 0x10;
pub const WM_SETTINGCHANGE: u32 = 0x1A;
pub const WM_DISPLAYCHANGE: u32 = 0x7E;
pub const WM_TIMER: u32 = 0x113;
pub const WM_MOUSEMOVE: u32 = 0x200;
pub const WM_LBUTTONDOWN: u32 = 0x201;
pub const WM_LBUTTONUP: u32 = 0x202;
pub const WM_RBUTTONUP: u32 = 0x205;
pub const WM_CAPTURECHANGED: u32 = 0x215;
pub const WM_MOUSELEAVE: u32 = 0x2A3;
pub const WM_DPICHANGED: u32 = 0x2E0;
pub const WM_APP: u32 = 0x8000;
pub const SW_HIDE: i32 = 0;
pub const SW_SHOWNOACTIVATE: i32 = 4;
pub const SWP_NOSIZE: u32 = 1;
pub const SWP_NOMOVE: u32 = 2;
pub const SWP_NOZORDER: u32 = 4;
pub const SWP_NOACTIVATE: u32 = 16;
pub const SWP_NOOWNERZORDER: u32 = 0x200;
pub const SWP_NOSENDCHANGING: u32 = 0x400;
pub const HWND_TOPMOST: HWND = -1isize as HWND;
pub const MF_STRING: u32 = 0;
pub const MF_GRAYED: u32 = 1;
pub const MF_CHECKED: u32 = 8;
pub const MF_POPUP: u32 = 16;
pub const MF_SEPARATOR: u32 = 0x800;
pub const TPM_RIGHTBUTTON: u32 = 2;
pub const TPM_RETURNCMD: u32 = 0x100;

// ---------- windows ----------
struct Win { proc: Proc, native: sys::Native, at: (i32, i32), timers: HashMap<usize, sys::Timer> }
thread_local! {
    static WINS: RefCell<HashMap<usize, Win>> = RefCell::new(HashMap::new());
    static NEXT: Cell<usize> = const { Cell::new(1) };
    /// where the pointer was at the event being handled
    static EVENT: Cell<Option<(i32, i32)>> = const { Cell::new(None) };
}
fn with<T>(h: HWND, f: impl FnOnce(&mut Win) -> T) -> Option<T> { WINS.with_borrow_mut(|w| w.get_mut(&(h as usize)).map(f)) }
fn send(id: usize, msg: u32, w: WPARAM, l: LPARAM) {
    let proc = WINS.with_borrow(|v| v.get(&id).map(|x| x.proc)); // let go of first: the window's own code comes back in here
    if let Some(p) = proc { unsafe { p(id as HWND, msg, w, l); } }
}
pub fn window(title: &str, proc: Proc) -> HWND {
    let id = NEXT.replace(NEXT.get() + 1);
    let native = sys::Native::new(id, title);
    WINS.with_borrow_mut(|w| w.insert(id, Win { proc, native, at: (0, 0), timers: HashMap::new() }));
    id as HWND
}
/// Puts this picture in the window, at this place. `see` = 0 to 255.
pub fn picture(h: HWND, p: &Pixmap, x: i32, y: i32, see: u8) { with(h, |w| { w.at = (x, y); w.native.picture(p, near(x), y, see); }); }
/// Tests put their windows off every screen; PCM_HIDDEN=here brings them back, for a picture of the whole screen.
fn near(x: i32) -> i32 { if x < -20_000 && std::env::var("PCM_HIDDEN").is_ok_and(|v| v == "here") { x + 30_000 } else { x } }
pub unsafe fn SetWindowPos(h: HWND, _: HWND, x: i32, y: i32, _: i32, _: i32, how: u32) -> i32 {
    with(h, |w| if how & SWP_NOMOVE != 0 { w.native.front(); } else { w.at = (x, y); w.native.place(near(x), y); }).is_some() as i32
}
pub unsafe fn ShowWindow(h: HWND, how: i32) -> i32 { with(h, |w| w.native.show(how != SW_HIDE)).is_some() as i32 }
pub unsafe fn DestroyWindow(h: HWND) -> i32 {
    let w = WINS.with_borrow_mut(|w| w.remove(&(h as usize)));
    w.map(|w| w.native.close()).is_some() as i32
}
pub unsafe fn DefWindowProcW(_: HWND, _: u32, _: WPARAM, _: LPARAM) -> LRESULT { 0 }
/// The Mac: the program's own small windows go under the open chat or bigger view.
#[cfg(target_os = "macos")]
pub fn under(open: &[objc2_foundation::NSRect]) { WINS.with_borrow(|w| w.values().for_each(|w| w.native.under(open))); }
/// From any thread.
pub unsafe fn PostMessageW(h: HWND, msg: u32, w: WPARAM, l: LPARAM) -> i32 { let id = h as usize; post(move || send(id, msg, w, l)); 1 }
pub unsafe fn PostQuitMessage(_: i32) { post(|| std::process::exit(0)); }
pub unsafe fn SetTimer(h: HWND, key: usize, ms: u32, _: Option<()>) -> usize {
    let id = h as usize;
    let t = sys::Timer::new(ms.max(1), move || send(id, WM_TIMER, key, 0));
    drop(with(h, |w| w.timers.insert(key, t)));
    key
}
pub unsafe fn KillTimer(h: HWND, key: usize) -> i32 { with(h, |w| w.timers.remove(&key)).flatten().is_some() as i32 }
/// Both systems keep sending a pressed pointer to the window it was pressed in.
pub unsafe fn SetCapture(_: HWND) {}
pub unsafe fn ReleaseCapture() {}
pub unsafe fn SetForegroundWindow(_: HWND) {}
pub unsafe fn GetDoubleClickTime() -> u32 { 500 }
pub unsafe fn GetDpiForWindow(_: HWND) -> u32 { (96.0 * scale()) as u32 }
pub unsafe fn GetCursorPos(p: *mut POINT) -> i32 { let (x, y) = EVENT.get().unwrap_or_else(sys::pointer); *p = POINT { x, y }; 1 }

/// From sys: the pointer did something in window `id`, at (x, y) of the whole screen.
fn mouse(id: usize, msg: u32, x: i32, y: i32) {
    let Some((l, t)) = WINS.with_borrow(|w| w.get(&id).map(|w| (near(w.at.0), w.at.1))) else { return };
    let was = EVENT.replace(Some((x, y)));
    send(id, msg, 0, ((y - t) as u16 as isize) << 16 | (x - l) as u16 as isize);
    EVENT.set(was);
}
/// From sys: the screens or the light / dark look changed.
fn changed() { let all: Vec<usize> = WINS.with_borrow(|w| w.keys().copied().collect()); for id in all { send(id, WM_DISPLAYCHANGE, 0, 0); } }

pub struct Screen { pub name: String, pub all: RECT, pub work: RECT, pub main: bool }
/// The screen this point is on, or the nearest one.
pub fn screen_at(p: POINT) -> Screen {
    let far = |r: &RECT| { let d = |v: i32, a: i32, b: i32| (a - v).max(v - b + 1).max(0) as i64; d(p.x, r.left, r.right).pow(2) + d(p.y, r.top, r.bottom).pow(2) };
    screens().into_iter().min_by_key(|s| far(&s.all)).unwrap_or(Screen { name: String::new(), all: RECT { right: 1280, bottom: 800, ..RECT::default() }, work: RECT { right: 1280, bottom: 800, ..RECT::default() }, main: true })
}
/// Done by the windows' own thread, waited for here.
pub fn on_main<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> Option<T> {
    if sys::is_main() { return Some(f()); }
    let (tx, rx) = channel();
    post(move || { let _ = tx.send(f()); });
    rx.recv().ok()
}

// ---------- menus ----------
#[derive(Clone, Default)]
pub struct Item { pub name: String, pub id: usize, pub on: bool, pub grey: bool, pub line: bool, pub sub: Option<Vec<Item>> }
thread_local! { static MENUS: RefCell<Vec<Vec<Item>>> = const { RefCell::new(Vec::new()) }; }
pub unsafe fn CreatePopupMenu() -> HMENU { MENUS.with_borrow_mut(|m| { m.push(Vec::new()); m.len() as HMENU }) }
pub unsafe fn AppendMenuW(m: HMENU, how: u32, id: usize, name: *const u16) -> i32 {
    let mut n = 0;
    if !name.is_null() { while *name.add(n) != 0 { n += 1; } }
    let name = if n == 0 { String::new() } else { String::from_utf16_lossy(std::slice::from_raw_parts(name, n)).replace("&&", "&") };
    // a submenu is filled after it was added: `id` is its place until the menu is shown
    let sub = (how & MF_POPUP != 0).then(Vec::new);
    MENUS.with_borrow_mut(|v| v[m as usize - 1].push(Item { name, id, on: how & MF_CHECKED != 0, grey: how & MF_GRAYED != 0, line: how & MF_SEPARATOR != 0, sub }));
    1
}
fn whole(all: &[Vec<Item>], m: usize) -> Vec<Item> {
    all[m - 1].iter().map(|i| Item { sub: i.sub.as_ref().map(|_| whole(all, i.id)), ..i.clone() }).collect()
}
/// The chosen line's id, 0 = none.
pub unsafe fn TrackPopupMenu(m: HMENU, _: u32, x: i32, y: i32, _: i32, _: HWND, _: *const c_void) -> i32 {
    let items = MENUS.with_borrow(|v| whole(v, m as usize));
    sys::popup(&items, x, y) as i32
}
/// Menus are made, shown and forgotten together.
pub unsafe fn DestroyMenu(_: HMENU) -> i32 { MENUS.with_borrow_mut(Vec::clear); 1 }

// ---------- the icon by the clock ----------
pub struct Tray { pub tip: String, pub short: String }
thread_local! { static TRAY: Cell<Option<fn(bool)>> = const { Cell::new(None) }; }
/// `clicked`: true = with the right button. Where the system only knows menus (Linux) the lines come from `lines`.
pub fn tray(t: &Tray, clicked: fn(bool), lines: fn() -> Vec<Item>, picked: fn(usize)) { TRAY.set(Some(clicked)); sys::tray(t, lines, picked); }
#[allow(dead_code)] // Linux: its icon only opens a menu
fn tray_clicked(right: bool) { if let Some(f) = TRAY.get() { f(right); } }
/// The lines of a menu made with the calls above, instead of showing it.
pub fn lines(m: HMENU) -> Vec<Item> { MENUS.with_borrow(|v| whole(v, m as usize)) }

// ---------- words ----------
#[derive(Clone, Copy, PartialEq)]
pub enum Line { Left, Mid, Right }
/// In the picture's pixels. `wrap`: over several lines, from the top; else one line in the middle, cut with "…".
pub struct Text<'a> { pub x: f32, pub y: f32, pub w: f32, pub h: f32, pub s: &'a str, pub px: f32, pub bold: bool, pub c: u32, pub side: Line, pub wrap: bool }
pub fn words(p: &mut Pixmap, all: &[Text]) { if !all.is_empty() { sys::words(p, all); } }
/// (width, height); `wide` = the room before a new line starts.
pub fn measure(s: &str, px: f32, bold: bool, wide: Option<f32>) -> (f32, f32) { sys::measure(s, px, bold, wide) }
