//! page.rs on Windows: the windows and Microsoft's web view in them.
use super::*;
use crate::win::wide;
use std::{ptr::{null, null_mut}, sync::{atomic::AtomicIsize, Mutex}};
use webview2_com::{take_pwstr, CoreWebView2EnvironmentOptions, Microsoft::Web::WebView2::Win32::*, *};
use windows::{core::{Interface, Result as Res, HSTRING, PCWSTR, PWSTR}, Win32::{Foundation as wf, UI::Shell::SHCreateMemStream}};
use windows_sys::Win32::{
    Foundation::*, Graphics::{Dwm::*, Gdi::*}, System::{LibraryLoader::GetModuleHandleW, Threading::GetCurrentProcessId},
    UI::{HiDpi::GetDpiForWindow, WindowsAndMessaging::*},
};

pub const HOME: &str = "https://tracker.localhost/";
const WM_RUN: u32 = WM_APP + 1;
const T_BLUR: usize = 1;
const T_DROP: usize = 2;

#[derive(Default, Clone)]
pub struct Os { hwnd: isize, making: bool, ctl: Option<ICoreWebView2Controller>, web: Option<ICoreWebView2> }
impl Os {
    pub fn alive(&self) -> bool { self.hwnd != 0 }
    pub fn handle(&self) -> HWND { self.hwnd as HWND }
    pub fn send(&self, m: &str) { if let Some(w) = &self.web { unsafe { let _ = w.PostWebMessageAsJson(&HSTRING::from(m)); } } }
    pub fn hide(&self, _: Kind, ms: u32) {
        unsafe {
            ShowWindow(self.handle(), SW_HIDE);
            if let Some(c) = &self.ctl { let _ = c.SetIsVisible(false); }
            KillTimer(self.handle(), T_BLUR);
            SetTimer(self.handle(), T_DROP, ms, None);
        }
    }
    pub fn close(&self) {
        unsafe {
            if let Some(c) = &self.ctl { let _ = c.Close(); }
            if self.hwnd != 0 { DestroyWindow(self.handle()); }
        }
    }
    pub fn focus(&self) { unsafe { SetForegroundWindow(self.handle()); if let Some(c) = &self.ctl { let _ = c.MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC); } } }
    pub fn rect(&self) -> Option<RECT> { unsafe { let mut r: RECT = std::mem::zeroed(); (self.hwnd != 0 && GetWindowRect(self.handle(), &mut r) != 0).then_some(r) } }
}
thread_local! { static ENV: RefCell<Option<ICoreWebView2Environment>> = const { RefCell::new(None) }; }
pub fn end() { ENV.set(None); }
type Todo = Box<dyn FnOnce() + Send>;
static TODO: Mutex<Vec<Todo>> = Mutex::new(Vec::new());
static HOST: AtomicIsize = AtomicIsize::new(0);
/// From any thread: done on the windows' own thread, in this order.
pub fn on_main(f: impl FnOnce() + Send + 'static) {
    TODO.lock().unwrap().push(Box::new(f));
    let h = HOST.load(Ordering::Relaxed);
    if h != 0 { unsafe { PostMessageW(h as HWND, WM_RUN, 0, 0); } }
}

pub fn show(kind: Kind) {
    unsafe {
        let mut hwnd = with(kind, |p| p.os.hwnd) as HWND;
        if hwnd.is_null() {
            let title = wide(title(kind));
            hwnd = CreateWindowExW(WS_EX_TOPMOST | WS_EX_TOOLWINDOW, wide("PcmPage").as_ptr(), title.as_ptr(), WS_POPUP | WS_CLIPCHILDREN, 0, 0, 10, 10, null_mut(), null_mut(), GetModuleHandleW(null()), null());
            if hwnd.is_null() { return; }
            let round = DWMWCP_ROUND;
            DwmSetWindowAttribute(hwnd, DWMWA_WINDOW_CORNER_PREFERENCE as _, &round as *const _ as _, 4);
            with(kind, |p| p.os.hwnd = hwnd as isize);
        }
        let r = spot(kind);
        let far = if win::hidden() { -30000 } else { 0 }; // tests: off every screen
        for _ in 0..2 { SetWindowPos(hwnd, HWND_TOPMOST, r.left + far, r.top, r.right - r.left, r.bottom - r.top, SWP_NOACTIVATE); } // twice: the first may bring it to a screen with another scaling
        KillTimer(hwnd, T_DROP);
        let ctl = with(kind, |p| { p.shown = true; p.os.ctl.clone() });
        ShowWindow(hwnd, if win::hidden() { SW_SHOWNOACTIVATE } else { SW_SHOW });
        if let Some(c) = ctl { let _ = c.SetIsVisible(true); }
        focus(kind);
        let (gen, make) = with(kind, |p| (p.gen, !std::mem::replace(&mut p.os.making, true)));
        if make && start_web(kind, gen).is_err() { no_web(kind, gen); }
    }
}

