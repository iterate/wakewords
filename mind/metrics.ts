import { fnv1a32 } from "../web/public/js/cohort.js";

// The entire public measurement schema. A point is a full reading, never
// an increment. No participant, event ID, prompt or arbitrary JSON field.
export const columns={
  trials:["hit","near","mid","room","roomNear","roomMid"],
  feedback:["tp","tn","fp","fn","wake"],
  preferences:["wake","quiet"],
  results:["correct","signals","quiet","negatives","at","fit","usd","time"],
  days:["measuredNanoUSD","ms"],
  runs:["day","estimatedNanoUSD","pending","failed","unpriced","inputTokens","outputTokens","started","finished","phrases"],
  effort:["estimatedNanoUSD","measuredNanoUSD","fitMs","prompts","practiceMs","recordings","browsers","ms","train","validation","test","pending"],
  stages:["estimatedNanoUSD","attempts","pending","failed","unpriced"],
} as const;
export type Chart=keyof typeof columns;
export type Point={key:string; values:number[]};
export type Batch={chart:Chart; scope:string; at:number; points:Point[]};
const scopePattern=/^[a-z0-9_]{1,64}$/;
const publicKey=/^[a-zA-Z0-9_.|:-]{1,256}$/;
const metric=(chart:Chart)=>"wakewords.v1."+chart;
const path="/wakewords";
const width=180;
// The static site's only metrics capability is writing these names in
// its own namespace. The SQL reader stays in the mind.
export function publish(dataset:AnalyticsEngineDataset,batch:Batch) {
  const {chart,scope,at,points}=batch;
  if (typeof chart!=="string" || !Object.hasOwn(columns,chart) || typeof scope!=="string" || !scopePattern.test(scope) || !Number.isSafeInteger(at) || at<=0 ||
      !Array.isArray(points) || points.length>width || points.some(p=>!p || typeof p.key!=="string" ||
        !publicKey.test(p.key) || !Array.isArray(p.values) || p.values.length!==columns[chart].length ||
        p.values.some(n=>!Number.isFinite(n) || n< -1))) return false;
  for (const {key,values} of points) dataset.writeDataPoint({
    // Analytics Engine samples per index. Every independent trial or
    // bucket has its own stable stream across all revisions of that point.
    indexes:[metric(chart)+"/"+scope.slice(0,16)+"/"+fnv1a32(key).toString(16)],
    blobs:[metric(chart),path,scope,key], doubles:[at,...values],
  });
  return true;
}

// A retry, re-install or correction can never add to a denominator. The
// version is in the observation, independent of delivery order to Analytics.
export function select(chart:Chart,scope:string,after="") {
  if (!Object.hasOwn(columns,chart) || !scopePattern.test(scope) || (after && !publicKey.test(after)))
    throw Error("Unknown chart");
  return `SELECT blob4, ${columns[chart].map((_,i)=>`argMax(double${i+2}, double1) AS n${i}`).join(", ")}
FROM metrics WHERE blob1 = '${metric(chart)}' AND blob2 = '${path}' AND blob3 = '${scope}'${after ? ` AND blob4 > '${after}'` : ""}
GROUP BY blob4 ORDER BY blob4 LIMIT 800`;
}

type Reader=(sql:string)=>Promise<{rows:Record<string,unknown>[];notice?:string}>;
type RecordSet=Record<string,number[]>;
type Cache={status?:string;mark:string;expires:number;read:Promise<Map<string,number[]>>};
type Snapshot={at:number;renew:number;rows:RecordSet};
export type Source="analytics"|"projection";

// One read per changed table for the whole game. A slow, sampled or
// partially ingested query may never overwrite an authoritative receipt.
export class Analytics {
  private cache=new Map<string,Cache>();
  private kv:Pick<DurableObjectStorage["kv"],"get"|"put">;
  private write:(batch:Batch)=>Promise<void>;
  private query:Reader;
  constructor(kv:Analytics["kv"],write:Analytics["write"],query:Reader) {
    this.kv=kv;
    this.write=write;
    this.query=query;
  }

