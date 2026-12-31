//! What is asked of the extension: the chat's questions (its AI answers them), the mic, the Client Description.
use crate::{link, own, page::{self, Kind, Reply}, pc::{self, Take}, pet, plan, win, work::{self, Job}};
use serde_json::{json, Value};
use std::{collections::HashMap, sync::{atomic::{AtomicI64, Ordering}, LazyLock, Mutex}, time::Duration};

/// Json: an answer for a page's own question; the words are what it gets when none comes.
enum What { Chat, Mic, Json(Reply, &'static str) }
static OPEN: LazyLock<Mutex<HashMap<i64, What>>> = LazyLock::new(Default::default);
static NEXT: AtomicI64 = AtomicI64::new(0);
const NO_CHROME: &str = "The extension didn't pick that up. Is Chrome open with Personal ClickUp Manager in it? Try again in a moment.";

fn later(s: u64, f: impl FnOnce() + Send + 'static) { std::thread::spawn(move || { std::thread::sleep(Duration::from_secs(s)); f(); }); }
fn put(what: What, mut q: Value) -> i64 {
    let id = NEXT.fetch_add(1, Ordering::Relaxed) + 1;
    q["id"] = json!(id);
    OPEN.lock().unwrap().insert(id, what);
    link::ask(q);
    id
}
/// Something is still being answered: the chat's page has to stay.
pub fn busy() -> bool { !OPEN.lock().unwrap().is_empty() }
pub fn listening() -> bool { OPEN.lock().unwrap().values().any(|w| matches!(w, What::Mic)) }

/// A question answered without the extension.
fn alone(f: impl FnOnce(i64)) -> i64 {
    let id = NEXT.fetch_add(1, Ordering::Relaxed) + 1;
    OPEN.lock().unwrap().insert(id, What::Chat);
    f(id);
    id
}
/// The person's own ClickUp token, from the chat or the Connect page.
pub fn connect(token: &str, say: impl FnOnce(Result<String, String>) + Send + 'static) {
    let t = token.trim();
    if !(8..500).contains(&t.len()) || !t.bytes().all(|b| b.is_ascii_graphic()) { return say(Err("That doesn't look like a ClickUp API token (it starts with pk_).".into())); }
    work::send(Job::Connect(t.into(), Box::new(say)));
}

pub fn chat(q: &str, past: &str, files: &Value) -> i64 {
    if let Some(t) = own::token(q) {
        return alone(|id| connect(t, move |r| answer(id, &match r { Ok(user) => format!("Connected to ClickUp as {user}. I can show your timer now."), Err(e) => e })));
    }
    // pictures (shrunk by the page) and text files
    let files: Vec<Value> = files.as_array().into_iter().flatten().take(4).filter_map(|f| {
        let name: String = f["name"].as_str().unwrap_or("file").chars().take(80).collect();
        match f["kind"].as_str()? {
            "image" => f["url"].as_str().filter(|u| u.starts_with("data:image/") && u.len() < 4_000_000).map(|u| json!({ "kind": "image", "name": name, "url": u })),
            "text" => Some(json!({ "kind": "text", "name": name, "text": f["text"].as_str().unwrap_or("").chars().take(30_000).collect::<String>() })),
            _ => None,
        }
    }).collect();
    let cut = |s: &str, n: usize| s.trim().chars().take(n).collect::<String>();
    let pc = files.is_empty() && win::is("pcCmds", false);
    if pc {
        let q = cut(q, 2000);
        if let Some(s) = plan::take(&pc::plain(&q), win::now()) { pc::cancel(); return command(Take::Say(s)); }
        if let Some(t) = pc::take(&q, win::now()) { return command(t); }
    }
    let words = cut(q, 2000);
    if link::away() { return alone(|id| later_own(words, id)); }
    // pc: a command with a condition comes back as a plan (plan.rs)
    let id = put(What::Chat, json!({ "q": cut(q, 2000), "past": cut(past, 1500), "files": files, "pc": pc }));
    later(45, move || if link::unask(id) { later_own(words, id); });
    later(180, move || answer(id, "No answer came back this time. Ask me again in a moment."));
    id
}
/// The page needs the question's number before the answer comes.
fn later_own(q: String, id: i64) { std::thread::spawn(move || { std::thread::sleep(Duration::from_millis(60)); work::send(Job::Own(q, id)); }); }
/// Done here, not by the AI. The page has the question's number before the answer comes.
fn command(t: Take) -> i64 {
    let id = NEXT.fetch_add(1, Ordering::Relaxed) + 1;
    OPEN.lock().unwrap().insert(id, What::Chat);
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(60));
        match t {
            Take::Say(s) => answer(id, &s),
            Take::Run(c) => answer(id, &pc::exec(&c).1),
            Take::Count(act, at, s) => {
                answer(id, &s);
                std::thread::sleep(Duration::from_millis((at - win::now()).max(0) as u64));
                let late = win::now() - at > 30_000; // the computer slept through the countdown
                if !pc::due(act, at) {} else if late { pet::say("The computer slept meanwhile, so I called that off."); } else { let (ok, s) = pc::exec(&pc::Cmd { act, arg: String::new() }); if !ok { pet::say(&s); } }
            }
        }
    });
    id
}
/// The extension opens its small listening window in Chrome.
pub fn listen() -> Option<i64> {
    if !link::met() { return None; }
    let id = put(What::Mic, json!({ "q": "", "listen": true }));
    later(40, move || { link::unask(id); heard(id, "", "timeout"); });
    Some(id)
}
/// The chat's My cards, worked out by the extension.
pub fn cards(to: Reply) {
    if link::away() { return to.send(json!({ "ok": false, "error": "My cards come from the extension. Open the browser with Personal ClickUp Manager in it." })); }
    let id = put(What::Json(to, "My cards need Personal ClickUp Manager 5.0.6 or newer in the browser."), json!({ "q": "\u{1}cards", "past": "", "files": [] }));
    later(25, move || { link::unask(id); answer(id, &json!({ "ok": false, "error": NO_CHROME }).to_string()); });
}
pub fn describe(text: &str, to: Reply) {
    let id = put(What::Json(to, "The AI couldn't write it just now."), json!({ "q": "\u{1}clientdesc", "past": "", "files": [{ "kind": "text", "name": "Description", "text": text.chars().take(20_000).collect::<String>() }] }));
    later(90, move || { link::unask(id); answer(id, &json!({ "ok": false, "error": NO_CHROME }).to_string()); });
}

