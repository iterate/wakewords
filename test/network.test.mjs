import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { trainNetwork,trainingAudio,scoredClips } from "../web/network.ts";
import { clipKey } from "../web/dataset.ts";
import { sha256,clipWav } from "../web/public/js/recording.js";
import { readWav } from "./lib/shipped-path.mjs";

test("Clip validation ignores assumed word ends, counts repeated wakes as errors and excludes rejected audio",()=>{
  const clips=["tp","fn","tn","fp","tn"].map((label,i)=>({label,digest:String(i),split:"validation"}));
  const results=[1,2,0,1].map((triggers,i)=>({triggers,id:String(i),passed:false}));
  assert.deepEqual(scoredClips(clips,results.reverse()).map(c=>c.fired),[true,false,false,true]);
  for (const broken of [[...results,results[0]],[{id:"other",triggers:0}],[{id:"0",triggers:-1}],null])
    assert.deepEqual(scoredClips(clips,broken),[]);
  clips[0].split="test";
  assert.deepEqual(scoredClips(clips,results),[]);
});

test("The training container gets only open training rows with validation separate, and releases checked binary weights",async t=>{
  const objects=new Map();
  const pool=[];
  for (const [idx,split] of ["train","validation","test","train"].entries()) {
    for (const word of ["computer","iterate"]) {
      const samples=readWav("test/fixtures/"+word+".wav").samples.slice(0,40000);
      samples[50]=42+idx;
      const digest=await sha256(samples);
      objects.set(clipKey(digest),clipWav(samples));
      pool.push({word:"computer",label:word==="computer"?"tp":"tn",open:idx!==3,split,digest,group:"private-browser",key:"private-path"});
    }
  }
  // A real rejection exercises the distinction between offered clips
  // and examples, including when running with the C99 trainer fixture.
  const silent=new Int16Array(12000), digest=await sha256(silent);
  objects.set(clipKey(digest),clipWav(silent));
  pool.push({...pool[0],digest});
  const bucket={get:async key=>new Response(objects.get(key))};
  const published=[];
  const data={
    fold:(word,split)=>pool.filter(p=>p.word===word && p.split===split),
    trained:()=>false,
    publish:async (bucket,word,kind,bytes,metadata)=>{
      assert.equal(kind,"ikww1");
      assert.equal(word,"computer");
      assert.equal(metadata.train,3);
      assert.equal(metadata.sampleCounts.acceptedClips,2);
      assert.equal(metadata.sampleCounts.rejectedClips,1);
      assert.equal(metadata.sampleCounts.droppedExamples,0);
      assert.ok(metadata.sampleCounts.positiveExamples>=2);
      assert.ok(metadata.sampleCounts.negativeExamples>=2);
      assert.equal(metadata.validation,2);
      assert.equal(metadata.validationOffered,2);
      assert.equal(metadata.metrics.protocol,"one-wake-v1");
      assert.equal(metadata.metrics.signals,1);
      assert.equal(metadata.metrics.negatives,1);
      assert.doesNotMatch(JSON.stringify(metadata),/private|browser|pcm|speaker|path/);
      const hash=await sha256(bytes);
      published.push(hash);
      return hash;
    },
  };
  const invoke=async request=>{
    const raw=await request.text(),body=JSON.parse(raw);
    assert.equal(request.url,"http://container/train");
    assert.equal(body.samples.length,3);
    assert.equal(body.eval_samples.length,2);
    assert.doesNotMatch(raw,/private-browser|private-path/);
    for(const p of pool.filter(s=>!s.open || s.split==="test")) assert.ok(!raw.includes(p.digest));
    if (process.env.TRAINER_TEST) {
      return new Response(execFileSync("python",[process.env.TRAINER_TEST],{input:raw}));
    }
    const bytes=readFileSync("web/public/legacy/computer.ikww");
    return Response.json({ikww_b64:bytes.toString("base64"),sha256:await sha256(bytes),
      rejected_sanity:1,dropped_cap:0,train_pos:2,train_neg:2,
      metrics:{clip_results:body.eval_samples.map(s=>({id:s.id,triggers:Number(s.is_pos)}))}});
  };
  const run=()=>trainNetwork(data,bucket,"computer",true,invoke);
  assert.equal(await run(),published[0]);
  assert.equal(await run(),published[0]);
  assert.equal(published.length,2);
  assert.equal(published[0],published[1]);
  if (process.env.TRAINER_TEST) t.diagnostic("Both local fits produced SHA-256 "+published[0]);
  for (const dropped_cap of [1,undefined]) {
    const incomplete=async request=>Response.json({...await (await invoke(request)).json(),dropped_cap});
    const check={...data,publish:(_bucket,_word,_kind,_bytes,metadata)=>metadata.sampleCounts};
    const counts=await trainNetwork(check,bucket,"computer",true,incomplete);
    assert.equal(counts.acceptedClips,undefined);
    assert.equal(counts.rejectedClips,1);
  }
  const bad=async request=>{
    const output=await (await invoke(request)).json();
    const bytes=Buffer.from(output.ikww_b64,"base64");
    bytes[44]^=1;
    return Response.json({ikww_b64:bytes.toString("base64"),sha256:await sha256(bytes)});
  };
  await assert.rejects(trainNetwork(data,bucket,"computer",true,bad),/compatible standalone/);
  assert.equal(published.length,2);
});

