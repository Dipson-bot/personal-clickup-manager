// The light tracker on the Mac and Linux, used like a person would: a pretend ClickUp on this computer, real pointer
// clicks, pictures of the screen. Made-up names. node test/unix.js <program> <folder for pictures>
// Linux needs a screen (xvfb-run), xdotool and ImageMagick; the Mac uses its own tools.
const http = require("http"), fs = require("fs"), path = require("path"), os = require("os"), cp = require("child_process");
const exe = path.resolve(process.argv[2]), shots = path.resolve(process.argv[3] || "shots"), mac = process.platform === "darwin";
const port = 47998, api = 47997, ID = "a".repeat(32), TOK = "pk_test_only_1234567890", H = 3600000;
fs.mkdirSync(shots, { recursive: true });
let pass = 0, fail = 0;
const ok = (c, n, x) => { c ? pass++ : (fail++, console.log("FAIL " + n, x === undefined ? "" : JSON.stringify(x))); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 6000) => { for (const t = Date.now(); Date.now() - t < ms; await wait(60)) { try { const v = await f(); if (v) return v; } catch (e) {} } return null; };
const run = (c, a) => { try { return cp.execFileSync(c, a, { timeout: 20000, stdio: ["ignore", "pipe", "pipe"] }).toString(); } catch (e) { console.log("  " + c + ": " + String(e.stderr || e.message).slice(0, 300)); return ""; } };
const photo = (n) => mac ? run("screencapture", ["-x", path.join(shots, n + ".png")]) : run("import", ["-window", "root", path.join(shots, n + ".png")]);

// ---- the pointer ----
const swift = path.join(os.tmpdir(), "pcm-pointer");
if (mac) {
  fs.writeFileSync(swift + ".swift", `import CoreGraphics
import Foundation
let a = CommandLine.arguments
func key(_ c: CGKeyCode, _ s: String, _ f: CGEventFlags) { for d in [true, false] { let e = CGEvent(keyboardEventSource: nil, virtualKey: c, keyDown: d)!; if !s.isEmpty { let u = Array(s.utf16); e.keyboardSetUnicodeString(stringLength: u.count, unicodeString: u) }; e.flags = f; e.post(tap: .cghidEventTap); usleep(25000) } }
if a[1] == "type" { for c in a[2] { key(49, String(c), []) }; exit(0) }
if a[1] == "key" { key(CGKeyCode(Int(a[2])!), "", a[3] == "cmd" ? .maskCommand : []); exit(0) }
if a[1] == "windows" { // the places of one program's windows on the screen
  for w in CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as! [[String: Any]] where (w[kCGWindowOwnerPID as String] as! Int) == Int(a[2])! { let b = w[kCGWindowBounds as String] as! [String: Double]; print(b["X"]!, b["Y"]!, b["Width"]!, b["Height"]!) }
  exit(0)
}
let p = CGPoint(x: Double(a[2])!, y: Double(a[3])!)
func e(_ t: CGEventType, _ b: CGMouseButton, _ p: CGPoint) { CGEvent(mouseEventSource: nil, mouseType: t, mouseCursorPosition: p, mouseButton: b)?.post(tap: .cghidEventTap); usleep(60000) }
e(.mouseMoved, .left, CGPoint(x: p.x - 1, y: p.y)); e(.mouseMoved, .left, p)
if a[1] == "click" { e(.leftMouseDown, .left, p); e(.leftMouseUp, .left, p) }
if a[1] == "right" { e(.rightMouseDown, .right, p); e(.rightMouseUp, .right, p) }
if a[1] == "drag" { let q = CGPoint(x: Double(a[4])!, y: Double(a[5])!); e(.leftMouseDown, .left, p); for i in 1...10 { e(.leftMouseDragged, .left, CGPoint(x: p.x + (q.x - p.x) * Double(i) / 10, y: p.y + (q.y - p.y) * Double(i) / 10)) }; e(.leftMouseUp, .left, q) }
`);
  run("swiftc", ["-o", swift, swift + ".swift"]);
}
let k = 1;
const pointer = (what, x, y, x2, y2) => {
  if (mac) return run(swift, [what, x, y, x2 || 0, y2 || 0].map((v, i) => i ? String(v / k) : v));
  const go = (x, y) => run("xdotool", ["mousemove", String(Math.round(x)), String(Math.round(y))]);
  go(x - 1, y); go(x, y);
  if (what === "click") run("xdotool", ["click", "1"]);
  if (what === "right") run("xdotool", ["click", "3"]);
  if (what === "drag") { run("xdotool", ["mousedown", "1"]); for (let i = 1; i <= 10; i++) go(x + (x2 - x) * i / 10, y + (y2 - y) * i / 10); run("xdotool", ["mouseup", "1"]); }
};

