/** Mobile layout and consent. No microphone or actual feedback service is used. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { chromium, webkit } from "playwright-core";
import { ROOT, readWav } from "../lib/shipped-path.mjs";
import { findChromium } from "../lib/browser-e2e.mjs";
import { startStaticServer } from "../lib/static-server.mjs";

const synthetic = Array.from(readWav(path.join(ROOT, "test/fixtures/computer.wav")).samples);
const screenshotDir = process.env.WAKEWORDS_SCREENSHOTS;
const site = process.env.WAKEWORDS_URL;

async function fakeInput(page) {
  await page.addInitScript((pcm) => {
    const RealContext = window.AudioContext || window.webkitAudioContext;
    window.AudioContext = class extends RealContext {
      constructor(options) {
        super(options);
        window.testContext = this;
        if (location.pathname.includes("join") && this.audioWorklet) {
          this.audioWorklet.addModule = async () => { throw new Error("Simulated module failure"); };
        }
      }
    };
    // Play the synthetic fixture through a real MediaStream, microphone graph,
    // browser resampler and WASM. This also works in WebKit without a fake device.
    const capture = async () => {
      if (window.denied) throw new DOMException("Not allowed", "NotAllowedError");
      const ctx = window.testContext;
      const sink = ctx.createMediaStreamDestination();
      window.testTrack = sink.stream.getAudioTracks()[0];
      window.speak = (miss = false, audio = pcm) => {
        const buffer = ctx.createBuffer(1, miss ? 11200 : audio.length, 16000);
        const samples = buffer.getChannelData(0);
        if (miss) {
          for (let i = 0; i < samples.length; ++i) samples[i] = .05 * Math.sin(2*Math.PI*220*i/16000);
        } else samples.set(audio.map((n) => n / 32768));
        const source = ctx.createBufferSource();
        source.buffer = buffer;
        source.connect(sink);
        window.finishedSpeaking = new Promise((resolve) => { source.onended = () => resolve(true); });
        source.start(ctx.currentTime + .3);
      };
      return sink.stream;
    };
    Object.defineProperty(navigator, "mediaDevices", { value: { getUserMedia: capture } });
    Object.defineProperty(navigator, "share", { value: async (options) => { window.shared = options.url; } });
    Object.defineProperty(navigator, "clipboard", { value: { writeText: async (s) => { window.copied = s; } } });
  }, synthetic);
}

for (const [engine, width, height, colorScheme] of [[webkit, 375, 812, "light"], [chromium, 320, 568, "dark"]]) {
  const name = engine.name();
  test(name + " phone viewport, guided feedback, permission recovery, retry and stop", { timeout: 120000 }, async (t) => {
    const executablePath = name === "webkit" ? process.env.WEBKIT_PATH || webkit.executablePath() : findChromium();
    if (!executablePath || !existsSync(executablePath)) return t.skip("Install " + name + " to test mobile");
    const server = site ? null : await startStaticServer(path.join(ROOT, "web/public"), 0);
    const origin = site ? new URL(site).origin : "http://127.0.0.1:" + server.address().port;
    const browser = await engine.launch({ executablePath, headless: true,
      args: name === "chromium" ? ["--renderer-process-limit=1", "--num-raster-threads=1", "--disable-gpu"] : [],
    });
    const errors = [], uploads = [], ballots = [];
    const page = await browser.newPage({ viewport: { width, height }, hasTouch: true, isMobile: true, colorScheme });
    page.setDefaultTimeout(8000);
    const tap = (selector) => page.locator(selector).tap();
    const visible = (selector) => page.locator(selector).waitFor({ state: "visible" });
    const capture = async (state) => {
      if (screenshotDir) await page.screenshot({ path: path.join(screenshotDir, name + "-" + state + ".png") });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, state);
    };
    page.on("pageerror", (error) => errors.push(error.message));
    try {
      await fakeInput(page);
      await page.route("**/*", async (route) => {
        const r = route.request();
        const target = new URL(r.url()).pathname;
        if (target.startsWith("/api/ratings/")) {
          if (r.method() === "GET") return route.fulfill({ json: {
            pack_sha256: target.split("/").pop(), tests: 1, ratings: 1,
            by_word: { computer: { correct: 0, missed: 1, incorrect: 0, quiet: 0 } },
          } });
          ballots.push({ target, card: r.postDataJSON() });
          if (ballots.length === 1) return route.fulfill({ status: 503 });
          return route.fulfill({ json: { ok: true, count: r.postDataJSON().answers.length } });
        }
        if (r.method() !== "POST") return route.continue();
        const pathname = new URL(r.url()).pathname;
        uploads.push({ pathname, body: r.postDataJSON() });
        return uploads.length === 1 ? route.fulfill({ status: 503 }) :
          route.fulfill({ json: { ok: true, id: "accepted", stats: {} } });
      });
      await page.goto(origin + "/?test=1");
      await visible("#mic-btn:enabled");
      await capture("start");
      await tap("#share");
      assert.equal(await page.evaluate(() => window.shared), origin + "/?test=1");
      assert.equal(await page.isChecked("#compare"), false);
      await tap("#compare");
      await tap("#share");
      assert.equal(await page.evaluate(() => window.shared), origin + "/?test=1&compare=1");
      await tap("#show-code");
      await visible("#invite[open]");
      await page.locator("#invite-code").evaluate((image) => image.decode());
      assert.equal(await page.getAttribute("#invite-code", "src"), "/invite/1-compare.png");
      assert.equal(await page.getAttribute("#invite-link", "href"), "https://wakewords.iterate.com/?test=1&compare=1");
      await capture("invite");
      await tap("#invite button");
      assert.equal(await page.isVisible("#invite"), false);
      await page.evaluate(() => { window.denied = true; });
      await tap("#mic-btn");
      await visible("#notice");
      assert.match(await page.innerText("#notice"), /Allow microphone/);
      await page.evaluate(() => { window.denied = false; });
      await tap("#mic-btn");
      await visible("#live.on");
      assert.equal(await page.innerText("#cue"), "Say “Computer”");
      assert.match(await page.innerText("#hint"), /Pause for a second/);
      // A phone call can leave a live track muted indefinitely, even
      // while callbacks keep arriving. Check cleanup and recovery.
      await tap("#contribute");
      await page.evaluate(() => Object.defineProperty(window.testTrack, "muted", { get: () => true }));
      await page.getByText("Microphone interrupted. Tap Try live to restart.").waitFor();
      assert.equal(await page.evaluate(() => window.testTrack.readyState), "ended");
      assert.equal(uploads.length, 0);
      assert.equal(await page.isChecked("#contribute"), false);
      await tap("#mic-btn");
      await visible("#live.on");
      await capture("speak");
      assert.equal(await page.isChecked("#contribute"), false);
      assert.match(await page.innerText("#feedback-note"), /stay on this device/);
      assert.equal(await page.isVisible("#conditions"), false);
      // Consent must also clear the retained clip and pending decisions.
      await page.evaluate(() => window.speak());
      await visible("#correct");
      await page.evaluate(() => window.finishedSpeaking);
      await tap("#missed");
      await visible("#choices");
      await tap("#contribute");
      assert.equal(await page.isVisible("#choices"), false);
      assert.equal(await page.isVisible("#correct"), false);
      assert.match(await page.innerText("#notice"), /Sharing starts now/);
      await tap("#missed");
      assert.equal(await page.locator("[data-missed]").count(), 0);
      assert.match(await page.innerText("#hint"), /No new audio/);
      await tap("#conditions summary");
      for (const key of ["accent", "distance", "background", "first_t"]) assert.equal(await page.inputValue("#test-" + key), "");
      await page.selectOption("#test-accent", "gb");
      await page.selectOption("#test-distance", "far");
      await page.selectOption("#test-background", "quiet");
      await page.selectOption("#test-first_t", "clear");
      await capture("details");
      await tap("#conditions summary");
      assert.equal(uploads.length, 0);
      await page.evaluate(() => window.speak());
      await visible("#correct");
      await capture("judgement");
      assert.equal(uploads.length, 0);
      await tap("#correct");
      await visible("#retry");
      assert.equal(await page.innerText("#saved-count"), "");
      await tap("#retry");
      await page.getByText("1 clip saved", { exact: true }).waitFor();
      assert.equal(uploads.length, 2);
      assert.deepEqual(uploads[0], uploads[1]);
      const { pathname, body } = uploads[0];
      assert.equal(pathname, "/api/models/computer/clips");
      assert.equal(body.label, "tp");
      assert.equal(body.prompt, "computer");
      assert.deepEqual(body.conditions, { accent: "gb", distance: "far", background: "quiet" });
      assert.equal(body.detected_word, "computer");
      assert.equal(Object.keys(body).some((k) => k.includes("previous")), false);
      assert.ok(body.guided && body.is_pos && body.score > 0 && body.activation_ms > 0);
      assert.match(body.pack_sha256, /^[a-f0-9]{64}$/);
      assert.match(body.speaker_id, /^web_/);
      assert.equal(await page.innerText("#cue"), "Say “OK, Computer”");
      // An accidental tap must never upload the last accepted prompt again.
      await tap("#missed");
      assert.equal(await page.locator("[data-missed]").count(), 0);
      assert.match(await page.innerText("#hint"), /No new audio/);
      await page.evaluate(() => window.speak(true));
      await page.waitForTimeout(1500);
      await tap("#missed");
      await capture("missed");
      assert.equal(await page.locator("[data-missed]").count(), 6);
      // Wait longer than the ring buffer. The choice must use the frozen clip.
      await page.waitForTimeout(2800);
      assert.equal(uploads.length, 2);
      await tap('[data-missed="ok_computer"]');
      await page.getByText("2 clips saved", { exact: true }).waitFor();
      assert.equal(uploads[2].body.label, "fn");
      assert.notEqual(uploads[2].body.pcm16_b64, body.pcm16_b64);
      assert.equal(uploads[2].pathname, "/api/models/ok_computer/clips");
      assert.equal(await page.innerText("#cue"), "Say “Iterate”");
      await page.evaluate(() => window.speak());
      await visible("#incorrect");
      assert.match(await page.innerText("#hint"), /If you said “Iterate”, tap Missed a word/);
      await tap("#incorrect");
      await page.getByText("3 clips saved", { exact: true }).waitFor();
      assert.equal(uploads[3].body.label, "fp");
      assert.equal(uploads[3].body.is_pos, false);
      assert.equal(uploads[3].body.text, "");
      assert.equal(uploads[3].body.category, "neg");
      for (const { body: item } of uploads) {
        assert.equal(item.speaker_id, body.speaker_id);
        const bytes = Buffer.from(item.pcm16_b64, "base64");
        assert.ok(bytes.length >= 6400 && bytes.length <= 80000 && bytes.some((b) => b));
      }
      for (let i = 0; i < 4; i++) await tap("#skip");
      assert.match(await page.innerText("#step"), /Complete/);
      assert.match(await page.innerText("#hint"), /1 correct · 1 missed · 4 skipped/);
      await tap("#results summary");
      assert.equal(await page.locator("#results-list li").count(), 6);
      assert.equal(await page.isVisible("#send-ratings"), false, "no second vote for shared clips");
      await tap("#copy-results");
      const copied = await page.evaluate(() => window.copied);
      assert.match(copied, /Computer — Correct\nCurrent · Computer\nPrevious · .+\nOK, Computer — Missed/);
      assert.match(copied, /no model for this phrase/);
      assert.match(copied, /Previous cf8e6b5826/);
      assert.equal(await page.locator("#results-list .comparison").count(), 4);
      assert.match(copied, /1 additional incorrect wake/);
      assert.ok(copied.includes(body.pack_sha256.slice(0, 10)));
      assert.ok(!copied.includes(body.speaker_id) && !copied.includes(body.pcm16_b64));
      await capture("results");
      await tap("#test-next");
      assert.equal(await page.isVisible("#results"), false);
      assert.match(await page.innerText("#step"), /False wake check 1/);
      await tap("#mic-btn");
      assert.equal(await page.evaluate(() => window.testTrack.readyState), "ended");
      assert.equal(uploads.length, 4);
      assert.equal(await page.inputValue("#test-accent"), "");
      assert.equal(await page.inputValue("#test-first_t"), "");
      // A campaign tallies this pack's live feedback separately. The static
      // file and the same contributor can be tested without uploading sound.
      await page.route("**/api/models/computer/checkpoints", (route) => route.fulfill({ json: {
        shared_pack: true, promoted_version: "static", checkpoints: [],
        clip_stats: { total_clips: 15, unique_speakers: 3,
          feedback_by_pack: { [body.pack_sha256]: { correct: 2, missed: 1, incorrect: 0 } } },
      } }));
      await page.goto(origin + (site ? "/c/computer" : "/campaign.html"));
      await visible("#live-summary");
      assert.match(await page.innerText("#live-summary"), /2 correct · 1 missed · 0 incorrect/);
      assert.equal(await page.getAttribute("#join-btn", "href"), "/c/computer/join");
      await capture("campaign");
      await tap("#test-btn");
      await visible("#test-box.on");
      await page.evaluate(() => window.speak());
      await page.getByText("1 detected", { exact: true }).waitFor();
      await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
      assert.equal(await page.evaluate(() => window.testTrack.readyState), "ended");
      assert.equal(uploads.length, 4);
      // A per-word invitation has its own recording UX. Test the same speaker
      // identity, pause mid-clip, resume, and the fallback audio callback.
      await page.goto(origin + (site ? "/c/computer/join" : "/join.html?word=computer"));
      await tap("#start-btn");
      await visible("#view-rec");
      await capture("join");
      await tap("#mic-btn");
      await tap("#pause-btn");
      assert.equal(await page.evaluate(() => window.testTrack.readyState), "ended");
      await tap("#start-btn");
      await visible("#view-rec");
      assert.equal(uploads.length, 4);
      await tap("#mic-btn");
      await page.evaluate(() => window.speak());
      await page.waitForFunction(() => document.querySelector("#step-n").textContent === "2");
      assert.equal(uploads.length, 5);
      assert.equal(uploads[4].body.speaker_id, body.speaker_id);
      assert.equal(uploads[4].body.label, "tp");
      assert.equal(uploads[4].body.category, "pos_solo");
      assert.equal(uploads[4].pathname, pathname);
      await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
      assert.equal(await page.evaluate(() => window.testTrack.readyState), "ended");
      await page.goto(origin + "/?test=quiet");
      await visible("#mic-btn:enabled");
      assert.equal(await page.isChecked("#compare"), false);
      await tap("#share");
      assert.equal(await page.evaluate(() => window.shared), origin + "/?test=quiet");
      await tap("#mic-btn");
      await visible("#live.on");
      assert.match(await page.innerText("#cue"), /My computer froze/);
      await tap("#contribute");
      await tap("#correct");
      assert.match(await page.innerText("#hint"), /Say the sentence first/);
      await page.evaluate(() => window.speak(true));
      await page.waitForTimeout(1500);
      await capture("quiet");
      assert.equal(uploads.length, 5);
      await tap("#correct");
      await page.getByText("1 clip saved", { exact: true }).waitFor();
      assert.equal(uploads[5].body.label, "tn");
      assert.equal("conditions" in uploads[5].body, false);
      assert.equal(uploads[5].body.is_pos, false);
      assert.equal(uploads[5].body.text, "My computer froze.");
      assert.equal(uploads[5].body.category, "neg_mid");
      assert.equal(uploads[5].body.detected_word, undefined);
      await page.evaluate(() => window.speak());
      await visible("#incorrect");
      assert.equal(await page.isVisible("#correct"), false);
      await capture("false-wake");
      await tap("#incorrect");
      await page.getByText("2 clips saved", { exact: true }).waitFor();
      assert.equal(uploads[6].body.label, "fp");
      assert.equal(uploads[6].body.prompt, "ok_computer");
      assert.equal(uploads[6].body.detected_word, "computer");
      assert.equal(uploads[6].pathname, pathname);
      for (let i = 0; i < 5; i++) await tap("#skip");
      assert.match(await page.innerText("#hint"), /1 stayed quiet · 1 false wake · 5 skipped/);
      await tap("#test-next");
      assert.equal(await page.innerText("#cue"), "Say “Computer”");
      await tap("#mic-btn");
      assert.equal(uploads.length, 7);
      await page.goto(origin + "/?test=commands");
      await visible("#mic-btn:enabled");
      await tap("#share");
      assert.equal(await page.evaluate(() => window.shared), origin + "/?test=commands");
      await tap("#mic-btn");
      await visible("#live.on");
      assert.match(await page.innerText("#step"), /Command 1/);
      await tap("#contribute");
      const prompt = await page.innerText("#cue");
      assert.match(prompt, /Computer, set a timer for five minutes/);
      await page.evaluate(() => window.speak());
      await visible("#correct");
      assert.equal(await page.innerText("#cue"), prompt);
      assert.match(await page.innerText("#hint"), /Heard “Computer”/);
      await capture("command");
      assert.equal(uploads.length, 7);
      // Wait for the rest of the spoken command before reading the next prompt.
      // The detector has already fired on its first word.
      await page.evaluate(() => window.finishedSpeaking);
      await tap("#correct");
      await page.getByText("1 clip saved", { exact: true }).waitFor();
      assert.equal(uploads[7].body.category, "pos_cmd");
      assert.equal(uploads[7].body.text, "Computer, set a timer for five minutes.");
      // Two activations in one prompt must surface a possible command-tail
      // wake. Skipping it should send neither recording.
      await page.evaluate(() => window.speak());
      await visible("#incorrect");
      await page.evaluate(() => window.finishedSpeaking);
      await page.waitForTimeout(1100);
      await page.evaluate(() => window.speak());
      await page.getByText(/Heard 2 wakes/).waitFor();
      assert.equal(uploads.length, 8);
      await page.evaluate(() => window.finishedSpeaking);
      await tap("#conditions summary");
      await page.selectOption("#test-background", "people");
      await tap("#conditions summary");
      for (let i = 0; i < 5; i++) await tap("#skip");
      await visible("#results");
      await tap("#test-commands");
      assert.equal(await page.innerText("#cue"), "Say “Computer”");
      await tap("#contribute");
      assert.equal(await page.isChecked("#contribute"), false);
      assert.equal(await page.inputValue("#test-background"), "");
      assert.equal(await page.isVisible("#conditions"), false);
      await page.evaluate(() => window.speak());
      await visible("#correct");
      await page.evaluate(() => window.finishedSpeaking);
      await tap("#correct");
      assert.match(await page.innerText("#notice"), /No clip sent/);
      assert.equal(await page.innerText("#cue"), "Say “OK, Computer”");
      await page.evaluate(() => window.speak(true));
      await page.waitForTimeout(1100);
      await tap("#missed");
      await tap('[data-missed="ok_computer"]');
      for (let i = 0; i < 4; i++) await tap("#skip");
      assert.match(await page.innerText("#hint"), /1 correct · 1 missed · 4 skipped/);
      await tap("#contribute");
      await tap("#mic-btn");
      assert.equal(await page.isChecked("#contribute"), false);
      await visible("#results");
      assert.equal(uploads.length, 8);
      assert.equal(ballots.length, 0);
      await tap("#results summary");
      assert.match(await page.innerText("#send-summary"), /2 unsent ratings/);
      await tap("#send-ratings");
      await page.getByText("Retry without audio", { exact: true }).waitFor();
      await tap("#send-ratings");
      await page.getByText("Ratings sent", { exact: true }).waitFor();
      assert.equal(await page.isDisabled("#send-ratings"), true);
      assert.equal(ballots.length, 2);
      assert.deepEqual(ballots[0], ballots[1]);
      assert.equal(ballots[0].target, "/api/ratings/" + body.pack_sha256);
      const { test_id, ...sent } = ballots[0].card;
      assert.match(test_id, /^[0-9a-f-]{36}$/);
      assert.deepEqual(sent, { mode: "words", answers: [
        { step: 0, word: "computer", label: "tp" },
        { step: 1, word: "ok_computer", label: "fn" },
      ] });
      await capture("ratings-sent");
      let offline = true;
      await page.route("**/api/models/*/checkpoints", (route) => {
        if (offline && route.request().url().includes("/jeeves/")) return route.fulfill({ status: 503 });
        return route.fulfill({ json: { clip_stats: { feedback_by_pack: {
          previous: { correct: 1000, missed: 20, incorrect: 3, quiet: 7 },
          [body.pack_sha256]: { correct: 3, missed: 1, incorrect: 0, quiet: 2 },
        } } } });
      });
      await tap("#community summary");
      await page.getByText(/Couldn’t load all six/).waitFor();
      assert.equal(await page.isVisible("#ratings"), false);
      offline = false;
      await tap("#ratings-refresh");
      await visible("#ratings");
      assert.equal(await page.locator("#ratings-body tr").count(), 6);
      assert.deepEqual(await page.locator("#ratings-body tr").first().locator("td").allTextContents(), ["3", "2", "0", "2"]);
      assert.match(await page.innerText("#ratings-status"), /1 rating without audio/);
      assert.ok((await page.innerText("#ratings-status")).includes(body.pack_sha256.slice(0, 10)));
      await page.locator("#ratings").scrollIntoViewIfNeeded();
      await capture("community");
      assert.equal(uploads.length, 8);

      // Open the actual share link. Walk all six fixtures through one
      // continuous microphone stream with the historical comparison on.
      await page.goto(origin + "/?test=1&compare=1");
      await visible("#mic-btn:enabled");
      assert.equal(await page.isChecked("#compare"), true);
      await tap("#mic-btn");
      await visible("#live.on");
      const prompts = [
        ["computer", "Computer"], ["ok_computer", "OK, Computer"],
        ["iterate", "Iterate"], ["ok_iterate", "OK, Iterate"],
        ["jeeves", "Jeeves"], ["ok_jeeves", "OK, Jeeves"],
      ];
      for (const [file, title] of prompts) {
        assert.equal(await page.innerText("#cue"), "Say “" + title + "”");
        const samples = Array.from(readWav(path.join(ROOT, "test/fixtures", file + ".wav")).samples);
        await page.evaluate((data) => {
          window.speak(false, data);
          return window.finishedSpeaking;
        }, samples);
        await visible("#correct");
        assert.equal(await page.innerText("#cue"), "Heard “" + title + "”");
        await tap("#correct");
      }
      assert.match(await page.innerText("#hint"), /6 correct · 0 missed · 0 skipped/);
      await tap("#mic-btn");
      await tap("#results summary");
      const rows = page.locator("#results-list li");
      assert.equal(await rows.count(), 6);
      for (const [i, [, title]] of prompts.entries()) {
        const comparison = await rows.nth(i).locator(".comparison").allTextContents();
        assert.equal(comparison[0], "Current · " + title);
        assert.match(comparison[1], /^Previous · /);
      }
      await capture("six");
      assert.equal(ballots.length, 2, "finishing an A/B test sends no ratings by default");
      await tap("#send-ratings");
      await page.getByText("Ratings sent", { exact: true }).waitFor();
      assert.equal(ballots.length, 3);
      assert.notEqual(ballots[2].card.test_id, test_id);
      assert.deepEqual(ballots[2].card.answers, prompts.map(([word], step) => ({ step, word, label: "tp" })));
      assert.equal(uploads.length, 8);
      assert.equal(await page.evaluate(() => window.testTrack.readyState), "ended");
      // A second trigger while reading a command, on a different phrase.
      // Mark the trigger once and attribute it to the head that fired.
      await page.goto(origin + "/?test=commands");
      await visible("#mic-btn:enabled");
      await tap("#mic-btn");
      await visible("#live.on");
      for (const file of ["computer", "jeeves"]) {
        const samples = Array.from(readWav(path.join(ROOT, "test/fixtures", file + ".wav")).samples);
        await page.evaluate((data) => { window.speak(false, data); return window.finishedSpeaking; }, samples);
      }
      await page.getByText(/Heard 2 wakes/).waitFor();
      await tap("#incorrect");
      assert.match(await page.innerText("#step"), /Command 2/);
      for (let i = 0; i < 5; i++) await tap("#skip");
      assert.match(await page.innerText("#hint"), /0 correct · 0 missed · 1 false wake · 5 skipped/);
      await tap("#mic-btn");
      await tap("#results summary");
      assert.match(await page.innerText("#results-list"), /Heard “Jeeves”/);
      await tap("#send-ratings");
      await page.getByText("Ratings sent", { exact: true }).waitFor();
      assert.equal(ballots.length, 4);
      assert.equal(ballots[3].card.mode, "commands");
      assert.deepEqual(ballots[3].card.answers, [{ step: 0, word: "jeeves", label: "fp" }]);
      assert.equal(uploads.length, 8);
      assert.deepEqual(errors, []);
    } catch (error) {
      t.diagnostic(JSON.stringify({ errors, notice: await page.textContent("#notice", { timeout: 500 }).catch(() => null) }));
      throw error;
    } finally {
      await browser.close();
      server?.close();
    }
  });
}
