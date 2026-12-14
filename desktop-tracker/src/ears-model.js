// "Hi Ranky" in the Tracker: the offline speech model (Vosk's small English model, about 40 MB).
// Downloaded once from Vosk's own site when Listen for "Hi Ranky" is first switched on, checked against its
// fingerprint, and kept as the .tar.gz the recogniser reads (the site only offers a .zip).
"use strict";
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const crypto = require("crypto");
const { unzip } = require("./extupdate.js");

const MODEL = {
  url: "https://alphacephei.com/vosk/models/vosk-model-small-en-us-0.15.zip",
  sha256: "30f26242c4eb449f948e42cb302dd7a686cb29a3423a8367f99ff41780942498",
  file: "vosk-model-small-en-us-0.15.tar.gz",
};

// A plain ustar archive of [{ path, data }] with its folders listed first (the recogniser's extractor needs them), gzipped.
function toTarGz(files) {
  const parts = [], dirs = new Set();
  for (const f of files) { const p = f.path.split("/"); for (let i = 1; i < p.length; i++) dirs.add(p.slice(0, i).join("/") + "/"); }
  const all = [...[...dirs].sort().map((d) => ({ path: d, data: Buffer.alloc(0), dir: true })), ...files];
  for (const f of all) {
    const h = Buffer.alloc(512);
    const name = Buffer.from(f.path, "utf8");
    if (name.length > 100) throw new Error("name too long: " + f.path);
    name.copy(h, 0);
    h.write(f.dir ? "0000755\0" : "0000644\0", 100); h.write("0000000\0", 108); h.write("0000000\0", 116);
    h.write(f.data.length.toString(8).padStart(11, "0") + "\0", 124);
    h.write(Math.floor(Date.now() / 1000).toString(8).padStart(11, "0") + "\0", 136);
    h.write("        ", 148); h.write(f.dir ? "5" : "0", 156); h.write("ustar\0", 257); h.write("00", 263);
    let sum = 0; for (const b of h) sum += b;
    h.write(sum.toString(8).padStart(6, "0") + "\0 ", 148);
    parts.push(h, f.data, Buffer.alloc((512 - (f.data.length % 512)) % 512));
  }
  parts.push(Buffer.alloc(1024));
  return zlib.gzipSync(Buffer.concat(parts), { level: 1 });
}

// The model's path, downloading it first if needed. progress(fraction) while downloading.
async function ensureModel(dir, get = fetch, progress = () => {}) {
  const out = path.join(dir, MODEL.file);
  if (fs.existsSync(out)) return out;
  const res = await get(MODEL.url);
  if (!res.ok) throw new Error("download failed (" + res.status + ")");
  const total = Number(res.headers.get("content-length")) || 41205931;
  const chunks = []; let got = 0;
  for await (const c of res.body) { chunks.push(Buffer.from(c)); got += c.length; progress(Math.min(1, got / total)); }
  const zip = Buffer.concat(chunks);
  if (crypto.createHash("sha256").update(zip).digest("hex") !== MODEL.sha256) throw new Error("the downloaded model didn't match (try again)");
  const tgz = toTarGz(unzip(zip));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(out + ".part", tgz);
  fs.renameSync(out + ".part", out);
  return out;
}

// Whisper base.en (OpenAI's open speech model, MIT; the ONNX copy at Hugging Face): it hears the question after "Hi Ranky",
// much better with accents and noise than the small model above, which still listens for the wake words.
// About 79 MB, downloaded once file by file (a dropped connection is retried, finished files are kept), each one checked.
const WHISPER = {
  base: "https://huggingface.co/Xenova/whisper-base.en/resolve/main/",
  dir: "whisper-base.en",
  files: [
    ["config.json", 2202, "5c390f2c6ba84ddeb7e362cd8b2123832911407850174e64d7081ccc36df2d64"],
    ["generation_config.json", 1500, "1e57ed56ad1bd7f08a49ece7fe7daada674573805a35f8bdbbe68380aab5b1ee"],
    ["preprocessor_config.json", 339, "a6a76d28c93edb273669eb9e0b0636a2bddbb1272c3261e47b7ca6dfdbac1b8d"],
    ["tokenizer.json", 2128494, "c6ee8f089220a5b1188f6426456772572671c6141ae007eecb83c6a8349f5deb"],
    ["tokenizer_config.json", 835, "e082c1ad251541bf277967a703252cddd4bb37a71a43737e03d050c22ec08238"],
    ["onnx/encoder_model_quantized.onnx", 23200856, "d0d4e59e2842617b39787cece73d7e8f76f99b1697d3386c0e682eca2269f4a1"],
    ["onnx/decoder_model_merged_quantized.onnx", 53707027, "a25afc5858a20aabb7652cb2d555996ebe10691a69bbdb423d5073d52f060325"],
  ],
};
const whisperReady = (dir) => WHISPER.files.every(([f, size]) => { try { return fs.statSync(path.join(dir, WHISPER.dir, f)).size === size; } catch (e) { return false; } });
async function ensureWhisper(dir, get = fetch, progress = () => {}) {
  const root = path.join(dir, WHISPER.dir), total = WHISPER.files.reduce((a, f) => a + f[1], 0);
  let done = 0;
  for (const [f, size, sha] of WHISPER.files) {
    const out = path.join(root, f);
    let ok = false; try { ok = fs.statSync(out).size === size; } catch (e) {}
    for (let i = 0; !ok && i < 4; i++) {
      try {
        const res = await get(WHISPER.base + f);
        if (!res.ok) throw new Error("download failed (" + res.status + ")");
        const chunks = []; let got = 0;
        for await (const c of res.body) { chunks.push(Buffer.from(c)); got += c.length; progress(Math.min(1, (done + got) / total)); }
        const buf = Buffer.concat(chunks);
        if (buf.length !== size || crypto.createHash("sha256").update(buf).digest("hex") !== sha) throw new Error("the downloaded file didn't match");
        fs.mkdirSync(path.dirname(out), { recursive: true });
        fs.writeFileSync(out + ".part", buf); fs.renameSync(out + ".part", out);
        ok = true;
      } catch (e) { if (i === 3) throw e; await new Promise((r) => setTimeout(r, 2000 * (i + 1))); }
    }
    done += size; progress(Math.min(1, done / total));
  }
  return root;
}

module.exports = { MODEL, toTarGz, ensureModel, WHISPER, whisperReady, ensureWhisper };
