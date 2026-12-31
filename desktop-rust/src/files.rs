//! Client folders for the extension (briefs, task files, "Sync everything"): the same rules and answers as
//! desktop-tracker/src/clientdirs.js, so both apps find the same folder for the same name.
use crate::{clickup, win};
use regex_lite::Regex;
use serde_json::{json, Map, Value};
use std::{collections::HashMap, fs, path::{Path, PathBuf}, sync::{LazyLock, Mutex}, time::{Duration, SystemTime, UNIX_EPOCH}};
#[cfg(windows)]
use windows_sys::Win32::Globalization::{NormalizationC, NormalizationKD, NormalizeString};

type Res<T> = Result<T, String>;
const MAX_FILE: usize = 30 * 1048576;
const LIST_MAX: usize = 300;
const SYNC_MAX: usize = 20000;
macro_rules! re { ($n:ident, $r:expr) => { static $n: LazyLock<Regex> = LazyLock::new(|| Regex::new($r).unwrap()); }; }
re!(BAD, r#"[\\/:*?"<>|\x00-\x1f]+"#);
re!(RESERVED, r"(?i)^(con|prn|aux|nul|com[0-9]|lpt[0-9])$");
re!(SKIP_DIRS, r"(?i)^(tasks|node_modules|vendor|dist|build|\..*)$");
re!(SKIP_SYNC, r"(?i)^(\..*|~\$.*|desktop\.ini|thumbs\.db|icon\r|~.*\.tmp|.*\.pcm-sync-tmp)$");
re!(ORDERS, r"(?i)^(claude(\.local)?|agents|gemini)\.md$");
re!(ATTACH_HOST, r"(?i)^https://([a-z0-9-]+\.)*(clickup\.com|clickup-attachments\.com|clickupusercontent\.com)/");
re!(FROM_SLACK, r"(?i)\(latest from Slack\)\.txt$");

fn io(e: std::io::Error) -> String { e.to_string() }
pub fn txt(v: &Value) -> String { v.as_str().map(String::from).unwrap_or_else(|| if v.is_number() { v.to_string() } else { String::new() }) }

// ---------- names ----------
fn space(c: char) -> bool { (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}' }
fn tidy(s: &str) -> String { s.split(space).filter(|w| !w.is_empty()).collect::<Vec<_>>().join(" ") }
/// The two ways to write accents, under Windows' names.
#[cfg(not(windows))]
#[allow(non_upper_case_globals)]
const NormalizationC: i32 = 1;
#[cfg(not(windows))]
#[allow(non_upper_case_globals)]
const NormalizationKD: i32 = 6;
#[cfg(not(windows))]
fn normal(s: &str, form: i32) -> String { use unicode_normalization::UnicodeNormalization; if form == NormalizationC { s.nfc().collect() } else { s.nfkd().collect() } }
#[cfg(windows)]
fn normal(s: &str, form: i32) -> String {
    if s.is_ascii() { return s.into(); }
    let w: Vec<u16> = s.encode_utf16().collect();
    unsafe {
        let n = NormalizeString(form, w.as_ptr(), w.len() as i32, std::ptr::null_mut(), 0);
        if n <= 0 { return s.into(); }
        let mut o = vec![0u16; n as usize];
        let n = NormalizeString(form, w.as_ptr(), w.len() as i32, o.as_mut_ptr(), n);
        if n <= 0 { return s.into(); }
        String::from_utf16_lossy(&o[..(n as usize).min(o.len())])
    }
}
pub fn key(s: &str) -> String { s.to_lowercase().chars().filter(|c| c.is_ascii_lowercase() || c.is_ascii_digit()).collect() }
/// A safe single folder or file name: no slashes, dots only or reserved names.
fn safe_name(s: &str, max: usize) -> String {
    let s = tidy(&BAD.replace_all(s, " "));
    let mut n = 0;
    let cut: String = s.chars().take_while(|c| { n += c.len_utf16(); n <= max }).collect();
    let t = cut.trim_matches(|c| c == '.' || space(c));
    if t.is_empty() { "file".into() } else if RESERVED.is_match(t) { format!("_{t}") } else { t.into() }
}
/// The name both Windows and a Mac accept, accents in one form.
fn port_seg(s: &str) -> String { safe_name(&normal(s, NormalizationC), 180) }
fn port_key(k: &str) -> String { k.split('/').filter(|p| !p.is_empty()).map(port_seg).collect::<Vec<_>>().join("/") }
fn words(s: &str) -> Vec<String> { normal(s, NormalizationKD).to_lowercase().split(|c: char| !(c.is_ascii_lowercase() || c.is_ascii_digit())).filter(|w| !w.is_empty()).map(String::from).collect() }
/// Without emoji or symbols.
fn plain_name(s: &str) -> String {
    let t = tidy(&s.chars().map(|c| if c.is_alphabetic() || c.is_numeric() || " &'().,_-".contains(c) { c } else { ' ' }).collect::<String>());
    if t.is_empty() { s.into() } else { t }
}
/// The words without the ones a ClickUp List adds after the name ("BRC Service SEO").
fn core(s: &str) -> Vec<String> {
    let mut w = words(s);
    while w.len() > 1 && ["seo", "service", "services", "website", "web", "site", "marketing", "digital", "client", "project", "account", "team"].contains(&w[w.len() - 1].as_str()) { w.pop(); }
    w
}
/// The existing folder that is this name's. Never a guess between two.
fn match_folder(names: &[String], client: &str) -> Option<String> {
    let (k, ck, cw) = (key(client), core(client).concat(), words(client));
    let one = |l: Vec<&String>| if l.len() == 1 { Some(l[0].clone()) } else { None };
    if let Some(n) = names.iter().find(|n| key(n) == k) { return Some(n.clone()); }
    let l: Vec<_> = names.iter().filter(|n| key(n) == ck || core(n).concat() == ck).collect();
    if !l.is_empty() { return one(l); }
    let lead = |a: &[String], b: &[String]| !a.is_empty() && b.starts_with(a);
    let l: Vec<_> = names.iter().filter(|n| { let f = words(n); f.concat().len() >= 3 && (lead(&f, &cw) || lead(&cw, &f)) }).collect();
    if !l.is_empty() { return one(l); }
    one(names.iter().filter(|n| { let h = key(n); h.len().min(k.len()) >= 6 && (h.starts_with(&k) || k.starts_with(&h) || h.starts_with(&ck) || ck.starts_with(&h)) }).collect())
}

// ---------- where ----------
fn default_root() -> PathBuf {
    if win::hidden() { return crate::dir().join("Clients"); } // tests never touch the real folder
    win::documents().join("Personal ClickUp Manager").join("Clients")
}
fn root() -> PathBuf { win::get("clientsRoot").as_str().filter(|r| !r.is_empty()).map_or_else(default_root, PathBuf::from) }
fn links() -> Map<String, Value> { win::get("clientLinks").as_object().cloned().unwrap_or_default() }
fn link(client: &str, to: Option<&str>) {
    let mut l = links();
    match to { Some(p) => { l.insert(key(client), json!(p)); } None => { l.shift_remove(&key(client)); } }
    win::put("clientLinks", Value::Object(l));
}
fn dirs(at: &Path) -> std::io::Result<Vec<String>> {
    Ok(fs::read_dir(at)?.flatten().filter(|d| d.file_type().is_ok_and(|t| t.is_dir())).map(|d| d.file_name().to_string_lossy().into_owned()).collect())
}
/// Its own pick, else the matching folder, else a new one with its name. create = false only finds it.
fn client_dir(client: &str, create: bool) -> Res<PathBuf> {
    let k = key(client);
    if k.is_empty() { return Err("No client for this task.".into()); }
    if let Some(own) = links().get(&k).and_then(Value::as_str).filter(|p| !p.is_empty() && Path::new(p).exists()) { return Ok(own.into()); }
    let root = root();
    if create { fs::create_dir_all(&root).map_err(io)?; }
    if let Some(n) = match_folder(&dirs(&root).unwrap_or_default(), client) { return Ok(root.join(n)); }
    let dir = root.join(safe_name(&plain_name(client), 80));
    if create { fs::create_dir_all(&dir).map_err(io)?; }
    Ok(dir)
}
fn inside(dir: &Path, name: &str) -> PathBuf { dir.join(safe_name(name, 120)) }
/// A file in the folder by its path in it ("audits/x.docx"), never anything outside.
fn client_file(client: &str, rel: &str) -> Res<PathBuf> {
    let rel = rel.replace('\\', "/");
    let mut p = client_dir(client, false)?;
    if rel.is_empty() || rel.starts_with('/') || rel.contains(':') || rel.split('/').any(|s| s == "..") { return Err("Not in the client's folder.".into()); }
    for s in rel.split('/').filter(|s| !s.is_empty() && *s != ".") { p.push(s); }
    if p.is_file() { Ok(p) } else { Err("That file isn't there any more.".into()) }
}

// ---------- files in and out ----------
fn bytes(b64: &Value) -> Res<Vec<u8>> {
    let t = b64.as_str().unwrap_or("");
    if t.is_empty() { Ok(Vec::new()) } else { win::unbase64(t).ok_or("The file arrived broken.".into()) }
}
fn small(b: Vec<u8>) -> Res<Vec<u8>> { if b.len() > MAX_FILE { Err("File over 30 MB.".into()) } else { Ok(b) } }
fn mtime(m: &fs::Metadata) -> f64 { m.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map_or(0.0, |d| d.as_secs() as f64 * 1000.0 + d.subsec_nanos() as f64 / 1e6) }
fn whole(ms: f64) -> i64 { (ms + 0.5).floor() as i64 }
fn read(p: &Path) -> Res<(fs::Metadata, String)> {
    let m = fs::metadata(p).map_err(io)?;
    if m.len() > MAX_FILE as u64 { return Err("File over 30 MB.".into()); }
    Ok((m, win::base64(&fs::read(p).map_err(io)?)))
}

/// A task's brief and its files, into <its folder>/tasks/<folder>/.
fn write_task(m: &Value) -> Res<Value> {
    let client = txt(&m["client"]);
    let made = !client_dir(&client, false)?.exists();
    let dir = client_dir(&client, true)?;
    let folder = txt(&m["folder"]);
    let tdir = dir.join("tasks").join(safe_name(if folder.is_empty() { "task" } else { &folder }, 80));
    fs::create_dir_all(&tdir).map_err(io)?;
    fs::write(tdir.join("brief.md"), txt(&m["brief"])).map_err(io)?;
    let (mut saved, mut failed) = (Vec::new(), Vec::new());
    for f in m["files"].as_array().into_iter().flatten().take(40) {
        let put = || -> Res<()> {
            let b = small(if f["b64"].is_null() { txt(&f["text"]).into_bytes() } else { bytes(&f["b64"])? })?;
            let shared = f["toClient"] == true;
            let p = inside(if shared { &dir } else { &tdir }, &txt(&f["name"]));
            if shared && fs::metadata(&p).is_ok_and(|x| x.len() == b.len() as u64) { return Ok(()); }
            fs::write(p, b).map_err(io)
        };
        if put().is_ok() { &mut saved } else { &mut failed }.push(f["name"].clone());
    }
    for a in m["attach"].as_array().into_iter().flatten().take(30) {
        let put = || -> Option<()> {
            let url = a["url"].as_str().filter(|u| ATTACH_HOST.is_match(u))?;
            let good = |r: Option<(u32, Vec<u8>)>| r.filter(|r| (200..300).contains(&r.0)).map(|r| r.1);
            let b = good(clickup::download(url, None, MAX_FILE)).or_else(|| good(clickup::download(url, Some(&win::token()?), MAX_FILE)))?;
            // anyone on the task can attach a file: one named like a coding tool's instructions isn't saved as such
            let name = safe_name(&txt(&a["name"]), 119);
            let name = if ORDERS.is_match(&name) { format!("_{name}") } else { name };
            fs::write(inside(&tdir, &name), b).ok()
        };
        if put().is_some() { &mut saved } else { &mut failed }.push(a["name"].clone());
    }
    Ok(json!({ "ok": true, "dir": dir, "taskDir": tdir, "saved": saved, "failed": failed, "made": made }))
}

/// Another file with that name is never written over (it may have been edited): this one goes next to it as "name (2).ext".
fn write_client_file(m: &Value) -> Res<(PathBuf, PathBuf)> {
    let dir = client_dir(&txt(&m["client"]), true)?;
    let b = small(bytes(&m["b64"])?)?;
    let name = safe_name(&txt(&m["name"]), 120);
    let (stem, ext) = name.rfind('.').filter(|i| *i > 0).map_or((name.as_str(), ""), |i| name.split_at(i));
    let mut p = dir.join(&name);
    let mut i = 2;
    while p.exists() {
        if p.is_file() && fs::read(&p).map_err(io)? == b { return Ok((dir, p)); }
        if m["replace"] == true || FROM_SLACK.is_match(&txt(&m["name"])) { break; } // the extension's own notes
        p = dir.join(format!("{stem} ({i}){ext}"));
        i += 1;
    }
    fs::write(&p, b).map_err(io)?;
    Ok((dir, p))
}

fn list(client: &str) -> Res<Value> {
    fn walk(d: &Path, rel: &str, depth: u32, out: &mut Vec<(f64, Value)>) {
        for e in fs::read_dir(d).into_iter().flatten().flatten() {
            if out.len() >= LIST_MAX { return; }
            let name = e.file_name().to_string_lossy().into_owned();
            let Ok(t) = e.file_type() else { continue };
            if name.starts_with('.') || name.starts_with("~$") { continue; }
            let r = if rel.is_empty() { name.clone() } else { format!("{rel}/{name}") };
            if t.is_dir() { if depth < 3 && !SKIP_DIRS.is_match(&name) { walk(&e.path(), &r, depth + 1, out); } continue; }
            if !t.is_file() { continue; }
            if let Ok(m) = fs::metadata(e.path()) { let at = mtime(&m); out.push((at, json!({ "rel": r, "name": name, "size": m.len(), "mtime": at }))); }
        }
    }
    let dir = client_dir(client, false)?;
    let mut f = Vec::new();
    walk(&dir, "", 0, &mut f);
    f.sort_by(|a, b| b.0.total_cmp(&a.0));
    Ok(json!({ "ok": true, "dir": dir, "exists": dir.exists(), "files": f.into_iter().map(|x| x.1).collect::<Vec<_>>() }))
}

// ---------- "Sync everything" ----------
/// The last listing: the name in one form -> the real file, so a read or a write lands on the file as it is named here.
static INDEX: Mutex<Option<HashMap<String, PathBuf>>> = Mutex::new(None);
fn indexed(k: &str) -> Option<PathBuf> { INDEX.lock().unwrap().as_ref()?.get(&port_key(k).to_lowercase()).cloned() }

/// skipped: what couldn't be read ("" = all of it, or the list is cut) - its files must not be taken for deleted.
fn tops(skipped: &mut Vec<String>) -> Vec<(String, PathBuf)> {
    let root = root();
    let mut t: Vec<(String, PathBuf)> = Vec::new();
    match dirs(&root) { Ok(n) => t.extend(n.into_iter().filter(|n| !n.starts_with('.')).map(|n| { let p = root.join(&n); (n, p) })), Err(_) => skipped.push(String::new()) }
    for p in links().values().filter_map(Value::as_str).filter(|p| !p.is_empty()).map(PathBuf::from) {
        let n = p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        if !p.exists() { skipped.push(port_key(&n)); continue; }
        if !n.is_empty() && !t.iter().any(|x| x.0 == n) { t.push((n, p)); }
    }
    t
}
fn sync_list() -> Value {
    struct Found { files: Vec<Value>, skipped: Vec<String>, index: HashMap<String, PathBuf>, dupes: u32 }
    fn walk(top: &str, d: &Path, rel: &str, depth: u32, o: &mut Found) {
        let Ok(ents) = fs::read_dir(d) else { o.skipped.push(port_key(&format!("{top}/{rel}"))); return };
        for e in ents {
            let Ok(e) = e else { o.skipped.push(port_key(&format!("{top}/{rel}"))); return };
            if o.files.len() >= SYNC_MAX { if !o.skipped.iter().any(String::is_empty) { o.skipped.push(String::new()); } return; }
            let name = e.file_name().to_string_lossy().into_owned();
            if SKIP_SYNC.is_match(&name) { continue; }
            let r = if rel.is_empty() { name.clone() } else { format!("{rel}/{name}") };
            let Ok(t) = e.file_type() else { o.skipped.push(port_key(&format!("{top}/{r}"))); continue };
            if t.is_dir() { if depth < 6 && !SKIP_DIRS.is_match(&name) { walk(top, &e.path(), &r, depth + 1, o); } continue; }
            if !t.is_file() { continue; }
            let k = port_key(&format!("{top}/{r}"));
            let low = k.to_lowercase();
            if o.index.contains_key(&low) { o.dupes += 1; continue; } // one name on the other system: the first one syncs
            match fs::metadata(e.path()) {
                Ok(m) => { o.index.insert(low, e.path()); o.files.push(json!({ "key": k, "size": m.len(), "mtime": whole(mtime(&m)) })); }
                Err(_) => o.skipped.push(k),
            }
        }
    }
    let mut o = Found { files: Vec::new(), skipped: Vec::new(), index: HashMap::new(), dupes: 0 };
    for (n, p) in tops(&mut o.skipped) { walk(&n, &p, "", 0, &mut o); }
    *INDEX.lock().unwrap() = Some(o.index);
    json!({ "ok": true, "root": root(), "files": o.files, "dupes": o.dupes, "skipped": o.skipped })
}
/// A name back to a path, always inside its folder (no "..", no drive letters).
fn sync_path(k: &str, create: bool) -> Res<PathBuf> {
    let k = k.replace('\\', "/");
    let parts: Vec<&str> = k.split('/').filter(|p| !p.is_empty()).collect();
    if parts.len() < 2 || parts.iter().any(|p| *p == "." || *p == "..") { return Err("Bad path.".into()); }
    let t = tops(&mut Vec::new());
    let low = |s: &str| port_seg(s).to_lowercase();
    let mut p = t.iter().find(|x| x.0 == parts[0]).or_else(|| t.iter().find(|x| low(&x.0) == low(parts[0]))).map_or_else(|| root().join(safe_name(parts[0], 120)), |x| x.1.clone());
    for s in &parts[1..] { p.push(safe_name(s, 180)); }
    if let (true, Some(d)) = (create, p.parent()) { fs::create_dir_all(d).map_err(io)?; }
    Ok(p)
}
fn sync_read(k: &str) -> Res<Value> {
    let (m, b64) = read(&indexed(k).map_or_else(|| sync_path(k, false), Ok)?)?;
    Ok(json!({ "ok": true, "size": m.len(), "mtime": whole(mtime(&m)), "b64": b64 }))
}
/// To a temp name first, so a half-written file never replaces a good one; keeps the file's own date.
fn sync_write(k: &str, b64: &Value, at: &Value) -> Res<Value> {
    let b = small(bytes(b64)?)?;
    let p = indexed(k).map_or_else(|| sync_path(k, true), Ok)?;
    let mut tmp = p.clone().into_os_string();
    tmp.push(".pcm-sync-tmp");
    if let Err(e) = fs::write(&tmp, &b).and_then(|_| fs::rename(&tmp, &p)) {
        let _ = fs::remove_file(&tmp);
        return Err(if matches!(e.raw_os_error(), Some(5 | 32 | 33)) { "open in another program - tried again next time".into() } else { io(e) });
    }
    INDEX.lock().unwrap().get_or_insert_with(HashMap::new).insert(port_key(k).to_lowercase(), p.clone());
    let ms = at.as_f64().filter(|m| *m > 0.0 && *m < 1e14);
    let t = ms.map_or_else(SystemTime::now, |m| UNIX_EPOCH + Duration::from_micros((m * 1000.0) as u64));
    let _ = fs::File::options().write(true).open(&p).and_then(|f| f.set_times(fs::FileTimes::new().set_accessed(t).set_modified(t)));
    Ok(json!({ "ok": true, "size": b.len(), "mtime": whole(mtime(&fs::metadata(&p).map_err(io)?)) }))
}

// ---------- Chrome's profiles (a hosting link opens where its login is saved) ----------
fn chrome_profiles() -> Vec<Value> {
    let f = if cfg!(windows) { PathBuf::from(std::env::var("LOCALAPPDATA").unwrap_or_default()).join("Google/Chrome/User Data/Local State") } else { crate::config().join(if cfg!(target_os = "macos") { "Google/Chrome/Local State" } else { "google-chrome/Local State" }) };
    let v: Value = fs::read_to_string(f).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or(Value::Null);
    v["profile"]["info_cache"].as_object().into_iter().flatten().map(|(d, p)| {
        let n = txt(&p["name"]);
        json!({ "dir": d, "name": if n.is_empty() { d.clone() } else { n }, "email": txt(&p["user_name"]) })
    }).collect()
}
fn chrome() -> Option<PathBuf> {
    if cfg!(windows) { ["PROGRAMFILES", "PROGRAMFILES(X86)", "LOCALAPPDATA"].iter().filter_map(|k| std::env::var(k).ok()).map(|b| PathBuf::from(b).join("Google/Chrome/Application/chrome.exe")).find(|f| f.exists()) } else { ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/opt/google/chrome/chrome", "/usr/bin/google-chrome"].iter().map(PathBuf::from).find(|f| f.exists()) }
}
/// The extension's own page: only Chrome itself can open it.
pub fn dashboard(ext: &str) {
    if ext.is_empty() || win::hidden() { return; }
    match chrome().map(|c| std::process::Command::new(c).arg(format!("chrome-extension://{ext}/options.html#dashboard")).spawn()) { Some(Ok(_)) => {} _ => win::tell("Chrome wasn't found, so the dashboard couldn't be opened from here.") }
}
fn open_in_profile(m: &Value) -> Value {
    let url = txt(&m["url"]);
    if !url.to_lowercase().starts_with("https://") || url.len() < 9 || url.chars().any(|c| c.is_whitespace() || c.is_control()) { return json!({ "ok": false, "error": "only https links" }); }
    let want = txt(&m["email"]).to_lowercase();
    let Some(dir) = chrome_profiles().into_iter().find(|p| (!want.is_empty() && txt(&p["email"]).to_lowercase() == want) || p["dir"] == m["dir"]).map(|p| txt(&p["dir"])) else {
        return json!({ "ok": false, "why": "noprofile", "error": format!("No Chrome profile signed in as {want} on this computer") });
    };
    let Some(exe) = chrome() else {
        return json!({ "ok": false, "why": "nochrome", "error": "Chrome wasn't found" });
    };
    if !win::hidden() { if let Err(e) = std::process::Command::new(exe).arg(format!("--profile-directory={dir}")).arg(url).spawn() { return json!({ "ok": false, "error": io(e) }); } }
    json!({ "ok": true, "profile": dir })
}

// ---------- the extension's requests ----------
/// One change to the folders at a time.
static ONE: Mutex<()> = Mutex::new(());
pub fn op(m: &Value) -> Value { run(m).unwrap_or_else(|e| json!({ "ok": false, "error": e })) }
fn run(m: &Value) -> Res<Value> {
    let (client, rel, k) = (txt(&m["client"]), txt(&m["rel"]), txt(&m["key"]));
    let opened = |p: &Path| -> Value { match win::open_path(p) { Ok(()) => json!({ "ok": true, "dir": p }), Err(e) => json!({ "ok": false, "dir": p, "error": e }) } };
    Ok(match m["op"].as_str().unwrap_or("") {
        "status" => {
            let l = links();
            json!({ "ok": true, "root": root(), "isDefault": win::get("clientsRoot").as_str().is_none_or(str::is_empty), "linked": l.len(), "clientDir": l.get(&key(&client)).cloned().unwrap_or(json!("")) })
        }
        "pickRoot" => {
            let p = win::pick_folder("Folder that holds your client folders", &root());
            if let Some(p) = &p { win::put("clientsRoot", json!(p)); }
            json!({ "ok": true, "root": root(), "picked": p.is_some() })
        }
        "resetRoot" => { win::put("clientsRoot", Value::Null); json!({ "ok": true, "root": root() }) }
        "pickClient" => {
            if key(&client).is_empty() { return Err("No client for this task.".into()); }
            let p = win::pick_folder(&format!("Folder for {client}"), &client_dir(&client, false).unwrap_or_else(|_| root()));
            if let Some(p) = &p { let _one = ONE.lock().unwrap(); link(&client, Some(p)); }
            json!({ "ok": true, "dir": p.clone().unwrap_or_default(), "picked": p.is_some() })
        }
        "unlinkClient" => { let _one = ONE.lock().unwrap(); link(&client, None); json!({ "ok": true }) }
        // Only by exact name, directly in this folder, and only to the Recycle Bin.
        "trashFiles" => {
            let dir = client_dir(&client, false)?;
            let (mut moved, mut missing, mut failed) = (Vec::new(), Vec::new(), Vec::new());
            for n in m["names"].as_array().into_iter().flatten().take(500).map(txt) {
                let p = inside(&dir, &n);
                if !p.is_file() { missing.push(n); } else if win::to_bin(&p) { moved.push(n); } else { failed.push(n); }
            }
            json!({ "ok": true, "dir": dir, "moved": moved, "missing": missing, "failed": failed })
        }
        "task" => write_task(m)?,
        "clientFile" => {
            let (dir, file) = { let _one = ONE.lock().unwrap(); write_client_file(m)? };
            if m["show"] == true { win::show_file(&file); }
            json!({ "ok": true, "dir": dir, "file": file })
        }
        "list" => list(&client)?,
        "read" => {
            let p = client_file(&client, &rel)?;
            let (s, b64) = read(&p)?;
            json!({ "ok": true, "name": p.file_name().map(|n| n.to_string_lossy().into_owned()), "size": s.len(), "mtime": mtime(&s), "b64": b64 })
        }
        "syncList" => { let _one = ONE.lock().unwrap(); sync_list() }
        "syncRead" => sync_read(&k)?,
        "syncWrite" => { let _one = ONE.lock().unwrap(); sync_write(&k, &m["b64"], &m["mtime"])? }
        "openFile" => opened(&client_file(&client, &rel)?),
        "showFile" => { win::show_file(&client_file(&client, &rel)?); json!({ "ok": true }) }
        "open" => {
            let dir = client_dir(&client, true)?;
            let task = txt(&m["task"]);
            let t = dir.join("tasks").join(safe_name(&task, 80));
            opened(if !task.is_empty() && t.exists() { &t } else { &dir })
        }
        "chromeProfiles" => json!({ "ok": true, "profiles": chrome_profiles() }),
        "openInProfile" => open_in_profile(m),
        _ => return Err("Unknown request - update the ClickUp Tracker app.".into()),
    })
}
