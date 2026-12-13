import {test} from "node:test";
import assert from "node:assert/strict";
import {existsSync} from "node:fs";
import {chromium,webkit} from "playwright-core";
import {findChromium} from "../lib/browser-e2e.mjs";
import {testWorker} from "../lib/worker.mjs";
import {fakeInput} from "../lib/fake-input.mjs";

for (const engine of [webkit,chromium]) test(engine.name()+" · headline, motion preferences and spoken typography",{timeout:50000},async t=>{
  const executablePath=engine===webkit ? process.env.WEBKIT_PATH || webkit.executablePath() : findChromium();
  if (!executablePath || !existsSync(executablePath)) return t.skip("Install "+engine.name());
  const server=process.env.WAKEWORDS_URL ? null : await testWorker();
  t.after(()=>server?.dispose());
  const origin=server ? (await server.ready).origin : new URL(process.env.WAKEWORDS_URL).origin;
  const browser=await engine.launch({executablePath,headless:true,args:engine===chromium ?
    ["--renderer-process-limit=1","--num-raster-threads=1","--disable-gpu","--mute-audio"]:[]});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:390,height:610},isMobile:engine===webkit,hasTouch:engine===webkit,reducedMotion:"reduce"});
  page.setDefaultTimeout(10000);
  const errors=[];
  page.on("pageerror",err=>errors.push(err.message));
  await page.addInitScript(()=>{
    Object.defineProperty(navigator,"mediaDevices",{value:{getUserMedia(){throw Error("Unexpected mic request");}}});
  });
  await page.route("**/*",route=>{
    if (route.request().method()==="GET") return route.continue();
    errors.push(route.request().method());
    return route.abort();
  });
  await page.goto(origin+"/?utm_source=share");
  await page.waitForSelector("#scores svg");
  await page.evaluate(()=>document.fonts.ready);
  const heading=page.locator("#saying"), cta=page.locator("#mic-btn");
  assert.equal(await heading.textContent(),"Computer, wake up!");
  assert.equal(await page.isVisible("#pause-examples"),false);
  assert.equal(await page.isVisible("#controls #sound"),false);
  const checkFont=async selector=>{
    await page.waitForSelector(selector);
    const typography=await page.locator(selector).evaluateAll(nodes=>nodes.map(n=>{
      const style=getComputedStyle(n);
      return [style.fontStyle,style.fontFamily===getComputedStyle(n.parentElement).fontFamily];
    }));
    assert.ok(typography.every(([style,same])=>style==="italic" && same),selector+": "+JSON.stringify(typography));
  };
  await checkFont("#saying .wake");
  await checkFont(".card-top");
  assert.equal(await page.locator('link[rel=preload][as=font]').count(),0);
  // All copy must fit on one line without resizing the surrounding grid,
  // including in a short social browser and at the two-column breakpoint.
  const failures=[];
  for (const [width,height] of [[320,390],[320,568],[360,647],[375,550],[390,844],[430,932],[540,724],
      [568,320],[599,682],[600,740],[680,372],[768,1024],[820,558],[1024,650],[1440,900]]) {
    await page.setViewportSize({width,height});
    const issues=await page.evaluate(async()=>{
      const {requests,showRequest}=await import("/js/examples.js");
      const bad=[], bubble=document.querySelector("#saying"), line=bubble.querySelector(".request");
      const fixed=()=>["#saying","#cinema","#mic-btn"].flatMap(selector=>{
        const {x,y,width,height}=document.querySelector(selector).getBoundingClientRect();
        return [x,y,width,height];
      });
      const initial=fixed();
      const illustration=document.querySelector("#film-entry").getBoundingClientRect();
      if (bubble.getBoundingClientRect().bottom>illustration.top) bad.push("bubble overlaps illustration");
      if (illustration.bottom>initial[9]+1) bad.push("illustration overlaps play button");
      if (initial[9]+initial[11]>innerHeight) bad.push("CTA below fold");
      if (document.documentElement.scrollWidth>innerWidth) bad.push("side scroll");
      if (new Set(requests).size<36) bad.push("too few examples");
      for (const sentence of requests) {
        showRequest(line,sentence);
        if (fixed().some((value,i)=>Math.abs(initial[i]-value)>.1)) bad.push("moved "+sentence);
        const box=bubble.getBoundingClientRect();
        for (const part of bubble.children) {
          const range=document.createRange();
          range.selectNodeContents(part);
          const r=range.getBoundingClientRect();
          if (r.left<box.left+6 || r.right>box.right-6 || r.top<box.top || r.bottom>box.bottom)
            bad.push(part.textContent+" ("+Math.floor(r.width)+"/"+Math.floor(box.width)+")");
        }
      }
      showRequest(line,requests[0]);
      return [...new Set(bad)];
    });
    if (issues.length) failures.push([width,height,issues]);
  }
  assert.deepEqual(failures,[]);
  const initial=await cta.boundingBox();
  await page.emulateMedia({reducedMotion:"no-preference"});
  await page.waitForFunction(()=>document.querySelector("#saying .request").textContent==="play some jazz.");
  assert.deepEqual(await cta.boundingBox(),initial);
  assert.equal(await page.locator("#film-entry .awake,#film-entry .crt-eyes").count(),0);
  assert.equal(await page.isVisible("#film-entry .asleep"),true);
  await page.click("#more-open");
  assert.equal(await page.isVisible("#more #sound"),true);
  await page.click("#pause-examples");
  assert.equal(await page.innerText("#pause-examples"),"Resume headline");
  await page.keyboard.press("Escape");
  const frozen=await heading.textContent();
  await page.waitForTimeout(4150);
  assert.equal(await heading.textContent(),frozen);
  await page.click("#more-open");
  await page.click("#pause-examples");
  await page.keyboard.press("Escape");
  await page.emulateMedia({reducedMotion:"reduce"});
  await page.waitForFunction(()=>document.querySelector("#saying .request").textContent==="wake up!");
  assert.deepEqual(await cta.boundingBox(),initial);
  // Use text nodes, including for participant-controlled custom prompts.
  const sample=await page.evaluate(async()=>{
    const {spoken,includeWord,spokenHTML}=await import("/js/words.js");
    includeWord("Hey Nova");
    const s='“OK, Computer, tell Jeeves.” “My computer froze.” “Hey Nova” “Iterates” “<b>Iterate</b>”';
    const fragment=document.createElement("p");
    fragment.append(spoken(s));
    const legacy=document.createElement("p");
    legacy.innerHTML=spokenHTML(s);
    return [s===fragment.textContent && s===legacy.textContent,
      fragment.querySelector("b")===null && legacy.querySelector("b")===null,
      [...fragment.querySelectorAll(".wake")].map(n=>n.textContent)];
  });
  assert.deepEqual(sample,[true,true,["OK, Computer","Jeeves","computer","Hey Nova","Iterate"]]);
  await page.goto(origin+"/?test=commands&words=ok_computer,jeeves");
  await page.waitForSelector("#mic-btn:enabled");
  await checkFont("#intro strong .wake");
  assert.equal(await heading.count(),0);
  await page.goto(origin+"/about");
  await checkFont("p.intro .wake");
  await page.goto(origin+"/c/hey_nova");
  await checkFont("#title");
  await checkFont("#subtitle .wake");
  if (server) {
    // Only a disposable Worker and a synthetic input. Test the same button
    // a visitor uses, including the move from the menu into the toolbar.
    const play=await browser.newPage({viewport:{width:375,height:570},hasTouch:true,isMobile:true});
    play.on("pageerror",err=>errors.push(err.message));
    play.setDefaultTimeout(7000);
    await fakeInput(play);
    await play.goto(origin+"/");
    await play.waitForSelector("#mic-btn:enabled");
    await play.keyboard.press("s");
    assert.equal(await play.getAttribute("#more #sound","aria-pressed"),"false");
    await play.tap("#mic-btn");
    await play.waitForSelector("body.checking #cue");
    assert.equal(await play.isVisible("#saying"),false);
    assert.equal(await play.isVisible("#controls #sound"),true);
    assert.equal(await play.getAttribute("#controls #sound","aria-pressed"),"false");
    await play.evaluate(()=>{window.speak(true);return window.finishedSpeaking;});
    await play.tap("#begin");
    await play.waitForSelector("#live.on");
    assert.ok(await play.isVisible("#mute"));
    assert.equal(await play.isVisible("#bench"),false);
    await play.tap("#mic-btn");
    await play.waitForFunction(()=>window.testTrack.readyState==="ended");
    await play.close();
  }
  assert.deepEqual(errors,[]);
});