// ---- a pretend ClickUp ----
const mid = new Date(); mid.setHours(0, 0, 0, 0);
const T = (id, name, o = {}) => ({ id, name, url: "https://app.clickup.com/t/" + id, list: { name: "Acme Cooling" }, status: { status: "to do" }, time_estimate: 2 * H, due_date: String(mid.getTime() + 17 * H), start_date: null, text_content: 'Description: "done"\nFile: "https://example.com/x"', assignees: [{ id: 7 }], ...o });
const tasks = { t1: T("t1", "Fix the redirect rule on the service pages"), t2: T("t2", "Write the maintenance plan page") };
const S = { cur: { id: "t1", start: Date.now() - 27 * 60000 }, log: [] };
const srv = http.createServer((q, r) => {
  let b = ""; q.on("data", (c) => b += c); q.on("end", () => {
    const u = new URL(q.url, "http://x"), p = u.pathname.replace("/api/v2", ""), body = b ? JSON.parse(b) : null, say = (j, c = 200) => { r.writeHead(c, { "Content-Type": "application/json" }); r.end(JSON.stringify(j)); };
    if (q.headers.authorization !== TOK) return say({ err: "Token invalid" }, 401);
    if (q.method !== "GET") S.log.push(q.method + " " + p);
    let m;
    if (p === "/user") return say({ user: { id: 7, username: "Ann Lee" } });
    if (p === "/team") return say({ teams: [{ id: "9" }] });
    if (p === "/team/9/time_entries/current") return say({ data: S.cur ? { id: "e", start: String(S.cur.start), duration: -1, task: { id: S.cur.id, name: tasks[S.cur.id].name } } : null });
    if (p === "/team/9/time_entries/stop") { S.cur = null; return say({ data: {} }); }
    if (p === "/team/9/time_entries/start") { S.cur = { id: body.tid, start: Date.now() }; return say({ data: {} }); }
    if (p === "/team/9/time_entries") return say({ data: [] });
    if (p === "/team/9/task") return say({ tasks: Object.values(tasks).filter((t) => t.status.status !== "complete") });
    if ((m = /^\/task\/(\w+)\/comment$/.exec(p))) return say({ comments: [] });
    if ((m = /^\/task\/(\w+)$/.exec(p)) && tasks[m[1]]) { const t = tasks[m[1]]; if (q.method === "PUT") { if (body.status) t.status = { status: body.status }; if ("due_date" in body) t.due_date = body.due_date && String(body.due_date); } return say(t); }
    if ((m = /^\/list\//.exec(p))) return say({ statuses: [{ status: "to do", type: "open" }, { status: "in progress", type: "custom" }, { status: "complete", type: "closed" }] });
    say({ err: "no such address" }, 404);
  });
});
const post = (body, origin = "chrome-extension://" + ID) => new Promise((res) => { const q = http.request({ host: "127.0.0.1", port, method: "POST", path: "/pcm", headers: { Origin: origin, "Content-Type": "text/plain" } }, (r) => { let t = ""; r.on("data", (c) => t += c); r.on("end", () => { try { res(JSON.parse(t)); } catch (e) { res(r.statusCode); } }); }); q.on("error", () => res(null)); q.end(JSON.stringify({ ext: ID, ...body })); });
const read = (n) => JSON.parse(fs.readFileSync(path.join(shots, n + ".json"), "utf8"));
const size = (n) => { const b = fs.readFileSync(path.join(shots, n + ".png")); return [b.readUInt32BE(16), b.readUInt32BE(20)]; };
const done = () => { try { return fs.readFileSync(path.join(shots, "pc.log"), "utf8"); } catch (e) { return ""; } };
const words = (n) => read(n).words.join(" | ");
const start = (dir, env) => { const p = cp.spawn(exe, [], { env: { ...process.env, PCM_PORT: String(port), PCM_USERDATA: dir, ...env } }); p.stderr.on("data", (d) => console.log("  app: " + String(d).trim().slice(0, 400))); return p; };
const gone = (p) => until(() => p.exitCode !== null || p.signalCode !== null);
const folder = (s) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), "pcm-unix-")); fs.writeFileSync(path.join(d, "settings.json"), JSON.stringify({ imported: true, foldersImported: true, ...s })); return d; };
const cost = (p) => { const [rss, time] = run("ps", ["-o", "rss=,time=", "-p", String(p.pid)]).trim().split(/\s+/); return Math.round(rss / 1024) + " MB, processor time " + time; };

