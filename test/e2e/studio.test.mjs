import { gameTitles } from "../lib/roster.mjs";
/** Real Web Audio, shipped WASM, IndexedDB and disposable Worker/R2.
 * Even with WAKEWORDS_URL set, a contribution goes only to the local Worker. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { existsSync } from "node:fs";
import path from "node:path";
import { chromium, webkit } from "playwright-core";
import { replay } from "../../tools/replay.mjs";
import { ROOT } from "../lib/shipped-path.mjs";
import { findChromium } from "../lib/browser-e2e.mjs";
import { fakeInput } from "../lib/fake-input.mjs";
import { startStaticServer } from "../lib/static-server.mjs";
import { testWorker } from "../lib/worker.mjs";

for (const [engine, width, height] of [[webkit, 375, 812], [chromium, 320, 568]]) {
  const name = engine.name();
  test(name + " studio: record, recover, correct, explicitly share and delete", { timeout: 105000 }, async t => {
    const executablePath = engine === webkit ? process.env.WEBKIT_PATH || webkit.executablePath() : findChromium();
    if (!executablePath || !existsSync(executablePath)) return t.skip("Install " + name + " to test mobile");
    const mf = await testWorker();
    const bucket = await mf.getR2Bucket("SESSIONS_R2");
    const seen = new Set();
    async function nextRecording() {
      const {objects} = await bucket.list({prefix:"private-recordings/v2/"});
      assert.equal(objects.length,seen.size+1);
      const fresh = objects.filter(o=>!seen.has(o.key));
      assert.equal(fresh.length,1);
      seen.add(fresh[0].key);
      const stored = Buffer.from(await (await bucket.get(fresh[0].key)).arrayBuffer());
      const boundary = stored.indexOf(10);
      const header = JSON.parse(stored.subarray(0,boundary).toString());
      const audio = stored.subarray(boundary+1);
      assert.equal(header.summary.duration_ms*32+44,audio.length);
      return {header,stored,audio};
    }
    const requests = [], failures = [], posts = [], activity = [];
    const server = await startStaticServer(path.join(ROOT, "web/public"), 0, async (req, res) => {

      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      if (req.method==="GET" && req.url==="/api/owner/me") return res.writeHead(401).end();
      if ((req.method === "GET" && req.url.startsWith("/api/phrases?words=")) || req.url === "/api/progress" ||
          req.url==="/api/contribution-status" || /^\/api\/(dashboard|events)\//.test(req.url)) {
        const data = req.method === "POST" ? Buffer.concat(chunks) : undefined;
        const result = await mf.dispatchFetch(origin + req.url, {
          method: req.method, body: data,
          headers: { Origin: req.headers.origin || origin, "Content-Type": "application/json",
            ...(req.headers["x-exclude-round"] ? { "X-Exclude-Round": req.headers["x-exclude-round"] } : {}) },
        });
        if (data && req.url!=="/api/contribution-status") {
          if (result.status !== 200 || req.headers.cookie || req.headers.referer) failures.push("Event " + result.status);
          activity.push(JSON.parse(data));
        }
        return res.writeHead(result.status, { "Content-Type": "application/json" }).end(await result.text());
      }
      requests.push(req.url);
      if (req.url !== "/api/recordings") return res.writeHead(400).end();
      const body = Buffer.concat(chunks);
      const actual = await mf.dispatchFetch(origin + req.url, {
        method: "POST", body, headers: { "Content-Type": req.headers["content-type"], Origin: req.headers.origin || origin },
      });
      posts.push({ status: actual.status, body });
      // The first submission actually arrives. Drop just the confirmation.
      if (posts.length === 1) {
        await actual.text();
        return res.writeHead(503).end();
      }
      res.writeHead(actual.status, { "Content-Type": "application/json" }).end(await actual.text());
    });
    const origin = "http://127.0.0.1:" + server.address().port;
    const browser = await engine.launch({ executablePath, headless: true,
      args: engine === chromium ? ["--renderer-process-limit=1", "--num-raster-threads=1", "--disable-gpu"] : [],
    });
    const context = await browser.newContext({ viewport: { width, height }, hasTouch: true, isMobile: true });
    const page = await context.newPage();
    page.on("pageerror", err => failures.push(err.message));
    page.setDefaultTimeout(9500);
    const tap = selector => page.locator(selector).tap();
    const rate = async (selector,label) => {
      const received = page.waitForResponse(r=>r.url().includes("/api/events/") &&
        r.request().postDataJSON().label===label && r.ok());
      await tap(selector);
      return (await received).request().postDataJSON();
    };
    const visible = selector => page.locator(selector).waitFor({ state: "visible" });
    async function inspectPreview(selector) {
      const before = requests.length;
      await tap(selector);
      const player = page.locator(".recording-preview .preview-take audio");
      await player.waitFor({state:"visible"});
      const hash = await player.evaluate(async audio => {
        audio.muted = true;
        await audio.play();
        const wav = await (await fetch(audio.src)).arrayBuffer();
        return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",wav)));
      });
      await page.waitForFunction(()=>document.querySelector(".recording-preview .preview-take audio").currentTime > .01);
      await tap(".recording-preview .preview-body > details > summary");
      await tap(".recording-preview details details summary");
      await visible(".recording-preview pre:not(:empty)");
      const header = JSON.parse(await page.textContent(".recording-preview pre"));
      await tap(".recording-preview .done");
      await page.waitForSelector(".recording-preview",{state:"detached"});
      assert.equal(requests.length,before,"previewing sends no recording");
      return body => {
        const end = body.indexOf(10);
        assert.deepEqual(JSON.parse(body.subarray(0,end).toString()),header);
        assert.deepEqual(createHash("sha256").update(body.subarray(end+1)).digest(),Buffer.from(hash));
      };
    }
    const snap = async state => {
      const dir = process.env.WAKEWORDS_SCREENSHOTS;
      if (dir) await page.screenshot({ path: path.join(dir, name + "-studio-" + state + ".png") });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), state);
    };
    try {
      await fakeInput(page,{checked:true});
      await page.goto(origin + "/");
      await tap("#more-open");
      await tap("#more[open] #history-link");
      await visible("#view-sessions");
      await tap('a.tab[data-view="listen"]');
      await visible("#listenBtn:enabled");
      assert.equal(await page.locator(".ww-card").count(), 3);
      assert.equal(await page.locator("#transcribeChk").isChecked(), false);
      await snap("idle");
      await tap("#listenBtn");
      await visible('#dock[data-state="active"]');
      await tap("#mute-studio");
      assert.equal(await page.evaluate(()=>window.testTrack.enabled),false);
      await page.evaluate(()=>{window.speak(true);return window.finishedSpeaking;});
      assert.equal(await page.innerText("#recTime"),"00:00");
      await snap("muted");
      await tap("#mute-studio");
      assert.equal(await page.evaluate(()=>window.testTrack.enabled),true);
      await page.evaluate(() => window.speak());
      await visible('[data-model="computer"][data-state="fired"] .right');
      await snap("active");
      await tap('[data-model="computer"] .right');
      assert.equal(await page.locator("#tpCount").textContent(), "1");
      await tap('[data-model="iterate"] .ww-hit');
      assert.equal(await page.locator("#fnCount").textContent(), "1");
      await page.waitForFunction(() => document.querySelector("#autosaveState").textContent === "Saved here");
      await page.evaluate(() => window.speak());
      await visible('[data-state="fired"] .wrong');
      await tap('[data-state="fired"] .wrong');
      await tap("#listenBtn");
      await visible("#review[open]");
      assert.equal(await page.evaluate(() => window.testTrack.readyState), "ended");
      assert.equal(await page.locator("#moments li").count(), 3);
      assert.equal(await page.locator("#uploadCloudBtn").isDisabled(), true);
      assert.deepEqual(requests, []);
      await snap("review");
      assert.equal(await page.evaluate(() => localStorage.getItem("iterate_ww_speaker_id")),null);
      assert.deepEqual(activity.map(v => v.label).sort(), ["fn", "fp", "tp", "wake", "wake"]);
      assert.equal(activity.every(v => v.source === "studio" && v.variant === "subset" && v.mode === "free"), true);
      assert.ok(activity.every(v => Object.keys(v).filter(k=>!["workMs","position"].includes(k)).sort().join(" ") === "day id label mode revision round source target variant word"));
      await tap("#moments li:first-child .replay");
      await page.waitForFunction(() => document.querySelector("#playback").currentTime > .01);
      await tap('#moments li:first-child [data-label="fp"]');
      await tap('#moments li:nth-child(2) [data-label=""]');
      await tap("#jumpToShare");
      await tap("#circumstances summary");
      await page.selectOption('select[name="distance"]', "far");
      await page.selectOption('select[name="first_t"]', "clear");
      const filePromise = page.waitForEvent("download");
      await tap("#dlWavBtn");
      const download = await filePromise;
      assert.match(download.suggestedFilename(), /\.wav$/);
      await tap("#reviewClose");
      await tap('[href="#sessions"]');
      await visible("#sessionList [data-id]");
      await page.reload();
      await visible("#sessionList [data-id]");
      await snap("history");
      await tap("#sessionList [data-id]");
      await visible("#review[open]");
      assert.equal(await page.locator("#moments li").count(), 2);
      assert.equal(await page.locator('#reviewCounts [data-label="fp"] b').textContent(), "2");
      assert.deepEqual(requests, []);
      await tap("#jumpToShare");
      const checkHistory = await inspectPreview("#previewShare");
      assert.equal(await page.evaluate(()=>localStorage.getItem("iterate_ww_speaker_id")),null);
      assert.equal(await page.isChecked("#consent"),false);
      await tap("#consent");
      await snap("opt-in");
      assert.deepEqual(requests, []);
      await tap("#uploadCloudBtn");
      await page.waitForFunction(() => document.querySelector("#uploadCloudBtn").textContent === "Retry sharing");
      assert.equal(posts[0]?.status, 200, "Session validation failed");
      checkHistory(posts[0].body);
      assert.equal(await page.locator("#uploadCloudBtn").isDisabled(), true);
      await tap("#consent");
      await tap("#uploadCloudBtn");
      await page.waitForFunction(() => document.querySelector("#uploadResult").textContent.includes("Receipt"));
      assert.deepEqual(requests, ["/api/recordings", "/api/recordings"]);
      assert.equal(posts[1].status, 200);
      assert.equal(posts[0].body.equals(posts[1].body), true);
      const {header,stored} = await nextRecording();
      assert.equal(header.summary.counts.fp, 2);
      assert.equal(await page.evaluate(() => localStorage.getItem("iterate_ww_speaker_id")),header.speaker_id);
      assert.equal(header.consent, "private-session-public-rated-clips-cc0-1.0-v1");
      assert.deepEqual(activity.map(v => v.label).sort(), ["fn", "fp", "fp", "removed", "tp", "wake", "wake"]);
      assert.ok(activity.every(v => !stored.includes(v.id) && !stored.includes(v.round)));
      assert.equal(new Set(activity.map(v => v.round)).size, 1);
      const summary = await (await mf.dispatchFetch(origin + "/api/dashboard/" + header.summary.release_sha256)).json();
      assert.equal(summary.rows.length, 1);
      assert.equal(summary.sessions.length, 1);
      assert.deepEqual(summary.sessions[0].words,[{word:"computer",fp:2}]);
      assert.equal(summary.rows[0].fp, 2, "a change replaces a rating, independent of an upload retry");
      assert.deepEqual(header.details, { distance: "far", first_t: "clear" });
      assert.notEqual(header.summary.pack_sha256, header.summary.release_sha256);
      assert.equal(header.summary.transcribed, false);
      await snap("received");
      await tap("#reviewClose");
      await page.reload();
      await tap("#sessionList [data-id]");
      await visible("#review[open]");
      assert.match(await page.locator("#reviewStatus").textContent(), /Recording received/);
      assert.equal(await page.locator("#uploadCloudBtn").isVisible(), false);
      assert.equal(await page.innerText("#previewShare"),"What did I share?");
      const checkSent = await inspectPreview("#previewShare");
      checkSent(posts[0].body);
      page.once("dialog", d => d.accept());
      await tap("#deleteTake");
      await visible(".empty-takes");
      await page.reload();
      await visible(".empty-takes");
      assert.equal((await bucket.list({ prefix: "private-recordings/v2/" })).objects.length, 1);

      await page.goto(origin + "/?script=full-suite");
      await visible("#listenBtn:enabled");
      assert.equal(new URL(page.url()).pathname, "/studio");
      assert.equal(await page.locator(".ww-card:visible").count(),0);
      await snap("invite");
      await tap("#listenBtn");
      await visible('#tele[data-state="positive"]');
      const promptVisible = () => page.evaluate(async () => {
        const line = document.querySelector("#teleText");
        await Promise.all(line.getAnimations().map(a => a.finished));
        const r = line.getBoundingClientRect();
        const header = document.querySelector(".topbar").getBoundingClientRect();
        const controls = document.querySelector("#dock").getBoundingClientRect();
        return r.top >= header.bottom && r.bottom <= Math.min(innerHeight, controls.top) &&
          r.height > 15 && line.scrollWidth <= line.clientWidth + 1 && getComputedStyle(line).opacity === "1";
      });
      assert.ok(await promptVisible(), "the entire first line must be visible above the controls");
      assert.equal(await page.textContent("#teleText"),"“Computer, turn on the lights.”");
      assert.equal(await page.locator(".ww-card:visible").count(),1);
      await tap("#otherWords");
      assert.equal(await page.locator(".ww-card:visible").count(),3);
      assert.match(await page.locator('[data-model="jeeves"] .ww-note').textContent(), /Missed Jeeves/);
      await tap("#otherWords");
      await snap("guided");
      await page.evaluate(() => window.speak());
      await visible('[data-model="computer"][data-state="fired"] .right');
      // Let the first speaker finish. A new line ignores speech that
      // straddles its start until there has been a clean break.
      await page.evaluate(()=>window.finishedSpeaking);
      await tap("#nextPromptBtn"); // no answer
      assert.ok(await promptVisible(), "advancing keeps the next line in view");
      for (let i = 0; i < 5; i++) await tap("#nextPromptBtn");
      await visible('#tele[data-state="negative"]');
      assert.equal(await page.locator("#quietBtn").count(),0);
      await page.evaluate(() => window.speak(true));
      await page.evaluate(() => window.finishedSpeaking);
      await page.waitForFunction(()=>document.getElementById("teleStep").innerText==="Phrase 8 of 9");
      assert.equal(await page.innerText("#teleStep"), "Phrase 8 of 9");
      await tap("#nextPromptBtn");
      await tap("#nextPromptBtn");
      await visible("#review[open]");
      assert.equal(await page.locator('#reviewCounts [data-label="unrated"] b').textContent(), "1");
      assert.equal(await page.locator('#reviewCounts [data-label="tn"] b').textContent(), "1");
      assert.equal(await page.locator('#reviewCounts [data-label="tp"] b').textContent(), "0");
      await tap("#addMoment summary");
      await page.locator("#seek").evaluate(node => {
        node.value = node.max;
        node.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await page.selectOption("#markWord", "jeeves");
      await tap("#markMiss");
      assert.equal(await page.locator('#reviewCounts [data-label="fn"] b').textContent(), "1");
      await tap("#reviewClose");
      await tap("#exitGuidedBtn");
      await tap('.tab[href="#share"]');
      await visible("#shareModels .chip:first-child");
      assert.deepEqual(await page.locator("#shareModels [data-name]").allInnerTexts(),gameTitles);
      await tap("#studioQr summary");
      await page.waitForFunction(() => document.querySelector("#studioQrImage").naturalWidth > 0);
      assert.equal(await page.locator("#studioQrLink").textContent(), "https://wakewords.iterate.com/studio?script=full-suite");
      await snap("qr");
      await tap('#shareScripts input[value="custom"]');
      assert.equal(await page.isVisible("#studioQr"), false);
      await page.fill("#customPromptsInput", "Computer, stop.\nRead: the computer was off.");
      await page.fill("#shareNameInput", "kitchen-1");
      await tap("#copyDeepLinkBtn");
      const url = new URL(await page.evaluate(() => window.copied));
      assert.equal(url.pathname, "/studio");
      assert.equal(url.searchParams.get("name"), "kitchen-1");
      assert.equal(url.searchParams.get("prompts"), "Computer, stop.|Read: the computer was off.");
      await snap("invite");
      // No transcription leaves the test browser. The returned text is
      // untrusted, like a contributor's tag or a custom prompt.
      await page.route("**/api/owner/me",route=>route.fulfill({json:{speechTools:true}}));
      await page.route("**/api/transcribe",route=>route.fulfill({json:{text:"<b>local transcript</b>"}}));
      await page.goto(url.toString());
      await visible("#listenBtn:enabled");
      await page.locator("#transcribeChk:enabled").evaluate(input=>input.click());
      await tap("#listenBtn");
      await visible('#dock[data-state="active"]');
      await visible('#tele[data-state="positive"]');
      const promptBefore = await page.textContent("#teleText");
      await tap("#contribute");
      await tap(".permission[open] .preview-link");
      await page.keyboard.press("Space");
      await tap(".recording-preview .done");
      await tap("#keep");
      assert.equal(await page.textContent("#teleText"),promptBefore);
      await page.evaluate(()=>window.speak(true));
      await page.waitForFunction(()=>document.querySelector("#transcriptLine").textContent.includes("local transcript"));
      await page.waitForFunction(() => document.querySelector("#autosaveState").textContent === "Saved here");
      await page.evaluate(() => window.testTrack.dispatchEvent(new Event("ended")));
      await visible("#review[open]");
      assert.match(await page.locator("#reviewMeta").textContent(), /interrupted/);
      assert.equal(await page.evaluate(() => window.testTrack.readyState), "ended");
      await tap("#previewShare");
      assert.match(await page.innerText(".recording-preview .extra"),/kitchen-1/);
      assert.match(await page.innerText(".recording-preview .transcription"),/OpenAI/);
      await tap(".recording-preview .preview-body > details > summary");
      assert.match(await page.innerText(".recording-preview dl"),/<b>local transcript<\/b>/);
      assert.equal(await page.locator(".recording-preview dl b").count(),0);
      await tap(".recording-preview .done");
      await tap("#reviewClose");

      // Denial, then backgrounding while a permission request is still open.
      await page.goto(origin + "/studio?models=iterate,ok_iterate");
      await visible("#listenBtn:enabled");
      assert.deepEqual(await page.locator(".ww-card").evaluateAll(cards => cards.map(card => card.dataset.model)), ["iterate"]);
      await page.evaluate(() => { window.denied = true; });
      await tap("#listenBtn");
      await visible("#micError");
      assert.match(await page.innerText("#micError"), /blocked/);
      await tap("#copyTest");
      assert.equal(await page.evaluate(()=>window.copied), origin+"/studio?words=iterate");
      await page.evaluate(() => {
        window.denied = false;
        const open = navigator.mediaDevices.getUserMedia;
        navigator.mediaDevices.getUserMedia = async () => {
          const mic = await open();
          return new Promise(resolve => { window.approve = () => resolve(mic); });
        };
      });
      await tap("#listenBtn");
      await page.waitForFunction(() => window.approve);
      await page.evaluate(() => {
        window.dispatchEvent(new Event("pagehide"));
        window.approve();
      });
      await page.waitForFunction(() => window.testTrack.readyState === "ended");
      await visible("#listenBtn:enabled");
      assert.equal(await page.isVisible('#dock[data-state="active"]'), false);

      await page.goto(origin + "/dashboard");
      await visible("#report:not([hidden])");
      assert.deepEqual(await page.locator("#rate b").allTextContents(),["66.7%","100.0%"]);
      assert.match(await page.innerText("#detail"),/False positives 66.7% · False negatives 100.0%/);
      assert.equal(await page.innerText("#ratio"), "1 of 4 rated correct");
      assert.equal(await page.innerText("#pending"), "1 unrated wake excluded");
      assert.equal(await page.locator("#byWord .word").count(), gameTitles.length);
      assert.equal(await page.innerText("#roundCount"),"2 rated sessions");
      assert.equal(await page.locator("#sessionList article").count(),2);
      assert.doesNotMatch(await page.innerText("#sessionList"),/kitchen-1|speaker|receipt/i);
      await snap("dashboard");
      await tap("#filter-open");
      await page.selectOption("#source","quick");
      await visible("#empty");
      assert.equal(await page.isDisabled("#csv"), true);
      await page.selectOption("#source","studio");
      await tap("#filters form button");
      await tap("#choose-open");
      await tap('#chips [data-word="iterate"]');
      assert.equal(await page.locator('#chips [data-word^="ok_"]').count(),0);
      await tap('#chips [data-word="jeeves"]');
      await page.selectOption("#script","quick-commands");
      await tap("#copy");
      assert.equal(await page.evaluate(() => window.copied), origin + "/?test=commands&words=iterate,jeeves");
      await page.selectOption("#script","full-suite");
      assert.equal(await page.locator("#byWord .word").count(), 2);
      assert.equal(await page.innerText("#ratio"), "1 of 2 rated correct");
      assert.equal(await page.innerText("#roundCount"),"1 rated session");
      assert.deepEqual(await page.locator("#rate b").allTextContents(),["0.0%","100.0%"]);
      await tap("#copy");
      const link = origin + "/studio?words=iterate,jeeves&script=full-suite";
      assert.equal(await page.evaluate(() => window.copied), link);
      await tap("#share");
      assert.equal(await page.evaluate(() => window.shared), link);
      await tap("#choose form button");
      await tap("#filter-open");
      const csvPromise = page.waitForEvent("download");
      await tap("#csv");
      const csv = await csvPromise;
      assert.match(csv.suggestedFilename(), /^wake-words-\w+\.csv$/);
      const contents = await (await import("node:fs/promises")).readFile(await csv.path(), "utf8");
      assert.match(contents, /studio,guided,subset,iterate,iterate,0,1,0,0,0/);
      assert.doesNotMatch(contents, /kitchen-1|speaker|session|uuid|audio/i);
      await page.reload();
      await visible("#report:not([hidden])");
      assert.equal(await page.getAttribute("#test","href"), link);
      await tap("#test");
      await visible("#listenBtn:enabled");
      assert.equal(await page.locator(".ww-card").count(),2);
      await tap("#exitGuidedBtn");
      await tap('.tab[href="#share"]');
      await tap("#copyDeepLinkBtn");
      assert.equal(await page.evaluate(() => window.copied), origin + "/studio?models=iterate,jeeves&script=full-suite");
      await tap('#shareModels [data-name="jeeves"]');
      await tap("#copyDeepLinkBtn");
      assert.equal(await page.evaluate(() => window.copied), origin + "/studio?models=iterate&script=full-suite");

      await page.goto(origin + "/?word=iterate&script=words");
      await visible("#listenBtn:enabled");
      assert.equal(await page.locator(".ww-card").count(), 1);
      await snap("one");
      await tap("#listenBtn");
      await visible('#dock[data-state="active"]');
      await page.waitForFunction(() => document.querySelector("#recTime").textContent === "00:01");
      await page.evaluate(() => { window.speak(true); return window.finishedSpeaking; });
      const missed = await rate('[data-model="iterate"] .ww-hit',"fn");
      await page.waitForFunction(()=>window.testTrack.readyState==="ended");
      await visible("#review[open]");
      assert.deepEqual([missed.label,missed.word,missed.variant],["fn","iterate","subset"]);
      await page.goto(origin + "/studio?words=invalid");
      await visible(".cards-error");
      assert.equal(await page.locator(".ww-card").count(), 0);
      assert.equal(await page.isDisabled("#listenBtn"), true);

      // A short test uses the same Worker, training format and detector
      // replay as a custom script. Opt in *after* speaking.
      await page.goto(origin + "/?test=1&words=computer");
      await tap("#mic-btn");
      await visible("#live.on");
      await page.evaluate(() => { window.speak(false); return window.finishedSpeaking; });
      await visible("#correct");
      assert.equal(await page.isVisible("#contribute"),false);
      // A parent can pause to give instructions without losing the answer.
      await tap("#mute");
      await page.waitForTimeout(8200);
      assert.ok(await page.isVisible("#correct"),"guided verdict expired while muted");
      assert.equal(requests.length,2);
      const quickHit = await rate("#correct","tp");
      await tap("#contribute");
      await tap(".permission[open] .preview-link");
      assert.match(await page.innerText(".recording-preview .preview-take"),/Full recording/);
      assert.equal(await page.isVisible(".recording-preview .preview-take audio"),true);
      await tap(".recording-preview .done");
      await tap("#give");
      await page.getByText("Recording sent. Thank you!", { exact:true }).waitFor();
      assert.equal(posts[2].status, 200);
      const {header:doc,audio} = await nextRecording();
      assert.equal(doc.summary.counts.tp, 1);
      assert.equal(doc.speaker_id, header.speaker_id);
      assert.equal(doc.split, header.split);
      assert.equal(await replay({ ...doc, audio }), "matched");
      assert.equal(quickHit.source,"quick");
      assert.equal(quickHit.label,"tp");

      // Move from a result straight to this take. Correct the verdict
      // without creating a second attempt or ever sending the audio.
      assert.equal(await page.isVisible("#contribute"),false);
      await tap("#more-open");
      await tap("#again");
      await visible("#live.on");
      await page.evaluate(() => { window.speak(false); return window.finishedSpeaking; });
      const vote = await rate("#correct","tp");
      await visible("body.finished #contribute");
      await tap("#results summary");
      await visible("#edit-take a");
      assert.equal(await page.getAttribute("#edit-take a","href"),"/studio#sessions");
      await tap("#edit-take a");
      await visible("#review[open]");
      assert.equal(page.url(),origin+"/studio#sessions");
      assert.equal(await page.evaluate(()=>sessionStorage.getItem("review-take")),null);
      const fix = await rate('#moments li:first-child [data-label="fp"]',"fp");
      await visible('#moments [data-label="fp"][aria-pressed="true"]');
      await tap("#reviewClose");
      const {workMs,position,...original}=vote;
      assert.equal(position,0);
      assert.ok(workMs>0 && workMs%100===0);
      assert.deepEqual(fix,{...original,revision:vote.revision+1,label:"fp"},"edits must not charge for the same line twice");
      assert.equal(requests.length,3);

      // The main action on the finished screen opens consent. Cancelling
      // leaves the full local take available for a later, explicit upload.
      await page.goto(origin + "/?test=1&words=computer,iterate");
      await tap("#mic-btn");
      await visible("#live.on");
      await page.evaluate(() => { window.speak(); return window.finishedSpeaking; });
      await rate("#correct","tp");
      await page.evaluate(() => { window.speak(true); return window.finishedSpeaking; });
      await rate("#incorrect","fn");
      await visible("body.finished #contribute");
      assert.equal(await page.innerText("#cue"),"I got 1 of 2 right");
      assert.equal(await page.evaluate(()=>window.testTrack.readyState),"ended");
      const votes = activity.length;
      await tap("#preview-take");
      assert.match(await page.innerText(".recording-preview .benefit"),/missed Iterate/);
      assert.match(await page.innerText(".recording-preview .included"),/2 prompts · 1 detection · 2 ratings/);
      await page.waitForFunction(()=>document.querySelector(".recording-preview .preview-take audio").readyState>=1);
      await snap("preview");
      await tap(".recording-preview .done");
      await tap("#contribute");
      await tap("#keep");
      await tap("#contribute");
      await tap(".permission summary");
      await page.selectOption(".permission select[name=distance]", "far");
      const checkQuick = await inspectPreview(".permission[open] .preview-link");
      assert.equal(await page.inputValue(".permission select[name=distance]"),"far");
      assert.equal(requests.length,3);
      await tap("#give");
      await page.getByText("Recording sent. Thank you!", {exact:true}).waitFor();
      assert.equal(await page.isVisible("#contribute"),false);
      assert.equal(posts[3].status,200);
      checkQuick(posts[3].body);
      assert.equal(await page.isVisible("#preview-take"),false);
      assert.equal(activity.length,votes);
      const {header:saved,audio:pcm} = await nextRecording();
      assert.deepEqual(saved.details,{distance:"far"});
      assert.deepEqual([saved.summary.counts.tp,saved.summary.counts.fn],[1,1]);
      assert.equal(await replay({...saved,audio:pcm}),"matched");

      // A second tab can edit or delete the recording behind an already
      // open confirmation. Only a new decision on the latest copy can send it.
      const history = await context.newPage();
      history.setDefaultTimeout(9500);
      history.on("pageerror",err=>failures.push(err.message));
      for (const action of ["delete","edit"]) {
        await page.goto(origin + "/?test=1&words=computer");
        await tap("#mic-btn");
        await visible("#live.on");
        await page.evaluate(()=>{ window.speak(); return window.finishedSpeaking; });
        await rate("#correct","tp");
        await visible("body.finished #contribute");
        await tap("#results summary");
        await visible("#play-local");
        await tap("#contribute");
        await history.bringToFront();
        await history.goto(origin+"/studio#sessions");
        const latest = history.locator("#sessionList article").first();
        await latest.locator("[data-id]").tap();
        if (action === "delete") {
          history.once("dialog",d=>d.accept());
          await history.tap("#deleteTake");
          await history.waitForSelector("#review[open]",{state:"hidden"});
          await history.goto("about:blank");
        } else {
          await history.tap('#moments li:first-child [data-label="fp"]');
          await latest.filter({hasText:"1 wrong"}).waitFor({state:"attached"});
        }
        await page.bringToFront();
        await tap("#give");
        await page.locator("#local-take").filter({hasText:"Upload cancelled."}).waitFor();
        assert.equal(await page.innerText("#cue"),action==="delete" ? "Recording deleted" : "Test updated");
        for (const id of ["contribute","results","play-local","share-score"]) {
          assert.equal(await page.isVisible("#"+id),false,id);
        }
        assert.equal(await page.isVisible("#local-take a"),action==="edit");
        assert.equal(requests.length,4);
      }
      await tap("#local-take a");
      await visible('#moments [data-label="fp"][aria-pressed="true"]');
      await tap("#jumpToShare");
      await tap("#consent");
      await tap("#uploadCloudBtn");
      await page.locator("#reviewStatus").filter({hasText:"Recording received"}).waitFor();
      assert.equal(posts[4].status,200);
      const {header:corrected,audio:updatedAudio} = await nextRecording();
      const {counts} = corrected.summary;
      assert.deepEqual([counts.tp,counts.fp],[0,1]);
      assert.equal(await replay({...corrected,audio:updatedAudio}),"matched");
      await history.bringToFront();
      await history.tap("#jumpToShare");
      await history.tap("#consent");
      await history.tap("#uploadCloudBtn");
      await history.locator("#reviewStatus").filter({hasText:"Reopen it in History"}).waitFor();
      assert.equal(await history.isVisible("#uploadCloudBtn"),false);
      await history.close();

      // Storage is optional. Denial must still allow review and local export.
      await page.addInitScript(() => Object.defineProperty(window, "indexedDB", {
        get() { throw new DOMException("Private browsing", "SecurityError"); },
      }));
      await page.goto(origin + "/studio");
      await tap("#listenBtn");
      await visible('#dock[data-state="active"]');
      await page.waitForFunction(() => document.querySelector("#recTime").textContent === "00:01");
      await tap("#listenBtn");
      await visible("#review[open]");
      assert.match(await page.locator("#reviewStatus").innerText(), /Only in this tab/);
      await tap("#previewShare");
      assert.match(await page.innerText(".recording-preview .benefit"),/no ratings/);
      await tap(".recording-preview .done");
      await tap("#reviewClose");
      await tap('[href="#sessions"]');
      await visible("#sessionList [data-id]");
      assert.match(await page.locator("#sessionList").innerText(), /Tab only/);
      await tap("#sessionList [data-id]");
      await visible("#review[open]");
      page.once("dialog", d => d.accept());
      await tap("#deleteTake");
      await visible(".empty-takes");
      assert.equal(requests.length, 5);
      assert.deepEqual(failures, []);
    } finally {
      await browser.close();
      server.close();
      await mf.dispose();
    }
  });
}
