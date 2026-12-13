import { spoken } from "./words.js";
import { displayName } from "./links.js";
import { icon } from "./character.js";
import { pauseFrames } from "./turn.js";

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
export function wordTile(model) {
  const word=model.name, title=displayName(word);
  const node=document.createElement("div");
  node.setAttribute("role","meter");
  node.setAttribute("aria-valuemin","0");
  node.setAttribute("aria-valuemax","100");
  node.className="word-tile";
  node.dataset.word=word;
  node.innerHTML='<span class="tile-top"><strong class="wake"></strong><i></i></span><span class="track"><b></b><em></em></span>';
  const fill=node.querySelector("b"),marker=node.querySelector("em"),status=node.querySelector("i");
  node.querySelector("strong").textContent=title;
  marker.style.left=(model.threshold*100)+"%";
  let peak=0, hits=0, paint=-1;
  function update(value) {
    const percent=Math.round(100*value);
    if (paint===percent) return;
    paint=percent;
    fill.style.transform="scaleX("+value.toFixed(3)+")";
    node.setAttribute("aria-valuenow",String(percent));
  }
  function badge() {
    status.textContent=hits>1?"✓ "+hits:hits?"✓":"";
    node.setAttribute("aria-label",title+(hits?" · Woke up":" · Quiet"));
  }
  function clear() {
    peak=hits=0;
    node.style.removeProperty("--peak");
    delete node.dataset.hit;
    node.title=title+" · Smoothed detector score";
    badge();
    update(0);
  }
  clear();
  return {
    node,clear,threshold:model.threshold,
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
      badge();
      const group=node.parentElement;
      if (group?.classList.contains("many")) {
        // Scroll just the meter tray, never the page.
        const bounds=group.getBoundingClientRect(), item=node.getBoundingClientRect();
        if (item.top<bounds.top) group.scrollTop+=item.top-bounds.top;
        if (item.bottom>bounds.bottom) group.scrollTop+=item.bottom-bounds.bottom;
      }
    },
    count:()=>hits,
    showPeak() {
      update(peak);
      node.title="Peak "+(peak*100).toFixed(1)+"%";
    },
  };
}

// The waveform doubles as a disclosure for the full bank of scores.
// Only the current target's score is drawn on the main screen.
export function signals(bus,root,meter,track) {
  const input=microphone(meter), tiles=new Map();
  const panel=root.closest("details"), fill=track.querySelector("b");
  let focus, last, highest=0, peak=0, percent=-1;
  function level(value) {
    if (value>peak) {
      peak=value;
      track.style.setProperty("--peak",peak.toFixed(3));
    }
    if (Math.round(value*100)===percent) return;
    percent=Math.round(value*100);
    fill.style.transform="scaleX("+value.toFixed(3)+")";
  }
  bus.on("detector.frame",({model,smooth})=>{
    const tile=tiles.get(model);
    tile?.score(smooth);
    if (focus===model) level(smooth);
    if (!focus) {
      highest=Math.max(highest,smooth);
      if (model===last) { level(highest); highest=0; }
    }
  });
  bus.on("detector.activated",e=>{
    tiles.get(e.model)?.hit();
    if (!focus || e.model===focus) track.toggleAttribute("data-hit",true);
  });
  bus.on("audio.chunk",e=>{ if (!panel.hidden) input.level(e.rms); });
  function clear() {
    input.clear();
    level(0);
    highest=peak=0;
    track.style.removeProperty("--peak");
    track.removeAttribute("data-hit");
    for (const tile of tiles.values()) tile.clear();
    root.scrollTop=0;
  }
  return {
    input,clear,
    load(models) {
      panel.open=false;
      tiles.clear();
      last=models.at(-1).name;
      for (const model of models) tiles.set(model.name,wordTile(model));
      root.replaceChildren(...[...tiles.values()].map(t=>t.node));
      root.dataset.count=String(tiles.size);
      root.classList.toggle("many",tiles.size>6);
      clear();
    },
    focus(word) {
      focus=word;
      const marker=track.querySelector("em");
      marker.hidden=!word;
      if (word) marker.style.left=tiles.get(word).threshold*100+"%";
    },
  };
}

// Open the existing meter tray on near misses, preserving the listener’s
// own disclosure setting across prompts. Keep timing out of live regions.
export function quietCheck(status,pass,tray) {
  const copy=status.firstElementChild, timer=status.lastElementChild;
  const ring=timer.querySelector("circle"), time=timer.querySelector("b");
  let manual=false, last, reset;
  tray.querySelector("summary").addEventListener("click",()=>{ manual=!tray.open; });
  function draw(state) {
    if (state===last) return;
    last=state;
    const countdown=typeof state==="number";
    const label=state==="voice" ? "I hear you" : "No wake-up means a pass";
    if (copy.textContent!==label) copy.textContent=label;
    status.dataset.phase=countdown ? "wait" : state || "ready";
    timer.hidden=!countdown;
    if (countdown) {
      ring.style.strokeDashoffset=String(100*(1-state/pauseFrames));
      const shown=(Math.ceil(state/5)/10).toFixed(1)+"s";
      if (time.textContent!==shown) time.textContent=shown;
    }
  }
  return {
    prompt(quiet) {
      tray.open=quiet || manual;
      draw(null);
    },
    visible(on) {
      status.hidden=!on;
      if (!on) draw(null);
      if (!on) pass.hidden=true;
    },
    update(turn) { if (!status.hidden) draw(turn.progress()); },
    passed() {
      clearTimeout(reset);
      pass.hidden=false;
      reset=setTimeout(()=>{ pass.hidden=true; },950);
    },
  };
}

// Keep feedback below the meter. Once the next line appears, name the
// previous word so the player knows exactly which miss was counted.
export function missCheck(status,button) {
  let state=null, reset;
  function draw(next,word) {
    if (state===next && !word) return;
    clearTimeout(reset);
    state=next;
    button.hidden=next!=="manual";
    status.replaceChildren();
    if (next==="automatic") status.textContent="Misses count automatically";
    if (next==="logged") {
      status.append(spoken("Miss logged for "+displayName(word)));
      reset=setTimeout(()=>draw(null),2600);
    }
    status.dataset.phase=next || "";
  }
  return {
    clear:()=>draw(null),
    logged:word=>draw("logged",word),
    update(turn,expected) {
      if (state==="logged" && !turn.progress()) return;
      draw(expected ? turn.missState() : null);
    },
  };
}

// Each button is bound to the exact activation (including repeated words).
// Keep its DOM and focus in place while another detector wakes up.
export function wakeRow(event, index, choose) {
  const row=document.createElement("div");
  row.className="wake-row";
  row.dataset.word=event.model;
  const name=displayName(event.model)+(index>1 ? " · "+index : "");
  const word=document.createElement("strong");
  word.append(spoken(name));
  row.append(word);
  for (const [label,title,symbol] of [["tp","Correct","check"],["fp","Wrong","close"]]) {
    const button=document.createElement("button");
    button.type="button";
    button.dataset.rating=label;
    button.setAttribute("aria-label",title+" "+name);
    button.setAttribute("aria-pressed","false");
    button.title=title;
    button.innerHTML=icon(symbol);
    button.append(title);
    button.onclick=()=>choose(event,label);
    row.append(button);
  }
  return row;
}
