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
    counter.querySelector("span").animate([{transform:"scale(1)"},{transform:"scale(1.22) rotate(-6deg)"},{transform:"scale(1)"}],{duration:420});
  });
}

// Show file transfer and verified clips separately. A receipt confirms
// arrival. A later replay can award points for eligible clips.
function receipts(shelf,active) {
  const status=$("save-status"), after=$("last-upload");
  let local=0, received=0, writing=0, sending=0, failed=0, stopped=false, enabled=false, temporary=false;
  const lines=n=>n+(n===1?" line":" lines");
  function paint(bonus=0) {
    const uploaded=lines(received)+" uploaded";
    const partial=(received ? received+" uploaded · " : "")+failed+" unconfirmed";
    if (stopped) {
      if (!active()) return;
      after.hidden=!sending && !received && !failed;
      // Following a link in this tab would cancel its pending uploads.
      if (sending) after.removeAttribute("href");
      else after.href=after.dataset.history;
      after.textContent=sending ? "Uploading "+lines(sending)+"… Keep this tab open." :
        failed ? partial+" · History" : "Stopped · "+uploaded;
      return;
    }
    status.dataset.state=failed?"failed":sending?"sending":enabled?"on":"local";
    status.textContent=sending ? "Uploading…" : failed ? partial :
      enabled ? received ? uploaded : "Uploads on" :
      temporary ? "Only in this tab" : writing ? "Saving…" : local ? lines(local)+" saved here" : "Recording locally";
    if (!bonus) return;
    const plus=document.createElement("i");
    plus.textContent="+"+bonus;
    plus.setAttribute("aria-hidden","true");
    status.append(plus);
    setTimeout(()=>plus.remove(),1600);
  }
  return {
    start() { after.hidden=true; paint(); },
    set(value) { enabled=value; paint(); },
    end() { stopped=true; paint(); },
    async save(work,permitted) {
      ++writing;
      paint();
      let added=0, pending=0;
      try {
        const value=await work;
        if (!value) { temporary=true; return; }
        if (typeof value==="boolean") { ++local; return; }
        const rec=value;
        temporary=!rec.saved;
        if (rec.saved) ++local;
        if (!permitted?.()) return;
        if (rec.receipt) return;
        pending=rec.events.filter(e=>e.type==="prompt.completed").length;
        if (!pending) return;
        sending+=pending;
        paint();
        rec.consent=publicConsent;
        await donate(rec,shelf,permitted);
        if (!rec.receipt) { if (permitted()) failed+=pending; return; }
        added=pending;
        received+=added;
        void verifiedClips(rec.receipt).catch(()=>{});
      } catch {
        if (pending) failed+=pending;
        else temporary=true;
      } finally {
        sending-=pending;
        --writing;
        paint(added);
      }
    },
  };
}

// The first invitation covers the completed take. While opted in, each
// subsequent verdict seals its own replayable file. Never persist permission.
export function rounds(shelf,{resume,hold,release,current}) {
  scoring();
  const toggle=$("share-rounds"), permission=$("round-permission");
  // Remember showing the invitation, never permission to upload in a
  // later session. The toolbar remains available if someone changes their mind.
  const invitation="wake.uploadOffered";
  let offered=false;
  function seen() {
    try { return offered || localStorage.getItem(invitation)==="1"; }
    catch { try { return sessionStorage.getItem(invitation)==="1"; } catch { return offered; } }
  }
  function remember() {
    offered=true;
    try { localStorage.setItem(invitation,"1"); }
    catch { try { sessionStorage.setItem(invitation,"1"); } catch {} }
  }
  let share=null, saved, frozen=false, asking=false, grant=0, log, game=0;
  function state(value) {
    share=value;
    ++grant;
    log?.set(Boolean(value));
    toggle.setAttribute("aria-checked",String(Boolean(share)));
    toggle.title=share ? "Stop uploading recordings (G)" : "Upload recordings (G)";
  }
  function save(work) {
    const id=grant;
    return log.save(work,share ? ()=>id===grant && !document.hidden : null);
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
    void save(rec);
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
    remember();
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
    get decided() { return share!==null || seen(); },
    get sharing() { return share===true; },
    save,
    start() {
      const id=++game;
      log=receipts(shelf,()=>game===id);
      log.start();
    },
    offer(rec) {
      // Another tab may have shown the invitation while this take saved.
      if (seen()) return resume();
      saved=rec;
      $("round-end").hidden=false;
      remember();
    },
    end() {
      log?.end();
      log=null;
      saved=null;
      asking=frozen=false;
      permission.close();
      $("round-end").hidden=true;
      state(null);
    },
  };
}
