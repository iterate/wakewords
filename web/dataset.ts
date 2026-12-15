import { fit, measure, recipe, limits, neuralRecipe, type Sample, type Partition } from "./readout.ts";
import { sha256 } from "./public/js/recording.js";
import { method } from "./generated/instructions.mjs";
import { Meter } from "./meter.ts";
import { release } from "./insights.ts";
import type { Candidate, Decision } from "./screening.ts";

export type Row = Sample & { key:string; start:number; end:number; digest:string; word:string; open?:boolean; direct?:boolean; method?:"automatic"|"voice"; recordedLabel?:string; confirmed?:boolean; screened?:boolean; verifiedBy?:"astra"; audio?:string };
type Model = { version:number; digest:string; weights:number[] };

export const clipKey = (digest:string) => "open/rated/"+digest+".wav";
const positive=(row:Row)=>row.label==="tp" || row.label==="fn";
const bothClasses=(rows:Row[])=>rows.some(positive) && !rows.every(positive);
export function selectAudio(pool:Row[],limit:number) {
  const usable=pool.filter(r=>r.open).map(r=>r.audio ? {...r,digest:r.audio} : r);
  return [true,false].flatMap(y=>usable.filter(r=>positive(r)===y).slice(0,limit));
}
export const examplesOf=(rows:Row[])=>rows.map(({digest,label})=>({id:digest,label}));
export const modelKey = (word:string,digest:string) =>
  `private-lab/${release}/${recipe.id}/${word}/${digest}.json`;

export async function describe(word:string,train:Row[],settings=recipe) {
  const manifest = train.map(({ key,start,end,label,digest,recordedLabel })=>({ key,start,end,label,digest,recordedLabel }));
  const input = { word, release, recipe:settings, manifest };
  const digest = await sha256(new TextEncoder().encode(JSON.stringify(input)));
  return { input, digest };
}

// R2 owns the original PCM and event streams. This index is disposable.
// The same clip may carry verdicts for two words but cannot cross splits.
export class Dataset {
  private sql:SqlStorage;
  private edits=new Map<string,number>();
  private bill:Meter;
  constructor(store:DurableObjectStorage,bill=new Meter(),parent?:Dataset) {
    this.bill=bill;
    this.sql = store.sql;
    if (parent) { this.edits=parent.edits; return; }
    this.sql.exec(`CREATE TABLE IF NOT EXISTS sample(
      hash TEXT, word TEXT, fold TEXT, donor TEXT, body TEXT, PRIMARY KEY(hash,word));
      CREATE INDEX IF NOT EXISTS by_word ON sample(word,fold,donor);
      CREATE INDEX IF NOT EXISTS by_receipt ON sample(json_extract(body,'$.key'));
      CREATE TABLE IF NOT EXISTS model(
      word TEXT, version INTEGER, digest TEXT, weights TEXT, PRIMARY KEY(word,version), UNIQUE(word,digest));
      CREATE TABLE IF NOT EXISTS publication(word TEXT,id TEXT,ext TEXT,body TEXT,PRIMARY KEY(word,id));
      CREATE TABLE IF NOT EXISTS exclusion(word TEXT,hash TEXT,excluded INTEGER,PRIMARY KEY(word,hash));
      CREATE VIEW IF NOT EXISTS catalog AS SELECT sample.*,COALESCE(exclusion.excluded,0) AS excluded,
        json_extract(body,'$.open') AS public FROM sample LEFT JOIN exclusion USING(word,hash);
      CREATE VIEW IF NOT EXISTS screened AS SELECT catalog.*,
        CASE WHEN fold IN ('train','validation') AND json_extract(body,'$.method')='automatic'
          AND json_extract(body,'$.label')='fn' AND json_extract(body,'$.confirmed') IS NOT 1
          THEN 1 ELSE 0 END AS pending FROM catalog;
      CREATE TABLE IF NOT EXISTS inspection(
        word TEXT,hash TEXT,state TEXT,reason TEXT,audio TEXT,lo REAL,hi REAL,model TEXT,at INTEGER,
        PRIMARY KEY(word,hash));
      CREATE INDEX IF NOT EXISTS inspected_audio ON inspection(audio);
      CREATE VIEW IF NOT EXISTS reviewed AS
        SELECT screened.*,inspection.rowid AS position,state,reason,audio,lo,hi,model,at,
          CASE WHEN excluded=1 OR state='discard' THEN 1 ELSE 0 END AS blocked,
          CASE WHEN pending=1 OR state='queued' THEN 1 ELSE 0 END AS waiting,
          CASE WHEN state='trim' THEN audio ELSE hash END AS clip
        FROM screened LEFT JOIN inspection USING(word,hash)`);
  }

