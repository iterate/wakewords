import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync } from "node:fs";
import path from "node:path";
import { chromium,webkit } from "playwright-core";
import { fakeInput } from "../lib/fake-input.mjs";
import { findChromium } from "../lib/browser-e2e.mjs";
import { testWorker } from "../lib/worker.mjs";

for(const engine of [webkit,chromium]) test(engine.name()+" · hold Space from the page, never in forms or consent", {timeout:40000},async t=>{
  const executablePath=engine===webkit ? process.env.WEBKIT_PATH || webkit.executablePath() : findChromium();
  if (!executablePath || !existsSync(executablePath)) return t.skip("Install "+engine.name());
  const mf=await testWorker();
  t.after(()=>mf.dispose());
  const root=(await mf.ready).origin;
  const browser=await engine.launch({executablePath,headless:true,args:engine===chromium?
    ["--renderer-process-limit=1","--num-raster-threads=1","--disable-gpu"]:[]});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1280,height:780},reducedMotion:"no-preference"});
  await fakeInput(page);
  page.setDefaultTimeout(6500);
  const errors=[];
  page.on("pageerror",err=>errors.push(err.message));
  const enabled=()=>page.evaluate(()=>window.testTrack.enabled);
  await page.goto(root+"/?test=1&words=computer,iterate");
  // Render the real oscillators offline as well as checking the live event
  // timing. No speakers or microphones are involved in this measurement.
  const tones=await page.evaluate(async()=>{
    const {soundSwitch}=await import("/js/character.js");
    const cues=soundSwitch(document.createElement("button"));
    const render=async fn=>{
      const ctx=new OfflineAudioContext(1,16000,32000);
      fn(ctx);
      const pcm=(await ctx.startRendering()).getChannelData(0);
      const peak=(start,end)=>Math.max(...pcm.slice(start*32,end*32).map(Math.abs));
      return [peak(0,6),peak(7,48),peak(65,120),peak(250,500)];
    };
    return [await render(cues.ready),await render(cues.wake)];
  });
  for(const [start,low,high,tail] of tones) {
    assert.equal(start,0);
    assert.ok(low>.025 && high>.025 && Math.max(low,high)<.09);
    assert.equal(tail,0);
  }
  assert.ok(tones[1][1]>tones[0][1]);
  await page.click("#mic-btn:enabled");
  await page.getByRole("button",{name:"Hold Space to talk"}).waitFor();
  await page.click("#skip");
  assert.equal(await enabled(),false);
  const key=page.locator("#talk kbd");
  const animation=()=>key.evaluate(k=>getComputedStyle(k).animationName);
  assert.equal(await animation(),"press-space");
  assert.equal(await key.evaluate(k=>getComputedStyle(k).animationIterationCount),"2");
  assert.equal(await key.evaluate(k=>getComputedStyle(k).animationDelay),"2.1s");
  const snap=async tag=>{
    if(process.env.WAKEWORDS_SCREENSHOTS) await page.screenshot({path:path.join(
      process.env.WAKEWORDS_SCREENSHOTS,engine.name()+"-space-"+tag+".png")});
  };
  await snap("ready");
  await page.click("#contribute");
  await page.keyboard.down("Space");
  assert.equal(await enabled(),false);
  await page.keyboard.up("Space");
  await page.click("#keep");
  await page.evaluate(()=>{
    const editor=document.createElement("textarea");
    document.body.append(editor);
    editor.focus({preventScroll:true});
  });
  await page.keyboard.type("one two");
  assert.equal(await page.evaluate(()=>document.activeElement.value),"one two");
  assert.equal(await enabled(),false);
  await page.evaluate(()=>document.activeElement.remove());
  await page.click("#cue");
  assert.notEqual(await page.evaluate(()=>document.activeElement?.id),"talk");
  const y=await page.evaluate(()=>scrollY);
  await page.keyboard.down("Space");
  await page.keyboard.down("Space");
  assert.equal(await enabled(),true);
  await page.waitForSelector('#talk[aria-pressed="true"]');
  await snap("recording");
  await page.evaluate(()=>{ window.speak(); return window.finishedSpeaking; });
  await page.keyboard.up("Space");
  assert.equal(await enabled(),false);
  assert.equal(await page.evaluate(()=>scrollY),y);
  await page.waitForSelector("#correct");
  await page.click("#correct");
  await page.waitForSelector("#talk");
  await page.emulateMedia({reducedMotion:"reduce"});
  assert.equal(await animation(),"none");
  await page.keyboard.down("Space");
  assert.equal(await enabled(),true);
  await page.evaluate(()=>window.dispatchEvent(new Event("blur")));
  assert.equal(await enabled(),false);
  await page.keyboard.up("Space");
  await page.click("#mic-btn");
  assert.equal(await page.evaluate(()=>window.testTrack.readyState),"ended");
  assert.deepEqual(errors,[]);
});
