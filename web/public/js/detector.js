import { assemble } from "./bundle.js";

async function download(url) {
  const response = await fetch(url, { cache: "no-cache", signal: AbortSignal.timeout?.(15000) });
  if (!response.ok) throw new Error("The wake-word pack could not be downloaded.");
  return new Uint8Array(await response.arrayBuffer());
}

/** Exactly the five historical files in Kit's offline comparison. */
export function loadPreviousDetector() {
  const names = ["computer", "iterate", "ok_iterate", "jeeves", "ok_jeeves"];
  const parts = names.map(async (name) => ({ name, bytes: await download("/legacy/" + name + ".ikww") }));
  return createDetector(Promise.all(parts).then((files) => assemble(files).bytes), names,
    "cf8e6b58265eeecb65fc99abb6574a2c5fe54c4eaba6bb2f01224105e88c858d");
}

export function loadDetector(url, expectedNames, expectedHash) {
  return createDetector(download(url), expectedNames, expectedHash);
}

/** Own one WASM instance and reuse its input buffer for a complete stream. */
async function createDetector(pack, expectedNames, expectedHash) {
  const [bytes, mod] = await Promise.all([
    pack,
    createWakeWordModule({ locateFile: (file) => "/" + file + "?v=2" }),
  ]);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  const sha256 = Array.from(digest, (v) => v.toString(16).padStart(2, "0")).join("");
  if (expectedHash && expectedHash !== sha256) throw new Error("The pack has changed. Refresh to try again.");
  const ptr = mod._malloc(bytes.length);
  if (!ptr) throw new Error("Insufficient memory for the pack.");
  let count;
  try {
    mod.HEAPU8.set(bytes, ptr);
    count = mod._ww_load_bundle(ptr, bytes.length);
  } finally {
    mod._free(ptr);
  }
  if (!count) throw new Error("The wake-word pack is invalid. Refresh to retry.");
  const names = Array.from({ length: count }, (_, i) => mod.UTF8ToString(mod._ww_model_name(i)));
  if (expectedNames && (count !== expectedNames.length || names.some((name, i) => name !== expectedNames[i]))) {
    throw new Error("The catalog and pack differ. Refresh to retry.");
  }
  const pcmPtr = mod._malloc(320 * 2);
  if (!pcmPtr) throw new Error("Insufficient memory for audio.");
  return {
    names, sha256,
    reset() {
      mod.HEAPU8.fill(0, pcmPtr, pcmPtr + 320 * 2);
      mod._ww_reset();
    },
    feed(frame) {
      if (frame.length !== 320) throw new RangeError("Expected 20 ms of 16 kHz PCM");
      mod.HEAP16.set(frame, pcmPtr >> 1);
      mod._ww_feed_pcm16(pcmPtr, frame.length);
    },
    smooth(index = 0) { return mod._ww_get_smooth(index); },
    triggered(index = 0) { return Boolean(mod._ww_get_triggered(index)); },
  };
}
