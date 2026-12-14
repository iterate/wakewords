import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { submitEvent } from "../web/activity.ts";
import { testWorker } from "./lib/worker.mjs";
import { compareSessions, report } from "../web/public/js/activity.js";

import history from "../web/public/packs/history.json" with {type:"json"};
const release = history.runs[0].sha256;
const origin = "https://test.local";
const api = origin + "/api/";
const today = Math.floor(Date.now() / 86400000);
const example = changes => ({
  id: randomUUID(), round: randomUUID(), day: today, revision: 0,
  source: "quick", mode: "words", variant: "default",
  word: "iterate", target: "iterate", label: "tp", ...changes,
});

test("Events accept the closed vocabulary only, keep IDs private and isolate releases", async t => {
  const mf = await testWorker();
  t.after(() => mf.dispose());
  const post = (body, headers = {}, pack = release) => mf.dispatchFetch(api + "events/" + pack, {
    method:"POST", body:JSON.stringify(body), headers:{ "Content-Type":"application/json", Origin:origin, ...headers },
  });
  const bucket = await mf.getR2Bucket("SESSIONS_R2");
  const fetch = (opts = {}, pack = release) => mf.dispatchFetch(api + "dashboard/" + pack, opts);
  assert.equal((await mf.dispatchFetch(api + "events/" + release)).status,405);
  assert.equal((await fetch({method:"POST"})).status,405);
  assert.equal((await post(example(),{Origin:"https://someone.else"})).status,403);
  assert.equal((await post(example(),{"Content-Type":"text/plain"})).status,400);
  for (const data of [null, "{}", 123, [], {}, ...[
    { audio: "x" }, { prompt: "private" }, { speaker_id: "private" }, { participant: "private" },
    { duration_ms: 1200 }, { model: "bad" }, { consent:false }, { transcript: "x".repeat(900) },
    { word:"constructor" }, { label:"skipped" }, { variant:"guess" }, { target:"unreleased" },
    { round:"person" }, { id:null }, { id:1 }, { revision:-1 }, { revision: 10000 },
    { revision:.5 }, { day:today-366 }, { day:today+2 }, { day:"yesterday" }, { mode:"text" },
    { source:"unknown" }, { target:undefined }, { label:"removed" },
  ].map(example)]) {
    assert.equal((await post(data)).status,400,JSON.stringify(data));
  }
  assert.equal((await bucket.list()).objects.length,0);
  const first = example({label:"wake"});
  const changed = { ...first, revision:1, label:"tp" };
  const late = { ...first, revision:2, label:"fp" };
  assert.equal((await post(changed)).status,200);
  assert.equal((await post(changed)).status,200);
  assert.equal((await post({ ...changed, label:"fn" })).status,409);
  assert.equal((await post(first)).status,200);
  assert.equal((await post(late)).status,200);
  const second = example({ round:first.round, word:"computer", label:"fn", target:null });
  assert.equal((await post(second)).status,200);
  assert.equal((await post({ ...second, label:"removed", revision:1 })).status,200);
  const other = example({ mode:"guided", source:"studio", label:"tn", variant:"subset", day:today-2 });
  await post(other);
  await post(example({ ...other, id:randomUUID(), word:"ok_jeeves", label:"tp" }));
  await post(example({ ...other, id:randomUUID(), word:"ok_jeeves", label:"tp" }));
  await post(example({ label:"wake" }));
  await post(example({ day:today-30 }));
  await post(example({ day:today+1 }));
  const res = await fetch();
  assert.equal(res.headers.get("cache-control"),"no-store");
  const result = await res.json();
  assert.equal(result.truncated,false);
  assert.equal(result.pack_sha256,release);
  assert.equal(result.today,today);
  assert.deepEqual(result.sessions, [
    { day:today, source:"quick", mode:"words", variant:"default", words:[{word:"iterate",fp:1}] },
    { day:today-2, source:"studio", mode:"guided", variant:"subset",
      words:[{word:"iterate",tn:1},{word:"ok_jeeves",tp:2}] },
  ]);
  assert.equal(result.rows.length,3);
  assert.equal(result.rows[0].target,"iterate");
  assert.deepEqual([result.rows[0].fp,result.rows[0].wake],[1,1]);
  assert.deepEqual((await (await fetch({headers:{"X-Exclude-Round":first.round}})).json()).sessions, result.sessions.slice(1));
  assert.equal((await fetch({headers:{"X-Exclude-Round":"nope"}})).status,400);
  assert.deepEqual((await (await fetch({}, history.runs[1].sha256)).json()).rows,[]);
  const store = await bucket.list({ include:["customMetadata"] });
  assert.equal(store.objects.length,11);
  for (const obj of store.objects) {
    assert.ok(obj.key.startsWith("activity/v1/" + release + "/"));
    assert.ok(![first.id, first.round, other.id, other.round].some(id => JSON.stringify(obj).includes(id)));
    const payload = await (await bucket.get(obj.key)).json();
    assert.deepEqual(Object.keys(payload).sort(),["day","label","mode","source","target","variant","word"]);
  }
  assert.doesNotMatch(JSON.stringify(result),/uuid|round|receipt|speaker|audio|private|updated|uploaded|revision/i);
});

