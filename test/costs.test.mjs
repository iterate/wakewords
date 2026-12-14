import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID,createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { release } from "../web/insights.ts";
import { allocate,modelUsage,quote,wavMs } from "../web/pricing.ts";
import { readParameters } from "../web/recipe.ts";
import { recipe,neuralRecipe } from "../web/readout.ts";
import { contributionTime,initial } from "../web/ledger.ts";
import { encodeWav16k } from "../web/public/js/processors.js";
import { access,auth } from "./lib/identity.mjs";
import { testWorker } from "./lib/worker.mjs";

const site="https://wake.local/api/";
test("Training.md drives both recipes and rejects unbounded work",()=>{
  const text=readFileSync("web/public/training.md","utf8");
  const {calibration,network}=readParameters(text);
  assert.deepEqual(calibration,recipe);
  for(const light of [true,false]) {
    const actual=neuralRecipe("iterate",light);
    assert.equal(actual.rounds,light ? network.light : network.standard);
    assert.equal(actual.steps_per_round,network.steps);
    assert.equal(actual.seed,network.seed);
  }
  const changed=text.replace(/"epochs": \d+/, '"epochs": 7');
  assert.equal(readParameters(changed).calibration.epochs,7);
  for(const wrong of ['"epochs": 100000','"epochs": 1.1','"epochs": -1','"code": true'])
    assert.throws(()=>readParameters(changed.replace('"epochs": 7',wrong)));
  assert.throws(()=>readParameters(text+text));
});
const get=async(mf,w="computer")=>(await mf.dispatchFetch(site+"open/costs/"+w)).json();

test("A partial meter or unknown tier keeps its usage without applying a guessed tariff",()=>{
  const usage={input_tokens:500,input_tokens_details:{cached_tokens:250,cache_write_tokens:60,
    cache_write_tokens_details:{ttl_30m_tokens:20,ttl_12h_tokens:40,unrecognized:"not a count"}}};
  const partial=modelUsage({usage});
  assert.deepEqual(partial,{modelInput:500,unpricedCached:250,unpricedWrites:60,
    unpricedWrite30m:20,unpricedWrite12h:40,unpriced:1});
  const tier=modelUsage({service_tier:"unknown",usage:{...usage,output_tokens:112}});
  assert.deepEqual(tier,{...partial,modelOutput:112});
  assert.deepEqual(modelUsage({usage:{input_tokens:-5,output_tokens:79}}),{modelOutput:79,unpriced:1});
  assert.equal(quote(tier),0);
});

test("Price disjoint cache reads, writes and output once, and flag unknown rates",()=>{
  const usage={input_tokens:12000,output_tokens:1400,output_tokens_details:{reasoning_tokens:800},
    input_tokens_details:{cached_tokens:4000,cache_write_tokens:7000,cache_write_tokens_details:{ttl_30m_tokens:5000,ttl_12h_tokens:2000}}};
  const u=modelUsage({usage,status:"incomplete"});
  assert.equal(u.astraInput,1000);
  assert.equal(u.reasoning,800);
  assert.equal(quote(u),155600000);
  assert.equal(modelUsage({usage:{...usage,input_tokens:272000}}).astraInput,261000);
  assert.equal(modelUsage({usage:{...usage,input_tokens:272001}}).longInput,261001);
  for (const reply of [{},{usage:{...usage,input_tokens:5}},{usage,model:"unknown"},{usage,service_tier:"priority"},
    {usage:{...usage,input_tokens_details:{cached_tokens:2000,cache_write_tokens:7000}}}])
    assert.equal(modelUsage(reply).unpriced,1);
  assert.equal(quote({workerRequests:1,objectRequests:1,objectMs:1600,readRows:10,writtenRows:2,classA:1,classB:1,containerMs:1000}),20380);
  assert.equal(quote({openaiSamples:960000}),15000000);
  assert.equal(quote({geminiSamples:960000}),15000000);
  assert.throws(()=>quote({classB:-1}));
  for(const n of [1,2,3,4,5,6]) for(const total of [1,27,1_282_754]) {
    const split=Array.from({length:n},(_,i)=>allocate(total,n,i));
    assert.equal(split.reduce((a,b)=>a+b,0),total);
    assert.ok(Math.max(...split)-Math.min(...split)<=1);
  }
});

