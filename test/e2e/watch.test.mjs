import {test} from "node:test";
import assert from "node:assert/strict";
import {existsSync} from "node:fs";
import path from "node:path";
import {chromium,webkit} from "playwright-core";
import {findChromium} from "../lib/browser-e2e.mjs";
import {testWorker} from "../lib/worker.mjs";

for (const engine of [webkit,chromium]) test(engine.name()+" · film, captions, seek and one-word link",{timeout:45000},async t=>{
  const executablePath=engine===webkit ? process.env.WEBKIT_PATH || webkit.executablePath() : findChromium();
  if (!executablePath || !existsSync(executablePath)) return t.skip("Install "+engine.name());
  const server=process.env.WAKEWORDS_URL ? null : await testWorker();
  t.after(()=>server?.dispose());
  const origin=server ? (await server.ready).origin : new URL(process.env.WAKEWORDS_URL).origin;
  const browser=await engine.launch({executablePath,headless:true,args:engine===chromium?
    ["--renderer-process-limit=1","--num-raster-threads=1","--disable-gpu","--mute-audio"]:[]});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:390,height:568},isMobile:true,hasTouch:true});
  page.setDefaultTimeout(12000);
  const errors=[],requests=[];
  await page.addInitScript(()=>{
    Object.defineProperty(navigator,"mediaDevices",{value:{getUserMedia(){throw Error("Mic requested");}}});
  });
  await page.route("**/*",route=>{
    const r=route.request();
    if(r.method()==="POST") {errors.push(r.url());return route.abort();}
    requests.push(new URL(r.url()).pathname);
    return route.continue();
  });
  page.on("pageerror",e=>errors.push(e.message));
  const shot=async tag=>{
    if(process.env.WAKEWORDS_SCREENSHOTS) await page.screenshot({path:path.join(process.env.WAKEWORDS_SCREENSHOTS,engine.name()+"-film-"+tag+".png")});
  };
  await page.goto(origin+"/watch");
  const video=page.locator("video");
  await page.waitForSelector("figure button");
  assert.equal(await video.getAttribute("playsinline"),"");
  for(const [width,height] of [[390,568],[320,390],[568,320],[393,743]]) {
    await page.setViewportSize({width,height});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth && document.body.scrollHeight<=innerHeight+1),true,width+"x"+height);
    await shot(String(width));
  }
  assert.ok(!requests.some(p=>p.endsWith(".ikww")));
  if (!await video.evaluate(v=>v.canPlayType('video/mp4; codecs="avc1.64002a, mp4a.40.2"'))) {
    t.diagnostic("Host lacks H.264. Checking direct download.");
    return assert.equal(await page.getAttribute("[download]","href"),"/wakewords.mp4");
  }
  await video.evaluate(v=>{v.muted=true;v.textTracks[0].mode="showing";});
  if(engine===webkit)await page.tap("figure button"); else await page.keyboard.press("Space");
  await page.waitForFunction(()=>document.querySelector("video").currentTime>.15);
  const info=await video.evaluate(v=>[v.duration,v.videoWidth,v.videoHeight,v.controls]);
  assert.ok(info[0]>28 && info[0]<30);
  assert.deepEqual(info.slice(1),[1080,1350,true]);
  await video.evaluate(v=>{v.pause();v.currentTime=7.99;});
  await page.waitForFunction(()=>{
    const v=document.querySelector("video");
    return !v.seeking && v.textTracks[0].activeCues?.[0]?.text.includes("what time");
  });
  await shot("captions");
  await video.evaluate(v=>{v.currentTime=v.duration-.46;return v.play();});
  await page.waitForFunction(()=>document.querySelector("video").ended);
  await page.tap("a.play");
  await page.waitForSelector("#mic-btn:enabled");
  assert.equal(page.url(),origin+"/?test=mix&words=computer");
  assert.deepEqual(errors,[]);
});
