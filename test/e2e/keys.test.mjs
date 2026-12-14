import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync } from "node:fs";
import path from "node:path";
import { chromium,webkit } from "playwright-core";
import { fakeInput } from "../lib/fake-input.mjs";
import { findChromium } from "../lib/browser-e2e.mjs";
import { testWorker } from "../lib/worker.mjs";
import { endings } from "../../web/public/js/phrases.js";

for(const engine of [webkit,chromium]) test(engine.name()+" · Space toggles mute once, respects focused controls and keeps the current phrase", {timeout:40000},async t=>{
  const executablePath=engine===webkit ? process.env.WEBKIT_PATH || webkit.executablePath() : findChromium();
  if (!executablePath || !existsSync(executablePath)) return t.skip("Install "+engine.name());
  const mf=await testWorker();
  t.after(()=>mf.dispose());
  const root=(await mf.ready).origin;
  const browser=await engine.launch({executablePath,headless:true,args:engine===chromium?
    ["--renderer-process-limit=1","--num-raster-threads=1","--disable-gpu"]:[]});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1280,height:780},reducedMotion:"no-preference"});
  await fakeInput(page,{checked:true});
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
  await page.waitForSelector("#mic-btn:enabled");
  assert.equal(await page.innerText("#mic-label"),"Turn on mic");
  const hint=async (selector,key)=>{
    const target=page.locator(selector);
    assert.equal(await target.getAttribute("aria-keyshortcuts"),key);
    assert.ok(await target.evaluate(el=>{
      const style=getComputedStyle(el,"::after");
      return style.display!=="none" && style.content!=="none";
    }));
  };
  assert.ok(await page.isVisible("#keyboard-help"));
  assert.equal(await page.innerText("#keyboard-help"),"Shortcuts");
  assert.equal(await page.getAttribute("#mic-btn","aria-keyshortcuts"),"Enter");
  await page.keyboard.press("Enter");
  await page.waitForSelector("#live.on");
  const snap=async tag=>{
    if(process.env.WAKEWORDS_SCREENSHOTS) await page.screenshot({path:path.join(
      process.env.WAKEWORDS_SCREENSHOTS,engine.name()+"-space-"+tag+".png")});
  };
  assert.equal(await enabled(),true);
  assert.equal(await page.getAttribute("#mute","aria-keyshortcuts"),"Space");
  const animation=()=>page.locator("#face .sprite").evaluate(el=>getComputedStyle(el).animationName);
  assert.match(await animation(),/nap/);
  await snap("ready");
  const y=await page.evaluate(()=>scrollY);
  await page.keyboard.down("Space");
  assert.equal(await enabled(),false);
  await page.keyboard.down("Space");
  await page.keyboard.up("Space");
  assert.equal(await enabled(),false);
  assert.equal(await page.evaluate(()=>scrollY),y);
  assert.equal(await page.getAttribute("#face","data-pose"),"sleep");
  assert.equal(await page.innerText("#mute-label"),"Unmute");
  await snap("muted");
  await page.evaluate(()=>{
    const editor=document.createElement("textarea");
    document.body.append(editor);
    editor.focus({preventScroll:true});
  });
  await page.keyboard.type("one two");
  assert.equal(await page.evaluate(()=>document.activeElement.value),"one two");
  assert.equal(await enabled(),false);
  await page.evaluate(()=>document.activeElement.remove());
  await page.locator("#sound").focus();
  await page.keyboard.press("Space");
  assert.equal(await page.getAttribute("#sound","aria-pressed"),"false");
  assert.equal(await enabled(),false);
  await page.locator("#mute").focus();
  await page.keyboard.press("Space");
  assert.equal(await enabled(),true);
  await page.waitForSelector("#live.on");
  await page.click("#cue");
  await page.waitForSelector('#face[data-pose="sleep"]');
  assert.equal(await enabled(),true,"taking a nap is visual only");
  await page.evaluate(()=>{ window.speak(); });
  await page.waitForSelector('#face[data-pose="heard"]');
  await page.waitForSelector("#correct");
  await page.evaluate(()=>window.finishedSpeaking);
  await snap("hit");
  for(const [control,key] of [["#correct","J"],["#incorrect","K"],["#mute","Space"],["#mic-btn","T"]])
    await hint(control,key);
  assert.equal(await page.evaluate(()=>window.tones.length),0);
  await page.keyboard.press("Space");
  assert.equal(await enabled(),false);
  await page.click("#correct");
  assert.equal(await page.innerText("#cue"),"Say “Iterate”");
  assert.equal(await enabled(),false,"a rating must not unmute the mic");
  await page.emulateMedia({reducedMotion:"reduce"});
  assert.equal(await animation(),"none");
  await page.keyboard.press("Space");
  assert.equal(await enabled(),true);
  assert.equal(await animation(),"none");
  await page.click("#mic-btn");
  assert.equal(await page.evaluate(()=>window.testTrack.readyState),"ended");
  await page.goto(root+"/?test=endings&words=iterate");
  await page.waitForSelector("#mic-btn:enabled");
  assert.match(await page.innerText("#intro"),/4 short lines/);
  await page.click("#share");
  assert.equal(await page.evaluate(()=>window.shared),root+"/?test=endings&words=iterate");
  await page.click("#mic-btn");
  await page.waitForSelector("#live.on");
  const speak=()=>page.evaluate(()=>{window.speak(true);return window.finishedSpeaking;});
  assert.equal(await page.innerText("#cue"),"Say “Iterate.”");
  await speak();
  await page.waitForSelector("#judge");
  assert.equal(await page.innerText("#cue"),"Say “Iterate.”");
  await page.keyboard.press("K");
  await page.waitForFunction(()=>document.querySelector("#cue").textContent==="Say “Iterates.”");
  assert.equal(await page.innerText("#cue"),"Say “Iterates.”");
  await speak();
  await page.waitForSelector("#judge");
  const feedback=page.waitForResponse(r=>r.url().includes("/api/events/") && r.request().postDataJSON().label==="tn");
  await page.keyboard.press("J");
  const response=await feedback;
  assert.equal(response.status(),200);
  const {phrase,source,label}=response.request().postDataJSON();
  assert.deepEqual([phrase,source,label],[endings[1].id,"quick","tn"]);
  assert.equal(await page.innerText("#cue"),"Say “Iterated.”");
  await speak();
  await page.waitForSelector("#judge");
  await page.keyboard.press("J");
  await page.waitForFunction(()=>document.querySelector("#cue").textContent==="Say “Iterate, stop.”");
  await page.click("#mic-btn");
  await page.goto(root+"/?test=mix&words=iterate&phrase="+phrase);
  await page.click("#mic-btn:enabled");
  await page.waitForSelector("#live.on");
  assert.equal(await page.innerText("#cue"),"Say “Iterates.”");
  assert.equal(await page.isVisible("#progress"),false);
  await page.click("#mic-btn");
  assert.deepEqual(errors,[]);
});
