//! What Ranky says: a small window of its own, there only while he has something to say.
use crate::link;
use serde_json::json;
use std::{cell::RefCell, ptr::{null, null_mut}};
use windows_sys::Win32::{
    Foundation::*, Graphics::{Dwm::*, Gdi::*}, System::{LibraryLoader::GetModuleHandleW, Registry::*},
    UI::{Shell::ShellExecuteW, WindowsAndMessaging::*},
};

#[derive(Default)]
struct Say { text: String, url: String, rem: String, dpi: f32, buttons: [RECT; 2] }
thread_local! {
    static SAY: RefCell<Say> = RefCell::new(Say::default());
    static WIN: RefCell<HWND> = const { RefCell::new(null_mut()) };
}
fn wide(s: &str) -> Vec<u16> { s.encode_utf16().chain([0]).collect() }
pub fn window() -> HWND { WIN.with_borrow(|w| *w) }
pub fn open() -> bool { !window().is_null() }
/// A reminder waits for Snooze or Done; nothing else takes its place.
pub fn waiting() -> bool { open() && SAY.with_borrow(|s| !s.rem.is_empty()) }

fn dark() -> bool {
    let (mut v, mut n) = (1u32, 4u32);
    unsafe { RegGetValueW(HKEY_CURRENT_USER, wide("Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize").as_ptr(), wide("AppsUseLightTheme").as_ptr(), RRF_RT_REG_DWORD, null_mut(), &mut v as *mut u32 as _, &mut n); }
    v == 0
}
fn font(dpi: f32, px: f32, weight: i32) -> HFONT {
    unsafe { CreateFontW(-(px * dpi).round() as i32, 0, 0, 0, weight, 0, 0, 0, DEFAULT_CHARSET as _, 0, 0, CLEARTYPE_QUALITY as _, 0, wide("Segoe UI").as_ptr()) }
}
const WORDS: u32 = DT_WORDBREAK | DT_NOPREFIX | DT_EDITCONTROL | DT_END_ELLIPSIS;

/// `ms` 0 = until it is clicked.
pub fn say(text: &str, url: &str, rem: &str, dpi: f32, ms: u32) {
    close();
    let p = |v: f32| (v * dpi).round() as i32;
    let (w, text) = (p(250.0), text.replace('\r', ""));
    unsafe {
        let dc = GetDC(null_mut());
        let f = font(dpi, 13.0, 400);
        let old = SelectObject(dc, f);
        let mut r = RECT { left: 0, top: 0, right: w - p(26.0), bottom: 0 };
        DrawTextW(dc, wide(&text).as_ptr(), -1, &mut r, DT_CALCRECT | DT_WORDBREAK | DT_NOPREFIX | DT_EDITCONTROL);
        SelectObject(dc, old); DeleteObject(f); ReleaseDC(null_mut(), dc);
        let row = if rem.is_empty() { 0 } else { p(32.0) };
        let h = r.bottom.min(p(180.0)) + p(18.0) + row;
        let (top, mid) = (h - p(33.0), w / 2);
        let buttons = [RECT { left: p(13.0), top, right: mid - p(3.0), bottom: top + p(24.0) }, RECT { left: mid + p(3.0), top, right: w - p(11.0), bottom: top + p(24.0) }];
        SAY.set(Say { text, url: url.into(), rem: rem.into(), dpi, buttons });
        let (class, inst) = (wide("PcmRankySays"), GetModuleHandleW(null()));
        RegisterClassW(&WNDCLASSW { style: CS_DROPSHADOW, lpfnWndProc: Some(on), hInstance: inst, lpszClassName: class.as_ptr(), hCursor: LoadCursorW(null_mut(), IDC_HAND), ..std::mem::zeroed() });
        let hwnd = CreateWindowExW(WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE, class.as_ptr(), class.as_ptr(), WS_POPUP, 0, 0, w, h, null_mut(), null_mut(), inst, null());
        let round = DWMWCP_ROUND;
        DwmSetWindowAttribute(hwnd, DWMWA_WINDOW_CORNER_PREFERENCE as _, &round as *const _ as _, 4);
        WIN.set(hwnd);
        if ms > 0 { SetTimer(hwnd, 1, ms, None); }
    }
}
/// Above his head, or under his feet when there is no room; always on his screen.
pub fn place(x: i32, head: i32, feet: i32, area: &RECT) {
    let hwnd = window();
    if hwnd.is_null() { return; }
    unsafe {
        let mut r: RECT = std::mem::zeroed();
        GetWindowRect(hwnd, &mut r);
        let (w, h) = (r.right - r.left, r.bottom - r.top);
        let y = if head - h - 6 >= area.top { head - h - 6 } else { feet.min(area.bottom - h) };
        let far = if std::env::var("PCM_HIDDEN").is_ok() { -30000 } else { 0 }; // tests: off every screen
        SetWindowPos(hwnd, null_mut(), (x - w / 2).min(area.right - w).max(area.left) + far, y, 0, 0, SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE);
        ShowWindow(hwnd, SW_SHOWNOACTIVATE);
    }
}
pub fn close() {
    let hwnd = window();
    if !hwnd.is_null() { WIN.set(null_mut()); unsafe { DestroyWindow(hwnd); } }
}

