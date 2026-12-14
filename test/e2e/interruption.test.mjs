import {test} from "node:test";
import assert from "node:assert/strict";
import {existsSync} from "node:fs";
import {webkit,chromium} from "playwright-core";
import {findChromium} from "../lib/browser-e2e.mjs";
import {testWorker} from "../lib/worker.mjs";
import {fakeInput} from "../lib/fake-input.mjs";
import {decodeStored} from "../../web/recordings.ts";

for (const engine of [webkit,chromium]) test(engine.name()+" · switching apps pauses the game and resumes the same line",{timeout:55000},async t=>{
  const executablePath=engine===webkit ? process.env.WEBKIT_PATH || webkit.executablePath() : findChromium();
  if (!executablePath || !existsSync(executablePath)) return t.skip("Install "+engine.name());
  const server=await testWorker();
  t.after(()=>server.dispose());
  const origin=(await server.ready).origin;
  const browser=await engine.launch({executablePath,headless:true,args:engine===webkit?[]:
    ["--renderer-process-limit=1","--num-raster-threads=1","--disable-gpu","--mute-audio"]});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:390,height:730},hasTouch:true,isMobile:true});
  await fakeInput(page,{checked:true});
  page.setDefaultTimeout(6600);
  const visible=selector=>page.waitForSelector(selector);
  const issues=[],uploads=[];
  page.on("pageerror",e=>issues.push(e.message));
  page.on("request",r=>{if (r.url().endsWith("/api/recordings")) uploads.push(r.url());});
  const goodbyes=()=>page.evaluate(()=>window.replies.filter(r=>Math.abs(r.duration-5903/16000)<.00001).map(r=>r.track));
  const pause=async ended=>{
    const prior=await goodbyes();
    const before=uploads.length;
    await page.evaluate(ended=>{
      window.oldTrack=window.testTrack;
      if (ended) window.oldTrack.dispatchEvent(new Event("ended"));
      Object.defineProperty(document,"hidden",{configurable:true,value:true});
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event("pagehide"));
      delete document.hidden;
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event("pageshow"));
    },ended);
    await visible("#paused-title");
    assert.equal(await page.innerText("#mic-label"),"Resume");
    assert.equal(await page.locator("#notice").textContent(),"");
    assert.equal(await page.isVisible("#film-entry"),false);
    assert.equal(await page.evaluate(()=>window.testTrack===window.oldTrack && window.oldTrack.readyState==="ended"),true);
    assert.deepEqual(await goodbyes(),prior,"Backgrounding does not end the game");
    assert.equal(uploads.length,before,"Interrupting cannot send the partial recording");
  };
  const layout=async tag=>{
    const rows=await page.evaluate(()=>{
      const selectors=["#face","#paused-title","#mic-btn","#end-pause","#local-take","#play-local"];
      return selectors.map(sel=>[sel,document.querySelector(sel).getBoundingClientRect()])
        .filter(([,r])=>r.height).map(([sel,r])=>[sel,r.top,r.bottom,r.left,r.right]);
    });
    if (process.env.WAKEWORDS_SCREENSHOTS) await page.screenshot({path:process.env.WAKEWORDS_SCREENSHOTS+"/"+engine.name()+"-"+tag+".png",animations:"disabled"});
    let last=0;
    for (const [,top,bottom,left,right] of rows) {
      assert.ok(top>=last-1 && left>=-1 && right<=page.viewportSize().width+1,JSON.stringify(rows));
      last=bottom;
    }
    assert.ok(rows.find(([id])=>id==="#mic-btn")[2]<=page.viewportSize().height);
  };
  const resume=async line=>{
    await page.tap("#mic-btn");
    await visible("#live.on");
    assert.equal(await page.innerText("#cue"),line);
    assert.equal(await page.getAttribute("#share-rounds","aria-checked"),"false");
    assert.equal(await page.evaluate(()=>window.testTrack!==window.oldTrack && window.testTrack.enabled),true);
    assert.equal(await page.isVisible("#paused-title"),false);
  };
  try {
    await page.goto(origin+"/?test=mix&words=computer");
    await page.tap("#mic-btn:enabled");
    await visible("#live.on");
    const cue=await page.innerText("#cue");
    assert.match(cue,/^Say “.+”$/);
    assert.equal(await page.locator("#cue .wake").count(),1);
    await page.tap("#share-rounds");
    await page.tap("#allow-rounds");
    await page.waitForTimeout(750);
    await page.evaluate(()=>{window.speak();return window.finishedSpeaking;});
    await page.tap("#correct");
    await page.waitForFunction(prev=>document.querySelector("#cue").textContent!==prev,cue);
    const next=await page.innerText("#cue");
    assert.match(next,/^Say “.+”$/);
    await page.waitForTimeout(450);
    assert.equal(uploads.length,1,"One approved, rated line was sent");
    await pause(false);
    assert.equal(await page.isVisible("#local-take"),false);
    assert.equal(await page.isVisible("#play-local"),false);
    await layout("interrupt");
    await page.setViewportSize({width:320,height:490});
    await layout("interrupt-short");
    await resume(next);
    await page.waitForTimeout(750);
    await pause(true);
    await resume(next);
    await page.waitForTimeout(750);
    await page.evaluate(()=>{window.speak();return window.finishedSpeaking;});
    await page.tap("#correct");
    await page.waitForTimeout(500);
    await page.tap("#mic-btn");
    assert.deepEqual(await goodbyes(),["ended"],"Tap Stop to hear one Bye after the track ends");
    await page.tap("#contribute");
    const uploaded=page.waitForResponse(r=>r.url().endsWith("/api/recordings"));
    await page.tap("#give");
    const response=await uploaded;
    assert.equal(response.status(),200);
    assert.equal(uploads.length,2);
    const {receipt}=await response.json();
    const bucket=await server.getR2Bucket("SESSIONS_R2");
    const rec=decodeStored(new Uint8Array(await (await bucket.get("private-recordings/v2/"+receipt+".iwr")).arrayBuffer()));
    assert.equal(rec.events.find(e=>e.type==="prompt.shown").index,0);
    await page.tap("#play-intro");
    await page.tap("#skip-film");
    await page.tap("#mic-btn:enabled");
    await visible("#live.on");
    uploads.length=0;
    await pause(false);
    await page.tap("#end-pause");
    assert.deepEqual(await goodbyes(),["ended","ended"],"Ending a paused session says Bye");
    await visible("#film-entry");
    assert.equal(await page.isVisible("#mic-btn"),false);
    assert.equal(await page.evaluate(()=>document.activeElement.id),"play-intro");
    assert.equal(await page.isVisible("#paused-title"),false);
    assert.deepEqual(issues,[]);
  } catch (error) {
    t.diagnostic(JSON.stringify([await page.innerText("body"),issues,uploads]).slice(0,550));
    throw error;
  }
});
