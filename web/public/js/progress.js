import { displayName,quickPath,allModels } from "./links.js";
import { liveQuery,reviewTime } from "./live.js";

const $ = id => document.getElementById(id);
const pct = (value,precision=1) => value.toFixed(precision)+"%";
export const balanced = r => 50*(r.correct/r.signals + r.quiet/r.negatives);
const describe = (r,i) => "Model "+(i+1)+" · "+pct(r.score,2);
let graphic;
const colors = ["#147d65","#4780cb","#8c60c2","#d26338","#c05481","#208a9c"];

export function series({tests,runs}, word) {
  const n = tests[word];
  return runs.map((run,index)=>{
    const c = run.counts[word];
    const r = {correct:c[0]+c[3],signals:n[0]+n[3],quiet:c[1]+c[2]+c[4]+c[5],negatives:n[1]+n[2]+n[4]+n[5]};
    return {...r,index,score:balanced(r),sha:run.sha256};
  });
}

// One pointer/keyboard model for both the card and its larger view. Touch
// can scrub horizontally while the page stays scrollable vertically.
function explore(node,rows,select,clear) {
  const peek = e => {
    const box = node.querySelector(".picture").getBoundingClientRect();
    if (clear && (e.clientY<box.top || e.clientY>box.bottom || e.pointerType==="touch")) return clear();
    const x = (e.clientX-box.left-5)/Math.max(1,box.width-10);
    select(Math.round(Math.max(0,Math.min(1,x))*(rows.length-1)));
  };
  node.onpointermove = peek;
  node.onpointerdown = e => { if (!clear) peek(e); };
  node.onpointerleave = node.onblur = clear || null;
  node.onkeydown = e => {
    const i = Number(node.dataset.index);
    const next = {ArrowLeft:i-1,ArrowRight:i+1,Home:0,End:rows.length-1}[e.key];
    if (Number.isInteger(next)) { e.preventDefault(); select(Math.max(0,Math.min(rows.length-1,next))); }
    if (e.key==="Escape") clear?.();
  };
}

function focus(node,rows,i) {
  const tip = node.querySelector(".bubble");
  tip.hidden = i==null;
  node.dataset.index = i ?? rows.length-1;
  if (i==null) return;
  tip.textContent = describe(rows[i],i);
  node.style.setProperty("--at",i/(rows.length-1));
  const {low,high} = node.dataset;
  node.style.setProperty("--y",(high-rows[i].score)/(high-low));
}

function draw(node,points,color,large=false) {
  const target = node.querySelector(".picture");
  const low = Math.floor(Math.min(...points.map(p=>p.score))-.15);
  const high = Math.ceil(Math.max(...points.map(p=>p.score))+.15);
  node.dataset.low=low;
  node.dataset.high=high;
  node.style.setProperty("--line",color);
  graphic ??= import("./plot.js").catch(()=>null);
  void graphic.then(charts=>{
    if (!charts || !target.isConnected) return;
    target.host?.destroy();
    target.host = charts.plot(target,points,{large,low,high,color,selected:points.length-1});
  }).catch(()=>{ target.hidden=true; });
  return [low,high];
}

function card(word,data) {
  const name = displayName(word);
  const color = colors[allModels.indexOf(word)];
  const points = series(data,word);
  const current = points.at(-1);
  const best = points.reduce((a,b)=>b.score>=a.score?b:a);
  const node = document.createElement("button");
  node.type = "button";
  node.className = "point-card";
  node.dataset.model = word;
  node.setAttribute("aria-haspopup","dialog");
  node.innerHTML = `<span class="card-top">${name}<span aria-hidden="true">↗</span></span>
    <span class="card-score"><strong>${pct(current.score)}</strong><small>Best ${pct(best.score)}</small></span>
    <span class="picture" aria-hidden="true" inert></span><span class="bubble" hidden></span>`;
  node.dataset.index = current.index;
  node.onclick = e => {
    const box = node.querySelector(".picture").getBoundingClientRect();
    const onChart = e.detail===0 || e.clientY>=box.top && e.clientY<=box.bottom;
    details({ word,name,color,points,current,best },onChart ? Number(node.dataset.index) : current.index);
  };
  explore(node,points,i=>focus(node,points,i),()=>focus(node,points,null));
  draw(node,points,color);
  return node;
}

