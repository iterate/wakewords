import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync } from "node:fs";
import path from "node:path";
import { chromium,webkit } from "playwright-core";
import { findChromium } from "../lib/browser-e2e.mjs";
import { testWorker } from "../lib/worker.mjs";
import { access,app,auth } from "../lib/identity.mjs";

for (const engine of [webkit,chromium]) test(engine.name()+" · About plays real positive and negative examples, proposals need no account", {timeout:57000},async t=>{
  const executablePath=engine===webkit ? process.env.WEBKIT_PATH || webkit.executablePath() : findChromium();
  if (!executablePath || !existsSync(executablePath)) return t.skip("Install "+engine.name());
  const mf=await testWorker({...access,bindings:{WAKEWORD_OWNERS:JSON.stringify({"*":["operator"]})}});
  t.after(()=>mf.dispose());
  const root=(await mf.ready).origin;
  const browser=await engine.launch({executablePath,headless:true,args:engine===chromium?
    ["--renderer-process-limit=1","--num-raster-threads=1","--disable-gpu"]:[]});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:375,height:660},isMobile:true,hasTouch:true,colorScheme:engine===webkit?"light":"dark"});
  page.setDefaultTimeout(8500);
  const errors=[],posts=[];
  // Replay the synthetic fixture on the audio clock, at zero speaker gain.
  await page.addInitScript(()=>{
    Object.defineProperty(navigator,"mediaDevices",{value:{getUserMedia(){ throw Error("Mic requested"); }}});
    const Real=window.AudioContext || window.webkitAudioContext;
    window.AudioContext=class extends Real {
      createBufferSource(){
        const src=super.createBufferSource(),quiet=this.createGain();
        quiet.gain.value=0;
        quiet.connect(this.destination);
        const connect=src.connect.bind(src);
        src.connect=()=>connect(quiet);
        return src;
      }
    };
  });
  page.on("pageerror",e=>errors.push(e.message));
  page.on("request",req=>{ if (req.method()==="POST") posts.push([new URL(req.url()).pathname,req.postData()]); });
  const shot=async name=>{
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),name);
    if (process.env.WAKEWORDS_SCREENSHOTS) await page.screenshot({path:path.join(process.env.WAKEWORDS_SCREENSHOTS,
      engine.name()+"-about-"+name+".png"),animations:"disabled"});
  };
  await page.goto(root+"/about");
  await shot("first");
  const play=page.locator("[data-sample=iterate]");
  assert.equal((await play.textContent()).trim(),"Iterate, stop.");
  assert.equal(await page.innerText(".tile-top strong"),"Iterate");
  await play.tap();
  await page.waitForSelector(".word-tile[data-hit]");
  assert.match(await page.innerText("#what"),/woke up/);
  await shot("woke");
  await page.tap("[data-sample=neg_mid_sentence]");
  await page.waitForFunction(()=>document.querySelector("#what").textContent==="I stayed quiet.");
  assert.equal(await page.locator(".word-tile[data-hit]").count(),0);
  await page.goto(root+"/about#pause");
  const short=page.locator('[data-gap="200"]'), long=page.locator('[data-gap="1200"]');
  await short.waitFor();
  assert.equal(await play.isVisible(),false);
  await shot("pause");
  await short.tap();
  await page.waitForFunction(()=>document.querySelector("#what").textContent==="I missed the call.");
  assert.equal(await page.locator(".word-tile[data-hit]").count(),0);
  await long.tap();
  await page.waitForSelector("#joined[data-now='lead']");
  await page.waitForFunction(()=>document.querySelector("#what").textContent==="Pause…");
  await page.waitForSelector("#joined[data-now='call']");
  await page.waitForSelector(".word-tile[data-hit]");
  assert.match(await page.innerText("#what"),/woke up at 5\.1/);
  await shot("long");
  await page.waitForSelector("#joined[data-now]",{state:"detached"});
  assert.match(await page.innerText("#what"),/woke up/);
  await page.setViewportSize({width:320,height:550});
  await shot("small");
  await short.tap();
  await page.waitForSelector("#joined[data-now='lead']");
  await page.focus("a[href='#demo']");
  await page.keyboard.press("Enter");
  await play.waitFor();
  assert.equal(await page.locator(".examples button[aria-pressed=true]").count(),0);
  assert.equal(await page.locator(".word-tile[data-hit]").count(),0);
  assert.equal(await page.locator("#joined[data-now]").count(),0);
  assert.deepEqual(posts,[]);
  await page.goto(root+"/about#timing");
  const wait=page.getByRole("slider",{name:/Wait after Iterate/i});
  await wait.waitFor();
  assert.equal(await page.innerText("#heard"),"0 of 16");
  assert.equal(await page.innerText("#wait"),"150 ms");
  await shot("timing");
  await wait.focus();
  for (let i=0;i<10;i++) await page.keyboard.press("ArrowRight");
  assert.equal(await page.innerText("#wait"),"250 ms");
  assert.equal(await page.innerText("#heard"),"8 of 16");
  assert.equal(await page.locator("#voices [data-started]").count(),8);
  await shot("timing-half");
  await page.keyboard.press("End");
  assert.equal(await page.innerText("#heard"),"16 of 16");
  await page.keyboard.press("Home");
  assert.equal(await page.innerText("#heard"),"0 of 16");
  assert.deepEqual(posts,[]);
  await page.setViewportSize({width:320,height:390});
  await page.tap("#first-results summary");
  assert.ok(await page.isVisible("#first-results a[href$='COMMUNITY.md']"));
  assert.equal(await page.getAttribute("#first-results a:last-child[href='/']", "href"),"/");
  assert.match(await page.innerText("#first-results p:last-child"),/published name.*results stay attributed/i);
  await shot("first-results");
  await page.tap("header a[href='/propose']");
  await page.waitForURL("**/propose");
  await page.fill("#word","Hey Nova");
  await page.fill("#note","Private review context.");
  await shot("proposal");
  await page.tap("#proposal button");
  await page.waitForFunction(()=>document.querySelector("#sent").textContent.includes("review inbox"));
  assert.deepEqual(posts,[["/api/proposals",JSON.stringify({word:"Hey Nova",note:"Private review context."})]]);
  const list=await (await mf.dispatchFetch(app+"/api/owner/proposals",{headers:auth})).json();
  assert.equal(list.items[0].phrase,"Hey Nova");
  assert.equal(list.items[0].note,"Private review context.");
  await shot("received");
  // Send only to this disposable Worker's authenticated test member.
  await page.route("**/api/owner/**",async route=>{
    const req=route.request(), url=new URL(req.url());
    const reply=await mf.dispatchFetch(app+url.pathname+url.search,{method:req.method(),body:req.postDataBuffer() || undefined,
      headers:{...auth,origin:app,"Content-Type":"application/json"}});
    await route.fulfill({status:reply.status,body:Buffer.from(await reply.arrayBuffer()),contentType:"application/json"});
  });
  await page.goto(root+"/manage");
  await page.tap("#proposals summary");
  await page.locator("#inbox").getByText("Hey Nova",{exact:true}).waitFor();
  await page.tap("#inbox button");
  await page.waitForFunction(()=>document.querySelector("#proposal-count").textContent==="0");
  assert.equal((await (await mf.dispatchFetch(app+"/api/owner/proposals",{headers:auth})).json()).total,0);
  assert.deepEqual(errors,[]);
});
