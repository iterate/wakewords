import { cohort, errors, series, balanced, timed } from "./rates.js";

export const historyGroup="History", pack="Detectors", clips="Clips";
export const title=r=>r.kind==="ikww1" ? "Network "+r.id.slice(0,7) : "Calibration "+r.version;

// The historical protocol and each validation cohort get their own series.
// A change of baseline or withheld examples must never look like a gain.
export function cohorts(data,benchmark,trial) {
  const result=new Map(), a=data.initial;
  if (benchmark) benchmark=cohort(benchmark,data.word);
  const same=benchmark?.runs?.length===a?.history.length &&
    benchmark?.runs?.every((run,i)=>!a.history[i].sha256 || run.sha256===a.history[i].sha256);
  if (a && same && benchmark.runs.at(-1)?.sha256===(a.release||data.release)) {
    const points=series(benchmark,data.word).map((r,i)=>({
      ...r,id:a.history[i].model,title:"Model "+(i+1),at:a.history[i].at,fit:a.history[i].allocatedMs,
      usd:a.history[i].estimatedNanoUSD??a.estimatedNanoUSD,time:null,
      href:a.history[i].sha256 ? "/packs/bootstrap/"+r.sha+".json" : undefined,
    }));
    result.set(historyGroup,points);
    // Pin both sides. A newer network for this word has no result until
    // it has actually been replayed with the other five on these trials.
    const test=trial?.words?.[data.word], base=points.at(-1);
    if (!a.family && test && trial.protocol===benchmark.protocol && trial.reference===data.release) {
      const live={...base,title:"Live",time:0};
      for (const [kind,id] of [[pack,test.network],[clips,test.calibration]]) {
        const r=data.models.find(row=>row.id===id);
        if (!r) continue;
        const fit={id,title:"Run "+r.run,at:r.created,fit:base.fit+r.fitMs,
          usd:base.usd+r.measuredNanoUSD,time:r.volunteers.ms};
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
