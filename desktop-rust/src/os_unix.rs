//! What the Mac and Linux do their own way: local time, the sign-in, start with the computer, folders.
use crate::w32;
use base64::{engine::general_purpose::STANDARD, Engine};
use std::{fs, path::{Path, PathBuf}, process::{Command, Stdio}};
pub use w32::{boxed, dark, idle_secs, pick_folder, run, to_bin};
pub fn window(_: &str, title: &str, proc: Option<w32::Proc>, _: w32::HWND) -> w32::HWND { w32::window(title, proc.unwrap()) }
pub fn sha256(b: &[u8]) -> Option<[u8; 32]> { use sha2::Digest; Some(sha2::Sha256::digest(b).into()) }

/// Windows' calendar parts, under its names: the shared code reads these.
#[allow(non_snake_case)]
#[derive(Clone, Copy, Default)]
pub struct SYSTEMTIME { pub wYear: u16, pub wMonth: u16, pub wDayOfWeek: u16, pub wDay: u16, pub wHour: u16, pub wMinute: u16, pub wSecond: u16, pub wMilliseconds: u16 }
pub fn local(ms: i64) -> SYSTEMTIME {
    let secs = ms.div_euclid(1000) as libc::time_t;
    let t = unsafe { let mut t: libc::tm = std::mem::zeroed(); libc::localtime_r(&secs, &mut t); t };
    SYSTEMTIME { wYear: (t.tm_year + 1900) as u16, wMonth: t.tm_mon as u16 + 1, wDayOfWeek: t.tm_wday as u16, wDay: t.tm_mday as u16, wHour: t.tm_hour as u16, wMinute: t.tm_min as u16, wSecond: t.tm_sec as u16, wMilliseconds: ms.rem_euclid(1000) as u16 }
}
pub fn from_local(l: &SYSTEMTIME) -> i64 {
    unsafe {
        let mut t: libc::tm = std::mem::zeroed();
        (t.tm_year, t.tm_mon, t.tm_mday, t.tm_hour, t.tm_min, t.tm_sec, t.tm_isdst) = (l.wYear as i32 - 1900, l.wMonth as i32 - 1, l.wDay as i32, l.wHour as i32, l.wMinute as i32, l.wSecond as i32, -1);
        libc::mktime(&mut t) as i64 * 1000 + l.wMilliseconds as i64
    }
}

/// shortcut: not encrypted, only this user's account can read the file (win::write). Use the Keychain / Secret Service
/// once the app is signed: until then each update would make the Mac ask for the password again.
pub fn crypt(data: &[u8], _: bool) -> Option<Vec<u8>> { Some(data.to_vec()) }
pub fn base64(b: &[u8]) -> String { STANDARD.encode(b) }
pub fn unbase64(s: &str) -> Option<Vec<u8>> {
    let s: String = s.chars().filter(|c| !c.is_ascii_whitespace()).collect();
    if s.is_empty() { None } else { STANDARD.decode(s).ok() }
}

pub fn home() -> PathBuf { PathBuf::from(std::env::var("HOME").unwrap_or_default()) }
#[cfg(target_os = "macos")]
pub fn documents() -> PathBuf { home().join("Documents") }
pub fn downloads() -> PathBuf { home().join("Downloads") }
#[cfg(not(target_os = "macos"))]
pub fn documents() -> PathBuf { gtk::glib::user_special_dir(gtk::glib::UserDirectory::Documents).unwrap_or_else(|| home().join("Documents")) }

const OPEN: &str = if cfg!(target_os = "macos") { "open" } else { "xdg-open" };
fn started(c: &mut Command) -> Result<(), String> {
    let mut p = c.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn().map_err(|e| e.to_string())?;
    std::thread::spawn(move || p.wait()); // else it stays in the list of programs after it ended
    Ok(())
}
pub fn launch(url: &str) { let _ = started(Command::new(OPEN).arg(url)); }
pub fn open_path(p: &Path) -> Result<(), String> { started(Command::new(OPEN).arg(p)) }
/// Its folder; on the Mac with the file picked out.
pub fn show_file(p: &Path) {
    let _ = if cfg!(target_os = "macos") { started(Command::new(OPEN).arg("-R").arg(p)) } else { started(Command::new(OPEN).arg(p.parent().unwrap_or(p))) };
}

// ---------- start with the computer ----------
#[cfg(target_os = "macos")]
fn login_file() -> PathBuf { home().join("Library/LaunchAgents/com.rankmetop.clickup-tracker-light.plist") }
#[cfg(not(target_os = "macos"))]
fn login_file() -> PathBuf { crate::config().join("autostart/clickup-tracker-light.desktop") }
fn login_text(exe: &str) -> String {
    if cfg!(target_os = "macos") {
        let exe = exe.replace('&', "&amp;").replace('<', "&lt;");
        format!("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\">\n<plist version=\"1.0\"><dict><key>Label</key><string>com.rankmetop.clickup-tracker-light</string><key>ProgramArguments</key><array><string>{exe}</string><string>--auto</string></array><key>RunAtLoad</key><true/></dict></plist>\n")
    } else {
        // the desktop file rules: these four are escaped inside quotes, and % is doubled
        let q: String = exe.chars().flat_map(|c| if "\"`$\\".contains(c) { vec!['\\', c] } else if c == '%' { vec!['%', '%'] } else { vec![c] }).collect();
        format!("[Desktop Entry]\nType=Application\nName=ClickUp Tracker Light\nExec=\"{q}\" --auto\nX-GNOME-Autostart-enabled=true\n")
    }
}
pub fn at_login() -> bool { login_file().exists() }
pub fn set_at_login(on: bool) {
    let f = login_file();
    if !on { let _ = fs::remove_file(f); return; }
    let Ok(exe) = std::env::current_exe() else { return };
    if let Some(d) = f.parent() { let _ = fs::create_dir_all(d); }
    let _ = fs::write(f, login_text(&exe.to_string_lossy()));
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn starts_with_the_computer_from_any_folder() {
        let t = login_text("/a b/x&y$z");
        assert!(if cfg!(target_os = "macos") { t.contains("<string>/a b/x&amp;y$z</string>") } else { t.contains("Exec=\"/a b/x&y\\$z\" --auto") });
    }
    #[test]
    fn files_travel_whole() { assert_eq!(unbase64(&base64(b"\0\xffabc")).unwrap(), b"\0\xffabc"); assert!(unbase64("").is_none()); }
}
