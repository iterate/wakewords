import { createHash } from "node:crypto";
import { loadWasmModule, readPack } from "../test/lib/shipped-path.mjs";
import { legacyModels } from "../web/public/js/links.js";
import { assemble } from "../web/public/js/bundle.js";
import { verify, engineFrom } from "../web/replay.js";

const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const release = digest(readPack());
let engine;
let selections;

// The retired clip format only supported subsets of the original pack in
// catalog order. Check the actual assembled bytes, including routing and
// thresholds. The submitted digest alone is not evidence of provenance.
export function validQuickPack(hash, word) {
  if (!selections) {
    const parts = legacyModels.map(name => ({ name, bytes:readPack(name + ".ikww") }));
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

export async function replay(take) {
  engine ??= loadWasmModule().then(wasm=>engineFrom(wasm,id=>readPack(id+".ikww")));
  return verify(await engine, readPack(), take);
}
