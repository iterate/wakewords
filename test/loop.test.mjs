import {test} from "node:test";
import assert from "node:assert/strict";
import {advance, boot, started, effect, failed, keyFor, requested, review, settled, done, outcomes} from "../mind/loop.ts";
import {prompt, decision} from "../web/agent.ts";
import {testWorker} from "./lib/worker.mjs";
import {release} from "../web/insights.ts";

const job={word:"computer",kind:"schedule",id:"slot-77",run:9,started:10000};
const start={type:review,payload:job};
const event=(fact,index)=>({...fact,createdAt:new Date(job.started+index*100).toISOString(),offset:index+101});
const replay=log=>log.map(event).reduce(advance,null);

test("A word's log alone resumes every stage, with one stable key per effect",async()=>{
  const log=[start],stages=[],calls=[];
  const answer={text:"{}",status:"succeeded",usage:{inputTokens:300,outputTokens:52},
    providerItems:["must not forward"],thinking:"must not forward"};
  const invoke=async turn=>{
    calls.push(turn.step);
    if (turn.step==="evaluate") return {request:prompt(job.word,{samples:14},job.started)};
    if (turn.step==="decide") return {train:true,network:true};
    return {};
  };
  while(log.length<15) {
    const state=replay(log);
    if(!state) break;
    assert.deepEqual(replay(JSON.parse(JSON.stringify(log))),state);
    stages.push(state.step);
    assert.equal(advance(state,event(start,99)),state);
    assert.equal(advance(state,event({type:done,payload:{id:"other"}},99)),state);
    if (state.step==="waiting") {
      const payload={llmRequestOffset:state.input.offset,attempt:0,result:answer};
      assert.equal(advance(state,event({type:settled,payload:{...payload,llmRequestOffset:1}},99)),state);
      await assert.rejects(effect(state,invoke),/Waiting/);
      log.push({type:settled,payload});
      assert.equal(replay(log).input.usage.outputTokens,52);
      assert.doesNotMatch(JSON.stringify(replay(log)),/must not forward/);
      continue;
    }
    const next=await effect(state,invoke);
    assert.equal(next.idempotencyKey,keyFor(job,state.step));
    if(next.type===requested) {
      assert.equal(next.payload.model,"openai/gpt-6.3-astra");
      assert.equal(next.payload.native,false);
      assert.deepEqual(await effect(replay(log),invoke),next);
      assert.equal(advance(state,event({...next,idempotencyKey:"unrelated"},9)),state);
    }
    log.push(next);
  }
  assert.deepEqual(stages,["screen","evaluate","request","waiting","decide","calibrate","fit","finish"]);
  assert.deepEqual(calls,["screen","evaluate","decide","calibrate","fit","finish"]);
  assert.equal(replay(log),null);
  assert.equal(log.at(-1).type,done);
});

test("The planner uses the same scoped egress credential as screening",()=>{
  assert.equal(boot.payload.kind,"agent");
  const {openai}=boot.payload.config.llmProviders;
  assert.equal(openai.api,"openai-responses");
  assert.equal(openai.baseUrl,"https://api.openai.com/v1");
  assert.deepEqual(openai.headers,{authorization:'Bearer getSecret("/secrets/openai")'});
});

test("First installation can recover a pre-configuration request only before a provider attempt",async()=>{
  const reserved={type:outcomes.evaluate,payload:{id:job.id,result:{request:prompt(job.word,{samples:0},job.started)}}};
  const initial=[start,{type:outcomes.screen,payload:{id:job.id}},reserved];
  const noReplay=()=>{throw Error("must reuse existing evidence and reservation");};
  const request=await effect(replay(initial),noReplay);
  const log=[...initial,request],waiting=replay(log);
  const attempt={type:started,payload:{llmRequestOffset:waiting.input.offset}};
  assert.equal(waiting.step,"waiting");
  const initialBoot={...boot,idempotencyKey:"wakewords:planner-v1",payload:{kind:"agent",config:{}}};
  assert.deepEqual(replay([...log,boot]),waiting); // changing providers cannot replay requests
  assert.deepEqual(replay([...log,attempt,initialBoot]),replay([...log,attempt]));
  assert.deepEqual(replay([...log,attempt,boot]),replay([...log,attempt]));
  const first=[...log,initialBoot];
  const again=await effect(replay(first),noReplay);
  assert.equal(again.idempotencyKey,request.idempotencyKey+"/"+waiting.input.offset);
  assert.equal(again.payload.triggerOffset,waiting.input.offset);
  assert.equal(again.payload.model,request.payload.model);
  assert.deepEqual(await effect(replay(first),noReplay),again);
  const active=replay([...first,again]);
  assert.equal(active.step,"waiting");
  assert.deepEqual(replay([...first,again,boot,attempt]),active);
  const result={status:"succeeded",text:"{}"};
  const finish=offset=>({type:settled,payload:{llmRequestOffset:offset,result}});
  assert.deepEqual(replay([...first,again,finish(waiting.input.offset)]),active);
  assert.equal(replay([...first,again,finish(active.input.offset),boot]).step,"decide");
});

test("Failure ends the lease without exposing raw errors or resubmitting a paid request",async()=>{
  const broken=async()=>{throw Error("sensitive provider body");};
  const failure=await effect(replay([start]),broken);
  assert.deepEqual(failure,{type:failed,payload:{id:job.id,step:"screen"},idempotencyKey:keyFor(job,"screen")});
  const end=replay([start,failure]);
  assert.equal(end.step,"finish");
  assert.equal(end.input.failed,true);
  await assert.rejects(effect(end,broken),/sensitive/);
  const newer={type:review,payload:{...job,id:"slot-78",started:10001}};
  assert.equal(replay([start,failure,newer,failure,start]).job.id,"slot-78");
});

test("An owner's turn skips screening and generated instructions cannot run arbitrary tools",()=>{
  const own={type:review,payload:{...job,kind:"owner",id:"chat"}};
  assert.equal(replay([own]).step,"evaluate");
  assert.equal(replay([own,{type:outcomes.evaluate,payload:{id:"chat",result:{needsFit:false}}}]).step,"finish");
  assert.throws(()=>decision('{"action":"exec","command":"malformed"}'),/Invalid plan/);
});

test("100 first visits, proposals and ratings share a single app, and browsing queues no agent",async t=>{
  let calls=0;
  const mf=await testWorker({bindings:{OPENAI_API_KEY:"local-only"},outboundService:()=>{calls++;return new Response(null,{status:503});}});
  t.after(()=>mf.dispose());
  const api="https://wakewords.iterate.com/api/";
  for(let i=0;i<100;i++) {
    const view=await mf.dispatchFetch(api+"phrases?words=computer",{headers:{cookie:"anon="+i}});
    assert.equal(view.status,200);
    assert.deepEqual((await view.json()).runs,{computer:null});
  }
  const post=(path,body)=>mf.dispatchFetch(api+path,{method:"POST",headers:{
    "Content-Type":"application/json", Origin:"https://wakewords.iterate.com"},body:JSON.stringify(body)});
  assert.equal((await post("proposals",{word:"Squiggle"})).status,200);
  const value={id:crypto.randomUUID(),round:crypto.randomUUID(),label:"tp",word:"computer",target:"computer",
    revision:0,mode:"mix",source:"quick",variant:"subset",day:Math.floor(Date.now()/86400000)};
  for(const vote of [value,value,{...value,label:"fp"}]) {
    const response=await post("events/"+release,vote);
    assert.equal(response.status,vote.label==="fp"?409:200);
  }
  assert.equal(calls,0);
  assert.equal((await mf.listDurableObjectIds("WordLab")).length,1);
});
