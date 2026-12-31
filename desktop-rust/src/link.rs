//! The extension's side door: 127.0.0.1:47615, this computer only. Same questions and answers as desktop-tracker/src/main.js.
//! Only browser extensions are answered: the first one that connects, and any other one allowed in its question (kept in trusted.txt).
use crate::{extup, files, relay, win};
use serde_json::{json, Value};
use std::{
    fs, hash::{DefaultHasher, Hash, Hasher}, io::{BufRead, BufReader, Read, Write}, net::{TcpListener, TcpStream},
    path::{Path, PathBuf}, sync::{atomic::{AtomicBool, AtomicI64, AtomicUsize, Ordering}, Arc, Condvar, Mutex}, time::Duration,
};

const BODY_MAX: usize = 48 * 1048576;
const LOOK_MAX: usize = 1_500_000;
/// Ranky is on the screen: the extension hands him its notices instead of Chrome's pop-ups.
pub static UP: AtomicBool = AtomicBool::new(false);
/// Waiting for the extension to fetch it: what was picked here, the questions for its AI, whether the chat is open.
/// `turn` counts its waiting requests (a new one ends the old one).
struct Mail { cmds: Vec<Value>, asks: Vec<Value>, chat: bool, turn: u64 }
static MAIL: Mutex<Mail> = Mutex::new(Mail { cmds: Vec::new(), asks: Vec::new(), chat: false, turn: 0 });
static MET: AtomicBool = AtomicBool::new(false);
/// When it was here last (at first: when this program started).
static SEEN: AtomicI64 = AtomicI64::new(0);
static WAKE: Condvar = Condvar::new();
static FILES: Mutex<()> = Mutex::new(());

fn mail(f: impl FnOnce(&mut Mail)) { f(&mut MAIL.lock().unwrap()); WAKE.notify_all(); }
pub fn push(cmd: Value) { mail(|m| m.cmds.push(cmd)); }
pub fn ask(q: Value) { mail(|m| m.asks.push(q)); }
/// true: it was still waiting here, nobody had fetched it.
pub fn unask(id: i64) -> bool { let mut was = false; mail(|m| { let n = m.asks.len(); m.asks.retain(|a| a["id"] != id); was = m.asks.len() < n; }); was }
pub fn chat(open: bool) { mail(|m| m.chat = open); }
/// The extension that connected first: the one with the dashboard.
pub fn main_ext(dir: &Path) -> String { fs::read_to_string(dir.join("trusted.txt")).ok().and_then(|t| t.lines().map(str::trim).find(|l| is_id(l)).map(String::from)).unwrap_or_default() }
/// The extension has been here since the start.
pub fn met() -> bool { MET.load(Ordering::Relaxed) }
/// It comes every minute: two missed means Chrome is closed or it isn't installed.
pub fn away() -> bool { let ms = if win::hidden() { std::env::var("PCM_AWAY").ok().and_then(|v| v.parse().ok()).unwrap_or(130_000) } else { 130_000 }; win::now() - SEEN.load(Ordering::Relaxed) > ms }

/// false: the port is taken (the full tracker, or another copy of this one).
pub fn start(port: u16, dir: PathBuf, on_pet: fn(Value), on_rest: fn(&Value), says: fn(&Value) -> Value) -> bool {
    let Ok(l) = TcpListener::bind(("127.0.0.1", port)) else { return false };
    let dir = Arc::new(dir);
    SEEN.store(win::now(), Ordering::Relaxed);
    std::thread::spawn(move || for s in l.incoming().flatten() {
        let dir = dir.clone();
        std::thread::spawn(move || { let _ = serve(s, &dir, on_pet, on_rest, says); });
    });
    true
}

/// Files are being read or written for the extension right now.
static WORKING: AtomicUsize = AtomicUsize::new(0);
struct AtIt;
impl Drop for AtIt { fn drop(&mut self) { WORKING.fetch_sub(1, Ordering::SeqCst); } }
pub fn working() -> bool { WORKING.load(Ordering::SeqCst) > 0 }

fn is_id(s: &str) -> bool { s.len() == 32 && s.bytes().all(|c| (b'a'..=b'p').contains(&c)) }

