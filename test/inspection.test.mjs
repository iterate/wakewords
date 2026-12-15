import {test} from "node:test";
import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import {Agenda} from "../web/agent.ts";
import {Dataset,clipKey,selectAudio} from "../web/dataset.ts";
import {publicLogs} from "../web/journal.ts";
import {quietCrop,screen} from "../web/screening.ts";
import {sha256,clipWav} from "../web/public/js/recording.js";
import {tokenUsage} from "../web/public/js/run-log.js";
import {planMeter} from "../web/meter.ts";
import {Ledger} from "../web/ledger.ts";
import {quote} from "../web/pricing.ts";
import {reviewRows} from "../web/insights.ts";

function store(t) {
  const db=new DatabaseSync(":memory:");
  t.after(()=>db.close());
  const kv=new Map();
  kv.put=(key,value)=>kv.set(key,value);
  const sql={exec(query,...params) {
    if (!params.length && /CREATE TABLE/.test(query)) return db.exec(query);
    const rows=db.prepare(query).all(...params).map(r=>({...r}));
    return {toArray:()=>rows,one:()=>{ assert.equal(rows.length,1); return rows[0]; }};
  }};
  return {kv,sql};
}

test("Only provider counts enter token totals and charges, including after replaying a correction",t=>{
  const s=store(t), agenda=new Agenda(s), ledger=new Ledger(s.sql);
  const word="clippy",run=1,started=Date.now(),settlement={word,run,started,inputTokens:1875,outputTokens:0};
  t.mock.timers.enable({apis:["Date"],now:started});
  const actual=planMeter(settlement).close(),estimate=planMeter({...settlement,estimated:true}).close();
  assert.equal(quote(actual),15000000);
  assert.equal(quote(estimate),0);
  assert.equal(estimate.unpriced,1);
  assert.equal(estimate.modelInput,undefined);
  assert.equal(estimate.estimatedInput,1875);
  assert.equal(planMeter(null).close().modelInput,undefined);
  assert.equal(planMeter(settlement,1).close().unpriced,1);
  agenda.append(word,"run.started",{source:"schedule",run});
  agenda.append(word,"agent.failed",{run});
  agenda.append(word,"run.failed",{run});
  ledger.finish(ledger.begin(word,"planner",run),word,{...actual,unpriced:1},true);
  const receipt=()=>ledger.receipts(word).runs[0];
  for(const patch of [{run:2},{started:started-1},{inputTokens:1874},{word:"other"}]) ledger.noteEstimate({...settlement,...patch});
  assert.equal(receipt().estimatedNanoUSD,15000000);
  ledger.noteEstimate(settlement);
  ledger.noteEstimate(settlement);
  const corrected=receipt();
  assert.equal(corrected.estimatedNanoUSD,0);
  assert.equal(corrected.failed,1);
  assert.equal(corrected.unpriced,1);
  assert.deepEqual(corrected.parts[0].units,estimate);
  assert.deepEqual(tokenUsage(corrected.parts),{total:"Usage unreported",detail:"Text estimate · 1,875 in · 0 out · Excluded from cost"});
  const {runs}=publicLogs(s.sql,word,[corrected],false);
  const [row]=reviewRows([corrected],runs);
  assert.equal(row.started,started);
  assert.equal(row.inputTokens,undefined);
  assert.equal(row.outputTokens,undefined);
});

