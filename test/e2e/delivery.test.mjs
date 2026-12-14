import {test} from "node:test";
import assert from "node:assert/strict";
import {existsSync} from "node:fs";
import {chromium,webkit} from "playwright-core";
import {testWorker} from "../lib/worker.mjs";
import {findChromium} from "../lib/browser-e2e.mjs";
import {turnInput} from "../lib/turn-input.mjs";

for (const engine of [webkit,chromium]) test(engine.name()+" · upload confirmation follows the receipt, never review or the vote",{timeout:30000},async t=>{
  const executablePath=engine===webkit ? process.env.WEBKIT_PATH || webkit.executablePath() : findChromium();
  if (!executablePath || !existsSync(executablePath)) return t.skip("Install "+engine.name());
  const worker=await testWorker();
  t.after(()=>worker.dispose());
  const root=(await worker.ready).origin;
  const browser=await engine.launch({executablePath,headless:true,args:engine===chromium?
    ["--mute-audio","--disable-gpu","--num-raster-threads=1","--renderer-process-limit=1"]:[]});
  t.after(()=>browser.close());
  const page=await browser.newPage({hasTouch:true,isMobile:true,viewport:{width:360,height:598}});
  page.setDefaultTimeout(4800);
  await turnInput(page,{checked:true});
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  let deliver, finish, sent=0;
  const last=new Promise(r=>finish=r);
  const gate=new Promise(r=>deliver=r);
  await page.route("**/api/recordings",async route=>{
    if (++sent===1) {
      await gate;
      return route.fulfill({json:{receipt:"a".repeat(64)}});
    }
    if (sent===2) return route.fulfill({status:503,body:"offline"});
    if (sent===4) { await last; return route.fulfill({json:{receipt:"c".repeat(64)}}); }
    return route.fulfill({json:{receipt:"b".repeat(64)}});
  });
  await page.route("**/api/contribution-status",route=>route.fulfill({json:{state:"complete",shared:0,reviewing:1}}));
  const status=page.locator("#save-status");
  const rate=async()=>{
    // The audio clock is simulated. Separate gestures in real time so
    // Chromium doesn't turn two different lines into a double tap.
    await page.evaluate(()=>window.readLine());
    await page.waitForTimeout(390);
    await page.tap("#incorrect");
  };
  await page.goto(root+"/?test=mix&words=iterate");
  await page.tap("#mic-btn:enabled");
  await page.waitForFunction(()=>!!window.feed);
  await page.evaluate(()=>window.gap(600));
  assert.equal(await page.isVisible("#judge"),false);
  assert.match(await page.innerText("#rule"),/Name first/);
  await page.tap("#share-rounds");
  await page.tap("#allow-rounds");
  await rate();
  await status.filter({hasText:"Uploading…"}).waitFor();
  const hasSpinner=el=>el.evaluate(node=>getComputedStyle(node,"::before").content==='""');
  assert.ok(await hasSpinner(status));
  assert.equal(await status.locator("i").count(),0);
  assert.match(await page.innerText("#rule"),/Name last/);
  assert.equal(await page.getAttribute("#share-rounds","aria-checked"),"true");
  deliver();
  await status.filter({hasText:"1 line uploaded"}).waitFor();
  assert.equal(await status.locator("i").innerText(),"+1");
  assert.ok(!await hasSpinner(status));
  await page.locator("#points b").filter({hasText:"1"}).waitFor();
  assert.doesNotMatch(await page.innerText("body"),/saved for review|check clip status/i);
  await rate();
  await status.filter({hasText:"unconfirmed"}).waitFor();
  assert.equal(await status.locator("i").count(),0);
  assert.equal(await page.locator("#points b").innerText(),"1");
  await rate();
  await status.filter({hasText:"2 uploaded"}).waitFor();
  assert.equal(await status.locator("i").innerText(),"+1");
  assert.ok(!await hasSpinner(status));
  // Stopping the microphone must neither end the upload nor point the
  // visitor at another page while following that link would cancel it.
  const fourth=page.waitForRequest(r=>r.url().endsWith("/api/recordings"));
  await rate();
  await status.filter({hasText:"Uploading…"}).waitFor();
  await fourth;
  await page.tap("#mic-btn");
  assert.equal(await page.isVisible("#contribute"),false);
  assert.equal(await page.evaluate(()=>window.testTrack.readyState),"ended");
  const after=page.locator("#last-upload");
  assert.match(await after.innerText(),/Uploading 1 line.*Keep this tab open/);
  assert.equal(await after.getAttribute("href"),null);
  assert.ok(await hasSpinner(after));
  finish();
  await after.filter({hasText:/3 uploaded.*1 unconfirmed/}).waitFor();
  assert.equal(await after.getAttribute("href"),"/studio#sessions");
  assert.ok(!await hasSpinner(after));
  assert.equal(sent,4);
  assert.deepEqual(errors,[]);
});
