import { audioCheck } from "./readout.ts";
import { lesson } from "./public/js/lesson.js";
// Public log of scheduled work. The journal also holds private conversations,
// sample IDs, identities and errors. Do not serialize its rows or spread a body.
type Event={practice?:ReturnType<typeof lesson>,at:number,kind:string,model?:string,message?:string,action?:string,added?:number,
  version?:number,train?:number,validation?:number,pending?:number,build?:string,result?:string,kept?:number,trimmed?:number,discarded?:number,confirmed?:number,queued?:number};
type Receipt={run:number,day:number,parts:{stage:string,units:Record<string,number>}[]};
type Row={at:number,kind:string,body:string};
const modelName=(v:unknown)=>typeof v==="string" && /^gpt-6\.3-astra(?:-\d{4}-\d\d-\d\d)?$/.test(v) ? v : undefined;
const action=(s:string)=>["train_release","refresh","wait"].includes(s) ? s : undefined;
const count=(v:number)=>Number.isSafeInteger(v) && v>=0 ? v : undefined;

function event({at,kind,body}:Row):Event|undefined {
  const b=JSON.parse(body);
  switch (kind) {
    case "run.started": case "run.failed": case "trainer.started":
    case "trainer.failed": case "agent.failed": case "screening.failed":
    case "calibration.started": case "evaluation.started":
      return {at,kind};
    case "evaluation.finished":
      return {at,kind,train:count(b.train),validation:count(b.validation),pending:count(b.pending)};
    case "trainer.finished": {
      const build=typeof b.message==="string" && /^[a-f0-9]{64}$/.test(b.message) ? b.message : undefined;
      const result=["Already released","Needs public examples of both classes",audioCheck].includes(b.message) ? b.message : undefined;
      return {at,kind,build,result};
    }
    case "agent.requested": case "screening.started":
      return {at,kind,model:modelName(b.model),queued:count(b.queued)};
    case "run.finished": return {at,kind,action:action(b.action)};
    case "screening.finished": return {at,kind,model:modelName(b.model),kept:count(b.kept),
      trimmed:count(b.trimmed),discarded:count(b.discarded),confirmed:count(b.confirmed)};
    case "release.published": return {at,kind,version:count(b.version),train:count(b.train)};
    case "agent.replied": {
      // Only this aggregate-only turn can write public prose. Never publish a
      // provider error, audio response, scratchpad, edit, or owner response.
      const text=typeof b.message==="string" ? b.message.slice(0,12000) : "";
      const message=/https?:\/\/|@|sk-[a-z0-9_-]{12}|bearer\s|\.iwr\b|[a-z0-9_-]{40,}/i.test(text) ? undefined : text;
      return {at,kind,model:modelName(b.model),action:action(b.action),message,practice:lesson(b.practice),added:count(b.inserted ?? b.added/2)};
    }
  }
}

// The old journal predates billing. Align starts after that boundary with
// per-word context receipts (including private turns), checking date and source.
// New runs write the receipt number on every entry. Never infer a timestamp.
export function publicLogs(sql:SqlStorage,word:string,runs:Receipt[],lastPage:boolean) {
  const page=new Map(runs.map(r=>[r.run,r]));
  const logs=new Map<number,Event[]>(),earlier:Event[][]=[];
  const starts=sql.exec<{n:number,until:number,sequence:number,source:string,explicit:number|null,early:number}>(`
    WITH starts AS (
      SELECT n, lead(n,1,9007199254740991) OVER (ORDER BY n) AS until,
        json_extract(body,'$.source') AS source,json_extract(body,'$.run') AS explicit,
        n<=(SELECT lastEvent FROM cutoff) AS early FROM journal WHERE word=? AND kind='run.started'
    ), ranked AS (SELECT *,row_number() OVER (PARTITION BY early ORDER BY n) AS sequence FROM starts)
    SELECT * FROM ranked WHERE source='schedule' AND
      ((early=0 AND COALESCE(explicit,sequence) BETWEEN ? AND ?) OR (early=1 AND ?))
    ORDER BY n DESC LIMIT 80`,word,runs.at(-1)?.run || 0,runs[0]?.run || 0,Number(lastPage)).toArray();
  for (const {n,until,sequence,explicit,early} of starts) {
    const run=explicit ?? sequence, receipt=page.get(run);
    const rows=sql.exec<Row>(`SELECT at,kind,body FROM journal WHERE word=? AND n>=? AND n<?
      AND json_extract(body,'$.run') IS ? ORDER BY n LIMIT 100`,word,n,until,explicit).toArray();
    if (!rows.length || rows.length===100 || rows.some(e=>e.kind==="owner.asked")) continue;
    if (!early && (!receipt || Math.floor(rows[0].at/86400000)!==receipt.day ||
      receipt.parts.find(p=>p.stage==="context")?.units.workerRequests)) continue;
    const out:Event[]=[];
    for (const row of rows) {
      const value=event(row);
      if (value) out.push(value);
      if (row.kind==="run.finished" || row.kind==="run.failed") break;
    }
    if (early) earlier.push(out);
    else logs.set(run,out);
  }
  return {runs:runs.map(r=>({...r,log:logs.get(r.run)})),earlier};
}
