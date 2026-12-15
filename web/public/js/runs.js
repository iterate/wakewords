import { $,choose,el,get,link } from "./lab-ui.js";
import { plainWords,displayName,quickPath } from "./links.js";
import { spoken } from "./words.js";
import { listener } from "./character.js";
import { liveQuery,reviewTime } from "./live.js";
import { checks,cohorts,solo,soloHint } from "./cohorts.js";
import { minutes,money } from "./costs.js";
import { logEntry,runNumber,runPath,tokenUsage } from "./run-log.js";
import { explore,ceiling,describeRates,markers,percent,showRates } from "./rates.js";

const query=new URLSearchParams(location.search);
const word=choose(plainWords);
const base="/runs?word="+word, open="/open?word="+word;
const build=(id,tab="models")=>open+"&build="+encodeURIComponent(id)+"#"+tab;
const costs="/api/open/costs/"+word;
const date=ms=>new Date(ms).toLocaleDateString("en-GB",{day:"numeric",month:"short",year:"numeric",timeZone:"UTC"});
const pinned=query.has("run"), requested=runNumber(query.get("run")), pack=query.get("pack");
const cursor=requested ? requested+1 : runNumber(query.get("before"));
const url=costs+"?log=1"+(cursor ? "&runBefore="+cursor : "");
let sharePath=base;
$("share").disabled=pinned;
document.title=displayName(word)+" · Training runs · Wake words";
$("play").href=quickPath([word],"mix");
$("models").href=open;
$("costs").href=open+"#costs";
$("share").onclick=async()=>{
  const url=location.origin+sharePath;
  try {
    if (navigator.share) return await navigator.share({title:document.title,url});
    await navigator.clipboard.writeText(url);
    $("share-label").textContent="Copied";
    setTimeout(()=>$("share-label").textContent="Share",1800);
  } catch(e) {
    if (e.name==="AbortError") return;
    const field=$("copy");
    field.value=url;
    field.hidden=false;
    field.select();
  }
};

const comparisons={History:"Model history",Standalone:"One detector",Detectors:"Six detectors",Clips:"Calibration vs live",Calibration:"Calibrations"};
function compare(groups,ids) {
  const menu=$("comparison"), previous=menu.value;
  menu.replaceChildren(...[...groups.keys()].map(key=>new Option(comparisons[key] || (key.startsWith("Network · ") ? key.slice(0,17) : key),key)));
  if (groups.has(previous)) menu.value=previous;
  else if (groups.has(solo)) menu.value=solo;
  menu.disabled=groups.size===1;
  $("progress").hidden=!groups.size;
  if (!groups.size) return;
  const draw=()=>{
    const key=menu.value, history=key==="History", rows=groups.get(key).map((p,index)=>({...p,index}));
    const chart=$("chart"),target=$("plot"),high=ceiling(rows),first=rows[0],last=rows.at(-1);
    const label=p=>history && p===last ? p.title+" · Live" : p.title;
    const protocol=history ? "Same synthetic tests" : key==="Detectors" ? "Synthetic speech with timing" :
      key===solo ? soloHint : key==="Clips" ? "Synthetic clips without timing" : checks[key]?.hint || "Same volunteer validation set";
    $("protocol").textContent=protocol+" · Lower is better";
    $("first").textContent=first.title;
    $("last").textContent=rows.length>1 ? label(last) : "";
    $("top").textContent=high+"%";
    $("measurements").querySelector("summary").textContent="All results ("+rows.length+")";
    $("scores").replaceChildren(...rows.map(p=>{
      const row=el("div",null,"line"),title=el("div");
      title.append(link(label(p),(p.href || build(p.id))),el("small",date(p.at)));
      row.append(title,el("strong",percent(p.fpr,2),"rate-key fpr"),el("strong",percent(p.fnr,2),"rate-key fnr"));
      row.setAttribute("aria-label",label(p)+", "+describeRates(p));
      return row;
    }));
    chart.setAttribute("aria-valuemax",rows.length);
    const select=i=>{
      const p=rows[i];
      chart.dataset.index=i;
      chart.setAttribute("aria-valuenow",i+1);
      chart.setAttribute("aria-valuetext",label(p)+", "+describeRates(p));
      chart.style.setProperty("--at",rows.length===1 ? .5 : i/(rows.length-1));
      markers(chart,p,high);
      $("model").textContent=p.title+" ↗";
      $("model").href=(p.href || build(p.id));
      showRates($("metrics"),p);
      for (const [rate,count,total] of [["fpr","fp","negatives"],["fnr","fn","signals"]]) {
        const from=i>0 && p[total]===first[total] ? first[count]+" → " : "";
        $("metrics").querySelector("."+rate).append(el("small",from+p[count]+" of "+p[total].toLocaleString("en-US")));
      }
    };
    let selected=rows.findIndex(p=>(p.href || build(p.id))===$("model").getAttribute("href"));
    if (pinned && selected<0) selected=rows.findIndex(p=>ids.has(p.id));
    select(selected<0 ? rows.length-1 : selected);
    explore(chart,rows,select);
    target.host?.destroy();
    target.replaceChildren();
    const token=target.token=Symbol();
    import("./plot.js").then(({plot})=>{
      if (target.token!==token) return;
      target.host=plot(target,rows,{large:true,high,domain:rows.length===1 ? [-1,1] : [0,rows.length-1]});
    }).catch(()=>{ chart.hidden=true; $("axis").hidden=true; $("measurements").open=true; });
  };
  menu.onchange=()=>{ $("model").removeAttribute("href"); draw(); };
  draw();
}

