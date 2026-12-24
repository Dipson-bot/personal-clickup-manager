//! The Mac's side of w32.rs: see-through panels that never take the keyboard, menus, words, the icon in the menu bar.
use super::{changed, mouse, tray_clicked, Item, Line, Screen, Text, Tray, RECT, WM_LBUTTONDOWN, WM_LBUTTONUP, WM_MOUSELEAVE, WM_MOUSEMOVE, WM_RBUTTONUP};
use block2::RcBlock;
use objc2::{define_class, msg_send, rc::Retained, runtime::AnyObject, sel, AnyThread, DefinedClass, MainThreadMarker, MainThreadOnly};
use objc2_app_kit::*;
use objc2_core_foundation::{kCFRunLoopCommonModes, CFRunLoop};
use objc2_foundation::*;
use resvg::tiny_skia::Pixmap;
use std::{cell::{Cell, OnceCell, RefCell}, path::Path, ptr::{null_mut, NonNull}, sync::OnceLock};

pub fn mtm() -> MainThreadMarker { MainThreadMarker::new().expect("windows live on the first thread") }
pub fn is_main() -> bool { MainThreadMarker::new().is_some() }

/// Pixels per point: the sharpest screen's. The system shrinks the pictures on the others.
pub fn scale() -> f32 {
    static S: OnceLock<f32> = OnceLock::new();
    *S.get_or_init(|| NSScreen::screens(mtm()).iter().map(|s| s.backingScaleFactor() as f32).fold(1.0, f32::max))
}
/// The Mac counts from the first screen's bottom left; Ranky from its top left.
fn top() -> f64 { NSScreen::screens(mtm()).iter().next().map_or(0.0, |s| s.frame().size.height) }
fn px(v: f64) -> i32 { (v * scale() as f64).round() as i32 }
fn pt(v: i32) -> f64 { v as f64 / scale() as f64 }
/// A place in Ranky's pixels as the Mac counts it, and back.
pub fn frame(r: &RECT) -> NSRect { NSRect::new(NSPoint::new(pt(r.left), top() - pt(r.bottom)), NSSize::new(pt(r.right - r.left), pt(r.bottom - r.top))) }
pub fn place_of(r: NSRect) -> RECT { let t = top(); RECT { left: px(r.origin.x), top: px(t - r.origin.y - r.size.height), right: px(r.origin.x + r.size.width), bottom: px(t - r.origin.y) } }
/// Comes to the front. The newer activate() isn't there before macOS 14, and calling it would end the program.
#[allow(deprecated)]
pub fn activate() { NSApplication::sharedApplication(mtm()).activateIgnoringOtherApps(true); }
pub fn pointer() -> (i32, i32) { let p = NSEvent::mouseLocation(); (px(p.x), px(top() - p.y)) }
pub fn screens() -> Vec<Screen> {
    NSScreen::screens(mtm()).iter().enumerate().map(|(i, s)| Screen { name: s.localizedName().to_string(), all: place_of(s.frame()), work: place_of(s.visibleFrame()), main: i == 0 }).collect()
}

// ---------- the thread of the windows ----------
/// From any thread. Goes on while a menu or a question is open.
pub fn post(f: impl FnOnce() + Send + 'static) {
    let f = Cell::new(Some(f));
    let b = RcBlock::new(move || if let Some(f) = f.take() { f(); });
    let Some(main) = CFRunLoop::main() else { return };
    unsafe { main.perform_block(kCFRunLoopCommonModes.map(|m| m.as_ref()), Some(&b)); }
    main.wake_up();
}
pub fn run() {
    let app = NSApplication::sharedApplication(mtm());
    app.setActivationPolicy(NSApplicationActivationPolicy::Accessory); // no icon in the Dock
    // else the Mac slows his timers down: he has no window it calls a real one
    let awake = NSProcessInfo::processInfo().beginActivityWithOptions_reason(NSActivityOptions::UserInitiatedAllowingIdleSystemSleep, ns_string!("The task timer is on the screen"));
    let b = RcBlock::new(|_: NonNull<NSNotification>| changed());
    let seen = unsafe { NSNotificationCenter::defaultCenter().addObserverForName_object_queue_usingBlock(Some(NSApplicationDidChangeScreenParametersNotification), None, None, &b) };
    app.run();
    drop((awake, seen));
}
pub struct Timer(Retained<NSTimer>);
impl Timer {
    pub fn new(ms: u32, f: impl Fn() + 'static) -> Self {
        let b = RcBlock::new(move |_: NonNull<NSTimer>| f());
        unsafe {
            let t = NSTimer::timerWithTimeInterval_repeats_block(ms as f64 / 1000.0, true, &b);
            NSRunLoop::currentRunLoop().addTimer_forMode(&t, NSRunLoopCommonModes);
            Timer(t)
        }
    }
}
impl Drop for Timer { fn drop(&mut self) { self.0.invalidate(); } }

