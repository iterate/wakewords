import { test } from "node:test";
import assert from "node:assert/strict";
import { access as policy,narrow,budget } from "../web/access.ts";
import { testWorker } from "./lib/worker.mjs";
import { app,access,auth } from "./lib/identity.mjs";

const hash="0".repeat(64);
const speech=["/api/forge/tts","/api/forge/align","/api/transcribe"];
const controls=["/api/models/computer/train","/api/models/computer/promote","/api/models/computer/evaluate",
  "/api/owner/computer/edit","/api/owner/computer/ask","/api/owner/proposals",...speech];

test("Anonymous calls reach a fixed public interface only, even before a mind is loaded",async t=>{
  let calls=0;
  const mf=await testWorker({serviceBindings:{MIND:()=>{calls++;return Response.json({ok:true});}}});
  t.after(()=>mf.dispose());
  const send=(path,method="GET",headers={})=>mf.dispatchFetch(app+path,{method,headers:{Origin:app,...headers}});
  for(const path of ["/api/owner/me","/api/owner/computer","/api/owner/proposals","/api/container/health",
    "/api/owner/computer/"+hash+".wav"]) {
    const r=await send(path);
    assert.equal(r.status,401,path);
    assert.match(r.headers.get("Cache-Control"),/no-store/);
  }
  for(const path of controls) assert.equal((await send(path,"POST")).status,401,path);
  for(const path of ["/api/fetch","/api/contexts","/api/append","/api/query","/api/charts/other",
    "/api/sessions","/api/recordings/"+hash,"/api/progress/admin","/api/owner/computer/tools"])
    assert.equal((await send(path)).status,404,path);
  for (const [path,method] of [["/api/phrases","POST"],["/api/progress/live","POST"],["/api/charts/runs","PUT"],
    ["/api/proposals","GET"],["/api/recordings","GET"],["/api/owner/computer/edit","GET"]])
    assert.equal((await send(path,method)).status,405,path);
  assert.equal((await send("/api/events/"+hash,"POST",{Origin:"https://another.example"})).status,403);
  assert.equal((await mf.dispatchFetch(app+"/api/models/computer/clips",{method:"POST",body:"x".repeat(131073)})).status,413);
  for (const [endpoint,verb] of [["dashboard","GET"],["events","POST"],["ratings","POST"]])
    assert.equal((await send("/api/"+endpoint+"/"+hash,verb)).status,404);
  for (const phase of ["intro","film","game","models","audio","save"]) {
    const result=await send("/_fault/"+phase,"POST");
    assert.equal(result.status,204);
    assert.match(result.headers.get("Cache-Control"),/no-store/);
  }
  assert.equal((await send("/_fault/nope","POST")).status,404);
  assert.equal((await send("/_fault/film?data=other","POST")).status,404);
  assert.equal((await send("/_fault/film")).status,405);
  assert.equal((await send("/_fault/film","POST",{Origin:"https://other.example"})).status,403);
  assert.equal((await mf.dispatchFetch(app+"/_fault/film",{method:"POST",headers:{Origin:app},body:"test"})).status,400);
  assert.equal(calls,0);
  assert.equal((await send("/api/charts/runs")).status,200);
  assert.equal(calls,1);
  assert.deepEqual(await mf.listDurableObjectIds("WordLab"),[]);
});

test("Speech work requires a verified site owner, even for a member who owns a word",async t=>{
  let spent=0;
  const mf=await testWorker({bindings:{...access.bindings,OPENAI_API_KEY:"local-only"},outboundService:r=>{
    if (new URL(r.url).origin==="https://iterate.iterate.com") return access.outboundService(r);
    spent++;
    return new Response(null,{status:503});
  }});
  t.after(()=>mf.dispose());
  for(const path of speech) {
    for(const who of ["guest","wrong","other","operator"]) {
      const r=await mf.dispatchFetch(app+path,{method:"POST",headers:{origin:app,authorization:"Bearer "+who},body:"{}"});
      assert.equal(r.status,403,path);
    }
    assert.equal((await mf.dispatchFetch(app+path,{method:"POST",headers:{
      origin:"https://unrelated.example",cookie:"__Host-word-session=operator"}})).status,403);
  }
  assert.equal(spent,0);
  assert.equal((await (await mf.getR2Bucket("SESSIONS_R2")).list()).objects.length,0);
});

test("Public requests discard credentials and platform metadata. Owner requests keep just their proof",()=>{
  const headers={...auth,cookie:"a=1; __Host-word-session=word; __Host-word-login=login; unrelated=x",
    "CF-Connecting-IP":"192.0.2.1","X-Request-Note":"private","Accept":"application/json","Referer":app+"/"};
  for(const [path,names] of [["/api/open",["accept"]],["/api/owner/login",["accept","cookie"]],
      ["/api/owner/me",["accept","authorization","cookie"]]]) {
    const r=new Request(app+path,{headers}),scope=policy(r);
    const sent=narrow(r,scope);
    assert.deepEqual([...sent.headers.keys()].sort(),names);
    if (scope==="owner") assert.equal(sent.headers.get("cookie"),"__Host-word-session=word");
    if (scope==="login") assert.equal(sent.headers.get("cookie"),"__Host-word-login=login");
  }
});

test("Edge budgets cover anonymous activity without a visitor ID and before any paid work",async()=>{
  const calls=[];
  const limit=async options=>{calls.push(options);return {success:calls.length<=1};};
  const headers={"CF-Connecting-IP":"192.0.2.11"};
  const request=(more={})=>new Request(app+"/api/events/"+hash,{method:"POST",headers:{...headers,...more}});
  assert.equal(await budget(request(),"vote",{limit}),true);
  assert.equal(await budget(request({cookie:"another=1","X-Forwarded-For":"192.0.2.2"}),"vote",{limit}),false);
  assert.deepEqual(calls[0],calls[1]);
  assert.match(calls[0].key,/^vote\/[a-f0-9]{24}$/);
  await budget(request({"Content-Length":"524288"}),"upload",{limit});
  assert.equal(calls[2].delta,20);
  assert.notEqual(calls[0].key,calls[2].key);
});

test("A busy proposal inbox gets a retry delay at the edge and leaves chart reads alone",async t=>{
  const seen=[];
  const mf=await testWorker({
    ratelimits:{WAKE_LIMIT:{namespace_id:"586117394",simple:{limit:1200,period:60}}},
    serviceBindings:{MIND:request=>{
      seen.push(new URL(request.url).pathname);
      return Response.json({ok:true});
    }},
  });
  t.after(()=>mf.dispose());
  // Allow for the minute rolling over during the check.
  let reply;
  for(let i=0;i<13;i++) {
    reply=await mf.dispatchFetch(app+"/api/proposals",{method:"POST",
      headers:{Origin:app,"Content-Type":"application/json"},body:JSON.stringify({phrase:"test"})});
    if(reply.status===429) break;
    assert.equal(reply.status,200);
    await reply.body.cancel();
  }
  assert.equal(reply.status,429);
  assert.equal(reply.headers.get("Retry-After"),"60");
  assert.match(reply.headers.get("Cache-Control"),/no-store/);
  assert.ok(seen.length>=6 && seen.length<=12);
  assert.ok(seen.every(path=>path==="/api/proposals"));
  assert.equal((await mf.dispatchFetch(app+"/api/charts/runs")).status,200);
  assert.equal(seen.at(-1),"/api/charts/runs");
  assert.deepEqual(await mf.listDurableObjectIds("WordLab"),[]);
});
