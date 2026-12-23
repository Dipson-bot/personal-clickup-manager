// Does an installed older ClickUp Tracker really become the newest published one by itself? Run by
// .github/workflows/update-check.yml on Windows, Mac and Linux, with a copy built under an older version number.
//   node update-check.js <the started program> <file or folder it is installed as> <version it should become>
const { spawn, execFileSync } = require("child_process");
const http = require("http"), fs = require("fs"), os = require("os"), path = require("path");
const [exe, installed, want] = process.argv.slice(2);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
// What the extension asks every minute: the running app answers with its version.
const ask = () => new Promise((ok) => {
  const q = http.request({ host: "127.0.0.1", port: 47615, method: "POST", path: "/pcm", headers: { Origin: "chrome-extension://" + "a".repeat(32), "Content-Type": "text/plain" }, timeout: 4000 }, (r) => { let t = ""; r.on("data", (c) => (t += c)); r.on("end", () => { try { ok(JSON.parse(t).version || ""); } catch (e) { ok(""); } }); });
  q.on("error", () => ok("")); q.on("timeout", () => { q.destroy(); ok(""); }); q.end(JSON.stringify({ ext: "a".repeat(32) }));
});
(async () => {
  const before = fs.statSync(installed).mtimeMs, stamp = () => { try { return fs.statSync(installed).mtimeMs; } catch (e) { return 0; } };
  const said = path.join(os.tmpdir(), "tracker-said.txt"), log = fs.openSync(said, "w");
  spawn(exe, process.platform === "linux" ? ["--no-sandbox"] : [], { detached: true, stdio: ["ignore", log, log] }).unref();
  let first = "", now = "";
  for (const t = Date.now(); Date.now() - t < Number(process.env.MINUTES || 9) * 60000; await wait(3000)) {
    const v = await ask(); if (v && v !== now) { console.log(Math.round((Date.now() - t) / 1000) + " s: running " + v); now = v; first = first || v; }
    if (now === want) break;
  }
  await wait(5000);
  const still = await ask();
  console.log("started as " + first + ", now " + (still || "not running") + ", should be " + want + "; the installed file " + (stamp() !== before ? "was replaced" : "is the old one"));
  const good = first && first !== want && still === want;
  if (!good) { // why not
    console.log("the app said:\n" + fs.readFileSync(said, "utf8").split("\n").filter((l) => /update|rror/i.test(l)).slice(-20).join("\n"));
    const dir = path.join(process.platform === "darwin" ? os.homedir() + "/Library/Application Support" : process.env.APPDATA || os.homedir() + "/.config");
    for (const d of fs.readdirSync(dir).filter((x) => /clickup/i.test(x))) { const u = path.join(dir, d, "update"); console.log(u + ": " + (fs.existsSync(u) ? fs.readdirSync(u).map((x) => x + " " + fs.statSync(path.join(u, x)).size).join(", ") : "nothing downloaded")); }
    const g = await fetch("https://api.github.com/rate_limit").then((x) => x.json()).catch(() => ({})); console.log("GitHub requests left for this computer: " + JSON.stringify((g.resources || {}).core || g));
    if (process.platform === "darwin") console.log("idle: " + execFileSync("/bin/sh", ["-c", "ioreg -c IOHIDSystem | grep HIDIdleTime | head -1"]).toString().trim());
  }
  process.exit(good ? 0 : 1);
})();
