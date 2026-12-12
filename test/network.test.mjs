import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { trainNetwork } from "../web/network.ts";
import { clipKey } from "../web/dataset.ts";
import { sha256,clipWav } from "../web/public/js/recording.js";
import { readWav } from "./lib/shipped-path.mjs";

test("The training container gets only open training rows with validation separate, and releases checked binary weights",async()=>{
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
  const bucket={get:async key=>new Response(objects.get(key))};
  const published=[];
  const data={
    fold:(word,split)=>pool.filter(p=>p.word===word && p.split===split),
    trained:()=>false,
    publish:async (bucket,word,kind,bytes,metadata)=>{
      assert.equal(kind,"ikww1");
      assert.equal(word,"computer");
      assert.equal(metadata.train,2);
      assert.equal(metadata.validation,2);
      assert.doesNotMatch(JSON.stringify(metadata),/private|browser|pcm|speaker|path/);
      const hash=await sha256(bytes);
      published.push(hash);
      return hash;
    },
  };
  const invoke=async request=>{
    const raw=await request.text(),body=JSON.parse(raw);
    assert.equal(request.url,"http://container/train");
    assert.equal(body.samples.length,2);
    assert.equal(body.eval_samples.length,2);
    assert.doesNotMatch(raw,/private-browser|private-path/);
    for(const p of pool.filter(s=>!s.open || s.split==="test")) assert.ok(!raw.includes(p.digest));
    if (process.env.TRAINER_TEST) {
      return new Response(execFileSync("python",[process.env.TRAINER_TEST],{input:raw}));
    }
    const bytes=readFileSync("web/public/legacy/computer.ikww");
    return Response.json({ikww_b64:bytes.toString("base64"),sha256:await sha256(bytes)});
  };
  const run=()=>trainNetwork(data,bucket,"computer",true,invoke);
  assert.equal(await run(),published[0]);
  assert.equal(await run(),published[0]);
  assert.equal(published.length,2);
  assert.equal(published[0],published[1]);
  const bad=async request=>{
    const output=await (await invoke(request)).json();
    const bytes=Buffer.from(output.ikww_b64,"base64");
    bytes[44]^=1;
    return Response.json({ikww_b64:bytes.toString("base64"),sha256:await sha256(bytes)});
  };
  await assert.rejects(trainNetwork(data,bucket,"computer",true,bad),/compatible standalone/);
  assert.equal(published.length,2);
});
