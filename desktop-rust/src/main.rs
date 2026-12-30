//! ClickUp Tracker, the light version: Ranky without a browser, for Windows, the Mac and Linux.
//!   clickup-tracker --shot <file.png> [idle|blink|1|2|3] [size]   draws a frame to a file and ends (tests)
//! For tests: PCM_PET = a json file with { svg, color }, PCM_PORT, PCM_USERDATA, PCM_HIDDEN; with that last one also
//! PCM_API = the port of a pretend ClickUp, PCM_SHOTS = a folder for pictures, PCM_SAY = yes to every question,
//! PCM_UPDATE = seconds nobody was at the computer (looks for updates of itself, at PCM_API too).
#![cfg_attr(windows, windows_subsystem = "windows")]
// some of the shared code is only for Windows; Linux has no bigger view yet
#![cfg_attr(not(windows), allow(dead_code))]
mod art;
mod ask;
mod auto;
#[cfg_attr(not(windows), path = "bubble_unix.rs")]
mod bubble;
mod clickup;
mod draw;
mod link;
mod extup;
mod files;
mod menu;
mod own;
#[cfg_attr(not(any(windows, target_os = "macos")), path = "page_unix.rs")]
mod page;
mod pet;
mod pc;
mod pill;
mod plan;
mod relay;
mod rules;
mod selfup;
mod strip;
#[cfg(not(windows))]
mod w32;
mod win;
mod work;

use std::path::PathBuf;

#[derive(Clone, PartialEq)]
pub struct Look { pub svg: String, pub color: String }

/// Where this user's programs keep their settings.
pub fn config() -> PathBuf {
    let var = |k: &str| std::env::var(k).ok().filter(|v| !v.is_empty()).map(PathBuf::from);
    if cfg!(windows) { return var("APPDATA").unwrap_or_default(); }
    let home = var("HOME").unwrap_or_default();
    if cfg!(target_os = "macos") { home.join("Library/Application Support") } else { var("XDG_CONFIG_HOME").unwrap_or_else(|| home.join(".config")) }
}
pub fn dir() -> PathBuf {
    std::env::var("PCM_USERDATA").map(PathBuf::from).unwrap_or_else(|_| config().join("ClickUp Tracker Light"))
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
    pet::run(look);
}
