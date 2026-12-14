import {test} from "node:test";
import assert from "node:assert/strict";
import {existsSync} from "node:fs";
import {createServer} from "node:http";
import {once} from "node:events";
import path from "node:path";
import {chromium,webkit} from "playwright-core";
import {findChromium} from "../lib/browser-e2e.mjs";
import {testWorker} from "../lib/worker.mjs";

for (const engine of [webkit,chromium]) test(engine.name()+" · film, captions, seek and live mic handoff",{timeout:45000},async t=>{
  const executablePath=engine===webkit ? process.env.WEBKIT_PATH || webkit.executablePath() : findChromium();
  if (!executablePath || !existsSync(executablePath)) return t.skip("Install "+engine.name());
  const server=process.env.WAKEWORDS_URL ? null : await testWorker();
  t.after(()=>server?.dispose());
  const origin=server ? (await server.ready).origin : new URL(process.env.WAKEWORDS_URL).origin;
  const browser=await engine.launch({executablePath,headless:true,args:engine===chromium?
    ["--renderer-process-limit=1","--num-raster-threads=1","--disable-gpu","--mute-audio"]:[]});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:390,height:568},isMobile:true,hasTouch:true});
  page.setDefaultTimeout(12000);
  const errors=[],requests=[];
  await page.addInitScript(()=>{
    Object.defineProperty(navigator,"share",{value:async({url})=>window.shared=url});
    Object.defineProperty(navigator,"clipboard",{value:{writeText:async text=>window.copied=text}});
    const blocked=new URLSearchParams(location.search).get("utm_source")==="x";
    Object.defineProperty(navigator,"mediaDevices",{value:blocked ? {} : {getUserMedia(){throw Error("Mic requested");}}});
  });
  await page.route("**/*",route=>{
    const r=route.request();
    if(r.method()==="POST") {errors.push(r.url());return route.abort();}
    requests.push(new URL(r.url()).pathname);
    return route.continue();
  });
  page.on("pageerror",e=>errors.push(e.message));
  const shot=async tag=>{
    if(process.env.WAKEWORDS_SCREENSHOTS) await page.screenshot({path:path.join(process.env.WAKEWORDS_SCREENSHOTS,engine.name()+"-film-"+tag+".png")});
  };
  await page.goto(origin+"/");
  const meta=name=>page.locator('meta[name="'+name+'"],meta[property="'+name+'"]').getAttribute("content");
  const ending="We’ll share the model weights with the community.";
  for (const key of ["description","og:description","twitter:description"]) {
    const copy=await meta(key);
    assert.ok(copy.endsWith(ending),key);
    assert.doesNotMatch(copy,/for free/i);
  }
  assert.equal(await meta("twitter:card"),"summary_large_image");
  assert.equal(await meta("twitter:image"),await meta("og:image"));
  assert.equal(await page.locator('meta[property^="og:video"],meta[name^="twitter:player"]').count(),0);
  const player=new URL("/player",origin);
  await page.waitForSelector("#play-intro:enabled");
  assert.equal(await meta("og:url"),"https://wakewords.iterate.com/");
  assert.equal(await page.getAttribute("#play-intro","aria-label"),"Play introduction");
  assert.equal(await page.isVisible("#keyboard-help"),false);
  assert.equal(await page.isVisible("#film-entry kbd"),false);
  assert.equal(await page.locator("#privacy,#paths,#bench .stats-link").count(),0);
  for(const [width,height] of [[1280,720],[320,390],[390,568]]) {
    await page.setViewportSize({width,height});
    const film=await page.locator("#film-entry").boundingBox();
    const bubble=await page.locator("#saying").boundingBox();
    assert.equal(await page.isVisible("#intro"),false);
    const action=await page.locator("#play-intro").boundingBox();
    assert.ok(action.y+action.height<=height);
    {
      assert.ok(bubble.y+bubble.height<=film.y);
      assert.ok(action.y>film.y && action.y+action.height<film.y+film.height);
      assert.ok(Math.abs(action.x+action.width/2-film.x-film.width/2)<1);
      assert.ok(Math.abs((action.y+action.height/2-film.y)/film.height-.785)<.025);
    }
  }
  assert.equal(await page.isVisible("#more-open"),false);
  assert.equal(await page.isVisible("#share"),false);
  assert.equal(await page.isVisible("#bench"),false);
  assert.equal(await page.isVisible("#mic-btn"),false);
  assert.ok(await page.locator("#home-film").evaluate(v=>v.paused && !v.currentTime && v.hidden && v.preload==="auto"));
  if (engine===chromium) assert.ok(requests.includes("/inline.mp4"),"Native stream starts buffering before Play");
  assert.ok(!requests.includes("/wakewords.mp4"),"Do not warm the editing master");
  await page.locator("#home-film").evaluate(v=>v.muted=true);
  const layout=()=>page.evaluate(()=>["cinema","saying","play-intro"].map(id=>{
    const r=document.getElementById(id).getBoundingClientRect();
    return [r.x,r.y,r.width,r.height];
  }));
  const initial=await layout();
  if (engine===webkit) await page.tap("#film-entry"); else await page.keyboard.press("f");
  await page.waitForSelector("#cinema #home-film:visible");
  const capable=await page.locator("#home-film").evaluate(v=>v.canPlayType("video/mp4"));
  if(capable) await page.waitForFunction(()=>document.querySelector("#home-film").currentTime>.1);
  assert.equal(await page.locator("dialog[open]").count(),0);
  assert.deepEqual((await layout())[0],initial[0]);
  for(const [width,height] of [[1236,694],[618,695],[320,390],[390,568]]) {
    await page.setViewportSize({width,height});
    const [frame]=await layout();
    assert.ok(frame[1]+frame[3]<=height);
    assert.equal(await page.isVisible("#saying"),false);
    assert.equal(await page.isVisible("#mic-btn"),false);
    assert.ok(await page.locator("#cinema").evaluate(el=>el.scrollHeight<=el.clientHeight+1 && el.scrollWidth<=el.clientWidth+1));
    await shot("inline-"+width);
  }
  await shot("embedded");
  if (capable) {
    await page.tap("#pause-film");
    await page.waitForFunction(()=>document.querySelector("#home-film").paused && document.querySelector("#home-film").controls);
    const pausedAt=await page.locator("#home-film").evaluate(v=>v.currentTime);
    await page.keyboard.press("Space");
    await page.waitForFunction(t=>{
      const v=document.querySelector("#home-film");
      return v.currentTime>t+.1 && !v.controls && !v.paused;
    },pausedAt);
    if (engine===chromium) await page.keyboard.press("n");
    else { await page.tap("#pause-film"); await page.tap("#more-open"); await page.tap("#film-feedback"); }
    await page.waitForSelector("#film-comment");
    const home=page.locator("#home-film");
    assert.ok(await home.evaluate(v=>v.paused));
    await home.evaluate(v=>{v.currentTime=4.2;});
    await page.waitForFunction(()=>document.querySelector("#frame-time").textContent==="0:04.200");
    await page.tap("#next-frame");
    await page.waitForFunction(()=>document.querySelector("#home-film").currentTime>4.21);
    await page.fill("#film-comment","A little faster <here>");
    await page.tap("#save-note");
    assert.equal(await page.locator("#note-list li").count(),1);
    await shot("notes");
    await page.setViewportSize({width:1160,height:712});
    await shot("notes-desktop");
    await page.tap("#copy-notes");
    const text=await page.evaluate(()=>window.copied);
    assert.ok(text.startsWith("Wake words · Cut 19"));
    assert.match(text,/0:04[.]22[0-9]  A little faster <here>/);
    await page.reload();
    await page.waitForSelector("#play-intro:enabled");
    await home.evaluate(v=>v.muted=true);
    await page.tap("#film-entry");
    await page.waitForFunction(()=>document.querySelector("#home-film").currentTime>.1);
    let ready;
    const master=new Promise(resolve=>ready=resolve);
    await page.route("**/wakewords.mp4*",async route=>{ await master; return route.continue(); });
    await page.tap("#pause-film");
    await page.tap("#more-open");
    await page.tap("#film-feedback");
    await page.tap("#note-list button:first-child");
    ready();
    await page.waitForFunction(()=>Math.abs(document.querySelector("#home-film").currentTime-4.225)<.005);
    await page.tap("#note-list button:nth-child(2)");
    await page.fill("#film-comment","Try this");
    await page.keyboard.press("Enter");
    assert.equal(await page.locator("#note-list button:nth-child(2)").innerText(),"Try this");
    await page.tap("#note-list button:last-child");
    assert.equal(await page.locator("#note-list li").count(),0);
    await page.tap("#notes-back");
    await page.setViewportSize({width:390,height:568});
  }
  await page.keyboard.press("Escape");
  await page.waitForSelector("#film-entry:visible");
  assert.ok(await page.locator("#home-film").evaluate(v=>v.paused && v.hidden));
  // Simulate a card on a different origin without posting or contacting X.
  const body='<meta name="viewport" content="width=device-width,initial-scale=1">'+
    '<iframe name="card" sandbox="allow-scripts allow-same-origin" width="352" height="440" src="'+origin+player.pathname+player.search+'"></iframe>';
  let preview="https://card.invalid/preview";
  if (server) {
    // Chromium treats a synthetic response as public, even at 127.0.0.1.
    // Serve the parent on a separate loopback port for local embeds.
    const parent=createServer((req,res)=>res.writeHead(200,{"Content-Type":"text/html"}).end(body));
    t.after(()=>parent.close());
    parent.listen(0,"127.0.0.1");
    await once(parent,"listening");
    preview="http://127.0.0.1:"+parent.address().port+"/preview";
  } else await page.route(preview,r=>r.fulfill({contentType:"text/html",body}));
  assert.notEqual(new URL(preview).origin,origin);
  await page.goto(preview);
  const card=page.frame({name:"card"});
  assert.equal(await card.locator("body > *").count(),1,(await card.locator("body").innerText()).slice(0,250));
  assert.equal(await card.locator("body > video[controls][playsinline]").count(),1);
  if(capable) {
    await card.locator("video").evaluate(v=>{v.muted=true;return v.play();});
    await card.waitForFunction(()=>document.querySelector("video").currentTime>.12);
    await shot("card");
  }
  // Simulate an iPhone link viewer in the same third-party sandbox. With
  // all MP4 and application requests blocked it still plays inline.
  const ios=await browser.newPage({viewport:{width:390,height:560},isMobile:true,hasTouch:true,
    userAgent:"Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Twitter for iPhone"});
  ios.setDefaultTimeout(9000);
  ios.on("pageerror",e=>errors.push(e.message));
  await ios.route("**/*",route=>{
    const req=route.request(),url=new URL(req.url());
    if(!server && req.url()===preview) return route.fulfill({contentType:"text/html",body});
    if(req.method()!=="GET" || url.pathname.endsWith(".mp4") || url.pathname.startsWith("/api/")) {
      errors.push(url.pathname);return route.abort();
    }
    return route.continue();
  });
  await ios.goto(preview);
  const embedded=ios.frame({name:"card"});
  await embedded.tap("#film-toggle");
  await embedded.waitForSelector("#film-canvas:visible");
  await embedded.waitForTimeout(450);
  await embedded.tap("#film-toggle");
  await embedded.waitForSelector("#film-scrub:visible");
  assert.ok(Number(await embedded.inputValue("#film-scrub"))>.2);
  await ios.close();
  // If the viewer blocks scripts, there must still be a normal video
  // with playback controls and a caption track, with no overlay in front.
  const plain=await browser.newPage({viewport:{width:380,height:520}});
  await plain.route("**/*",r=>r.request().resourceType()==="script" ? r.abort() : r.continue());
  for (const path of ["/player","/watch"]) {
    await plain.goto(origin+path);
    assert.equal(await plain.locator("video[controls][playsinline]:visible").count(),1);
    assert.equal(await plain.locator("video track[kind=captions]").count(),1);
    assert.equal(await plain.locator("button:visible").count(),0);
  }
  await plain.close();
  requests.length=0;
  await page.goto(origin+"/watch");
  const video=page.locator("video");
  await page.waitForSelector("figure button");
  assert.equal(await video.getAttribute("playsinline"),"");
  for(const [width,height] of [[390,568],[320,390],[568,320],[393,743]]) {
    await page.setViewportSize({width,height});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth && document.body.scrollHeight<=innerHeight+1),true,width+"x"+height);
    await shot(String(width));
  }
  assert.ok(!requests.some(p=>p.endsWith(".ikww")));
  if (!await video.evaluate(v=>v.canPlayType('video/mp4; codecs="avc1.64002a, mp4a.40.2"'))) {
    t.diagnostic("Host lacks H.264. Checking direct download.");
    return assert.equal(await page.getAttribute("[download]","href"),"/wakewords.mp4");
  }
  await video.evaluate(v=>{v.muted=true;v.textTracks[0].mode="showing";});
  if(engine===webkit)await page.tap("figure button"); else await page.keyboard.press("Space");
  await page.waitForFunction(()=>document.querySelector("video").currentTime>.15);
  assert.ok(!await page.isVisible("a.play"));
  const info=await video.evaluate(v=>[v.duration,v.videoWidth,v.videoHeight,v.controls]);
  assert.ok(Math.abs(info[0]-51.5)<.1);
  assert.deepEqual(info.slice(1),[1080,1350,true]);
  // The demonstration can move between cuts. Seek into the actual cue.
  await page.waitForFunction(()=>document.querySelector("video").textTracks[0].cues?.length>0);
  await video.evaluate(v=>{
    v.pause();
    const prompt=Array.from(v.textTracks[0].cues).find(c=>c.text.includes("what time"));
    v.currentTime=(prompt.startTime+prompt.endTime)/2;
  });
  await page.waitForFunction(()=>{
    const v=document.querySelector("video");
    return !v.seeking && v.textTracks[0].activeCues?.[0]?.text.includes("what time");
  });
  await shot("captions");
  const lastCaption=await video.evaluate(v=>Array.from(v.textTracks[0].cues).at(-1).text);
  assert.equal(lastCaption.replace(/\s+/g," "),"Your turn. Tap the mic!");
  await video.evaluate(v=>{v.currentTime=v.duration-.46;return v.play();});
  await page.waitForFunction(()=>document.querySelector("video").ended);
  await page.tap("a.play");
  await page.waitForSelector("#mic-btn:enabled");
  await page.waitForURL(origin+"/");
  await page.waitForSelector("#preflight");
  await page.setViewportSize({width:375,height:535});
  await page.tap("#more-open");
  assert.equal(await page.getAttribute("#history-link","href"),"/studio#sessions");
  assert.ok(await page.isVisible('#more a[href="/about"]'));
  await page.keyboard.press("Escape");
  await page.tap("#share");
  assert.equal(await page.evaluate(()=>window.shared),origin+"/");
  // The standalone player only hands off once. A reload starts on Play.
  await page.reload();
  await page.waitForSelector("#play-intro:enabled");
  assert.ok(!await page.isVisible("#mic-btn"));
  await page.goto(origin+"/?utm_source=x");
  await page.waitForSelector("#play-intro:enabled");
  assert.ok(await page.isVisible("#saying"));
  assert.equal(await page.isVisible("#copy-test"),false);
  await page.tap("#play-intro");
  await page.tap("#skip-film");
  await page.waitForSelector("#copy-test");
  assert.match(await page.innerText("#mic-instructions"),/Safari|Chrome/);
  for (const [width,height] of [[320,390],[375,535]]) {
    await page.setViewportSize({width,height});
    const copy=await page.locator("#copy-test").boundingBox();
    assert.ok(copy.y+copy.height<=height,"Mic fallback above the fold at "+width);
  }
  await shot("blocked");
  await page.locator("#home-film").evaluate(v=>v.muted=true);
  await page.tap("#more-open");
  await page.tap("#film-menu");
  await page.waitForSelector("#home-film:visible");
  assert.equal(await page.locator("dialog[open]").count(),0);
  if(capable) await page.waitForFunction(()=>document.querySelector("#home-film").currentTime>.1);
  await page.keyboard.press("Escape");
  await page.tap("#copy-test");
  await page.waitForFunction(()=>!!window.copied);
  assert.equal(await page.evaluate(()=>window.copied),origin+"/");
  assert.deepEqual(errors,[]);
});
