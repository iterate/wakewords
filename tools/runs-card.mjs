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
    html { overflow:hidden; }
    body { overflow:hidden; box-sizing:border-box; margin:0; width:1200px; height:630px; max-width:none; padding:65px 76px; position:relative; }
    h1 { font-size:86px; line-height:1.04; letter-spacing:-.047em; }
    em { color:var(--green); }
    #monitor { position:absolute; right:-55px; top:85px; width:710px; }
    #spark { width:556px; height:145px; margin-top:34px; }
    #spark svg { width:100%; height:100%; overflow:visible; }
    .legend { display:flex; gap:24px; align-items:center; margin-top:14px; font-size:23px; font-weight:600; }
    .rate-key::before { width:13px; height:13px; }
  `});
  for (const word of plainWords) {
    if (process.argv[2] && process.argv[2]!==word) continue;
    await page.evaluate(async({word,name})=>{
      const {series,ceiling,percent}=await import("/js/rates.js");
      const {plot}=await import("/js/plot.js");
      const history=await (await fetch("/packs/history.json")).json();
      const {benchmarksByPack}=await import("/js/candidates.js");
      const rows=series({...history,benchmarksByPack},word);
      const main=document.createElement("main");
      main.innerHTML=`<h1>Are our<br>wake words<br><em>getting better?</em></h1>
        <div id="spark"></div><div class="legend"><em>${name}</em>
        <span class="rate-key fpr">False positives</span><span class="rate-key fnr">False negatives</span></div>`;
      main.append(document.getElementById("monitor"));
      document.body.replaceChildren(main);
      if (rows.length===1) {
        const [row]=rows;
        main.querySelector("h1").innerHTML=`How well<br>does <em>${name}</em><br>listen?`;
        main.querySelector(".legend").remove();
        document.getElementById("spark").innerHTML=`<div class="legend"><span class="rate-key fpr">False positives</span><b>${percent(row.fpr)}</b></div>
          <div class="legend"><span class="rate-key fnr">False negatives</span><b>${percent(row.fnr)}</b></div>
          <div class="legend">First model · Synthetic speech</div>`;
      } else {
        plot(document.getElementById("spark"),rows,{large:true,domain:[0,rows.length-1],high:ceiling(rows)});
      }
    },{word,name:displayName(word)});
    await page.waitForSelector("#spark svg path, #spark .legend");
    await page.evaluate(async()=>{ await document.fonts.ready; await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))); });
    const suffix=word==="computer" ? "" : "-"+word;
    await page.screenshot({path:dest+"/runs-card"+suffix+".png"});
  }
} finally {
  server.close();
  await browser.close();
}