  // An automatic miss says the target was on screen, not that the
  // recording contains it. The original and its split remain available.
  pending(word:string) {
    return this.sql.exec<{n:number}>(
      "SELECT COUNT(*) AS n FROM reviewed WHERE word=? AND blocked=0 AND waiting=1",word).one().n;
  }

  // Read the live queue once for the whole chart, including words whose
  // last evaluation predates automated screening.
  queued() {
    const rows=this.sql.exec<{word:string,n:number}>(`SELECT word,COUNT(*) AS n FROM reviewed
      WHERE state='queued' AND blocked=0 GROUP BY word`);
    return new Map(rows.toArray().map(r=>[r.word,r.n]));
  }

  add(rows:Row[],inspect=false) {
    for (const row of rows) {
      const inserted=this.sql.exec(`INSERT OR IGNORE INTO sample
        SELECT ?,?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM sample WHERE hash=? AND fold!=?)
          AND NOT EXISTS (SELECT 1 FROM inspection WHERE audio=?) RETURNING hash`,
        row.digest,row.word,row.split,row.group,JSON.stringify(row),row.digest,row.split,row.digest).toArray();
      if (inserted.length && inspect && row.open && row.split==="train") {
        this.sql.exec("INSERT INTO inspection(word,hash,state) VALUES(?,?,'queued')",row.word,row.digest);
      }
    }
    return new Set(rows.map(row=>row.word));
  }

  // The public, labelled training window is the largest unit the reviewer
  // can read. No query here returns a donor, receipt, transcript or R2 key.
  candidates(word:string) {
    return this.sql.exec<{hash:string,label:string}>(`SELECT hash,json_extract(body,'$.label') AS label
      FROM reviewed WHERE word=? AND public=1 AND fold='train' AND blocked=0 AND state='queued'
      ORDER BY position LIMIT 8`,word).toArray();
  }

  current(word:string,batch:Candidate[]) {
    const queue=this.candidates(word);
    return batch.length>0 && batch.every(({hash,label})=>queue.some(q=>q.hash===hash && q.label===label));
  }

  accept(word:string,decisions:Decision[],model:string) {
    if (!this.current(word,decisions)) throw Error("Samples changed");
    const cuts=new Set<string>();
    for (const d of decisions) {
      // A shortened copy must never cross folds or duplicate another clip.
      if (!d.audio) continue;
      if (cuts.has(d.audio) || this.sql.exec(`SELECT 1 FROM sample WHERE hash=?
          UNION ALL SELECT 1 FROM inspection WHERE audio=? LIMIT 1`,d.audio,d.audio).toArray().length) {
        d.state="discard"; d.reason="duplicate";
        delete d.audio; delete d.lo; delete d.hi;
      } else cuts.add(d.audio);
    }
    this.sql.exec(`UPDATE inspection SET state=d.value->>'state',reason=d.value->>'reason',
      audio=d.value->>'audio',lo=d.value->>'lo',hi=d.value->>'hi',model=?,at=?
      FROM json_each(?) AS d WHERE word=? AND hash=d.value->>'hash' AND state='queued'`,
      model,Date.now(),JSON.stringify(decisions),word);
    // Only an independent, unambiguous address verified on this exact
    // training window can confirm an automatic miss. Never relabel a clip.
    const accepted=decisions.filter(d=>d.state!=="discard" && d.label==="fn").map(d=>d.hash);
    const confirmed=accepted.length ? this.sql.exec(`UPDATE sample
      SET body=json_set(body,'$.confirmed',json('true'),'$.verifiedBy','astra')
      WHERE word=? AND fold='train' AND hash IN (SELECT value FROM json_each(?))
        AND json_extract(body,'$.method')='automatic' AND json_extract(body,'$.confirmed') IS NOT 1
        RETURNING hash`,word,JSON.stringify(accepted)).toArray().length : 0;
    this.edits.set(word,(this.edits.get(word)||0)+1);
    const total=(state:string)=>decisions.filter(d=>d.state===state).length;
    return {kept:total("keep"),trimmed:total("trim"),discarded:total("discard"),confirmed};
  }

