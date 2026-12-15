import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createHash} from "node:crypto";
import {pins} from "../tools/replay-pins.mjs";
import {gameWords} from "./lib/roster.mjs";
import {initial} from "../web/ledger.ts";
import {plainWords} from "../web/public/js/links.js";
import {benchmarksByPack,candidates} from "../web/public/js/candidates.js";
import {cohorts,checks} from "../web/public/js/cohorts.js";
import {series,timed,voiceCheck} from "../web/public/js/rates.js";
import {assemble,unpackSelection} from "../web/public/js/bundle.js";
import {testWorker} from "./lib/worker.mjs";

const dir="web/public/packs/bootstrap/";
const digest=bytes=>createHash("sha256").update(bytes).digest("hex");
const read=name=>JSON.parse(readFileSync(dir+name));
const packs=JSON.parse(readFileSync("packs/index.json")).packs;
const companionWords=["computer","iterate","jeeves"];
const starter=packs.find(p=>p.id==="iterate-pack");
const heads=unpackSelection(readFileSync("packs/"+starter.filename),starter.models,companionWords);
const packHashes=[digest(assemble(heads).bytes)];
test("The three-name study publishes verified weights and preserves the six-name history",()=>{
  const original=JSON.parse(readFileSync("web/initial-usage.json"));
  const a=initial("iterate");
  assert.equal(a.heads,6);
  assert.deepEqual(a.fits,original.fits);
  assert.equal(initial("ok_iterate")?.study,undefined);
  assert.ok(a.study.fits.length>0);
  assert.equal(a.study.speakers.dev,84);
  assert.notEqual(a.study.release,packHashes[0]);
  const history=read(a.study.release+"-log.json");
  assert.deepEqual(history.comparison,a.comparison);
  assert.deepEqual(Object.keys(history.units),["computer","iterate","jeeves"]);
  assert.deepEqual(read(history.speech),[]);
  assert.doesNotMatch(JSON.stringify(history),/\/Users\/|\/tmp\/|\/home\/|api[_-]?key|"text"|"donor"/i);
  const fits=history.events.filter(e=>e.action==="train");
  assert.equal(fits.length,a.study.fits.length);
  for (const [i,r] of fits.entries()) {
    const start=Date.parse(r.start);
    assert.ok(r.slot.after<=start+999 && start<r.slot.until);
    if (i) assert.ok(r.slot.after>=fits[i-1].slot.next);
    assert.equal(r.slot.next-r.slot.until,1800000);
    if (r.success) assert.equal(digest(readFileSync(dir+r.weights+".npz")),r.weights);
  }
  const training=history.events.find(e=>e.action==="greetings" && e.run==="inside" && e.success).settings;
  assert.equal(training.pairs,4032);
  assert.equal(training.count,64512);
  assert.ok(training.longestMs.every(n=>n<=1920));
  assert.equal(Object.values(training.backgrounds).reduce((a,b)=>a+b,0)*2,training.count/4);
  const frozen=read(a.comparison.selection);
  for (const {sha256,scores,model,at} of a.comparison.models) {
    assert.ok(at<=Date.parse(frozen.frozenAt));
    assert.equal(digest(readFileSync(dir+sha256+".ikww")),sha256);
    const dev=read(sha256+"-dev.json");
    assert.equal(dev.name,model);
    for (const w of Object.keys(history.units)) {
      const rates=timed(dev.tests[w],dev.counts[w]);
      assert.equal(initial(w).study.release,a.study.release);
      for (const key of ["signals","negatives","correct","quiet"]) assert.equal(scores[w].dev[key],rates[key]);
    }
  }
  const charts=cohorts({word:"iterate",initial:a,models:[]});
  if (a.comparison.models.length>1) {
    for (const key of ["Development","Noise"]) {
      const points=charts.get(key);
      assert.equal(points.length,a.comparison.models.length);
      assert.ok(points.every(p=>p.title!=="Live" && p.usd===0 && p.fit>0));
    }
  }
});

