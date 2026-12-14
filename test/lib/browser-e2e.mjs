/** The real landing page, microphone permission path, AudioWorklet, and shipped WASM. */
import { chromium } from "playwright-core";
import path from "node:path";
import { existsSync } from "node:fs";
import { ROOT } from "./shipped-path.mjs";
import { startStaticServer } from "./static-server.mjs";

export function findChromium() {
  return [process.env.CHROMIUM_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/google-chrome"].find((p) => p && existsSync(p));
}

export async function runBrowser(wavPath, { seconds, legacy=false, url = process.env.WAKEWORDS_URL } = {}) {
  const server = url ? null : await startStaticServer(path.join(ROOT, "web/public"), 0);
  let browser;
  try {
    browser = await chromium.launch({
      executablePath: findChromium(),
      headless: true,
      args: [
        "--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream",
        "--use-file-for-fake-audio-capture=" + wavPath + "%noloop",
        "--renderer-process-limit=1", "--num-raster-threads=1", "--disable-gpu",
      ],
    });
    const page = await browser.newPage();
    const errors = [], posts = [], packs = [];
    page.on("pageerror", (error) => errors.push(error.message));
    // Never inject synthetic ratings into the public dashboard.
    await page.route("**/api/events/**", route => route.fulfill({ json: { ok: true } }));
    page.on("request", (r) => {
      if (r.method() === "POST") {
        const {label,word}=r.postDataJSON();
        posts.push({path:new URL(r.url()).pathname,label,word});
      }
      if (r.url().endsWith(".ikww")) packs.push(new URL(r.url()).pathname);
    });
    // Observe real Chromium media APIs and the rendered cards. No hooks or
    // special test mode in the shipping page, no audio upload or transcription.
    await page.addInitScript(() => {
      sessionStorage.setItem("wake.checked","yes");
      // This continuous test tape cannot wait for spoken instructions. A returning
      // player has already heard them. coach.test.mjs covers first-play mic pauses.
      for (const tip of ["read","judge","multiple"]) sessionStorage.setItem("hint."+tip,"1");
      const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getUserMedia = async (options) => {
        const stream = await original(options);
        window.testTrack = stream.getAudioTracks()[0];
        window.testConstraints = options.audio;
        return stream;
      };
      const NativeContext = window.AudioContext;
      window.AudioContext = class extends NativeContext {
        constructor(...args) { super(...args); window.testContext = this; }
      };
    });
    const target=new URL(url || "http://127.0.0.1:" + server.address().port + "/");
    if (legacy) {
      target.searchParams.set("test","mix");
      target.searchParams.set("words","computer,ok_computer,iterate,ok_iterate,jeeves,ok_jeeves");
    }
    target.hash="mic";
    await page.goto(target.href);
    await page.waitForSelector("#mic-btn:enabled", { timeout: 15000 });
    await page.evaluate(() => {
      window.testHits = [];
      const before = performance.now();
      for (const card of document.querySelectorAll("#word-grid [data-word]")) {
        const badge = card.querySelector(".hits");
        new MutationObserver(() => {
          if (badge.textContent) window.testHits.push({
            model: card.dataset.word, tMs: Math.round(performance.now() - before),
          });
        }).observe(badge, { childList: true });
      }
    });
    await page.click("#mic-btn");
    try {
      await page.waitForSelector("#live.on", { timeout: 15000 });
    } catch {
      throw new Error([await page.textContent("#live-note"), ...errors].join(" "));
    }
    await page.waitForTimeout(seconds * 1000);
    const info = await page.evaluate(() => ({
      contextRate: window.testContext.sampleRate,
      settings: window.testTrack.getSettings(),
      constraints: window.testConstraints,
      activations: window.testHits,
      activeCards: document.querySelectorAll(".word-card.active").length,
    }));
    await page.click("#mic-btn");
    const stopped = await page.evaluate(() => window.testTrack.readyState === "ended" &&
      !document.querySelector("#live.on") && document.querySelector("#mic-label").textContent === "Wake up");
    return { ...info, stopped, errors, posts, packs };
  } finally {
    await browser?.close();
    server?.close();
  }
}
