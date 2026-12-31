//! Updates itself: a newer version is fetched from this project's GitHub release, checked, and put in place of this
//! program at once (a second without a click or key, so never in the middle of one). Same checks as desktop-tracker/src/selfupdate.js: only this project's file,
//! only a newer version, exactly the size and SHA-256 GitHub lists - and here the new one must also run on this computer.
use crate::{bubble, clickup, link, page, pc, strip, win, work};
use serde_json::{json, Value};
use std::{fs, path::{Path, PathBuf}, process::Command, sync::{mpsc::{channel, Sender}, Mutex, OnceLock}, time::{Duration, Instant}};

const REPO: &str = "Dipson-bot/personal-clickup-manager";
/// This system's file in the release: on Windows the program itself, elsewhere the packed one people download too.
const FILE: &str = if cfg!(windows) { "ClickUp-Tracker-Light.exe" } else if cfg!(target_os = "macos") { "ClickUp-Tracker-Light-mac.zip" } else { "ClickUp-Tracker-Light-linux.tar.gz" };
const END: &str = if cfg!(windows) { ".exe" } else if cfg!(target_os = "macos") { ".zip" } else { ".tar.gz" };
/// an update that doesn't take is not tried for ever by itself; the menu still does it
const TRIES: i64 = 3;
const MAX: usize = 40 * 1048576;
/// GitHub answers 60 questions an hour per internet connection, shared by a whole office
const EVERY: Duration = Duration::from_secs(2 * 3600);
/// The extension has a new version, or the last look failed (no Wi-Fi yet at startup, GitHub's hour used up): sooner.
fn every(asked: bool, failed: bool) -> Duration { if asked || failed { Duration::from_secs(600) } else { EVERY } }

#[derive(Clone, Debug, PartialEq)]
struct Up { version: String, url: String, sha: String, size: usize }
static READY: Mutex<Option<(Up, PathBuf)>> = Mutex::new(None);
static ASKED: OnceLock<Sender<String>> = OnceLock::new();

fn parts(v: &str) -> Option<[u32; 3]> {
    let mut n = v.split('.').map(|x| if x.bytes().all(|b| b.is_ascii_digit()) { x.parse().ok() } else { None });
    let r = [n.next()??, n.next()??, n.next()??];
    n.next().is_none().then_some(r)
}
/// GitHub's list of releases -> the newest published one with a file for this system, if it is newer than this one.
fn pick(list: &Value, current: &str) -> Option<Up> {
    let mut best = (parts(current)?, None);
    for r in list.as_array()? {
        let Some((v, n)) = r["tag_name"].as_str().and_then(|t| t.strip_prefix("light-v")).and_then(|v| Some((v, parts(v)?))) else { continue };
        if r["draft"] != false || r["prerelease"] != false || n <= best.0 { continue; }
        let Some(a) = r["assets"].as_array().and_then(|a| a.iter().find(|a| a["name"] == FILE && a["state"] == "uploaded")) else { continue };
        let sha = a["digest"].as_str().and_then(|d| d.strip_prefix("sha256:")).unwrap_or("");
        let (url, size) = (format!("https://github.com/{REPO}/releases/download/light-v{v}/{FILE}"), a["size"].as_u64().unwrap_or(0) as usize);
        if sha.len() != 64 || a["browser_download_url"] != url || size == 0 || size > MAX { continue; }
        best = (n, Some(Up { version: v.into(), url, sha: sha.into(), size }));
    }
    best.1
}
fn sha256(b: &[u8]) -> Option<String> {
    win::sha256(b).map(|h| h.iter().map(|b| format!("{b:02x}")).collect())
}
fn same(b: &[u8], u: &Up) -> bool { b.len() == u.size && sha256(b).as_deref() == Some(&u.sha) }
fn good(f: &Path, u: &Up) -> bool { fs::read(f).is_ok_and(|b| same(&b, u)) }

pub fn on() -> bool { win::is("autoUpdate", true) }
pub const NAME: &str = concat!("ClickUp Tracker v", env!("CARGO_PKG_VERSION"), " · Rust version");
/// One look at a time: the menu's and the one by itself.
static LOOKING: Mutex<()> = Mutex::new(());
/// The menu's update line.
pub fn line() -> String {
    if let Some(v) = ready() { return format!("Update to v{v} now (takes a few seconds)"); }
    if LOOKING.try_lock().is_err() { "Checking for updates…" } else { "Check for updates" }.into()
}
/// The menu's update line was clicked: puts a newer version in place, or says there is none.
pub fn check() {
    if ready().is_some() { return now(); }
    if LOOKING.try_lock().is_err() { return; }
    std::thread::spawn(|| {
        let ok = look();
        page::on_main(move || if ready().is_some() { now() } else { win::tell(&if ok { format!("{NAME}\n\nThis is the newest version.") } else { format!("{NAME}\n\nCouldn't reach GitHub to check for updates. Try again in a few minutes.") }) });
    });
}
/// The version that is here and checked, waiting for a quiet moment.
pub fn ready() -> Option<String> { READY.lock().unwrap().as_ref().map(|r| r.0.version.clone()) }