test("One durable training queue for all words, including retries, admin requests and restarts",t=>{
  const s=store(t), start=Date.UTC(2026,11,14), wait=1800000;
  t.mock.timers.enable({apis:["Date"],now:start});
  let c=new Agenda(s);
  const claim=word=>c.start({word,kind:"schedule"});
  c.schedule("computer",0);
  c.schedule("iterate",0);
  assert.equal(claim("iterate"),false);
  assert.ok(claim("computer"));
  c.finishScheduled("computer",true);
  c.done("computer");
  c=new Agenda(s);
  c.schedule("iterate",0);
  assert.deepEqual(c.queue(),[{word:"iterate",due:start+wait},{word:"computer",due:start+2*wait}]);
  t.mock.timers.tick(wait-1);
  assert.equal(claim("iterate"),false);
  assert.equal(claim("computer"),false);
  t.mock.timers.tick(1);
  assert.equal(claim("iterate"),true);
  c.done("iterate");
  assert.equal(claim("computer"),false);
  t.mock.timers.tick(wait);
  assert.ok(claim("computer"));
  c.finishScheduled("computer",true);
  c.done("computer");
  assert.deepEqual(c.queue(),[]);
  // A legacy six-hour agenda uses the real last start, even across an upgrade.
  c.append("computer","run.started",{source:"schedule"});
  c.schedule("jeeves",6*3600000);
  s.kv.delete("next-run");
  c=new Agenda(s);
  assert.equal(c.next().due,start+3*wait);
  assert.equal(claim("jeeves"),false);
});

test("Synthetic fits share the cooldown, keep the queue and cannot starve reviews",t=>{
  const s=store(t), start=Date.UTC(2026,11,15), wait=1800000;
  t.mock.timers.enable({apis:["Date"],now:start});
  const a="a".repeat(64), b="b".repeat(64);
  let c=new Agenda(s);
  c.schedule("computer",0);
  c.schedule("iterate",0);
  assert.ok(c.start({word:"computer",kind:"schedule"}));
  c.done("computer");
  assert.equal(c.reserveLab(a,start),false);
  t.mock.timers.tick(wait-60000);
  assert.equal(c.reserveLab("anything",Date.now()),false);
  assert.equal(c.reserveLab(a,start),false);
  assert.equal(c.reserveLab(a,NaN),false);
  assert.ok(c.reserveLab(a,Date.now()));
  const until=start+wait+90000;
  assert.deepEqual(s.kv.get("lab-slot"),{recipe:a,after:start+wait,until,next:until+wait});
  c=new Agenda(s);
  assert.equal(c.reserveLab(b,Date.now()),false);
  assert.deepEqual(c.queue(),[{word:"iterate",due:until+wait}]);
  t.mock.timers.tick(60000+90000+wait-1);
  assert.equal(c.start({word:"iterate",kind:"schedule"}),false);
  assert.equal(c.reserveLab(b,Date.now()),false);
  t.mock.timers.tick(1);
  assert.ok(c.start({word:"iterate",kind:"schedule"}));
  c.done("iterate");
  t.mock.timers.tick(wait+1);
  assert.equal(c.reserveLab(a,Date.now()),false);
  assert.ok(c.reserveLab(b,Date.now()));
  assert.equal(s.kv.get("lab-slot").after,Date.now());
});

test("Legacy scheduled replies keep their exact time and number, without owner turns or provider errors",t=>{
  const s=store(t),c=new Agenda(s);
  const now=Date.UTC(2026,11,14,1,2,3,456);
  t.mock.timers.enable({apis:["Date"],now});
  const say=(kind,body)=>c.append("computer",kind,body);
  const begin=(source,run)=>say("run.started",{source,run});
  const reply=message=>say("agent.replied",{model:"gpt-6.3-astra",message,added:6,edits:[{token:"sensitive"}]});
  begin("schedule");reply("Early report.");say("run.finished",{});
  s.sql.exec("CREATE TABLE cutoff AS SELECT MAX(n) AS lastEvent FROM journal");
  begin("owner");say("owner.asked",{message:"sensitive"});reply("sensitive");say("run.finished",{});
  begin("schedule");t.mock.timers.tick(209);
  say("sample.changed",{actor:"sensitive"});
  reply("Need more negative examples.");say("run.finished",{action:"wait"});
  begin("schedule");say("agent.failed",{message:"sensitive"});say("run.failed",{});
  begin("schedule");say("owner.asked",{message:"sensitive"});reply("sensitive");
  begin("schedule",5);
  reply("sensitive"); // An untagged reply cannot belong to an explicitly tagged run.
  say("agent.replied",{run:5,model:"gpt-6.3-astra",message:"https://sensitive.example"});
  say("trainer.finished",{run:5,message:"Audio check needs a wake call and ordinary speech"});
  say("trainer.finished",{run:5,message:"sensitive"});
  say("run.finished",{run:5,action:"wait"});
  const receipts=[5,4,3,2,1].map(run=>({run,day:Math.floor(now/86400000),
    parts:[{stage:"context",units:{workerRequests:Number(run===1)}}]}));
  const page=publicLogs(s.sql,"computer",receipts,true);
  assert.doesNotMatch(JSON.stringify(page),/sensitive|owner|edits/);
  assert.equal(page.runs[0].log.find(e=>e.kind==="trainer.finished").result,"Audio check needs a wake call and ordinary speech");
  assert.equal(page.earlier[0][1].message,"Early report.");
  assert.equal(page.runs[1].log,undefined);
  assert.equal(page.runs[2].log[1].kind,"agent.failed");
  const message=page.runs[3].log[1];
  assert.equal(message.at,now+209);
  assert.equal(message.message,"Need more negative examples.");
  assert.equal(message.added,3);
  assert.equal(page.runs[4].log,undefined);
  assert.deepEqual(publicLogs(s.sql,"computer",receipts.slice(0,2),false).earlier,[]);
});

