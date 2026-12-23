//! ClickUp Tracker, the light version: Ranky without a browser. Windows first; the released app is still desktop-tracker/.
//!   clickup-tracker --shot <file.png> [idle|blink|1|2|3] [size]   draws a frame to a file and ends (tests)
//! PCM_PET = a json file with { svg, color } - until the extension's connection is here.
#![windows_subsystem = "windows"]
mod art;
#[cfg(windows)]
mod pet;

pub struct Look { pub svg: String, pub color: String }

fn look() -> Option<Look> {
    let t = std::fs::read_to_string(std::env::var("PCM_PET").ok()?).ok()?;
    let v: serde_json::Value = serde_json::from_str(&t).ok()?;
    Some(Look { svg: v["svg"].as_str()?.into(), color: v["color"].as_str().unwrap_or("").into() })
}

fn main() {
    let Some(look) = look() else { std::process::exit(2) };
    let a: Vec<String> = std::env::args().collect();
    if a.get(1).is_some_and(|x| x == "--shot") {
        let frame = match a.get(3).map(String::as_str) { Some("blink") => art::Frame::Blink, Some(n @ ("1" | "2" | "3")) => art::Frame::Pose(n.parse().unwrap()), _ => art::Frame::Idle };
        let size = a.get(4).and_then(|s| s.parse().ok()).unwrap_or(1.0);
        let ok = art::draw(&look.svg, &look.color, frame, size).and_then(|p| p.save_png(&a[2]).map_err(|e| e.to_string()));
        std::process::exit(ok.is_err() as i32);
    }
    #[cfg(windows)]
    pet::run(look);
}
