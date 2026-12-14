// Export only aggregate results of complete six-head experiments. Never
// publish a speech file, an individual failure or any private recording.
import { createHash } from "node:crypto";
import { readFileSync,writeFileSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";
import { legacyModels } from "../web/public/js/links.js";

const [lab,...names] = process.argv.slice(2);
if (!lab || !names.length) throw Error("Expected a lab runs directory and candidates in experiment order.");
const read = p => JSON.parse(readFileSync(p));
const bench = read("packs/benchmark.json");
const tests = {};
const runs = names.map(name => {
  const path = join(lab,name);
  const {sha256,results,limit} = read(join(path,"eval-test.json"));
  assert.equal(limit,null);
  assert.equal(createHash("sha256").update(readFileSync(join(path,"candidate.ikww"))).digest("hex"),sha256);
  const counts = {}, failures = {};
  for (const word of legacyModels) {
    const rows = ["clean","room"].flatMap(room =>
      ["positive","near","mid"].map(kind => results[[room,kind,word].join("/")]));
    for (const {n,success} of rows) assert.ok(n > 0 && success >= 0 && success <= n);
    const sizes = rows.map(r=>r.n);
    tests[word] ??= sizes;
    assert.deepEqual(tests[word], sizes);
    counts[word] = rows.map(r=>r.success);
    const positive=[rows[0],rows[3]];
    failures[word]=Object.fromEntries(["miss","wrong","early","late","multiple"].map(reason=>
      [reason,positive.reduce((sum,r)=>sum+(r.counts[reason]||0),0)]));
    assert.equal(Object.values(failures[word]).reduce((a,b)=>a+b),
      positive.reduce((sum,r)=>sum+r.n-r.success,0));
  }
  if (sha256 === bench.sha256) assert.deepEqual(results,bench.synthetic);
  return { name,sha256,counts,failures };
});
assert.equal(new Set(runs.map(r=>r.sha256)).size,runs.length);
assert.equal(runs.at(-1).sha256,bench.sha256);
const data = {protocol:"timely-synthetic-v1", tests, runs, hours:bench.combined.hours, wakes:bench.combined.by_head};
writeFileSync("web/public/packs/history.json",JSON.stringify(data)+"\n");
console.log("Checked",runs.length,"candidates,", Object.values(tests).flat().reduce((a,b)=>a+b),"trials each.");
