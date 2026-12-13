// Use the same public endpoints and recipe a third-party reproducer can
// obtain. Verifying an artifact never requires access to microphone audio.
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {fit} from "../../web/readout.ts";
import {readParameters} from "../../web/recipe.ts";
import {assemble} from "../../web/public/js/bundle.js";

const hash=data=>createHash("sha256").update(data).digest("hex");

export async function checkRelease(model,get) {
  const {word,kind,id,method}=model;
  const network=kind==="ikww1";
  assert.match(id,/^[a-f0-9]{64}$/);
  assert.match(method,/^[a-f0-9]{64}$/);
  assert.equal(model.url,"/api/open/releases/"+word+"/"+id+(network?".ikww":".json"));
  const bytes=new Uint8Array(await (await get(model.url)).arrayBuffer());
  assert.equal(bytes.length,model.bytes);
  assert.equal(hash(bytes),id);
  const md=await (await get("/api/open/methods/"+method+".md")).text();
  assert.equal(hash(md),method);
  const recipe=readParameters(md);
  if (network) {
    assemble([{name:word,bytes}]);
    const {inputs,heldOut}=model;
    assert.equal(inputs.length,model.train);
    const counts=model.sampleCounts;
    if (counts?.acceptedClips!=null) {
      assert.equal(counts.droppedExamples,0);
      assert.equal(counts.acceptedClips+counts.rejectedClips,inputs.length);
    }
    assert.equal(heldOut.length,model.validation);
    if (model.metrics?.protocol==="one-wake-v1") {
      const {signals,negatives,correct,quiet}=model.metrics;
      assert.equal(signals+negatives,heldOut.length);
      assert.ok(heldOut.length<=model.validationOffered);
      assert.ok(correct>=0 && correct<=signals && quiet>=0 && quiet<=negatives);
    }
    assert.equal(new Set([...inputs,...heldOut].map(e=>e.id)).size,inputs.length+heldOut.length);
    assert.equal(hash(JSON.stringify(heldOut)),model.cohort);
    assert.equal(hash(JSON.stringify({recipe:model.recipe,inputs})),model.source);
    assert.equal(model.recipe.seed,recipe.network.seed);
    assert.equal(model.recipe.steps_per_round,recipe.network.steps);
    assert.ok([recipe.network.light,recipe.network.standard].includes(model.recipe.rounds));
    return "network verified";
  }
  const body=JSON.parse(new TextDecoder().decode(bytes));
  assert.equal(body.word,word);
  assert.equal(body.base,model.release);
  assert.equal(body.train,model.train);
  assert.equal(body.examples.length,model.shared);
  assert.deepEqual(body.recipe,recipe.calibration);
  assert.equal(body.weights.length,5);
  assert.ok(body.weights.every(Number.isFinite));
  if (body.train!==body.examples.length) return "private inputs";
  const replay=fit(body.examples.map(e=>({...e,split:"train"})),body.recipe);
  assert.ok(replay.every((v,i)=>Math.abs(v-body.weights[i])<1e-12));
  return "calibration reproduced";
}
