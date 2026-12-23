//! ClickUp Tracker, the light version: Ranky without a browser. Windows first; the released app is still desktop-tracker/.
//!   clickup-tracker --shot <file.png> [idle|blink|1|2|3] [size]   draws a frame to a file and ends (tests)
//! For tests: PCM_PET = a json file with { svg, color }, PCM_PORT, PCM_USERDATA, PCM_HIDDEN; with that last one also
//! PCM_API = the port of a pretend ClickUp, PCM_SHOTS = a folder for pictures, PCM_SAY = yes to every question,
//! PCM_UPDATE = seconds nobody was at the computer (looks for updates of itself, at PCM_API too).
#![windows_subsystem = "windows"]
mod art;
#[cfg(windows)]
mod ask;
#[cfg(windows)]
mod auto;
#[cfg(windows)]
mod bubble;
#[cfg(windows)]
mod clickup;
#[cfg(windows)]
mod draw;
#[cfg(windows)]
mod link;
#[cfg(windows)]
mod extup;
#[cfg(windows)]
mod files;
#[cfg(windows)]
mod menu;
#[cfg(windows)]
mod page;
#[cfg(windows)]
mod pet;
#[cfg(windows)]
mod pc;
#[cfg(windows)]
mod pill;
#[cfg(windows)]
mod relay;
#[cfg(windows)]
mod rules;
#[cfg(windows)]
mod selfup;
#[cfg(windows)]
mod strip;
#[cfg(windows)]
mod win;
#[cfg(windows)]
mod work;

use std::path::PathBuf;

#[derive(Clone, PartialEq)]
pub struct Look { pub svg: String, pub color: String }

pub fn dir() -> PathBuf {
    std::env::var("PCM_USERDATA").map(PathBuf::from).unwrap_or_else(|_| PathBuf::from(std::env::var("APPDATA").unwrap_or_default()).join("ClickUp Tracker Light"))
}

/// The last look the extension sent, so he is himself before Chrome is open.
fn look() -> Option<Look> {
    let t = std::fs::read_to_string(std::env::var("PCM_PET").map(PathBuf::from).unwrap_or_else(|_| dir().join("look.json"))).ok()?;
    let v: serde_json::Value = serde_json::from_str(&t).ok()?;
    Some(Look { svg: v["svg"].as_str()?.into(), color: v["color"].as_str().unwrap_or("").into() })
}

fn main() {
    let look = look().unwrap_or_else(|| Look { svg: include_str!("ranky.svg").into(), color: String::new() });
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
