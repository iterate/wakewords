import { dump, type Page } from "./move";
import { DurableObject } from "cloudflare:workers";
import { getContainer } from "@cloudflare/containers";
import { publicLogs } from "./journal";
import { model, plan, WordContexts, type Run } from "./agent";
import { trainNetwork } from "./network";
import { screen } from "./screening";
import { Ledger } from "./ledger";
import { trackedStorage,trackedBucket,type Meter } from "./meter";
import type { Units } from "./pricing";
import { Activity, type Rating } from "./activity";
import { Dataset, clipKey, type Training } from "./dataset";
import { loadDetector } from "./engine.js";
import { registered,shipped } from "./registry";
import { examples,standalone } from "./features.js";
import { Curriculum } from "./curriculum";
import { benchmarkVersion, benchmarks, publishBenchmarks, release } from "./insights";
import type { Env } from "./worker";

type Change = { type:"rating"; entry:Rating } | { type:"contribution"; key:string };
const prefix = "private-recordings/v2/";
const day = 86400000;

// One context per frozen detector. Only the Worker can append, after R2
// commits. WebSockets receive invalidations, never private event payloads.
export class WordLab extends DurableObject<Env> {
  private data:Dataset;
  private ledger:Ledger;
  private bucket:R2Bucket;
  private curriculum:Curriculum;
  private activity:Activity;
  private contexts:WordContexts;
  private chart?:ReturnType<typeof benchmarks>;
  private expires = 0;

  constructor(ctx:DurableObjectState, env:Env) {
    super(ctx,env);
    const store=trackedStorage(ctx.storage);
    this.data = new Dataset(store);
    this.activity = new Activity(store);
    this.contexts = new WordContexts(store);
    this.curriculum = new Curriculum(store);
    this.bucket=trackedBucket(env.SESSIONS_R2);
    this.ledger=new Ledger(ctx.storage.sql);
    // Refresh cached evidence once under the new eligibility rule. This
    // only re-scores. No planner, fit, container request or timer.
    const previous=ctx.storage.kv.get<Training>("training") || {};
    const stale=Object.keys(previous).filter(word=>previous[word].pending==null);
    if (stale.length) ctx.blockConcurrencyWhile(async()=>{
      for (const word of stale) await this.update(word);
    });
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS job (key TEXT PRIMARY KEY, state TEXT DEFAULT 'pending')");
    // Bring an existing six-hour alarm forward after the queue migration.
    if (this.contexts.next()) ctx.waitUntil(this.schedule());
    if (ctx.id.name==="proposals") ctx.storage.sql.exec(
      "CREATE TABLE IF NOT EXISTS proposal(id INTEGER PRIMARY KEY, name TEXT UNIQUE, phrase TEXT, at INTEGER, archived INTEGER DEFAULT 0)");
  }

  async transfer(query:Page) {
    const {storage}=this.ctx;
    if (query.op==="pause") {
      if (Array.from(storage.kv.list({prefix:"busy/"})).some(([,until])=>Number(until)>Date.now())) throw Error("Agent still running");
      storage.kv.put("handover",true);
      await storage.deleteAlarm();
    } else if (query.op==="resume") {
      storage.kv.delete("handover");
      await this.schedule();
    }
    return dump(storage,this.ctx.id.name==="proposals",query);
  }
  private changed(view:"ratings"|"models") {
    for (const ws of this.ctx.getWebSockets()) {
      try { ws.send(view); } catch { ws.close(1011); }
    }
  }

  // This journal lives in the separate private proposals object. Use the
  // same context append as the trainer, without touching the training agenda.
  propose(phrase:string,note="") {
    const sql=this.ctx.storage.sql, name=phrase.toLowerCase();
    const existing=sql.exec("SELECT 1 FROM proposal WHERE name=?",name).toArray().length;
    if (existing && (!note || sql.exec(`SELECT 1 FROM journal WHERE word=? AND kind='proposal.submitted'
            AND json_extract(body,'$.note')=? LIMIT 1`,name,note).toArray().length)) return true;
    if (sql.exec("SELECT 1 FROM journal WHERE kind='proposal.submitted' AND at>? LIMIT 1 OFFSET 199",Date.now()-day).toArray().length ||
        sql.exec("SELECT 1 FROM proposal WHERE archived=0 LIMIT 1 OFFSET 999").toArray().length) return false;
    this.ctx.storage.transactionSync(()=>{
      this.contexts.append(name,"proposal.submitted",{word:phrase,note});
      sql.exec(`INSERT INTO proposal(name,phrase,at) VALUES(?,?,?)
        ON CONFLICT(name) DO UPDATE SET archived=0`,name,phrase,Date.now());
    });
    return true;
  }

