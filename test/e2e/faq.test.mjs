import {test} from "node:test";
import assert from "node:assert/strict";
import {existsSync} from "node:fs";
import {chromium,webkit} from "playwright-core";
import {findChromium} from "../lib/browser-e2e.mjs";
import {testWorker} from "../lib/worker.mjs";

for (const engine of [webkit,chromium]) test(engine.name()+" · FAQ is reachable, readable and keyboard accessible",{timeout:23000},async t=>{
  const phone=engine===webkit, executablePath=phone ? process.env.WEBKIT_PATH || webkit.executablePath() : findChromium();
  if (!executablePath || !existsSync(executablePath)) return t.skip("Install "+engine.name());
  const server=await testWorker();
  t.after(()=>server.dispose());
  const origin=(await server.ready).origin;
  const browser=await engine.launch({executablePath,headless:true,args:phone?[]:
    ["--renderer-process-limit=1","--num-raster-threads=1","--disable-gpu","--mute-audio"]});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:phone?{width:375,height:695}:{width:1160,height:753},isMobile:phone,hasTouch:true});
  page.setDefaultTimeout(4800);
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  await page.goto(origin+"/#mic");
  await page.tap("#more-open");
  await page.tap('#more a[href="/faq"]');
  await page.waitForURL(origin+"/faq");
  await page.waitForSelector("details[open]");
  for (const name of ["favicon.ico","favicon.svg","apple-touch-icon.png"])
    assert.equal(await page.locator(`link[href="/${name}"]`).count(),1,name);
  await page.evaluate(()=>document.fonts.ready);
  assert.match(await page.innerText("main"),/Scotty/);
  assert.match(await page.innerText("main"),/Jonas Templestein/);
  assert.equal(await page.locator("main .wake").first().textContent(),"Computer");
  if (process.env.WAKEWORDS_SCREENSHOTS) await page.screenshot({path:process.env.WAKEWORDS_SCREENSHOTS+"/"+engine.name()+"-faq.png"});
  const cost=page.getByText("Who pays for training?");
  await cost.focus();
  await page.keyboard.press("Enter");
  assert.match(await page.innerText("main"),/16 US cents/);
  assert.equal(await page.locator("a[href='/about#pause']").count(),1);
  const destinations=await page.evaluate(()=>[...new Set([...document.links].filter(l=>l.origin===location.origin).map(l=>l.pathname))]);
  for (const path of destinations) assert.ok((await page.request.get(origin+path)).ok(),path);
  if (phone) await page.setViewportSize({width:320,height:500});
  await page.evaluate(()=>document.querySelectorAll("details").forEach(el=>el.open=true));
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  assert.deepEqual(errors,[]);
});
