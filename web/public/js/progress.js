import { errors, series, voiceCheck, cohort, percent, describeRates, ceiling, markers, showRates, explore } from "./rates.js";
import { spoken } from "./words.js";
import { displayName,quickPath } from "./links.js";
import { liveQuery,reviewTime } from "./live.js";

const $ = id => document.getElementById(id);
const describe = (r,i) => "Model "+(i+1)+" · "+describeRates(r);
let graphic;

function focus(node,rows,i) {
  const tip = node.querySelector(".bubble");
  tip.hidden = i==null;
  node.dataset.index = i ?? rows.length-1;
  if (i==null) return;
  const p=rows[i];
  if (node.id==="trace") {
    showRates(tip,p);
  } else {
    tip.textContent="Model "+(i+1)+"\n"+percent(p.score);
  }
  node.style.setProperty("--at",i/Math.max(1,rows.length-1));
  const high=Number(node.dataset.high);
  if (node.id==="trace") markers(node,p,high);
  else node.style.setProperty("--score-y",(high-p.score)/(high-Number(node.dataset.low)));
}

function draw(node,points,high,large=false,low=0) {
  const target = node.querySelector(".picture");
  node.dataset.high=high;
  node.dataset.low=low;
  graphic ??= import("./plot.js").catch(()=>null);
  void graphic.then(charts=>{
    if (!charts || !target.isConnected) return;
    target.host?.destroy();
    target.host = charts.plot(target,points,{large,high,low,summary:!large});
  }).catch(()=>{ target.hidden=true; });
}

function card(word,points,low,high) {
  const name = displayName(word);
  if (!points.length) {
    const node=document.createElement("a");
    node.className="point-card pending";
    node.href="/open?word="+encodeURIComponent(word);
    node.setAttribute("aria-label",name+" · No synthetic score yet · View model");
    node.innerHTML=`<span class="card-top wake">${name}</span><span class="picture" aria-hidden="true"></span>
      <span class="card-score"><strong>—</strong><small>No synthetic score yet</small></span>
      <svg class="expand" width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 15 15 5M6 5h9v9"/></svg>`;
    return node;
  }
  const current = points.at(-1);
  const node = document.createElement("button");
  node.type = "button";
  node.className = "point-card";
  node.dataset.model = word;
  node.setAttribute("aria-haspopup","dialog");
  node.setAttribute("aria-label",name+" · "+percent(current.score)+" · View model scores");
  node.innerHTML = `<span class="card-top wake">${name}</span>
    <span class="picture" aria-hidden="true" inert></span>
    <span class="rate-cursor"></span><span class="bubble" hidden></span>
    <span class="card-score"><strong>${percent(current.score)}</strong></span>
    <svg class="expand" width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 15 15 5M6 5h9v9"/></svg>`;
  node.dataset.index = current.index;
  node.onclick = e => {
    const box = node.querySelector(".picture").getBoundingClientRect();
    const onChart = e.detail===0 || e.clientX>=box.left && e.clientX<=box.right && e.clientY>=box.top && e.clientY<=box.bottom;
    details({ word,name,points,current },onChart ? Number(node.dataset.index) : current.index);
  };
  explore(node,points,i=>focus(node,points,i),()=>focus(node,points,null));
  draw(node,points,high,false,low);
  return node;
}

let snapshot, active;
function details(model,initial) {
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
    $("which").textContent = "Model "+(i+1)+" of "+points.length+(p===current?" · In use":"");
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
      "Each version of this word heard the same "+(p.signals+p.negatives).toLocaleString("en")+" synthetic examples in clean and simulated rooms.",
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
  dialog.onclose=()=>{ active=null; const node=graph.querySelector(".picture"); node.host?.destroy(); node.host=null; };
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
  const history=words.map(w=>series(snapshot,w));
  const scores=history.flat().map(p=>p.score).filter(Number.isFinite);
  const low=scores.length ? Math.max(0,Math.floor(Math.min(99,...scores))-1) : 0;
  const high=scores.length ? Math.min(100,Math.ceil(Math.max(1,...scores))+1) : 100;
  grid.replaceChildren(...words.map((word,i)=>card(word,history[i],low,high)));
  $("bench").hidden=false;
  return liveQuery(["ratings","models"],async()=>{
    const next=await fetch("/api/progress",{credentials:"omit",referrerPolicy:"no-referrer",signal:AbortSignal.timeout?.(6000)})
      .then(r=>r.ok ? r.json() : null).catch(()=>null);
    if (!next) return;
    if (!next.runs?.length) return;
    snapshot={...next,benchmarksByPack:next.benchmarksByPack || initial.benchmarksByPack};
    community();
  });
}
