//! Linux's side of w32.rs, with GTK: see-through windows the desktop leaves alone, menus, words, the icon by the clock.
use super::{changed, mouse, Item, Line, Screen, Text, Tray, RECT, WM_LBUTTONDOWN, WM_LBUTTONUP, WM_MOUSELEAVE, WM_MOUSEMOVE, WM_RBUTTONUP};
use gtk::{cairo, gdk, gio, glib, pango, prelude::*};
use resvg::tiny_skia::Pixmap;
use std::{cell::{Cell, RefCell}, ffi::{c_char, c_int, c_void, CString}, path::Path, rc::Rc, time::{Duration, Instant}};

/// Before anything else here. A Wayland window can't choose its place or stay in front: X11's can, also inside Wayland.
fn init() {
    thread_local! { static DONE: Cell<bool> = const { Cell::new(false) }; }
    if DONE.replace(true) { return; }
    gdk::set_allowed_backends("x11");
    if gtk::init().is_err() { eprintln!("ClickUp Tracker needs a desktop (X11 or XWayland)."); std::process::exit(1); }
    if let Some(s) = gdk::Screen::default() { s.connect_monitors_changed(|_| changed()); s.connect_size_changed(|_| changed()); }
}
pub fn is_main() -> bool { gtk::is_initialized_main_thread() }
fn display() -> gdk::Display { init(); gdk::Display::default().expect("a display") }

/// Pixels per point: the sharpest screen's.
pub fn scale() -> f32 { let d = display(); (0..d.n_monitors()).filter_map(|i| d.monitor(i)).map(|m| m.scale_factor()).max().unwrap_or(1).max(1) as f32 }
fn px(v: i32) -> i32 { v * scale() as i32 }
fn pt(v: i32) -> i32 { v.div_euclid(scale() as i32) }
pub fn pointer() -> (i32, i32) { display().default_seat().and_then(|s| s.pointer()).map_or((0, 0), |p| { let (_, x, y) = p.position(); (px(x), px(y)) }) }
pub fn screens() -> Vec<Screen> {
    let d = display();
    let first = d.primary_monitor();
    let rect = |r: gdk::Rectangle| RECT { left: px(r.x()), top: px(r.y()), right: px(r.x() + r.width()), bottom: px(r.y() + r.height()) };
    (0..d.n_monitors()).filter_map(|i| Some((i, d.monitor(i)?))).map(|(i, m)| Screen { name: m.model().map_or(String::new(), |n| n.into()), all: rect(m.geometry()), work: rect(m.workarea()), main: first.as_ref().map_or(i == 0, |f| *f == m) }).collect()
}

