import { gameWords, gameTitles } from "../lib/roster.mjs";
/** Mobile layout and consent. No microphone or actual feedback service is used. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { chromium, webkit } from "playwright-core";
import { ROOT, readWav } from "../lib/shipped-path.mjs";
import { findChromium } from "../lib/browser-e2e.mjs";
import { startStaticServer } from "../lib/static-server.mjs";

import { fakeInput } from "../lib/fake-input.mjs";

const screenshotDir = process.env.WAKEWORDS_SCREENSHOTS;
const site = process.env.WAKEWORDS_URL;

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
    const errors = [], uploads = [], activity = [];
    const decisions = () => activity.filter(v => v.label !== "wake");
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
      await fakeInput(page,{checked:true});
      // This returning player goes straight to the interruption and recovery tests.
      // The first-game voice tips (and their mic gating) run in coach.test.mjs.
      await page.addInitScript(()=>{
        for (const tip of ["read","judge","multiple"]) sessionStorage.setItem("hint."+tip,"1");
      });
      // WebKit's network interception does not expose Blob bodies. Observe
      // the actual fetch payload before transport and never send test audio.
      await page.exposeFunction("takeReceived", obj => uploads.push(obj));
      await page.addInitScript(() => {
        const fetch = window.fetch.bind(window);
        window.fetch = async (url, options) => {
          if (url !== "/api/recordings") return fetch(url,options);
          const { body, credentials, referrerPolicy } = options;
          const bytes = await body.arrayBuffer();
          const first = new Uint8Array(bytes).indexOf(10);
          const digest = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes)));
          const header = JSON.parse(await body.slice(0,first).text());
          const count = await window.takeReceived({ header, digest, size:bytes.byteLength-first-1, credentials, referrerPolicy });
          return count === 1 ? new Response("",{status:503}) : Response.json({ ok:true, receipt:"a".repeat(64) });
        };
      });
      const incidents=[];
      await page.route("**/*", async (route) => {
        const r = route.request();
        const target = new URL(r.url()).pathname;
        if (target.startsWith("/_fault/")) incidents.push(target);
        if (target==="/api/contribution-status") {
          if (r.postData()!=="a".repeat(64) || r.headers().referer || r.headers().cookie) errors.push("Unexpected receipt request");
          return route.fulfill({json:{state:"complete",split:"test",verified:1,active:1,shared:1}});
        }
        if (target.startsWith("/api/dashboard/")) {
          if (!r.headers()["x-exclude-round"]) return route.fulfill({ status:503 });
          return route.fulfill({ json: { pack_sha256: target.split("/").pop(), sessions: [
            { source:"quick", mode:"words", variant:"subset", words:[{word:"iterate",tp:2,fn:1}] },
          ] } });
        }
        if (target.startsWith("/api/events/")) {
          const vote = r.postDataJSON();
          const fields = Object.keys(vote).filter(k=>!["workMs","position"].includes(k)).sort().join(" ");
          if ("workMs" in vote || "position" in vote) {
            assert.ok(["tp","fp","tn","fn"].includes(vote.label) && vote.workMs>0 && vote.workMs<=300000);
            assert.ok(vote.workMs%100===0 && Number.isInteger(vote.position));
          }
          if (fields !== "day id label mode revision round source target variant word" ||
              vote.source !== "quick" || vote.variant !== "subset" || r.headers()["referer"] ||
              r.headers()["cookie"] || !/^\/api\/events\/[a-f0-9]{64}$/.test(target)) errors.push("Unsafe automatic payload");
          activity.push(vote);
          return route.fulfill({ json: { ok: true } });
        }
        if (r.method() !== "POST") return route.continue();
        errors.push("Unexpected post " + target);
        return route.abort();
      });
      await page.goto(origin + "/?test=1&words=computer,ok_computer,iterate,ok_iterate,jeeves,ok_jeeves");
      await visible("#mic-btn:enabled");
      await capture("start");
      await tap("#share");
      assert.equal(await page.evaluate(() => window.shared), origin + "/?test=1&words=computer,iterate,jeeves");
      assert.equal(await page.isChecked("#compare"), false);
      await tap("#more-open");
      await tap("#compare");
      await tap("#more > .row form button");
      await tap("#share");
      assert.equal(await page.evaluate(() => window.shared), origin + "/?test=1&words=computer,iterate,jeeves&compare=1");
      assert.deepEqual(await page.locator("#word-grid .word-name").allTextContents(),gameTitles);
      await page.evaluate(() => { window.denied = true; });
      await tap("#mic-btn");
      await visible("#notice");
      assert.match(await page.innerText("#notice"), /Allow microphone/);
      await tap("#copy-test");
      assert.equal(await page.evaluate(() => window.copied), origin + "/?test=1&words=computer,iterate,jeeves&compare=1");
      assert.deepEqual(incidents,[],"A permission refusal is not a technical failure");
      await page.evaluate(() => { window.denied = false; });
      await tap("#mic-btn");
      await visible("#live.on");
      assert.equal(await page.innerText("#cue"), "Say “Computer”");
      assert.equal(await page.isVisible("#hint"),false);
      assert.equal(await page.isVisible("#contribute"),false);
      // A phone call can leave a live track muted indefinitely even while
      // callbacks keep arriving. This is distinct from the mute button.
      await page.evaluate(() => Object.defineProperty(window.testTrack, "muted", { get: () => true }));
      await visible("#paused-title");
      assert.equal(await page.innerText("#mic-label"),"Resume");
      assert.equal(await page.evaluate(() => window.testTrack.readyState), "ended");
      assert.equal(uploads.length, 0);
      await page.getByText("Saved locally",{exact:true}).waitFor();
      await tap("#mic-btn");
      await visible("#live.on");
      await capture("speak");
      assert.equal(await page.isVisible("dialog.permission"),false);
      assert.equal(await page.isVisible("#contribute"),false);
      const say=async file=>{
        const data=file && Array.from(readWav(path.join(ROOT,"test/fixtures",file+".wav")).samples);
        await page.evaluate(pcm=>{window.speak(!pcm,pcm);return window.finishedSpeaking;},data);
      };
      const choose=(word,label)=>tap('.wake-row[data-word="'+word+'"] [data-rating="'+label+'"]');
      // Every wake remains separately attributable, including repeats.
      await say("jeeves");
      await visible("#correct");
      await say("computer");
      await visible("#responses");
      await capture("judgement");
      await choose("computer","tp");
      assert.equal(decisions().length,0);
      await choose("jeeves","tp");
      assert.equal(uploads.length,0);
      assert.equal(await page.innerText("#cue"), "Say “Iterate”");
      assert.equal(await page.isVisible("#incorrect"),false);
      await page.waitForTimeout(900);
      await say("computer");
      await visible("#incorrect");
      await capture("missed");
      await page.waitForTimeout(1100);
      await tap("#incorrect");
      assert.equal(await page.innerText("#cue"), "Say “Jeeves”");
      await say();
      await tap("#incorrect");
      await visible("body.finished #contribute");
      assert.equal(await page.innerText("#cue"),"I got 1 of 3 right");
      assert.equal(await page.evaluate(()=>window.testTrack.readyState),"ended");
      assert.equal(uploads.length,0);
      await tap("#contribute");
      await tap("#keep");
      assert.equal(uploads.length,0);
      await tap("#contribute");
      await tap(".permission summary");
      for (const key of ["accent", "distance", "background", "first_t"]) assert.equal(await page.inputValue("select[name="+key+"]"), "");
      await page.selectOption("select[name=accent]", "gb");
      await page.selectOption("select[name=distance]", "far");
      await page.selectOption("select[name=background]", "quiet");
      await page.selectOption("select[name=first_t]", "clear");
      await capture("details");
      await tap(".permission summary");
      await tap("#give");
      await page.getByText("We couldn’t confirm the upload.",{exact:true}).waitFor();
      assert.equal(await page.evaluate(()=>window.testTrack.readyState),"ended");
      await tap("#contribute");
      await page.getByText("Recording sent. Thank you!",{exact:true}).waitFor();
      assert.equal(uploads.length,2);
      assert.deepEqual(uploads[0], uploads[1]);
      const {size,header:body}=uploads[0];
      assert.equal(uploads[0].credentials,"omit");
      assert.equal(uploads[0].referrerPolicy,"no-referrer");
      assert.deepEqual(Object.keys(body).sort(),["consent","details","events","speaker_id"]);
      assert.equal(body.consent,"private-session-public-rated-clips-cc0-1.0-v1");
      assert.match(body.speaker_id,/^web_/);
      assert.deepEqual(body.details,{accent:"gb",distance:"far",background:"quiet",first_t:"clear"});
      assert.equal(body.events[0].scriptId,"quick-words");
      assert.equal(body.events.at(-1).reason,"finished");
      assert.equal(body.events.find(e=>e.type==="detector.activated").model,"jeeves");
      assert.deepEqual(body.events.filter(e=>e.type.startsWith("feedback.")).map(e=>[e.type,e.model]),[
        ["feedback.confirmed_tp","computer"],["feedback.confirmed_tp","jeeves"],["feedback.false_positive","computer"],
        ["feedback.missed","jeeves"],
      ]);
      assert.equal(size,44+body.events.at(-1).durationMs*32);
      assert.ok(!JSON.stringify(body).includes(activity[0].round));
      const release = body.events[0].release_sha256;
      await tap("#results summary");
      assert.equal(await page.locator("#results-list li").count(), 3);
      assert.deepEqual(await page.locator("#results-list li > span:last-child").allTextContents(),
        ["Correct","False wake","Missed"]);
      assert.equal(decisions().length, 4, "upload retry does not count twice");
      assert.equal(new Set(decisions().map(d => d.id)).size, 4);
      assert.match(await page.innerText("#results-list"),/Jeeves · Correct wake/);
      await tap("#copy-results");
      await visible("#results #notice");
      const copied = await page.evaluate(() => window.copied);
      assert.match(copied, /Computer — Correct\nCurrent · Jeeves → Computer\nPrevious · .+\nComputer · Correct wake\nJeeves · Correct wake\nIterate — False wake/);
      assert.doesNotMatch(copied, /\b(?:ok|okay)\b/i);
      assert.match(copied, /Previous [a-f0-9]{10}/);
      assert.equal(await page.locator("#results-list .comparison").count(), 8);
      assert.match(copied, /Computer · Correct wake/);
      assert.ok(copied.includes(body.events[0].pack_sha256.slice(0, 10)));
      assert.ok(!copied.includes(body.speaker_id));
      await page.locator("#peer-result").filter({hasText:"2 of 3 ratings"}).waitFor();
      await capture("results");
      assert.equal(await page.evaluate(() => window.testTrack.readyState), "ended");
      await tap("#more-open");
      await tap("#test-next");
      await visible("#live.on");
      assert.equal(await page.isVisible("#results"), false);
      assert.match(await page.innerText("#cue"), /My computer froze/);
      await tap("#mic-btn");
      assert.equal(await page.evaluate(() => window.testTrack.readyState), "ended");
      assert.equal(uploads.length,2);
      // Old campaign and join links for the shared phrases enter this
      // same local test and never grant consent by navigation.
      for (const route of site ? ["/c/computer","/c/computer/join"] : ["/campaign.html","/join.html?word=computer"]) {
        await page.goto(origin + route);
        await page.waitForURL(origin + "/?test=1&words=computer");
        await visible("#mic-btn:enabled");
        assert.equal(await page.isVisible("#contribute"),false);
        assert.equal(uploads.length,2);
      }
      await page.goto(origin + "/?test=quiet&words=computer,ok_computer,iterate,ok_iterate,jeeves,ok_jeeves");
      await visible("#mic-btn:enabled");
      assert.equal(await page.isChecked("#compare"), false);
      await tap("#share");
      assert.equal(await page.evaluate(() => window.shared), origin + "/?test=quiet&words=computer,iterate,jeeves");
      await tap("#mic-btn");
      await visible("#live.on");
      assert.match(await page.innerText("#cue"), /My computer froze/);
      assert.equal(await page.isVisible("#correct"),false);
      assert.equal(await page.innerText("#turn-tip"),"Listening…");
      assert.equal(await page.locator("#word-tiles .word-tile:visible").count(),gameWords.length);
      await tap("#signals summary");
      const unanswered=decisions().length;
      await page.evaluate(()=>window.speak(true));
      await page.waitForFunction(()=>+document.querySelector("#pickup").getAttribute("aria-valuenow")>-70);
      await capture("quiet-voice");
      await page.evaluate(()=>window.finishedSpeaking);
      await visible("#judge");
      await capture("quiet");
      assert.equal(uploads.length,2);
      assert.equal(decisions().length,unanswered);
      assert.match(await page.innerText("#cue"),/My computer froze/);
      await tap("#correct");
      await page.locator("#cue").filter({hasText:"We can iterate."}).waitFor();
      assert.equal(decisions().at(-1).label,"tn");
      assert.equal(decisions().at(-1).position,0);
      assert.ok(decisions().at(-1).workMs>=1000);
      assert.equal(await page.innerText("#turn-tip"),"Listening…");
      await capture("quiet-pass");
      await say("computer");
      await visible("#incorrect");
      assert.equal(await page.innerText("#cue"),"Say “We can iterate.”");
      assert.equal(await page.innerText("#outcome"),"Computer woke up");
      await capture("false-wake");
      await tap("#incorrect");
      const wrong = decisions().at(-1);
      assert.deepEqual([wrong.label,wrong.target,wrong.word],["fp","iterate","computer"]);
      assert.equal(uploads.length,2);
      await say();
      await tap("#correct");
      await visible("body.finished #contribute");
      assert.equal(await page.innerText("#cue"),"I got 2 of 3 right");
      await tap("#results summary");
      assert.deepEqual(await page.locator("#results-list li > span:last-child").allTextContents(),
        ["Stayed quiet","False wake","Stayed quiet"]);
      assert.equal(uploads.length,2);
      await tap("#contribute");
      await tap("#give");
      await page.getByText("Recording sent. Thank you!",{exact:true}).waitFor();
      assert.equal(uploads.length,3);
      assert.equal(uploads[2].header.speaker_id,body.speaker_id);
      assert.deepEqual(uploads[2].header.details,{});
      assert.equal(uploads[2].header.events[0].scriptId,"quick-quiet");
      assert.equal(await page.evaluate(() => window.testTrack.readyState), "ended");
      await tap("#more-open");
      await tap("#test-next");
      await visible("#live.on");
      assert.equal(await page.innerText("#cue"), "Say “Computer”");
      await say("computer");
      await tap("#correct");
      assert.equal(await page.innerText("#mic-status"),"Recording locally");
      await say();
      await tap("#incorrect");
      await page.locator("#cue").filter({hasText:"Jeeves"}).waitFor();
      await tap("#mic-btn");
      await visible("#play-local");
      assert.equal(uploads.length,3,"an earlier contribution cannot opt in another test");
      const latest = decisions().slice(-2);
      assert.deepEqual(latest.map(v => [v.word, v.mode, v.label]), [
        ["computer","words","tp"], ["iterate","words","fn"],
      ]);
      assert.equal(latest[0].revision, 1);
      assert.ok(activity.some(v => v.label === "wake" && v.id === latest[0].id && v.revision === 0));
      assert.equal(latest[1].revision, 0);

      // Test both a command and an extra wake of the same word.
      await page.goto(origin + "/?test=commands&words=computer,ok_computer,iterate,ok_iterate,jeeves,ok_jeeves");
      await visible("#mic-btn:enabled");
      await tap("#share");
      assert.equal(await page.evaluate(() => window.shared), origin + "/?test=commands&words=computer,iterate,jeeves");
      await tap("#mic-btn");
      await visible("#live.on");
      assert.equal(await page.getAttribute("#progress","aria-valuemax"),"3");
      const prompt=await page.innerText("#cue");
      assert.match(prompt,/Computer, set a timer for five minutes/);
      assert.equal(await page.innerText("#turn-tip"),"Listening…");
      await page.evaluate(()=>window.speak());
      // A real wake makes its verdict available immediately.
      await visible("#face[data-pose=heard]");
      assert.equal(await page.innerText("#cue"),prompt);
      assert.equal(await page.innerText("#outcome"),"Computer woke up");
      assert.equal(await page.isVisible("#hint"),false);
      await capture("command");
      await page.evaluate(()=>window.finishedSpeaking);
      await page.waitForTimeout(1100);
      await say("computer");
      const repeated=page.locator('.wake-row[data-word="computer"]');
      assert.equal(await repeated.count(),2);
      await repeated.first().locator("[data-rating=tp]").tap();
      await repeated.last().locator("[data-rating=fp]").tap();
      assert.match(await page.innerText("#cue"),/Iterate, switch it off/);
      const pair=decisions().slice(-2);
      assert.deepEqual(pair.map(v=>v.label),["tp","fp"]);
      assert.notEqual(pair[0].id,pair[1].id);
      await tap("#mic-btn");
      assert.equal(await page.evaluate(()=>window.testTrack.readyState),"ended");
      assert.equal(uploads.length,3);
      let offline = true;
      await page.route("**/api/dashboard/**", (route) => {
        if (offline) return route.fulfill({ status: 503 });
        return route.fulfill({ json: { pack_sha256: release, rows: [
          { word: "computer", variant: "subset", tp: 3, fn: 1, tn: 2 },
          { word: "computer", variant: "subset", tp: 1, fn: 1, fp: 1 },
          { word: "computer", variant: "adjusted", tp: 1000 },
        ] } });
      });
      await tap("#more-open");
      await tap("#community summary");
      await page.getByText(/Couldn’t load ratings/).waitFor();
      assert.equal(await page.isVisible("#ratings"), false);
      offline = false;
      await tap("#ratings-refresh");
      await visible("#ratings");
      assert.equal(await page.locator("#ratings-body tr").count(), 3);
      assert.deepEqual(await page.locator("#ratings-body tr").first().locator("td").allTextContents(), ["4", "2", "1", "2"]);
      assert.match(await page.innerText("#ratings-status"), /Last 30 days/);
      assert.ok((await page.innerText("#ratings-status")).includes(release.slice(0, 10)));
      await page.locator("#ratings").scrollIntoViewIfNeeded();
      await capture("community");
      assert.equal(uploads.length, 3);

      // Reopen a legacy link. Run the three standalone names through one
      // continuous microphone stream with the historical comparison on.
      const beforeTrio = decisions().length;
      await page.goto(origin + "/?test=1&words=computer,ok_computer,iterate,ok_iterate,jeeves,ok_jeeves&compare=1");
      await visible("#mic-btn:enabled");
      assert.equal(await page.isChecked("#compare"), true);
      await tap("#mic-btn");
      await visible("#live.on");
      const prompts = [["computer", "Computer"], ["iterate", "Iterate"], ["jeeves", "Jeeves"]];
      for (const [file, title] of prompts) {
        assert.equal(await page.innerText("#cue"), "Say “" + title + "”");
        const samples = Array.from(readWav(path.join(ROOT, "test/fixtures", file + ".wav")).samples);
        await page.evaluate((data) => {
          window.speak(false, data);
          return window.finishedSpeaking;
        }, samples);
        await visible("#correct");
        assert.equal(await page.innerText("#cue"), "Say “"+title+"”");
        assert.equal(await page.innerText("#outcome"), title+" woke up");
        await tap("#correct");
      }
      await visible("body.finished #contribute");
      assert.equal(await page.innerText("#cue"),"I got 3 of 3 right");
      assert.equal(await page.evaluate(() => window.testTrack.readyState), "ended");
      await tap("#results summary");
      const rows = page.locator("#results-list li");
      assert.equal(await rows.count(), 3);
      for (const [i, [, title]] of prompts.entries()) {
        const comparison = await rows.nth(i).locator(".comparison").allTextContents();
        assert.equal(comparison[0], "Current · " + title);
        assert.match(comparison[1], /^Previous · /);
      }
      await capture("trio");
      assert.deepEqual(decisions().slice(beforeTrio).map(v => [v.word, v.label, v.revision]),
        prompts.map(([word]) => [word, "tp", 1]));
      assert.equal(uploads.length, 3);
      assert.equal(await page.evaluate(() => window.testTrack.readyState), "ended");
      // A second trigger while reading a command, on a different phrase.
      // Mark the trigger once and attribute it to the head that fired.
      await page.goto(origin + "/?test=commands&words=computer,ok_computer,iterate,ok_iterate,jeeves,ok_jeeves");
      await visible("#mic-btn:enabled");
      await tap("#mic-btn");
      await visible("#live.on");
      for (const file of ["computer", "jeeves"]) {
        const samples = Array.from(readWav(path.join(ROOT, "test/fixtures", file + ".wav")).samples);
        await page.evaluate((data) => { window.speak(false, data); return window.finishedSpeaking; }, samples);
      }
      await visible("#responses");
      await choose("computer","tp");
      await choose("jeeves","fp");
      assert.match(await page.innerText("#cue"),/Iterate, switch it off/);
      await tap("#mic-btn");
      assert.equal(await page.evaluate(()=>window.testTrack.readyState),"ended");
      const final = decisions().at(-1);
      assert.deepEqual([final.mode, final.target, final.word, final.label], ["commands","computer","jeeves","fp"]);
      assert.equal(uploads.length, 3);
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
