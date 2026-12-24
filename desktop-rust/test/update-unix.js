// The light tracker updates itself on the Mac and Linux, from a pretend GitHub on this computer.
// node test/update-unix.js <the .app, or the program on Linux>. Own ports and folders; its windows are off the screen.
const http = require("http"), fs = require("fs"), path = require("path"), os = require("os"), cp = require("child_process"), crypto = require("crypto");
const src = path.resolve(process.argv[2]), mac = process.platform === "darwin", ID = "a".repeat(32), REPO = "Dipson-bot/personal-clickup-manager";
const F = mac ? "ClickUp-Tracker-Light-mac.zip" : "ClickUp-Tracker-Light-linux.tar.gz", IN = mac ? "ClickUp Tracker Light.app" : "clickup-tracker-light";
const top = fs.mkdtempSync(path.join(os.tmpdir(), "pcm-update-"));
let pass = 0, fail = 0, next = 47960;
const ok = (c, n, x) => { c ? pass++ : (fail++, console.log("FAIL " + n, x === undefined ? "" : JSON.stringify(x))); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 20000) => { for (const t = Date.now(); Date.now() - t < ms; await wait(80)) { try { const v = await f(); if (v) return v; } catch (e) {} } return null; };
const run = (c, ...a) => cp.execFileSync(c, a, { stdio: ["ignore", "pipe", "pipe"] }).toString();
const alive = (pid) => { try { process.kill(pid, 0); return !/^Z/.test(run("ps", "-o", "stat=", "-p", String(pid)).trim()); } catch (e) { return false; } };
const owner = (port) => { try { return +run("lsof", "-nP", "-t", "-iTCP:" + port, "-sTCP:LISTEN").trim().split("\n")[0]; } catch (e) { return 0; } };
const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");
const program = (at) => mac ? path.join(at, "Contents/MacOS/clickup-tracker") : at;
const mark = (at) => mac ? run("plutil", "-extract", "CFBundleShortVersionString", "raw", path.join(at, "Contents/Info.plist")).trim() : sha(fs.readFileSync(at));

// a newer version, packed the way a release is; change() alters it before it is packed
function pack(name, change, sign = true) {
  const dir = path.join(top, name), at = path.join(dir, IN), out = path.join(top, name + "-" + F);
  fs.mkdirSync(dir); run("cp", "-R", src, at);
  if (mac) run("plutil", "-replace", "CFBundleShortVersionString", "-string", "9.0.0", path.join(at, "Contents/Info.plist")); else fs.appendFileSync(at, "the next version");
  if (change) change(at);
  if (mac && sign) run("codesign", "--force", "--sign", "-", at);
  if (mac) run("ditto", "-c", "-k", "--keepParent", at, out); else run("tar", "-C", dir, "-czf", out, IN);
  return { file: fs.readFileSync(out), mark: mark(at) };
}
async function world(rel, o = {}) {
  const port = next++, api = next++, dir = path.join(top, "w" + port), home = path.join(dir, "My Apps"), at = path.join(home, mac ? "My Tracker.app" : "my tracker");
  fs.mkdirSync(home, { recursive: true }); fs.mkdirSync(path.join(dir, "data")); run("cp", "-R", src, at);
  fs.writeFileSync(path.join(dir, "data/settings.json"), JSON.stringify({ imported: true, foldersImported: true, kept: "yes" }));
  const tag = "light-v9.0.0", W = { log: [], port, at, home };
  let rels = [{ tag_name: tag, draft: false, prerelease: false, assets: [{ name: F, state: "uploaded", size: rel.file.length, digest: "sha256:" + sha(rel.file), browser_download_url: "https://github.com/" + REPO + "/releases/download/" + tag + "/" + F }] }];
  const srv = http.createServer((q, r) => {
    W.log.push(q.url); W.auth = W.auth || q.headers.authorization;
    if (q.url.startsWith("/get/api.github.com/repos/" + REPO + "/releases")) { r.writeHead(200); return r.end(JSON.stringify(rels)); }
    if (q.url.endsWith("/" + F)) { r.writeHead(200); rels = []; return r.end(o.sent || rel.file); } // the new one finds nothing newer
    r.writeHead(404); r.end("{}");
  });
  await new Promise((r) => srv.listen(api, "127.0.0.1", r));
  if (o.locked) fs.chmodSync(home, 0o555);
  const p = cp.spawn(program(at), [], { env: { ...process.env, PCM_HIDDEN: "1", PCM_PORT: String(port), PCM_API: String(api), PCM_USERDATA: path.join(dir, "data"), PCM_UPDATE: "999", PCM_SAY: "no" }, stdio: ["ignore", "ignore", "pipe"] });
  p.stderr.on("data", (d) => { if (!/dbind|Gtk/.test(d)) console.log("  app: " + String(d).trim().slice(0, 300)); });
  W.pid = p.pid; W.up = () => owner(port); W.old = mark(at);
  W.set = () => JSON.parse(fs.readFileSync(path.join(dir, "data/settings.json"), "utf8"));
  W.fetched = () => W.log.some((u) => u.endsWith("/" + F));
  W.same = () => mark(at) === W.old && W.up() === W.pid;
  W.end = async () => { if (o.locked) fs.chmodSync(home, 0o755); for (const x of [W.up(), p.pid]) if (x && alive(x)) process.kill(x); await wait(300); srv.close(); };
  ok(await until(W.up), "it starts"); return W;
}
const post = (port) => new Promise((res, no) => { const q = http.request({ host: "127.0.0.1", port, method: "POST", path: "/pcm", headers: { Origin: "chrome-extension://" + ID } }, (r) => { let t = ""; r.on("data", (c) => t += c); r.on("end", () => res(JSON.parse(t))); }); q.on("error", no); q.end(JSON.stringify({ ext: ID })); });

