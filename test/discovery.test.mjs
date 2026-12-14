import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {testWorker} from "./lib/worker.mjs";

test("Public discovery matches the human benchmark without exposing private data",async t=>{
  const mf=await testWorker();
  t.after(()=>mf.dispose());
  const root=(await mf.ready).origin;
  const get=(path,accept="*/*",method="GET")=>mf.dispatchFetch(root+path,{method,headers:{Accept:accept}});
  for (const accept of ["text/html","*/*","text/markdown;q=0","text/html,text/markdown;q=0.2"]) {
    const page=await get("/",accept);
    assert.match(page.headers.get("content-type"),/^text\/html/);
    assert.match(page.headers.get("link"),/<\/\.well-known\/api-catalog>; rel="api-catalog"/);
    assert.match(page.headers.get("vary"),/Accept/i);
    assert.match(await page.text(),/name="agent:endpoint"/);
  }
  const doc=await get("/","text/markdown, text/html;q=0.7");
  assert.equal(doc.status,200);
  assert.match(doc.headers.get("content-type"),/^text\/markdown/);
  const text=await doc.text();
  assert.equal(text,await (await get("/llms.txt")).text());
  assert.match(text,/Computer.*94\.8% balanced accuracy.*False positives.*False negatives/);
  assert.match(text,/Iterate.*95\.6%/);
  assert.match(text,/Jeeves.*93\.1%/);
  assert.doesNotMatch(text,/sessionId|speaker_id|receipt|ok_computer|@/);
  const res=await get("/.well-known/search?q=jeeves");
  assert.match(res.headers.get("content-type"),/^text\/markdown/);
  assert.equal(res.headers.get("accept-query"),"q");
  const list=await res.text();
  assert.match(list,/test=mix&words=jeeves/);
  assert.doesNotMatch(list,/words=iterate/);
  const bot=await (await get("/robots.txt")).text();
  assert.match(bot,/Sitemap: https:\/\/wakewords.iterate.com\/sitemap.xml/);
  assert.match(bot,/Content-Signal: search=yes/);
  const map=await (await get("/sitemap.xml")).text();
  assert.match(map,/<loc>https:\/\/wakewords.iterate.com\/about<\/loc>/);
  assert.match(map,/<loc>https:\/\/wakewords.iterate.com\/faq<\/loc>/);
  assert.match(map,/<loc>https:\/\/wakewords.iterate.com\/runs<\/loc>/);
  assert.match(text,/Training runs.*\/runs/);
  assert.doesNotMatch(map,/manage|owner|api\/|sessions/);
  const preview=await (await get("/runs?word=jeeves&run=12&pack=128363755a37")).text();
  assert.match(preview,/<title>Jeeves · Training run 12 · Wake words<\/title>/);
  assert.match(preview,/property="og:title" content="Jeeves · Training run 12"/);
  assert.match(preview,/property="og:url" content="https:\/\/wakewords.iterate.com\/runs\?word=jeeves&amp;run=12&amp;pack=128363755a37"/);
  assert.match(preview,/property="og:image" content="https:\/\/wakewords.iterate.com\/runs-card-jeeves.png"/);
  assert.match(preview,/name="twitter:card" content="summary_large_image"/);
  for (const suffix of ["word=private-prompt","word=computer&run=private-prompt","word=iterate&run=3&pack=private-prompt"]) {
    const doc=await (await get("/runs?"+suffix)).text();
    assert.doesNotMatch(doc,/private-prompt/);
  }
  const catalog=await get("/.well-known/api-catalog");
  assert.equal(catalog.headers.get("content-type"),"application/linkset+json");
  const [link]=(await catalog.json()).linkset;
  const desc=await get(new URL(link["service-desc"][0].href).pathname);
  assert.ok((await desc.json()).paths["/api/open"].get);
  const [skill]=(await (await get("/.well-known/agent-skills/index.json")).json()).skills;
  const body=await (await get(skill.url)).text();
  assert.ok(body.includes("name: "+skill.name));
  assert.equal(skill.digest,"sha256:"+createHash("sha256").update(body).digest("hex"));
  const head=await get("/","text/markdown","HEAD");
  assert.equal(await head.text(),"");
  assert.match(head.headers.get("content-type"),/^text\/markdown/);
  assert.equal((await get("/api/sessions","text/markdown")).status,404);
  assert.equal((await get("/.well-known/iterate-app","text/markdown")).headers.get("content-type").split(";")[0],"application/json");
});
