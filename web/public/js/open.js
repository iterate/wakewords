import { benchmarksByPack } from "./candidates.js";
import { voiceCheck } from "./rates.js";
import { spoken } from "./words.js";
import { opinion } from "./opinions.js";
import { legacyModels,plainWords,playableLine,quickPath,displayName } from "./links.js";
import { $,audio,choose,durations,el,get,labels,link,troubleRow,tryLine } from "./lab-ui.js?v=3";
import { liveQuery,reviewTime } from "./live.js";

const query=new URLSearchParams(location.search);
const listed=new Set(plainWords);
const custom=query.get("word");
if (/^[a-z0-9]+(?:_[a-z0-9]+)*$/.test(custom || "") && custom.length>=2 && custom.length<=24) listed.add(custom);
const word=choose([...listed]),name=displayName(word);
if (plainWords.includes(word)) $("run-log").href="/runs?word="+word;
else $("run-log").hidden=true;
const shared=legacyModels.includes(word);
let catalog,optional,group;
$("manage").href="/manage?word="+word;
const requested=new URLSearchParams(location.search).get("build");
const route=kind=>"/api/open/"+kind+"/"+word;
const drill=build=>"/open?word="+word+"&build="+build;
const asset=(filename,info)=>"/api/open/networks/"+info.sha256+"."+filename.split(".").at(-1);
const size=n=>n>=1e6 ? (n/1e6).toFixed(1)+" MB" : Math.round(n/1024)+" KB";
const test=plainWords.includes(word) ? quickPath([word],"mix") : "/c/"+word+"/join";
$("play").href=test;
$("dataset").href=route("clips");
document.title=name+" · Open lab";
let tab,archive,showQuestions,limit=8;