const good = pack("good"), broken = pack("broken", (at) => fs.writeFileSync(program(at), "not a program at all"));
const cases = [
  async () => { // the whole way
    const W = await world(good), n = await until(() => { const x = W.up(); return x && x !== W.pid && x; });
    ok(n, "a new one runs by itself", [W.log, W.set()]); ok(mark(W.at) === good.mark && good.mark !== W.old, "it is the new version, under the same name");
    ok(await until(() => !alive(W.pid)), "the one before has ended");
    ok(await until(() => fs.readdirSync(W.home).length === 1), "nothing is left beside it", fs.readdirSync(W.home));
    if (mac) { let e = ""; try { run("codesign", "--verify", "--strict", W.at); } catch (x) { e = String(x.stderr); } ok(!e, "the app's seal is whole", e); }
    ok((await post(W.port)).app === "clickup-tracker", "it answers the extension"); ok(W.set().kept === "yes" && W.set().updTry.n === 1, "settings are kept", W.set());
    ok(!W.auth, "no sign-in is sent to GitHub"); await wait(1500); ok(W.up() === n, "it stays"); await W.end();
  },
  async () => { const b = Buffer.from(good.file); b[b.length >> 1] ^= 1; const W = await world(good, { sent: b }); await until(W.fetched); await wait(2500); ok(W.same() && !W.set().updTry, "a changed file of the same size is refused"); await W.end(); },
  async () => { const W = await world(broken); await until(W.fetched); await wait(3500); ok(W.same() && !W.set().updTry, "one that can't run here is never put in place", W.set()); await W.end(); },
  async () => { // a folder this user may not change
    const W = await world(good, { locked: true }); await until(() => W.set().updTry && W.set().updTry.n === 3); await wait(1500);
    ok(W.same() && W.set().updTry.n === 3 && fs.readdirSync(W.home).length === 1, "where it can't be replaced, the old one keeps working", [W.set(), fs.readdirSync(W.home)]); await W.end();
  },
];
if (mac) { const torn = pack("torn", (at) => fs.appendFileSync(path.join(at, "Contents/Info.plist"), " "), false);
  cases.push(async () => { const W = await world(torn); await until(W.fetched); await wait(3500); ok(W.same() && !W.set().updTry, "an app with a broken seal is refused"); await W.end(); }); }
(async () => {
  await Promise.all(cases.map((c) => c().catch((e) => ok(false, "stopped: " + (e && e.stack)))));
  fs.rmSync(top, { recursive: true, force: true });
  console.log(pass + " passed, " + fail + " failed"); process.exit(fail ? 1 : 0);
})();
