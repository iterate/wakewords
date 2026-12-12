import { assemble, unpackSelection } from "./bundle.js";

async function download(url) {
  const response = await fetch(url, { cache: "no-cache", signal: AbortSignal.timeout?.(15000) });
  if (!response.ok) throw new Error("The wake-word pack could not be downloaded.");
  return new Uint8Array(await response.arrayBuffer());
}

async function fingerprint(bytes) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, v => v.toString(16).padStart(2,"0")).join("");
}

// Select real model heads. Hiding the untested cards alone would still let
// a louder unselected word win the cooldown and suppress the intended phrase.
export async function selectedPack(models, release, routes = {}) {
  const names = models.map(m => m.name);
  let parts;
  if (names.length === 1) {
    const name = names[0];
    parts = [{ name, bytes:await download("/packs/" + encodeURIComponent(name) + ".ikww") }];
  } else {
    const bytes = await download("/packs/iterate-pack.ikww");
    if (await fingerprint(bytes) !== release.sha256) throw new Error("The pack has changed. Refresh to retry.");
    parts = unpackSelection(bytes, release.models, names);
  }
  await Promise.all(parts.map(async (part,i) => {
    if (await fingerprint(part.bytes) !== models[i].pack_sha256) throw new Error("A word has changed. Refresh to try again.");
    part.route = routes[part.name];
  }));
  return assemble(parts);
}

export function loadSelection(models, release) {
  return createDetector(selectedPack(models, release).then(pack => pack.bytes), models.map(m => m.name));
}

/** Exactly the five historical files in Kit's offline comparison. */
export function loadPreviousDetector(selection) {
  const names = ["computer", "iterate", "ok_iterate", "jeeves", "ok_jeeves"];
  const selected = selection ? names.filter(n => selection.includes(n)) : names;
  const parts = names.map(async name => ({ name, bytes: await download("/legacy/" + name + ".ikww") }));
  const previous = Promise.all(parts).then(async files => {
    const { bytes } = assemble(files);
    if (await fingerprint(bytes) !== "cf8e6b58265eeecb65fc99abb6574a2c5fe54c4eaba6bb2f01224105e88c858d") {
      throw new Error("The previous pack has changed.");
    }
    return selected.length === names.length ? bytes : assemble(files.filter(f => selected.includes(f.name))).bytes;
  });
  return createDetector(previous, selected);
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
  const sha256 = await fingerprint(bytes);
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
    models: names.map((name,i) => ({
      name, route: mod.UTF8ToString(mod._ww_model_route(i)) || "(default)",
      threshold: mod._ww_model_threshold(i), originalThreshold: mod._ww_model_threshold(i),
      window: mod._ww_model_window(i),
    })),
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