let snapshot, active;
function details(model,initial) {
  active = model;
  const {word,name,points,current,best,color} = model;
  const dialog = $("model"), graph=$("trace");
  $("model-title").textContent = name;
  $("try-one").textContent = "Try "+name;
  $("try-one").href = quickPath([word]);
  const bare=word.replace(/^ok_/,"");
  $("try-pair").href=quickPath([bare,"ok_"+bare],"mix");
  $("difficult").href="/open?word="+word+"#practice";
  $("word-release").href="/open?word="+word;
  $("word-costs").href="/open?word="+word+"#costs";
  $("ratings-link").href = "/dashboard?words="+word;
  $("contribute-quiet").href = quickPath([word],"quiet");
  $("contribute-endings").hidden = !word.endsWith("iterate");
  $("contribute-endings").href = quickPath([word],"endings");
  $("comparison").innerHTML = [ [current,"In use"],[best,"Best score"] ].map(([p,title])=>
    `<button type="button" data-jump="${p.index}">${title} <strong>${pct(p.score,2)}</strong></button>`).join("");
  const [low,high] = draw(graph,points,color,true);
  graph.setAttribute("aria-label","Model score · "+low+" to "+high+"%");
  const select = i => {
    const p = points[i];
    focus(graph,points,i);
    graph.setAttribute("aria-valuenow",String(i+1));
    graph.setAttribute("aria-valuetext",describe(p,i));
    $("before").disabled = !i;
    $("next").disabled = i===current.index;
    $("which").textContent = "Model "+(i+1)+" of "+points.length+(p===current?" · In use":"")+(p===best?" · Best":"");
    $("metrics").innerHTML = `<p>Woke on time <strong>${p.correct} / ${p.signals}</strong></p>
      <p>Stayed quiet <strong>${p.quiet} / ${p.negatives}</strong></p>`;
    const wakes = snapshot.wakes[word] || 0;
    $("method").textContent = "Each model faces the same "+(p.signals+p.negatives).toLocaleString("en")+
      " synthetic tests in clean and simulated rooms. Half the score is for waking once within −140 to +150 ms of the word ending. Half is for ignoring similar sounds and mid-sentence mentions. The chart spans "+low+"–"+high+"%. Model "+(i+1)+" · "+p.sha.slice(0,10)+". "+
      "Separately, the model in use had "+wakes+ " "+(wakes===1?"activation":"activations")+" in "+snapshot.hours.toFixed(1)+" hours of continuous speech.";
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
    : lab.pending ? lab.pending+(lab.pending===1?" possible miss needs":" possible misses need")+" review." :
    lab.version ? "Candidate "+lab.version+" · "+lab.signals+" wake and "+lab.negatives+" quiet training clips." : "";
  const host = $("challengers");
  host.replaceChildren();
  if (!lab) return;
  if (!lab.scores.length) {
    host.textContent = lab.needsFit ? ["Ready for training.",reviewTime(lab.review)].filter(Boolean).join(" ") : !lab.version ? "Training needs examples of both wakes and quiet." :
      "Scores unlock after 10 wake and 10 quiet examples from at least 3 validation browsers.";
    return;
  }
  const best = lab.scores.reduce((a,b)=>balanced(b)>=balanced(a)?b:a);
  host.innerHTML = `Best candidate ${best.version} · ${pct(balanced(best))} versus ${pct(balanced(lab.baseline))} in use.
    <details><summary>Compare on the same validation clips</summary>
    ${lab.scores.map(s=>`<p>Candidate ${s.version} · ${pct(balanced(s),2)}</p>`).join("")}
    <p>The test set stays separate. A candidate never replaces the detector automatically.</p></details>`;
}

export function home(words,release) {
  let built=false;
  return liveQuery(["ratings","models"],async()=>{
    const get = async path=>{
      const r = await fetch(path,{credentials:"omit",referrerPolicy:"no-referrer",signal:AbortSignal.timeout?.(6000)});
      if (!r.ok) throw Error("Scores unavailable");
      return r.json();
    };
    try { snapshot=await get("/api/progress"); }
    catch {
      if (built) return;
      try { snapshot=await get("/packs/history.json"); } catch { return; }
    }
    if (snapshot.runs.at(-1)?.sha256!==release) return;
    if (!built) {
      const grid=$("scores");
      $("protocol").textContent = snapshot.runs.length+" models · Synthetic speech";
      grid.replaceChildren(...words.map(word=>card(word,snapshot)));
      $("bench").hidden=false;
      built=true;
    }
    community();
  });
}
