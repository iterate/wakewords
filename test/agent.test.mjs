import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as pause } from "node:timers/promises";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { testWorker } from "./lib/worker.mjs";
import { checkRelease } from "./lib/community-release.mjs";
import { access,auth,app } from "./lib/identity.mjs";
import { draw,phrase,seeds,practice,priority,unpack,endingWords,endings } from "../web/public/js/phrases.js";
import { lesson,shortlist } from "../web/public/js/lesson.js";
import { allModels,plainWords } from "../web/public/js/links.js";
import { publicConsent, recordingType, sha256 } from "../web/public/js/recording.js";
import { take } from "./lib/contribution.mjs";
import { release } from "../web/insights.ts";

const api=app+"/api/";
const headers={...auth,"Content-Type":"application/json"};
const vote=(word,line)=>({day:Math.floor(Date.now()/86400000),word,target:word,id:randomUUID(),round:randomUUID(),label:"fn",
  revision:0,mode:"mix",source:"quick",variant:"subset",phrase:line.id});

test("A provider outage leaves playable lines and one bounded retry without disclosing the provider response",async t=>{
  let requests=0;
  const mf=await testWorker({...access,bindings:{...access.bindings,OPENAI_API_KEY:"local-only"},outboundService:async r=>{
    if (new URL(r.url).hostname!=="api.openai.com") return access.outboundService(r);
    requests++;
    return Response.json({error:{code:"temporary_failure",message:"private provider message"}},{status:503});
  }});
  t.after(()=>mf.dispose());
  const deck=async()=>(await mf.dispatchFetch(api+"phrases?words=iterate")).json();
  assert.equal((await mf.dispatchFetch(api+"phrases?words=unregistered")).status,400);
  let current=await deck();
  assert.equal(requests,0);
  const queued=await mf.dispatchFetch(api+"events/"+release,{method:"POST",headers,
    body:JSON.stringify(vote("iterate",current.lines[0]))});
  assert.equal(queued.status,200);
  for(let i=0;i<70 && !current.runs.iterate;i++) { await pause(50); current=await deck(); }
  assert.equal(current.runs.iterate.state,"unavailable");
  assert.ok(current.lines.length>100);
  assert.doesNotMatch(JSON.stringify(current),/temporary_failure|private provider|local-only/);
  const view=await (await mf.dispatchFetch(api+"owner/iterate",{headers})).json();
  assert.ok(view.due>Date.now()+29*60000);
  const releasePage=await (await mf.dispatchFetch(api+"open/releases/iterate")).json();
  assert.deepEqual(releasePage.review,{at:Math.ceil(view.due/60000)*60000,needsFit:false});
  assert.ok(view.history.some(e=>e.kind==="agent.failed"));
  assert.equal(requests,1);
  const bill=await (await mf.dispatchFetch(api+"open/costs/iterate")).json();
  assert.equal(bill.failed,1);
  assert.deepEqual(bill.review,releasePage.review);
  assert.equal(bill.missing,1);
  assert.equal(bill.runs.length,1);
  assert.equal(bill.runs[0].failed,1);
  assert.equal(bill.runs[0].unpriced,1);
  const feedback=bill.stages.find(s=>s.stage==="feedback");
  assert.ok(feedback.estimatedNanoUSD>0);
  assert.equal(bill.runs[0].estimatedNanoUSD+feedback.estimatedNanoUSD,bill.measuredNanoUSD);
  assert.equal(bill.stages.find(s=>s.stage==="planner").units.modelCalls,1);
  assert.doesNotMatch(JSON.stringify(bill),/temporary_failure|private provider|local-only/);

  // A new name can stay behind this retry for a full hour. A rating
  // schedules the first review even when nobody has uploaded audio yet.
  const read=async path=>(await mf.dispatchFetch(api+path)).json();
  assert.equal((await read("progress")).training.tuckle,undefined);
  const first=vote("tuckle",seeds("tuckle")[0]);
  const accepted=await mf.dispatchFetch(api+"events/"+release,{method:"POST",headers,body:JSON.stringify(first)});
  assert.equal(accepted.status,200);
  const {review}=await read("open/releases/tuckle");
  assert.ok(review.at>=releasePage.review.at+30*60000);
  const state=(await read("progress")).training.tuckle;
  assert.ok(state?.review,"Show the first queued review before an evaluation exists");
  assert.deepEqual(state.review,{at:review.at});
  assert.equal(state.train+state.validation+state.test+state.pending,0);
  assert.deepEqual(state.scores,[]);
  assert.equal(requests,1,"A new rating must wait for its turn");
});
test("Play reuses the local seed bank and preserves order, weight, corrections and targeted practice",async t=>{
  const mf=await testWorker();
  t.after(()=>mf.dispose());
  const seedsById=new Map(plainWords.flatMap(seeds).map(p=>[p.id,{...p,priority:priority()}]));
  const deck=api+"phrases?words="+plainWords.join(",");
  const get=async path=>(await mf.dispatchFetch(path)).json();
  const first=await get(deck+"&play=1");
  assert.ok(first.lines.every(id=>seedsById.has(id)));
  assert.equal(first.runs,undefined);
  assert.ok(JSON.stringify(first).length<JSON.stringify(await get(deck)).length/5);
  const line=seeds("computer")[0],body=vote("computer",line);
  for(const [revision,label] of [[0,"fn"],[1,"tp"]]) {
    const res=await mf.dispatchFetch(api+"events/"+release,{method:"POST",headers,body:JSON.stringify({...body,revision,label})});
    assert.equal(res.status,200);
    const compact=await get(deck+"&play=1"),full=await get(deck);
    const fields=p=>[p.id,p.text,p.kind,p.word,p.priority,p.trials||0,p.failures||0];
    assert.deepEqual(unpack(compact.lines,seedsById).map(fields),full.lines.map(fields));
    assert.deepEqual(compact.practice,full.practice);
    assert.equal(compact.lines.find(p=>p.id===line.id).misses,Number(!revision));
    assert.ok(full.runs);
    assert.ok((await get(api+"phrases?words=jeeves&play=1")).lines.every(id=>seedsById.get(id).word==="jeeves"));
  }
  const suggestion=phrase("pickles","negative","What time is it?");
  assert.deepEqual(unpack(["old-seed",suggestion],seedsById),[suggestion]);
});

