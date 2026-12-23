//! Updates the extension's own folder for it. Same checks as desktop-tracker/src/extupdate.js:
//!   - only the extension that asks, and only the folder the browser has on record for it;
//!   - the extension proves it runs from that folder: it reads back a code written there;
//!   - only a package of this project's GitHub releases, of the same extension and the asked version;
//!   - written with a backup, manifest last, and put back if anything fails.
use crate::{clickup, files::txt};
use regex_lite::Regex;
use serde_json::{json, Value};
use std::{fs, path::{Path, PathBuf}};

const CHECK: &str = "pcm-folder-check.txt";
const MAX: usize = 60 * 1048576;
fn no(why: &str) -> Value { json!({ "ok": false, "error": why }) }
fn no_for(reason: &str, why: &str) -> Value { json!({ "ok": false, "reason": reason, "error": why }) }
fn is(re: &str, s: &str) -> bool { Regex::new(re).unwrap().is_match(s) }
fn parse(f: &Path) -> Option<Value> { serde_json::from_slice(&fs::read(f).ok()?).ok() }

/// Every folder a browser has on record for this extension.
fn folders(ext: &str) -> Vec<PathBuf> {
    let base = if cfg!(windows) { PathBuf::from(std::env::var("LOCALAPPDATA").unwrap_or_default()) } else { crate::config() };
    let mut out: Vec<PathBuf> = Vec::new();
    let all: &[&str] = if cfg!(any(windows, target_os = "macos")) { &["Google/Chrome", "Google/Chrome Beta", "Google/Chrome SxS", "Microsoft/Edge", "BraveSoftware/Brave-Browser", "Chromium", "Vivaldi", "Perplexity/Comet"] } else { &["google-chrome", "google-chrome-beta", "google-chrome-unstable", "microsoft-edge", "BraveSoftware/Brave-Browser", "chromium", "vivaldi"] };
    for b in all {
        let b = base.join(b);
        for prof in fs::read_dir(if cfg!(windows) { b.join("User Data") } else { b }).into_iter().flatten().flatten() {
            for f in ["Secure Preferences", "Preferences"] {
                let Some(j) = parse(&prof.path().join(f)) else { continue };
                let Some(p) = j["extensions"]["settings"][ext]["path"].as_str().map(PathBuf::from) else { continue };
                if p.is_absolute() && p.join("manifest.json").is_file() && !out.contains(&p) { out.push(p); }
            }
        }
    }
    out
}

/// A .zip (stored or deflated files) -> (path, content).
fn unzip(b: &[u8]) -> Result<Vec<(String, Vec<u8>)>, String> {
    let n16 = |i: usize| b.get(i..i + 2).map(|x| u16::from_le_bytes([x[0], x[1]]) as usize).ok_or("cut off");
    let n32 = |i: usize| b.get(i..i + 4).map(|x| u32::from_le_bytes([x[0], x[1], x[2], x[3]]) as usize).ok_or("cut off");
    let end = (b.len().saturating_sub(65557)..=b.len().saturating_sub(22)).rev().find(|i| n32(*i) == Ok(0x06054b50)).ok_or("not a zip file")?;
    let (mut p, mut out, mut total) = (n32(end + 16)?, Vec::new(), 0);
    for _ in 0..n16(end + 10)? {
        if n32(p)? != 0x02014b50 { return Err("broken zip directory".into()); }
        let (method, packed, size, name_len, local) = (n16(p + 10)?, n32(p + 20)?, n32(p + 24)?, n16(p + 28)?, n32(p + 42)?);
        let name = String::from_utf8_lossy(b.get(p + 46..p + 46 + name_len).ok_or("cut off")?).replace('\\', "/");
        p += 46 + name_len + n16(p + 30)? + n16(p + 32)?;
        if name.ends_with('/') { continue; }
        total += size;
        if total > 4 * MAX { return Err("too big".into()); }
        let at = local + 30 + n16(local + 26)? + n16(local + 28)?;
        let raw = b.get(at..at + packed).ok_or("cut off")?;
        let data = match method { 0 => raw.to_vec(), 8 => miniz_oxide::inflate::decompress_to_vec_with_limit(raw, size).map_err(|_| format!("{name} can't be unpacked"))?, _ => return Err(format!("unsupported zip compression in {name}")) };
        if data.len() != size { return Err(format!("{name} is cut off")); }
        out.push((name, data));
    }
    Ok(out)
}
fn safe(p: &str) -> bool { !p.is_empty() && !p.contains(':') && !p.split('/').any(|s| s.is_empty() || s == "." || s == "..") }