/// The checked new program's path. One already here is used again; older ones go.
fn fetch(u: &Up) -> Option<PathBuf> {
    let (dir, name) = (crate::dir().join("update"), format!("ClickUp-Tracker-Light-{}{END}", u.version));
    fs::create_dir_all(&dir).ok()?;
    for f in fs::read_dir(&dir).ok()?.flatten() {
        let n = f.file_name().to_string_lossy().into_owned();
        if n != name && n.starts_with("ClickUp-Tracker-Light-") { let _ = fs::remove_file(f.path()); }
    }
    let f = dir.join(&name);
    if !good(&f, u) {
        let (_, b) = clickup::download(&u.url, None, u.size).filter(|(s, _)| *s == 200)?;
        if !same(&b, u) { return None; }
        fs::write(&f, b).ok()?;
    }
    let try_dir = dir.join("try");
    let new = unpack(&f, &try_dir).ok()?;
    // blocked by the computer or broken: found out now, not after this one is gone
    let shot = dir.join("check.png");
    let _ = fs::remove_file(&shot);
    let mut c = Command::new(program(&new));
    #[cfg(windows)]
    { use std::os::windows::process::CommandExt; c.creation_flags(0x0800_0000); }
    let mut p = c.arg("--shot").arg(&shot).spawn().ok()?;
    for _ in 0..200 {
        match p.try_wait() { Ok(Some(s)) => { let ok = s.success() && shot.exists(); let _ = fs::remove_file(&shot); clear(&try_dir); return ok.then_some(f); } Ok(None) => std::thread::sleep(Duration::from_millis(100)), Err(_) => break }
    }
    let _ = p.kill();
    clear(&try_dir);
    None
}
/// false: couldn't ask, or the file didn't arrive whole.
fn look() -> bool {
    let _one = LOOKING.lock().unwrap();
    let Some((200, b)) = clickup::download(&format!("https://api.github.com/repos/{REPO}/releases?per_page=100"), None, MAX) else { return false };
    let Some(u) = serde_json::from_slice(&b).ok().and_then(|l| pick(&l, env!("CARGO_PKG_VERSION"))) else { return true };
    if ready().as_ref() == Some(&u.version) { return true; }
    let Some(f) = fetch(&u) else { return false };
    *READY.lock().unwrap() = Some((u, f));
    true
}
/// The extension's version, with each of its messages. A newer one than before: the two belong together, so look now.
pub fn asked(ver: &str) {
    if parts(ver) > parts(win::get("extVer").as_str().unwrap_or("")) { if let Some(s) = ASKED.get() { let _ = s.send(ver.into()); } }
}

fn tried(v: &str) -> i64 { let t = win::get("updTry"); if t["v"] == v { t["n"].as_i64().unwrap_or(0) } else { 0 } }
/// Nothing is open, waiting for an answer or being saved. On the main thread.
fn quiet() -> bool { !page::any_open() && !bubble::waiting() && pc::counting(win::now()).is_none() && crate::plan::label().is_none() && !working() }
fn working() -> bool { link::working() || !work::state().busy.is_empty() }
fn idle_secs() -> u32 {
    if let Some(s) = test() { return s; }
    win::idle_secs()
}
/// Tests: PCM_UPDATE = for how many seconds nobody has been at the computer.
fn test() -> Option<u32> { if win::hidden() { std::env::var("PCM_UPDATE").ok()?.parse().ok() } else { None } }

