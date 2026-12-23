// ClickUp Tracker updates itself: the new version is fetched from this project's GitHub release, checked, and put in place
// while nobody is at the computer; the app opens again by itself, without admin rights. Windows: the installer, silently.
// Mac: the app from the .dmg takes the old one's place. Linux: the AppImage is replaced (.deb / .rpm need the password: by hand).
//
// Safe by design: only this project's release files are fetched, only a newer version, and the file must have exactly the
// size and SHA-256 that GitHub lists for it - checked again right before it is started.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { spawn, execFile } = require("child_process");
const { once } = require("events");

const FILE = "ClickUp-Tracker-Setup.exe";
const TRIES = 3; // an installer that doesn't take (blocked by the computer): stop, the menu still offers the download

// The app's own folder on a Mac: "/Applications/ClickUp Tracker.app"
const bundle = (p) => { const m = /^(.*\.app)\/Contents\/MacOS\//.exec(p.execPath || ""); return m ? m[1] : ""; };
// The release file this copy can put in place of itself; "" = it can't (run from the disk image, no right to write there).
function fileFor(p) {
  if (p.platform === "win32") return FILE;
  const at = p.platform === "darwin" ? bundle(p) : p.platform === "linux" ? (p.env || {}).APPIMAGE || "" : "";
  if (!at || /^\/Volumes\/|\/AppTranslocation\//.test(at)) return "";
  try { fs.accessSync(path.dirname(at), fs.constants.W_OK); } catch (e) { return ""; }
  return p.platform === "linux" ? "ClickUp-Tracker-linux.AppImage" : p.arch === "arm64" ? "ClickUp-Tracker-arm64.dmg" : "ClickUp-Tracker-x64.dmg";
}
function cmp(a, b) { const x = String(a).split(".").map(Number), y = String(b).split(".").map(Number); for (let i = 0; i < 3; i++) { const d = (x[i] || 0) - (y[i] || 0); if (d) return d; } return 0; }
// GitHub's list of releases -> the newest published Tracker with a file for this computer, or null when there's none newer.
function pick(releases, current, repo, file = FILE) {
  let best = null;
  for (const r of releases || []) {
    const m = /^desktop-v(\d+\.\d+\.\d+)$/.exec((r && r.tag_name) || "");
    if (!m || r.draft || r.prerelease || cmp(m[1], current) <= 0 || (best && cmp(m[1], best.version) <= 0)) continue;
    const a = (r.assets || []).find((x) => x && x.name === file && x.state === "uploaded"), sha = /^sha256:([0-9a-f]{64})$/.exec((a && a.digest) || "");
    if (!sha || a.browser_download_url !== "https://github.com/" + repo + "/releases/download/desktop-v" + m[1] + "/" + file) continue;
    best = { version: m[1], name: file, url: a.browser_download_url, sha: sha[1], size: Number(a.size) || 0 };
  }
  return best;
}
const sha256 = (file) => new Promise((ok, no) => { const h = crypto.createHash("sha256"); fs.createReadStream(file).on("data", (d) => h.update(d)).on("end", () => ok(h.digest("hex"))).on("error", no); });
const good = async (file, u) => { try { return fs.statSync(file).size === u.size && (await sha256(file)) === u.sha; } catch (e) { return false; } };
// The checked file's path. One already downloaded is used again; older ones are removed.
async function fetchFile(u, dir, get = fetch) {
  fs.mkdirSync(dir, { recursive: true });
  const name = u.name.replace(/(\.\w+)$/, "-" + u.version + "$1"), file = path.join(dir, name);
  for (const f of fs.readdirSync(dir)) if (f !== name && /^ClickUp-Tracker-\w+-[\d.]+\.(exe|dmg|AppImage)(\.part)?$/.test(f)) try { fs.unlinkSync(path.join(dir, f)); } catch (e) {}
  if (await good(file, u)) return file;
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 30 * 60000), part = file + ".part";
  try {
    const res = await get(u.url, { signal: ctl.signal, redirect: "follow" });
    if (!res.ok) throw new Error("HTTP " + res.status);
    const out = fs.createWriteStream(part); let n = 0, bad = null;
    out.on("error", (e) => { bad = e; });
    for await (const b of res.body) {
      n += b.length;
      if (bad || n > u.size) { out.destroy(); throw bad || new Error("bigger than it should be"); }
      if (!out.write(b)) await once(out, "drain"); // (rejects on a disk error)
    }
    await new Promise((ok, no) => { if (bad) return no(bad); out.once("error", no); out.end(ok); });
  } finally { clearTimeout(t); }
  if (!(await good(part, u))) { try { fs.unlinkSync(part); } catch (e) {} throw new Error("the download isn't the file GitHub lists"); }
  try { fs.unlinkSync(file); } catch (e) {}
  fs.renameSync(part, file);
  return file;
}
const sh = (cmd, args) => new Promise((ok, no) => execFile(cmd, args, { timeout: 180000 }, (e, out, err) => (e ? no(new Error(cmd + ": " + String(err || e.message).trim().slice(0, 200))) : ok(out))));
// Waits until this app has ended, then runs the script ($1 = the app, the rest = its arguments).
const after = (script, app, args, env) => new Promise((ok, no) => {
  const p = spawn("/bin/sh", ["-c", "n=0; while kill -0 " + process.pid + " 2>/dev/null && [ $n -lt 200 ]; do sleep 0.3; n=$((n+1)); done; " + script, "sh", app, ...args], { detached: true, stdio: "ignore", cwd: "/", env });
  p.once("error", no); p.once("spawn", () => { p.unref(); ok(); });
});
async function runMac(file, app) {
  const next = app + ".new", at = fs.mkdtempSync(path.join(require("os").tmpdir(), "clickup-tracker-"));
  fs.rmSync(next, { recursive: true, force: true });
  await sh("/usr/bin/hdiutil", ["attach", "-nobrowse", "-readonly", "-noautoopen", "-mountpoint", at, file]);
  try { await sh("/usr/bin/ditto", [path.join(at, "ClickUp Tracker.app"), next]); await sh("/usr/bin/codesign", ["--verify", "--deep", "--strict", next]); }
  catch (e) { fs.rmSync(next, { recursive: true, force: true }); throw e; }
  finally { await sh("/usr/bin/hdiutil", ["detach", at, "-force"]).catch(() => {}); try { fs.rmdirSync(at); } catch (e) {} }
  // the old one goes back if the new one can't take its place
  await after('rm -rf "$1.old"; if mv "$1" "$1.old"; then if mv "$1.new" "$1"; then rm -rf "$1.old"; else mv "$1.old" "$1"; fi; fi; open "$1"', app, [], process.env);
}
async function runLinux(file, u, app) {
  const next = app + ".new", dir = process.env.APPDIR || "", env = { ...process.env };
  fs.copyFileSync(file, next); fs.chmodSync(next, 0o755);
  if (!(await good(next, u))) { fs.rmSync(next, { force: true }); throw new Error("the new file changed on disk"); }
  fs.renameSync(next, app); // the running one keeps its own open file
  // the new one must not look into the old one's folder, which is gone by then
  for (const k of ["APPIMAGE", "APPDIR", "ARGV0", "OWD"]) delete env[k];
  if (dir) for (const k of Object.keys(env)) if (String(env[k]).includes(dir)) { const v = env[k].split(":").filter((x) => !x.startsWith(dir)).join(":"); if (v) env[k] = v; else delete env[k]; }
  await after('a="$1"; shift; exec "$a" "$@"', app, process.argv.slice(1), env);
}
// Puts the new version in place. Windows: the installer closes what is left of the app and opens the new one.
async function run(file, u) {
  if (!(await good(file, u))) throw new Error("the installer changed on disk");
  if (process.platform === "darwin") return runMac(file, bundle(process));
  if (process.platform === "linux") return runLinux(file, u, process.env.APPIMAGE);
  await new Promise((ok, no) => {
    const p = spawn(file, ["--updated", "/S", "--force-run"], { detached: true, stdio: "ignore", windowsHide: true });
    p.once("error", no); p.once("spawn", () => { p.unref(); ok(); });
  });
}
module.exports = { pick, fetchFile, run, cmp, fileFor, TRIES, FILE };