/// { op: "locate", nonce } or { op: "install", nonce, version, zip }, from the extension `ext`.
pub fn op(ext: &str, m: &Value) -> Value {
    let (nonce, version, zip) = (txt(&m["nonce"]), txt(&m["version"]), txt(&m["zip"]));
    if !is("^[a-z0-9]{8,64}$", &nonce) { return no("bad request"); }
    match m["op"].as_str() {
        Some("locate") => {
            let f = folders(ext);
            if f.is_empty() { return no_for("not-found", "The browser has no folder on record for this extension (not installed from a folder?)"); }
            if !f.iter().fold(false, |any, d| fs::write(d.join(CHECK), &nonce).is_ok() || any) { return no_for("not-writable", "Couldn't write to the extension's folder"); }
            json!({ "ok": true, "folders": f.len() })
        }
        Some("install") => install(ext, &nonce, &version, &zip),
        _ => no("unknown op"),
    }
}

fn install(ext: &str, nonce: &str, version: &str, zip: &str) -> Value {
    if !is(r"^[0-9]+(\.[0-9]+){1,3}$", version) { return no("bad request"); }
    if !is(r"^https://github\.com/Dipson-bot/personal-clickup-manager/releases/download/v[0-9]+(\.[0-9]+){1,3}/[A-Za-z0-9_.-]+\.zip$", zip) { return no("only this project's GitHub releases are installed"); }
    let Some(root) = folders(ext).into_iter().find(|f| fs::read_to_string(f.join(CHECK)).is_ok_and(|t| t.trim() == nonce)) else { return no_for("not-found", "the extension's folder wasn't confirmed") };
    let Some(cur) = parse(&root.join("manifest.json")) else { return no("the installed manifest.json can't be read") };
    let b = match clickup::download(zip, None, MAX) {
        Some((s, b)) if (200..300).contains(&s) => b,
        Some((s, _)) => return no_for("download", &format!("download failed (HTTP {s})")),
        None => return no_for("download", "GitHub can't be reached, or the download took over 2 minutes"),
    };
    let mut files = match unzip(&b) { Ok(f) => f, Err(e) => return no(&format!("the download isn't a valid package ({e})")) };
    drop(b);
    let Some(i) = files.iter().position(|f| f.0 == "manifest.json") else { return no("the package has no manifest.json") };
    let Ok(next) = serde_json::from_slice::<Value>(&files[i].1) else { return no("the package's manifest.json is broken") };
    if next["version"] != version { return no(&format!("the package is v{}, expected v{version}", txt(&next["version"]))); }
    if next["name"] != cur["name"] { return no("the package is a different extension"); }
    if next["key"] != cur["key"] { return no("the package has a different extension key"); }
    if let Some(f) = files.iter().find(|f| !safe(&f.0)) { return no(&format!("unsafe file path in the package: {}", f.0)); }
    let mf = files.remove(i);
    files.push(mf); // last
    let mut done: Vec<(PathBuf, Option<Vec<u8>>)> = Vec::new();
    for (name, data) in &files {
        let f = root.join(name);
        // there but unreadable: it couldn't be put back, so nothing is started
        let put = match fs::read(&f) { Ok(o) => Ok(Some(o)), Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None), Err(e) => Err(e) }.and_then(|old| {
            f.parent().map_or(Ok(()), fs::create_dir_all)?;
            done.push((f.clone(), old)); // before the write: a half-written one is put back too
            fs::write(&f, data)
        });
        if let Err(e) = put {
            for (f, old) in done.iter().rev() { let _ = match old { Some(o) => fs::write(f, o), None => fs::remove_file(f) }; }
            return no(&format!("couldn't write the new files ({e}) - nothing was changed"));
        }
    }
    let _ = fs::remove_file(root.join(CHECK));
    json!({ "ok": true, "version": version, "files": files.len() })
}
