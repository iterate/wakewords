import { gameTitles } from "../lib/roster.mjs";
import { afterFilm } from "../lib/film.mjs";
// Use a real browser, disposable Worker and a server-sent event stream. Never
// write test events to production, even when other tests use WAKEWORDS_URL.
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { chromium, webkit } from "playwright-core";
import { findChromium } from "../lib/browser-e2e.mjs";
import { take } from "../lib/contribution.mjs";
import { recordingType } from "../../web/public/js/recording.js";
import { testWorker } from "../lib/worker.mjs";

for (const [engine,width,height] of [[webkit,390,844],[chromium,1280,800]]) {
  test(engine.name()+" · scores, drill-down and live rating correction", {timeout:30000},async t=>{
    const executablePath=engine===webkit?process.env.WEBKIT_PATH || webkit.executablePath():findChromium();
    if (!executablePath || !existsSync(executablePath)) return t.skip("Install "+engine.name());
    const mf=await testWorker();
    t.after(()=>mf.dispose());
    const root=(await mf.ready).origin;
    const browser=await engine.launch({executablePath,headless:true,
      args:engine===chromium?["--renderer-process-limit=1","--num-raster-threads=1","--disable-gpu"]:[]});
    try {
      const page=await browser.newPage({viewport:{width,height},hasTouch:width<500,isMobile:width<500});
      const failures=[], messages=[];
      page.setDefaultTimeout(6000);
      page.on("pageerror",err=>failures.push(err.message));
      await page.exposeFunction("observeInvalidation",msg=>messages.push(msg));
      await page.addInitScript(()=>{
        window.openConnections=new Set();
        window.EventSource=class extends EventSource {
          constructor(...args) {
            super(...args);
            window.openConnections.add(this);
            this.addEventListener("message",e=>window.observeInvalidation(e.data));
          }
          close() {
            window.openConnections.delete(this);
            super.close();
          }
        };
      });
      await afterFilm(page);
      await page.goto(root);
      await page.waitForFunction(()=>document.querySelectorAll("#scores .picture svg").length>=3);
      assert.equal(await page.evaluate(()=>window.openConnections.size),0);
      // The plot opens its nearest historical run. The score opens the current one.
      await page.click('.point-card[data-model="itty"] .card-score');
      assert.equal(await page.evaluate(()=>window.openConnections.size),1);
      await page.click("#protocol-info summary");
      assert.match(await page.innerText("#method"),/17 voices from a different speech generator/);
      assert.match(await page.innerText("#method"),/31 of 119 calls/);
      await page.click("#before");
      assert.doesNotMatch(await page.innerText("#method"),/different speech generator/);
      await page.click("#protocol-info summary");
      await page.click("#model form button");
      await page.waitForSelector("#model",{state:"hidden"});
      await page.waitForFunction(()=>window.openConnections.size===0);
      const card=page.locator('.point-card[data-model="iterate"]');
      assert.deepEqual(await page.locator("#scores .card-top").evaluateAll(nodes=>nodes.map(n=>n.firstChild.textContent)),
        gameTitles);
      assert.deepEqual(await card.locator(".card-score strong").allTextContents(),["95.6%"]);
      assert.match(await card.getAttribute("aria-label"),/Iterate · 95\.6%/);
      assert.ok(await card.locator(".picture path").count()>=1);
      assert.ok(await card.locator("path").first().getAttribute("d").then(d=>d.includes("C")));
      await card.focus();
      await page.keyboard.press("ArrowLeft");
      assert.match(await card.locator(".bubble").innerText(),/Model 10/);
      for (const key of ["Home","End"]) {
        await page.keyboard.press(key);
        const tip=await card.locator(".bubble").boundingBox(), plot=await card.locator(".picture").boundingBox();
        const x=plot.x+(key==="Home" ? 5 : plot.width-5);
        assert.ok(Math.abs(tip.x+tip.width/2-x)<2 && tip.x>0 && tip.x+tip.width<width,
          "Tooltip follows "+key+" at "+x+"px, got "+JSON.stringify(tip));
      }
      await page.keyboard.press("Escape");
      assert.ok(await card.locator(".bubble").isHidden());
      if(engine===webkit) await card.tap();
      else {
        await card.locator(".picture").hover({force:true});
        await card.locator(".bubble").waitFor({state:"visible"});
        await card.click({position:{x:32,y:15}});
      }
      assert.equal(await page.innerText("#model-title"),"Iterate");
      assert.equal(await page.innerText("#try-one"),"Try Iterate");
      for (const size of [{width:320,height:390},{width:375,height:535},{width,height}]) {
        await page.setViewportSize(size);
        await page.waitForFunction(()=>{
          const picture=document.querySelector("#trace .picture");
          const view=picture.querySelector("svg")?.viewBox.baseVal;
          return view && Math.abs(view.height-picture.clientHeight)<1 && Math.abs(view.width-picture.clientWidth)<1;
        });
        const box=await page.locator("#try-one").boundingBox();
        assert.ok(box.y>=0 && box.y+box.height<=size.height-10,"Training action fits "+size.height+"px");
      }
      assert.equal(await page.getAttribute("#word-runs","href"),"/runs?word=iterate");
      assert.equal(await page.getAttribute("#word-costs","href"),"/open?word=iterate#costs");
      assert.match(await page.innerText("#which"),/Model 11.*In use/);
      assert.deepEqual(await page.locator("#trace .rate-key").allTextContents(),["False positives","False negatives"]);
      assert.deepEqual(await page.locator("#trace .error-rates b").allTextContents(),["0.94%","7.92%"]);
      assert.match(await page.innerText("#metrics"),/12 \/ 1270[\s\S]*131 \/ 1654/);
      assert.match(await page.textContent("#method"),/silent/);
      await page.click("#before");
      assert.match(await page.innerText("#which"),/Model 10/);
      await page.click("#comparison button:last-child");
      assert.match(await page.innerText("#which"),/Model 1 of 11/);
      assert.equal(await page.locator("#comparison button:last-child").getAttribute("aria-pressed"),"true");
      await page.click("#comparison button:nth-child(2)");
      assert.equal(await page.innerText("#trace .fpr b"),"0.94%");
      assert.equal(await page.getAttribute("#trace","aria-valuenow"),"11");
      await page.locator("#trace").focus();
      await page.keyboard.press("End");
      assert.equal(await page.getAttribute("#trace","aria-valuenow"),"11");
      assert.match(await page.innerText("#ratings-link"),/No ratings/);
      assert.match(await page.innerText("#samples"),/No verified/);
      assert.equal(await page.innerText("#n-train"),"0");
      assert.equal(await page.getAttribute("#contribute-quiet","href"),"/?test=quiet&words=iterate");
      assert.equal(await page.locator("#try-pair").count(),0);
      assert.equal(await page.getAttribute("#contribute-endings","href"),"/?test=endings&words=iterate");
      const release=(await (await mf.dispatchFetch(root+"/api/progress")).json()).release;
      const vote={ id:randomUUID(),round:randomUUID(),day:Math.floor(Date.now()/86400000),
        mode:"words", source:"quick",variant:"default",word:"iterate",target:"iterate" };
      const rate=async (revision,label)=>{
        const r=await mf.dispatchFetch(root+"/api/events/"+release,{method:"POST",
          body:JSON.stringify({...vote,label,revision}),headers:{"Content-Type":"application/json"}});
        assert.equal(r.status,200);
      };
      await rate(0,"tp");
      await page.waitForFunction(()=>document.querySelector("#ratings-link").textContent.includes("1 of 1"));
      await rate(1,"fp");
      await page.waitForFunction(()=>document.querySelector("#ratings-link").textContent.includes("0 of 1"));
      assert.deepEqual(messages,["ratings","ratings"]);
      assert.equal(await page.locator("#try-one").getAttribute("href"),"/?test=mix&words=iterate");
      await page.click("#ratings-link");
      await page.waitForSelector("#report:not([hidden])");
      assert.deepEqual(await page.locator("#rate b").allTextContents(),["100.0%","—"]);
      await rate(2,"tp");
      await page.waitForFunction(()=>document.querySelector("#rate .fnr b").textContent==="0.0%");
      assert.deepEqual(await page.locator("#rate b").allTextContents(),["—","0.0%"]);
      assert.equal(await page.innerText("#roundCount"),"1 rated session");
      await page.goto(root+"/?test=1&words=iterate,ok_iterate,ok_jeeves");
      await page.waitForSelector("#scores svg");
      assert.equal(await page.locator(".point-card").count(),2);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
      // A private upload must update the rollout view without changing
      // the independent public rating. Local Miniflare, no production URLs.
      await page.goto(root+"/?test=1&words=computer");
      await page.click(".point-card");
      for(const [group,gain] of [["train",1],["validation",.94],["test",.97]]) {
        const r=await mf.dispatchFetch(root+"/api/recordings",{method:"POST",
          headers:{"Content-Type":recordingType},body:await take(group,gain)});
        assert.equal(r.status,200);
        await page.waitForFunction(group=>document.getElementById("n-"+group).textContent==="2",group);
      }
      assert.match(await page.innerText("#samples"),/Candidate 1/);
      assert.match(await page.innerText("#ratings-link"),/No ratings/);
      assert.match(await page.innerText("#challengers"),/Scores unlock.*Next review around/);
      assert.deepEqual(failures,[]);
    } finally { await browser.close(); }
  });
}