const names={
  "run.started":"Started", "run.finished":"Finished", "run.failed":"Failed",
  "evaluation.started":"Checking validation set", "evaluation.finished":"Validation complete",
  "agent.requested":"Requesting plan", "agent.replied":"Agent reply", "agent.failed":"Agent unavailable",
  "screening.started":"Checking audio", "screening.failed":"Audio check failed",
  "screening.finished":"Audio checked", "calibration.started":"Calibrating detector",
  "release.published":"Calibration published", "trainer.started":"Starting network trainer",
  "trainer.finished":"Trainer finished", "trainer.failed":"Training failed",
};
const clock=at=>new Date(at).toISOString().slice(11,-1);
function journal(events,parts=[]) {
  const box=el("section",null,"journal");
  box.setAttribute("aria-label","Scheduled agent log");
  const first=events[0].at;
  let day=date(first);
  box.append(el("small",day+" · UTC","day"));
  for (const e of events) {
    if (!Object.hasOwn(names,e.kind)) continue;
    if (date(e.at)!==day) {
      day=date(e.at);
      box.append(el("small",day+" · UTC","day"));
    }
    const item=el("div",null,"event"),time=el("time",clock(e.at)),main=el("div");
    time.dateTime=new Date(e.at).toISOString();
    const screening=e.kind.startsWith("screening.");
    const answer=e.kind==="agent.replied" || e.kind==="screening.finished";
    const label=e.kind==="release.published" ? names[e.kind]+" · v"+e.version : names[e.kind];
    main.append(el("b",answer && e.model ? e.model : label));
    if (e.kind==="evaluation.finished" && e.train!=null)
      main.append(el("small",e.train+" train · "+e.validation+" validation · "+e.pending+" pending"));
    if (e.kind==="trainer.finished" && e.result) main.append(el("small",e.result));
    if (e.kind==="trainer.finished" && e.build) main.append(link("Weights "+e.build.slice(0,8)+" ↗",build(e.build)));
    if (e.kind==="screening.finished") main.append(el("p",e.kept+" kept · "+e.trimmed+" trimmed · "+e.discarded+" excluded"));
    if (e.kind==="screening.finished" && e.confirmed)
      main.append(el("small",e.confirmed+(e.confirmed===1 ? " miss confirmed" : " misses confirmed")));
    if (e.kind==="agent.replied") {
      const reply=el("blockquote");
      reply.append(spoken(e.message || "Message withheld."));
      main.append(reply);
      if (e.practice) {
        const {first,returning,afterMiss,afterFalseWake}=e.practice;
        const describe={fresh:"new lines",unseen:"untested lines",short:"shorter lines",trouble:"difficult lines",
          balanced:"a mix",call:"a direct call",contrast:"a near miss",continue:"the next name"};
        main.append(el("small","Start with "+describe[first]+", then "+describe[returning]+". After a miss, try "+
          describe[afterMiss]+". After a false wake, try "+describe[afterFalseWake]+"."));
      }
      if (e.added) main.append(el("small",e.added+(e.added===1 ? " prompt added" : " prompts added")));
    }
    if (answer || ["agent.failed","screening.failed"].includes(e.kind)) {
      const tokens=tokenUsage(parts.filter(p=>p.stage===(screening ? "screening" : "planner")));
      main.append(el("small",[tokens?.total || "Token count unavailable",tokens?.detail].filter(Boolean).join(" · "),"tokens"));
    } else if (e.model) main.append(el("small",e.model));
    if (e.kind.endsWith(".failed")) item.classList.add("error");
    item.append(time,main);
    box.append(item);
  }
  return box;
}