fn no_web(kind: Kind, gen: u32) {
    on_main(move || {
        if with(kind, |p| p.gen != gen || p.os.hwnd == 0) { return; }
        drop_page(kind);
        win::tell("The chat and the bigger view need Microsoft Edge WebView2, and it didn't start on this computer.\n\nIt comes with Windows 11 and with Microsoft Edge; on an older Windows, search for \"WebView2 Runtime\" on microsoft.com and install it, then try again. The taskbar timer works without it.");
    });
}

// ---------- the web view ----------
fn start_web(kind: Kind, gen: u32) -> Res<()> {
    let hwnd = wf::HWND(with(kind, |p| p.os.hwnd) as _);
    let window = move |env: ICoreWebView2Environment| -> Res<()> {
        let e = env.clone();
        unsafe { env.CreateCoreWebView2Controller(hwnd, &CreateCoreWebView2ControllerCompletedHandler::create(Box::new(move |err, c| {
            if with(kind, |p| p.gen != gen) { if let Some(c) = c { let _ = c.Close(); } return Ok(()); } // closed meanwhile
            if err.and_then(|_| c.map_or(Err(wf::E_POINTER.into()), |c| set_up(kind, gen, e, c))).is_err() { no_web(kind, gen); }
            Ok(())
        }))) }
    };
    if let Some(env) = ENV.with_borrow(Option::clone) { return window(env); }
    let o = CoreWebView2EnvironmentOptions::default();
    unsafe {
        o.set_additional_browser_arguments("--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,CalculateNativeWinOcclusion --disable-gpu --disable-background-networking".into());
        o.set_target_compatible_browser_version("109.0.1518.140".into());
        CreateCoreWebView2EnvironmentWithOptions(PCWSTR::null(), &HSTRING::from(crate::dir().join("web").as_os_str()), &ICoreWebView2EnvironmentOptions::from(o), &CreateCoreWebView2EnvironmentCompletedHandler::create(Box::new(move |err, env| {
            let ok = err.and_then(|_| env.ok_or(wf::E_POINTER.into())).and_then(|env| { ENV.set(Some(env.clone())); window(env) });
            if ok.is_err() { no_web(kind, gen); }
            Ok(())
        })))
    }
}
fn text(f: impl FnOnce(*mut PWSTR) -> Res<()>) -> Res<String> { let mut s = PWSTR::null(); f(&mut s)?; Ok(take_pwstr(s)) }

