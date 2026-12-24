//! page.rs on the Mac: panels that can be typed in, with the Mac's own web view (WebKit) in them.
use super::*;
use crate::w32::{self, activate, frame, mtm, place_of, HWND};
use block2::DynBlock;
use objc2::{define_class, msg_send, rc::Retained, runtime::{ProtocolObject, Sel}, sel, AnyThread, DefinedClass, MainThreadOnly};
use objc2_app_kit::*;
use objc2_foundation::*;
use objc2_web_kit::*;
use std::{sync::atomic::AtomicU32, time::Duration};

pub const HOME: &str = "tracker://tracker.localhost/";
/// What bridge.js expects of the web view, and dragging the bigger view by its top (WebKit has no app-region).
const SHIM: &str = r##"(() => {
  let got = () => {};
  const post = (m) => webkit.messageHandlers.pcm.postMessage(JSON.stringify(m));
  window.chrome = { webview: { postMessage: post, addEventListener: (_, f) => { got = f; }, got: (m) => got({ data: m }) } };
  addEventListener("mousedown", (e) => {
    const t = e.target;
    if (e.button === 0 && t.closest && t.closest("#card.big .bhead, #card.big .rtabs") && !t.closest("button,input,textarea,a,select,.nodrag,.ed")) { e.preventDefault(); post({ id: 0, ch: "drag", args: [] }); }
  });
})();"##;
/// Counts the openings and closings, so a waiting minute knows it was overtaken.
static TURN: [AtomicU32; 2] = [AtomicU32::new(0), AtomicU32::new(0)];

