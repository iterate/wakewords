import { spoken } from "./words.js";
import { $,audio,choose,durations,el,get,labels,link } from "./lab-ui.js";
import { displayName, unquote } from "./links.js";

let word,base,after="",stack=[],working=false;
const date=n=>new Date(n).toLocaleString(undefined,{month:"short",day:"numeric",hour:"numeric",minute:"2-digit"});
const page=()=>after ? "?after="+after : "";
function login(error) {
  $("workspace").hidden=true;
  $("login").hidden=false;
  $("status").textContent="";
  if (error) $("why").textContent=error;
}
function failed(e) {
  if (e.status===401) login("Your session ended. Sign in to continue.");
  else if (e.status===403) login("Only a member who owns this word can manage it.");
  else $("status").textContent=e.message;
}
async function edit(id,action) {
  if (working) return;
  working=true;
  try {
    await get(base+"/edit",{id,action});
    $("edited").textContent=id.slice(0,8)+" · "+(labels[action] || (action==="eject"?"Ejected":"Restored"));
    await refresh();
  } catch(e) { failed(e); }
  finally { working=false; }
}
function sample(c,index) {
  const item=el("article","","sample");
  item.id="clip-"+c.id;
  const title=el("div","","row");
  const note=c.verifiedBy==="astra" ? " · Astra confirmed the miss" : c.pending ? " · Check first" : c.method==="voice" ? " · Spoken vote" : "";
  const label="#"+(index+1)+" · "+durations(c)+note;
  title.append(el("b",label),el("small",c.id.slice(0,10)));
  item.append(title,audio(base+"/"+c.id+".wav",label));
  const review=c.review;
  if (review) {
    const info=review.state==="queued" ? "Waiting for an audio check" :
      [review.model,date(review.at),review.state==="original" ? "Owner restored original" :
        review.state==="trim" ? `Trimmed to ${review.lo}–${review.hi} ms` :
        review.state==="discard" ? "Excluded" : "Kept",review.reason.replaceAll("_"," ")].join(" · ");
    item.append(el("small",info));
    if (review.state==="trim" && !c.excluded) item.append(audio(c.url,"Trimmed audio"));
  }
  const controls=el("div","","controls");
  const action=(name,verdict,style)=>{
    const b=el("button",name,style);
    b.onclick=()=>edit(c.id,verdict);
    controls.append(b);
  };
  if (c.excluded) {
    title.lastChild.textContent="Ejected";
    action("Restore","restore","link");
  } else {
    if (c.pending) {
      item.append(el("p","Did they say "+displayName(word)+" to wake it up?"));
      action("Confirm miss","fn","good");
      action("Mark quiet","tn");
    } else {
      const select=el("select");
      const fired=["tp","fp"].includes(c.label);
      select.setAttribute("aria-label","Verdict for sample "+(index+1));
      for (const key of fired ? ["tp","fp"] : ["fn","tn"])
        select.add(new Option(labels[key],key,key===c.label,key===c.label));
      select.onchange=async()=>{
        select.disabled=true;
        await edit(c.id,select.value);
        select.value=c.label;
        select.disabled=false;
      };
      controls.append(select);
    }
    if (review?.state==="trim") action("Use original","original","link");
    action("Eject","eject","warn");
  }
  item.append(controls);
  return item;
}
function history(view) {
  const log=$("history");
  const changes=[];
  const entries=[];
  for(const event of view.history) {
    const mine=event.kind==="owner.asked";
    if (["owner.asked","agent.replied","agent.failed","run.failed","trainer.failed"].includes(event.kind)) {
      const entry=el("article","",mine?"mine":"");
      entry.append(el("small",(mine?"You":event.model || "Agent")+" · "+date(event.at)),el("p",event.message));
      if (event.added) entry.append(el("small",event.added+" new lines"));
      for (const suggestion of event.edits || []) {
        const {id,action}=suggestion;
        const handled=view.history.some(h=>h.kind==="sample.changed" && h.id===id && h.n>event.n);
        const c=view.clips.find(c=>c.id===id);
        if (handled || !c || c.pending || c.split==="test") continue;
        const button=el("button","Confirm "+(labels[action] || action)+" · "+id.slice(0,8));
        button.onclick=()=>edit(id,action);
        entry.append(audio(base+"/"+id+".wav","Suggested clip"),button);
      }
      entries.push(entry);
    } else {
      const detail=event.kind==="sample.changed" ? (labels[event.action] || event.action)+" · "+event.id.slice(0,8) :
        event.kind==="release.published" ? "Calibration "+event.version+" · "+event.train+" examples" :
        event.message || event.action || event.count || event.source;
      changes.push(el("p",date(event.at)+" · "+event.kind.replace("."," ")+(detail?" · "+detail:"")));
    }
  }
  log.replaceChildren(...entries);
  log.scrollTop=log.scrollHeight;
  $("actions").replaceChildren(...changes.reverse().slice(0,14));
  $("instructions").replaceChildren(...Object.entries(view.instructions).map(([name,source])=>{
    const d=el("details");d.append(el("summary",name+".md"),el("code",source));return d;
  }));
}
let revision=0;
async function refresh() {
  const serial=++revision;
  const view=await get(base+page());
  if (serial!==revision) return;
  $("status").textContent="";
  $("workspace").hidden=false;
  const t=view.training;
  $("state").textContent=t ? t.train+" training · "+t.validation+" validation · "+t.test+" test" : "No verified examples yet.";
  const checks=view.clips.filter(c=>c.pending && !c.excluded);
  if (checks.length) $("state").append(" · ",link(checks.length===1 ? "Check 1 possible miss ↓" :
    "Check "+checks.length+" possible misses ↓","#clip-"+checks[0].id));
  $("schedule").textContent=view.due ? "Next run "+date(view.due) : "Runs when new evidence arrives";
  $("public").href="/open?word="+word+"#clips";
  $("samples").replaceChildren(...view.clips.map(sample));
  if (!view.clips.length) $("samples").append(el("p","No public samples on this page."));
  $("prev").hidden=!stack.length;
  $("prev").onclick=()=>{after=stack.pop() || "";void refresh().catch(failed);};
  $("next").hidden=!view.after;
  $("next").onclick=()=>{stack.push(after);after=view.after;void refresh().catch(failed);};
  history(view);
}
$("refresh").onclick=()=>refresh().catch(failed);
$("ask").onsubmit=async event=>{
  event.preventDefault();
  const form=event.currentTarget,field=form.elements.message,button=form.querySelector("button");
  const message=field.value.trim();
  if (!message || working) return;
  working=button.disabled=field.disabled=true;
  button.textContent="Working…";
  try {
    await get(base+"/ask"+page(),{message});
    field.value="";
    await refresh();
  } catch(e) { failed(e); }
  finally { working=button.disabled=field.disabled=false; button.textContent="Ask agent"; }
};
function historyReplace(word) {
  window.history.replaceState(null,"","/manage?word="+encodeURIComponent(word));
}
async function inbox(id) {
  const {items,total}=await get("/api/owner/proposals"+(id?"?archive="+id:""),id?{}:undefined);
  $("proposal-count").textContent=String(total);
  $("inbox").replaceChildren(...items.map(item=>{
    const row=el("div","","row"),button=el("button","Archive","link");
    const phrase=el("b",unquote(item.phrase),"wake");
    phrase.dir="auto";
    button.onclick=()=>{
      button.disabled=true;
      inbox(item.id).catch(e=>{ button.disabled=false; failed(e); });
    };
    const details=item.note ? el("small",item.note) : null;
    if (details) { details.dir="auto"; details.style.whiteSpace="pre-line"; }
    const copy=el("div");
    copy.append(phrase);
    if (details) copy.append(details);
    row.append(copy,button);
    return row;
  }));
}
async function start() {
  try {
    const picked=new URLSearchParams(location.search).get("word");
    let requested=picked;
    try {
      if (picked) sessionStorage.setItem("manage-word",picked);
      else requested=sessionStorage.getItem("manage-word");
    } catch {}
    const {words,reviewProposals}=await get("/api/owner/me"+(requested ? "?word="+encodeURIComponent(requested) : ""));
    if (!picked && words.includes(requested)) historyReplace(requested);
    $("logout").hidden=false;
    if (!words.length) return login("This account doesn’t own any wake words.");
    word=choose(words);
    base="/api/owner/"+word;
    $("agent").replaceChildren(spoken(displayName(word)+" agent"));
    await refresh();
    if (reviewProposals) {
      $("proposals").hidden=false;
      $("proposals").ontoggle=()=>{ if ($("proposals").open) inbox().catch(failed); };
      await inbox();
    }
  } catch(e) {
    if (e.status===401) login(location.search.includes("signin=failed") ? "Sign-in didn’t finish. Please try again." : "");
    else failed(e);
  }
}
window.addEventListener("pagehide",()=>{ $("workspace").hidden=true; });
window.addEventListener("pageshow",e=>{if(e.persisted) location.reload();});
void start();
