import { assemble, unpackSelection } from "./public/js/bundle.js";
import { EventBus } from "./public/js/events.js";
import { WakeWordWasmProcessor } from "./public/js/processors.js";
import { sha256 } from "./public/js/recording.js";
import { groupByPack, groupNames, selectionHash } from "./public/js/groups.js";

export function engineFrom(wasm, loadGroup) {
  const bus = new EventBus();
  const detector = new WakeWordWasmProcessor(bus, wasm);
  return { bus, detector, loadGroup };
}

// Never run code, model bytes or arbitrary paths from a submission. Resolve
// released heads locally and check the exact subset digest before any replay.
export async function verify({ bus, detector, loadGroup }, pack, { summary, audio, events }) {
  if (summary.release_sha256 !== await sha256(pack)) return "different-release";
  const groups = [];
  for (const [id, models] of groupByPack(summary.models)) {
    const source = id === "iterate-pack" ? pack : await loadGroup?.(id);
    if (!source) return "unknown-pack";
    const parts = unpackSelection(source, groupNames(id), models.map(m => m.name));
    for (const [i, part] of parts.entries())
      part.route = models[i].route === "(default)" ? "" : models[i].route;
    groups.push({models, bytes:assemble(parts).bytes});
  }
  if (await selectionHash(groups) !== summary.pack_sha256) return "unknown-pack";

  // The JSON line preceding the WAV can have an odd byte count.
  const samples = audio.subarray(44);
  const aligned = samples.byteOffset % 2 ? new Uint8Array(samples) : samples;
  const pcm = new Int16Array(aligned.buffer, aligned.byteOffset, aligned.byteLength / 2);
  const reset = events[0].capture==="hold" ? "prompt.shown" : "capture.paused";
  const turns = new Set(events.filter(e=>e.type===reset).map(e=>e.tMs));
  // Replay one group at a time, reusing a single WASM heap. Feature
  // listeners index traces by name, independently of detector load order.
  const found = [];
  for (const group of groups) {
    const models = detector.loadBundle(group.bytes, groups.length > 1);
    for (const [idx, model] of models.entries()) {
      const recorded = group.models[idx];
      if (recorded.name !== model.name || recorded.window !== model.window ||
          recorded.originalThreshold !== model.threshold) return "changed-settings";
      if (recorded.threshold !== model.threshold) return "adjusted";
    }
    bus.startClock();
    for (let i = 0; i < pcm.length; i += 320) {
      if (turns.has(i/16)) detector.reset();
      bus.emit("audio.chunk", { samples16k: pcm.subarray(i, i + 320), tMs: (i + 320) / 16 });
    }
    found.push(...bus.getPersistedEvents());
  }
  const order = new Map(summary.models.map((m,i)=>[m.name,i]));
  found.sort((a,b)=>a.tMs-b.tMs || order.get(a.model)-order.get(b.model));
  const expected = events.filter(e => e.type === "detector.activated");
  if (found.length !== expected.length || found.some((e, i) =>
    e.model !== expected[i].model || e.tMs !== expected[i].tMs || e.score !== expected[i].score
  )) return "different-detections";
  return "matched";
}
