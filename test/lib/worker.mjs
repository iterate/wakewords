import { build } from "esbuild";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import path from "node:path";
import { readFileSync } from "node:fs";
import { staticAssets } from "./static-server.mjs";
import { ROOT } from "./shipped-path.mjs";

export async function testWorker({trainer,...options}={}) {
  const output = await build({
    entryPoints: [path.join(ROOT, "web/worker.ts")],
    external: ["cloudflare:*","node:*","*.wasm"], format: "esm", bundle: true, write: false,
  });
  return new Miniflare(convertV4MiniflareOptions({
    name: "iterate-wakewords", r2Buckets: ["SESSIONS_R2"], compatibilityDate: "2026-04-01", compatibilityFlags:["nodejs_als"], cf: false,
    serviceBindings:{ ASSETS:staticAssets,...(trainer ? {TRAIN:trainer} : {}) },
    durableObjects:{ LAB:{ className:"WordLab", useSQLite:true },
      ...(trainer ? {TRAINER_CONTAINER:{className:"TestTrainer",useSQLite:true}} : {}) },
    modules: [
      { type:"ESModule", path:"worker.mjs", contents:output.outputFiles[0].text+(trainer ? `
        export class TestTrainer {
          constructor(ctx,env) {this.env=env;}
          fetch(request) { return this.env.TRAIN.fetch(request); }
        }` : "") },
      { type:"CompiledWasm", path:"public/wakeword.wasm", contents:readFileSync(path.join(ROOT,"web/public/wakeword.wasm")) },
    ],
    ...options,
  }));
}
