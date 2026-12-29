//! PC commands (Ranky's right-click menu, off until ticked): lock, sleep, sound, open an app or website, close all apps,
//! restart, shut down, sign out. The same words as desktop-tracker/src/pc.js: matched to a fixed list, never a command line.
//! Apps are asked to close (they can still offer to save). Closing, restarting, shutting down and signing out need a "yes".
use crate::{plan, win};
#[cfg(not(windows))]
#[path = "pc_unix.rs"]
mod unix;
#[cfg(not(windows))]
pub use unix::{has_window, permission};
#[cfg(windows)]
use crate::win::wide;
use regex_lite::Regex;
use std::sync::{LazyLock, Mutex};
#[cfg(windows)]
use std::{os::windows::process::CommandExt, process::Command, ptr::null};
#[cfg(windows)]
use windows::Win32::{Media::Audio::{eConsole, eRender, Endpoints::IAudioEndpointVolume, IMMDeviceEnumerator, MMDeviceEnumerator}, System::Com::{CoCreateInstance, CoInitializeEx, CLSCTX_ALL, COINIT_APARTMENTTHREADED}};
#[cfg(windows)]
use windows_sys::{core::BOOL, Win32::{Foundation::*, Graphics::Dwm::*, System::{Shutdown::LockWorkStation, Threading::{OpenProcess, QueryFullProcessImageNameW, CREATE_NO_WINDOW, PROCESS_QUERY_LIMITED_INFORMATION}}, UI::{Shell::*, WindowsAndMessaging::*}}};

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Act { Shutdown, Restart, SignOut, Lock, Sleep, CloseAll, Unmute, Mute, VolUp, VolDown, Open }
use Act::*;
impl Act {
    pub fn risky(self) -> bool { matches!(self, Shutdown | Restart | SignOut | CloseAll) }
    /// After the "yes": 15 s to change your mind.
    pub fn counts(self) -> bool { self.risky() && self != CloseAll }
    pub fn what(self) -> &'static str { match self { Shutdown => "shut down the computer", Restart => "restart the computer", SignOut => "sign you out", CloseAll => "close all your apps",
        Lock => "lock the computer", Sleep => "put the computer to sleep", Mute => "mute the sound", Unmute => "turn the sound back on", VolUp => "turn the volume up", VolDown => "turn the volume down", Open => "open it" } }
}
#[derive(Clone, PartialEq, Debug)]
pub struct Cmd { pub act: Act, pub arg: String }

fn re(s: &str) -> Regex { Regex::new(&s.replace("PCW", "(pc|computer|laptop|machine|system|desktop|mac|everything)")).unwrap() }
static WORDS: LazyLock<Vec<(Act, Regex)>> = LazyLock::new(|| [
    (Shutdown, r"\b(shut ?down|shot down|turn off|power off|switch off)\b.*\bPCW\b|^(shut ?down|power off)( now)?$|\bshut (it|everything) down\b"),
    (Restart, r"\b(restart|reboot)\b( the| my)? PCW\b|^(restart|reboot)( now)?$"),
    (SignOut, r"\b(sign|log) (me )?(out|off)\b"),
    (Lock, r"\block\b.*\b(PCW|screen)\b|^lock( it| up)?$"),
    (Sleep, r"\b(sleep|suspend|hibernate)\b.*\bPCW\b|^(go to )?sleep$|\bput (the |my )?PCW to sleep\b"),
    (CloseAll, r"\b(close|quit|exit|shut)\b.*\b(all|everything|every app|every window)\b"),
    (Unmute, r"\bunmute\b"),
    (Mute, r"\bmute\b"),
    (VolUp, r"\b(volume|sound) up\b|\b(turn|make) (it |the volume |the sound )?(up|louder)\b|\blouder\b|\bincrease (the )?volume\b"),
    (VolDown, r"\b(volume|sound) down\b|\b(turn|make) (it |the volume |the sound )?(down|quieter|softer)\b|\bquieter\b|\b(decrease|lower) (the )?volume\b"),
    (Open, r"^(?:please |can you |could you )?(?:open|launch|start|run) (?:up )?(?:the |my )?(.{2,40})$"),
].into_iter().map(|(a, r)| (a, re(r))).collect());
static NOT_MUTE: LazyLock<Regex> = LazyLock::new(|| re(r"\bmute (the )?(notification|slack|ranky)"));
/// "start my timer", "open my next task": the extension's
static NOT_APP: LazyLock<Regex> = LazyLock::new(|| re(r"\b(timer|task|tracking|tracker|break|meeting|day|work|next|report|focus)\b"));
static TAIL: LazyLock<Regex> = LazyLock::new(|| re(r" (app|application|program|please)$"));
static YES: LazyLock<Regex> = LazyLock::new(|| re(r"^(yes|yeah|yep|yup|sure|ok|okay|confirm|confirmed|do it|go ahead|yes please|yes do it|absolutely)\b"));
static NO: LazyLock<Regex> = LazyLock::new(|| re(r"^(no|nope|nah|don't|do not|cancel|stop|wait|never ?mind|not now|abort)\b"));
static HALT: LazyLock<Regex> = LazyLock::new(|| re(r"\b(stop|cancel|wait|no)\b"));
static SITE: LazyLock<Regex> = LazyLock::new(|| re(r"^[a-z0-9-]+(\.[a-z0-9-]+)*\.(com|net|org|io|co|ai|app|dev|uk|au|in|np)$"));

