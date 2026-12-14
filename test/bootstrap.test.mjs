import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createHash} from "node:crypto";
import {gameWords} from "./lib/roster.mjs";
import {initial} from "../web/ledger.ts";
import {candidateWords,plainWords} from "../web/public/js/links.js";
import {candidateHistory} from "../web/public/js/candidates.js";
import {series,voiceCheck} from "../web/public/js/rates.js";
import {assemble,unpackSelection} from "../web/public/js/bundle.js";
import {testWorker} from "./lib/worker.mjs";

const dir="web/public/packs/bootstrap/";
const digest=bytes=>createHash("sha256").update(bytes).digest("hex");
const read=name=>JSON.parse(readFileSync(dir+name));
const release=initial("garple").release;

test("Every fitted detector has public numeric weights and the speech bill counts each call once",()=>{
  assert.deepEqual(plainWords,gameWords);
  const history=read(release+"-log.json"),speech=read(history.speech);
  assert.equal(history.release,release);
  assert.equal(history.electricityUsd,null);
  assert.equal(history.volunteerSeconds,0);
  assert.equal(speech.length,1051);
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
    assert.ok(a.units.geminiClips>0 && a.units.piperClips>0 && a.units.edgeClips>0);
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

test("Public word costs and agent decks include the new names without mixing benchmark series",async t=>{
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

test("The development decision pins every export before any held-out replay",()=>{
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

test("Held-out trials share one corpus and keep both Pibler readings",()=>{
  const {runs}=candidateHistory;
  assert.ok(runs.length>=3);
  assert.deepEqual(runs.map(r=>r.sha256),initial("garple").history.map(r=>r.sha256));
  assert.equal(runs.at(-1).sha256,release);
  for (const run of runs) {
    const report=read(run.sha256+".json");
    assert.equal(report.sha256,digest(readFileSync(dir+run.sha256+".ikww")));
    assert.equal(report.cohort,candidateHistory.cohort);
    assert.deepEqual(report.tests,candidateHistory.tests);
    assert.deepEqual(report.counts,run.counts);
    for (const mode of ["clean","room"]) {
      const pair=report.pronunciations.pibler;
      assert.equal(pair["PIE-bler"][mode].calls,pair["PIB-ler"][mode].calls);
      assert.ok(pair["PIB-ler"][mode].calls>0);
    }
  }
  const game=read(release+"-game-test.json");
  assert.deepEqual(game.listening,gameWords);
  assert.equal(game.cohort,candidateHistory.cohort);
  const starter=JSON.parse(readFileSync("packs/index.json")).packs.find(p=>p.id==="iterate-pack");
  const heads=unpackSelection(readFileSync("packs/"+starter.filename),starter.models,game.listening.slice(0,3));
  assert.equal(digest(assemble(heads).bytes),game.companion);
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
  assert.equal(voiceCheck(runs[0],"itty"),"");
});
