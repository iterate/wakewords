/** A delayed microphone must not spend its lead-in on a wall clock. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { chromium, webkit } from "playwright-core";
import { ROOT } from "../lib/shipped-path.mjs";
import { findChromium } from "../lib/browser-e2e.mjs";
import { startStaticServer } from "../lib/static-server.mjs";
import { fakeInput } from "../lib/fake-input.mjs";

for (const engine of [webkit, chromium]) {
  test(engine.name() + " waits for actual captured frames before the first speaking prompt", { timeout: 45000 }, async t => {
    const executablePath = engine === webkit ? process.env.WEBKIT_PATH || webkit.executablePath() : findChromium();
    if (!executablePath || !existsSync(executablePath)) return t.skip("Install " + engine.name());
    const site = process.env.WAKEWORDS_URL;
    const server = site ? null : await startStaticServer(path.join(ROOT, "web/public"), 0);
    const origin = site ? new URL(site).origin : "http://127.0.0.1:" + server.address().port;
    const browser = await engine.launch({ executablePath, headless: true,
      args: engine === chromium ? ["--renderer-process-limit=1", "--num-raster-threads=1", "--disable-gpu"] : [],
    });
    try {
      const page = await browser.newPage({ viewport:{ width:375, height:812 }, isMobile:true, hasTouch:true });
      page.setDefaultTimeout(6500);
      const failures = [];
      page.on("pageerror", err => failures.push(err.message));
      await fakeInput(page,{handsFree:true});
      await page.route("**/*", route => {
        const request = route.request();
        if (request.method()==="GET") return route.continue();
        failures.push(request.method()+" "+new URL(request.url()).pathname);
        return route.abort();
      });
      const visible = sel => page.locator(sel).waitFor({ state:"visible" });
      for (const studio of [false,true]) {
        await page.goto(origin + (studio ? "/studio?words=iterate&script=words" : "/?test=1&words=iterate"));
        const button = studio ? "#listenBtn" : "#mic-btn";
        const ready = studio ? '#tele[data-state="positive"]' : "#live.on";
        const waiting = studio ? '#tele[data-state="waiting"]' : "#live.warming";
        await visible(button + ":enabled");
        await page.evaluate(() => {
          // Force the ScriptProcessor path. Leave the real AudioContext
          // running, but control exactly which input samples get delivered.
          window.AudioWorkletNode = undefined;
          const original = window.AudioContext.prototype.createScriptProcessor;
          window.AudioContext.prototype.createScriptProcessor = function (...args) {
            const node = original.apply(this,args);
            const rate = this.sampleRate;
            Object.defineProperty(node, "onaudioprocess", {
              set(f) {
                window.pump = f && (ms => f({ inputBuffer: { getChannelData: () => new Float32Array(Math.round(rate*ms/1000)) } }));
              },
            });
            return node;
          };
        });
        const tap = () => page.locator(button).tap();
        await tap();
        await visible(waiting);
        assert.equal(await page.isDisabled(button),false);
        await tap();
        await page.waitForFunction(() => window.testTrack.readyState === "ended");
        assert.equal(await page.isVisible(ready),false);
        await visible(button + ":enabled");
        await tap();
        await visible(waiting);
        await page.evaluate(() => window.pump(180));
        await page.waitForTimeout(340); // More wall time than the required audio duration.
        assert.equal(await page.isVisible(waiting),true);
        assert.equal(await page.isVisible(ready),false);
        assert.equal(await page.isVisible(studio ? "#nextPromptBtn" : "#deck"),false);
        await page.evaluate(() => window.pump(20));
        await visible(ready);
        assert.match(await page.innerText(studio ? "#teleText" : "#cue"),/Iterate/i);
        assert.equal(await page.isVisible(waiting),false);
        await tap();
        await page.waitForFunction(() => window.testTrack.readyState === "ended");
      }
      assert.deepEqual(failures,[]);
    } finally {
      await browser.close();
      server?.close();
    }
  });
}
