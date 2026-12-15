import { gameWords, gameTitles } from "../lib/roster.mjs";
import {waitForFilmTime} from "../lib/film.mjs";
import {test} from "node:test";
import assert from "node:assert/strict";
import {existsSync} from "node:fs";
import {chromium,webkit} from "playwright-core";
import {findChromium} from "../lib/browser-e2e.mjs";
import {testWorker} from "../lib/worker.mjs";
import {fakeInput} from "../lib/fake-input.mjs";

for (const engine of [webkit,chromium]) test(engine.name()+" · from cold start to the first spoken prompt",{timeout:55000},async t=>{
  const phone=engine===webkit;
  const executablePath=phone ? process.env.WEBKIT_PATH || webkit.executablePath() : findChromium();
  if (!executablePath || !existsSync(executablePath)) return t.skip("Install "+engine.name());
  const server=await testWorker();
  t.after(()=>server.dispose());
  const origin=(await server.ready).origin;
  const browser=await engine.launch({executablePath,headless:true,args:phone?[]:
    ["--renderer-process-limit=1","--num-raster-threads=1","--disable-gpu","--mute-audio"]});
  t.after(()=>browser.close());
  const options={viewport:phone?{width:390,height:600}:{width:1024,height:718},hasTouch:true,
    isMobile:phone,...(phone?{userAgent:"Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Twitter"}:{})};
  const page=await browser.newPage(options);
  const issues=[],requests=[];
  page.on("pageerror",e=>issues.push(e.message));
  await fakeInput(page,{firstVisit:true});
  page.setDefaultTimeout(6400);
  await page.route("**/*",async route=>{
    const r=route.request(),p=new URL(r.url()).pathname;
    requests.push(p);
    if (["/api/progress","/packs/history.json","/packs/index.json","/js/demo.js","/wakeword.js"].includes(p)
       || (phone && p.endsWith(".mp4"))) return route.abort();
    return route.continue();
  });
  const shot=async tag=>{
    if (process.env.WAKEWORDS_SCREENSHOTS) await page.screenshot({path:process.env.WAKEWORDS_SCREENSHOTS+"/"+engine.name()+"-intro-"+tag+".png"});
  };
  const rect=()=>page.locator(".stage").boundingBox();
  try {
    await page.goto(origin+"/");
    await page.waitForSelector("#word-grid .word-name",{state:"attached"});
    assert.deepEqual(await page.locator("#word-grid .word-name").allTextContents(),gameTitles);
    assert.equal(await page.getAttribute("#play-intro","aria-label"),"Play introduction");
    await page.waitForSelector("#film-entry .asleep");
    assert.equal(await page.isVisible("#play-intro .ic-play"),true);
    assert.equal(await page.isVisible("#mic-btn .ic-mic"),false);
    const covers=requests.filter(p=>p.startsWith("/film/hero-") || p==="/film-hero.webp");
    assert.deepEqual(covers,["/film/hero-480.webp"]);
    assert.equal(requests.some(p=>p.startsWith("/api/") || p.endsWith(".ikww")),false);
    assert.ok(!requests.includes("/js/plot.js"));
    const before=await rect();
    await shot("hero");
    await page.tap("#play-intro");
    await page.waitForSelector(phone?"#motion-film:visible":"#home-film:visible");
    await waitForFilmTime(page,.2);
    assert.deepEqual(await rect(),before);
    assert.equal(await page.isVisible("#mic-btn"),false);
    assert.ok(await page.isVisible("#skip-film"));
    await shot("play");
    assert.ok(requests.includes("/api/phrases"));
    await page.evaluate(async()=>{
      const film=(await import(document.querySelector(`link[rel=modulepreload][href^="/js/intro.js"]`).href)).playback();
      film.currentTime=49.8;
      await film.play();
    });
    await page.waitForSelector(".handoff #mic-btn");
    assert.equal(await page.isVisible("#play-intro .ic-play"),false);
    assert.equal(await page.isVisible("#mic-btn .ic-mic"),true);
    const target=await page.locator("#mic-btn").boundingBox();
    await shot("cue");
    assert.equal(await page.evaluate(()=>!!window.testTrack),false);
    assert.equal(requests.some(p=>p.endsWith(".ikww")),false);
    if (phone) {
      await page.waitForSelector(".setup #preflight");
      assert.equal(await page.evaluate(()=>!!window.testTrack),false);
      assert.equal(await page.isVisible("#motion-film"),false);
      assert.deepEqual(await rect(),before);
      assert.deepEqual(await page.locator("#mic-btn").boundingBox(),target);
      await shot("check");
    }
    await page.tap("#mic-btn");
    await page.waitForSelector("body.checking #cue");
    await page.waitForFunction(()=>!document.querySelector("#face .crt-case") &&
      document.querySelector("#face .crt-shell image")?.getAttribute("href")==="/film/desk.webp?v=19");
    await shot("hello");
    assert.equal(await page.isVisible("#home-film"),false);
    assert.equal(await page.evaluate(()=>sessionStorage.getItem("wake.intro.seen")),null);
    await page.evaluate(()=>{window.speak(true);return window.finishedSpeaking;});
    await page.tap("#begin");
    await page.waitForSelector("#live.on");
    await shot("first");
    assert.deepEqual(await page.locator("#word-tiles .word-tile").evaluateAll(nodes=>nodes.map(n=>n.dataset.word)),
      gameWords);
    await page.tap("#mic-btn");
    await page.waitForFunction(()=>window.testTrack.readyState==="ended");
    // A completed game, the old flag and a reload must all lead to Play.
    await page.waitForSelector("#play-intro:visible");
    await page.evaluate(()=>sessionStorage.setItem("wake.intro.seen","yes"));
    await page.reload({waitUntil:"domcontentloaded"});
    await page.waitForSelector("#word-grid .word-name",{state:"attached"});
    await page.waitForSelector("#play-intro .ic-play:visible");
    assert.deepEqual(await page.locator("button:visible,a[href]:visible,summary:visible,input:visible").evaluateAll(ns=>ns.map(n=>n.id)),["play-intro"]);
    await shot("return");
    await page.tap("#film-entry");
    await waitForFilmTime(page,.1);
    await page.tap("#skip-film");
    await page.waitForSelector("body.setup #mic-btn:visible");
    assert.equal(await page.evaluate(()=>!!window.testTrack),false);
    assert.equal(await page.isVisible("#skip-film"),false);
    assert.equal(await page.isVisible("#home-film"),false);
    assert.equal(await page.isVisible("#motion-film"),false);
    assert.deepEqual(await rect(),before);
    await page.waitForSelector("#scores svg",{state:"attached"});
    assert.deepEqual(await page.locator("#scores .card-top").allTextContents(),gameTitles);
    await shot("skipped");
    assert.equal(await page.innerText("#preflight h2"),"Your turn");
    await page.tap("#mic-btn");
    await page.waitForSelector("#live.on");
    await page.tap("#mic-btn");
    await page.waitForFunction(()=>window.testTrack.readyState==="ended");
    // Reaching the spoken “hello” cue should always lead to that check,
    // even in a tab that skipped it earlier.
    await page.reload({waitUntil:"domcontentloaded"});
    await page.tap("#play-intro");
    await waitForFilmTime(page,.1);
    await page.evaluate(async()=>{
      const film=(await import(document.querySelector(`link[rel=modulepreload][href^="/js/intro.js"]`).href)).playback();
      film.currentTime=50.7;
      await film.play();
    });
    await page.waitForSelector("body.setup #mic-btn:enabled");
    assert.equal(await page.innerText("#preflight h2"),"Mic check");
    assert.equal(await page.evaluate(()=>!!window.testTrack),false);
    await page.tap("#mic-btn");
    await page.waitForSelector("body.checking #cue");
    await page.tap("#mic-btn");
    await page.waitForFunction(()=>window.testTrack.readyState==="ended");
    // A returning tab can have the player but still be waiting for the
    // mic bundle. A tap on the triangle may only play the film.
    const slow=await browser.newPage(options);
    slow.setDefaultTimeout(6400);
    slow.on("pageerror",e=>issues.push(e.message));
    await fakeInput(slow,{firstVisit:true});
    await slow.addInitScript(()=>sessionStorage.setItem("wake.intro.10","yes"));
    let unblock;
    const bundle=new Promise(resolve=>unblock=resolve);
    await slow.route("**/js/wake.js?*",async route=>{
      await bundle;
      return route.continue();
    });
    try {
      await slow.goto(origin+"/",{waitUntil:"domcontentloaded"});
      await slow.waitForSelector("#film-entry .asleep");
      assert.ok(await slow.isVisible("#play-intro .ic-play"));
      await slow.tap("#play-intro");
      await waitForFilmTime(slow,.15);
      await slow.tap("#skip-film");
      await slow.waitForSelector(".setup #mic-btn:disabled");
      assert.ok(!await slow.isVisible("#startup-error"));
    } finally { unblock(); }
    await slow.waitForSelector("body.setup #mic-btn:enabled");
    assert.equal(await slow.evaluate(()=>!!window.testTrack),false);
    assert.equal(await slow.isVisible("#startup-error"),false);
    await slow.close();
    // Skip should work even if the high-resolution computer never arrives.
    const offlineArt=await browser.newPage(options);
    offlineArt.setDefaultTimeout(6400);
    await fakeInput(offlineArt,{firstVisit:true});
    await offlineArt.route("**/film/desk.webp*",route=>route.abort());
    await offlineArt.goto(origin+"/");
    await offlineArt.tap("#play-intro");
    await offlineArt.tap("#skip-film");
    await offlineArt.waitForSelector(".setup #mic-btn:enabled");
    await offlineArt.waitForSelector("#face .crt-case");
    assert.equal(await offlineArt.getAttribute("#face .crt-shell image","visibility"),"hidden");
    assert.equal(await offlineArt.evaluate(()=>!!window.testTrack),false);
    await offlineArt.close();
    // A dropped stylesheet or script should not leave a blank page or a
    // dead button. Hold back each original response for the entire page.
    const cold=await browser.newPage(options);
    cold.setDefaultTimeout(6400);
    cold.on("pageerror",e=>issues.push(e.message));
    await fakeInput(cold,{firstVisit:true});
    const lost=["/home.css","/film-hero.webp","/js/intro.js","/js/wake.js"];
    const faults=[];
    cold.on("request",r=>{
      const path=new URL(r.url()).pathname;
      if (path.startsWith("/_fault/")) faults.push(path);
    });
    const recovered=new Set();
    let release;
    const delay=new Promise(resolve=>release=resolve);
    t.after(()=>release());
    const interrupt=async route=>{
      const url=new URL(route.request().url());
      if (url.pathname===covers[0]) url.pathname="/film-hero.webp";
      if (!lost.includes(url.pathname)) return route.fallback();
      if (!url.searchParams.has("retry")) return route.fulfill({status:503,body:"Offline"});
      if (url.pathname==="/js/intro.js") await delay;
      recovered.add(url.pathname);
      return route.fallback();
    };
    await cold.route("**/*",interrupt);
    await cold.goto(origin+"/",{waitUntil:"domcontentloaded"});
    await cold.waitForFunction(()=>getComputedStyle(document.body).margin==="0px" &&
      document.querySelector("#film-entry img").naturalWidth>0);
    assert.deepEqual(await cold.locator(".stage").boundingBox(),before);
    await cold.tap("#play-intro");
    assert.equal(await cold.getAttribute("#play-intro","aria-label"),"Loading film…");
    assert.equal(await cold.isVisible("#startup-error"),false);
    release();
    await cold.waitForSelector("#word-grid .word-name",{state:"attached"});
    assert.deepEqual(recovered,new Set(lost));
    assert.equal(await cold.locator("#film-entry > svg").count(),1);
    await waitForFilmTime(cold,.15,true);
    await cold.evaluate(async()=>{
      const film=(await import(document.querySelector(`link[rel=modulepreload][href^="/js/intro.js"]`).href+"&retry")).playback();
      film.currentTime=51.3;
      await film.play();
    });
    await cold.waitForSelector(".setup #preflight");
    assert.equal(await cold.isVisible("#startup-error"),false);
    assert.deepEqual(faults,[],"Transparent script retries are not failures");
    // Neither import can load. The link to the native video must stay usable.
    await cold.route("**/js/intro.js*",route=>route.abort());
    const failed=cold.waitForResponse(r=>r.url()===origin+"/_fault/intro");
    await cold.goto(origin+"/",{waitUntil:"domcontentloaded"});
    await cold.waitForSelector("#startup-error");
    assert.equal((await failed).status(),204);
    assert.deepEqual(faults,["/_fault/intro"]);
    await cold.tap("#play-intro");
    await cold.waitForURL(url=>url.pathname==="/watch");
    await cold.close();
    // With scripts disabled the same icon still opens the captioned
    // native player. No second link or inert button over the artwork.
    const basic=await browser.newPage({...options,javaScriptEnabled:false});
    basic.setDefaultTimeout(6400);
    await basic.goto(origin+"/");
    assert.deepEqual(await basic.locator("button:visible,a[href]:visible,summary:visible,input:visible").evaluateAll(ns=>ns.map(n=>n.id)),["play-intro"]);
    await basic.tap("#play-intro");
    await basic.waitForURL(url=>url.pathname==="/watch");
    await basic.waitForSelector("video[controls][playsinline]");
    assert.equal(await basic.locator('video track[kind="captions"]').count(),1);
    await basic.close();
    // Fresh single and multi-word invitations use the same stage. In an
    // embedded browser missing getUserMedia the first action is still the film.
    await page.evaluate(()=>sessionStorage.clear());
    await page.goto(origin+"/?word=jeeves");
    await page.waitForSelector("#word-grid .word-name",{state:"attached"});
    assert.equal(await page.innerText("#saying .wake"),"Jeeves,");
    assert.equal(await page.locator("#word-grid .word-card").count(),gameWords.length);
    await shot("jeeves");
    await page.goto(origin+"/?test=mix&words=iterate,jeeves&via=x");
    await page.waitForSelector("#word-grid .word-name",{state:"attached"});
    assert.equal(await page.innerText("#saying .wake"),"Iterate,");
    assert.deepEqual(await page.locator("#word-grid .word-name").allTextContents(),gameTitles);
    await page.evaluate(()=>{navigator.mediaDevices.getUserMedia=undefined;});
    await page.tap("#play-intro");
    await waitForFilmTime(page,.15);
    await page.evaluate(async()=>{
      const film=(await import(document.querySelector(`link[rel=modulepreload][href^="/js/intro.js"]`).href)).playback();
      film.currentTime=51.21;
      await film.play();
    });
    await page.waitForSelector(".blocked #copy-test");
    assert.equal(await page.isVisible("#mic-btn"),false);
    for(const [width,height] of [[320,390],[390,590]]) {
      await page.setViewportSize({width,height});
      await page.waitForFunction(w=>innerWidth===w,width);
      assert.ok(await page.isVisible("#face"));
      const box=await page.locator("#copy-test").boundingBox();
      assert.ok(box.y+box.height<=height);
      await shot("blocked-"+width);
    }
    await page.tap("#copy-test");
    assert.equal(await page.evaluate(()=>window.copied),origin+"/?test=mix&words=iterate,jeeves");
    assert.deepEqual(issues,[]);
  } catch (err) {
    t.diagnostic(issues.join(", ")+" "+(await page.locator("body").innerText()).slice(0,270));
    await shot("error");
    throw err;
  }
});
