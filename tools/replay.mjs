import { createHash } from "node:crypto";
import { loadWasmModule, readPack } from "../test/lib/shipped-path.mjs";
import { allModels } from "../web/public/js/links.js";
import { assemble } from "../web/public/js/bundle.js";
import { EventBus } from "../web/public/js/events.js";
import { WakeWordWasmProcessor } from "../web/public/js/processors.js";

const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const release = digest(readPack());
let engine;
let selections;

// Quick Test supports the 63 nonempty subsets of the released six in
// catalog order. Check the actual assembled bytes, including routing and
// thresholds. The submitted digest alone is not evidence of provenance.
export function validQuickPack(hash, word) {
  if (!selections) {
    const parts = allModels.map(name => ({ name, bytes:readPack(name + ".ikww") }));
    const candidates = new Map();
    for (let mask = 1; mask < 2 ** parts.length; mask++) {
      const words = parts.filter((_,i) => mask & (1 << i));
      candidates.set(digest(assemble(words).bytes), words.map(m => m.name));
    }
    if (candidates.get(release)?.length !== parts.length) throw new Error("Starter pack and component files differ");
    selections = candidates;
  }
  return selections.get(hash)?.includes(word) ?? false;
}

async function createEngine() {
  const bus = new EventBus();
  return { bus, detector: new WakeWordWasmProcessor(bus, await loadWasmModule()) };
}

// Never run code, model bytes or arbitrary paths from a submission. The
// intake validator restricts names to the released set. Reassemble exactly
// the selected heads and run the local WASM on the entire continuous WAV.
export async function replay({ summary, audio, events }) {
  if (summary.release_sha256 !== release) return "different-release";
  const parts = summary.models.map(m => ({
    name: m.name, route: m.route === "(default)" ? "" : m.route, bytes: readPack(m.name + ".ikww"),
  }));
  const { bytes } = assemble(parts);
  if (digest(bytes) !== summary.pack_sha256) return "unknown-pack";
  const { bus, detector } = await (engine ??= createEngine());
  const models = detector.loadBundle(bytes);
  for (const [idx, model] of models.entries()) {
    const recorded = summary.models[idx];
    if (recorded.name !== model.name || recorded.window !== model.window ||
        recorded.originalThreshold !== model.threshold) return "changed-settings";
    if (recorded.threshold !== model.threshold) return "adjusted";
  }

  bus.startClock();
  // The JSON line preceding the WAV can have an odd byte count.
  const samples = audio.subarray(44);
  const aligned = samples.byteOffset % 2 ? new Uint8Array(samples) : samples;
  const pcm = new Int16Array(aligned.buffer, aligned.byteOffset, aligned.byteLength / 2);
  for (let i = 0; i < pcm.length; i += 320) {
    bus.emit("audio.chunk", { samples16k: pcm.subarray(i, i + 320), tMs: (i + 320) / 16 });
  }
  const expected = events.filter(e => e.type === "detector.activated");
  const found = bus.getPersistedEvents();
  if (found.length !== expected.length || found.some((e, i) =>
    e.model !== expected[i].model || e.tMs !== expected[i].tMs || e.score !== expected[i].score
  )) return "different-detections";
  return "matched";
}
