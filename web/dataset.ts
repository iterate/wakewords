import { fit, measure, recipe, limits, neuralRecipe, type Sample, type Partition } from "./readout.ts";
import { sha256 } from "./public/js/recording.js";
import { method } from "./generated/instructions.mjs";
import { count,scope } from "./meter.ts";
import { release } from "./insights.ts";

export type Row = Sample & { key:string; start:number; end:number; digest:string; word:string; open?:boolean; direct?:boolean; method?:"automatic"|"voice"; recordedLabel?:string; confirmed?:boolean };
type Model = { version:number; digest:string; weights:number[] };

export const clipKey = (digest:string) => "open/rated/"+digest+".wav";
const positive=(row:Row)=>row.label==="tp" || row.label==="fn";
const bothClasses=(rows:Row[])=>rows.some(positive) && !rows.every(positive);
export function selectAudio(pool:Row[],limit:number) {
  const usable=pool.filter(r=>r.open);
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
  constructor(store:DurableObjectStorage) {
    this.sql = store.sql;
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
          THEN 1 ELSE 0 END AS pending FROM catalog`);
  }

  // An automatic miss says the target was on screen, not that the
  // recording contains it. The original and its split remain available.
  pending(word:string) {
    return this.sql.exec<{n:number}>(
      "SELECT COUNT(*) AS n FROM screened WHERE word=? AND excluded=0 AND pending=1",word).one().n;
  }

  add(rows:Row[]) {
    for (const row of rows) {
      this.sql.exec(`INSERT OR IGNORE INTO sample
        SELECT ?,?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM sample WHERE hash=? AND fold!=?)`,
        row.digest,row.word,row.split,row.group,JSON.stringify(row),row.digest,row.split);
    }
    return new Set(rows.map(row=>row.word));
  }

  // Every public field is projected explicitly. In particular, never pass
  // through group IDs, recording paths, timestamps, tags or transcripts.
  clips(word:string,after="",owner=false) {
    const page=this.sql.exec<{body:string,excluded:number,pending:number}>(`SELECT body,excluded,pending FROM screened
        WHERE word=? AND hash>? AND public=1 AND (excluded=0 OR ?)
        ORDER BY hash LIMIT 51`,word,after,Number(owner)).toArray();
    const clips=page.slice(0,50).map(({body,excluded,pending})=>{
      const {digest,label,split,start,end,x,direct,method}:Row=JSON.parse(body);
      return {id:digest,label,split,durationMs:end-start,source:direct?"standalone":"replayed",
        url:"/api/open/clips/"+word+"/"+digest+".wav",
        ...(pending ? {pending:true} : {}),
        ...(owner ? {excluded:Boolean(excluded),peak:x[1],method} : {})};
    });
    return {word,release,license:"CC0-1.0",clips,after:page.length>50 ? clips.at(-1)!.id : null};
  }

  visible(word:string,id:string,owner=false) {
    return Boolean(this.sql.exec(`SELECT 1 FROM catalog WHERE hash=? AND word=? AND public=1
      AND (excluded=0 OR ?)`,id,word,Number(owner)).toArray().length);
  }

  receipt(key:string) {
    return this.sql.exec<{split:string,verified:number,active:number,shared:number}>(
      `SELECT fold AS split,count(*) AS verified,sum(excluded=0) AS active,
        sum(CASE WHEN public=1 AND excluded=0 THEN 1 ELSE 0 END) AS shared
        FROM catalog WHERE json_extract(body,'$.key')=? GROUP BY fold`,key).toArray()[0];
  }

  edit(word:string,id:string,action:string) {
    const item=this.sql.exec<{body:string}>("SELECT body FROM catalog WHERE hash=? AND word=? AND public=1",id,word).toArray()[0];
    if (!item) return false;
    const row:Row=JSON.parse(item.body);
    if (action==="eject" || action==="restore") {
      this.sql.exec("INSERT OR REPLACE INTO exclusion VALUES (?,?,?)",word,id,Number(action==="eject"));
    } else {
      if (!(row.fired ? ["tp","fp"] : ["fn","tn"]).includes(action)) return false;
      row.recordedLabel ??= row.label;
      row.label=action;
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
      const bill=scope.getStore();
      if (bill && saved.rowsWritten) bill.build=id;
    }
    return id;
  }

  // Bound one alarm and the influence of any one browser. Content order
  // makes the sample reproducible even when uploads race.
  fold(word:string, split:Partition):Row[] {
    return this.sql.exec<{body:string}>(`SELECT body FROM (
        SELECT body,hash,row_number() OVER (PARTITION BY donor ORDER BY hash) AS n
        FROM screened WHERE word=? AND fold=? AND excluded=0 AND pending=0
      ) WHERE n<=32 ORDER BY hash LIMIT 1024`,word,split).toArray().map(row=>JSON.parse(row.body));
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
      count({calibrations:1,trainingClips:train.length,epochs:recipe.epochs});
      const weights = fit(train);
      if (weights) {
        // Immutable private checkpoint, independent of validation or test.
        const version = (models[0]?.version ?? 0)+1;
        await bucket.put(modelKey(word,digest),
          JSON.stringify({ ...input, weights }), {onlyIf:new Headers({"If-None-Match":"*"})});
        const publicRows=train.filter(row=>row.open).map(({digest,label,x})=>({id:digest,label,x}));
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
    count({scoringPasses:1,scoringClips:validation.length});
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
