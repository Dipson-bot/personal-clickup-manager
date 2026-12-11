// ClickUp Tracker - desktop companion to the Personal ClickUp Manager extension.
// One small always-on-top window that stays exactly where you put it, with real
// transparency, plus a tray icon. All ClickUp calls happen here in the main
// process; the window only gets the data it shows (never the token).
"use strict";

const { app, BrowserWindow, Tray, Menu, ipcMain, screen, safeStorage, nativeImage, shell, nativeTheme, dialog } = require("electron");
// Linux: see-through windows (the desktop Ranky) need this before the app starts, or they paint a black box.
if (process.platform === "linux") app.commandLine.appendSwitch("enable-transparent-visuals");
const path = require("path");
const http = require("http");
const fs = require("fs");
const { ClickUp } = require("./clickup");
const clientdirs = require("./clientdirs");
const extupdate = require("./extupdate");
require("./descfmt"); // the extension's lib-descfmt.js (kept identical; t_tracker_descfmt checks): the team's description format

// Start with the computer. Windows / macOS: Electron's login item. Linux has none,
// so the freedesktop way: a .desktop file in ~/.config/autostart (GNOME, Cinnamon,
// KDE, Xfce all read it). An AppImage starts from its own file ($APPIMAGE), a
// .deb / .rpm install from the installed program.
const linuxAutostart = () => path.join(process.env.XDG_CONFIG_HOME || path.join(require("os").homedir(), ".config"), "autostart", "clickup-tracker.desktop");
function loginGet() {
  if (process.platform !== "linux") return !!app.getLoginItemSettings().openAtLogin;
  try { return fs.existsSync(linuxAutostart()); } catch (e) { return false; }
}
function loginSet(on) {
  if (process.platform !== "linux") { app.setLoginItemSettings({ openAtLogin: !!on }); return; }
  const f = linuxAutostart();
  if (!on) { try { fs.unlinkSync(f); } catch (e) {} return; }
  const exe = process.env.APPIMAGE || process.execPath;
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, "[Desktop Entry]\nType=Application\nName=ClickUp Tracker\nExec=\"" + exe.replace(/"/g, '\\"') + "\"\nX-GNOME-Autostart-enabled=true\nNoDisplay=false\nTerminal=false\n");
}

if (!app.requestSingleInstanceLock()) { app.quit(); }

// "slim" = the one-line strip (same as on the taskbar), used off the taskbar and on Mac.
const SIZES = { normal: [340, 124], compact: [300, 92], slim: [300, 46] };
const STYLES = ["B", "L", "F", "H", "J"];
const BIG = [460, 640];
const SETUP = [400, 300];
const REPO = "Dipson-bot/personal-clickup-manager";

// ---------- settings (userData/settings.json) ----------
const settingsFile = () => path.join(app.getPath("userData"), "settings.json");
let settings = { size: "slim", stripStyle: "B", stripAnim: true, opacity: 0.92, targetHours: 7, bounds: null, teamId: null, tokenEnc: null, commentsSeen: {} };
function loadSettings() {
  try {
    const saved = JSON.parse(fs.readFileSync(settingsFile(), "utf8"));
    // Up to 0.2.0 "Normal" was the default and got saved with everything else:
    // move those copies to the new default (the slim strip) once.
    if (saved && saved.stripStyle === undefined && saved.size === "normal") {
      saved.size = "slim";
      const b = saved.bounds; // keep its bottom-right corner where it was
      if (b && b.width && b.height) saved.bounds = { x: b.x + b.width - SIZES.slim[0], y: b.y + b.height - SIZES.slim[1], width: SIZES.slim[0], height: SIZES.slim[1] };
    }
    settings = { ...settings, ...saved };
  } catch (e) {}
}
let saveTimer = null;
function saveSettings() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => { try { fs.writeFileSync(settingsFile(), JSON.stringify(settings, null, 2)); } catch (e) {} }, 300);
}
// The ClickUp token is encrypted by the operating system (DPAPI on Windows,
// Keychain on macOS, the keyring on Linux).
function getToken() {
  if (!settings.tokenEnc) return null;
  try { return safeStorage.decryptString(Buffer.from(settings.tokenEnc, "base64")); } catch (e) { return null; }
}
function setToken(t) {
  settings.tokenEnc = t ? safeStorage.encryptString(t).toString("base64") : null;
  saveSettings();
}

// ---------- window ----------
let win = null, tray = null, cu = null;
let expanded = false, beforeBig = null;
function smallSize() { return SIZES[settings.size] || SIZES.normal; }

// ---------- on the taskbar (Windows) ----------
// The taskbar is the part of the screen outside the work area. A strip the
// height of the taskbar sits inside it (left/right slidable, remembered) and is
// kept above it: the taskbar is "always on top" too, so whenever Windows puts
// it back in front the strip is put back above it a moment later. A taskbar on
// the left/right edge (too narrow) or set to auto-hide has no band to sit in -
// then it's the normal floating window.
const STRIP_W = 300;
function taskbarOf(display) {
  const b = display.bounds, wa = display.workArea;
  if (wa.y + wa.height < b.y + b.height) return { x: b.x, y: wa.y + wa.height, width: b.width, height: b.y + b.height - (wa.y + wa.height) };
  if (wa.y > b.y) return { x: b.x, y: b.y, width: b.width, height: wa.y - b.y };
  return null;
}
// The screen whose taskbar holds the strip: the one it was last dragged onto
// (an external monitor's taskbar too), else the main screen.
function dockDisplay() {
  const d = settings.dockDisplay != null && screen.getAllDisplays().find((x) => x.id === settings.dockDisplay && taskbarOf(x));
  return d || screen.getPrimaryDisplay();
}
const canDock = () => process.platform === "win32" && !!taskbarOf(dockDisplay());
const docked = () => !!cu && settings.dock !== false && canDock();
function dockBounds() {
  const tb = taskbarOf(dockDisplay());
  const h = Math.max(26, Math.min(48, tb.height - 6)), w = STRIP_W;
  const off = settings.dockX != null ? Number(settings.dockX) : 170; // clear of Windows' own Widgets corner
  const x = Math.round(Math.max(tb.x, Math.min(tb.x + tb.width - w, tb.x + off)));
  return { x, y: tb.y + Math.round((tb.height - h) / 2), width: w, height: h };
}
// ---------- the hover card's room ----------
// Growing the window when the pointer came onto the strip (and shrinking it when
// it left) flickered on Windows: a see-through window that moves and resizes at
// once paints a frame or two of the old picture. Now the strip's window keeps
// the card's room above it (below it at the top of the screen) all the time:
// that part is see-through and lets every click through to what's underneath,
// and hovering only shows or hides the card inside. Nothing moves, so nothing
// can flicker. Only the strip (on the taskbar, or the Slim size); the other sizes
// and the bigger view are ordinary windows.
const CARD_ROOM = 264; // the tallest hover card (peekH) + the gap
let room = null; // { dir: "up" | "down", h } while the window holds the card's room
let cardH = 0, solid = null;
// The see-through room needs the graphics card to draw see-through windows. Without
// it (old driver, remote desktop, a virtual machine) the room shows as a black box,
// so the card then grows the window on hover instead. Also a switch in the tray.
const seeThroughOk = () => {
  if (settings.cardRoom === false) return false;
  try { return /^enabled/.test(String(app.getGPUFeatureStatus().gpu_compositing || "")); } catch (e) { return true; }
};
const stripTall = () => !!cu && !expanded && (docked() || settings.size === "slim") && seeThroughOk();
// The strip's own place, from the window's.
function baseOf(full) {
  if (!room) return full;
  return { x: full.x, y: room.dir === "up" ? full.y + room.h : full.y, width: full.width, height: full.height - room.h };
}
function withRoom(base) {
  const disp = screen.getDisplayMatching(base);
  const dir = base.y - CARD_ROOM >= disp.bounds.y ? "up" : "down";
  room = { dir, h: CARD_ROOM };
  return { x: base.x, y: dir === "up" ? base.y - CARD_ROOM : base.y, width: base.width, height: base.height + CARD_ROOM };
}
// Put the window at a strip place: with the card's room when it's the strip.
function placeStrip(base) {
  if (!win || win.isDestroyed()) return;
  if (stripTall()) {
    const want = withRoom(base), cur = win.getBounds();
    if (cur.x !== want.x || cur.y !== want.y || cur.width !== want.width || cur.height !== want.height) win.setBounds(want);
    setSolid(false);
  } else {
    room = null;
    const cur = win.getBounds();
    if (cur.x !== base.x || cur.y !== base.y || cur.width !== base.width || cur.height !== base.height) win.setBounds(base);
    setSolid(true);
  }
}
// Clicks: caught only where something is drawn (the strip, the open card).
function setSolid(on) {
  if (!win || win.isDestroyed() || solid === on) return;
  solid = on;
  if (on) win.setIgnoreMouseEvents(false);
  else win.setIgnoreMouseEvents(true, { forward: true });
}
function keepOnTop() {
  // On the taskbar always; floating while the pointer is on it, so a tooltip or
  // another always-on-top window can't cover the hover card being read.
  if (!win || win.isDestroyed() || !win.isVisible() || !(docked() || pointerIn)) return;
  win.setAlwaysOnTop(true, docked() ? "screen-saver" : "floating");
  win.moveTop();
}
function setDock(on) {
  settings.dock = !!on; saveSettings();
  expanded = false; beforeBig = null;
  recreate();
  send("settings", publicSettings());
}

