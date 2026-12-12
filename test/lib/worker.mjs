import { build } from "esbuild";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import path from "node:path";
import { ROOT } from "./shipped-path.mjs";

export async function testWorker() {
  const output = await build({
    entryPoints: [path.join(ROOT, "web/worker.ts")],
    external: ["cloudflare:*"], format: "esm", bundle: true, write: false,
  });
  return new Miniflare(convertV4MiniflareOptions({
    name: "iterate-wakewords", script: output.outputFiles[0].text,
    modules: true, r2Buckets: ["SESSIONS_R2"], compatibilityDate: "2026-04-01", cf: false,
  }));
}
