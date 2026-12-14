// Workers can instantiate only the WASM embedded in the deploy.
import wasm from "./public/wakeword.wasm";
import createWakeWordModule from "./generated/engine.mjs";
import { engineFrom } from "./replay.js";
import catalog from "./public/packs/index.json" with {type:"json"};
import { sha256 } from "./public/js/recording.js";

export async function loadDetector(assets) {
  async function loadGroup(id) {
    const entry = catalog.packs.find(p => p.id === id);
    if (!entry) throw Error("Unknown detector group");
    const response = await assets.fetch("https://wakewords.iterate.com/packs/" + entry.filename);
    if (!response.ok) throw Error("Pack unavailable");
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (await sha256(bytes) !== entry.sha256) throw Error("Pack changed");
    return bytes;
  }
  const pack = await loadGroup("iterate-pack");
  const engine = engineFrom(await createWakeWordModule({
    instantiateWasm(imports, use) { use(new WebAssembly.Instance(wasm, imports)); },
  }), loadGroup);
  return { engine, pack };
}
