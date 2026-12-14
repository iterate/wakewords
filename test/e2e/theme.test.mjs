import test from "node:test";
import assert from "node:assert/strict";
import {existsSync,readdirSync} from "node:fs";
import {chromium,webkit} from "playwright-core";
import {findChromium} from "../lib/browser-e2e.mjs";
import {ROOT} from "../lib/shipped-path.mjs";
import {startStaticServer} from "../lib/static-server.mjs";

const folder=ROOT+"/web/public";
const pages=readdirSync(folder).filter(name=>name.endsWith(".html"));

for (const engine of [webkit,chromium]) test(engine.name()+" · the site stays light when the device prefers dark",async t=>{
  const phone=engine===webkit;
  const executablePath=phone ? process.env.WEBKIT_PATH || webkit.executablePath() : findChromium();
  if (!executablePath || !existsSync(executablePath)) return t.skip("Install "+engine.name());
  const server=await startStaticServer(folder,0);
  t.after(()=>server.close());
  const origin="http://127.0.0.1:"+server.address().port;
  const browser=await engine.launch({executablePath,headless:true,
    args:phone ? [] : ["--renderer-process-limit=1","--num-raster-threads=1","--disable-gpu","--mute-audio"]});
  t.after(()=>browser.close());
  const page=await browser.newPage({isMobile:phone,hasTouch:phone,colorScheme:"dark",
    viewport:phone?{width:390,height:690}:{width:1120,height:730},reducedMotion:"reduce"});
  // The palette and initial paint must work before scripts or models arrive.
  await page.route("**/*",route=>{
    const r=route.request();
    if (r.method()!=="GET" || new URL(r.url()).origin!==origin ||
        !["document","stylesheet","image","font"].includes(r.resourceType())) return route.abort();
    return route.continue();
  });
  for (const name of pages) {
    await page.goto(origin+"/"+name,{waitUntil:"load"});
    const colors=await page.evaluate(()=>({
      dark:matchMedia("(prefers-color-scheme:dark)").matches,
      theme:document.querySelector('meta[name=theme-color]')?.content,
      scheme:document.querySelector('meta[name=color-scheme]')?.content,
      paper:getComputedStyle(document.body).backgroundColor,
      controls:getComputedStyle(document.documentElement).colorScheme
    }));
    assert.equal(colors.dark,true,name);
    assert.equal(colors.theme,"#faf9f5",name);
    assert.equal(colors.scheme,"only light",name);
    assert.equal(colors.paper,"rgb(250, 249, 245)",name);
    assert.match(colors.controls,/^(?:only light|light only)$/,name);
  }
});
