import { SHARED_WORDS } from "./recordings.ts";
import { sha256 } from "./public/js/recording.js";
import { questions } from "./public/js/phrases.js";

// Keep the original rating events, revisions and effort. A policy choice
// is neither a correct answer nor a detector error, even in older sessions.
export const questionIds=JSON.stringify([...questions.keys()]);
export const graded="(phrase IS NULL OR phrase NOT IN (SELECT value FROM json_each(?)))";

const DAY = 86400000;
const SOURCES = ["studio", "quick", "hold"];
const MODES = ["mix", "free", "words", "commands", "quiet", "guided", "custom"];
const VARIANTS = ["default", "subset", "adjusted"];
const LABELS = ["wake", "tp", "fp", "fn", "tn", "removed"] as const;
type Label = typeof LABELS[number];
type Vote = { workMs?:number, position?:number, phrase?:string, day: number, word: string, target: string | null, source: string, mode: string, variant: string, label: Label };
type Input = Vote & { id: string, revision: number, round: string };
type Word = Pick<Vote, "word"> & Partial<Record<Label, number>>;
export type Rating = { key:string; vote:Vote; updated:number; duplicate?:boolean };
const allowed = "day id label mode revision round source target variant word";
const uuid = (s: string) => typeof s === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(s);
const digest = (s: string) => sha256(new TextEncoder().encode(s));
const response = (data: object, status = 200) => Response.json(data, {
  status, headers: { "Cache-Control": "no-store" },
});
const invalid = () => response({ error: "Invalid feedback event" }, 400);
const datePrefix = (day: number) => String(999999 - day).padStart(6, "0");

function valid(v: Input, today: number) {
  return v && Object.keys(v).filter(k=>!["phrase","workMs","position"].includes(k)).sort().join(" ") === allowed &&
    ((!Object.hasOwn(v,"workMs") && !Object.hasOwn(v,"position")) ||
      (["tp","fp","tn","fn"].includes(v.label) && v.mode!=="free" &&
        typeof v.workMs==="number" && Number.isInteger(v.workMs) && v.workMs>0 && v.workMs<=300000 && v.workMs%100===0 &&
        typeof v.position==="number" && Number.isInteger(v.position) && v.position>=0 && v.position<10000)) &&
    (!Object.hasOwn(v,"phrase") || (v.mode==="mix" && ["quick","hold"].includes(v.source) && v.target!==null &&
      typeof v.phrase==="string" && /^p[a-f0-9]{8}$/.test(v.phrase))) &&
    uuid(v.id) && uuid(v.round) &&
    Number.isInteger(v.revision) && v.revision >= 0 && v.revision < 10000 &&
    Number.isInteger(v.day) && v.day <= today + 1 && v.day >= today - 365 &&
    SHARED_WORDS.has(v.word) && (v.target === null || SHARED_WORDS.has(v.target)) &&
    SOURCES.includes(v.source) && MODES.includes(v.mode) && VARIANTS.includes(v.variant) &&
    LABELS.includes(v.label) && !(v.label === "removed" && v.revision === 0);
}

export async function submitEvent(request: Request, r2: R2Bucket|null, pack: string, committed?:(entry:Rating)=>Promise<void>, known?:(word:string,id:string)=>Promise<boolean>) {
  if (request.method !== "POST") return response({ error: "POST only" }, 405);
  const origin = request.headers.get("Origin");
  if (origin && origin !== new URL(request.url).origin) return response({ error: "Origin" }, 403);
  const length = Number(request.headers.get("Content-Length"));
  if (!request.headers.get("Content-Type")?.startsWith("application/json") || length < 1 ||
      length > 512 || request.headers.has("Content-Encoding")) return invalid();
  let raw: Input;
  try { raw = await request.json(); } catch { return invalid(); }
  if (!valid(raw, Math.floor(Date.now() / DAY))) return invalid();
  if (raw.phrase && !await known?.(raw.target!,raw.phrase)) return invalid();
  // Store only hashes of the two independent, short-lived random tokens.
  // A round is one practice run. It has no relationship to a recording receipt.
  const { id, revision, round, ...vote } = raw;
  const [run, opaque] = await Promise.all([digest(pack + round), digest(id)]);
  const suffix = `${datePrefix(vote.day)}/${run}/${opaque}/${String(revision).padStart(4, "0")}`;
  if (!r2) {
    try { await committed!({key:suffix,vote,updated:0}); }
    catch (error) {
      if ((error as {code?:string}).code==="IDEMPOTENCY_CONFLICT") return response({error:"Conflicting revision"},409);
      throw error;
    }
    return response({ok:true});
  }
  const key = "activity/v1/"+pack+"/"+suffix;
  const encoded = JSON.stringify(vote);
  // Distinct keys for revisions, so racing network requests cannot resurrect
  // obsolete labels. Replays of a request write exactly one event.
  const stored = await r2.put(key, encoded, {
    onlyIf: new Headers({ "If-None-Match": "*" }),
    httpMetadata: { contentType: "application/json" }, customMetadata: { vote: encoded },
  });
  const object = stored || await r2.head(key);
  if (!object || (!stored && object.customMetadata?.vote !== encoded)) {
    return response({ error: "Conflicting revision" }, 409);
  }
  await committed?.({key:suffix,vote,updated:object.uploaded.getTime(),...(!stored && {duplicate:true})});
  return response({ ok: true });
}

