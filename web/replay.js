import { assemble, unpackSelection } from "./public/js/bundle.js";
import { EventBus } from "./public/js/events.js";
import { WakeWordWasmProcessor } from "./public/js/processors.js";
import { sha256 } from "./public/js/recording.js";
import { allModels } from "./public/js/links.js";

export function engineFrom(wasm) {
  const bus = new EventBus();
  const detector = new WakeWordWasmProcessor(bus, wasm);
  return { bus, detector };
}

// Never run code, model bytes or arbitrary paths from a submission. The
// intake validator restricts names to the released set. Reassemble exactly
// the selected heads and run the local WASM on the entire continuous WAV.
export async function verify({ bus, detector }, pack, { summary, audio, events }) {
  if (summary.release_sha256 !== await sha256(pack)) return "different-release";
  const names = summary.models.map(m => m.name);
  const parts = unpackSelection(pack, allModels, names).map((part,i) => {
    const route = summary.models[i].route;
    return { ...part, route:route === "(default)" ? "" : route };
  });
  const { bytes } = assemble(parts);
  if (await sha256(bytes) !== summary.pack_sha256) return "unknown-pack";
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
  const reset = events[0].capture==="hold" ? "prompt.shown" : "capture.paused";
  const turns = new Set(events.filter(e=>e.type===reset).map(e=>e.tMs));
  for (let i = 0; i < pcm.length; i += 320) {
    if (turns.has(i/16)) detector.reset();
    bus.emit("audio.chunk", { samples16k: pcm.subarray(i, i + 320), tMs: (i + 320) / 16 });
  }
  const expected = events.filter(e => e.type === "detector.activated");
  const found = bus.getPersistedEvents();
  if (found.length !== expected.length || found.some((e, i) =>
    e.model !== expected[i].model || e.tMs !== expected[i].tMs || e.score !== expected[i].score
  )) return "different-detections";
  return "matched";
}
