//! Small Windows helpers: settings file, local time, questions, the encrypted sign-in, start with Windows.
use serde_json::{json, Value};
use std::{ffi::c_void, fs, ptr::{null, null_mut}, sync::Mutex, time::{SystemTime, UNIX_EPOCH}};
use windows_sys::Win32::{
    Foundation::*, Security::Cryptography::*, System::{Registry::*, Time::*}, UI::{Shell::ShellExecuteW, WindowsAndMessaging::*},
};

pub fn wide(s: &str) -> Vec<u16> { s.encode_utf16().chain([0]).collect() }
pub fn now() -> i64 { SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as i64) }
/// Tests: nothing is shown on the screen and questions answer themselves.
pub fn hidden() -> bool { std::env::var_os("PCM_HIDDEN").is_some() }

// ---------- files ----------
/// Whole or not at all.
pub fn write(name: &str, text: &str) {
    let f = crate::dir().join(name);
    let _ = fs::create_dir_all(crate::dir());
    let tmp = f.with_extension("tmp");
    if fs::write(&tmp, text).is_ok() { let _ = fs::rename(&tmp, &f); }
}
static SET: Mutex<Value> = Mutex::new(Value::Null);
fn read(f: std::path::PathBuf) -> Value { fs::read_to_string(f).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()).filter(Value::is_object).unwrap_or(json!({})) }
/// The first time, the choices made in the full tracker come along (never its sign-in).
pub fn load_settings() {
    let mut s = read(crate::dir().join("settings.json"));
    if s["imported"] != true && std::env::var_os("PCM_USERDATA").is_none() {
        let old = read(std::path::Path::new(&std::env::var("APPDATA").unwrap_or_default()).join("ClickUp Tracker").join("settings.json"));
        for k in ["cheatAuto", "targetHours", "dock", "dockX", "stripStyle", "warnEmpty", "size", "opacity"] {
            if s[k].is_null() && !old[k].is_null() { s[k] = old[k].clone(); }
        }
        s["imported"] = json!(true);
    }
    write("settings.json", &s.to_string());
    *SET.lock().unwrap() = s;
}
pub fn get(k: &str) -> Value { SET.lock().unwrap()[k].clone() }
pub fn is(k: &str, default: bool) -> bool { get(k).as_bool().unwrap_or(default) }
pub fn put(k: &str, v: Value) {
    let mut s = SET.lock().unwrap();
    if s[k] == v { return; }
    s[k] = v;
    write("settings.json", &s.to_string());
}

// ---------- the sign-in, readable by this Windows user only ----------
fn crypt(data: &[u8], lock: bool) -> Option<Vec<u8>> {
    unsafe {
        let i = CRYPT_INTEGER_BLOB { cbData: data.len() as u32, pbData: data.as_ptr() as *mut u8 };
        let mut o = CRYPT_INTEGER_BLOB { cbData: 0, pbData: null_mut() };
        let ok = if lock { CryptProtectData(&i, null(), null(), null(), null(), CRYPTPROTECT_UI_FORBIDDEN, &mut o) } else { CryptUnprotectData(&i, null_mut(), null(), null(), null(), CRYPTPROTECT_UI_FORBIDDEN, &mut o) };
        if ok == 0 { return None; }
        let v = std::slice::from_raw_parts(o.pbData, o.cbData as usize).to_vec();
        LocalFree(o.pbData as *mut c_void);
        Some(v)
    }
}
pub fn save_token(t: Option<&str>) {
    put("tokenEnc", t.and_then(|t| crypt(t.as_bytes(), true)).map_or(Value::Null, |v| json!(v.iter().map(|b| format!("{b:02x}")).collect::<String>())));
}
pub fn token() -> Option<String> {
    let h = get("tokenEnc").as_str()?.to_string();
    let b: Option<Vec<u8>> = (0..h.len() / 2).map(|i| u8::from_str_radix(h.get(i * 2..i * 2 + 2)?, 16).ok()).collect();
    String::from_utf8(crypt(&b?, false)?).ok()
}

// ---------- local time ----------
const EPOCH: i64 = 11_644_473_600_000;
pub fn local(ms: i64) -> SYSTEMTIME {
    unsafe {
        let t = ((ms + EPOCH) * 10_000) as u64;
        let f = FILETIME { dwLowDateTime: t as u32, dwHighDateTime: (t >> 32) as u32 };
        let (mut u, mut l): (SYSTEMTIME, SYSTEMTIME) = std::mem::zeroed();
        FileTimeToSystemTime(&f, &mut u);
        SystemTimeToTzSpecificLocalTime(null(), &u, &mut l);
        l
    }
}
fn from_local(l: &SYSTEMTIME) -> i64 {
    unsafe {
        let mut u: SYSTEMTIME = std::mem::zeroed();
        let mut f: FILETIME = std::mem::zeroed();
        TzSpecificLocalTimeToSystemTime(null(), l, &mut u);
        SystemTimeToFileTime(&u, &mut f);
        (((f.dwHighDateTime as u64) << 32 | f.dwLowDateTime as u64) / 10_000) as i64 - EPOCH
    }
}
/// The local day `plus` days after the one `ms` is in, at `hour` o'clock.
pub fn day(ms: i64, plus: i64, hour: u16) -> i64 {
    let at = |ms: i64, h: u16| { let mut l = local(ms); (l.wHour, l.wMinute, l.wSecond, l.wMilliseconds) = (h, 0, 0, 0); from_local(&l) };
    at(at(ms, 12) + plus * 86_400_000, hour)
}
const MON: [&str; 12] = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAY: [&str; 7] = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
pub fn date(ms: i64) -> String { let l = local(ms); format!("{} {}", MON[l.wMonth as usize - 1], l.wDay) }
pub fn month(ms: i64) -> String { let l = local(ms); format!("{} {}", MON[l.wMonth as usize - 1], l.wYear) }
pub fn weekday_date(ms: i64) -> String { format!("{}, {}", DAY[local(ms).wDayOfWeek as usize], date(ms)) }
pub fn clock(ms: i64) -> String { let l = local(ms); format!("{}:{:02} {}", (l.wHour + 11) % 12 + 1, l.wMinute, if l.wHour < 12 { "AM" } else { "PM" }) }