fn clear(p: &Path) { let _ = if p.is_dir() { fs::remove_dir_all(p) } else { fs::remove_file(p) }; }
/// The checked file -> what takes this one's place: the program, on the Mac the whole app (its seal covers all of it).
#[cfg(windows)]
fn unpack(f: &Path, _: &Path) -> Result<PathBuf, String> { Ok(f.into()) }
#[cfg(not(windows))]
fn unpack(f: &Path, to: &Path) -> Result<PathBuf, String> {
    clear(to);
    fs::create_dir_all(to).map_err(|e| e.to_string())?;
    let ran = |c: &mut Command| c.output().map_err(|e| e.to_string()).and_then(|o| if o.status.success() { Ok(()) } else { Err(String::from_utf8_lossy(&o.stderr).trim().to_string()) });
    if cfg!(target_os = "macos") {
        ran(Command::new("/usr/bin/ditto").args(["-x", "-k"]).arg(f).arg(to))?;
        let app = to.join("ClickUp Tracker Light.app");
        ran(Command::new("/usr/bin/codesign").args(["--verify", "--strict"]).arg(&app))?;
        Ok(app)
    } else {
        ran(Command::new("tar").arg("-xzf").arg(f).arg("-C").arg(to))?;
        Ok(to.join("clickup-tracker-light"))
    }
}
fn program(new: &Path) -> PathBuf { if cfg!(target_os = "macos") { new.join("Contents/MacOS/clickup-tracker") } else { new.into() } }
/// What an update replaces: this program's file, on the Mac the app it is in.
fn place(exe: &Path) -> Result<PathBuf, String> {
    if !cfg!(target_os = "macos") { return Ok(exe.into()); }
    if moved_by_mac(exe) { return Err("move ClickUp Tracker Light into Applications and open it from there".into()); }
    exe.ancestors().nth(3).filter(|a| a.extension().is_some_and(|e| e == "app")).map(Path::to_path_buf).ok_or_else(|| "it isn't running as an app".into())
}
/// Opened where it was downloaded, the Mac runs a read-only copy from a hidden folder.
fn moved_by_mac(exe: &Path) -> bool { exe.to_string_lossy().contains("/AppTranslocation/") }
fn beside(at: &Path, end: &str) -> PathBuf { let mut s = at.as_os_str().to_owned(); s.push(end); s.into() }
/// The new one next to this one, checked again: the file waited on the disk since it was fetched.
fn bring(f: &Path, new: &Path, u: &Up) -> Result<(), String> {
    const CHANGED: &str = "the new file changed on disk";
    if cfg!(windows) {
        fs::copy(f, new).map_err(|e| e.to_string())?;
        return if good(new, u) { Ok(()) } else { Err(CHANGED.into()) };
    }
    if !good(f, u) { return Err(CHANGED.into()); }
    let dir = beside(new, ".tmp");
    let r = unpack(f, &dir).and_then(|p| fs::rename(p, new).map_err(|e| e.to_string()));
    clear(&dir);
    r
}
/// The new one takes this one's place, under the same name, so "Start with Windows" and shortcuts keep working.
fn swap(exe: &Path, f: &Path, u: &Up) -> Result<(), String> {
    let at = place(exe)?;
    let (new, old) = (beside(&at, ".new"), beside(&at, ".old"));
    clear(&old);
    clear(&new);
    let made = bring(f, &new, u).and_then(|_| fs::rename(&at, &old).map_err(|e| e.to_string()));
    if made.is_err() { clear(&new); return made; }
    let run = fs::rename(&new, &at).and_then(|_| Command::new(exe).arg("--updated").spawn());
    run.map(|_| ()).map_err(|e| { clear(&at); let _ = fs::rename(&old, &at); clear(&new); e.to_string() })
}
/// Puts the new version in place and ends this one. On the main thread.
fn run() -> Result<(), String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let Some((u, f)) = READY.lock().unwrap().take() else { return Ok(()) }; // taken: never twice
    win::put("updTry", json!({ "v": u.version, "n": tried(&u.version) + 1 })); // counted before: a failing one can't restart it for ever
    let r = swap(&exe, &f, &u);
    if r.is_ok() { strip::quit(); } else { *READY.lock().unwrap() = Some((u, f)); }
    r
}
/// From the menu.
pub fn now() {
    if working() { return win::tell("Still saving your last change. Try again in a moment."); }
    if let Err(e) = run() { win::tell(&format!("The update couldn't be put in place ({e}).\n\nNothing was changed, this version keeps working.")); }
}

/// Restart: a new copy waits for this one to close, as after an update.
pub fn again() {
    if working() { return win::tell("Still saving your last change. Try again in a moment."); }
    match std::env::current_exe().and_then(|e| Command::new(e).arg("--updated").spawn()) { Ok(_) => strip::quit(), Err(e) => win::tell(&format!("Couldn't restart ({e}).")) }
}

