import { donate } from "./take.js";
import { previewRecording,previewChanged } from "./preview.js";
import { publicConsent } from "./recording.js";
import { points,verifiedClips } from "./sessions.js";

const $=id=>document.getElementById(id);

// Keep a private score on this device. Only the replay worker knows how
// many clips were valid, public and new. Never award points on a button tap.
function scoring() {
  const counter=$("points");
  let score=points();
  function draw() {
    counter.hidden=!score;
    counter.querySelector("b").textContent=String(score);
    counter.title=score+" verified contributions on this device";
    counter.setAttribute("aria-label",counter.title);
  }
  draw();
  window.addEventListener("storage",()=>{ score=points(); draw(); });
  window.addEventListener("wake-points",()=>{
    const next=points(),n=next-score;
    score=next;
    draw();
    if (n<=0 || matchMedia("(prefers-reduced-motion:reduce)").matches) return;
    const bonus=document.createElement("i");
    bonus.textContent="+"+n;
    counter.append(bonus);
    bonus.animate([{opacity:0,transform:"translateY(12px) scale(.7)"},{opacity:1,transform:"translateY(2px) scale(1.2)",offset:.22},
      {opacity:1,transform:"translateY(0)",offset:.7},{opacity:0,transform:"translateY(-18px) scale(.8)"}],
      {duration:1350,easing:"ease-out"}).finished.finally(()=>bonus.remove());
    counter.animate([{transform:"scale(1)"},{transform:"scale(1.22) rotate(-6deg)"},{transform:"scale(1)"}],{duration:420});
  });
}

// Permission lives for one uninterrupted play session. A saved six-line
// recording is the unit of consent, upload, recovery and replay.
export function rounds(shelf,{resume,hold,release,current,note}) {
  scoring();
  const toggle=$("share-rounds"), permission=$("round-permission");
  let share=null, saved, timer, asking=false, frozen=false, waiting=false;
  function state(value) {
    share=value;
    toggle.setAttribute("aria-checked",String(Boolean(share)));
    toggle.title=share ? "Stop sharing recordings" : "Contribute recordings";
    $("giving-label").textContent=share ? "Sharing" : "Share clips";
  }
  async function publish(rec) {
    rec.consent=publicConsent;
    try {
      await donate(rec,shelf);
      if (!rec.receipt) throw Error("Missing receipt");
      const result=await verifiedClips(rec.receipt).catch(()=>null);
      if (!result || result.state!=="complete") note("Recording saved. Check clip status in History.",4500);
      else if (!result.shared) note("No new clips this round.",3300);
      return;
    } catch { /* The exact same recording can be retried from History. */ }
    note("Couldn’t confirm sharing. Check History.",4500);
  }
  function leave() {
    if (!waiting || !saved || document.hidden) return;
    clearTimeout(timer);
    waiting=false;
    $("round-end").hidden=true;
    const rec=saved;
    saved=null;
    if (share) void publish(rec);
    resume();
  }
  function decide(value) {
    if (!asking) return;
    if (value && saved && previewChanged(saved,saved.details)) return;
    asking=false;
    state(value);
    permission.close();
    if (waiting) leave();
    else {
      if (frozen) release();
      $("cue").focus({preventScroll:true});
    }
    frozen=false;
  }
  function ask() {
    if (asking || waiting && !saved) return;
    clearTimeout(timer);
    asking=true;
    frozen=!waiting && hold();
    permission.showModal();
    permission.scrollTop=0;
  }
  function preview() {
    if (saved) previewRecording(saved);
    else if (current()) previewRecording(current(),{live:true,muted:true});
  }
  toggle.onclick=()=>{ if (share) state(false); else ask(); };
  $("opt-in").onclick=ask;
  $("round-preview").onclick=preview;
  $("round-details").onclick=preview;
  $("allow-rounds").onclick=()=>decide(true);
  $("decline-rounds").onclick=()=>decide(false);
  // Escape and a backdrop tap both dismiss the consent dialog. Neither
  // changes a choice or leaves a paused microphone stuck in that state.
  permission.oncancel=e=>{
    e.preventDefault();
    permission.close();
    dismissed();
  };
  permission.onclose=dismissed;
  function dismissed() {
    if (!asking || permission.open) return;
    asking=false;
    if (frozen) release();
    frozen=false;
    if (waiting) offer();
    else $("cue").focus({preventScroll:true});
  }
  $("play-local-only").onclick=()=>{
    if (share===null) state(false);
    leave();
  };
  function offer() {
    const choice=share===null;
    $("offer").hidden=$("opt-in").hidden=$("round-preview").hidden=!choice;
    $("play-local-only").textContent=choice ? "Play on without sharing" : "Keep playing";
    $("play-local-only").classList.toggle("primary",!choice);
    $("round-end").hidden=false;
    if (!choice) timer=setTimeout(leave,1500);
  }
  state(null);
  return {
    pause() {
      waiting=true;
      toggle.disabled=true;
      $("round-end").hidden=true;
    },
    complete(rec) {
      if (!waiting) return;
      saved=rec;
      toggle.disabled=false;
      offer();
    },
    end() {
      clearTimeout(timer);
      waiting=asking=frozen=false;
      saved=null;
      permission.close();
      toggle.disabled=false;
      $("round-end").hidden=true;
      state(null);
    },
  };
}
