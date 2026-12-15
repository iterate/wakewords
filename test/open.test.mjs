import assert from "node:assert/strict";
import {test} from "node:test";
import {setTimeout as pause} from "node:timers/promises";
import {mkdtemp,readFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import {testWorker} from "./lib/worker.mjs";
import {readWav} from "./lib/shipped-path.mjs";
import {snapshot} from "../tools/dataset.mjs";
import {reviewTime} from "../web/public/js/live.js";
import {extract} from "../tools/recordings.mjs";
import {encodePCM} from "../web/public/js/feedback.js";
import {clipConsent,publicClipConsent} from "../web/public/js/conditions.js";
import {app,access,auth} from "./lib/identity.mjs";
import {take} from "./lib/contribution.mjs";
import {labelledClips,clipWav,publicConsent,recordingType,sha256} from "../web/public/js/recording.js";

test("Only a member of this client with the word grant can act, and the code is bound to this browser",async t=>{
  const mf=await testWorker(access);
  t.after(()=>mf.dispose());
  const send=(path,headers,method="GET")=>mf.dispatchFetch(app+path,{method,headers,redirect:"manual"});
  assert.equal((await send("/api/owner/me")).status,401);
  for (const id of ["guest","wrong"]) assert.equal((await send("/api/owner/me",{authorization:"Bearer "+id})).status,403);
  const login=await send("/api/owner/login");
  assert.equal(login.status,303);
  const url=new URL(login.headers.get("location"));
  assert.equal(url.origin,"https://iterate.iterate.com");
  for(const [key,value] of Object.entries({client_id:app,redirect_uri:app+"/",resource:app,scope:"identity",code_challenge_method:"S256"}))
    assert.equal(url.searchParams.get(key),value);
  const path="/?code="+url.searchParams.get("code_challenge")+"&state="+url.searchParams.get("state");
  assert.match((await send(path)).headers.get("location"),/failed/);
  const cookie=login.headers.get("set-cookie").split(";")[0];
  const ok=await send(path,{cookie});
  assert.equal(ok.headers.get("location"),"/manage");
  assert.match(ok.headers.get("set-cookie"),/HttpOnly/);
  const privateCookie=ok.headers.get("set-cookie").match(/__Host-word-session=[^;]+/)[0];
  assert.deepEqual(await (await send("/api/owner/me",{cookie:privateCookie})).json(),{words:["computer","iterate"]});
  for (const path of ["/api/models/jeeves/train","/api/models/jeeves/evaluate","/api/models/jeeves/promote"]) {
    assert.equal((await send(path,auth,"POST")).status,403);
    assert.equal((await send(path,{cookie:privateCookie,origin:"https://foreign.example"},"POST")).status,403);
  }
  assert.equal((await send("/api/models/computer/train",{origin:app},"POST")).status,401);
});

test("Only the opted-in rated WAVs match preview and public weights never carry private manifests",async t=>{
  const mf=await testWorker({...access,fastClock:true});
  t.after(()=>mf.dispose());
  const get=(path,headers)=>mf.dispatchFetch(app+path,{headers});
  const list=async kind=>(await get("/api/open/"+kind+"/computer")).json();
  const post=async body=>{
    const r=await mf.dispatchFetch(app+"/api/recordings",{method:"POST",headers:{"Content-Type":recordingType},body});
    assert.equal(r.status,200);
    return (await r.json()).receipt;
  };
  const privateId=await post(await take("train",1));
  const body=await take("train",.91,publicConsent);
  const id=await post(body);
  assert.equal(await post(body),id);
  let clips,releases;
  for(let i=0;i<100;i++) {
    ({clips}=await list("clips"));
    ({releases}=await list("releases"));
    if (clips.length===2 && releases.length>=2) break;
    await pause(80);
  }
  assert.equal(clips.length,2);
  const status=async (receipt,origin=app)=>mf.dispatchFetch(app+"/api/contribution-status",{
    method:"POST",headers:{origin},body:receipt});
  assert.deepEqual(await (await status(id)).json(),{state:"complete",split:"train",verified:2,active:2,shared:2});
  assert.deepEqual(await (await status(privateId)).json(),{state:"complete",split:"train",verified:2,active:2,shared:0});
  assert.deepEqual(await (await status("f".repeat(64))).json(),{state:"unavailable"});
  assert.equal((await status(id,"https://example.org")).status,403);
  assert.equal((await status(id.slice(1))).status,400);
  const data=Buffer.from(body),line=data.indexOf(10);
  const header=JSON.parse(data.subarray(0,line));
  for (const {row,sound} of labelledClips(header.events,data.subarray(line+1))) {
    const clip=clips.find(c=>c.label===row.label);
    assert.equal(clip.split,"train");
    const file=await get(clip.url);
    assert.equal(file.status,200);
    assert.equal(file.headers.get("cache-control"),"no-store");
    assert.deepEqual(Buffer.from(await file.arrayBuffer()),Buffer.from(clipWav(sound)));
    const probe=await get(clip.url,{Range:"bytes=0-1"});
    assert.equal(probe.status,206);
    assert.equal(probe.headers.get("content-range"),"bytes 0-1/"+clipWav(sound).byteLength);
    assert.equal(await probe.text(),"RI");
    assert.deepEqual(Buffer.from(await (await get(clip.url,{Range:"bytes=-5"})).arrayBuffer()),Buffer.from(clipWav(sound)).subarray(-5));
    assert.equal((await get(clip.url,{Range:"bytes=90000-"})).status,416);
    assert.equal(await sha256(sound),clip.id);
    assert.equal((await get(clip.url.replace("computer","iterate"))).status,404);
  }
  assert.equal(releases.length,2);
  const tmp=await mkdtemp(path.join(tmpdir(),"wake-export-"));
  t.after(()=>rm(tmp,{recursive:true,force:true}));
  const dest=path.join(tmp,"snapshot"),fetcher=url=>mf.dispatchFetch(url);
  assert.equal(await snapshot("computer",dest,fetcher),2);
  assert.deepEqual(JSON.parse(await readFile(path.join(dest,"dataset.json"))).clips,clips);
  for (const {sound} of labelledClips(header.events,data.subarray(line+1))) {
    const file=path.join(dest,await sha256(sound)+".wav");
    assert.deepEqual(await readFile(file),Buffer.from(clipWav(sound)));
  }
  await assert.rejects(snapshot("computer",dest,fetcher),/EEXIST/);
  await assert.rejects(snapshot("computer",path.join(tmp,"bounded"),fetcher,1),/byte limit/);
  const checkpoint=await (await get(releases[0].url)).json();
  assert.equal(checkpoint.weights.length,5);
  assert.equal(checkpoint.examples.length,2);
  assert.equal(checkpoint.train,4);
  const text=JSON.stringify({clips,releases,checkpoint});
  for (const secret of [privateId,id,header.speaker_id,"do-not-echo","private-","group","speaker","session","participant","transcript"])
    assert.ok(!text.includes(secret),secret);
  for(const path of ["/api/open/networks/"+clips[0].id+".wav","/api/open/clips/computer/"+privateId+".wav",
    "/api/open/../private-recordings/v2/"+id+".iwr","/api/open/releases/computer/"+privateId+".json"])
    assert.equal((await get(path)).status,404);
});

test("A public campaign clip is reusable, and a private donation stays private",async t=>{
  const mf=await testWorker(access);
  t.after(()=>mf.dispose());
  const samples=readWav("test/fixtures/computer.wav").samples.slice(0,40000);
  const contribution={is_pos:true,label:"fn",client_id:"sample-1",speaker_id:"browser-secret",
    text:"do-not-echo",conditions:{accent:"gb"}};
  const send=async (consent,audio,word="test_campaign")=>{
    const reply=await mf.dispatchFetch(app+"/api/models/"+word+"/clips",{
      method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({...contribution,consent,pcm16_b64:encodePCM(audio)}),
    });
    assert.equal(reply.status,200);
    return (await reply.json()).id;
  };
  const old=await send(clipConsent,samples.slice(40));
  const report=()=>mf.dispatchFetch(app+"/api/open/costs/test_campaign");
  assert.equal((await report()).status,404);
  const id=await send(publicClipConsent,samples);
  assert.equal(await send(publicClipConsent,samples),id);
  let page;
  for(let i=0;i<80;i++) {
    page=await (await mf.dispatchFetch(app+"/api/open/clips/test_campaign")).json();
    if (page.clips.length) break;
    await pause(80);
  }
  assert.equal(page.clips.length,1);
  const [clip]=page.clips;
  assert.equal(clip.source,"standalone");
  const costs=await (await report()).json();
  assert.equal(costs.word,"test_campaign");
  assert.equal(costs.volunteers.ms,Math.round(samples.length/16));
  assert.equal(costs.initial,null);
  assert.equal(costs.pack,null);
  assert.doesNotMatch(JSON.stringify(costs),/do-not-echo|browser-secret|sample-1/);
  assert.equal(clip.id,await sha256(samples));
  assert.equal(clip.label,"fn");
  for (const key of [id,old,contribution.text,contribution.speaker_id,"accent"]) assert.ok(!JSON.stringify(page).includes(key));
  assert.deepEqual(Buffer.from(await (await mf.dispatchFetch(app+clip.url)).arrayBuffer()),Buffer.from(clipWav(samples)));
  assert.equal((await mf.dispatchFetch(app+"/api/open/clips/test_campaign/"+await sha256(samples.slice(40))+".wav")).status,404);
  // Two different recordings in the same browser are still one contributor.
  await send(publicClipConsent,samples.slice(16),"computer");
  await send(publicClipConsent,samples.slice(32),"jeeves");
  let pack;
  for(let i=0;i<80;i++) {
    const bill=await (await mf.dispatchFetch(app+"/api/open/costs/computer")).json();
    pack=bill.pack;
    if (pack.volunteers.recordings===2) break;
    await pause(80);
  }
  assert.deepEqual(pack.volunteers,{browsers:1,recordings:2,ms:samples.length/8-3});
});

test("An inferred miss needs a listener before fitting or scoring. A review preserves its audio and split",async t=>{
  const mf=await testWorker(access);
  t.after(()=>mf.dispose());
  const get=async path=>(await mf.dispatchFetch(app+"/api/"+path+"/computer",{headers:auth})).json();
  const submitted=[];
  for (const [i,split] of ["train","validation","test"].entries()) {
    const body=await take(split,.93-.03*i,publicConsent,true);
    const reply=await mf.dispatchFetch(app+"/api/recordings",{method:"POST",headers:{"Content-Type":recordingType},body});
    assert.equal(reply.status,200);
    submitted.push((await reply.json()).receipt);
  }
  for (let i=0;i<120;i++) {
    const record=await get("owner");
    if (record.training?.test===2 && record.clips.length===6) break;
    await pause(65);
  }
  const bucket=await mf.getR2Bucket("SESSIONS_R2");
  const file=await bucket.get("private-recordings/v2/"+submitted[0]+".iwr");
  const saved=await extract(Buffer.from(await file.arrayBuffer()),submitted[0]);
  assert.equal(saved.meta.moments.filter(m=>m.pending).length,1);
  assert.deepEqual(saved.clips.map(c=>c.label),["tp"]);
  const before=await get("owner"), list=await get("open/clips");
  assert.equal(before.training.train,1);
  assert.equal(before.training.validation,1);
  assert.equal(before.training.pending,2);
  const {training:publicState}=await (await mf.dispatchFetch(app+"/api/progress")).json();
  assert.equal(publicState.computer.pending,2);
  assert.equal(publicState.computer.queued,0);
  const waiting=(await get("open/costs")).clips;
  assert.equal(waiting.pending,2);
  assert.equal(waiting.queued,0);
  const gap=(await get("open/releases")).review;
  assert.equal(gap.signals,1);
  assert.equal(gap.negatives,0);
  assert.match(reviewTime(gap),/stay quiet/);
  assert.equal(before.training.version,0);
  assert.equal(before.training.signals,1);
  assert.equal(before.training.test,2);
  assert.equal(list.clips.length,6);
  const pending=list.clips.filter(c=>c.pending);
  assert.equal(pending.length,2);
  assert.ok(pending.every(c=>c.label==="fn" && !("method" in c) && c.split!=="test"));
  const training=pending.find(c=>c.split==="train"), validation=pending.find(c=>c.split==="validation");
  const edit=(clip,action,headers=auth)=>mf.dispatchFetch(app+"/api/owner/computer/edit",{
    method:"POST",headers:{...headers,"Content-Type":"application/json"},body:JSON.stringify({id:clip.id,action})});
  assert.equal((await edit(training,"fn",{origin:app})).status,401);
  assert.equal((await edit(training,"tp")).status,400);
  assert.equal((await edit(training,"eject")).status,200);
  assert.equal((await edit(training,"restore")).status,200);
  assert.equal((await get("owner")).training.pending,2);
  assert.equal((await edit(training,"tn")).status,200);
  assert.equal((await edit(validation,"fn")).status,200);
  const after=await get("owner");
  assert.equal(after.training.train,2);
  assert.equal(after.training.negatives,1);
  assert.equal(after.training.validation,2);
  assert.equal(after.training.test,2);
  assert.equal(after.training.pending,0);
  const reviewed=await get("open/clips");
  assert.deepEqual(reviewed.clips.map(c=>c.id),list.clips.map(c=>c.id));
  assert.ok(!reviewed.clips.some(c=>c.pending));
  assert.equal(reviewed.clips.find(c=>c.id===training.id).label,"tn");
  assert.equal(reviewed.clips.find(c=>c.id===validation.id).split,"validation");
  const costs=await get("open/costs");
  assert.equal(costs.clips.pending,0);
  assert.equal(costs.clips.train,2);
  for (const id of submitted) assert.ok(!JSON.stringify(reviewed).includes(id));
});

test("Readiness, missing classes and a scheduled review are distinct",()=>{
  assert.equal(reviewTime(null),"");
  assert.equal(reviewTime({signals:0,negatives:7}),"Training needs a confirmed wake.");
  assert.equal(reviewTime({signals:7,negatives:0}),"Training needs an example that should stay quiet.");
  assert.equal(reviewTime({needsFit:true}),"Ready for a new fit. No review queued.");
  assert.match(reviewTime({needsFit:true,at:Date.now()+900000}),/Next review around/);
  assert.match(reviewTime({at:100}),/due now/);
});
