//! The time under Ranky while the taskbar timer is hidden. A window of its own, so he isn't drawn again every second.
use crate::{draw::{at, width_at, Panel, Side}, page, pet, rules, strip::{self, Hit}, win::{self, wide}, work::{self, Act}};
use std::{cell::RefCell, ptr::{null, null_mut}, sync::atomic::{AtomicIsize, Ordering}};
use windows_sys::Win32::{Foundation::*, System::LibraryLoader::GetModuleHandleW, UI::{Input::KeyboardAndMouse::*, WindowsAndMessaging::*}};

const WM_LOOK: u32 = WM_APP + 1;
const T_SECOND: usize = 1;
/// WM_MOUSELEAVE (it lives in a part of Windows' list this app doesn't use otherwise)
const LEFT: u32 = 0x02A3;
const H: f32 = 22.0;
/// The room it takes under his feet, in 100 % pixels.
pub const ROOM: f32 = 26.0;
static HOST: AtomicIsize = AtomicIsize::new(0);

/// The middle under his feet, the lowest line it may reach, the scaling.
#[derive(Default, Clone, Copy, PartialEq)]
struct Spot { x: i32, y: i32, low: i32, k: f32 }
#[derive(Default)]
struct Pill { at: Spot, drawn: Option<(Panel, Spot)>, hover: bool, hot: Option<usize>, seen: bool }
thread_local! { static P: RefCell<Pill> = RefCell::new(Pill::default()); }

/// Ticked in his menu, and the taskbar timer isn't there to show it.
pub fn on() -> bool { win::is("petTime", true) && win::is("hiddenByExt", false) }
/// Look again, soon.
pub fn look() { let h = HOST.load(Ordering::Relaxed); if h != 0 { unsafe { PostMessageW(h as HWND, WM_LOOK, 0, 0); } } }
/// He moved: it goes along.
pub fn follow(x: i32, y: i32, low: i32, k: f32) {
    let to = Spot { x, y, low, k };
    let h = HOST.load(Ordering::Relaxed) as HWND;
    let go = P.with_borrow_mut(|p| {
        if p.at == to { return None; }
        let same = p.at.k == k;
        p.at = to;
        let (d, a) = p.drawn.as_mut()?;
        if !same { return None; }
        *a = to;
        Some(corner(to, d.w))
    });
    match go { Some((x, y)) => unsafe { SetWindowPos(h, null_mut(), x, y, 0, 0, SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE); }, None => look() }
}
fn corner(s: Spot, w: f32) -> (i32, i32) {
    let far = if win::hidden() { -30000 } else { 0 }; // tests: off every screen
    (s.x - (w * s.k / 2.0) as i32 + far, s.y.min(s.low - (H * s.k) as i32))
}

fn clock(ms: i64) -> String { let t = ms.max(0) / 1000; let (h, m, s) = (t / 3600, t / 60 % 60, t % 60); if h > 0 { format!("{h}:{m:02}:{s:02}") } else { format!("{m}:{s:02}") } }
fn panel(hover: bool, hot: Option<usize>, k: f32) -> Panel {
    let st = work::state();
    let n = strip::numbers(&st);
    let running = st.run.is_some() && st.ready && st.busy.is_empty();
    let near = n.est > 0 && n.tracked * 10 >= n.est * 9;
    let over = n.est > 0 && n.tracked > n.est;
    let time = if !st.busy.is_empty() { st.busy.clone() } else if !st.ready { "Reading ClickUp…".into() } else if running { clock(n.tracked) } else { "▶ Start a task".into() };
    let of = if running && n.est > 0 && !hover { format!("/ {}", rules::dur(n.est)) } else { String::new() };
    let buttons: &[(&str, Act)] = if !running || !hover { &[] } else if st.task.extra { &[("■ Stop", Act::Stop)] } else { &[("■ Stop", Act::Stop), ("✓ Done", Act::DoneToday)] };
    let (a, b) = (width_at(&time, 12.0, true, k).ceil() + if running { 3.0 } else { 12.0 }, if of.is_empty() { 0.0 } else { width_at(&of, 12.0, false, k).ceil() + 5.0 });
    let w = (22.0 + a + b + 52.0 * buttons.len() as f32 + 8.0).ceil();
    let mut p = Panel::bare(w, H, hot);
    p.shape(at(0.0, 0.0, w, H), H / 2.0, 0x18181b, None);
    p.shape(at(8.0, H / 2.0 - 3.5, 7.0, 7.0), 3.5, if !running { 0xa1a1aa } else if over { 0xef4444 } else if near { 0xf59e0b } else { 0x22c55e }, None);
    p.text(at(20.0, 0.0, a, H), &time, 12.0, true, if over && running { 0xfca5a5 } else { 0xffffff }, Side::Left);
    p.text(at(20.0 + a, 0.0, b + 2.0, H), &of, 12.0, false, 0xa1a1aa, Side::Left);
    for (i, (name, act)) in buttons.iter().enumerate() {
        let r = at(24.0 + a + 52.0 * i as f32, 3.0, 49.0, H - 6.0);
        p.shape(r, 6.0, if hot == Some(i) { 0x52525b } else { 0x3f3f46 }, None);
        p.text(r, name, 11.0, false, 0xffffff, Side::Mid);
        p.spot(r, Hit::Do(act.clone()), "");
    }
    p
}

