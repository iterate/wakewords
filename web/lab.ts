import { DurableObject } from "cloudflare:workers";
import { getContainer } from "@cloudflare/containers";
import { plan, WordContexts, type Run } from "./agent";
import { trainNetwork } from "./network";
import { Activity, type Rating } from "./activity";
import { Dataset, clipKey, type Training } from "./dataset";
import { loadDetector } from "./engine.js";
import { registered } from "./registry";
import { examples,standalone } from "./features.js";
import { Curriculum } from "./curriculum";
import { benchmarks, publishBenchmarks, release } from "./insights";
import type { Env } from "./worker";

type Change = { type:"rating"; entry:Rating } | { type:"contribution"; key:string };
const prefix = "private-recordings/v2/";
const day = 86400000;

// One context per frozen detector. Only the Worker can append, after R2
// commits. WebSockets receive invalidations, never private event payloads.
export class WordLab extends DurableObject<Env> {
  private data:Dataset;
  private curriculum:Curriculum;
  private activity:Activity;
  private contexts:WordContexts;
  private chart?:ReturnType<typeof benchmarks>;
  private expires = 0;

  constructor(ctx:DurableObjectState, env:Env) {
    super(ctx,env);
    this.data = new Dataset(ctx.storage);
    this.activity = new Activity(ctx.storage);
    this.contexts = new WordContexts(ctx.storage);
    this.curriculum = new Curriculum(ctx.storage);
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS job (key TEXT PRIMARY KEY, state TEXT DEFAULT 'pending')");
    if (ctx.id.name==="proposals") ctx.storage.sql.exec(
      "CREATE TABLE IF NOT EXISTS proposal(id INTEGER PRIMARY KEY, name TEXT UNIQUE, phrase TEXT, at INTEGER, archived INTEGER DEFAULT 0)");
  }

  private changed(view:"ratings"|"models") {
    for (const ws of this.ctx.getWebSockets()) {
      try { ws.send(view); } catch { ws.close(1011); }
    }
  }

  propose(phrase:string) {
    const sql=this.ctx.storage.sql;
    if (sql.exec("SELECT 1 FROM proposal WHERE at>? LIMIT 1 OFFSET 199",Date.now()-day).toArray().length ||
        sql.exec("SELECT 1 FROM proposal WHERE archived=0 LIMIT 1 OFFSET 999").toArray().length) return false;
    sql.exec("INSERT OR IGNORE INTO proposal(name,phrase,at) VALUES(?,?,?)",phrase.toLowerCase(),phrase,Date.now());
    return true;
  }

  proposals(archive?:number) {
    const sql=this.ctx.storage.sql;
    if (archive) sql.exec("UPDATE proposal SET archived=1 WHERE id=?",archive);
    const items=sql.exec("SELECT id,phrase,at FROM proposal WHERE archived=0 ORDER BY id LIMIT 50").toArray();
    return {items,total:Number(sql.exec("SELECT count(*) AS n FROM proposal WHERE archived=0").one().n)};
  }

  recognizes(word:string,id:string) { return this.curriculum.has(word,id); }
  async phrases(words:string[],focus="") {
    if (this.env.OPENAI_API_KEY) {
      this.contexts.seed(words);
      await this.schedule();
    }
    return {...this.curriculum.deck(words,focus),runs:Object.fromEntries(words.map(w=>[w,this.contexts.summary(w)]))};
  }
  clips(word:string,after:string) { return this.data.clips(word,after); }
  forOwner(word:string,id:string) { return this.data.visible(word,id,true); }
  visible(word:string,id:string) { return this.data.visible(word,id); }
  releases(word:string,after:string,requested=""):object { return this.data.releases(word,after,requested); }
  published(word:string,id:string,ext:string) { return this.data.published(word,id,ext); }

  receipt(id:string) {
    const key=prefix+id+".iwr";
    const job=this.ctx.storage.sql.exec<{state:string}>("SELECT state FROM job WHERE key=?",key).toArray()[0];
    if (!job) return null;
    return {state:job.state,...this.data.receipt(key)};
  }

  async append(event:Change) {
    if (event.type==="rating") {
      if (this.activity.add(event.entry)) {
        this.changed("ratings");
        const {target,phrase,label}=event.entry.vote;
        if (this.env.OPENAI_API_KEY && this.ctx.id.name===release && target && phrase && label!=="wake") {
          this.contexts.schedule(target);
          await this.schedule();
        }
      }
    } else {
      this.enqueue(event.key);
      await this.schedule();
    }
  }