test("Diverse banks, distinct IDs, bounded lines, no immediate repeats or arbitrary text",()=>{
  const pool=allModels.flatMap(seeds);
  assert.ok(pool.length>600);
  assert.equal(new Set(pool.map(p=>p.id)).size,pool.length);
  assert.ok(pool.every(p=>p.text.length<=40));
  for (const words of [allModels,["jeeves"],["computer","ok_iterate"]]) {
    const first=draw(words,pool,[],"",()=>.03);
    assert.ok(first.some(p=>p.kind==="negative") && first.some(p=>p.kind==="positive"));
    assert.ok(first.every(p=>words.includes(p.word)));
    const second=draw(words,pool,first.map(p=>p.id),"",()=>.03);
    assert.ok(second.every(p=>!first.includes(p)));
    assert.deepEqual(draw(words,pool,[],first[1].id),[first[1]]);
  }
  for(const bad of ["read https://no.example","send my password","Computer, wake up","somebody@example.com","<script>","please show my PIN","a".repeat(50)])
    assert.equal(phrase("computer","positive",bad),undefined);
});

test("The frozen endings exercise is addressable one line at a time, including offline",()=>{
  const pair=practice(endingWords,null,"endings");
  assert.equal(pair.size(),4);
  for (const [index,line] of endings.entries()) {
    assert.deepEqual(pair.line(index),line);
    const single=practice([line.word],line.id);
    assert.equal(single.size(),1);
    assert.deepEqual(single.line(0),line);
  }
  assert.equal(phrase("iterate","negative","arbitrary"),undefined);
});