  // Every public field is projected explicitly. In particular, never pass
  // through group IDs, recording paths, timestamps, tags or transcripts.
  clips(word:string,after="",owner=false) {
    const id=owner ? "hash" : "clip";
    const page=this.sql.exec<{body:string,blocked:number,pending:number,clip:string,
      state:string,reason:string,model:string,at:number,lo:number,hi:number}>(`
        SELECT body,blocked,pending,clip,state,reason,model,at,lo,hi FROM reviewed
        WHERE word=? AND ${id}>? AND public=1 AND ((blocked=0 AND state IS NOT 'queued') OR ?)
        ORDER BY ${id} LIMIT 51`,word,after,Number(owner)).toArray();
    const clips=page.slice(0,50).map(({body,blocked,pending,clip,state,reason,model,at,lo,hi})=>{
      const {digest,label,split,start,end,x,direct,method,verifiedBy}:Row=JSON.parse(body);
      const id=owner ? digest : clip;
      return {id,label,split,durationMs:!owner && state==="trim" ? hi-lo : end-start,source:direct?"standalone":"replayed",
        url:"/api/open/clips/"+word+"/"+clip+".wav",
        ...(pending ? {pending:true} : {}),...(verifiedBy ? {verifiedBy} : {}),
        ...(owner ? {excluded:Boolean(blocked),peak:x[1],method,
          ...(state ? {review:{state,reason,model,at,lo,hi}} : {})} : {})};
    });
    return {word,release,license:"CC0-1.0",clips,after:page.length>50 ? clips.at(-1)!.id : null};
  }

  visible(word:string,id:string,owner=false) {
    const query=owner ? "SELECT 1 FROM catalog WHERE word=? AND public=1 AND hash=?" :
      "SELECT 1 FROM reviewed WHERE word=? AND public=1 AND blocked=0 AND state IS NOT 'queued' AND (clip=? OR audio=?)";
    return Boolean(this.sql.exec(query,word,id,...(owner ? [] : [id])).toArray().length);
  }

  receipt(key:string) {
    const result=this.sql.exec<{split:string,verified:number,active:number,shared:number,reviewing:number}>(
      `SELECT fold AS split,count(*) AS verified,sum(blocked=0) AS active,
        sum(CASE WHEN public=1 AND blocked=0 AND state IS NOT 'queued' THEN 1 ELSE 0 END) AS shared,
        sum(CASE WHEN public=1 AND blocked=0 AND state='queued' THEN 1 ELSE 0 END) AS reviewing
        FROM reviewed WHERE json_extract(body,'$.key')=? GROUP BY fold`,key).toArray()[0];
    if (!result) return;
    const {reviewing,...counts}=result;
    return reviewing ? result : counts;
  }