fn set_up(kind: Kind, gen: u32, env: ICoreWebView2Environment, ctl: ICoreWebView2Controller) -> Res<()> {
    unsafe {
        let web = ctl.CoreWebView2()?;
        let s = web.Settings()?;
        s.SetAreDevToolsEnabled(false)?;
        s.SetAreDefaultContextMenusEnabled(false)?;
        s.SetIsStatusBarEnabled(false)?;
        s.SetIsZoomControlEnabled(false)?;
        if let Ok(s) = s.cast::<ICoreWebView2Settings3>() { s.SetAreBrowserAcceleratorKeysEnabled(false)?; }
        if let Ok(s) = s.cast::<ICoreWebView2Settings4>() { s.SetIsGeneralAutofillEnabled(false)?; s.SetIsPasswordAutosaveEnabled(false)?; }
        if let Ok(s) = s.cast::<ICoreWebView2Settings8>() { s.SetIsReputationCheckingRequired(false)?; } // only the app's own pages are ever shown
        if let Ok(s) = s.cast::<ICoreWebView2Settings9>() { s.SetIsNonClientRegionSupportEnabled(true)?; } // the bigger view is dragged by its top
        if let Ok(w) = web.cast::<ICoreWebView2_13>() { w.Profile()?.SetPreferredColorScheme(if win::dark() { COREWEBVIEW2_PREFERRED_COLOR_SCHEME_DARK } else { COREWEBVIEW2_PREFERRED_COLOR_SCHEME_LIGHT })?; }
        if let Ok(c) = ctl.cast::<ICoreWebView2Controller2>() { let b = ground(); c.SetDefaultBackgroundColor(COREWEBVIEW2_COLOR { A: 255, R: (b >> 16) as u8, G: (b >> 8) as u8, B: b as u8 })?; }
        let mut t = 0;
        // the pages come out of this program; nothing is fetched from anywhere
        web.AddWebResourceRequestedFilter(windows::core::w!("*"), COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL)?;
        web.add_WebResourceRequested(&WebResourceRequestedEventHandler::create(Box::new(move |_, a| {
            let Some(a) = a else { return Ok(()) };
            let r = a.Request()?;
            let uri = text(|s| r.Uri(s))?;
            if uri.starts_with("data:") || uri.starts_with("blob:") { return Ok(()); }
            let file = file(&uri);
            let (code, (mime, body)) = (if file.is_some() { 200 } else { 404 }, file.unwrap_or(("text/plain", "")));
            let head = HSTRING::from(format!("Content-Type: {mime}; charset=utf-8\r\nCache-Control: no-store"));
            a.SetResponse(&env.CreateWebResourceResponse(SHCreateMemStream(Some(body.as_bytes())).as_ref(), code, windows::core::w!("OK"), &head)?)
        })), &mut t)?;
        web.add_NavigationStarting(&NavigationStartingEventHandler::create(Box::new(|_, a| { if let Some(a) = a { if !text(|s| a.Uri(s))?.starts_with(HOME) { a.SetCancel(true)?; } } Ok(()) })), &mut t)?;
        web.add_NewWindowRequested(&NewWindowRequestedEventHandler::create(Box::new(|_, a| a.map_or(Ok(()), |a| a.SetHandled(true)))), &mut t)?;
        web.add_PermissionRequested(&PermissionRequestedEventHandler::create(Box::new(|_, a| a.map_or(Ok(()), |a| a.SetState(COREWEBVIEW2_PERMISSION_STATE_DENY)))), &mut t)?;
        web.add_ProcessFailed(&ProcessFailedEventHandler::create(Box::new(move |_, a| {
            let mut k = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
            if let Some(a) = a { a.ProcessFailedKind(&mut k)?; }
            let whole = k == COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED;
            if whole || k == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED { on_main(move || { if whole { ENV.set(None); } if with(kind, |p| p.gen == gen) { drop_page(kind); } }); } // the next click makes a new one
            Ok(())
        })), &mut t)?;
        web.add_WebMessageReceived(&WebMessageReceivedEventHandler::create(Box::new(move |_, a| {
            let Some(a) = a else { return Ok(()) };
            if !text(|s| a.Source(s))?.starts_with(HOME) { return Ok(()); }
            let Ok(m) = serde_json::from_str::<Value>(&text(|s| a.WebMessageAsJson(s))?) else { return Ok(()) };
            // after this event is over: a menu or a question box can't hold up the web view
            on_main(move || if with(kind, |p| p.gen == gen) { asked(kind, Reply { kind, gen, id: m["id"].as_i64().unwrap_or(0) }, m["ch"].as_str().unwrap_or(""), &m["args"]); });
            Ok(())
        })), &mut t)?;
                web.AddScriptToExecuteOnDocumentCreated(&HSTRING::from(first(kind)), &AddScriptToExecuteOnDocumentCreatedCompletedHandler::create(Box::new(|_, _| Ok(()))))?;
        web.Navigate(&HSTRING::from(home(kind)))?;
        let shown = with(kind, |p| { p.os.ctl = Some(ctl.clone()); p.os.web = Some(web); p.shown });
        fit(kind);
        ctl.SetIsVisible(shown)?;
        if shown { focus(kind); }
        Ok(())
    }
}
/// The page fills its window.
fn fit(kind: Kind) {
    let Some((hwnd, c)) = PAGES.with(|p| { let p = p.try_borrow().ok()?; let p = &p[kind as usize]; Some((p.os.hwnd as HWND, p.os.ctl.clone()?)) }) else { return };
    unsafe { let mut r: RECT = std::mem::zeroed(); GetClientRect(hwnd, &mut r); let _ = c.SetBounds(wf::RECT { left: 0, top: 0, right: r.right, bottom: r.bottom }); }
}

