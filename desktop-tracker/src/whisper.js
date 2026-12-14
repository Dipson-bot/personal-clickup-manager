// Whisper base.en for Ranky's ears: turns the recorded question into text, on this computer (the model is a one-time download, see ears-model.js).
import { pipeline, env } from "./vendor/whisper/transformers.min.js";
env.allowRemoteModels = false; env.allowLocalModels = true; env.useBrowserCache = false;
env.localModelPath = "ranky-ears://app/model/";
env.backends.onnx.wasm.wasmPaths = "ranky-ears://app/vendor/whisper/";
// several cores when the page is isolated (the Tracker serves it that way); one otherwise
env.backends.onnx.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, Math.max(1, (navigator.hardwareConcurrency || 2) - 1)) : 1;
let asr = null, loading = null;
function load() {
  if (asr) return Promise.resolve(asr);
  if (!loading) loading = pipeline("automatic-speech-recognition", "whisper-base.en", { dtype: { encoder_model: "q8", decoder_model_merged: "q8" }, device: "wasm" })
    .then(async (p) => { await p(new Float32Array(16000)); asr = p; return p; }) // one run on a second of silence: the first real question isn't slower
    .catch((e) => { loading = null; throw e; });
  return loading;
}
// 16 kHz mono samples -> text ("" when nothing was said)
async function hear(samples) { const p = await load(); const r = await p(samples); return String((r && r.text) || ""); }
window.whisper = { load, hear, ready: () => !!asr };
window.dispatchEvent(new Event("whisper-module"));
