import { percent, markers, showRates, explore } from "./rates.js";
import { displayName } from "./links.js";

let graphic;

export function focus(node,rows,i) {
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
  node.style.setProperty("--at",rows.length===1 ? .5 : i/(rows.length-1));
  const high=Number(node.dataset.high);
  if (node.id==="trace") markers(node,p,high);
  else node.style.setProperty("--score-y",(high-p.score)/(high-Number(node.dataset.low)));
}

export function draw(node,points,high,large=false,low=0) {
  const target = node.querySelector(".picture");
  node.dataset.high=high;
  node.dataset.low=low;
  graphic ??= import("./plot.js").catch(()=>null);
  void graphic.then(charts=>{
    if (!charts || !target.isConnected) return;
    target.host?.destroy();
    target.host = charts.plot(target,points,{large,high,low,summary:!large,domain:points.length===1?[-1,1]:undefined});
  }).catch(()=>{ target.hidden=true; });
}

function card(word,points,low,high,details,dialog) {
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
  if(dialog) node.setAttribute("aria-haspopup","dialog");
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

// Site and canvas share the same chart, independent of how data arrives.
export function scoreGrid(grid,words,history,details,dialog=false) {
  const active=grid.contains(document.activeElement) ? document.activeElement.dataset.model : null;
  for(const target of grid.querySelectorAll(".picture")) target.host?.destroy();
  const scores=history.flat().map(p=>p.score).filter(Number.isFinite);
  const low=scores.length ? Math.max(0,Math.floor(Math.min(99,...scores))-1) : 0;
  const high=scores.length ? Math.min(100,Math.ceil(Math.max(1,...scores))+1) : 100;
  grid.replaceChildren(...words.map((word,i)=>card(word,history[i],low,high,details,dialog)));
  if(active) [...grid.children].find(node=>node.dataset.model===active)?.focus({preventScroll:true});
}