// A Mac has no taskbar: the time lives in the menu bar, and the floating strip
// (which on Windows sits on the taskbar) would just hang at the bottom of the
// screen. So on a Mac the strip is off unless chosen in the menu-bar menu.
const isMac = process.platform === "darwin";
function stripWanted() { return !settings.hiddenByExt && (!isMac || settings.macStrip === true); }
// A saved place is used only if most of the window is on a screen that is there now.
function onSomeScreen(b) {
  if (!b || !(b.width > 0) || !(b.height > 0)) return false;
  return screen.getAllDisplays().some((d) => {
    const a = d.workArea, ix = Math.min(b.x + b.width, a.x + a.width) - Math.max(b.x, a.x), iy = Math.min(b.y + b.height, a.y + a.height) - Math.max(b.y, a.y);
    return ix > b.width / 2 && iy > b.height / 2;
  });
}
function createWindow() {
  const [w, h] = cu ? smallSize() : SETUP;
  const wa = screen.getPrimaryDisplay().workArea;
  const dock = docked();
  const b0 = dock ? dockBounds() : onSomeScreen(settings.bounds) && cu ? { ...settings.bounds, width: w, height: h } : { x: wa.x + wa.width - w - 16, y: wa.y + wa.height - h - 16, width: w, height: h };
  room = null; solid = null; cardH = 0;
  const b = stripTall() ? withRoom({ ...b0, width: dock ? b0.width : w, height: dock ? b0.height : h }) : b0;
  win = new BrowserWindow({
    x: b.x, y: b.y, width: room ? b.width : dock ? b.width : cu ? w : SETUP[0], height: room ? b.height : dock ? b.height : cu ? h : SETUP[1],
    frame: false, transparent: true, resizable: false, maximizable: false, fullscreenable: false,
    // On the taskbar the strip is only ~42 px tall: without a thick frame Windows
    // does not hold it to its minimum window height (which made it 64 px).
    thickFrame: !dock, minHeight: dock ? 20 : undefined,
    alwaysOnTop: true, skipTaskbar: true, show: false, hasShadow: !room, // a shadow on a see-through window flashes when it changes
    title: "ClickUp Tracker", backgroundColor: "#00000000",
    webPreferences: { preload: path.join(__dirname, "preload.js"), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.setAlwaysOnTop(true, dock ? "screen-saver" : "floating");
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  win.setOpacity(dock ? 1 : Number(settings.opacity) || 1);
  win.loadFile(path.join(__dirname, "index.html"));
  win.once("ready-to-show", () => { if (stripWanted()) win.showInactive(); });
  setSolid(!room);
  // Remember where it is (only the small window's place).
  const remember = () => {
    if (!win || expanded || !cu || peekBase) return; // not while the hover card has it grown
    if (docked()) {
      // Slide along the taskbar only: keep the new left/right place, snap back into the band.
      // Dropped on another screen's taskbar: it stays there.
      const nb = baseOf(win.getBounds());
      const on = screen.getDisplayNearestPoint({ x: Math.round(nb.x + nb.width / 2), y: Math.round(nb.y + nb.height / 2) });
      if (taskbarOf(on)) settings.dockDisplay = on.id;
      const tb = taskbarOf(dockDisplay());
      settings.dockX = nb.x - tb.x; saveSettings();
      placeStrip(dockBounds());
      return;
    }
    settings.bounds = baseOf(win.getBounds()); saveSettings();
  };
  win.on("moved", remember);
  rememberPlace = remember;
  if (process.env.PCM_DEMO) { const log = (w) => console.log("[demo] " + w + " " + JSON.stringify(win && win.getBounds())); win.on("move", () => log("move")); win.on("resize", () => log("resize")); log("created dock=" + dock); }
  win.on("blur", () => setTimeout(keepOnTop, 150));
  win.on("resized", remember);
  win.on("closed", () => { win = null; });
}
// Bigger view: grows away from the screen edges, then goes back to exactly the
// same place and size.
function setExpanded(on) {
  if (process.env.PCM_DEMO) console.log("[demo] setExpanded " + on);
  if (!win || !cu || on === expanded) return;
  if (on) {
    beforeBig = baseOf(win.getBounds());
    room = null; setSolid(true);
    const wa = screen.getDisplayMatching(beforeBig).workArea;
    const w = Math.min(BIG[0], wa.width), h = Math.min(BIG[1], wa.height);
    const x = Math.max(wa.x, Math.min(beforeBig.x, wa.x + wa.width - w));
    const y = Math.max(wa.y, Math.min(beforeBig.y + beforeBig.height - h, wa.y + wa.height - h));
    expanded = true;
    win.setBounds({ x, y, width: w, height: h });
    win.setOpacity(1);
  } else {
    expanded = false;
    // Opened from the menu bar while the strip is hidden (Mac): hide it again.
    if (bigShownForIt && !stripWanted()) { bigShownForIt = false; if (beforeBig) placeStrip(docked() ? dockBounds() : beforeBig); win.setOpacity(Number(settings.opacity) || 1); win.hide(); return; }
    bigShownForIt = false;
    if (beforeBig) placeStrip(docked() ? dockBounds() : beforeBig);
    win.setOpacity(docked() ? 1 : Number(settings.opacity) || 1);
  }
}

// ---------- the extension's folder (Mac) ----------
// Updating the extension means writing into its folder. On Windows the folder is
// read from the browser's own settings; on a Mac that counts as reading another
// app's data, so the person picks the folder once (it is then remembered).
// The folder must hold this very extension: its manifest's key gives the id.
function extIdOfFolder(dir) {
  try {
    const m = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8"));
    if (!m.key) return "";
    const h = require("crypto").createHash("sha256").update(Buffer.from(String(m.key), "base64")).digest("hex").slice(0, 32);
    return [...h].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join("");
  } catch (e) { return ""; }
}
async function chooseExtFolder(extId) {
  const owner = win && !win.isDestroyed() ? win : undefined;
  const saved = settings.extFolders && settings.extFolders[extId];
  const r = await dialog.showOpenDialog(owner, { title: "Choose the Personal ClickUp Manager folder", message: "The folder you picked in Chrome › Extensions › Load unpacked (it has manifest.json in it)", defaultPath: saved || app.getPath("home"), properties: ["openDirectory"] });
  if (r.canceled || !r.filePaths || !r.filePaths[0]) return "";
  const dir = r.filePaths[0];
  if (!extId || extIdOfFolder(dir) !== extId) {
    await dialog.showMessageBox(owner, { type: "warning", message: "That isn't the extension's folder", detail: "Pick the Personal ClickUp Manager folder - the one you chose in Chrome › Extensions › Load unpacked. It has manifest.json directly inside." });
    return "";
  }
  settings.extFolders = Object.assign({}, settings.extFolders, { [extId]: dir });
  saveSettings();
  return dir;
}
let askingFolder = null;
async function macExtFolders(extId, op) {
  const saved = settings.extFolders && settings.extFolders[extId];
  if (saved && extIdOfFolder(saved) === extId) return [saved];
  // Asked only when an update is starting ("locate"), and at most every 3 days after a "Not now".
  if (op !== "locate" || Date.now() - (Number(settings.extFolderAskedAt) || 0) < 3 * 86400000) return [];
  if (!askingFolder) askingFolder = (async () => {
    settings.extFolderAskedAt = Date.now(); saveSettings();
    const owner = win && !win.isDestroyed() ? win : undefined;
    const r = await dialog.showMessageBox(owner, {
      type: "question", buttons: ["Choose the folder", "Not now"], defaultId: 0, cancelId: 1,
      message: "Install the new Personal ClickUp Manager for you?",
      detail: "ClickUp Tracker can put new versions of the extension into its folder by itself. Choose that folder once (the one you picked in Chrome › Extensions › Load unpacked) - it is remembered, and ClickUp Tracker never looks through your browser's files to find it.",
    });
    return r.response === 0 ? chooseExtFolder(extId) : "";
  })().finally(() => { askingFolder = null; });
  const dir = await askingFolder;
  return dir ? [dir] : [];
}

// ---------- the time in the menu bar (Mac) / the tray tooltip ----------
const fmtD = (ms) => { const m = Math.round(Math.max(0, ms) / 60000); const h = Math.floor(m / 60); return h ? h + "h" + (m % 60 ? " " + (m % 60) + "m" : "") : m + "m"; };
// With seconds (tray menu › Show seconds in the menu bar): "4h 49m 07s". Counted
// here from the timer's start time - no extra ClickUp calls.
const fmtS = (ms) => { const t = Math.floor(Math.max(0, ms) / 1000), h = Math.floor(t / 3600), m = Math.floor(t / 60) % 60, sec = String(t % 60).padStart(2, "0"); return h ? h + "h " + String(m).padStart(2, "0") + "m " + sec + "s" : m + "m " + sec + "s"; };
const secsOn = () => process.platform === "darwin" && settings.menubar !== false && !!settings.menubarSecs && settings.menubarShow !== "day";
function timeText(withSecs) {
  const fmt = withSecs ? fmtS : fmtD;
  const run = state && state.running, t = state && state.task;
  if (!run) return "";
  const tracked = (t ? (t.totalClosedMs != null ? t.totalClosedMs : t.closedMs) + (Number(t.othersMs) || 0) + (Number(t.subtasksMs) || 0) : 0) + Math.max(0, Date.now() - run.startMs), est = t ? t.estimateMs : 0;
  if (!est) return fmt(tracked);
  return tracked - est >= 60000 ? "+" + fmt(tracked - est) + " over" : fmt(tracked) + " / " + fmtD(est);
}
function paintTrayText() {
  if (!tray) return;
  const tt = timeText(), today = state && state.today ? "Today " + fmtD(state.today.closedMs + (state.running ? Math.max(0, Date.now() - state.running.startMs) : 0)) + "/" + fmtD(state.today.targetMs) : "";
  tray.setToolTip("ClickUp Tracker" + (state && state.running ? " - " + (state.running.taskName || "") + " - " + tt : " - no timer running") + (today ? " · " + today : ""));
  // Mac menu bar: this task's time and today's, e.g. "25m / 1h · 3h 10m/7h".
  const todayShort = state && state.today ? fmtD(state.today.closedMs + (state.running ? Math.max(0, Date.now() - state.running.startMs) : 0)) + "/" + fmtD(state.today.targetMs) : "";
  if (process.platform === "darwin") {
    // What the menu bar shows (tray menu › Menu bar shows): this task and today
    // (default), this task only, or today only - the menu bar is short on room.
    const what = settings.menubarShow === "task" || settings.menubarShow === "day" ? settings.menubarShow : "both";
    const task = secsOn() && what !== "day" ? timeText(true) : tt;
    const parts = what === "task" ? [task] : what === "day" ? [todayShort] : (task ? [task, todayShort] : []);
    const text = parts.filter(Boolean).join(" · ");
    // Same-width digits, so the menu bar doesn't jiggle as the seconds change.
    tray.setTitle(settings.menubar !== false && !settings.hiddenByExt && text ? " " + text : "", { fontType: "monospacedDigit" });
  }
}
// Every second while seconds are on and a timer runs; otherwise the 15 s repaint is enough.
let secsTimer = null;
function syncSecsTimer() {
  const want = secsOn() && !!(state && state.running);
  if (want && !secsTimer) secsTimer = setInterval(paintTrayText, 1000);
  else if (!want && secsTimer) { clearInterval(secsTimer); secsTimer = null; }
}

// ---------- the actions menu (the strip's ▾, the tray) ----------
function actionItems() {
  const run = state && state.running, t = (state && state.task) || {};
  const short = (s) => { s = String(s || ""); return s.length > 60 ? s.slice(0, 58) + "…" : s; };
  const go = (a) => () => doAction(a);
  const items = [];
  if (run) {
    items.push({ label: short(run.taskName) + "  ·  " + timeText(), enabled: false });
    items.push({ label: "■ Stop", click: go({ type: "stop" }) });
    if (!t.isExtra) items.push({ label: "✓ Done", click: go({ type: "complete" }) }, { label: "✓ Done today (due date set to today)", click: go({ type: "doneToday" }) });
    if (!t.isExtra && state.extra) items.push({ label: "⇄ Switch to the Extra Task (Meeting)", click: go({ type: "extra", note: "Meeting" }) }, { label: "⇄ Switch to the Extra Task", click: go({ type: "extra" }) });
    if (t.isExtra && state.last) items.push({ label: "↩ Back to " + short(state.last.name), click: go({ type: "resume" }) });
  } else {
    items.push({ label: "No timer running", enabled: false });
    for (const n of (state && state.nexts) || []) items.push({ label: "▶ " + short(n.name), click: go({ type: "start", taskId: n.id }) });
    if (state && state.extra) items.push({ label: "▶ Start the Extra Task", click: go({ type: "extra" }) });
    if (state && state.last) items.push({ label: "▶ Resume " + short(state.last.name), click: go({ type: "resume" }) });
  }
  return items;
}
// ---------- commands (typed in the comment box: /automation, /automation off) ----------
// /automation adds an Automation item to the ▾ menu: the running task completes
// itself at its estimate. The extension does the completing (its autoCompleteTasks
// and "finish a little early" time); the change reaches it with its next
// once-a-minute knock (extCmds), and it reports what is marked back (extAuto).
let extAuto = { ids: [], lead: null };
// Client notices in effect (No site changes / Work paused), from the extension.
let extNotices = [];
const ckey = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
function noticeFor(client) {
  const k = ckey(client);
  if (k.length < 3) return null;
  return extNotices.find((n) => { const x = ckey(n.client); return x === k || (x.length >= 4 && k.length >= 4 && (x.startsWith(k) || k.startsWith(x))); }) || null;
}
const extCmds = [];
// A task's automatic action, as the extension keeps it (extAuto.setup[id]):
// { mode: "complete" | "stop", when: "est" (complete only) | "after" (ms of today's
// time) | "clock" (atMs), start, due } - start / due = "keep", "today" or a day (ms),
// only for complete. null = off. The extension does the work; this is the choice.
const autoWant = new Map(); // taskId -> setup (or null = off), until the extension has it
const autoWantAt = new Map(); // taskId -> when it was asked (a choice the extension didn't take is dropped after 3 minutes)
const AUTO_DEF = { mode: "complete", when: "est", start: "keep", due: "today" }; // the default: at its estimate, due today, start as it is
const extSetup = (id) => { const s = extAuto.setup && extAuto.setup[id]; return s ? { mode: "complete", ...s } : extAuto.ids.includes(id) ? { mode: "complete", when: "est", start: "keep", due: "keep" } : null; };
function autoSetup(taskId) { const id = String(taskId); return autoWant.has(id) ? autoWant.get(id) : extSetup(id); }
const setupKey = (s) => (s ? [s.mode || "complete", s.when, s.when === "clock" ? Number(s.atMs) || 0 : s.when === "after" ? Number(s.ms) || 0 : 0, s.mode === "stop" ? "" : String(s.start), s.mode === "stop" ? "" : String(s.due)].join("|") : "");
const dayLbl = (ms) => new Date(ms).toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" });
const dayTxt = (v) => (v === "today" ? "today" : Number(v) > 0 ? dayLbl(Number(v)) : "keep as it is");
const clockTxt = (ms) => new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const durTxt = (ms) => { const m = Math.round(ms / 60000), h = Math.floor(m / 60); return h ? h + "h" + (m % 60 ? " " + (m % 60) + "m" : "") : m + "m"; };
function whenTxt(s, lead) { return s.when === "clock" ? "at " + clockTxt(s.atMs) : s.when === "after" ? "after " + durTxt(s.ms) + (s.scope === "total" ? " in all" : s.scope === "mine" ? " of your time" : " today") : "at its estimate" + lead; }
// For the ⏱ tag in the hover card.
function autoSummary(s) {
  if (!s) return "";
  if (s.mode === "stop") return "Stop timer " + whenTxt(s, "");
  return "Auto-complete " + whenTxt(s, "") + (s.start !== "keep" ? " · start " + dayTxt(s.start) : "") + (s.due !== "keep" ? " · due " + dayTxt(s.due) : "");
}
// Straight in the ▾ menu (not a submenu), for whoever turned Automation on: Off /
// Auto-complete at its estimate / Complete at… / Stop timer at…, then (for the two
// that complete) Start date and Due date - the next 14 days to pick from, as a menu
// can't hold the calendar.
function automationItems(run, t) {
  if (!settings.cheatAuto || !run || t.isExtra) return [];
  const lead = extAuto.lead && Number(extAuto.lead.min) ? " (" + extAuto.lead.min + "m early" + (extAuto.lead.vary ? ", varied" : "") + ")" : "";
  const id = String(run.taskId), cur = autoSetup(id);
  const completing = !!cur && cur.mode !== "stop";
  const dates = completing ? { start: cur.start, due: cur.due } : { start: AUTO_DEF.start, due: AUTO_DEF.due };
  const set = (next) => {
    autoWant.set(id, next); autoWantAt.set(id, Date.now());
    extCmds.push({ type: "autoComplete", taskId: id, name: String(run.taskName || "").slice(0, 200), on: !!next, ...(next || {}) });
    if (state) { state.autoMode = autoSummary(next); send("state", state); }
    buildTray(); // the menu-bar / tray menu shows the new choice now (on a Mac it's the main way in)
  };
  const day0 = new Date(); day0.setHours(0, 0, 0, 0);
  const days = Array.from({ length: 14 }, (_, i) => new Date(day0.getFullYear(), day0.getMonth(), day0.getDate() + 1 + i).getTime());
  const sameDay = (a, b) => Number(a) > 0 && new Date(Number(a)).toDateString() === new Date(b).toDateString();
  const dayItems = (k) => [
    ...(k === "start" ? [["keep", "Keep as it is"], ["today", "Today"]] : [["today", "Today"], ["keep", "Keep as it is"]])
      .map(([v, l]) => ({ label: l, type: "radio", checked: completing && cur[k] === v, click: () => set({ ...cur, [k]: v }) })),
    { type: "separator" },
    ...days.map((ms) => ({ label: dayLbl(ms), type: "radio", checked: completing && sameDay(cur[k], ms), click: () => set({ ...cur, [k]: ms }) })),
  ];
  // Today's half-hours still ahead (30 min from now to 21:00), and tracked-time steps.
  const times = [];
  // Rounded on this computer's clock (:00 / :30 - Nepal's +5:45 would give :15 / :45 in UTC).
  const t0 = new Date(Date.now() + 30 * 60000);
  t0.setMinutes(t0.getMinutes() <= 30 ? 30 : 60, 0, 0);
  for (let m = t0.getTime(); new Date(m).getDate() === new Date().getDate() && new Date(m).getHours() < 21; m += 1800000) times.push(m);
  const durs = [15, 30, 45, 60, 90, 120, 150, 180, 240, 300, 360].map((x) => x * 60000);
  // Complete at… / Stop timer at…: a length of today's time, or an exact time today
  // (the same as the extension's custom time box).
  const timeItems = (mode) => {
    const on = !!cur && (cur.mode || "complete") === mode && cur.when !== "est";
    const pick = (w) => set({ mode, ...(mode === "complete" ? dates : {}), ...w });
    return [
      { label: "When today's time on it reaches", enabled: false },
      ...durs.map((ms) => ({ label: "    " + durTxt(ms), type: "radio", checked: on && cur.when === "after" && Number(cur.ms) === ms, click: () => pick({ when: "after", ms }) })),
      { type: "separator" },
      { label: times.length ? "At an exact time today" : "At an exact time today - none left", enabled: false },
      ...times.map((ms) => ({ label: "    " + clockTxt(ms), type: "radio", checked: on && cur.when === "clock" && Number(cur.atMs) === ms, click: () => pick({ when: "clock", atMs: ms }) })),
    ];
  };
  const isCompleteAt = completing && cur.when !== "est", isStop = !!cur && cur.mode === "stop";
  return [
    { label: "⏱ Automation" + (autoWant.has(id) ? " - saving (within a minute)" : ""), enabled: false },
    { label: "Off", type: "radio", checked: !cur, click: () => { if (cur) set(null); } },
    { label: "Auto-complete at its estimate" + lead, type: "radio", checked: completing && cur.when === "est", click: () => set({ mode: "complete", when: "est", ...dates }) },
    { label: (isCompleteAt ? "◉ " : "") + "Complete at…" + (isCompleteAt ? "  (" + whenTxt(cur, "") + ")" : ""), submenu: timeItems("complete") },
    ...(isStop || extAuto.v >= 2 ? [{ label: (isStop ? "◉ " : "") + "Stop timer at…" + (isStop ? "  (" + whenTxt(cur, "") + ")" : ""), submenu: timeItems("stop") }] : []), // an older extension would complete the task instead
    ...(completing ? [
      { label: "    Start date: " + dayTxt(cur.start), submenu: dayItems("start") },
      { label: "    Due date: " + dayTxt(cur.due), submenu: dayItems("due") },
    ] : []),
    { label: "Hide Automation here", click: () => { settings.cheatAuto = false; saveSettings(); } },
  ];
}
// The menu-bar / tray menu: the bigger view (note, comments, /commands) and the
// Automation item - on a Mac the strip is usually hidden, so this is the way in.
function trayRunItems() {
  const run = state && state.running, t = (state && state.task) || {};
  if (!run) return [];
  return [{ label: "⤢ Bigger view (note, comments, files)", click: openBig }, ...automationItems(run, t)];
}
function openBig() {
  if (!win) return;
  if (!win.isVisible()) { bigShownForIt = true; win.show(); }
  win.focus();
  send("big", true);
}
let bigShownForIt = false; // the window was hidden and opened only for the bigger view
function showStripMenu() {
  if (!win) return;
  const run = state && state.running, t = (state && state.task) || {};
  const menu = Menu.buildFromTemplate([
    ...actionItems(),
    { type: "separator" },
    ...(run ? [{ label: "⤢ Bigger view (note, comments, files)", click: () => send("big", true) }] : []),
    ...automationItems(run, t),
    ...(run && t.url ? [{ label: "Open in ClickUp", click: () => shell.openExternal(t.url) }] : []),
    { label: "＋ New task…", click: () => send("newtask", true) },
    { label: "Refresh now", click: () => refresh() },
    { label: "Move off the taskbar (floating window)", click: () => setDock(false) },
    { type: "separator" },
    { label: "Show Ranky on the desktop", type: "checkbox", checked: petOn(), click: (mi) => petSetShown(mi.checked) },
  ]);
  menu.popup({ window: win });
}

// ---------- tray ----------
function trayIcon() {
  const img = nativeImage.createFromPath(path.join(__dirname, "icon.png"));
  return img.isEmpty() ? img : img.resize({ width: 16, height: 16 });
}
function buildTray() {
  if (!tray) {
    tray = new Tray(trayIcon());
    tray.setToolTip("ClickUp Tracker");
    tray.on("click", toggleWindow);
  }
  const op = (v) => ({ label: Math.round(v * 100) + "%", type: "radio", checked: Math.abs((settings.opacity || 1) - v) < 0.01, click: () => setOpacity(v) });
  const login = { openAtLogin: loginGet() };
  tray.setContextMenu(Menu.buildFromTemplate([
    ...(cu ? [...actionItems(), ...trayRunItems(), { type: "separator" }] : []),
    isMac
      ? { label: "Also show the floating strip", type: "checkbox", checked: !!(win && win.isVisible()), toolTip: "The timer is in the menu bar; this adds the small floating window too", click: toggleWindow }
      : { label: win && win.isVisible() ? "Hide tracker" : "Show tracker", click: toggleWindow },
    { label: "Show Ranky on the desktop", type: "checkbox", checked: petOn(), click: (mi) => petSetShown(mi.checked) },
    ...(cu && !docked() ? [{ label: "Bring it back to the main screen's corner", click: () => { settings.bounds = null; settings.hiddenByExt = false; if (isMac) settings.macStrip = true; saveSettings(); expanded = false; beforeBig = null; recreate(); if (win) win.once("ready-to-show", () => win.showInactive()); } }] : []),
    ...(process.platform === "win32" ? [{ label: "See-through hover card (untick if a black box shows)", type: "checkbox", checked: settings.cardRoom !== false, click: (m) => { settings.cardRoom = m.checked; saveSettings(); expanded = false; beforeBig = null; recreate(); } }] : []),
    ...(process.platform === "win32" ? [{ label: "On the taskbar", type: "checkbox", checked: settings.dock !== false, enabled: canDock(), toolTip: canDock() ? "" : "Needs the taskbar at the top or bottom of the screen, not auto-hidden", click: (m) => setDock(m.checked) }] : []),
    ...(process.platform === "darwin" && Array.isArray(settings.trustedExt) && settings.trustedExt[0] ? [{ label: settings.extFolders && settings.extFolders[settings.trustedExt[0]] ? "Extension folder for updates ✓" : "Choose the extension folder for updates…", toolTip: "So ClickUp Tracker can install new versions of the extension for you", click: () => { chooseExtFolder(settings.trustedExt[0]).then(() => buildTray()); } }] : []),
    ...(process.platform === "darwin" ? [{ label: "Show the time in the menu bar", type: "checkbox", checked: settings.menubar !== false, click: (m) => { settings.menubar = m.checked; saveSettings(); syncSecsTimer(); paintTrayText(); } }] : []),
    ...(process.platform === "darwin" ? [{ label: "Menu bar shows", enabled: settings.menubar !== false, submenu: [
      { label: "This task and today", type: "radio", checked: !settings.menubarShow || settings.menubarShow === "both", click: () => { settings.menubarShow = "both"; saveSettings(); syncSecsTimer(); paintTrayText(); } },
      { label: "This task only", type: "radio", checked: settings.menubarShow === "task", click: () => { settings.menubarShow = "task"; saveSettings(); syncSecsTimer(); paintTrayText(); } },
      { label: "Today only", type: "radio", checked: settings.menubarShow === "day", click: () => { settings.menubarShow = "day"; saveSettings(); syncSecsTimer(); paintTrayText(); } },
    ] }] : []),
    ...(process.platform === "darwin" ? [{ label: "Show seconds in the menu bar", type: "checkbox", checked: !!settings.menubarSecs, enabled: settings.menubar !== false, toolTip: "Counted on this Mac from when the timer started - no extra calls to ClickUp", click: (m) => { settings.menubarSecs = m.checked; saveSettings(); syncSecsTimer(); paintTrayText(); } }] : []),
    { label: "Refresh now", click: () => refresh(true) },
    { type: "separator" },
    { label: "Size", submenu: [
      { label: "Slim strip", type: "radio", checked: settings.size === "slim", click: () => setSize("slim") },
      { label: "Normal", type: "radio", checked: settings.size === "normal" || !SIZES[settings.size], click: () => setSize("normal") },
      { label: "Compact", type: "radio", checked: settings.size === "compact", click: () => setSize("compact") },
    ] },
    { label: "See-through (when not pointed at)", submenu: [1, 0.9, 0.8, 0.7, 0.6, 0.5].map(op) },
    { label: "Daily target: " + (settings.targetHours || 7) + "h", submenu: [4, 5, 6, 7, 8, 9].map((hrs) => ({ label: hrs + " hours", type: "radio", checked: Number(settings.targetHours) === hrs, click: () => { settings.targetHours = hrs; saveSettings(); refresh(); buildTray(); } })) },
    { label: "Start with " + (process.platform === "darwin" ? "macOS" : process.platform === "win32" ? "Windows" : "the computer"), type: "checkbox", checked: !!login.openAtLogin, click: (m) => { try { loginSet(m.checked); } catch (e) {} } },
    ...(updateInfo ? [{ type: "separator" }, { label: "Update available: v" + updateInfo.version + " (download)", click: () => shell.openExternal(updateInfo.url) }] : []),
    { type: "separator" },
    { label: "Change ClickUp token…", click: () => { setToken(null); cu = null; state = null; recreate(); } },
    { label: "Quit", click: () => { app.isQuitting = true; app.quit(); } },
  ]));
}
function toggleWindow() {
  if (!win) { createWindow(); return; }
  if (win.isVisible()) win.hide(); else { win.showInactive(); }
  // Shown / hidden by hand: remembered (the extension's next change still applies).
  settings.hiddenByExt = !win.isVisible();
  if (isMac) settings.macStrip = win.isVisible();
  saveSettings();
  buildTray();
}
function setOpacity(v) { settings.opacity = v; saveSettings(); if (win && !expanded) win.setOpacity(v); buildTray(); }
function setSize(s) {
  settings.size = s; saveSettings();
  if (win && !expanded) {
    const b = baseOf(win.getBounds()); const [w, h] = smallSize();
    const nb = { x: b.x + b.width - w, y: b.y + b.height - h, width: w, height: h };
    placeStrip(nb);
    settings.bounds = nb; saveSettings();
  }
  send("settings", publicSettings());
  buildTray();
}
function recreate() { if (win) { win.destroy(); win = null; } createWindow(); buildTray(); }

// ---------- data ----------
let state = null;
let resumeTask = null; // the task switched away from for the Extra Task
let lastStopped = null;
function send(ch, v) { if (win && !win.isDestroyed()) win.webContents.send(ch, v); }
function publicSettings() { return { size: settings.size, opacity: settings.opacity, targetHours: settings.targetHours, dark: nativeTheme.shouldUseDarkColors, dock: docked(), slim: settings.size === "slim", style: STYLES.includes(settings.stripStyle) ? settings.stripStyle : "B", anim: settings.stripAnim !== false }; }
let refreshing = null;
async function refresh() {
  if (!cu) return null;
  if (refreshing) return refreshing;
  refreshing = (async () => {
    try {
      if (!cu.teamId) { await cu.init(settings.teamId); settings.teamId = cu.teamId; saveSettings(); } // offline at start
      const [run, today, extra] = await Promise.all([cu.running(), cu.todayEntries(), cu.extraTask().catch(() => ({ id: null }))]);
      let task = null;
      if (run) task = await cu.task(run.taskId).catch(() => null);
      const totalMs = run ? await cu.trackedTotal(run.taskId, run.startMs).catch(() => null) : null;
      const nexts = run ? [] : await cu.dueToday().catch(() => []);
      state = {
        at: Date.now(),
        me: cu.userId,
        running: run ? { ...run, taskName: (task && task.name) || run.taskName } : null,
        task: run ? {
          id: run.taskId, estimateMs: (task && task.estimateMs) || 0, client: (task && task.client) || "", url: task && task.url,
          // closedMs = today's time on it before this timer; totalClosedMs = every day's.
          closedMs: today.byTask.get(run.taskId) || 0, totalClosedMs: totalMs,
          // Time someone else tracked on it (e.g. a developer before a reviewer) is
          // NOT counted against your timer any more: each person's timer, bar and
          // estimate run on their own time, so a handed-over task starts at 0 for you
          // (same rule as the extension). Kept at 0 so every place that adds it in agrees.
          othersMs: 0,
          // Its subtasks' time, when its estimate covers them (clickup.js task()).
          subtasksMs: (task && task.subtasksMs) || 0,
          dueDateMs: task && task.dueDateMs, startDateMs: task && task.startDateMs, status: task && task.status, listId: (task && task.listId) || "",
          isExtra: !!(extra.id && extra.id === run.taskId) || /\bextra(?:\(s\)|s)?\s+task(?:\(s\)|s)?\b/i.test(run.taskName || ""),
        } : null,
        today: { closedMs: today.total, targetMs: (Number(settings.targetHours) || 7) * 3600000 },
        extra: extra.id ? { id: extra.id, name: extra.name } : null,
        last: resumeTask || lastStopped,
        nexts: nexts.slice(0, 3),
        error: null,
      };
    } catch (e) {
      state = { ...(state || {}), error: String(e && e.message ? e.message : e), at: Date.now() };
    }
    // The running task's auto-complete choice, for the ⏱ tag in the hover card (Automation on only).
    state.autoMode = settings.cheatAuto && state.running && !(state.task && state.task.isExtra) ? autoSummary(autoSetup(state.running.taskId)) : "";
    send("state", state);
    paintTrayText();
    buildTray();
    return state;
  })().finally(() => { refreshing = null; });
  return refreshing;
}

// New comments from someone else on the running task (every 3 minutes).
let commentsAt = 0, commentsFor = "";
async function checkComments(force) {
  if (!cu || !state || !state.running) return;
  const id = state.running.taskId;
  if (!force && commentsFor === id && Date.now() - commentsAt < 180000) return;
  commentsFor = id; commentsAt = Date.now();
  const cs = await cu.comments(id).catch(() => null);
  if (!cs) return;
  const latest = cs.reduce((m, c) => Math.max(m, c.at), 0);
  if (settings.commentsSeen[id] == null) { settings.commentsSeen[id] = latest || Date.now(); saveSettings(); }
  const seen = settings.commentsSeen[id];
  send("comments", { taskId: id, list: cs.slice(0, 8), seen, newCount: cs.filter((c) => c.at > seen && c.userId !== cu.userId).length });
}

// ---------- the extension link (127.0.0.1:47615, this computer only) ----------
// The Personal ClickUp Manager extension knocks here every minute: it says
// whether the timer should show (its Settings › Where the timer shows) and, while
// this app isn't signed in, hands over the ClickUp connection - so nobody has to
// paste a token. Only browser extensions are answered, and the token is never
// sent back out.
const LINK_PORT = 47615;
let extShow = null; // the extension's last "show it" (null = not heard from yet)
// Which browser extensions may talk to this app: the one it was set up with
// (trusted the first time it connects - your Personal ClickUp Manager; a copy in
// another Chrome profile loaded from the same folder has the same ID), plus any
// you allowed. Any other extension asking gets one "Allow?" question; a "Don't
// allow" is remembered for a day (then it may ask again).
// settings.trustedExt [ids], settings.refusedExt { id: when }.
const extIdOf = (origin) => { const m = /^chrome-extension:\/\/([a-p]{32})$/.exec(origin); return m ? m[1] : ""; };
const askingExt = new Set();
function extTrust(id) {
  if (!id) return "no";
  const yes = Array.isArray(settings.trustedExt) ? settings.trustedExt : [];
  if (yes.includes(id)) return "yes";
  const no = settings.refusedExt && typeof settings.refusedExt === "object" ? settings.refusedExt : {};
  if (no[id] && Date.now() - Number(no[id]) < 86400000) return "no";
  if (!yes.length) { settings.trustedExt = [id]; saveSettings(); return "yes"; } // the first one: the extension this app works with
  if (!askingExt.has(id)) { askingExt.add(id); askExtAllowed(id).catch(() => {}); }
  return "wait";
}
async function askExtAllowed(id) {
  const owner = new BrowserWindow({ show: false, alwaysOnTop: true, skipTaskbar: true, width: 1, height: 1 });
  try {
    const r = await dialog.showMessageBox(owner, {
      type: "question", buttons: ["Allow", "Don't allow"], defaultId: 1, cancelId: 1, title: "ClickUp Tracker",
      message: "A browser extension wants to connect to ClickUp Tracker",
      detail: "Extension ID: " + id + "\n\nAllow it only if it's Personal ClickUp Manager in another Chrome profile of yours (for example the WordPress helper). You can see an extension's ID in chrome://extensions with Developer mode on. If you're not sure, choose Don't allow.",
    });
    if (r.response === 0) {
      settings.trustedExt = [...new Set([...(Array.isArray(settings.trustedExt) ? settings.trustedExt : []), id])];
      if (settings.refusedExt) delete settings.refusedExt[id];
    } else settings.refusedExt = { ...(settings.refusedExt || {}), [id]: Date.now() };
    saveSettings();
  } finally { owner.destroy(); askingExt.delete(id); }
}
function startLink() {
  const srv = http.createServer((req, res) => {
    const origin = String(req.headers.origin || "");
    const fromExt = extTrust(extIdOf(origin)) === "yes";
    res.setHeader("Cache-Control", "no-store");
    if (fromExt) res.setHeader("Access-Control-Allow-Origin", origin);
    if (req.method === "OPTIONS" && fromExt) { res.writeHead(204, { "Access-Control-Allow-Methods": "POST", "Access-Control-Allow-Headers": "Content-Type" }); res.end(); return; }
    // /pcm/files: client folders (briefs, task files) - bigger bodies, own answers.
    if (req.method === "POST" && req.url === "/pcm/files" && fromExt) {
      const chunks = []; let size = 0;
      req.on("data", (c) => { size += c.length; if (size > 80 * 1048576) req.destroy(); else chunks.push(c); });
      req.on("end", async () => {
        let out;
        try { out = await filesOp(JSON.parse(Buffer.concat(chunks).toString("utf8"))); } catch (e) { out = { ok: false, error: String((e && e.message) || e) }; }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(out));
      });
      return;
    }
    // /pcm/update: install a new version of the extension into its own folder
    // (no browser permission or click needed) - see extupdate.js for the checks.
    if (req.method === "POST" && req.url === "/pcm/update" && fromExt) {
      let body = "";
      req.on("data", (c) => { body += c; if (body.length > 4000) req.destroy(); });
      req.on("end", async () => {
        let out;
        try {
          const msg = JSON.parse(body || "{}");
          // Mac: never read other browsers' files to find the folder (newer macOS
          // blocks it: "ClickUp Tracker tried to access your data from other apps").
          out = await extupdate.handle(origin, msg, process.platform === "darwin" ? { find: (id) => macExtFolders(id, msg.op) } : {});
        } catch (e) { out = { ok: false, error: String((e && e.message) || e) }; }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(out));
      });
      return;
    }
    if (req.method !== "POST" || req.url !== "/pcm" || !fromExt) { res.writeHead(404); res.end(); return; }
    let body = "";
    req.on("data", (c) => { body += c; if (body.length > 250000) req.destroy(); }); // room for the desktop Ranky's pictures (all its looks)
    req.on("end", async () => {
      let m = {};
      try { m = JSON.parse(body); } catch (e) {}
      try { await fromExtension(m); } catch (e) {}
      const mainExt = /^[a-p]{32}$/.test(String(m.ext || ""));
      if (mainExt && Array.isArray(m.chatAnswers)) for (const a of m.chatAnswers.slice(0, 5)) if (a && a.id) petAnswer(Number(a.id), a.text);
      // Ranky's chat: the extension's waiting request is held (up to 20 s) until a question comes or the chat closes
      if (mainExt && m.chatPoll && petChatOpen && !petAsks.length) await new Promise((ok) => { const t = setTimeout(() => { if (petChatWait === wake) petChatWait = null; ok(); }, 20000); const wake = () => { clearTimeout(t); ok(); }; petChatWake(); petChatWait = wake; });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ app: "clickup-tracker", version: app.getVersion(), signedIn: !!cu,
        // The timer this app sees running (so the extension shows it at once, even when it was started here or in ClickUp).
        cmds: m.auto ? extCmds.splice(0, 20) : [], // only to the main extension (it reports what is marked)
        petCmds: /^[a-p]{32}$/.test(String(m.ext || "")) ? petCmds.splice(0, 10) : [],
        chat: petChatOpen || petAsks.length > 0, asks: mainExt && m.chatPoll ? petAsks.splice(0, 3) : [], // Ranky's chat questions, answered by the extension // Ranky's look / show-hide picked here
        timer: state && state.running && state.running.taskId ? { taskId: String(state.running.taskId), taskName: String(state.running.taskName || "").slice(0, 200), startMs: Number(state.running.startMs) || 0 } : null, user: (cu && cu.username) || "", shown: isMac ? !settings.hiddenByExt : !!(win && !win.isDestroyed() && win.isVisible()), platform: process.platform, folders: true, folderFiles: true, extUpdate: true }));
    });
  });
  srv.on("error", () => {}); // port in use (another copy): no link, the app still works
  srv.listen(LINK_PORT, "127.0.0.1");
}
// ---------- client folders (the extension's Send to Claude Code / Show in folder) ----------
// Written here because a browser extension can only save into Downloads. The
// work happens in the background; only "Choose…" shows a folder picker.
const defaultClientsRoot = () => path.join(app.getPath("documents"), "Personal ClickUp Manager", "Clients");
const clientsRoot = () => settings.clientsRoot || defaultClientsRoot();
const clientLinks = () => (settings.clientLinks && typeof settings.clientLinks === "object" ? settings.clientLinks : {});
async function pickFolder(title, at) {
  // An invisible always-on-top owner so the picker opens in front of the browser.
  const owner = new BrowserWindow({ show: false, alwaysOnTop: true, skipTaskbar: true, width: 1, height: 1 });
  try {
    const r = await dialog.showOpenDialog(owner, { title, defaultPath: at, properties: ["openDirectory", "createDirectory"] });
    return r.canceled || !r.filePaths[0] ? "" : r.filePaths[0];
  } finally { owner.destroy(); }
}
// PHP versions read through another Chrome profile (the extension's Site monitor ›
// Read from WordPress): one copy of the extension leaves a list of sites (phpJob);
// a copy in the profile signed in to the sites' WordPress, ticked as the helper,
// picks it up when it knocks (phpTake, once a minute), reads each site's Site
// Health with its own sign-in and hands back only the PHP versions (phpDone); the
// first copy collects them (phpResults). In memory only; nothing is saved.
// Several helpers (one per Chrome profile), each saying which Google account it is
// signed in with and whether it reads WordPress: a WordPress list only goes to a
// WordPress helper, a screenshot job only to the helper of the job's account.
let phpRelay = null;
const helpers = new Map(); // install -> { at, account, wp }
const HELPER_FRESH = 5 * 60000;
const cleanAcct = (a) => String(a || "").trim().toLowerCase().replace(/[^a-z0-9@._+-]/g, "").slice(0, 120);
function helperList(from) {
  const now = Date.now();
  return [...helpers.entries()].filter(([, h]) => now - h.at < 24 * 3600000).map(([id, h]) => ({ account: h.account, wp: h.wp, at: h.at, fresh: now - h.at < HELPER_FRESH, isYou: id === from }));
}
function phpRelayOp(m, op) {
  const now = Date.now(), from = String(m.install || "").replace(/[^a-z0-9]/gi, "").slice(0, 40);
  if (op === "phpStatus") {
    const wpAt = Math.max(0, ...[...helpers.values()].filter((h) => h.wp).map((h) => h.at));
    const me = helpers.get(from);
    return { ok: true, helperAt: wpAt, helperIsYou: !!(me && me.wp), helpers: helperList(from) };
  }
  if (op === "phpJob") {
    const urls = (Array.isArray(m.urls) ? m.urls : []).map(String).filter((u) => /^https?:\/\/[^\s]+$/.test(u)).slice(0, 100);
    if (!urls.length) return { ok: false, error: "no sites" };
    phpRelay = { id: now.toString(36), from, urls, at: now, takenAt: 0, results: {} };
    return { ok: true, id: phpRelay.id };
  }
  if (op === "phpTake") {
    if (!from) return { ok: true, job: null };
    const wp = m.wp !== false; // older helpers don't say: they were WordPress helpers
    helpers.set(from, { at: now, account: cleanAcct(m.account), wp });
    if (!wp) return { ok: true, job: null };
    if (!phpRelay || phpRelay.from === from || now - phpRelay.at > 3600000) return { ok: true, job: null };
    if (phpRelay.takenAt && now - phpRelay.takenAt < 15 * 60000) return { ok: true, job: null }; // being read (a helper that stopped: taken again later)
    phpRelay.takenAt = now;
    return { ok: true, job: { id: phpRelay.id, urls: phpRelay.urls.filter((u) => !phpRelay.results[u]) } };
  }
  if (op === "phpDone") {
    if (!phpRelay || phpRelay.id !== String(m.id || "")) return { ok: false };
    for (const [u, r] of Object.entries(m.results || {})) {
      if (!phpRelay.urls.includes(u) || !r || typeof r !== "object") continue;
      phpRelay.results[u] = { ok: !!r.ok, php: String(r.php || "").replace(/[^0-9.]/g, "").slice(0, 12), wp: String(r.wp || "").replace(/[^0-9.]/g, "").slice(0, 12), error: String(r.error || "").slice(0, 120), reason: String(r.reason || "").slice(0, 20) };
    }
    phpRelay.takenAt = now;
    return { ok: true };
  }
  if (op === "phpResults") {
    if (!phpRelay || phpRelay.id !== String(m.id || "")) return { ok: true, gone: true };
    return { ok: true, total: phpRelay.urls.length, takenAt: phpRelay.takenAt, results: phpRelay.results };
  }
  return { ok: false, error: "Unknown request - update the ClickUp Tracker app." };
}
// Screenshot jobs (Export report): the main profile leaves { kind, account, params };
// the helper signed in as that account takes it on its next knock, captures the page
// with its own sign-in and hands back the images. In memory only, gone after 15 min.
const jobs = new Map(); // id -> { from, kind, account, params, at, takenAt, done, result }
function jobOp(m, op) {
  const now = Date.now(), from = String(m.install || "").replace(/[^a-z0-9]/gi, "").slice(0, 40);
  for (const [id, j] of jobs) if (now - j.at > 15 * 60000) jobs.delete(id);
  if (op === "jobPut") {
    const kind = String(m.kind || ""), account = cleanAcct(m.account);
    if (!/^[a-z-]{2,20}$/.test(kind) || !account) return { ok: false, error: "bad job" };
    const h = [...helpers.entries()].find(([id, x]) => id !== from && x.account === account && now - x.at < HELPER_FRESH);
    if (!h) return { ok: false, why: "nohelper", helpers: helperList(from) };
    const id = now.toString(36) + Math.random().toString(36).slice(2, 6);
    jobs.set(id, { from, kind, account, params: m.params && typeof m.params === "object" ? m.params : {}, at: now, takenAt: 0, done: false, result: null });
    return { ok: true, id };
  }
  if (op === "jobTake") {
    const h = helpers.get(from);
    if (!h || !h.account) return { ok: true, job: null };
    for (const [id, j] of jobs) {
      if (j.done || j.from === from || j.account !== h.account) continue;
      if (j.takenAt && now - j.takenAt < 3 * 60000) continue; // being done (a helper that stopped: taken again later)
      j.takenAt = now;
      return { ok: true, job: { id, kind: j.kind, params: j.params } };
    }
    return { ok: true, job: null };
  }
  if (op === "jobDone") {
    const j = jobs.get(String(m.id || ""));
    if (!j || j.account !== (helpers.get(from) || {}).account) return { ok: false };
    j.done = true; j.result = m.result && typeof m.result === "object" ? m.result : { ok: false };
    return { ok: true };
  }
  if (op === "jobGet") {
    const j = jobs.get(String(m.id || ""));
    if (!j || j.from !== from) return { ok: true, gone: true };
    if (j.done) jobs.delete(String(m.id));
    return { ok: true, done: j.done, takenAt: j.takenAt, result: j.done ? j.result : null };
  }
  return { ok: false, error: "Unknown request - update the ClickUp Tracker app." };
}
async function filesOp(m) {
  const op = String(m.op || "");
  if (op.startsWith("php")) return phpRelayOp(m, op);
  if (op.startsWith("job")) return jobOp(m, op);
  const links = clientLinks();
  if (op === "status") {
    const k = clientdirs.key(m.client);
    return { ok: true, root: clientsRoot(), isDefault: !settings.clientsRoot, linked: Object.keys(links).length, clientDir: m.client ? (links[k] || "") : "" };
  }
  if (op === "pickRoot") {
    const p = await pickFolder("Folder that holds your client folders", clientsRoot());
    if (p) { settings.clientsRoot = p; saveSettings(); }
    return { ok: true, root: clientsRoot(), picked: !!p };
  }
  if (op === "resetRoot") { delete settings.clientsRoot; saveSettings(); return { ok: true, root: clientsRoot() }; }
  if (op === "pickClient") {
    let at = clientsRoot();
    try { at = clientdirs.clientDir(clientsRoot(), m.client, links, false); } catch (e) {}
    const p = await pickFolder("Folder for " + String(m.client || "this client"), at);
    if (p) { settings.clientLinks = { ...links, [clientdirs.key(m.client)]: p }; saveSettings(); }
    return { ok: true, dir: p || "", picked: !!p };
  }
  // Files the extension copied there earlier (from Slack): to the Recycle Bin /
  // Trash, so they can still be restored. Only by exact name, directly inside
  // this client's own folder - never a sub-folder or anything outside it.
  if (op === "trashFiles") {
    const dir = clientdirs.clientDir(clientsRoot(), m.client, links, false);
    const moved = [], missing = [], failed = [];
    for (const name of (Array.isArray(m.names) ? m.names : []).slice(0, 500)) {
      let p = "";
      try { p = clientdirs.inside(dir, String(name || "")); } catch (e) { failed.push(String(name)); continue; }
      if (path.dirname(p) !== dir || !fs.existsSync(p) || !fs.statSync(p).isFile()) { missing.push(String(name)); continue; }
      try { await shell.trashItem(p); moved.push(String(name)); } catch (e) { failed.push(String(name)); }
    }
    return { ok: true, dir, moved, missing, failed };
  }
  if (op === "unlinkClient") { const l = { ...links }; delete l[clientdirs.key(m.client)]; settings.clientLinks = l; saveSettings(); return { ok: true }; }
  if (op === "task") {
    const r = await clientdirs.writeTask(clientsRoot(), links, m, (u, o) => fetch(u, o), getToken());
    return { ok: true, ...r };
  }
  if (op === "clientFile") {
    const r = clientdirs.writeClientFile(clientsRoot(), links, m);
    if (m.show) shell.showItemInFolder(r.file);
    return { ok: true, ...r };
  }
  if (op === "list") return { ok: true, ...clientdirs.listClientFiles(clientsRoot(), links, m.client) };
  // "Sync everything" (extension Drive Sync): every client file, one file in / out.
  if (op === "syncList") return { ok: true, ...clientdirs.syncList(clientsRoot(), links) };
  if (op === "syncRead") return { ok: true, ...clientdirs.syncRead(clientsRoot(), links, m.key) };
  if (op === "syncWrite") return { ok: true, ...clientdirs.syncWrite(clientsRoot(), links, m.key, m.b64, m.mtime) };
  if (op === "read") return { ok: true, ...clientdirs.readClientFile(clientsRoot(), links, m.client, m.rel) };
  if (op === "openFile") { const err = await shell.openPath(clientdirs.clientFilePath(clientsRoot(), links, m.client, m.rel)); return { ok: !err, error: err || undefined }; }
  if (op === "showFile") { shell.showItemInFolder(clientdirs.clientFilePath(clientsRoot(), links, m.client, m.rel)); return { ok: true }; }
  if (op === "open") {
    const dir = clientdirs.clientDir(clientsRoot(), m.client, links, true);
    let p = dir;
    if (m.task) { const t = path.join(dir, "tasks", clientdirs.safeName(m.task, 80)); if (fs.existsSync(t)) p = t; }
    const err = await shell.openPath(p);
    return { ok: !err, dir: p, error: err || undefined };
  }
  // Site monitor's hosting links: open a page in the Chrome profile signed in as an account
  // (where the hosting login is saved). Profiles are read from Chrome's own Local State.
  if (op === "chromeProfiles") return { ok: true, profiles: chromeProfiles() };
  if (op === "openInProfile") {
    const url = String(m.url || "");
    if (!/^https:\/\/\S+$/i.test(url)) return { ok: false, error: "only https links" };
    const want = String(m.email || "").toLowerCase(), p = chromeProfiles().find((x) => x.email.toLowerCase() === want || x.dir === m.dir);
    if (!p) return { ok: false, why: "noprofile", error: "No Chrome profile signed in as " + want + " on this computer" };
    const exe = chromeExe();
    if (!exe) return { ok: false, why: "nochrome", error: "Chrome wasn't found" };
    const args = ["--profile-directory=" + p.dir, url];
    require("child_process").spawn(exe.cmd, exe.pre.concat(args), { detached: true, stdio: "ignore" }).unref();
    return { ok: true, profile: p.dir };
  }
  return { ok: false, error: "Unknown request - update the ClickUp Tracker app." };
}
function chromeUserData() {
  const os = require("os");
  if (process.platform === "win32") return path.join(process.env.LOCALAPPDATA || "", "Google", "Chrome", "User Data");
  if (process.platform === "darwin") return path.join(os.homedir(), "Library", "Application Support", "Google", "Chrome");
  return path.join(os.homedir(), ".config", "google-chrome");
}
function chromeProfiles() {
  try {
    const ls = JSON.parse(fs.readFileSync(path.join(chromeUserData(), "Local State"), "utf8"));
    const cache = (ls.profile && ls.profile.info_cache) || {};
    return Object.keys(cache).map((dir) => ({ dir, name: String(cache[dir].name || dir), email: String(cache[dir].user_name || "") }));
  } catch (e) { return []; }
}
function chromeExe() {
  if (process.platform === "darwin") return { cmd: "open", pre: ["-na", "Google Chrome", "--args"] };
  if (process.platform === "win32") {
    const c = [process.env.PROGRAMFILES, process.env["PROGRAMFILES(X86)"], process.env.LOCALAPPDATA].filter(Boolean).map((b) => path.join(b, "Google", "Chrome", "Application", "chrome.exe")).find((f) => fs.existsSync(f));
    return c ? { cmd: c, pre: [] } : null;
  }
  const c = ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/opt/google/chrome/chrome"].find((f) => fs.existsSync(f));
  return c ? { cmd: c, pre: [] } : null;
}

