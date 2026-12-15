import { markdown,method } from "./generated/instructions.mjs";
import { Meter, planMeter } from "./meter.ts";
import { allocate,originalSpeech,prices,quote,tariff,type Units } from "./pricing.ts";
import type { Training } from "./dataset.ts";
import archive from "./initial-usage.json" with {type:"json"};
import { release } from "./insights.ts";
import bootstraps from "./bootstrap-usage.json" with {type:"json"};
import catalog from "./public/packs/index.json" with {type:"json"};

type Stage="context"|"conversation"|"screening"|"planner"|"calibration"|"network"|"evaluation"|"replay"|"feedback"|"synthesis"|"alignment"|"transcription"|"sandbox";
const day=()=>Math.floor(Date.now()/86400000);
const separate=new Set<Stage>(["synthesis","alignment","transcription","sandbox"]);
const asJSON=(value:string)=>JSON.parse(value);

// Aggregate only. The donor, recording key and private feature vectors stay
// inside SQLite. Merge overlapping windows within a take before summing.
export function resources(sql:SqlStorage,word:string) {
  const practice=sql.exec(`SELECT COUNT(*) AS prompts,COUNT(DISTINCT run) AS batches,
    COALESCE(SUM(ms),0) AS ms FROM effort WHERE word=?`,word).one();
  const clips=sql.exec(`WITH windows AS (
      SELECT donor,fold,state,waiting AS pending,json_extract(body,'$.key') AS take,
        json_extract(body,'$.start') AS lo,json_extract(body,'$.end') AS hi
      FROM reviewed WHERE word=? AND blocked=0
    ), spans AS (
      SELECT *,MAX(hi) OVER (PARTITION BY take ORDER BY lo,hi,fold
        ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS previous FROM windows
    )
    SELECT COUNT(*) AS count,COUNT(DISTINCT donor) AS browsers,
      COALESCE(ROUND(SUM(MAX(0,hi-MAX(lo,COALESCE(previous,0))))),0) AS ms,
      COUNT(*) FILTER(WHERE pending=1) AS pending,
      COUNT(*) FILTER(WHERE state='queued') AS queued,
      COUNT(*) FILTER(WHERE fold='train' AND pending=0) AS train,
      COUNT(*) FILTER(WHERE fold='validation' AND pending=0) AS validation,
      COUNT(*) FILTER(WHERE fold='test') AS test FROM spans`,word).one();
  const volunteers=sql.exec(`SELECT COUNT(DISTINCT donor) AS browsers,COUNT(*) AS recordings,
    COALESCE(SUM(ms),0) AS ms FROM labor WHERE word=?`,word).one();
  return {practice,clips,volunteers};
}

// The shared activity stream predates the second pack. Keep its ID stable.
// A synthetic checkpoint and its receipt are anchored to their own file.
const currentBootstraps=Object.entries(bootstraps).filter(([id,b])=>catalog.packs.some(p=>p.id===id && p.sha256===b.release));
export function initial(word:string) {
  for (const [,bootstrap] of currentBootstraps) {
    const units=Object.entries(bootstrap.banks).find(([id])=>id===word)?.[1];
    if (!units) continue;
    const names=Object.keys(bootstrap.banks);
    const fits=bootstrap.fits.filter(f=>f.words.includes(word));
    return {family:"names",release:bootstrap.release,heads:names.length,units,fits,speakers:bootstrap.speakers,
      comparison:"comparison" in bootstrap ? bootstrap.comparison : undefined,
      estimatedNanoUSD:units.estimatedNanoUSD,
      history:bootstrap.captures.map(({model,at,sha256,paid})=>({model,at,sha256,estimatedNanoUSD:(paid as Record<string,number>)[word],
        allocatedMs:Math.round(fits.filter(f=>f.at<=at).reduce((sum,f)=>sum+f.wallMs/f.heads,0))}))};
  }
  const units=archive.banks[word as keyof typeof archive.banks];
  if (archive.release!==release || !units) return null;
  const heads=Object.keys(archive.banks).length;
  // The new three-name experiment has a different dataset and no paid
  // speech. Keep it out of the original six-head history and cost curve.
  const lab=bootstraps.originals;
  const study=Object.hasOwn(lab.banks,word) ? {
    release:lab.release,fits:lab.fits,speakers:lab.speakers
  } : undefined;
  // All saved speech predates the first evaluation. A missing compute
  // price stays missing. Never allocate a new speech charge per checkpoint.
  return {heads,units,shared:archive.shared,...originalSpeech,estimatedNanoUSD:quote(units,originalSpeech.rates),fits:archive.fits,
    study,comparison:study ? lab.comparison : undefined,
    history:archive.captures.map(r=>({...r,allocatedMs:Math.round(archive.fits.filter(f=>f.at<=r.at)
      .reduce((sum,f)=>sum+f.wallMs,0)/heads)}))};
}

