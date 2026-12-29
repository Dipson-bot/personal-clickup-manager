// PC commands for Ranky (right-click Ranky › Allow PC commands, off until ticked): lock, sleep, volume, open an app or
// website, close all apps, restart, shut down, sign out - on Windows, Mac and Linux.
// What was said is matched to a FIXED list of actions; the words never become a command line. Closing apps asks each
// app to close (it can still offer to save), nothing is force-killed. Restart / shut down / sign out / close all need a "yes".
const cp = require("child_process");

// "the words" -> { act, arg }; null = not a PC command (it goes to Ranky's chat as usual)
const NOT_APP = /\b(timer|task|tracking|tracker|break|meeting|day|work|next|report|focus)\b/; // "start my timer", "open my next task": the extension's
function parse(text) {
  const t = String(text || "").toLowerCase().replace(/[^\w\s.'-]/g, " ").split(/\s+/).map((w) => w.replace(/\.+$/, "")).filter(Boolean).join(" ");
  if (!t) return null;
  const PCW = "(pc|computer|laptop|machine|system|desktop|mac|everything)";
  if (new RegExp("\\b(shut ?down|shot down|turn off|power off|switch off)\\b.*\\b" + PCW + "\\b|^(shut ?down|power off)( now)?$|\\bshut (it|everything) down\\b").test(t)) return { act: "shutdown" };
  if (new RegExp("\\b(restart|reboot)\\b( the| my)? " + PCW + "\\b|^(restart|reboot)( now)?$").test(t)) return { act: "restart" };
  if (/\b(sign|log) (me )?(out|off)\b/.test(t)) return { act: "signout" };
  if (new RegExp("\\block\\b.*\\b(" + PCW.slice(1, -1) + "|screen)\\b|^lock( it| up)?$").test(t)) return { act: "lock" };
  if (new RegExp("\\b(sleep|suspend|hibernate)\\b.*\\b" + PCW + "\\b|^(go to )?sleep$|\\bput (the |my )?" + PCW + " to sleep\\b").test(t)) return { act: "sleep" };
  if (/\b(close|quit|exit|shut)\b.*\b(all|everything|every app|every window)\b/.test(t)) return { act: "closeall" };
  if (/\bunmute\b/.test(t)) return { act: "unmute" };
  if (/\bmute\b/.test(t) && !/\bmute (the )?(notification|slack|ranky)/.test(t)) return { act: "mute" };
  if (/\b(volume|sound) up\b|\b(turn|make) (it |the volume |the sound )?(up|louder)\b|\blouder\b|\bincrease (the )?volume\b/.test(t)) return { act: "volup" };
  if (/\b(volume|sound) down\b|\b(turn|make) (it |the volume |the sound )?(down|quieter|softer)\b|\bquieter\b|\b(decrease|lower) (the )?volume\b/.test(t)) return { act: "voldown" };
  const m = t.match(/^(?:please |can you |could you )?(open|launch|start|run) (?:up )?(?:the |my )?(.{2,40})$/);
  if (m && !NOT_APP.test(m[2])) return { act: "open", arg: m[2].replace(/ (app|application|program|please)$/, "").trim() };
  return null;
}
const RISKY = { shutdown: 1, restart: 1, signout: 1, closeall: 1 };
const COUNTDOWN = { shutdown: 1, restart: 1, signout: 1 }; // after the "yes": 15 s to change your mind
const WHAT = { shutdown: "shut down the computer", restart: "restart the computer", signout: "sign you out", closeall: "close all your apps" };

const SITES = { youtube: "https://www.youtube.com", gmail: "https://mail.google.com", google: "https://www.google.com", clickup: "https://app.clickup.com",
  github: "https://github.com", "google drive": "https://drive.google.com", drive: "https://drive.google.com", "google docs": "https://docs.google.com",
  "google sheets": "https://sheets.google.com", "google calendar": "https://calendar.google.com", calendar: "https://calendar.google.com", linkedin: "https://www.linkedin.com", facebook: "https://www.facebook.com" };
const APPS = {
  win32: { chrome: "chrome", "google chrome": "chrome", edge: "msedge", firefox: "firefox", notepad: "notepad", calculator: "calc", "file explorer": "explorer", explorer: "explorer", files: "explorer",
    "my files": "explorer", settings: "ms-settings:", word: "winword", excel: "excel", powerpoint: "powerpnt", outlook: "outlook", teams: "msteams:", slack: "slack:", spotify: "spotify:", terminal: "wt", "task manager": "taskmgr", paint: "mspaint" },
  darwin: { chrome: "Google Chrome", "google chrome": "Google Chrome", safari: "Safari", firefox: "Firefox", calculator: "Calculator", finder: "Finder", files: "Finder", "my files": "Finder",
    settings: "System Settings", terminal: "Terminal", notes: "Notes", word: "Microsoft Word", excel: "Microsoft Excel", powerpoint: "Microsoft PowerPoint", outlook: "Microsoft Outlook", teams: "Microsoft Teams", slack: "Slack", spotify: "Spotify", mail: "Mail" },
  linux: { chrome: "google-chrome", "google chrome": "google-chrome", firefox: "firefox", calculator: "gnome-calculator", files: "nautilus", "my files": "nautilus", "file manager": "nautilus",
    settings: "gnome-control-center", terminal: "x-terminal-emulator", slack: "slack", spotify: "spotify" },
};
// a website: a known name or something.com / "something dot com"
function siteOf(a) {
  if (SITES[a]) return SITES[a];
  const d = a.replace(/ dot /g, ".").replace(/\s+/g, "");
  return /^[a-z0-9-]+(\.[a-z0-9-]+)*\.(com|net|org|io|co|ai|app|dev|uk|au|in|np)$/.test(d) ? "https://" + d : "";
}

const run = (file, args) => new Promise((ok) => {
  try { cp.execFile(file, args, { windowsHide: true, timeout: 20000 }, (e) => ok(!e)); } catch (e) { ok(false); }
});
const ps = (cmd) => run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", cmd]);
const osa = (src) => run("osascript", ["-e", src]);
const first = async (...tries) => { for (const f of tries) if (await f()) return true; return false; };

// does it; resolves { ok, say }. os = process.platform; openUrl = Electron's shell.openExternal
async function exec(cmd, os, openUrl) {
  const a = cmd.act, W = os === "win32", M = os === "darwin";
  const VK = (k, n) => ps("$w=New-Object -ComObject WScript.Shell; 1.." + n + " | % { $w.SendKeys([char]" + k + ") }");
  const done = (ok, yes, no) => ({ ok, say: ok ? yes : no });
  if (a === "lock") return done(await (W ? run("rundll32.exe", ["user32.dll,LockWorkStation"]) : M ? run("pmset", ["displaysleepnow"]) : first(() => run("loginctl", ["lock-session"]), () => run("xdg-screensaver", ["lock"]))), "Locked.", "I couldn't lock the screen on this computer.");
  if (a === "sleep") return done(await (W ? run("rundll32.exe", ["powrprof.dll,SetSuspendState", "0,1,0"]) : M ? run("pmset", ["sleepnow"]) : run("systemctl", ["suspend"])), "Good night!", "I couldn't put the computer to sleep.");
  if (a === "mute" || a === "unmute") return done(await (W ? VK(173, 1) : M ? osa("set volume output muted " + (a === "mute")) : first(() => run("pactl", ["set-sink-mute", "@DEFAULT_SINK@", a === "mute" ? "1" : "0"]), () => run("amixer", ["-q", "sset", "Master", a === "mute" ? "mute" : "unmute"]))), a === "mute" ? "Muted." : "Sound's back on.", "I couldn't change the sound here.");
  if (a === "volup" || a === "voldown") { const up = a === "volup"; return done(await (W ? VK(up ? 175 : 174, 5) : M ? osa("set volume output volume ((output volume of (get volume settings)) " + (up ? "+" : "-") + " 10)") : first(() => run("pactl", ["set-sink-volume", "@DEFAULT_SINK@", up ? "+10%" : "-10%"]), () => run("amixer", ["-q", "sset", "Master", up ? "10%+" : "10%-"]))), up ? "Louder." : "Quieter.", "I couldn't change the volume here."); }
  if (a === "open") {
    const name = String(cmd.arg || ""), site = siteOf(name), app = (APPS[os] || {})[name];
    if (site && !app) { try { await openUrl(site); return { ok: true, say: "Opening " + name + "." }; } catch (e) { return { ok: false, say: "I couldn't open " + name + "." }; } }
    const safe = app || (/^[a-z0-9 .+-]{2,40}$/.test(name) ? name : "");
    if (!safe || /^(logoff|shutdown|tsdiscon|rundll32|rwinsta)(\.exe)?$/.test(safe.replace(/ /g, ""))) return { ok: false, say: "I don't know how to open that." };
    // a name we don't know: only if this computer has it (Windows would otherwise pop up a "cannot find" box)
    const has = app || (W ? await run("where.exe", ["/q", safe.replace(/ /g, "")]) : M ? true : await run("sh", ["-c", 'command -v "$0" >/dev/null', safe.replace(/ /g, "-")]));
    const ok = has && await (W ? run("cmd.exe", ["/d", "/c", "start", "", app || safe.replace(/ /g, "")]) : M ? run("open", ["-a", app || safe.replace(/\b\w/g, (c) => c.toUpperCase())]) : run(app || safe.replace(/ /g, "-"), []));
    if (!ok && !app && site) { try { await openUrl(site); return { ok: true, say: "Opening " + name + "." }; } catch (e) {} }
    return done(ok, "Opening " + name + ".", "I couldn't find " + name + " on this computer.");
  }
  if (a === "closeall") {
    // every app with a window, except this app (Ranky) and the desktop itself; each one is asked to close, like clicking its X
    const ok = W ? await ps("Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.Id -ne " + process.pid + " -and $_.ProcessName -notmatch '^(explorer|ClickUp Tracker|electron|TextInputHost|ShellExperienceHost|SearchHost|StartMenuExperienceHost|ApplicationFrameHost|SystemSettings)$' } | ForEach-Object { [void]$_.CloseMainWindow() }")
      : M ? await osa('tell application "System Events" to set ns to name of every application process whose background only is false and name is not "Finder" and name is not "ClickUp Tracker" and name is not "Electron"\nrepeat with n in ns\ntry\ntell application n to quit\nend try\nend repeat')
      : await run("sh", ["-c", "command -v wmctrl >/dev/null && wmctrl -l | awk '{print $1}' | while read w; do wmctrl -i -c \"$w\"; done"]);
    return done(ok, "Closing your apps. Any with unsaved work will ask you first.", os === "linux" ? "To close apps on Linux I need the wmctrl tool (sudo apt install wmctrl)." : "I couldn't close the apps.");
  }
  if (a === "shutdown") return done(await (W ? run("shutdown.exe", ["/s", "/t", "0"]) : M ? osa('tell application "System Events" to shut down') : run("systemctl", ["poweroff"])), "Shutting down. Bye!", "I couldn't shut down the computer.");
  if (a === "restart") return done(await (W ? run("shutdown.exe", ["/r", "/t", "0"]) : M ? osa('tell application "System Events" to restart') : run("systemctl", ["reboot"])), "Restarting. See you soon!", "I couldn't restart the computer.");
  if (a === "signout") return done(await (W ? run("shutdown.exe", ["/l"]) : M ? osa('tell application "System Events" to log out') : first(() => run("gnome-session-quit", ["--logout", "--no-prompt"]), () => run("loginctl", ["terminate-session", process.env.XDG_SESSION_ID || ""]))), "Signing you out.", "I couldn't sign you out.");
  return { ok: false, say: "I can't do that one." };
}

const YES = /^(yes|yeah|yep|yup|sure|ok|okay|confirm|confirmed|do it|go ahead|yes please|yes do it|absolutely)\b/;
const NO = /^(no|nope|nah|don't|do not|cancel|stop|wait|never ?mind|not now|abort)\b/;
module.exports = { parse, exec, siteOf, APPS, RISKY, COUNTDOWN, WHAT, YES, NO };
