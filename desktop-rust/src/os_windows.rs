//! What Windows does its own way: the encrypted sign-in, local time, questions, start with Windows, folders.
use super::wide;
use std::{ffi::c_void, ptr::{null, null_mut}};
use windows_sys::Win32::{
    Foundation::*, Security::Cryptography::*, System::{LibraryLoader::GetModuleHandleW, Registry::*, SystemInformation::GetTickCount, Time::*},
    UI::{Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO}, Shell::ShellExecuteW, WindowsAndMessaging::*},
};

/// Readable by this Windows user only.
pub fn crypt(data: &[u8], lock: bool) -> Option<Vec<u8>> {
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
pub fn from_local(l: &SYSTEMTIME) -> i64 {
    unsafe {
        let mut u: SYSTEMTIME = std::mem::zeroed();
        let mut f: FILETIME = std::mem::zeroed();
        TzSpecificLocalTimeToSystemTime(null(), l, &mut u);
        SystemTimeToFileTime(&u, &mut f);
        (((f.dwHighDateTime as u64) << 32 | f.dwLowDateTime as u64) / 10_000) as i64 - EPOCH
    }
}

// ---------- asking, opening ----------
/// true = yes (only asked for with `question`)
pub fn boxed(text: &str, question: bool) -> bool {
    let how = if question { MB_YESNO | MB_DEFBUTTON2 | MB_ICONWARNING } else { MB_OK | MB_ICONINFORMATION };
    unsafe { MessageBoxW(null_mut(), wide(text).as_ptr(), wide("ClickUp Tracker").as_ptr(), how | MB_TOPMOST | MB_SETFOREGROUND) == IDYES }
}
pub fn launch(url: &str) { unsafe { ShellExecuteW(null_mut(), wide("open").as_ptr(), wide(url).as_ptr(), null(), null(), SW_SHOWNORMAL); } }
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
pub fn downloads() -> PathBuf {
    unsafe { SHGetKnownFolderPath(&FOLDERID_Downloads, KF_FLAG_DEFAULT, None).map(|p| PathBuf::from(taken(p))) }.unwrap_or_else(|_| PathBuf::from(std::env::var("USERPROFILE").unwrap_or_default()).join("Downloads"))
}
pub fn documents() -> PathBuf {
    unsafe { SHGetKnownFolderPath(&FOLDERID_Documents, KF_FLAG_DEFAULT, None).map(|p| PathBuf::from(taken(p))) }.unwrap_or_else(|_| PathBuf::from(std::env::var("USERPROFILE").unwrap_or_default()).join("Documents"))
}
/// Windows' own folder window, in front of the browser. None: cancelled.
pub fn pick_folder(title: &str, at: &Path) -> Option<String> {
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
    let r = com(|| unsafe { ShellExecuteW(null_mut(), wide("open").as_ptr(), wpath(p).as_ptr(), null(), null(), SW_SHOWNORMAL) as isize });
    if r > 32 { Ok(()) } else { Err(if r == 31 { "Windows has no program for this kind of file.".into() } else { format!("Windows couldn't open it ({r}).") }) }
}
/// Its folder in Explorer, with the file picked out.
pub fn show_file(p: &Path) {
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

// ---------- windows ----------
/// A see-through window that never takes the keyboard and isn't in the taskbar; it is shown and filled later.
pub fn window(class: &str, title: &str, proc: WNDPROC, owner: HWND) -> HWND {
    unsafe {
        let (class, inst) = (wide(class), GetModuleHandleW(null()));
        RegisterClassW(&WNDCLASSW { lpfnWndProc: proc, hInstance: inst, lpszClassName: class.as_ptr(), hCursor: LoadCursorW(null_mut(), IDC_HAND), ..std::mem::zeroed() });
        CreateWindowExW(WS_EX_LAYERED | WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE, class.as_ptr(), wide(title).as_ptr(), WS_POPUP, 0, 0, 10, 10, owner, null_mut(), inst, null())
    }
}
/// Until the app is quit.
pub fn run() { unsafe { let mut m: MSG = std::mem::zeroed(); while GetMessageW(&mut m, null_mut(), 0, 0) > 0 { TranslateMessage(&m); DispatchMessageW(&m); } } }
/// Seconds since the last key or movement.
pub fn idle_secs() -> u32 {
    unsafe {
        let mut i = LASTINPUTINFO { cbSize: size_of::<LASTINPUTINFO>() as u32, dwTime: 0 };
        if GetLastInputInfo(&mut i) == 0 { 0 } else { GetTickCount().wrapping_sub(i.dwTime) / 1000 }
    }
}
pub fn sha256(b: &[u8]) -> Option<[u8; 32]> {
    let mut h = [0u8; 32];
    (unsafe { BCryptHash(BCRYPT_SHA256_ALG_HANDLE, null(), 0, b.as_ptr(), b.len() as u32, h.as_mut_ptr(), 32) } == 0).then_some(h)
}
