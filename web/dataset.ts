import { fit, measure, recipe, type Sample, type Partition } from "./readout.ts";
import { sha256 } from "./public/js/recording.js";
import { release } from "./insights.ts";

export type Row = Sample & { key:string; start:number; end:number; digest:string; word:string };
type Model = { version:number; digest:string; weights:number[] };

export const modelKey = (word:string,digest:string) =>
  `private-lab/${release}/${recipe.id}/${word}/${digest}.json`;

export async function describe(word:string,train:Row[]) {
  const manifest = train.map(({ key,start,end,label,digest })=>({ key,start,end,label,digest }));
  const input = { word, release, recipe, manifest };
  const digest = await sha256(new TextEncoder().encode(JSON.stringify(input)));
  return { input, digest };
}

// R2 owns the original PCM and event streams. This index is disposable.
// The same clip may carry verdicts for two words but cannot cross splits.
export class Dataset {
  private sql:SqlStorage;
  constructor(store:DurableObjectStorage) {
    this.sql = store.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS sample(
      hash TEXT, word TEXT, fold TEXT, donor TEXT, body TEXT, PRIMARY KEY(hash,word));
      CREATE INDEX IF NOT EXISTS by_word ON sample(word,fold,donor);
      CREATE TABLE IF NOT EXISTS model(
      word TEXT, version INTEGER, digest TEXT, weights TEXT, PRIMARY KEY(word,version), UNIQUE(word,digest))`);
  }

  add(rows:Row[]) {
    for (const row of rows) {
      this.sql.exec(`INSERT OR IGNORE INTO sample
        SELECT ?,?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM sample WHERE hash=? AND fold!=?)`,
        row.digest,row.word,row.split,row.group,JSON.stringify(row),row.digest,row.split);
    }
    return new Set(rows.map(row=>row.word));
  }

  // Bound one alarm and the influence of any one browser. Content order
  // makes the sample reproducible even when uploads race.
  private fold(word:string, split:Partition):Row[] {
    return this.sql.exec<{body:string}>(`SELECT body FROM (
        SELECT body,hash,row_number() OVER (PARTITION BY donor ORDER BY hash) AS n
        FROM sample WHERE word=? AND fold=?
      ) WHERE n<=32 ORDER BY hash LIMIT 1024`,word,split).toArray().map(row=>JSON.parse(row.body));
  }

  async score(word:string, bucket:R2Bucket) {
    const train = this.fold(word,"train");
    const validation = this.fold(word,"validation");
    // The blind split has no feature or label read on the scoring path.
    const test = this.sql.exec<{n:number}>(
      "SELECT count(*) AS n FROM sample WHERE word=? AND fold='test'",word).one().n;
    const models:Model[] = this.sql.exec<{version:number,digest:string,weights:string}>(
      "SELECT version,digest,weights FROM model WHERE word=? ORDER BY version DESC LIMIT 12",word,
    ).toArray().map(m=>({...m,weights:JSON.parse(m.weights)}));
    const { input, digest } = await describe(word,train);
    if (digest !== models[0]?.digest) {
      const weights = fit(train);
      if (weights) {
        // Immutable private checkpoint, independent of validation or test.
        const version = (models[0]?.version ?? 0)+1;
        await bucket.put(modelKey(word,digest),
          JSON.stringify({ ...input, weights }), {onlyIf:new Headers({"If-None-Match":"*"})});
        this.sql.exec("INSERT OR IGNORE INTO model VALUES(?,?,?,?)",word,version,digest,JSON.stringify(weights));
        models.unshift({version,digest,weights});
      }
    }
    const {signals,negatives} = measure(train);
    const baseline = measure(validation);
    // Score all recent checkpoints again on precisely the same validation
    // cohort. A blind test is counted but never used by this view.
    const ready = baseline.signals>=10 && baseline.negatives>=10 &&
      new Set(validation.map(r=>r.group)).size>=3;
    return {
      train:train.length, signals, negatives, validation:validation.length, test,
      version:models[0]?.version ?? 0,
      baseline: ready ? baseline : null,
      scores: ready ? models.slice(0,12).reverse().map(m=>({
        version:m.version,...measure(validation,m.weights),
      })) : [],
    };
  }
}

export type Training = Record<string,Awaited<ReturnType<Dataset["score"]>>>;
