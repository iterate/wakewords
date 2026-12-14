import { cohort, errors, series, balanced, timed, percent, describeRates, markers, ceiling, showRates } from "./rates.js";
import { $,el,get,link } from "./lab-ui.js";
import { runPath } from "./run-log.js";
import { plainWords } from "./links.js";
import { reviewTime } from "./live.js";

const number=(n,digits=1)=>Number.isFinite(n) ?
  Number(n.toFixed(digits)).toLocaleString("en-US",{maximumFractionDigits:digits}) : "Unknown";
export const money=n=>n==null ? "Unknown" : n===0 ? "$0" : n<100 ? "<$0.0000001" :
  "$"+(n/1e9).toFixed(n<1e6 ? 7 : n<1e7 ? 5 : n<1e9 ? 3 : 2);
export const minutes=ms=>ms<6000 ? number(ms/1000)+" s" : number(ms/60000,2)+" min";
const when=at=>new Date(at).toLocaleString("en-GB",{day:"numeric",month:"short",hour:"2-digit",minute:"2-digit",timeZone:"UTC"})+" UTC";
const plural=(n,label)=>number(n)+" "+label+(n===1?"":"s");
const methods=id=>"/api/open/methods/"+id+".md";
const stages={context:"Run overhead",conversation:"Owner conversations",planner:"Agent requests",screening:"Audio checks",network:"Neural training",calibration:"Calibration",replay:"Recording replay",
  feedback:"Ratings",evaluation:"Evaluation",synthesis:"Speech generation",alignment:"Word alignment",
  transcription:"Transcription",sandbox:"Legacy evaluation"};
const item=(label,value)=>{
  const slot=el("div");
  slot.append(el("strong",value),el("small",label));
  return slot;
};
function bill(label,value,note) {
  const row=el("details",null,"item");
  const title=el("summary");
  title.append(el("b",money(value)),document.createTextNode(label));
  row.append(title,el("p",note));
  return row;
}
function charge(s) {
  const u=s.units, counts=[plural(s.attempts,"attempt")];
  if (s.failed) counts.push(s.failed+" failed");
  if (s.pending) counts.push(s.pending+" unfinished");
  if (s.unpriced) counts.push(s.unpriced+" with missing charges");
  if (u.modelInput!=null) counts.push(number(u.modelInput)+" tokens in");
  if (u.modelOutput!=null) counts.push(number(u.modelOutput)+" out");
  const cached=(u.astraCached||0)+(u.longCached||0)+(u.unpricedCached||0);
  if (cached) counts.push(number(cached)+" cached");
  if (u.reasoning) counts.push(number(u.reasoning)+" reasoning tokens");
  if (u.audioClips) counts.push(plural(u.audioClips,"clip")+" checked",minutes(u.audioMs)+" of audio");
  if (u.clipsTrimmed) counts.push(number(u.clipsTrimmed)+" trimmed");
  if (u.clipsDiscarded) counts.push(number(u.clipsDiscarded)+" excluded");
  if (u.acceptedClips!=null) counts.push(plural(u.acceptedClips,"accepted clip"));
  if (u.rejectedClips) counts.push(plural(u.rejectedClips,"rejected clip"));
  if (u.droppedExamples) counts.push(plural(u.droppedExamples,"example")+" over capacity");
  if (u.fitMs) counts.push(minutes(u.fitMs)+" fitting");
  if (u.containerMs) counts.push(minutes(u.containerMs)+" container request time");
  if (u.classA || u.classB) counts.push(number((u.classA||0)+(u.classB||0),2)+" R2 operations");
  if (u.readRows || u.writtenRows) counts.push(number(u.readRows||0)+" rows read",number(u.writtenRows||0)+" rows written");
  if (u.objectMs) counts.push(minutes(u.objectMs)+" object time");
  if (u.audioMs || u.ttsMs) counts.push(minutes(u.audioMs||u.ttsMs)+" audio");
  return bill(stages[s.stage],s.estimatedNanoUSD,counts.join(" · ")+". Rates dated "+s.tariff+".");
}

