// Local transport for the production API and reducers. Replace the network,
// mind log and clock only. Nothing in this module ships to the site or mind.
import { DurableObject } from "cloudflare:workers";
import { files,filesPath } from "../../web/files";
import { site } from "../../web/site";
import { Study } from "../../web/study";
import api from "../../web/api";
import { benchmarks } from "../../web/insights";
import { types } from "../../mind/events";
import { advance, effect, review, requested, settled } from "../../mind/loop";

export default {
  fetch(req,env) {
    if(new URL(req.url).pathname===filesPath) return files(req,env);
    return site(req,env,r=>env.LAB.getByName("local").fetch(r));
  },
};
export class WordLab extends DurableObject {
  constructor(ctx,env) {
    super(ctx,env);
    this.rt={...env,history:()=>benchmarks(),
      trainer:env.TRAIN?r=>env.TRAIN.fetch(r):undefined,
      emit:e=>this.emit(e), launch:job=>this.review(job),arm:at=>ctx.storage.setAlarm(at)};
    this.study=new Study(ctx,this.rt);
  }
  async emit(fact) {
    const {kv}=this.ctx.storage;
    if (fact.idempotencyKey) {
      const key="fact/"+fact.idempotencyKey, body=JSON.stringify(fact.payload);
      const old=kv.get(key);
      if (old && old!==body) throw Object.assign(Error("Conflict"),{code:"IDEMPOTENCY_CONFLICT"});
      if(old) return;
      kv.put(key,body);
    }
    const offset=(kv.get("offset")||0)+1;
    kv.put("offset",offset);
    this.study.project({...fact,offset,createdAt:new Date().toISOString()});
    if(fact.type!==types.tick) await this.study.drive();
  }
  async review(job) {
    let offset=1;
    const fact=e=>({...e,offset:offset++,createdAt:new Date().toISOString()});
    let turn=advance(null,fact({type:review,payload:job}));
    while(turn) {
      const event=fact(await effect(turn,t=>this.study.execute(t)));
      turn=advance(turn,event);
      if(event.type!==requested) continue;
      const {itemsAdded,instructions}=event.payload;
      const r=await fetch("https://api.openai.com/v1/responses",{method:"POST",body:JSON.stringify({
        model:"gpt-6.3-astra",input:itemsAdded[0].text,instructions,store:false,text:{format:{name:"word_run"}},
      })});
      const {output,usage:u}=await r.json();
      const result={status:r.ok?"succeeded":"failed",text:output?.[0].content[0].text,
        usage:u && {inputTokens:u.input_tokens,cachedInputTokens:u.input_tokens_details?.cached_tokens,
          outputTokens:u.output_tokens,reasoningOutputTokens:u.output_tokens_details?.reasoning_tokens}};
      turn=advance(turn,fact({type:settled,payload:{llmRequestOffset:event.offset,attempt:0,result}}));
    }
  }
  async alarm() {
    await this.emit({type:types.tick});
    await this.study.drive();
    await this.study.replay();
    await this.study.drive();
  }
  fetch(request) {return api.fetch(request,{...this.rt,study:this.study});}
  webSocketClose(ws){ws.close();}
  webSocketMessage(ws){ws.close(1008,"Read only");}
}
