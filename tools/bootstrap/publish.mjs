// Package existing IKWW2 exports. Preview is for offline development only.
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {existsSync,mkdirSync,readFileSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {assemble,unpackSelection} from "../../web/public/js/bundle.js";

const [dir,...args]=process.argv.slice(2);
const preview=args[0]==="--preview";
const names=preview?args.slice(1):args;
assert.ok(dir && names.length && (!preview || names.length===1),"Expected a runs directory and checkpoint names");
const json=path=>JSON.parse(readFileSync(path));
const digest=data=>createHash("sha256").update(data).digest("hex");
const spec=json("tools/bootstrap/names.json"), forms=json("tools/bootstrap/pronunciations.json");
const words=Object.keys(spec), candidates=words.map(name=>({name,domain:spec[name].domain||null,
  pronunciation:forms[name]?Object.keys(forms[name]).join(" or "):spec[name].pronunciation,pack:"names"}));
const history={protocol:"timely-synthetic-v1",tests:{},runs:[]};
const packs=["packs","web/public/packs"], original=json("packs/index.json");
const retained=m=>!["names",...words].includes(m.name??m.id);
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
      assert.deepEqual(result.listening,["computer","iterate","jeeves",...words]);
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
  const filename=id+".ikww";
  for (const folder of packs) writeFileSync(join(folder,filename),bytes);
  const crc32="0x"+bytes.readUInt32LE(20).toString(16).padStart(8,"0");
  const item={id,filename,title,description,url:catalog.base_url+"/packs/"+filename,bytes:bytes.length,crc32,
    sha256:digest(bytes),models,format:"IKWW2"};
  catalog.packs.push(item);
  return item;
}
pack("names",master,"Nicknames",words.length+" bare names sharing a detector.",words);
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
  catalog.models.push({name,title,description,route_context:route,threshold:head.readFloatLE(88),
    window_frames:head[92],onset_profile:head[93],noise_filter:head[94],verification_group:head[95],network_count:networks,
    format:"IKWW2",pack:"names",pack_url:file.url,pack_sha256:file.sha256,pack_bytes:file.bytes,metrics});
}
for (const folder of packs) writeFileSync(join(folder,"index.json"),JSON.stringify(catalog,null,2)+"\n");
writeFileSync("web/public/js/candidates.js","// Generated by tools/bootstrap/publish.mjs.\nexport const candidates = "+JSON.stringify(candidates,null,2)+
  ";\nexport const candidateHistory = "+JSON.stringify(history)+";\n");
console.log(preview?"Local preview":"Published files",words.join(", "),digest(master));
