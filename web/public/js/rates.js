// An unrated wake contributes to neither denominator. Pool trial counts
// before division, including when a report mixes rooms, days or speakers.
function rate(errors, total) {
  if (!Number.isFinite(errors) || !Number.isFinite(total) || total <= 0 || errors < 0 || errors > total) return null;
  return 100 * errors / total;
}

export function errors({correct,signals,quiet,negatives}) {
  const fp=Number.isFinite(quiet) ? negatives-quiet : null;
  const fn=Number.isFinite(correct) ? signals-correct : null;
  return {fp,fn,fpr:rate(fp,negatives),fnr:rate(fn,signals)};
}

// Original ordering in the six-head benchmark is positive, near, mid
// for clean speech followed by the same three in simulated rooms.
export function timed(tests,counts) {
  const [clean,near,mid,room,rNear,rMid]=tests;
  const [hit,quietNear,quietMid,rHit,rQuietNear,rQuietMid]=counts;
  const r={correct:hit+rHit,signals:clean+room,quiet:quietNear+quietMid+rQuietNear+rQuietMid,negatives:near+mid+rNear+rMid};
  return {...r,...errors(r)};
}

// Balanced accuracy gives both kinds of trial equal weight regardless of sample counts.
export function balanced(r) {
  const {fpr,fnr}=errors(r);
  return fpr==null || fnr==null ? null : 100-(fpr+fnr)/2;
}

export function series({tests,runs},word) {
  return runs.map((run,index)=>{
    const r=timed(tests[word],run.counts[word]);
    return {...r,index,score:balanced(r),sha:run.sha256,failures:run.failures?.[word]};
  });
}

// Older releases have recall and rejection fractions or no evaluation.
// Training recall and calibration negatives are separate from held-out tests.
export function checkpointRates(metrics={}) {
  const fraction=n=>Number.isFinite(n) && n>=0 && n<=1;
  const fpr=fraction(metrics.neg_rej) ? 100*(1-metrics.neg_rej) :
    fraction(metrics.fpr_clean) ? 100*metrics.fpr_clean : null;
  const recall=metrics.timely_recall ?? metrics.recall_clean;
  return {fpr,fnr:fraction(recall) ? 100*(1-recall) : null};
}

export function ratings({tp=0,fn=0,fp=0,tn=0}) {
  return errors({correct:tp,signals:tp+fn,quiet:tn,negatives:tn+fp});
}

export function percent(n, digits=1) {
  if (!Number.isFinite(n)) return "—";
  if (n>0 && n<10**-digits) return "<"+(10**-digits).toFixed(digits)+"%";
  return n.toFixed(digits)+"%";
}

export const describeRates = (p,digits=2) =>
  "False positives "+percent(p.fpr,digits)+" · False negatives "+percent(p.fnr,digits);

// Use a common zero baseline and a small headroom above the higher error.
export function ceiling(rows) {
  const max=Math.max(0,...rows.flatMap(p=>[p.fpr,p.fnr]).filter(Number.isFinite));
  const step=max>40 ? 10 : max>12 ? 2 : 1;
  return Math.min(100,step*(Math.floor(max/step)+1));
}

export function markers(node,row,high) {
  node.classList.toggle("tied",row.fpr!=null && row.fpr===row.fnr);
  for (const field of ["fpr","fnr"]) {
    const available=Number.isFinite(row[field]);
    node.style.setProperty("--"+field+"-y",available ? 1-row[field]/high : 0);
    node.style.setProperty("--"+field+"-show",available ? 1 : 0);
  }
}

// Share compact headers between the model, cost and feedback views.
export function showRates(node,p,digits=2) {
  node.replaceChildren(...[["fpr","False positives"],["fnr","False negatives"]].map(([key,text])=>{
    const column=document.createElement("span");
    column.className=key;
    const label=document.createElement("span");
    label.className="rate-key "+key;
    label.textContent=text;
    const value=document.createElement("b");
    value.textContent=percent(p[key],digits);
    column.append(label,value);
    return column;
  }));
}
