import { ceiling, describeRates, markers } from "./rates.js";

export const number=(n,digits=1)=>Number.isFinite(n) ?
  Number(n.toFixed(digits)).toLocaleString("en-US",{maximumFractionDigits:digits}) : "Unknown";
export const money=n=>n==null ? "Unknown" : n===0 ? "$0" : n<100 ? "<$0.0000001" :
  "$"+(n/1e9).toFixed(n<1e6 ? 7 : n<1e7 ? 5 : n<1e9 ? 3 : 2);
export const minutes=ms=>ms==null ? "Unknown" : ms<6000 ? number(ms/1000)+" s" : number(ms/60000,2)+" min";
export const when=at=>new Date(at).toLocaleString("en-GB",{day:"numeric",month:"short",hour:"2-digit",minute:"2-digit",timeZone:"UTC"})+" UTC";

export const coordinates={at:when,fit:minutes,usd:money,time:minutes};

// Both the detailed report and the embeddable charts use the same
// coordinates, touch targets and keyboard controls. Never interpolate
// separate model runs with a single common cost into a fictitious trend.
export function curve(graph,target,points,{axis,format,selected,label,onPoint,failed}) {
  const rows=points.map(p=>({...p,index:p[axis]}));
  const xs=rows.map(p=>p.index),min=Math.min(...xs),max=Math.max(...xs),single=max===min;
  const domain=single ? [min-1,min+1] : [min,max];
  const high=ceiling(rows);
  const project=p=>single ? .5 : (p.index-min)/(max-min);
  graph.setAttribute("aria-valuemax",rows.length);
  let current=rows.findIndex(r=>r.id===selected);
  if(current<0) current=rows.length-1;
  const highlight=i=>{
    current=i;
    const p=rows[i];
    graph.setAttribute("aria-valuenow",i+1);
    graph.setAttribute("aria-valuetext",p.title+", "+describeRates(p)+", "+format(p.index));
    graph.style.setProperty("--at",project(p));
    markers(graph,p,high);
    onPoint(p);
  };
  highlight(current);
  const inspect=e=>{
    const box=target.getBoundingClientRect();
    const x=(e.clientX-box.left-5)/(box.width-10);
    const y=(e.clientY-box.top-5)/(box.height-10);
    const distance=p=>Math.abs(project(p)-x)+.07*Math.min(...[p.fpr,p.fnr].filter(Number.isFinite).map(n=>Math.abs(1-n/high-y)));
    const i=rows.reduce((best,p,i)=>distance(p)<distance(rows[best]) ? i : best,0);
    if (current!==i) highlight(i);
  };
  graph.onpointerdown=graph.onpointermove=inspect;
  graph.onkeydown=e=>{
    const i=current;
    const next={ArrowRight:i+1,ArrowLeft:i-1,ArrowUp:i+1,ArrowDown:i-1,Home:0,End:rows.length-1}[e.key];
    if (Number.isInteger(next)) { e.preventDefault(); highlight(Math.max(0,Math.min(rows.length-1,next))); }
  };
  target.host?.destroy();
  target.replaceChildren();
  const render=target.render=Symbol();
  import("./plot.js").then(({plot})=>{
    if (target.render!==render || !target.isConnected) return;
    target.host=plot(target,rows,{large:true,high,domain,pointsOnly:single,
      label});
  }).catch(()=>{ if(target.render===render) failed(); });
  return {rows,highlight,high,ticks:single ? ["",format(min),""] : [format(min),format(max)]};
}
