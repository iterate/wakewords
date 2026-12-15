import { test } from "node:test";
import assert from "node:assert/strict";
import { liveQuery,reviewCounts } from "../web/public/js/live.js";

test("Separate owner checks from the agent queue without guessing on prior reports",()=>{
  assert.equal(reviewCounts({pending:10,queued:2}),"2 clips queued for Astra. 8 possible misses need owner review.");
  assert.equal(reviewCounts({pending:1,queued:0}),"1 possible miss needs owner review.");
  assert.equal(reviewCounts({pending:1,queued:1}),"1 clip queued for Astra.");
  assert.equal(reviewCounts({pending:1,queued:2}),"1 clip awaiting review.");
  assert.equal(reviewCounts({pending:1}),"1 clip awaiting review.");
  assert.equal(reviewCounts({pending:0,queued:0}),"");
});

function tab(t) {
  t.mock.timers.enable({apis:["setTimeout"]});
  const connections=[];
  class Stream {
    constructor(url) {
      assert.equal(url,"/api/progress/live");
      connections.push(this);
    }
    close() { this.closed=true; }
    push(data) { this.onmessage({data}); }
  }
  for (const [key,value] of Object.entries({window:new EventTarget(),document:new EventTarget(),EventSource:Stream})) {
    const old=Object.getOwnPropertyDescriptor(globalThis,key);
    Object.defineProperty(globalThis,key,{configurable:true,value});
    t.after(()=>old ? Object.defineProperty(globalThis,key,old) : Reflect.deleteProperty(globalThis,key));
  }
  const tick=async ms=>{t.mock.timers.tick(ms);await Promise.resolve();};
  return {connections,tick};
}

test("Only an open chart subscribes. The shared pulse costs no reads and detects a stalled stream",async t=>{
  const {connections,tick}=tab(t);
  const reads=[];
  const chart=liveQuery(["models","ratings"],changes=>reads.push(changes),{watch:false});
  await tick(90000);
  assert.deepEqual(connections,[]);
  chart.watch(true);
  const [first]=connections;
  first.onopen();
  for(let n=0;n<20;n++) {
    await tick(8000);
    first.push("pulse");
  }
  assert.deepEqual(reads,[["models","ratings"]]);
  first.push("models");
  first.push("models");
  await tick(500);
  assert.deepEqual(reads.at(-1),["models"]);
  await tick(30000);
  assert.ok(first.closed);
  assert.deepEqual(reads.at(-1),["models","ratings"]);
  await tick(35000);
  const second=connections[1];
  second.onopen();
  first.push("models");
  await tick(501);
  assert.equal(reads.length,4);
  second.push("ratings");
  chart.watch(false);
  await tick(120000);
  assert.ok(second.closed);
  assert.equal(connections.length,2);
  assert.equal(reads.length,4);
});

test("A connection stuck reconnecting, a hidden tab and a failed handshake retire the old stream",async t=>{
  const {connections,tick}=tab(t);
  let reads=0;
  const chart=liveQuery(["models"],()=>{reads++;});
  const [first]=connections;
  first.onopen();
  await tick(1);
  first.readyState=0;
  first.onerror();
  assert.ok(first.closed);
  assert.equal(reads,2);
  document.hidden=true;
  document.dispatchEvent(new Event("visibilitychange"));
  await tick(120000);
  assert.equal(connections.length,1);
  document.hidden=false;
  document.dispatchEvent(new Event("visibilitychange"));
  await tick(2400);
  assert.ok(connections[1].closed);
  assert.equal(reads,3);
  chart.pause(true);
  await tick(90000);
  assert.equal(connections.length,2);
  chart.pause(false);
  connections[2].onopen();
  assert.equal(reads,4);
  window.dispatchEvent(new Event("pagehide"));
  assert.ok(connections[2].closed);
  await tick(90000);
  assert.equal(connections.length,3);
});