// ---------- the windows ----------
fn kind_of(hwnd: HWND) -> Option<Kind> { PAGES.with(|p| { let p = p.try_borrow().ok()?; [Kind::Chat, Kind::Big].into_iter().find(|k| p[*k as usize].os.hwnd == hwnd as isize) }) }
unsafe extern "system" fn on(hwnd: HWND, msg: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    match msg {
        WM_RUN => { let todo = std::mem::take(&mut *TODO.lock().unwrap()); for f in todo { f(); } }
        WM_PAINT => { // until the page is there
            let mut ps: PAINTSTRUCT = std::mem::zeroed();
            let dc = BeginPaint(hwnd, &mut ps);
            let mut r: RECT = std::mem::zeroed();
            GetClientRect(hwnd, &mut r);
            let rgb = |v: u32| (v >> 16 & 255) | (v & 0xff00) | (v & 255) << 16;
            let b = CreateSolidBrush(rgb(ground()));
            FillRect(dc, &r, b);
            DeleteObject(b);
            let f = CreateFontW(-(13 * GetDpiForWindow(hwnd) as i32 / 96), 0, 0, 0, 400, 0, 0, 0, DEFAULT_CHARSET as _, 0, 0, CLEARTYPE_QUALITY as _, 0, wide("Segoe UI").as_ptr());
            let old = SelectObject(dc, f);
            SetBkMode(dc, TRANSPARENT as _);
            SetTextColor(dc, rgb(0x8b93a1));
            DrawTextW(dc, wide("Opening…").as_ptr(), -1, &mut r, DT_CENTER | DT_VCENTER | DT_SINGLELINE);
            SelectObject(dc, old);
            DeleteObject(f);
            EndPaint(hwnd, &ps);
        }
        WM_ERASEBKGND => return 1,
        WM_SIZE => if let Some(k) = kind_of(hwnd) { fit(k); },
        WM_DPICHANGED => { let r = &*(l as *const RECT); SetWindowPos(hwnd, null_mut(), r.left, r.top, r.right - r.left, r.bottom - r.top, SWP_NOZORDER | SWP_NOACTIVATE); }
        WM_SETFOCUS => if let Some(k) = kind_of(hwnd) { if let Some(c) = with(k, |p| p.os.ctl.clone()) { let _ = c.MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC); } },
        // the chat closes when another program is used; not while its file picker, Chrome's listening window or one of our questions is in front
        WM_ACTIVATE => { if w & 0xffff == 0 { SetTimer(hwnd, T_BLUR, 150, None); } else { KillTimer(hwnd, T_BLUR); PICKING.set(false); } return DefWindowProcW(hwnd, msg, w, l); }
        WM_TIMER if w == T_BLUR => {
            if kind_of(hwnd) != Some(Kind::Chat) { KillTimer(hwnd, T_BLUR); return 0; }
            let mut pid = 0;
            GetWindowThreadProcessId(GetForegroundWindow(), &mut pid);
            if !(PICKING.get() || ask::listening() || pid == GetCurrentProcessId()) { hide(Kind::Chat); }
        }
        WM_TIMER if w == T_DROP => {
            let Some(k) = kind_of(hwnd) else { return 0 };
            expired(k);
        }
        WM_CLOSE => if let Some(k) = kind_of(hwnd) { hide(k); },
        _ => return DefWindowProcW(hwnd, msg, w, l),
    }
    0
}

pub fn start() {
    unsafe {
        let _ = windows::Win32::System::Com::CoInitializeEx(None, windows::Win32::System::Com::COINIT_APARTMENTTHREADED);
        let (class, inst) = (wide("PcmPage"), GetModuleHandleW(null()));
        RegisterClassW(&WNDCLASSW { style: CS_DROPSHADOW, lpfnWndProc: Some(on), hInstance: inst, lpszClassName: class.as_ptr(), hCursor: LoadCursorW(null_mut(), IDC_ARROW), ..std::mem::zeroed() });
        let h = CreateWindowExW(0, class.as_ptr(), null(), 0, 0, 0, 0, 0, HWND_MESSAGE, null_mut(), inst, null());
        HOST.store(h as isize, Ordering::Relaxed);
        PostMessageW(h, WM_RUN, 0, 0); // what came in meanwhile
    }
}