  private enqueue(key:string) {
    this.ctx.storage.sql.exec("INSERT OR IGNORE INTO job(key) VALUES(?)",key);
  }

  private next() {
    return this.ctx.storage.sql.exec<{key:string}>(
      "SELECT key FROM job WHERE state='pending' ORDER BY rowid LIMIT 1").toArray()[0];
  }

  private async schedule() {
    const due=this.next() ? Date.now()+250 : this.contexts.next()?.due;
    if (!due) return;
    const alarm=await this.ctx.storage.getAlarm();
    if (alarm===null || due<alarm) await this.ctx.storage.setAlarm(Math.max(due,Date.now()+100));
  }

  private async update(word:string,train=false) {
    const record=await this.data.score(word,this.env.SESSIONS_R2,train);
    const kv=this.ctx.storage.kv;
    kv.put("training",{...kv.get<Training>("training"),[word]:record});
    this.changed("models");
    return record;
  }

  manager(word:string,after:string):object {
    return { ...this.data.clips(word,after,true),...this.contexts.read(word),
      training:this.ctx.storage.kv.get<Training>("training")?.[word] || null };
  }

  async edit(word:string,id:string,action:string,actor:string) {
    if (!this.data.edit(word,id,action)) return false;
    this.contexts.append(word,"sample.changed",{id,action,actor});
    await this.update(word);
    this.contexts.schedule(word);
    await this.schedule();
    return true;
  }

  async requestTraining(word:string) {
    const training=await this.data.score(word,this.env.SESSIONS_R2);
    if (!training.signals || !training.negatives) return false;
    this.contexts.schedule(word,0);
    await this.schedule();
    return true;
  }

  async ask(word:string,message:string,after:string) {
    return this.run({word,kind:"owner",message},after);
  }

  private async run(run:Run,after="") {
    const {word,kind,message}=run;
    const owner=kind==="owner";
    if (!this.contexts.start(run)) return false;
    let failed=false;
    const record=(kind:string,data:object)=>this.contexts.append(word,kind,data);
    try {
      const key=this.env.OPENAI_API_KEY;
      const training=await this.update(word);
      const bank=this.curriculum.bank(word);
      const evidence={training,deckSize:bank.length,
        trouble:bank.filter(p=>p.trials).slice(0,20).map(({text,trials,failures,misses,falseWakes})=>({text,trials,failures,misses,falseWakes})),
        examples:bank.slice(0,14).map(p=>p.text)};
      const clips=owner ? this.data.clips(word,after,true).clips : [];
      const conversation=owner ? {
        message,samples:clips.map(({label,split,excluded,peak},i)=>({sample:i+1,label,split,excluded,...(split==="test"?{}:{peak})})),
        recent:this.contexts.read(word).history.filter(e=>e.message).slice(-8).map(e=>({kind:e.kind,message:e.message.slice(0,600)}))
      } : undefined;
      if (owner) record("owner.asked",{message});
      let action="wait",light=true;
      if (key) {
        try {
          const turn=await plan(key,word,evidence,conversation);
          action=turn.action;
          light=turn.effort==="light";
          const added=owner ? 0 : this.curriculum.add(word,turn.phrases);
          const edits=owner ? turn.edits.slice(0,12).flatMap(e=>{
            const sample=clips[e.sample-1];
            return sample && Number.isInteger(e.sample) ? [{id:sample.id,action:e.action}] : [];
          }) : [];
          record("agent.replied",{message:turn.message.slice(0,1600),action,inserted:added,edits,model:turn.model});
          if (!owner) this.contexts.summarize(word,"complete",added);
          if (added) this.changed("models");
          if (owner && action==="refresh") this.contexts.schedule(word);
        } catch(e) {
          const error=e instanceof Error && /^Model (HTTP|reply)/.test(e.message) ? e.message : "Model unavailable";
          record("agent.failed",{message:error});
          if (!owner) {
            this.contexts.summarize(word,"unavailable");
            console.warn("Scheduled word run",word,error);
            failed=true;
            if (training.needsFit) action="train_release";
          }
        }
      } else if (!owner && training.needsFit) action="train_release";
      else if (owner) record("agent.failed",{message:"No model configured"});
      if (action==="train_release" && training.signals && training.negatives) {
        const score=await this.update(word,true);
        if (score.version>training.version) record("release.published",{version:score.version,train:score.train});
        if (this.env.TRAINER_CONTAINER) {
          try {
            const network=await trainNetwork(this.data,this.env.SESSIONS_R2,word,light,request=>
              getContainer(this.env.TRAINER_CONTAINER,"trainer-v2").fetch(request));
            record("trainer.finished",{message:network});
            await this.update(word);
          } catch {
            failed=true;
            record("trainer.failed",{message:"No new neural weights. Check the trainer and retry."});
          }
        }
      }
      record("run.finished",{action});
      return true;
    } catch {
      failed=true;
      record("run.failed",{message:"Could not finish processing these examples."});
      return true;
    } finally {
      if (!owner) this.contexts.finishScheduled(word,failed);
      this.contexts.done(word);
      await this.schedule();
    }
  }