// ---------- windows ----------
struct Ivars { id: usize, image: RefCell<Option<Retained<NSImage>>> }
define_class!(
    #[unsafe(super(NSView))]
    #[thread_kind = MainThreadOnly]
    #[name = "PcmLightView"]
    #[ivars = Ivars]
    struct View;
    impl View {
        #[unsafe(method(drawRect:))]
        fn draw(&self, _: NSRect) {
            let r = self.bounds();
            NSColor::clearColor().set();
            NSRectFill(r);
            if let Some(i) = &*self.ivars().image.borrow() { i.drawInRect(r); }
        }
        #[unsafe(method(acceptsFirstMouse:))]
        fn first(&self, _: Option<&NSEvent>) -> bool { true }
        #[unsafe(method(mouseDown:))]
        fn down(&self, _: &NSEvent) { self.pointer(WM_LBUTTONDOWN); }
        #[unsafe(method(mouseUp:))]
        fn up(&self, _: &NSEvent) { self.pointer(WM_LBUTTONUP); }
        #[unsafe(method(mouseDragged:))]
        fn dragged(&self, _: &NSEvent) { self.pointer(WM_MOUSEMOVE); }
        #[unsafe(method(mouseMoved:))]
        fn moved(&self, _: &NSEvent) { self.pointer(WM_MOUSEMOVE); }
        #[unsafe(method(mouseEntered:))]
        fn entered(&self, _: &NSEvent) { NSCursor::pointingHandCursor().set(); }
        #[unsafe(method(mouseExited:))]
        fn exited(&self, _: &NSEvent) { NSCursor::arrowCursor().set(); self.pointer(WM_MOUSELEAVE); }
        #[unsafe(method(rightMouseUp:))]
        fn right_up(&self, _: &NSEvent) { self.pointer(WM_RBUTTONUP); }
        #[unsafe(method(rightMouseDown:))]
        fn right_down(&self, _: &NSEvent) {}
        #[unsafe(method(viewDidChangeEffectiveAppearance))]
        fn look(&self) { post(changed); }
    }
);
impl View { fn pointer(&self, msg: u32) { let (x, y) = pointer(); mouse(self.ivars().id, msg, x, y); } }