/// Another one (a second Chrome profile, the WordPress helper) is asked about once; a no counts for a day.
fn trusted(dir: &Path, id: &str) -> bool {
    let _one = FILES.lock().unwrap();
    let f = dir.join("trusted.txt");
    match fs::read_to_string(&f) {
        Ok(t) if !t.trim().is_empty() => {
            if t.lines().any(|l| l.trim() == id) { return true; }
            static ASKING: Mutex<Vec<String>> = Mutex::new(Vec::new());
            let mut asking = ASKING.lock().unwrap();
            if asking.iter().any(|a| a == id) || win::now() - win::get("refusedExt")[id].as_i64().unwrap_or(0) < 86_400_000 { return false; }
            asking.push(id.into());
            let id = id.to_string();
            std::thread::spawn(move || {
                let yes = win::ask(&format!("Another browser extension wants to connect to ClickUp Tracker.\n\nExtension ID: {id}\n\nAllow it only if it's Personal ClickUp Manager in another Chrome profile of yours (for example the WordPress helper). You can see an extension's ID in chrome://extensions with Developer mode on. If you're not sure, choose No.\n\nAllow it?"));
                let _one = FILES.lock().unwrap();
                if yes { let _ = fs::write(&f, format!("{}\n{id}\n", t.trim())); } else { let mut r = win::get("refusedExt"); if !r.is_object() { r = json!({}); } r[&id] = json!(win::now()); win::put("refusedExt", r); }
                ASKING.lock().unwrap().retain(|a| *a != id);
            });
            false
        }
        _ => { let _ = fs::create_dir_all(dir); fs::write(&f, id).is_ok() }
    }
}

