import { StreamProcessorTarget } from "iterate/stream/target";
import { StreamProcessor, defineProcessorContract, type ProcessEventArgs, type ReduceArgs } from "iterate/stream/processor";
import * as v from "iterate/validation";
import type { StatefulCapabilities } from "iterate/worker";
import type { FacetSpec } from "iterate/api";
import { Study, type Runtime } from "../web/study.ts";
import api from "../web/api.ts";
import { loadDetector } from "../web/engine.js";
import { registered } from "../web/registry.ts";
import { panels, heading, streamKey } from "../web/public/js/panels.js";
import { release } from "../web/insights.ts";
import { asset, bucket, writeMetrics, origin, read } from "./files.ts";
import { Analytics } from "./metrics.ts";
import { boot, openAIKey, consumes, done, keyFor, requested, review, settled, type Fact, type Job, type Turn } from "./loop.ts";
import { events, types, outbound } from "./events.ts";
export { Coach } from "./coach.ts";

const maker={
  className:"LlmApiFacet",mainModule:"stdlib/agent-hosts.ts",
  source:["itx",["cd","/"],"config"],
  consumes:["events.iterate.com/agent/configured",requested,settled,...["attempt-started","cancelled","deadline-passed"].map(e=>"events.iterate.com/llm-request/"+e)],
};
const path=(word:string)=>"/wakewords/words/"+word;
declare const TRAINER_ID:string;
declare const WIDGET_HTML:string;
type State={revision:number;feedback:number;uploads:number;proposals:number};
export const contract=defineProcessorContract({
  slug:streamKey,version:"1",description:"Wake Words game, dataset and training queue",
  stateSchema:v.object({revision:v.optional(v.number(),0),feedback:v.optional(v.number(),0),
    uploads:v.optional(v.number(),0),proposals:v.optional(v.number(),0)}),
  events:Object.fromEntries(events.map(type=>[type,{description:type,payloadSchema:v.looseObject({})}])),
  consumes:events,emits:[],
});