pub struct Native { win: Retained<NSPanel>, view: Retained<View>, up: Cell<bool> }
impl Native {
    pub fn new(id: usize, title: &str) -> Self {
        let m = mtm();
        let r = NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(10.0, 10.0));
        let win = NSPanel::initWithContentRect_styleMask_backing_defer(NSPanel::alloc(m), r, NSWindowStyleMask::Borderless | NSWindowStyleMask::NonactivatingPanel, NSBackingStoreType::Buffered, false);
        let view = View::alloc(m).set_ivars(Ivars { id, image: RefCell::new(None) });
        let view: Retained<View> = unsafe { msg_send![super(view), initWithFrame: r] };
        unsafe {
            win.setReleasedWhenClosed(false);
            let area = NSTrackingArea::initWithRect_options_owner_userInfo(NSTrackingArea::alloc(), r, NSTrackingAreaOptions::MouseMoved | NSTrackingAreaOptions::MouseEnteredAndExited | NSTrackingAreaOptions::ActiveAlways | NSTrackingAreaOptions::InVisibleRect, Some(&view), None);
            view.addTrackingArea(&area);
        }
        win.setTitle(&NSString::from_str(title));
        win.setOpaque(false);
        win.setBackgroundColor(Some(&NSColor::clearColor()));
        win.setHasShadow(false);
        win.setHidesOnDeactivate(false);
        win.setLevel(NSStatusWindowLevel);
        win.setCollectionBehavior(NSWindowCollectionBehavior::CanJoinAllSpaces | NSWindowCollectionBehavior::Stationary | NSWindowCollectionBehavior::FullScreenAuxiliary | NSWindowCollectionBehavior::IgnoresCycle);
        win.setContentView(Some(&view));
        Native { win, view, up: Cell::new(false) }
    }
    fn frame(&self, x: i32, y: i32, size: NSSize) { self.win.setFrame_display(NSRect::new(NSPoint::new(pt(x), top() - pt(y) - size.height), size), false); }
    pub fn place(&self, x: i32, y: i32) { self.frame(x, y, self.win.frame().size); }
    pub fn picture(&self, p: &Pixmap, x: i32, y: i32, see: u8) {
        let Some(rep) = bitmap(p) else { return };
        let size = NSSize::new(pt(p.width() as i32), pt(p.height() as i32));
        rep.setSize(size);
        let i = NSImage::initWithSize(NSImage::alloc(), size);
        i.addRepresentation(&rep);
        *self.view.ivars().image.borrow_mut() = Some(i);
        self.win.setAlphaValue(see as f64 / 255.0);
        self.frame(x, y, size);
        self.view.setNeedsDisplay(true);
    }
    pub fn show(&self, on: bool) { self.up.set(on); if on { self.win.orderFrontRegardless(); } else { self.win.orderOut(None); } }
    pub fn front(&self) { if self.up.get() && self.win.level() == NSStatusWindowLevel { self.win.orderFrontRegardless(); } }
    /// Under the chat or the bigger view where it would lie over one of them (these places), else above everything.
    pub fn under(&self, open: &[NSRect]) {
        let (a, over) = (self.win.frame(), |a: &NSRect, b: &NSRect| a.origin.x < b.origin.x + b.size.width && b.origin.x < a.origin.x + a.size.width && a.origin.y < b.origin.y + b.size.height && b.origin.y < a.origin.y + a.size.height);
        let l = if open.iter().any(|b| over(&a, b)) { NSFloatingWindowLevel } else { NSStatusWindowLevel };
        if self.win.level() != l { self.win.setLevel(l); }
    }
    pub fn close(self) { self.win.orderOut(None); self.win.close(); }
}
/// The same bytes as a picture of the Mac's (red, green, blue, then how solid; colours already times that).
fn bitmap(p: &Pixmap) -> Option<Retained<NSBitmapImageRep>> {
    let (w, h) = (p.width() as isize, p.height() as isize);
    unsafe {
        let r = NSBitmapImageRep::initWithBitmapDataPlanes_pixelsWide_pixelsHigh_bitsPerSample_samplesPerPixel_hasAlpha_isPlanar_colorSpaceName_bytesPerRow_bitsPerPixel(NSBitmapImageRep::alloc(), null_mut(), w, h, 8, 4, true, false, NSDeviceRGBColorSpace, w * 4, 32)?;
        std::ptr::copy_nonoverlapping(p.data().as_ptr(), r.bitmapData(), p.data().len());
        Some(r)
    }
}

