import { type Job, type Turn, type Fact } from "../mind/loop.ts";
import { publicLogs } from "./journal";
import { model,prompt,decision,Agenda } from "./agent";
import { trainNetwork } from "./network";
import { screen } from "./screening";
import { initial, Ledger } from "./ledger";
import { Meter,trackedStorage,trackedBucket,planMeter } from "./meter";
import type { Units } from "./pricing";
import { Activity, type Rating } from "./activity";
import { Dataset, clipKey, type Training } from "./dataset";
import { loadDetector } from "./engine.js";
import { registered,shipped } from "./registry";
import { examples,standalone } from "./features.js";
import { Curriculum } from "./curriculum";
import { challenges,questions } from "./public/js/phrases.js";
import { selectionOf } from "./public/js/panels.js";
import { plainWords } from "./public/js/links.js";
import { series } from "./public/js/rates.js";
import { benchmarks,charts,reviewRows,release,dailyFeedback } from "./insights";
import type { Analytics } from "../mind/metrics";
import { sha256 } from "./public/js/recording.js";
import { types } from "../mind/events.ts";

const prefix = "private-recordings/v2/";
const day=86400000;
const digest=(key:string)=>sha256(new TextEncoder().encode(key));

export type Runtime={
  OPENAI_API_KEY?:string;
  WAKEWORD_OWNERS?:string;
  grants?:()=>Promise<string>;
  ASSETS:Fetcher;
  SESSIONS_R2:R2Bucket;
  trainer?:(req:Request)=>Promise<Response>;
  analytics?:Analytics;
  emit:(event:Fact)=>Promise<void>;
  arm:(at:number)=>Promise<void>;
  wait?:(job:Job)=>Promise<void>;
  launch:(job:Job)=>Promise<void>;
};
type Host=Pick<DurableObjectState,"storage">;
type Flight={job:Job; receipt:number; units:Units; after?:string; message?:string; planner?:number; sampleIds?:(string|null)[];launched?:boolean};

// Share only public data, never a Response body, a visitor ID or an
// arbitrary URL. Expire at UTC midnight even inside the five-second window.
class PublicReads<T> extends Map<string,{at:number,result:Promise<T>}> {
  async read(key:string,load:()=>Promise<T>) {
    const at=Date.now();
    let entry=this.get(key);
    if(!entry || entry.at+5000<=at || Math.floor(entry.at/day)!==Math.floor(at/day)) {
      entry={at,result:load()};
      this.set(key,entry);
    }
    try { return await entry.result; }
    catch(error) {
      if(this.get(key)===entry) this.delete(key);
      throw error;
    }
  }
}

