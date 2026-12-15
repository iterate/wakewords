import {test} from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {testWorker} from "./lib/worker.mjs";

for (const name of ["inline.mp4","wakewords.mp4"]) test(name+" supports WebKit probes, open-ended seeks, suffixes and retries",async t=>{
  const file=await readFile("web/public/"+name);
  const mf=await testWorker();
  t.after(()=>mf.dispose());
  const url=new URL("/"+name,await mf.ready);
  const head=await fetch(url,{method:"HEAD"});
  assert.equal(head.status,200);
  assert.match(head.headers.get("cache-control"),/no-transform/);
  assert.equal(Number(head.headers.get("content-length")),file.length);
  assert.equal((await head.arrayBuffer()).byteLength,0);
  const parts=[["0-1",0,2],["50201-120478",50201,120479],["-101",file.length-101,file.length],
    [(file.length-20)+"-",file.length-20,file.length],[(file.length-11)+"-99999999",file.length-11,file.length]];
  for(const [spec,start,limit] of parts) {
    const response=await fetch(url,{headers:{Range:"bytes="+spec}});
    assert.equal(response.status,206,spec);
    assert.equal(response.headers.get("accept-ranges"),"bytes");
    assert.equal(response.headers.get("content-type"),"video/mp4");
    assert.equal(response.headers.get("content-range"),"bytes "+start+"-"+(limit-1)+"/"+file.length);
    assert.equal(+response.headers.get("content-length"),limit-start);
    assert.ok(file.subarray(start,limit).equals(Buffer.from(await response.arrayBuffer())));
  }
  for(const spec of ["8-3",file.length+"-","-0"]) {
    const response=await fetch(url,{headers:{Range:"bytes="+spec}});
    assert.equal(response.status,416);
    assert.equal(response.headers.get("content-range"),"bytes */"+file.length);
  }
  const resume=await fetch(url,{headers:{Range:"bytes=1-2","If-Range":'"old"'}});
  assert.equal(resume.status,200);
  assert.ok(file.equals(Buffer.from(await resume.arrayBuffer())));
});

test("the intro, watch page, player and captions share an edit while social cards link to the site",async()=>{
  const text=file=>readFile("web/public/"+file,"utf8");
  const [home,watch,player,captions]=await Promise.all(["index.html","watch.html","player.html","wakewords.vtt"].map(text));
  const cut=home.match(/data-cut="(\d+)"/)[1];
  for(const html of [home,watch,player]) {
    assert.ok(html.includes((html===watch ? "/wakewords.mp4?v=" : "/inline.mp4?v=")+cut));
    assert.ok(html.includes("/wakewords.vtt?v="+cut));
  }
  for(const html of [home,watch]) {
    assert.match(html,/<meta name="twitter:card" content="summary_large_image">/);
    assert.doesNotMatch(html,/<meta [^>]*"(?:og:video|twitter:player|video:duration)/);
    assert.ok(html.includes("/film-card.png?v="+cut));
    assert.ok(html.includes("Computer, wake up! Scotty speaks into a wired mouse next to a sleeping desktop computer."));
  }
  const sources=home.match(/imagesrcset="([^"]+)"/)[1];
  assert.ok(home.includes(' srcset="'+sources+'"'));
  assert.ok(sources.includes("/film/hero-1200.webp?v="+cut+" 3x"));
  assert.deepEqual(sources.split(", ").map(s=>s.split(" ")[1]),["1x","2x","3x"]);
  const transcript=captions.replace(/<\/?i>/g,"").replace(/\s+/g," ");
  const lines=[
    "What if your computer listened when you said…",
    "Computer?",
    "Or… hear me out.",
    "Pibler. Itty?",
    "[Clears throat] Jeeves.",
    "Garple?",
    "[Laughs] Wait…",
    "Bifbof!",
    "Yes?",
    "[Laughs] Oh, it loves that one!",
    "Whatever you want to call it.",
    "That name is a wake word.",
    "Wake words need to be trained",
    "on lots of examples of human speech.",
    "No wonder we’re all stuck saying Siri or Alexa.",
    "But what if we could train",
    "loads of wake words together,",
    "just by playing a game?",
    "Here’s how it works.",
    "You play right here on this site.",
    "Read a line out loud.",
    "Computer, what time is it?",
    "Yes?",
    "Tell us if we got it right.",
    "Share your recordings,",
    "and we’ll use them to improve the wake words.",
    "Then anyone can download the models",
    "and use them in their own projects!",
    "Your turn. Tap the mic!"
  ];
  let offset=0;
  for(const line of lines){
    const index=transcript.indexOf(line,offset);
    assert.ok(index>=offset,line);
    offset=index+line.length;
  }
  assert.doesNotMatch(captions,/free for|for free|free forever|works for us|small talk|OK, (Computer|Jeeves|Iterate)/i);
  const stamps=Array.from(captions.matchAll(/^00:00:([\d.]+) --> 00:00:([\d.]+)/gm),m=>m.slice(1).map(Number));
  assert.equal(stamps.length,lines.length);
  assert.ok(stamps.at(-1)[1]>51);
  for (const [i,[start,end]] of stamps.entries()) {
    assert.ok(start>=(stamps[i-1]?.[1]||0) && start<end && end<=51.5);
  }
  assert.ok(!home.includes("data-snooze"),"The cover stays asleep across requests.");
});
