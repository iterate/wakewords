import {waitForFilmTime} from "../lib/film.mjs";
import {test} from "node:test";
import assert from "node:assert/strict";
import {existsSync} from "node:fs";
import path from "node:path";
import {chromium,webkit} from "playwright-core";
import {findChromium} from "../lib/browser-e2e.mjs";
import {testWorker} from "../lib/worker.mjs";

for(const engine of [webkit,chromium]) test(engine.name()+" · iPhone plays every scene and audio with all MP4 requests blocked",{timeout:45000},async t=>{
  const executablePath=engine===webkit ? process.env.WEBKIT_PATH || webkit.executablePath() : findChromium();
  if (!executablePath || !existsSync(executablePath)) return t.skip("Install "+engine.name());
  const server=process.env.WAKEWORDS_URL ? null : await testWorker();
  t.after(()=>server?.dispose());
  const origin=server ? (await server.ready).origin : new URL(process.env.WAKEWORDS_URL).origin;
  const browser=await engine.launch({executablePath,headless:true,args:engine===chromium?
    ["--renderer-process-limit=1","--num-raster-threads=1","--disable-gpu","--mute-audio"]:[]});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:402,height:812},deviceScaleFactor:3,isMobile:true,hasTouch:true,
    userAgent:"Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1"});
  const errors=[],requests=[];
  let blockArt=false,gate,allow,loadApp;
  const app=new Promise(resolve=>{loadApp=resolve;});
  t.after(()=>loadApp());
  page.on("pageerror",e=>errors.push(e.message));
  await page.route("**/*",async route=>{
    const r=route.request(),file=new URL(r.url()).pathname;
    if (file.endsWith(".mp4")) t.diagnostic([file,r.resourceType(),r.headers().range,r.headers().purpose,r.headers()["sec-fetch-dest"],requests.slice(-3)].join(" / "));
    requests.push(file);
    if (file==="/js/wake.js") await app;
    if (file==="/film/draw.js" && blockArt) return route.abort();
    if (file==="/film/score.mp3" && gate) await gate;
    if(file.endsWith(".mp4") || r.method()==="POST") {errors.push(file);return route.abort();}
    return route.continue();
  });
  await page.addInitScript(()=>{
    Object.defineProperty(navigator,"mediaDevices",{value:{getUserMedia(){
      window.micRequest=true;
      return new Promise(()=>{});
    }}});
    const AC=window.AudioContext || window.webkitAudioContext;
    window.AudioContext=class extends AC {
      constructor(...args) {
        super(...args);
        window.testAudio=this;
        window.audioLog=[["create",this.state]];
        this.addEventListener("statechange",()=>window.audioLog.push(["change",this.state]));
      }
      resume() {
        window.audioLog.push(["resume",this.state]);
        return super.resume().then(()=>window.audioLog.push(["resumed",this.state]));
      }
      close() {
        window.audioLog.push(["close",this.state]);
        return super.close().then(()=>window.audioLog.push(["closed",this.state]),
          err=>window.audioLog.push(["error",this.state,err.name]));
      }
      createBufferSource(){
        const s=super.createBufferSource(),begin=s.start.bind(s);
        s.start=(...args)=>{
          window.mixSeconds=s.buffer?.duration;
          window.offset=args[1];
          begin(...args);
        };
        return s;
      }
    };
  });
  page.setDefaultTimeout(10000);
  const shot=async tag=>{
    if (process.env.WAKEWORDS_SCREENSHOTS) await page.screenshot({path:path.join(process.env.WAKEWORDS_SCREENSHOTS,engine.name()+"-art-"+tag+".png")});
  };
  // The first tap on a slow phone must still work with no detector
  // runtime, no microphone and every native video request blocked.
  await page.goto(origin+"/",{waitUntil:"commit"});
  await page.waitForFunction(()=>!!document.querySelector("#film-entry .asleep"));
  assert.ok(await page.isEnabled("#play-intro"));
  const assets=["/film/score.mp3","/film/desk.webp","/film/draw.js"];
  for (let i=0;i<100 && !assets.every(p=>requests.includes(p));i++) await page.waitForTimeout(30);
  assert.ok(assets.every(p=>requests.includes(p)),"Preload the iPhone version on arrival");
  assert.equal(await page.evaluate(()=>Boolean(window.testAudio || window.micRequest)),false);
  await page.tap("#play-intro");
  await page.waitForSelector("#motion-film:visible");
  assert.ok(await page.locator("#motion-film").evaluate(c=>c.width>=innerWidth*devicePixelRatio &&
    c.width<=1440 && c.height===5*c.width/4));
  await page.waitForFunction(()=>Math.abs(window.mixSeconds-51.5)<.12);
  await waitForFilmTime(page,.3);
  for (const name of assets) assert.equal(requests.filter(p=>p===name).length,1,name+" fetched once");
  const active=()=>page.evaluate(async()=>{
    const film=(await import(document.querySelector(`link[rel=modulepreload][href^="/js/intro.js"]`).href)).playback();
    return [film.currentTime,film.paused,film.silent];
  });
  assert.deepEqual((await active()).slice(1),[false,false]);
  assert.ok(requests.includes("/js/wake.js"));
  assert.deepEqual(requests.filter(p=>p.startsWith("/film/hero-") || p==="/film-hero.webp"),
    ["/film/hero-1200.webp"]);
  assert.ok(await page.isEnabled("#mic-btn"));
  loadApp();
  await page.waitForSelector("#word-grid .word-name",{state:"attached"});
  assert.equal(await page.isVisible("#bench"),false);
  assert.deepEqual((await active()).slice(1),[false,false]);
  await page.tap("#pause-film");
  await page.waitForSelector("#motion-position:visible");
  assert.equal((await active())[1],true);
  // A paused shot should show the word and mascot unobstructed.
  // A viewport resize can settle between two Playwright calls. Measure the
  // play icon and seek bar in one layout pass at each requested size.
  async function checkTransport(button,slider,sizes) {
    for (const [width,height] of sizes) {
      await page.setViewportSize({width,height});
      await page.waitForFunction(w=>innerWidth===w,width);
      const offsets=await page.evaluate(([button,slider])=>{
        const el=document.querySelector(button), badge=el.querySelector("span");
        const box=el.getBoundingClientRect(), track=document.querySelector(slider).getBoundingClientRect();
        const css=getComputedStyle(badge || el,badge ? null : "::after");
        const right=box.left+parseFloat(css.left)+parseFloat(css.width);
        const center=box.bottom-parseFloat(css.bottom)-parseFloat(css.height)/2;
        return {gap:track.x-right,dy:center-track.y-track.height/2};
      },[button,slider]);
      assert.ok(offsets.gap>=0 && Math.abs(offsets.dy)<2,`${button} at ${width}×${height} ${JSON.stringify(offsets)}`);
    }
  }
  // While a finger is down, the full-size pause target must stay fixed
  // relative to the slider. Only its play icon can give press feedback.
  await page.mouse.move(201,350);
  await page.mouse.down();
  try {
    await page.locator("#pause-film").evaluate(n=>n.getAnimations().forEach(a=>a.finish()));
    assert.equal(await page.locator("#pause-film").evaluate(n=>getComputedStyle(n).transform),"none");
  } finally {
    await page.mouse.move(1,1);
    await page.mouse.up();
  }
  await checkTransport("#pause-film","#motion-position",[[320,390],[690,350],[402,812]]);
  // Seek into the game without a separate recording or another request.
  assert.ok(!requests.includes("/film/screen.webp"));
  await page.locator("#motion-position").evaluate(n=>{ n.value=36.8; n.dispatchEvent(new Event("input")); });
  await page.tap("#pause-film");
  await page.waitForFunction(()=>window.offset>=36.8);
  await waitForFilmTime(page,37.0);
  assert.ok(!requests.includes("/film/screen.webp"));
  assert.ok(await page.isVisible("#motion-film"));
  await page.tap("#pause-film");
  await page.waitForSelector("#motion-position:visible");
  // The phone renderer must show the name that is being said. Catch bad
  // indices even in the fast roll between the names and the explanation.
  await page.evaluate(()=>{
    const draw=CanvasRenderingContext2D.prototype.fillText;
    window.painted=[];
    CanvasRenderingContext2D.prototype.fillText=function(text,...args) {
      window.painted.push(text);
      return draw.call(this,text,...args);
    };
  });
  const names=new Map([[3.55,"Computer?"],[6.46,"Pibler!"],[7.37,"Itty?"],[8.58,"Jeeves."],
    [9.84,"Garple?"],[11.96,"Bifbof!"],[24.83,"Siri"],[25.88,"Alexa"]]);
  const trio=new Map([[27.72,["Jeeves"]],[28.01,["Jeeves","Iterate"]],[29.49,["Jeeves","Iterate","Computer"]]]);
  const cues=new Map([[15.6,"you"],[21.78,"lots of voices."],[32.69,"it works."],[37.92,"what time is it?”"],[39.5,"Yes?"],[42.1,"Upload recordings"],[40.6,"Was it right?"],
    [43.83,"the models."],[46.45,"the weights."],[48.58,"your own projects."],[50.2,"Mic check"]]);
  for (const t of [1.3,...names.keys(),...trio.keys(),34.8,37.58,42.22,...cues.keys()]) {
    const text=await page.locator("#motion-position").evaluate((n,t)=>{
      window.painted=[];
      n.value=t;
      n.dispatchEvent(new Event("input"));
      return window.painted;
    },t);
    if (trio.has(t)) assert.deepEqual(text.filter(s=>["Jeeves","Iterate","Computer"].includes(s)),trio.get(t));
    if (t===29.49) for (const name of ["Computer","Iterate","Jeeves","Pibler","Bifbof","Bimpse","Naptu","Nooles","Garple","Itty"]) assert.ok(text.includes(name),name);
    if (cues.has(t)) assert.ok(text.includes(cues.get(t)),cues.get(t));
    if (t>=34 && t<39) assert.deepEqual(text,["“Computer,","what time is it?”"]);
    if (t===40.6) assert.deepEqual(text,["Was it right?","Correct","Wrong"]);
    if (t===42.1) assert.deepEqual(text,["Upload recordings","Optional"]);
    assert.doesNotMatch(text.join(" "),/free for|for free|free forever|read out loud/i);
    if (names.has(t)) assert.ok(text.includes(names.get(t)),t+"s, saw "+text.join(" "));
    assert.ok(text.every(s=>typeof s==="string" && !/NaN|undefined/.test(s)),t+"s");
    assert.equal(await page.isVisible("#film-error"),false,"scene "+t);
    assert.ok(Math.abs((await active())[0]-t)<.002);
    await shot(String(t));
  }
  await page.tap("#pause-film");
  await waitForFilmTime(page,50.4);
  await page.tap("#pause-film");
  await page.tap("#more-open");
  await page.tap("#film-feedback");
  await page.waitForSelector("#film-comment:visible");
  await page.tap("#prev-frame");
  assert.equal((await active())[1],true);
  await page.tap("#notes-back");
  await page.keyboard.press("Escape");
  await page.waitForSelector("#film-entry:visible");
  await page.waitForSelector("#word-grid .word-name",{state:"attached"});
  // A failed dynamic import is cached by the browser. Retry it in the
  // same document, then let the picture start ahead of slow audio.
  blockArt=true;
  await page.reload();
  await page.waitForSelector("#play-intro:enabled");
  await page.tap("#film-entry");
  await page.waitForSelector("#film-error:visible");
  await page.waitForFunction(()=>window.testAudio.state==="closed",null,{timeout:2400}).catch(async error=>{
    t.diagnostic(JSON.stringify(await page.evaluate(()=>[window.audioLog,window.testAudio.state])));
    throw error;
  });
  blockArt=false;
  gate=new Promise(resolve=>{allow=resolve;});
  await page.tap("#film-retry");
  await page.waitForSelector("#film-unmute:visible");
  await waitForFilmTime(page,.25);
  assert.equal((await active())[2],true);
  allow();
  await page.waitForFunction(()=>document.getElementById("film-unmute").hidden);
  const offset=await page.evaluate(()=>window.offset);
  assert.ok(offset>=.24 && Math.abs((await active())[0]-offset)<1.2);
  assert.equal((await active())[2],false);
  await page.evaluate(async()=>{
    window.previousAudio=window.testAudio;
    const film=(await import(document.querySelector(`link[rel=modulepreload][href^="/js/intro.js"]`).href)).playback();
    film.currentTime=49.44;
    await film.play();
  });
  await page.waitForSelector(".handoff #mic-btn");
  await page.tap("#mic-btn");
  await page.waitForFunction(()=>window.micRequest && window.previousAudio.state==="closed");
  assert.equal(await page.isVisible("#motion-film"),false);
  await page.goto(origin+"/watch");
  await page.waitForSelector("#film-toggle:visible");
  await shot("watch-poster");
  await page.tap("#film-toggle");
  await page.waitForSelector("#film-canvas:visible");
  assert.ok(await page.locator("#film-canvas").evaluate(c=>c.width>=innerWidth*devicePixelRatio));
  await page.waitForFunction(()=>window.mixSeconds>51);
  await page.waitForFunction(()=>window.testAudio.currentTime>.4);
  assert.ok(!await page.isVisible("#film-toggle span"));
  assert.ok(!await page.isVisible("a.play"));
  await shot("watch-play");
  await page.tap("#film-toggle");
  await page.waitForSelector("#film-scrub:visible");
  await page.locator("#film-scrub").evaluate(s=>{s.value=17.3;s.dispatchEvent(new Event("input"));});
  await checkTransport("#film-toggle","#film-scrub",[[320,390],[402,812]]);
  assert.ok(await page.isVisible("a.play"));
  await shot("watch-pause");
  await page.tap("#film-toggle");
  await page.waitForFunction(()=>window.offset>=17.29);
  assert.deepEqual(requests.filter(p=>p.endsWith(".mp4")),[]);
  assert.deepEqual(errors,[]);
});