type Window={lo:number,hi:number,word:string};
type Event={type:string,id:string,tMs:number,promptId?:string,model?:string,windowStartMs?:number,windowEndMs?:number};

// A review can insert the first label after its prompt has ended. Collect
// the prompt boundaries first, then match only verified clip windows.
export function contributionTime(rows:Window[],events:Event[]) {
  const turns=new Map<string,{lo:number,hi:number}>(), windows:Window[]=[];
  const end=events.at(-1)!.tMs;
  for (const e of events) {
    if (e.type==="prompt.shown") turns.set(e.id,{lo:e.tMs,hi:end});
    if (e.type==="prompt.completed") turns.get(e.promptId!)!.hi=e.tMs;
  }
  for (const e of events) {
    if (!e.type.startsWith("feedback.")) continue;
    const row=rows.find(r=>r.word===e.model && r.lo===e.windowStartMs && r.hi===e.windowEndMs);
    if (row) windows.push(e.promptId ? {...turns.get(e.promptId)!,word:row.word} : row);
  }
  // Split each interval between the words it helps. A repeated label or
  // overlapping unscripted clip cannot earn the same millisecond twice.
  const time=new Map<string,number>();
  const times=[...new Set(windows.flatMap(f=>[f.lo,f.hi]))].sort((a,b)=>a-b);
  times.slice(1).forEach((hi,i)=>{
    const lo=times[i];
    const words=[...new Set(windows.filter(f=>f.lo<hi && f.hi>lo).map(f=>f.word))].sort();
    words.forEach((w,j)=>time.set(w,(time.get(w)||0)+allocate(hi-lo,words.length,j)));
  });
  return time;
}

// Count a browser and a recording once across the pack. Labor intervals
// and provider charges are already apportioned when written.
const groups=[Object.keys(archive.banks),...currentBootstraps.map(([,b])=>Object.keys(b.banks))];
function packTotals(sql:SqlStorage,word:string) {
  const members=groups.find(words=>words.includes(word));
  if (!members || !initial(word)) return null;
  const packSpeech=members.reduce((sum,w)=>sum+(initial(w)?.estimatedNanoUSD || 0),0);
  const words=JSON.stringify(members);
  const volunteers=sql.exec(`SELECT COUNT(DISTINCT donor) AS browsers,COUNT(DISTINCT take) AS recordings,
    COALESCE(SUM(ms),0) AS ms FROM labor WHERE word IN (SELECT value FROM json_each(?))`,words).one();
  const measuredNanoUSD=sql.exec<{cost:number}>(`SELECT COALESCE(SUM(nano),0) AS cost FROM expense
    WHERE extra=0 AND word IN (SELECT value FROM json_each(?))`,words).one().cost;
  return {words:members,volunteers,measuredNanoUSD,estimatedNanoUSD:measuredNanoUSD+packSpeech};
}

