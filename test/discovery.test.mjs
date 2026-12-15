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
  assert.match(map,/\/charts<\/loc>/);
  const chart=await (await get("/charts?panel=training&word=jeeves&private=do-not-include")).text();
  assert.match(chart,/Training cost · Jeeves/);
  assert.match(chart,/charts\?panel=training&amp;word=jeeves/);
  assert.doesNotMatch(chart,/do-not-include/);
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
  const [skill,bootstrap]=(await (await get("/.well-known/agent-skills/index.json")).json()).skills;
  assert.equal(bootstrap.name,"bootstrap-wake-word");
  const instructions=await (await get(bootstrap.url)).text();
  assert.match(instructions,/tools\/bootstrap\/bootstrap.py/);
  assert.equal(bootstrap.digest,"sha256:"+createHash("sha256").update(instructions).digest("hex"));
  const body=await (await get(skill.url)).text();
  assert.ok(body.includes("name: "+skill.name));
  assert.equal(skill.digest,"sha256:"+createHash("sha256").update(body).digest("hex"));
  const head=await get("/","text/markdown","HEAD");
  assert.equal(await head.text(),"");
  assert.match(head.headers.get("content-type"),/^text\/markdown/);
  assert.equal((await get("/api/sessions","text/markdown")).status,404);
  assert.equal((await get("/.well-known/iterate-app","text/markdown")).headers.get("content-type").split(";")[0],"application/json");
});

test("link previews work before scripts, preserve public choices and discard private inputs",async t=>{
  const mf=await testWorker();
  t.after(()=>mf.dispose());
  const root=(await mf.ready).origin;
  const site="https://wakewords.iterate.com";
  const get=path=>mf.dispatchFetch(root+path,{headers:{"user-agent":"Twitterbot/1.0",accept:"text/html"}});
  const tags=html=>Object.fromEntries([...html.split("</head>")[0].matchAll(
    /<meta (?:property|name)="([^"]+)" content="([^"]+)"/g
  )].map(([,key,value])=>[key,value.replaceAll("&amp;","&")]));
  const images=new Set();
  for (const path of ["/","/watch","/about","/faq","/propose","/open","/studio","/runs","/dashboard"]) {
    const page=await get(path);
    assert.equal(page.status,200,path);
    const html=await page.text(),card=tags(html);
    for (const key of ["og:title","og:description","og:site_name","og:type","og:image:alt","twitter:card"])
      assert.ok(card[key],path+" "+key);
    assert.equal(card["og:url"],site+(path==="/watch"?"/":path));
    assert.ok(html.includes('rel="canonical" href="'+card["og:url"]+'"'));
    assert.equal(card["og:image:width"],"1200");
    assert.equal(card["og:image:height"],"630");
    assert.equal(card["og:image:type"],"image/png");
    assert.ok(card["og:image"].startsWith(site+"/"));
    images.add(new URL(card["og:image"]).pathname);
    assert.equal(card["twitter:card"],"summary_large_image",path);
    assert.doesNotMatch(html,/"(?:og:video|twitter:player|video:duration)/);
    if (path!=="/" && path!=="/watch") continue;
    assert.equal(card["og:type"],"website");
    assert.equal(card["twitter:image"],card["og:image"]);
    assert.equal(card["twitter:title"],card["og:title"]);
    assert.ok(card["twitter:image:alt"]);
    assert.equal(card["og:image"],card["og:image:secure_url"]);
  }
  for (const path of images) {
    const png=Buffer.from(await (await get(path)).arrayBuffer());
    assert.equal(png.readUInt32BE(16),1200,path);
    assert.equal(png.readUInt32BE(20),630,path);
  }
  for (const [path,canonical,headline] of [
    ["/?test=mix&words=pibler,itty&token=private-prompt","/?test=mix&words=itty,pibler","Help train Itty and Pibler"],
    ["/?test=greetings&words=iterate&phrase=private-prompt","/?test=greetings&words=iterate","Help train Iterate"],
    ["/?test=sentences&words=computer,iterate","/?test=sentences&words=computer,iterate","Help train Computer and Iterate"],
    ["/?word=ok_iterate&compare=1","/?test=mix&words=iterate&compare=1","Help train Iterate"],
    ["/?test=mix&words=garple&phrase=p1234aef0","/?test=mix&words=garple&phrase=p1234aef0","Help train Garple"],
    ["/?test=quiet&words=jeeves&phrase=private-prompt","/?test=quiet&words=jeeves","Help train Jeeves"],
    ["/?test=mix&words=alfred,oi","/?test=mix&words=oi,alfred","Help train Oi and Alfred"],
    ["/open?word=alfred","/open?word=alfred","Alfred · Model weights and training data"],
    ["/open?word=itty&build=private-prompt","/open?word=itty","Itty · Model weights and training data"],
    ["/open?word=computer&build=chosen","/open?word=computer&build=chosen","Computer · Model weights and training data"],
    ["/dashboard?words=jeeves&period=30","/dashboard?words=jeeves&period=30","Jeeves · Listener feedback"],
    ["/studio?words=computer&script=commands&prompts=private-prompt","/studio?words=computer&script=commands","Test Computer"],
    ["/?test=private-prompt&words=computer","/","Computer, wake up! · Wake words"],
    ["/?test=mix&words=computer,private-prompt","/","Computer, wake up! · Wake words"],
  ]) {
    const page=await get(path),html=await page.text(),card=tags(html);
    assert.equal(card["og:title"],headline,path);
    assert.equal(card["og:url"],site+canonical,path);
    assert.ok(html.includes('rel="canonical" href="'+site+canonical.replaceAll("&","&amp;")+'"'),path);
    assert.doesNotMatch(html,/private-prompt/);
    if (path.startsWith("/?")) {
      assert.equal(card["twitter:title"],headline);
      assert.equal(card["og:image"],card["og:image:secure_url"]);
      assert.equal(card["twitter:card"],"summary_large_image");
      assert.equal(card["twitter:image"],card["og:image"]);
      assert.equal(card["twitter:image:alt"],card["og:image:alt"]);
      assert.doesNotMatch(html,/"(?:og:video|twitter:player|video:duration)/);
      assert.match(page.headers.get("vary"),/Accept/i);
    }
  }
});

test("An unavailable router never passes its internal diagnostics to players",async t=>{
  const mf=await testWorker({serviceBindings:{MIND:r=>{
    if (r.url.endsWith("/api/proposals")) return Response.json({error:"Conflict"},{status:409});
    return new Response("Internal router diagnostics",{status:503});
  }}});
  t.after(()=>mf.dispose());
  const res=await mf.dispatchFetch("https://test.local/api/progress");
  assert.equal(res.status,503);
  assert.equal(res.headers.get("retry-after"),"30");
  assert.equal(res.headers.get("cache-control"),"no-store");
  assert.match((await res.json()).error,/reconnecting/);
  const conflict=await mf.dispatchFetch("https://test.local/api/proposals",{method:"POST"});
  assert.equal(conflict.status,409);
  assert.deepEqual(await conflict.json(),{error:"Conflict"});
  assert.deepEqual(await mf.listDurableObjectIds("WordLab"),[]);
});
