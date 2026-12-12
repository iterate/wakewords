import { DurableObject } from "cloudflare:workers";
import { Activity, type Rating } from "./activity";
import { Dataset, type Training } from "./dataset";
import { loadDetector } from "./engine.js";
import { examples } from "./features.js";
import { benchmarks, publishBenchmarks, release } from "./insights";
import type { Env } from "./worker";

type Change = { type:"rating"; entry:Rating } | { type:"contribution"; key:string };
const prefix = "private-recordings/v2/";
const day = 86400000;

// One context per frozen detector. Only the Worker can append, after R2
// commits. WebSockets receive invalidations, never private event payloads.
export class WordLab extends DurableObject<Env> {
  private data:Dataset;
  private activity:Activity;
  private chart?:ReturnType<typeof benchmarks>;
  private expires = 0;

  constructor(ctx:DurableObjectState, env:Env) {
    super(ctx,env);
    this.data = new Dataset(ctx.storage);
    this.activity = new Activity(ctx.storage);
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS job (key TEXT PRIMARY KEY, state TEXT DEFAULT 'pending')");
  }

  private changed(view:"ratings"|"models") {
    for (const ws of this.ctx.getWebSockets()) {
      try { ws.send(view); } catch { ws.close(1011); }
    }
  }

  async append(event:Change) {
    if (event.type==="rating") {
      if (this.activity.add(event.entry)) this.changed("ratings");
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
    if (this.next() && await this.ctx.storage.getAlarm()===null) {
      await this.ctx.storage.setAlarm(Date.now()+250);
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
    if (!task) return;
    const {key} = task;
    const {sql,kv} = this.ctx.storage;
    let state = "complete";
    try {
      const bucket = this.env.SESSIONS_R2;
      const object = await bucket.get(key);
      if (!object) throw Error("Recording unavailable");
      const rows = await examples(key,new Uint8Array(await object.arrayBuffer()),()=>loadDetector(this.env.ASSETS));
      const changed = this.data.add(rows);
      const training = kv.get<Training>("training") || {};
      for (const word of changed) training[word] = await this.data.score(word,bucket);
      kv.put("training",training);
      if (changed.size) this.changed("models");
      else state = "excluded";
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
