// Workers can instantiate only the WASM embedded in the deploy.
import wasm from "./public/wakeword.wasm";
import createWakeWordModule from "./generated/engine.mjs";
import { engineFrom } from "./replay.js";

export async function loadDetector(assets) {
  const response = await assets.fetch("https://wakewords.iterate.com/packs/iterate-pack.ikww");
  if (!response.ok) throw Error("Pack unavailable");
  const pack = new Uint8Array(await response.arrayBuffer());
  const engine = engineFrom(await createWakeWordModule({
    instantiateWasm(imports, use) { use(new WebAssembly.Instance(wasm, imports)); },
  }));
  return { engine, pack };
}