(async () => {
  await new Promise((r) => srv.listen(api, "127.0.0.1", r));
  // ---- 1. the strip, against the pretend ClickUp ----
  const AT = { x: 200, y: 400 }, dir = folder({ floatAt: AT, dock: false, petUp: false });
  let p = start(dir, { PCM_HIDDEN: "here", PCM_API: String(api), PCM_SHOTS: shots });
  try {
    let r = await until(() => post({}));
    ok(r && r.app === "clickup-tracker" && r.light === true && r.signedIn === false, "answers the extension", r);
    ok(await post({}, "https://example.com") === 404, "a website gets nothing");
    await post({ token: "pk_wrong_one_123" }); await wait(500); ok((await post({})).signedIn === false, "a refused sign-in is not kept");
    const signIn = { token: TOK, teamId: "9", style: "B", show: true }; await post(signIn);
    r = await until(async () => { const x = await post({}); if (!x.signedIn) { await post(signIn); await wait(400); } return x.timer && x; }); // a slow computer may still be on the refused one
    ok(r && r.signedIn && r.user === "Ann Lee" && r.timer.taskId === "t1", "signs in and says what runs", r);
    ok((fs.statSync(path.join(dir, "settings.json")).mode & 0o77) === 0, "nobody else can read the sign-in");
    await until(() => /27m/.test(words("strip"))); ok(/27m \/ 2h.*Today 27m\/7h/.test(words("strip")), "the times", words("strip"));
    k = size("strip")[0] / 300; console.log("  pixels per point: " + k);
    AT.x = 200; AT.y = 400;
    await wait(500); photo("screen-strip");
    pointer("move", AT.x + 110 * k, AT.y + 12 * k);
    await wait(700); ok(!fs.existsSync(path.join(shots, "card.json")), "pointing at it opens nothing"); pointer("click", AT.x + 110 * k, AT.y + 12 * k);
    ok(await until(() => /Overall 27m \/ 2h/.test(words("card"))), "a press on it opens the card"); await wait(300); photo("screen-card");
    const spot = (n, re) => read(n).spots.find((s) => re.test(s.hit));
    const press = async (n, re) => { const s = spot(n, re); if (!s) return false; const y = n === "card" ? AT.y - 4 * k - size("card")[1] : AT.y; pointer("click", AT.x + s.x, y + s.y); return true; };
    await press("card", /^Cal\(false\)/); ok(await until(() => /Due date ·/.test(words("card"))), "our own calendar opens"); await wait(300); photo("screen-calendar");
    const day = spot("card", /^CalPick/) && read("card").spots.filter((s) => /^CalPick/.test(s.hit))[14].hit.match(/\d+/)[0];
    await press("card", new RegExp("^CalPick\\(" + day)); ok(await until(() => Number(tasks.t1.due_date) === new Date(+day).setHours(17, 0, 0, 0)), "a due date is saved at 5 PM", tasks.t1.due_date);
    await until(async () => !/…$/.test(words("strip")));
    await press("strip", /^Do\(Stop\)/); ok(await until(() => !S.cur), "■ stops the timer", S.log);
    await until(() => spot("strip", /^Do\(Start/) || spot("strip", /^Do\(Resume/)); await press("strip", /^Do\((Start|Resume)/); ok(await until(() => S.cur), "▶ starts one", S.log);
    await until(() => spot("strip", /DoneToday/)); const was = S.cur && S.cur.id; await press("strip", /DoneToday/); ok(await until(() => was && tasks[was].status.status === "complete" && !S.cur), "✓ completes it", S.log);
    for (const s of ["L", "F", "H", "J"]) { await post({ style: s }); await wait(200); }
    pointer("drag", AT.x + 100 * k, AT.y + 4 * k, AT.x + 200 * k, AT.y + 104 * k); await wait(400);
    const f = JSON.parse(fs.readFileSync(path.join(dir, "settings.json"), "utf8")).floatAt; ok(Math.abs(f.x - AT.x - 100 * k) < 3 && Math.abs(f.y - AT.y - 100 * k) < 3, "it can be dragged, and stays there", f);
    p.kill(); await gone(p); p = start(dir, { PCM_HIDDEN: "here", PCM_API: String(api), PCM_SHOTS: shots });
    r = await until(async () => { const x = await post({}); return x && x.signedIn && x; }); ok(r, "signed in again after a restart, by itself");
  } finally { p.kill(); await gone(p); }

  // ---- 2. Ranky, as people see him ----
  const home = folder({ petBounds: { x: 300, y: 300 }, petScale: 1.5 });
  p = start(home, {});
  try {
    ok(await until(async () => (await post({})).rankyUp === true), "Ranky is on the screen"); await wait(800); photo("screen-ranky");
    await post({ pet: { on: true, svg: "", color: "#22c55e", look: "plain", state: "idle", looks: [{ id: "plain", name: "Ranky" }, { id: "two", name: "Another look" }], act: "reminder", actAt: Date.now(), actRem: "rem-abc1", actText: "Reminder: send the weekly numbers before the meeting, and check the menu on phones & tablets." } });
    await wait(700); photo("screen-reminder");
    console.log("  still, with a reminder: " + cost(p)); await wait(5000); console.log("  5 s later: " + cost(p));
    const set = () => JSON.parse(fs.readFileSync(path.join(home, "settings.json"), "utf8")), x = 300 + 135 * k, y = 300 + 250 * k; // his chest: beside him clicks go through, above him is the bubble
    pointer("drag", x, y, x + 150, y + 60); await wait(500); const b = set().petBounds; ok(Math.abs(b.x - 450) < 4 && Math.abs(b.y - 360) < 4, "he can be dragged", b); photo("screen-dragged");
    pointer("right", x + 150, y + 60); await wait(900); photo("screen-menu");
    if (!mac) { run("xdotool", ["key", "Escape"]); await wait(400); }
    ok((await post({})).app === "clickup-tracker", "still answers after his menu"); photo("screen-end");
  } finally { p.kill(); await gone(p); }

  // ---- 3. the chat, Task and New task ----
  if (mac) {
    const [W, Hi] = size("screen-end").map((v) => v / k), px = Math.round(W / 2), py = Math.round(Hi - 400), sx = 40, sy = 60;
    tasks.t1.status = { status: "in progress" }; S.cur = { id: "t1", start: Date.now() - 27 * 60000 };
    p = start(folder({ floatAt: { x: sx * k, y: sy * k }, dock: false, petUp: true, petBounds: { x: px * k, y: py * k }, petScale: 1, pcCmds: true }), { PCM_HIDDEN: "here", PCM_API: String(api), PCM_SHOTS: shots, PCM_KEPT: "1500", PCM_COUNT: "1500" });
    const wins = () => run(swift, ["windows", String(p.pid)]).trim().split("\n").map((l) => l.split(" ").map(Number));
    const at = (w, h) => until(() => wins().find((b) => b[2] === w && b[3] === h)), none = (w, h) => until(() => !wins().some((b) => b[2] === w && b[3] === h));
    const click = (x, y) => run(swift, ["click", String(x), String(y)]), type = (t) => run(swift, ["type", t]), key = (n, m) => run(swift, ["key", String(n), m || ""]);
    const ranky = async () => { await wait(700); click(px + 90, py + 165); }; // not a double click
    try {
      const hello = { token: TOK, teamId: "9", style: "B", show: true, pet: { on: true, svg: "", color: "#22c55e", look: "plain", state: "idle", looks: [{ id: "plain", name: "Ranky" }] } };
      // sent again until it is signed in, as the extension does: the very first one can come before the program is ready
      const on = await until(async () => { const r = await post({}); if (!r.signedIn) await post(hello); return r.timer && r; }, 15000);
      ok(on, "connected"); if (!on) throw new Error("never connected: nothing after this would say anything");
      ok(await until(() => { const w = wins(); return w.some((b) => b[2] === 300) && w.some((b) => b[3] > 120); }), "Ranky and the strip are on the screen", wins()); photo("before-chat"); await wait(500); console.log("  closed: " + cost(p));
      await ranky(); ok(await until(async () => (await post({})).chat === true), "a click on Ranky opens the chat");
      let c = await at(340, 540); ok(c, "its window is there", wins()); await wait(2500); photo("chat");
      const ask = async (type) => { const poll = post({ chatPoll: true }); await wait(200); await type(); key(36); const r = await Promise.race([poll, wait(8000)]); return r && r.asks && r.asks[0]; };
      let q = await ask(() => type("What is next?")); ok(q && q.q === "What is next?", "typed words reach the extension", q);
      if (q) await post({ chatAnswers: [{ id: q.id, text: "The maintenance plan page is next." }] }); await wait(600); photo("chat-answer");
      cp.execFileSync("pbcopy", { input: "pasted question" }); q = await ask(() => key(9, "cmd")); ok(q && q.q === "pasted question", "a copied question can be pasted", q);
      if (q) await post({ chatAnswers: [{ id: q.id, text: "Got it." }] });
      const say = async (t) => { await wait(700); await type(t); key(36); }; // PC commands: written down here, never done
      await say("lock my computer"); ok(await until(() => /^Lock /m.test(done())), "a PC command is taken here", done());
      await say("shut down my pc"); await wait(700); photo("chat-pc"); await say("no"); await wait(2500); ok(!/Shutdown/.test(done()), "nothing without a yes", done());
      await say("shut down my pc"); await say("yes"); ok(await until(() => /^Shutdown /m.test(done())), "with a yes and the countdown it is", done());
      console.log("  chat open: " + cost(p));
      await ranky(); ok(await none(340, 540) && (await post({})).chat === false, "a second click closes it");
      await wait(2500); await ranky(); ok(await at(340, 540), "it opens again after its page was dropped"); await wait(1500); photo("chat-again");
      click(W - 30, Hi / 2); ok(await none(340, 540), "using another program closes it");
      await ranky(); c = await at(340, 540); await wait(1500); if (c) click(c[0] + 205, c[1] + 20); // tabs: Chat 35, My cards 120, Task 205, New task 285
      let b = await at(460, 640); ok(b && await none(340, 540), "the Task tab: the bigger view in place of the chat", wins()); await wait(2500); photo("task");
      if (b) { run(swift, ["drag", String(b[0] + 375), String(b[1] + 18), String(b[0] + 435), String(b[1] + 48)]); await wait(600); const m = wins().find((x) => x[2] === 460 && x[3] === 640); ok(m && Math.abs(m[0] - b[0]) > 15, "it can be dragged by its top", [b, m]); b = m || b; click(b[0] + 285, b[1] + 20); await wait(1500); photo("new-task"); }
      if (b) { click(b[0] + 35, b[1] + 20); ok(await at(340, 540) && await none(460, 640), "and back to the chat", wins()); }
      await ranky(); await none(340, 540);
      run(swift, ["click", String(sx + 110), String(sy + 12)]); // the ⤢ is on the strip's card
      const spot = (n, re) => read(n).spots.find((s) => re.test(s.hit));
      const big = await until(() => spot("card", /^Big/)), cs = size("card"), cw = big && await until(() => wins().find((b) => Math.abs(b[2] - cs[0] / k) < 2 && Math.abs(b[3] - cs[1] / k) < 2));
      if (cw) click(cw[0] + big.x / k, cw[1] + big.y / k); ok(await at(460, 640), "expand on the strip opens the bigger view", [big, wins()]); await wait(1200); photo("expand");
      ok((await post({})).app === "clickup-tracker", "still answers");
    } catch (e) { ok(false, String(e.message || e), wins()); photo("stopped"); } finally { p.kill(); await gone(p); }
  }
  // ---- 3b. Linux: the small chat ----
  if (!mac) {
    fs.rmSync(path.join(shots, "pc.log"), { force: true });
    p = start(folder({ petUp: true, petBounds: { x: 500, y: 520 }, petScale: 1, pcCmds: true }), { PCM_HIDDEN: "here", PCM_API: String(api), PCM_SHOTS: shots, PCM_COUNT: "1500" });
    const place = () => { try { const o = cp.execFileSync("xdotool", ["search", "--onlyvisible", "--name", "^Ask Ranky$", "getwindowgeometry", "--shell"], { stdio: ["ignore", "pipe", "ignore"] }).toString(), g = (n) => Number(new RegExp("^" + n + "=(\\d+)", "m").exec(o)[1]); return { x: g("X"), y: g("Y"), w: g("WIDTH"), h: g("HEIGHT") }; } catch (e) { return null; } };
    const said = () => read("chat").map((l) => (l[0] ? "me: " : "ranky: ") + l[1]).join("\n");
    const say = async (t) => { await wait(400); run("xdotool", ["type", "--delay", "25", t]); run("xdotool", ["key", "Return"]); };
    const ranky = async () => { await wait(700); pointer("click", 590, 685); };
    try {
      const hello = { token: TOK, teamId: "9", style: "B", show: true, pet: { on: true, svg: "", color: "#22c55e", look: "plain", state: "idle", looks: [{ id: "plain", name: "Ranky" }] } };
      ok(await until(async () => { const r = await post({}); if (!r.signedIn) await post(hello); return r.signedIn && r.rankyUp; }, 15000), "connected, Ranky up");
      await ranky(); const w = await until(place); ok(w && w.w === 320 && w.x >= 0 && w.y >= 0 && w.x + w.w <= 1280 && w.y + w.h <= 800, "a click on Ranky opens the chat, whole on the screen", w); if (!w) throw new Error("no chat window");
      ok((await post({})).chat === true, "the extension knows it is open");
      await wait(600); photo("linux-chat"); pointer("click", w.x + 160, w.y + w.h - 26); // no window manager here: the keys go where the pointer is
      const poll = post({ chatPoll: true }); await say("What is next?"); const r = await Promise.race([poll, wait(8000)]), q = r && r.asks && r.asks[0];
      ok(q && q.q === "What is next?" && q.pc === true, "typed words reach the extension", q);
      if (q) await post({ chatAnswers: [{ id: q.id, text: "The maintenance plan page is next. It is due on Friday, and nobody has started it yet." }] });
      ok(await until(() => /ranky: The maintenance plan/.test(said())), "the answer is in the chat");
      await say("lock my computer"); ok(await until(() => /^Lock /m.test(done()) && /ranky: Test: Lock/.test(said())), "a PC command is taken here", [done(), said()]);
      await say("shut down my pc"); ok(await until(() => /shut down the computer\? Save your work first/.test(said())), "it asks first, and says to save", said()); await wait(300); photo("linux-chat-pc");
      await say("no"); await wait(2500); ok(!/Shutdown/.test(done()), "nothing without a yes", done());
      await say("shut down my pc"); await say("yes"); ok(await until(() => /^Shutdown /m.test(done())), "with a yes and the countdown it is", done());
      run("xdotool", ["key", "Escape"]); ok(await until(async () => !place() && (await post({})).chat === false), "Esc closes it");
      await ranky(); ok(await until(place), "it opens again"); await wait(400); photo("linux-chat-again"); await ranky(); ok(await until(() => !place()), "a second click closes it");
    } catch (e) { ok(false, String(e.message || e)); photo("linux-chat-stopped"); } finally { p.kill(); await gone(p); }
  }
  srv.close();
  console.log(pass + " passed, " + fail + " failed"); process.exit(fail ? 1 : 0);
})();