for (const candidateHistory of benchmarksByPack) {
  const candidateWords=Object.keys(candidateHistory.tests);
  const id=candidates.find(c=>c.name===candidateWords[0]).pack;
  const release=packs.find(p=>p.id===id).sha256;
  const companions=[...packHashes],listening=[...companionWords,...candidateWords];
  companionWords.push(...candidateWords);
  packHashes.push(release);

  test(id+" · Every fitted detector has public numeric weights and the speech bill counts each call once",()=>{
    assert.deepEqual(plainWords,gameWords);
    const history=read(release+"-log.json"),speech=read(history.speech);
    assert.equal(history.release,release);
    assert.equal(history.electricityUsd,null);
    assert.equal(history.volunteerSeconds,0);
    if (id==="names") assert.equal(speech.length,1051);
    if (id==="tuckle") {
      assert.equal(history.captures[0].paid.tuckle,0);
      assert.equal(speech.length,100);
      assert.equal(new Set(speech.map(r=>r.voice)).size,20);
      assert.ok(speech.every(r=>r.split==="train"));
      assert.equal(new Set(speech.map(r=>r.accent)).size,15);
      assert.deepEqual(candidateWords,["tuckle"]);
      assert.ok(history.speakers.train>=850 && history.speakers.test>=119);
    } else assert.ok(speech.length>0);
    assert.doesNotMatch(JSON.stringify([speech,history]),/\/Users\/|\/tmp\/|\/home\/|api[_-]?key|"key"|"text"|"style"|"donor"|"transcript"|"audio":|@beelink/i);
    for (const entry of history.events) {
      assert.ok(Date.parse(entry.start)<=Date.parse(entry.end));
      assert.ok(entry.wallMs>=0);
      if (entry.action!=="train" || !entry.success) continue;
      assert.ok(entry.settings.epochs && entry.settings.seed);
      for (const [id,ext] of [[entry.weights,"npz"],[entry.pack,"ikww"]]) {
        if (ext==="ikww" && !id) continue;
        const data=readFileSync(dir+id+"."+ext);
        assert.equal(digest(data),id);
        assert.equal(data.subarray(0,2).toString(),ext==="ikww" ? "IK" : "PK");
      }
    }
    let spend=0;
    for (const word of candidateWords) {
      const a=initial(word),calls=speech.filter(c=>c.word===word);
      assert.equal(a.release,release);
      assert.equal(a.family,"names");
      assert.deepEqual(a.units,history.units[word]);
      assert.equal(a.units.geminiCalls,calls.length);
      assert.equal(a.units.geminiClips,calls.filter(c=>c.accepted).length);
      assert.ok(a.units.piperClips>0);
      if (id==="tuckle") {
        assert.equal(a.units.edgeClips,0);
        assert.equal(a.units.geminiClips,97);
        assert.equal(a.units.train,6800+a.units.geminiClips);
        assert.equal(a.estimatedNanoUSD,23086500);
        assert.equal(a.history[0].estimatedNanoUSD,0);
      } else assert.ok(a.units.geminiClips>0 && a.units.edgeClips>0);
      assert.ok(a.units.independent>0 && a.units.fixture>0);
      const total=calls.reduce((n,c)=>n+c.nanoUsd,0);
      assert.equal(a.units.inputTokens*500+a.units.audioTokens*9000,total);
      assert.equal(a.estimatedNanoUSD,total);
      for (const point of a.history) {
        assert.equal(point.estimatedNanoUSD,calls.filter(c=>Date.parse(c.end)<=point.at).reduce((n,c)=>n+c.nanoUsd,0));
        const fits=a.fits.filter(f=>f.at<=point.at);
        assert.ok(fits.length);
        assert.equal(point.allocatedMs,Math.round(fits.reduce((n,f)=>n+f.wallMs/f.heads,0)));
      }
      spend+=total;
    }
    assert.equal(spend,speech.reduce((n,c)=>n+c.nanoUsd,0));
  });

  test(id+" · Public word costs and agent decks include the new names without mixing benchmark series",async t=>{
    const mf=await testWorker();
    t.after(()=>mf.dispose());
    const root=(await mf.ready).origin;
    const get=async url=>{
      const r=await mf.dispatchFetch(root+url);
      assert.equal(r.status,200,url);
      return r.json();
    };
    const {lines}=await get("/api/phrases?words="+plainWords.join(","));
    const progress=await get("/api/progress");
    for (const word of candidateWords) {
      const bill=await get("/api/open/costs/"+word+"?log=1");
      assert.equal(bill.initial.release,release);
      assert.deepEqual([...bill.pack.words].sort(),[...candidateWords].sort());
      assert.equal(bill.estimatedNanoUSD,bill.measuredNanoUSD+initial(word).estimatedNanoUSD);
      assert.ok(lines.some(l=>l.word===word && l.kind==="positive"));
      assert.ok(lines.some(l=>l.word===word && l.kind==="negative"));
      assert.equal(series(progress,word).length,candidateHistory.runs.length);
    }
    assert.equal(series(progress,"computer").length,progress.runs.length);
  });

  test(id+" · The development decision pins every export before any held-out replay",()=>{
    const history=read(release+"-log.json");
    const choice=read(history.selection);
    assert.equal(choice.release,release);
    assert.ok(choice.models.length>=candidateHistory.runs.length);
    const seen=new Set(),eligible=[];
    const [first]=choice.models;
    for (const model of choice.models) {
      const {sha256}=model;
      assert.ok(!seen.has(sha256));seen.add(sha256);
      assert.equal(digest(readFileSync(dir+sha256+".ikww")),sha256);
      const standard=read(sha256+"-dev.json"),probe=read(sha256+"-stress.json");
      for (const report of [standard,probe]) {
        assert.equal(report.sha256,sha256);
        assert.equal(report.split,"dev");
        assert.equal(report.name,model.name);
      }
      assert.equal(standard.cohort,first.cohort);
      assert.equal(probe.cohort,first.stressCohort);
      assert.deepEqual(model.streams,first.streams);
      const hours=Object.values(model.streams).reduce((n,h)=>n+h,0);
      const events=Object.values(standard.streams).reduce((n,row)=>n+row.events,0);
      assert.equal(model.falseWakes,events);
      assert.equal(model.backgroundPerHour,events/hours);
      assert.ok(Math.abs(model.objective-(model.balanced*3+model.noisy)/4)<1e-10);
      if (model.backgroundPerHour<=.25) eligible.push(model);
    }
    eligible.sort((a,b)=>b.objective-a.objective || a.backgroundPerHour-b.backgroundPerHour);
    assert.equal(eligible[0].sha256,release);
    for(const item of history.events.filter(e=>e.action==="report" && choice.models.some(m=>m.name===e.run))){
      if(item.args.some(a=>["test","independent"].includes(a))) {
        assert.ok(Date.parse(item.start)>=Date.parse(choice.frozenAt));
        assert.ok(item.args.includes(choice.models.find(m=>m.name===item.run).sha256));
      }
    }
  });

  if (id==="tuckle") test("Follow-up experiments keep the original detector and compare identical inputs",()=>{
    const history=read(release+"-log.json");
    const original=read(history.selection),a=initial(id);
    assert.deepEqual(a.comparison,history.comparison);
    const {selection,selected,models}=a.comparison;
    const next=read(selection);
    assert.ok(Date.parse(next.frozenAt)>Date.parse(original.frozenAt));
    assert.deepEqual(original.models,next.models.slice(0,original.models.length));
    assert.equal(selected,next.release);
    assert.equal(models[0].sha256,release);
    assert.equal(models[0].paid.tuckle,0);
    assert.equal(models.at(-1).paid.tuckle,a.estimatedNanoUSD);
    const eligible=next.models.filter(r=>r.backgroundPerHour<=.25)
      .sort((a,b)=>b.objective-a.objective || a.backgroundPerHour-b.backgroundPerHour);
    assert.equal(eligible[0].sha256,selected);
    const charts=cohorts({word:id,initial:a,models:[]},candidateHistory);
    const reference=new Map();
    assert.ok(models.length>1);
    for (const [i,row] of models.entries()) {
      const {sha256,model,scores}=row;
      const decision=next.models[i];
      assert.equal(sha256,decision.sha256);
      assert.equal(digest(readFileSync(dir+sha256+".ikww")),sha256);
      const first=i ? (row.selection ? read(row.selection) : next) : original;
      assert.deepEqual(first.models[i],decision);
      assert.ok(row.at<=Date.parse(first.frozenAt));
      for (const [tag,stats] of Object.entries(scores.tuckle)) {
        const report=read(sha256+(tag==="test"?"":"-"+tag)+".json");
        assert.equal(report.name,model);
        assert.equal(report.sha256,sha256);
        const inputs=[report.cohort,report.tests,report.listening];
        if (!i) reference.set(tag,inputs);
        assert.deepEqual(inputs,reference.get(tag));
        if (tag==="stress") {
          const mic=report.microphones.snr_6.tuckle;
          assert.equal(stats.correct,mic.hit||0);
          assert.equal(stats.quiet,mic.reject||0);
          assert.equal(stats.negatives,(mic.reject||0)+(mic.false||0));
          assert.equal(stats.signals+stats.negatives,Object.values(mic).reduce((a,b)=>a+b,0));
        } else {
          const rates=timed(report.tests.tuckle,report.counts.tuckle);
          for(const k of ["signals","negatives","correct","quiet"]) assert.equal(stats[k],rates[k]);
        }
        if (!["dev","stress"].includes(tag)) {
          const log=history.events.find(e=>e.run===model && e.action==="report" && e.success &&
            e.args.includes(report.split) && e.args.includes("--game")===(tag==="game-test"));
          assert.ok(log.args.includes(sha256));
          assert.ok(Date.parse(log.start)>=Date.parse(first.frozenAt));
        }
      }
      for (const [group,{tag}] of Object.entries(checks)) {
        if (models.filter(m=>m.scores.tuckle[tag]).length<2) continue;
        const point=charts.get(group).find(p=>p.id===sha256);
        if (!scores.tuckle[tag]) { assert.equal(point,undefined);continue; }
        assert.equal(point.usd,row.paid.tuckle);
        assert.equal(point.fit,Math.round(a.fits.filter(f=>f.at<=row.at).reduce((n,f)=>n+f.wallMs/f.heads,0)));
        assert.equal(point.time,0);
        if (tag!=="test") assert.ok(Math.abs(point.score/100-decision[tag==="dev"?"balanced":"noisy"])<1e-10);
      }
    }
  });

  test(id+" · Held-out trials share one corpus and keep pronunciation coverage",()=>{
    const {runs}=candidateHistory;
    assert.ok(runs.length>=(id==="tuckle" ? 1 : 3));
    assert.deepEqual(runs.map(r=>r.sha256),initial(candidateWords[0]).history.map(r=>r.sha256));
    assert.equal(runs.at(-1).sha256,release);
    for (const run of runs) {
      const report=read(run.sha256+".json");
      assert.equal(report.sha256,digest(readFileSync(dir+run.sha256+".ikww")));
      assert.equal(report.cohort,candidateHistory.cohort);
      assert.deepEqual(report.tests,candidateHistory.tests);
      assert.deepEqual(report.counts,run.counts);
      if (candidateWords.includes("pibler")) for (const mode of ["clean","room"]) {
        const pair=report.pronunciations.pibler;
        assert.equal(pair["PIE-bler"][mode].calls,pair["PIB-ler"][mode].calls);
        assert.ok(pair["PIB-ler"][mode].calls>0);
      }
    }
    const game=read(release+"-game-test.json");
    assert.deepEqual(game.listening,listening);
    assert.equal(game.cohort,candidateHistory.cohort);
    assert.deepEqual(game.companions || [game.companion],companions);
    const other=read(release+"-independent.json");
    assert.equal(other.split,"independent");
    assert.notEqual(other.cohort,game.cohort);
    assert.equal(other.sha256,release);
    const current=runs.at(-1);
    assert.deepEqual(current.independent.counts,other.counts);
    assert.deepEqual(current.independent.tests,other.tests);
    assert.equal(current.independent.syntheticVoices,other.speakers);
    for (const word of candidateWords) {
      assert.ok(voiceCheck(current,word).includes(other.counts[word][0]+" of "+other.tests[word][0]+" calls"));
    }
    if (runs.length>1) assert.equal(voiceCheck(runs[0],candidateWords[0]),"");
  });
}
assert.deepEqual(companionWords,gameWords);

