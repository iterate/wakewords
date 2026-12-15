import { gameTitles } from "../lib/roster.mjs";
import assert from "node:assert/strict";
import {test} from "node:test";
import {existsSync} from "node:fs";
import path from "node:path";
import {chromium,webkit} from "playwright-core";
import {readWav,ROOT} from "../lib/shipped-path.mjs";
import {findChromium} from "../lib/browser-e2e.mjs";
import {turnInput} from "../lib/turn-input.mjs";
import {testWorker} from "../lib/worker.mjs";
import {decodeStored} from "../../web/recordings.ts";
import {replay} from "../../tools/replay.mjs";

for (const engine of [webkit,chromium]) test(engine.name()+" · rounds, keyboard, sharing, points and in-app recovery",{timeout:75000}, async t=>{
  const executablePath=engine===webkit?process.env.WEBKIT_PATH || webkit.executablePath():findChromium();
  if (!executablePath || !existsSync(executablePath)) return t.skip("Install "+engine.name());
  const mf=await testWorker();
  t.after(()=>mf.dispose());
  const origin=(await mf.ready).origin;
  const browser=await engine.launch({headless:true,executablePath,args:engine===chromium?
    ["--renderer-process-limit=1","--num-raster-threads=1","--disable-gpu"]:[]});
  t.after(()=>browser.close());
  const ua=engine===webkit?"Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Twitter for iPhone":
    "Mozilla/5.0 (Linux; Android 14; Pixel; wv) AppleWebKit/537.36 Chrome/126.0 Mobile Safari/537.36 TwitterAndroid";
  const page=await browser.newPage({viewport:{width:390,height:535},isMobile:true,hasTouch:true,userAgent:ua});
  await turnInput(page);
  const errors=[],votes=[],uploads=[];
  page.setDefaultTimeout(6500);
  page.on("pageerror",e=>{errors.push(e.message);t.diagnostic(e.message);});
  page.on("request",r=>{
    if(r.url().includes("/api/events/"))votes.push(r.postDataJSON());
    if(r.url().endsWith("/api/recordings"))uploads.push(r);
  });
  const key=k=>page.keyboard.press(k);
  const tap=s=>page.tap(s);
  const text=s=>page.innerText(s);
  const visible=s=>page.waitForSelector(s);
  const fill=ms=>page.evaluate(n=>window.gap(n),ms);
  const shot=async(name,...targets)=>{
    const problems=await page.evaluate(selectors=>{
      const out=[];
      for (const s of selectors) {
        const rect=document.querySelector(s)?.getBoundingClientRect();
        if (!rect?.height || rect.top<0 || rect.bottom>innerHeight+1 || rect.left<0 || rect.right>innerWidth+1)
          out.push([s,rect?.toJSON()]);
      }
      if (document.documentElement.scrollWidth>innerWidth+1 || scrollY>1) out.push(["page",scrollY]);
      return out;
    },targets);
    if (process.env.WAKEWORDS_SCREENSHOTS) await page.screenshot({animations:"disabled",path:path.join(process.env.WAKEWORDS_SCREENSHOTS,engine.name()+"-round-"+name+".png")});
    assert.deepEqual(problems,[],name+" "+JSON.stringify(problems));
  };
  const toolbar=async tag=>{
    const prior=page.viewportSize();
    for (const width of [320,360,375,390,425,520,768]) {
      await page.setViewportSize({width,height:535});
      const geometry=await page.evaluate(()=>{
        const rect=s=>document.querySelector(s).getBoundingClientRect();
        const label=rect("#giving-label"),controls=rect("#controls"),cue=rect("#cue");
        const points=rect("#points");
        return {label:label.toJSON(),controls:controls.toJSON(),points:points.toJSON(),cue:cue.toJSON(),w:innerWidth};
      });
      const {label,controls,points,cue,w}=geometry;
      assert.ok(label.width && label.height<=34 && label.left>0 && label.right<=controls.left &&
        (!points.width || (points.left>=label.right && points.right<=controls.left)) &&
        controls.right<=w+1 && cue.left>=w*.09 && cue.right<=w*.91,tag+" "+JSON.stringify(geometry));
      if (width===320 || width===390) await shot(tag+"-"+width,"#giving-label","#mic-btn","#cue");
    }
    await page.setViewportSize(prior);
  };
  const enabled=()=>page.evaluate(()=>window.testTrack.enabled);
  const entry=origin+"/?test=mix&words=computer";
  await page.goto(entry+"&utm_source=x");
  await visible("#mic-btn:enabled");
  await shot("home","#mic-btn","#more-open");
  await key("?");
  await visible("#key-hints");
  await shot("keys","#mic-btn");
  await key("W");
  await visible("#word-picker[open]");
  await key("?");
  await visible("#word-picker #key-hints");
  const shortcuts=await page.locator("#word-picker kbd").allTextContents();
  const buttons=await page.locator("#word-picker :is(button,a[href],select):visible").count();
  assert.equal(shortcuts.length,buttons,"Every visible picker action has a shortcut");
  assert.equal(new Set(shortcuts).size,shortcuts.length);
  await key("Escape");
  assert.equal(await page.isVisible("#word-picker"),true);
  await key("Escape");
  await page.locator("#preflight h2").click();
  await key("Enter");
  await page.waitForFunction(()=>!!window.feed);
  await fill(260);
  await shot("check","#cue","#mute","#mic-btn");
  await page.evaluate(()=>window.readLine(300));
  assert.equal(await page.isVisible("#judge"),false);
  await shot("pass","#begin","#cue");
  await key("Enter");
  await fill(1800);
  await visible("#live.on");
  await shot("first","#giving","#mute","#cue","#pickup");
  assert.equal(await text("#share-rounds"),"Upload recordings");
  assert.equal(await page.locator("#face .meter-bars").count(),0);
  assert.equal(await page.isVisible("#judge"),false);
  assert.equal(await text("#turn-tip"),"Listening…");
  assert.equal(await page.locator("#word-tiles .word-tile:visible").count(),gameTitles.length);
  await toolbar("upload");
  assert.equal(votes.length,0);
  await fill(6600);
  await page.evaluate(()=>window.readLine(60));
  await fill(1500);
  assert.equal(votes.length,0);
  let initial=true;
  const cycle=async(invite=true)=>{
    const lines=[];
    for (let i=0;i<6;i++) {
      assert.equal(await page.isVisible("#progress"),false);
      lines.push(await text("#cue"));
      if (initial && i===4) {
        assert.match(lines.at(-1),/[.!?]\n/);
        assert.match(await text("#rule"),/Second sentence|Just a mention|Similar sound/);
        assert.match(await text("#turn-tip"),/^(Pause a second between sentences|Read both sentences naturally)$/);
        await shot("conversation-read","#cue","#rule","#turn-tip");
        await page.evaluate(()=>{
          window.feed(Int16Array.from({length:9600},(_,n)=>2100*Math.sin(n*2*Math.PI*245/16000)));
          window.gap(1200);
        });
        assert.equal(await page.isVisible("#judge"),false,"A pause between sentences is not a miss");
        await page.evaluate(()=>{
          window.feed(Int16Array.from({length:9600},(_,n)=>2100*Math.sin(n*2*Math.PI*281/16000)));
          window.gap(700);
        });
        assert.equal(await page.isVisible("#judge"),false,"Leave a beat for the speaker to continue");
        await fill(160);
        assert.equal(await page.isVisible("#judge"),true,"Offer a verdict within one second");
        await fill(4000);
      } else await page.evaluate(i=>window.readLine(620,245+i*9),i);
      if (initial && i===4) {
        const size=page.viewportSize();
        await shot("conversation","#cue","#rule","#judge");
        await page.setViewportSize({width:320,height:520});
        await shot("small-answer","#question","#correct","#incorrect");
        for (const id of ["#match-label","#error-label"]) {
          assert.ok(await page.locator(id).evaluate(n=>n.clientHeight<=parseFloat(getComputedStyle(n).lineHeight)+1),
            "Keep each answer on one line");
        }
        await page.setViewportSize(size);
      }
      assert.equal(await text("#cue"),lines.at(-1));
      assert.equal(await text("#outcome"),"Stayed asleep");
      assert.equal(await page.isVisible("#judge"),true);
      const expected=/(?:^Say “|[.!?]\s)Computer(?:,|\.)/.test(lines.at(-1));
      assert.equal(await text("#question"),"Did you call it?");
      assert.equal(await text("#correct"),"Just talking");
      assert.equal(await text("#incorrect"),"It missed me");
      await key(expected ? "K" : "J");
    }
    initial=false;
    if (invite) {
      await visible("#round-end");
      assert.equal(await enabled(),false);
      assert.equal(await text("#cue"),"Help train these words?");
      assert.match(await text("#offer"),/each line.*public.*CC0/);
      assert.equal(await page.isVisible("#share-rounds"),false);
    } else {
      assert.equal(await enabled(),true);
      assert.equal(await page.isVisible("#round-end"),false);
      assert.match(await text("#cue"),/^Say /);
    }
    return lines;
  };
  const first=await cycle();
  await shot("offer","#opt-in","#play-local-only","#round-preview");
  await page.setViewportSize({width:320,height:390});
  await shot("compact","#opt-in","#play-local-only","#round-preview");
  await key("P");
  await visible(".recording-preview");
  assert.equal(await page.locator(".clip-list audio").count(),6);
  await tap(".recording-preview .done");
  await tap("#play-local-only");
  assert.equal(await enabled(),true);
  await fill(520);
  assert.equal(await page.getAttribute("#share-rounds","aria-checked"),"false");
  assert.equal(uploads.length,0);
  await key("G");
  await visible("#round-permission");
  assert.equal(await enabled(),false);
  await shot("permission","#round-title","#round-details","#allow-rounds","#decline-rounds");
  assert.ok(await page.locator("#round-permission .permission-info").evaluate(el=>el.scrollHeight<=el.clientHeight+1));
  await key("Escape");
  assert.equal(await enabled(),true);
  await key("G");
  await visible("#round-permission");
  await page.touchscreen.tap(2,2);
  await page.waitForFunction(()=>window.testTrack.enabled);
  assert.equal(await page.isVisible("#round-permission"),false);
  assert.equal(uploads.length,0);
  await key("Space");
  assert.equal(await enabled(),false,"focused "+await page.evaluate(()=>document.activeElement.id));
  await key("G");
  await tap("#allow-rounds");
  assert.equal(await enabled(),false,"sharing cannot unmute a paused mic");
  assert.equal(uploads.length,0);
  await key("Space");
  await fill(800);
  assert.equal(await enabled(),true,await page.evaluate(()=>[document.activeElement.id,document.querySelector("dialog[open]")?.id,document.querySelector("#mute").title,window.testTrack.readyState].join("/")));
  assert.equal(await page.isVisible("#round-end"),false);
  await shot("on","#giving","#mic-btn","#mute");
  const received=page.waitForResponse(r=>r.url().endsWith("/api/recordings"));
  const second=await cycle(false);
  assert.equal(new Set([...first,...second]).size,12);
  await fill(500);
  const result=await received;
  assert.equal(result.status(),200);
  const {receipt}=await result.json();
  const bucket=await mf.getR2Bucket("SESSIONS_R2");
  const rec=decodeStored(new Uint8Array(await (await bucket.get("private-recordings/v2/"+receipt+".iwr")).arrayBuffer()));
  assert.equal(rec.summary.completed,1);
  await page.waitForFunction(()=>document.querySelector("#save-status").textContent.startsWith("6 lines uploaded"));
  assert.equal(uploads.length,6);
  await page.waitForFunction(()=>document.querySelector("#points b").textContent==="6");
  assert.equal(await text("#points b"),"6");
  const double=await page.evaluate(async receipt=>{
    const session=await import("/js/sessions.js");
    await session.verifiedClips(receipt);
    return session.points();
  },receipt);
  assert.equal(double,6,"checking a receipt again never pays twice");
  await shot("reward","#giving","#points","#mic-btn","#mute");
  assert.equal(await text("#share-rounds"),"Upload recordings");
  await toolbar("reward");
  await key("Space");
  assert.equal(await enabled(),false);
  await shot("paused","#giving","#points","#mic-btn","#mute");
  await toolbar("paused");
  await key("Space");
  await fill(500);
  await tap("#share-rounds");
  assert.equal(await page.getAttribute("#share-rounds","aria-checked"),"false");
  await shot("off","#points","#share-rounds","#mic-btn");
  await cycle(false);
  await page.waitForFunction(()=>window.testTrack.enabled);
  await fill(500);
  assert.equal(uploads.length,6);
  assert.equal(new Set(votes.map(v=>v.round)).size,3);
  for (const round of new Set(votes.map(v=>v.round))) {
    const positions=votes.filter(v=>v.round===round && v.workMs).map(v=>v.position);
    assert.deepEqual(positions.sort(),[0,1,2,3,4,5],"One timed event for each rated line");
  }
  await key("T");
  assert.equal(await page.evaluate(()=>window.testTrack.readyState),"ended");
  assert.equal(uploads.length,6);
  // Replaying every model can outlast the mic stall timeout on a slow CPU.
  // Do that offline work once the simulated microphone is actually stopped.
  for (const upload of uploads) {
    const key=(await (await upload.response()).json()).receipt;
    const line=decodeStored(new Uint8Array(await (await bucket.get("private-recordings/v2/"+key+".iwr")).arrayBuffer()));
    assert.equal(line.summary.completed,1);
    assert.equal(await replay(line),"matched");
  }
  assert.equal(await replay(rec),"matched");

  await page.goto(entry);
  await tap("#mic-btn:enabled");
  await page.waitForFunction(()=>!!window.feed);
  await fill(500);
  assert.equal(await page.getAttribute("#share-rounds","aria-checked"),"false");
  await cycle(false);
  assert.equal(uploads.length,6,"A new visit never inherits upload permission");
  await key("T");
  // Simulate a fresh browser for the one-tap invitation.
  await page.evaluate(()=>localStorage.removeItem("wake.uploadOffered"));
  await page.goto(entry);
  await tap("#mic-btn:enabled");
  await page.waitForFunction(()=>!!window.feed);
  await fill(500);
  await cycle();
  assert.equal(uploads.length,6);
  const accepted=page.waitForResponse(r=>r.url().endsWith("/api/recordings"));
  await tap("#opt-in");
  assert.equal(await page.isVisible("dialog[open]"),false);
  assert.equal(await page.isVisible("#round-end"),false);
  await fill(500);
  assert.equal(await enabled(),true);
  assert.equal(await page.getAttribute("#share-rounds","aria-checked"),"true");
  assert.equal((await accepted).status(),200);
  assert.equal(uploads.length,7);
  await page.evaluate(()=>window.dispatchEvent(new Event("pagehide")));
  assert.equal(await page.evaluate(()=>window.testTrack.readyState),"ended");
  // Spoken responses cannot change a verdict. J and K act on exactly one row.
  await page.goto(origin+"/?test=1&words=computer,ok_computer,iterate,ok_iterate,jeeves,ok_jeeves");
  await tap("#mic-btn:enabled");
  await page.waitForFunction(()=>!!window.feed);
  await fill(480);
  const voice=async file=>{
    const pathName=path.join(ROOT,"test/fixtures",file+".wav");
    const data=Array.from(readWav(pathName).samples);
    await page.evaluate(pcm=>{window.feed(pcm);window.gap(520);},data);
  };
  const begin=votes.length;
  await voice("computer");
  await visible("#judge");
  assert.equal(await page.getAttribute("#face","data-pose"),"heard");
  assert.deepEqual(await page.locator("#judge button").allInnerTexts(),["Correct","False alarm"]);
  assert.equal(await page.getAttribute("#correct","aria-keyshortcuts"),"J");
  assert.equal(await page.getAttribute("#incorrect","aria-keyshortcuts"),"K");
  await fill(12500);
  await visible("#judge");
  assert.equal(await text("#outcome"),"Computer woke up");
  await voice("yay");
  assert.equal(await text("#cue"),"Say “Computer”");
  await key("J");
  assert.equal(await text("#cue"),"Say “Iterate”");
  await voice("computer");
  await visible("#judge");
  await voice("nay");
  assert.equal(await text("#cue"),"Say “Iterate”");
  await key("K");
  assert.equal(await text("#cue"),"Say “Jeeves”");
  await voice("computer");
  await voice("jeeves");
  await visible("#responses");
  await fill(2500);
  await page.waitForFunction(()=>document.querySelector("#mic-status").textContent==="Mic paused during tip");
  assert.equal(await enabled(),false,"The multiple-result tip pauses capture");
  assert.equal(await text("#cue"),"Say “Jeeves”");
  await key("J");
  assert.equal(await enabled(),true,"Rating the first activation cuts the tip short");
  assert.equal(await page.locator("#responses [aria-pressed=true]").count(),1);
  await key("K");
  // The last turn also had a false wake, so only the first turn passed.
  assert.equal(await text("#cue"),"I got 1 of 3 right");
  await visible("#local-take");
  const labels=votes.slice(begin).filter(v=>v.label!=="wake");
  assert.deepEqual(labels.map(v=>v.label),["tp","fp","tp","fp"]);
  assert.ok(labels.every(v=>!("method" in v)));
  assert.equal(uploads.length,7);
  // Older comparison links become one ordinary single-name round.
  await page.goto(origin+"/?test=mix&words=computer,ok_computer");
  await tap("#mic-btn:enabled");
  await page.waitForFunction(()=>!!window.feed);
  await fill(650);
  assert.deepEqual(await page.locator(".word-tile strong").allTextContents(),gameTitles);
  const seen=new Set();
  for(let i=0;i<6;i++){
    assert.equal(await page.isVisible("#progress"),false);
    const cue=await text("#cue");
    assert.doesNotMatch(cue,/\b(?:ok|okay|hey)\b/i);
    seen.add(cue);
    await page.evaluate(()=>window.readLine());
    await key(cue.includes("Computer") ? "K" : "J");
  }
  assert.equal(seen.size,6);
  assert.equal(await page.isVisible("#round-end"),false);
  assert.equal(await enabled(),true);
  assert.equal(await page.getAttribute("#share-rounds","aria-checked"),"false");
  await shot("single","#cue","#pickup","#word-tiles");
  assert.equal(uploads.length,7);
  // Older Studio invitations use the same turns, including a pause
  // between the wake and a spoken response. Replay the actual upload.
  await page.goto(origin+"/studio?script=full-suite&words=computer,iterate");
  const studioReply=page.waitForResponse(r=>r.url().endsWith("replies-v1.json"));
  await tap("#listenBtn:enabled");
  await page.waitForFunction(()=>!!window.feed);
  await (await studioReply).finished();
  await fill(560);
  await voice("computer");
  await visible('.ww-card[data-state=fired] .right');
  assert.equal(await page.getAttribute('.ww-card[data-state=fired] .right','aria-keyshortcuts'),"J");
  await key("Space");
  assert.equal(await enabled(),false);
  await fill(1800);
  await key("Space");
  await fill(560);
  await voice("yay");
  for(let step=2;step<=6;step++) {
    assert.equal(await text("#teleStep"),"Phrase "+step+" of 6");
    assert.doesNotMatch(await text("#teleText"),/\b(?:ok|okay|hey)\b/i);
    await page.evaluate(()=>window.readLine());
  }
  await visible("#review[open]");
  assert.equal(uploads.length,7);
  await tap("#jumpToShare");
  await tap("#consent");
  const studioPosted=page.waitForResponse(r=>r.url().endsWith("/api/recordings"));
  await tap("#uploadCloudBtn");
  const submission=await studioPosted;
  assert.equal(submission.status(),200);
  const studioId=(await submission.json()).receipt;
  const studio=decodeStored(new Uint8Array(await (await bucket.get("private-recordings/v2/"+studioId+".iwr")).arrayBuffer()));
  assert.deepEqual(studio.events.filter(e=>e.method).map(e=>e.method),["voice",...Array(5).fill("automatic")]);
  assert.equal(studio.events.filter(e=>e.type==="capture.paused").length,1);
  assert.equal(await replay(studio),"matched");
  assert.equal(uploads.length,8);

  await page.goto(entry);
  await page.evaluate(()=>{window.denied=true;});
  await tap("#mic-btn:enabled");
  await visible("#copy-test");
  assert.match(await text("#mic-instructions"),engine===webkit?/Safari/:/Chrome/);
  await shot("blocked","#copy-test");
  const gap=await page.evaluate(()=>{
    const box=id=>document.getElementById(id).getBoundingClientRect();
    return [box("mic-instructions").top-box("film-entry").bottom,box("mic-btn").top-box("copy-test").bottom];
  });
  assert.ok(gap.every(d=>d>=-1),"Help, copy and retry must not overlap "+gap);
  await tap("#copy-test");
  assert.equal(await page.evaluate(()=>window.copied),entry);
  await page.addInitScript(()=>{if (navigator.mediaDevices) navigator.mediaDevices.getUserMedia=undefined;});
  await page.goto(entry);
  await visible("#copy-test");
  assert.equal(await page.isVisible("#mic-btn"),false);
  await shot("unavailable","#copy-test");
  assert.deepEqual(errors,[]);
});