test("Audio screening withholds unreviewed data, trains on the public crop and supports owner correction",async t=>{
  const data=new Dataset(store(t)),word="computer",files=new Map();
  const bucket={async get(k) { const wav=files.get(k);return {size:wav.length,arrayBuffer:async()=>wav.buffer}; },
    async put(k,bytes) { files.set(k,bytes); }};
  const rows=[];
  for (let i=1;i<=9;i++) {
    const pcm=new Int16Array(32000);
    pcm.fill(1500+i,9600,24000);
    const digest=await sha256(pcm);
    files.set(clipKey(digest),clipWav(pcm));
    rows.push({digest,word,group:"browser-"+i,x:[1,.9,.9,.9,.9],key:"should-never-leak-"+i,start:0,end:2000,
      split:i===4?"test":i===5?"validation":"train",open:i!==6,label:i>=8?"fn":"tp",fired:i<8,
      method:i>=8?"automatic":"voice"});
  }
  data.add(rows.slice(6,7)); // Already-released example before upgrade.
  data.add(rows,true);
  const batch=data.candidates(word);
  assert.equal(batch.length,5);
  assert.equal(data.pending(word),5);
  assert.deepEqual([...data.queued()],[[word,5]]);
  assert.deepEqual(data.receipt(rows[0].key),{split:"train",verified:1,active:1,shared:0,reviewing:1});
  assert.deepEqual(data.fold(word,"train").map(r=>r.digest).sort(),[rows[5].digest,rows[6].digest].sort());
  for (const {hash} of batch) {
    assert.equal(data.visible(word,hash),false);
    assert.equal(data.visible(word,hash,true),true);
  }
  let valid=false;
  t.mock.method(globalThis,"fetch",async(url,{body})=>{
    assert.equal(url,"https://api.openai.com/v1/responses");
    const req=JSON.parse(body);
    assert.equal(req.model,"gpt-6.3-astra");
    assert.equal(req.store,false);
    assert.doesNotMatch(body,/should-never-leak|browser-|speaker_id|\.wav/);
    const content=req.input[0].content;
    assert.equal(content.length,10);
    for (let i=0;i<5;i++) {
      assert.deepEqual(Object.keys(JSON.parse(content[2*i].text)),["word","number","durationMs"]);
      const pcm=Buffer.from(content[2*i+1].audio_url.split(",")[1],"base64").subarray(44);
      assert.equal(await sha256(pcm),batch[i].hash);
    }
    const clips=[
      {number:1,heard:"address",action:"trim",reason:"padding",startMs:900,endMs:1000},
      {number:2,heard:"unsure",action:"discard",reason:"distortion",startMs:0,endMs:0},
      {number:valid?3:2,heard:"address",action:"keep",reason:"usable",startMs:0,endMs:0},
      {number:4,heard:"address",action:"keep",reason:"usable",startMs:0,endMs:0},
      {number:5,heard:"other",action:"keep",reason:"usable",startMs:0,endMs:0},
    ];
    return Response.json({model:req.model,status:"completed",output:[{content:[{type:"output_text",text:JSON.stringify({clips})}]}]});
  });
  const run=()=>screen("local",word,batch,data,bucket);
  await assert.rejects(run,/Invalid clip review/);
  assert.deepEqual(data.candidates(word),batch);
  valid=true;
  assert.deepEqual(await run(),{kept:2,trimmed:1,discarded:2,confirmed:1,model:"gpt-6.3-astra"});
  assert.deepEqual(data.candidates(word),[]);
  assert.equal(data.pending(word),0);
  assert.equal(data.queued().size,0);
  assert.equal(data.visible(word,batch[0].hash),false);
  assert.equal(data.visible(word,batch[1].hash),false);
  const owner=data.clips(word,"",true).clips;
  const trim=owner.find(r=>r.review?.state==="trim");
  assert.equal(trim.review.lo,440);
  assert.equal(trim.review.hi,1660); // Kept all samples despite a bad suggestion.
  const pub=data.clips(word).clips.find(r=>r.url===trim.url);
  assert.equal(pub.durationMs,1220);
  assert.deepEqual(data.receipt(rows[0].key),{split:"train",verified:1,active:1,shared:1});
  assert.deepEqual(data.receipt(rows[1].key),{split:"train",verified:1,active:0,shared:0});
  assert.equal(data.visible(word,pub.id),true);
  assert.equal(await sha256(files.get(clipKey(pub.id)).subarray(44)),pub.id);
  assert.ok(selectAudio(data.fold(word,"train"),24).some(r=>r.digest===pub.id && r.screened));
  assert.ok(!data.fold(word,"train").some(r=>r.digest===batch[1].hash));
  data.add([{...rows[3],digest:pub.id}],true);
  assert.equal(data.fold(word,"test").length,1);
  assert.equal(data.edit(word,batch[1].hash,"restore"),true);
  assert.ok(data.fold(word,"train").some(r=>r.digest===batch[1].hash));
  assert.ok(data.edit(word,trim.id,"original"));
  assert.ok(!data.fold(word,"train").find(r=>r.digest===trim.id).screened);
  assert.equal(data.visible(word,trim.id),true);
  assert.equal(data.visible(word,pub.id),true);
  assert.equal(data.edit(word,trim.id,"eject"),true);
  assert.equal(data.visible(word,pub.id),false);
  const miss=owner.find(c=>c.id===rows[7].digest),wrong=owner.find(c=>c.id===rows[8].digest);
  assert.equal(miss.verifiedBy,"astra");
  assert.equal(miss.pending,undefined);
  assert.equal(miss.label,"fn");
  assert.equal(data.clips(word).clips.find(c=>c.id===miss.id).verifiedBy,"astra");
  assert.equal(wrong.review.reason,"wrong_label");
  assert.equal(wrong.excluded,true);
  assert.equal(data.edit(word,wrong.id,"restore"),true);
  assert.equal(data.clips(word).clips.find(c=>c.id===wrong.id).pending,true);
  assert.equal(data.edit(word,wrong.id,"tn"),true);
  assert.equal(data.fold(word,"train").find(c=>c.digest===wrong.id).label,"tn");
  assert.equal(data.edit(word,miss.id,"tn"),true);
  assert.equal(data.clips(word).clips.find(c=>c.id===miss.id).verifiedBy,undefined);
  assert.equal(quietCrop(new Int16Array(8000).fill(220),110,220),undefined);
  assert.equal(quietCrop(new Int16Array(8000),150,151),undefined);
});

test("Token totals never add cache or reasoning twice, and incomplete usage stays unknown",()=>{
  const parts=[{stage:"planner",units:{modelInput:1300,modelOutput:350,astraCached:350,reasoning:300}},
    {stage:"screening",units:{modelInput:800,modelOutput:100,astraCached:400,reasoning:30}}];
  assert.deepEqual(tokenUsage(parts),{total:"2,550 tokens",detail:"2,100 in · 450 out · 750 cached · 330 reasoning"});
  assert.equal(tokenUsage([...parts,{stage:"planner"}]).total,"");
});
