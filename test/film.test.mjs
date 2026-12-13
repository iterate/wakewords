import {test} from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {testWorker} from "./lib/worker.mjs";

for (const name of ["inline.mp4","wakewords.mp4"]) test(name+" supports WebKit probes, open-ended seeks, suffixes and retries",async t=>{
  const file=await readFile("web/public/"+name);
  const mf=await testWorker();
  t.after(()=>mf.dispose());
  const url=new URL("/"+name,await mf.ready);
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

test("the intro, cover, social player and subtitles refer to the same edit",async()=>{
  const text=file=>readFile("web/public/"+file,"utf8");
  const [home,watch,player,captions]=await Promise.all(["index.html","watch.html","player.html","wakewords.vtt"].map(text));
  const cut=home.match(/data-cut="(\d+)"/)[1];
  for(const html of [home,watch,player]) {
    assert.ok(html.includes("/inline.mp4?v="+cut));
    assert.ok(html.includes("/wakewords.vtt?v="+cut));
  }
  for(const html of [home,watch]) {
    assert.ok(html.includes("/film-card.png?v="+cut));
    assert.ok(html.includes("Scotty speaks into a wired mouse beside a beige CRT computer."));
  }
  const sources=home.match(/imagesrcset="([^"]+)"/)[1];
  assert.ok(home.includes(' srcset="'+sources+'"'));
  assert.ok(sources.includes("/film-hero.webp?v="+cut+" 3x"));
  assert.deepEqual(sources.split(", ").map(s=>s.split(" ")[1]),["1x","2x","3x"]);
  assert.deepEqual(captions.match(/^Computer, .+$/gm).slice(0,3),
    ["Computer, take us home.","Computer, lights on.","Computer, what time is it?"]);
  for(const line of ["Here’s how it works.","One. Play a 30-second game","Two. We improve the wake word model",
    "Three. You say","Computer!","And your computer listens.","train any wake word!","HAL.","Tap the mic"])
    assert.ok(captions.includes(line),line);
  assert.doesNotMatch(captions,/Hey Siri|OK Google|OK, (Computer|Jeeves|Iterate)/i);
  assert.ok(!home.includes("data-snooze"),"The cover stays asleep across requests.");
});
