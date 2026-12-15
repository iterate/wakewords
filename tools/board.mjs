import { createHash } from "node:crypto";
import { panels } from "../web/public/js/panels.js";

const path="/wakewords";
const view="events.iterate.com/view/set";
const cleared="events.iterate.com/view/cleared";
const canvas='<iterate-component src="/repos/tldraw/view/canvas.tsx"></iterate-component>';

// Use this mind's standard frame contract, including the same person
// permissions. No duplicate event lists or vendored frame implementation.
async function frame(root) {
  const row=(await root.cd("/home").processors.list()).find(p=>p.name==="frame");
  const {source,className,mainModule,shared}=row?.hostedFacet??{};
  if (mainModule!=="stdlib/frame-facet.ts" || className!=="FrameFacet" ||
      JSON.stringify(source)!==JSON.stringify(["itx",["cd","/"],"config"])) throw Error("Expected stdlib frame");
  return {source,className,mainModule,shared,consumes:row.consumes,personAppends:row.personAppends};
}

export async function board(root) {
  const app=root.cd(path);
  const [prior]=(await app.readEvents(0,10,{before:true,types:[view,cleared]})).events
    .filter(event=>!event.payload?.view || event.payload.view==="default");
  if(prior && (prior.type!==view || prior.payload.html!==canvas)) return {preserved:true};
  const names=(await app.processors.list()).map(p=>p.name);
  if(!names.includes("frame")) await app.processors.enable("frame",await frame(root));
  if(!names.includes("canvas")) await app.processors.enable("canvas",{repo:"/repos/tldraw",facet:"canvas"});
  const shapes=await app.facets.get("canvas").shapes();
  const existing=(await app.facets.get("frame").liveSnapshot()).state.widgets;
  const [here]=await root.contexts.list({under:path,limit:1,after:""});
  const current=here?.path===path?here.metadata??{}:{};
  const metadata={...(!("title" in current)&&{title:"Wake words"}),...(!("icon" in current)&&{icon:"audio-lines"})};
  if(Object.keys(metadata).length)
    await app.append({type:"events.iterate.com/itx/described",payload:{metadata}});
  if(!prior) await app.append({type:view,idempotencyKey:"wakewords/canvas",payload:{title:"Wake words",html:canvas}});

  const changed=[];
  for(const name of Object.keys(panels)) {
    const event=await app.facets.get("app").widget(name);
    const {key,html}=event.payload;
    // Don't reopen a closed widget or move an existing shape.
    if(existing[key]) {
      if(!existing[key].open || !shapes.some(s=>s.props?.view===key)) continue;
      const [last]=(await app.readEvents(existing[key].shown-1,1)).events;
      if(last?.payload?.html===html) continue;
      delete event.payload.place;
    }
    const version=createHash("sha256").update(html).digest("hex").slice(0,20);
    // Restoring an earlier template is a new change from the current widget.
    await app.append({...event,idempotencyKey:"wakewords/"+key+"/"+(existing[key]?.shown??0)+"/"+version});
    changed.push(key);
  }
  return {changed};
}
