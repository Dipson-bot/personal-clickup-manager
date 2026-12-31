//! What Ranky says, on the Mac and Linux: the same bubble as bubble.rs, drawn as a panel.
use crate::{draw::{at, Panel, Side}, link, page, strip::Hit, w32::{self, *}, win::{self, dark}};
use serde_json::json;
use std::{cell::RefCell, sync::atomic::{AtomicBool, Ordering::Relaxed}, ptr::null_mut};

struct Say { win: isize, text: String, url: String, rem: String, panel: Panel, k: f32 }
thread_local! { static SAY: RefCell<Option<Say>> = const { RefCell::new(None) }; }
pub fn open() -> bool { SAY.with_borrow(|s| s.is_some()) }
/// A reminder waits for Snooze or Done; nothing else takes its place.
pub fn waiting() -> bool { SAY.with_borrow(|s| s.as_ref().is_some_and(|s| !s.rem.is_empty())) }

const W: f32 = 250.0;
/// A reminder waits for its Snooze / Done: until then Chrome shows whatever comes next (link.rs, rankyUp).
pub static WAITS: AtomicBool = AtomicBool::new(false);
/// `ms` 0 = until it is clicked.
pub fn say(text: &str, url: &str, rem: &str, k: f32, ms: u32) {
    close();
    WAITS.store(!rem.is_empty(), Relaxed);
    let text = text.replace('\r', "");
    let high = (w32::measure(&text, 13.0 * k, false, Some((W - 26.0) * k)).1 / k).ceil().min(180.0);
    let h = high + 18.0 + if rem.is_empty() { 0.0 } else { 32.0 };
    let (bg, fg, line) = if dark() { (0x23252b, 0xeef0f4, 0x3a3e47) } else { (0xffffff, 0x1c1d21, 0xd4d6dc) };
    let mut p = Panel::bare(W, h, None);
    p.shape(at(0.5, 0.5, W - 1.0, h - 1.0), 8.0, bg, Some(line));
    p.shape(at(1.0, 8.0, 3.0, h - 16.0), 1.5, 0xfac724, None);
    p.para(at(13.0, 8.0, W - 24.0, high + 2.0), &text, 13.0, fg);
    if !rem.is_empty() {
        for (i, name) in ["Snooze 10m", "Done"].iter().enumerate() {
            let r = at(if i == 0 { 13.0 } else { W / 2.0 + 3.0 }, h - 33.0, W / 2.0 - if i == 0 { 16.0 } else { 14.0 }, 24.0);
            p.shape(at(r.x + 0.5, r.y + 0.5, r.w - 1.0, r.h - 1.0), 5.0, bg, Some(line));
            p.text(r, name, 11.5, true, fg, Side::Mid);
            p.spot(r, Hit::Menu, name); // only its place counts: the first is Snooze, the second Done
        }
    }
    let hwnd = win::window("PcmRankySays", "Ranky says", Some(on), null_mut());
    if ms > 0 { unsafe { SetTimer(hwnd, 1, ms, None); } }
    SAY.set(Some(Say { win: hwnd as isize, text, url: url.into(), rem: rem.into(), panel: p, k }));
}
/// Above his head, or under his feet when there is no room; always on his screen.
pub fn place(x: i32, head: i32, feet: i32, area: &RECT) {
    SAY.with_borrow(|s| {
        let Some(s) = s else { return };
        let (w, h) = ((s.panel.w * s.k).round() as i32, (s.panel.h * s.k).round() as i32);
        let y = if head - h - 6 >= area.top { head - h - 6 } else { feet.min(area.bottom - h) };
        let far = if win::hidden() { -30000 } else { 0 }; // tests: off every screen
        s.panel.show(s.win as HWND, (x - w / 2).min(area.right - w).max(area.left) + far, y, s.k, 255, "bubble");
        unsafe { ShowWindow(s.win as HWND, SW_SHOWNOACTIVATE); }
    });
}
pub fn close() { WAITS.store(false, Relaxed); if let Some(s) = SAY.take() { unsafe { DestroyWindow(s.win as HWND); } } }

unsafe extern "system" fn on(_: HWND, msg: u32, _: WPARAM, l: LPARAM) -> LRESULT {
    match msg {
        WM_TIMER => close(),
        WM_LBUTTONUP => {
            let Some((text, url, rem, hit)) = SAY.with_borrow(|s| s.as_ref().map(|s| (s.text.clone(), s.url.clone(), s.rem.clone(), s.panel.hit((l & 0xffff) as i16 as f32 / s.k, (l >> 16 & 0xffff) as i16 as f32 / s.k)))) else { return 0 };
            if !rem.is_empty() {
                let Some(btn) = hit else { return 0 };
                link::push(json!({ "type": "remAct", "id": rem, "btn": btn }));
            }
            close();
            if rem.is_empty() { page::notice(&text, &url); }
        }
        _ => {}
    }
    0
}