/// None = not a PC command (it goes to Ranky's chat as usual).
pub fn parse(text: &str) -> Option<Cmd> {
    let t: String = text.to_lowercase().chars().map(|c| if c.is_ascii_alphanumeric() || "_.'-".contains(c) { c } else { ' ' }).collect();
    let t = t.split_whitespace().map(|w| w.trim_end_matches('.')).filter(|w| !w.is_empty()).collect::<Vec<_>>().join(" ");
    for (act, r) in WORDS.iter() {
        let Some(c) = r.captures(&t) else { continue };
        if *act == Mute && NOT_MUTE.is_match(&t) { continue; }
        let mut arg = String::new();
        if *act == Open {
            if NOT_APP.is_match(&c[1]) { return None; }
            arg = TAIL.replace(&c[1], "").trim().to_string();
        }
        return Some(Cmd { act: *act, arg });
    }
    None
}

const SITES: [(&str, &str); 13] = [("youtube", "https://www.youtube.com"), ("gmail", "https://mail.google.com"), ("google", "https://www.google.com"), ("clickup", "https://app.clickup.com"),
    ("github", "https://github.com"), ("google drive", "https://drive.google.com"), ("drive", "https://drive.google.com"), ("google docs", "https://docs.google.com"), ("google sheets", "https://sheets.google.com"),
    ("google calendar", "https://calendar.google.com"), ("calendar", "https://calendar.google.com"), ("linkedin", "https://www.linkedin.com"), ("facebook", "https://www.facebook.com")];
const APPS: [(&str, &str); 21] = [("chrome", "chrome"), ("google chrome", "chrome"), ("edge", "msedge"), ("firefox", "firefox"), ("notepad", "notepad"), ("calculator", "calc"), ("file explorer", "explorer"), ("explorer", "explorer"),
    ("files", "explorer"), ("my files", "explorer"), ("settings", "ms-settings:"), ("word", "winword"), ("excel", "excel"), ("powerpoint", "powerpnt"), ("outlook", "outlook"), ("teams", "msteams:"), ("slack", "slack:"),
    ("spotify", "spotify:"), ("terminal", "wt"), ("task manager", "taskmgr"), ("paint", "mspaint")];
/// Programs that would skip the question and the 15 seconds.
const NEVER: [&str; 5] = ["logoff", "shutdown", "tsdiscon", "rundll32", "rwinsta"];
fn known<'a>(list: &[(&str, &'a str)], name: &str) -> Option<&'a str> { list.iter().find(|x| x.0 == name).map(|x| x.1) }
/// A website: a known name, or something.com / "something dot com".
pub fn site(name: &str) -> Option<String> {
    if let Some(u) = known(&SITES, name) { return Some(u.into()); }
    let d: String = name.replace(" dot ", ".").split_whitespace().collect();
    SITE.is_match(&d).then(|| format!("https://{d}"))
}