export class Ledger {
  private sql:SqlStorage;
  constructor(sql:SqlStorage) {
    this.sql=sql;
    sql.exec(`CREATE TABLE IF NOT EXISTS method_archive(id TEXT PRIMARY KEY,body TEXT);
      CREATE TABLE IF NOT EXISTS rate_archive(id TEXT PRIMARY KEY,body TEXT);
      CREATE TABLE IF NOT EXISTS expense(n INTEGER PRIMARY KEY,word TEXT,day INTEGER,stage TEXT,method TEXT,tariff TEXT,
        status TEXT,units TEXT,nano INTEGER,extra INTEGER,build TEXT,run INTEGER);
      CREATE INDEX IF NOT EXISTS cost_by_run ON expense(word,run,stage);
      CREATE INDEX IF NOT EXISTS cost_by_word ON expense(word,day);
      CREATE TABLE IF NOT EXISTS milestone(word TEXT,id TEXT,body TEXT,PRIMARY KEY(word,id));
      CREATE TABLE IF NOT EXISTS labor(take TEXT,word TEXT,donor TEXT,ms INTEGER,PRIMARY KEY(take,word));
      CREATE TABLE IF NOT EXISTS cutoff(id INTEGER PRIMARY KEY,firstDay INTEGER,lastEvent INTEGER);`);
    sql.exec("INSERT OR IGNORE INTO cutoff SELECT 1,?,COALESCE(MAX(n),0) FROM journal",day());
    sql.exec("INSERT OR IGNORE INTO method_archive VALUES(?,?)",method,markdown);
    sql.exec("INSERT OR IGNORE INTO rate_archive VALUES(?,?)",tariff,JSON.stringify(prices));
  }
  method(id:string) {
    return this.sql.exec<{body:string}>("SELECT body FROM method_archive WHERE id=?",id).toArray()[0]?.body;
  }

  // Count active prompt time once per submitted take, even after an edit,
  // retry or recovery. Never count time spent on a muted microphone.
  labor(key:string,header:Uint8Array) {
    const rows=this.sql.exec<{word:string,donor:string,lo:number,hi:number}>(`SELECT word,donor,
      json_extract(body,'$.start') AS lo,json_extract(body,'$.end') AS hi
      FROM sample WHERE json_extract(body,'$.key')=?`,key).toArray();
    if (!rows.length) return;
    let time;
    if (key.startsWith("clips/")) time=new Map([[rows[0].word,rows[0].hi-rows[0].lo]]);
    else {
      const boundary=header.indexOf(10);
      if (boundary<0) throw Error("Incomplete timeline");
      const {events}=JSON.parse(new TextDecoder().decode(header.subarray(0,boundary)));
      time=contributionTime(rows,events);
    }
    for (const word of new Set(rows.map(r=>r.word))) this.sql.exec(
      "INSERT OR IGNORE INTO labor VALUES(?,?,?,?)",key,word,rows[0].donor,time.get(word)||0);
  }

  // One bounded migration of already verified recordings. Read the event
  // prefix only. No extra copy or speaker identifiers leave the lab.
  async recover(bucket:R2Bucket) {
    const keys=this.sql.exec<{take:string}>(`SELECT DISTINCT json_extract(body,'$.key') AS take FROM sample s
      WHERE NOT EXISTS (SELECT 1 FROM labor WHERE take=json_extract(s.body,'$.key')) LIMIT 20`).toArray();
    for (const {take} of keys) {
      if (take.startsWith("clips/")) { this.labor(take,new Uint8Array()); continue; }
      if (!/^private-recordings\/v2\/[0-9a-f]{64}\.iwr$/.test(take)) continue;
      const object=await bucket.get(take,{range:{offset:0,length:520*1024}});
      if (object) this.labor(take,new Uint8Array(await object.arrayBuffer()));
    }
    return keys.length<20;
  }

  // Reconcile a legacy estimate only against its exact failed attempt.
  // The word log retains the settlement and the app log retains the correction.
  noteEstimate({word,run,started,inputTokens,outputTokens}:{word:string;run:number;started:number;inputTokens:number;outputTokens:number}) {
    const units=planMeter({estimated:true,inputTokens,outputTokens}).close();
    this.sql.exec(`UPDATE expense SET units=?,nano=? WHERE word=? AND run=? AND stage='planner' AND status='failed'
      AND json_extract(units,'$.unpriced')=1 AND json_extract(units,'$.modelCalls')=1
      AND json_extract(units,'$.modelInput')=? AND json_extract(units,'$.modelOutput')=?
      AND EXISTS (SELECT 1 FROM journal WHERE word=? AND kind='run.started' AND at=? AND json_extract(body,'$.run')=?)`,
      JSON.stringify(units),quote(units),word,run,inputTokens,outputTokens,word,started,run);
  }

