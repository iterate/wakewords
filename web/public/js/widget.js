import { el, link } from "./lab-ui.js";
import { displayName, plainWords } from "./links.js";
import { panels, snippet, selectionOf, streamKey } from "./panels.js";
import { scoreGrid } from "./scoreboard.js";
import { trend, summarize } from "./feedback-chart.js";
import { showRates, percent } from "./rates.js";
import { curve, number, money, minutes, when, coordinates } from "./curve.js";
import { runPath } from "./run-log.js";

const site="https://wakewords.iterate.com";
const div=style=>el("div",null,style);
const stat=(n,text)=>{ const d=div(); d.append(el("strong",n),el("small",text)); return d; };
function choose(label,options,value,change) {
  const field=el("select");
  field.setAttribute("aria-label",label);
  for(const [id,name] of options) field.add(new Option(name,id,false,id===value));
  field.onchange=()=>change(field.value);
  return field;
}
function lines(body,rows,state,axis,label,format) {
  const rates=div("error-rates"),graph=div("graph"),target=div("picture"),dots=el("span",null,"rate-cursor");
  graph.setAttribute("role","slider");
  graph.tabIndex=0;
  graph.setAttribute("aria-label","Error rates by "+label);
  graph.setAttribute("aria-valuemin","1");
  graph.append(target,dots);
  const dates=div("ends"),detail=div("inspect"),ruler=div("ruler"),frame=div("frame");
  frame.append(ruler,graph,dates);
  body.append(rates,frame,detail);
  const {high,ticks}=curve(graph,target,rows,{
    axis,format,label:"False positives and false negatives by "+label,selected:state.point,
    failed() { frame.hidden=true; },
    onPoint(p) {
      state.point=p.id;
      showRates(rates,p);
      const head=[p.title,axis!=="index" && format(p.index),Number.isFinite(p.score) && percent(p.score)].filter(Boolean);
      detail.replaceChildren(el("b",head.join(" · ")),el("span",
        number(p.fp)+" of "+number(p.negatives)+" false positives · "+number(p.fn)+" of "+number(p.signals)+" false negatives"));
    },
  });
  ruler.append(el("span",high+"%"),el("span","0%"));
  dates.replaceChildren(...ticks.map(t=>el("span",t)));
}
function scores(body,{word,words},state,select) {
  if(word) {
    const points=words[word];
    if(!points?.length) return body.append(el("p","No synthetic tests yet."));
    lines(body,points.map(p=>({...p,id:p.index,title:"Model "+(p.index+1)})),state,"index","model",i=>"Model "+(i+1));
    body.append(el("p","Balanced accuracy on synthetic speech. Lower error rates are better."));
  } else {
    const grid=div("cards");
    body.append(grid);
    scoreGrid(grid,Object.keys(words),Object.values(words),({word},index)=>select(word,index));
    body.append(el("p","Balanced accuracy on synthetic speech. Select a word for both error rates."));
  }
}
function feedback(body,{rows,today},state) {
  // Keep a week of context around sparse new series, extending to a month.
  const start=Math.max(today-29,rows.reduce((first,row)=>Math.min(first,row.day),today-6));
  const groups=rows.filter(r=>r.day>=start && r.day<=today);
  const all=summarize(groups);
  if(!all.rated) return body.append(el("p","No ratings in the last 30 days."));
  const rates=div("error-rates"),chart=div("bars"),dates=div("ends"),detail=div("daily");
  const info=el("p",number(all.rated)+(all.rated===1?" rating":" ratings")+" in "+(today-start+1)+" days");
  showRates(rates,all);
  for(const [rate,misses,total] of [["fpr",all.fp,all.tn+all.fp],["fnr",all.fn,all.tp+all.fn]])
    rates.querySelector("."+rate).append(el("small",total?number(misses)+" of "+number(total):"No trials"));
  body.append(rates,chart,dates,detail,info);
  trend({chart,dates,detail},groups,start,today,state.day??Math.max(...groups.map(g=>g.day)),day=>{state.day=day;});
}
function training(body,{effort:e,series,partial},state,render) {
  const totals=div("totals");
  totals.append(stat(money(e.estimatedNanoUSD),partial?"Est. cost · partial":"Est. cost"),stat(minutes(e.ms),"Contributed"),
    stat(number(e.browsers),"Browsers"),stat(number(e.recordings),"Recordings"));
  body.append(totals);
  const sets=Object.keys(series).filter(key=>series[key].length);
  if(!sets.length) return body.append(el("p","No comparable tests yet."));
  if (!sets.includes(state.group)) state.group=sets.includes("Standalone")?"Standalone":sets[0];
  const rows=series[state.group],opts=div("opts");
  const axes=[["usd","Est. cost"],["time","Volunteer time"],["fit","Fit time"],["at","Date (UTC)"]]
    .filter(([key])=>rows.every(r=>Number.isFinite(r[key])) && rows.some(r=>r[key]>0));
  if(!axes.length) return;
  if(!axes.some(([k])=>state.axis===k)) state.axis=axes.find(([k])=>rows.at(-1)[k]!==rows[0][k])?.[0]??axes[0][0];
  const groups=sets.map(key=>[key,key==="History"?"Synthetic speech":key==="Standalone"?"One detector · Synthetic":key]);
  opts.append(choose("Test set",groups,state.group,k=>{ state.group=k; state.point=null; render(); }),
    choose("Horizontal axis",axes,state.axis,k=>{ state.axis=k; render(); }));
  body.append(opts);
  lines(body,rows,state,state.axis,opts.lastChild.selectedOptions[0].text,coordinates[state.axis]);
  if(state.axis==="usd" && rows.length>1 && rows.every(r=>r.usd===rows[0].usd))
    body.append(el("p","All builds share one speech bill. No separate fit charges were recorded."));
  else if(partial) body.append(el("p","Some historical costs are unknown. Points use the same test set."));
}
function runs(body,{rows,release}) {
  if(!rows.length) return body.append(el("p","No recorded runs for this selection yet."));
  const feed=div("feed");
  for(const r of rows) {
    const row=link("",runPath(r.word,r.run,release),"receipt");
    const result=r.failed?"Failed":r.pending?"In progress":r.released?"Weights published":r.calibrated?"Calibration updated":
      r.phrases?"+"+number(r.phrases)+" prompts":r.action==="wait"?"Waiting for data":"Reviewed";
    const name=el("span"),decision=el("span"),cost=el("span");
    name.append(el("b",displayName(r.word)),el("small",when(r.started)));
    decision.append(el("b",result),el("small",r.model||"No model reported"));
    const known=Number.isFinite(r.inputTokens) && Number.isFinite(r.outputTokens);
    cost.append(el("b",money(r.estimatedNanoUSD)+(r.unpriced?"*":"")),el("small",known?
      number(r.inputTokens)+" in · "+number(r.outputTokens)+" out":"Tokens unknown"));
    row.append(name,decision,cost);
    row.title="Run "+r.run+" · "+new Date(r.started).toISOString()+" · "+result;
    feed.append(row);
  }
  body.append(feed,el("p","Estimated USD and reported tokens. Select a run for its log."+ (rows.some(r=>r.unpriced)?" * Partial cost.":"")));
}