function runItem(run,release) {
  const day=new Date(run.day*86400000).toLocaleDateString("en-GB",{day:"numeric",month:"short",timeZone:"UTC"});
  const state=run.pending ? " · unfinished" : run.failed ? " · failed step" : run.unpriced ? " · partial" : "";
  const group=el("details",null,"item"), title=el("summary");
  title.append(el("b",money(run.estimatedNanoUSD)),document.createTextNode("Run "+run.run+" · "+day+state));
  group.append(title);
  for (const p of run.parts) {
    const row=el("div",null,"line");
    const name=stages[p.stage]+(p.status==="done" ? "" : " · "+p.status);
    row.append(p.build ? link(name,build(p.build)) : el("span",name),el("b",money(p.charge)));
    group.append(row);
  }
  if (plainWords.includes(word)) group.append(link("Agent log",runPath(word,run.run,release)));
  group.append(link("Run instructions",methods(run.method)));
  return group;
}
function replaceItems(host,items) {
  const opened=new Set([...host.querySelectorAll("details[open]")].map(row=>row.firstChild.lastChild.textContent));
  for (const row of items) row.open=opened.has(row.firstChild.lastChild.textContent);
  host.replaceChildren(...items);
}
function summary(data) {
  const {initial:a,volunteers:v,practice:p,clips,stages:list,models}=data;
  const amount=data.estimatedNanoUSD;
  const review=reviewTime(data.review);
  $("next-review").hidden=!review;
  $("next-review").textContent=review;
  $("six").hidden=!data.pack;
  if (data.pack) {
    const all=data.pack.volunteers;
    const count=data.pack.words?.length || 6;
    $("six").querySelector("summary").textContent=count===6 ? "All six words" : "All "+count+" names";
    $("combined").textContent=minutes(all.ms)+" across "+plural(all.recordings,"recording")+" from "+
      plural(all.browsers,"browser")+". We count each browser once across these words. "+
      money(data.pack.estimatedNanoUSD)+" in estimated costs so far, excluding unassigned and unpriced work.";
  }
  $("totals").replaceChildren(item("Est. spend",amount ? money(amount) : "—"),
    item("Volunteer time",v.ms ? minutes(v.ms) : "—"),item("Browsers",number(v.browsers)));
  const gaps=data.earlierModelCalls+data.missing;
  $("coverage").textContent=(amount ? "Partial estimate at list prices." : "No priced activity yet.")+
    (gaps ? " "+plural(gaps,"request")+(gaps===1?" has":" have")+" incomplete costs." : "");
  $("effort").textContent=v.ms ? minutes(v.ms)+" across "+plural(v.recordings,"recording")+" from "+plural(v.browsers,"browser")+
    ". A family can share a browser. A person can use several." : "No measured contributions yet.";
  $("practice-time").textContent=p.prompts ? plural(p.prompts,"timed line")+" took "+minutes(p.ms)+
    " in "+plural(p.batches,"practice round")+". This includes unshared takes and overlaps with contributions." : "We also time new practice lines, even if the recording stays local.";
  $("split").textContent=plural(clips.count,"verified clip")+" · "+minutes(clips.ms)+" of audio · "+clips.train+" train · "+
    clips.validation+" validation · "+clips.test+" blind test."+
    (clips.pending ? " "+plural(clips.pending,"clip")+" awaiting review." : "");
  const breakdown=list.filter(s=>!s.extra).map(charge);
  if (a?.family==="names") {
    const u=a.units;
    const speech=bill("Gemini speech",a.estimatedNanoUSD,
      number(u.geminiCalls)+" requests · "+number(u.inputTokens)+" text and "+number(u.audioTokens)+" audio tokens. "+
      number(u.geminiClips)+" clips passed screening. Includes the cost of rejected takes.");
    const compute=bill("Local training",null,minutes(a.history.at(-1).allocatedMs)+" allocated across "+a.fits.length+
      " attempts. Each shares its time equally among its names. Machine power is unpriced.");
    const samples=bill("Synthetic examples",null,number(u.piperClips)+" Piper · "+number(u.edgeClips)+" Edge · "+
      number(u.kokoroClips)+" Kokoro. All Kokoro voices are reserved for a separate check.");
    speech.append(link("Speech receipts","/packs/bootstrap/"+a.release+"-speech.json"));
    compute.append(link("Training log","/packs/bootstrap/"+a.release+"-log.json"));
    breakdown.unshift(speech,compute,samples);
  } else if (a) {
    const u=a.units;
    const speech=bill("Original speech",a.estimatedNanoUSD,
      "OpenAI generated "+u.openaiCalls+" recordings ("+minutes(u.openaiSamples/16)+"). Gemini generated "+
      u.geminiCalls+" ("+minutes(u.geminiSamples/16)+"). We count each cached response once, before trimming.");
    // The original speech banks are sparse. Prefixed words have no
    // per-word extraction count, but still use the shared examples.
    const extracted=u.extractedClips ? " and "+number(u.extractedClips)+" extracted examples" : "";
    const local=bill("Local training & data",null,minutes(a.history.at(-1).allocatedMs)+" allocated to this word across "+
      a.fits.length+" logged fits. "+number(u.piperClips+u.kokoroClips+u.edgeCalls)+" other speech clips"+extracted+
      ". "+number(a.shared.extractedClips)+" additional clips shared by all six words.");
    breakdown.unshift(speech,local);
  }
  replaceItems($("breakdown"),breakdown);
  $("unpriced").textContent="We count measured work before credits. Earlier API bills, machine power, idle capacity, CPU usage and ongoing storage are unknown.";
  $("experiments").hidden=!list.some(s=>s.extra);
  $("other-costs").replaceChildren(el("p","Optional tools, excluded from model costs."),...list.filter(s=>s.extra).map(charge));
  $("run-ledger").hidden=!data.runs.length;
  replaceItems($("runs"),data.runs.map(run=>runItem(run,data.release)));
  for (const [id,key] of [["older-runs","runBefore"],["older-builds","before"]]) {
    $(id).hidden=!data[key];
    if (data[key]) $(id).href=$("cost-data").href+"?"+key+"="+data[key];
  }
  $("build-ledger").hidden=!models.length;
  $("bills").replaceChildren(...models.map(r=>{
    const row=el("div",null,"line"), info=el("div");
    info.append(link(title(r),build(r.id)),el("p","Run "+r.run+" · "+money(r.fitNanoUSD)+" fit · "+
      money(r.measuredNanoUSD+(a?.estimatedNanoUSD||0))+" to date · "+minutes(r.volunteers.ms)+" contributed"));
    row.append(info,link("Method",methods(r.method)));
    return row;
  }));
}

