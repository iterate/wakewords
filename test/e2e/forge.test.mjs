/** Run the actual WebAssembly personal trainer. No device, account or paid transcription. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync } from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";
import { ROOT } from "../lib/shipped-path.mjs";
import { findChromium } from "../lib/browser-e2e.mjs";
import { startStaticServer } from "../lib/static-server.mjs";
import { fakeInput } from "../lib/fake-input.mjs";

test("Personal training works with both audio permissions off, resets on pause and closes the microphone", {timeout:135000}, async t => {
  const executablePath=findChromium();
  if (!executablePath || !existsSync(executablePath)) return t.skip("Install Chromium");
  const site = process.env.WAKEWORDS_URL;
  const server = site ? null : await startStaticServer(path.join(ROOT,"web/public"),0);
  const origin = site ? new URL(site).origin : "http://127.0.0.1:" + server.address().port;
  const browser=await chromium.launch({ executablePath, headless:true, args:["--renderer-process-limit=1","--num-raster-threads=1","--disable-gpu"] });
  try {
    const page = await browser.newPage({ viewport:{ width:375, height:812 },isMobile:true,hasTouch:true });
    const errors=[], aligns=[], clips=[];
    page.on("pageerror", e => errors.push(e.message));
    page.on("dialog", async d => { errors.push(d.message()); await d.dismiss(); });
    page.setDefaultTimeout(14000);
    await fakeInput(page);
    await page.route("**/*", route => {
      const req = route.request(), target = new URL(req.url()).pathname;
      if (target === "/api/owner/me") return route.fulfill({json:{speechTools:true}});
      if (req.method() === "GET") return route.continue();
      if (target === "/api/phrases") return route.fulfill({ status:503 });
      if (target === "/api/forge/align") {
        aligns.push(req.postDataBuffer().length);
        return route.fulfill({ json: { words: [{word:"computer",start:.1,end:1.1}] } });
      }
      if (target === "/api/models/computer/clips") {
        clips.push(req.postDataJSON());
        return route.fulfill({ json: {ok:true,id:"confirmed"} });
      }
      errors.push(target);
      return route.abort();
    });
    const tap = sel => page.locator(sel).tap();
    const sound = () => page.evaluate(() => { window.speak(); return window.finishedSpeaking; });
    const ended = () => page.evaluate(() => window.testTrack.readyState === "ended");
    const level = n => page.waitForFunction(n => document.querySelector("#hudLevel").innerText.endsWith(" " + n),n,{timeout:30000});
    await page.goto(origin + "/forge");
    assert.equal(await page.innerText('[data-word="Computer"]'),"Computer");
    assert.equal(await page.inputValue("#wordInput"),"Computer");
    await tap("#startForgeBtn");
    assert.equal(await page.innerText("#takePhrase"),"Computer");
    await tap("#recTakeBtn");
    await page.waitForSelector("#recTakeBtn.rec");
    await tap("#backNameBtn");
    assert.equal(await ended(),true);
    await tap("#startForgeBtn");
    for (let i=0;i<5;i++) {
      await tap("#recTakeBtn");
      await page.waitForSelector("#recTakeBtn.rec");
      await sound();
    }
    await page.waitForSelector("#stage-play:visible",{timeout:65000});
    assert.equal(await page.innerText("#mFnr"),"—");
    assert.match(await page.innerText("#mFpr"),/%$/);
    assert.match(await page.textContent("#trainFnr"),/^Training misses .*%$/);
    assert.match(await page.textContent("#trainFpr"),/^Calibration false wakes .*%$/);
    assert.equal(await page.isChecked("#alignVoice"),false);
    assert.equal(await page.isChecked("#shareCorrection"),false);
    await sound();
    await tap("#nayBtn");
    await level(2);
    assert.deepEqual([clips.length,aligns.length],[0,0]);
    assert.equal(await page.evaluate(()=>localStorage.getItem("iterate_ww_speaker_id")),null);
    await tap("#alignVoice");
    await sound();
    await tap("#nayBtn");
    await level(3);
    assert.ok(aligns.length > 0 && aligns.every(n => n>6400));
    assert.equal(clips.length,0);
    await tap("#alignVoice");
    const previous = aligns.length;
    await tap("#shareCorrection");
    await sound();
    await tap("#nayBtn");
    await level(4);
    assert.equal(aligns.length,previous);
    assert.equal(clips.length,1);
    assert.equal(clips[0].consent,"public-clip-and-label-cc0-1.0-v1");
    assert.equal(Buffer.from(clips[0].pcm16_b64,"base64").length,80000);
    await tap("#toggleMic");
    assert.equal(await ended(),true);
    assert.equal(await page.isChecked("#shareCorrection"),false);
    await tap("#toggleMic");
    await page.getByText("Pause mic",{exact:true}).waitFor();
    assert.equal(await ended(),false);
    await tap("#restartBtn");
    assert.equal(await ended(),true);
    assert.deepEqual(errors,[]);
  } finally {
    await browser.close();
    server?.close();
  }
});
