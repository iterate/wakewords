/** The browser chrome can contract part way through a shared voice test.
 * Inspect bounds before tapping. A Playwright tap can scroll a broken layout
 * into view, which would hide the very regression we want to catch.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { chromium, webkit } from "playwright-core";
import { ROOT } from "../lib/shipped-path.mjs";
import { findChromium } from "../lib/browser-e2e.mjs";
import { startStaticServer } from "../lib/static-server.mjs";
import { fakeInput } from "../lib/fake-input.mjs";

const site = process.env.WAKEWORDS_URL;
const screenshots = process.env.WAKEWORDS_SCREENSHOTS;
for (const engine of [webkit,chromium]) {
  const name = engine.name();
  test(name + " shared links fit a changing viewport, respect motion and stop before sound", { timeout:90000 }, async t => {
    const executablePath = engine === webkit ? process.env.WEBKIT_PATH || webkit.executablePath() : findChromium();
    if (!executablePath || !existsSync(executablePath)) return t.skip("Install " + name);
    const server = site ? null : await startStaticServer(path.join(ROOT,"web/public"),0);
    const origin = site ? new URL(site).origin : "http://127.0.0.1:" + server.address().port;
    const browser = await engine.launch({
      executablePath, headless:true,
      args:engine === webkit ? [] : ["--renderer-process-limit=1","--num-raster-threads=1","--disable-gpu"],
    });
    const page = await browser.newPage({viewport:{width:390,height:540}, hasTouch:true, isMobile:true,
      colorScheme:engine === webkit ? "light" : "dark"});
    page.setDefaultTimeout(8500);
    const failures = [], ratings = [];
    let empty = false, voiceRequests = 0;
    const visible = sel => page.locator(sel).waitFor({state:"visible"});
    const tap = sel => page.locator(sel).tap();
    const resize = (width,height) => page.setViewportSize({width,height});
    const snap = async label => {
      if (screenshots) await page.screenshot({path:path.join(screenshots,name+"-short-"+label+".png")});
    };
    async function aboveFold(...selectors) {
      const problems = await page.evaluate(async selectors => {
        await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
        const out = [];
        const height = Math.min(innerHeight,window.visualViewport?.height ?? innerHeight);
        if (document.documentElement.scrollWidth > innerWidth+1 || Math.abs(scrollY)>1)
          out.push({scrollY,width:document.documentElement.scrollWidth});
        for (const s of selectors) {
          const node = document.querySelector(s);
          const {top,left,right,bottom,width,height:h} = node.getBoundingClientRect();
          if (!width || !h || top < -1 || left < -1 || right > innerWidth+1 || bottom > height+1)
            out.push({s,top,left,right,bottom,innerWidth,height});
          if (node.matches("button,.btn") && h<43) out.push({s,tapHeight:h});
        }
        return out;
      },selectors);
      assert.deepEqual(problems,[],page.url() + " " + JSON.stringify(problems));
    }

    try {
      await fakeInput(page,{checked:true});
      page.on("pageerror",e=>failures.push(e.message));
      await page.route("**/*", route => {
        const req = route.request(), pathname = new URL(req.url()).pathname;
        // The first reply must work even if a separate audio request
        // would be unavailable. The game carries the actual board sample.
        if (pathname==="/jeeves-yes.wav") {
          voiceRequests++;
          return route.fulfill({status:503,body:""});
        }
        if (pathname.startsWith("/api/dashboard/")) {
          const day = Math.floor(Date.now()/86400000);
          const row = {day,word:"computer",target:"computer",mode:"commands",source:"quick",variant:"subset",tp:3,tn:0,fn:1,fp:1,wake:1};
          return route.fulfill({json:{
            pack_sha256:pathname.split("/").pop(), today:day, rows:empty ? [] : [row],
            sessions:empty ? [] : [{...row,words:[row]}],
          }});
        }
        if (req.method() === "GET") return route.continue();
        if (pathname.startsWith("/api/events/")) ratings.push(req.postDataJSON());
        else failures.push(pathname);
        return route.fulfill({json:{ok:true}});
      });
      const link = origin + "/?test=commands&words=computer";
      await page.goto(link+"&utm_source=x");
      await visible("#mic-btn:enabled");
      assert.equal(await page.evaluate(()=>Boolean(window.testTrack)),false);
      assert.equal(await page.getAttribute("#sound","aria-pressed"),"true");
      await tap("#sound");
      assert.equal(await page.getAttribute("#sound","aria-pressed"),"false");
      await aboveFold("#preflight","#mic-btn");
      await snap("start");
      await resize(320,390);
      await aboveFold("#sound","#share","#more-open","#mic-btn");
      assert.equal(await page.locator(".brand img").count(),0);
      await page.evaluate(()=>{
        // Use a silent oscillator stub: observe the scheduling, never emit sound.
        window.tones = [];
        window.AudioContext.prototype.createOscillator = () => {
          const tone = {};
          return {
            frequency:{}, connect:gain=>gain, disconnect:()=>{tone.disconnected=true;},
            start:()=>{tone.mic=window.testTrack?.readyState || "off"; window.tones.push(tone);},
            stop:()=>{},
          };
        };
      });
      await tap("#sound");
      assert.equal(await page.evaluate(()=>window.tones.length),2);
      await tap("#mic-btn");
      await visible("#live.on");
      assert.ok(await page.evaluate(()=>window.tones.every(t=>t.disconnected)));
      await aboveFold("#mic-btn","#mute","#cue","#pickup","#face","#turn-tip","#word-tiles .word-tile:last-child");
      assert.equal(await page.isVisible("#contribute"),false);
      assert.equal(await page.locator("#skip,#step,#talk,#hands-free").count(),0);
      assert.equal(await page.isVisible("#sound"),true);
      await resize(390,510);
      await aboveFold("#cue","#mute","#signals summary","#turn-tip");
      await page.evaluate(()=>{window.speak();return window.finishedSpeaking;});
      await visible("#correct");
      await resize(320,390);
      await aboveFold("#cue","#correct","#incorrect","#mute","#mic-btn","#word-tiles .word-tile:last-child");
      assert.equal(await page.getAttribute("#face","data-pose"),"heard");
      assert.equal(voiceRequests,0);
      assert.equal(await page.evaluate(()=>window.replies.filter(r=>r.enabled).length),1);
      assert.equal(await page.evaluate(()=>window.tones.length),2);
      await snap("heard");
      await tap("#correct");
      await visible("body.finished #contribute");
      await aboveFold("#cue","#contribute","#preview-take","#results summary");
      assert.deepEqual(await page.locator("main button:visible").allTextContents(),["Contribute recording","What would I share?"]);
      for (const id of ["step","progress","hint","sound","again","play-local","share-score","stats-after","peer-result"]) {
        assert.equal(await page.isVisible("#"+id),false,id + " crowded the score");
      }
      assert.equal(await page.innerText("#cue"),"I got it right!");
      assert.match(await page.innerText("#complete"),/Microphone off/);
      assert.equal(await page.evaluate(()=>window.testTrack.readyState),"ended");
      assert.deepEqual(await page.evaluate(()=>window.tones.map(t=>t.mic)),["off","off"],"No extra chime over Bye");
      const farewells=await page.evaluate(()=>window.replies.filter(r=>Math.abs(r.duration-5903/16000)<.00001)
        .map(r=>[r.track,r.context,r.offset,r.when]));
      assert.deepEqual(farewells,[["ended","output",0,0]],"Finishing a short test says Bye once after the mic closes");
      assert.equal(await page.getAttribute("#face","data-pose"),"finish");
      await snap("score");
      await tap("#preview-take");
      await visible(".recording-preview[open]");
      await aboveFold("#preview-title",".recording-preview .done",".recording-preview .preview-take audio",".recording-preview .continue");
      await snap("preview");
      await resize(390,770);
      await aboveFold("#preview-title",".recording-preview .done",".recording-preview .preview-take audio",".recording-preview .continue");
      await snap("preview-tall");
      await tap(".recording-preview .preview-body > details > summary");
      assert.match(await page.innerText(".recording-preview dl"),/Computer · Correct wake/);
      await snap("preview-data");
      await tap(".recording-preview .continue");
      await resize(320,390);
      await visible(".permission[open]");
      await aboveFold("#donation-title",".permission[open] .preview-link","#give","#keep");
      const info=page.locator(".permission[open] .permission-info");
      assert.ok(await info.evaluate(el=>el.scrollHeight<=el.clientHeight+1),"Read the whole disclosure without scrolling");
      await snap("confirm");
      await tap(".permission[open] summary");
      await aboveFold("#give","#keep");
      await tap("#keep");
      assert.equal(await page.evaluate(()=>localStorage.getItem("iterate_ww_speaker_id")),null);
      // A first contribution in another tab can set the browser ID after
      // we inspected the proposal. Never silently replace the reviewed ID.
      const browserID = await page.evaluate(()=>{
        const id = "web_" + crypto.randomUUID();
        localStorage.setItem("iterate_ww_speaker_id",id);
        return id;
      });
      await tap("#contribute");
      await tap("#give");
      await visible(".recording-preview[open]");
      assert.match(await page.innerText("#preview-title"),/Browser ID changed/);
      await tap(".recording-preview .preview-body > details > summary");
      await tap(".recording-preview details details summary");
      await visible(".recording-preview pre:not(:empty)");
      assert.equal(JSON.parse(await page.textContent(".recording-preview pre")).speaker_id,browserID);
      await tap(".recording-preview .done");
      await tap("#keep");
      await aboveFold("#contribute","#results summary");
      await tap("#results summary");
      await page.locator("#peer-result").filter({hasText:"3 of 5 ratings"}).waitFor();
      assert.equal(await page.getAttribute("#stats-after","href"),"/dashboard?words=computer");
      assert.ok(await page.isVisible("#play-local"));
      assert.ok(await page.isVisible("#edit-take a"));
      await tap("#share-score");
      assert.equal(await page.evaluate(()=>window.shared),link);
      assert.equal(await page.evaluate(()=>window.shareText),"I got 1/1 on the wake word test. How about you?");
      assert.deepEqual(ratings.map(r=>r.label),["wake","tp"]);

      await tap("#more-open");
      await tap("#pick-more");
      await visible("#word-picker[open]");
      assert.equal(await page.getAttribute("#pick-play","href"),link);
      await page.emulateMedia({reducedMotion:"reduce"});
      // An old two-word invitation maps both names to the active detectors.
      await page.goto(origin+"/?test=commands&words=ok_computer,ok_jeeves&compare=1&via=x");
      await visible("#mic-btn:enabled");
      assert.deepEqual(await page.locator("#intro strong").allTextContents(),["Computer","Jeeves"]);
      await aboveFold("#preflight","#mic-btn");
      await resize(568,320);
      await aboveFold("#preflight","#mic-btn");
      await resize(320,390);
      await page.goto(origin+"/?test=1&words=iterate&compare=1&via=x");
      await visible("#mic-btn:enabled");
      assert.equal(await page.evaluate(()=>document.querySelector("#face").getAnimations({subtree:true}).length),0);
      await page.evaluate(()=>{
        window.denied = true;
        navigator.clipboard.writeText = async () => { throw new Error("No clipboard"); };
      });
      await tap("#mic-btn");
      await visible("#copy-test");
      await aboveFold("#copy-test","#mic-btn");
      await tap("#copy-test");
      assert.equal(await page.inputValue("#copy-url"),origin+"/?test=1&words=iterate&compare=1");
      await aboveFold("#copy-test","#copy-url","#mic-btn");
      await snap("blocked");

      await page.goto(origin+"/studio?script=british-t&name=personal&via=x");
      await visible("#listenBtn:enabled");
      await aboveFold("#teleText","#listenBtn",".event-note");
      await page.evaluate(()=>{window.denied=true;});
      await tap("#listenBtn");
      await visible("#copyTest");
      await aboveFold("#micError","#copyTest");
      await tap("#copyTest");
      assert.equal(await page.evaluate(()=>window.copied),origin+"/studio?words=iterate&script=british-t");
      await page.evaluate(()=>{window.denied=false;});
      await tap("#listenBtn");
      await visible('#tele[data-state="positive"]');
      for (let i=0;i<7;i++) {
        await resize(360,445);
        const quiet = i===3 || i===4;
        if (quiet) {
          assert.equal(await page.locator("#quietBtn").count(),0);
          assert.equal(await page.innerText("#teleCue"),"I should stay quiet.");
        }
        const controls = quiet ? ["#teleCue"] : ['.ww-card[data-expected="true"] .ww-hit'];
        await aboveFold("#teleInstr","#teleText",...controls,"#listenBtn","#nextPromptBtn","#contribute");
        await resize(320,390);
        await aboveFold("#teleInstr","#teleText",...controls,"#listenBtn","#nextPromptBtn","#contribute");
        if (i===0) assert.match(await page.innerText("#teleInstr"), /normal accent/);
        if (i===2) await snap("prompt");
        await tap("#nextPromptBtn");
      }
      await visible("#review[open]");
      assert.equal(await page.evaluate(()=>window.testTrack.readyState),"ended");
      assert.equal(await page.isChecked("#consent"),false);
      await snap("review");
      await tap("#reviewClose");

      await page.goto(origin+"/studio");
      await visible("#listenBtn:enabled");
      await aboveFold("#listenBtn","#dockNote",".event-note");
      await snap("studio");
      await tap("#listenBtn");
      await visible('.ww-card[data-model="computer"][data-state="listening"]');
      await aboveFold("#cards","#listenBtn","#contribute");
      await snap("all-words");
      await tap("#listenBtn");
      await visible("#review[open]");

      await page.goto(origin+"/dashboard");
      await visible("#summary");
      await aboveFold("#test","#choose-open","#filter-open","#summary","#roundCount");
      await snap("results");
      empty = true;
      await tap("#refresh");
      await visible("#empty");
      await aboveFold("#test","#try-words");
      assert.equal(await page.locator("#try-words a").count(),1);
      assert.equal(await page.locator("#try-words #test").count(),1);
      assert.equal(await page.locator("#toolbar a").count(),0);
      await snap("empty");
      assert.deepEqual(failures,[]);
    } catch (error) {
      await snap("failed");
      t.diagnostic(JSON.stringify(failures));
      throw error;
    } finally {
      await browser.close();
      server?.close();
    }
  });
}