let word,selected,axis,group,archive,replay;
const paper="https://github.com/iterate/wakewords/blob/main/COMMUNITY.md";
const historyGroup="History", pack="Detectors", clips="Clips";
const comparison=key=>key===pack || key===clips;
const build=id=>"/open?word="+word+"&build="+id+"#models";
const title=r=>r.kind==="ikww1" ? "Network "+r.id.slice(0,7) : "Calibration "+r.version;
const coordinates={at:when,fit:minutes,usd:money,time:minutes};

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

function trace(points) {
  const graph=$("curve"),target=$("curve-area"),select=$("axis");
  for(const opt of select.options) opt.disabled=!points.some(p=>p[opt.value]!=null && p[opt.value]>0);
  if (select.querySelector('[value="'+axis+'"]').disabled) axis="at";
  select.value=axis;
  const format=coordinates[axis];
  const rows=points.map(p=>({...p,index:p[axis]}));
  const xs=rows.map(p=>p.index),min=Math.min(...xs),max=Math.max(...xs),single=max===min;
  const domain=single ? [min-1,min+1] : [min,max];
  const high=ceiling(rows);
  const project=p=>single ? .5 : (p.index-min)/(max-min);
  graph.setAttribute("aria-valuemax",rows.length);
  $("scale-hi").textContent=high+"%";
  $("scale-lo").textContent="0%";
  $("range").replaceChildren(...(single ? ["",format(min),""] : [format(min),format(max)]).map(t=>el("small",t)));
  $("comparison-note").textContent=group===historyGroup ?
    rows[0].href ? "Cumulative spending through each export. Fit time is shared among the names trained together. Compute costs are unknown." :
    axis==="usd" ? "All builds reused the same generated speech. We have no separate machine bill for each fit." :
    "Fit minutes split logged training time evenly across six words. Dates come from the original model files." :
    "Each point includes measured costs and contributions up to that release. Some charges are unknown.";
  const highlight=i=>{
    const p=rows[i];
    selected=p.id;
    graph.setAttribute("aria-valuenow",i+1);
    graph.setAttribute("aria-valuetext",p.title+", "+describeRates(p)+", "+format(p.index));
    graph.style.setProperty("--at",project(p));
    markers(graph,p,high);
    showRates($("error-rates"),p);
    const result=link(p.title,p.href || build(p.id));
    const detail=el("span",format(p.index));
    const counts=number(p.fp)+"/"+number(p.negatives)+" false positives · "+number(p.fn)+"/"+number(p.signals)+" false negatives";
    $("result").replaceChildren(result,detail,el("small",counts));
    if (comparison(group)) {
      $("comparison-note").replaceChildren(group===pack ?
        "A wake must be correct, on time and happen once. " : "Clip tests ignore timing. ",link("Full results",paper));
    }
  };
  const current=rows.findIndex(r=>r.id===selected);
  highlight(current<0 ? rows.length-1 : current);
  const inspect=e=>{
    const box=target.getBoundingClientRect();
    const x=(e.clientX-box.left-5)/(box.width-10);
    const y=(e.clientY-box.top-5)/(box.height-10);
    const distance=p=>Math.abs(project(p)-x)+.07*Math.min(...[p.fpr,p.fnr].filter(Number.isFinite).map(n=>Math.abs(1-n/high-y)));
    const i=rows.reduce((best,p,i)=>distance(p)<distance(rows[best]) ? i : best,0);
    if (selected!==rows[i].id) highlight(i);
  };
  graph.onpointerdown=graph.onpointermove=inspect;
  graph.onkeydown=e=>{
    const i=rows.findIndex(r=>r.id===selected);
    const next={ArrowRight:i+1,ArrowLeft:i-1,ArrowUp:i+1,ArrowDown:i-1,Home:0,End:rows.length-1}[e.key];
    if (Number.isInteger(next)) { e.preventDefault(); highlight(Math.max(0,Math.min(rows.length-1,next))); }
  };
  target.host?.destroy();
  target.replaceChildren();
  const render=target.render=Symbol();
  import("./plot.js").then(({plot})=>{
    if (target.render!==render) return;
    target.host=plot(target,rows,{large:true,high,domain,pointsOnly:single,
      label:"False positives and false negatives by "+select.selectedOptions[0].text});
  }).catch(()=>{ graph.hidden=true; $("results-table").open=true; });
  $("score-list").replaceChildren(...rows.map((p,i)=>{
    const row=el("div",null,"line");
    const b=el("button",p.title,"link");
    b.onclick=()=>{ highlight(i); graph.focus(); };
    row.setAttribute("aria-label",describeRates(p));
    row.append(b,el("span",format(p.index)),el("strong",percent(p.fpr,2),"rate-key fpr"),
      el("strong",percent(p.fnr,2),"rate-key fnr"));
    return row;
  }));
}

