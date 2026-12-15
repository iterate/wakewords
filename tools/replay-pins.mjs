// Produce the input for tools/standalone.py. No lab or downloads of recordings.
import assert from "node:assert/strict";
import {existsSync,readFileSync} from "node:fs";
import {plainWords} from "../web/public/js/links.js";
import {candidates} from "../web/public/js/candidates.js";

const root="web/public/packs/";
const read=path=>JSON.parse(readFileSync(root+path));

export async function pins(bank,get=fetch) {
  assert.ok(bank==="starter" || candidates.some(c=>c.pack===bank),"Expected a game bank");
  const id=bank==="starter"?"iterate-pack":bank;
  const pack=read("index.json").packs.find(p=>p.id===id);
  const reference=pack.sha256;
  const cohort=bank==="starter"?read("replay.json").pcm:read("bootstrap/"+reference+".json").cohort;
  const file="solo/"+bank+".json";
  const prior=existsSync(root+file)?read(file):{reference,cohort,words:{}};
  assert.equal(reference,prior.reference);
  assert.equal(cohort,prior.cohort);

  const words={};
  for (const word of pack.models.filter(w=>plainWords.includes(w))) {
    let before=null;
    const ids=[];
    do {
      const url="https://wakewords.iterate.com/api/open/costs/"+word;
      const res=await get(url+(before?"?before="+before:""));
      assert.equal(res.status,200,word);
      const page=await res.json();
      assert.equal(page.word,word);
      for (const model of page.models) if (model.kind==="ikww1") {
        assert.match(model.id,/^[a-f0-9]{64}$/);
        ids.push(model.id);
      }
      const next=page.before;
      assert.ok(next===null || (Number.isSafeInteger(next) && next>0 && (!before || next<before)));
      before=next;
    } while (before);
    assert.equal(new Set(ids).size,ids.length);
    if (ids.length) words[word]=ids.reverse();
  }
  for (const [word,old] of Object.entries(prior.words))
    assert.deepEqual(words[word]?.slice(0,old.length),old,"Release history changed for "+word);
  assert.ok(Object.keys(words).length,"No standalone experiments yet");
  return {...prior,words};
}

if (import.meta.main) console.log(JSON.stringify(await pins(process.argv[2])));
