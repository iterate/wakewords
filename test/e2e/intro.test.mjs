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
    await page.waitForSelector("#scores svg");
    assert.deepEqual(await page.locator("#scores .card-top").allTextContents(),["Computer","Iterate","Jeeves"]);
    assert.equal(await page.innerText("#mic-label"),"Play introduction");
    await page.waitForSelector("#film-entry .asleep");
    assert.equal(await page.isVisible("#mic-btn .ic-play"),true);
    assert.equal(await page.isVisible("#mic-btn .ic-mic"),false);
    const covers=requests.filter(p=>p.startsWith("/film/hero-") || p==="/film-hero.webp");
    assert.deepEqual(covers,["/film/hero-480.webp"]);
    const before=await rect();
    await shot("hero");
    await page.tap("#mic-btn");
    await page.waitForSelector(phone?"#motion-film:visible":"#home-film:visible");
    await waitForFilmTime(page,.2);
    assert.deepEqual(await rect(),before);
    assert.equal(await page.isVisible("#mic-btn"),false);
    await shot("play");
    await page.evaluate(async()=>{
      const film=(await import("/js/intro.js?v=20")).playback();
      film.currentTime=26.7;
      await film.play();
    });
    await page.waitForSelector(".handoff #mic-btn");
    assert.equal(await page.isVisible("#mic-btn .ic-play"),false);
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
      document.querySelector("#face .crt-shell image")?.getAttribute("href")==="/film/desk.webp?v=12");
    await shot("hello");
    assert.equal(await page.isVisible("#home-film"),false);
    assert.equal(await page.evaluate(()=>sessionStorage.getItem("wake.intro.seen")),"yes");
    await page.evaluate(()=>{window.speak(true);return window.finishedSpeaking;});
    await page.tap("#begin");
    await page.waitForSelector("#live.on");
    await shot("first");
    assert.deepEqual(await page.locator("#word-tiles .word-tile").evaluateAll(nodes=>nodes.map(n=>n.dataset.word)),
      ["computer","iterate","jeeves"]);
    await page.tap("#mic-btn");
    await page.waitForFunction(()=>window.testTrack.readyState==="ended");
    // Returning visitors can go straight to the mic. A play triangle
    // must never request access to the microphone.
    await page.reload({waitUntil:"domcontentloaded"});
    await page.waitForSelector("body.watched #mic-btn .ic-mic:visible");
    assert.equal(await page.isVisible("#mic-btn .ic-play"),false);
    assert.equal(await page.isVisible("#film-entry"),true);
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
      assert.ok(await slow.isVisible("#mic-btn .ic-play"));
      await slow.tap("#mic-btn");
      await waitForFilmTime(slow,.15);
      assert.ok(!await slow.isVisible("#startup-error"));
    } finally { unblock(); }
    await slow.waitForSelector("body.watched #scores svg",{state:"attached"});
    await slow.keyboard.press("Escape");
    await slow.waitForSelector("#mic-btn .ic-mic:visible");
    assert.equal(await slow.evaluate(()=>!!window.testTrack),false);
    await slow.close();
    // A dropped stylesheet or script should not leave a blank page or a
    // dead button. Hold back each original response for the entire page.
    const cold=await browser.newPage(options);
    cold.setDefaultTimeout(6400);
    cold.on("pageerror",e=>issues.push(e.message));
    await fakeInput(cold,{firstVisit:true});
    const lost=["/home.css","/film-hero.webp","/js/intro.js","/js/wake.js"];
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
    await cold.tap("#mic-btn");
    assert.equal(await cold.innerText("#mic-label"),"Loading film…");
    assert.equal(await cold.isVisible("#startup-error"),false);
    release();
    await cold.waitForSelector("#scores svg",{state:"attached"});
    assert.deepEqual(recovered,new Set(lost));
    assert.equal(await cold.locator("#film-entry svg").count(),1);
    await waitForFilmTime(cold,.15,true);
    await cold.evaluate(async()=>{
      const film=(await import("/js/intro.js?v=20&retry")).playback();
      film.currentTime=28.6;
      await film.play();
    });
    await cold.waitForSelector(".setup #preflight");
    assert.equal(await cold.isVisible("#startup-error"),false);
    await cold.close();
    // Fresh single and multi-word invitations use the same stage. In an
    // embedded browser missing getUserMedia the first action is still the film.
    await page.evaluate(()=>sessionStorage.clear());
    await page.goto(origin+"/?word=jeeves");
    await page.waitForSelector("#scores svg");
    assert.equal(await page.innerText("#saying .wake"),"Jeeves,");
    assert.equal(await page.locator("#scores button").count(),1);
    await shot("jeeves");
    await page.goto(origin+"/?test=mix&words=iterate,jeeves&via=x");
    await page.waitForSelector("#scores svg");
    assert.equal(await page.innerText("#saying .wake"),"Iterate,");
    assert.deepEqual(await page.locator("#scores .card-top").allTextContents(),["Iterate","Jeeves"]);
    await page.evaluate(()=>{navigator.mediaDevices.getUserMedia=undefined;});
    await page.tap("#mic-btn");
    await waitForFilmTime(page,.15);
    await page.evaluate(async()=>{
      const film=(await import("/js/intro.js?v=20")).playback();
      film.currentTime=28.51;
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
