// Verify a shared run without credentials, audio downloads or provider calls.
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {checkRelease} from "../test/lib/community-release.mjs";
import {runNumber,tokenUsage} from "../web/public/js/run-log.js";

const site="https://wakewords.iterate.com";
const url=new URL(process.argv[2] || "/",site);
const word=url.searchParams.get("word"),run=runNumber(url.searchParams.get("run"));
const pack=url.searchParams.get("pack");
assert.ok(url.origin===site && url.pathname==="/runs" && /^[a-z0-9_]{2,24}$/.test(word || "") && run,
  "Pass a Link to run from "+site+"/runs");
async function get(path) {
  assert.ok(/^\/api\/open\/(methods|releases|costs)\//.test(path));
  const response=await fetch(site+path,{redirect:"error"});
  assert.ok(response.ok,path+" returned HTTP "+response.status);
  return response;
}

const report=await (await get(`/api/open/costs/${word}?log=1&runBefore=${run+1}`)).json();
assert.equal(report.word,word);
if (pack) assert.equal(report.release.slice(0,12),pack,"Different detector pack");
const receipt=report.runs.find(r=>r.run===run);
assert.ok(receipt,"No matching receipt");
assert.equal(receipt.estimatedNanoUSD || 0,receipt.parts.reduce((n,p)=>n+(p.charge || 0),0));
assert.match(receipt.method,/^[a-f0-9]{64}$/);
const md=await (await get("/api/open/methods/"+receipt.method+".md")).arrayBuffer();
assert.equal(createHash("sha256").update(new Uint8Array(md)).digest("hex"),receipt.method);
const builds=[];
for (const {build} of receipt.parts) {
  if (!build) continue;
  assert.match(build,/^[a-f0-9]{64}$/);
  const page=await (await get(`/api/open/releases/${word}?build=${build}`)).json();
  const model=page.releases.find(r=>r.id===build);
  assert.ok(model,"Missing published weights");
  assert.equal(model.word,word);
  assert.equal(model.release,report.release);
  assert.equal(model.method,receipt.method);
  builds.push({id:build,check:await checkRelease(model,get)});
}
console.log(JSON.stringify({word,run,pack:report.release,method:receipt.method,
  estimatedNanoUSD:receipt.estimatedNanoUSD,unpriced:!!receipt.unpriced,unfinished:!!receipt.pending,
  tokens:tokenUsage(receipt.parts),log:receipt.log,builds},null,2));