test("Only independently reviewed, quiet speech gets one bounded gain in a training copy",async()=>{
  // Three voiced frames and a quiet floor, near the level of a soft call.
  const frames=(level,n=3)=>Int16Array.from({length:6400},
    (_,i)=>i>=320*(20-n) ? (i%2 ? level : -level) : 0);
  const bytes=pcm=>new Uint8Array(pcm.buffer);
  const original=frames(130),double=frames(260);
  assert.equal(trainingAudio(bytes(original),false),undefined);
  for (const x of [frames(50),frames(280,1),frames(200,2),frames(44,20),frames(0),frames(130).map(Math.abs)])
    assert.equal(trainingAudio(bytes(x),true),undefined);
  const adjusted=trainingAudio(bytes(original),true);
  assert.deepEqual(adjusted,bytes(double));
  assert.equal(trainingAudio(adjusted,true),adjusted);
  assert.deepEqual(original,frames(130));

  const digest=await sha256(original);
  const neg=frames(300);
  const rows=[
    {digest,label:"tp",open:true,screened:true,split:"train"},
    {digest:await sha256(neg),label:"tn",open:true,split:"train"},
    {digest:await sha256(frames(120)),label:"tp",open:true,screened:true,split:"validation"}
  ];
  const files=new Map(rows.map(({digest},i)=>[clipKey(digest),clipWav([original,neg,frames(120)][i])]));
  const data={fold:(_,split)=>rows.filter(r=>r.split===split),trained:()=>false,
    publish:(_,word,kind,weights,info)=>info};
  const bucket={get:async key=>new Response(files.get(key))};
  const info=await trainNetwork(data,bucket,"computer",true,async req=>{
    const text=await req.text();
    const {samples,eval_samples}=JSON.parse(text);
    assert.equal(samples[0].id,digest);
    assert.equal(samples[0].pcm16_b64,Buffer.from(bytes(double)).toString("base64"));
    assert.equal(eval_samples[0].pcm16_b64,Buffer.from(bytes(frames(120))).toString("base64"));
    if (process.env.TRAINER_TEST)
      return new Response(execFileSync("python",[process.env.TRAINER_TEST],{input:text}));
    const model=readFileSync("web/public/legacy/computer.ikww");
    return Response.json({ikww_b64:model.toString("base64"),sha256:await sha256(model),
      rejected_sanity:0,dropped_cap:0,train_pos:2,train_neg:2});
  });
  assert.equal(info.sampleCounts.acceptedClips,2);
  assert.deepEqual(info.adjustments,[{id:digest,gain:2,sha256:await sha256(double)}]);
  assert.deepEqual(info.inputs[0],{id:digest,label:"tp"});
  assert.deepEqual(files.get(clipKey(digest)),clipWav(original));
});

test("Skip a missing audio class before the sandbox, and reject a one-sided fit after augmentation",async()=>{
  const files=new Map();
  const sample=async(label,count,volume)=>{
    const audio=new Int16Array(count).fill(volume);
    const digest=await sha256(audio);
    files.set(clipKey(digest),clipWav(audio));
    return {digest,label,split:"train",open:true};
  };
  const call=await sample("tp",3200,66);
  const quiet=await sample("tn",3200,-66);
  const pool=[call,quiet];
  const bucket={get:async key=>new Response(files.get(key))};
  const data={fold:(_word,split)=>split==="train" ? pool : [],trained:()=>false,
    publish:()=>assert.fail("A one-sided batch cannot release weights")};
  const skip="Audio check needs a wake call and ordinary speech";
  const never=()=>assert.fail("No sandbox cost for a one-sided batch");
  for (const weak of [await sample("tp",3199,2000),await sample("fn",3200,65),await sample("fp",40000,0)]) {
    const slot=weak.label==="fp"?1:0, saved=pool[slot];
    pool[slot]=weak;
    assert.equal(await trainNetwork(data,bucket,"computer",true,never),skip);
    pool[slot]=saved;
  }
  for (const [train_pos,train_neg] of [[1,0],[0,2]]) {
    const invoke=()=>Response.json({train_pos,train_neg,rejected_sanity:1,dropped_cap:0});
    assert.equal(await trainNetwork(data,bucket,"computer",false,invoke),skip);
  }
});
