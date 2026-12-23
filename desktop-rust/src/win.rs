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
    // later: where the folders are (this version could do nothing with them at first)
    if s["foldersImported"] != true && std::env::var_os("PCM_USERDATA").is_none() {
        let old = read(std::path::Path::new(&std::env::var("APPDATA").unwrap_or_default()).join("ClickUp Tracker").join("settings.json"));
        for k in ["clientsRoot", "clientLinks"] { if s[k].is_null() && !old[k].is_null() { s[k] = old[k].clone(); } }
        s["foldersImported"] = json!(true);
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
pub fn base64(b: &[u8]) -> String {
    unsafe {
        let (how, mut n) = (CRYPT_STRING_BASE64 | CRYPT_STRING_NOCRLF, 0);
        if b.is_empty() || CryptBinaryToStringA(b.as_ptr(), b.len() as u32, how, null_mut(), &mut n) == 0 { return String::new(); }
        let mut v = vec![0; n as usize];
        if CryptBinaryToStringA(b.as_ptr(), b.len() as u32, how, v.as_mut_ptr(), &mut n) == 0 { return String::new(); }
        v.truncate(n as usize);
        String::from_utf8(v).unwrap_or_default()
    }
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

// ---------- folders: picker, Explorer, Recycle Bin ----------
use windows::{core::{Ref, HRESULT, PCWSTR, PWSTR}, Win32::{Foundation::E_ABORT, System::Com::*, UI::Shell::{self as sh, *}}};
use std::path::{Path, PathBuf};

fn com<T>(f: impl FnOnce() -> T) -> T {
    unsafe {
        let on = CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE).is_ok();
        let r = f();
        if on { CoUninitialize(); }
        r
    }
}
unsafe fn taken(p: PWSTR) -> String { let s = p.to_string().unwrap_or_default(); CoTaskMemFree(Some(p.0 as _)); s }
fn wpath(p: &Path) -> Vec<u16> { use std::os::windows::ffi::OsStrExt; p.as_os_str().encode_wide().chain([0]).collect() }
pub fn documents() -> PathBuf {
    unsafe { SHGetKnownFolderPath(&FOLDERID_Documents, KF_FLAG_DEFAULT, None).map(|p| PathBuf::from(taken(p))) }.unwrap_or_else(|_| PathBuf::from(std::env::var("USERPROFILE").unwrap_or_default()).join("Documents"))
}
/// Windows' own folder window, in front of the browser. None: cancelled.
pub fn pick_folder(title: &str, at: &Path) -> Option<String> {
    if hidden() { return std::env::var("PCM_PICK").ok().filter(|p| !p.is_empty()); }
    com(|| unsafe {
        let d: IFileOpenDialog = CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER).ok()?;
        d.SetOptions(FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM | FOS_NOCHANGEDIR).ok()?;
        let _ = d.SetTitle(PCWSTR(wide(title).as_ptr()));
        // the folder itself may not be there yet: the nearest one that is
        if let Some(a) = at.ancestors().find(|a| a.is_dir()) { if let Ok(i) = SHCreateItemFromParsingName::<_, _, IShellItem>(PCWSTR(wpath(a).as_ptr()), None) { let _ = d.SetFolder(&i); } }
        // an owner that is always on top puts the window in front
        let owner = CreateWindowExW(WS_EX_TOPMOST | WS_EX_TOOLWINDOW, wide("STATIC").as_ptr(), null(), WS_POPUP, 0, 0, 1, 1, null_mut(), null_mut(), null_mut(), null());
        SetForegroundWindow(owner);
        let picked = d.Show(Some(windows::Win32::Foundation::HWND(owner))).and_then(|_| d.GetResult()).and_then(|i| i.GetDisplayName(SIGDN_FILESYSPATH)).map(|p| taken(p));
        DestroyWindow(owner);
        picked.ok().filter(|p| !p.is_empty())
    })
}
/// A file or folder, opened with its own program.
pub fn open_path(p: &Path) -> Result<(), String> {
    if hidden() { return Ok(()); }
    let r = com(|| unsafe { ShellExecuteW(null_mut(), wide("open").as_ptr(), wpath(p).as_ptr(), null(), null(), SW_SHOWNORMAL) as isize });
    if r > 32 { Ok(()) } else { Err(if r == 31 { "Windows has no program for this kind of file.".into() } else { format!("Windows couldn't open it ({r}).") }) }
}
/// Its folder in Explorer, with the file picked out.
pub fn show_file(p: &Path) {
    if hidden() { return; }
    com(|| unsafe {
        let i = ILCreateFromPathW(PCWSTR(wpath(p).as_ptr()));
        if !i.is_null() { let _ = SHOpenFolderAndSelectItems(i, None, 0); ILFree(Some(i)); }
    });
}

