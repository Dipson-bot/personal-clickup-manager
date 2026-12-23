// ClickUp Tracker updates itself (Windows): the new installer is fetched from this project's GitHub release, checked, and
// run silently while nobody is at the computer; the app opens again by itself. No admin rights: it's installed per user.
//
// Safe by design: only this project's release files are fetched, only a newer version, and the file must have exactly the
// size and SHA-256 that GitHub lists for it - checked again right before it is started.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { spawn } = require("child_process");
const { once } = require("events");

const FILE = "ClickUp-Tracker-Setup.exe";
const TRIES = 3; // an installer that doesn't take (blocked by the computer): stop, the menu still offers the download

function cmp(a, b) { const x = String(a).split(".").map(Number), y = String(b).split(".").map(Number); for (let i = 0; i < 3; i++) { const d = (x[i] || 0) - (y[i] || 0); if (d) return d; } return 0; }
// GitHub's list of releases -> the newest published Tracker with a Windows installer, or null when there's none newer.
function pick(releases, current, repo) {
  let best = null;
  for (const r of releases || []) {
    const m = /^desktop-v(\d+\.\d+\.\d+)$/.exec((r && r.tag_name) || "");
    if (!m || r.draft || r.prerelease || cmp(m[1], current) <= 0 || (best && cmp(m[1], best.version) <= 0)) continue;
    const a = (r.assets || []).find((x) => x && x.name === FILE && x.state === "uploaded"), sha = /^sha256:([0-9a-f]{64})$/.exec((a && a.digest) || "");
    if (!sha || a.browser_download_url !== "https://github.com/" + repo + "/releases/download/desktop-v" + m[1] + "/" + FILE) continue;
    best = { version: m[1], url: a.browser_download_url, sha: sha[1], size: Number(a.size) || 0 };
  }
  return best;
}
const sha256 = (file) => new Promise((ok, no) => { const h = crypto.createHash("sha256"); fs.createReadStream(file).on("data", (d) => h.update(d)).on("end", () => ok(h.digest("hex"))).on("error", no); });
const good = async (file, u) => { try { return fs.statSync(file).size === u.size && (await sha256(file)) === u.sha; } catch (e) { return false; } };
// The checked installer's path. One already downloaded is used again; older ones are removed.
async function fetchFile(u, dir, get = fetch) {
  fs.mkdirSync(dir, { recursive: true });
  const name = "ClickUp-Tracker-Setup-" + u.version + ".exe", file = path.join(dir, name);
  for (const f of fs.readdirSync(dir)) if (f !== name && /^ClickUp-Tracker-Setup-[\d.]+\.exe(\.part)?$/.test(f)) try { fs.unlinkSync(path.join(dir, f)); } catch (e) {}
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
// Starts the installer without a window; it closes what is left of the app, installs, and opens the new version.
async function run(file, u) {
  if (!(await good(file, u))) throw new Error("the installer changed on disk");
  await new Promise((ok, no) => {
    const p = spawn(file, ["--updated", "/S", "--force-run"], { detached: true, stdio: "ignore", windowsHide: true });
    p.once("error", no); p.once("spawn", () => { p.unref(); ok(); });
  });
}
module.exports = { pick, fetchFile, run, cmp, TRIES, FILE };
