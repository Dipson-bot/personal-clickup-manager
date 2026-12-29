//! pc.rs on the Mac and Linux: each command is one of the system's own programs with fixed words, never a command line.
use super::{known, site, Act::{self, *}, Cmd};
use crate::win;
use std::process::{Command, Stdio};

fn ran(program: &str, args: &[&str]) -> bool { Command::new(program).args(args).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).status().is_ok_and(|s| s.success()) }
fn flat(s: &str) -> String { s.to_lowercase().chars().filter(|c| c.is_alphanumeric()).collect() }

pub fn exec(c: &Cmd) -> (bool, String) {
    let said = |ok: bool, yes: &str, no: &str| (ok, if ok { yes } else { no }.to_string());
    match c.act {
        Lock => said(own::lock(), "Locked.", "I couldn't lock the screen on this computer."),
        Sleep => said(own::sleep(), "Good night!", "I couldn't put the computer to sleep."),
        Mute | Unmute => said(own::sound(c.act), if c.act == Mute { "Muted." } else { "Sound's back on." }, "I couldn't change the sound here."),
        VolUp | VolDown => said(own::sound(c.act), if c.act == VolUp { "Louder." } else { "Quieter." }, "I couldn't change the volume here."),
        Open => open(&c.arg),
        CloseAll => own::close_all(),
        Shutdown => said(own::end(c.act), "Shutting down. Bye!", own::NOT_ENDED),
        Restart => said(own::end(c.act), "Restarting. See you soon!", own::NOT_ENDED),
        SignOut => said(own::end(c.act), "Signing you out.", own::NOT_ENDED),
    }
}
fn open(name: &str) -> (bool, String) {
    let app = known(&own::APPS, name);
    if let (Some(u), None) = (site(name), app) { win::open_web(&u); return (true, format!("Opening {name}.")); }
    if name.starts_with('-') || !name.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b" .+-_".contains(&b)) { return (false, "I don't know how to open that.".into()); }
    if own::open(app.unwrap_or(name)) { (true, format!("Opening {name}.")) } else { (false, format!("I couldn't find {name} on this computer.")) }
}
/// Is a program of this name open. None = can't tell.
pub fn has_window(name: &str) -> Option<bool> { own::is_open(known(&own::APPS, name).unwrap_or(name)) }
pub use own::permission;

#[cfg(target_os = "macos")]
mod own {
    use super::*;
    use objc2_app_kit::{NSApplicationActivationPolicy, NSRunningApplication, NSWorkspace};
    pub const APPS: [(&str, &str); 14] = [("chrome", "Google Chrome"), ("edge", "Microsoft Edge"), ("files", "Finder"), ("my files", "Finder"), ("settings", "System Settings"), ("system preferences", "System Settings"), ("word", "Microsoft Word"), ("excel", "Microsoft Excel"),
        ("powerpoint", "Microsoft PowerPoint"), ("outlook", "Microsoft Outlook"), ("teams", "Microsoft Teams"), ("vs code", "Visual Studio Code"), ("vscode", "Visual Studio Code"), ("task manager", "Activity Monitor")];
    pub const NOT_ENDED: &str = "Your Mac didn't let me do that. Allow it in System Settings > Privacy & Security > Automation: ClickUp Tracker Light > System Events.";
    fn osa(s: &str) -> bool { ran("osascript", &["-e", s]) }

    /// The Mac's own "lock screen" function. None on a Mac that hasn't got it.
    pub fn locker() -> Option<unsafe extern "C" fn() -> i32> {
        unsafe {
            let lib = libc::dlopen(c"/System/Library/PrivateFrameworks/login.framework/Versions/Current/login".as_ptr(), libc::RTLD_LAZY);
            if lib.is_null() { return None; }
            let f = libc::dlsym(lib, c"SACLockScreenImmediate".as_ptr());
            (!f.is_null()).then(|| std::mem::transmute::<*mut libc::c_void, unsafe extern "C" fn() -> i32>(f))
        }
    }
    pub fn lock() -> bool { locker().is_some_and(|f| unsafe { f() } == 0) || ran("pmset", &["displaysleepnow"]) }
    pub fn sleep() -> bool { ran("pmset", &["sleepnow"]) }
    pub fn sound(a: Act) -> bool {
        osa(match a { Mute => "set volume output muted true", Unmute => "set volume output muted false", VolUp => "set volume output volume ((output volume of (get volume settings)) + 10)", _ => "set volume output volume ((output volume of (get volume settings)) - 10)" })
    }
    pub fn open(app: &str) -> bool { ran("open", &["-a", app]) }
    pub fn end(a: Act) -> bool { osa(match a { Shutdown => "tell application \"System Events\" to shut down", Restart => "tell application \"System Events\" to restart", _ => "tell application \"System Events\" to log out" }) }
    /// The Mac asks once whether this app may control "System Events" (shut down, restart, sign out). Asked while somebody is there, not when the plan is due.
    pub fn permission() { if !win::hidden() { std::thread::spawn(|| osa("tell application \"System Events\" to get name")); } }