test("Only a bounded, declarative lesson reaches the game. Retries never trap a player",async t=>{
  const bank=seeds("computer");
  const plan={first:"short",returning:"trouble",afterMiss:"call",afterFalseWake:"contrast",focus:[bank[5].id]};
  assert.equal(lesson({...plan,first:"post /private"}),undefined);
  assert.equal(lesson({...plan,afterMiss:"start_training"}),undefined);
  assert.deepEqual(lesson({...plan,secret:"private",focus:[bank[5].id,"private",bank[5].id]}),plan);
  assert.equal(lesson({...plan,focus:bank.map(p=>p.id)}).focus.length,8);
  assert.deepEqual(shortlist(bank,plan,"trouble"),[bank[5]]);
  const short=shortlist(bank,plan,"short");
  assert.ok(short.length && short.length<bank.length);
  let request;
  t.mock.method(globalThis,"fetch",async (url,opts)=>{
    request={url,opts};
    return Response.json({release,lines:bank,practice:{computer:plan}});
  });
  // Keep the second retry in a free call slot before the paired conversation.
  t.mock.method(Math,"random",()=>.8);
  const d=practice(["computer"]);
  await d.refresh(release);
  d.start();
  d.shown(0);
  d.judged(0,[["computer","fp"]]);
  assert.equal(d.line(1).kind,"negative");
  const original=d.line(2);
  d.shown(1);
  d.judged(1,[["computer","fn"]]);
  assert.equal(d.line(2),original);
  d.shown(2);
  d.judged(2,[["computer","tn"],["computer","fn"]]);
  assert.equal(d.line(3).kind,"positive");
  assert.equal(Array.from({length:6},(_,i)=>d.line(i)).filter(p=>p.kind==="positive").length,3);
  const last=d.line(5);
  d.judged(4,[["computer","fp"]]);
  assert.equal(d.line(5),last);
  assert.equal(request.url,"/api/phrases?words=computer&play=1");
  assert.equal(request.opts.credentials,"omit");
  assert.equal(request.opts.referrerPolicy,"no-referrer");
  assert.equal(globalThis.fetch.mock.calls.length,1);
});

test("Anonymous sessions share the release lab and count as independent votes",async t=>{
  const outbound=[];
  const mf=await testWorker({outboundService:req=>{
    outbound.push(new URL(req.url).origin);
    return new Response(null,{status:503});
  }});
  t.after(()=>mf.dispose());
  const line=seeds("computer")[0];
  const batch=fn=>Promise.all(Array.from({length:100},fn));
  await batch(async()=>{
    const deck=await mf.dispatchFetch(api+"phrases?words=computer");
    assert.equal((await deck.json()).release,release);
  });
  const labs=await mf.listDurableObjectIds("WordLab");
  assert.equal(labs.length,1);
  assert.equal((await (await mf.getR2Bucket("SESSIONS_R2")).list()).objects.length,0);
  await batch(async()=>{
    const res=await mf.dispatchFetch(api+"events/"+release,{method:"POST",
      headers:{"Content-Type":"application/json"},body:JSON.stringify(vote("computer",line))});
    assert.equal((await res.json()).ok,true);
  });
  const stats=await (await mf.dispatchFetch(api+"dashboard/"+release)).json();
  assert.equal(stats.rows[0].fn,100);
  assert.deepEqual(await mf.listDurableObjectIds("WordLab"),labs);
  assert.deepEqual(outbound,[]);
});