// ---------- the thread of the windows ----------
/// From any thread. Goes on while a menu or a question is open.
pub fn post(f: impl FnOnce() + Send + 'static) { glib::idle_add_once(f); }
pub fn run() { init(); gtk::main(); }
pub struct Timer(Cell<Option<glib::SourceId>>);
impl Timer {
    pub fn new(ms: u32, f: impl Fn() + 'static) -> Self { Timer(Cell::new(Some(glib::timeout_add_local(Duration::from_millis(ms as u64), move || { f(); glib::ControlFlow::Continue })))) }
}
impl Drop for Timer { fn drop(&mut self) { if let Some(t) = self.0.take() { t.remove(); } } }

// ---------- windows ----------
pub struct Native { win: gtk::Window, image: Rc<RefCell<Option<cairo::ImageSurface>>>, at: Cell<(i32, i32)> }
impl Native {
    pub fn new(id: usize, title: &str) -> Self {
        init();
        let win = gtk::Window::new(gtk::WindowType::Popup);
        win.set_title(title);
        win.set_app_paintable(true);
        if let Some(v) = gdk::Screen::default().and_then(|s| s.rgba_visual()) { win.set_visual(Some(&v)); }
        win.add_events(gdk::EventMask::BUTTON_PRESS_MASK | gdk::EventMask::BUTTON_RELEASE_MASK | gdk::EventMask::POINTER_MOTION_MASK | gdk::EventMask::LEAVE_NOTIFY_MASK);
        let image: Rc<RefCell<Option<cairo::ImageSurface>>> = Rc::default();
        let i = image.clone();
        win.connect_draw(move |_, c| {
            c.set_operator(cairo::Operator::Source);
            match &*i.borrow() { Some(s) => { let _ = c.set_source_surface(s, 0.0, 0.0); } None => c.set_source_rgba(0.0, 0.0, 0.0, 0.0) }
            let _ = c.paint();
            glib::Propagation::Stop
        });
        let go = move |msg: u32, at: (f64, f64)| { let s = scale() as f64; mouse(id, msg, (at.0 * s) as i32, (at.1 * s) as i32); glib::Propagation::Stop };
        win.connect_button_press_event(move |_, e| if e.button() == 1 && e.event_type() == gdk::EventType::ButtonPress { go(WM_LBUTTONDOWN, e.root()) } else { glib::Propagation::Stop });
        win.connect_button_release_event(move |_, e| match e.button() { 1 => go(WM_LBUTTONUP, e.root()), 3 => go(WM_RBUTTONUP, e.root()), _ => glib::Propagation::Stop });
        win.connect_motion_notify_event(move |_, e| go(WM_MOUSEMOVE, e.root()));
        win.connect_leave_notify_event(move |_, e| go(WM_MOUSELEAVE, e.root()));
        win.connect_realize(|w| if let Some(g) = w.window() { g.set_cursor(gdk::Cursor::from_name(&g.display(), "pointer").as_ref()); });
        win.realize();
        Native { win, image, at: Cell::new((0, 0)) }
    }
    pub fn place(&self, x: i32, y: i32) { let to = (pt(x), pt(y)); if self.at.replace(to) != to { self.win.move_(to.0, to.1); } }
    pub fn picture(&self, p: &Pixmap, x: i32, y: i32, see: u8) {
        let Some(s) = surface(p, see) else { return };
        let k = scale();
        s.set_device_scale(k as f64, k as f64);
        let (w, h) = ((p.width() as f32 / k).ceil() as i32, (p.height() as f32 / k).ceil() as i32);
        self.win.resize(w.max(1), h.max(1));
        // clicks go through wherever he is empty
        self.win.input_shape_combine_region(gdk::prelude::GdkSurfaceExt::create_region(&*s).as_ref());
        *self.image.borrow_mut() = Some(s);
        self.place(x, y);
        self.win.queue_draw();
    }
    pub fn show(&self, on: bool) { if on { self.win.show(); let (x, y) = self.at.get(); self.win.move_(x, y); } else { self.win.hide(); } }
    pub fn front(&self) { if self.win.is_visible() { if let Some(g) = self.win.window() { g.raise(); } } }
    pub fn close(self) { unsafe { self.win.destroy(); } }
}
/// Red, green, blue and how solid -> cairo's order, all of it `see` / 255 as solid.
fn surface(p: &Pixmap, see: u8) -> Option<cairo::ImageSurface> {
    let (w, h) = (p.width() as i32, p.height() as i32);
    let mut s = cairo::ImageSurface::create(cairo::Format::ARgb32, w, h).ok()?;
    let row = s.stride() as usize;
    {
        let mut d = s.data().ok()?;
        let v = |c: u8| (c as u32 * see as u32 / 255) as u8;
        for (o, i) in d.chunks_exact_mut(row).zip(p.data().chunks_exact(w as usize * 4)) {
            for (o, i) in o.chunks_exact_mut(4).zip(i.chunks_exact(4)) { o.copy_from_slice(&u32::from_be_bytes([v(i[3]), v(i[0]), v(i[1]), v(i[2])]).to_ne_bytes()); }
        }
    }
    Some(s)
}

// ---------- words ----------
fn layout(c: &cairo::Context, s: &str, size: f32, bold: bool, wide: Option<f32>) -> pango::Layout {
    let l = pangocairo::functions::create_layout(c);
    let mut f = pango::FontDescription::new();
    f.set_family("Inter, Ubuntu, Cantarell, Noto Sans, DejaVu Sans, sans-serif");
    f.set_weight(if bold { pango::Weight::Semibold } else { pango::Weight::Normal });
    f.set_absolute_size(size as f64 * pango::SCALE as f64);
    l.set_font_description(Some(&f));
    l.set_text(s);
    if let Some(w) = wide { l.set_width((w * pango::SCALE as f32) as i32); l.set_wrap(pango::WrapMode::WordChar); }
    l
}
pub fn measure(s: &str, size: f32, bold: bool, wide: Option<f32>) -> (f32, f32) {
    let Ok(c) = cairo::ImageSurface::create(cairo::Format::ARgb32, 1, 1).and_then(|i| cairo::Context::new(&i)) else { return (0.0, 0.0) };
    let (w, h) = layout(&c, s, size, bold, wide).size();
    (w as f32 / pango::SCALE as f32, (h as f32 / pango::SCALE as f32).ceil())
}
pub fn words(p: &mut Pixmap, all: &[Text]) {
    let Some(mut s) = surface(p, 255) else { return };
    {
        let Ok(c) = cairo::Context::new(&s) else { return };
        for t in all {
            let l = layout(&c, t.s, t.px, t.bold, Some(t.w));
            l.set_alignment(match t.side { Line::Left => pango::Alignment::Left, Line::Mid => pango::Alignment::Center, Line::Right => pango::Alignment::Right });
            l.set_ellipsize(pango::EllipsizeMode::End);
            l.set_height(if t.wrap { (t.h * pango::SCALE as f32) as i32 } else { -1 });
            let part = |n: u32| (t.c >> n & 255) as f64 / 255.0;
            c.set_source_rgb(part(16), part(8), part(0));
            let high = l.size().1 as f32 / pango::SCALE as f32;
            c.move_to(t.x as f64, (t.y + if t.wrap { 0.0 } else { (t.h - high) / 2.0 }) as f64);
            pangocairo::functions::show_layout(&c, &l);
        }
    }
    s.flush();
    let (w, row) = (p.width() as usize * 4, s.stride() as usize);
    let Ok(d) = s.data() else { return };
    for (o, i) in p.data_mut().chunks_exact_mut(w).zip(d.chunks_exact(row)) {
        for (o, i) in o.chunks_exact_mut(4).zip(i.chunks_exact(4)) { let [a, r, g, b] = u32::from_ne_bytes([i[0], i[1], i[2], i[3]]).to_be_bytes(); o.copy_from_slice(&[r, g, b, a]); }
    }
}

// ---------- menus ----------
fn menu(items: &[Item], picked: Rc<dyn Fn(usize)>) -> gtk::Menu {
    let m = gtk::Menu::new();
    for i in items {
        let row: gtk::MenuItem = if i.line { gtk::SeparatorMenuItem::new().upcast() } else if i.on { let c = gtk::CheckMenuItem::with_label(&i.name); c.set_active(true); c.upcast() } else { gtk::MenuItem::with_label(&i.name) };
        row.set_sensitive(!i.grey);
        if let Some(s) = &i.sub { row.set_submenu(Some(&menu(s, picked.clone()))); } else if !i.line { let (id, f) = (i.id, picked.clone()); row.connect_activate(move |_| f(id)); }
        m.append(&row);
    }
    m.show_all();
    m
}
pub fn popup(items: &[Item], _: i32, _: i32) -> usize {
    let got = Rc::new(Cell::new(0));
    let g = got.clone();
    let m = menu(items, Rc::new(move |id| g.set(id)));
    let open = Rc::new(Cell::new(true));
    let o = open.clone();
    // the line is told after the menu closed: leave a moment later
    m.connect_deactivate(move |_| { let o = o.clone(); glib::idle_add_local_once(move || if o.replace(false) { gtk::main_quit(); }); });
    m.popup_easy(0, gtk::current_event_time());
    if !m.is_visible() { return 0; } // something else holds the pointer
    gtk::main();
    got.get()
}

// ---------- the icon by the clock ----------
/// The desktops' shared "app indicator" library, if this computer has it. Without it there is no icon: the strip's
/// arrow and Ranky's own menu do the same.
struct Bar { it: *mut c_void, set_menu: unsafe extern "C" fn(*mut c_void, *mut gtk::ffi::GtkMenu), title: unsafe extern "C" fn(*mut c_void, *const c_char), names: Vec<String>, _menu: gtk::Menu }
thread_local! { static BAR: RefCell<Option<Option<Bar>>> = const { RefCell::new(None) }; }
fn bar() -> Option<Bar> {
    let f = crate::dir().join("tray.png");
    let ico = include_bytes!("../icons/icon.ico"); // one picture, a PNG after the 22-byte head
    let _ = std::fs::create_dir_all(crate::dir());
    std::fs::write(&f, &ico[22..]).ok()?;
    unsafe {
        let lib = ["libayatana-appindicator3.so.1", "libappindicator3.so.1"].iter().find_map(|n| libloading::Library::new(*n).ok())?;
        let lib: &'static libloading::Library = Box::leak(Box::new(lib)); // in use until the end
        let new: libloading::Symbol<unsafe extern "C" fn(*const c_char, *const c_char, c_int) -> *mut c_void> = lib.get(b"app_indicator_new\0").ok()?;
        let status: libloading::Symbol<unsafe extern "C" fn(*mut c_void, c_int)> = lib.get(b"app_indicator_set_status\0").ok()?;
        let set_menu = *lib.get(b"app_indicator_set_menu\0").ok()?;
        let title = *lib.get(b"app_indicator_set_title\0").ok()?;
        let (id, icon) = (CString::new("clickup-tracker-light").ok()?, CString::new(f.to_str()?).ok()?);
        let it = new(id.as_ptr(), icon.as_ptr(), 0);
        if it.is_null() { return None; }
        status(it, 1); // shown
        Some(Bar { it, set_menu, title, names: Vec::new(), _menu: gtk::Menu::new() })
    }
}
fn names(l: &[Item], to: &mut Vec<String>) { for i in l { to.push(format!("{}{}{}", i.on, i.grey, i.name)); if let Some(s) = &i.sub { names(s, to); } } }
pub fn tray(t: &Tray, lines: fn() -> Vec<Item>, picked: fn(usize)) {
    BAR.with_borrow_mut(|b| {
        let Some(b) = b.get_or_insert_with(bar) else { return };
        let l = lines();
        let mut n = Vec::new();
        names(&l, &mut n);
        if n != b.names { // a new menu closes the open one: only when a line changed
            let m = menu(&l, Rc::new(move |id| super::post(move || picked(id))));
            unsafe { (b.set_menu)(b.it, m.as_ptr()); }
            (b.names, b._menu) = (n, m);
        }
        if let Ok(s) = CString::new(t.tip.as_str()) { unsafe { (b.title)(b.it, s.as_ptr()); } }
    });
}

// ---------- asking ----------
pub fn boxed(text: &str, question: bool) -> bool {
    let text = text.to_string();
    super::on_main(move || {
        init();
        let d = gtk::MessageDialog::new(None::<&gtk::Window>, gtk::DialogFlags::empty(), if question { gtk::MessageType::Warning } else { gtk::MessageType::Info }, if question { gtk::ButtonsType::YesNo } else { gtk::ButtonsType::Ok }, &text);
        d.set_title("ClickUp Tracker");
        d.set_keep_above(true);
        d.set_position(gtk::WindowPosition::Center);
        if question { d.set_default_response(gtk::ResponseType::No); }
        let r = d.run();
        unsafe { d.destroy(); }
        question && r == gtk::ResponseType::Yes
    }).unwrap_or(false)
}
pub fn pick_folder(title: &str, at: &Path) -> Option<String> {
    let (title, at) = (title.to_string(), at.ancestors().find(|a| a.is_dir()).map(Path::to_path_buf));
    super::on_main(move || {
        init();
        let d = gtk::FileChooserNative::new(Some(&title), None::<&gtk::Window>, gtk::FileChooserAction::SelectFolder, None, None);
        if let Some(a) = at { d.set_current_folder(a); }
        let ok = d.run() == gtk::ResponseType::Accept;
        ok.then(|| d.filename()).flatten().map(|p| p.to_string_lossy().into_owned())
    }).flatten()
}
/// The desktop's light / dark choice; else the theme's own.
pub fn dark() -> bool {
    const G: &str = "org.gnome.desktop.interface";
    let known = gio::SettingsSchemaSource::default().and_then(|s| s.lookup(G, true)).is_some_and(|s| s.has_key("color-scheme"));
    if known { match gio::Settings::new(G).string("color-scheme").as_str() { "prefer-dark" => return true, "prefer-light" => return false, _ => {} } }
    gtk::Settings::default().is_some_and(|s| s.is_gtk_application_prefer_dark_theme() || s.gtk_theme_name().is_some_and(|n| n.to_lowercase().contains("dark")))
}
/// To the bin, or not at all.
pub fn to_bin(p: &Path) -> bool { gio::File::for_path(p).trash(gio::Cancellable::NONE).is_ok() && !p.exists() }
/// shortcut: seconds since the pointer last moved, as seen each time this asks; keys are not noticed. Good enough for
/// "don't update in the middle of a click".
pub fn idle_secs() -> u32 {
    super::on_main(|| {
        thread_local! { static LAST: Cell<Option<((i32, i32), Instant)>> = const { Cell::new(None) }; }
        let p = pointer();
        let since = LAST.get().filter(|l| l.0 == p).map_or_else(Instant::now, |l| l.1);
        LAST.set(Some((p, since)));
        since.elapsed().as_secs() as u32
    }).unwrap_or(0)
}
