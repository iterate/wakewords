// Exercise real HTTP streams against the isolated transport. Intentionally
// has no URL argument, remote services or production environment options.
import assert from "node:assert/strict";
import { testWorker } from "./lib/worker.mjs";
import catalog from "../web/public/packs/index.json" with {type:"json"};
import { plainWords } from "../web/public/js/links.js";

const viewers=1000, readers=[];
let external=0;
const local=await testWorker({outboundService:()=>{ external++; return new Response(null,{status:503}); }});
const times=values=> {
  const sorted=values.slice().sort((a,b)=>a-b);
  return {median:sorted[499],p95:sorted[949],max:sorted.at(-1)};
};
const clock=()=>Math.round(performance.now());
async function wave(label,work) {
  const start=clock(),ms=[];
  // Limit pending handshakes, never the number of streams held open.
  for(let first=0; first<viewers; first+=25) {
    await Promise.all(Array.from({length:25},async(_,i)=>{
      const at=clock();
      await work(first+i);
      ms.push(clock()-at);
    }));
  }
  console.log(label,{requests:ms.length,elapsed:clock()-start,ms:times(ms)});
}

try {
  const {hostname,origin}=await local.ready;
  assert.equal(hostname,"127.0.0.1");
  const get=async(path,i)=>{
    const r=await fetch(origin+path,{headers:{Cookie:"anonymous="+i},signal:AbortSignal.timeout(20000)});
    assert.equal(r.status,200);
    return r;
  };
  await wave("Cover",async i=>{
    const html=await (await get("/",i)).text();
    assert.ok(html.includes('id="play-intro"'));
  });
  for (const pack of catalog.packs.filter(p=>p.format==="IKWW2")) {
    const file=await (await get("/packs/"+pack.filename,0)).arrayBuffer();
    assert.equal(file.byteLength,pack.bytes);
  }
  assert.equal((await local.listDurableObjectIds("WordLab")).length,0);
  const {release}=await (await get("/api/progress",0)).json();
  const apps=await local.listDurableObjectIds("WordLab");
  assert.equal(apps.length,1);
  await wave("Live chart connection",async i=>{
    const r=await fetch(origin+"/api/progress/live",{signal:AbortSignal.timeout(120000),
      headers:{Accept:"text/event-stream",Origin:origin,Cookie:"anonymous="+i}});
    assert.equal(r.status,200);
    const reader=r.body.pipeThrough(new TextDecoderStream()).getReader();
    readers.push(reader);
    assert.equal((await reader.read()).value,": subscribed\n\n");
  });
  assert.equal(readers.length,viewers);
  const vote={id:crypto.randomUUID(),round:crypto.randomUUID(),label:"tp",word:"computer",target:"computer",
    revision:0,mode:"mix",source:"quick",variant:"subset",day:Math.floor(Date.now()/86400000)};
  async function notification(reader) {
    let buffer="";
    while(!buffer.includes("data: ratings\n\n")) {
      const {done,value}=await reader.read();
      assert.equal(done,false,"closed while all viewers should be connected");
      buffer+=value;
    }
    assert.match(buffer,/^(: keepalive\ndata: pulse\n\n)*data: ratings\n\n$/);
    return clock()-start;
  }
  const post=value=>fetch(origin+"/api/events/"+release,{method:"POST",headers:{"Content-Type":"application/json",Origin:origin},
    body:JSON.stringify(value),signal:AbortSignal.timeout(20000)});
  const start=clock();
  const [response,notified]=await Promise.all([
    post(vote),
    Promise.all(readers.map(notification)),
  ]);
  assert.equal(response.status,200);
  await response.text();
  console.log("One local vote",{connected:readers.length,notified:notified.length,ms:times(notified)});
  await wave("Live score refresh",async i=>{
    const text=await (await get("/api/progress",i)).text();
    assert.ok(!text.includes(vote.id) && !text.includes(vote.round));
    const {ratings}=JSON.parse(text);
    assert.equal(ratings.length,1);
    assert.equal(ratings[0].tp,1);
  });
  const deck="/api/phrases?words="+plainWords.join(",");
  const full=await (await get(deck,0)).text();
  const compact=await (await get(deck+"&play=1",0)).text();
  const lines=JSON.parse(full).lines.length;
  console.log("Deck bytes",{report:Buffer.byteLength(full),play:Buffer.byteLength(compact)});
  await wave("Play",async i=>{
    const data=await (await get(deck+"&play=1",i)).json();
    assert.equal(data.release,release);
    assert.equal(data.lines.length,lines);
  });
  // Close the first connection. The others should still get the end of
  // a burst even if the browser that first subscribed has gone away.
  await readers.shift().cancel();
  const counts=readers.map(()=>0);
  let closed=0;
  const watching=readers.map(async (reader,i)=>{
    let buffer="";
    for(;;) {
      const {done,value}=await reader.read();
      if(done) {closed++;return;}
      const frames=(buffer+value).split("\n\n");
      buffer=frames.pop();
      for(const frame of frames) {
        if(frame===": keepalive\ndata: pulse") continue;
        assert.equal(frame,"data: ratings");
        counts[i]++;
      }
    }
  });
  const begin=clock();
  await wave("Independent players",async()=>{
    const res=await post({...vote,id:crypto.randomUUID(),round:crypto.randomUUID()});
    assert.equal(res.status,200);
    await res.text();
  });
  const elapsed=clock()-begin;
  const settle=()=>new Promise(resolve=>setTimeout(resolve,650));
  await settle();
  console.log("Burst",{votes:viewers,elapsed,viewers:counts.length,min:Math.min(...counts),max:Math.max(...counts),closed});
  assert.equal(closed,0);
  assert.ok(counts.every(n=>n>0 && n<=Math.ceil(elapsed/250)+2));
  const prior=counts.slice();
  const correction=await post({...vote,revision:1,label:"fp"});
  assert.equal(correction.status,200);
  await correction.text();
  await settle();
  assert.ok(counts.every((n,i)=>n>prior[i]));
  assert.equal(closed,0);
  await wave("Chart after correction",async i=>{
    const {rows}=await (await get("/api/charts/feedback",i)).json();
    assert.equal(rows.length,1);
    assert.equal(rows[0].tp,viewers);
    assert.equal(rows[0].fp,1);
  });
  await Promise.all(readers.map(r=>r.cancel()));
  await Promise.all(watching);
  readers.length=0;
  assert.deepEqual(await local.listDurableObjectIds("WordLab"),apps);
  assert.equal(external,0);
  console.log("Local app instances",apps.length,"external calls",external);
} finally {
  await Promise.allSettled(readers.map(reader=>reader.cancel()));
  await local.dispose();
}