// One materialized view per installation. All HTTP writes go through the
// context. Only reviewed clips and allowlisted run fields are readable.
export class Study {
  private data:Dataset;
  private ledger:Ledger;
  private curriculum:Curriculum;
  private activity:Activity;
  private agenda:Agenda;
  constructor(private ctx:Host,private env:Runtime) {
    const store=ctx.storage;
    this.data=new Dataset(store);
    this.activity=new Activity(store);
    this.agenda=new Agenda(store);
    this.curriculum=new Curriculum(store);
    this.ledger=new Ledger(ctx.storage.sql);
    ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS job(key TEXT PRIMARY KEY,state TEXT DEFAULT 'pending');
      CREATE TABLE IF NOT EXISTS proposal(id INTEGER PRIMARY KEY,name TEXT UNIQUE,phrase TEXT,at INTEGER,archived INTEGER DEFAULT 0);`);
  }
  private get kv(){ return this.ctx.storage.kv; }
  private get sql(){ return this.ctx.storage.sql; }
  // Browsers subscribe to invalidations only. Reconnecting clients always
  // query the current projection, so no per-visitor stream history is needed.
  private readonly listeners=new Set<(line:string)=>void>();
  private changed(view:"ratings"|"models") {
    this.shared.clear();
    for(const k of this.panels.keys()) if(k.startsWith("training/") ||
      (view==="ratings" ? k.startsWith("feedback/") : k.startsWith("runs/"))) this.panels.delete(k);
    if (this.listeners.size) {
      this.pending.add(view);
      this.flush();
    }
  }

  async vote(pack:string,{key,vote}:Rating) {
    const idempotencyKey="vote/"+await digest(pack+"/"+key);
    const commit=()=>this.env.emit({type:types.vote,payload:{pack,key,vote},idempotencyKey});
    if (pack!==release) return commit();
    await this.ledger.measure(vote.target||vote.word,"feedback",commit,{workerRequests:1,objectRequests:1});
  }
  async upload(key:string,index=true) {
    // Neither the receipt (a bearer capability) nor an R2 path belongs in an event.
    const id=await digest("index/"+key);
    if(index) {
      if(this.sql.exec("SELECT 1 FROM job WHERE key=?",key).toArray().length) return;
      this.kv.put("receipt/"+id,key);
    }
    await this.env.emit({type:types.upload,payload:{id},idempotencyKey:"upload/"+id});
  }
  async propose(phrase:string,note="") {
    if (this.sql.exec("SELECT 1 FROM journal WHERE kind='proposal.submitted' AND at>? LIMIT 1 OFFSET 199",Date.now()-day).toArray().length ||
        this.sql.exec("SELECT 1 FROM proposal WHERE archived=0 LIMIT 1 OFFSET 999").toArray().length) return false;
    const name=phrase.toLowerCase();
    const old=this.sql.exec("SELECT 1 FROM proposal WHERE name=?",name).toArray().length;
    if (old && (!note || this.sql.exec("SELECT 1 FROM journal WHERE word=? AND kind='proposal.submitted' AND json_extract(body,'$.note')=? LIMIT 1",name,note).toArray().length)) return true;
    await this.env.emit({type:types.proposal,payload:{phrase,note},idempotencyKey:"proposal/"+await digest(JSON.stringify([name,note]))});
    return true;
  }
  async proposals(archive?:number) {
    if (archive) await this.env.emit({type:types.archive,payload:{id:archive}});
    const sql=this.sql;
    const items=sql.exec(`SELECT id,phrase,at,(SELECT group_concat(NULLIF(json_extract(body,'$.note'),''),char(10))
        FROM journal WHERE word=proposal.name AND kind='proposal.submitted') AS note
        FROM proposal WHERE archived=0 ORDER BY id LIMIT 50`).toArray();
    return {items,total:Number(sql.exec("SELECT count(*) AS n FROM proposal WHERE archived=0").one().n)};
  }

  // Updates and cursor commit together. The engine can redeliver a batch
  // after an eviction. It cannot count the work or claim a second slot.
  project(event:Fact) {
    const {sql,kv}=this;
    if(event.offset!<=(kv.get<number>("projection")??0)) return;
    this.ctx.storage.transactionSync(()=>{
      const at=Date.parse(event.createdAt!),p=event.payload;
      switch(event.type) {
        case types.vote: {
          const {pack,vote,key}=p;
          const current=pack===release;
          const activity=current?this.activity:new Activity(this.ctx.storage,pack);
          if(!activity.add({key,vote,updated:at})) break;
          if(current) {
            const {target,word,phrase,label}=vote;
            if(this.env.OPENAI_API_KEY && target && phrase && !questions.has(phrase) && label!=="wake") {
              this.agenda.schedule(target);
              if(word!==target && label==="fp") this.agenda.schedule(word);
            }
            this.changed("ratings");
          }
          break;
        }
        case types.proposal: {
          const name=p.phrase.toLowerCase();
          this.agenda.append(name,"proposal.submitted",{word:p.phrase,note:p.note});
          sql.exec(`INSERT INTO proposal(name,phrase,at) VALUES(?,?,?) ON CONFLICT(name) DO UPDATE SET archived=0`,name,p.phrase,at);
          break;
        }
        case types.archive:
          for(const {name} of sql.exec<{name:string}>("UPDATE proposal SET archived=1 WHERE id=? AND archived=0 RETURNING name",p.id))
            this.agenda.append(name,"proposal.archived",{id:p.id});
          break;
        case types.upload: {
          const key=kv.get<string>("receipt/"+p.id);
          if (key) sql.exec("INSERT OR IGNORE INTO job(key) VALUES(?)",key);
          break;
        }
        case types.lab:
          // Only a member can append this event. The public API cannot
          // create a slot, name a command or start a lab process.
          if (this.agenda.reserveLab(p.recipe,at)) this.shared.clear();
          break;
        case types.review: this.agenda.schedule(p.word,p.delay); this.shared.clear();break;
        case types.edited: {
          if(this.data.edit(p.word,p.id,p.action)) {
            this.agenda.append(p.word,"sample.changed",{id:p.id,action:p.action,actor:p.actor});
            this.agenda.schedule(p.word);
            kv.put("edit/"+p.change,true);
            this.changed("models");
          }
          break;
        }
        case types.estimate:
          this.ledger.noteEstimate(p);
          this.changed("models");
          break;
        case types.finished:
        case types.promoted: this.changed("models");break;
        case types.indexed:
          for(const {word,count} of p.items) {
            this.agenda.append(word,"samples.received",{count});
            if (registered(this.env).includes(word)) this.agenda.schedule(word,this.env.OPENAI_API_KEY?15000:0);
          }
          this.changed("models");
          break;
        case types.tick: {
          this.shared.clear();
          kv.delete("armed");
          const next=this.agenda.next();
          if (next && next.due<=Date.now() && !kv.get("flight/"+next.word))
            this.reserve(next.word,"slot-"+event.offset,"schedule");
          break;
        }
        case types.question: this.reserve(p.word,p.id,"owner");break;
      }
      kv.put("projection",event.offset);
    });
  }
  recognizes(word:string,id:string) { return this.curriculum.has(word,id); }
  private readonly shared=new PublicReads<string>();
  async phrases(words:string[],focus="",play=false) {
    const read=async()=>{
      const deck=this.curriculum.deck(words,focus);
      if (play) return JSON.stringify({...deck,lines:deck.lines.map(p=>p.suggested || p.trials ? p : p.id)});
      const choices=this.activity.preferences();
      const data=await this.env.analytics?.read("preferences",release,choices,c=>c.word+"|"+c.ending);
      return JSON.stringify({...deck,preferences:(data?.rows??choices).filter(c=>words.includes(c.word)),
        preferencesSource:data?.source??"projection",runs:Object.fromEntries(words.map(w=>[w,this.agenda.summary(w)]))});
    };
    const standard=words.length===plainWords.length && plainWords.every(w=>words.includes(w));
    return standard && !focus ? this.shared.read(play?"play":"deck",read) : read();
  }

  clips(word:string,after:string) { return this.data.clips(word,after); }
  forOwner(word:string,id:string) { return this.data.visible(word,id,true); }
  visible(word:string,id:string) { return this.data.visible(word,id); }
  private announced(word:string) {
    return shipped.includes(word) || this.sql.exec(
      `SELECT 1 FROM publication WHERE word=?
        UNION ALL SELECT 1 FROM catalog WHERE word=? AND public=1 AND excluded=0 LIMIT 1`,
      word,word).toArray().length>0;
  }

  private review(word:string) {
    // Return only the public queue minute and dataset readiness. Do not
    // expose a private grant, request, journal entry or exact trigger time.
    const due=this.agenda.queue().find(q=>q.word===word)?.due;
    const state=this.kv.get<Training>("training")?.[word];
    return {at:due ? Math.ceil(due/60000)*60000 : null,needsFit:state?.needsFit || false,
      ...(state?.train ? {signals:state.signals,negatives:state.negatives} : {})};
  }
  releases(word:string,after:string,requested=""):object {
    const page=this.data.releases(word,after,requested);
    const announced=this.announced(word);
    const archived=announced && !after ? initial(word) : null;
    const comparison=archived && "comparison" in archived ? archived.comparison : undefined;
    return {...page,review:announced ? this.review(word) : null,comparison};
  }
  published(word:string,id:string,ext:string) { return this.data.published(word,id,ext); }

  private restoring?:Promise<boolean>;
  async costs(word:string,before=0,runBefore=0,log=false) {
    // A grant or a private recording must not give away an unannounced word.
    if (word!=="shared" && !this.announced(word)) return null;
    if (!this.kv.get("timing-ready")) {
      this.restoring??=this.ledger.recover(this.env.SESSIONS_R2).finally(()=>{ this.restoring=undefined; });
      if (await this.restoring) this.kv.put("timing-ready",true);
    }
    const report=this.ledger.report(word,this.kv.get<Training>("training")?.[word],before,runBefore);
    const journal=publicLogs(this.sql,word,report.runs,!report.runBefore);
    // Historic pages are slices of an old ledger. Never let a page cursor
    // replace today's complete chart or trigger writes for arbitrary URLs.
    const mode=before || runBefore ? "page" : "full";
    return {...report,...await charts(report,journal.runs,this.env.analytics,mode),review:this.review(word),...(log ? journal : {})};
  }
  // Share the join as well as the Analytics query. A gallery with a hundred
  // viewers should still assemble the public journals only once per change.
  private readonly panels=new PublicReads<Awaited<ReturnType<Study["snapshot"]>>>();
  // Each panel is a narrow read, shared by the public route and signed-in
  // widgets. Take no SQL, context name or callback URL from either surface.
  async panel(name:string,target="") {
    const choice=selectionOf(name,target);
    if (!choice) return null;
    return this.panels.read(choice.panel+"/"+choice.word,()=>this.snapshot(choice));
  }
  private async snapshot(choice:{panel:string,word:string}) {
    const {panel,word}=choice;
    const words=word?[word]:plainWords;
    switch(panel) {
      case "scores": {
        const b=await benchmarks(this.env.analytics);
        return {...choice,source:b.source,words:Object.fromEntries(words.map(w=>[w,series(b,w)]))};
      }
      case "feedback": {
        const result=await this.ratings("",false);
        return {...choice,source:"source" in result?result.source:"projection",today:result.today,
          rows:dailyFeedback(result.rows,words)};
      }
      case "runs": {
        const rows=plainWords.flatMap(word=>{
          const {runs}=this.ledger.receipts(word);
          const {runs:logs}=publicLogs(this.sql,word,runs,false);
          return reviewRows(runs,logs).map(r=>({...r,word}));
        }).sort((a,b)=>b.started-a.started);
        const data=await this.env.analytics?.read("runs","all_words",rows,r=>r.word+"|"+r.run);
        return {...choice,release,source:data?.source??"projection",
          rows:(data?.rows??rows).filter(row=>words.includes(row.word)).slice(0,40)};
      }
      case "training": {
        const bill=await this.costs(word);
        if(!bill) return null;
        const {series,effort,source,missing,earlierModelCalls}=bill;
        return {...choice,source,series,effort,partial:!!(missing||earlierModelCalls)};
      }
    }
    return null;
  }
  method(id:string) { return this.ledger.method(id); }

  // Private accounting for the optional Forge and Studio provider calls.
  beginTool(word:string,stage:"synthesis"|"alignment"|"transcription"|"sandbox") {
    return this.ledger.begin(word,stage);
  }
  async finishTool(n:number,word:string,units:Units,failed:boolean) {
    this.ledger.finish(n,word,units,failed);
    this.changed("models");
  }

  receipt(id:string) {
    const key=prefix+id+".iwr";
    const job=this.sql.exec<{state:string}>("SELECT state FROM job WHERE key=?",key).toArray()[0];
    if (!job) return null;
    return {state:job.state,...this.data.receipt(key)};
  }

  private next() {
    return this.sql.exec<{key:string}>(
      "SELECT key FROM job WHERE state='pending' ORDER BY rowid LIMIT 1").toArray()[0];
  }

  private measured(bill:Meter) {
    return {
      data:new Dataset(trackedStorage(this.ctx.storage,bill),bill,this.data),
      bucket:trackedBucket(this.env.SESSIONS_R2,bill),
    };
  }
  private async update(word:string,train=false,parent?:Meter) {
    const record=await this.ledger.measure(word,train?"calibration":"evaluation",async bill=>{
      const {data,bucket}=this.measured(bill);
      const value=await data.score(word,bucket,train);
      const kv=trackedStorage(this.ctx.storage,bill).kv;
      kv.put("training",{...kv.get<Training>("training"),[word]:value});
      return value;
    },{},parent);
    this.changed("models");
    return record;
  }

  manager(word:string,after:string):object {
    return { ...this.data.clips(word,after,true),...this.agenda.read(word),
      training:this.kv.get<Training>("training")?.[word] || null };
  }


  async edit(word:string,id:string,action:string,actor:string) {
    const change=crypto.randomUUID();
    await this.env.emit({type:types.edited,payload:{word,id,action,actor,change}});
    if (!this.kv.delete("edit/"+change)) return false;
    await this.update(word);
    return true;
  }
  async requestTraining(word:string) {
    const training=await this.update(word);
    if ((!training.signals || !training.negatives) && !this.data.candidates(word).length) return false;
    await this.env.emit({type:types.review,payload:{word,delay:0}});
    return true;
  }
  async ask(word:string,message:string,after:string) {
    const id=crypto.randomUUID();
    this.kv.put("question/"+id,{message,after});
    try {
      await this.env.emit({type:types.question,payload:{id,word}});
      const ticket=this.kv.get<Job>("accepted/"+id);
      if(!ticket) return false;
      await this.env.wait?.(ticket);
      return true;
    } finally {
      this.kv.delete("question/"+id);
      this.kv.delete("accepted/"+id);
    }
  }
  private reserve(word:string,id:string,kind:Job["kind"]) {
    const request=this.kv.get<{message:string,after:string}>("question/"+id);
    if (kind==="owner" && !request) return;
    if (!this.agenda.start({word,kind})) return;
    const run=kind==="owner" ? 0 : this.sql.exec<{n:number}>("SELECT COALESCE(MAX(run),0)+1 AS n FROM expense WHERE word=?",word).one().n;
    const job={id,word,kind,run,started:Date.now()};
    const receipt=this.ledger.begin(word,kind==="owner"?"conversation":"context",run);
    this.kv.put("flight/"+word,{job,receipt,units:{objectRequests:1,workerRequests:Number(kind==="owner")},...request});
    if(kind==="owner") {
      this.kv.put("accepted/"+id,job);
      this.agenda.append(word,"owner.asked",{run,message:request!.message});
    } else this.agenda.append(word,"run.started",{run,source:kind});
  }

  private async schedule() {
    const head=this.agenda.next();
    const due=this.next()?Date.now()+250:head && !this.kv.get("flight/"+head.word)?head.due:undefined;
    const expires=Array.from(this.kv.list<Flight>({prefix:"flight/"}),([,v])=>v.job.started+300000);
    const at=Math.min(due??Infinity,...expires);
    if(!Number.isFinite(at)) return;
    const armed=this.kv.get<number>("armed");
    if(armed && armed<=at && armed>=Date.now()-1000) return;
    const next=Math.max(Date.now()+100,at);
    await this.env.arm(next);
    this.kv.put("armed",next);
  }

  // At the head (also on revival), redeliver an unacknowledged launch with
  // the same ticket. The app clock coalesces *all* words and wake-ups.
  async drive() {
    // Arm recovery before making a remote call, including a first install.
    await this.schedule();
    for(const [key,flight] of this.kv.list<Flight>({prefix:"flight/"})) {
      const {job}=flight;
      if(job.started+300000<=Date.now()) {
        await this.execute({job,step:"finish",input:{failed:true},since:Date.now()});
      } else if (!flight.launched) {
        await this.env.launch(job);
        const saved=this.kv.get<Flight>(key);
        if (saved?.job.id===job.id) this.kv.put(key,{...saved,launched:true});
      }
    }
  }

  // The SQL ledger and sample data stay here. A coach gets only aggregate
  // evidence, an opaque ticket and its own results. Retain one receipt per
  // step until its echo arrives. Never retry an interrupted paid effect blind.
  private inFlight=new Map<string,Promise<object>>();
  async execute(turn:Turn):Promise<object> {
    const {job,step}=turn;
    const key="step/"+job.word+"/"+step;
    const old=this.kv.get<{id:string,result?:object}>(key);
    if (old?.id===job.id) {
      if (old.result) return old.result;
      const active=this.inFlight.get(key);
      if(active) return active;
      if(step!=="finish") throw Error("Unsettled step");
    }
    const current=this.kv.get<Flight>("flight/"+job.word);
    if (!current || current.job.id!==job.id || current.job.kind!==job.kind ||
        current.job.run!==job.run) throw Error("Expired turn");
    const meter=new Meter();
    meter.run=job.run;
    this.kv.put(key,{id:job.id});
    const work=this.perform(current,turn,meter).then(result=>{
      this.kv.put(key,{id:job.id,result});
      return result;
    }).finally(()=>{
      this.inFlight.delete(key);
      if (this.kv.get<Flight>("flight/"+job.word)?.job.id===job.id) {
        const units=meter.close();
        for(const [k,v] of Object.entries(units)) current.units[k]=(current.units[k]||0)+v;
        this.kv.put("flight/"+job.word,current);
      }
      this.changed("models");
    });
    this.inFlight.set(key,work);
    return work;
  }


  private async perform(flight:Flight,{job,step,input,since}:Turn,meter:Meter) {
    const {word,kind,run}=job;
    const owner=kind==="owner";
    const record=(stage:string,body:object={})=>this.agenda.append(word,stage,{...body,run});
    const state=()=>this.kv.get<Training>("training")?.[word];
    switch(step) {
      case "screen": {
        const batch=this.data.candidates(word);
        if(!batch.length) return {queued:0};
        record("screening.started",{model,queued:batch.length});
        try {
          const key=this.env.OPENAI_API_KEY;
          if(!key) throw Error("No reviewer");
          const result=await this.ledger.measure(word,"screening",bill=>{
            const {data,bucket}=this.measured(bill);
            return screen(key,word,batch,data,bucket,bill);
          },{},meter);
          record("screening.finished",result);
          if (this.data.candidates(word).length) this.agenda.schedule(word);
          return result;
        } catch {record("screening.failed");throw Error("Unable to verify samples");}
      }
      case "evaluate": {
        record("evaluation.started");
        const training=await this.update(word,false,meter);
        record("evaluation.finished",{train:training.train,validation:training.validation,pending:training.pending});
        if (!this.env.OPENAI_API_KEY) return {needsFit:!owner&&training.needsFit};
        const bank=this.curriculum.bank(word);
        const evidence={training,deckSize:bank.length,practice:this.curriculum.policy(word),
          confusions:this.curriculum.confusions(word),
          syntheticChallenges:owner ? undefined : challenges(word),
          generated:bank.filter(p=>p.suggested && p.trials).slice(0,12).map(({id,text,trials,failures})=>({id,text,trials,failures})),
          trouble:bank.filter(p=>p.trials).slice(0,20).map(({id,text,trials,failures,misses,falseWakes})=>({id,text,trials,failures,misses,falseWakes})),
          examples:bank.slice(0,14).map(p=>p.text)};
        const clips=owner?this.data.clips(word,flight.after||"",true).clips:[];
        flight.sampleIds=clips.map(c=>c.split==="test" || c.pending?null:c.id);
        const conversation=owner ? {
          message:flight.message,samples:clips.flatMap(({label,split,excluded,peak,pending},i)=>split==="test" ? [] :
            [{sample:i+1,label,split,excluded,pending,peak}]),
          recent:this.agenda.read(word).history.filter(e=>e.message).slice(-8).map(e=>({kind:e.kind,message:e.message.slice(0,600)}))
        } : undefined;
        record("agent.requested",{model});
        flight.planner=this.ledger.begin(word,"planner",run);
        return {request:prompt(word,evidence,Date.now(),conversation)};
      }
      case "decide": {
        const planner=planMeter(input.usage,input.attempt,model);
        const training=state()!;
        try {
          if (!input.ok) throw Error("No plan");
          const turn=decision(input.text);
          const action=turn.action;
          const inserted=owner ? 0 : this.curriculum.add(word,turn.phrases);
          const practice=owner ? undefined : this.curriculum.revise(word,turn.practice,this.curriculum.bank(word));
          const edits=owner ? turn.edits.slice(0,12).flatMap(e=>{
            const id=flight.sampleIds?.[e.sample-1];
            return id ? [{id,action:e.action}] : [];
          }) : [];
          record("agent.replied",{message:turn.message,action,inserted,edits,practice,model});
          if(!owner) {
            this.agenda.summarize(word,"complete",inserted);
            meter.add({wakeExamples:training.signals,quietExamples:training.negatives,linesAdded:inserted,
              planTrain:Number(action==="train_release"),planRefresh:Number(action==="refresh"),planWait:Number(action==="wait")});
          } else if (action!=="wait") this.agenda.schedule(word);
          this.ledger.finish(flight.planner!,word,planner.close(),false);
          return {action,inserted,light:turn.effort==="light",network:!!this.env.trainer,
            train:!!(!owner && action==="train_release" && training.signals && training.negatives)};
        } catch {
          this.ledger.finish(flight.planner!,word,planner.close(),true);
          record("agent.failed",{message:"Model unavailable"});
          if (!owner) this.agenda.summarize(word,"unavailable");
          return {failed:true,action:"wait",train:!owner && training.needsFit,light:true,network:!!this.env.trainer};
        }
      }
      case "calibrate": {
        if(owner) throw Error("Private conversation cannot train");
        const previous=state()!.version;
        record("calibration.started");
        const score=await this.update(word,true,meter);
        if(score.version>previous) record("release.published",{version:score.version,train:score.train});
        return {version:score.version,train:score.train};
      }
      case "fit": {
        if (owner || !this.env.trainer) throw Error("No neural trainer");
        record("trainer.started");
        try {
          const network=await this.ledger.measure(word,"network",bill=>{
            const {data,bucket}=this.measured(bill);
            return trainNetwork(data,bucket,word,input.light,this.env.trainer!,bill);
          },{},meter);
          record("trainer.finished",{message:network});
          await this.update(word);
          return {network};
        } catch {
          record("trainer.failed",{message:"No new neural weights. Check the trainer and retry."});
          throw Error("Trainer failed");
        }
      }
      case "finish": {
        const failed=!!input.failed;
        // End the reservation once even when the acknowledgement is retried.
        if(!owner) {
          record(failed?"run.failed":"run.finished",{action:input.action??"wait"});
          this.agenda.finishScheduled(word,failed);
        }
        this.ledger.finish(flight.receipt,word,{...flight.units,...(failed?{runFailed:1}:{})},false);
        this.agenda.done(word);
        this.kv.delete("flight/"+word);
        return {failed,run};
      }
      default: throw Error("Unknown command");
    }
  }


  // A projection is cheap. Replay of confirmed uploads runs separately so a
  // slow voice file never blocks an incoming vote. No periodic bucket scan.
  async replay() {
    const task=this.next();
    if(!task) return;
    const {key}=task;
    let state="complete";
    const token=await digest("index/"+key);
    try {
      const {rows,changed}=await this.ledger.measure("shared","replay",async meter=>{
        const {bucket,data}=this.measured(meter);
        const object=await bucket.get(key);
        if(!object) throw Error("Missing recording");
        const stage=(id:string,wav:Uint8Array)=>bucket.put(clipKey(id),wav,{onlyIf:new Headers({"If-None-Match":"*"})});
        const bytes=new Uint8Array(await object.arrayBuffer());
        const rows=key.startsWith("clips/") ? await standalone(key,bytes,stage) :
          await examples(key,bytes,()=>loadDetector(this.env.ASSETS),stage);
        const changed=data.add(rows,!!(this.env.OPENAI_API_KEY || this.env.trainer));
        this.ledger.labor(key,bytes);
        meter.words=[...changed];
        meter.add({replayedClips:rows.length,uploads:1});
        return {rows,changed};
      },{objectRequests:2,workerRequests:1,classA:1});
      const items=[];
      for (const word of changed) {
        if (registered(this.env).includes(word)) await this.update(word);
        items.push({word,count:rows.filter(r=>r.word===word).length});
      }
      await this.env.emit({type:types.indexed,payload:{id:token,items},idempotencyKey:"indexed/"+token});
      if(!changed.size) state="excluded";
    } catch {
      const n=(this.kv.get<number>("attempt/"+token)??0)+1;
      if(n<5) { this.kv.put("attempt/"+token,n); return; }
      state="failed";
    }
    this.sql.exec("UPDATE job SET state=? WHERE key=?",state,key);
    this.kv.delete("attempt/"+token);
    this.kv.delete("receipt/"+token);
  }

  async ratings(exclude="",withSessions=true,pack=release) {
    const activity=pack===release ? this.activity : new Activity(this.ctx.storage,pack);
    const result=await activity.read(this.env.SESSIONS_R2,pack,exclude,withSessions);
    // Individual session summaries and comparisons excluding the caller
    // stay in the transaction store. Only complete, anonymous buckets leave.
    if(exclude || pack!==release || !this.env.analytics) return result;
    const readings=await this.env.analytics.read("feedback",release,result.rows,row=>
      [row.day,row.source,row.mode,row.variant,row.word,row.target].join("|"));
    return {...result,...readings};
  }

  progress() {
    return this.shared.read("progress",async()=>JSON.stringify(await this.progressData()));
  }
  private async progressData() {
    const [history,feedback] = await Promise.all([benchmarks(this.env.analytics),this.ratings("",false)]);
    const training=this.kv.get<Training>("training") || {};
    const queue=this.agenda.queue();
    const queued=this.data.queued();
    const reviews=new Map(queue.map(({word,due})=>[word,{at:Math.ceil(due/60000)*60000}]));
    // A vote can queue a first review long before the first evaluation.
    // Join it at read time without creating a checkpoint or billing a fit.
    const words=new Set([...Object.keys(training),...reviews.keys()]);
    const empty:Training[string]={train:0,signals:0,negatives:0,validation:0,test:0,pending:0,
      needsFit:false,version:0,baseline:null,scores:[]};
    return { ...history, release, today:feedback.today, truncated:feedback.truncated, ratings:feedback.rows,
      ratingsSource:"source" in feedback ? feedback.source : "projection",
      training:Object.fromEntries([...words].filter(word=>this.announced(word))
        .map(word=>[word,{...(training[word]??empty),queued:queued.get(word)??0,review:reviews.get(word)}])) };
  }

  // One heartbeat per app while there are subscribers. A burst still
  // commits every vote, but browsers only need the most recent totals.
  private readonly pending=new Set<"ratings"|"models">();
  private heartbeat?:ReturnType<typeof setInterval>;
  private last=0;
  private flush() {
    const now=Date.now();
    if(now-this.last < (this.pending.size ? 250 : 8000)) return;
    this.last=now;
    const message=[...this.pending].map(v=>"data: "+v+"\n\n").join("") || ": keepalive\ndata: pulse\n\n";
    this.pending.clear();
    for(const send of this.listeners) send(message);
  }

  live() {
    const listeners=this.listeners,encoder=new TextEncoder();
    let disconnect:()=>void;
    const body=new ReadableStream({
      start:controller=>{
        const send=(line:string)=>{
          // A slow or disconnected viewer can never block a vote.
          try {
            if((controller.desiredSize??0)<-16) {disconnect();controller.close();return;}
            controller.enqueue(encoder.encode(line));
          } catch {disconnect();}
        };
        disconnect=()=>{
          if(!listeners.delete(send) || listeners.size) return;
          clearInterval(this.heartbeat);
          this.heartbeat=undefined;
          this.pending.clear();
        };
        if(!listeners.size) {
          this.last=Date.now()-250;
          this.heartbeat=setInterval(()=>this.flush(),250);
        }
        listeners.add(send);
        send(": subscribed\n\n");
      },
      cancel(){disconnect();},
    });
    return new Response(body,{headers:{"Content-Type":"text/event-stream","Cache-Control":"no-store, no-transform"}});
  }
}