  proposals(archive?:number) {
    const sql=this.ctx.storage.sql;
    if (archive) this.ctx.storage.transactionSync(()=>{
      const rows=sql.exec<{name:string}>("UPDATE proposal SET archived=1 WHERE id=? AND archived=0 RETURNING name",archive);
      for (const {name} of rows) this.contexts.append(name,"proposal.archived",{id:archive});
    });
    const items=sql.exec(`SELECT id,phrase,at,(SELECT group_concat(NULLIF(json_extract(body,'$.note'),''),char(10))
        FROM journal WHERE word=proposal.name AND kind='proposal.submitted') AS note
        FROM proposal WHERE archived=0 ORDER BY id LIMIT 50`).toArray();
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
  private announced(word:string) {
    return shipped.includes(word) || this.ctx.storage.sql.exec(
      `SELECT 1 FROM publication WHERE word=?
        UNION ALL SELECT 1 FROM catalog WHERE word=? AND public=1 AND excluded=0 LIMIT 1`,
      word,word).toArray().length>0;
  }

  private review(word:string) {
    // Return only the public queue minute and dataset readiness. Do not
    // expose a private grant, request, journal entry or exact trigger time.
    const due=this.contexts.queue().find(q=>q.word===word)?.due;
    const state=this.ctx.storage.kv.get<Training>("training")?.[word];
    return {at:due ? Math.ceil(due/60000)*60000 : null,needsFit:state?.needsFit || false,
      ...(state?.train ? {signals:state.signals,negatives:state.negatives} : {})};
  }
  releases(word:string,after:string,requested=""):object {
    const page=this.data.releases(word,after,requested);
    const review=this.announced(word) ? this.review(word) : null;
    return {...page,review};
  }
  published(word:string,id:string,ext:string) { return this.data.published(word,id,ext); }

  private restoring?:Promise<boolean>;
  async costs(word:string,before=0,runBefore=0,log=false):Promise<object|null> {
    // A grant or a private recording must not give away an unannounced word.
    if (word!=="shared" && !this.announced(word)) return null;
    if (!this.ctx.storage.kv.get("timing-ready")) {
      this.restoring??=this.ledger.recover(this.env.SESSIONS_R2).finally(()=>{ this.restoring=undefined; });
      if (await this.restoring) this.ctx.storage.kv.put("timing-ready",true);
    }
    const report=this.ledger.report(word,this.ctx.storage.kv.get<Training>("training")?.[word],before,runBefore);
    return {...report,review:this.review(word),
      ...(log ? publicLogs(this.ctx.storage.sql,word,report.runs,!report.runBefore) : {})};
  }
  method(id:string) { return this.ledger.method(id); }

  // Private Worker RPC for the optional Forge and Studio provider calls.
  beginTool(word:string,stage:"synthesis"|"alignment"|"transcription"|"sandbox") {
    return this.ledger.begin(word,stage);
  }
  finishTool(n:number,word:string,units:Units,failed:boolean) {
    this.ledger.finish(n,word,units,failed);
    this.changed("models");
  }

  receipt(id:string) {
    const key=prefix+id+".iwr";
    const job=this.ctx.storage.sql.exec<{state:string}>("SELECT state FROM job WHERE key=?",key).toArray()[0];
    if (!job) return null;
    return {state:job.state,...this.data.receipt(key)};
  }

  async append(event:Change) {
    if (event.type==="rating") {
      const {word,target,phrase,label}=event.entry.vote;
      const apply=async()=>{
        if (!this.activity.add(event.entry)) return;
        if (this.env.OPENAI_API_KEY && this.ctx.id.name===release && target && phrase && label!=="wake") {
          this.contexts.schedule(target);
          if (word!==target && label==="fp") this.contexts.schedule(word);
          await this.schedule();
        }
        this.changed("ratings");
      };
      if (this.ctx.id.name!==release) return apply();
      return this.ledger.measure(target || word,"feedback",apply,
        {workerRequests:1,classA:1,objectRequests:phrase ? 2 : 1,...(event.entry.duplicate ? {classB:1} : {})});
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
    if (this.ctx.storage.kv.get("handover")) return;
    const due=this.next() ? Date.now()+250 : this.contexts.next()?.due;
    if (!due) return;
    const alarm=await this.ctx.storage.getAlarm();
    if (alarm===null || due<alarm) await this.ctx.storage.setAlarm(Math.max(due,Date.now()+100));
  }

  private async update(word:string,train=false) {
    const record=await this.ledger.measure(word,train?"calibration":"evaluation",async()=>{
      const value=await this.data.score(word,this.bucket,train);
      const kv=trackedStorage(this.ctx.storage).kv;
      kv.put("training",{...kv.get<Training>("training"),[word]:value});
      return value;
    });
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
    const training=await this.update(word);
    if ((!training.signals || !training.negatives) && !this.data.candidates(word).length) return false;
    this.contexts.schedule(word,0);
    await this.schedule();
    return true;
  }

  async ask(word:string,message:string,after:string) {
    return this.run({word,kind:"owner",message},after);
  }

  private async run(run:Run,after="",insideReplay=false) {
    if (!this.contexts.start(run)) return false;
    try {
      return await this.ledger.measure(run.word,run.kind==="owner" ? "conversation" : "context",meter=>this.perform(run,after,meter),
        {objectRequests:Number(!insideReplay),workerRequests:Number(run.kind==="owner")});
    } finally {
      // Expose the completed receipt even if no new weights were published.
      this.changed("models");
    }
  }

  private async perform({word,kind,message}:Run,after:string,meter:Meter) {
    const owner=kind==="owner";
    let failed=false;
    const record=(kind:string,data:object={})=>{
      this.contexts.append(word,kind,{...data,run:meter.run});
      if (!owner) this.changed("models");
    };
    if (!owner) record("run.started",{source:kind});
    try {
      const key=this.env.OPENAI_API_KEY;
      const batch=owner ? [] : this.data.candidates(word);
      if (batch.length) {
        record("screening.started",{model,queued:batch.length});
        try {
          if (!key) throw Error("No audio reviewer configured");
          const result=await this.ledger.measure(word,"screening",()=>screen(key,word,batch,this.data,this.bucket));
          record("screening.finished",result);
          if (this.data.candidates(word).length) this.contexts.schedule(word);
        } catch {
          record("screening.failed");
          throw Error("Audio review unavailable");
        }
      }
      record("evaluation.started");
      const training=await this.update(word);
      record("evaluation.finished",{train:training.train,validation:training.validation,pending:training.pending});
      const bank=this.curriculum.bank(word);
      const evidence={training,deckSize:bank.length,practice:this.curriculum.policy(word),
        confusions:this.curriculum.confusions(word),
        generated:bank.filter(p=>p.suggested && p.trials).slice(0,12).map(({id,text,trials,failures})=>({id,text,trials,failures})),
        trouble:bank.filter(p=>p.trials).slice(0,20).map(({id,text,trials,failures,misses,falseWakes})=>({id,text,trials,failures,misses,falseWakes})),
        examples:bank.slice(0,14).map(p=>p.text)};
      const clips=owner ? this.data.clips(word,after,true).clips : [];
      const conversation=owner ? {
        message,samples:clips.flatMap(({label,split,excluded,peak,pending},i)=>split==="test" ? [] :
          [{sample:i+1,label,split,excluded,pending,peak}]),
        recent:this.contexts.read(word).history.filter(e=>e.message).slice(-8).map(e=>({kind:e.kind,message:e.message.slice(0,600)}))
      } : undefined;
      if (owner) record("owner.asked",{message});
      let action="wait",light=true;
      if (key) {
        try {
          record("agent.requested",{model});
          const turn=await this.ledger.measure(word,"planner",()=>plan(key,word,evidence,conversation));
          action=turn.action;
          light=turn.effort==="light";
          const added=owner ? 0 : this.curriculum.add(word,turn.phrases);
          const practice=owner ? undefined : this.curriculum.revise(word,turn.practice,bank);
          const edits=owner ? turn.edits.slice(0,12).flatMap(e=>{
            const sample=clips[e.sample-1];
            return sample && sample.split!=="test" && !sample.pending && Number.isInteger(e.sample) ? [{id:sample.id,action:e.action}] : [];
          }) : [];
          record("agent.replied",{message:turn.message.slice(0,12000),action,inserted:added,edits,practice,model:turn.model});
          if (!owner) {
            this.contexts.summarize(word,"complete",added);
            meter.add({wakeExamples:training.signals,quietExamples:training.negatives,
              linesAdded:added,planTrain:Number(action==="train_release"),
              planRefresh:Number(action==="refresh"),planWait:Number(action==="wait")});
          }
          if (added || practice) this.changed("models");
          if (owner && (action==="refresh" || action==="train_release")) this.contexts.schedule(word);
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
      if (!owner && action==="train_release" && training.signals && training.negatives) {
        record("calibration.started");
        const score=await this.update(word,true);
        if (score.version>training.version) record("release.published",{version:score.version,train:score.train});
        if (this.env.TRAINER_CONTAINER) {
          try {
            record("trainer.started");
            const network=await this.ledger.measure(word,"network",()=>trainNetwork(this.data,this.bucket,word,light,
              request=>getContainer(this.env.TRAINER_CONTAINER,"trainer-v2").fetch(request)));
            record("trainer.finished",{message:network});
            await this.update(word);
          } catch {
            failed=true;
            record("trainer.failed",{message:"No new neural weights. Check the trainer and retry."});
          }
        }
      }
      if (!owner) record("run.finished",{action});
      return true;
    } catch {
      failed=true;
      record(owner ? "conversation.failed" : "run.failed",{message:"Could not finish processing these examples."});
      return true;
    } finally {
      if (failed) meter.add({runFailed:1});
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
    if (this.ctx.storage.kv.get("handover")) return;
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
      const {rows,changed}=await this.ledger.measure("shared","replay",async meter=>{
        const bucket=this.bucket;
        const object=await bucket.get(key);
        if (!object) throw Error("Recording unavailable");
        const stage=(id:string,wav:Uint8Array)=>bucket.put(clipKey(id),wav,{onlyIf:new Headers({"If-None-Match":"*"})});
        const bytes=new Uint8Array(await object.arrayBuffer());
        const rows=key.startsWith("clips/") ? await standalone(key,bytes,stage) :
          await examples(key,bytes,()=>loadDetector(this.env.ASSETS),stage);
        // A local, calibration-only harness has neither binding. A deployed
        // trainer must still quarantine new clips if its key is missing.
        const changed=this.data.add(rows,!!(this.env.OPENAI_API_KEY || this.env.TRAINER_CONTAINER));
        this.ledger.labor(key,bytes);
        meter.words=[...changed];
        meter.add({replayedClips:rows.length,uploads:1});
        return {rows,changed};
      },info.retryCount ? {objectRequests:1} : {objectRequests:2,workerRequests:1,classA:1});
      for (const word of changed) {
        this.contexts.append(word,"samples.received",{count:rows.filter(r=>r.word===word).length});
        if (!registered(this.env).includes(word)) { this.changed("models"); continue; }
        if (this.env.OPENAI_API_KEY || this.env.TRAINER_CONTAINER) {
          await this.update(word);
          this.contexts.schedule(word);
        } else {
          this.contexts.schedule(word,0);
          if (!await this.run({word,kind:"schedule"},"",true)) await this.update(word);
        }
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
    let published = kv.get<string>("benchmark-version")===benchmarkVersion ? kv.get<number>("published-per-model") || 0 : 0;
    if (this.env.METRICS && published<Date.now()-day) {
      published=Date.now();
      publishBenchmarks(this.env.METRICS);
      kv.put("published-per-model",published);
      kv.put("benchmark-version",benchmarkVersion);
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
    const training=this.ctx.storage.kv.get<Training>("training") || {};
    const queue=this.contexts.queue();
    const reviews=new Map(queue.map(({word,due})=>[word,{at:Math.ceil(due/60000)*60000}]));
    return { ...history, release, today:feedback.today, truncated:feedback.truncated, ratings:feedback.rows,
      training:Object.fromEntries(Object.entries(training).filter(([word])=>this.announced(word))
        .map(([word,state])=>[word,{...state,review:reviews.get(word)}])) };
  }

  fetch() {
    const [client,server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server);
    return new Response(null,{ status:101, webSocket:client });
  }
  webSocketClose(ws:WebSocket) { ws.close(); }
  webSocketMessage(ws:WebSocket) { ws.close(1008,"Read only"); }
}