function entry(run,data,groups) {
  const {title,steps,trained,fit,note,method}=logEntry(run);
  const row=el("details",null,"run"),summary=el("summary"),heading=el("span",title);
  row.id="run-"+run.run;
  row.dataset.trained=trained;
  row.dataset.fit=fit;
  const cost=run.estimatedNanoUSD==null ? "Cost pending" : "Est. "+money(run.estimatedNanoUSD);
  const start=run.log?.[0]?.at;
  const stamp=start ? date(start)+" · "+clock(start).slice(0,8)+" UTC" : date(run.day*86400000);
  heading.append(el("small",[stamp,tokenUsage(run.parts)?.total,cost,note].filter(Boolean).join(" · ")));
  summary.append(el("span","#"+run.run,"number"),heading);
  const log=el("ol");
  for (const {name,info,charge,state,artifact} of steps) {
    const item=el("li",null,state),body=el("div");
    body.append(el("b",name+(state==="done" ? "" : " · "+state)));
    if (info) body.append(el("small",info));
    if (artifact) {
      body.append(link("Weights ↗",build(artifact)));
      const model=data.models.find(m=>m.id===artifact && m.run===run.run);
      const match=model && [...groups].find(([,points])=>points.some(p=>p.id===artifact));
      if (match) {
        const [key,points]=match;
        const p=points.find(p=>p.id===artifact);
        body.append(link("Compare ↗",build(artifact,"costs")),el("small",
          (key===solo ? "Single detector · Synthetic speech" : key==="Detectors" ? "Synthetic speech" : key==="Clips" ? "Synthetic clips" : "Validation")+" · "+describeRates(p)));
      } else body.append(el("small","No comparable score available."));
    }
    const price=el("small",charge==null ? "—" : charge>0 && charge<1e6 ? "<$0.001" : money(charge));
    price.title=money(charge);
    item.append(body,price);
    log.append(item);
  }
  const meta=el("div",null,"meta");
  const overhead=run.parts.find(p=>p.stage==="context");
  if (overhead?.charge!=null) meta.append(el("p","Includes "+money(overhead.charge)+" in run overhead."));
  if (!pinned) meta.append(link("Link to run",runPath(word,run.run,data.release)));
  if (method) meta.append(link("Instructions","/api/open/methods/"+method+".md"));
  row.append(summary);
  if (run.log?.length) row.append(journal(run.log,run.parts),el("h3","Run costs","receipt"));
  row.append(log,meta);
  return row;
}

