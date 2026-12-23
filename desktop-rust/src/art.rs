//! Ranky's picture: the extension's own SVG, drawn once into pixels. Nothing here runs while he stands still.
use resvg::tiny_skia::{Pixmap, Transform};
use resvg::usvg;

/// The room he is drawn in, at 100 % size: the same box as desktop-tracker/src/pet.html.
pub const ROOM: (f32, f32) = (180.0, 200.0);
const ME: f32 = 110.0;
const LEFT: f32 = 35.0;
const TOP: f32 = 84.0;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Frame {
    Idle,
    Blink,
    /// 1 to 3: the other pictures of a look that changes poses
    Pose(u8),
}

/// Ranky's three colours from the extension's palette colour ("#rgb", "#rrggbb" or "rgb(...)"); anything else: his own gold.
fn colours(color: &str) -> [String; 3] {
    let hex = |s: &str| -> Option<Vec<f32>> { (0..3).map(|i| if s.len() >= 6 { u8::from_str_radix(s.get(i * 2..i * 2 + 2)?, 16).ok() } else { u8::from_str_radix(s.get(i..i + 1)?, 16).ok().map(|v| v * 17) }).map(|v| v.map(f32::from)).collect() };
    let c = color.trim();
    let v = if let Some(h) = c.strip_prefix('#') { hex(h) } else {
        c.strip_prefix("rgb").and_then(|t| t.trim_start_matches('a').strip_prefix('(')).map(|t| t.split([',', ' ', ')', '/']).filter(|p| !p.is_empty()).take(3).filter_map(|p| p.parse().ok()).collect())
    };
    let Some(v) = v.filter(|v: &Vec<f32>| v.len() == 3) else { return ["#fac724".into(), "#b8890a".into(), "#fff6d6".into()] };
    let mix = |k: f32, to: [f32; 3]| { let m = |i: usize| (v[i] * k + to[i] * (1.0 - k)).clamp(0.0, 255.0) as u8; format!("#{:02x}{:02x}{:02x}", m(0), m(1), m(2)) };
    [mix(1.0, [0.0; 3]), mix(0.7, [0.0; 3]), mix(0.22, [255.0, 253.0, 242.0])]
}

/// The page's CSS that matters for a still picture.
fn css([body, edge, belly]: &[String; 3], frame: Frame) -> String {
    let mut s = format!(
        ".pb{{fill:{body}}}.pe{{fill:{edge}}}.ps{{stroke:{edge}}}.pl{{fill:{belly}}}.pet-aura{{opacity:.5}}\
         .pet-drop,.fx,.pet-bolt,.rk-oball,.rk-oorbs,.rk-ospark,.rk-oburst,.rk-ologo,.rk-oshine{{display:none}}.rk-op{{opacity:0}}"
    );
    if let Frame::Pose(n) = frame {
        s += &format!(".rk-op0{{opacity:0}}.rk-op{n}{{opacity:1}}");
    }
    s
}

/// The extension's markup as a stand-alone picture.
pub fn prepare(svg: &str, color: &str, frame: Frame) -> String {
    let mut s = svg.to_string();
    while let (Some(a), Some(b)) = (s.find("<style"), s.find("</style>")) {
        if b < a { break; }
        s.replace_range(a..b + 8, "");
    }
    let c = colours(color); // var() is not known to the drawing library
    s = s.replace("var(--pet-body,#fac724)", &c[0]).replace("var(--pet-edge,#b8890a)", &c[1]).replace("var(--pet-belly,#fff6d6)", &c[2]);
    if frame == Frame::Blink {
        s = s.replace("<g class=\"eye\">", "<g class=\"eye\" transform=\"translate(0 20.25) scale(1 .1)\">");
    }
    let Some(end) = s.find('>') else { return s };
    s.insert_str(end + 1, &format!("<style>{}</style>", css(&c, frame)));
    if !s[..end].contains("xmlns=") {
        s.insert_str(4, " xmlns=\"http://www.w3.org/2000/svg\" xmlns:xlink=\"http://www.w3.org/1999/xlink\"");
    }
    s
}

pub fn has_poses(svg: &str) -> bool { svg.contains("rk-mv-poses") }
pub fn has_eyes(svg: &str) -> bool { svg.contains("<g class=\"eye\">") }