  edit(word:string,id:string,action:string) {
    const item=this.sql.exec<{body:string}>("SELECT body FROM catalog WHERE hash=? AND word=? AND public=1",id,word).toArray()[0];
    if (!item) return false;
    const row:Row=JSON.parse(item.body);
    if (action==="original") {
      if (!this.sql.exec("UPDATE inspection SET state='original' WHERE word=? AND hash=? AND state='trim' RETURNING hash",word,id).toArray().length) return false;
    } else if (action==="eject" || action==="restore") {
      if (action==="restore") this.sql.exec("UPDATE inspection SET state='original' WHERE word=? AND hash=? AND state='discard'",word,id);
      this.sql.exec("INSERT OR REPLACE INTO exclusion VALUES (?,?,?)",word,id,Number(action==="eject"));
    } else {
      if (!(row.fired ? ["tp","fp"] : ["fn","tn"]).includes(action)) return false;
      row.recordedLabel ??= row.label;
      row.label=action;
      delete row.verifiedBy;
      if (row.method==="automatic" && action==="fn") row.confirmed=true;
      if (row.recordedLabel===action) delete row.recordedLabel;
      this.sql.exec("UPDATE sample SET body=? WHERE hash=? AND word=?",JSON.stringify(row),id,word);
    }
    this.edits.set(word,(this.edits.get(word)||0)+1);
    return true;
  }

  releases(word:string,after="",requested="") {
    const rows=this.sql.exec<{body:string}>(`SELECT body FROM publication WHERE word=?
      AND rowid < COALESCE((SELECT rowid FROM publication WHERE word=? AND id=?),9223372036854775807)
      ORDER BY rowid DESC LIMIT 51`,word,word,after).toArray();
    const releases=rows.slice(0,50).map(r=>JSON.parse(r.body));
    const next=rows.length>50 ? releases.at(-1).id : null;
    if (!after && requested && !releases.some(r=>r.id===requested)) {
      const match=this.sql.exec<{body:string}>("SELECT body FROM publication WHERE word=? AND id=?",word,requested).toArray()[0];
      if (match) releases.unshift(JSON.parse(match.body));
    }
    return {word,release,license:"MIT",releases,after:next};
  }

  trained(word:string,source:string) {
    return Boolean(this.sql.exec("SELECT 1 FROM publication WHERE word=? AND json_extract(body,'$.source')=? LIMIT 1",word,source).toArray().length);
  }

  published(word:string,id:string,ext:string) {
    return Boolean(this.sql.exec("SELECT 1 FROM publication WHERE word=? AND id=? AND ext=?",word,id,ext).toArray().length);
  }

  async publish(bucket:R2Bucket,word:string,kind:string,bytes:Uint8Array,details:object,revision=this.edits.get(word)||0) {
    const id=await sha256(bytes), ext=kind==="ikww1" ? "ikww" : "json";
    const name=word+"/"+id+"."+ext;
    if (!this.published(word,id,ext)) {
      await bucket.put("open/releases/"+name,bytes,{onlyIf:new Headers({"If-None-Match":"*"})});
      if ((this.edits.get(word)||0)!==revision) throw Error("Dataset changed");
      const body={word,kind,id,release,method,created:Date.now(),url:"/api/open/releases/"+name,bytes:bytes.byteLength,...details};
      const saved=this.sql.exec("INSERT OR IGNORE INTO publication VALUES(?,?,?,?)",word,id,ext,JSON.stringify(body));
      if (saved.rowsWritten) this.bill.build=id;
    }
    return id;
  }

  // Bound one alarm and the influence of any one browser. Content order
  // makes the sample reproducible even when uploads race.
  fold(word:string, split:Partition):Row[] {
    return this.sql.exec<{body:string,clip:string,state:string|null}>(`SELECT body,clip,state FROM (
        SELECT body,hash,clip,state,row_number() OVER (PARTITION BY donor ORDER BY hash) AS n
        FROM reviewed WHERE word=? AND fold=? AND blocked=0 AND waiting=0
      ) WHERE n<=32 ORDER BY hash LIMIT 1024`,word,split).toArray().map(({body,clip,state})=>{
        const row:Row=JSON.parse(body);
        if (!row.recordedLabel && (state==="keep" || state==="trim")) row.screened=true;
        if (clip!==row.digest) row.audio=clip;
        return row;
      });
  }

