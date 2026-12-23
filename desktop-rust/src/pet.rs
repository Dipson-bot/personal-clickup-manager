//! Ranky's window: a see-through ("layered") Windows window. Windows keeps the picture itself and lets clicks through
//! wherever it is empty; moving him only moves the window. No timer runs while he has nothing to do.
use crate::{art::{self, Frame}, Look};
use serde_json::{json, Value};
use std::{cell::RefCell, path::PathBuf, ptr::{null, null_mut}, time::Instant};
use windows_sys::Win32::{
    Foundation::*, Graphics::Gdi::*, System::LibraryLoader::GetModuleHandleW,
    UI::{HiDpi::*, Input::KeyboardAndMouse::*, WindowsAndMessaging::*},
};

const TICK: usize = 1;
const EYES: usize = 2;
const SIZES: [(&str, f32); 4] = [("Small", 0.8), ("Normal", 1.0), ("Large", 1.5), ("Extra large", 2.0)];
const M_SPECIAL: usize = 1;
const M_JUMP: usize = 2;
const M_BOUNCE: usize = 3;
const M_RESET: usize = 4;
const M_HIDE: usize = 5;
const M_SIZE: usize = 10;

struct Pet {
    look: Look,
    set: Value,
    frame: Frame,
    dpi: f32,
    /// where he stands (the window is this plus the bounce)
    home: (i32, i32),
    lift: i32,
    since: Instant,
    jump: Option<Instant>,
    special: Option<Instant>,
    drag: Option<(POINT, (i32, i32), bool)>,
}
thread_local! { static PET: RefCell<Option<Pet>> = const { RefCell::new(None) }; }

fn wide(s: &str) -> Vec<u16> { s.encode_utf16().chain([0]).collect() }
fn file() -> PathBuf {
    std::env::var("PCM_USERDATA").map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from(std::env::var("APPDATA").unwrap_or_default()).join("ClickUp Tracker Light")).join("settings.json")
}

