import { draw, focus, scoreGrid } from "./scoreboard.js";
import { errors, series, voiceCheck, cohort, percent, describeRates, ceiling, explore } from "./rates.js";
import { spoken } from "./words.js";
import { quickPath } from "./links.js";
import { liveQuery,reviewTime } from "./live.js";

const $ = id => document.getElementById(id);
const describe = (r,i) => "Model "+(i+1)+" · "+describeRates(r);
let snapshot, active;
function details(model,initial,stream) {
  active = model;
  const {word,name,points,current} = model;
  const dialog = $("model"), graph=$("trace");
  $("model-title").textContent = name;
  $("try-one").replaceChildren(spoken("Try "+name));
  $("try-one").href = quickPath([word],"mix");
  $("difficult").href="/open?word="+word+"#practice";
  $("word-release").href="/open?word="+word;
  $("word-runs").href="/runs?word="+word;
  $("word-costs").href="/open?word="+word+"#costs";
  $("ratings-link").href = "/dashboard?words="+word;
  $("contribute-quiet").href = quickPath([word],"quiet");
  $("contribute-endings").hidden = !word.endsWith("iterate");
  $("contribute-endings").href = quickPath([word],"endings");
  const lowest=key=>points.filter(p=>p[key]!=null).reduce((a,b)=>!a || b[key]<=a[key] ? b : a,null);
  const jumps=[[current,"In use"],[lowest("fpr"),"Fewest false positives"],[lowest("fnr"),"Fewest false negatives"]];
  $("comparison").hidden=points.length===1;
  $("comparison").innerHTML=jumps.filter(([p])=>p).map(([p,title])=>
    `<button type="button" data-jump="${p.index}">${title}</button>`).join("");
  const high=ceiling(points);
  draw(graph,points,high,true);
  graph.setAttribute("aria-label","False positive and false negative rates · 0 to "+high+"%");
  graph.querySelector(".plot-scale").textContent=high+"%";
  const select = i => {
    const p = points[i];
    focus(graph,points,i);
    graph.setAttribute("aria-valuenow",String(i+1));
    graph.setAttribute("aria-valuetext",describe(p,i));
    $("before").disabled = !i;
    $("next").disabled = i===current.index;
    $("which").textContent = points.length===1 ? "First model · In use" : "Model "+(i+1)+" of "+points.length+(p===current?" · In use":"");
    for(const button of $("comparison").children) button.setAttribute("aria-pressed",String(Number(button.dataset.jump)===i));
    $("metrics").innerHTML = `<p>False positives <strong>${p.fp} / ${p.negatives}</strong></p>
      <p>False negatives <strong>${p.fn} / ${p.signals}</strong></p>`;
    const source = cohort(snapshot,word);
    const wakes = source.wakes?.[word] || 0;
    const breakdown=p.failures ? Object.entries(p.failures).filter(([,n])=>n).map(([reason,n])=>
      n+" "+({miss:"silent",early:"early",late:"late",multiple:"repeated",wrong:"wrong word"})[reason]).join(", ") : "";
    const check=voiceCheck(source.runs[i],word);
    const readings=source.runs[i].pronunciations?.[word];
    const pairs=readings && Object.entries(readings).map(([form,{clean,room}])=>
      form+" · "+clean.hits+"/"+clean.calls+" clean · "+room.hits+"/"+room.calls+" with noise");
    $("method").replaceChildren(...[
      "The score is "+percent(p.score)+". It gives equal weight to waking on a command and staying quiet otherwise. Lower error rates are better.",
      (points.length===1 ? "We tested this first model on " : "Each version of this word heard the same ")+(p.signals+p.negatives).toLocaleString("en")+" synthetic examples in clean and simulated rooms.",
      "A false positive means a detector in this pack triggered on a similar sound or a mid-sentence mention. We divide by the number of lines meant to stay quiet.",
      "A false negative means a command didn’t get exactly one correct wake from 140 ms before to 150 ms after the word ended. We divide by all commands."+
        (breakdown ? " This model’s misses were "+breakdown+"." : ""),
      ...(check ? [check] : []),
      ...(pairs ? ["Both pronunciations were tested with the same voices and phrases.", ...pairs] : []),
      source.hours ? "In a separate "+source.hours.toFixed(1)+"-hour speech test, the current model had "+wakes+" "+(wakes===1?"activation":"activations")+"." : "No background speech test yet.",
      "Model "+(i+1)+" · "+p.sha.slice(0,10)
    ].map(text=>{ const line=document.createElement("p"); line.textContent=text; return line; }));
  };
  graph.setAttribute("aria-valuemax",String(points.length));
  explore(graph,points,select);
  for(const button of $("comparison").children) button.onclick=()=>select(Number(button.dataset.jump));
  $("before").onclick=()=>select(Number(graph.dataset.index)-1);
  $("next").onclick=()=>select(Number(graph.dataset.index)+1);
  for (const details of dialog.querySelectorAll("details")) details.open=false;
  select(initial);
  community();
  dialog.showModal();
  dialog.scrollTop=0;
  stream.watch(true);
  dialog.onclose=()=>{ stream.watch(false); active=null; const node=graph.querySelector(".picture"); node.host?.destroy(); node.host=null; };
}

