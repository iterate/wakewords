// Stage receipts are distinct from the timestamped, public agent journal.
const digest=id=>typeof id==="string" && /^[a-f0-9]{64}$/.test(id);
const count=(n,unit)=>Number.isSafeInteger(n) && n>=0 ? n+" "+unit+(n===1?"":"s") : "";
const join=(...pieces)=>pieces.filter(Boolean).join(" · ");

export function logEntry(run) {
  const context=run.parts.find(p=>p.stage==="context")?.units || {};
  const plan=context.planTrain ? "Proposed training" : context.planRefresh ? "Proposed new prompts" :
    context.planWait ? "Chose to wait" : "";
  const steps=[];
  let network=false;
  for (const {stage,status,charge,units:u={},build} of run.parts) {
    const done=status==="done", failed=status==="failed";
    let name,info="";
    const artifact=done && (stage==="network" || stage==="calibration") && digest(build) ? build : null;
    switch (stage) {
      case "evaluation":
        name="Validation check";
        info=u.scoringClips===0 ? "No validation clips scored" : count(u.scoringClips,"clip");
        break;
      case "screening":
        name="Audio check";
        info=join(count(u.audioClips,"clip"),done && u.clipsTrimmed>0 && u.clipsTrimmed+" trimmed",
          done && u.clipsDiscarded>0 && u.clipsDiscarded+" excluded");
        break;
      case "planner":
        name=done && plan ? plan : "Agent review";
        info=join(count(context.wakeExamples,"wake example"),count(context.quietExamples,"quiet example"),
          done && context.linesAdded && count(context.linesAdded,"new prompt")) || count(u.modelCalls,"model request");
        break;
      case "calibration":
        name="Detector calibration";
        info=join(count(u.trainingClips,"training clip"),count(u.epochs,"epoch"));
        break;
      case "network":
        if (artifact) network=true;
        name=done && !artifact && u.trainingClips==null ? "Neural network check" : "Neural network training";
        info=join(count(u.trainingClips,"training clip"),count(u.positiveExamples,"positive example"),
          count(u.negativeExamples,"negative example"));
        break;
      default: continue;
    }
    steps.push({name,info,charge,artifact,state:done ? "done" : failed ? "failed" : "unfinished"});
  }
  const trained=steps.some(s=>s.artifact);
  const fit=run.parts.some(p=>p.stage==="network" || p.stage==="calibration");
  const title=network ? "Published a neural detector" : trained ? "Published a calibration" :
    run.pending ? "Awaiting completion" :
    run.failed ? "Run interrupted" : fit ? "No new weights" : plan ||
    (steps.some(s=>s.name==="Agent review") ? "Reviewed examples" : "Run complete");
  const note=join(run.pending && "Unfinished",run.failed && "Failed step",run.unpriced && "Partial cost");
  return {steps,title,trained,fit,note,method:digest(run.method) ? run.method : null};
}

// Run numbers are local to a detector pack and word. A link from an
// earlier pack must never silently open a different training run.
export const runNumber=value=>/^[1-9][0-9]{0,14}$/.test(value) ? Number(value) : 0;
export function runPath(word,number,release) {
  return "/runs?word="+word+"&run="+number+"&pack="+release.slice(0,12);
}

// Report provider counts. Cached input and reasoning output are subsets.
// A missing measurement must not become zero, including on partial failures.
export function tokenCounts(parts) {
  const calls=parts.filter(p=>["screening","planner"].includes(p.stage));
  if (!calls.length) return;
  const sum=(...keys)=>{
    let total=0;
    for (const {units={}} of calls) {
      const n=keys.map(k=>units[k]).find(Number.isSafeInteger);
      if (n==null || n<0) return;
      total+=n;
    }
    return total;
  };
  const input=sum("modelInput"),output=sum("modelOutput");
  return {input,output,sum};
}
export function tokenUsage(parts) {
  const use=tokenCounts(parts);
  if (!use) return;
  const {input,output,sum}=use;
  const total=input!=null && output!=null ? input+output : undefined;
  const short=sum("astraWrite30m","longWrite30m","unpricedWrite30m");
  const long=sum("astraWrite12h","longWrite12h","unpricedWrite12h");
  const fmt=(n,label)=>n==null ? "" : n.toLocaleString("en-US")+" "+label;
  const projected=sum("estimatedInput"),generated=sum("estimatedOutput");
  if (projected!=null && generated!=null) return {total:"Usage unreported",
    detail:join("Text estimate",fmt(projected,"in"),fmt(generated,"out"),"Excluded from cost")};
  return {total:fmt(total,"tokens"),detail:join(fmt(input,"in"),fmt(output,"out"),
    fmt(sum("astraCached","longCached","unpricedCached"),"cached"),
    short>0 && fmt(short,"30 min cache writes"),long>0 && fmt(long,"12 h cache writes"),
    fmt(sum("audioTokens"),"audio"),fmt(sum("reasoning"),"reasoning"))};
}