let last;
export async function costs(current,requested) {
  word=current;
  const endpoint="/api/open/costs/"+word;
  $("cost-data").href=endpoint;
  const data=await get(endpoint).catch(error=>{
    if (error.status!==404) throw error;
    return null;
  });
  for (const section of $("costs").querySelectorAll("section:not(:last-child)")) section.hidden=!data;
  if (!data) {
    last=null;
    $("totals").replaceChildren();
    $("coverage").textContent="Costs appear after the first public clip or model.";
    return;
  }
  if (data.initial && !archive) [archive,replay]=await Promise.all([
    get("/api/progress").catch(()=>get("/packs/history.json")),get("/packs/replay.json").catch(()=>null),
  ]);
  if ($("costs").hidden) return;
  const id=JSON.stringify(data);
  if (id===last && $("curve-area").host) return;
  last=id;
  summary(data);
  const set=cohorts(data,archive,replay);
  selected??=requested;
  group??=[...set].find(([,points])=>points.some(p=>p.id===selected))?.[0];
  if (!set.has(group)) group=set.keys().next().value;
  axis??=comparison(group) ? "usd" : "fit";
  const available=Boolean(group);
  for(const id of ["curve","range","result","results-table","axis","error-rates"]) $(id).hidden=!available;
  const controls=$("cohorts");
  controls.hidden=set.size<2;
  const change=()=>{
    $("scored-on").textContent=!available ? "No comparable scores yet." :
      group===historyGroup ? set.get(group).length+" builds · Synthetic speech · Lower is better" :
      group===pack ? "Live vs "+set.get(group)[1].title+" · All six on synthetic speech" :
      group===clips ? "Live vs "+set.get(group)[1].title+" · Synthetic clips without timing" :
      group.slice(0,20)+" · Same volunteer validation set";
    if (available) trace(set.get(group));
    for(const btn of controls.children) btn.setAttribute("aria-pressed",String(btn.dataset.key===group));
  };
  controls.replaceChildren(...[...set.keys()].map(key=>{
    const b=el("button",key.slice(0,20));
    b.dataset.key=key;
    b.onclick=()=>{
      if (group===key) return;
      group=key;
      selected=null;
      axis=comparison(group) ? "usd" : "fit";
      change();
    };
    return b;
  }));
  $("axis").onchange=e=>{axis=e.target.value;change();};
  change();
  if (!data.models.some(m=>m.replay)) $("split").append(" Scores need 10 wake examples, 10 quiet examples and 3 browsers in validation.");
}
