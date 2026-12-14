import { StreamProcessorTarget } from "iterate/stream/target";
import { StreamProcessor, defineProcessorContract, type ProcessEventArgs, type ReduceArgs } from "iterate/stream/processor";
import * as v from "iterate/validation";
import type { StatefulCapabilities } from "iterate/worker";
import type { FacetSpec } from "iterate/api";
import { Study, type Runtime } from "../web/study.ts";
import api from "../web/api.ts";
import { loadDetector } from "../web/engine.js";
import { registered } from "../web/registry.ts";
import { release } from "../web/insights.ts";
import { asset, bucket, history, origin, read } from "./files.ts";
import { transfer } from "./transfer.ts";
import { consumes, done, keyFor, requested, review, settled, type Fact, type Job, type Turn } from "./loop.ts";
import { events, types, outbound } from "./events.ts";
export { Coach } from "./coach.ts";

const maker={
  className:"LlmApiFacet",mainModule:"stdlib/agent-hosts.ts",
  source:["itx",["cd","/"],"config"],
  consumes:["events.iterate.com/agent/configured",requested,settled,...["attempt-started","cancelled","deadline-passed"].map(e=>"events.iterate.com/llm-request/"+e)],
};
const path=(word:string)=>"/wakewords/words/"+word;
declare const TRAINER_ID:string;
type State={revision:number;feedback:number;uploads:number;proposals:number};
export const contract=defineProcessorContract({
  slug:"wakewords",version:"1",description:"Wake Words game, dataset and training queue",
  stateSchema:v.object({revision:v.optional(v.number(),0),feedback:v.optional(v.number(),0),
    uploads:v.optional(v.number(),0),proposals:v.optional(v.number(),0)}),
  events:Object.fromEntries(events.map(type=>[type,{description:type,payloadSchema:v.looseObject({})}])),
  consumes:events,emits:[],
});

class Game extends StreamProcessor<State> {
  contract=contract;
  constructor(private study:Study,private ready:()=>boolean) { super(); }
  reduce({state,event}:ReduceArgs<State>) {
    return {revision:event.offset,feedback:state.feedback+Number(event.type===types.vote),
      uploads:state.uploads+Number(event.type===types.upload),proposals:state.proposals+Number(event.type===types.proposal)};
  }
  #running=false;
  #again=false;
  processEvent({event,delivery,runInBackground}:ProcessEventArgs<State>):undefined {
    if(event) this.study.project(event);
    if (!delivery.caughtUp || !this.ready()) return;
    if(this.#running) {this.#again=true; return;}
    this.#running=true;
    runInBackground(async()=>{
      try {
        do {
          this.#again=false;
          await this.study.drive();
          await this.study.replay();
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
      OPENAI_API_KEY:'getSecret("/secrets/openai")',SESSIONS_R2:bucket,ASSETS:asset,history,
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
    this.processor=new Game(this.#study,()=>!!caps.kv.get("active"));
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
  async stage(pause=false) {
    const copy=await transfer(this.caps.storage,pause);
    this.#study.reload();
    return copy;
  }
  async activate() {
    const {kv}=this.caps;
    if (!kv.get("coach") || !kv.get("frozen-source")) throw Error("Handover incomplete");
    kv.put("active",true);
    await this.#emit({type:types.installed,payload:{name:"mind",release},idempotencyKey:"wakewords:live-v1"});
    return await this.status();
  }
  async status(){
    const {kv,sql}=this.caps;
    return {active:!!kv.get("active"),staged:!!kv.get("staged"),release,trainer:TRAINER_ID,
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
  async preview(pathname:string) {
    if (!/^\/api\/(progress|open|dashboard|phrases)([/?]|$)/.test(pathname)) throw Error("Read only");
    const response=await api.fetch(new Request(new URL(pathname,origin)),{...this.#runtime,study:this.#study});
    if (!response.ok || !response.headers.get("Content-Type")?.startsWith("application/json")) return {status:response.status};
    return await response.json();
  }
  async fetch(request:Request) {
    const url=new URL(request.url);
    if (url.origin!==origin) return new Response(null,{status:404});
    if(url.pathname==="/api/system") return Response.json({runtime:"iterate",ready:!!this.caps.kv.get("active")},
      {headers:{"Cache-Control":"no-store"}});
    if(!this.caps.kv.get("active") && (!this.caps.kv.get("staged") || request.method!=="GET")) {
      using itx=this.getItx();
      try { await itx.waitForEvent({type:types.installed,timeoutMs:12000}); }
      catch { return new Response(null,{status:503,headers:{"Retry-After":"2"}}); }
    }
    if(url.pathname.startsWith("/api/owner/") || /\/(train|evaluate|promote|health)$/.test(url.pathname))
      this.#runtime.WAKEWORD_OWNERS=JSON.stringify(await read("grants"));
    return await api.fetch(request,{...this.#runtime,study:this.#study});
  }
  webSocketClose(ws:WebSocket) { ws.close(); }
  webSocketMessage(ws:WebSocket) { ws.close(1008,"Read only"); }
}
