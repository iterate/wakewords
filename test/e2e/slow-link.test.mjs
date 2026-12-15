import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chromium, webkit } from "playwright-core";
import { testWorker } from "../lib/worker.mjs";
import { findChromium } from "../lib/browser-e2e.mjs";
import { gameFiles } from "../lib/roster.mjs";
import { fakeInput } from "../lib/fake-input.mjs";
import { waitForFilmTime } from "../lib/film.mjs";

// Gate particular responses instead of hoping a timing race happens on CI.
function gate() {
  let open;
  const wait=new Promise(resolve=>{open=resolve;});
  return {open,wait};
}

for (const engine of [webkit,chromium]) test(engine.name()+" · constrained mobile connection",{timeout:45000},async t=>{
  const executablePath=engine===webkit ? process.env.WEBKIT_PATH || webkit.executablePath() : findChromium();
  if (!executablePath || !existsSync(executablePath)) return t.skip("Install "+engine.name());
  const worker=await testWorker();
  t.after(()=>worker.dispose());
  const root=(await worker.ready).origin;
  const browser=await engine.launch({executablePath,headless:true,args:engine===chromium?
    ["--mute-audio","--disable-gpu","--num-raster-threads=1","--renderer-process-limit=1"]:[]});
  t.after(()=>browser.close());
  const page=await browser.newPage({hasTouch:true,isMobile:true,viewport:{width:375,height:650}});
  page.setDefaultTimeout(8000);
  await fakeInput(page,{checked:true,firstVisit:true});
  await page.addInitScript(()=>{
    Object.defineProperty(navigator,"connection",{value:{effectiveType:"3g",downlink:.4,rtt:400}});
    // Inspect scheduled audio without playing it on the host.
    window.lines=[];
    const start=AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start=function(when,offset,duration) {
      if (this.buffer?.duration>3.9) {
        this.disconnect();
        window.lines.push([when,offset,duration]);
      }
      return start.apply(this,arguments);
    };
  });
  const first=gate(), second=gate(), pack=gate(), requests=[], errors=[];
  t.after(()=>{first.open();second.open();pack.open();});
  let offline=false, attempts=0;
  page.on("pageerror",e=>errors.push(e.message));
  await page.route("**/*",async route=>{
    const path=new URL(route.request().url()).pathname;
    requests.push(path);
    if (offline) return route.abort();
    if (path==="/film/line-0.mp3") await first.wait;
    if (path==="/film/line-1.mp3") await second.wait;
    if (path==="/packs/names.ikww") {
      if (++attempts===1) {
        await pack.wait;
        return route.fulfill({status:503,body:"offline"});
      }
      if (attempts===2) return route.fulfill({status:200,body:"truncated file"});
    }
    return route.continue();
  });
  await page.context().addCookies([{url:root,name:"private",value:"test"}]);
  await page.goto(root+"/?ref=test",{waitUntil:"domcontentloaded"});
  await page.evaluate(()=>document.dispatchEvent(new CustomEvent("wakewords.fault",{detail:location.href})));
  await page.tap("#play-intro");
  await page.waitForSelector("#film-wait");
  assert.ok(!requests.some(p=>p.endsWith(".mp4") || p.endsWith(".ikww")));
  assert.equal(await page.isVisible("#motion-film"),false);
  first.open();
  await waitForFilmTime(page,.15);
  assert.equal(await page.evaluate(()=>window.lines.length),1);
  // Stop at a natural break, then resume picture and voice together.
  await page.waitForSelector("#motion-film:visible");
  await page.waitForSelector("#film-wait:visible");
  const time=()=>page.evaluate(async()=>{
    const film=await import(document.querySelector('link[rel="modulepreload"][href^="/js/intro.js"]').href);
    return film.playback().currentTime;
  });
  const held=await time();
  assert.ok(Math.abs(held-4.03)<.02);
  await page.waitForTimeout(180);
  assert.equal(await time(),held);
  second.open();
  await waitForFilmTime(page,4.25);
  await page.waitForFunction(()=>window.lines.length===5);
  const starts=await page.evaluate(()=>window.lines.map(([,offset])=>offset));
  assert.ok(starts.every(offset=>offset<.025),"Audio offsets "+starts.join(", "));
  const packs=()=>requests.filter(p=>p.endsWith(".ikww")).sort();
  for(let i=0;i<100 && packs().length<gameFiles.length;i++) await page.waitForTimeout(40);
  assert.deepEqual(packs(),gameFiles,"Every active detector starts loading exactly once");
  await page.tap("#skip-film");
  await page.waitForSelector(".setup #mic-btn[aria-busy]");
  const ring=page.locator("#mic-btn[data-percent]");
  const ready=Math.floor(100*(gameFiles.length-1)/gameFiles.length);
  await page.waitForSelector('#mic-btn[data-percent="'+ready+'%"]');
  const percent=parseInt(await ring.getAttribute("data-percent"));
  assert.ok(percent>0 && percent<100);
  assert.match(await ring.getAttribute("aria-label"),new RegExp(percent+"%"));
  assert.match(await page.innerText("#preflight p"),/Loading wake words/);
  assert.deepEqual(packs(),gameFiles,"Skip joins the active download");
  assert.ok(!requests.some(p=>p.startsWith("/_fault/")),"No reports just for waiting");
  const failure=page.waitForResponse(r=>r.url()===root+"/_fault/models");
  pack.open();
  await page.waitForSelector("#mic-btn.retry:enabled");
  assert.equal(await ring.count(),0);
  assert.equal(await page.isVisible("#mic-help"),false);
  await page.tap("#mic-btn");
  await page.waitForSelector("#mic-btn.retry:enabled");
  assert.equal(attempts,2,"An incomplete file must fail validation");
  const reply=await failure;
  assert.equal(reply.status(),204);
  const sent=reply.request(),headers=await sent.allHeaders();
  assert.equal(sent.method(),"POST");
  assert.ok(!sent.postData());
  assert.ok(!headers.cookie);
  assert.ok(!headers.referer || headers.referer===root+"/");
  await page.tap("#mic-btn");
  await page.waitForSelector("body.setup #mic-btn:enabled:not(.retry)");
  assert.equal(await page.evaluate(()=>!!window.testTrack),false,"Retry cannot grant mic access");
  assert.equal(requests.filter(p=>p==="/wakeword.wasm").length,1,"Keep compiled code across retries");
  assert.deepEqual(packs(),[...gameFiles,"/packs/names.ikww","/packs/names.ikww"].sort(),
    "Only the failed file should be downloaded again");
  // A slow permission sheet must never leave "Tap the mic" on screen.
  await page.evaluate(()=>{
    const capture=navigator.mediaDevices.getUserMedia;
    navigator.mediaDevices.getUserMedia=(...args)=>new Promise(resolve=>{
      window.allowInput=()=>resolve(capture(...args));
    });
  });
  await page.tap("#mic-btn");
  await page.waitForFunction(()=>!!window.allowInput);
  assert.equal(await page.innerText("#preflight p"),"Starting mic…");
  assert.equal(await page.getAttribute("#mic-btn","aria-busy"),"true");
  assert.equal(await ring.count(),0);
  await page.evaluate(()=>window.allowInput());
  await page.waitForSelector("body.listening:not(.checking) #cue");
  assert.equal(await page.getAttribute("#mic-btn","aria-busy"),null);
  assert.equal(await page.getAttribute("#mic-btn","aria-label"),"Stop");
  const prompt=await page.innerText("#cue");
  assert.deepEqual(requests.filter(p=>p.startsWith("/_fault/")),["/_fault/models"],
    "Count the failed step once, even with retries");
  offline=true;
  await page.evaluate(()=>{window.speak();return window.finishedSpeaking;});
  await page.waitForSelector("#correct");
  assert.match(await page.innerText("#outcome"),/Computer/);
  await page.tap("#correct");
  await page.waitForFunction(text=>document.getElementById("cue").innerText!==text,prompt);
  await page.tap("#mic-btn");
  await page.waitForFunction(()=>window.testTrack.readyState==="ended");
  assert.deepEqual(errors,[]);
});
