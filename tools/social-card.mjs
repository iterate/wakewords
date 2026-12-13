/** Render the link preview and browser icons from the site's own artwork. */
import path from "node:path";
import { logo } from "../web/public/js/crt.js";
import { writeFile } from "node:fs/promises";
import { chromium } from "playwright-core";
import { findChromium } from "../test/lib/browser-e2e.mjs";
import { startStaticServer } from "../test/lib/static-server.mjs";
import { ROOT } from "../test/lib/shipped-path.mjs";

const dest = path.join(ROOT,"web/public");
await writeFile(path.join(dest,"voice.svg"),logo+"\n");
const browser = await chromium.launch({
  headless:true, executablePath:findChromium() || undefined,
  args:["--renderer-process-limit=1","--num-raster-threads=1","--disable-gpu","--mute-audio"],
});
const server = await startStaticServer(dest,0);
try {
  const page = await browser.newPage({
    viewport:{ width:1200, height:630 }, colorScheme:"light", reducedMotion:"reduce",
  });
  await page.goto("http://127.0.0.1:" + server.address().port);
  await page.waitForSelector("#face svg",{state:"attached"});
  const images = await page.evaluate(async () => {
    const face = new Image(), logo = new Image();
    face.src = "/favicon.svg";
    logo.src = "/voice.svg";
    await Promise.all([face.decode(), logo.decode()]);
    return [16,32,48,180].map(size => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = size;
      const ctx = canvas.getContext("2d");
      if (size === 180) {
        ctx.fillStyle = "#faf9f5";
        ctx.fillRect(0,0,size,size);
        ctx.drawImage(logo,8,5,164,170);
      } else ctx.drawImage(face,0,0,size,size);
      return canvas.toDataURL().split(",")[1];
    });
  });
  const pngs = images.map(data => Buffer.from(data,"base64"));
  await writeFile(path.join(dest,"apple-touch-icon.png"),pngs.pop());
  // ICO directory followed by one transparent PNG for each tab size.
  const directory = Buffer.alloc(6 + 16 * pngs.length);
  directory.writeUInt16LE(1,2);
  directory.writeUInt16LE(pngs.length,4);
  let offset = directory.length;
  pngs.forEach((png,i) => {
    const at = 6 + 16 * i;
    directory[at] = directory[at+1] = png.readUInt32BE(16);
    directory.writeUInt16LE(1,at+4);
    directory.writeUInt16LE(32,at+6);
    directory.writeUInt32LE(png.length,at+8);
    directory.writeUInt32LE(offset,at+12);
    offset += png.length;
  });
  await writeFile(path.join(dest,"favicon.ico"),Buffer.concat([directory,...pngs]));
  await page.evaluate(() => {
    const face = document.getElementById("face");
    document.body.classList.remove("home");
    face.dataset.pose="listen";
    face.style.width = "620px"; // Ignore responsive sizing on the landing page.
    const title = document.createElement("h1");
    title.append("Let’s train",document.createElement("br"),"wake words",document.createElement("br"),"together.");
    document.body.replaceChildren(title,face);
  });
  await page.addStyleTag({ content: `
    body { width:1200px; height:630px; position:relative; padding:0; }
    h1 { position:absolute; left:78px; top:153px; margin:0; font:720 94px/1.08 var(--ui); letter-spacing:-.038em; word-spacing:.045em; }
    #face { position:absolute; right:-5px; top:125px; }
  ` });
  await page.screenshot({ path:path.join(dest,"wake-card.png") });
} finally {
  server.close();
  await browser.close();
}
