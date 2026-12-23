//! The Mac and Linux: the chat and the bigger view are not here yet. What they would do is done the short way:
//! the task opens in the browser, and a click on Ranky shows or hides the strip.
use crate::{strip, w32, win, work};
use serde_json::Value;

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Kind { Chat, Big }
/// The answer to one question of a page; there are none.
pub struct Reply;
impl Reply { pub fn send(self, _: Value) {} }

/// From any thread: done on the windows' own thread, in this order.
pub fn on_main(f: impl FnOnce() + Send + 'static) { w32::post(f); }
pub fn tell(_: Kind, _: &str, _: Value) {}
pub fn chat_open() -> bool { false }
pub fn any_open() -> bool { false }
pub fn front() {}
pub fn changed() {}
pub fn open_big(_: &'static str) { ranky_task(); }
pub fn ranky_task() { let st = work::state(); if st.run.is_some() { win::open_task(&st.task.url); } }
pub fn ranky_clicked() { strip::toggle(); }
pub fn close_chat() {}
pub fn notice(_: &str, url: &str) { win::open_task(url); }
pub fn start() {}
pub fn stop() {}
