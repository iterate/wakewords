/**
 * True end-to-end check: headless Chromium, fake microphone fed from a WAV file, the real
 * page (index.html + app.js + processors.js + wakeword.wasm), real getUserMedia constraints,
 * real AudioContext + ScriptProcessorNode resampler. Clicks "Start session", plays the file,
 * and collects detector.activated events plus peak smoothed scores from the page's EventBus.
 */
import { chromium } from "playwright-core";
import path from "node:path";
import { existsSync } from "node:fs";
import { ROOT } from "./shipped-path.mjs";
import { startStaticServer } from "./static-server.mjs";

export function findChromium() {
  for (const p of [process.env.CHROMIUM_PATH, "/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/google-chrome"]) {
    if (p && existsSync(p)) return p;
  }
  return null;
}

export async function runBrowser(wavPath, { seconds, port = 8788, query = "" } = {}) {
  const server = await startStaticServer(path.join(ROOT, "web/public"), port);
  const browser = await chromium.launch({
    executablePath: findChromium(),
    headless: true,
    args: [
      "--use-fake-ui-for-media-stream",
      "--use-fake-device-for-media-stream",
      `--use-file-for-fake-audio-capture=${wavPath}%noloop`,
      "--autoplay-policy=no-user-gesture-required",
    ],
  });
  try {
    const page = await browser.newPage();
    const logs = [];
    page.on("console", (m) => logs.push(m.text()));
    await page.goto(`http://127.0.0.1:${port}/${query}#listen`);
    await page.waitForFunction(() => window.__wakewords?.wwProc?.models?.length > 0, null, { timeout: 15000 });
    await page.evaluate(() => {
      const w = window.__wakewords;
      w.__peaks = {};
      w.__acts = [];
      w.bus.on("detector.frame", (e) => {
        const p = (w.__peaks[e.model] ??= { threshold: e.threshold, peakSmooth: 0, peakMs: 0 });
        if (e.smooth > p.peakSmooth) { p.peakSmooth = e.smooth; p.peakMs = e.tMs; }
      });
      w.bus.on("detector.activated", (e) => w.__acts.push({ model: e.model, tMs: e.tMs, score: e.score }));
    });
    await page.click("#listenBtn");
    await page.waitForFunction(() => window.__wakewords.audioProc.running === true, null, { timeout: 10000 });
    const info = await page.evaluate(() => {
      const a = window.__wakewords.audioProc;
      const t = a.stream?.getAudioTracks?.()[0];
      return { contextRate: a.ctx?.sampleRate, settings: t?.getSettings?.() };
    });
    await page.waitForTimeout(seconds * 1000);
    const result = await page.evaluate(() => {
      const w = window.__wakewords;
      const chunks = w.audioProc.recordedChunks;
      let n = 0;
      for (const c of chunks) n += c.length;
      const pcm = new Int16Array(n);
      let o = 0;
      for (const c of chunks) { pcm.set(c, o); o += c.length; }
      return { peaks: w.__peaks, activations: w.__acts, captured16k: Array.from(pcm) };
    });
    await page.click("#listenBtn").catch(() => {});
    return { ...info, ...result, logs };
  } finally {
    await browser.close();
    server.close();
  }
}