/// Shows, hides, draws: only what changed. Not while Ranky himself is being changed.
pub fn refresh() {
    let hwnd = HOST.load(Ordering::Relaxed) as HWND;
    if hwnd.is_null() { return; }
    let want = on() && pet::shown() && work::state().signed;
    P.with_borrow_mut(|p| unsafe {
        if want && p.at.k > 0.0 {
            let d = panel(p.hover, p.hot, p.at.k);
            if !p.drawn.as_ref().is_some_and(|o| o.0 == d && o.1 == p.at) {
                let (x, y) = corner(p.at, d.w);
                d.show(hwnd, x, y, p.at.k, 235, "pill");
                p.drawn = Some((d, p.at));
            }
        }
        if want != p.seen {
            p.seen = want;
            p.hover = false;
            ShowWindow(hwnd, if want { SW_SHOWNOACTIVATE } else { SW_HIDE });
        }
        // every second only while there is a time to count
        if want && work::state().run.is_some() { SetTimer(hwnd, T_SECOND, 1000, None); } else { KillTimer(hwnd, T_SECOND); }
    });
}

unsafe extern "system" fn proc(hwnd: HWND, msg: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    let hit = || P.with_borrow(|p| p.drawn.as_ref().and_then(|(d, s)| d.hit((l & 0xffff) as i16 as f32 / s.k, (l >> 16 & 0xffff) as i16 as f32 / s.k)));
    match msg {
        WM_LOOK | WM_TIMER => refresh(),
        WM_MOUSEMOVE => {
            let hot = hit();
            let (enter, changed) = P.with_borrow_mut(|p| { let e = !p.hover; let c = e || p.hot != hot; p.hover = true; p.hot = hot; (e, c) });
            if enter && !win::hidden() { let mut t = TRACKMOUSEEVENT { cbSize: size_of::<TRACKMOUSEEVENT>() as u32, dwFlags: TME_LEAVE, hwndTrack: hwnd, dwHoverTime: 0 }; TrackMouseEvent(&mut t); }
            if changed { P.with_borrow_mut(|p| p.drawn = None); refresh(); }
        }
        LEFT => { P.with_borrow_mut(|p| { p.hover = false; p.hot = None; }); refresh(); }
        WM_LBUTTONUP => {
            let act = hit().and_then(|i| P.with_borrow(|p| p.drawn.as_ref().map(|d| d.0.spots[i].hit.clone())));
            match act { Some(Hit::Do(a)) => work::act(a), _ => page::ranky_task() }
        }
        WM_RBUTTONUP => pet::open_menu(),
        WM_CLOSE => {}
        _ => return DefWindowProcW(hwnd, msg, w, l),
    }
    0
}
pub fn start() {
    unsafe {
        let (class, inst) = (wide("PcmRankyTime"), GetModuleHandleW(null()));
        RegisterClassW(&WNDCLASSW { lpfnWndProc: Some(proc), hInstance: inst, lpszClassName: class.as_ptr(), hCursor: LoadCursorW(null_mut(), IDC_HAND), ..std::mem::zeroed() });
        let h = CreateWindowExW(WS_EX_LAYERED | WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE, class.as_ptr(), wide("Ranky time").as_ptr(), WS_POPUP, 0, 0, 10, 10, null_mut(), null_mut(), inst, null());
        HOST.store(h as isize, Ordering::Relaxed);
    }
    look();
}
