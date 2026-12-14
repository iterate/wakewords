import { $,el,get,link } from "./lab-ui.js";
import { plainWords,displayName,quickPath } from "./links.js";
import { spoken } from "./words.js";
import { listener } from "./character.js";
import { liveQuery,reviewTime } from "./live.js";
import { cohorts,minutes,money } from "./costs.js";
import { logEntry,runNumber,runPath } from "./run-log.js";
import { explore,ceiling,describeRates,markers,percent,showRates } from "./rates.js";

const query=new URLSearchParams(location.search);
const word=plainWords.includes(query.get("word")) ? query.get("word") : plainWords[0];
const base="/runs?word="+word, open="/open?word="+word;
const build=(id,tab="models")=>open+"&build="+encodeURIComponent(id)+"#"+tab;
const costs="/api/open/costs/"+word;
const date=ms=>new Date(ms).toLocaleDateString("en-GB",{day:"numeric",month:"short",year:"numeric",timeZone:"UTC"});
const pinned=query.has("run"), requested=runNumber(query.get("run")), pack=query.get("pack");
const cursor=requested ? requested+1 : runNumber(query.get("before"));
const url=costs+(cursor ? "?runBefore="+cursor : "");
let sharePath=base;
$("share").disabled=pinned;
document.title=displayName(word)+" · Training runs · Wake words";
listener($("monitor"));
$("play").href=quickPath([word],"mix");
$("models").href=open;
$("costs").href=open+"#costs";
document.querySelector('#words a[href="'+base+'"]').setAttribute("aria-current","page");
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

const comparisons={History:"Model history",Detectors:"Network vs live",Clips:"Calibration vs live",Calibration:"Calibrations"};
function compare(groups,ids) {
  const menu=$("comparison"), previous=menu.value;
  menu.replaceChildren(...[...groups.keys()].map(key=>new Option(comparisons[key] || "Networks · "+key.split(" · ")[1].slice(0,7),key)));
  if (groups.has(previous)) menu.value=previous;
  menu.disabled=groups.size===1;
  $("progress").hidden=!groups.size;
  if (!groups.size) return;
  const draw=()=>{
    const key=menu.value, history=key==="History", rows=groups.get(key).map((p,index)=>({...p,index}));
    const chart=$("chart"),target=$("plot"),high=ceiling(rows),first=rows[0],last=rows.at(-1);
    const label=p=>history && p===last ? p.title+" · Live" : p.title;
    const protocol=history ? "Same synthetic tests" : key==="Detectors" ? "Synthetic speech with timing" :
      key==="Clips" ? "Synthetic clips without timing" : "Same volunteer validation set";
    $("protocol").textContent=protocol+" · Lower is better";
    $("first").textContent=first.title;
    $("last").textContent=rows.length>1 ? label(last) : "";
    $("top").textContent=high+"%";
    $("measurements").querySelector("summary").textContent="All results ("+rows.length+")";
    $("scores").replaceChildren(...rows.map(p=>{
      const row=el("div",null,"line"),title=el("div");
      title.append(link(label(p),build(p.id)),el("small",date(p.at)));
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
      $("model").href=build(p.id);
      showRates($("metrics"),p);
      for (const [rate,count,total] of [["fpr","fp","negatives"],["fnr","fn","signals"]]) {
        const from=i>0 && p[total]===first[total] ? first[count]+" → " : "";
        $("metrics").querySelector("."+rate).append(el("small",from+p[count]+" of "+p[total].toLocaleString("en-US")));
      }
    };
    let selected=rows.findIndex(p=>build(p.id)===$("model").getAttribute("href"));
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

function entry(run,data,groups) {
  const {title,steps,trained,fit,note,method}=logEntry(run);
  const row=el("details",null,"run"),summary=el("summary"),heading=el("span",title);
  row.id="run-"+run.run;
  row.dataset.trained=trained;
  row.dataset.fit=fit;
  const cost=run.estimatedNanoUSD==null ? "Cost pending" : "Est. "+money(run.estimatedNanoUSD);
  heading.append(el("small",[date(run.day*86400000),cost,note].filter(Boolean).join(" · ")));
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
          (key==="Detectors" ? "Synthetic speech" : key==="Clips" ? "Synthetic clips" : "Validation")+" · "+describeRates(p)));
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
  row.append(summary,log,meta);
  return row;
}

let firstLoad=true;
function activity(data,groups) {
  const list=$("runs"), filter=$("filter"), pages=$("pages");
  const expanded=new Set([...list.querySelectorAll("details[open]")].map(node=>node.id));
  $("activity").hidden=false;
  if (firstLoad && pinned) {
    $("share").disabled=false;
    sharePath=runPath(word,requested,data.release);
    document.title=displayName(word)+" · Run "+requested+" · Wake words";
    $("play").href=base;
    $("play").textContent="← All runs";
    $("words").hidden=true;
    document.querySelector("h1").replaceChildren(spoken(displayName(word)));
    document.querySelector(".heading p").textContent="Training run "+requested;
    $("activity").firstElementChild.hidden=true;
    $("progress").before($("activity"));
  }
  $("next").textContent=pinned ? "" : reviewTime(data.review);
  const focused=document.activeElement?.closest(".run");
  list.replaceChildren(...data.runs.filter(r=>!pinned || r.run===requested).map(run=>{
    const row=entry(run,data,groups);
    row.open=expanded.has(row.id) || (firstLoad && run.run===requested);
    return row;
  }));
  filter.onchange=()=>{
    for (const row of list.children) row.hidden=filter.value==="training" && row.dataset.fit==="false";
    $("empty").hidden=!!list.querySelector("details:not([hidden])");
    $("empty").textContent=data.runs.length ? "No training on this page." : "No runs recorded yet.";
  };
  filter.onchange();
  pages.replaceChildren();
  if (cursor && !pinned) pages.append(link("Latest runs",base,"button"));
  if (data.runBefore && !pinned) pages.append(link("Older runs",base+"&before="+data.runBefore,"button"));
  $("coverage").textContent="Public steps and estimated costs. Published experiments don’t automatically replace the live model."+
    (data.earlierModelCalls ? " Detailed logs started after the first "+data.earlierModelCalls+" agent calls." : "");
  $("coverage").hidden=pinned;
  $("coverage").append(" ",link("Run data (JSON)",url));
  const a=data.initial;
  $("original").hidden=pinned || !a?.fits?.length;
  if (!$("original").hidden) {
    $("original").querySelector("summary").textContent="Original training runs ("+a.fits.length+")";
    $("fit-note").textContent="Each run trained "+a.heads+" words together. Times cover the whole run. A tested model can combine weights from several runs.";
    $("fits").replaceChildren(...a.fits.slice().reverse().map(f=>{
      const row=el("div",null,"line");
      row.append(link(f.fit,build(f.fit)),el("small",date(f.at)),el("b",minutes(f.wallMs)));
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
    const [data,archive,trial]=await Promise.all([get(url),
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
    const groups=cohorts(data,history,replay);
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
