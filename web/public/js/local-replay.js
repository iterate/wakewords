import { loadDetector } from "./detector.js";
import { el, get, link } from "./lab-ui.js?v=3";
import { displayName, quickPath } from "./links.js";
import { labelledClips } from "./recording.js";
import { SessionShelf } from "./sessions.js";

// Read only after a click. No audio, decisions or personal scores leave this page.
async function recent(word) {
  const shelf=new SessionShelf(), {available,rows}=await shelf.list();
  if (!available) return null;
  const clips=[];
  for (const r of rows.filter(r=>r.models.some(m=>m.name===word)).slice(0,12)) {
    const take=await shelf.get(r.id);
    const eligible=[...labelledClips(take.events,take.audio)].filter(({row})=>
      row.model===word && row.method!=="automatic");
    for (const {row,sound} of eligible.reverse()) {
      // Copy only this crop, so older sessions do not keep whole WAVs in memory.
      clips.push({call:row.label==="tp" || row.label==="fn", sound:sound.slice()});
      if (clips.length===16) return clips;
    }
  }
  return clips;
}

function fired(detector,index,samples) {
  detector.reset();
  for (let at=0;at+320<=samples.length;at+=320) {
    detector.feed(samples.subarray(at,at+320));
    if (detector.triggered(index)) return true;
  }
  return false;
}

export async function compareClips(host,word,hash,title) {
  const clips=await recent(word);
  if (!clips) {
    host.textContent="This browser can’t read saved recordings.";
    return;
  }
  if (!clips.length) {
    host.replaceChildren(el("p","No recent rated clips for "+displayName(word)+" on this device."),
      link("Try a few phrases",quickPath([word],"mix")));
    return;
  }
  host.textContent="Loading both detectors…";
  const catalog=await get("/packs/index.json");
  const model=catalog.models.find(m=>m.name===word);
  if (![hash,model?.pack_sha256].every(k=>/^[a-f0-9]{64}$/.test(k))) throw Error("Missing detector");
  const live=await loadDetector("/packs/"+word+".ikww",[word],model.pack_sha256,true);
  const trial=await loadDetector("/packs/bootstrap/"+hash+".ikww",null,hash,true);
  const index=trial.names.indexOf(word);
  if (index<0) throw Error("Wrong experiment");
  const calls=clips.filter(c=>c.call).length;
  const misses=[0,0], falseWakes=[0,0];
  for (const [i,{call,sound}] of clips.entries()) {
    if (!host.isConnected) return;
    host.textContent="Comparing "+(i+1)+" of "+clips.length+"…";
    await new Promise(ready=>setTimeout(ready,0));
    [fired(live,0,sound),fired(trial,index,sound)].forEach((wake,k)=>{
      if (call && !wake) misses[k]++;
      if (!call && wake) falseWakes[k]++;
    });
  }
  const table=el("table");
  table.setAttribute("aria-label","Results on your rated clips");
  const header=table.insertRow();
  for (const label of ["Detector","Misses","False wakes"]) header.append(el("th",label));
  const count=(n,total)=>total ? n+" / "+total : "—";
  for (const [i,label] of ["Live",title].entries()) {
    const row=table.insertRow();
    row.append(el("th",label),el("td",count(misses[i],calls)),el("td",count(falseWakes[i],clips.length-calls)));
  }
  host.replaceChildren(table,el("small","Replayed "+clips.length+" rated "+(clips.length===1?"clip":"clips")+
    " on this device. Any wake in a clip counts."));
}
