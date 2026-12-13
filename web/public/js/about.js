import { includeWord, spoken } from "./words.js";
import { listener } from "./character.js";
import { wordTile, microphone } from "./signals.js";
import { loadDetector } from "./detector.js";
import { $ } from "./lab-ui.js";
import { unquote } from "./links.js";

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
  const engine=await loadDetector("/packs/iterate-pack.ikww",pack.models,pack.sha256);
  const i=engine.names.indexOf("iterate");
  tile=wordTile(engine.models[i]);
  $("response").replaceChildren(tile.node);
  return {engine,i};
}

function stop(message) {
  if (!playing) return;
  cancelAnimationFrame(playing.animation);
  playing.source?.stop();
  playing.button.setAttribute("aria-pressed","false");
  playing=null;
  $("what").textContent=message;
  tile?.clear();
  wave.clear();
  face.pose("sleep");
}

// A replay through the real browser detector. No microphone or activity bus.
// Both fixtures are canonical mono 16 kHz PCM16 with a 44-byte WAV header.
async function play(button) {
  const same=button===playing?.button;
  stop("Play a clip to see the detector work.");
  if (same) return;
  const run=playing={button};
  button.setAttribute("aria-pressed","true");
  $("what").textContent="Loading…";
  try {
    context ??= new (window.AudioContext || window.webkitAudioContext)();
    const [{engine,i},bytes]=await Promise.all([
      pending ??= setup().catch(e=>{ pending=null; throw e; }),
      fetch("/examples/"+button.dataset.sample+".wav").then(r=>{
        if (!r.ok) throw Error("Audio unavailable");
        return r.arrayBuffer();
      }),
      context.resume(),
    ]);
    if (run!==playing) return;
    const pcm=new Int16Array(bytes,44);
    const buffer=context.createBuffer(1,pcm.length,16000);
    const samples=buffer.getChannelData(0);
    for (let i=0;i<pcm.length;i++) samples[i]=pcm[i]/32768;
    const source=run.source=context.createBufferSource();
    source.buffer=buffer;
    source.connect(context.destination);
    engine.reset();
    tile.clear();
    wave.clear();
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
        const chunk=pcm.subarray(pos,pos+320);
        let energy=0;
        for (const v of chunk) energy+=(v/32768)**2;
        const rms=Math.sqrt(energy/320);
        face.level(rms);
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
      if (!tile.count()) {
        face.pose("sleep");
        $("what").textContent="I stayed quiet.";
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
for (const button of document.querySelectorAll("[data-sample]")) button.onclick=()=>play(button);
document.addEventListener("visibilitychange",()=>{
  if (document.hidden) stop("Playback stopped.");
});
window.addEventListener("pagehide",()=>{
  stop("Playback stopped.");
  context?.close().catch(()=>{});
  context=null;
});

$("proposal").onsubmit=async event=>{
  event.preventDefault();
  const field=$("word"), button=event.currentTarget.querySelector("button"), status=$("sent");
  const phrase=field.value.trim();
  if (button.disabled) return;
  field.disabled=button.disabled=true;
  status.removeAttribute("data-error");
  status.textContent="Sending…";
  try {
    const result=await fetch("/api/proposals",{
      method:"POST",body:phrase,credentials:"omit",redirect:"error",signal:AbortSignal.timeout?.(10000),
    });
    const data=await result.json();
    if (!result.ok || !data.ok) {
      status.setAttribute("data-error","");
      status.textContent=data.error || "Please try again.";
      return;
    }
    includeWord(phrase);
    status.replaceChildren(spoken("Thanks! "+unquote(phrase)+" is in the review inbox."));
    field.value="";
    face.pose("finish");
  } catch {
    status.setAttribute("data-error","");
    status.textContent="Couldn’t send this time. Please try again.";
  } finally { field.disabled=button.disabled=false; }
};