const renderers={scores,feedback,training,runs};
const pathFor=(panel,word)=>"/charts?panel="+panel+(word?"&word="+word:"");
const details={
  scores:word=>word?"/open?word="+word+"#models":"/open",
  feedback:word=>"/dashboard"+(word?"?word="+word:""),
  training:word=>"/open?word="+word+"#costs",
  runs:word=>"/runs"+(word?"?word="+word:""),
};

function canvasControls(body,panel,selected,ui) {
  const dialog=el("details",null,"insert"),form=el("form");
  dialog.append(el("summary","Add to canvas"),form);
  const input=el("input"),submit=el("button",ui?"Add":"Copy code"),note=el("small");
  input.placeholder="/my-board";
  input.setAttribute("aria-label",ui?"Destination canvas path":"Code for the canvas context");
  if(ui) input.required=true;
  else input.readOnly=true;
  form.append(input,submit,note);
  dialog.ontoggle=()=>{
    if(!dialog.open) return;
    note.textContent=ui?"Enter the context path of your canvas.":"Run in your canvas context in the Iterate mind.";
  };
  form.onsubmit=async event=>{
    event.preventDefault();
    submit.disabled=true;
    const path=input.value.trim();
    try {
      if(ui) {
        if(!/^\/[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/.test(path)) {
          note.textContent="Use a canvas path like /my-board."; return;
        }
        const event=await ui.callFacet("app","widget",panel,selected());
        await ui.append(path,event);
        note.textContent="Added to "+path;
      } else {
        input.select();
        await navigator.clipboard.writeText(input.value);
        note.textContent="Copied. Run in your canvas context.";
      }
    } catch { note.textContent=ui?"Couldn’t add it. Check the path and access.":"Select and copy the code above."; }
    finally { submit.disabled=false; }
  };
  body.append(dialog);
  return dialog;
}

// The canvas supplies the same fixed public read as the website. No SQL,
// event contents or user credentials are sent to a widget.
export function mount(root,{panel,word},read,ui) {
  const state={},header=div("top"),body=div("body"),footer=div("foot"),status=el("span"),notice=div("notice");
  const title=el("h2",panels[panel].title),report=link("Full report ↗",""),standalone=link("Open chart ↗","");
  const options=plainWords.map(w=>[w,displayName(w)]);
  if(panel!=="training") options.unshift(["","All words"]);
  const filter=choose("Wake word",options,word,select);
  root.dataset.panel=panel;
  notice.setAttribute("role","status");
  notice.textContent="Loading…";
  header.append(title,filter);
  footer.append(status,report);
  const insert=canvasControls(footer,panel,()=>word,ui);
  if(!ui) footer.append(standalone);
  footer.hidden=true;
  root.replaceChildren(header,notice,body,footer);
  let last,mark,pending,again,recheck,retries=0;
  window.addEventListener("pagehide",()=>clearTimeout(recheck));
  function select(next,index) {
    word=filter.value=next;
    insert.open=false;
    state.point=index;
    state.day=null;
    if(!ui && document.querySelectorAll(".panel").length===1) history.replaceState(null,"",pathFor(panel,word));
    if(last?.words?.[word]) {
      const keyboard=body.contains(document.activeElement) && document.activeElement.matches(":focus-visible");
      paint({...last,word,words:{[word]:last.words[word]}});
      if(keyboard) body.querySelector(".graph")?.focus({preventScroll:true});
    } else {
      notice.textContent="Loading…";
      body.hidden=true;
      footer.hidden=true;
      update();
    }
  }
  function render() {
    const active=body.contains(document.activeElement)?document.activeElement:null;
    const focusKey=active?.getAttribute("aria-label"),href=active?.getAttribute("href");
    const feed=body.querySelector(".feed");
    const top=feed?.scrollTop;
    for(const target of body.querySelectorAll(".picture")) target.host?.destroy();
    body.replaceChildren();
    renderers[panel](body,last,state,panel==="scores"?select:render);
    if(top && body.querySelector(".feed")) body.querySelector(".feed").scrollTop=top;
    if(focusKey || href) Array.from(body.querySelectorAll("[aria-label],a"))
      .find(n=>focusKey?n.getAttribute("aria-label")===focusKey:n.getAttribute("href")===href)?.focus({preventScroll:true});
  }
  function paint(data) {
    if(!data || data.panel!==panel || data.word!==word) return;
    const {source,...series}=data;
    const key=JSON.stringify(series);
    // Show the current counts immediately. After ingestion just update
    // the source label without losing a selection or redrawing the chart.
    if (mark!==key) retries=0;
    clearTimeout(recheck);
    if(source!=="analytics" && retries<2) recheck=setTimeout(()=>{
      retries++;
      if(root.isConnected && !document.hidden) void update();
    },70000);
    root.dataset.source=source;
    status.textContent=source==="analytics"?"Analytics SQL":source==="archive"?"Archived tests":"Live totals";
    status.title=source==="analytics"?"Verified against the event totals":"Showing the latest verified totals while Analytics catches up.";
    if(!ui) insert.querySelector("input").value=snippet(panel,word);
    report.href=details[panel](word);
    standalone.href=pathFor(panel,word);
    notice.replaceChildren();
    footer.hidden=body.hidden=false;
    if(key===mark) return;
    last=data;
    render();
    mark=key;
  }
  async function update() {
    if(pending) { again=true; return pending; }
    const selection=word;
    pending=Promise.resolve().then(()=>read(panel,selection)).then(paint).catch(()=>{
      if(selection!==word) return;
      const button=el("button","Retry");
      button.onclick=update;
      notice.replaceChildren(last?.word===word?"Refresh delayed. ":"Couldn’t load chart. ",button);
    }).finally(()=>{ pending=null; if(again) { again=false; return update(); } });
    return pending;
  }
  if(ui) root.addEventListener("click",e=>{
    const a=e.target.closest("a");
    if(a) {
      e.preventDefault();
      const to=new URL(a.getAttribute("href"),site);
      if(to.origin===site) void ui.open(to.href);
    }
  });
  return {paint,update};
}

export function attach(ui,root) {
  const initial=selectionOf(ui.data?.panel,ui.data?.word);
  if(!initial) { root.textContent="Select a wake word chart."; return; }
  const chart=mount(root,initial,(name,word)=>ui.callFacet("app","panel",name,word),ui);
  const unsubscribe=ui.onData(chart.paint);
  let timer,revision;
  const stop=ui.liveState("/wakewords","app",state=>{
    if(revision===state?.revision) return;
    revision=state?.revision;
    timer??=setTimeout(()=>{ timer=null; void chart.update(); },450);
  },{key:streamKey,onError:()=>void chart.update()});
  window.addEventListener("pagehide",e=>{ if(!e.persisted) { clearTimeout(timer); stop?.(); unsubscribe?.(); } });
}