    /// Programs with a place in the Dock, and their names.
    fn apps() -> Vec<(objc2::rc::Retained<NSRunningApplication>, String)> {
        NSWorkspace::sharedWorkspace().runningApplications().iter().filter(|a| a.activationPolicy() == NSApplicationActivationPolicy::Regular)
            .map(|a| { let n = a.localizedName().map_or(String::new(), |n| n.to_string()); (a, n) }).collect()
    }
    pub fn is_open(name: &str) -> Option<bool> { let n = flat(name); Some(apps().iter().any(|(_, a)| flat(a).contains(&n))) }
    /// Never asked to quit: Ranky (either version) and the Finder.
    pub fn stays(name: &str) -> bool { let n = flat(name); n.is_empty() || n.starts_with("clickuptracker") || n == "finder" }
    pub fn close_all() -> (bool, String) {
        for (a, name) in apps() { if a.processIdentifier() != std::process::id() as i32 && !stays(&name) && a.bundleIdentifier().is_none_or(|b| b.to_string() != "com.apple.finder") { a.terminate(); } }
        (true, "Closing your apps. Any with unsaved work will ask you first.".into())
    }
}

#[cfg(not(target_os = "macos"))]
mod own {
    use super::*;
    use gtk::{gio, prelude::*};
    pub const APPS: [(&str, &str); 5] = [("my files", "files"), ("file manager", "files"), ("file explorer", "files"), ("vs code", "visual studio code"), ("vscode", "visual studio code")];
    pub const NOT_ENDED: &str = "This computer didn't let me do that.";
    pub fn lock() -> bool { ran("loginctl", &["lock-session"]) || ran("xdg-screensaver", &["lock"]) }
    pub fn sleep() -> bool { ran("systemctl", &["suspend"]) }
    pub fn sound(a: Act) -> bool {
        let (what, to, old) = match a { Mute => ("set-sink-mute", "1", "mute"), Unmute => ("set-sink-mute", "0", "unmute"), VolUp => ("set-sink-volume", "+10%", "10%+"), _ => ("set-sink-volume", "-10%", "10%-") };
        ran("pactl", &[what, "@DEFAULT_SINK@", to]) || ran("amixer", &["-q", "sset", "Master", old])
    }
    pub fn end(a: Act) -> bool {
        match a { Shutdown => ran("systemctl", &["poweroff"]), Restart => ran("systemctl", &["reboot"]),
            _ => ran("gnome-session-quit", &["--logout", "--no-prompt"]) || std::env::var("XDG_SESSION_ID").is_ok_and(|s| ran("loginctl", &["terminate-session", &s])) }
    }
    pub fn permission() {}