  async score(word:string, bucket:R2Bucket, trainNow=false) {
    const revision=this.edits.get(word)||0;
    // A standalone recording has a label, but no continuous detector trace.
    // Only replayed sessions have input features for a calibration head.
    const pool=this.fold(word,"train"), holdout=this.fold(word,"validation");
    const train=pool.filter(r=>!r.direct), validation=holdout.filter(r=>!r.direct);
    // The blind split has no feature or label read on the scoring path.
    const test = this.sql.exec<{n:number}>(
      "SELECT count(*) AS n FROM catalog WHERE word=? AND fold='test' AND excluded=0",word).one().n;
    const models:Model[] = this.sql.exec<{version:number,digest:string,weights:string}>(
      "SELECT version,digest,weights FROM model WHERE word=? ORDER BY version DESC LIMIT 12",word,
    ).toArray().map(m=>({...m,weights:JSON.parse(m.weights)}));
    const { input, digest } = await describe(word,train);
    const needsCalibration=bothClasses(train) && !this.sql.exec(
      "SELECT 1 FROM model WHERE word=? AND digest=?",word,digest).toArray().length;
    if (trainNow && needsCalibration) {
      this.bill.add({calibrations:1,trainingClips:train.length,epochs:recipe.epochs});
      const weights = fit(train);
      if (weights) {
        // Immutable private checkpoint, independent of validation or test.
        const version = (models[0]?.version ?? 0)+1;
        await bucket.put(modelKey(word,digest),
          JSON.stringify({ ...input, weights }), {onlyIf:new Headers({"If-None-Match":"*"})});
        const publicRows=train.filter(row=>row.open).map(({digest,audio,label,x})=>({id:audio ?? digest,label,x}));
        const checkpoint={word,base:release,recipe,features:["bias","peak","instant","area","late"],
          weights,train:train.length,examples:publicRows};
        await this.publish(bucket,word,recipe.id,new TextEncoder().encode(JSON.stringify(checkpoint)),
          {version,train:train.length,shared:publicRows.length},revision);
        this.sql.exec("INSERT OR IGNORE INTO model VALUES(?,?,?,?)",word,version,digest,JSON.stringify(weights));
        models.unshift({version,digest,weights});
      }
    }
    const {signals,negatives} = measure(pool);
    const examples=selectAudio(pool,limits.trainPerClass);
    const needsAudio=bothClasses(examples) && !this.sql.exec(
      `SELECT 1 FROM publication WHERE word=? AND json_extract(body,'$.inputs')=?
       AND json_extract(body,'$.recipe') IN (?,?) LIMIT 1`,
      word,JSON.stringify(examplesOf(examples)),JSON.stringify(neuralRecipe(word,true)),JSON.stringify(neuralRecipe(word,false))).toArray().length;
    this.bill.add({scoringPasses:1,scoringClips:validation.length});
    const baseline = measure(validation);
    // Score all recent checkpoints again on precisely the same validation
    // cohort. A blind test is counted but never used by this view.
    const ready = baseline.signals>=10 && baseline.negatives>=10 &&
      new Set(validation.map(r=>r.group)).size>=3;
    return {
      train:pool.length, signals, negatives, validation:holdout.length, test, pending:this.pending(word),
      needsFit:needsAudio || needsCalibration && !trainNow,
      version:models[0]?.version ?? 0,
      baseline: ready ? baseline : null,
      scores: ready ? models.slice(0,12).reverse().map(m=>({
        version:m.version,...measure(validation,m.weights),
      })) : [],
    };
  }
}

export type Training = Record<string,Awaited<ReturnType<Dataset["score"]>>>;
