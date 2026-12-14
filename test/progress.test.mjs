import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as pause } from "node:timers/promises";
import { testWorker } from "./lib/worker.mjs";
import { readPack } from "./lib/shipped-path.mjs";
import { Analytics,columns,publish } from "../mind/metrics.ts";
import { benchmarks } from "../web/insights.ts";
import { fit, measure, recipe } from "../web/readout.ts";
import { sha256, recordingType } from "../web/public/js/recording.js";
import { reproduce } from "../tools/checkpoint.mjs";
import { describe } from "../web/dataset.ts";
import { take } from "./lib/contribution.mjs";

const site = "https://test.local";
const api = site+"/api/";
const release = await sha256(readPack());
const today = Math.floor(Date.now()/86400000);
const progress = async mf => (await mf.dispatchFetch(api+"progress")).json();
const observe = async (mf,t) => {
  const response = await mf.dispatchFetch(api+"progress/live",{headers:{Accept:"text/event-stream",Origin:site}});
  assert.equal(response.status,200);
  assert.equal(response.headers.get("Content-Type"),"text/event-stream");
  const reader=response.body.pipeThrough(new TextDecoderStream()).getReader();
  assert.equal((await reader.read()).value,": subscribed\n\n");
  const events=[];
  const read=async()=>{
    let buffer="";
    for(;;) {
      const next=await reader.read();
      if(next.done)return;
      const parts=(buffer+next.value).split("\n\n");
      buffer=parts.pop();
      for(const line of parts) if(!line.startsWith(":")) events.push(line.replace(/^data: /,""));
    }
  };
  read().catch(()=>{});
  t.after(()=>reader.cancel().catch(()=>{}));
  return events;
};

test("The fixed Analytics SQL query can replay trials, but never accepts an inflated or partial series",async()=>{
  const points=[];
  const expected=await benchmarks();
  const total=66+expected.benchmarksByPack.flatMap(g=>g.runs).reduce((n,r)=>n+Object.keys(r.counts).length,0);
  const kv=new Map();
  let damaged=false,partial=false;
  const replay=()=>benchmarks(new Analytics({get:k=>kv.get(k),put:(k,v)=>kv.set(k,v)},
    batch=>assert.ok(publish({writeDataPoint:p=>points.push(p)},batch)),async sql=>{
      assert.match(sql,/FROM metrics WHERE blob1 = 'wakewords.v1.trials'/);
      assert.doesNotMatch(sql,/receipt|speaker|session|window|audio|\*/i);
      const rows=points.map(({blobs,doubles})=>{
        assert.equal(blobs[1],"/wakewords");
        return {blob4:blobs[3],...Object.fromEntries(columns.trials.map((_,i)=>["n"+i,String(doubles[i+1])]))};
      }).reverse();
      if(damaged) rows[0].n3=50000;
      if(partial) rows.shift();
      return {rows};
    }));
  const result=await replay();
  assert.equal(points.length,total);
  assert.equal(new Set(points.map(p=>p.blobs[3])).size,total);
  assert.equal(new Set(points.map(p=>p.indexes[0])).size,total);
  assert.ok(points.every(p=>p.indexes[0].length<=96));
  assert.equal(result.source,"analytics");
  assert.deepEqual(result.runs,expected.runs);
  assert.deepEqual(result.benchmarksByPack,expected.benchmarksByPack);
  damaged=true;
  assert.deepEqual(await replay(),expected);
  damaged=false;
  partial=true;
  assert.deepEqual(await replay(),expected);
});

test("The public query sees revisions once and live notifications contain no payload",async t=>{
  const mf = await testWorker();
  t.after(()=>mf.dispose());
  const events = await observe(mf,t);
  assert.equal((await mf.dispatchFetch(api+"progress",{method:"POST"})).status,405);
  assert.equal((await mf.dispatchFetch(api+"progress/live")).status,406);
  assert.equal((await mf.dispatchFetch(api+"progress/live",{headers:{Accept:"text/event-stream",Origin:"https://elsewhere.test"}})).status,403);
  const initial = await progress(mf);
  assert.equal(initial.release,release);
  assert.equal(initial.source,"archive");
  assert.equal(initial.runs.length,11);
  assert.equal(initial.runs.at(-1).sha256,release);
  assert.equal(Object.keys(initial.tests).length,6);
  assert.equal(Object.values(initial.tests).flat().reduce((a,n)=>a+n),17534);
  assert.deepEqual(initial.ratings,[]);
  const input = {day:today, id:randomUUID(), round:randomUUID(), source:"quick", mode:"words",
    variant:"default",word:"iterate",target:"iterate"};
  for (const [revision,label,count] of [[0,"wake",1],[2,"fp",1],[1,"tp",1],[2,"fp",1],[3,"removed",0]]) {
    const r = await mf.dispatchFetch(api+"events/"+release, {method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({...input,revision,label})});
    assert.equal(r.status,200);
    const result=await progress(mf);
    assert.deepEqual(result.training,{});
    assert.equal(result.ratings.length,count);
    if (count) assert.equal(result.ratings[0][revision ? "fp" : "wake"],1);
    assert.ok(!JSON.stringify(result).includes(input.round));
  }
  assert.ok(events.length && events.every(e=>e==="ratings"));
});

test("Fit rejects any holdout row and cannot invent a classifier with one class",()=>{
  const rows = ["fn","tp","fp","tn"].map((label,i)=>({split:"train",x:[1,i<2?1:0],label,fired:[1,2].includes(i)}));
  assert.throws(()=>fit([...rows,{...rows[0],split:"validation"}]),/Holdout/);
  assert.throws(()=>fit([...rows,{...rows[0],split:"test"}]),/Holdout/);
  assert.equal(fit(rows.slice(0,2)),undefined);
  assert.deepEqual(measure(rows,fit(rows)),{signals:2,correct:2,negatives:2,quiet:2});
  assert.deepEqual(measure(rows),{signals:2,correct:1,negatives:2,quiet:1});
});