let firstLoad=true;
function activity(data,groups) {
  const list=$("runs"), filter=$("filter"), pages=$("pages");
  const expanded=new Set([...list.querySelectorAll("details[open]")].map(node=>node.id));
  const latest=!cursor && data.runs.find(r=>r.log?.length)?.run;
  $("activity").hidden=false;
  if (firstLoad && pinned) {
    $("share").disabled=false;
    sharePath=runPath(word,requested,data.release);
    document.title=displayName(word)+" · Run "+requested+" · Wake words";
    $("play").href=base;
    $("play").textContent="← All runs";
    $("word").hidden=true;
    $("monitor").hidden=false;
    listener($("monitor"));
    document.querySelector("h1").replaceChildren(spoken(displayName(word)));
    document.querySelector(".heading p").textContent="Training run "+requested;
    $("activity").firstElementChild.hidden=true;
    $("progress").before($("activity"));
  }
  $("next").textContent=pinned ? "" : reviewTime(data.review);
  const focused=document.activeElement?.closest(".run");
  list.replaceChildren(...data.runs.filter(r=>!pinned || r.run===requested).map(run=>{
    const row=entry(run,data,groups);
    row.open=expanded.has(row.id) || (firstLoad && (run.run===requested || run.run===latest));
    return row;
  }));
  filter.onchange=()=>{
    for (const row of list.children) row.hidden=filter.value==="training" && row.dataset.fit==="false";
    $("empty").hidden=!!list.querySelector("details:not([hidden])");
    $("empty").textContent=data.runs.length ? "No training on this page." : "No scheduled agent runs yet.";
  };
  filter.onchange();
  pages.replaceChildren();
  if (cursor && !pinned) pages.append(link("Latest runs",base,"button"));
  if (data.runBefore && !pinned) pages.append(link("Older runs",base+"&before="+data.runBefore,"button"));
  $("earlier").hidden=pinned || !data.earlier?.length || !!data.runBefore;
  if (!$("earlier").hidden) {
    $("early-log").replaceChildren(...data.earlier.map(events=>journal(events)));
  }
  $("coverage").textContent="Scheduled replies are public. Owner chats stay private. Costs are estimates.";
  $("coverage").hidden=pinned;
  $("coverage").append(" ",link("Run data (JSON)",url));
  const a=data.initial;
  $("original").hidden=pinned || !a?.fits?.length;
  if (!$("original").hidden) {
    $("original").querySelector("summary").textContent="Original training runs ("+a.fits.length+")";
    $("fit-note").textContent="Each run trained "+a.heads+" words together. Times cover the whole run. A tested model can combine weights from several runs.";
    if (a.family==="names") {
      const path="/packs/bootstrap/"+a.release;
      $("original").querySelector("summary").textContent="Synthetic training · "+a.fits.length+(a.fits.length===1?" attempt":" attempts");
      const u=a.units;
      const note=$("fit-note");
      note.replaceChildren(...(u.geminiCalls ? [
        "Times cover all names in a run. "+u.geminiCalls+" Gemini speech requests used "+
        u.inputTokens.toLocaleString("en")+" input and "+u.audioTokens.toLocaleString("en")+
        " audio tokens for this name. ",link("Speech receipts",path+"-speech.json")," · "
      ] : ["Trained locally with synthetic speech. No paid speech requests. "]),
        link("Stage log",path+"-log.json")," · ",link("Model selection",path+"-selection.json"));
      if (a.comparison) note.append(" · ",link("Compare experiments","/packs/bootstrap/"+a.comparison.selection),
        " · ",link("All detectors",open+"#models"));
    }
    if (a.study) {
      $("original").querySelector("summary").textContent="Synthetic training · "+(a.fits.length+a.study.fits.length)+" attempts";
      $("fit-note").replaceChildren("The new three-name runs use different speech from the original six-name runs. ",
        link("Stage log","/packs/bootstrap/"+a.study.release+"-log.json")," · ",
        link("Detectors and benchmarks",open+"#models"));
    }
    $("fits").replaceChildren(...[...a.fits,...(a.study?.fits||[])].reverse().map(f=>{
      const row=el("div",null,"line");
      if (a.family!=="names" && !f.heads) {
        row.append(link(f.fit,build(f.fit)),el("small",date(f.at)),el("b",minutes(f.wallMs)));
        return row;
      }
      const entry=el("div"),stamp=el("time",date(f.at)+" · "+clock(f.at).slice(0,8)+" UTC");
      stamp.dateTime=new Date(f.at).toISOString();
      const settings=f.settings,title=f.fit+(f.success ? "" : " · failed");
      entry.append(el("strong",title),stamp);
      if (settings) entry.append(el("small",f.heads+" "+(f.heads===1?"name":"names")+" · "+
        settings.epochs+" epochs + "+settings.qat+" quantized · seed "+settings.seed));
      const base="/packs/bootstrap/";
      if (f.weights) entry.append(link("Weights",base+f.weights+".npz"));
      if (f.pack) entry.append(" · ",link("Detector",base+f.pack+".ikww"));
      const trial=a.comparison?.models.find(m=>m.sha256===f.pack)?.scores[word];
      if (trial?.independent) entry.append(" · ",link("Other voices",base+f.pack+"-independent.json"));
      if (trial?.["game-test"]) entry.append(" · ",link("All words",base+f.pack+"-game-test.json"));
      row.classList.add("fit");
      row.append(entry,el("b",minutes(f.wallMs)));
      return row;
    }));
  }
  if (focused) $(focused.id)?.querySelector("summary").focus({preventScroll:true});
  firstLoad=false;
}

let history,replay,previous;
$("status").textContent="Loading runs…";
liveQuery(["models"],async()=>{
  try {
    const data=await get(url);
    const [archive,trial]=data.series ? [] : await Promise.all([
      history || get("/api/progress").catch(()=>get("/packs/history.json")).catch(()=>null),
      replay || get("/packs/replay.json").catch(()=>null)]);
    history=archive;
    replay=trial;
    const stamp=JSON.stringify([data,!!archive,!!trial]);
    if (previous===stamp) return;
    $("status").textContent="";
    if (pinned && (query.get("word")!==word || (pack!==null && pack!==data.release.slice(0,12)) ||
      !data.runs.some(r=>r.run===requested))) {
      $("status").replaceChildren("That run isn’t available. ",link("See the latest runs",base));
      $("share").disabled=$("activity").hidden=$("progress").hidden=true;
      return;
    }
    const groups=data.series ? new Map(Object.entries(data.series)) : cohorts(data,history,replay);
    // A shared run gets only comparisons that include its exact weights.
    const ids=new Set(data.models.filter(m=>m.run===requested).map(m=>m.id));
    if (pinned) for (const [key,points] of groups) {
      if (!points.some(p=>ids.has(p.id))) groups.delete(key);
    }
    compare(groups,ids);
    activity(data,groups);
    previous=stamp;
  } catch {
    previous=null;
    $("status").replaceChildren("Couldn’t update the runs. ",link("Retry",location.href));
  }
});
