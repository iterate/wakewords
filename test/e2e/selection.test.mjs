import { gameWords, gameTitles, gameFiles } from "../lib/roster.mjs";
/** Mobile layout and consent. No microphone or actual feedback service is used. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { chromium, webkit } from "playwright-core";
import { ROOT, readWav } from "../lib/shipped-path.mjs";
import { findChromium } from "../lib/browser-e2e.mjs";
import { startStaticServer } from "../lib/static-server.mjs";

import { turnInput } from "../lib/turn-input.mjs";

const screenshotDir = process.env.WAKEWORDS_SCREENSHOTS;
const site = process.env.WAKEWORDS_URL;

for (const [engine, width, height, colorScheme] of [[webkit, 375, 812, "light"], [chromium, 320, 568, "dark"]]) {
  const name = engine.name();
  test(name + " selected words, standard links and private playback-free tests", { timeout: 120000 }, async (t) => {
    const executablePath = name === "webkit" ? process.env.WEBKIT_PATH || webkit.executablePath() : findChromium();
    if (!executablePath || !existsSync(executablePath)) return t.skip("Install " + name + " to test mobile");
    const server = site ? null : await startStaticServer(path.join(ROOT, "web/public"), 0);
    const origin = site ? new URL(site).origin : "http://127.0.0.1:" + server.address().port;
    const browser = await engine.launch({ executablePath, headless: true,
      args: name === "chromium" ? ["--renderer-process-limit=1", "--num-raster-threads=1", "--disable-gpu"] : [],
    });
    try {
      const page = await browser.newPage({ viewport: { width,height }, hasTouch:true, isMobile:true, colorScheme });
      page.setDefaultTimeout(9500);
      await turnInput(page,{checked:true});
      const ready=async()=>{
        await page.waitForFunction(()=>!!window.feed);
        await page.evaluate(()=>window.gap(420));
        await page.waitForSelector("#live.on");
      };
      const play=async file=>{
        const samples=Array.from(readWav(path.join(ROOT,"test/fixtures",file+".wav")).samples);
        await page.evaluate(pcm=>{window.gap(380); window.feed(pcm); window.gap(420);},samples);
      };
      const calls = [], events = [], errors = [];
      const tap = sel => page.locator(sel).tap();
      const snap = async label => {
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),true);
        if (screenshotDir) await page.screenshot({path:path.join(screenshotDir, name+"-picked-"+label+".png")});
      };
      page.on("pageerror", e => errors.push(e.message));
      await page.route("**/*", route => {
        const r = route.request(), path = new URL(r.url()).pathname;
        if (path.endsWith(".ikww")) calls.push(path);
        if (r.method() !== "POST") return route.continue();
        if (path.startsWith("/api/events/")) events.push(r.postDataJSON());
        else errors.push(path);
        return route.fulfill({json:{ok:true}});
      });
      await page.goto(origin + "/");
      await page.waitForSelector("#mic-btn:enabled");
      await tap("#more-open");
      await tap("#pick-more");
      assert.deepEqual(await page.locator("#pick-words button").allTextContents(),["All words",...gameTitles]);
      await tap('#pick-words [data-word="iterate"]');
      await tap("#pick-copy");
      assert.equal(await page.evaluate(()=>window.copied),origin + "/?test=mix&words=iterate");
      await tap('#pick-words [data-word="jeeves"]');
      await page.selectOption("#pick-mode","commands");
      await tap("#pick-share");
      const invite = origin + "/?test=commands&words=iterate,jeeves";
      assert.equal(await page.evaluate(()=>window.shared),invite);
      assert.equal(await page.locator("#pick-studio").count(),0);
      await snap("invite");
      await tap("#pick-play");
      await page.waitForURL(invite);
      await page.waitForSelector("#mic-btn:enabled");
      assert.equal(await page.locator("#word-grid .word-card").count(),gameWords.length);
      await tap("#more-open");
      assert.ok(!await page.isVisible("#show-code"));
      await tap("#more > .row form button");
      await tap("#share");
      assert.equal(await page.evaluate(()=>window.shared),invite);
      assert.deepEqual(await page.locator("#intro strong").allTextContents(),["Iterate","Jeeves"]);
      assert.match(await page.innerText("#intro"),/Read two practice commands\./);
      await snap("idle");
      await tap("#mic-btn");
      await ready();
      assert.equal(await page.isVisible("#contribute"),false);
      assert.deepEqual([...calls].sort(),gameFiles,"each group downloads just once");
      assert.deepEqual(await page.locator(".word-card.active").evaluateAll(nodes=>nodes.map(n=>n.dataset.word)),
        gameWords,"a focused link changes prompts, never the detectors");
      await play("computer");
      await page.waitForFunction(()=>document.querySelector("#outcome").textContent==="Computer woke up");
      assert.equal(await page.innerText("#incorrect"),"False alarm","A different name fired");
      await tap("#incorrect");
      await page.waitForFunction(()=>document.querySelector("#cue").textContent.includes("Jeeves"));
      assert.deepEqual(events.filter(e=>e.label==="fp").map(e=>e.word),["computer"]);
      await tap("#mic-btn");
      await page.waitForSelector("#local-take:visible");
      await page.reload();
      await tap("#mic-btn:enabled");
      await ready();
      for (const file of ["iterate","jeeves"]) {
        await play(file);
        await page.waitForSelector("#correct:visible");
        await tap("#correct");
      }
      assert.equal(await page.innerText("#cue"),"I got 2 of 2 right");
      await page.waitForFunction(()=>window.testTrack.readyState==="ended");
      await tap("#results summary");
      assert.equal(await page.locator("#results-list .pass").count(),2);
      assert.equal(await page.isVisible("#hint"),false);
      assert.equal(await page.isVisible("#share"),false);
      assert.equal(await page.getAttribute("#more-lines","href"),"/?test=mix&words=iterate,jeeves");
      await tap("#share-score");
      assert.equal(await page.evaluate(()=>window.shared),invite);
      assert.deepEqual(events.filter(x=>x.label==="tp").map(x=>[x.word,x.mode,x.variant]),[
        ["iterate","commands","subset"],["jeeves","commands","subset"],
      ]);
      assert.equal(await page.evaluate(()=>localStorage.getItem("iterate_ww_speaker_id")),null);
      assert.equal(new Set(events.filter(e=>e.label==="tp").map(e=>e.round)).size,1);
      await snap("results");
      await page.goto(origin+"/?test=quiet&word=iterate");
      await page.waitForSelector("#mic-btn:enabled");
      await tap("#mic-btn");
      await ready();
      assert.deepEqual(calls.slice(-gameFiles.length).sort(),gameFiles,"even a single-word link catches cross-fires");
      assert.equal(await page.getAttribute("#progress","aria-valuetext"),"False wake check 1 of 1");
      await page.evaluate(()=>window.readLine());
      assert.equal(await page.innerText("#outcome"),"Stayed asleep");
      await tap("#correct");
      await page.waitForFunction(()=>window.testTrack.readyState==="ended");
      assert.equal(events.at(-1).label,"tn");
      // One quiet line can yield either answer. A real activation on it
      // must never be logged or presented as a missed call.
      await page.goto(origin+"/?test=quiet&word=iterate");
      await tap("#mic-btn:enabled");
      await ready();
      await page.evaluate(()=>window.readLine());
      assert.equal(await page.innerText("#incorrect"),"It missed me");
      assert.equal(await page.innerText("#correct"),"Just talking");
      await play("iterate");
      await page.waitForSelector("body.woke #incorrect");
      assert.equal(await page.innerText("#incorrect"),"False alarm");
      assert.equal(await page.innerText("#outcome"),"Iterate woke up");
      assert.ok(await page.evaluate(()=>["#answer","#outcome","#judge",".word-tile[data-hit]"].every(
        selector=>getComputedStyle(document.querySelector(selector)).opacity==="1"
      )),"The result must be legible as soon as the detector fires");
      assert.equal(await page.innerText(".word-tile[data-hit] i"),"1×","Count the wake without marking it correct");
      await snap("false-alarm");
      await page.keyboard.press("K");
      await page.waitForSelector("body.finished");
      assert.equal(await page.innerText("#cue"),"I woke up by mistake");
      assert.equal(events.at(-1).label,"fp");
      // A failed, optional recording never swallows or doubles a rating.
      let attempts = 0;
      await page.route("**/api/recordings", route => {
        attempts++;
        return route.fulfill({ status:503 });
      });
      const ratings = events.length;
      await page.waitForSelector("body.finished #contribute");
      await tap("#more-open");
      await tap("#again");
      await ready();
      await page.evaluate(()=>window.readLine());
      assert.equal(await page.innerText("#outcome"),"Stayed asleep");
      await tap("#correct");
      await page.waitForSelector("body.finished #contribute");
      await tap("#contribute");
      await tap("#give");
      await page.getByText("We couldn’t confirm the upload.",{exact:true}).waitFor();
      assert.equal(await page.evaluate(()=>window.testTrack.readyState),"ended","even a failed final upload closes the mic");
      assert.equal(attempts,1);
      assert.equal(await page.innerText("#cue"),"I got it right!");
      assert.equal(await page.innerText("#contribute"),"Retry upload");
      assert.equal(await page.getAttribute("#local-take","data-sharing"),"false");
      await tap("#results summary");
      assert.match(await page.innerText("#results-list"), /Stayed quiet/);
      assert.equal(events.length,ratings+1);
      assert.equal(events.at(-1).label,"tn");
      // A community invite can focus a single-head model and still hear
      // every other pack. Never put a lone detector on an extra row.
      await page.goto(origin+"/?test=mix&words=tuckle#mic");
      await page.waitForSelector("#mic-btn:enabled");
      await tap("#mic-btn");
      await ready();
      assert.match(await page.innerText("#cue"),/^Say “Tuckle,/);
      assert.deepEqual(await page.locator("#word-tiles .word-tile").evaluateAll(nodes=>nodes.map(n=>n.dataset.word)),gameWords);
      assert.ok(await page.locator("#word-tiles .word-tile").evaluateAll(nodes=>{
        const rows=new Map();
        for (const node of nodes) {
          const box=node.getBoundingClientRect();
          if (box.right>innerWidth+1 || box.left<0 || box.bottom>innerHeight+1) return false;
          rows.set(box.top,(rows.get(box.top)||0)+1);
        }
        return Math.min(...rows.values())>=2;
      }),"Keep all the meters visible in the in-app browser");
      await tap("#mic-btn");
      await page.goto(origin+"/?test=1&word=OK%20Computer&compare=1");
      await page.waitForSelector("#mic-btn:enabled");
      await tap("#more-open");
      assert.deepEqual(await page.locator("#word-grid .word-name").allTextContents(),gameTitles);
      assert.equal(await page.isVisible("#compare-options"),true);
      assert.equal(await page.isChecked("#compare"),true);
      await tap("#more > .row form button");
      await tap("#share");
      assert.equal(await page.evaluate(()=>window.shared),origin+"/?test=1&words=computer&compare=1");
      await page.goto(origin+"/?test=1&words=nonsense");
      await page.waitForSelector("#notice:not(:empty)");
      assert.equal(await page.isDisabled("#mic-btn"),true);
      assert.equal(await page.locator("#word-grid .word-card").count(),0);
      assert.deepEqual(errors,[]);
    } finally {
      await browser.close();
      server?.close();
    }
  });
}