// ---------- asking, opening ----------
/// true = yes. Never yes by just pressing Enter.
pub fn ask(text: &str) -> bool { hidden() && std::env::var("PCM_SAY").is_ok_and(|v| v == "yes") || boxed(text, MB_YESNO | MB_DEFBUTTON2 | MB_ICONWARNING) == IDYES }
pub fn tell(text: &str) { boxed(text, MB_OK | MB_ICONINFORMATION); }
fn boxed(text: &str, how: u32) -> i32 {
    if hidden() { return 0; }
    unsafe { MessageBoxW(null_mut(), wide(text).as_ptr(), wide("ClickUp Tracker").as_ptr(), how | MB_TOPMOST | MB_SETFOREGROUND) }
}
pub fn open_task(url: &str) {
    if url.starts_with("https://app.clickup.com/") && !hidden() { unsafe { ShellExecuteW(null_mut(), wide("open").as_ptr(), wide(url).as_ptr(), null(), null(), SW_SHOWNORMAL); } }
}
/// A link from a description or a comment.
pub fn open_web(url: &str) {
    if (url.starts_with("https://") || url.starts_with("http://")) && !url.chars().any(|c| c.is_whitespace() || c.is_control() || c == '"') && !hidden() { unsafe { ShellExecuteW(null_mut(), wide("open").as_ptr(), wide(url).as_ptr(), null(), null(), SW_SHOWNORMAL); } }
}
pub fn unbase64(s: &str) -> Option<Vec<u8>> {
    unsafe {
        let mut n = 0;
        if s.is_empty() || CryptStringToBinaryA(s.as_ptr(), s.len() as u32, CRYPT_STRING_BASE64, null_mut(), &mut n, null_mut(), null_mut()) == 0 { return None; }
        let mut v = vec![0; n as usize];
        if CryptStringToBinaryA(s.as_ptr(), s.len() as u32, CRYPT_STRING_BASE64, v.as_mut_ptr(), &mut n, null_mut(), null_mut()) == 0 { return None; }
        v.truncate(n as usize);
        Some(v)
    }
}
pub fn dark() -> bool {
    if hidden() { if let Ok(v) = std::env::var("PCM_DARK") { return v == "1"; } }
    let (mut v, mut n) = (1u32, 4u32);
    unsafe { RegGetValueW(HKEY_CURRENT_USER, wide("Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize").as_ptr(), wide("AppsUseLightTheme").as_ptr(), RRF_RT_REG_DWORD, null_mut(), &mut v as *mut u32 as _, &mut n); }
    v == 0
}

// ---------- start with Windows ----------
const RUN: &str = "Software\\Microsoft\\Windows\\CurrentVersion\\Run";
const RUN_NAME: &str = "ClickUp Tracker Light";
pub fn at_login() -> bool { unsafe { RegGetValueW(HKEY_CURRENT_USER, wide(RUN).as_ptr(), wide(RUN_NAME).as_ptr(), RRF_RT_REG_SZ, null_mut(), null_mut(), null_mut()) == 0 } }
pub fn set_at_login(on: bool) {
    unsafe {
        if !on { RegDeleteKeyValueW(HKEY_CURRENT_USER, wide(RUN).as_ptr(), wide(RUN_NAME).as_ptr()); return; }
        let Ok(exe) = std::env::current_exe() else { return };
        let v = wide(&format!("\"{}\" --auto", exe.display()));
        RegSetKeyValueW(HKEY_CURRENT_USER, wide(RUN).as_ptr(), wide(RUN_NAME).as_ptr(), REG_SZ, v.as_ptr() as _, (v.len() * 2) as u32);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn days_and_clock() {
        let t = now();
        let d = day(t, 0, 0);
        assert!(d <= t && t - d < 90_000_000);
        assert_eq!((local(d).wHour, local(d).wMinute), (0, 0));
        assert_eq!(local(day(t, 1, 17)).wHour, 17);
        assert_eq!(clock(d), "12:00 AM");
        assert_eq!(clock(day(t, 0, 17)), "5:00 PM");
    }
    #[test]
    fn the_sign_in_is_not_readable_in_the_file() {
        let c = crypt(b"pk_test_value", true).unwrap();
        assert!(!c.windows(7).any(|w| w == b"pk_test"));
        assert_eq!(crypt(&c, false).unwrap(), b"pk_test_value");
    }
}