pub fn answer(id: i64, text: &str) {
    let Some(what) = OPEN.lock().unwrap().remove(&id) else { return };
    match what {
        What::Mic => {}
        What::Json(to, none) => to.send(serde_json::from_str(text).ok().filter(Value::is_object).unwrap_or(json!({ "ok": false, "error": none }))),
        What::Chat => {
            let text: String = text.chars().take(2000).collect();
            if !page::chat_open() { pet::say(&text); } // closed meanwhile: he says it himself (and the chat keeps it)
            page::tell(Kind::Chat, "answer", json!({ "id": id, "text": text }));
        }
    }
}
fn heard(id: i64, text: &str, error: &str) {
    if OPEN.lock().unwrap().remove(&id).is_none() { return; }
    page::tell(Kind::Chat, "heard", json!({ "id": id, "text": text.chars().take(400).collect::<String>(), "error": error.chars().take(40).collect::<String>() }));
    page::front();
}
/// What came back.
pub fn answered(list: &Value) {
    for a in list.as_array().into_iter().flatten().take(5) {
        let Some(id) = a["id"].as_i64() else { continue };
        let s = |k: &str| a[k].as_str().unwrap_or("");
        if a.get("heard").is_some() || a.get("listenErr").is_some() { heard(id, s("heard"), s("listenErr")); }
        else if a["plan"].is_object() {
            // only for a question of the chat that is still open, with PC commands allowed
            if !win::is("pcCmds", false) || !matches!(OPEN.lock().unwrap().get(&id), Some(What::Chat)) { continue; }
            let v = a["plan"].clone();
            std::thread::spawn(move || answer(id, &plan::offer(&v)));
        } else { answer(id, s("text")); }
    }
}