test("Private recording → detector replay → fit → matched validation, with a sealed test set", {timeout:30000},async t=>{
  const mf = await testWorker({fastClock:true,serviceBindings:{ASSETS:req=>{
    assert.equal(new URL(req.url).pathname,"/packs/iterate-pack.ikww");
    return new Response(readPack());
  }}});
  t.after(()=>mf.dispose());
  const events = await observe(mf,t);
  const bucket = await mf.getR2Bucket("SESSIONS_R2");
  const post = async body => {
    const r = await mf.dispatchFetch(api+"recordings",{method:"POST",headers:{"Content-Type":recordingType},body});
    assert.equal(r.status,200);
    return (await r.json()).receipt;
  };
  const awaitProgress = async check => {
    let state;
    for(let i=0;i<130;i++) {
      state=await progress(mf);
      if (state.training.computer && check(state.training.computer)) return state.training.computer;
      await pause(100);
    }
    assert.fail("Timeout. Training "+JSON.stringify(state.training));
  };
  const train = await take("train",1);
  const receipt=await post(train);
  assert.equal(await post(train),receipt);
  const first=await awaitProgress(r=>r.version===1);
  assert.equal(first.train,2);
  assert.equal(first.signals,1);
  assert.equal(first.negatives,1);
  assert.deepEqual(first.scores,[]);
  const list = async () => (await bucket.list({prefix:"private-lab/"})).objects;
  const objects = await list();
  assert.equal(objects.length,1);
  const checkpoint = await (await bucket.get(objects[0].key)).json();
  assert.equal(checkpoint.manifest.length,2);
  assert.ok(checkpoint.manifest.every(item=>item.key.endsWith(receipt+".iwr")));
  assert.ok(checkpoint.weights.some(v=>Math.abs(v)>.1));
  assert.equal((await mf.dispatchFetch(site+"/"+objects[0].key)).status,404);
  await post(await take("test",1)); // duplicate PCM, unrelated browser
  const blind = await post(await take("test",.83));
  assert.equal((await awaitProgress(r=>r.test===2)).version,1);
  for(let i=0;i<10;i++) await post(await take("validation",.84+i*.011));
  const compared=await awaitProgress(r=>r.validation===20);
  assert.equal(compared.version,1);
  assert.equal(compared.scores.length,1);
  assert.equal(compared.baseline.signals,10);
  assert.equal(compared.scores[0].negatives,10);
  assert.equal((await list()).length,1);
  await post(await take("train",.96));
  const next=await awaitProgress(r=>r.version===2);
  assert.equal(next.scores.length,2);
  assert.equal(next.test,2);
  assert.equal(next.train,4);
  const nextKey = (await list()).find(obj=>obj.key!==objects[0].key).key;
  const digest = nextKey.slice(-69,-5);
  const bytes = async key=>Buffer.from(await (await bucket.get(key)).arrayBuffer());
  const reads = [];
  // Simulate tomorrow's defaults changing. Reproduce yesterday's
  // calibration with only the recipe committed to its own manifest.
  const epochs=recipe.epochs;
  try {
    recipe.epochs=epochs===7 ? 9 : 7;
    const proof=await reproduce("computer",digest,key=>{reads.push(key);return bytes(key)});
    assert.deepEqual(proof,{word:"computer",digest,takes:2,windows:4,exact:true});
  } finally { recipe.epochs=epochs; }
  const account=await (await mf.dispatchFetch(site+"/api/open/costs/computer")).json();
  assert.ok(account.volunteers.ms>0 && account.volunteers.browsers>=12);
  assert.equal(account.clips.train,4);
  assert.equal(account.clips.test,2);
  assert.equal(account.clips.validation,20);
  assert.equal(account.models.length,2);
  assert.equal(account.models[0].replay.version,2);
  assert.equal(account.models[1].replay.version,1);
  assert.ok(account.models[0].volunteers.ms>account.models[1].volunteers.ms);
  assert.ok(account.models.every(m=>m.replay.signals===10 && m.replay.negatives===10));
  assert.doesNotMatch(JSON.stringify(account),/private-recordings|do-not-echo|speaker_id|manifest|owner.asked/);
  assert.equal(reads.length,3);
  assert.ok(!reads.some(key=>key.includes(blind)));
  const saved = JSON.parse(await bytes(nextKey));
  const altered = async (change,reason) => {
    const copy = structuredClone(saved);
    change(copy);
    const fake = await describe("computer",copy.manifest);
    await assert.rejects(reproduce("computer",fake.digest,key=>
      key.startsWith("private-lab/") ? JSON.stringify(copy) : bytes(key)),reason);
  };
  await altered(c=>{ c.weights[0]+=.001 },/weights differ/);
  await altered(c=>{ c.manifest[0].label="fn" },/labels or windows changed/);
  await altered(c=>{ c.manifest[0].key="private-recordings/v2/"+blind+".iwr" },/Holdout/);
  assert.equal((await list()).length,2);
  const result=await progress(mf);
  assert.equal(result.ratings.length,0);
  assert.doesNotMatch(JSON.stringify(result),/do-not-echo|receipt|speaker|weights|manifest|private-|group|windowStartMs/);
  assert.ok(!JSON.stringify(result).includes(receipt));
  assert.ok(events.length && events.every(e=>e==="models"));
});
