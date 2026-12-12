/** Render the link preview using exactly the site's logo, character and type. */
import path from "node:path";
import { chromium } from "playwright-core";
import { findChromium } from "../test/lib/browser-e2e.mjs";
import { startStaticServer } from "../test/lib/static-server.mjs";
import { ROOT } from "../test/lib/shipped-path.mjs";

const dest = path.join(ROOT,"web/public");
const browser = await chromium.launch({
  headless:true, executablePath:findChromium() || undefined,
  args:["--renderer-process-limit=1","--num-raster-threads=1","--disable-gpu"],
});
const server = await startStaticServer(dest,0);
try {
  const page = await browser.newPage({
    viewport:{ width:1200, height:630 }, colorScheme:"light", reducedMotion:"reduce",
  });
  await page.goto("http://127.0.0.1:" + server.address().port);
  await page.waitForSelector("#face svg");
  await page.evaluate(() => {
    const brand = document.querySelector(".brand > a");
    const face = document.getElementById("face");
    const title = document.createElement("h1");
    title.append("Can you",document.createElement("br"),"wake me up?");
    document.body.replaceChildren(brand,title,face);
  });
  await page.addStyleTag({ content: `
    body { width:1200px; height:630px; position:relative; padding:0; }
    body > a { font-size:44px; display:flex; align-items:center; gap:14px; position:absolute;
      left:90px; top:147px; letter-spacing:-.04em; text-decoration:none; font-weight:730; }
    body > a svg { width:48px; height:48px; }
    h1 { position:absolute; left:84px; top:231px; font:720 94px/1.08 var(--ui); letter-spacing:-.038em; word-spacing:.045em; }
    #face { position:absolute; right:42px; top:165px; width:500px; }
  ` });
  await page.screenshot({ path:path.join(dest,"wake-card.png") });
} finally {
  server.close();
  await browser.close();
}