let linking = false;
// ---------- the desktop Ranky (the extension's General › Show Ranky on the desktop) ----------
// A small see-through window, always on top, that can be dragged anywhere and remembers where.
// The extension sends the picture (its own drawing, with the day's hair) with every link post.
let petWin = null, petData = null, petExt = "", petHidden = false, petDrag = null, petPick = null;
// Ranky changes made here, for the extension (it asks every 30 s and saves them in its settings).
const petCmds = [];
let petWant = null; // { on, at }: Show / Hide Ranky picked here, until the extension agrees
const petOn = () => (petWant && Date.now() - petWant.at < 120000 ? petWant.on : !!petData);
function petSetShown(on) {
  petWant = { on, at: Date.now() };
  petCmds.push({ type: "petDesktop", on });
  petHidden = !on;
  if (!on) petClose(); else if (petData) { petShow(); }
  buildTray();
}
const PET = [180, 200];
// Keep Ranky on the usable part of its screen (never under the taskbar / dock).
function petClamp(x, y) {
  const wa = screen.getDisplayMatching({ x, y, width: PET[0], height: PET[1] }).workArea;
  return { x: Math.max(wa.x, Math.min(x, wa.x + wa.width - PET[0])), y: Math.max(wa.y, Math.min(y, wa.y + wa.height - PET[1])) };
}
function petPlace() {
  const b = settings.petBounds;
  if (b && onSomeScreen({ ...b, width: PET[0], height: PET[1] })) return petClamp(b.x, b.y);
  const wa = screen.getPrimaryDisplay().workArea;
  return { x: wa.x + wa.width - PET[0] - 24, y: wa.y + wa.height - PET[1] - 90 };
}
function petShow() {
  if (petWin && !petWin.isDestroyed()) return;
  const at = petPlace();
  petWin = new BrowserWindow({ x: at.x, y: at.y, width: PET[0], height: PET[1], frame: false, transparent: true, resizable: false, maximizable: false, fullscreenable: false,
    alwaysOnTop: true, skipTaskbar: true, show: false, hasShadow: false, title: "Ranky", backgroundColor: "#00000000",
    webPreferences: { preload: path.join(__dirname, "pet-preload.js"), contextIsolation: true, nodeIntegration: false, sandbox: true } });
  petWin.setAlwaysOnTop(true, "floating");
  petWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true }); // Mac: keep the app out of the Dock
  petWin.loadFile(path.join(__dirname, "pet.html"));
  // Linux compositors need a moment after load before a transparent window is shown
  petWin.once("ready-to-show", () => setTimeout(() => { if (petWin && !petWin.isDestroyed()) petWin.showInactive(); }, process.platform === "linux" ? 300 : 0));
  petWin.on("closed", () => { petWin = null; });
}
// ---- Ranky's chat (click Ranky): its own small window next to Ranky, so Ranky's window never resizes or moves
// (resizing a see-through window flickers on Windows, macOS and Linux alike). The questions go to the extension
// (it holds a waiting request while the chat is open) and are answered there with Chrome's built-in AI.
const CHAT = [340, 450], CHAT_FADE = 170;
let chatWin = null, chatReady = false, chatHideT = 0, chatBlurAt = 0;
let petChatOpen = false, petAsks = [], petAskId = 0, petChatWait = null;
function petChatWake() { if (petChatWait) { const w = petChatWait; petChatWait = null; w(); } }
function chatMake() {
  if (chatWin && !chatWin.isDestroyed()) return;
  chatReady = false;
  chatWin = new BrowserWindow({ width: CHAT[0], height: CHAT[1], frame: false, transparent: true, resizable: false, maximizable: false, minimizable: false, fullscreenable: false,
    alwaysOnTop: true, skipTaskbar: true, show: false, hasShadow: false, title: "Ask Ranky", backgroundColor: "#00000000",
    webPreferences: { preload: path.join(__dirname, "pet-preload.js"), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false } });
  chatWin.setAlwaysOnTop(true, "floating");
  chatWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true }); // Mac: keep the app out of the Dock
  chatWin.loadFile(path.join(__dirname, "chat.html"));
  // Linux compositors need a moment after load before a transparent window is shown
  chatWin.once("ready-to-show", () => setTimeout(() => { chatReady = true; if (petChatOpen) chatShow(); }, process.platform === "linux" ? 300 : 0));
  // a click anywhere outside the chat closes it (a click on Ranky then doesn't reopen it: see pet-chat)
  chatWin.on("blur", () => { if (!petChatOpen) return; chatBlurAt = Date.now(); petChatOpen = false; chatHide(); petAsks = []; petChatWake(); });
  chatWin.on("closed", () => { chatWin = null; chatReady = false; if (petChatOpen) { petChatOpen = false; petAsks = []; petChatWake(); } });
}
// Above Ranky (its head sits about 84 px into its window); no room above: below it. Kept on Ranky's screen.
function chatPlace() {
  const b = petWin.getBounds(), wa = screen.getDisplayMatching(b).workArea;
  const x = Math.round(Math.max(wa.x, Math.min(wa.x + wa.width - CHAT[0], b.x + PET[0] / 2 - CHAT[0] / 2)));
  let y = b.y + 84 - CHAT[1] + 6, below = false;
  if (y < wa.y) { below = true; y = Math.min(b.y + PET[1] - 6, wa.y + wa.height - CHAT[1]); }
  chatWin.setBounds({ x, y: Math.round(y), width: CHAT[0], height: CHAT[1] });
  return below;
}
function chatShow() {
  if (!chatWin || chatWin.isDestroyed() || !chatReady || !petWin || petWin.isDestroyed()) return;
  clearTimeout(chatHideT);
  const below = chatPlace();
  chatWin.webContents.send("chat-show", { open: true, below }); // the panel starts see-through and fades in
  if (!chatWin.isVisible()) chatWin.show();
  chatWin.focus();
}
function chatHide() {
  if (!chatWin || chatWin.isDestroyed()) return;
  chatWin.webContents.send("chat-show", { open: false }); // fades out first; hidden once it is fully see-through
  clearTimeout(chatHideT);
  chatHideT = setTimeout(() => { if (chatWin && !chatWin.isDestroyed() && !petChatOpen) chatWin.hide(); }, CHAT_FADE);
}
ipcMain.handle("pet-chat", (e, open) => {
  if (!petWin || petWin.isDestroyed()) return null;
  if (open === "toggle" && !petChatOpen && Date.now() - chatBlurAt < 800) return null; // that click on Ranky already closed it
  open = open === "toggle" ? !petChatOpen : !!open;
  if (open === petChatOpen) return null;
  petChatOpen = open;
  if (open) { chatMake(); chatShow(); } // not loaded yet: ready-to-show shows it
  else { chatHide(); petAsks = []; petChatWake(); }
  return null;
});
ipcMain.handle("pet-ask", (e, q, past) => {
  const id = ++petAskId;
  q = String(q || "").trim().slice(0, 400);
  if (!q) return id;
  if (!petExt) { setTimeout(() => petAnswer(id, "I can't reach the extension right now. Open Chrome with Personal ClickUp Manager in it and ask me again."), 300); return id; }
  petAsks.push({ id, q, past: String(past || "").slice(0, 1500), at: Date.now() });
  petChatWake();
  setTimeout(() => { if (petAsks.some((a) => a.id === id)) { petAsks = petAsks.filter((a) => a.id !== id); petAnswer(id, "The extension didn't pick that up. Is Chrome open? Try again in a moment."); } }, 45000);
  return id;
});
// The task being tracked, for the top of Ranky's chat (baseMs = its time before this timer, like the strip counts it).
ipcMain.handle("pet-run", () => {
  const r = state && state.running, t = state && state.task;
  if (!r) return null;
  return { name: String(r.taskName || "").slice(0, 200), startMs: Number(r.startMs) || Date.now(), estimateMs: (t && Number(t.estimateMs)) || 0, client: (t && t.client) || "", url: (t && t.url) || "",
    baseMs: t ? (t.totalClosedMs != null ? t.totalClosedMs : t.closedMs) + (Number(t.othersMs) || 0) + (Number(t.subtasksMs) || 0) : 0 };
});
ipcMain.handle("pet-open", (e, url) => { if (/^https:\/\/app\.clickup\.com\//.test(String(url))) shell.openExternal(String(url)); });
// The answer goes to the chat; if the chat was closed meanwhile, Ranky says it in its bubble.
function petAnswer(id, text) {
  const a = { id, text: String(text || "").slice(0, 2000) };
  if (chatWin && !chatWin.isDestroyed()) chatWin.webContents.send("pet-answer", a);
  if (!petChatOpen && petWin && !petWin.isDestroyed()) petWin.webContents.send("pet-answer", a);
}
function petClose() {
  petChatOpen = false; petAsks = []; petChatWake();
  if (chatWin && !chatWin.isDestroyed()) chatWin.close(); chatWin = null;
  if (petWin && !petWin.isDestroyed()) petWin.close(); petWin = null;
}
function petFromExt(p, ext) {
  if (/^[a-p]{32}$/.test(String(ext || ""))) petExt = String(ext);
  if (petWant && (Date.now() - petWant.at >= 120000 || petWant.on === !!(p && p.on))) petWant = null; // the extension caught up (or gave up)
  const wasOn = !!petData;
  if (!p || !p.on) { petData = null; if (!(petWant && petWant.on)) petClose(); if (wasOn) buildTray(); return; }
  if (!wasOn) setTimeout(buildTray, 0);
  if (petWant && !petWant.on) { petClose(); return; } // hidden here: wait for the extension to agree
  petHidden = false;
  const s = (v, n) => String(v || "").slice(0, n);
  petData = { svg: s(p.svg, 60000), css: s(p.css, 4000), line: s(p.line, 300), state: s(p.state, 20), act: s(p.act, 20), actAt: Number(p.actAt) || 0, actText: s(p.actText, 120), look: petPick && Date.now() - petPick.at < 120000 ? petPick.look : s(p.look, 30),
    looks: Array.isArray(p.looks) ? p.looks.slice(0, 12).map((l) => ({ id: s(l && l.id, 30), name: s(l && l.name, 40), svg: s(l && l.svg, 20000) })) : [] };
  // a look picked here a moment ago and the extension hasn't caught up yet: keep showing it
  if (petPick && Date.now() - petPick.at < 120000 && petPick.look !== s(p.look, 30)) { const l = petData.looks.find((x) => x.id === petPick.look); if (l) petData.svg = l.svg; } else petPick = null;
  if (petHidden) return;
  petShow();
  if (petWin && !petWin.webContents.isLoading()) petWin.webContents.send("pet", petData);
}
ipcMain.handle("pet-get", () => petData);
ipcMain.handle("pet-drag", (e, phase, x, y) => {
  if (!petWin || petWin.isDestroyed()) return;
  x = Math.round(Number(x)); y = Math.round(Number(y));
  if (!Number.isFinite(x) || !Number.isFinite(y)) return;
  if (phase === "start") { const b = petWin.getBounds(); petDrag = { x, y, bx: b.x, by: b.y }; return; }
  if (!petDrag) return;
  const at = petClamp(petDrag.bx + x - petDrag.x, petDrag.by + y - petDrag.y);
  petWin.setBounds({ x: at.x, y: at.y, width: PET[0], height: PET[1] });
  if (phase === "end") { petDrag = null; const b = petWin.getBounds(); settings.petBounds = { x: b.x, y: b.y }; saveSettings(); }
});
// Opens the extension's dashboard in Chrome (a chrome-extension:// page can't go through the default browser).
function openDashboard() {
  if (!petExt) return;
  const url = "chrome-extension://" + petExt + "/options.html#dashboard", cp = require("child_process");
  // Chrome found on this computer (Windows / Mac / Linux); else Windows' own "start chrome"
  const c = chromeExe(), run = c ? [c.cmd, c.pre.concat(url)] : process.platform === "win32" ? ["cmd", ["/c", "start", "", "chrome", url]] : ["xdg-open", [url]];
  try { cp.spawn(run[0], run[1], { detached: true, stdio: "ignore", windowsHide: true }).on("error", () => {}).unref(); } catch (e) {}
}
ipcMain.handle("pet-menu", () => {
  if (!petWin || petWin.isDestroyed()) return;
  Menu.buildFromTemplate([
    { label: "Open dashboard", enabled: !!petExt, click: openDashboard },
    { label: "Look", enabled: !!(petData && petData.looks && petData.looks.length), submenu: ((petData && petData.looks) || []).map((l) => ({ label: l.name, type: "radio", checked: petData.look === l.id, click: () => {
      petPick = { look: l.id, at: Date.now() }; petData = { ...petData, look: l.id, svg: l.svg };
      petCmds.push({ type: "petLook", look: l.id }); // the extension picks it up within 30 s (its Ranky changes too)
      if (petWin && !petWin.isDestroyed()) petWin.webContents.send("pet", petData);
    } })) },
    { label: "Play", submenu: [["jump", "Jump"], ["wave", "Wave hi"], ["dance", "Dance"], ["", "Surprise me"]].map(([k, label]) => ({ label, click: () => { if (petWin && !petWin.isDestroyed()) petWin.webContents.send("pet-trick", k); } })) },
    { label: "Reset position", click: () => { settings.petBounds = null; saveSettings(); const at = petPlace(); if (petWin) petWin.setPosition(at.x, at.y); if (petChatOpen) { petChatOpen = false; chatHide(); } } },
    { type: "separator" },
    { label: "Hide Ranky", click: () => petSetShown(false) },
  ]).popup({ window: petWin });
});

async function fromExtension(m) {
  if (m.pet && typeof m.pet === "object") petFromExt(m.pet, m.ext);
  if (Array.isArray(m.notices)) extNotices = m.notices.slice(0, 30);
  if (m.auto && Array.isArray(m.auto.ids)) {
    extAuto = { ids: m.auto.ids.map(String).slice(0, 200), lead: m.auto.lead || null, setup: m.auto.setup && typeof m.auto.setup === "object" ? m.auto.setup : {}, v: Number(m.auto.v) || 0 }; // v 2+: the extension understands "Stop timer at"
    for (const [id, want] of [...autoWant]) if (setupKey(extSetup(id)) === setupKey(want) || Date.now() - (autoWantAt.get(id) || 0) > 180000) { autoWant.delete(id); autoWantAt.delete(id); } // the extension has it now (or didn't take it)
  }
  // The strip style picked in the extension (General › Floating tracker › Strip style).
  if (STYLES.includes(m.style) && m.style !== settings.stripStyle) { settings.stripStyle = m.style; saveSettings(); send("settings", publicSettings()); }
  if (typeof m.anim === "boolean" && m.anim !== (settings.stripAnim !== false)) { settings.stripAnim = m.anim; saveSettings(); send("settings", publicSettings()); }
  // "Ask before completing a task with nothing to show for it" (the extension's setting).
  if (typeof m.warnEmpty === "boolean" && m.warnEmpty !== (settings.warnEmpty !== false)) { settings.warnEmpty = m.warnEmpty; saveSettings(); }
  if (typeof m.show === "boolean" && m.show !== extShow) {
    extShow = m.show;
    settings.hiddenByExt = !m.show; saveSettings();
    if (win) { if (m.show && stripWanted()) win.showInactive(); else win.hide(); }
    buildTray();
  }
  if (m.token && !cu && !linking) {
    linking = true;
    try {
      const c = new ClickUp(String(m.token).trim());
      const info = await c.init(m.teamId || settings.teamId);
      cu = c; settings.teamId = info.teamId; setToken(String(m.token).trim());
      recreate();
      refresh();
    } catch (e) { /* a token ClickUp turned down: wait for the next one */ }
    finally { linking = false; }
  }
}

// ---------- update check (GitHub releases tagged desktop-v*) ----------
let updateInfo = null;
async function checkUpdate() {
  try {
    const res = await fetch("https://api.github.com/repos/" + REPO + "/releases?per_page=20", { headers: { Accept: "application/vnd.github+json" } });
    if (!res.ok) return;
    const rel = (await res.json()).filter((r) => /^desktop-v/.test(r.tag_name || "") && !r.draft)[0];
    if (!rel) return;
    const v = rel.tag_name.replace(/^desktop-v/, "");
    const cmp = (a, b) => { const x = a.split(".").map(Number), y = b.split(".").map(Number); for (let i = 0; i < 3; i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0); } return 0; };
    if (cmp(v, app.getVersion()) > 0) { updateInfo = { version: v, url: rel.html_url }; buildTray(); send("update", updateInfo); }
  } catch (e) {}
}

// ---------- IPC ----------
ipcMain.handle("state", async () => state || (cu ? refresh() : null));
ipcMain.handle("settings", () => publicSettings());
ipcMain.handle("setup", async (e, token) => {
  try {
    const c = new ClickUp(String(token || "").trim());
    const info = await c.init(settings.teamId);
    cu = c; settings.teamId = info.teamId; setToken(String(token).trim());
    recreate();
    refresh();
    return { ok: true, username: info.username };
  } catch (err) {
    return { ok: false, error: err.status === 401 ? "ClickUp didn't accept that token." : String(err.message || err) };
  }
});
ipcMain.handle("expand", (e, on) => { if (on) peek(false); setExpanded(!!on); return expanded; });
// The hover card over the strip: the window grows up (or down, at the top of the
// screen) by the card's own height while the pointer is on it, then goes back
// exactly. The window draws the new layout first ("plan"), so growing or
// shrinking never shows the strip in the wrong place for a frame.
const PEEK_H = 92; // when the window doesn't say how tall its card is
const peekH = (need) => Math.max(56, Math.min(260, Math.round(Number(need) || PEEK_H)));
// peekOn = the window is grown right now; peekBase = the strip's own place,
// kept a moment after shrinking so a "moved" from the resize isn't remembered.
// (Before, pointing back within that moment found peekBase still set, answered
// "open" without growing the window, and the card was drawn squashed.)
let peekBase = null, peekDir = "up", peekOn = false, peekClear = 0;
function peek(on, need) {
  if (!win || win.isDestroyed()) return null;
  if (room && !expanded) {
    // The card's room is already there: only say where, and remember how tall
    // the card is (the pointer counts as on it there).
    const stripH = baseOf(win.getBounds()).height;
    if (on === "plan") return { dir: room.dir, stripH, room: true };
    if (on) { peekOn = true; cardH = peekH(need); return { dir: room.dir, stripH, room: true }; }
    peekOn = false; cardH = 0;
    return null;
  }
  if (on === "plan") {
    // Which way it will open, without growing yet.
    if (expanded) return null;
    const b = peekOn && peekBase ? peekBase : win.getBounds(), disp = screen.getDisplayMatching(b);
    return { dir: b.y - peekH(need) >= disp.bounds.y ? "up" : "down", stripH: b.height };
  }
  if (on) {
    if (expanded) return null;
    const H = peekH(need);
    clearTimeout(peekClear);
    const b = peekOn && peekBase ? peekBase : (peekBase || win.getBounds()), disp = screen.getDisplayMatching(b);
    if (!peekOn) peekDir = b.y - H >= disp.bounds.y ? "up" : "down";
    peekBase = b; peekOn = true;
    // Also when it's already open and its content got taller or shorter.
    const want = { x: b.x, y: peekDir === "up" ? b.y - H : b.y, width: b.width, height: b.height + H };
    const cur = win.getBounds();
    if (cur.x !== want.x || cur.y !== want.y || cur.width !== want.width || cur.height !== want.height) win.setBounds(want);
    return { dir: peekDir, stripH: b.height };
  }
  if (!peekOn || !peekBase) return null;
  peekOn = false;
  win.setBounds(peekBase);
  clearTimeout(peekClear);
  peekClear = setTimeout(() => { if (!peekOn) peekBase = null; }, 250);
  return null;
}
ipcMain.handle("peek", (e, on, need) => peek(on === "plan" ? "plan" : !!on, need));
// Dragging the strip itself (it takes clicks, so it can't be a window drag area): the window follows the
// pointer, and where it is dropped is remembered like a normal move (snaps into the taskbar band).
let rememberPlace = null, dragFrom = null;
ipcMain.handle("drag", (e, phase, x, y) => {
  if (!win || win.isDestroyed() || expanded) return;
  x = Math.round(Number(x)); y = Math.round(Number(y));
  if (!Number.isFinite(x) || !Number.isFinite(y)) return;
  if (phase === "start") { const b = win.getBounds(); dragFrom = { x, y, bx: b.x, by: b.y, w: b.width, h: b.height }; return; }
  if (!dragFrom) return;
  win.setBounds({ x: dragFrom.bx + x - dragFrom.x, y: dragFrom.by + y - dragFrom.y, width: dragFrom.w, height: dragFrom.h });
  if (phase === "end") { dragFrom = null; if (rememberPlace) rememberPlace(); }
});
ipcMain.handle("hover", (e, on) => { if (win && !expanded) win.setOpacity(on ? 1 : Number(settings.opacity) || 1); });
// Windows doesn't send mouse events over a drag area, so watch the cursor here.
let pointerIn = false;
// The strip belongs on the taskbar: after sleep, an Explorer restart, a DPI or
// display change Windows can leave it elsewhere - put it back (checked once a
// second, never while it's grown, being dragged or in the bigger view).
let dockTick = 0;
function keepDocked() {
  if (!win || win.isDestroyed() || !win.isVisible() || expanded || peekBase || !docked()) return;
  if (!room && peekOn) return;
  const d = dockBounds();
  if (room) { const want = withRoom(d), b = win.getBounds(); if (b.x !== want.x || b.y !== want.y || b.width !== want.width || b.height !== want.height) win.setBounds(want); return; }
  const b = win.getBounds();
  if (b.x !== d.x || b.y !== d.y || b.width !== d.width || b.height !== d.height) win.setBounds(d);
}
function watchPointer() {
  if (!win || win.isDestroyed() || !win.isVisible()) return;
  if (++dockTick % 15 === 0 && !pointerIn) keepDocked();
  const p = screen.getCursorScreenPoint(), full = win.getBounds();
  const hit = (r) => p.x >= r.x && p.x < r.x + r.width && p.y >= r.y && p.y < r.y + r.height;
  let inside;
  if (room && !expanded) {
    const s = baseOf(full);
    const c = peekOn && cardH ? { x: s.x, y: room.dir === "up" ? s.y - cardH : s.y + s.height, width: s.width, height: cardH } : null;
    inside = hit(s) || (!!c && hit(c));
    setSolid(inside);
  } else inside = hit(full);
  if (inside === pointerIn) return;
  pointerIn = inside;
  if (inside) keepOnTop();
  if (!expanded) win.setOpacity(inside ? 1 : Number(settings.opacity) || 1);
  send("pointer", inside);
}
ipcMain.handle("open", (e, url) => { if (/^https:\/\/(app\.)?clickup\.com\//.test(String(url))) shell.openExternal(url); });
ipcMain.handle("comments", async (e, force) => { await checkComments(!!force); });
ipcMain.handle("seen", (e, taskId) => { settings.commentsSeen[taskId] = Date.now(); saveSettings(); });
ipcMain.handle("action", async (e, a) => doAction(a));
ipcMain.handle("menu", () => { showStripMenu(); });
// Nothing to show for a task: no filled Description: "..." or File: "..." in its
// description and no comment. A failed read never stops it being completed.
async function nothingToShow(taskId) {
  try {
    const t = await cu.task(taskId, true);
    const desc = String((t && t.description) || "");
    const filled = (n) => { const m = new RegExp("(?:^|\\n)[ \\t*_>-]*" + n + "\\s*:\\s*[*_]*\\s*\"([\\s\\S]*?)\"", "i").exec(desc); return !!(m && m[1].replace(/[*_\s]/g, "")); };
    if (filled("Description") || filled("File")) return false;
    return !(await cu.comments(taskId)).length;
  } catch (e) { return false; }
}
// Team rule (same as the extension, lib-descfmt.js): a description with a File:
// line can't be completed until that line holds a link. Text alone isn't enough.
// "Pre File:" / "Checklist File:" are other fields; the value runs to the next field.
const FIELD_RE = /^[ \t>*_#-]*(?:\*\*|__)?\s*(client\s+description|pre\s+description|pre\s+file|checklist\s+file|description|file)\s*(?:\*\*|__)?\s*:/i;
function fileLinkMissing(desc) {
  const lines = String(desc || "").replace(/\r\n?/g, "\n").split("\n");
  const i = lines.findIndex((l) => { const m = FIELD_RE.exec(l); return m && /^file$/i.test(m[1]); });
  if (i < 0) return false;
  let val = lines[i].replace(FIELD_RE, "");
  for (let j = i + 1; j < lines.length && !FIELD_RE.test(lines[j]); j++) val += "\n" + lines[j];
  // A quoted value ends at its closing quote (notes written below it don't count).
  const q = /^\s*(?:\*\*|__)?\s*["“”„]/.exec(val);
  if (q) { const rest = val.slice(q[0].length); const e = rest.search(/["“”](?=[ \t*_]*(\n|$))/); val = e >= 0 ? rest.slice(0, e) : rest; }
  const links = val.match(/https?:\/\/[^\s"“”<>)\]]+|\b(?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/[^\s"“”<>)\]]*)?/gi) || [];
  // A bare file name (report.pdf) is not a link; an address is.
  return !links.some((u) => /^https?:/i.test(u) || !/\.(png|jpe?g|gif|pdf|docx?|xlsx?|csv|txt)$/i.test(u));
}
async function doAction(a) {
  try {
    const run = state && state.running;
    if (a.type === "stop" && run) {
      await cu.stopTimer();
      await cu.setStatus(run.taskId, "to do").catch(() => {});
      lastStopped = state.task && state.task.isExtra ? lastStopped : { id: run.taskId, name: run.taskName };
    } else if (a.type === "cheat") {
      const c = String(a.cmd || "").trim().toLowerCase();
      if (!/^\/automation(\s+(on|off))?$/.test(c)) throw new Error("Unknown command");
      settings.cheatAuto = !/off$/.test(c); saveSettings();
      return { ok: true, msg: settings.cheatAuto ? "Automation is in the ▾ menu ✓" : "Automation hidden" };
    } else if ((a.type === "complete" || a.type === "doneToday") && run) {
      if (state.task && state.task.isExtra) throw new Error("The recurring Extra Task can't be completed here.");
      const tk = await cu.task(run.taskId, true).catch(() => null);
      if (tk && fileLinkMissing(tk.description)) {
        await dialog.showMessageBox(win && !win.isDestroyed() ? win : undefined, {
          type: "warning", buttons: ["OK"], noLink: true, title: "ClickUp Tracker",
          message: "“" + (run.taskName || "This task") + "” can't be completed yet",
          detail: "Its File: \"\" has no link. Attach the file (or paste its link) in File: \"\" in ClickUp, then complete it.",
        });
        return { ok: true, cancelled: true };
      }
      if (settings.warnEmpty !== false && (await nothingToShow(run.taskId))) {
        const r = await dialog.showMessageBox(win && !win.isDestroyed() ? win : undefined, {
          type: "warning", buttons: ["Complete anyway", "Cancel"], defaultId: 1, cancelId: 1, noLink: true,
          title: "ClickUp Tracker", message: "\u201c" + (run.taskName || "This task") + "\u201d has nothing to show for it yet",
          detail: "No Description: \"\u2026\", no File: \"\u2026\" and no comment. Add one in ClickUp (or a comment here), or complete it anyway.",
        });
        if (r.response !== 0) return { ok: true, cancelled: true };
      }
      await cu.stopTimer().catch(() => {});
      // Done today: the due date becomes today (the day it was really finished).
      if (a.type === "doneToday") { const d = new Date(); d.setHours(17, 0, 0, 0); await cu.setDue(run.taskId, d.getTime()); }
      await cu.setStatus(run.taskId, "complete");
      if (resumeTask && resumeTask.id === run.taskId) resumeTask = null;
    } else if (a.type === "start" || a.type === "extra" || a.type === "resume") {
      const target = a.type === "extra" ? state.extra && state.extra.id : a.type === "resume" ? state.last && state.last.id : a.taskId;
      if (!target) throw new Error(a.type === "extra" ? "No Extra Task found for you." : "Nothing to start.");
      // A live client notice for its client: ask first.
      if (a.type !== "extra" && extNotices.length) {
        const tk = await cu.task(target).catch(() => null);
        const nn = tk && noticeFor(tk.client);
        if (nn) {
          const r = await dialog.showMessageBox(win && !win.isDestroyed() ? win : undefined, {
            type: "warning", buttons: ["Start anyway", "Cancel"], defaultId: 1, cancelId: 1, noLink: true,
            title: "ClickUp Tracker", message: nn.icon + " " + nn.label + " for " + nn.client, detail: (nn.summary ? nn.summary + "\n\n" : "") + "Start \u201c" + (tk.name || "this task") + "\u201d anyway?",
          });
          if (r.response !== 0) return { ok: true, cancelled: true };
        }
      }
      if (run) {
        await cu.stopTimer().catch(() => {});
        if (run.taskId !== target) await cu.setStatus(run.taskId, "to do").catch(() => {});
        if (a.type === "extra" && run.taskId !== target) resumeTask = { id: run.taskId, name: run.taskName };
      }
      await cu.setStatus(target, "in progress").catch(() => {});
      await cu.startTimer(target, a.note || "");
      if (a.type === "resume") resumeTask = null;
    } else if (a.type === "comment") {
      await cu.comment(a.taskId, a.text, a.files);
      commentsAt = 0;
    } else if (a.type === "note" && run && run.entryId) {
      await cu.setEntryNote(run.entryId, a.text);
    } else if (a.type === "lists") { // New task: where it can go
      return { ok: true, lists: await cu.lists(!!a.force) };
    } else if (a.type === "create") { // New task; "start" starts its timer straight away (the running one stops)
      // The team's description format (Pre Description, Pre File, Description, File), as the extension writes it: typed text -> Pre Description, links on the last lines -> File.
      const fields = { ...(a.fields || {}) };
      fields.description = globalThis.PcmDescFmt.apply(String(fields.description || ""), {}, 2);
      const t = await cu.createTask(String(a.listId || ""), fields);
      if (a.start) {
        if (run) { await cu.stopTimer().catch(() => {}); await cu.setStatus(run.taskId, "to do").catch(() => {}); }
        await cu.setStatus(t.id, "in progress").catch(() => {});
        await cu.startTimer(t.id, "");
      }
      await refresh();
      return { ok: true, task: t };
    } else if (a.type === "details") { // the details panel (bigger view)
      return { ok: true, task: await cu.details(String(a.taskId || (run && run.taskId) || "")) };
    } else if (a.type === "update") { // details panel / date buttons / estimate: only the fields given change
      const id = String(a.taskId || (run && run.taskId) || "");
      if (!id) throw new Error("No task.");
      await cu.update(id, a.fields || {});
    } else if (a.type === "addTime") { // tracked time that was missed (double-click the tracked time)
      const id = String(a.taskId || (run && run.taskId) || "");
      if (!id) throw new Error("No task.");
      await cu.addTime(id, a.ms, a.note);
    }
    await refresh();
    return { ok: true };
  } catch (err) {
    await refresh().catch(() => {});
    send("error", String(err && err.message ? err.message : err));
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
}

// ---------- start ----------
app.whenReady().then(async () => {
  if (process.platform === "darwin" && app.dock) app.dock.hide();
  loadSettings();
  // Installed: start with the computer from the first run on (the tray menu's
  // "Start with Windows / macOS" turns it off).
  if (app.isPackaged && !settings.autostartSet) {
    try { loginSet(true); } catch (e) {}
    settings.autostartSet = true; saveSettings();
  }
  startLink();
  const token = process.env.PCM_DEMO ? null : getToken();
  if (process.env.PCM_DEMO) cu = demoClickUp(); // made-up data for testing - never set in a release
  if (token) {
    try { cu = new ClickUp(token); await cu.init(settings.teamId); settings.teamId = cu.teamId; saveSettings(); }
    catch (e) { if (e.status === 401) { cu = null; setToken(null); } }
  }
  createWindow();
  buildTray();
  refresh();
  setInterval(watchPointer, 70); // quick enough that a click on the strip is never let through
  setInterval(keepOnTop, 700);                      // back above the taskbar if Windows covered it
  setInterval(paintTrayText, 15000);                 // menu-bar time / tooltip
  setInterval(syncSecsTimer, 2000);                  // seconds on: a 1 s repaint only while a timer runs
  screen.on("display-metrics-changed", () => { if (win && docked() && !expanded && !peekBase) placeStrip(dockBounds()); });
  // A monitor unplugged: the strip goes back to a taskbar / a screen that is there.
  screen.on("display-removed", () => { if (win && !expanded) recreate(); });
  setInterval(() => refresh(), 60000);       // the timer, today's time, next tasks
  setInterval(() => checkComments(false), 30000); // each task at most every 3 minutes
  checkUpdate();
  setInterval(checkUpdate, 6 * 3600000);
  nativeTheme.on("updated", () => send("settings", publicSettings()));
});
app.on("second-instance", () => { if (win) { win.show(); settings.hiddenByExt = false; if (isMac) settings.macStrip = true; saveSettings(); buildTray(); } });

// PCM_DEMO=1: made-up data so the window and the taskbar strip can be looked at
// without a ClickUp token. Never used in normal running.
function demoClickUp() {
  const start = Date.now() - 27 * 60000;
  return {
    teamId: "1", userId: "1",
    init: async () => ({ teamId: "1", username: "Demo" }),
    running: async () => ({ entryId: "e1", taskId: "t1", taskName: "Fix the redirect rule on the service pages", startMs: start, description: "" }),
    todayEntries: async () => ({ total: 3 * 3600000, byTask: new Map([["t1", 15 * 60000]]) }),
    extraTask: async () => ({ id: "x1", name: "Extra Tasks - Demo" }),
    task: async () => ({ name: "Fix the redirect rule on the service pages", estimateMs: 3600000, client: "Acme", url: "https://app.clickup.com/t/t1", dueDateMs: Date.now(), status: "in progress" }),
    dueToday: async () => [],
    comments: async () => [],
    stopTimer: async () => { console.log("[demo] stopTimer"); }, setStatus: async (id, s) => { console.log("[demo] setStatus " + id + " " + s); }, startTimer: async (id) => { console.log("[demo] startTimer " + id); }, setEntryNote: async () => {}, comment: async () => {},
  };
}
app.on("window-all-closed", (e) => { /* keep running in the tray */ });
