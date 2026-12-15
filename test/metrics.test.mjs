import { test } from "node:test";
import assert from "node:assert/strict";
import { Analytics, publish, select } from "../mind/metrics.ts";

// The binding is append-only. Simulate out-of-order ingestion and sampling.
const fixtures=()=>{
  const points=[],sql=[],kv=new Map();
  const binding={writeDataPoint:p=>points.push(p)};
  const write=async batch=>assert.equal(publish(binding,batch),true);
  const read=async query=>{
    sql.push(query);
    const latest=new Map();
    for (const {blobs,doubles} of points.slice().reverse()) {
      const key=blobs[3];
      if (!latest.has(key) || latest.get(key)[0]<doubles[0]) latest.set(key,doubles);
    }
    const after=query.match(/blob4 > '([^']+)'/)?.[1]||"";
    return {rows:[...latest.keys()].sort().filter(k=>k>after).slice(0,800).map(point=>({
      blob4:point,...Object.fromEntries(latest.get(point).slice(1).map((x,i)=>["n"+i,String(x)])),
    }))};
  };
  const store={get:k=>kv.get(k),put:(k,v)=>kv.set(k,v)};
  const start=(query=read)=>new Analytics(store,write,query);
  return {points,sql,kv,start,binding,read};
};
const key=r=>r.word;
test("Queries use the mind's metric layout and only declared measurements can leave the app",async()=>{
  const {points,sql,start,binding}=fixtures();
  const data=[{word:"computer",tp:9,tn:0,fp:3,fn:1,wake:7,privateNote:"secret prose",sample:"private-recordings/x"}];
  const table=start();
  const first=await table.read("feedback","catalog",data,key);
  assert.deepEqual(first,{source:"analytics",rows:data});
  assert.deepEqual(points[0].blobs,["wakewords.v1.feedback","/wakewords","catalog","computer"]);
  assert.deepEqual(points[0].doubles.slice(1),[9,0,3,1,7]);
  assert.match(sql[0],/argMax\(double2, double1\).*FROM metrics WHERE/s);
  assert.doesNotMatch(JSON.stringify({sql,points}),/secret|private|note|recording/i);
  for(const s of ["x' OR 1","'", "a/b","a b","a;","x-- drop"]) assert.throws(()=>select("days",s));
  for(const patch of [{scope:"x "},{scope:undefined},{chart:"x"},{points:[{key:"x",values:[0,NaN]}]},
    {points:[{key:"x",values:[0]}]},{points:[{key:"private/u",values:[1,2]}]}])
    assert.equal(publish(binding,{chart:"days",scope:"computer",at:42,points:[],...patch}),false);
  assert.equal(points.length,1);
});
test("A thousand simultaneous readers share one query. Corrections, expiry, and eviction preserve counts",async()=>{
  const {points,sql,start}=fixtures();
  const table=start(),rows=[{word:"computer",tp:4,fn:1},{word:"itty",fp:9}];
  const q=async(t,data)=>t.read("feedback","catalog",data,key);
  for(const {source} of await Promise.all(Array.from({length:1000},()=>q(table,rows)))) assert.equal(source,"analytics");
  assert.equal(sql.length,1);
  assert.equal(points.length,2);
  const correction=[{word:"computer",tp:3,fn:2},rows[1]];
  assert.deepEqual((await q(table,correction)).rows,correction);
  assert.equal(points.length,3);
  assert.equal(points[0].indexes[0],points[2].indexes[0]);
  assert.notEqual(points[0].indexes[0],points[1].indexes[0]);
  assert.deepEqual((await q(start(),correction)).rows,correction);
  assert.equal(points.length,3);
  assert.deepEqual((await q(table,[rows[1]])).rows,[rows[1]]);
  assert.equal(points.length,4);
  assert.ok(points.at(-1).doubles.slice(1).every(n=>n===-1));
});
test("Pinned and historical runs query a shared snapshot without publishing or deleting anything",async()=>{
  const {start,points,sql,kv}=fixtures(),table=start(),a={run:1,day:412},b={run:2,day:502};
  const read=(t,rows,mode)=>t.read("runs","clippy",rows,r=>String(r.run),mode);
  const current=await read(table,[b,a]);
  assert.equal(current.source,"analytics");
  const snapshot=structuredClone(kv);
  assert.deepEqual(await read(table,[a],"page"),{source:"analytics",rows:[a]});
  assert.equal(sql.length,1);
  const cold=start();
  await Promise.all([[a],[b],[]].map(async rows=>assert.deepEqual(await read(cold,rows,"page"),{source:"analytics",rows})));
  assert.equal(sql.length,2);
  const stale=[{...b,day:90}];
  assert.deepEqual(await read(cold,stale,"page"),{source:"projection",rows:stale});
  assert.deepEqual(kv,snapshot);
  assert.deepEqual(await read(cold,[b,a]),current);
  assert.equal(points.length,2);
});

