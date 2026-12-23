//! The tracker's rules, the same as desktop-tracker/src (clickup.js, app.js, main.js).
use crate::win;
use regex_lite::Regex;
use std::sync::LazyLock;

macro_rules! re { ($n:ident, $p:expr) => { static $n: LazyLock<Regex> = LazyLock::new(|| Regex::new($p).unwrap()); }; }
re!(EXTRA, r"(?i)extra\s*\(?\s*s?\s*\)?\s*-?\s*tasks?\b");
re!(EXTRA2, r"(?i)^\W*(?:(?:daily|weekly|recurring|monthly)\s+)?extras?\s+(?:time\s+)?tracking\b");
re!(NOT_EXTRA, r"(?i)^\s+(?:for|of|on|in|to|the|a|an|and|section|page|list|feature|button|field|column|code|events?|setup|script|pixel|tags?)\b");
re!(DONE, r"(?i)^(closed|done|complete|completed|resolved|shipped|approved)$");
re!(FIELD, r"(?i)^[ \t>*_#-]*(?:\*\*|__)?\s*(client\s+description|pre\s+description|pre\s+file|checklist\s+file|description|file)\s*(?:\*\*|__)?\s*:");
re!(OPEN_Q, "^\\s*(?:\\*\\*|__)?\\s*[\"“”„]");
re!(CLOSE_Q, "[\"“”][ \\t*_]*(?:\\n|$)");
re!(LINK, "(?i)https?://[^\\s\"“”<>)\\]]+|\\b(?:[a-z0-9-]+\\.)+[a-z]{2,}(?:/[^\\s\"“”<>)\\]]*)?");
re!(FILE_NAME, r"(?i)\.(png|jpe?g|gif|pdf|docx?|xlsx?|csv|txt)$");
re!(HAS_DESC, "(?i)(?:^|\\n)[ \\t*_>-]*Description\\s*:\\s*[*_]*\\s*\"([\\s\\S]*?)\"");
re!(HAS_FILE, "(?i)(?:^|\\n)[ \\t*_>-]*File\\s*:\\s*[*_]*\\s*\"([\\s\\S]*?)\"");

pub fn is_extra(name: &str) -> bool {
    let n = name.replace('\u{a0}', " ");
    [&*EXTRA, &*EXTRA2].iter().any(|r| r.find_iter(&n).any(|m| !NOT_EXTRA.is_match(&n[m.end()..])))
}
pub fn is_done(status: &str) -> bool { DONE.is_match(status) }

/// Team rule: a description with a File: line can't be completed until that line holds a link.
pub fn file_link_missing(desc: &str) -> bool {
    let d = desc.replace("\r\n", "\n").replace('\r', "\n").replace('\u{a0}', " ");
    let l: Vec<&str> = d.split('\n').collect();
    let Some(i) = l.iter().position(|x| FIELD.captures(x).is_some_and(|m| m[1].eq_ignore_ascii_case("file"))) else { return false };
    let mut val = FIELD.replace(l[i], "").into_owned();
    for x in l[i + 1..].iter().take_while(|x| !FIELD.is_match(x)) { val += "\n"; val += x; }
    // a quoted value ends at its closing quote (notes written below it don't count)
    if let Some(q) = OPEN_Q.find(&val) { let rest = &val[q.end()..]; val = rest[..CLOSE_Q.find(rest).map_or(rest.len(), |m| m.start())].to_string(); }
    !LINK.find_iter(&val).any(|u| u.as_str().to_lowercase().starts_with("http") || !FILE_NAME.is_match(u.as_str()))
}
/// Description: or File: has something written in it.
pub fn has_words(desc: &str) -> bool {
    [&*HAS_DESC, &*HAS_FILE].iter().any(|r| r.captures(desc).is_some_and(|m| m[1].chars().any(|c| !c.is_whitespace() && c != '*' && c != '_')))
}

// ---------- times ----------
/// "1h 5m"
pub fn dur(ms: i64) -> String { let m = (ms.max(0) + 30_000) / 60_000; let (h, m) = (m / 60, m % 60); if h == 0 { format!("{m}m") } else if m == 0 { format!("{h}h") } else { format!("{h}h {m}m") } }
/// "1h05" for the strip
pub fn short(ms: i64) -> String { let m = (ms.max(0) + 30_000) / 60_000; let (h, m) = (m / 60, m % 60); if h == 0 { format!("{m}m") } else if m == 0 { format!("{h}h") } else { format!("{h}h{m:02}") } }
fn work_days(from: i64, to: i64) -> i64 {
    if from <= 0 || to < from { return 1; }
    let (mut wk, mut all) = (0, 0);
    let end = win::day(to, 0, 12);
    let mut d = win::day(from, 0, 12);
    while d <= end && all < 400 { all += 1; if !matches!(win::local(d).wDayOfWeek, 0 | 6) { wk += 1; } d = win::day(d, 1, 12); }
    if wk > 0 { wk } else { all.max(1) }
}