test("Same-prefix choices keep revisions and effort, outside scores and agent work",async t=>{
  const requests=[];
  const mf=await testWorker({...access,bindings:{...access.bindings,OPENAI_API_KEY:"local-only"},outboundService:r=>{
    if (new URL(r.url).hostname!=="api.openai.com") return access.outboundService(r);
    requests.push("agent");
    return Response.json({},{status:503});
  }});
  t.after(()=>mf.dispose());
  const get=async path=>(await mf.dispatchFetch(api+path)).json();
  const post=async event=>assert.equal((await mf.dispatchFetch(api+"events/"+release,
    {method:"POST",headers,body:JSON.stringify(event)})).status,200);
  const line=seeds("iterate").find(p=>p.text.endsWith(" on the case."));
  const answer={...vote("iterate",line),position:0,workMs:2100};
  await post(answer);
  await post({...answer,id:randomUUID(),label:"tp"});
  await post({...answer,id:randomUUID(),word:"computer",label:"fp"});
  await post({...vote("iterate",line),label:"fp"});
  const deck=()=>get("phrases?words=iterate");
  const result=await deck();
  assert.deepEqual(result.preferences,[{word:"iterate",ending:"case",wake:1,quiet:1}]);
  assert.deepEqual((await get("phrases?words=computer")).preferences,[]);
  assert.equal((await get("phrases?words=iterate&play=1")).preferences,undefined);
  assert.equal(result.lines.find(p=>p.id===line.id).trials,0);
  const board=await get("dashboard/"+release);
  assert.deepEqual(board.rows,[]);
  assert.deepEqual(board.sessions,[]);
  assert.deepEqual((await get("progress")).ratings,[]);
  await post({...answer,revision:1,label:"tn"});
  assert.deepEqual((await deck()).preferences,[{word:"iterate",ending:"case",wake:0,quiet:1}]);
  await post({...answer,revision:2,label:"removed",workMs:undefined,position:undefined});
  assert.deepEqual((await deck()).preferences,result.preferences);
  assert.equal((await get("open/releases/iterate")).review.at,null);
  assert.deepEqual((await get("open/costs/iterate")).practice,{prompts:1,batches:1,ms:2100});
  assert.deepEqual(requests,[]);
});

test("Revisions replace phrase failures, with no recording or phrase text in the log",async t=>{
  const mf=await testWorker();
  t.after(()=>mf.dispose());
  const line=seeds("iterate")[0];
  const results=async()=>(await (await mf.dispatchFetch(api+"phrases?words=iterate")).json()).lines;
  const event={...vote("iterate",line),source:"hold"};
  const post=async e=>(await mf.dispatchFetch(api+"events/"+release,{method:"POST",headers,body:JSON.stringify(e)})).status;
  for (const update of [{phrase:"p12345678"},{phrase:"my name"},{mode:"quiet"},{target:"computer"},{text:"foo"}])
    assert.equal(await post({...event,...update}),400);
  assert.equal(await post(event),200);
  assert.equal(await post(event),200);
  const [top]=await results();
  assert.equal(top.id,line.id);
  assert.equal(top.trials,1);
  assert.equal(top.misses,1);
  const other={...event,id:randomUUID(),word:"computer",label:"fp"};
  assert.equal(await post(other),200);
  const both=(await results()).find(l=>l.id===top.id);
  assert.deepEqual([both.trials,both.failures,both.misses,both.falseWakes],[1,1,1,1]);
  assert.equal(await post({...other,revision:1,label:"removed"}),200);
  assert.equal(await post({...event,revision:1,label:"tn"}),200);
  const updated=(await results()).find(l=>l.id===top.id);
  assert.equal(updated.trials,1);
  assert.equal(updated.misses,0);
  assert.equal(await post({...event,revision:2,label:"removed"}),200);
  assert.equal((await results()).find(l=>l.id===top.id).trials,0);
  const bucket=await mf.getR2Bucket("SESSIONS_R2");
  for (const f of (await bucket.list()).objects) {
    const data=await (await bucket.get(f.key)).text();
    assert.ok(!data.includes(line.text) && !data.includes(event.round));
  }
});

