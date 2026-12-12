// The offline exporter and the Durable Object replay the same samples through
// the same detector. Worker code can instantiate only its bundled WASM.
import wasm from "./public/wakeword.wasm";
import createWakeWordModule from "./generated/engine.mjs";
import { engineFrom, verify } from "./replay.js";
import { reviewRows, sha256 } from "./public/js/recording.js";
import { decodeStored } from "./recordings.ts";
import { partition } from "./readout.ts";
import { release } from "./insights.ts";

export async function examples(assets, key, bytes) {
  const take = decodeStored(bytes);
  const rated = reviewRows(take.events).filter(r => r.label);
  if (!rated.length || take.summary.release_sha256 !== release) return [];
  const response = await assets.fetch("https://wakewords.iterate.com/packs/iterate-pack.ikww");
  if (!response.ok) throw Error("Pack unavailable");
  const pack = new Uint8Array(await response.arrayBuffer());
  if (await sha256(pack) !== release) throw Error("Pack changed");
  const engine = engineFrom(await createWakeWordModule({
    instantiateWasm(imports, use) { use(new WebAssembly.Instance(wasm, imports)); },
  }));
  // At most 15,000 frames per head. Retain two floats, never frame objects.
  const frames = new Map(take.summary.models.map(m =>
    [m.name,new Float32Array(Math.ceil(take.summary.duration_ms/20)*2)]));
  engine.bus.on("detector.frame", e => {
    const track = frames.get(e.model), i = e.tMs/10;
    track[i-2] = e.prob;
    track[i-1] = e.smooth;
  });
  if (await verify(engine,pack,take) !== "matched") return [];
  const pcm = new Int16Array(new Uint8Array(take.audio.subarray(44)).buffer);
  const group = await sha256(new TextEncoder().encode(take.speaker_id));
  const split = partition(take.speaker_id);
  /** @type {import("./dataset.ts").Row[]} */
  const rows = [];
  for (const row of rated.slice(0,64)) {
    const { windowStartMs:start, windowEndMs:end, model:word, label } = row;
    const sound = pcm.subarray(start*16, end*16);
    if (sound.length < 6400 || !sound.some(n => Math.abs(n)>160)) continue;
    const digest = await sha256(sound);
    // Frozen network features, including near-threshold responses on
    // misses and correct silences. Never include the tester's verdict in x.
    let peak=0, instant=0, area=0, late=0;
    const track = frames.get(word);
    for (let t=Math.floor(start/20)*20+20; t<=end; t+=20) {
      const smooth = track[t/10-1];
      peak = Math.max(peak,smooth);
      instant = Math.max(instant,track[t/10-2]);
      area += smooth;
      if (t>end-700) late = Math.max(late,smooth);
    }
    const x = [1,peak,instant,Math.min(1,area/10),late];
    rows.push({ key, word, split, group, start, end, label, digest, x, fired:row.triggered });
  }
  return rows;
}