unsafe fn paint(hwnd: HWND, dc: HDC) {
    let rgb = |v: u32| (v >> 16 & 255) | (v & 0xff00) | (v & 255) << 16;
    let (bg, fg, line) = if dark() { (rgb(0x23252b), rgb(0xeef0f4), rgb(0x3a3e47)) } else { (rgb(0xffffff), rgb(0x1c1d21), rgb(0xd4d6dc)) };
    SAY.with_borrow(|s| {
        let p = |v: f32| (v * s.dpi).round() as i32;
        let fill = |r: &RECT, c: u32| { let b = CreateSolidBrush(c); FillRect(dc, r, b); DeleteObject(b); };
        let mut r: RECT = std::mem::zeroed();
        GetClientRect(hwnd, &mut r);
        fill(&r, bg);
        fill(&RECT { right: p(3.0), ..r }, rgb(0xfac724));
        SetBkMode(dc, TRANSPARENT as _);
        SetTextColor(dc, fg);
        let f = font(s.dpi, 13.0, 400);
        let old = SelectObject(dc, f);
        let mut t = RECT { left: p(13.0), top: p(8.0), right: r.right - p(11.0), bottom: r.bottom - p(8.0) - if s.rem.is_empty() { 0 } else { p(32.0) } };
        DrawTextW(dc, wide(&s.text).as_ptr(), -1, &mut t, WORDS);
        if !s.rem.is_empty() {
            let b = font(s.dpi, 11.5, 600);
            SelectObject(dc, b);
            for (r, name) in s.buttons.iter().zip(["Snooze 10m", "Done"]) {
                let e = CreateSolidBrush(line);
                FrameRect(dc, r, e);
                DeleteObject(e);
                let mut r = *r;
                DrawTextW(dc, wide(name).as_ptr(), -1, &mut r, DT_CENTER | DT_VCENTER | DT_SINGLELINE);
            }
            SelectObject(dc, f);
            DeleteObject(b);
        }
        SelectObject(dc, old);
        DeleteObject(f);
    });
}

unsafe extern "system" fn on(hwnd: HWND, msg: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    match msg {
        WM_PAINT => { let mut ps: PAINTSTRUCT = std::mem::zeroed(); let dc = BeginPaint(hwnd, &mut ps); paint(hwnd, dc); EndPaint(hwnd, &ps); }
        WM_PRINTCLIENT => paint(hwnd, w as HDC),
        WM_TIMER => close(),
        WM_LBUTTONUP => {
            let (x, y) = ((l & 0xffff) as i16 as i32, (l >> 16 & 0xffff) as i16 as i32);
            let (url, rem, hit) = SAY.with_borrow(|s| (s.url.clone(), s.rem.clone(), s.buttons.iter().position(|r| x >= r.left && x < r.right && y >= r.top && y < r.bottom)));
            if !rem.is_empty() {
                let Some(btn) = hit else { return 0 };
                link::push(json!({ "type": "remAct", "id": rem, "btn": btn }));
            } else if !url.is_empty() { ShellExecuteW(null_mut(), wide("open").as_ptr(), wide(&url).as_ptr(), null(), null(), SW_SHOWNORMAL); }
            close();
        }
        _ => return DefWindowProcW(hwnd, msg, w, l),
    }
    0
}
