import { cohort, errors, series, balanced, timed } from "./rates.js";

export const historyGroup="History", pack="Detectors", clips="Clips";
export const solo="Standalone", soloHint="Synthetic speech · One detector at a time";
export const title=r=>r.kind==="ikww1" ? "Network "+r.id.slice(0,7) : "Calibration "+r.version;

export const checks={
  Retest:{tag:"test",hint:"Repeated synthetic test · Same voices and rooms"},
  Development:{tag:"dev",hint:"Synthetic voices used to select the model"},
  Noise:{tag:"stress",hint:"Same development calls and decoys at +6 dB SNR"},
};

function cost(r,base) {
  return {id:r.id,title:"Run "+r.run,at:r.created,fit:base.fit+r.fitMs,
    usd:base.usd+r.measuredNanoUSD,time:r.volunteers.ms};
}

// The historical protocol and each validation cohort get their own series.
// A change of baseline or withheld examples must never look like a gain.
export function cohorts(data,benchmark,trial,standalone=[]) {
  const result=new Map(), a=data.initial;
  const models=a?.comparison?.models;
  if (models?.some(m=>m.sha256===(a.study?.release||a.release))) {
    for (const [key,{tag}] of Object.entries(checks)) {
      const rows=models.filter(m=>m.scores[data.word]?.[tag]);
      if (rows.length<2) continue;
      result.set(key,rows.map(m=>{
        const stats=m.scores[data.word][tag], live=m.sha256===a.release;
        const fit=(a.study?.fits||a.fits).reduce((n,f)=>n+(f.at<=m.at ? f.wallMs/f.heads : 0),0);
        return {...stats,...errors(stats),score:balanced(stats),at:m.at,fit:Math.round(fit),
          id:m.sha256,title:live ? "Live" : m.model[0].toUpperCase()+m.model.slice(1),
          usd:m.paid[data.word],time:0,
          href:"/packs/bootstrap/"+m.sha256+(tag==="test"?"":"-"+tag)+".json"};
      }));
    }
  }
  if (benchmark) benchmark=cohort(benchmark,data.word);
  const same=benchmark?.runs?.length===a?.history.length &&
    benchmark?.runs?.every((run,i)=>!a.history[i].sha256 || run.sha256===a.history[i].sha256);
  if (a && same && benchmark.runs.at(-1)?.sha256===(a.release||data.release)) {
    const points=series(benchmark,data.word).map((r,i)=>({
      ...r,id:a.history[i].model,title:"Model "+(i+1),at:a.history[i].at,fit:a.history[i].allocatedMs,
      usd:a.history[i].estimatedNanoUSD??a.estimatedNanoUSD,time:null,
      href:a.history[i].sha256 ? "/packs/bootstrap/"+r.sha+".json" : undefined,
    }));
    if (points.length>1 || !result.has("Retest")) result.set(historyGroup,points);
    // Pin both sides. A newer network for this word has no result until
    // it has actually been replayed with the other five on these trials.
    const test=trial?.words?.[data.word], base=points.at(-1);
    // A single active detector has a different false-alarm rate from a
    // pack. Join only identical trial banks and exact, replayed releases.
    const bank=standalone.find(b=>b.protocol==="one-detector-v1" && b.reference===(a.release||data.release));
    const one=bank?.results[data.word];
    if (one && one.tests.every((n,i)=>n===benchmark.tests[data.word][i])) {
      const score=id=>{
        const stats=timed(one.tests,one.counts[id]);
        return {...stats,id,score:balanced(stats)};
      };
      const rows=data.models.filter(m=>m.kind==="ikww1" && one.counts[m.id]).reverse();
      if (rows.length) result.set(solo,[
        {...score(one.live),title:"Live",at:base.at,fit:base.fit,usd:base.usd,time:0,
          href:"/open?word="+data.word+"#models"},
        ...rows.map(m=>({...score(m.id),...cost(m,base)})),
      ]);
    }
    if (!a.family && test && trial.protocol===benchmark.protocol && trial.reference===data.release) {
      const live={...base,title:"Live",time:0};
      for (const [kind,id] of [[pack,test.network],[clips,test.calibration]]) {
        const r=data.models.find(row=>row.id===id);
        if (!r) continue;
        const fit=cost(r,base);
        if (kind===pack) {
          const stats=timed(benchmark.tests[data.word],test.counts);
          result.set(pack,[live,{...stats,score:balanced(stats),...fit}]);
        } else {
          result.set(clips,test.clips.map(([correct,quiet],i)=>{
            const stats={signals:base.signals,negatives:base.negatives,correct,quiet};
            return {...(i ? fit : live),...stats,...errors(stats),fit:null,score:balanced(stats)};
          }));
        }
      }
    }
  }
  for (const r of data.models.slice().reverse()) {
    const m=r.metrics;
    let stats, label;
    if (r.replay) { stats=r.replay; label="Calibration"; }
    else if (m?.protocol==="one-wake-v1" && m.signals>=10 && m.negatives>=10 &&
      m.quiet>=0 && m.quiet<=m.negatives && m.correct>=0 && m.correct<=m.signals && r.validationBrowsers>=3 && r.cohort) {
      stats=m;
      label="Network · "+r.cohort;
    } else continue;
    if (!result.has(label)) result.set(label,[]);
    result.get(label).push({...stats,...errors(stats),score:balanced(stats),id:r.id,title:title(r),at:r.created,fit:r.fitMs,
      usd:(a?.estimatedNanoUSD||0)+r.measuredNanoUSD,time:r.volunteers.ms,method:r.method});
  }
  return result;
}