export async function dashboard(request: Request, pack: string, read: (exclude:string)=>Promise<object>) {
  if (request.method !== "GET") return response({ error: "GET only" }, 405);
  const omit = request.headers.get("X-Exclude-Round");
  if (omit !== null && !uuid(omit)) return invalid();
  return response(await read(omit ? await digest(pack + omit) : ""));
}

type Group = Omit<Vote,"label"> & { counts:string };
type Summary = Omit<Vote,"target"|"label"|"word"> & { words:Word[] };
const day = () => Math.floor(Date.now()/DAY);

// One index per detector release. Store the newest revision even when it
// removes a vote, so a delayed original cannot bring it back.
export class Activity {
  private store:DurableObjectStorage;
  private scan?:Promise<boolean>;
  private cache?:ReturnType<Activity["totals"]>;
  private sessions?:ReturnType<Activity["rounds"]>;

  private archive:string;
  constructor(store:DurableObjectStorage,archive="") {
    this.archive=archive;
    this.store = store;
    store.sql.exec(`CREATE TABLE IF NOT EXISTS verdict(
      day INTEGER, run TEXT, id TEXT, rev INTEGER, updated INTEGER,
      source TEXT, mode TEXT, variant TEXT, word TEXT, target TEXT, label TEXT,
      PRIMARY KEY(day,run,id))`);
    store.sql.exec(`CREATE TABLE IF NOT EXISTS effort(
      run TEXT, position INTEGER, word TEXT, day INTEGER, ms INTEGER, PRIMARY KEY(run,position));
      CREATE INDEX IF NOT EXISTS effort_by_word ON effort(word,day)`);
    if (!store.sql.exec("PRAGMA table_info(verdict)").toArray().some(c=>c.name==="phrase"))
      store.sql.exec("ALTER TABLE verdict ADD COLUMN phrase TEXT");
    if (!store.sql.exec("PRAGMA table_info(verdict)").toArray().some(c=>c.name==="archive"))
      store.sql.exec("ALTER TABLE verdict ADD COLUMN archive TEXT DEFAULT ''");
  }

  add({key,vote:v,updated}:Rating) {
    const [,run,id,revision] = key.split("/");
    // Corrections can arrive before the original. Credit the prompt once,
    // regardless of arrival order, later edits or replay of an R2 page.
    if (!this.archive && v.workMs) this.store.sql.exec("INSERT OR IGNORE INTO effort VALUES(?,?,?,?,?)",
      run,v.position!,v.target || v.word,v.day,v.workMs);
    const changed = this.store.sql.exec(`INSERT INTO verdict VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(day,run,id) DO UPDATE SET rev=excluded.rev, updated=excluded.updated,
      source=excluded.source, mode=excluded.mode, variant=excluded.variant,
      word=excluded.word, target=excluded.target, label=excluded.label, phrase=excluded.phrase
      WHERE excluded.rev>verdict.rev`,
      v.day,run,id,Number(revision),updated,v.source,v.mode,v.variant,v.word,v.target,v.label,v.phrase || null,this.archive).rowsWritten>0;
    if (changed) { this.cache=undefined; this.sessions=undefined; }
    return changed;
  }

