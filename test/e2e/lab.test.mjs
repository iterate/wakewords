import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync } from "node:fs";
import path from "node:path";
import { chromium,webkit } from "playwright-core";
import { testWorker } from "../lib/worker.mjs";
import { access,auth,app } from "../lib/identity.mjs";
import { fakeInput } from "../lib/fake-input.mjs";
import { findChromium } from "../lib/browser-e2e.mjs";
import { seeds } from "../../web/public/js/phrases.js";
import { take } from "../lib/contribution.mjs";
import { publicConsent, recordingType } from "../../web/public/js/recording.js";
import { setTimeout as pause } from "node:timers/promises";

for (const engine of [webkit,chromium]) test(engine.name()+" · mixed practice, contributions, releases, clips and owner decisions",{timeout:60000},async t=>{
  const executablePath=engine===webkit?process.env.WEBKIT_PATH || webkit.executablePath():findChromium();
  if (!executablePath || !existsSync(executablePath)) return t.skip("Install "+engine.name());
  const mf=await testWorker(access);
  t.after(()=>mf.dispose());
  const root=(await mf.ready).origin;
  const browser=await engine.launch({executablePath,headless:true,
    args:engine===chromium?["--renderer-process-limit=1","--num-raster-threads=1","--disable-gpu"]:[]});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:375,height:660},hasTouch:true,isMobile:true,colorScheme:engine===webkit?"light":"dark"});
  const failures=[],votes=[];
  await fakeInput(page,{checked:true});
  page.setDefaultTimeout(7500);
  const shot=async name=>{
    if(process.env.WAKEWORDS_SCREENSHOTS)
      await page.screenshot({path:path.join(process.env.WAKEWORDS_SCREENSHOTS,engine.name()+"-lab-"+name+".png"),animations:"disabled"});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),name);
  };
  page.on("pageerror",e=>failures.push(e.message));
  page.on("response",r=>{
    if (r.url().includes("/api/events/")) {
      if (r.status()!==200) failures.push("event "+r.status());
      votes.push(r.request().postDataJSON());
    }
  });
  await page.goto(root+"/?test=mix&words=computer");
  await page.waitForSelector("#mic-btn:enabled");
  await shot("start");
  await page.tap("#mic-btn");
  await page.waitForSelector("#live.on");
  await shot("read");
  await page.evaluate(()=>{window.speak();return window.finishedSpeaking;});
  await page.tap("#correct");
  for(let i=1;i<6;i++) {
    const cue=await page.innerText("#cue");
    assert.ok(cue.startsWith("Say "));
    const expected=/(?:^Say “|[.!?] )Computer(?:,|\.)/.test(cue);
    if (!expected) await shot("quiet");
    await page.evaluate(()=>{window.speak(true);return window.finishedSpeaking;});
    assert.equal(await page.innerText("#cue"),cue);
    assert.equal(await page.innerText("#outcome"),"Stayed asleep");
    await page.tap(expected ? "#incorrect" : "#correct");
    await page.waitForFunction(previous=>document.querySelector("#cue").textContent!==previous,cue);
  }
  await page.waitForSelector("#round-preview");
  assert.equal(await page.innerText("#cue"),"Help train these words?");
  await page.tap("#round-preview");
  assert.equal(await page.locator(".clip-list audio").count(),6);
  assert.ok(votes.some(v=>v.mode==="mix" && v.label==="tp" && seeds("computer").some(p=>p.id===v.phrase)));
  assert.ok(votes.some(v=>v.label==="tn" && v.phrase));
  const phrase=votes.find(v=>v.label==="tp").phrase;
  await shot("preview");
  await page.tap(".recording-preview .done");
  await shot("license");
  await page.tap("#opt-in");
  assert.equal(await page.isVisible("#round-permission"),false);
  await page.waitForSelector("#live.on");
  await page.waitForSelector("#points");
  assert.equal(await page.getAttribute("#share-rounds","aria-checked"),"true");
  await page.tap("#mic-btn");
  await page.goto(root+"/?test=mix&words=computer&phrase="+phrase);
  await page.tap("#mic-btn:enabled");
  await page.waitForSelector("#live.on");
  assert.ok((await page.innerText("#cue")).includes(seeds("computer").find(p=>p.id===phrase).text));
  await page.evaluate(()=>{window.speak(true);return window.finishedSpeaking;});
  await page.tap("#incorrect");
  await page.waitForSelector("body.finished");
  await page.goto(root+"/open?word=computer#practice");
  await page.waitForSelector("#trouble .line");
  assert.match(await page.innerText("#trouble"),/1 of 2 failed/);
  await shot("trouble");
  await page.goto(root+"/open?word=tuckle#practice");
  await page.waitForSelector("#test-lines .line");
  assert.equal(await page.isVisible("#player-lines"),false);
  assert.match(await page.innerText("#test-lines"),/Circle the answer\.[\s\S]*4 of 16 synthetic voices/);
  const fresh=await page.innerText("#new-lines");
  assert.doesNotMatch(fresh,/Circle the answer/);
  assert.equal(fresh.match(/Should wake/g)?.length,3);
  assert.equal(fresh.match(/Should stay quiet/g)?.length,3);
  const sample=await page.locator("#new-lines .line b").allTextContents();
  assert.equal(new Set(sample).size,6);
  assert.match(sample[4],/\S+\. \S/);
  assert.equal(sample[4].split(". ")[0],sample[5].split(". ")[0]);
  const inside=page.getByRole("link",{name:"Try sentences"});
  assert.equal(await inside.getAttribute("href"),"/?test=sentences&words=tuckle#mic");
  const hello=page.getByRole("link",{name:"Try greetings"});
  assert.equal(await hello.getAttribute("href"),"/?test=greetings&words=tuckle#mic");
  const link=page.getByRole("link",{name:"Try Circle the answer."});
  assert.equal(await link.getAttribute("href"),"/?test=mix&words=tuckle&phrase=p45495e73#mic");
  await shot("tuckle");
  await link.tap();
  await page.waitForSelector("#preflight");
  assert.equal(await page.isVisible("#live.on"),false);
  await page.tap("#mic-btn:enabled");
  await page.waitForSelector("#live.on");
  assert.match(await page.innerText("#cue"),/Circle the answer/);
  await page.tap("#mic-btn");
  await page.goto(root+"/?test=greetings&words=tuckle#mic");
  await page.tap("#mic-btn:enabled");
  await page.waitForSelector("#live.on");
  for(const [i,text] of ["Yo, Tuckle.","Yo, did you hear Tuckle?"].entries()){
    assert.equal(await page.textContent("#cue"),"Say “"+text+"”");
    await page.evaluate(()=>{window.speak(true);return window.finishedSpeaking;});
    await page.waitForSelector("#judge");
    const vote=page.waitForResponse(r=>r.url().includes("/api/events/"));
    await page.tap(i===0 ? "#incorrect" : "#correct");
    const ack=await vote;
    assert.equal(ack.status(),200);
    const data=ack.request().postDataJSON();
    assert.equal(data.mode,"mix");
    assert.equal(data.phrase,seeds("tuckle").find(p=>p.text===text).id);
    assert.equal(data.label,i===0 ? "fn" : "tn");
  }
  await page.tap("#mic-btn");
  await page.goto(root+"/?test=sentences&words=iterate#mic");
  await page.tap("#mic-btn:enabled");
  await page.waitForSelector("#live.on");
  for (const [i,text] of ["Can you hear me, Iterate?","Can you hear Iterate?","Let’s get Iterate on the case.","Let’s get Iterate on the slide."].entries()) {
    assert.equal(await page.textContent("#cue"),"Say “"+text+"”");
    await page.evaluate(()=>{window.speak(true);return window.finishedSpeaking;});
    await page.waitForSelector("#judge");
    if(i>=2) {
      assert.equal(await page.textContent("#question"),"Should I wake up?");
      assert.equal(await page.textContent("#match-label"),"Stay asleep");
      assert.equal(await page.textContent("#error-label"),"Wake up");
      assert.equal(await page.locator("#judge svg:visible").count(),0);
      await shot(i===2 ? "case" : "slide");
    }
    const vote=page.waitForResponse(r=>r.url().includes("/api/events/"));
    await page.tap(i%2===0 ? "#incorrect" : "#correct");
    const ack=await vote;
    assert.equal(ack.status(),200);
    const data=ack.request().postDataJSON();
    assert.equal(data.phrase,seeds("iterate").find(p=>p.text===text).id);
    assert.equal(data.label,i%2===0?"fn":"tn");
  }
  await page.tap("#mic-btn");
  await page.goto(root+"/open?word=iterate#preferences");
  await page.waitForSelector("#opinions .line");
  assert.match(await page.innerText("#opinions"),/case\.[\s\S]*Wake up 1 · Stay asleep 0[\s\S]*slide\.[\s\S]*Wake up 0 · Stay asleep 1/);
  assert.ok(await page.locator("#opinions").evaluate(node=>node.getBoundingClientRect().bottom<=innerHeight));
  assert.doesNotMatch(await page.innerText("#trouble"),/on the case|on the slide/);
  await shot("preferences");
  await page.locator("#opinions .line a").first().tap();
  await page.tap("#mic-btn:enabled");
  await page.waitForSelector("#live.on");
  assert.match(await page.innerText("#cue"),/on the case/);
  await page.evaluate(()=>{window.speak(true);return window.finishedSpeaking;});
  await page.waitForSelector("#judge");
  await page.tap("#incorrect");
  await page.waitForSelector("body.finished");
  assert.equal(await page.textContent("#cue"),"Thanks for helping!");
  assert.match(await page.textContent("#results-list"),/Feedback only/);
  for (const [text,rule] of [["OK, Iterate.","Calling by name"],["Hey, did you try Iterate?","Just a mention"]]) {
    const {id}=seeds("iterate").find(p=>p.text===text);
    await page.goto(root+"/?test=mix&words=iterate&phrase="+id+"#mic");
    await page.tap("#mic-btn:enabled");
    await page.waitForSelector("#live.on");
    assert.equal(await page.textContent("#cue"),"Say “"+text+"”");
    assert.deepEqual(await page.locator("#cue .wake").allTextContents(),["Iterate"]);
    assert.ok((await page.innerText("#rule")).startsWith(rule));
    await shot(text.startsWith("OK") ? "hello" : "mention");
    await page.tap("#mic-btn");
  }
  await page.goto(root+"/open?word=computer#practice");
  await page.waitForSelector("#trouble .line");
  await page.tap('nav a[href="#models"]');
  await page.waitForSelector("#builds details");
  assert.equal(await page.getAttribute("#pack","href"),"/packs/computer.ikww");
  assert.equal(await page.getAttribute("#pack + a","href"),"/packs/iterate-pack.ikww");
  await shot("releases");
  await page.fill("#search","twin");
  await page.tap("#builds summary");
  assert.match(await page.getAttribute("#builds details a","href"),/\/api\/open\/networks\/[a-f0-9]{64}.ikww/);
  await page.tap('nav a[href="#clips"]');
  await page.waitForSelector("#examples .sample");
  await page.locator("#examples audio").first().evaluate(async audio=>{
    audio.muted=true;
    await audio.play();
  });
  await page.waitForFunction(()=>document.querySelector("#examples audio").currentTime>.01);
  await shot("clips");
  await page.goto(root+"/manage");
  await page.waitForSelector("#login");
  await shot("login");
  // The Worker sees a signed-in test member through the mock identity
  // service, never a real token. Only this disposable app gets the request.
  await page.route("**/api/owner/**",async route=>{
    const req=route.request();
    const url=new URL(req.url());
    const reply=await mf.dispatchFetch(app+url.pathname+url.search,{method:req.method(),body:req.postDataBuffer() || undefined,
      headers:{...auth,origin:app,"Content-Type":"application/json"}});
    return route.fulfill({status:reply.status,body:Buffer.from(await reply.arrayBuffer()),contentType:reply.headers.get("Content-Type")});
  });
  await page.reload();
  await page.waitForSelector("#samples .sample");
  await shot("manage");
  const first=page.locator("#samples .sample").first();
  const id=(await first.getAttribute("id")).slice(5);
  const download=()=>mf.dispatchFetch(root+"/api/open/clips/computer/"+id+".wav");
  assert.equal((await download()).status,200);
  await first.getByRole("button",{name:"Eject"}).tap();
  await page.waitForSelector('#samples button:has-text("Restore")');
  assert.equal((await download()).status,404);
  await first.getByRole("button",{name:"Restore"}).tap();
  await page.waitForSelector("#edited:has-text('Restored')");
  assert.equal((await download()).status,200);
  const created=await mf.dispatchFetch(app+"/api/recordings",{method:"POST",headers:{"Content-Type":recordingType},
    body:await take("train",.83,publicConsent,true)});
  assert.equal(created.status,200);
  const receipt=(await created.json()).receipt;
  for (let i=0;i<70;i++) {
    const res=await mf.dispatchFetch(app+"/api/contribution-status",{method:"POST",headers:{origin:app},body:receipt});
    if ((await res.json()).state==="complete") break;
    await pause(65);
  }
  await page.tap("#refresh");
  await page.tap("#state a");
  const pending=page.locator("#samples article:target");
  const pin=await pending.getAttribute("id");
  await shot("pending");
  await pending.locator("audio").evaluate(async audio=>{ audio.muted=true; await audio.play(); });
  await page.waitForFunction(()=>document.querySelector("#samples article:target audio")?.currentTime>.02);
  await pending.getByRole("button",{name:"Confirm miss"}).tap();
  await page.locator("#"+pin+" select").waitFor();
  assert.equal(await page.inputValue("#"+pin+" select"),"fn");
  await page.selectOption("#word","iterate");
  await page.waitForSelector("#agent:has-text('Iterate')");
  assert.equal(await page.locator("#samples .sample").count(),0);
  assert.deepEqual(failures,[]);
});
