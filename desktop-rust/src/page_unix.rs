//! Linux: Ranky's chat in a small window of the desktop's own (GTK), without a web view. The bigger view is not here yet:
//! the task opens in the browser instead.
use crate::{ask, link, pet, strip, w32::{self, RECT}, win, work};
use gtk::{gdk, glib, pango, prelude::*};
use serde_json::{json, Value};
use std::{cell::RefCell, sync::atomic::{AtomicBool, Ordering}};

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Kind { Chat, Big }
/// The answer to one question of a page; there are none.
pub struct Reply;
impl Reply { pub fn send(self, _: Value) {} }

struct Chat { win: gtk::Window, list: gtk::Box, wait: gtk::Label }
thread_local! {
    static CHAT: RefCell<Option<Chat>> = const { RefCell::new(None) };
    /// what was said: by the person (true) or Ranky. Kept while the window is closed.
    static LINES: RefCell<Vec<(bool, String)>> = const { RefCell::new(Vec::new()) };
}
static OPEN: AtomicBool = AtomicBool::new(false);
const WIDE: i32 = 320;
const HIGH: i32 = 380;

/// From any thread: done on the windows' own thread, in this order.
pub fn on_main(f: impl FnOnce() + Send + 'static) { w32::post(f); }
pub fn tell(kind: Kind, ch: &str, v: Value) {
    if kind == Kind::Chat && ch == "answer" { let s = v["text"].as_str().unwrap_or("").to_string(); on_main(move || add(false, s)); }
}
pub fn chat_open() -> bool { OPEN.load(Ordering::Relaxed) }
pub fn any_open() -> bool { chat_open() }
pub fn front() {}
pub fn changed() {}
pub fn open_big(_: &'static str) { ranky_task(); }
pub fn ranky_task() { let st = work::state(); if st.run.is_some() { win::open_task(&st.task.url); } }
/// The token is pasted into the chat.
pub fn connect() { if !chat_open() { open_chat(); } add(false, crate::own::OFF.into()); }
pub fn ranky_clicked() { if chat_open() { close_chat() } else { open_chat() } }
pub fn notice(text: &str, url: &str) {
    if !url.is_empty() { return win::open_task(url); }
    let there = LINES.with_borrow(|l| l.last().is_some_and(|l| l.1 == text)); // an answer he said himself
    if !there { add(false, text.into()); }
    if !chat_open() { open_chat(); }
}
pub fn start() {}
pub fn stop() { close_chat(); }
pub fn close_chat() {
    if OPEN.swap(false, Ordering::Relaxed) { link::chat(false); }
    if let Some(c) = CHAT.take() { unsafe { c.win.destroy(); } }
}

fn add(me: bool, text: String) {
    LINES.with_borrow_mut(|l| { l.push((me, text)); let n = l.len().saturating_sub(40); l.drain(..n); });
    if win::hidden() { if let Some(d) = std::env::var_os("PCM_SHOTS") { let _ = std::fs::write(std::path::PathBuf::from(d).join("chat.json"), LINES.with_borrow(|l| json!(l).to_string())); } }
    CHAT.with_borrow(|c| if let Some(c) = c { LINES.with_borrow(|l| if let Some((me, t)) = l.last() { line(&c.list, *me, t); }); c.wait.set_visible(me); });
}
fn line(list: &gtk::Box, me: bool, text: &str) {
    let l = gtk::Label::new(Some(text));
    l.set_line_wrap(true);
    l.set_line_wrap_mode(pango::WrapMode::WordChar);
    l.set_max_width_chars(36);
    l.set_xalign(0.0);
    l.set_selectable(!me);
    l.set_halign(if me { gtk::Align::End } else { gtk::Align::Start });
    l.style_context().add_class(if me { "me" } else { "rk" });
    list.pack_start(&l, false, false, 0);
    l.show();
}
fn send(e: &gtk::Entry) {
    let q = e.text().trim().to_string();
    if q.is_empty() { return; }
    e.set_text("");
    let past = LINES.with_borrow(|l| l[l.len().saturating_sub(6)..].iter().map(|(me, t)| format!("{}: {t}", if *me { "User" } else { "Ranky" })).collect::<Vec<_>>().join("\n"));
    add(true, if crate::own::token(&q).is_some() { "pk_…".into() } else { q.clone() }); // a token is never shown or passed on
    ask::chat(&q, &past, &Value::Null);
}
fn open_chat() {
    let w = gtk::Window::new(gtk::WindowType::Toplevel);
    w.set_title("Ask Ranky");
    w.set_decorated(false);
    w.set_keep_above(true);
    w.set_skip_taskbar_hint(true);
    w.set_skip_pager_hint(true);
    w.set_type_hint(gdk::WindowTypeHint::Utility);
    w.set_default_size(WIDE, HIGH);
    w.set_resizable(false);
    look(&w);
    let all = gtk::Box::new(gtk::Orientation::Vertical, 8);
    all.set_size_request(WIDE, HIGH);
    all.style_context().add_class("chat");
    let list = gtk::Box::new(gtk::Orientation::Vertical, 6);
    list.set_margin_end(12); // the scroll bar lies over the last points
    let roll = gtk::ScrolledWindow::new(gtk::Adjustment::NONE, gtk::Adjustment::NONE);
    roll.set_policy(gtk::PolicyType::Never, gtk::PolicyType::Automatic);
    roll.vadjustment().connect_changed(|a| a.set_value(a.upper() - a.page_size())); // the newest line stays in sight
    roll.add(&list);
    let wait = gtk::Label::new(Some("Ranky is thinking…"));
    wait.set_xalign(0.0);
    wait.style_context().add_class("wait");
    let e = gtk::Entry::new();
    e.set_placeholder_text(Some("Ask Ranky, or type a command…"));
    e.connect_activate(send);
    all.pack_start(&roll, true, true, 0);
    all.pack_start(&wait, false, false, 0);
    all.pack_start(&e, false, false, 0);
    w.add(&all);
    LINES.with_borrow(|l| {
        if l.is_empty() { line(&list, false, "Hi! Ask me about your day or how to do something."); }
        for (me, t) in l { line(&list, *me, t); }
    });
    w.connect_key_press_event(|_, k| if k.keyval() == gdk::keys::constants::Escape { glib::idle_add_local_once(close_chat); glib::Propagation::Stop } else { glib::Propagation::Proceed });
    w.connect_delete_event(|_, _| { glib::idle_add_local_once(close_chat); glib::Propagation::Stop });
    GtkWindowExt::set_focus(&w, Some(&e)); // before it shows: else the first line gets it, all selected
    let (x, y) = place();
    w.move_(x, y);
    w.show_all();
    wait.set_visible(ask::busy());
    w.move_(x, y); // some desktops only listen once it is there
    w.present_with_time(gtk::current_event_time());
    CHAT.set(Some(Chat { win: w, list, wait }));
    OPEN.store(true, Ordering::Relaxed);
    link::chat(true);
}
/// Above Ranky's head, under his feet or beside him: always whole on his screen. In the desktop's points.
fn place() -> (i32, i32) {
    let k = w32::scale() as i32;
    let (r, head, a, _): (RECT, i32, RECT, f32) = if pet::shown() { pet::spot() } else { strip::spot() };
    let (w, h, gap) = (WIDE * k, HIGH * k, 6 * k);
    let (mid, left) = ((r.left + r.right - w) / 2, if r.left - a.left > a.right - r.right { r.left - w - gap } else { r.right + gap });
    let (x, y) = if head - h - gap >= a.top { (mid, head - h - gap) } else if r.bottom + gap + h <= a.bottom { (mid, r.bottom + gap) } else { (left, r.bottom - h) };
    (x.min(a.right - w).max(a.left) / k, y.min(a.bottom - h).max(a.top) / k)
}
fn look(w: &gtk::Window) {
    let (bg, fg, edge, soft, mute) = if win::dark() { ("#23252b", "#eef0f4", "#3a3e47", "#30333b", "#a4a9b4") } else { ("#ffffff", "#1c1d21", "#d4d6dc", "#f1f2f5", "#666b76") };
    let css = gtk::CssProvider::new();
    let s = format!(".chat {{ background: {bg}; border: 1px solid {edge}; padding: 10px; }} .chat scrolledwindow, .chat viewport {{ background: {bg}; border: none; }} .chat label {{ color: {fg}; font-size: 13px; }} \
        .chat .rk {{ background: {soft}; border-radius: 8px; padding: 6px 9px; }} .chat .me {{ background: #2563eb; color: #ffffff; border-radius: 8px; padding: 6px 9px; }} .chat .wait {{ color: {mute}; font-size: 12px; }} \
        .chat entry {{ background: {bg}; color: {fg}; border: 1px solid {edge}; border-radius: 6px; padding: 6px 8px; font-size: 13px; }} .chat entry:focus {{ border-color: #2563eb; }}");
    if css.load_from_data(s.as_bytes()).is_err() { return; }
    if let Some(sc) = WidgetExt::screen(w) { gtk::StyleContext::add_provider_for_screen(&sc, &css, gtk::STYLE_PROVIDER_PRIORITY_APPLICATION); }
}