  // Reserve the attempt before sending an expensive request. A killed
  // invocation leaves visible missing coverage, never a silent zero.
  begin(word:string,stage:Stage,run=0) {
    return this.sql.exec<{n:number}>(`INSERT INTO expense(word,day,stage,method,tariff,status,units,nano,extra,run)
      VALUES(?,?,?,?,?,'pending','{}',NULL,?,?) RETURNING n`,word,day(),stage,method,tariff,Number(separate.has(stage)),run).one().n;
  }

  finish(n:number,word:string,units:Units,failed:boolean,build="",run=0,nano=quote(units)) {
    const changed=this.sql.exec(`UPDATE expense SET word=?,units=?,status=?,nano=?,build=?
      WHERE n=? AND status='pending'`,word,JSON.stringify(units),failed?"failed":"done",nano,build,n);
    if (build && changed.rowsWritten) {
      const summary=this.summary(word,run);
      this.sql.exec("INSERT OR IGNORE INTO milestone VALUES(?,?,?)",word,build,
        JSON.stringify({method,tariff,run,...summary,...resources(this.sql,word),fit:units,fitNanoUSD:nano}));
    }
  }

  async measure<T>(word:string,stage:Stage,run:(meter:Meter)=>Promise<T>,base:Units={},parent?:Meter) {
    const bill=new Meter(), start=Date.now();
    // The context owns the work between stages. Concurrent requests
    // for this word cannot inherit the current run or its elapsed time.
    bill.run=stage==="context" ? this.sql.exec<{next:number}>(
      "SELECT COALESCE(MAX(run),0)+1 AS next FROM expense WHERE word=?",word).one().next : parent?.run || 0;
    bill.add(base);
    const n=this.begin(word,stage,bill.run);
    try {
      return await run(bill);
    } catch(error) {
      bill.failed=true;
      throw error;
    } finally {
      const u=bill.close();
      if (u.modelCalls && !u.responses) bill.add({unpriced:1});
      const elapsed=Date.now()-start;
      if (parent) parent.childMs+=elapsed;
      bill.add({objectMs:Math.max(0,elapsed-bill.childMs)});
      const words=bill.words.length ? [...new Set(bill.words)].sort() : [word];
      // Replaying a multi-word recording is one operation. Attribute each
      // unit once across the words, including the measured failed attempts.
      const total=quote(u);
      const share=Object.fromEntries(Object.entries(u).map(([key,x])=>[key,x/words.length]));
      words.forEach((w,i)=>this.finish(i ? this.begin(w,stage,bill.run) : n,w,share,bill.failed,
        bill.build,bill.run,allocate(total,words.length,i)));
    }
  }

  private summary(word:string,activeRun=0) {
    return this.sql.exec<{measuredNanoUSD:number;failed:number;missing:number;fitMs:number}>(
      `SELECT COALESCE(SUM(nano),0) AS measuredNanoUSD,
      COUNT(*) FILTER(WHERE status='failed') AS failed,
      COUNT(*) FILTER(WHERE status='pending' OR json_extract(units,'$.unpriced')>0) AS missing,
      COALESCE(SUM(json_extract(units,'$.fitMs')),0) AS fitMs
      FROM expense WHERE word=? AND extra=0 AND NOT (stage='context' AND run=?)`,word,activeRun).one();
  }