class Game extends StreamProcessor<State> {
  contract=contract;
  constructor(private study:Study,private ready:()=>boolean) { super(); }
  reduce({state,event}:ReduceArgs<State>) {
    const answers=event.type===types.card ? Number(event.payload?.count) : Number(event.type===types.vote);
    return {revision:event.offset,feedback:state.feedback+(Number.isSafeInteger(answers)?answers:0),
      uploads:state.uploads+Number(event.type===types.upload),proposals:state.proposals+Number(event.type===types.proposal)};
  }
  #running=false;
  #again=false;
  #measure=new Set<string>();
  processEvent({event,delivery,runInBackground}:ProcessEventArgs<State>):undefined {
    if(event) {
      this.study.project(event);
      const {type,payload:p}=event as Fact;
      if(type===types.vote && p.pack===release) {
        this.#measure.add("");
        this.#measure.add(p.vote.target || p.vote.word);
      }
      if (type===types.finished || type===types.estimate) this.#measure.add("@runs");
      if (type===types.finished || type===types.estimate || type===types.edited) this.#measure.add(p.word);
      if (type===types.indexed) for(const item of p.items) this.#measure.add(item.word);
    }
    if (!delivery.caughtUp || !this.ready()) return;
    if(this.#running) {this.#again=true; return;}
    this.#running=true;
    runInBackground(async()=>{
      try {
        do {
          this.#again=false;
          await this.study.drive();
          await this.study.replay();
          // Coalesce a delivered batch. Charts also recover on demand after
          // eviction. Analytics downtime never rolls back the original event.
          const changed=this.#measure;
          this.#measure=new Set();
          for(const key of changed) {
            try {
              if(!key) await this.study.ratings("",false);
              else if(key==="@runs") await this.study.panel("runs");
              else await this.study.costs(key);
            } catch { console.warn("Wake Words chart refresh deferred"); }
          }
        } while(this.#again);
      } finally { this.#running=false; }
    });
  }
}

// The public route has just fetch. It is never an anonymous itx or a public
// RPC target. Installation, migration and tool calls require a mind caller.
export class WakeWords extends StreamProcessorTarget<State> {
  readonly #study:Study;
  readonly #runtime:Runtime;
  readonly processor:Game;
  constructor(caps:StatefulCapabilities) {
    super(caps);
    this.#runtime={
      OPENAI_API_KEY:openAIKey,SESSIONS_R2:bucket,ASSETS:asset,
      analytics:new Analytics(caps.kv,writeMetrics,async sql=>{
        using itx=this.getItx();
        return await itx.cd("/").telemetry.query(sql,{hours:48});
      }),
      emit:fact=>this.#emit(fact),
      arm:async at=>{
        using itx=this.getItx();
        await itx.schedules.set({key:"wakewords",when:{at:new Date(at).toISOString()},events:[{type:types.tick}]});
      },
      launch:job=>this.#launch(job),
      wait:async job=>{
        using itx=this.getItx();
        await itx.cd(path(job.word)).waitForEvent({type:done,payload:{id:job.id},timeoutMs:90000});
      },
      trainer:async req=>{
        using itx=this.getItx();
        const op=new URL(req.url).pathname.slice(1);
        if(!["train","evaluate","health"].includes(op)) throw Error("Unknown trainer operation");
        const root=itx.cd("/") as any;
        const box=root.sandboxes.get("/wakewords/trainer");
        const result=await box.exec(["python3","container/invoke.py",op],{cwd:"/work/wakewords/"+TRAINER_ID,
          env:{OPENBLAS_NUM_THREADS:"1",OMP_NUM_THREADS:"1"},stdin:new Uint8Array(await req.arrayBuffer()),timeoutMs:90000});
        return result.exitCode ? Response.json({error:"Trainer failed"},{status:502}) :
          new Response(result.stdout,{headers:{"Content-Type":"application/json"}});
      },
    };
    this.#study=new Study(caps,this.#runtime);
    this.processor=new Game(this.#study,()=>!!caps.kv.get("coach"));
  }
  async #emit(fact:Fact) {
    using itx=this.getItx();
    const [event]=await itx.append(fact);
    await this.waitUntilProcessed({offset:event.offset,timeoutMs:10000});
    if((this.caps.kv.get<number>("projection")??0)<event.offset) throw Error("Projection pending");
  }
  async prepare(word:string) {
    if(!registered(this.#runtime).includes(word)) {
      this.#runtime.WAKEWORD_OWNERS=JSON.stringify(await read("grants"));
      if(!registered(this.#runtime).includes(word)) throw Error("Unregistered word");
    }
    using itx=this.getItx();
    const ctx=itx.cd(path(word)),spec=this.caps.kv.get<FacetSpec>("coach")!;
    if(this.caps.kv.get("coach/"+word)!==spec.cacheKey) {
      if(!await ctx.rewriteRules.get("itx.fetch")) await ctx.append(outbound);
      await ctx.processors.enable("llm-api",maker as FacetSpec);
      await ctx.processors.enable("coach",{...spec,consumes});
      await ctx.append(boot);
      this.caps.kv.put("coach/"+word,spec.cacheKey);
    }
  }
  async #launch(job:Job) {
    await this.prepare(job.word);
    using itx=this.getItx();
    await itx.cd(path(job.word)).append({type:review,idempotencyKey:keyFor(job,"start"),payload:job});
  }
  async execute(turn:Turn) {
    const result=await this.#study.execute(turn);
    if(turn.step==="finish") await this.#emit({type:types.finished,
      idempotencyKey:keyFor(turn.job,"closed"),payload:{...turn.job,...result}});
    return result;
  }
  configure(coach:FacetSpec) {this.caps.kv.put("coach",coach);}
  panel(name:string,word="") { return this.#study.panel(name,word); }
  async widget(name:string,word="") {
    const data=await this.panel(name,word);
    if(!data) throw Error("Unknown wake word chart");
    const {width,height,place}=panels[name as keyof typeof panels];
    const key="wakewords-"+name+(word?"-"+word:"");
    return {type:"events.iterate.com/agent-ui/widget-shown",payload:{
      key,open:true,width,height,place,title:heading(name,word),contexts:["/wakewords"],
      props:{contextPath:"/wakewords"},data,html:WIDGET_HTML,
    }};
  }
  analytics() { return this.#runtime.analytics?.status(); }
  async status(){
    const {kv,sql}=this.caps;
    return {active:!!kv.get("coach"),release,trainer:TRAINER_ID,
      pending:sql.exec("SELECT count(*) n FROM agenda").one().n,
      next:kv.get("next-run"),live:await this.liveSnapshot()};
  }
  async detector() {
    const {pack}=await loadDetector(asset);
    return {verified:pack.byteLength};
  }
  async health() {
    return await (await this.#runtime.trainer!(new Request("https://trainer/health"))).json();
  }
  async fetch(request:Request) {
    const url=new URL(request.url);
    if (url.origin!==origin) return new Response(null,{status:404});
    if(url.pathname==="/api/system") return Response.json({runtime:"iterate",ready:!!this.caps.kv.get("coach")},
      {headers:{"Cache-Control":"no-store"}});
    if(url.pathname.startsWith("/api/owner/") || /\/(train|evaluate|promote|health)$/.test(url.pathname))
      this.#runtime.WAKEWORD_OWNERS=JSON.stringify(await read("grants"));
    return await api.fetch(request,{...this.#runtime,study:this.#study});
  }
}
