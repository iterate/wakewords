import { lesson } from "./public/js/lesson.js";
import { phrase, priority, seeds } from "./public/js/phrases.js";
import { shipped } from "./registry";
import { release } from "./insights";
import { graded,questionIds } from "./activity";

type Line={id:string,word:string,kind:string,text:string};
const starter=new Map<string,Line>(shipped.flatMap(w=>seeds(w).map(line=>[line!.id,line!] as [string,Line])));

// Keep the complete phrase bank. The public deck rotates a bounded subset
// of fresh lines alongside past trouble spots. Sparse results are smoothed.
export class Curriculum {
  private sql:SqlStorage;
  private kv:DurableObjectStorage["kv"];
  constructor(store:DurableObjectStorage) {
    this.sql=store.sql;
    this.kv=store.kv;
    this.sql.exec("CREATE TABLE IF NOT EXISTS phrase(id TEXT PRIMARY KEY, word TEXT, kind TEXT, text TEXT, at INTEGER)");
  }
  has(word:string,id:string) {
    return starter.get(id)?.word===word || !!this.sql.exec("SELECT 1 FROM phrase WHERE id=? AND word=?",id,word).toArray().length;
  }
  add(word:string,lines:{kind:string,body:string}[]) {
    let added=0;
    for (const line of lines.slice(0,32)) {
      const p=phrase(word,line.kind,line.body);
      if (p && !starter.has(p.id) && this.sql.exec("INSERT OR IGNORE INTO phrase VALUES(?,?,?,?,?) RETURNING id",
        p.id,word,p.kind,p.text,Date.now()).toArray().length) added++;
    }
    return added;
  }
  policy(word:string) { return lesson(this.kv.get("practice/"+word)); }
  revise(word:string,value:unknown,bank:Line[]) {
    const rule=lesson(value);
    if (!rule) return;
    rule.focus=rule.focus.filter(id=>bank.some(p=>p.word===word && p.id===id));
    this.kv.put("practice/"+word,rule);
    return rule;
  }
  // A false wake can involve two separate nets. Give both agents the
  // contrast, once per utterance. Never send speaker or session keys.
  confusions(word:string) {
    const day=Math.floor(Date.now()/86400000);
    return this.sql.exec<{target:string,triggered:string,phrases:number}>(`
      SELECT target,word AS triggered,count(*) AS phrases FROM (
        SELECT target,word FROM verdict WHERE archive='' AND label='fp' AND target!=word
        AND (target=? OR word=?) AND phrase IS NOT NULL AND day BETWEEN ? AND ? AND ${graded}
        GROUP BY day,run,phrase,target,word
      ) GROUP BY target,word ORDER BY phrases DESC,target,word LIMIT 12`,word,word,day-29,day,questionIds).toArray();
  }
  bank(word:string) {
    // Each line appears once per round. Rating two detectors on the same
    // utterance gives two word verdicts but still only one practice trial.
    const counts=this.sql.exec<{id:string,trials:number,failures:number,misses:number,falseWakes:number}>(
      `SELECT phrase AS id,count(*) AS trials,sum(miss OR falseWake) AS failures,
       sum(miss) AS misses,sum(falseWake) AS falseWakes FROM (
       SELECT phrase,max(label='fn') AS miss,max(label='fp' OR (label='tp' AND word!=target)) AS falseWake
       FROM verdict WHERE archive='' AND target=? AND phrase IS NOT NULL AND label IN ('tp','fp','fn','tn')
       AND day BETWEEN ? AND ? AND ${graded}
       GROUP BY day,run,phrase) GROUP BY phrase`,word,Math.floor(Date.now()/86400000)-29,Math.floor(Date.now()/86400000),questionIds).toArray();
    const stats=new Map(counts.map(c=>[c.id,c]));
    const suggested=this.sql.exec<Line>("SELECT id,word,kind,text FROM phrase WHERE word=? ORDER BY at DESC,rowid DESC LIMIT 256",word).toArray();
    const lines=[...suggested.filter(p=>!starter.has(p.id)),...seeds(word).filter((p):p is Line=>!!p)];
    // Earlier difficult prompts remain attributable even after a long run.
    const known=new Set(lines.map(p=>p.id));
    if (counts.some(c=>!known.has(c.id))) lines.push(...this.sql.exec<Line>(
      "SELECT id,word,kind,text FROM phrase WHERE word=? AND id IN (SELECT DISTINCT phrase FROM verdict WHERE archive='' AND target=?)",
      word,word).toArray().filter(p=>!known.has(p.id)));
    return lines.map(p=>{
      const {trials,misses,falseWakes,failures}=stats.get(p.id) || {trials:0,misses:0,falseWakes:0,failures:0};
      // Prefer repeated, reproducible failures over a single accidental tap.
      return {...p,trials,misses,falseWakes,failures,priority:priority(trials,failures),suggested:!starter.has(p.id)};
    }).sort((a,b)=>b.priority-a.priority || b.trials-a.trials);
  }
  deck(words:string[],focus="") {
    const lines=words.flatMap(w=>this.bank(w).slice(0,420));
    if (/^p[a-f0-9]{8}$/.test(focus) && !lines.some(p=>p.id===focus)) {
      const line=starter.get(focus) || this.sql.exec<Line>("SELECT id,word,kind,text FROM phrase WHERE id=?",focus).toArray()[0];
      if (line && words.includes(line.word)) lines.push({...line,trials:0,misses:0,falseWakes:0,failures:0,priority:1,suggested:!starter.has(focus)});
    }
    return {release,lines,practice:Object.fromEntries(words.map(w=>[w,this.policy(w)]))};
  }
}
