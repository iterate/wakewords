import { build } from "esbuild";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import path from "node:path";
import { readFileSync } from "node:fs";
import { staticAssets } from "./static-server.mjs";
import { ROOT } from "./shipped-path.mjs";

export async function testWorker(options={}) {
  const output = await build({
    entryPoints: [path.join(ROOT, "web/worker.ts")],
    external: ["cloudflare:*","*.wasm"], format: "esm", bundle: true, write: false,
  });
  return new Miniflare(convertV4MiniflareOptions({
    name: "iterate-wakewords", r2Buckets: ["SESSIONS_R2"], compatibilityDate: "2026-04-01", cf: false,
    serviceBindings:{ ASSETS:staticAssets },
    durableObjects:{ LAB:{ className:"WordLab", useSQLite:true } },
    modules: [
      { type:"ESModule", path:"worker.mjs", contents:output.outputFiles[0].text },
      { type:"CompiledWasm", path:"public/wakeword.wasm", contents:readFileSync(path.join(ROOT,"web/public/wakeword.wasm")) },
    ],
    ...options,
  }));
}
