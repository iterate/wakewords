import { spoken } from "./words.js";
import { listener } from "./character.js";
import { wordTile, microphone } from "./signals.js";
import { loadSelection } from "./detector.js";
import { $ } from "./lab-ui.js";

const face=listener($("face")), wave=microphone($("pickup"),"sound");
let context, pending, playing, tile;
const catalog=()=>fetch("/packs/index.json").then(r=>r.json());
const index=catalog().then(data=>{
  tile=wordTile(data.models.find(m=>m.name==="iterate"));
  $("response").replaceChildren(tile.node);
  return data;
}).catch(()=>null);

async function setup() {
  const data=await index || await catalog();
  const pack=data.packs.find(p=>p.id==="iterate-pack");
  const engine=await loadSelection([data.models.find(m=>m.name==="iterate")],pack);
  const i=engine.names.indexOf("iterate");
  tile=wordTile(engine.models[i]);
  $("response").replaceChildren(tile.node);
  return {engine,i};
}

function stop(message) {
  if (playing) {
    cancelAnimationFrame(playing.animation);
    playing.source?.stop();
    playing.button.setAttribute("aria-pressed","false");
    playing=null;
  }
  $("what").textContent=message;
  delete $("joined").dataset.now;
  tile?.clear();
  wave.clear();
  face.pose("sleep");
}

// First possible difference, in samples after the name (16 kHz). These
// are the 16 matched pairs from tools/bootstrap/replays/boundary.json.
const endings=[2415,3158,3158,3344,3529,3530,3715,3901,4087,4273,4458,4644,4644,4830,5202,5387];
const bars=endings.map(()=>$("voices").appendChild(document.createElement("span")));
function waitForClue() {
  const ms=$("delay").valueAsNumber;
  const count=endings.filter(t=>t<ms*16).length;
  bars.forEach((bar,i)=>bar.toggleAttribute("data-started",i<count));
  $("heard").textContent=count+" of "+bars.length;
  $("wait").textContent=ms+" ms";
  $("delay").setAttribute("aria-valuetext",ms+" milliseconds, "+count+" of "+bars.length+" pairs");
}
$("delay").oninput=waitForClue;
waitForClue();

function showExamples() {
  const joined=location.hash==="#pause";
  $("singles").hidden=joined;
  $("joined").hidden=!joined;
  for (const link of document.querySelectorAll(".demo-tabs a")) {
    if (link.hash===(joined?"#pause":"#demo")) link.setAttribute("aria-current","true");
    else link.removeAttribute("aria-current");
  }
  stop(instruction());
  if (location.hash==="#timing") {
    $("timing").open=true;
    $("timing").scrollIntoView();
  }
  if (joined || location.hash==="#demo") $("demo").scrollIntoView({block:"center"});
}
const instruction=()=>$("joined").hidden ? "Play a clip to see the detector work." : "Same two sentences. Try both pauses.";
window.addEventListener("hashchange",showExamples);
showExamples();

async function fixture(name) {
  const response=await fetch("/examples/"+name+".wav");
  if (!response.ok) throw Error("Audio unavailable");
  return new Int16Array(await response.arrayBuffer(),44);
}

// Cut only the boundary silence, on 20 ms hops. Both buttons feed the exact
// same speech through a continuous detector, with different amounts of quiet.
const boundary=3360*16;
async function recording({sample,gap}) {
  if (sample) return fixture(sample);
  const [lead,call]=await Promise.all([fixture("neg_mid_sentence"),fixture("iterate")]);
  const tail=call.subarray(600*16);
  const pcm=new Int16Array(boundary+16*gap+tail.length);
  pcm.set(lead.subarray(0,boundary));
  pcm.set(tail,boundary+16*gap);
  return pcm;
}

// A replay through the real browser detector. No microphone or activity bus.
// Both fixtures are canonical mono 16 kHz PCM16 with a 44-byte WAV header.
async function play(button) {
  const same=button===playing?.button;
  stop(instruction());
  if (same) return;
  const run=playing={button};
  button.setAttribute("aria-pressed","true");
  $("what").textContent="Loading…";
  try {
    context ??= new (window.AudioContext || window.webkitAudioContext)();
    const [{engine,i},pcm]=await Promise.all([
      pending ??= setup().catch(e=>{ pending=null; throw e; }),
      recording(button.dataset),
      context.resume(),
    ]);
    if (run!==playing) return;
    const gap=Number(button.dataset.gap)*16;
    if (gap) $("joined").dataset.now="lead";
    const buffer=context.createBuffer(1,pcm.length,16000);
    const samples=buffer.getChannelData(0);
    for (let i=0;i<pcm.length;i++) samples[i]=pcm[i]/32768;
    const source=run.source=context.createBufferSource();
    source.buffer=buffer;
    source.connect(context.destination);
    engine.reset();
    face.pose("listen");
    $("what").replaceChildren(spoken("Listening for Iterate…"));
    const start=context.currentTime+.02;
    source.start(start);
    let pos=0;
    function frame() {
      if (run!==playing) return;
      const elapsed=(context.currentTime-start)*16000;
      const until=Math.min(elapsed,pcm.length);
      while (pos+320<=until) {
        if (gap && pos===boundary) {
          $("joined").dataset.now="pause";
          $("what").textContent="Pause…";
        }
        if (gap && pos===boundary+gap) {
          $("joined").dataset.now="call";
          $("what").textContent="Listening for the call…";
        }
        const chunk=pcm.subarray(pos,pos+320);
        let energy=0;
        for (const v of chunk) energy+=(v/32768)**2;
        const rms=Math.sqrt(energy/320);
        wave.level(rms);
        engine.feed(chunk);
        tile.score(engine.smooth(i));
        if (engine.triggered(i)) {
          tile.hit();
          face.pose("heard");
          $("what").textContent="I woke up at "+((pos+320)/16000).toFixed(2)+" s.";
        }
        pos+=320;
      }
      if (elapsed<pcm.length) { run.animation=requestAnimationFrame(frame); return; }
      delete $("joined").dataset.now;
      if (!tile.count()) {
        face.pose("sleep");
        $("what").textContent=gap ? "I missed the call." : "I stayed quiet.";
      }
      tile.showPeak();
      button.setAttribute("aria-pressed","false");
      playing=null;
    }
    frame();
  } catch {
    if (playing===run) stop("Couldn’t play that clip. Tap to retry.");
  }
}
for (const button of document.querySelectorAll(".examples button")) button.onclick=()=>play(button);
document.addEventListener("visibilitychange",()=>{
  if (document.hidden && playing) stop("Playback stopped.");
});
window.addEventListener("pagehide",()=>{
  if (playing) stop("Playback stopped.");
  context?.close().catch(()=>{});
  context=null;
});