pub fn start() {
    if win::hidden() && test().is_none() { return; }
    if std::env::current_exe().is_ok_and(|e| moved_by_mac(&e)) { page::on_main(|| win::tell("Move ClickUp Tracker Light into your Applications folder and open it from there.\n\nWhere it is now, it can't update itself or start with the Mac.")); }
    let (tx, rx) = channel();
    let _ = ASKED.set(tx);
    std::thread::spawn(move || {
        // the version before this one, once it has ended
        if let Ok(at) = std::env::current_exe().map_err(|e| e.to_string()).and_then(|e| place(&e)) {
            let old = beside(&at, ".old");
            for _ in 0..20 { clear(&old); if !old.exists() { break; } std::thread::sleep(Duration::from_millis(500)); }
        }
        if test().is_none() { std::thread::sleep(Duration::from_secs(20)); }
        let (mut last, mut ver, mut failed): (Option<Instant>, Option<String>, bool) = (None, None, false);
        loop {
            // the extension says it every minute: after a failure not more often than every 10 minutes
            let every = every(ver.is_some(), failed);
            let new = ver.is_some() && win::get("updAsked") != json!(ver);
            if on() && (new || last.is_none_or(|t| t.elapsed() >= every)) {
                last = Some(Instant::now());
                if let Some(v) = &ver { win::put("updAsked", json!(v)); }
                failed = !look();
                if !failed { if let Some(v) = ver.take() { win::put("extVer", json!(v)); } }
            }
            let wait = ready().is_some_and(|v| on() && tried(&v) < TRIES);
            if wait && idle_secs() >= 1 { page::on_main(|| if quiet() { let _ = run(); }); }
            let nap = if test().is_some() { Duration::from_millis(300) } else { Duration::from_secs(if wait { 1 } else { 600 }) };
            if let Ok(v) = rx.recv_timeout(nap) { if win::get("extVer") != json!(v) { ver = Some(v); } }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    fn rel(tag: &str, f: impl Fn(&mut Value)) -> Value {
        let mut r = json!({ "tag_name": tag, "draft": false, "prerelease": false, "assets": [{ "name": FILE, "state": "uploaded", "size": 9, "digest": format!("sha256:{}", "a".repeat(64)),
            "browser_download_url": format!("https://github.com/{REPO}/releases/download/{tag}/{FILE}") }] });
        f(&mut r);
        r
    }
    #[test]
    fn only_a_newer_published_one() {
        let got = |l: Vec<Value>| pick(&json!(l), "0.7.9").map(|u| u.version);
        assert_eq!(got(vec![rel("light-v0.7.9", |_| ()), rel("light-v0.7.8", |_| ()), rel("desktop-v9.0.0", |_| ()), rel("v9.0.0", |_| ()), rel("light-v0.8", |_| ()), rel("light-v0.8.0-b", |_| ())]), None);
        assert_eq!(got(vec![rel("light-v0.7.10", |_| ()), rel("light-v0.8.0", |_| ()), rel("light-v0.7.11", |_| ())]).as_deref(), Some("0.8.0"));
        assert_eq!(got(vec![rel("light-v1.0.0", |r| r["draft"] = json!(true)), rel("light-v1.0.0", |r| r["prerelease"] = json!(true)), rel("light-v1.0.0", |r| r["assets"][0]["digest"] = Value::Null),
            rel("light-v1.0.0", |r| r["assets"][0]["browser_download_url"] = json!("https://example.com/ClickUp-Tracker-Light.exe")), rel("light-v1.0.0", |r| r["assets"][0]["state"] = json!("new")), rel("light-v1.0.0", |r| r["assets"][0]["size"] = json!(MAX + 1))]), None);
        assert_eq!(pick(&json!({ "message": "rate limit" }), "0.7.9"), None);
    }
    #[test]
    fn what_is_replaced() {
        let p = |s: &str| place(Path::new(s)).ok().map(|p| p.to_string_lossy().into_owned());
        if cfg!(target_os = "macos") {
            assert_eq!(p("/Applications/My Tracker.app/Contents/MacOS/clickup-tracker").as_deref(), Some("/Applications/My Tracker.app"));
            assert_eq!(p("/private/var/folders/x/AppTranslocation/9/d/ClickUp Tracker Light.app/Contents/MacOS/clickup-tracker"), None);
            assert_eq!(p("/Users/ann/bin/target/release/clickup-tracker"), None, "never a folder that isn't an app");
        } else { assert_eq!(p("/home/ann/t").as_deref(), Some("/home/ann/t")); }
    }
    #[test]
    fn asks_again_soon_after_a_failure() {
        assert_eq!((every(false, false), every(false, true), every(true, false)), (EVERY, Duration::from_secs(600), Duration::from_secs(600)));
    }
    #[test]
    fn sha() { assert_eq!(sha256(b"abc").unwrap(), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"); }
}