  // Retired packs only. Current votes arrive via the Iterate context.
  private async restore(bucket:R2Bucket,pack:string,today:number) {
    const {sql,kv} = this.store;
    if (kv.get<number>("activityDay:"+pack)===today) return true;
    sql.exec("DELETE FROM verdict WHERE day<?",today-29);
    const prefix = "activity/v1/"+pack+"/";
    const cutoff = datePrefix(today-29);
    for (let page=0;page<4;page++) {
      const batch = await bucket.list({prefix,limit:500,include:["customMetadata"],cursor:kv.get<string>("activityCursor:"+pack)});
      let done = !batch.truncated;
      for (const obj of batch.objects) {
        const key = obj.key.slice(prefix.length);
        if (key.slice(0,6)>cutoff) { done=true; break; }
        const raw = obj.customMetadata?.vote;
        if (raw) this.add({key, vote:JSON.parse(raw), updated:obj.uploaded.getTime()});
      }
      if (batch.truncated && !done) kv.put("activityCursor:"+pack,batch.cursor);
      else {
        kv.delete("activityCursor:"+pack);
        kv.put("activityDay:"+pack,today);
        return true;
      }
    }
    return false;
  }

  preferences() {
    const today=day();
    // Count a session once per question. An unrelated trigger says nothing
    // about the target. Leave out conflicting answers within one session.
    return this.store.sql.exec<{word:string,phrase:string,wake:number,quiet:number}>(`
      SELECT word,phrase,sum(want) AS wake,count(*)-sum(want) AS quiet FROM (
        SELECT word,phrase,min(label IN ('tp','fn')) AS want FROM verdict
        WHERE archive='' AND day BETWEEN ? AND ? AND target=word AND label IN ('tp','fp','fn','tn')
          AND phrase IN (SELECT value FROM json_each(?))
        GROUP BY run,word,phrase HAVING want=max(label IN ('tp','fn'))
      ) GROUP BY word,phrase ORDER BY word,phrase`,today-29,today,questionIds).toArray()
      .map(({word,phrase,wake,quiet})=>({word,ending:questions.get(phrase).text.endsWith("case.")?"case":"slide",wake,quiet}));
  }

  private totals(today:number,exclude:string) {
    const rows = this.store.sql.exec<Group>(`SELECT day,source,mode,variant,word,target,
      json_group_object(label,n) AS counts FROM (
        SELECT day,source,mode,variant,word,target,label,count(*) AS n FROM verdict
        WHERE day BETWEEN ? AND ? AND run!=? AND archive=? AND label!='removed' AND ${graded}
        GROUP BY day,source,mode,variant,word,target,label)
      GROUP BY day,source,mode,variant,word,target ORDER BY day DESC,word`,today-29,today,exclude,this.archive,questionIds)
      .toArray().map(({counts,...tags})=>({...tags,...JSON.parse(counts)}));
    return {today,rows};
  }

  private rounds(today:number,exclude:string) {
    // Keep a session whole at the response boundary. The
    // session key and time of day never enter the response.
    const groups = new Map<string,Summary>();
    const query = this.store.sql.exec<Group & {run:string}>(`SELECT day,run,source,mode,variant,word,
      json_group_object(label,n) AS counts FROM (
        SELECT day,run,source,mode,variant,word,label,count(*) AS n,max(updated) AS stamp
        FROM verdict WHERE day BETWEEN ? AND ? AND run!=? AND archive=? AND label NOT IN ('removed','wake') AND ${graded}
        GROUP BY day,run,source,mode,variant,word,label)
      GROUP BY day,run,source,mode,variant,word
      ORDER BY day DESC,max(max(stamp)) OVER (PARTITION BY day,run,source,mode,variant) DESC,
        run,source,mode,variant,word`,today-29,today,exclude,this.archive,questionIds);
    for (const {day,run,word,source,mode,variant,counts} of query) {
      const id = [day,run,source,mode,variant].join("/");
      if (!groups.has(id) && groups.size>=5000) return {sessions:[...groups.values()],truncated:true};
      const session:Summary = groups.get(id) ?? {day,source,mode,variant,words:[]};
      session.words.push({word,...JSON.parse(counts)});
      groups.set(id,session);
    }
    return {sessions:[...groups.values()],truncated:false};
  }

  async read(bucket:R2Bucket,pack:string,exclude="",withSessions=true) {
    const today=day();
    if (this.archive) this.scan ??= this.restore(bucket,pack,today).finally(()=>{this.scan=undefined;});
    const ready = this.archive ? await this.scan : true;
    if (this.cache?.today!==today) { this.cache=undefined; this.sessions=undefined; }
    const totals = exclude ? this.totals(today,exclude) : this.cache ??= this.totals(today,"");
    const recent = !withSessions ? {sessions:[],truncated:false}
      : exclude ? this.rounds(today,exclude) : this.sessions ??= this.rounds(today,"");
    return {pack_sha256:pack,...totals,sessions:recent.sessions,restoring:!ready,truncated:!ready || recent.truncated};
  }
}
