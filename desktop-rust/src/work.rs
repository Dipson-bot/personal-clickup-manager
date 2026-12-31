//! Everything that waits for ClickUp, on its own thread: one thing at a time, so an answer is never older than the last change.
use crate::{ask, auto, clickup::{good_id, ClickUp, Fail, Run}, link, own::{self, Found, Want}, page::{self, Kind, Reply}, rules::{self, Task}, strip, win};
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
    /// comments by others on the running task, not looked at yet
    pub news: usize,
    pub me: String,
}
#[derive(Clone, Debug, PartialEq)]
pub enum Act { Nothing, Stop, Done, DoneToday, Extra(String), Resume, Start(String),
    /// the start date (else the due date), 0 = none
    Date(bool, i64) }
impl Act { pub fn extra(note: &str) -> Self { Act::Extra(note.into()) } }
pub enum Job { Refresh, SignIn(String, String), SignOut, Do(Act, Option<Reply>),
    /// what a page asked for, by name ("details", "comment"…)
    Page(Value, Reply), Comments,
    /// the person's own ClickUp token: checked, then kept; answers with their name or what is wrong
    Connect(String, Box<dyn FnOnce(Result<String, String>) + Send>),
    /// a question of the chat while the extension isn't there
    Own(String, i64) }

static ST: Mutex<Option<State>> = Mutex::new(None);
static JOBS: OnceLock<Sender<Job>> = OnceLock::new();
static CHANGED: OnceLock<fn()> = OnceLock::new();
/// The extension's client notices in effect.
pub static NOTICES: Mutex<Vec<Value>> = Mutex::new(Vec::new());

