// Does an installed older ClickUp Tracker really become the newest published one by itself? Run by
// .github/workflows/update-check.yml on Windows, Mac and Linux, with a copy built under an older version number.
//   node update-check.js <the started program> <file or folder it is installed as> <version it should become>
const { spawn, execFileSync } = require("child_process");
const http = require("http"), fs = require("fs");
const [exe, installed, want] = process.argv.slice(2);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
// What the extension asks every minute: the running app answers with its version.
const ask = () => new Promise((ok) => {
  const q = http.request({ host: "127.0.0.1", port: 47615, method: "POST", path: "/pcm", headers: { Origin: "chrome-extension://" + "a".repeat(32), "Content-Type": "text/plain" }, timeout: 4000 }, (r) => { let t = ""; r.on("data", (c) => (t += c)); r.on("end", () => { try { ok(JSON.parse(t).version || ""); } catch (e) { ok(""); } }); });
  q.on("error", () => ok("")); q.on("timeout", () => { q.destroy(); ok(""); }); q.end(JSON.stringify({ ext: "a".repeat(32) }));
});
(async () => {
  const before = fs.statSync(installed).mtimeMs, stamp = () => { try { return fs.statSync(installed).mtimeMs; } catch (e) { return 0; } };
  spawn(exe, process.platform === "linux" ? ["--no-sandbox"] : [], { detached: true, stdio: "ignore" }).unref();
  let first = "", now = "";
  for (const t = Date.now(); Date.now() - t < 9 * 60000; await wait(3000)) {
    const v = await ask(); if (v && v !== now) { console.log(Math.round((Date.now() - t) / 1000) + " s: running " + v); now = v; first = first || v; }
    if (now === want) break;
  }
  await wait(5000);
  const still = await ask();
  console.log("started as " + first + ", now " + (still || "not running") + ", should be " + want + "; the installed file " + (stamp() !== before ? "was replaced" : "is the old one"));
  process.exit(first && first !== want && still === want ? 0 : 1);
})();
