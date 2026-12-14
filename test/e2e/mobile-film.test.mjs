import {test} from "node:test";
import assert from "node:assert/strict";
import {existsSync} from "node:fs";
import path from "node:path";
import {chromium,webkit} from "playwright-core";
import {findChromium} from "../lib/browser-e2e.mjs";
import {testWorker} from "../lib/worker.mjs";

for (const engine of [webkit,chromium]) test(engine.name()+" · mobile film starts independently, retries, handles sound restrictions and ignores late loads",{timeout:60000},async t=>{
  const executablePath=engine===webkit ? process.env.WEBKIT_PATH || webkit.executablePath() : findChromium();
  if (!executablePath || !existsSync(executablePath)) return t.skip("Install "+engine.name());
  const server=process.env.WAKEWORDS_URL ? null : await testWorker();
  t.after(()=>server?.dispose());
  const origin=server ? (await server.ready).origin : new URL(process.env.WAKEWORDS_URL).origin;
  const browser=await engine.launch({executablePath,headless:true,args:engine===chromium?
    ["--renderer-process-limit=1","--num-raster-threads=1","--disable-gpu","--mute-audio"]:[]});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:375,height:570},isMobile:true,hasTouch:true,
    userAgent:engine===webkit ? "Mozilla/5.0 (Linux; Android 14) AppleWebKit/605.1.15 Mobile/15E148 TwitterAndroid" :
      "Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Mobile Safari/537.36 TwitterAndroid"});
  page.setDefaultTimeout(10000);
  const shot=async name=>{
    if (process.env.WAKEWORDS_SCREENSHOTS) await page.screenshot({path:path.join(process.env.WAKEWORDS_SCREENSHOTS,engine.name()+"-tap-"+name+".png")});
  };
  const problems=[],trace=[];
  page.on("pageerror",e=>problems.push(e.message));
  let blockApp=true, offline=true, failStream=false, gate;
  await page.route("**/*",async route=>{
    const req=route.request(), url=new URL(req.url());
    if (url.pathname.startsWith("/film/") || url.pathname.endsWith(".mp4")) {
      trace.push([url.pathname+url.search,req.resourceType(),offline,blockApp,failStream]);
    }
    if(req.method()==="POST") { problems.push(url.pathname); return route.abort(); }
    if(blockApp && url.pathname==="/js/wake.js") return route.abort();
    if(offline && blockApp && url.pathname==="/film/draw.js") return route.abort();
    if(url.pathname==="/inline.mp4") {
      if(offline || (failStream && !url.searchParams.has("complete"))) return route.fulfill({status:503,body:"Unavailable"});
      await gate;
    }
    return route.continue();
  });
  await page.addInitScript(()=>{
    const capture=location.search==="?mock-mic" ? {getUserMedia:()=>{
      window.requested=true;
      return new Promise(()=>{});
    }} : {};
    Object.defineProperty(navigator,"mediaDevices",{value:capture});
    const play=HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play=function() {
      if (window.blockAudio && !this.muted) return Promise.reject(new DOMException("Needs a gesture","NotAllowedError"));
      return play.call(this);
    };
  });
  await page.goto(origin+"/");
  const movie=page.locator("#home-film");
  if (!await movie.evaluate(v=>v.canPlayType("video/mp4"))) return t.skip("Needs MP4 playback");
  await page.tap("#film-entry");
  await page.waitForSelector("#film-error:visible");
  await shot("recovery");
  assert.equal(await page.getAttribute("#film-error a","href"),"/inline.mp4?v=19");
  offline=false;
  let release;
  gate=new Promise(r=>release=r);
  await page.tap("#film-retry");
  await page.waitForSelector("#film-wait:visible");
  assert.ok(!await page.isVisible("#pause-film"));
  await page.tap("#film-wait");
  await shot("slow");
  release();
  const playing=()=>page.waitForFunction(()=>{
    const v=document.querySelector("#home-film");
    return !v.paused && v.currentTime>.15 && v.videoWidth===1080 && !document.querySelector("#pause-film").hidden;
  });
  await playing();
  assert.ok(await movie.evaluate(v=>!v.muted && v.playsInline && v.videoHeight===1350));
  await shot("playing");
  assert.equal(page.url(),origin+"/");
  await page.keyboard.press("Escape");
  await page.waitForSelector("#film-entry:visible");
  blockApp=false;
  failStream=true;
  await page.reload();
  await page.tap("#film-entry");
  await playing();
  assert.deepEqual(await movie.evaluate(v=>[v.currentSrc.split(":")[0],v.muted]),["blob",false]);
  await page.keyboard.press("Escape");
  assert.ok(await movie.evaluate(v=>!v.src.startsWith("blob:") && v.paused));
  failStream=false;
  await page.reload();
  await page.evaluate(()=>window.blockAudio=true);
  const pill=await page.locator("#play-intro").boundingBox();
  await page.touchscreen.tap(pill.x+pill.width/2,pill.y+pill.height/2);
  await playing();
  await page.waitForSelector("#film-unmute:visible");
  assert.ok(await movie.evaluate(v=>v.muted));
  await shot("muted");
  await page.evaluate(()=>window.blockAudio=false);
  await page.tap("#film-unmute");
  await playing();
  assert.ok(await movie.evaluate(v=>!v.muted));
  await page.keyboard.press("Escape");
  // The media request starts in the background as soon as the page opens.
  gate=new Promise(r=>release=r);
  await page.reload({waitUntil:"domcontentloaded"});
  await page.tap("#film-entry");
  await page.waitForSelector("#film-wait:visible");
  await page.keyboard.press("Escape");
  release();
  await page.waitForSelector("#film-entry:visible");
  await page.waitForLoadState("networkidle");
  assert.ok(await movie.evaluate(v=>v.paused && v.hidden && !v.currentTime));
  // In-app viewers without a working media decoder can still play the
  // original mix and illustration. Nothing needs microphone permission.
  offline=true;
  await page.reload();
  await page.tap("#film-entry");
  await page.waitForSelector("#motion-film:visible").catch(async err=>{
    await shot("failed-fallback");
    t.diagnostic(JSON.stringify({trace,problems,video:await movie.evaluate(v=>({
      error:v.error?.code,state:v.readyState,paused:v.paused,at:v.currentTime,hidden:v.hidden,
      status:document.getElementById("film-error").innerText,
      waiting:!document.getElementById("film-wait").hidden,
    }))}));
    throw err;
  });
  assert.ok(!await page.isVisible("#film-error"));
  await page.keyboard.press("Escape");
  offline=false;
  // Starting training while the range-free fallback is in flight must
  // cancel it before asking for the microphone, even on a slow network.
  failStream=true;
  gate=new Promise(r=>release=r);
  await page.evaluate(()=>sessionStorage.setItem("wake.intro.seen","yes"));
  await page.goto(origin+"/?mock-mic");
  await page.waitForSelector("#play-intro:enabled");
  const requested=page.waitForRequest(req=>req.url().includes("inline.mp4?complete"));
  await page.tap("#film-entry");
  await requested;
  await page.keyboard.press("k");
  await page.waitForSelector(".setup #preflight");
  assert.ok(!await page.evaluate(()=>window.requested));
  await page.tap("#mic-btn");
  await page.waitForFunction(()=>window.requested);
  release();
  await page.waitForLoadState("networkidle");
  assert.ok(await movie.evaluate(v=>v.paused && v.hidden && !v.src.startsWith("blob:")));
  assert.deepEqual(problems,[]);
});