pub fn on_main(f: impl FnOnce() + Send + 'static) { w32::post(f); }
fn later(ms: u32, f: impl FnOnce() + Send + 'static) { std::thread::spawn(move || { std::thread::sleep(Duration::from_millis(ms as u64)); on_main(f); }); }
pub fn start() {}
pub fn end() {}

#[derive(Default, Clone)]
pub struct Os { win: Option<Retained<Panel>>, view: Option<Retained<WKWebView>>, _hand: Option<Retained<Hand>> }
impl Os {
    pub fn alive(&self) -> bool { self.win.is_some() }
    pub fn handle(&self) -> HWND { std::ptr::null_mut() } // a menu opens at the pointer
    pub fn send(&self, m: &str) { if let Some(v) = &self.view { unsafe { v.evaluateJavaScript_completionHandler(&NSString::from_str(&format!("window.chrome.webview.got({m})")), None); } } }
    pub fn hide(&self, kind: Kind, ms: u32) { if let Some(w) = &self.win { w.orderOut(None); layers(); rest(kind, ms); } }
    pub fn close(&self) {
        if let Some(v) = &self.view {
            unsafe {
                v.stopLoading();
                v.setNavigationDelegate(None);
                v.setUIDelegate(None);
                v.configuration().userContentController().removeAllUserScripts();
                v.configuration().userContentController().removeScriptMessageHandlerForName(ns_string!("pcm"));
            }
            v.removeFromSuperview();
        }
        if let Some(w) = &self.win { w.orderOut(None); w.close(); layers(); }
    }
    pub fn focus(&self) { if let (Some(w), Some(v)) = (&self.win, &self.view) { w.makeKeyAndOrderFront(None); w.makeFirstResponder(Some(v)); } }
    pub fn rect(&self) -> Option<RECT> { self.win.as_ref().map(|w| place_of(w.frame())) }
}
/// The strip and Ranky step under an open window they would cover.
fn layers() {
    let open: Vec<NSRect> = [Kind::Chat, Kind::Big].into_iter().filter_map(|k| with(k, |p| p.os.win.clone())).filter(|w| w.isVisible()).map(|w| w.frame()).collect();
    w32::under(&open);
}
fn rest(kind: Kind, ms: u32) {
    let turn = TURN[kind as usize].fetch_add(1, Ordering::Relaxed) + 1;
    later(ms, move || if TURN[kind as usize].load(Ordering::Relaxed) == turn && !expired(kind) { rest(kind, ms); });
}

pub fn show(kind: Kind) {
    TURN[kind as usize].fetch_add(1, Ordering::Relaxed);
    if !with(kind, |p| p.os.alive()) {
        let gen = with(kind, |p| p.gen);
        let os = make(kind, gen);
        with(kind, |p| p.os = os);
    }
    let mut r = spot(kind);
    if win::hidden() && std::env::var("PCM_HIDDEN").is_ok_and(|v| v != "here") { r.left -= 30_000; r.right -= 30_000; } // tests: off every screen
    let w = with(kind, |p| { p.shown = true; p.os.win.clone() });
    if let Some(w) = w { w.setFrame_display(frame(&r), true); w.orderFrontRegardless(); layers(); w.orderFrontRegardless(); }
    focus(kind);
}
fn make(kind: Kind, gen: u32) -> Os {
    let m = mtm();
    let r = NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(340.0, 540.0));
    let win = Panel::alloc(m).set_ivars(Looks { kind, pressed: Cell::new((NSPoint::ZERO, NSPoint::ZERO)), held: Cell::new(false) });
    let win: Retained<Panel> = unsafe { msg_send![super(win), initWithContentRect: r, styleMask: NSWindowStyleMask::Borderless | NSWindowStyleMask::NonactivatingPanel, backing: NSBackingStoreType::Buffered, defer: false] };
    unsafe { win.setReleasedWhenClosed(false); }
    win.setTitle(&NSString::from_str(title(kind)));
    win.setOpaque(false);
    win.setBackgroundColor(Some(&NSColor::clearColor()));
    win.setHasShadow(true);
    win.setHidesOnDeactivate(false);
    win.setLevel(NSFloatingWindowLevel); // above other programs, below the Mac's own questions and the file window
    win.setCollectionBehavior(NSWindowCollectionBehavior::CanJoinAllSpaces | NSWindowCollectionBehavior::FullScreenAuxiliary | NSWindowCollectionBehavior::IgnoresCycle);
    let all = NSAutoresizingMaskOptions::ViewWidthSizable | NSAutoresizingMaskOptions::ViewHeightSizable;
    let back = NSView::initWithFrame(NSView::alloc(m), r);
    back.setWantsLayer(true);
    if let Some(l) = back.layer() {
        let g = ground();
        let part = |n: u32| (g >> n & 255) as f64 / 255.0;
        l.setMasksToBounds(true);
        let c = NSColor::colorWithSRGBRed_green_blue_alpha(part(16), part(8), part(0), 1.0).CGColor();
        unsafe { let _: () = msg_send![&*l, setCornerRadius: 8.0f64]; let _: () = msg_send![&*l, setBackgroundColor: &*c]; }
    }
    win.setContentView(Some(&back));

    let hand = Hand::alloc(m).set_ivars((kind, gen));
    let hand: Retained<Hand> = unsafe { msg_send![super(hand), init] };
    let view = unsafe {
        let c = WKWebViewConfiguration::new(m);
        c.setURLSchemeHandler_forURLScheme(Some(ProtocolObject::from_ref(&*hand)), ns_string!("tracker"));
        let u = c.userContentController();
        u.addScriptMessageHandler_name(ProtocolObject::from_ref(&*hand), ns_string!("pcm"));
        u.addUserScript(&WKUserScript::initWithSource_injectionTime_forMainFrameOnly(WKUserScript::alloc(m), &NSString::from_str(&format!("{SHIM}\n{}", first(kind))), WKUserScriptInjectionTime::AtDocumentStart, true));
        let v = WKWebView::initWithFrame_configuration(WKWebView::alloc(m), r, &c);
        v.setNavigationDelegate(Some(ProtocolObject::from_ref(&*hand)));
        v.setUIDelegate(Some(ProtocolObject::from_ref(&*hand)));
        v.setAutoresizingMask(all);
        let _: () = msg_send![&*v, setValue: &*NSNumber::new_bool(false), forKey: ns_string!("drawsBackground")]; // no white flash before the page is there
        if let Some(u) = NSURL::URLWithString(&NSString::from_str(&home(kind))) { v.loadRequest(&NSURLRequest::requestWithURL(&u)); }
        v
    };
    back.addSubview(&view);
    Os { win: Some(win), view: Some(view), _hand: Some(hand) }
}

// ---------- the window ----------
/// Where the pointer and the window were when the button went down; `held` once the page says it is a drag.
pub struct Looks { kind: Kind, pressed: Cell<(NSPoint, NSPoint)>, held: Cell<bool> }
define_class!(
    #[unsafe(super(NSPanel))]
    #[thread_kind = MainThreadOnly]
    #[name = "PcmLightPage"]
    #[ivars = Looks]
    pub struct Panel;
    impl Panel {
        #[unsafe(method(canBecomeKeyWindow))]
        fn can_type(&self) -> bool { true } // a window without a title bar can't be typed in otherwise
        #[unsafe(method(sendEvent:))]
        fn event(&self, e: &NSEvent) {
            let (i, t) = (self.ivars(), e.r#type());
            if t == NSEventType::LeftMouseDown { i.pressed.set((NSEvent::mouseLocation(), self.frame().origin)); i.held.set(false); }
            if t == NSEventType::LeftMouseUp && i.held.replace(false) { layers(); self.orderFrontRegardless(); }
            if t == NSEventType::LeftMouseDragged && i.held.get() {
                let (now, (from, at)) = (NSEvent::mouseLocation(), i.pressed.get());
                self.setFrameOrigin(NSPoint::new(at.x + now.x - from.x, at.y + now.y - from.y));
                return;
            }
            unsafe { let _: () = msg_send![super(self), sendEvent: e]; }
        }
        /// Copy, paste and the like come from a program's Edit menu; this one has no menus.
        #[unsafe(method(performKeyEquivalent:))]
        fn keys(&self, e: &NSEvent) -> bool {
            let held = e.modifierFlags() & (NSEventModifierFlags::Command | NSEventModifierFlags::Control | NSEventModifierFlags::Option | NSEventModifierFlags::Shift);
            let key = e.charactersIgnoringModifiers().map(|s| s.to_string().to_lowercase()).unwrap_or_default();
            let what: Option<Sel> = match (key.as_str(), held) {
                ("c", NSEventModifierFlags::Command) => Some(sel!(copy:)),
                ("v", NSEventModifierFlags::Command) => Some(sel!(paste:)),
                ("x", NSEventModifierFlags::Command) => Some(sel!(cut:)),
                ("a", NSEventModifierFlags::Command) => Some(sel!(selectAll:)),
                ("z", NSEventModifierFlags::Command) => Some(sel!(undo:)),
                ("z", h) if h == NSEventModifierFlags::Command | NSEventModifierFlags::Shift => Some(sel!(redo:)),
                _ => None,
            };
            if let Some(s) = what { if unsafe { NSApplication::sharedApplication(mtm()).sendAction_to_from(s, None, Some(self)) } { return true.into(); } }
            unsafe { msg_send![super(self), performKeyEquivalent: e] }
        }
        #[unsafe(method(becomeKeyWindow))]
        fn came(&self) { unsafe { let _: () = msg_send![super(self), becomeKeyWindow]; } PICKING.set(false); }
        /// The chat closes when another program is used.
        #[unsafe(method(resignKeyWindow))]
        fn left(&self) {
            unsafe { let _: () = msg_send![super(self), resignKeyWindow]; }
            if self.ivars().kind == Kind::Chat { later(150, left); }
        }
    }
);
/// Not while its file window, Chrome's listening window or one of our questions is in front.
fn left() {
    if PICKING.get() || ask::listening() || NSApplication::sharedApplication(mtm()).keyWindow().is_some() { return; }
    hide(Kind::Chat);
}

// ---------- the web view asks ----------
define_class!(
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "PcmLightPageHand"]
    #[ivars = (Kind, u32)]
    pub struct Hand;
    unsafe impl NSObjectProtocol for Hand {}
    unsafe impl WKURLSchemeHandler for Hand {
        #[unsafe(method(webView:startURLSchemeTask:))]
        unsafe fn fetch(&self, _: &WKWebView, t: &ProtocolObject<dyn WKURLSchemeTask>) {
            let Some(u) = t.request().URL() else { return };
            let f = u.absoluteString().and_then(|s| file(&s.to_string()));
            let Some((mime, body)) = f else { t.didFailWithError(&NSError::errorWithDomain_code_userInfo(NSURLErrorDomain, NSURLErrorFileDoesNotExist, None)); return };
            t.didReceiveResponse(&NSURLResponse::initWithURL_MIMEType_expectedContentLength_textEncodingName(NSURLResponse::alloc(), &u, Some(&NSString::from_str(mime)), body.len() as isize, Some(ns_string!("utf-8"))));
            t.didReceiveData(&NSData::with_bytes(body.as_bytes()));
            t.didFinish();
        }
        #[unsafe(method(webView:stopURLSchemeTask:))]
        unsafe fn unfetch(&self, _: &WKWebView, _: &ProtocolObject<dyn WKURLSchemeTask>) {}
    }
    unsafe impl WKScriptMessageHandler for Hand {
        #[unsafe(method(userContentController:didReceiveScriptMessage:))]
        unsafe fn told(&self, _: &WKUserContentController, m: &WKScriptMessage) {
            let (kind, gen) = *self.ivars();
            let Ok(s) = m.body().downcast::<NSString>() else { return };
            let Ok(m) = serde_json::from_str::<Value>(&s.to_string()) else { return };
            if m["ch"] == "drag" {
                if let Some(w) = with(kind, |p| p.os.win.clone()) { w.ivars().held.set(NSEvent::pressedMouseButtons() & 1 != 0); }
                return;
            }
            // after this event is over: a menu or a question box can't hold up the web view
            on_main(move || if with(kind, |p| p.gen == gen) { asked(kind, Reply { kind, gen, id: m["id"].as_i64().unwrap_or(0) }, m["ch"].as_str().unwrap_or(""), &m["args"]); });
        }
    }
    unsafe impl WKNavigationDelegate for Hand {
        #[unsafe(method(webView:decidePolicyForNavigationAction:decisionHandler:))]
        unsafe fn goes(&self, _: &WKWebView, a: &WKNavigationAction, say: &DynBlock<dyn Fn(WKNavigationActionPolicy)>) {
            let own = a.request().URL().and_then(|u| u.absoluteString()).is_some_and(|u| u.to_string().starts_with(HOME));
            say.call((if own { WKNavigationActionPolicy::Allow } else { WKNavigationActionPolicy::Cancel },));
        }
        #[unsafe(method(webViewWebContentProcessDidTerminate:))]
        unsafe fn died(&self, _: &WKWebView) { let (kind, gen) = *self.ivars(); on_main(move || if with(kind, |p| p.gen == gen) { drop_page(kind); }); } // the next click makes a new one
    }
    unsafe impl WKUIDelegate for Hand {
        #[unsafe(method(webView:runOpenPanelWithParameters:initiatedByFrame:completionHandler:))]
        unsafe fn files(&self, _: &WKWebView, how: &WKOpenPanelParameters, _: &WKFrameInfo, done: &DynBlock<dyn Fn(*mut NSArray<NSURL>)>) {
            PICKING.set(true);
            activate();
            let p = NSOpenPanel::openPanel(mtm());
            p.setCanChooseFiles(true);
            p.setAllowsMultipleSelection(how.allowsMultipleSelection());
            let got = (p.runModal() == NSModalResponseOK).then(|| p.URLs());
            done.call((got.as_ref().map_or(std::ptr::null_mut(), |a| Retained::as_ptr(a) as *mut _),));
            PICKING.set(false);
            focus(self.ivars().0);
        }
    }
);