    /// Which of these (name, command) is meant: its name, its command, or whole words of its name. Never one that ends the session: that needs the question.
    pub fn pick(all: &[(String, String)], q: &str) -> Option<usize> {
        let words = |s: &str| format!(" {} ", s.to_lowercase().split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).collect::<Vec<_>>().join(" "));
        let file = |c: &str| c.split_whitespace().next().and_then(|p| p.trim_matches('"').rsplit('/').next()).map_or(String::new(), flat);
        let ends = |s: &str| ["logout", "shutdown", "reboot", "restart", "poweroff", "suspend", "hibernate", "sessionquit"].iter().any(|e| flat(s).contains(e));
        let (f, w) = (flat(q), words(q));
        if f.is_empty() { return None; }
        let find = |is: &dyn Fn(&(String, String)) -> bool| all.iter().position(|a| !ends(&a.0) && !ends(&a.1) && is(a));
        find(&|a| flat(&a.0) == f).or_else(|| find(&|a| file(&a.1) == f)).or_else(|| find(&|a| words(&a.0).contains(&w)))
    }
    /// The installed program of that name; for "files" the one this desktop opens folders with.
    fn app(name: &str) -> Option<gio::AppInfo> {
        if name == "files" { if let Some(a) = gio::AppInfo::default_for_type("inode/directory", false) { return Some(a); } }
        let mut all: Vec<gio::AppInfo> = gio::AppInfo::all().into_iter().filter(|a| a.should_show()).collect();
        let names: Vec<(String, String)> = all.iter().map(|a| (a.name().to_string(), a.commandline().map_or(String::new(), |c| c.to_string_lossy().into_owned()))).collect();
        pick(&names, name).map(|i| all.swap_remove(i))
    }
    pub fn open(name: &str) -> bool { app(name).is_some_and(|a| a.launch(&[], None::<&gio::AppLaunchContext>).is_ok()) }
    /// This user's running programs, by their files' names. A window list would miss Wayland's own windows.
    fn programs() -> Option<Vec<String>> {
        use std::os::unix::fs::MetadataExt;
        let me = unsafe { libc::getuid() };
        Some(std::fs::read_dir("/proc").ok()?.flatten().filter(|d| d.file_name().to_string_lossy().bytes().all(|b| b.is_ascii_digit()) && d.metadata().is_ok_and(|m| m.uid() == me))
            .filter_map(|d| program(&d.file_name().to_string_lossy())).collect())
    }
    fn program(pid: &str) -> Option<String> {
        let c = std::fs::read(format!("/proc/{pid}/cmdline")).ok()?;
        let first = String::from_utf8_lossy(c.split(|b| *b == 0).next()?).into_owned();
        Some(flat(first.split(' ').next()?.rsplit('/').next()?)).filter(|s| !s.is_empty())
    }
    pub fn is_open(name: &str) -> Option<bool> {
        let file = app(name).and_then(|a| a.executable()).map(|p| flat(&p.file_name().unwrap_or_default().to_string_lossy()));
        // a launcher for many programs says nothing about this one
        let file = file.filter(|f| !["env", "sh", "bash", "flatpak", "snap", "python3"].contains(&f.as_str()));
        let name = flat(name);
        Some(programs()?.iter().any(|p| p.contains(&name) || file.as_ref().is_some_and(|f| p == f)))
    }
    /// One line of `wmctrl -lp`: the window to close. Not the desktop and its panels (on every desktop: -1), not Ranky.
    pub fn closes(line: &str, program: impl Fn(&str) -> Option<String>) -> Option<&str> {
        let mut w = line.split_whitespace();
        let (id, desk, pid) = (w.next()?, w.next()?, w.next()?);
        (desk != "-1" && pid != std::process::id().to_string() && !program(pid).is_some_and(|p| p.starts_with("clickuptracker"))).then_some(id)
    }
    pub fn close_all() -> (bool, String) {
        let Ok(o) = Command::new("wmctrl").arg("-lp").stdin(Stdio::null()).output() else { return (false, "To close apps on Linux I need the wmctrl tool (sudo apt install wmctrl).".into()) };
        if !o.status.success() { return (false, "I couldn't close the apps.".into()); }
        for id in String::from_utf8_lossy(&o.stdout).lines().filter_map(|l| closes(l, program)) { ran("wmctrl", &["-i", "-c", id]); }
        let wayland = std::env::var("XDG_SESSION_TYPE").is_ok_and(|t| t == "wayland");
        (true, if wayland { "Closing the apps I can reach. This desktop (Wayland) hides some from me, so a few may stay open." } else { "Closing your apps. Any with unsaved work will ask you first." }.into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn opens_only_programs() {
        for x in ["a&b", "../x", "-n x", "$(x)"] { assert_eq!(open(x), (false, "I don't know how to open that.".into()), "{x}"); }
        assert!(!open("pcm no such program").0);
        assert_eq!(has_window("pcm no such program"), Some(false));
    }
    #[cfg(target_os = "macos")]
    #[test]
    fn the_mac_has_its_lock() { // found, not called
        assert!(own::locker().is_some());
        assert!(own::stays("ClickUp Tracker Light") && own::stays("Finder") && !own::stays("Notes"));
    }
    #[cfg(not(target_os = "macos"))]
    #[test]
    fn finds_the_program_meant() {
        let all: Vec<(String, String)> = [("Shut Down", "systemctl poweroff"), ("Passwords and Keys", "seahorse"), ("Google Chrome", "/usr/bin/google-chrome-stable %U"), ("LibreOffice Writer", "libreoffice --writer"), ("Xfce Session", "xfce4-session-logout"), ("Text Editor", "gnome-text-editor %U"), ("Firefox Web Browser", "firefox %u")].iter().map(|(a, b)| (a.to_string(), b.to_string())).collect();
        for (q, i) in [("chrome", Some(2)), ("firefox", Some(6)), ("text editor", Some(5)), ("seahorse", Some(1)), ("word", None), ("shut down", None), ("reboot", None), ("poweroff", None), ("session", None)] { assert_eq!(own::pick(&all, q), i, "{q}"); }
        let p = |pid: &str| Some(if pid == "7" { "clickuptrackerlight" } else { "firefox" }.to_string());
        assert_eq!(own::closes("0x01 0 12 host A page", p), Some("0x01"));
        assert_eq!(own::closes("0x02 -1 12 host Desktop", p), None);
        assert_eq!(own::closes("0x03 0 7 host Ask Ranky", p), None);
    }
}
