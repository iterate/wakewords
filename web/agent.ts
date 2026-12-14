import { mixes,responses,lesson } from "./public/js/lesson.js";
import instructions from "./generated/instructions.mjs";
import { count,responseUsage } from "./meter.ts";
import { release } from "./insights.ts";

export const model="gpt-6.3-astra";
export const choice=(...values:string[])=>({type:"string",enum:values});
export const object=(properties:object)=>({type:"object",additionalProperties:false,properties,required:Object.keys(properties)});
export const array=(properties:object)=>({type:"array",items:object(properties)});
type Plan={
  practice:ReturnType<typeof lesson>;
  message:string; action:"train_release"|"refresh"|"wait"; effort:"light"|"standard";
  phrases:{kind:"positive"|"negative";body:string}[]; edits:{sample:number;action:string}[];
};
const schema=object({
  message:{type:"string"},action:choice("train_release","refresh","wait"),effort:choice("light","standard"),
  practice:object({first:choice(...mixes),returning:choice(...mixes),afterMiss:choice(...responses),
    afterFalseWake:choice(...responses),focus:{type:"array",items:{type:"string"}}}),
  phrases:array({kind:choice("positive","negative"),body:{type:"string"}}),
  edits:array({sample:{type:"integer"},action:choice("tp","fp","fn","tn","eject","restore")}),
});

// A scheduled turn gets only aggregate evidence. Private conversation can
// ask for a refresh but can never supply publishable text to the generator.
export async function plan(key:string,word:string,evidence:object,conversation?:object) {
  const policy=[instructions.word,instructions.train,conversation ?
    "Owner turn. Phrases must be empty. Request refresh to generate new lines in a separate public-data-only turn." :
    instructions.phrases+"\nScheduled turn. Edits must be empty."].join("\n");
  const request={
    model,store:false,reasoning:{effort:"low"},max_output_tokens:2300,
    instructions:policy,input:JSON.stringify({word,release,evidence,conversation}),
    text:{format:{type:"json_schema",name:"word_run",strict:true,schema}},
  };
  const {value,used}=await respond(key,request);
  const result=value as Plan;
  if (!Array.isArray(result.phrases) || !Array.isArray(result.edits) || typeof result.message!=="string") throw Error("Invalid reply");
  return {...result,model:used};
}

export async function respond(key:string,request:object) {
  count({modelCalls:1});
  const response=await fetch("https://api.openai.com/v1/responses",{
    method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+key},
    body:JSON.stringify(request),redirect:"manual",signal:AbortSignal.timeout(55000),
  });
  if (!response.ok) {
    const error=await response.json<any>().catch(()=>null);
    if (error?.usage) responseUsage(error);
    const code=String(error?.error?.code || "").replace(/[^a-z_]/g,"").slice(0,45);
    throw Error("Model HTTP "+response.status+" "+code);
  }
  const reply=await response.json<any>();
  responseUsage(reply);
  const text=reply.output?.flatMap((item:any)=>item.content || []).find((c:any)=>c.type==="output_text")?.text;
  if (reply.status!=="completed" || !text) throw Error("Model reply incomplete");
  return {value:JSON.parse(text),used:reply.model || model};
}

const halfHour=30*60*1000;
// The first six runs stored rowsWritten, which included one primary-key
// index write per line. New runs count returned IDs directly.
function lineCount({inserted,added,...event}:Record<string,any>) {
  return {...event,added:inserted ?? (added || 0)/2};
}
export type Run={word:string,kind:"schedule"|"owner",message?:string};
export class WordContexts {
  private sql:SqlStorage;
  private kv:DurableObjectStorage["kv"];
  constructor(store:DurableObjectStorage) {
    this.sql=store.sql; this.kv=store.kv;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS journal(
       n INTEGER PRIMARY KEY,word TEXT,at INTEGER,kind TEXT,body TEXT);
       CREATE INDEX IF NOT EXISTS word_events ON journal(word,n);
       CREATE TABLE IF NOT EXISTS agenda(word TEXT PRIMARY KEY,due INTEGER)`);
    // One clock for the entire detector pack, including retries and owner-
    // requested fits. Preserve the last claim when migrating six-hour queues.
    if (this.kv.get("next-run")==null) {
      const last=this.sql.exec<{at:number}>(`SELECT COALESCE(MAX(at),0) AS at FROM journal
        WHERE kind='run.started' AND json_extract(body,'$.source')='schedule'`).one().at;
      this.kv.put("next-run",last+halfHour);
      this.sql.exec("UPDATE agenda SET due=min(due,?)",Date.now());
    }
  }
  append(word:string,kind:string,data:object={}) {
    this.sql.exec("INSERT INTO journal(word,at,kind,body) VALUES(?,?,?,?)",word,Date.now(),kind,JSON.stringify(data));
  }
  read(word:string) {
    const history=this.sql.exec<{n:number,at:number,kind:string,body:string}>(
      "SELECT n,at,kind,body FROM journal WHERE word=? ORDER BY n DESC LIMIT 60",word)
      .toArray().reverse().map(({body,...e})=>{
        const data=JSON.parse(body);
        return {...e,...(e.kind==="agent.replied" ? lineCount(data) : data)};
      });
    return {history,due:this.queue().find(q=>q.word===word)?.due || null,
      model,instructions};
  }
  // Practice only needs the current status. The log has its own projection.
  summary(word:string) {
    const run=this.kv.get<Record<string,unknown>>("public-run/"+word);
    return run ? lineCount(run) : null;
  }
  summarize(word:string,state:string,added=0) {
    this.kv.put("public-run/"+word,{at:Date.now(),state,inserted:added,model});
  }
  schedule(word:string,delay=15000) {
    const due=Date.now()+delay;
    this.sql.exec("INSERT INTO agenda VALUES(?,?) ON CONFLICT(word) DO UPDATE SET due=min(agenda.due,excluded.due)",word,due);
  }
  seed(words:string[]) {
    for (const word of words) if (!this.kv.get("cooldown/"+word)) this.schedule(word,500);
  }
  // One later attempt at the usual cadence. Persistent failures stop
  // consuming requests until new evidence arrives or an owner intervenes.
  finishScheduled(word:string,failed:boolean) {
    const retry="retry/"+word;
    if (failed && !this.kv.get(retry)) {
      this.kv.put(retry,true);
      this.schedule(word);
    } else this.kv.delete(retry);
  }
  queue() {
    let slot=this.kv.get<number>("next-run") || 0;
    return this.sql.exec<{word:string,due:number}>("SELECT * FROM agenda ORDER BY due,rowid").toArray().map(row=>{
      const due=Math.max(row.due,slot);
      slot=due+halfHour;
      return {word:row.word,due};
    });
  }
  next() { return this.queue()[0]; }
  start({word,kind}:Run) {
    const now=Date.now();
    if ((this.kv.get<number>("busy/"+word)||0)>now) return false;
    if (kind==="schedule") {
      const next=this.next();
      if (!next || next.word!==word || next.due>now) return false;
      // Synchronous claim, before a single asynchronous operation.
      this.kv.put("next-run",now+halfHour);
      this.kv.put("cooldown/"+word,now);
      this.sql.exec("DELETE FROM agenda WHERE word=?",word);
    } else {
      if ((this.kv.get<number>("ask/"+word)||0)>now) return false;
      this.kv.put("ask/"+word,now+5000);
    }
    this.kv.put("busy/"+word,now+300000);
    return true;
  }
  done(word:string) { this.kv.delete("busy/"+word); }
}