test("A lost chart correction repairs just its missing row, once, after ingestion",async t=>{
  const {points,sql,start}=fixtures();
  let now=1700000000000;
  t.mock.method(Date,"now",()=>now);
  const day=r=>String(r.day);
  const a={day:11,measuredNanoUSD:100,ms:200},b={day:12,measuredNanoUSD:122,ms:300};
  const live=[a,{...b,measuredNanoUSD:170}];
  const read=(table,rows=live,mode="full")=>table.read("days","iterate",rows,day,mode);
  const initial=start();
  await read(initial,[a,b]);
  now+=100;
  await read(initial);
  const lost=points.pop();
  assert.equal(points.length,2);
  now+=55000;
  assert.deepEqual(await read(start()),{source:"projection",rows:live});
  now+=6000;
  assert.equal((await read(start(),[live[1]],"page")).source,"projection");
  assert.equal(points.length,2);
  const repairing=start(),queries=sql.length;
  const requests=Array.from({length:40},()=>read(repairing));
  for(const report of await Promise.all(requests)) assert.deepEqual(report,{source:"projection",rows:live});
  assert.equal(sql.length,queries+1);
  assert.equal(points.length,3);
  const [fix]=points.slice(-1);
  assert.deepEqual(fix.blobs,lost.blobs);
  assert.deepEqual(fix.doubles.slice(1),[170,300]);
  assert.ok(fix.doubles[0]>lost.doubles[0]);
  points.push(lost); // A later delivery of the same point must also be harmless.
  now+=6000;
  assert.deepEqual(await read(repairing),{source:"analytics",rows:live});
  assert.equal(points.length,4);
});

test("A truncated, inflated, missing or unavailable result cannot introduce a false record or zero",async()=>{
  const {start,read}=fixtures(),rows=[{word:"mom",tp:3}];
  for(const fn of [async()=>({rows:[]}),async()=>{throw Error("offline")},async s=>{
    const q=await read(s);
    q.rows[0].n0=500;
    return q;
  },async s=>{const q=await read(s);return {rows:q.rows.concat(q.rows)}}]){
    assert.deepEqual(await start(fn).read("feedback","catalog",rows,key),{source:"projection",rows});
  }
});
test("Wide panels page past the SQL row limit and write in bounded batches",async()=>{
  const {start,sql,points}=fixtures();
  const rows=Array.from({length:1050},(_,i)=>({word:"computer|"+i,tp:i}));
  assert.deepEqual(await start().read("feedback","catalog",rows,key),{source:"analytics",rows});
  assert.equal(sql.length,2);
  assert.equal(points.length,rows.length);
});

test("A missing SQL column is never interpreted as a measured zero",async()=>{
  const {start,read}=fixtures(),rows=[{word:"computer",fp:0}];
  for(const value of [null,false,""," ",undefined,"NaN"]) {
    const table=start(async s=>{
      const result=await read(s);
      result.rows[0].n2=value;
      return result;
    });
    assert.equal((await table.read("feedback","catalog",rows,key)).source,"projection");
  }
});
