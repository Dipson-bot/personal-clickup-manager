//! Small panels (the strip, its hover card): shapes as SVG, words by Windows, then handed over as one picture.
#[cfg(not(windows))]
use crate::w32::{self, HWND};
#[cfg(windows)]
use crate::win::wide;
use crate::{rules, strip::Hit, win};
use resvg::{tiny_skia::{Pixmap, Transform}, usvg};
use std::fmt::Write;
#[cfg(windows)]
use std::ptr::null_mut;
#[cfg(windows)]
use windows_sys::Win32::{Foundation::*, Graphics::Gdi::*, UI::WindowsAndMessaging::*};

pub struct Theme { pub bg: u32, pub text: u32, pub muted: u32, pub border: u32, pub track: u32, pub field: u32, pub blue: u32, pub green: u32, pub red: u32, pub amber: u32 }
pub fn theme() -> &'static Theme {
    const LIGHT: Theme = Theme { bg: 0xfaf7f2, text: 0x2e2a26, muted: 0x7b7064, border: 0xe0d7ca, track: 0xece5da, field: 0xfffdf9, blue: 0x378add, green: 0x16a34a, red: 0xdc2626, amber: 0xb45309 };
    const DARK: Theme = Theme { bg: 0x181b21, text: 0xe8eaed, muted: 0x9aa3b2, border: 0x2b3038, track: 0x2b3038, field: 0x1f232a, blue: 0x60a5fa, green: 0x22c55e, red: 0xf87171, amber: 0xfbbf24 };
    if win::dark() { &DARK } else { &LIGHT }
}

