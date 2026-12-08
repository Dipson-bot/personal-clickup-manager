// Automatic background updates. The service worker can't write to the
// extension's folder, so it asks this offscreen page to do it, using the folder
// handle the user chose once on the update page. This page never ASKS for
// permission (there's nobody to click): it only proceeds when Chrome already
// allows it ("Allow on every visit"), and otherwise reports back so the normal
// "update available" notice is shown instead.
import { kvGet, isRunningFolder, installPackage } from "./lib-updater.js";

let running = false;

// "Would an automatic update work right now?" - the same checks as a real
// install (folder chosen, Chrome still allows it, it's the running folder),
// without installing anything. Lets the background skip the "Update now"
// pop-up for people whose updates install by themselves.
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.target !== "offscreen" || msg.type !== "AUTO_UPDATE_READY") return;
  (async () => {
    try {
      const root = await kvGet("extDir").catch(() => null);
      if (!root) return { ready: false, reason: "no-folder" };
      if ((await root.queryPermission({ mode: "readwrite" })) !== "granted") return { ready: false, reason: "permission" };
      if (!(await isRunningFolder(root))) return { ready: false, reason: "moved" };
      return { ready: true };
    } catch (e) { return { ready: false, reason: "failed" }; }
  })().then((r) => { try { sendResponse(r); } catch (e) {} });
  return true;
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.target !== "offscreen" || msg.type !== "AUTO_UPDATE") return;
  if (running) { sendResponse({ ok: false, reason: "busy" }); return; }
  running = true;
  (async () => {
    try {
      const ui = msg.ui || {};
      if (!ui.zip || !ui.latest) return { ok: false, reason: "no-update" };
      const root = await kvGet("extDir").catch(() => null);
      if (!root) return { ok: false, reason: "no-folder" };
      if ((await root.queryPermission({ mode: "readwrite" })) !== "granted") return { ok: false, reason: "permission" };
      if (!(await isRunningFolder(root))) return { ok: false, reason: "moved" };
      const r = await installPackage(root, ui, chrome.runtime.getManifest());
      return { ok: true, version: r.version };
    } catch (e) {
      return { ok: false, reason: "failed", error: String(e && e.message ? e.message : e) };
    }
  })().then((r) => {
    running = false;
    try { sendResponse(r); } catch (e) {}
  });
  return true; // answer asynchronously
});

// Built-in tracking: a copy of the kept time entries in the extension's own folder
// (pcm-data/builtin-time.json), so a reinstall from the same folder gets them back (the
// background reads it through the extension's URL - no permission needed for that).
// Writing needs the folder chosen on the update page, already allowed: never asks.
let btFolderOk = null; // the remembered folder was checked to be the running one (once a session)
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.target !== "offscreen" || msg.type !== "BUILTIN_WRITE") return;
  (async () => {
    try {
      const root = await kvGet("extDir").catch(() => null);
      if (!root) return { ok: false, reason: "no-folder" };
      if ((await root.queryPermission({ mode: "readwrite" })) !== "granted") return { ok: false, reason: "permission" };
      if (btFolderOk !== root.name) { if (!(await isRunningFolder(root))) return { ok: false, reason: "moved" }; btFolderOk = root.name; }
      const dir = await root.getDirectoryHandle("pcm-data", { create: true });
      const w = await (await dir.getFileHandle("builtin-time.json", { create: true })).createWritable();
      await w.write(JSON.stringify(msg.payload || {}));
      await w.close();
      return { ok: true };
    } catch (e) { return { ok: false, reason: "failed", error: String(e && e.message ? e.message : e) }; }
  })().then((r) => { try { sendResponse(r); } catch (e) {} });
  return true;
});