function community() {
  if (!active) return;
  const { word } = active;
  let good=0, total=0;
  for (const r of snapshot.ratings || []) {
    if (r.word!==word) continue;
    const success = (r.tp||0)+(r.tn||0);
    good+=success;
    total+=success+(r.fp||0)+(r.fn||0);
  }
  $("ratings-link").textContent = !snapshot.ratings ? "Test results ↗" : !total ? "No ratings in 30 days ↗"
    : good+" of "+total+" rated correct · 30 days"+(snapshot.truncated?" · partial":"")+" ↗";
  const lab = snapshot.training?.[word];
  $("splits").hidden = !snapshot.training;
  for (const group of ["train","validation","test"]) $("n-"+group).textContent = lab?.[group] ?? 0;
  $("samples").textContent = !snapshot.training ? "Training counts unavailable." : !lab
    ? "No verified clips yet. Contribute a recording during a test to help."
    : lab.pending ? lab.pending+(lab.pending===1?" clip":" clips")+" awaiting review." :
    lab.version ? "Candidate "+lab.version+" · "+lab.signals+" wake and "+lab.negatives+" quiet training clips." : "";
  const host = $("challengers");
  host.replaceChildren();
  if (!lab) return;
  if (!lab.scores.length) {
    const next=reviewTime({...lab,at:lab.review?.at});
    const status=lab.version ? "Scores unlock after 10 wake and 10 quiet examples from at least 3 validation browsers." :
      next ? "" : "Training needs examples of both wakes and quiet.";
    host.textContent = [status,next].filter(Boolean).join(" ");
    return;
  }
  host.innerHTML = `<details><summary>Compare on the same validation clips</summary>
    <p>In use · ${describeRates(errors(lab.baseline))}</p>
    ${lab.scores.map(s=>`<p>Candidate ${s.version} · ${describeRates(errors(s))}</p>`).join("")}
    <p>The test set stays separate. A candidate never replaces the detector automatically.</p></details>`;
}

export function home(words,release,initial) {
  // Draw the release benchmark immediately, even with no connection to
  // the live ratings service. Never mix reports from another release.
  snapshot=initial;
  const grid=$("scores");
  let stream;
  function paint() {
    const history=words.map(w=>series(snapshot,w));
    const mark=JSON.stringify(history);
    grid.dataset.source=snapshot.source || "archive";
    if(grid.chartKey===mark && grid.childElementCount===words.length) return;
    grid.chartKey=mark;
    scoreGrid(grid,words,history,(model,i)=>details(model,i,stream),true);
  }
  paint();
  $("bench").hidden=false;
  // The grid shows release history. Only an open detail needs live votes.
  stream=liveQuery(["ratings","models"],async()=>{
    const next=await fetch("/api/progress",{credentials:"omit",referrerPolicy:"no-referrer",signal:AbortSignal.timeout?.(6000)})
      .then(r=>r.ok ? r.json() : null).catch(()=>null);
    if (!next) return;
    if (!next.runs?.length) return;
    snapshot={...next,benchmarksByPack:next.benchmarksByPack || initial.benchmarksByPack};
    paint();
    community();
  },{watch:false});
  void stream.refresh();
  return stream;
}
