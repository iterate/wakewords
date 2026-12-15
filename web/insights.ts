// Public chart inputs only. SQL gets numeric observations under public
// dimensions. Corrected votes, money, training eligibility and publication
// still have exact, transactional records in the processor.
import archive from "./public/packs/history.json" with {type:"json"};
import trial from "./public/packs/replay.json" with {type:"json"};
import starter from "./public/packs/solo/starter.json" with {type:"json"};
import names from "./public/packs/solo/names.json" with {type:"json"};
import friends from "./public/packs/solo/friends.json" with {type:"json"};
import { benchmarksByPack } from "./public/js/candidates.js";
import { cohorts } from "./public/js/cohorts.js";
import { balanced, errors, pooled } from "./public/js/rates.js";
import { tokenCounts } from "./public/js/run-log.js";
import { columns,type Analytics,type Source } from "../mind/metrics.ts";
import type { Ledger } from "./ledger.ts";
import type { publicLogs } from "./journal.ts";

export const release=archive.runs.at(-1)!.sha256;
const snapshot={...archive,benchmarksByPack};
type Model={sha256:string;counts:Record<string,number[]>};
const runs=(s:{runs:Model[];benchmarksByPack:{runs:Model[]}[]})=>[...s.runs,...s.benchmarksByPack.flatMap(g=>g.runs)];
const keys=columns.trials;
const tests=runs(snapshot).flatMap(r=>Object.entries(r.counts).map(([word,counts])=>({
  key:word+"|"+r.sha256,...Object.fromEntries(keys.map((k,i)=>[k,counts[i]])),
})));

export async function benchmarks(analytics?:Analytics) {
  const points=await analytics?.read("trials","catalog",tests,r=>r.key);
  if (points?.source!=="analytics") return {...snapshot,source:"archive"};
  const result=structuredClone(snapshot);
  let i=0;
  for(const run of runs(result)) for(const word of Object.keys(run.counts)) {
    const row=points.rows[i++] as Record<string,unknown>;
    run.counts[word]=keys.map(k=>Number(row[k]));
  }
  return {...result,source:"analytics"};
}

// The canvas needs a day and a word, never a device, room or variant.
// Pool trial counts before computing rates, including sparse zero counts.
export function dailyFeedback(rows:{day:number,word:string}[],words:string[]) {
  const sets=new Map<string,typeof rows>();
  for(const r of rows) {
    if(!words.includes(r.word)) continue;
    const key=r.day+"|"+r.word;
    const group=sets.get(key);
    if(group) group.push(r); else sets.set(key,[r]);
  }
  return Array.from(sets.values(),group=>({day:group[0].day,word:group[0].word,...pooled(group)}));
}

type Receipt=ReturnType<Ledger["report"]>;
type Log=ReturnType<typeof publicLogs>["runs"];
export function reviewRows(runs:Receipt["runs"],logs:Log) {
  return logs.flatMap(({run,log,parts},i)=>{
    if(!log?.length) return [];
    const last=log.at(-1)!;
    const {day,estimatedNanoUSD,pending,failed,unpriced}=runs[i];
    const tokens=tokenCounts(parts);
    return [{run,day,estimatedNanoUSD,pending,failed,unpriced,
      inputTokens:tokens?.input,outputTokens:tokens?.output,
      started:log[0].at,finished:["run.finished","run.failed"].includes(last.kind)?last.at:undefined,
      phrases:log.find(e=>e.kind==="agent.replied")?.added,
      model:log.find(e=>e.model)?.model,
      action:log.find(e=>e.kind==="agent.replied")?.action,
      released:log.some(e=>e.kind==="trainer.finished" && e.build),
      calibrated:log.some(e=>e.kind==="release.published")}];
  });
}

export function observations(data:Receipt,logs:Log) {
  const {practice,volunteers,clips,estimatedNanoUSD,measuredNanoUSD,fitMs}=data;
  const effort={estimatedNanoUSD,measuredNanoUSD,fitMs,prompts:practice.prompts,practiceMs:practice.ms,
    ...volunteers,train:clips.train,validation:clips.validation,test:clips.test,pending:clips.pending};
  const reviews=reviewRows(data.runs,logs);
  // Study and publication keep each protocol and validation cohort separate.
  const results=[...cohorts(data,snapshot,trial,[starter,names,friends])].flatMap(([group,points])=>
    points.map((p:any,i:number)=>({group,order:i,...p})));
  return {effort,reviews,results};
}

export async function charts(data:Receipt,logs:Log,analytics?:Analytics,mode:"full"|"page"="full") {
  const {word}=data,{effort,reviews,results}=observations(data,logs);
  const [a,b,c,d,e]=await Promise.all([
    analytics?.read("results",word,results,p=>[p.group.replace(" · ","|"),p.id,p.order].join("|"),mode),
    analytics?.read("days",word,data.days,d=>String(d.day),mode),
    analytics?.read("runs",word,reviews,r=>String(r.run),mode),
    analytics?.read("effort",word,[effort],()=>"total",mode),
    analytics?.read("stages",word,data.stages,r=>r.stage+"|"+r.tariff,mode),
  ]);
  const series:Record<string,any[]>={};
  for(const {group,order,...p} of a?.rows??results)
    (series[group]??=[]).push({...p,...errors(p),score:balanced(p)});
  const source:Source=[a,b,c,d,e].every(s=>s?.source==="analytics")?"analytics":"projection";
  return {source,series,days:b?.rows??data.days,reviews:c?.rows??reviews,effort:d?.rows[0]??effort,
    stages:e?.rows??data.stages};
}
