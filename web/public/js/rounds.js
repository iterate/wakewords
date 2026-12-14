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
  let share=null, saved, frozen=false, asking=false;
  function state(value) {
    share=value;
    toggle.setAttribute("aria-checked",String(Boolean(share)));
    toggle.title=share ? "Stop uploading recordings (G)" : "Upload recordings (G)";
  }
  async function publish(rec) {
    rec.consent=publicConsent;
    try {
      await donate(rec,shelf);
      if (!rec.receipt) throw Error("Missing receipt");
      const result=await verifiedClips(rec.receipt).catch(()=>null);
      if (!result || result.state!=="complete") note("Recording saved. Check clip status in History.",4500);
      else if (result.reviewing) note("Saved for review. Thanks!",2800);
      else if (!result.shared) note("No new clips this time.",3300);
      return;
    } catch { /* The exact same recording can be retried from History. */ }
    note("Couldn’t confirm the upload. Check History.",4500);
  }
  // The first invitation already shows the terms. Either button resumes
  // training. A preview is optional and never counts as permission.
  function choose(value) {
    if (!saved || document.hidden) return;
    if (value && previewChanged(saved,saved.details)) return;
    const rec=saved;
    saved=null;
    $("round-end").hidden=true;
    state(value);
    if (value) void publish(rec);
    resume();
  }
  $("opt-in").onclick=()=>choose(true);
  $("play-local-only").onclick=()=>choose(false);
  $("round-preview").onclick=()=>{ if (saved) previewRecording(saved); };

  // Turning sharing on from the toolbar is the other entry point. Pause
  // the mic to show the same terms, preserving any manual mute on return.
  toggle.onclick=()=>{
    if (share) return state(false);
    if (asking || saved) return;
    asking=true;
    frozen=hold();
    permission.showModal();
    permission.querySelector(".permission-info").scrollTop=0;
  };
  $("round-details").onclick=()=>{
    if (current()) previewRecording(current(),{live:true,muted:true});
  };
  function close() {
    if (!asking || permission.open) return;
    asking=false;
    if (frozen) release();
    frozen=false;
    $("cue").focus({preventScroll:true});
  }
  function decide(value) {
    if (!permission.open) return;
    state(value);
    permission.close();
    close();
  }
  $("allow-rounds").onclick=()=>decide(true);
  $("decline-rounds").onclick=()=>decide(false);
  permission.oncancel=e=>{
    e.preventDefault();
    permission.close();
    close();
  };
  permission.onclose=close;
  state(null);
  return {
    get decided() { return share!==null; },
    get sharing() { return share===true; },
    publish,
    offer(rec) {
      saved=rec;
      $("round-end").hidden=false;
    },
    end() {
      saved=null;
      asking=frozen=false;
      permission.close();
      $("round-end").hidden=true;
      state(null);
    },
  };
}
