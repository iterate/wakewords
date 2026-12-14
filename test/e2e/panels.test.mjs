import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { chromium,webkit } from "playwright-core";
import { findChromium } from "../lib/browser-e2e.mjs";
import { testWorker } from "../lib/worker.mjs";
import { gameWords } from "../lib/roster.mjs";
import { widgetHTML } from "../../tools/widget.mjs";

const html=await widgetHTML();

for (const [engine,width,height] of [[webkit,350,780],[chromium,1280,860]]) {
  test(engine.name()+" · one chart on the site and two canvases",{timeout:45000},async t=>{
    const executablePath=engine===webkit ? process.env.WEBKIT_PATH || webkit.executablePath() : findChromium();
    if (!executablePath || !existsSync(executablePath)) return t.skip("Install "+engine.name());
    const mf=await testWorker();
    t.after(()=>mf.dispose());
    const root=(await mf.ready).origin;
    const browser=await engine.launch({executablePath,headless:true,args:engine===chromium?
      ["--renderer-process-limit=1","--num-raster-threads=1","--disable-gpu","--mute-audio"]:[]});
    t.after(()=>browser.close());
    const errors=[];
    async function open(w=width,h=height) {
      const page=await browser.newPage({viewport:{width:w,height:h},isMobile:w<500,hasTouch:w<500,
        reducedMotion:"reduce",colorScheme:"dark"});
      page.setDefaultTimeout(6000);
      page.on("pageerror",e=>errors.push(e.message));
      return page;
    }
    const shot=async (page,name)=>{
      if(process.env.WAKEWORDS_SCREENSHOTS)
        await page.screenshot({path:process.env.WAKEWORDS_SCREENSHOTS+"/"+engine.name()+"-charts-"+name+".png",fullPage:true});
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true,name);
    };
    const read=async (kind,word)=> (await mf.dispatchFetch(root+"/api/charts/"+kind+(word?"?word="+word:""))).json();
    const release=(await (await mf.dispatchFetch(root+"/api/progress")).json()).release;
    const vote={id:randomUUID(),round:randomUUID(),day:Math.floor(Date.now()/86400000),
      mode:"words",source:"quick",variant:"default",word:"iterate",target:"iterate"};
    const rate=async(revision,label)=>{
      const r=await mf.dispatchFetch(root+"/api/events/"+release,{method:"POST",
        body:JSON.stringify({...vote,label,revision}),headers:{"Content-Type":"application/json"}});
      assert.equal(r.status,200);
    };
    await rate(0,"tp");
    const page=await open();
    const reads=[];
    page.on("request",r=>{
      const name=new URL(r.url()).pathname.split("/api/charts/")[1];
      if(name) reads.push(name);
    });
    const sample={word:"iterate",started:1796425200123,finished:1796425200800,run:4,model:"gpt-6.3-astra",
      estimatedNanoUSD:25400000,inputTokens:1700,outputTokens:320,phrases:12};
    await page.route("**/api/charts/runs*",route=>route.fulfill({json:{panel:"runs",source:"analytics",word:"",release,
      rows:[sample,{...sample,word:"mom",released:true},{...sample,word:"oi",calibrated:true},{...sample,word:"garple",phrases:0,action:"wait"}]}}));
    await page.goto(root+"/charts");
    await page.waitForSelector(".cards svg");
    await page.waitForSelector(".feed a");
    await page.waitForSelector("[data-panel=feedback] .bars");
    await page.waitForSelector("[data-panel=training] .graph svg");
    assert.equal(await page.locator(".cards .point-card").count(),gameWords.length);
    assert.match(await page.innerText(".feed"),/1,700 in · 320 out/);
    assert.match(await page.innerText(".feed"),/Calibration updated/);
    assert.match(await page.innerText(".feed"),/Weights published/);
    assert.match(await page.locator(".receipt").first().getAttribute("href"),/\/runs\?word=iterate&run=4&pack=/);
    assert.deepEqual([...reads].sort(),["feedback","runs","scores","training"]);
    const feedback=page.locator("[data-panel=feedback]");
    assert.equal(await feedback.locator(".fpr small").innerText(),"No trials");
    assert.equal(await feedback.locator(".fnr small").innerText(),"0 of 1");
    await feedback.locator(".bars button").first().focus();
    assert.match(await feedback.locator(".daily").innerText(),/No ratings/);
    await shot(page,"board");
    const scores=page.locator("[data-panel=scores]");
    await scores.locator("[data-model=computer]").click();
    await scores.locator(".graph svg").waitFor();
    assert.match(await scores.innerText(),/False positives/);
    assert.match(await scores.innerText(),/False negatives/);
    await scores.locator(".graph").press("Home");
    assert.match(await scores.locator(".inspect").innerText(),/Model 1 ·/);
    await scores.locator("summary").click();
    assert.match(await scores.locator("input").inputValue(),/widget\("scores", "computer"\)/);
    await scores.locator("summary").click();
    await page.selectOption("select[aria-label='Horizontal axis']","usd");
    const beforeVote=reads.length;
    await rate(1,"fp");
    await page.waitForFunction(()=>document.querySelector("[data-panel=feedback] .fpr b")?.textContent==="100.00%");
    assert.match(await scores.locator(".inspect").innerText(),/Model 1 ·/);
    assert.equal(await feedback.locator(".fpr small").innerText(),"1 of 1");
    assert.deepEqual(reads.slice(beforeVote).sort(),["feedback","training"]);
    assert.equal(await feedback.locator(".fnr small").innerText(),"No trials");
    await shot(page,"drill");
    await page.goto(root+"/charts?panel=scores&word=jeeves");
    await page.waitForSelector(".graph svg");
    assert.equal(await page.locator(".panel").count(),1);
    await page.selectOption("select[aria-label='Wake word']","garple");
    await page.waitForSelector(".graph svg");
    assert.ok(page.url().includes("word=garple"));
    await page.reload();
    await page.waitForSelector(".graph svg");
    assert.equal(await page.locator("select[aria-label='Wake word']").inputValue(),"garple");
    await page.close();

    // Run the actual inline HTML, including its bundled charts, with a host
    // providing only the normal bridge capabilities. Never contact a real mind.
    const access=[],links=[],appends=[];
    let ingested=false;
    async function canvas() {
      const p=await open(544,392);
      await p.exposeFunction("readChart",async(facet,method,panel,word)=>{
        access.push([facet,method,panel,word]);
        if (method==="widget") return {type:"events.iterate.com/agent-ui/widget-shown",payload:{panel,word}};
        const value=await read(panel,word);
        return ingested ? {...value,source:"analytics"} : value;
      });
      await p.exposeFunction("addChart",(path,event)=>appends.push({path,event}));
      await p.exposeFunction("openLink",url=>links.push(url));
      await p.addInitScript(data=>{
        const wait=window.setTimeout;
        window.setTimeout=(fn,ms,...args)=>{
          if(ms===70000) window.catchup=fn;
          return wait(fn,ms,...args);
        };
        window.ui={data,path:"/wakewords",key:"wakewords-feedback",onData:fn=>fn(data),
          callFacet:window.readChart,append:window.addChart,open:window.openLink,
          liveState:(path,facet,fn,opts)=>{
            window.signal=delta=>{ if(delta.key===opts.key) fn(delta.state); };
            window.source=[path,facet,opts.key];
            fn({revision:76});
          }};
      },await read("feedback"));
      await p.route("**/embed",r=>r.fulfill({contentType:"text/html",body:html}));
      await p.goto(root+"/embed");
      await p.waitForSelector(".bars");
      assert.deepEqual(await p.evaluate(()=>window.source),["/wakewords","app","wakewords"]);
      return p;
    }
    const a=await canvas(),b=await canvas();
    await b.selectOption("select","iterate");
    await b.waitForSelector(".bars");
    assert.equal(await a.inputValue("select"),"");
    await rate(2,"tp");
    for(const p of [a,b]) {
      await p.evaluate(()=>window.signal({key:"wakewords",state:{revision:77}}));
      await p.waitForFunction(()=>document.querySelector(".fnr b")?.textContent==="0.00%");
    }
    ingested=true;
    assert.equal(await b.locator(".panel").getAttribute("data-source"),"projection");
    await b.evaluate(()=>{window.before=document.querySelector(".bars"); window.catchup();});
    await b.waitForFunction(()=>document.querySelector(".panel").dataset.source==="analytics");
    assert.ok(await b.evaluate(()=>window.before===document.querySelector(".bars")));
    assert.equal(await b.inputValue("select"),"iterate");
    await shot(b,"widget");
    await b.locator(".foot>a").first().click();
    await b.locator("summary").click();
    await b.fill("input","/my-canvas");
    await b.locator("form button").click();
    await b.waitForFunction(()=>document.querySelector("form small").textContent.includes("Added to"));
    assert.equal(appends.length,1);
    assert.equal(appends[0].path,"/my-canvas");
    assert.equal(appends[0].event.payload.word,"iterate");
    assert.deepEqual(links,["https://wakewords.iterate.com/dashboard?word=iterate"]);
    await a.reload();
    await a.waitForFunction(()=>document.querySelector(".fnr b")?.textContent==="0.00%");
    assert.deepEqual(await a.innerText(".error-rates"),await b.innerText(".error-rates"));
    assert.ok(access.every(([f,m,k])=>f==="app" && ["panel","widget"].includes(m) && k==="feedback"));
    assert.deepEqual(errors,[]);
  });
}