test("A later review, interrupted prompt and simultaneous labels each get the right share of time",()=>{
  const claim=(model,lo,hi,promptId)=>({type:"feedback.correct",model,promptId,windowStartMs:lo,windowEndMs:hi});
  const rows=[{word:"a",lo:300,hi:600},{word:"b",lo:400,hi:700},{word:"c",lo:2000,hi:2500}];
  const a=claim("a",300,600,"first"), b=claim("b",400,700,"first");
  const time=contributionTime(rows,[
    {type:"prompt.shown",id:"first",tMs:100},
    {type:"prompt.completed",promptId:"first",tMs:901},
    {type:"prompt.shown",id:"second",tMs:1600},
    claim("c",2000,2500,"second"),a,b,a,claim("ignored",2000,2500,"second"),
    {type:"session.ended",tMs:2700},
  ]);
  assert.deepEqual(Object.fromEntries(time),{a:401,b:400,c:1100});
  const free=contributionTime(rows,[claim("a",300,600),claim("b",400,700),{type:"session.ended",tMs:900}]);
  assert.deepEqual(Object.fromEntries(free),{a:200,b:200});
});

test("Historical speech is charged once and the six heads share fit time",()=>{
  const words=["computer","ok_computer","iterate","ok_iterate","jeeves","ok_jeeves"];
  const banks=words.map(initial);
  assert.equal(banks.reduce((n,b)=>n+b.units.openaiCalls+b.units.geminiCalls,0),1260);
  for (const b of banks) {
    assert.equal(b.history.length,11);
    assert.equal(b.estimatedNanoUSD,quote(b.units,b.rates));
    assert.equal(b.tariff,"2026-12-12");
    assert.equal(b.history.at(-1).allocatedMs,Math.round(7574000/6));
    assert.ok(b.history.every((p,i)=>!i || b.history[i-1].allocatedMs<=p.allocatedMs));
  }
  assert.equal(initial("biscuit"),null);
});

test("Private practice effort counts once across detectors, retries and out of order edits",async t=>{
  const mf=await testWorker();t.after(()=>mf.dispose());
  const day=Math.floor(Date.now()/86400000);
  const vote={id:randomUUID(),round:randomUUID(),day,revision:0,word:"jeeves",target:"computer",
    label:"fp",mode:"commands",variant:"default",source:"quick",workMs:4300,position:1};
  const post=async v=>(await mf.dispatchFetch(site+"events/"+release,{method:"POST",
    headers:{"Content-Type":"application/json"},body:JSON.stringify({...vote,...v})})).status;
  for(const bad of [{workMs:55},{workMs:0},{position:-1},{position:undefined},{workMs:301000},{position:1.2},
    {label:"wake"},{mode:"free"},{workMs:"400"},{audio:123},{workMs:undefined}]) assert.equal(await post(bad),400);
  assert.equal(await post({revision:1,label:"removed",workMs:undefined,position:undefined}),200);
  assert.equal(await post({}),200);
  assert.equal(await post({}),200);
  assert.equal(await post({word:"computer",id:randomUUID()}),200);
  assert.equal(await post({position:2,id:randomUUID(),workMs:3200}),200);
  assert.equal(await post({id:randomUUID(),workMs:undefined,position:undefined}),200);
  const a=await get(mf);
  assert.deepEqual(a.practice,{ms:7500,prompts:2,batches:1});
  assert.equal(a.days[0].ms,7500);
  assert.equal(a.stages[0].attempts,6);
  assert.equal((await get(mf,"jeeves")).practice.ms,0);
  assert.equal(a.volunteers.browsers,0);
  assert.equal(a.measuredNanoUSD,a.stages[0].estimatedNanoUSD);
  assert.equal(a.estimatedNanoUSD,a.measuredNanoUSD+a.initial.estimatedNanoUSD);
  assert.equal(a.pack.words.length,6);
  assert.equal(a.pack.estimatedNanoUSD,a.measuredNanoUSD+a.pack.words.reduce((sum,w)=>sum+initial(w).estimatedNanoUSD,0));
  for (const privateValue of [vote.id,vote.round,"speaker_id","private-recordings","anchorMs"])
    assert.ok(!JSON.stringify(a).includes(privateValue));
  const md=readFileSync("web/public/training.md");
  assert.equal(createHash("sha256").update(md).digest("hex"),a.method);
  for(const path of ["costs/__proto__","costs/unlisted","costs/computer?before=-4","costs/computer?runBefore=NaN","methods/"+"b".repeat(64)+".md"])
    assert.equal((await mf.dispatchFetch(site+"open/"+path)).status,404);
  assert.equal((await mf.dispatchFetch(site+"open/costs/computer",{method:"POST"})).status,405);
});