/// What the extension sent (background.js deskLink), all but Ranky's part.
pub fn heard(m: &Value) {
    if let Some(v) = m["ver"].as_str() { crate::selfup::asked(v); }
    if let Some(n) = m["notices"].as_array() { *NOTICES.lock().unwrap() = n.iter().take(30).cloned().collect(); }
    if m["auto"].is_object() { auto::heard(&m["auto"]); }
    ask::answered(&m["chatAnswers"]);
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
pub fn act(a: Act) { act_for(a, None); }
pub fn act_for(a: Act, to: Option<Reply>) {
    let st = state();
    if !st.busy.is_empty() { if let Some(r) = to { r.send(json!({ "ok": false, "error": "Still busy with the last change." })); } return; } // one change at a time
    let say = match &a { Act::Stop => "Stopping…", Act::Done | Act::DoneToday => "Completing…", Act::Date(..) => "Saving the date…", _ if st.run.is_some() => "Switching…", _ => "Starting…" };
    change(|s| { s.busy = say.into(); s.error.clear(); });
    send(Job::Do(a, to));
}
/// The task's comments were read.
pub fn seen(id: &str) {
    let mut s = win::get("commentsSeen");
    if !s.is_object() || s.as_object().unwrap().len() > 300 { s = json!({}); }
    s[id] = json!(win::now());
    win::put("commentsSeen", s);
    change(|s| s.news = 0);
}
/// Reads the running task's comments: the bigger view shows them, the strip counts the new ones.
fn comments(cu: &ClickUp, id: &str) {
    let Ok(all) = cu.comments(id) else { return };
    let at = |c: &Value| c["at"].as_i64().unwrap_or(0);
    if win::get("commentsSeen")[id].is_null() { let mut s = win::get("commentsSeen"); if !s.is_object() { s = json!({}); } s[id] = json!(all.first().map_or(win::now(), at)); win::put("commentsSeen", s); }
    let seen = win::get("commentsSeen")[id].as_i64().unwrap_or(0);
    let news = all.iter().filter(|c| at(c) > seen && c["userId"] != cu.me.as_str()).count();
    if state().run.is_some_and(|r| r.task == id) { change(|s| s.news = news); }
    page::tell(Kind::Big, "comments", json!({ "taskId": id, "list": &all[..all.len().min(8)], "seen": seen, "newCount": news }));
}

pub fn start(changed: fn()) {
    let (tx, rx) = channel();
    let _ = JOBS.set(tx);
    let _ = CHANGED.set(changed);
    let token = win::token();
    change(|s| s.signed = token.is_some());
    lonely();
    std::thread::spawn(move || {
        let mut w = Worker { cu: token.map(|t| ClickUp::new(&t)), denied: 0, resume: None, stopped: None, read: Default::default() };
        w.refresh();
        loop {
            let mut quick = false;
            match rx.recv_timeout(Duration::from_secs(60)) {
                Ok(Job::Refresh) | Err(RecvTimeoutError::Timeout) => quick = true,
                Ok(Job::SignOut) => w.sign_out(),
                Ok(Job::SignIn(token, team)) => {
                    if w.cu.is_some() { continue; }
                    let mut c = ClickUp::new(&token);
                    if c.init(&team).is_err() { continue; } // turned down: wait for the extension's next one
                    w.take(c, &token);
                }
                Ok(Job::Do(a, to)) => {
                    let r = w.run(a);
                    w.refresh();
                    let said = match &r { Ok(true) => json!({ "ok": true }), Ok(false) => json!({ "ok": true, "cancelled": true }), Err(e) => json!({ "ok": false, "error": e.text }) };
                    change(|s| { s.busy.clear(); if let Err(e) = r { s.error = e.text; } });
                    link::push(json!({ "type": "timerChanged" }));
                    if let Some(to) = to { to.send(said); }
                    continue;
                }
                Ok(Job::Connect(token, say)) => {
                    let mut c = ClickUp::new(&token);
                    match c.init(win::get("teamId").as_str().unwrap_or("")) {
                        Err(e) => say(Err(if e.status == 401 { "ClickUp didn't accept that token.".into() } else { e.text })),
                        Ok(()) => {
                            let user = c.user.clone();
                            w.take(c, &token);
                            w.refresh();
                            say(Ok(user));
                        }
                    }
                    continue;
                }
                Ok(Job::Own(q, id)) => { let s = w.own(&q); ask::answer(id, &s); continue; }
                Ok(Job::Comments) => { w.read.1 = 0; w.comments(); continue; }
                Ok(Job::Page(a, to)) => { w.page(a, to); continue; }
                Err(RecvTimeoutError::Disconnected) => return,
            }
            if let Some(c) = w.cu.as_mut() { c.quick = quick; }
            w.refresh();
            if let Some(c) = w.cu.as_mut() { c.quick = false; }
        }
    });
}

struct Worker { cu: Option<ClickUp>, denied: u32, resume: Option<Named>, stopped: Option<Named>, /** comments read: of which task, when */ read: (String, i64) }
/// Without the extension nobody hands over the connection: he says once what to do.
fn lonely() {
    std::thread::spawn(|| {
        std::thread::sleep(Duration::from_secs(150));
        if !state().signed && link::away() { crate::pet::say("I'm not connected to ClickUp, so I can't show your timer. Click me, then press Connect ClickUp."); }
    });
}
impl Worker {
    fn take(&mut self, c: ClickUp, token: &str) {
        win::save_token(Some(token));
        win::put("teamId", json!(c.team));
        self.cu = Some(c);
        self.denied = 0;
        change(|s| { s.signed = true; s.error.clear(); });
    }
    /// The chat's questions, answered here (own.rs).
    fn own(&mut self, q: &str) -> String {
        let Some(cu) = self.cu.as_ref() else { return own::OFF.into() };
        let (what, st) = (own::parse(q), state());
        let named = |r: &Option<Run>| r.as_ref().map_or(String::new(), |r| r.name.clone());
        let (a, said) = match what {
            Want::Help => return own::HELP.into(),
            Want::Now => { self.refresh(); let st = state(); return if st.error.is_empty() { own::now(&st) } else { st.error }; }
            Want::List => return match cu.mine() { Ok(l) if l.is_empty() => "You have no open tasks.".into(), Ok(l) => own::lines("Your open tasks, the soonest due first:", &l), Err(e) => e.text },
            Want::Start(what) => {
                let all = match cu.mine() { Ok(l) => l, Err(e) => return e.text };
                match own::find(&what, &all) {
                    Found::No => return format!("I found no open task of yours for “{what}”. Say my tasks to see them."),
                    Found::Many(l) if l.is_empty() => return "You have no open tasks.".into(),
                    Found::Many(l) => return own::lines("Which one?", &l),
                    Found::One((id, name)) => (Act::Start(id), format!("Started the timer on “{name}”.")),
                }
            }
            Want::Stop => (Act::Stop, format!("Stopped the timer on “{}”.", named(&st.run))),
            Want::Done => (Act::DoneToday, format!("Done! “{}” is complete: timer stopped and due date set to today.", named(&st.run))),
            Want::Resume => (Act::Resume, format!("Going on with “{}”.", st.last.as_ref().map_or("", |l| l.1.as_str()))),
            Want::Extra(note) => (Act::Extra(note), "Started the Extra Task.".into()),
        };
        let done = matches!(a, Act::DoneToday);
        let r = self.run(a);
        self.refresh();
        link::push(json!({ "type": "timerChanged" }));
        match r { Ok(true) => said, Ok(false) if st.run.is_none() => "No timer is running.".into(), Ok(false) if done => "It isn't completed yet: see the warning.".into(), Ok(false) => "Nothing was changed.".into(), Err(e) => e.text }
    }
    /// Every 3 minutes, or when the running task is another one.
    fn comments(&mut self) {
        let (Some(cu), Some(r)) = (&self.cu, state().run) else { return };
        if self.read.0 == r.task && win::now() - self.read.1 < 180_000 { return; }
        if self.read.0 != r.task { change(|s| s.news = 0); }
        self.read = (r.task.clone(), win::now());
        let cu = cu.twin();
        std::thread::spawn(move || comments(&cu, &r.task));
    }
    /// Reading happens beside, so it never holds up Stop; changing waits its turn here.
    fn page(&mut self, a: Value, to: Reply) {
        let st = state();
        let Some(cu) = self.cu.as_mut() else { return to.send(json!({ "ok": false, "error": "Not connected to ClickUp yet." })) };
        let id = a["taskId"].as_str().map(String::from).or(st.run.as_ref().map(|r| r.task.clone())).unwrap_or_default();
        let kind = a["type"].as_str().unwrap_or("").to_string();
        if kind == "lists" || kind == "details" && good_id(&id) {
            let cu = cu.twin();
            std::thread::spawn(move || {
                let r = if kind == "lists" { cu.lists(a["force"] == true).map(|l| json!({ "ok": true, "lists": l })) } else { cu.details(&id).map(|t| json!({ "ok": true, "task": t })) };
                to.send(r.unwrap_or_else(|e| json!({ "ok": false, "error": e.text })));
            });
            return;
        }
        let no = |t: &str| Err(Fail { status: 0, text: t.into() });
        let mut late = String::new();
        let r = match kind.as_str() {
            "note" => match &st.run { Some(r) if good_id(&r.entry) => cu.set_note(&r.entry, a["text"].as_str().unwrap_or("")).map(|_| Value::Null), _ => no("No timer running.") },
            "create" => {
                let list = a["listId"].as_str().unwrap_or("");
                if !good_id(list) { no("Pick the client it's for.") } else {
                    cu.create(list, &a["fields"]).and_then(|t| { if a["start"] == true { if let Err(e) = self.run(Act::Start(t["id"].as_str().unwrap_or("").into())) { late = format!("The task was made, but its timer didn't start: {}", e.text); } link::push(json!({ "type": "timerChanged" })); } Ok(t) })
                }
            }
            _ if !good_id(&id) => no("No task."),
            "update" => cu.update(&id, &a["fields"]).map(|_| Value::Null),
            "addTime" => cu.add_time(&id, a["ms"].as_f64().unwrap_or(0.0) as i64).map(|_| Value::Null),
            "comment" => cu.comment(&id, a["text"].as_str().unwrap_or(""), &a["files"]).map(|_| Value::Null),
            _ => no("Not available here."),
        };
        self.refresh();
        if !late.is_empty() { change(|s| s.error = late); }
        to.send(match r { Ok(Value::Null) => json!({ "ok": true }), Ok(t) => json!({ "ok": true, "task": t }), Err(e) => json!({ "ok": false, "error": e.text }) });
    }
    fn sign_out(&mut self) {
        self.cu = None;
        win::save_token(None);
        change(|s| *s = State::default());
        lonely();
    }
    fn refresh(&mut self) {
        match self.read() {
            Ok(()) => { self.denied = 0; self.comments(); }
            Err(e) => {
                // taken back or replaced: ask the extension for a new one (twice, so one odd answer doesn't sign out)
                if e.status == 401 { self.denied += 1; if self.denied >= 2 { self.denied = 0; self.sign_out(); return; } }
                if e.status == 429 && self.cu.as_ref().is_some_and(|c| c.quick) { return; } // asked again in a minute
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
        if run.is_some() && !task.extra { self.resume = None; } // on to other work: that one is what Resume goes back to
        let (me, user, last) = (cu.me.clone(), cu.user.clone(), self.resume.clone().or(self.stopped.clone()));
        change(|s| {
            s.ready = true; s.me = me; s.user = user; s.run = run; s.task = task; s.nexts = nexts; s.extra = extra; s.last = last;
            s.today_closed = today.iter().map(|e| e.1).sum(); s.error.clear();
        });
        Ok(())
    }
    /// false: the person said no to a question, or there was nothing to do.
    fn run(&mut self, a: Act) -> Result<bool, Fail> {
        let no = |t: &str| Err(Fail { status: 0, text: t.into() });
        let st = state();
        let Some(cu) = self.cu.as_mut() else { return no("Not connected to ClickUp yet.") };
        // what is really running now (it may have been changed in ClickUp or Chrome a moment ago)
        let run = cu.running()?;
        match a {
            Act::Nothing => {}
            Act::Date(start, ms) => { if let Some(r) = st.run { cu.set_date(&r.task, start, ms)?; } }
            Act::Stop => {
                let Some(r) = run else { return Ok(false) };
                cu.stop()?;
                cu.to_do(&r.task);
                if !st.task.extra { self.stopped = Some((r.task, r.name)); }
            }
            Act::Done | Act::DoneToday => {
                let Some(r) = run else { return Ok(false) };
                if st.run.as_ref().map(|x| &x.task) != Some(&r.task) { return no("Another task is running now. Look again, then complete it."); }
                if st.task.extra { return no("The recurring Extra Task can't be completed here."); }
                let t = cu.task(&r.task, true)?;
                if rules::file_link_missing(&t.desc) {
                    win::tell(&format!("“{}” can't be completed yet.\n\nIts File: \"\" has no link. Attach the file (or paste its link) in File: \"\" in ClickUp, then complete it.", r.name));
                    return Ok(false);
                }
                if win::is("warnEmpty", true) && !rules::has_words(&t.desc) && !cu.has_comments(&r.task).unwrap_or(true)
                    && !win::ask(&format!("“{}” has nothing to show for it yet.\n\nNo Description: \"…\", no File: \"…\" and no comment. Complete it anyway?", r.name)) { return Ok(false); }
                cu.stop()?;
                let due = if matches!(a, Act::DoneToday) { win::day(win::now(), 0, 17) } else { win::now() };
                cu.complete(&r.task, due)?;
                if self.resume.as_ref().is_some_and(|x| x.0 == r.task) { self.resume = None; }
                if self.stopped.as_ref().is_some_and(|x| x.0 == r.task) { self.stopped = None; }
            }
            Act::Extra(_) | Act::Resume | Act::Start(_) => {
                let (id, note) = match &a { Act::Extra(n) => (st.extra.map(|e| e.0), n.as_str()), Act::Resume => (st.last.map(|l| l.0), ""), Act::Start(id) => (Some(id.clone()), ""), _ => (None, "") };
                let is_extra = matches!(a, Act::Extra(_));
                let Some(id) = id else { return no(if is_extra { "No Extra Task found for you." } else { "Nothing to start." }) };
                if matches!(a, Act::Resume) && cu.task(&id, true).is_ok_and(|t| rules::is_done(&t.status)) {
                    self.resume = None;
                    self.stopped = None;
                    return no("That task is complete already, so it wasn't started again.");
                }
                let notices = NOTICES.lock().unwrap().clone();
                if !is_extra && !notices.is_empty() {
                    if let Ok(t) = cu.task(&id, false) {
                        if let Some(n) = notices.iter().find(|n| rules::same_name(n["client"].as_str().unwrap_or(""), &t.client)) {
                            let s = |k: &str| n[k].as_str().unwrap_or("").to_string();
                            if !win::ask(&format!("{} {} for {}\n\n{}\n\nStart “{}” anyway?", s("icon"), s("label"), s("client"), s("summary"), t.name)) { return Ok(false); }
                        }
                    }
                }
                let before = run.as_ref().filter(|r| !st.task.extra && r.task != id).map(|r| (r.task.clone(), r.name.clone()));
                if let Some(r) = run {
                    if r.task == id && !is_extra { return Ok(true); }
                    cu.stop()?;
                    if r.task != id {
                        cu.to_do(&r.task);
                        if is_extra { self.resume = Some((r.task, r.name)); }
                    }
                }
                if let Err(e) = cu.start(&id, note) { if before.is_some() && !is_extra { self.stopped = before; } return Err(e); } // Resume goes back to what ran
                let _ = cu.set_status(&id, "in progress");
                if matches!(a, Act::Resume) { self.resume = None; self.stopped = None; }
            }
        }
        Ok(true)
    }
}