// ---------- words ----------
fn styled(s: &str, size: f32, bold: bool, c: u32, side: Line, wrap: bool) -> Retained<NSAttributedString> {
    let font = NSFont::systemFontOfSize_weight(size as f64, unsafe { if bold { NSFontWeightSemibold } else { NSFontWeightRegular } });
    let part = |n: u32| (c >> n & 255) as f64 / 255.0;
    let color = NSColor::colorWithDeviceRed_green_blue_alpha(part(16), part(8), part(0), 1.0);
    let para = NSMutableParagraphStyle::new();
    para.setAlignment(match side { Line::Left => NSTextAlignment::Left, Line::Mid => NSTextAlignment::Center, Line::Right => NSTextAlignment::Right });
    para.setLineBreakMode(if wrap { NSLineBreakMode::ByWordWrapping } else { NSLineBreakMode::ByTruncatingTail });
    unsafe {
        let names: [&NSString; 3] = [NSFontAttributeName, NSForegroundColorAttributeName, NSParagraphStyleAttributeName];
        let values: [&AnyObject; 3] = [&font, &color, &para];
        NSAttributedString::initWithString_attributes(NSAttributedString::alloc(), &NSString::from_str(s), Some(&NSDictionary::from_slices(&names, &values)))
    }
}
const HOW: NSStringDrawingOptions = NSStringDrawingOptions(NSStringDrawingOptions::UsesLineFragmentOrigin.0 | NSStringDrawingOptions::TruncatesLastVisibleLine.0);
pub fn measure(s: &str, size: f32, bold: bool, wide: Option<f32>) -> (f32, f32) {
    let r = styled(s, size, bold, 0, Line::Left, wide.is_some()).boundingRectWithSize_options_context(NSSize::new(wide.unwrap_or(100_000.0) as f64, 100_000.0), NSStringDrawingOptions::UsesLineFragmentOrigin, None);
    (r.size.width as f32, r.size.height.ceil() as f32)
}
pub fn words(p: &mut Pixmap, all: &[Text]) {
    let Some(rep) = bitmap(p) else { return };
    let Some(ctx) = NSGraphicsContext::graphicsContextWithBitmapImageRep(&rep) else { return };
    NSGraphicsContext::saveGraphicsState_class();
    NSGraphicsContext::setCurrentContext(Some(&ctx));
    for t in all {
        let a = styled(t.s, t.px, t.bold, t.c, t.side, t.wrap);
        let high = if t.wrap { t.h as f64 } else { a.size().height };
        let above = t.y as f64 + if t.wrap { 0.0 } else { (t.h as f64 - high) / 2.0 };
        a.drawWithRect_options_context(NSRect::new(NSPoint::new(t.x as f64, p.height() as f64 - above - high), NSSize::new(t.w as f64, high)), HOW, None);
    }
    ctx.flushGraphics();
    NSGraphicsContext::restoreGraphicsState_class();
    unsafe { std::ptr::copy_nonoverlapping(rep.bitmapData() as *const u8, p.data_mut().as_mut_ptr(), p.data().len()); }
}