fn serve(s: TcpStream, dir: &Path, on_pet: fn(Value), on_rest: fn(&Value), says: fn(&Value) -> Value) -> std::io::Result<()> {
    s.set_read_timeout(Some(Duration::from_secs(15)))?;
    s.set_write_timeout(Some(Duration::from_secs(15)))?;
    let mut out = s.try_clone()?;
    let mut r = BufReader::new(s);
    let (mut head, mut lines) = (String::new(), Vec::new());
    (&mut r).take(4096).read_line(&mut head)?;
    let (mut origin, mut len) = (String::new(), 0usize);
    loop {
        let mut l = String::new();
        if (&mut r).take(8192).read_line(&mut l)? == 0 || l.trim().is_empty() { break; }
        if let Some((k, v)) = l.split_once(':') {
            match k.to_ascii_lowercase().as_str() { "origin" => origin = v.trim().into(), "content-length" => len = v.trim().parse().unwrap_or(0), _ => {} }
        }
        lines.push(());
        if lines.len() > 100 { return Ok(()); }
    }
    let id = origin.strip_prefix("chrome-extension://").unwrap_or("");
    let ok = is_id(id) && trusted(dir, id);
    if ok && head.starts_with("OPTIONS ") {
        return write!(out, "HTTP/1.1 204 No Content\r\nAccess-Control-Allow-Origin: {origin}\r\nAccess-Control-Allow-Methods: POST\r\nAccess-Control-Allow-Headers: Content-Type\r\nConnection: close\r\n\r\n");
    }
    let to = head.strip_prefix("POST ").and_then(|h| h.split(' ').next()).unwrap_or("");
    let max = match to { "/pcm" => BODY_MAX, "/pcm/files" => 80 * 1048576, "/pcm/update" => 4000, _ => 0 };
    if !ok || max == 0 || len > max {
        return write!(out, "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
    }
    let mut body = vec![0; len];
    r.read_exact(&mut body)?;
    let m = serde_json::from_slice(&body).unwrap_or(Value::Null);
    drop(body);
    let _at_it = (to != "/pcm").then(|| { WORKING.fetch_add(1, Ordering::SeqCst); AtIt });
    let a = match to {
        "/pcm/files" => relay::op(&m).unwrap_or_else(|| files::op(&m)),
        "/pcm/update" => extup::op(id, &m),
        _ => answer(m, dir, on_pet, on_rest, says),
    }.to_string();
    write!(out, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nCache-Control: no-store\r\nAccess-Control-Allow-Origin: {origin}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{a}", a.len())
}

fn answer(mut m: Value, dir: &Path, on_pet: fn(Value), on_rest: fn(&Value), says: fn(&Value) -> Value) -> Value {
    let main = is_id(m["ext"].as_str().unwrap_or(""));
    let mut have = Vec::new();
    if m["pet"].is_object() {
        let mut pet = m["pet"].take();
        if follows(&pet) { have = keep_looks(&mut pet, dir); } else {
            pet["other"] = json!(true);
            have = pet["turn"]["keys"].as_array().into_iter().flatten().filter_map(|k| k.as_str().map(String::from)).collect(); // nothing to send
        }
        on_pet(pet);
    }
    if main { MET.store(true, Ordering::Relaxed); SEEN.store(win::now(), Ordering::Relaxed); on_rest(&m); }
    let mut c = MAIL.lock().unwrap();
    // held until there is something to fetch: always while the chat is open, else the desktop Ranky's own check
    let polls = m["chatPoll"] == true;
    let waits = |c: &Mail| c.cmds.is_empty() && c.asks.is_empty() && c.chat == polls;
    let mut me = c.turn;
    if main && (polls || m["petWait"] == true) && waits(&c) {
        c.turn += 1;
        me = c.turn;
        WAKE.notify_all();
        c = WAKE.wait_timeout_while(c, Duration::from_secs(20), |c| waits(c) && c.turn == me).unwrap().0;
    }
    // two Chrome profiles with the chat open end each other's wait: not again straight away
    if polls && c.turn != me { drop(c); std::thread::sleep(Duration::from_secs(3)); c = MAIL.lock().unwrap(); }
    // the extension doesn't read the answer to these two: his clicks wait for its next check
    let n = if m["chatAnswers"].is_array() || m["token"].is_string() { 0 } else { c.cmds.len().min(10) };
    let cmds: Vec<Value> = if main { c.cmds.drain(..n).collect() } else { Vec::new() };
    let chat = main && (c.chat || !c.asks.is_empty());
    let n = if main && polls { c.asks.len().min(3) } else { 0 };
    let asks: Vec<Value> = c.asks.drain(..n).collect();
    drop(c);
    let mut a = json!({ "app": "clickup-tracker", "version": env!("CARGO_PKG_VERSION"), "light": true, "ears": false, "rankyUp": UP.load(Ordering::Relaxed) && !crate::bubble::WAITS.load(Ordering::Relaxed),
        "petCmds": cmds, "petPicks": crate::win::get("petSaid"), "turnHave": have, "big": false, "chat": chat, "asks": asks,
        "platform": if cfg!(windows) { "win32" } else if cfg!(target_os = "macos") { "darwin" } else { "linux" }, "folders": true, "folderFiles": true, "extUpdate": true });
    if let Value::Object(s) = says(if main { &m } else { &Value::Null }) { a.as_object_mut().unwrap().extend(s); }
    a
}

pub fn look_file(dir: &Path, key: &str) -> PathBuf {
    let mut h = DefaultHasher::new();
    key.hash(&mut h);
    dir.join("looks").join(format!("{:016x}.svg", h.finish()))
}

/// Two Chrome profiles with the extension: the one where a look was chosen last says how he looks, the other one only
/// brings its notices. It takes over when it chooses a look itself, or when the first one wasn't here for a day.
fn follows(pet: &Value) -> bool {
    static SEEN: Mutex<i64> = Mutex::new(0);
    let Some(who) = pet["who"].as_str().filter(|w| !w.is_empty() && w.len() <= 60) else { return true };
    let mut seen = SEEN.lock().unwrap();
    let (f, at, now) = (win::get("petFollow"), pet["setAt"].as_i64().unwrap_or(0), win::now());
    let same = f["who"] == who;
    if !same && f["who"].is_string() && at <= f["at"].as_i64().unwrap_or(0) && now - (*seen).max(f["seen"].as_i64().unwrap_or(0)) < 86_400_000 { return false; }
    *seen = now;
    if !same || f["at"] != at || now - f["seen"].as_i64().unwrap_or(0) > 3_600_000 { win::put("petFollow", json!({ "who": who, "at": at, "seen": now })); }
    true
}

/// Take turns: each look is sent once and kept on disk, not in memory. Returns the ones that are here.
fn keep_looks(pet: &mut Value, dir: &Path) -> Vec<String> {
    let _one = FILES.lock().unwrap();
    if let Some(o) = pet.as_object_mut().and_then(|o| o.remove("turnSvgs")) {
        let _ = fs::create_dir_all(dir.join("looks"));
        for (k, v) in o.as_object().into_iter().flatten() {
            let Some(v) = v.as_str().filter(|v| v.len() <= LOOK_MAX) else { continue };
            let f = look_file(dir, k);
            let t = f.with_extension("tmp");
            if fs::write(&t, v).is_ok() { let _ = fs::rename(&t, &f); }
        }
    }
    let keys: Vec<String> = pet["turn"]["keys"].as_array().into_iter().flatten().filter_map(|k| k.as_str().map(String::from)).take(500).collect();
    let files: Vec<PathBuf> = keys.iter().map(|k| look_file(dir, k)).collect();
    if keys.is_empty() { return Vec::new(); } // Take turns is off, maybe only for a moment: what is here stays, to be used again
    for f in fs::read_dir(dir.join("looks")).into_iter().flatten().flatten() {
        if !files.contains(&f.path()) { let _ = fs::remove_file(f.path()); }
    }
    keys.into_iter().zip(files).filter(|(_, f)| f.exists()).map(|(k, _)| k).collect()
}