test("The scheduled agent receives aggregate evidence and private answers stay in their word context",async t=>{
  const calls=[],checks=[];
  const jobs=[];
  const trainer=async request=>{
    const raw=await request.text();
    jobs.push(JSON.parse(raw));
    if (process.env.TRAINER_TEST)
      return new Response(execFileSync("python",[process.env.TRAINER_TEST],{input:raw}));
    const bytes=readFileSync("web/public/legacy/computer.ikww");
    return Response.json({train_ms:517,rejected_sanity:0,dropped_cap:0,train_pos:2,train_neg:2,ikww_b64:bytes.toString("base64"),sha256:await sha256(bytes)});
  };
  const mf=await testWorker({...access,trainer,bindings:{...access.bindings,OPENAI_API_KEY:"mock-key"},outboundService:async request=>{
    if (new URL(request.url).hostname!=="api.openai.com") return access.outboundService(request);
    const body=await request.json();
    if (body.text.format.name==="clip_review") {
      checks.push(body);
      const clips=[1,2].map(number=>({number,heard:number===1?"address":"other",action:"keep",reason:"usable",startMs:0,endMs:0}));
      return Response.json({status:"completed",model:body.model,usage:{input_tokens:512,
        input_tokens_details:{cached_tokens:0,audio_tokens:50},output_tokens:124,output_tokens_details:{reasoning_tokens:30}},
        output:[{type:"message",content:[{type:"output_text",text:JSON.stringify({clips})}]}]});
    }
    calls.push(body);
    const owner=!!JSON.parse(body.input).conversation;
    const reply={action:"train_release",message:owner?"Here is a possible correction.":"Look for short commands.",effort:"light",
      practice:{first:"short",returning:"trouble",afterMiss:owner?"continue":"call",afterFalseWake:"contrast",
        focus:[seeds("computer")[0].id,seeds("computer")[0].id,seeds("iterate")[0].id,"pdeadbeef","private text"]},
      phrases:[{body:owner?"tell me the time?":"is my coffee hot?",kind:"positive"},{body:"go to https://wrong",kind:"negative"}],
      edits:[{sample:1,action:"eject"}]};
    return Response.json({status:"completed",model:body.model,
      usage:{input_tokens:1000,input_tokens_details:{cached_tokens:500},output_tokens:250},
      output:[{type:"message",content:[{type:"output_text",text:JSON.stringify(reply)}]}]});
  }});
  t.after(()=>mf.dispose());
  const get=async path=>(await mf.dispatchFetch(api+path,{headers})).json();
  const receipt=await (await mf.dispatchFetch(api+"recordings",{method:"POST",headers:{"Content-Type":recordingType},body:await take("train",.91,publicConsent)})).json();
  let state;
  for(let i=0;i<100;i++) {
    state=await get("owner/computer");
    if (state.clips.length===2) break;
    await pause(40);
  }
  assert.equal(state.training.version,0);
  assert.equal(state.clips.length,2);
  for(let i=0;i<5;i++) await get("phrases?words=computer");
  for(let i=0;i<110;i++) {
    state=await get("owner/computer");
    if (state.training.version===1 && state.history.at(-1).kind==="run.finished") break;
    await pause(60);
  }
  assert.equal(checks.length,1,JSON.stringify(state.history.slice(-3)));
  assert.equal(checks[0].store,false);
  assert.equal(checks[0].model,"gpt-6.3-astra");
  const inputs=checks[0].input[0].content;
  assert.equal(inputs.length,4);
  for (const i of [0,2]) {
    assert.deepEqual(Object.keys(JSON.parse(inputs[i].text)),["word","number","durationMs"]);
    assert.match(inputs[i+1].audio_url,/^data:audio\/wav;base64,UklGR/);
  }
  assert.ok(!JSON.stringify(checks).includes(receipt.receipt));
  assert.equal(calls.length,1);
  assert.equal(calls[0].store,false);
  assert.equal(calls[0].model,"gpt-6.3-astra");
  assert.match(calls[0].instructions,/scheduled run/);
  const clues=JSON.parse(calls[0].input).evidence.syntheticChallenges;
  const hard=seeds("computer").find(p=>p.text==="Compute it twice.");
  assert.deepEqual(clues,[{...hard,voices:[7,8]}]);
  assert.doesNotMatch(calls[0].input,/speaker|do-not-echo|private-|\.iwr|receipt|\.wav|transcript/);
  assert.ok(!calls[0].input.includes(receipt.receipt));
  assert.equal(state.training.version,1,JSON.stringify(state.history).slice(-600));
  assert.equal(jobs.length,1,JSON.stringify(state.history).slice(-500));
  assert.deepEqual(jobs[0].samples.map(s=>s.is_pos),[true,false]);
  assert.equal(jobs[0].eval_samples.length,0);
  assert.equal(state.training.needsFit,false);
  const page=await get("open/releases/computer");
  assert.deepEqual(page.releases.map(r=>r.kind),["ikww1","six-head-logistic-v1"]);
  const network=page.releases[0];
  const load=path=>mf.dispatchFetch(app+path);
  assert.equal(await checkRelease(network,load),"network verified");
  assert.equal(await checkRelease(page.releases[1],load),"calibration reproduced");
  await assert.rejects(checkRelease({...network,heldOut:network.inputs,validation:network.train},load));
  const bill=await get("open/costs/computer");
  assert.equal(bill.missing,0);
  assert.equal(bill.volunteers.browsers,1);
  assert.equal(bill.volunteers.recordings,1);
  assert.ok(bill.volunteers.ms>0 && bill.volunteers.ms<=6000);
  assert.equal(bill.volunteers.ms,bill.clips.ms);
  assert.equal(bill.clips.count,2);
  assert.equal(bill.stages.find(s=>s.stage==="planner").estimatedNanoUSD>=14200000,true);
  const net=bill.stages.find(s=>s.stage==="network");
  assert.equal(net.units.containerCalls,1);
  assert.equal(net.units.trainingClips,2);
  assert.equal(net.units.acceptedClips,network.sampleCounts.acceptedClips);
  assert.equal(net.units.rejectedClips,network.sampleCounts.rejectedClips);
  assert.equal(net.units.acceptedClips+net.units.rejectedClips,2);
  assert.ok(net.units.positiveExamples+net.units.negativeExamples>=2);
  assert.equal(net.units.classA,1);
  assert.equal(net.units.classB,2);
  assert.ok(net.units.readRows>=2 && net.units.writtenRows>=1);
  if (!process.env.TRAINER_TEST) assert.equal(net.units.fitMs,517);
  assert.equal(bill.models.length,2);
  const runReceipt=bill.runs.find(r=>r.parts.some(p=>p.build===network.id));
  assert.ok(runReceipt && !runReceipt.failed && !runReceipt.pending && !runReceipt.unpriced);
  assert.deepEqual(runReceipt.parts.filter(p=>p.build).map(p=>p.build),bill.models.map(m=>m.id).reverse());
  assert.equal(runReceipt.estimatedNanoUSD,runReceipt.parts.reduce((total,p)=>total+p.charge,0));
  assert.equal(runReceipt.method,bill.models[0].method);
  const decision=runReceipt.parts.find(p=>p.stage==="context").units;
  assert.equal(decision.planTrain,1);
  assert.equal(decision.planWait,0);
  assert.equal(decision.planRefresh,0);
  assert.equal(decision.linesAdded,1);
  assert.equal(decision.wakeExamples,1);
  assert.equal(decision.quietExamples,1);
  assert.doesNotMatch(JSON.stringify(runReceipt),/Look for short commands|coffee hot|"eject"/);
  assert.equal(bill.models[0].run,runReceipt.run);
  assert.equal(bill.models[0].missing,0);
  assert.equal((await get("open/costs/computer?runBefore=1")).runs.length,0);
  assert.ok(bill.models[0].measuredNanoUSD>bill.models[1].measuredNanoUSD);
  assert.deepEqual(bill.pack.volunteers,bill.volunteers);
  assert.equal(bill.pack.measuredNanoUSD,bill.measuredNanoUSD);
  assert.equal(bill.models[0].method,network.method);
  assert.equal(bill.models[0].id,network.id);
  const md=await mf.dispatchFetch(api+"open/methods/"+network.method+".md");
  assert.equal(md.status,200);
  assert.equal(await sha256(await md.arrayBuffer()),network.method);
  assert.doesNotMatch(JSON.stringify(bill),/do-not-echo|private-|\.iwr|mock-key|speaker_id|\.wav|"transcript"/);
  assert.ok(!JSON.stringify(bill).includes(receipt.receipt));
  const downloaded=await mf.dispatchFetch(app+network.url);
  assert.equal(downloaded.status,200);
  assert.equal(await sha256(await downloaded.arrayBuffer()),network.id);
  assert.deepEqual(network.inputs.map(s=>s.id).sort(),state.clips.map(c=>c.id));
  assert.ok(state.clips.every(c=>!c.excluded));
  const current=await get("phrases?words=computer");
  const expected={first:"short",returning:"trouble",afterMiss:"call",afterFalseWake:"contrast",focus:[seeds("computer")[0].id]};
  assert.deepEqual(current.practice,{computer:expected});
  const line=current.lines.find(p=>p.suggested);
  assert.equal(line.text,"Computer, is my coffee hot?");
  const live=await get("phrases?words=computer&play=1");
  assert.deepEqual(live.practice,current.practice);
  assert.deepEqual(live.lines.find(p=>p.id===line.id),line);
  assert.equal((await get("phrases?words=computer")).runs.computer.added,1);
  assert.equal(state.history.find(e=>e.kind==="agent.replied").added,1);
  for (let i=0;i<3;i++) await mf.dispatchFetch(api+"events/"+release,{method:"POST",headers,body:JSON.stringify(vote("computer",line))});
  assert.equal((await get("phrases?words=computer")).lines[0].misses,3);
  assert.ok((await get("owner/computer")).due>Date.now()+29*60000);
  const ask=await mf.dispatchFetch(api+"owner/computer/ask",{method:"POST",headers,body:JSON.stringify({message:"Private note 124. Check sample 1."})});
  assert.equal(ask.status,200);
  assert.equal(calls.length,2);
  assert.equal(jobs.length,1);
  const updated=await get("owner/computer");
  assert.ok(updated.history.some(e=>e.edits?.[0]?.id===updated.clips[0].id));
  assert.ok(updated.clips.every(c=>!c.excluded));
  assert.doesNotMatch(JSON.stringify(await get("owner/iterate")),/Private note 124/);
  assert.doesNotMatch(JSON.stringify(await get("phrases?words=computer")),/Private note|tell me the time|https:|wrong/);
  const publicBill=await get("open/costs/computer");
  assert.equal(publicBill.runs.length,1);
  assert.ok(publicBill.stages.some(s=>s.stage==="conversation"));
  assert.doesNotMatch(JSON.stringify(publicBill),/Private note|possible correction|sample 1|tell me the time|"eject"/);
  const publicLog=await get("open/costs/computer?log=1");
  assert.equal(publicLog.runs.length,1);
  const logged=publicLog.runs[0];
  assert.ok(logged.log.length>5);
  assert.deepEqual(logged.log.map(e=>[e.at,e.kind]),state.history.filter(e=>e.run===logged.run).map(e=>[e.at,e.kind]));
  const reply=logged.log.find(e=>e.kind==="agent.replied");
  assert.equal(reply.message,"Look for short commands.");
  assert.deepEqual(reply.practice,expected);
  assert.deepEqual((await get("phrases?words=computer")).practice.computer,expected,"private conversations cannot change public practice");
  assert.equal(reply.model,"gpt-6.3-astra");
  assert.equal(logged.log.find(e=>e.kind==="screening.finished").kept,2);
  assert.equal(logged.parts.find(p=>p.stage==="screening").units.modelInput,512);
  assert.equal(logged.parts.find(p=>p.stage==="planner").units.modelOutput,250);
  assert.doesNotMatch(JSON.stringify(publicLog),/Private note|possible correction|sample 1|tell me the time|do-not-echo|mock-key|"eject"|\.iwr|\.wav|pcm16|speaker_id|"transcript"/);
  const id=updated.clips[0].id;
  const edit=async(action,word="computer")=>mf.dispatchFetch(api+"owner/"+word+"/edit",{method:"POST",headers,body:JSON.stringify({id,action})});
  assert.equal((await edit("eject","jeeves")).status,403);
  assert.equal((await edit("eject","iterate")).status,400);
  assert.equal((await edit("eject")).status,200);
  assert.equal((await mf.dispatchFetch(app+updated.clips[0].url)).status,404);
  assert.equal((await mf.dispatchFetch(api+"owner/computer/"+id+".wav",{headers})).status,200);
  assert.equal((await get("owner/computer")).training.train,1);
  assert.equal((await mf.dispatchFetch(app+network.url)).status,200);
  assert.equal((await edit("restore")).status,200);
  assert.equal((await edit(updated.clips[0].label==="tp"?"fp":"fn")).status,200);
  assert.equal((await get("owner/computer")).training.train,2);
  assert.notEqual((await get("open/clips/computer")).clips[0].label,updated.clips[0].label);
  assert.equal((await edit("unknown")).status,400);
  assert.equal(calls.length,2);
});
