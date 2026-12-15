// Coordinate a manual lab fit with the site's existing half-hour clock.
// A slot gives a time interval only. No input file or command goes to the app.
import {readFileSync} from "node:fs";
import {createHash} from "node:crypto";
import {types} from "../../mind/events.ts";

const path=process.argv[2];
if(!path || process.argv.length!==3) throw Error("Expected a local experiment manifest");
const manifest=readFileSync(path);
const recipe=createHash("sha256").update(manifest).digest("hex");
const {connectMind}=await import(process.env.ITERATE_SDK||"iterate/node");
const address="iterate.iterate.com";
const connection=await connectMind({address,signIn:false});
try {
  const root=connection.itx;
  if((await root.whoami()).mindSlug!==address) throw Error("Unexpected mind");
  const app=root.cd("/wakewords"), facet=app.facets.get("app");
  const state=await facet.status();
  if(!state.active) throw Error("Training queue unavailable");
  if(state.lab?.recipe!==recipe) {
    if(state.next>Date.now()+120000) throw Error("Too early. Next slot at "+new Date(state.next).toISOString());
    await app.append({type:types.lab,idempotencyKey:"lab:"+recipe,payload:{recipe}});
  }
  let slot;
  for(let i=0;i<8;i++){
    slot=(await facet.status()).lab;
    if(slot?.recipe===recipe) break;
    await new Promise(resolve=>setTimeout(resolve,250));
  }
  if(slot?.recipe!==recipe || !Number.isSafeInteger(slot.until) || !Number.isSafeInteger(slot.after) ||
     slot.until-slot.after!==90000 || slot.next-slot.until<1800000 || slot.until<Date.now())
    throw Error("No valid lab slot. Do not start this fit.");
  console.log(JSON.stringify(slot));
} finally { connection[Symbol.dispose](); }