function file(label,path,data) {
  const a=link(label+" · "+size(data.bytes),asset(path,data));
  a.download=path.split("/").at(-1);
  return a;
}
function item(label,sub,build) {
  const box=el("details","","item"),summary=el("summary");
  summary.append(el("small",sub),el("span",label));
  box.append(summary);
  if (requested===build) {
    box.open=true;
    requestAnimationFrame(()=>{if (tab==="models") box.scrollIntoView({block:"center"});});
  }
  return box;
}
function builds() {
  const files=archive.files;
  const byRun=new Map();
  for (const [key,data] of Object.entries(files)) {
    const [,run]=key.split("/");
    const slug=run.replace(".ikww","");
    if (!byRun.has(slug)) byRun.set(slug,[]);
    byRun.get(slug).push({key,data});
  }
  const order=[archive.current,...archive.measured.slice().reverse(),...byRun.keys()];
  const query=$("search").value.toLowerCase();
  const names=[...new Set([requested,...order])].filter(n=>byRun.has(n) && n.includes(query));
  const list=names.slice(0,limit).map(slug=>{
    const group=byRun.get(slug);
    const status=slug===archive.current ? "Live" : archive.measured.includes(slug) ? "Benchmarked" :
      group[0].key.endsWith(".ikww") ? "Experiment" : "Weights";
    const box=item(slug,status,slug);
    for (const {key,data} of group) {
      box.append(file(key.split("/").at(-1),key,data),el("code","SHA-256 "+data.sha256));
    }
    box.append(link("Link to this release",drill(slug)));
    return box;
  });
  $("builds").replaceChildren(...(list.length ? list : [el("p","No matching builds.")]));
  $("more").hidden=names.length<=limit;
}
async function inventory() {
  if (!shared) {
    const index=await get("/packs/index.json");
    optional=index.models.find(m=>m.name===word);
    if (!optional && plainWords.includes(word)) throw Error("The model list is out of date. Refresh to try again.");
    $("archive").hidden=true;
    $("weights").closest("details").hidden=true;
    $("pack").hidden=!optional;
    $("live-title").replaceChildren(spoken(optional ? name : "Community word"));
    $("live").replaceChildren(spoken(optional ? "Single word · "+(optional.format || "IKWW")+" · "+size(optional.pack_bytes) : name));
    $("pack").href=optional?.pack_url || "/packs/"+word+".ikww";
    $("pack").download=new URL($("pack").href).pathname.split("/").at(-1);
    $("pack").textContent="Download "+name;
    group=optional?.pack && index.packs.find(pack=>pack.id===optional.pack);
    if (group) {
      if (group.models.length>1) {
        const all=link("Download "+group.models.length+" names","/packs/"+group.filename,"button");
        all.download=group.filename;
        $("pack").after(all);
      }
      const notes=el("p","Want to reproduce this experiment? ");
      notes.append(link("Read the bootstrap notes","/bootstrap.md"));
      const box=$("pack").closest(".box");
      box.append(notes);
      const candidateHistory=benchmarksByPack.find(h=>h.runs.at(-1)?.sha256===group.sha256);
      if (candidateHistory) {
        const check=voiceCheck(candidateHistory.runs.at(-1),word);
        if (check) box.append(el("p",check));
        const shelf=el("details",null,"item");
        shelf.append(el("summary","Original releases ("+candidateHistory.runs.length+")"),
          link("How we chose the model","/packs/bootstrap/"+group.sha256+"-selection.json"));
        for (const {name:run,sha256,diagnostics=[]} of [...candidateHistory.runs].reverse()) {
          const row=el("p"),url="/packs/bootstrap/"+sha256;
          row.append(link(run+" · "+sha256.slice(0,10),url+".ikww")," · ",link("Test results",url+".json"));
          for (const kind of diagnostics) row.append(" · ",link(kind==="game-test" ? "Game replay" : "Unseen voices",url+"-"+kind+".json"));
          shelf.append(row);
        }
        box.append(shelf);
      }
    }
    $("play").textContent=plainWords.includes(word) ? "Try "+name : "Record examples";
    $("source").href="/bootstrap.md";
    $("source").textContent="guide to adding a word";
    return;
  }
  archive=await get("/packs/models.json");
  const all=Object.keys(archive.files);
  const buildsCount=all.filter(n=>n.endsWith(".ikww")).length;
  $("pack").href="/packs/"+word+".ikww";
  $("pack").download=word+".ikww";
  $("pack").textContent="Download "+name;
  const bundle=link("All six · "+size(archive.files["packs/"+archive.current+".ikww"].bytes),
    "/packs/iterate-pack.ikww","button");
  bundle.download="iterate-pack.ikww";
  $("pack").after(bundle);
  $("live").textContent="IKWW2 · One detector or the full starter pack";
  $("weights").replaceChildren(...archive.weights.map(key=>file(key.replace("weights/",""),key,archive.files[key])));
  $("digest").textContent="SHA-256 "+archive.release;
  $("inventory").textContent=buildsCount+" detector builds and "+(all.length-buildsCount)+" sets of original weights. MIT license.";
  $("zip").href=asset(archive.archive.name,archive.archive);
  $("zip").textContent="All files · "+size(archive.archive.bytes);
  $("source").href="https://git.iterate.com/repos/kit/commit/"+archive.source;
  $("more").onclick=()=>{limit+=15;builds();};
  $("search").oninput=()=>{limit=8;builds();};
  builds();
}
function release(r) {
  const network=r.kind==="ikww1";
  const title=network ? "Neural detector · "+r.id.slice(0,8) : "Calibration "+r.version;
  const box=item(title,new Date(r.created).toLocaleDateString(),r.id);
  const accepted=r.sampleCounts?.acceptedClips;
  const clips=accepted==null ? r.train+" training inputs" : accepted+" of "+r.train+" clips accepted";
  box.append(el("p",clips+" · "+(network ? "Standalone IKWW1" : "Uses the live network")));
  box.append(link("Download weights",r.url),link("Release link",drill(r.id)),el("code","SHA-256 "+r.id));
  if (r.method) box.append(link("Training instructions","/api/open/methods/"+r.method+".md"),
    link("Scores and costs",drill(r.id)+"#costs"));
  if (network) {
    const manifest=el("details");
    manifest.append(el("summary","Training inputs and settings"));
    if (r.adjustments?.length) manifest.append(el("p",
      "We doubled the volume of quiet clips marked below for training. The original files are unchanged."));
    manifest.append(el("code",JSON.stringify(r,null,2)));
    box.append(manifest);
  }
  return box;
}
async function previous() {
  const data=await get("/api/models/"+word+"/checkpoints");
  const links=[];
  if (optional?.legacy) links.push(link("Previous detector · "+name,optional.legacy.pack_url));
  if (shared && word!=="ok_computer") links.push(link("Previous detector · "+name,"/legacy/"+word+".ikww"));
  for (const r of data.checkpoints || []) if (/^v[0-9]+$/.test(r.version))
    links.push(link(name+" · "+r.version,"/api/models/"+word+"/checkpoints/"+r.version+".ikww"));
  $("previous").hidden=!links.length;
  $("previous-list").replaceChildren(...links);
}
function experiment(model,comparison) {
  const {sha256:id,scores,weights}=model, root="/packs/bootstrap/", file=root+id;
  const status=id===comparison.selected ? "Selected for testing" : "Experiment";
  const title=model.model[0].toUpperCase()+model.model.slice(1);
  const box=item(title+" · "+id.slice(0,8),status,id);
  box.append(el("p","Synthetic speech · "+new Date(model.at).toISOString().slice(0,10)));
  const compare=el("button","Compare on my clips"), result=el("div",null,"clip-check");
  compare.type="button";
  compare.title="Replay saved clips on this device without uploading audio";
  result.setAttribute("role","status");
  compare.onclick=async()=>{
    compare.disabled=true;
    result.setAttribute("aria-busy","true");
    result.textContent="Checking this device…";
    try {
      const {compareClips}=await import("./local-replay.js");
      await compareClips(result,word,id,title);
    } catch {
      result.textContent="Couldn’t compare these clips. Try again.";
    } finally {
      result.removeAttribute("aria-busy");
      compare.disabled=false;
    }
  };
  box.append(compare,result);
  box.append(link("Download detector",file+".ikww"));
  if (weights) box.append(link("Weights",root+weights+".npz"));
  const names={dev:"Development",stress:"Noise",test:"Repeated test","game-test":"Game replay",independent:"Other voices"};
  const reports=el("details");
  reports.append(el("summary","Benchmark reports"));
  for (const tag of Object.keys(scores[word]))
    reports.append(link(names[tag],file+(tag==="test"?"":"-"+tag)+".json"));
  reports.append(link("Model selection",root+(model.selection||comparison.selection)),el("code","SHA-256 "+id));
  box.append(link("Release link",drill(id)),reports);
  return box;
}
async function releases(after="") {
  const pin=requested && /^[a-f0-9]{64}$/.test(requested) ? requested : "";
  const page=await get(route("releases")+"?after="+after+(!after && pin ? "&build="+pin : ""));
  if (!after) {
    $("candidates").replaceChildren();
    const active=group?.sha256;
    const trials=page.comparison?.models.filter(m=>m.sha256!==active) || [];
    if (trials.length && $("release-title")) $("release-title").textContent="Model experiments";
    for (const model of trials.reverse()) $("candidates").append(experiment(model,page.comparison));
    const info=page.releases.length || trials.length ? "Experiments for "+name+". The live model stays separate." : "";
    $("release-info").replaceChildren(spoken([info,reviewTime(page.review)].filter(Boolean).join(" ") ||
      "The first fit needs both wake and quiet examples."));
    if (shared && page.releases.length) $("release-info").append(" ",
      link("First results","https://github.com/iterate/wakewords/blob/main/COMMUNITY.md"));
  }
  $("candidates").append(...page.releases.filter(r=>!after || r.id!==pin).map(release));
  $("more-models").hidden=!page.after;
  $("more-models").onclick=()=>releases(page.after).catch(error);
}
async function examples(after="") {
  const page=await get(route("clips")+"?after="+after);
  const host=$("examples");
  if (!after) host.replaceChildren();
  if (!after && !page.clips.length) {
    host.append(el("p","No public clips yet for "+name+"."),link("Contribute a test",test,"button good"));
  }
  for(const c of page.clips) {
    const row=el("article","","sample"),top=el("div","","row");
    const save=link("WAV ↓",c.url);
    save.download=c.id+".wav";
    const outcome=c.source==="standalone" ? (["tp","fn"].includes(c.label) ? "Wake example" : "Quiet example") : labels[c.label];
    top.append(el("b",c.pending ? "Possible miss · Check first" : c.verifiedBy==="astra" ? "Miss · Astra checked" : outcome),save);
    row.append(top,el("small",durations(c)+" · "+c.id.slice(0,10)),audio(c.url,labels[c.label]));
    host.append(row);
  }
  $("more-clips").hidden=!page.after;
  $("more-clips").onclick=()=>examples(page.after).catch(error);
}
async function practice() {
  if (!plainWords.includes(word)) {
    $("practice-note").textContent=shared ? "This version is archived." : "This word uses the recording campaign.";
    $("trouble").replaceChildren(link(shared ? "Try the current word" : "Open campaign",test));
    $("lines").parentElement.hidden=true;
    return;
  }
  const [data,{challenges,draw,seeds}]=await Promise.all([get("/api/phrases?words="+word),import("./phrases.js")]);
  const questions=seeds(word).filter(p=>p && opinion(p.text));
  $("preferences").hidden=!questions.length;
  $("opinions").replaceChildren(...questions.map(p=>{
    const votes=data.preferences?.find(c=>c.word===word && p.text.endsWith(" "+c.ending+"."));
    return tryLine(p,votes ? "Wake up "+votes.wake+" · Stay asleep "+votes.quiet : "No votes yet");
  }));
  data.lines=data.lines.filter(p=>playableLine(p) && !opinion(p.text));
  const rated=data.lines.filter(p=>p.trials);
  const difficult=rated.filter(p=>p.failures ?? p.misses+p.falseWakes).slice(0,12);
  // A player report takes precedence over a lab example on the same line.
  const lab=challenges(word).filter(p=>!difficult.some(d=>d.id===p.id));
  const fresh=data.lines.filter(p=>!p.trials && !lab.some(q=>q.id===p.id));
  $("player-lines").hidden=!rated.length && lab.length>0;
  $("synthetic").hidden=!lab.length;
  $("test-lines").replaceChildren(...lab.map(p=>tryLine(p,
    "Woke for "+(p.voices[0]+p.voices[1])+" of 16 synthetic voices")));
  $("practice-note").replaceChildren(spoken(difficult.length ? "Last 30 days · Recurring mistakes come first. Small counts are early clues." :
    rated.length ? "No reported errors on these lines in 30 days." : "No mixed practice ratings for "+name+" yet."));
  $("trouble").replaceChildren(...difficult.map(troubleRow));
  const suggested=data.lines.filter(p=>p.suggested).length;
  const run=data.runs?.[word];
  $("lines").replaceChildren(spoken(data.lines.length+" practice lines for "+name+(suggested?" · "+suggested+" agent suggestions":"")+"."+
    (run?.state==="complete" ? " Updated "+new Date(run.at).toLocaleDateString()+"." : "")));
  // Preview the same balance and sentence pairs as the game. Resolve
  // ties in deck order so a live update never shuffles the links.
  const preview=draw([word],fresh,[],"",()=>0,data.practice).filter(p=>fresh.includes(p));
  const lines=[...new Set([...preview,...fresh])].slice(0,6);
  $("new-lines").replaceChildren(...lines.map(troubleRow),link("Try a mix",test,"button primary"));
  $("new-lines").append(link("Try greetings",quickPath([word],"greetings")+"#mic","button good"));
  $("new-lines").append(link("Try sentences",quickPath([word],"sentences")+"#mic","button good"));
  if (word==="iterate")
    $("new-lines").append(link("Compare endings","/?test=endings&words="+word,"button good"));
}
function error(e) {
  $("loading").hidden=true;
  $("status").textContent=e.message;
}
function ready(id) {
  $(id).removeAttribute("aria-busy");
  if (id!==tab) return;
  $("loading").hidden=true;
  $("status").textContent="";
}
// A static download should work even if the live stream is slow. Never
// offer the starter pack while a different word's index is in flight.
function models() {
  return catalog??=inventory().then(()=>{
    ready("models");
    previous().catch(()=>{});
  }).catch(e=>{catalog=null;throw e;});
}
async function refresh() {
  const id=tab;
  try {
    if (id==="costs") {
      const {costs}=await import("./costs.js");
      if (tab!==id) return;
      await costs(word,requested);
      if (tab!==id) return;
    }
    if (id==="practice") await practice();
    if (id==="models") {
      await models();
      if (tab===id && !$("candidates").querySelector("details[open]")) await releases();
    }
    if (id==="clips" && ![...document.querySelectorAll("audio")].some(p=>!p.paused)) await examples();
    ready(id);
    if (showQuestions && id==="practice" && !$("preferences").hidden) {
      showQuestions=false;
      $("preferences").scrollIntoView({block:"center"});
    }
  } catch(e) {if (tab===id) error(e);}
}
function view() {
  showQuestions=location.hash==="#preferences";
  tab=["practice","clips","costs"].includes(location.hash.slice(1)) ? location.hash.slice(1) : "models";
  if (showQuestions) tab="practice";
  for (const a of document.querySelectorAll("nav a")) {
    const id=a.hash.slice(1);
    $(id).hidden=id!==tab;
    if (id===tab) a.setAttribute("aria-current","page");
    else a.removeAttribute("aria-current");
  }
  $("status").textContent="";
  $("loading").hidden=!$(tab).hasAttribute("aria-busy");
  document.querySelectorAll("audio").forEach(p=>p.pause());
}
view();
window.onhashchange=()=>{view();scrollTo(0,0);void refresh();};
if (tab==="models") models().catch(e=>{if (tab==="models") error(e);});
liveQuery(["ratings","models"],refresh);