impl Pet {
    fn size(&self) -> f32 { let v = self.set["petScale"].as_f64().unwrap_or(1.0) as f32; if SIZES.iter().any(|s| s.1 == v) { v } else { 1.0 } }
    fn scale(&self) -> f32 { self.size() * self.dpi }
    fn px(&self) -> (i32, i32) { ((art::ROOM.0 * self.scale()).round() as i32, (art::ROOM.1 * self.scale()).round() as i32) }
    fn bounce(&self) -> bool { self.set["petBounce"].as_bool().unwrap_or(!art::is_own(&self.look.svg)) }
    fn save(&self) {
        let f = file();
        let _ = f.parent().map(std::fs::create_dir_all);
        let tmp = f.with_extension("tmp");
        if std::fs::write(&tmp, self.set.to_string()).is_ok() { let _ = std::fs::rename(&tmp, &f); } // whole or not at all
    }
    /// Keeps him on the usable part of the screen he is on.
    fn clamp(&mut self) {
        let (w, h) = self.px();
        let r = RECT { left: self.home.0, top: self.home.1, right: self.home.0 + w, bottom: self.home.1 + h };
        let a = work_area(&r);
        self.home = (self.home.0.min(a.right - w).max(a.left), self.home.1.min(a.bottom - h).max(a.top));
    }
    fn reset(&mut self) {
        let (w, h) = self.px();
        let a = work_area(&RECT { left: 0, top: 0, right: 1, bottom: 1 });
        self.home = (a.right - w - (24.0 * self.dpi) as i32, a.bottom - h - (90.0 * self.dpi) as i32);
    }
    /// Hands the current frame to Windows (only when the picture itself changes).
    fn show(&self, hwnd: HWND) {
        let Ok(p) = art::draw(&self.look.svg, &self.look.color, self.frame, self.scale()) else { return };
        let (w, h) = (p.width() as i32, p.height() as i32);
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
    fn place(&self, hwnd: HWND) { unsafe { SetWindowPos(hwnd, null_mut(), self.home.0, self.home.1 + self.lift, 0, 0, SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE); } }
    /// One step of whatever is moving. Returns how long until the next one, 0 = nothing moves.
    fn step(&mut self, hwnd: HWND) -> u32 {
        let mut frame = if self.frame == Frame::Blink { Frame::Blink } else { Frame::Idle };
        let mut next = 0;
        if let Some(t) = self.special {
            let k = t.elapsed().as_secs_f32() / 4.0; // the pose times of the page: 19, 45, 72 %
            if k >= 1.0 { self.special = None } else { next = 100; frame = if k < 0.19 { Frame::Idle } else { Frame::Pose(if k < 0.45 { 1 } else if k < 0.72 { 2 } else { 3 }) }; }
        }
        let mut lift = 0.0;
        if let Some(t) = self.jump {
            let k = t.elapsed().as_secs_f32() / 0.75;
            if k >= 1.0 { self.jump = None } else { next = 33; lift = -35.0 * (k * std::f32::consts::PI).sin(); }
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
    unsafe { if next > 0 { SetTimer(hwnd, TICK, next, None); } else { KillTimer(hwnd, TICK); } }
}

fn menu(hwnd: HWND) {
    let Some((poses, bounce, size)) = PET.with_borrow(|p| p.as_ref().map(|p| (art::has_poses(&p.look.svg), p.bounce(), p.size()))) else { return };
    unsafe {
        let (m, sub) = (CreatePopupMenu(), CreatePopupMenu());
        for (i, (name, v)) in SIZES.iter().enumerate() { AppendMenuW(sub, MF_STRING | if *v == size { MF_CHECKED } else { 0 }, M_SIZE + i, wide(name).as_ptr()); }
        if poses { AppendMenuW(m, MF_STRING, M_SPECIAL, wide("Special move").as_ptr()); }
        AppendMenuW(m, MF_STRING, M_JUMP, wide("Jump").as_ptr());
        AppendMenuW(m, MF_STRING | if bounce { MF_CHECKED } else { 0 }, M_BOUNCE, wide("Bounce").as_ptr());
        AppendMenuW(m, MF_POPUP, sub as usize, wide("Size").as_ptr());
        AppendMenuW(m, MF_STRING, M_RESET, wide("Reset position").as_ptr());
        AppendMenuW(m, MF_SEPARATOR, 0, null());
        AppendMenuW(m, MF_STRING, M_HIDE, wide("Close Ranky").as_ptr());
        let mut at = POINT { x: 0, y: 0 };
        GetCursorPos(&mut at);
        SetForegroundWindow(hwnd); // else the menu stays open after a click elsewhere
        let pick = TrackPopupMenu(m, TPM_RETURNCMD | TPM_RIGHTBUTTON, at.x, at.y, 0, hwnd, null()) as usize;
        DestroyMenu(m);
        if pick == M_HIDE { DestroyWindow(hwnd); return; }
        PET.with_borrow_mut(|p| {
            let Some(p) = p.as_mut() else { return };
            match pick {
                M_SPECIAL => p.special = Some(Instant::now()),
                M_JUMP => p.jump = Some(Instant::now()),
                M_BOUNCE => { p.set["petBounce"] = json!(!bounce); p.since = Instant::now(); p.save(); }
                M_RESET => { p.reset(); p.set["petBounds"] = Value::Null; p.save(); p.place(hwnd); }
                n if n >= M_SIZE && n < M_SIZE + SIZES.len() => {
                    let (w, h) = p.px();
                    p.set["petScale"] = json!(SIZES[n - M_SIZE].1);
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
impl Pet { fn remember(&mut self) { self.set["petBounds"] = json!({ "x": self.home.0, "y": self.home.1 }); self.save(); } }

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
                p.drag = Some((from, home, true));
                p.home = (home.0 + dx, home.1 + dy);
                p.lift = 0;
                p.place(hwnd);
            });
        }
        WM_LBUTTONUP => {
            PET.with_borrow_mut(|p| {
                let Some(p) = p else { return };
                match p.drag.take() {
                    Some((_, _, true)) => { p.clamp(); p.place(hwnd); p.remember(); p.since = Instant::now(); }
                    Some(_) => p.jump = Some(Instant::now()),
                    None => {}
                }
            });
            ReleaseCapture();
            go(hwnd);
        }
        WM_CAPTURECHANGED => PET.with_borrow_mut(|p| if let Some(p) = p { if p.drag.take().is_some_and(|d| d.2) { p.clamp(); p.remember(); } }),
        WM_RBUTTONUP => menu(hwnd),
        WM_DPICHANGED | WM_DISPLAYCHANGE => PET.with_borrow_mut(|p| if let Some(p) = p {
            p.dpi = GetDpiForWindow(hwnd) as f32 / 96.0;
            if p.drag.is_none() { p.clamp(); }
            p.show(hwnd);
        }),
        WM_DESTROY => PostQuitMessage(0),
        _ => return DefWindowProcW(hwnd, msg, w, l),
    }
    0
}

pub fn run(look: Look) {
    unsafe {
        SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
        let (class, title, inst) = (wide("PcmRanky"), wide("Ranky"), GetModuleHandleW(null()));
        RegisterClassW(&WNDCLASSW { lpfnWndProc: Some(on), hInstance: inst, lpszClassName: class.as_ptr(), hCursor: LoadCursorW(null_mut(), IDC_HAND), ..std::mem::zeroed() });
        let hwnd = CreateWindowExW(WS_EX_LAYERED | WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE, class.as_ptr(), title.as_ptr(), WS_POPUP, 0, 0, 10, 10, null_mut(), null_mut(), inst, null());
        if hwnd.is_null() { return; }
        let set = std::fs::read_to_string(file()).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()).filter(Value::is_object).unwrap_or(json!({}));
        let eyes = art::has_eyes(&look.svg);
        let mut p = Pet { look, set, frame: Frame::Idle, dpi: GetDpiForWindow(hwnd) as f32 / 96.0, home: (0, 0), lift: 0, since: Instant::now(), jump: None, special: None, drag: None };
        match (p.set["petBounds"]["x"].as_i64(), p.set["petBounds"]["y"].as_i64()) { (Some(x), Some(y)) => { p.home = (x as i32, y as i32); p.clamp(); } _ => p.reset() }
        p.show(hwnd);
        PET.set(Some(p));
        if std::env::var("PCM_HIDDEN").is_err() { ShowWindow(hwnd, SW_SHOWNOACTIVATE); }
        if eyes { SetTimer(hwnd, EYES, 4400, None); }
        go(hwnd);
        let mut m: MSG = std::mem::zeroed();
        while GetMessageW(&mut m, null_mut(), 0, 0) > 0 { TranslateMessage(&m); DispatchMessageW(&m); }
    }
}
