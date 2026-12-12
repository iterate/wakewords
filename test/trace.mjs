/** Binary per-hop trace for wakeword-lab/parity.py. No synthetic WASM bindings. */
import { readFileSync } from "node:fs";
import { loadWasmModule } from "./lib/shipped-path.mjs";

const mod = await loadWasmModule();
const [bundle, raw] = process.argv.slice(2).map((file) => readFileSync(file));
const ptr = mod._malloc(bundle.length);
mod.HEAPU8.set(bundle, ptr);
const count = mod._ww_load_bundle(ptr, bundle.length);
mod._free(ptr);
if (!count || raw.length % 640 !== 0) throw new Error("Invalid bundle or partial PCM hop");

const frame = mod._malloc(640);
const trace = Buffer.alloc(raw.length / 640 * (count * 4 + 1));
let offset = 0;
for (let i = 0; i < raw.length; i += 640) {
  mod.HEAPU8.set(raw.subarray(i, i + 640), frame);
  if (mod._ww_feed_pcm16(frame, 320) !== 1) throw new Error("Wrong hop size");
  let hit = -1;
  for (let k = 0; k < count; k++) {
    for (const score of [mod._ww_get_prob(k), mod._ww_get_smooth(k)]) {
      const q = score * 65536;
      if (!Number.isInteger(q)) throw new Error("Non-Q16 output");
      trace.writeUInt16LE(q, offset);
      offset += 2;
    }
    if (mod._ww_get_triggered(k)) {
      if (hit >= 0) throw new Error("Two simultaneous activations");
      hit = k;
    }
  }
  trace.writeInt8(hit, offset++);
}
mod._free(frame);
process.stdout.write(trace);