// ---------- the talk ----------
#[derive(Default)]
struct Talk { asked: Option<(Act, i64)>, count: Option<(Act, i64)> }
static TALK: Mutex<Talk> = Mutex::new(Talk { asked: None, count: None });
#[derive(PartialEq, Debug)]
pub enum Take { Say(String), Run(Cmd), Count(Act, i64, String) }
pub fn seconds() -> i64 { std::env::var("PCM_COUNT").ok().filter(|_| win::hidden()).and_then(|v| v.parse().ok()).unwrap_or(15_000) }
/// Only the words, one space between them.
pub fn plain(q: &str) -> String {
    let t: String = q.to_lowercase().replace('\u{2019}', "'").chars().map(|c| if c.is_ascii_alphanumeric() || "_'".contains(c) { c } else { ' ' }).collect();
    t.split_whitespace().collect::<Vec<_>>().join(" ")
}
pub fn yes(t: &str) -> bool { YES.is_match(t) }
pub fn no(t: &str) -> bool { NO.is_match(t) }
pub fn halts(t: &str) -> bool { NO.is_match(t) || HALT.is_match(t) }
/// Some = it was a PC command (or the answer to one) and is handled here.
pub fn take(q: &str, now: i64) -> Option<Take> {
    let t = plain(q);
    let mut s = TALK.lock().unwrap();
    if s.count.is_some() && (NO.is_match(&t) || HALT.is_match(&t)) { *s = Talk::default(); return Some(Take::Say("Okay, cancelled.".into())); }
    if let Some((act, _)) = s.asked.take().filter(|a| now - a.1 < 30_000) {
        if YES.is_match(&t) {
            if !act.counts() { return Some(Take::Run(Cmd { act, arg: String::new() })); }
            let at = now + seconds();
            s.count = Some((act, at));
            return Some(Take::Count(act, at, format!("Okay, I'll {} in 15 seconds. Say stop or no to cancel.", act.what())));
        }
        if NO.is_match(&t) { return Some(Take::Say("Okay, I won't.".into())); }
    }
    if plan::later(&t) { return None; } // "… when my timer stops": the extension works out what is meant
    let c = parse(q)?;
    if !c.act.risky() { return Some(Take::Run(c)); }
    *s = Talk { asked: Some((c.act, now)), count: None };
    Some(Take::Say(format!("Do you want me to {}?{} Say or type yes to confirm.", c.act.what(), warning(c.act))))
}
/// The 15 seconds are over: only if nobody cancelled this very countdown.
pub fn due(act: Act, at: i64) -> bool { let mut s = TALK.lock().unwrap(); let go = s.count == Some((act, at)); if go { s.count = None; } go }
/// Linux ends the programs itself; the others let each ask first.
pub fn warning(a: Act) -> &'static str { if cfg!(target_os = "linux") && a.counts() { " Save your work first: Linux doesn't ask." } else { "" } }
/// For the menu: what is being counted down to, and the seconds left.
pub fn counting(now: i64) -> Option<(&'static str, i64)> { TALK.lock().unwrap().count.map(|(a, at)| (a.what(), ((at - now).max(0) + 999) / 1000)) }
pub fn cancel() { *TALK.lock().unwrap() = Talk::default(); }

// ---------- doing it ----------
/// (worked, what he says)
pub fn exec(c: &Cmd) -> (bool, String) {
    if win::hidden() { // tests: written down, never done
        if let Some(d) = std::env::var_os("PCM_SHOTS") { use std::io::Write; if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(std::path::PathBuf::from(d).join("pc.log")) { let _ = writeln!(f, "{:?} {}", c.act, c.arg); } }
        return (true, format!("Test: {:?}", c.act));
    }
    #[cfg(not(windows))]
    return unix::exec(c);
    #[cfg(windows)]
    {
    let said = |ok: bool, yes: &str, no: &str| (ok, if ok { yes } else { no }.to_string());
    match c.act {
        Lock => said(unsafe { LockWorkStation() } != 0, "Locked.", "I couldn't lock the screen on this computer."),
        Sleep => said(tool("rundll32.exe", &["powrprof.dll,SetSuspendState", "0,1,0"]).spawn().is_ok(), "Good night!", "I couldn't put the computer to sleep."),
        Mute | Unmute => said(sound(c.act).is_ok(), if c.act == Mute { "Muted." } else { "Sound's back on." }, "I couldn't change the sound here."),
        VolUp | VolDown => said(sound(c.act).is_ok(), if c.act == VolUp { "Louder." } else { "Quieter." }, "I couldn't change the volume here."),
        Open => open(&c.arg),
        CloseAll => { let mut n = 0; said(unsafe { EnumWindows(Some(ask_to_close), &mut n as *mut i32 as LPARAM) } != 0, "Closing your apps. Any with unsaved work will ask you first.", "I couldn't close the apps.") }
        Shutdown => said(ran("shutdown.exe", &["/s", "/t", "0"]), "Shutting down. Bye!", "I couldn't shut down the computer."),
        Restart => said(ran("shutdown.exe", &["/r", "/t", "0"]), "Restarting. See you soon!", "I couldn't restart the computer."),
        SignOut => said(ran("shutdown.exe", &["/l"]), "Signing you out.", "I couldn't sign you out."),
    }
    }
}
#[cfg(windows)]
/// Windows' own program from its own folder, without a console window.
fn tool(name: &str, args: &[&str]) -> Command {
    let mut c = Command::new(std::path::Path::new(&std::env::var("SystemRoot").unwrap_or("C:\\Windows".into())).join("System32").join(name));
    c.args(args).creation_flags(CREATE_NO_WINDOW);
    c
}
#[cfg(windows)]
fn ran(name: &str, args: &[&str]) -> bool { tool(name, args).status().is_ok_and(|s| s.success()) }
#[cfg(windows)]
fn sound(a: Act) -> windows::core::Result<()> {
    unsafe {
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        let all: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
        let v: IAudioEndpointVolume = all.GetDefaultAudioEndpoint(eRender, eConsole)?.Activate(CLSCTX_ALL, None)?;
        match a {
            Mute | Unmute => v.SetMute(a == Mute, null()),
            _ => { let now = v.GetMasterVolumeLevelScalar()?; v.SetMasterVolumeLevelScalar((now + if a == VolUp { 0.1 } else { -0.1 }).clamp(0.0, 1.0), null()) }
        }
    }
}
#[cfg(windows)]
fn open(name: &str) -> (bool, String) {
    let app = known(&APPS, name);
    let opening = || (true, format!("Opening {name}."));
    if let (Some(u), None) = (site(name), app) { return if start(&u) { opening() } else { (false, format!("I couldn't open {name}.")) }; }
    let plain: String = name.split_whitespace().collect();
    if NEVER.contains(&plain.trim_end_matches(".exe")) || (app.is_none() && !name.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b" .+-".contains(&b))) { return (false, "I don't know how to open that.".into()); }
    if start(app.unwrap_or(&plain)) { opening() } else { (false, format!("I couldn't find {name} on this computer.")) }
}
#[cfg(windows)]
/// Like Windows' Run box, without its "cannot find" message.
fn start(what: &str) -> bool {
    unsafe {
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        let (verb, file, dir) = (wide("open"), wide(what), wide(&std::env::var("SystemRoot").unwrap_or("C:\\Windows".into())));
        let mut i = SHELLEXECUTEINFOW { cbSize: size_of::<SHELLEXECUTEINFOW>() as u32, fMask: SEE_MASK_FLAG_NO_UI | SEE_MASK_NOASYNC, lpVerb: verb.as_ptr(), lpFile: file.as_ptr(), lpDirectory: dir.as_ptr(), nShow: SW_SHOWNORMAL, ..std::mem::zeroed() };
        ShellExecuteExW(&mut i) != 0
    }
}
#[cfg(windows)]
fn program_of(pid: u32) -> String {
    unsafe {
        let p = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if p.is_null() { return String::new(); }
        let (mut b, mut n) = ([0u16; 600], 600);
        let ok = QueryFullProcessImageNameW(p, 0, b.as_mut_ptr(), &mut n) != 0;
        CloseHandle(p);
        if !ok { return String::new(); }
        String::from_utf16_lossy(&b[..n as usize]).rsplit('\\').next().unwrap_or("").to_lowercase().trim_end_matches(".exe").to_string()
    }
}
#[cfg(windows)]
/// Only the Mac asks its user first.
pub fn permission() {}
#[cfg(windows)]
/// Is a program of this name open: by its file's name, or the end of its window's title ("… - Visual Studio Code"). None = can't tell.
pub fn has_window(name: &str) -> Option<bool> {
    let flat = |s: &str| s.to_lowercase().chars().filter(|c| c.is_ascii_alphanumeric()).collect::<String>();
    let mut all: Vec<(String, String)> = Vec::new();
    if unsafe { EnumWindows(Some(note), &mut all as *mut _ as LPARAM) } == 0 { return None; }
    let (file, name) = (flat(known(&APPS, name).unwrap_or(name)), flat(name));
    Some(all.iter().any(|(p, title)| flat(p).contains(&file) || flat(title.replace(['\u{2013}', '\u{2014}'], "-").rsplit(" - ").next().unwrap_or("")).contains(&name)))
}
#[cfg(windows)]
unsafe extern "system" fn note(h: HWND, l: LPARAM) -> BOOL {
    if IsWindowVisible(h) == 0 || GetWindowTextLengthW(h) == 0 { return 1; }
    let (mut b, mut pid) = ([0u16; 400], 0);
    let n = GetWindowTextW(h, b.as_mut_ptr(), 400);
    GetWindowThreadProcessId(h, &mut pid);
    if pid != std::process::id() { (*(l as *mut Vec<(String, String)>)).push((program_of(pid), String::from_utf16_lossy(&b[..n.max(0) as usize]))); }
    1
}
#[cfg(windows)]
/// Never asked to close: Ranky (either version), the desktop itself, Windows' own frames.
fn stays(program: &str) -> bool {
    program.replace([' ', '-'], "").starts_with("clickuptracker") || ["", "explorer", "textinputhost", "shellexperiencehost", "searchhost", "startmenuexperiencehost", "applicationframehost", "systemsettings", "lockapp"].contains(&program)
}
#[cfg(windows)]
/// Every app window, like clicking its X.
unsafe extern "system" fn ask_to_close(h: HWND, n: LPARAM) -> BOOL {
    let mut hiding = 0u32;
    DwmGetWindowAttribute(h, DWMWA_CLOAKED as _, &mut hiding as *mut _ as _, 4);
    if IsWindowVisible(h) == 0 || hiding != 0 || !GetWindow(h, GW_OWNER).is_null() || GetWindowTextLengthW(h) == 0 || GetWindowLongW(h, GWL_EXSTYLE) as u32 & WS_EX_TOOLWINDOW != 0 { return 1; }
    let mut pid = 0;
    GetWindowThreadProcessId(h, &mut pid);
    if pid != std::process::id() && !stays(&program_of(pid)) { PostMessageW(h, WM_CLOSE, 0, 0); *(n as *mut i32) += 1; }
    1
}

