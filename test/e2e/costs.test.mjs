import { gameTitles } from "../lib/roster.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { chromium,webkit } from "playwright-core";
import { findChromium } from "../lib/browser-e2e.mjs";
import { take } from "../lib/contribution.mjs";
import { recordingType } from "../../web/public/js/recording.js";
import { testWorker } from "../lib/worker.mjs";
import { release } from "../../web/insights.ts";

for (const [engine,width,height] of [[webkit,375,670],[chromium,1200,820]]) {
  test(engine.name()+" · training cost, interactive chart, live timing and method links", {timeout:55000},async t=>{
    const executablePath=engine===webkit ? process.env.WEBKIT_PATH || webkit.executablePath() : findChromium();
    if (!executablePath || !existsSync(executablePath)) return t.skip("Install "+engine.name());
    const mf=await testWorker({fastClock:true});
    t.after(()=>mf.dispose());
    const root=(await mf.ready).origin;
    const browser=await engine.launch({executablePath,headless:true,args:engine===chromium?
      ["--renderer-process-limit=1","--num-raster-threads=1","--disable-gpu"]:[]});
    t.after(()=>browser.close());
    const page=await browser.newPage({viewport:{width,height},isMobile:width<500,hasTouch:width<500});
    const errors=[];
    page.on("pageerror",e=>errors.push(e.message));
    page.setDefaultTimeout(5900);
    const shot=async state=>{
      if (process.env.WAKEWORDS_SCREENSHOTS) await page.screenshot({path:process.env.WAKEWORDS_SCREENSHOTS+"/"+engine.name()+"-costs-"+state+".png"});
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true,state);
    };
    try {
      await page.goto(root+"/open?word=computer#costs");
      const graph=page.locator("#curve");
      await page.waitForSelector("#curve-area svg");
      await page.waitForFunction(()=>!!document.querySelector("#curve-area svg path"));
      const curves=await page.evaluate(async()=>{
        const {cohorts}=await import("/js/costs.js");
        const metrics={protocol:"one-wake-v1",signals:10,correct:7,negatives:10,quiet:9};
        const model={id:"good",kind:"ikww1",metrics,cohort:"fixed",validationBrowsers:3,volunteers:{ms:123}};
        const groups=cohorts({models:[model,{...model,validationBrowsers:2},
          {...model,metrics:{...metrics,signals:9}},{...model,metrics:{...metrics,protocol:"other"}},
          {...model,cohort:"other",metrics:{...metrics,correct:9}}]});
        return [...groups].map(([k,v])=>[k,v.map(p=>p.score)]);
      });
      assert.deepEqual(curves,[["Network · other",[90]],["Network · fixed",[80]]]);
      const replay=await page.evaluate(async()=>{
        const {cohorts}=await import("/js/costs.js");
        const [history,trial,bill]=await Promise.all(["/packs/history.json","/packs/replay.json","/api/open/costs/computer"]
          .map(path=>fetch(path).then(r=>r.json())));
        const row=trial.words.computer;
        const extra={run:1,fitMs:3000,measuredNanoUSD:24000000,volunteers:{ms:9000}};
        bill.models=[{id:row.network,...extra},{id:row.calibration,...extra}];
        const groups=cohorts(bill,history,trial);
        const summary=name=>groups.get(name).map(p=>[p.score.toFixed(2),p.time,p.usd]);
        const series=groups=>[...groups.keys()].sort();
        return {pack:summary("Detectors"),clips:summary("Clips"),
          wrongReference:series(cohorts(bill,history,{...trial,reference:"unknown"})),
          untested:series(cohorts({...bill,models:[{id:"other",...extra}]},history,trial))};
      });
      const independent=["Development","History","Noise"];
      assert.deepEqual(replay,{pack:[["94.85",0,85592500],["34.93",9000,109592500]],
        clips:[["95.56",0,85592500],["91.44",9000,109592500]],wrongReference:independent,untested:independent});
      assert.equal(await page.innerText("#cost-tab"),"Costs");
      assert.equal(await page.getAttribute("#cost-tab","aria-current"),"page");
      assert.match(await page.innerText("#totals"),/\$0\.086/);
      assert.equal(await page.locator("#score-list .line").count(),11);
      assert.equal(await page.locator("#score-list .line strong").count(),22);
      assert.match(await graph.getAttribute("aria-valuetext"),/False positives .*% · False negatives .*%/);
      assert.deepEqual(await page.locator("#error-rates b").allTextContents(),
        await page.locator("#score-list .line:last-child strong").allTextContents());
      assert.equal(await graph.getAttribute("aria-valuenow"),"11");
      await shot("first");
      await page.click("#six summary");
      assert.match(await page.innerText("#combined"),/0 browsers.*\$0.612/);
      await page.click("#six summary");
      await graph.focus();
      await page.keyboard.press("Home");
      assert.equal(await graph.getAttribute("aria-valuenow"),"1");
      await page.keyboard.press("ArrowRight");
      assert.equal(await graph.getAttribute("aria-valuenow"),"2");
      await page.selectOption("#axis","usd");
      assert.equal(await graph.getAttribute("aria-valuenow"),"2");
      assert.match(await page.innerText("#comparison-note"),/reused/);
      await page.selectOption("#axis","at");
      const box=await graph.boundingBox();
      await page.mouse.move(box.x+box.width-7,box.y+35);
      assert.equal(await graph.getAttribute("aria-valuenow"),"11");
      await page.setViewportSize({width:320,height:550});
      await shot("compact");
      await page.click("#results-table summary");
      await page.locator("#score-list button").nth(3).click();
      assert.equal(await graph.getAttribute("aria-valuenow"),"4");
      await page.click("#breakdown summary");
      assert.match(await page.innerText("#breakdown"),/OpenAI generated 150/);
      assert.equal(await page.getAttribute("#cost-data","href"),"/api/open/costs/computer");
      await page.emulateMedia({colorScheme:"dark",reducedMotion:"reduce"});
      await page.locator("#breakdown").scrollIntoViewIfNeeded();
      await shot("detail");
      const body={word:"computer",target:"computer",workMs:6500,position:2,source:"quick",mode:"commands",
        day:Math.floor(Date.now()/86400000),variant:"default",id:randomUUID(),round:randomUUID(),label:"tp",revision:0};
      const response=await mf.dispatchFetch(root+"/api/events/"+release,{method:"POST",
        headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
      assert.equal(response.status,200);
      await page.locator("#practice-time").filter({hasText:"1 timed line"}).waitFor();
      assert.equal(await graph.getAttribute("aria-valuenow"),"4");
      assert.equal(await page.inputValue("#axis"),"at");
      // Only the in-process Worker receives these synthetic examples.
      const submit=async (split,gain)=>{
        const r=await mf.dispatchFetch(root+"/api/recordings",{method:"POST",
          headers:{"Content-Type":recordingType},body:await take(split,gain)});
        assert.equal(r.status,200);
      };
      await submit("train",1);
      await page.waitForSelector("#run-ledger:visible");
      await page.click("#run-ledger > summary");
      await page.locator("#runs summary").first().click();
      await page.locator("#runs a").filter({hasText:"Calibration"}).waitFor();
      assert.match(await page.locator("#runs a").last().getAttribute("href"),/^\/api\/open\/methods\/[a-f0-9]{64}\.md$/);
      assert.match(await page.locator("#runs a").filter({hasText:"Agent log"}).first().getAttribute("href"),
        /^\/runs\?word=computer&run=\d+&pack=[a-f0-9]{12}$/);
      await shot("run");
      await page.locator("#run-ledger > summary").click();
      if (engine===webkit) {
        for (let i=0;i<10;i++) await submit("validation",.84+i*.011);
        await page.locator("#cohorts button").filter({hasText:"Calibration"}).click({timeout:14000});
        await page.selectOption("#axis","time");
        assert.equal(await graph.getAttribute("aria-valuemax"),"1");
        await submit("train",.96);
        await page.waitForSelector('#curve[aria-valuemax="2"]');
        await graph.focus();
        await page.keyboard.press("End");
        assert.match(await page.innerText("#result"),/Calibration 2/);
        assert.deepEqual(await page.locator("#error-rates b").allTextContents(),["0.00%","0.00%"]);
        assert.equal(await graph.evaluate(el=>el.classList.contains("tied")),true);
        await shot("heldout");
      }
      assert.deepEqual(await page.locator("#word option").allTextContents(),gameTitles);
      for (const word of ["iterate","jeeves","ok_computer","ok_iterate","ok_jeeves"]) {
        // Older cost reports keep their own data and a direct URL.
        if (word.startsWith("ok_")) await page.goto(new URL("/open?word="+word+"#costs",page.url()).href);
        else await page.selectOption("#word",word);
        await page.waitForURL("**/open?word="+word+"#costs");
        await page.waitForSelector("#curve-area svg, #status:not(:empty)");
        assert.equal(await page.textContent("#status"),"",word);
        assert.equal(await page.getAttribute("#cost-data","href"),"/api/open/costs/"+word);
        assert.equal(await graph.getAttribute("aria-valuemax"),"11");
        const detail=await page.textContent("#breakdown");
        assert.doesNotMatch(detail,/undefined|NaN|Unknown extracted/);
        assert.match(detail,/additional clips shared/);
        assert.equal(detail.includes("extracted examples"),!word.startsWith("ok_"));
      }
      assert.deepEqual(errors,[]);
    } finally {
      if (errors.length) t.diagnostic(JSON.stringify(errors));
      const status=await page.textContent("#status",{timeout:350}).catch(()=>"");
      if (status) t.diagnostic(status);
    }
  });
}