test("The single-detector replay pins the synthetic bank and every public release",()=>{
  const original=read("../replay.json");
  const index=read("../index.json");
  const solo=["starter","names","friends"].map(s=>read("../solo/"+s+".json"));
  const snapshot={...read("../history.json"),benchmarksByPack};
  for(const report of solo) {
    const group=index.packs.find(p=>p.sha256===report.reference);
    assert.ok(group);
    assert.equal(report.protocol,"one-detector-v1");
    const starter=group.id==="iterate-pack";
    const test=starter?snapshot:read(report.reference+".json");
    assert.equal(report.cohort,starter?original.pcm:test.cohort);
    for(const [word,ids] of Object.entries(report.words)) {
      const {live,tests,counts}=report.results[word];
      const file=index.models.find(m=>m.name===word);
      assert.equal(live,file.pack_sha256);
      assert.equal(digest(readFileSync("web/public"+new URL(file.pack_url).pathname)),live);
      assert.deepEqual(tests,test.tests[word]);
      if (starter) assert.deepEqual(counts[ids[0]],original.words[word].alone);
      assert.deepEqual(Object.keys(counts).sort(),[live,...ids].sort());
      for(const row of Object.values(counts)) {
        assert.equal(row.length,6);
        assert.ok(row.every((n,i)=>Number.isInteger(n) && n>=0 && n<=tests[i]));
      }
      const models=ids.map((id,i)=>({id,kind:"ikww1",run:i+1,fitMs:100+i,created:10+i,
        measuredNanoUSD:11+i,volunteers:{ms:1000+i}})).reverse();
      const data={word,initial:initial(word),release:original.reference,models};
      const compare=reports=>cohorts(data,snapshot,original,reports).get("Standalone");
      const rows=compare(solo);
      assert.deepEqual(rows.map(r=>r.id),[live,...ids]);
      for(const [i,r] of rows.entries()) {
        const stats=timed(tests,counts[r.id]);
        assert.equal(r.fpr,stats.fpr);
        assert.equal(r.fnr,stats.fnr);
        if (i>0) {
          assert.equal(r.usd,rows[0].usd+10+i);
          assert.equal(r.fit,rows[0].fit+99+i);
          assert.equal(r.time,999+i);
        }
      }
      assert.equal(compare([{...report,reference:"wrong"}]),undefined);
      models.unshift({...models[0],id:"f".repeat(64),run:1000});
      assert.deepEqual(compare(solo),rows);
    }
  }
});

test("Replay inputs preserve history across pages and add only new neural weights",async()=>{
  const old=read("../solo/starter.json"), fresh="b".repeat(64);
  const ledger=async path=>{
    const url=new URL(path), word=url.pathname.split("/").pop();
    assert.ok(Object.hasOwn(old.words,word));
    const past=old.words[word].map(id=>({kind:"ikww1",id})).reverse();
    return Response.json(url.search==="?before=9"?{word,models:past,before:null}:
      {word,models:[{kind:"calibration"},...(word==="computer"?[{id:fresh,kind:"ikww1"}]:[])],before:9});
  };
  const result=await pins("starter",ledger);
  assert.deepEqual(result,{...old,words:{...old.words,computer:[...old.words.computer,fresh]}});
  const empty=async path=>Response.json({word:new URL(path).pathname.split("/").pop(),models:[],before:null});
  await assert.rejects(pins("starter",empty),/history changed/);
  const stuck=async()=>Response.json({word:"computer",models:[],before:9});
  await assert.rejects(pins("starter",stuck));
  await assert.rejects(pins("computer",ledger),/game bank/);
});