test("A fresh lab restores committed votes and then updates without rescanning the log",async t=>{
  const mf=await testWorker();
  t.after(()=>mf.dispose());
  const bucket=await mf.getR2Bucket("SESSIONS_R2");
  const original=example({label:"wake"});
  const submit = async (input,withLab=true) => {
    const url = api+"events/"+release;
    const init = {method:"POST",body:JSON.stringify(input),headers:{"Content-Type":"application/json"}};
    const result = withLab ? await mf.dispatchFetch(url,init)
      : await submitEvent(new Request(url,{...init,headers:{...init.headers,"Content-Length":String(init.body.length)}}),bucket,release);
    assert.equal(result.status,200);
  };
  const view=async()=> (await mf.dispatchFetch(api+"dashboard/"+release)).json();
  await submit(original,false);
  await submit({...original,revision:2,label:"fp"},false);
  await submit(example({day:today-30}),false);
  const initial=await view();
  assert.equal(initial.rows.length,1);
  assert.equal(initial.rows[0].fp,1);
  assert.equal(initial.sessions.length,1);
  // Discard only the temporary fixture log. Both a new event and an
  // out-of-order revision must project from the restored state.
  for (const {key} of (await bucket.list()).objects) await bucket.delete(key);
  await submit({...original,revision:1,label:"tp"});
  await submit(example({word:"jeeves",target:"jeeves"}));
  const during=await view();
  assert.equal(during.sessions.length,2);
  assert.equal(during.rows.find(r=>r.word==="iterate").fp,1);
  await submit({...original,revision:3,label:"removed"});
  await submit(original);
  const after=await view();
  assert.equal(after.sessions.length,1);
  assert.deepEqual(after.sessions[0].words,[{word:"jeeves",tp:1}]);
});

test("An edit overtaking an unconfirmed detection keeps its own revision and one session token", async t => {
  let unblock;
  const started = new Promise(resolve => { unblock = resolve; });
  const posts = [];
  const round = randomUUID();
  const settings = { source:"quick", mode:"words", variant:"default" };
  const data = { ...settings, round, word:"computer", target:"computer" };
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    assert.equal(opts.referrerPolicy,"no-referrer");
    assert.equal(opts.credentials,"omit");
    assert.equal(opts.redirect,"error");
    if (opts.body) {
      assert.equal(opts.keepalive,true);
      assert.equal(url, "/api/events/" + release);
      posts.push(JSON.parse(opts.body));
      if (posts.length === 1) {
        await started;
        return new Response(null,{status:503});
      }
      return Response.json({ok:true});
    }
    assert.equal(url, "/api/dashboard/" + release);
    assert.equal(opts.headers["X-Exclude-Round"],round);
    return Response.json({ pack_sha256:release, sessions:[
      { ...settings,words:[{word:"computer",tp:3,fn:1},{word:"jeeves",fn:7}] },
      { ...settings,variant:"adjusted",words:[{word:"computer",fn:8}] },
      { ...settings,mode:"quiet",words:[{word:"computer",fp:4}] },
    ] });
  });
  globalThis.document = {querySelectorAll:()=>[]};
  t.after(() => { delete globalThis.document; });
  const token = report(release, null, { ...data, label:"wake" });
  const final = report(release, token, { ...data, label:"fp" });
  assert.equal(posts.length,2,"The verdict must start before the detection has been acknowledged");
  assert.equal(final.id,token.id);
  unblock();
  await new Promise(r => setImmediate(r));
  assert.equal(posts.length,2);
  assert.deepEqual(posts[1], { ...posts[0], label:"fp", revision:1 });
  const node = {};
  await compareSessions(node, release, round, settings, ["computer"], {tp:2,tn:1,fn:1,fp:1});
  assert.match(node.textContent,/This test · 3 of 5/);
  assert.match(node.textContent,/3 of 4 ratings/);
});

test("Sustained overload backs off the whole tab and recovers only the latest revisions",async t=>{
  t.mock.timers.enable({apis:["setTimeout"]});
  t.mock.method(Math,"random",()=>.4);
  const status={};
  globalThis.document={querySelectorAll:()=>[status]};
  t.after(()=>{delete globalThis.document;});
  let down=true, active=0, peak=0;
  const attempted=[],received=[];
  const settle=()=>new Promise(resolve=>setImmediate(resolve));
  t.mock.method(globalThis,"fetch",async(url,{body})=>{
    const event=JSON.parse(body);
    attempted.push(event);
    peak=Math.max(peak,++active);
    await Promise.resolve();
    active--;
    if(down) return new Response(null,{status:503,headers:{"Retry-After":"30"}});
    received.push(event);
    return Response.json({ok:true});
  });
  const data=example({word:"jeeves",target:"jeeves"});
  const first=report(release,null,{...data,label:"wake"});
  await settle();
  const final=report(release,first,{...data,label:"fp"});
  for(let n=0;n<19;n++) report(release,null,example());
  t.mock.timers.tick(29999);
  await settle();
  assert.equal(attempted.length,1);
  assert.match(status.textContent,/waiting/);
  for (let attempt=0;attempt<5;attempt++) {
    t.mock.timers.tick(80000);
    await settle();
    assert.equal(attempted.length,1+(attempt+1)*4);
  }
  down=false;
  t.mock.timers.tick(80000);
  await settle();
  assert.equal(received.length,20);
  assert.equal(new Set(received.map(event=>event.id)).size,20);
  assert.deepEqual(received.filter(e=>e.id===first.id).map(e=>[e.revision,e.label]),[[final.revision,"fp"]]);
  assert.equal(peak,4);
  assert.equal(status.textContent,"");
  t.mock.timers.tick(80000);
  await settle();
  assert.equal(received.length,20);
});