test("Meter TTS, alignment and transcription without disclosing text or private word names",async t=>{
  const blob=encodeWav16k([new Int16Array(16000)]);
  const bytes=await blob.arrayBuffer();
  assert.equal(wavMs(bytes),1000);
  new DataView(bytes).setUint32(40,0xffffffff,true);
  assert.equal(wavMs(bytes),1000);
  assert.equal(wavMs(new ArrayBuffer(20)),0);
  let calls=0;
  const mf=await testWorker({bindings:{OPENAI_API_KEY:"local-only",WAKEWORD_OWNERS:JSON.stringify({"*":["operator"]})},outboundService:async req=>{
    if(new URL(req.url).hostname==="iterate.iterate.com") return access.outboundService(req);
    calls++;
    assert.equal(new URL(req.url).hostname,"api.openai.com");
    if(calls===4) return new Response("failed",{status:502});
    if(req.url.endsWith("speech")) return new Response(bytes,{headers:{"Content-Type":"audio/wav"}});
    return Response.json({text:"never expose",duration:1,words:[],usage:{input_tokens:23,output_tokens:1}});
  }});
  t.after(()=>mf.dispose());
  const synth=async word=>mf.dispatchFetch(site+"forge/tts",{method:"POST",headers:{...auth,"Content-Type":"application/json"},
    body:JSON.stringify({word,text:"never expose"})});
  assert.equal((await (await synth("computer")).arrayBuffer()).byteLength,bytes.byteLength);
  for (const path of ["forge/align","transcribe"]) {
    const form=new FormData();
    form.append("word","computer");form.append("file",blob,"private.wav");
    const req=new Request(site+path,{method:"POST",body:form});
    const response=await mf.dispatchFetch(site+path,{method:"POST",body:await req.arrayBuffer(),
      headers:{...auth,"Content-Type":req.headers.get("Content-Type")}});
    assert.equal(response.status,200,path+" "+(await response.text()).slice(0,300));
  }
  assert.equal((await synth("private_word")).status,502);
  const a=await get(mf),b=await get(mf,"shared");
  assert.equal(a.stages.find(s=>s.stage==="synthesis").units.ttsMs,1000);
  assert.equal(a.stages.find(s=>s.stage==="alignment").units.whisperMs,1000);
  assert.equal(a.measuredNanoUSD,0);
  assert.equal(b.stages.find(s=>s.stage==="transcription").units.transcriptionMs,1000);
  assert.equal(b.stages.find(s=>s.stage==="synthesis").unpriced,1);
  assert.doesNotMatch(JSON.stringify([a,b]),/local-only|never expose|private_word|private.wav/);
});