#[derive(Clone, Default, Debug)]
pub struct Task { pub name: String, pub url: String, pub client: String, pub desc: String, pub status: String, pub list: String, pub estimate: i64, pub subtasks: i64, pub start: i64, pub due: i64, pub closed_today: i64, pub closed_all: Option<i64>, pub extra: bool }
#[derive(Clone, Default, Debug)]
pub struct Now { pub tracked: i64, pub est: i64, pub over: bool, pub today: i64, pub target: i64, pub task_today: i64, pub share: i64 }
/// Where the running task and the day stand. `start` 0 = no timer.
pub fn numbers(t: &Task, start: i64, today_closed: i64, target: i64, at: i64) -> Now {
    let day0 = win::day(at, 0, 0);
    let (live, live_today) = if start > 0 { ((at - start).max(0), (at - start.max(day0)).max(0)) } else { (0, 0) };
    let task_today = t.closed_today + live_today;
    let tracked = t.closed_all.unwrap_or(t.closed_today) + live + t.subtasks;
    // today's share: what was left of its estimate this morning, over the working days to its due date
    let before = t.closed_all.map_or(t.subtasks, |a| (a + t.subtasks - t.closed_today).max(0));
    let left = t.estimate - before;
    let share = if t.estimate <= 0 || left <= 0 { 0 } else if t.due < day0 { left } else { left / work_days(day0, t.due) };
    Now { tracked, est: t.estimate, over: t.estimate > 0 && tracked - t.estimate >= 60_000, today: today_closed + live_today, target, task_today, share }
}
impl Now {
    pub fn text(&self) -> String { if self.est <= 0 { dur(self.tracked) } else if self.over { format!("+{} over", dur(self.tracked - self.est)) } else { format!("{} / {}", dur(self.tracked), dur(self.est)) } }
}
/// Light blue at the start, green at the estimate, then amber to red.
pub fn colour(p: f32, no_red: bool) -> u32 {
    let (h, s, l) = if p <= 1.0 { let t = p.max(0.0); (200.0 - 70.0 * t, 78.0 - 18.0 * t, 66.0 - 20.0 * t) } else if no_red || p <= 1.07 { (130.0, 60.0, 46.0) } else { let t = ((p - 1.07) / 0.35).min(1.0); (130.0 - 130.0 * t, 60.0 + 12.0 * t, 46.0 + 6.0 * t) };
    let (s, l) = (s / 100.0, l / 100.0);
    let a = s * f32::min(l, 1.0 - l);
    let f = |n: f32| { let k = (n + h / 30.0) % 12.0; ((l - a * (k - 3.0).min(9.0 - k).clamp(-1.0, 1.0)) * 255.0).round() as u32 };
    f(0.0) << 16 | f(8.0) << 8 | f(4.0)
}
/// Two spellings of the same business ("Acme HVAC" / "acme-hvac").
pub fn same_name(a: &str, b: &str) -> bool {
    let k = |s: &str| s.to_lowercase().chars().filter(char::is_ascii_alphanumeric).collect::<String>();
    let (a, b) = (k(a), k(b));
    a.len() >= 3 && (a == b || a.len() >= 4 && b.len() >= 4 && (a.starts_with(&b) || b.starts_with(&a)))
}

#[cfg(test)]
mod tests {
    use super::*;
    // Checked against the full tracker's own code: dev-tools/t_rust_rules.js writes the cases.
    #[test]
    fn same_as_the_full_tracker() {
        let Ok(f) = std::env::var("PCM_CASES") else { return };
        let c: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(f).unwrap()).unwrap();
        for x in c["extra"].as_array().unwrap() { assert_eq!(is_extra(x[0].as_str().unwrap()), x[1] == true, "extra {x}"); }
        for x in c["file"].as_array().unwrap() { assert_eq!(file_link_missing(x[0].as_str().unwrap()), x[1] == true, "file {x}"); }
        for x in c["dur"].as_array().unwrap() { let m = x[0].as_i64().unwrap(); assert_eq!((dur(m).as_str(), short(m).as_str()), (x[1].as_str().unwrap(), x[2].as_str().unwrap())); }
        let n = c["num"].as_array().unwrap();
        for x in n {
            let g = |k: &str| x[k].as_i64().unwrap_or(0);
            let t = Task { estimate: g("est"), subtasks: g("subs"), due: g("due"), closed_today: g("ct"), closed_all: x["ca"].as_i64(), ..Default::default() };
            let r = numbers(&t, g("start"), g("tc"), 25_200_000, g("at"));
            assert_eq!((r.tracked, r.over, r.today, r.task_today), (g("tracked"), x["over"] == true, g("today"), g("todayTask")), "{x}");
            assert!((r.share - g("share")).abs() <= 1, "share {} {x}", r.share);
        }
        assert!(n.len() > 20);
    }
    #[test]
    fn colours_go_blue_green_red() {
        let c = |p, r| { let v = colour(p, r); [(v >> 16) as u8, (v >> 8) as u8, v as u8] };
        assert!(c(0.0, false)[2] > 200 && c(1.0, false)[1] > 150 && c(2.0, false)[0] > 200 && c(2.0, true)[1] > 150);
    }
}
