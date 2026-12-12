import { displayName } from "./links.js";
import { icon } from "./character.js";

// RMS on the 20 ms microphone frames, with a quiet-room floor of -65 dBFS.
// No waveform samples or model history leave this view.
export function microphone(host,symbol="mic") {
  host.innerHTML=icon(symbol)+'<svg viewBox="0 0 238 38" aria-hidden="true"><path/></svg>';
  const trace=host.querySelector("svg:last-child path");
  const bars=new Float32Array(40);
  let frame=0,peak=0;
  function draw() {
    let d="";
    for(let i=0;i<bars.length;i++) {
      const height=Math.round(bars[i]*16);
      d+="M"+(2+6*i)+" "+(18-height)+"v"+(2+height*2);
    }
    trace.setAttribute("d",d);
  }
  draw();
  return {
    level(rms) {
      const db=20*Math.log10(Math.max(.0001,rms));
      peak=Math.max(peak,Math.min(1,(db+65)/53));
      if (++frame%2) return;
      bars.copyWithin(0,1);
      bars[bars.length-1]=peak;
      host.setAttribute("aria-valuenow",String(Math.round(db)));
      draw();
      peak=0;
    },
    clear() {
      frame=peak=0;
      bars.fill(0);
      host.setAttribute("aria-valuenow","-80");
      draw();
    },
  };
}

// Each tile owns one detector's response. A high score is only a proposal.
// The green state comes exclusively from the detector's activation event.
export function wordTile(model,select) {
  const word=model.name, title=displayName(word);
  const node=document.createElement("button");
  node.type="button";
  node.className="word-tile";
  node.dataset.word=word;
  node.innerHTML='<span class="tile-top"><strong></strong><i></i></span><span class="track"><b></b><em></em></span>';
  const fill=node.querySelector("b"),marker=node.querySelector("em"),status=node.querySelector("i");
  node.querySelector("strong").textContent=title;
  marker.style.left=(model.threshold*100)+"%";
  if (select) node.onclick=()=>select(word);
  let peak=0, hits=0, paint=-1;
  function update(value) {
    const percent=Math.round(100*value);
    if (paint===percent) return;
    paint=percent;
    fill.style.transform="scaleX("+value.toFixed(3)+")";
    node.dataset.percent=String(percent);
  }
  function badge(text) {
    status.textContent=text || (hits>1?"✓ "+hits:hits?"✓":"");
    node.setAttribute("aria-label",[title,hits?"Woke up":"Quiet",text].filter(Boolean).join(" · "));
  }
  function clear() {
    node.disabled=true;
    peak=hits=0;
    node.style.removeProperty("--peak");
    delete node.dataset.hit;
    delete node.dataset.label;
    node.title=title+" · Smoothed detector score";
    badge("");
    update(0);
  }
  clear();
  return {
    node,clear,
    score(value) {
      if (value>peak) {
        peak=value;
        node.style.setProperty("--peak",peak.toFixed(3));
      }
      update(value);
    },
    hit() {
      hits++;
      node.dataset.hit=String(hits);
      badge("");
      const group=node.parentElement;
      if (group?.classList.contains("many")) {
        // Scroll just the small tray, never the page or the held button.
        const bounds=group.getBoundingClientRect(), item=node.getBoundingClientRect();
        if (item.top<bounds.top) group.scrollTop+=item.top-bounds.top;
        if (item.bottom>bounds.bottom) group.scrollTop+=item.bottom-bounds.bottom;
      }
    },
    count:()=>hits,
    review(enabled,verdict,showPeak=enabled) {
      node.disabled=!enabled;
      if (!showPeak) return;
      update(peak);
      node.title="Peak "+(peak*100).toFixed(1)+"%"+(enabled?" · Rate "+title:"");
      node.dataset.label=verdict || "";
      badge(({tp:"Right",fp:"False",tn:"Quiet",fn:"Miss"})[verdict]);
    },
  };
}

// The same panel handles one word or a whole pack. Pending changes stay
// local until the tester chooses to save all verdicts for this turn.
export function signals(bus,root,meter,dialog,changed) {
  const input=microphone(meter);
  const tiles=new Map(),ratings=new Map();
  let selected;
  const title=dialog.querySelector("h2"), detail=dialog.querySelector("p");
  function choose(word) {
    selected=word;
    const hits=tiles.get(word).count();
    title.textContent=displayName(word);
    detail.textContent=hits>1 ? hits+" wakes. Rate the latest one here or review each in History." :
      hits ? "I woke up. Was that right?" : "I stayed quiet. Was that right?";
    for (const button of dialog.querySelectorAll("[data-rating]")) {
      const label=button.dataset.rating;
      button.hidden=label==="clear" ? !ratings.has(word) : (["tp","fp"].includes(label)!==Boolean(hits));
    }
    dialog.showModal();
  }
  dialog.onclick=e=>{
    const verdict=e.target.closest("[data-rating]")?.dataset.rating;
    if (!verdict) return;
    if (verdict==="clear") ratings.delete(selected);
    else ratings.set(selected,verdict);
    dialog.close();
    changed();
  };
  bus.on("detector.frame",e=>tiles.get(e.model)?.score(e.smooth));
  bus.on("detector.activated",e=>tiles.get(e.model)?.hit());
  bus.on("audio.chunk",e=>{ if (!meter.hidden) input.level(e.rms); });
  function clear() {
    ratings.clear();
    input.clear();
    if (root.classList.contains("many")) root.scrollTop=0;
    for (const tile of tiles.values()) tile.clear();
    if (dialog.open) dialog.close();
  }
  return {
    input,ratings,clear,
    load(models) {
      clear();
      tiles.clear();
      for (const model of models) tiles.set(model.name,wordTile(model,choose));
      root.replaceChildren(...[...tiles.values()].map(t=>t.node));
      root.dataset.count=String(tiles.size);
      root.classList.toggle("many",tiles.size>6);
    },
    display({visible,checking,review}) {
      meter.hidden=!visible || review;
      root.hidden=!visible || checking;
      const enabled=review && tiles.size>1;
      for (const [word,tile] of tiles) tile.review(enabled,ratings.get(word),review);
    },
  };
}