  status() {
    return Object.fromEntries([...this.cache].map(([key,entry])=>{
      const table=this.kv.get<Snapshot>(key);
      return [key,{stored:table && Object.keys(table.rows).length,source:entry.status||"reading"}];
    }));
  }
  async read<T extends object>(chart:Chart,scope:string,rows:T[],key:(row:T,index:number)=>string,mode:"full"|"page"="full") {
    const fields=columns[chart],id="series/"+metric(chart)+"/"+scope;
    const fallback={source:"projection" as Source,rows};
    const points:RecordSet=Object.fromEntries(rows.map((r,i)=>[key(r,i),fields.map(f=>
      Number((r as any)[f]??-1))]));
    // A link to an old run can read the same SQL result. A partial
    // result must never publish, expire or tombstone other runs.
    const mark=mode==="page" ? "" : JSON.stringify(points);
    if (Object.keys(points).length!==rows.length) return fallback;
    let held=this.cache.get(id);
    if (!held || (mark && held.mark!==mark) || held.expires<Date.now()) {
      // Serialize writes to the same chart even if a newer event arrives
      // while the binding is still acknowledging the previous batch.
      const read=mode==="page" ? this.queryRows(chart,scope) : this.refresh(chart,scope,id,points,held?.read);
      held={mark,expires:Date.now()+300000,read};
      this.cache.set(id,held);
    }
    try {
      const readings=await held.read;
      const result=rows.map((row,i)=>{
        const name=key(row,i),values=readings.get(name);
        if (!values || values.some((n,j)=>n!==points[name][j])) throw Error("Analytics pending");
        const copy={...row};
        fields.forEach((f,j)=>{if(values[j]!==-1) (copy as any)[f]=values[j];});
        return copy;
      });
      held.status="analytics";
      return {source:"analytics" as Source,rows:result};
    } catch (cause) {
      const message=cause instanceof Error ? cause.message : "";
      held.status=message==="Analytics pending" ? "pending" :
        message.startsWith("File service metrics failed") ? message : "query unavailable";
      held.expires=Math.min(held.expires,Date.now()+5000);
      return fallback;
    }
  }
  private async refresh(chart:Chart,scope:string,id:string,rows:RecordSet,previous?:Promise<unknown>) {
    await previous?.catch(()=>{});
    const old=this.kv.get<Snapshot>(id);
    const at=Math.max(Date.now(),(old?.at||0)+1),renew=!old || old.renew<=at;
    const points=Object.entries(rows).filter(([k,v])=>renew ||
      v.some((n,i)=>old.rows[k]?.[i]!==n)).map(([key,values])=>({key,values}));
    // Obsolete buckets (an edited vote, or an expired day) are tombstoned.
    if (old) for(const key of Object.keys(old.rows)) if(!Object.hasOwn(rows,key))
      points.push({key,values:columns[chart].map(()=>-1)});
    // A binding can acknowledge a write that never makes it into SQL.
    // Give normal ingestion a minute, then repair only stale readings.
    // Keep serving the ledger until a later query confirms the repair.
    let observed:Map<string,number[]>|undefined;
    if (!renew && !points.length && at-old.at>=60000 && Object.keys(rows).length) {
      observed=await this.queryRows(chart,scope);
      for(const [key,values] of Object.entries(rows)) {
        const prior=observed.get(key);
        if (values.some((n,i)=>prior?.[i]!==n)) points.push({key,values});
      }
    }
    if (points.length || renew) {
      for (let i=0;i<points.length;i+=width)
        await this.write({chart,scope,at,points:points.slice(i,i+width)});
      this.kv.put(id,{at,renew:renew?at+86400000:old.renew,rows});
    }
    return observed ?? (Object.keys(rows).length ? this.queryRows(chart,scope) : new Map<string,number[]>());
  }
  private async queryRows(chart:Chart,scope:string) {
    const result=new Map<string,number[]>();
    let after="";
    for (;;) {
      const page=await this.query(select(chart,scope,after));
      if(page.notice) throw Error("Analytics unavailable");
      for(const r of page.rows) {
        const tag=String(r.blob4);
        if (result.has(tag)) throw Error("Duplicate measurement");
        const values=columns[chart].map((_,i)=>{
          const raw=r["n"+i];
          if(typeof raw==="number" || typeof raw==="string" && raw.trim()) {
            const n=Number(raw);
            if(Number.isFinite(n)) return n;
          }
          throw Error("Incomplete measurement");
        });
        result.set(tag,values);
      }
      if(page.rows.length<800) break;
      const next=String(page.rows.at(-1)!.blob4);
      if(next<=after) throw Error("Unordered measurements");
      after=next;
    }
    return result;
  }
}
