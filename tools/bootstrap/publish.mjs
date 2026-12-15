// Package existing IKWW2 exports. Preview is for offline development only.
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {existsSync,mkdirSync,readFileSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {assemble,unpackSelection} from "../../web/public/js/bundle.js";

import {candidates as previous,benchmarksByPack} from "../../web/public/js/candidates.js";

const [dir,...args]=process.argv.slice(2);
const id=args[0]==="--pack"?args.splice(0,2)[1]:"names";
assert.match(id,/^[a-z][a-z0-9-]{1,39}$/);
const preview=args[0]==="--preview";
const names=preview?args.slice(1):args;
assert.ok(dir && names.length && (!preview || names.length===1),"Expected a runs directory and checkpoint names");
const json=path=>JSON.parse(readFileSync(path));
const digest=data=>createHash("sha256").update(data).digest("hex");
const spec=json(`tools/bootstrap/${id}.json`), forms=json("tools/bootstrap/pronunciations.json");
const words=Object.keys(spec), candidates=words.map(name=>({name,domain:spec[name].domain||null,
  pronunciation:forms[name]?Object.keys(forms[name]).join(" or "):spec[name].pronunciation,pack:id}));
const history={protocol:"timely-synthetic-v1",tests:{},runs:[]};
const packs=["packs","web/public/packs"], original=json("packs/index.json");
const oldWords=previous.filter(c=>c.pack===id).map(c=>c.name);
if (oldWords.length) assert.deepEqual(words,oldWords,"New heads need a separate pack and cohort");
else {
  assert.ok(!original.packs.some(p=>p.id===id),"Pack already exists");
  assert.ok(!original.models.some(m=>words.includes(m.name) && m.format==="IKWW2"),"Head already belongs to a pack");
}
// Preserve existing IKWW1 URLs. Catalog consumers can opt into the larger model.
const priorFiles=new Map(original.models.flatMap(m=>{
  const legacy=m.format==="IKWW2"?m.legacy:m;
  return legacy && words.includes(m.name)?[[m.name,legacy]]:[];
}));
const retained=m=>![id,...words].includes(m.name??m.id);
const prior=previous.slice(0,oldWords.length?previous.findIndex(c=>c.pack===id):previous.length);
const listening=["computer","iterate","jeeves",...prior.map(c=>c.name),...words];
const catalog={...original,packs:original.packs.filter(retained),models:original.models.filter(retained)};
const archive="web/public/packs/bootstrap";
let master,report;
for (const name of names) {
  assert.match(name,/^[a-z0-9-]+$/);
  const folder=join(dir,name);
  master=readFileSync(join(folder,"candidate.ikww"));
  const sha256=digest(master);
  assert.equal(digest(assemble(unpackSelection(master,words,words)).bytes),sha256);
  if (preview) continue;
  report=json(join(folder,"test.json"));
  assert.equal(report.split,"test");
  assert.equal(report.name,name);
  assert.equal(report.sha256,sha256);
  const {cohort,tests,counts,failures,streams}=report;
  if (!history.cohort) Object.assign(history,{cohort,tests,syntheticVoices:report.speakers});
  assert.equal(cohort,history.cohort,"Every snapshot must use identical audio");
  assert.deepEqual(tests,history.tests);
  assert.equal(history.runs.some(r=>r.sha256===sha256),false);
  for (const word of words) {
    assert.equal(tests[word].length,6);
    assert.ok(tests[word].every((n,i)=>n>0 && Number.isInteger(n) && Number.isInteger(counts[word][i]) && counts[word][i]>=0 && counts[word][i]<=n));
  }
  const stem=join(archive,sha256);
  mkdirSync(archive,{recursive:true});
  writeFileSync(stem+".ikww",master);
  writeFileSync(stem+".json",JSON.stringify(report,null,2)+"\n");
  const diagnostics=[];
  let independent;
  for (const kind of ["game-test","independent"]) {
    const path=join(folder,kind+".json");
    if (!existsSync(path)) continue;
    const result=json(path);
    assert.equal(result.sha256,sha256);
    assert.equal(result.name,name);
    if (kind==="game-test") {
      assert.equal(result.split,"test");
      assert.equal(result.cohort,cohort);
      assert.deepEqual(result.tests,tests);
      assert.deepEqual(result.listening,listening);
    } else {
      assert.equal(result.split,"independent");
      assert.notEqual(result.cohort,cohort);
      independent={syntheticVoices:result.speakers,tests:result.tests,counts:result.counts};
    }
    writeFileSync(stem+"-"+kind+".json",JSON.stringify(result,null,2)+"\n");
    diagnostics.push(kind);
  }
  history.runs.push({name,sha256,counts,failures,pronunciations:report.pronunciations,diagnostics,independent});
  history.hours=Object.values(streams).reduce((sum,row)=>sum+row.hours,0);
  history.wakes=Object.fromEntries(words.map(w=>[w,Object.values(streams).reduce((n,row)=>n+(row.byWord[w]||0),0)]));
  history.pronunciations=report.pronunciations;
  for (const pair of Object.values(report.pronunciations||{})) for (const env of ["clean","room"]) {
    const calls=Object.values(pair).map(item=>item[env]?.calls);
    assert.ok(calls.length>=2 && calls[0]>0 && calls.every(total=>total===calls[0]),"Compare matching calls only");
  }
}
function pack(id,bytes,title,description,models) {
  const filename=id+(priorFiles.has(id)?"-v2":"")+".ikww";
  for (const folder of packs) writeFileSync(join(folder,filename),bytes);
  const crc32="0x"+bytes.readUInt32LE(20).toString(16).padStart(8,"0");
  const item={id,filename,title,description,url:catalog.base_url+"/packs/"+filename,bytes:bytes.length,crc32,
    sha256:digest(bytes),models,format:"IKWW2"};
  catalog.packs.push(item);
  return item;
}
// A single-name experiment already exports its entire network below.
if (words.length>1) {
  assert.ok(!words.includes(id),"A shared pack needs its own identifier");
  pack(id,master,id==="names"?"Nicknames":id[0].toUpperCase()+id.slice(1),words.length+" bare names sharing a detector.",words);
} else assert.equal(id,words[0],"Use the name itself for a single-word pack");
for (const {name,bytes:raw} of unpackSelection(master,words,words)) {
  const bytes=Buffer.from(raw);
  const networks=bytes.length>200000?2:1;
  const head=bytes.subarray(-96-networks*104);
  const title=name[0].toUpperCase()+name.slice(1);
  const pronunciation=candidates.find(c=>c.name===name).pronunciation;
  const description="Say "+title+" ("+pronunciation+") alone or at the start of a command.";
  const file=pack(name,bytes,title,description,[name]);
  const route=head.toString("ascii",24,88).split("\0")[0];
  assert.equal(route,"/agents/"+name);
  const metrics={};
  if (!preview) for (const [i,label] of [[0,"synthetic_clean"],[3,"synthetic_room"]])
    metrics[label]={timely:report.counts[name][i],n:report.tests[name][i]};
  catalog.models.push({name,title,description,legacy:priorFiles.get(name),route_context:route,threshold:head.readFloatLE(88),
    window_frames:head[92],onset_profile:head[93],noise_filter:head[94],verification_group:head[95],network_count:networks,
    format:"IKWW2",pack:id,pack_url:file.url,pack_sha256:file.sha256,pack_bytes:file.bytes,metrics});
}
for (const folder of packs) writeFileSync(join(folder,"index.json"),JSON.stringify(catalog,null,2)+"\n");
const roster=[...previous];
roster.splice(prior.length,oldWords.length,...candidates);
const series=[...benchmarksByPack];
// Previews have no held-out scores. Resolve their slot from the roster,
// so iterating on a preview never leaves an empty cohort in the archive.
const index=[...new Set(previous.map(c=>c.pack))].indexOf(id);
series[index<0?series.length:index]=history;
writeFileSync("web/public/js/candidates.js","// Generated by tools/bootstrap/publish.mjs.\nexport const candidates = "+JSON.stringify(roster,null,2)+
  ";\nexport const benchmarksByPack = "+JSON.stringify(series)+";\n");
console.log(preview?"Local preview":"Published files",words.join(", "),digest(master));
