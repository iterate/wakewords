// Render the share card with the same chart, benchmark and mascot as /runs.
import { chromium } from "playwright-core";
import { findChromium } from "../test/lib/browser-e2e.mjs";
import { startStaticServer } from "../test/lib/static-server.mjs";
import { plainWords,displayName } from "../web/public/js/links.js";
import { ROOT } from "../test/lib/shipped-path.mjs";

const dest=ROOT+"/web/public";
const browser=await chromium.launch({headless:true,executablePath:findChromium() || undefined,
  args:["--renderer-process-limit=1","--num-raster-threads=1","--disable-gpu","--mute-audio"]});
const server=await startStaticServer(dest,0);
try {
  const page=await browser.newPage({viewport:{width:1200,height:630},colorScheme:"light",reducedMotion:"reduce"});
  await page.goto("http://127.0.0.1:"+server.address().port+"/runs");
  await page.waitForSelector("#monitor .crt-shell image:not([visibility])",{state:"attached"});
  await page.addStyleTag({content:`
    body { width:1200px; height:630px; max-width:none; padding:65px 76px; position:relative; }
    h1 { font-size:86px; line-height:1.04; letter-spacing:-.047em; }
    em { color:var(--green); }
    #monitor { position:absolute; right:-55px; top:85px; width:710px; }
    #spark { width:556px; height:145px; margin-top:34px; }
    #spark svg { width:100%; height:100%; overflow:visible; }
    .legend { display:flex; gap:24px; align-items:center; margin-top:14px; font-size:23px; font-weight:600; }
    .rate-key::before { width:13px; height:13px; }
  `});
  for (const word of plainWords) {
    await page.evaluate(async({word,name})=>{
      const {series,ceiling}=await import("/js/rates.js");
      const {plot}=await import("/js/plot.js");
      const history=await (await fetch("/packs/history.json")).json();
      const {candidateHistory}=await import("/js/candidates.js");
      const rows=series({...history,benchmarksByPack:[candidateHistory]},word);
      const main=document.createElement("main");
      main.innerHTML=`<h1>Are our<br>wake words<br><em>getting better?</em></h1>
        <div id="spark"></div><div class="legend"><em>${name}</em>
        <span class="rate-key fpr">False positives</span><span class="rate-key fnr">False negatives</span></div>`;
      main.append(document.getElementById("monitor"));
      document.body.replaceChildren(main);
      plot(document.getElementById("spark"),rows,{large:true,domain:[0,rows.length-1],high:ceiling(rows)});
    },{word,name:displayName(word)});
    await page.waitForSelector("#spark svg path");
    const suffix=word==="computer" ? "" : "-"+word;
    await page.screenshot({path:dest+"/runs-card"+suffix+".png"});
  }
} finally {
  server.close();
  await browser.close();
}