/// Says no to a file that would be deleted for good (a network drive, a bin that is turned off).
#[windows_core::implement(IFileOperationProgressSink)]
struct BinOnly;
type Done = windows::core::Result<()>;
impl IFileOperationProgressSink_Impl for BinOnly_Impl {
    fn PreDeleteItem(&self, flags: u32, _: Ref<IShellItem>) -> Done { if flags & TSF_DELETE_RECYCLE_IF_POSSIBLE.0 as u32 == 0 { Err(E_ABORT.into()) } else { Ok(()) } }
    fn PostDeleteItem(&self, _: u32, _: Ref<IShellItem>, _: HRESULT, _: Ref<IShellItem>) -> Done { Ok(()) }
    fn StartOperations(&self) -> Done { Ok(()) }
    fn FinishOperations(&self, _: HRESULT) -> Done { Ok(()) }
    fn PreRenameItem(&self, _: u32, _: Ref<IShellItem>, _: &PCWSTR) -> Done { Ok(()) }
    fn PostRenameItem(&self, _: u32, _: Ref<IShellItem>, _: &PCWSTR, _: HRESULT, _: Ref<IShellItem>) -> Done { Ok(()) }
    fn PreMoveItem(&self, _: u32, _: Ref<IShellItem>, _: Ref<IShellItem>, _: &PCWSTR) -> Done { Ok(()) }
    fn PostMoveItem(&self, _: u32, _: Ref<IShellItem>, _: Ref<IShellItem>, _: &PCWSTR, _: HRESULT, _: Ref<IShellItem>) -> Done { Ok(()) }
    fn PreCopyItem(&self, _: u32, _: Ref<IShellItem>, _: Ref<IShellItem>, _: &PCWSTR) -> Done { Ok(()) }
    fn PostCopyItem(&self, _: u32, _: Ref<IShellItem>, _: Ref<IShellItem>, _: &PCWSTR, _: HRESULT, _: Ref<IShellItem>) -> Done { Ok(()) }
    fn PreNewItem(&self, _: u32, _: Ref<IShellItem>, _: &PCWSTR) -> Done { Ok(()) }
    fn PostNewItem(&self, _: u32, _: Ref<IShellItem>, _: &PCWSTR, _: &PCWSTR, _: u32, _: HRESULT, _: Ref<IShellItem>) -> Done { Ok(()) }
    fn UpdateProgress(&self, _: u32, _: u32) -> Done { Ok(()) }
    fn ResetTimer(&self) -> Done { Ok(()) }
    fn PauseTimer(&self) -> Done { Ok(()) }
    fn ResumeTimer(&self) -> Done { Ok(()) }
}
/// To the Recycle Bin, or not at all.
pub fn to_bin(p: &Path) -> bool {
    let done: Done = com(|| unsafe {
        let op: IFileOperation = CoCreateInstance(&sh::FileOperation, None, CLSCTX_ALL)?;
        op.SetOperationFlags(FOF_NO_UI | FOF_ALLOWUNDO | FOFX_RECYCLEONDELETE | FOFX_EARLYFAILURE)?;
        let i: IShellItem = SHCreateItemFromParsingName(PCWSTR(wpath(p).as_ptr()), None)?;
        op.DeleteItem(&i, &IFileOperationProgressSink::from(BinOnly))?;
        op.PerformOperations()
    });
    done.is_ok() && !p.exists()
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