#[derive(Clone, Copy, PartialEq, Debug)]
pub struct Box4 { pub x: f32, pub y: f32, pub w: f32, pub h: f32 }
pub const fn at(x: f32, y: f32, w: f32, h: f32) -> Box4 { Box4 { x, y, w, h } }
impl Box4 { pub fn has(&self, x: f32, y: f32) -> bool { x >= self.x && x < self.x + self.w && y >= self.y && y < self.y + self.h } }
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Side { Left, Mid, Right }
#[derive(PartialEq)]
struct Word { r: Box4, s: String, px: f32, bold: bool, c: u32, side: Side, #[cfg(not(windows))] wrap: bool }
pub struct Spot { pub r: Box4, pub hit: Hit, pub hint: String }

/// Everything in 100 % pixels; the screen's scaling comes in when it is drawn.
pub struct Panel { pub w: f32, pub h: f32, svg: String, words: Vec<Word>, pub spots: Vec<Spot>, hot: Option<usize> }
impl PartialEq for Panel { fn eq(&self, o: &Self) -> bool { self.w == o.w && self.h == o.h && self.svg == o.svg && self.words == o.words } }
impl Panel {
    pub fn new(w: f32, h: f32, round: f32, hot: Option<usize>) -> Self {
        let t = theme();
        let mut p = Self::bare(w, h, hot);
        p.shape(at(0.5, 0.5, w - 1.0, h - 1.0), round, t.bg, Some(t.border));
        p
    }
    pub fn bare(w: f32, h: f32, hot: Option<usize>) -> Self { Panel { w, h, svg: String::new(), words: Vec::new(), spots: Vec::new(), hot } }
    pub fn shape(&mut self, r: Box4, round: f32, fill: u32, line: Option<u32>) {
        let _ = write!(self.svg, r##"<rect x="{}" y="{}" width="{}" height="{}" rx="{round}" fill="#{fill:06x}""##, r.x, r.y, r.w.max(0.0), r.h);
        if let Some(l) = line { let _ = write!(self.svg, r##" stroke="#{l:06x}""##); }
        self.svg += "/>";
    }
    pub fn raw(&mut self, svg: &str) { self.svg += svg; }
    pub fn text(&mut self, r: Box4, s: &str, px: f32, bold: bool, c: u32, side: Side) { self.words.push(Word { r, s: s.into(), px, bold, c, side, #[cfg(not(windows))] wrap: false }); }
    pub fn spot(&mut self, r: Box4, hit: Hit, hint: &str) { self.spots.push(Spot { r, hit, hint: hint.into() }); }
    pub fn button(&mut self, r: Box4, label: &str, px: f32, c: u32, hit: Hit, hint: &str) {
        let t = theme();
        let line = if self.hot == Some(self.spots.len()) { t.muted } else { t.border };
        self.shape(at(r.x + 0.5, r.y + 0.5, r.w - 1.0, r.h - 1.0), 6.0, t.field, Some(line));
        self.text(at(r.x + 3.0, r.y, r.w - 6.0, r.h), label, px, false, c, Side::Mid);
        self.spot(r, hit, hint);
    }
    /// Part of a bar: `r` filled to `part`, its left corners round, cut off at the box.
    pub fn fill(&mut self, r: Box4, part: f32, round: f32, c: u32, see: f32) {
        let id = self.svg.len();
        let _ = write!(self.svg, r##"<clipPath id="c{id}"><rect x="{}" y="{}" width="{}" height="{}" rx="{round}"/></clipPath><rect clip-path="url(#c{id})" x="{}" y="{}" width="{}" height="{}" fill="#{c:06x}" fill-opacity="{see}"/>"##, r.x, r.y, r.w, r.h, r.x, r.y, r.w * part.clamp(0.0, 1.0), r.h);
    }
    pub fn hit(&self, x: f32, y: f32) -> Option<usize> { self.spots.iter().position(|s| s.r.has(x, y)) }

    fn shot(&self, p: &Pixmap, d: std::path::PathBuf, k: f32, name: &str) {
        let _ = p.save_png(d.join(format!("{name}.png")));
        let spots: Vec<_> = self.spots.iter().map(|s| serde_json::json!({ "hit": format!("{:?}", s.hit), "x": ((s.r.x + s.r.w / 2.0) * k) as i32, "y": ((s.r.y + s.r.h / 2.0) * k) as i32 })).collect();
        let _ = std::fs::write(d.join(format!("{name}.json")), serde_json::json!({ "spots": spots, "words": self.words.iter().map(|w| w.s.clone()).collect::<Vec<_>>() }).to_string());
    }
    /// Draws it at (x, y) on the screen; `see` = 0 to 255.
    #[cfg(not(windows))]
    pub fn show(&self, hwnd: HWND, x: i32, y: i32, k: f32, see: u8, name: &str) {
        let svg = format!(r#"<svg xmlns="http://www.w3.org/2000/svg" width="{}" height="{}">{}</svg>"#, self.w, self.h, self.svg);
        let Some(mut p) = picture(&svg, (self.w * k).round() as u32, (self.h * k).round() as u32, k) else { return };
        let words: Vec<_> = self.words.iter().map(|t| w32::Text { x: t.r.x * k, y: t.r.y * k, w: t.r.w * k, h: t.r.h * k, s: &t.s, px: t.px * k, bold: t.bold, c: t.c, side: match t.side { Side::Left => w32::Line::Left, Side::Mid => w32::Line::Mid, Side::Right => w32::Line::Right }, wrap: t.wrap }).collect();
        w32::words(&mut p, &words);
        if let Some(d) = std::env::var_os("PCM_SHOTS").filter(|_| win::hidden()) { self.shot(&p, d.into(), k, name); }
        w32::picture(hwnd, &p, x, y, see);
    }
    /// Words over several lines, from the top of the box.
    #[cfg(not(windows))]
    pub fn para(&mut self, r: Box4, s: &str, px: f32, c: u32) { self.words.push(Word { r, s: s.into(), px, bold: false, c, side: Side::Left, wrap: true }); }
    /// Draws it at (x, y) on the screen; `see` = 0 to 255.
    #[cfg(windows)]
    pub fn show(&self, hwnd: HWND, x: i32, y: i32, k: f32, see: u8, name: &str) {
        let (w, h) = ((self.w * k).round() as i32, (self.h * k).round() as i32);
        let svg = format!(r#"<svg xmlns="http://www.w3.org/2000/svg" width="{}" height="{}">{}</svg>"#, self.w, self.h, self.svg);
        let Some(mut p) = picture(&svg, w as u32, h as u32, k) else { return };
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
                SetBkMode(dc, TRANSPARENT as _);
                for t in &self.words {
                    let f = font(t.px * k, t.bold);
                    let was = SelectObject(dc, f);
                    SetTextColor(dc, (t.c >> 16 & 255) | (t.c & 0xff00) | (t.c & 255) << 16);
                    let q = |v: f32| (v * k).round() as i32;
                    let mut r = RECT { left: q(t.r.x), top: q(t.r.y), right: q(t.r.x + t.r.w), bottom: q(t.r.y + t.r.h) };
                    DrawTextW(dc, wide(&t.s).as_ptr(), -1, &mut r, DT_SINGLELINE | DT_VCENTER | DT_NOPREFIX | DT_END_ELLIPSIS | match t.side { Side::Left => DT_LEFT, Side::Mid => DT_CENTER, Side::Right => DT_RIGHT });
                    SelectObject(dc, was);
                    DeleteObject(f);
                }
                GdiFlush();
                // words are drawn on solid ground only: Windows' text drawing forgets how solid it was
                for (o, i) in out.chunks_exact_mut(4).zip(p.data().chunks_exact(4)) { o[3] = i[3]; }
                if let Some(d) = std::env::var_os("PCM_SHOTS").filter(|_| win::hidden()) { // tests: what it looks like and where its buttons are
                    for (i, o) in p.data_mut().chunks_exact_mut(4).zip(out.chunks_exact(4)) { i.copy_from_slice(&[o[2], o[1], o[0], o[3]]); }
                    self.shot(&p, d.into(), k, name);
                }
                let (pos, size, zero) = (POINT { x, y }, SIZE { cx: w, cy: h }, POINT { x: 0, y: 0 });
                let blend = BLENDFUNCTION { BlendOp: AC_SRC_OVER as u8, BlendFlags: 0, SourceConstantAlpha: see, AlphaFormat: AC_SRC_ALPHA as u8 };
                UpdateLayeredWindow(hwnd, null_mut(), &pos, &size, dc, &zero, 0, &blend, ULW_ALPHA);
                SelectObject(dc, old);
                DeleteObject(bmp);
            }
            DeleteDC(dc);
        }
    }
}

fn picture(svg: &str, w: u32, h: u32, k: f32) -> Option<Pixmap> {
    let tree = usvg::Tree::from_str(svg, &usvg::Options::default(), &usvg::Resolvers::default()).ok()?;
    let mut p = Pixmap::new(w, h)?;
    resvg::render(&tree, Transform::from_scale(k, k), &mut p.as_mut());
    Some(p)
}
#[cfg(windows)]
fn font(px: f32, bold: bool) -> HFONT {
    unsafe { CreateFontW(-px.round() as i32, 0, 0, 0, if bold { 600 } else { 400 }, 0, 0, 0, DEFAULT_CHARSET as _, 0, 0, CLEARTYPE_QUALITY as _, 0, wide("Segoe UI").as_ptr()) }
}
/// How wide a word is, in 100 % pixels.
pub fn width(s: &str, px: f32, bold: bool) -> f32 { width_at(s, px, bold, 4.0) }
/// The same as drawn at this scaling: small letters come out wider than big ones shrunk.
#[cfg(not(windows))]
pub fn width_at(s: &str, px: f32, bold: bool, k: f32) -> f32 { w32::measure(s, px * k, bold, None).0 / k }
#[cfg(windows)]
pub fn width_at(s: &str, px: f32, bold: bool, k: f32) -> f32 {
    unsafe {
        let dc = CreateCompatibleDC(null_mut());
        let f = font(px * k, bold);
        let old = SelectObject(dc, f);
        let (w, mut z) = (wide(s), SIZE { cx: 0, cy: 0 });
        GetTextExtentPoint32W(dc, w.as_ptr(), w.len() as i32 - 1, &mut z);
        SelectObject(dc, old); DeleteObject(f); DeleteDC(dc);
        z.cx as f32 / k
    }
}

pub enum Mood { Sleep, Part(Option<f32>) }
/// Ranky's round face: its eyes show how the task is going.
pub fn face(x: f32, y: f32, size: f32, color: &str, mood: Mood) -> String {
    const E: &str = "#FAEEDA";
    let ok = color.starts_with('#') && color.len() <= 9 && color[1..].bytes().all(|c| c.is_ascii_hexdigit());
    let color = if ok { color } else { "#fac724" };
    let line = |d: &str, c: &str, w: f32| format!(r#"<path d="{d}" stroke="{c}" stroke-width="{w}" fill="none" stroke-linecap="round"/>"#);
    let mut anger = 0.0;
    let eyes = match mood {
        Mood::Sleep => line("M12.5 21h4.5M23 21h4.5", E, 2.0),
        Mood::Part(None) => line("M12.5 21h5M22.5 21h5", E, 2.4),
        Mood::Part(Some(p)) if p > 1.07 => { anger = ((p - 1.07) / 0.45).min(1.0); line("M12 18.5L17.5 21.5M28 18.5L22.5 21.5", if anger > 0.4 { "#FF8A80" } else { E }, 2.4) }
        Mood::Part(Some(p)) if p >= 0.93 => line("M12 22Q14.8 18.5 17.6 22M22.4 22Q25.2 18.5 28 22", E, 2.0),
        _ => format!(r#"<rect x="12.5" y="19.3" width="5" height="3.4" rx="1.7" fill="{E}"/><rect x="22.5" y="19.3" width="5" height="3.4" rx="1.7" fill="{E}"/>"#),
    };
    let red = anger * 0.7;
    format!(r##"<g transform="translate({x} {y}) scale({})"><path d="M20 6.5v3.5" stroke="#2C2C2A" stroke-opacity=".4" stroke-width="1.4"/><g stroke="#2C2C2A" stroke-opacity=".3" fill="{color}"><circle cx="20" cy="4.5" r="2"/><circle cx="20" cy="22" r="16"/></g><circle cx="20" cy="22" r="16" fill="#E24B4A" fill-opacity="{red}"/><rect x="8.5" y="14.5" width="23" height="14" rx="7" fill="#1f2124"/>{eyes}</g>"##, size / 40.0)
}

/// The icon by the clock, drawn from the app's own picture at the size Windows wants.
#[cfg(windows)]
pub fn icon() -> HICON {
    unsafe {
        let n = GetSystemMetrics(SM_CXSMICON).max(16);
        let ico = include_bytes!("../icons/icon.ico"); // one picture, a PNG after the 22-byte head
        let Ok(mut big) = Pixmap::decode_png(&ico[22..]) else { return LoadIconW(null_mut(), IDI_APPLICATION) };
        let Some(mut p) = Pixmap::new(n as u32, n as u32) else { return null_mut() };
        // smaller in halves, so thin lines stay
        while big.width() as i32 >= n * 2 { let (w, h) = (big.width() / 2, big.height() / 2); let Some(mut s) = Pixmap::new(w, h) else { break }; s.draw_pixmap(0, 0, big.as_ref(), &soft(), Transform::from_scale(0.5, 0.5), None); big = s; }
        let k = n as f32 / big.width() as f32;
        p.draw_pixmap(0, 0, big.as_ref(), &soft(), Transform::from_scale(k, k), None);
        let mut rgba = Vec::with_capacity((n * n * 4) as usize);
        for c in p.pixels() { let c = c.demultiply(); rgba.extend([c.blue(), c.green(), c.red(), c.alpha()]); }
        let color = CreateBitmap(n, n, 1, 32, rgba.as_ptr() as _);
        let mask = CreateBitmap(n, n, 1, 1, vec![0u8; ((n + 15) / 16 * 2 * n) as usize].as_ptr() as _);
        let i = CreateIconIndirect(&ICONINFO { fIcon: 1, xHotspot: 0, yHotspot: 0, hbmMask: mask, hbmColor: color });
        DeleteObject(color);
        DeleteObject(mask);
        i
    }
}
#[cfg(windows)]
fn soft() -> resvg::tiny_skia::PixmapPaint { resvg::tiny_skia::PixmapPaint { quality: resvg::tiny_skia::FilterQuality::Bilinear, ..Default::default() } }

/// The strip's five looks (the extension's General > Strip style): `task` and `day` = (filled part, colour, words).
pub fn strip_style(p: &mut Panel, r: Box4, style: &str, task: (f32, u32, &str), day: (f32, u32, &str), over: bool) {
    let t = theme();
    let ink = if over { t.red } else { t.text };
    let (y, h) = (r.y, r.h);
    let half = (r.w - 6.0) / 2.0;
    let (l, d) = (at(r.x, y, half, h), at(r.x + half + 6.0, y, half, h));
    let bar = |p: &mut Panel, b: Box4, v: (f32, u32, &str)| { p.fill(b, 1.0, 2.0, t.track, 1.0); p.fill(b, v.0, 2.0, v.1, 1.0); };
    match style {
        "L" => for (b, v, name, c) in [(l, task, "Task", ink), (d, day, "Today", t.green)] {
            let m = y + h / 2.0;
            p.text(at(b.x, m - 11.0, b.w, 12.0), &if over && name == "Task" { v.2.to_string() } else { format!("{name} {}", v.2) }, 10.5, over && name == "Task", c, Side::Left);
            bar(p, at(b.x, m + 4.0, b.w, 4.0), v);
        },
        "F" => {
            let (m, w) = (y + h / 2.0, 72.0);
            for (dy, v, c) in [(-7.0, task, ink), (7.0, day, t.green)] {
                bar(p, at(r.x, m + dy - 2.0, r.w - w - 6.0, 4.0), v);
                p.text(at(r.x + r.w - w, m + dy - 7.0, w, 14.0), v.2, 11.0, false, c, Side::Right);
            }
        }
        "H" => for (b, v, c) in [(l, task, ink), (d, day, t.green)] {
            let (cx, cy, len) = (b.x + 11.0, y + h / 2.0, std::f32::consts::TAU * 9.0);
            p.raw(&format!(r##"<g fill="none" stroke-width="3"><circle cx="{cx}" cy="{cy}" r="9" stroke="#{:06x}"/><circle cx="{cx}" cy="{cy}" r="9" stroke="#{:06x}" stroke-dasharray="{} {len}" transform="rotate(-90 {cx} {cy})"/></g>"##, t.track, v.1, len * v.0.clamp(0.0, 1.0)));
            p.text(at(b.x + 26.0, y, b.w - 26.0, h), v.2, 11.0, false, c, Side::Left);
        },
        "J" => {
            for (yy, v) in [(y + 1.0, task), (y + h - 3.0, day)] { p.fill(at(r.x, yy, r.w, 2.0), v.0, 0.0, v.1, 1.0); }
            p.text(at(r.x, y, half, h), task.2, 13.0, true, ink, Side::Left);
            p.text(at(d.x, y, half, h), &format!("today {}", day.2), 11.0, false, t.green, Side::Right);
        }
        _ => for (b, v, s, c, line) in [(l, task, task.2.to_string(), ink, if over { t.red } else { t.border }), (d, day, Some(format!("Today {}", day.2)).filter(|s| width(s, 11.5, true) <= half - 6.0).unwrap_or(day.2.into()), t.green, t.border)] {
            let b = at(b.x, y + h / 2.0 - 10.0, b.w, 20.0);
            p.fill(b, v.0, 5.0, v.1, 0.38);
            p.raw(&format!(r##"<rect x="{}" y="{}" width="{}" height="19" rx="5" fill="none" stroke="#{line:06x}"/>"##, b.x + 0.5, b.y + 0.5, b.w - 1.0));
            p.text(at(b.x + 3.0, b.y, b.w - 6.0, b.h), &s, 10.5, true, c, Side::Mid);
        },
    }
}
pub fn mood(n: &rules::Now) -> &'static str {
    if n.est <= 0 { return "No estimate set"; }
    match n.tracked as f32 / n.est as f32 { p if p < 0.25 => "Just started", p if p < 0.5 => "Warming up", p if p < 0.8 => "Halfway there", p if p < 0.93 => "Almost there", p if p <= 1.07 => "Right on estimate", p if p < 1.25 => "A little over", p if p < 1.45 => "Over estimate", _ => "Way over!" }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    #[test]
    fn the_icon_has_a_picture() {
        unsafe {
            let (dc, i) = (CreateCompatibleDC(null_mut()), icon());
            let mut bi: BITMAPINFO = std::mem::zeroed();
            bi.bmiHeader = BITMAPINFOHEADER { biSize: size_of::<BITMAPINFOHEADER>() as u32, biWidth: 32, biHeight: -32, biPlanes: 1, biBitCount: 32, biCompression: BI_RGB, ..std::mem::zeroed() };
            let mut bits = null_mut();
            let bmp = CreateDIBSection(dc, &bi, DIB_RGB_COLORS, &mut bits, null_mut(), 0);
            SelectObject(dc, bmp);
            assert!(!i.is_null() && DrawIconEx(dc, 0, 0, i, 32, 32, 0, null_mut(), DI_NORMAL) != 0);
            GdiFlush();
            let px = std::slice::from_raw_parts(bits as *const u8, 32 * 32 * 4);
            assert!(px.chunks_exact(4).filter(|c| c[0] as u32 + c[1] as u32 + c[2] as u32 > 60).count() > 200);
            if let Some(f) = std::env::var_os("PCM_ICON") { let mut p = Pixmap::new(32, 32).unwrap(); for (o, c) in p.data_mut().chunks_exact_mut(4).zip(px.chunks_exact(4)) { o.copy_from_slice(&[c[2], c[1], c[0], 255]); } p.save_png(f).unwrap(); }
        }
    }
}
