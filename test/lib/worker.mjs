import { build } from "esbuild";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import path from "node:path";
import { readFileSync } from "node:fs";
import { staticAssets } from "./static-server.mjs";
import { ROOT } from "./shipped-path.mjs";

export async function testWorker({trainer,fastClock=false,...options}={}) {
  const output = await build({
    // Only the long multi-fit replay test compresses the half-hour wait.
    // Production has no environment flag or endpoint to bypass the clock.
    plugins: [{name:"clock",setup(build) {
      build.onLoad({filter:/\/web\/agent\.ts$/},({path})=>({loader:"ts",
        contents:readFileSync(path,"utf8").replace("delay=15000","delay=500")
          .replace("const halfHour=30*60*1000;",s=>fastClock?"const halfHour=1;":s)}));
      build.onLoad({filter:/\/web\/study\.ts$/},({path})=>({loader:"ts",
        contents:readFileSync(path,"utf8").replace("?15000:0","?500:0")}));
    }}],
    entryPoints: [path.join(ROOT, "test/lib/local.ts")],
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