  // Only the local run number, day, public artifacts and accounting units
  // are exposed. In particular the request and conversation stay private.
  receipts(word:string,runBefore=0) {
    const page=this.sql.exec<{run:number,day:number,tariff:string,method:string,estimatedNanoUSD:number,
      pending:number,failed:number,unpriced:number,parts:string}>(`SELECT run,MIN(day) AS day,tariff,method,
        SUM(nano) AS estimatedNanoUSD, SUM(status='pending') AS pending,
        MAX(status='failed' OR COALESCE(json_extract(units,'$.runFailed'),0)>0) AS failed,
        COUNT(*) FILTER(WHERE json_extract(units,'$.unpriced')>0) AS unpriced,
        json_group_array(json_object('stage',stage,'charge',nano,'status',status,'units',json(units),
          'build',NULLIF(build,'')) ORDER BY n) AS parts
      FROM expense WHERE word=? AND run>0 AND run<? GROUP BY run ORDER BY run DESC LIMIT 41`,
      word,runBefore || Number.MAX_SAFE_INTEGER).toArray();
    return {runs:page.slice(0,40).map(({parts,...run})=>({...run,parts:asJSON(parts)})),
      runBefore:page.length>40 ? page[39].run : null};
  }
  report(word:string,training?:Training[string],before=0,runBefore=0) {
    const sql=this.sql;
    const stages=sql.exec<{stage:string;tariff:string}>(`SELECT stage,tariff,extra,COUNT(*) AS attempts,
      COUNT(*) FILTER(WHERE status='failed') AS failed, COUNT(*) FILTER(WHERE status='pending') AS pending,
      COUNT(*) FILTER(WHERE json_extract(units,'$.unpriced')>0) AS unpriced,
      SUM(nano) AS estimatedNanoUSD FROM expense WHERE word=? GROUP BY stage,tariff ORDER BY SUM(nano) DESC`,word).toArray();
    const units=sql.exec<{stage:string,tariff:string,k:string,v:number}>(`SELECT stage,tariff,j.key AS k,SUM(j.value) AS v
      FROM expense,json_each(expense.units) AS j WHERE word=? GROUP BY stage,tariff,j.key`,word).toArray();
    const history=sql.exec<{seq:number,body:string,model:string}>(`SELECT m.rowid AS seq,m.body,p.body AS model
      FROM milestone m JOIN publication p USING(word,id)
      WHERE m.word=? AND m.rowid<? ORDER BY m.rowid DESC LIMIT 101`,word,before || Number.MAX_SAFE_INTEGER).toArray();
    const models=history.slice(0,100).map(({model,body})=>{
      const {id,kind,created,train,version,metrics,validation,validationBrowsers,cohort}=asJSON(model);
      // Calibrations are all replayed on the current validation cohort.
      // Each neural net has its own fixed, explicitly published evaluation.
      const replay=training?.scores.find(s=>s.version===version);
      return {id,kind,created,train,version,...asJSON(body),replay,metrics,validation,validationBrowsers,cohort};
    });
    const cutoff=sql.exec("SELECT firstDay,lastEvent FROM cutoff").one();
    const earlier=sql.exec(`SELECT COUNT(*) AS calls FROM journal WHERE word=? AND n<=?
      AND kind IN ('agent.replied','agent.failed')`,word,cutoff.lastEvent).one().calls;
    const rates=Object.fromEntries(sql.exec<{id:string,body:string}>("SELECT * FROM rate_archive").toArray()
      .map(({id,body})=>[id,asJSON(body)]));
    const days=sql.exec(`WITH expense_days AS (SELECT day,SUM(nano) AS cost FROM expense WHERE word=? AND extra=0 GROUP BY day),
      practice_days AS (SELECT day,SUM(ms) AS ms FROM effort WHERE word=? GROUP BY day)
      SELECT day,cost AS measuredNanoUSD,ms FROM expense_days FULL JOIN practice_days USING(day) ORDER BY day DESC LIMIT 365`,word,word).toArray();
    const historyCosts=initial(word), totals=this.summary(word);
    const estimatedNanoUSD=Number(totals.measuredNanoUSD)+(historyCosts?.estimatedNanoUSD || 0);
    return {word,release,method,tariff,rates,meteredFromDay:cutoff.firstDay,earlierModelCalls:earlier,
      ...totals,estimatedNanoUSD,pack:packTotals(sql,word),...this.receipts(word,runBefore),...resources(sql,word),initial:historyCosts,days,
      stages:stages.map(s=>({...s,units:Object.fromEntries(units.filter(u=>u.stage===s.stage && u.tariff===s.tariff).map(u=>[u.k,u.v]))})),
      baseline:training?.baseline || null,models,before:history.length>100 ? history[99].seq : null};
  }
}