#[cfg(test)]
mod tests {
    use super::*;
    fn name(a: Act) -> &'static str { match a { Shutdown => "shutdown", Restart => "restart", SignOut => "signout", Lock => "lock", Sleep => "sleep", CloseAll => "closeall", Unmute => "unmute", Mute => "mute", VolUp => "volup", VolDown => "voldown", Open => "open" } }
    #[test]
    fn same_words_as_the_full_tracker() {
        let Ok(f) = std::env::var("PCM_CASES") else { return };
        let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(f).unwrap()).unwrap();
        for c in v["pc"].as_array().unwrap() {
            let got = parse(c[0].as_str().unwrap()).map_or(String::new(), |x| format!("{}:{}", name(x.act), x.arg));
            assert_eq!(got, c[1].as_str().unwrap(), "{}", c[0]);
        }
        for c in v["site"].as_array().unwrap() { assert_eq!(site(c[0].as_str().unwrap()).unwrap_or_default(), c[1].as_str().unwrap(), "{}", c[0]); }
    }
    #[test]
    fn asks_counts_and_cancels() {
        cancel();
        let say = |t: Option<Take>| match t { Some(Take::Say(s)) => s, x => format!("{x:?}") };
        assert_eq!(take("what is due today", 0), None);
        assert_eq!(take("yes", 0), None);
        assert!(say(take("Shut down my PC.", 0)).starts_with("Do you want me to shut down"));
        assert_eq!(take("yes", 31_000), None, "too late");
        take("restart", 0);
        assert!(say(take("no", 5)).contains("won't"));
        assert_eq!(take("yes", 6), None);
        take("sign out", 0);
        let Some(Take::Count(a, at, _)) = take("Yes, do it!", 10) else { panic!() };
        assert_eq!((a, at, counting(10)), (SignOut, 15_010, Some(("sign you out", 15))));
        assert!(say(take("wait stop", 20)).contains("cancelled") && !due(a, at));
        take("shut down my pc", 0); let Some(Take::Count(a, at, _)) = take("ok", 10) else { panic!() };
        assert!(due(a, at) && !due(a, at) && counting(0).is_none());
        take("close all my apps", 0); assert_eq!(take("yes", 9), Some(Take::Run(Cmd { act: CloseAll, arg: String::new() })));
        take("shut down my pc", 0); take("what is next", 5); assert_eq!(take("yes", 6), None, "another question in between");
    }
    #[cfg(windows)]
    #[test]
    fn nothing_slips_past_the_question() {
        for x in ["logoff", "shutdown", "shutdown.exe", "log off.exe", "a&b", "..\\x"] { assert!(!open(x).0, "{x}"); }
        assert!(!start("pcm-no-such-program-here"));
        assert!(stays("clickup tracker") && stays("clickup-tracker-light-3") && stays("explorer") && !stays("notepad"));
    }
    #[cfg(windows)]
    #[test]
    fn reaches_the_sound() { // changes nothing: the volume is set to what it is
        unsafe {
            let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
            let all: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).unwrap();
            let Ok(d) = all.GetDefaultAudioEndpoint(eRender, eConsole) else { return }; // no speakers
            let v: IAudioEndpointVolume = d.Activate(CLSCTX_ALL, None).unwrap();
            v.SetMute(v.GetMute().unwrap().as_bool(), null()).unwrap();
        }
    }
}
