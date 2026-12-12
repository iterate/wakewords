import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as pause } from "node:timers/promises";
import { testWorker } from "./lib/worker.mjs";
import { loadWasmModule, readPack, readWav } from "./lib/shipped-path.mjs";
import { benchmarks,publishBenchmarks } from "../web/insights.ts";
import { fit, measure, partition } from "../web/readout.ts";
import { engineFrom } from "../web/replay.js";
import { encodeWav16k } from "../web/public/js/processors.js";
import { closeTimeline, markAt, reviewRows, revise, sha256, recordingType } from "../web/public/js/recording.js";
import { recordingBody } from "../web/public/js/sessions.js";

const site = "https://test.local";
const api = site+"/api/";
const release = await sha256(readPack());
const today = Math.floor(Date.now()/86400000);
const progress = async mf => (await mf.dispatchFetch(api+"progress")).json();
const observe = async (mf,t) => {
  const response = await mf.dispatchFetch(api+"progress/live",{headers:{Upgrade:"websocket",Origin:site}});
  assert.equal(response.status,101);
  const ws = response.webSocket;
  ws.accept();
  t.after(()=>ws.close());
  const events = [];
  ws.addEventListener("message",e=>events.push(e.data));
  return events;
};

test("The fixed Analytics SQL query can replay trials, but never accepts an inflated or partial series",async()=>{
  const points=[];
  publishBenchmarks({writeDataPoint:p=>points.push(p)});
  assert.equal(points.length,66);
  assert.equal(new Set(points.map(p=>p.indexes[0])).size,66);
  const data=points.map(({blobs:[protocol,phrase,model],doubles})=>{
    assert.equal(protocol,"timely-synthetic-v1");
    return {phrase,model,...Object.fromEntries(doubles.map((n,i)=>["n"+i,String(n)]))};
  }).reverse();
  const sql={query:async({query,params})=>{
    assert.match(query,/FROM events.analyticsEngine."wakewords_progress_v1"/);
    assert.deepEqual(Object.keys(params).sort(),["end","protocol","start"]);
    assert.doesNotMatch(query,/receipt|speaker|session|window|audio|max\(|\*/i);
    return {data};
  }};
  const expected=await benchmarks();
  const result=await benchmarks(sql);
  assert.equal(result.source,"analytics");
  assert.deepEqual(result.runs,expected.runs);
  data[0].n3=50000;
  assert.deepEqual(await benchmarks(sql),expected);
  data.shift();
  assert.deepEqual(await benchmarks(sql),expected);
});

test("The public query sees revisions once and live notifications contain no payload",async t=>{
  const mf = await testWorker();
  t.after(()=>mf.dispose());
  const events = await observe(mf,t);
  assert.equal((await mf.dispatchFetch(api+"progress",{method:"POST"})).status,405);
  assert.equal((await mf.dispatchFetch(api+"progress/live")).status,426);
  assert.equal((await mf.dispatchFetch(api+"progress/live",{headers:{Upgrade:"websocket",Origin:"https://elsewhere.test"}})).status,403);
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

async function take(engine,split,gain) {
  let speaker_id;
  do { speaker_id="web_"+randomUUID(); } while (partition(speaker_id)!==split);
  const pack = readPack("computer.ikww");
  const [m] = engine.detector.loadBundle(pack);
  const bus = engine.bus;
  bus.startClock(()=>0);
  bus.emit("session.started",{
    sessionId:randomUUID(), inputRate:48000,scriptId:"quick-words",participant:"do-not-echo",transcription:false,
    models:[{name:m.name,route:m.route,window:m.window,threshold:m.threshold,originalThreshold:m.threshold}],
    release_sha256:release,pack_sha256:await sha256(pack),
  });
  const pcm = new Int16Array(16*6000);
  pcm.set(readWav("test/fixtures/computer.wav").samples);
  pcm.set(readWav("test/fixtures/iterate.wav").samples,16*3200);
  for (let i=0;i<pcm.length;i++) pcm[i]*=gain;
  for (let i=0;i<pcm.length;i+=320) bus.emit("audio.chunk",{tMs:(i+320)/16,samples16k:pcm.subarray(i,i+320)});
  let events = closeTimeline(bus.getPersistedEvents(),6000,"finished");
  const [wake] = reviewRows(events);
  assert.ok(wake && wake.anchorMs<3000);
  events = revise(events,wake,"tp");
  events = markAt(events,"computer",5260,"tn");
  return recordingBody({events,speaker_id,audio:await encodeWav16k([pcm]).arrayBuffer()}).arrayBuffer();
}

test("Private recording → detector replay → fit → matched validation, with a sealed test set", {timeout:30000},async t=>{
  const mf = await testWorker({serviceBindings:{ASSETS:req=>{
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
  const net = engineFrom(await loadWasmModule());
  const train = await take(net,"train",1);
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
  await post(await take(net,"test",1)); // duplicate PCM, unrelated browser
  await post(await take(net,"test",.83));
  assert.equal((await awaitProgress(r=>r.test===2)).version,1);
  for(let i=0;i<10;i++) await post(await take(net,"validation",.84+i*.011));
  const compared=await awaitProgress(r=>r.validation===20);
  assert.equal(compared.version,1);
  assert.equal(compared.scores.length,1);
  assert.equal(compared.baseline.signals,10);
  assert.equal(compared.scores[0].negatives,10);
  assert.equal((await list()).length,1);
  await post(await take(net,"train",.96));
  const next=await awaitProgress(r=>r.version===2);
  assert.equal(next.scores.length,2);
  assert.equal(next.test,2);
  assert.equal(next.train,4);
  assert.equal((await list()).length,2);
  const result=await progress(mf);
  assert.equal(result.ratings.length,0);
  assert.doesNotMatch(JSON.stringify(result),/do-not-echo|receipt|speaker|weights|manifest|private-|group|windowStartMs/);
  assert.ok(!JSON.stringify(result).includes(receipt));
  assert.ok(events.length && events.every(e=>e==="models"));
});
