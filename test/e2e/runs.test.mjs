import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chromium,webkit } from "playwright-core";
import { findChromium } from "../lib/browser-e2e.mjs";
import { gameWords } from "../lib/roster.mjs";
import { testWorker } from "../lib/worker.mjs";
import { take } from "../lib/contribution.mjs";
import { charts } from "../../web/insights.ts";
import trial from "../../web/public/packs/replay.json" with { type:"json" };
import usage from "../../web/bootstrap-usage.json" with { type:"json" };

for (const [engine,width,height] of [[webkit,320,640],[chromium,1200,820]]) {
  test(engine.name()+" · public runs, matched scores and durable links",{timeout:45000},async t=>{
    const executablePath=engine===webkit ? process.env.WEBKIT_PATH || webkit.executablePath() : findChromium();
    if (!executablePath || !existsSync(executablePath)) return t.skip("Install "+engine.name());
    const mf=await testWorker();
    t.after(()=>mf.dispose());
    const root=(await mf.ready).origin;
    const browser=await engine.launch({executablePath,headless:true,args:engine===chromium?
      ["--renderer-process-limit=1","--num-raster-threads=1","--disable-gpu","--mute-audio"]:[]});
    t.after(()=>browser.close());
    const page=await browser.newPage({viewport:{width,height},isMobile:width<500,hasTouch:width<500,
      reducedMotion:"reduce",colorScheme:width<500?"dark":"light"});
    page.setDefaultTimeout(7000);
    const errors=[],requests=[];
    page.on("pageerror",e=>errors.push(e.message));
    page.on("request",r=>requests.push(r.method()+" "+new URL(r.url()).pathname));
    const shot=async state=>{
      if (process.env.WAKEWORDS_SCREENSHOTS) await page.screenshot({path:process.env.WAKEWORDS_SCREENSHOTS+"/"+engine.name()+"-runs-"+state+".png",fullPage:true});
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true,state);
    };
    const bill=await (await mf.dispatchFetch(root+"/api/open/costs/computer")).json();
    const first=trial.words.computer.network;
    const part=(stage,units={},build=null)=>({stage,units,charge:1000,build,status:"done"});
    const record=(run,parts)=>({run,day:20799,method:bill.method,parts,estimatedNanoUSD:1000*parts.length});
    bill.models=[{id:first,kind:"ikww1",run:1,created:Date.UTC(2026,11,14),fitMs:100,measuredNanoUSD:5000,volunteers:{ms:1000}}];
    const receipts=[
      record(3,[part("context",{planWait:1}),part("planner",{modelCalls:1})]),
      record(2,[part("context"),part("network",{trainingClips:15},"1".repeat(64))]),
      record(1,[part("context",{planTrain:1}),part("planner",{modelCalls:1}),part("network",{trainingClips:16},first)]),
    ];
    const started=Date.UTC(2026,11,14,5,12,3,456), model="gpt-6.3-astra";
    const firstRun=receipts.at(-1);
    const message="We have eight positives and eight negatives. Try shorter commands next. <script>blocked</script>";
    firstRun.parts[1].units={modelInput:1796,modelOutput:80,reasoning:10,astraCached:512};
    firstRun.log=[
      {kind:"run.started",at:started},
      {kind:"agent.requested",at:started+34,model},
      {kind:"agent.replied",at:started+5503,model,message,added:3},
      {kind:"trainer.finished",at:started+8121},
      {kind:"run.finished",at:started+8173},
    ];
    await page.route("**/api/open/costs/computer*",async route=>{
      const before=Number(new URL(route.request().url()).searchParams.get("runBefore") || Number.MAX_SAFE_INTEGER);
      const runs=receipts.filter(r=>r.run<before);
      // Rebuild the server-side comparison when a test publishes a model.
      const series=(await charts({...bill,runs},runs)).series;
      return route.fulfill({json:{...bill,runs,series}});
    });
    await page.addInitScript(()=>Object.defineProperty(navigator,"share",{value:async({url})=>{window.sharedURL=url;}}));
    await page.goto(root+"/runs");
    await page.waitForSelector("#plot svg path");
    assert.equal(await page.locator("#runs .run").count(),3);
    assert.equal(await page.inputValue("#comparison"),"Standalone");
    assert.match(await page.innerText("#protocol"),/One detector/);
    assert.match(await page.innerText("#metrics"),/29 → 300 of 1,270/);
    assert.match(await page.innerText("#metrics"),/130 → 1201 of 1,654/);
    assert.equal(await page.locator("#scores .line").count(),2);
    assert.deepEqual(await page.locator("#word option").evaluateAll(options=>options.map(o=>o.value)),gameWords);
    assert.equal(await page.getAttribute("#costs","href"),"/open?word=computer#costs");
    assert.ok(await page.evaluate(()=>document.querySelector("#chart").getBoundingClientRect().bottom<=innerHeight));
    await shot("standalone");
    for (const key of ["Development","Noise"]) {
      await page.selectOption("#comparison",key);
      const trials=usage.originals.comparison.models;
      assert.equal(await page.locator("#scores .line").count(),trials.length);
      assert.match(await page.innerText("#first"),/Foundation/);
      assert.doesNotMatch(await page.innerText("#last"),/Live/);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
    }
    await page.selectOption("#comparison","History");
    assert.match(await page.innerText("#metrics"),/65 → 31 of 1,270/);
    assert.match(await page.innerText("#metrics"),/91 → 130 of 1,654/);
    assert.equal(await page.locator("#scores .line").count(),11);
    assert.match(await page.innerText("#run-3 summary"),/Chose to wait/);
    const study=bill.initial.study.fits;
    assert.equal(await page.locator("#fits .line").count(),bill.initial.fits.length+study.length);
    assert.equal(await page.locator("#fits .fit").count(),study.length);
    for(const suffix of ["ikww","npz"]) {
      const href=await page.locator('#fits .fit a[href$=".'+suffix+'"]').first().getAttribute("href");
      assert.match(href,new RegExp("^/packs/bootstrap/[a-f0-9]{64}\\."+suffix+"$"));
    }
    assert.equal(await page.locator("#fits .line:not(.fit) a").first().getAttribute("href"),"/open?word=computer&build="+bill.initial.fits.at(-1).fit+"#models");
    await shot("list");
    await page.locator("#chart").press("Home");
    assert.match(await page.innerText("#model"),/Model 1 ↗/);
    await page.locator("#chart").press("ArrowRight");
    assert.match(await page.innerText("#model"),/Model 2 ↗/);
    await page.selectOption("#comparison","Detectors");
    assert.match(await page.innerText("#metrics"),/40\.47%/);
    assert.equal(await page.locator("#scores .line").count(),2);
    await page.selectOption("#filter","training");
    assert.equal(await page.isVisible("#run-3"),false);
    await page.click("#run-2 summary");
    assert.match(await page.innerText("#run-2"),/No comparable score/);
    assert.equal(await page.locator("#run-1[open]").count(),1);
    assert.match(await page.innerText("#run-1"),/16 training clips/);
    receipts.unshift(record(4,[part("context"),part("planner",{modelCalls:1})]));
    await page.evaluate(()=>window.dispatchEvent(new Event("online")));
    await page.waitForSelector("#run-4",{state:"attached"});
    assert.equal(await page.isVisible("#run-4"),false);
    assert.equal(await page.isVisible("#run-1 ol"),true);
    assert.equal(await page.inputValue("#comparison"),"Detectors");
    const pin=await page.getAttribute("#run-1 .meta a","href");
    assert.equal(pin,"/runs?word=computer&run=1&pack="+bill.release.slice(0,12));
    await page.click("#run-1 .meta a");
    await page.waitForSelector("#run-1[open] ol");
    assert.equal(await page.locator("#runs .run").count(),1);
    assert.equal(await page.innerText("#run-1 blockquote"),message);
    assert.equal(await page.locator("#run-1 script").count(),0);
    assert.equal(await page.getAttribute("#run-1 time","datetime"),"2026-12-14T05:12:03.456Z");
    assert.match(await page.innerText("#run-1 .journal"),/gpt-6.3-astra/);
    assert.match(await page.innerText("#run-1 .tokens"),/1,876 tokens · 1,796 in · 80 out · 512 cached · 10 reasoning/);
    assert.equal(await page.inputValue("#comparison"),"Standalone");
    assert.equal(await page.evaluate(()=>scrollY),0);
    await page.click("#share");
    assert.equal(await page.evaluate(()=>window.sharedURL),root+pin);
    assert.equal(await page.getAttribute("#run-1 ol a","href"),"/open?word=computer&build="+first+"#models");
    assert.equal(await page.getAttribute("#run-1 .meta a","href"),"/api/open/methods/"+bill.method+".md");
    await shot("run");
    await page.goto(root+"/runs?word=computer&before=3");
    await page.waitForSelector("#run-2 summary");
    assert.equal(await page.locator("#runs .run").count(),2);
    assert.equal(await page.getAttribute("#pages a","href"),"/runs?word=computer");
    await page.goto(root+pin.replace(bill.release.slice(0,12),"000000000000"));
    await page.waitForSelector("#status a");
    assert.match(await page.innerText("#status"),/isn’t available/);
    assert.equal(await page.isVisible("#runs"),false);
    // Pin the earlier of two results that use the same validation clips.
    // The receipt query can be paged independently of the score history.
    for (const run of [5,6]) {
      const id=String(run).repeat(64);
      bill.models.unshift({run,id,kind:"ikww1",cohort:"fixed",validationBrowsers:3,volunteers:{ms:500},
        metrics:{protocol:"one-wake-v1",signals:10,negatives:10,correct:run,quiet:9}});
      receipts.unshift(record(run,[part("network",{trainingClips:24},id)]));
    }
    await page.goto(root+"/runs?word=computer&run=5");
    await page.waitForSelector("#run-5[open] ol");
    assert.equal(await page.getAttribute("#chart","aria-valuenow"),"1");
    assert.equal(await page.getAttribute("#model","href"),"/open?word=computer&build="+"5".repeat(64)+"#models");
    await page.goto(root+"/runs?word=computer&run=2");
    await page.waitForSelector("#run-2[open] ol");
    assert.equal(await page.isVisible("#progress"),false);
    await page.click("#play");
    await page.selectOption("#word","jeeves");
    await page.waitForSelector("#empty");
    assert.equal(await page.inputValue("#word"),"jeeves");
    assert.match(await page.innerText("#empty"),/No scheduled agent runs/);
    await page.selectOption("#word","garple");
    await page.waitForSelector("#original");
    assert.equal(await page.inputValue("#word"),"garple");
    await page.locator("#original summary").click();
    assert.match(await page.innerText("#fit-note"),/Gemini speech requests/);
    assert.match(await page.innerText("#fits"),/epochs.*quantized.*seed/);
    assert.match(await page.innerText("#fits"),/UTC/);
    for (const suffix of ["npz","ikww"]) {
      const uri=await page.locator('#fits a[href$=".'+suffix+'"]').first().getAttribute("href");
      const response=await mf.dispatchFetch(root+uri);
      assert.equal(response.status,200);
      assert.ok((await response.arrayBuffer()).byteLength>100000);
    }
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
    await page.selectOption("#word","tuckle");
    await page.waitForSelector("#original");
    await page.selectOption("#comparison","Noise");
    assert.match(await page.innerText("#protocol"),/\+6 dB/);
    assert.equal(await page.innerText("#first"),"Live");
    const candidates=usage.tuckle.comparison.models;
    const latest=candidates.at(-1).model;
    assert.equal(await page.innerText("#last"),latest[0].toUpperCase()+latest.slice(1));
    assert.match(await page.getAttribute("#model","href"),/-stress\.json$/);
    await shot("noise");
    // A slow catalog must never let someone following this link download
    // the unrelated starter pack, even for a single click.
    let release;
    const held=new Promise(resolve=>{release=resolve;});
    await page.route("**/packs/index.json",async route=>{await held;await route.continue();});
    const catalog=page.waitForRequest("**/packs/index.json");
    await page.click("#models");
    await catalog;
    try {
      await page.waitForSelector("#loading");
      assert.equal(await page.isVisible("#pack"),false);
      assert.equal(await page.getAttribute("#pack","href"),null);
      assert.equal(await page.inputValue("#word"),"tuckle");
    } finally { release(); }
    await page.waitForSelector("#candidates details");
    assert.equal(await page.isVisible("#loading"),false);
    assert.match(await page.getAttribute("#pack","href"),/\/packs\/tuckle\.ikww$/);
    assert.equal(await page.locator("#candidates > details").count(),candidates.length-1);
    const firstTrial=page.locator("#candidates details").first();
    await firstTrial.locator(":scope > summary").click();
    const href=await firstTrial.locator('a[href*="&build="]').getAttribute("href");
    await page.goto(root+href);
    await page.waitForSelector("#candidates details[open]");
    for(const suffix of ["ikww","npz"]) {
      const path=await page.locator('#candidates details[open] a[href$=".'+suffix+'"]').getAttribute("href");
      const response=await mf.dispatchFetch(root+path);
      assert.equal(response.status,200);
      assert.ok((await response.arrayBuffer()).byteLength>100000);
    }
    await shot("downloads");
    const id=usage.originals.comparison.models.find(m=>m.model==="pauses").sha256;
    await page.goto(root+"/open?word=computer&build="+id+"#models");
    const panel=page.locator("#candidates > details[open]");
    const compare=panel.getByRole("button",{name:"Compare on my clips"});
    await compare.waitFor();
    const before=requests.length;
    await compare.click();
    await panel.locator(".clip-check a").waitFor();
    assert.match(await panel.locator(".clip-check").innerText(),/No recent rated clips/);
    assert.ok(!requests.slice(before).some(path=>path.endsWith(".ikww")));
    // Real WASM detectors on fixture audio. The second take also has one
    // unconfirmed automatic miss, which must not count as a player rating.
    for(const automatic of [false,true]) {
      const encoded=Buffer.from(await take("train",1,undefined,automatic)).toString("base64");
      assert.equal(await page.evaluate(async encoded=>{
        const {SessionShelf}=await import("/js/sessions.js");
        const raw=Uint8Array.from(atob(encoded),c=>c.charCodeAt(0)), start=raw.indexOf(10);
        const {events}=JSON.parse(new TextDecoder().decode(raw.subarray(0,start)));
        return new SessionShelf().save({id:events[0].sessionId,events,audio:raw.slice(start+1).buffer});
      },encoded),true);
    }
    const startReplay=requests.length;
    await compare.focus();
    await page.keyboard.press("Enter");
    const table=panel.locator(".clip-check table");
    await table.waitFor();
    assert.deepEqual(await table.locator("tr").nth(1).locator("td").allTextContents(),["0 / 2","0 / 1"]);
    assert.match(await table.locator("tr").nth(2).innerText(),/Pauses\s+\d \/ 2\s+\d \/ 1/);
    assert.deepEqual(requests.slice(startReplay).filter(path=>path.endsWith(".ikww")),
      ["GET /packs/computer.ikww","GET /packs/bootstrap/"+id+".ikww"]);
    assert.equal(await page.evaluate(async()=>{
      const {SessionShelf}=await import("/js/sessions.js");
      const {rows}=await new SessionShelf().list();
      return rows.length===2 && rows.every(r=>r.revision===1 && !r.receipt && !r.pending);
    }),true);
    await shot("local-replay");
    const earlier=requests.length;
    await page.goto(root+"/open?word=tuckle#costs");
    await page.click('#cohorts [data-key="Development"]');
    await page.selectOption("#axis","usd");
    assert.match(await page.innerText("#scored-on"),/Synthetic voices/);
    assert.doesNotMatch(await page.innerText("#scored-on"),/volunteer/);
    assert.match(await page.innerText("#result"),/\$0.023/);
    assert.equal(await page.isVisible("#six"),false);
    await shot("spending");
    assert.deepEqual(requests.slice(earlier).filter(r=>/\/packs\/(models|index)\.json|checkpoints/.test(r)),[]);
    assert.deepEqual(requests.filter(r=>r!=="GET /js/sessions.js" &&
      (!r.startsWith("GET ") || /owner|sessions|clips|phrases|recordings/.test(r))),[]);
    assert.deepEqual(errors,[]);
  });
}
