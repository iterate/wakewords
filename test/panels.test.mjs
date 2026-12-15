import { test } from "node:test";
import assert from "node:assert/strict";
import { testWorker } from "./lib/worker.mjs";
import { gameWords } from "./lib/roster.mjs";
import { select as sql } from "../mind/metrics.ts";
import { reviewRows } from "../web/insights.ts";
import { snippet,selectionOf } from "../web/public/js/panels.js";

test("Canvas panels expose only the public catalog, never raw sessions or a query runner",async t=>{
  const mf=await testWorker();
  t.after(()=>mf.dispose());
  const read=(key,options)=>mf.dispatchFetch("https://wakewords.iterate.com/api/charts/"+key,options);
  const result=async key=>{
    const res=await read(key);
    assert.equal(res.status,200,key);
    const value=await res.json();
    assert.doesNotMatch(JSON.stringify(value),/session|private|speaker|donor|receipt|transcript|email|rawText|sourceId|promptId|\/secrets\//i);
    return value;
  };
  const all=await result("scores");
  assert.deepEqual(Object.keys(all.words),gameWords);
  const one=await result("scores?word=jeeves");
  assert.deepEqual(one.words,{jeeves:all.words.jeeves});
  const last=one.words.jeeves.at(-1);
  assert.ok(last.fpr>0 && last.fnr>0);
  assert.equal(last.score,100-(last.fpr+last.fnr)/2);
  const bill=await result("training?word=computer");
  assert.equal(bill.word,"computer");
  assert.ok(bill.series.History.length>1);
  assert.equal(bill.series.History.at(-1).score,all.words.computer.at(-1).score);
  assert.deepEqual((await result("feedback")).rows,[]);
  assert.deepEqual((await result("runs")).rows,[]);
  for(const path of ["owner","training?word=ok_computer","training?word=secret","__proto__","toString","scores?word=%27"])
    assert.equal((await read(path)).status,404,path);
  assert.equal((await read("runs",{method:"POST"})).status,405);
  for(const params of ["sql=select", "word=itty&word=alfred", "context=private"])
    assert.equal((await read("scores?"+params)).status,400);
  assert.equal(selectionOf("scores","whatever"),null);
  assert.equal(selectionOf("training").word,gameWords[0]);
  assert.match(snippet("scores",""),/cd\("\/wakewords"\).*widget\("scores"\)/);
  assert.throws(()=>sql("scores","x"));
});

test("Canvas installation respects existing views, manually closed widgets and layout",async()=>{
  const {board}=await import("../tools/board.mjs");
  const history=[],processors=[],widgets={},shapes=[];
  let revision="";
  const page={
    processors:{
      list:async()=>processors,
      enable:async(name,config)=>processors.push({name,config}),
    },
    readEvents:async(after,limit,options)=>({events:options?
      history.filter(e=>options.types.includes(e.type)).reverse().slice(0,limit):history.slice(after,after+limit)}),
    append:async event=>{
      history.push(event);
      const {key}=event.payload;
      if(!key) return;
      if(!widgets[key]) shapes.push({props:{view:key}});
      widgets[key]={open:true,shown:history.length};
    },
    facets:{get:()=>({
      shapes:async()=>shapes,liveSnapshot:async()=>({state:{widgets}}),
      widget:async name=>({type:"events.iterate.com/agent-ui/widget-shown",
        payload:{key:name,place:"center",html:"<main>"+name+(name==="scores"||name==="feedback"?revision:"")+"</main>"}}),
    })},
  };
  const frame={name:"frame",consumes:["widget"],personAppends:["widget"],hostedFacet:{
    className:"FrameFacet",mainModule:"stdlib/frame-facet.ts",shared:true,source:["itx",["cd","/"],"config"]}};
  const root={
    contexts:{list:async()=>[{path:"/wakewords",metadata:{title:"Mine",icon:"test"}}]},
    cd:path=>path==="/home"?{processors:{list:async()=>[frame]}}:page,
  };
  assert.deepEqual((await board(root)).changed,["scores","feedback","training","runs"]);
  assert.equal(history.length,5);
  assert.equal(processors.length,2);
  assert.equal(processors[0].config.shared,true);
  widgets.feedback.open=false;
  assert.deepEqual(await board(root),{changed:[]});
  assert.equal(history.length,5);
  revision=" v2";
  assert.deepEqual(await board(root),{changed:["scores"]});
  assert.ok(!Object.hasOwn(history.at(-1).payload,"place"));
  revision="";
  assert.deepEqual(await board(root),{changed:["scores"]});
  assert.equal(history.at(-1).payload.html,history[1].payload.html);
  assert.notEqual(history.at(-1).idempotencyKey,history[1].idempotencyKey);
  assert.ok(!Object.hasOwn(history.at(-1).payload,"place"));
  assert.deepEqual((await board(root)).changed,[]);
  assert.equal(widgets.feedback.open,false);
  await page.append({type:"events.iterate.com/view/cleared",payload:{}});
  assert.deepEqual(await board(root),{preserved:true});
  assert.equal(history.length,8);
});

test("A calibration and a skipped fit are not a new set of network weights",()=>{
  const events=[
    [{kind:"release.published",version:1},{kind:"trainer.finished",result:"Already released"}],
    [{kind:"trainer.finished",build:"f".repeat(64)}],
    [{kind:"agent.replied",added:5}],
  ];
  const data=events.map((log,run)=>({run,log,parts:[]}));
  assert.deepEqual(reviewRows(data,data).map(r=>[r.released,r.calibrated]),[[false,true],[true,false],[false,false]]);
});

test("100 concurrent readers see a vote exactly once, then its correction",async t=>{
  const mf=await testWorker();
  t.after(()=>mf.dispose());
  const api="https://wakewords.iterate.com/api/";
  const {release}=await (await mf.dispatchFetch(api+"progress")).json();
  const test={id:crypto.randomUUID(),round:crypto.randomUUID(),word:"computer",target:"computer",mode:"mix",
    source:"quick",variant:"default",day:Math.floor(Date.now()/86400000)};
  async function read(n) {
    const res=await mf.dispatchFetch(api+"charts/feedback"+(n%2?"?word=computer":""),{headers:{cookie:"reader="+n}});
    assert.equal(res.status,200);
    return (await res.json()).rows;
  }
  assert.deepEqual(await read(0),[]);
  for(const [revision,label] of ["tp","fp"].entries()) {
    const rate=await mf.dispatchFetch(api+"events/"+release,{method:"POST",
      headers:{"content-type":"application/json"},body:JSON.stringify({...test,revision,label})});
    assert.equal(rate.status,200);
    const sets=await Promise.all(Array.from({length:100},(_,i)=>read(i)));
    for(const rows of sets) {
      assert.equal(rows.length,1);
      assert.equal(rows[0][label],1);
      assert.equal(rows[0].tp+rows[0].fp,1);
    }
  }
});