/// Draws one frame at `scale` (size x screen scaling), with the soft shadow under it.
pub fn draw(svg: &str, color: &str, frame: Frame, scale: f32) -> Result<Pixmap, String> {
    let mut res = usvg::Resolvers::default();
    res.image_href.resolve_string = Box::new(|_, _, _| None); // pictures inside the drawing only, never a file on this computer
    let tree = usvg::Tree::from_str(&prepare(svg, color, frame), &usvg::Options::default(), &res).map_err(|e| e.to_string())?;
    let (w, h) = ((ROOM.0 * scale).round() as u32, (ROOM.1 * scale).round() as u32);
    let mut art = Pixmap::new(w, h).ok_or("no room to draw")?;
    let k = ME * scale / tree.size().width().max(tree.size().height());
    resvg::render(&tree, Transform::from_row(k, 0.0, 0.0, k, LEFT * scale, TOP * scale), &mut art.as_mut());
    Ok(shadowed(&art, (8.0 * scale).round() as usize, (5.0 * scale).round().max(1.0) as usize))
}

/// drop-shadow(0 8px 10px rgba(0,0,0,.28)) with three box blurs.
fn shadowed(art: &Pixmap, dy: usize, r: usize) -> Pixmap {
    let (w, h) = (art.width() as usize, art.height() as usize);
    let mut a = vec![0f32; w * h];
    for y in dy..h {
        for x in 0..w { a[y * w + x] = art.data()[((y - dy) * w + x) * 4 + 3] as f32; }
    }
    let mut t = vec![0f32; w * h];
    let n = (2 * r + 1) as f32;
    for _ in 0..3 {
        for (count, len, step, next) in [(h, w, 1usize, w), (w, h, w, 1usize)] {
            for line in 0..count {
                let at = |i: usize| line * next + i * step;
                let mut sum: f32 = (0..=r.min(len - 1)).map(|i| a[at(i)]).sum();
                for i in 0..len {
                    t[at(i)] = sum / n;
                    if i + r + 1 < len { sum += a[at(i + r + 1)]; }
                    if i >= r { sum -= a[at(i - r)]; }
                }
            }
            std::mem::swap(&mut a, &mut t);
        }
    }
    let mut out = art.clone();
    for (p, s) in out.data_mut().chunks_exact_mut(4).zip(&a) {
        p[3] = (p[3] as f32 + s * 0.28 * (255 - p[3]) as f32 / 255.0).round().min(255.0) as u8;
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    const EYE: &str = "<svg viewBox=\"0 0 58 58\"><style>@keyframes x{0%{opacity:0}}</style><g class=\"eye\"><rect x=\"10\" y=\"10\" width=\"20\" height=\"25\" class=\"pb\"/></g><g class=\"fx\"><rect width=\"58\" height=\"58\"/></g></svg>";
    fn solid(p: &Pixmap) -> usize { p.data().chunks_exact(4).filter(|c| c[3] == 255).count() }
    #[test]
    fn draws_in_the_picked_colour_and_blinks() {
        let open = draw(EYE, "#ff0000", Frame::Idle, 1.0).unwrap();
        assert!(open.data().chunks_exact(4).any(|c| c == [255, 0, 0, 255]));
        let shut = draw(EYE, "#ff0000", Frame::Blink, 1.0).unwrap();
        assert!(solid(&shut) * 5 < solid(&open) && solid(&shut) > 0);
    }
    #[test]
    fn palette_colours() {
        assert_eq!(colours("#f00")[0], "#ff0000");
        assert_eq!(colours("rgb(10, 20, 30)")[0], "#0a141e");
        for bad in ["", "#zz", "red", "url(x)", "#é1"] { assert_eq!(colours(bad)[0], "#fac724"); }
    }
    #[test]
    fn hidden_effects_stay_hidden_and_size_scales() {
        let one = draw(EYE, "", Frame::Idle, 1.0).unwrap();
        assert_eq!(one.pixel(40, 190).unwrap().alpha(), 0);
        let two = draw(EYE, "", Frame::Idle, 2.0).unwrap();
        assert_eq!((two.width(), two.height()), (360, 400));
    }
    #[test]
    fn a_broken_picture_is_an_error_not_a_crash() { assert!(draw("<svg", "", Frame::Idle, 1.0).is_err()); assert!(draw("", "", Frame::Idle, 1.0).is_err()); }
}
