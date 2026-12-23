//! Everything that waits for ClickUp, on its own thread: one thing at a time, so an answer is never older than the last change.
use crate::{auto, clickup::{ClickUp, Fail, Run}, link, rules::{self, Task}, strip, win};
use serde_json::{json, Value};
use std::{sync::{mpsc::{channel, RecvTimeoutError, Sender}, Mutex, OnceLock}, time::Duration};

pub type Named = (String, String);
#[derive(Clone, Default)]
pub struct State {
    pub signed: bool,
    /// something came back from ClickUp since the start
    pub ready: bool,
    pub user: String,
    pub run: Option<Run>,
    pub task: Task,
    pub today_closed: i64,
    pub nexts: Vec<Named>,
    pub extra: Option<Named>,
    /// what Resume / Back to goes to
    pub last: Option<Named>,
    pub error: String,
    /// "Stopping…" while ClickUp hasn't answered yet
    pub busy: String,
}
#[derive(Clone, Debug, PartialEq)]
pub enum Act { Nothing, Stop, Done, DoneToday, Extra(&'static str), Resume, Start(String),
    /// the start date (else the due date), 0 = none
    Date(bool, i64) }
pub enum Job { Refresh, SignIn(String, String), SignOut, Do(Act) }

static ST: Mutex<Option<State>> = Mutex::new(None);
static JOBS: OnceLock<Sender<Job>> = OnceLock::new();
static CHANGED: OnceLock<fn()> = OnceLock::new();
/// The extension's client notices in effect.
pub static NOTICES: Mutex<Vec<Value>> = Mutex::new(Vec::new());

/// What the extension sent (background.js deskLink), all but Ranky's part.
pub fn heard(m: &Value) {
    if let Some(n) = m["notices"].as_array() { *NOTICES.lock().unwrap() = n.iter().take(30).cloned().collect(); }
    if m["auto"].is_object() { auto::heard(&m["auto"]); }
    if let Some(w) = m["warnEmpty"].as_bool() { win::put("warnEmpty", json!(w)); }
    strip::heard(m);
    // the extension hands over its own ClickUp connection when this app has none
    if let Some(t) = m["token"].as_str().map(str::trim).filter(|t| (8..500).contains(&t.len()) && t.bytes().all(|b| b.is_ascii_graphic())) {
        if !state().signed { send(Job::SignIn(t.into(), m["teamId"].as_str().unwrap_or("").into())); }
    }
}
/// What it is told back.
pub fn says(m: &Value) -> Value {
    let st = state();
    json!({ "signedIn": st.signed, "user": st.user, "shown": strip::wanted(), "cmds": if m["auto"].is_object() { auto::take() } else { Vec::new() },
        "timer": st.run.map(|r| json!({ "taskId": r.task, "taskName": r.name.chars().take(200).collect::<String>(), "startMs": r.start })) })
}
pub fn state() -> State { ST.lock().unwrap().clone().unwrap_or_default() }
fn change(f: impl FnOnce(&mut State)) { f(ST.lock().unwrap().get_or_insert_with(State::default)); if let Some(c) = CHANGED.get() { c(); } }
pub fn send(j: Job) { if let Some(s) = JOBS.get() { let _ = s.send(j); } }
pub fn act(a: Act) {
    let st = state();
    if !st.busy.is_empty() { return; } // one change at a time: a second click does nothing
    let say = match &a { Act::Stop => "Stopping…", Act::Done | Act::DoneToday => "Completing…", Act::Date(..) => "Saving the date…", _ if st.run.is_some() => "Switching…", _ => "Starting…" };
    change(|s| { s.busy = say.into(); s.error.clear(); });
    send(Job::Do(a));
}

pub fn start(changed: fn()) {
    let (tx, rx) = channel();
    let _ = JOBS.set(tx);
    let _ = CHANGED.set(changed);
    let token = win::token();
    change(|s| s.signed = token.is_some());
    std::thread::spawn(move || {
        let mut w = Worker { cu: token.map(|t| ClickUp::new(&t)), denied: 0, resume: None, stopped: None };
        w.refresh();
        loop {
            match rx.recv_timeout(Duration::from_secs(60)) {
                Ok(Job::Refresh) | Err(RecvTimeoutError::Timeout) => {}
                Ok(Job::SignOut) => w.sign_out(),
                Ok(Job::SignIn(token, team)) => {
                    if w.cu.is_some() { continue; }
                    let mut c = ClickUp::new(&token);
                    if c.init(&team).is_err() { continue; } // turned down: wait for the extension's next one
                    win::save_token(Some(&token));
                    win::put("teamId", json!(c.team));
                    w.cu = Some(c);
                    w.denied = 0;
                    change(|s| { s.signed = true; s.error.clear(); });
                }
                Ok(Job::Do(a)) => {
                    let r = w.run(a);
                    w.refresh();
                    change(|s| { s.busy.clear(); if let Err(e) = r { s.error = e.text; } });
                    link::push(json!({ "type": "timerChanged" }));
                    continue;
                }
                Err(RecvTimeoutError::Disconnected) => return,
            }
            w.refresh();
        }
    });
}

struct Worker { cu: Option<ClickUp>, denied: u32, resume: Option<Named>, stopped: Option<Named> }
impl Worker {
    fn sign_out(&mut self) {
        self.cu = None;
        win::save_token(None);
        change(|s| *s = State::default());
    }
    fn refresh(&mut self) {
        match self.read() {
            Ok(()) => self.denied = 0,
            Err(e) => {
                // taken back or replaced: ask the extension for a new one (twice, so one odd answer doesn't sign out)
                if e.status == 401 { self.denied += 1; if self.denied >= 2 { self.denied = 0; self.sign_out(); return; } }
                change(|s| s.error = e.text);
            }
        }
    }
    fn read(&mut self) -> Result<(), Fail> {
        let Some(cu) = self.cu.as_mut() else { return Ok(()) };
        if cu.team.is_empty() { cu.init(win::get("teamId").as_str().unwrap_or(""))?; win::put("teamId", json!(cu.team)); }
        let run = cu.running()?;
        let today = cu.today()?;
        let extra = cu.extra().unwrap_or(None);
        let (mut task, mut nexts) = (Task::default(), Vec::new());
        if let Some(r) = &run {
            task = cu.task(&r.task, false).unwrap_or(Task { name: r.name.clone(), url: format!("https://app.clickup.com/t/{}", r.task), extra: rules::is_extra(&r.name), ..Default::default() });
            task.extra |= extra.as_ref().is_some_and(|e| e.0 == r.task);
            task.closed_today = today.iter().filter(|e| e.0 == r.task).map(|e| e.1).sum();
            task.closed_all = cu.total(&r.task, r.start).ok();
        } else { nexts = cu.due_today().unwrap_or_default(); nexts.truncate(3); }
        let (user, last) = (cu.user.clone(), self.resume.clone().or(self.stopped.clone()));
        change(|s| {
            s.ready = true; s.user = user; s.run = run; s.task = task; s.nexts = nexts; s.extra = extra; s.last = last;
            s.today_closed = today.iter().map(|e| e.1).sum(); s.error.clear();
        });
        Ok(())
    }
    fn run(&mut self, a: Act) -> Result<(), Fail> {
        let no = |t: &str| Err(Fail { status: 0, text: t.into() });
        let st = state();
        let Some(cu) = self.cu.as_mut() else { return no("Not connected to ClickUp yet.") };
        // what is really running now (it may have been changed in ClickUp or Chrome a moment ago)
        let run = cu.running()?;
        match a {
            Act::Nothing => {}
            Act::Date(start, ms) => { if let Some(r) = st.run { cu.set_date(&r.task, start, ms)?; } }
            Act::Stop => {
                let Some(r) = run else { return Ok(()) };
                cu.stop()?;
                let _ = cu.set_status(&r.task, "to do");
                if !st.task.extra { self.stopped = Some((r.task, r.name)); }
            }
            Act::Done | Act::DoneToday => {
                let Some(r) = run else { return Ok(()) };
                if st.run.as_ref().map(|x| &x.task) != Some(&r.task) { return no("Another task is running now. Look again, then complete it."); }
                if st.task.extra { return no("The recurring Extra Task can't be completed here."); }
                let t = cu.task(&r.task, true)?;
                if rules::file_link_missing(&t.desc) {
                    win::tell(&format!("“{}” can't be completed yet.\n\nIts File: \"\" has no link. Attach the file (or paste its link) in File: \"\" in ClickUp, then complete it.", r.name));
                    return Ok(());
                }
                if win::is("warnEmpty", true) && !rules::has_words(&t.desc) && !cu.has_comments(&r.task).unwrap_or(true)
                    && !win::ask(&format!("“{}” has nothing to show for it yet.\n\nNo Description: \"…\", no File: \"…\" and no comment. Complete it anyway?", r.name)) { return Ok(()); }
                cu.stop()?;
                let due = if matches!(a, Act::DoneToday) { win::day(win::now(), 0, 17) } else { win::now() };
                cu.complete(&r.task, due)?;
                if self.resume.as_ref().is_some_and(|x| x.0 == r.task) { self.resume = None; }
                if self.stopped.as_ref().is_some_and(|x| x.0 == r.task) { self.stopped = None; }
            }
            Act::Extra(_) | Act::Resume | Act::Start(_) => {
                let (id, note) = match &a { Act::Extra(n) => (st.extra.map(|e| e.0), *n), Act::Resume => (st.last.map(|l| l.0), ""), Act::Start(id) => (Some(id.clone()), ""), _ => (None, "") };
                let is_extra = matches!(a, Act::Extra(_));
                let Some(id) = id else { return no(if is_extra { "No Extra Task found for you." } else { "Nothing to start." }) };
                let notices = NOTICES.lock().unwrap().clone();
                if !is_extra && !notices.is_empty() {
                    if let Ok(t) = cu.task(&id, false) {
                        if let Some(n) = notices.iter().find(|n| rules::same_name(n["client"].as_str().unwrap_or(""), &t.client)) {
                            let s = |k: &str| n[k].as_str().unwrap_or("").to_string();
                            if !win::ask(&format!("{} {} for {}\n\n{}\n\nStart “{}” anyway?", s("icon"), s("label"), s("client"), s("summary"), t.name)) { return Ok(()); }
                        }
                    }
                }
                if let Some(r) = run {
                    if r.task == id && !is_extra { return Ok(()); }
                    cu.stop()?;
                    if r.task != id {
                        let _ = cu.set_status(&r.task, "to do");
                        if is_extra { self.resume = Some((r.task, r.name)); }
                    }
                }
                let _ = cu.set_status(&id, "in progress");
                cu.start(&id, note)?;
                if matches!(a, Act::Resume) { self.resume = None; self.stopped = None; }
            }
        }
        Ok(())
    }
}
