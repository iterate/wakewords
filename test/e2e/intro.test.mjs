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
  const page=await browser.newPage({viewport:phone?{width:390,height:600}:{width:1024,height:718},hasTouch:true,
    isMobile:phone,...(phone?{userAgent:"Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Twitter"}:{})});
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
    assert.equal(await page.innerText("#mic-label"),"Wake up");
    await page.waitForSelector("#film-entry[data-snooze]");
    const before=await rect();
    await shot("hero");
    await page.tap("#mic-btn");
    await page.waitForSelector(phone?"#motion-film:visible":"#home-film:visible");
    await page.waitForFunction(async()=> (await import("/js/intro.js?v=10")).playback().currentTime>.2);
    assert.deepEqual(await rect(),before);
    assert.equal(await page.isVisible("#mic-btn"),false);
    await shot("play");
    await page.evaluate(async()=>{
      const film=(await import("/js/intro.js?v=10")).playback();
      film.currentTime=26.7;
      await film.play();
    });
    await page.waitForSelector(".handoff #mic-btn");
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
    await shot("hello");
    assert.equal(await page.isVisible("#home-film"),false);
    assert.equal(await page.evaluate(()=>sessionStorage.getItem("wake.intro.8")),"yes");
    await page.evaluate(()=>{window.speak(true);return window.finishedSpeaking;});
    await page.tap("#begin");
    await page.waitForSelector("#live.on");
    await shot("first");
    assert.deepEqual(await page.locator("#word-tiles .word-tile").evaluateAll(nodes=>nodes.map(n=>n.dataset.word)),
      ["computer","iterate","jeeves"]);
    await page.tap("#mic-btn");
    await page.waitForFunction(()=>window.testTrack.readyState==="ended");
    assert.deepEqual(issues,[]);
  } catch (err) {
    t.diagnostic(issues.join(", ")+" "+(await page.locator("body").innerText()).slice(0,270));
    await shot("error");
    throw err;
  }
});