  // Rebuild after an upgrade or missed notification. Work in bounded
  // pages, and keep exactly one queued job per immutable recording.
  private async recover() {
    const kv = this.ctx.storage.kv;
    if ((kv.get<number>("scanAfter") || 0)>Date.now()) return;
    const page = await this.env.SESSIONS_R2.list({ prefix, limit:256,
      include:["customMetadata"],cursor:kv.get<string>("cursor") });
    for (const obj of page.objects) {
      if (obj.customMetadata?.release===release) this.enqueue(obj.key);
    }
    if (page.truncated) kv.put("cursor",page.cursor);
    else { kv.delete("cursor"); kv.put("scanAfter",Date.now()+day); }
    await this.schedule();
  }

  async alarm(info:AlarmInvocationInfo) {
    const task = this.next();
    if (!task) {
      const next=this.contexts.next();
      if (next && next.due<=Date.now()) {
        if (!await this.run({word:next.word,kind:"schedule"})) {
          this.ctx.storage.sql.exec("UPDATE agenda SET due=? WHERE word=?",Date.now()+15000,next.word);
        }
      }
      return this.schedule();
    }
    const {key} = task;
    const {sql} = this.ctx.storage;
    let state = "complete";
    try {
      const bucket = this.env.SESSIONS_R2;
      const object = await bucket.get(key);
      if (!object) throw Error("Recording unavailable");
      const stage=(id:string,wav:Uint8Array)=>bucket.put(clipKey(id),wav,{onlyIf:new Headers({"If-None-Match":"*"})});
      const bytes=new Uint8Array(await object.arrayBuffer());
      const rows=key.startsWith("clips/") ? await standalone(key,bytes,stage) :
        await examples(key,bytes,()=>loadDetector(this.env.ASSETS),stage);
      const changed = this.data.add(rows);
      for (const word of changed) {
        this.contexts.append(word,"samples.received",{count:rows.filter(r=>r.word===word).length});
        if (!registered(this.env).includes(word)) { this.changed("models"); continue; }
        if (this.env.OPENAI_API_KEY) {
          await this.update(word);
          this.contexts.schedule(word);
        } else await this.run({word,kind:"schedule"});
      }
      if (!changed.size) state = "excluded";
    } catch {
      if (info.retryCount<4) throw Error("Retry training");
      state = "failed";
      console.error("A training job needs review");
    }
    sql.exec("UPDATE job SET state=? WHERE key=?",state,key);
    await this.schedule();
  }

  private async history() {
    if (this.chart && this.expires>Date.now()) return this.chart;
    const kv = this.ctx.storage.kv;
    let published = kv.get<number>("published-per-model") || 0;
    if (this.env.METRICS && published<Date.now()-day) {
      published=Date.now();
      publishBenchmarks(this.env.METRICS);
      kv.put("published-per-model",published);
    }
    this.chart = benchmarks(this.env.ANALYTICS,published);
    this.expires = Date.now()+15000;
    const result = await this.chart;
    if (result.source==="analytics") this.expires=Date.now()+300000;
    return result;
  }

  async ratings(exclude="",withSessions=true) {
    const result=await this.activity.read(this.env.SESSIONS_R2,this.ctx.id.name!,exclude,withSessions);
    if (result.restoring) this.changed("ratings");
    return result;
  }

  async progress() {
    this.ctx.waitUntil(this.recover());
    const [history,feedback] = await Promise.all([this.history(),this.ratings("",false)]);
    return { ...history, release, today:feedback.today, truncated:feedback.truncated, ratings:feedback.rows,
      training:this.ctx.storage.kv.get<Training>("training") || {} };
  }

  fetch() {
    const [client,server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server);
    return new Response(null,{ status:101, webSocket:client });
  }
  webSocketClose(ws:WebSocket) { ws.close(); }
  webSocketMessage(ws:WebSocket) { ws.close(1008,"Read only"); }
}
