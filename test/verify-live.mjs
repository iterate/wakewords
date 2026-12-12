/** Read-only post-deploy verification. No credentials, microphone, or clip submission. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { ROOT } from "./lib/shipped-path.mjs";

const folder = path.join(ROOT, "web/public");
const local = async (file) => readFile(path.join(folder, file));
const catalog = JSON.parse(await local("packs/index.json"));
const origin = new URL(process.env.WAKEWORDS_URL || catalog.base_url).origin;
const digest = (data) => createHash("sha256").update(data).digest("hex");
const aggregate = catalog.packs.find((p) => p.id === "iterate-pack");
assert.equal(aggregate.format, "IKWW2");
const assets = new Map([
  ["/", "index.html"],
  ["/?test=1", "index.html"],
  ["/?test=1&compare=1", "index.html"],
  ["/?test=commands", "index.html"],
  ["/?test=quiet", "index.html"],
  ["/c/computer", "campaign.html"],
  ["/c/computer/join", "join.html"],
  ["/forge", "forge.html"],
]);
for (const name of [
  "packs/index.json", "packs/benchmark.json", "wakeword.wasm", "wakeword.js",
  "wakeword_train.js", "wakeword_train.wasm", "js/mic-worklet.js", "js/demo.js",
  "js/feedback.js", "js/detector.js", "js/capture.js", "js/bundle.js", "js/forge-worker.js",
  "js/processors.js", "js/app.js", "js/conditions.js",
  "legacy/iterate-pack.ikww", "legacy/computer.ikww", "legacy/iterate.ikww", "legacy/ok_iterate.ikww",
  "legacy/jeeves.ikww", "legacy/ok_jeeves.ikww",
]) assets.set("/" + name, name);
for (const mode of ["1", "quiet", "commands"]) {
  for (const suffix of ["", "-compare"]) {
    const name = "invite/" + mode + suffix + ".png";
    assets.set("/" + name, name);
  }
}
for (const p of catalog.packs.filter((item) => item.format === "IKWW2")) {
  assert.equal(digest(await local("packs/" + p.filename)), p.sha256);
  assets.set(new URL(p.url).pathname, "packs/" + p.filename);
}

async function get(url) {
  const response = await fetch(origin + url, { cache: "no-cache", signal: AbortSignal.timeout(20000) });
  assert.equal(response.status, 200, url + " returned " + response.status);
  return response;
}

for (const [url, file] of assets) {
  const response = await get(url);
  const bytes = Buffer.from(await response.arrayBuffer());
  assert.equal(digest(bytes), digest(await local(file)), "Stale or modified " + url);
  if (file.endsWith(".wasm")) assert.match(response.headers.get("content-type"), /^application\/wasm/);
  console.log("Verified", url, bytes.length, "bytes");
}
for (const word of aggregate.models) {
  const r = await (await get("/api/models/" + word + "/checkpoints")).json();
  assert.equal(r.shared_pack, true, word);
  assert.equal(r.promoted_version, "static", word);
  assert.ok(Number.isInteger(r.clip_stats.total_clips));
  assert.equal(typeof r.clip_stats.feedback_by_pack, "object");
}
console.log("Live release", aggregate.sha256, "at", origin, assets.size, "assets and", aggregate.models.length, "campaigns");