// ---------- menus and the icon in the menu bar ----------
thread_local! {
    static PICKED: Cell<usize> = const { Cell::new(0) };
    static HAND: OnceCell<Retained<Hand>> = const { OnceCell::new() };
    static ICON: OnceCell<Retained<NSStatusItem>> = const { OnceCell::new() };
}
define_class!(
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "PcmLightHand"]
    struct Hand;
    unsafe impl NSObjectProtocol for Hand {}
    impl Hand {
        #[unsafe(method(pick:))]
        fn pick(&self, i: &NSMenuItem) { PICKED.set(i.tag() as usize); }
        #[unsafe(method(icon:))]
        fn icon(&self, _: Option<&AnyObject>) {
            let e = NSApplication::sharedApplication(self.mtm()).currentEvent();
            tray_clicked(e.is_some_and(|e| e.r#type() == NSEventType::RightMouseUp || e.modifierFlags().contains(NSEventModifierFlags::Control)));
        }
    }
);
fn hand() -> Retained<Hand> { HAND.with(|h| h.get_or_init(|| { let h = Hand::alloc(mtm()).set_ivars(()); unsafe { msg_send![super(h), init] } }).clone()) }
fn menu(items: &[Item]) -> Retained<NSMenu> {
    let m = NSMenu::new(mtm());
    m.setAutoenablesItems(false);
    for i in items {
        if i.line { m.addItem(&NSMenuItem::separatorItem(mtm())); continue; }
        let n = unsafe { NSMenuItem::initWithTitle_action_keyEquivalent(NSMenuItem::alloc(mtm()), &NSString::from_str(&i.name), i.sub.is_none().then_some(sel!(pick:)), ns_string!("")) };
        n.setTag(i.id as isize);
        n.setEnabled(!i.grey);
        if i.on { n.setState(NSControlStateValueOn); }
        match &i.sub { Some(s) => n.setSubmenu(Some(&menu(s))), None => unsafe { n.setTarget(Some(&hand())) } }
        m.addItem(&n);
    }
    m
}
pub fn popup(items: &[Item], x: i32, y: i32) -> usize {
    PICKED.set(0);
    menu(items).popUpMenuPositioningItem_atLocation_inView(None, NSPoint::new(pt(x), top() - pt(y)), None);
    PICKED.replace(0)
}
pub fn tray(t: &Tray, _: fn() -> Vec<Item>, _: fn(usize)) {
    let i = ICON.with(|i| i.get_or_init(|| {
        let i = NSStatusBar::systemStatusBar().statusItemWithLength(NSVariableStatusItemLength);
        if let Some(b) = i.button(mtm()) {
            let ico = include_bytes!("../icons/icon.ico"); // one picture, a PNG after the 22-byte head
            if let Some(p) = NSImage::initWithData(NSImage::alloc(), &NSData::with_bytes(&ico[22..])) { p.setSize(NSSize::new(18.0, 18.0)); b.setImage(Some(&p)); }
            b.setImagePosition(NSCellImagePosition::ImageLeft);
            unsafe { b.setTarget(Some(&hand())); b.setAction(Some(sel!(icon:))); }
            b.sendActionOn(NSEventMask::LeftMouseUp | NSEventMask::RightMouseUp);
        }
        i
    }).clone());
    if let Some(b) = i.button(mtm()) { b.setTitle(&NSString::from_str(&t.short)); b.setToolTip(Some(&NSString::from_str(&t.tip))); }
}

// ---------- asking ----------
pub fn boxed(text: &str, question: bool) -> bool {
    let text = text.to_string();
    super::on_main(move || {
        activate();
        let a = NSAlert::new(mtm());
        a.setMessageText(ns_string!("ClickUp Tracker"));
        a.setInformativeText(&NSString::from_str(&text));
        if !question { a.addButtonWithTitle(ns_string!("OK")); a.runModal(); return false; }
        // the first one is what Enter presses: never the yes
        a.addButtonWithTitle(ns_string!("No"));
        a.addButtonWithTitle(ns_string!("Yes"));
        a.runModal() == NSAlertSecondButtonReturn
    }).unwrap_or(false)
}
pub fn pick_folder(title: &str, at: &Path) -> Option<String> {
    let (title, at) = (title.to_string(), at.ancestors().find(|a| a.is_dir()).map(|a| a.to_string_lossy().into_owned()));
    super::on_main(move || {
        activate();
        let p = NSOpenPanel::openPanel(mtm());
        p.setCanChooseDirectories(true);
        p.setCanChooseFiles(false);
        p.setCanCreateDirectories(true);
        p.setMessage(Some(&NSString::from_str(&title)));
        if let Some(a) = at { p.setDirectoryURL(Some(&NSURL::fileURLWithPath(&NSString::from_str(&a)))); }
        if p.runModal() != NSModalResponseOK { return None; }
        p.URL()?.path().map(|p| p.to_string())
    }).flatten()
}
pub fn dark() -> bool { NSUserDefaults::standardUserDefaults().stringForKey(ns_string!("AppleInterfaceStyle")).is_some_and(|s| s.to_string() == "Dark") }
/// To the Bin, or not at all.
pub fn to_bin(p: &Path) -> bool {
    let u = NSURL::fileURLWithPath(&NSString::from_str(&p.to_string_lossy()));
    NSFileManager::defaultManager().trashItemAtURL_resultingItemURL_error(&u, None).is_ok() && !p.exists()
}
/// Seconds since the last key or movement.
pub fn idle_secs() -> u32 {
    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" { fn CGEventSourceSecondsSinceLastEventType(state: i32, kind: u32) -> f64; }
    unsafe { CGEventSourceSecondsSinceLastEventType(0, u32::MAX) as u32 } // this login's events, of any kind
}
