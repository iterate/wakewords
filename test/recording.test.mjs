import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { exportTakes, extract } from "../tools/recordings.mjs";
import { validQuickPack } from "../tools/replay.mjs";
import { assemble } from "../web/public/js/bundle.js";
import { partition } from "../web/readout.ts";
import { sharedCohort } from "../web/recordings.ts";
import { testWorker } from "./lib/worker.mjs";
import { installFakeWebAudio, readWav, readPack, loadWasmModule, ROOT } from "./lib/shipped-path.mjs";
import { EventBus } from "../web/public/js/events.js";
import { speechTurn } from "../web/public/js/turn.js";
import { displayName, displayPrompt, unquote, splitPrompt } from "../web/public/js/links.js";
import { phrase } from "../web/public/js/phrases.js";
import { AudioCaptureProcessor, WakeWordWasmProcessor, VadTranscribeProcessor, FeedbackStateMachine, PromptTeleprompterProcessor, encodeWav16k } from "../web/public/js/processors.js";
import { recordingBody } from "../web/public/js/sessions.js";
import { closeTimeline, markAt, revise, reviewRows, sha256, summarize, recordingType, windowsFor } from "../web/public/js/recording.js";

test("Private holds keep the mic audio. Shared windows exclude cue playback and adjacent turns.",()=>{
  const events=[
    {capture:"hold"},
    {type:"prompt.shown",id:"one",tMs:0},
    {type:"detector.activated",chime:true,promptId:"one",tMs:1260},
    {type:"detector.activated",chime:true,promptId:"one",tMs:2800},
    {type:"prompt.completed",promptId:"one",tMs:3100},
    {type:"prompt.shown",id:"two",tMs:3100},
    {type:"detector.activated",promptId:"two",tMs:3900},
  ];
  const crop=windowsFor(events,5100);
  assert.deepEqual(crop(1260,"one"),{windowStartMs:0,windowEndMs:1260});
  assert.deepEqual(crop(1350,"one"),{windowStartMs:0,windowEndMs:1260});
  assert.deepEqual(crop(2800,"one"),{windowStartMs:1580,windowEndMs:2800});
  assert.deepEqual(crop(3900,"two"),{windowStartMs:3100,windowEndMs:4300});
  assert.throws(()=>crop(3000,"two"));
});

test("The spoken reply is excluded from this clip and a fast following prompt",()=>{
  const events=[
    {capture:"live"},
    {type:"prompt.shown",id:"one",tMs:200},
    {type:"detector.activated",promptId:"one",tMs:1400,chime:"yes"},
    {type:"prompt.completed",promptId:"one",tMs:1600},
    {type:"prompt.shown",id:"two",tMs:1600},
  ];
  const bounds=windowsFor(events,4600);
  assert.deepEqual(bounds(1400,"one"),{windowStartMs:200,windowEndMs:1400});
  assert.deepEqual(bounds(1900,"two"),{windowStartMs:1900,windowEndMs:1900});
  assert.deepEqual(bounds(2900,"two"),{windowStartMs:2100,windowEndMs:3300});
  const free=windowsFor([events[0],{...events[2],promptId:null}],4600);
  assert.equal(free(3400,null).windowStartMs,2100);
});

test("Live clips cannot cross a mute, the previous prompt or a wake chime",()=>{
  const events=[
    {capture:"live"},
    {type:"prompt.shown",id:"one",tMs:200},
    {type:"capture.paused",tMs:900},
    {type:"detector.activated",promptId:"one",tMs:1620,chime:true},
    {type:"capture.paused",tMs:2200},
    {type:"prompt.completed",promptId:"one",tMs:3000},
    {type:"prompt.shown",id:"two",tMs:3000},
  ];
  const crop=windowsFor(events,4900);
  assert.deepEqual(crop(860,"one"),{windowStartMs:200,windowEndMs:900});
  assert.deepEqual(crop(900,"one"),{windowStartMs:200,windowEndMs:900});
  assert.deepEqual(crop(1620,"one"),{windowStartMs:900,windowEndMs:1620});
  assert.deepEqual(crop(2080,"one"),{windowStartMs:1940,windowEndMs:2200});
  assert.deepEqual(crop(2920,"one"),{windowStartMs:2200,windowEndMs:3000});
  assert.deepEqual(crop(3900,"two"),{windowStartMs:3000,windowEndMs:4300});
  assert.throws(()=>crop(3100,"one"));
  const free=windowsFor([{capture:"live"},events[2],{...events[3],promptId:null}],3500);
  assert.deepEqual(free(1620,null),{windowStartMs:900,windowEndMs:1620});
  const fast=windowsFor([events[0],events[1],{...events[3],tMs:2900},events[5],events[6]],4900);
  assert.deepEqual(fast(3900,"two"),{windowStartMs:3220,windowEndMs:4300});
});

test("Mic check reports amplitude but bypasses detection, the event clock and storage",()=>{
  const bus=new EventBus(), mic=new AudioCaptureProcessor(bus);
  const amplitudes=[],audio=[];
  bus.on("audio.chunk",e=>audio.push(e));
  mic.monitor=rms=>amplitudes.push(rms);
  mic.append(new Int16Array(320).fill(8192));
  assert.deepEqual(amplitudes,[.25]);
  assert.equal(audio.length,0);
  assert.equal(mic.totalSamples,0);
  assert.equal(mic.recordedChunks.length,0);
  mic.stop();
  mic.append(new Int16Array(320).fill(4096));
  assert.equal(audio[0].rms,.125);
  assert.equal(mic.durationMs(),20);
});

function setup() {
  let clock = 0;
  const bus = new EventBus();
  bus.startClock(() => clock);
  const prompts = new PromptTeleprompterProcessor(bus);
  const sm = new FeedbackStateMachine(bus, () => ({ promptId: prompts.activePromptId }));
  bus.emit("session.started", {
    sessionId: randomUUID(), inputRate: 44100, scriptId: "custom", participant: "", transcription: false,
    models: [{ name: "computer", threshold: .61, originalThreshold: .61, window: 5, route: "voice" }],
    pack_sha256: "b".repeat(64), release_sha256: "a".repeat(64),
  });
  prompts.loadFromUrlParams("?prompts=Computer.|Read%3A+commuter");
  prompts.start();
  const activate = (ms, countdownMs = 8000, promptId = prompts.activePromptId) => {
    clock = ms;
    return bus.emit("detector.activated", {
      model: "computer", modelIdx: 0, route: "voice", score: .93, threshold: .61,
      countdownMs, promptId,
    });
  };
  return { bus, sm, prompts, activate, at: t => { clock = t; } };
}

function guidedLine(text) {
  const {bus,sm,at}=setup(), turn=speechTurn();
  turn.prompt(text);
  let t=0;
  function frames(count,rms=0) {
    let countdown=false;
    for (let i=0;i<count;i++) {
      at(t+=20);
      bus.emit("audio.chunk",{rms});
      const end=turn.push(null,rms,sm.floor);
      if (end==="ready") sm.clearVoice();
      if (end==="quiet") assert.ok(sm.rate("computer","fn",false,null,"automatic"));
      countdown ||= typeof turn.progress()==="number";
    }
    return countdown;
  }
  return {frames,rows:()=>reviewRows(closeTimeline(bus.getPersistedEvents(),t,"stopped"))};
}

test("An adapting noise floor cannot count a steady background as someone speaking",()=>{
  for (const level of [.004,.01,.02]) {
    const {frames,rows}=guidedLine("Computer");
    frames(25);
    assert.equal(frames(575,level),false);
    assert.equal(rows().length,0);
    frames(25,level*6); frames(90,level);
    assert.equal(rows().length,1);
  }
});

test("A pause after the name keeps the name in a missed command, even just before the countdown ends",()=>{
  for (const [gap,background] of [[25,0],[40,0],[64,0],[79,0],[64,110]]) {
    const {frames,rows:review}=guidedLine("Computer, dim the lights");
    frames(25); frames(background,.006);
    const nameStart=(25+background)*20;
    frames(25,.05); frames(gap); frames(56,.15); frames(90);
    const rows=review();
    assert.equal(rows.length,1);
    assert.equal(rows[0].label,"fn");
    assert.ok(rows[0].windowStartMs<=nameStart && rows[0].windowEndMs>=nameStart+500,
      "Lost the name after "+gap*20+" ms pause with "+background*20+" ms of background");
    assert.ok(rows[0].windowEndMs-rows[0].windowStartMs<=2500);
  }
});

test("A room hum before the first sentence cannot take the place of the second",()=>{
  let t=0;
  const bus=new EventBus();
  bus.startClock(()=>t);
  const sm=new FeedbackStateMachine(bus,()=>({promptId:"one"}),{eachWake:true});
  bus.emit("prompt.shown",{id:"one",phraseId:"p1234abcd",text:"It’s dark. I can’t see my computer."});
  const frames=(n,rms)=>{for(let i=0;i<n;i++){t+=20;bus.emit("audio.chunk",{rms});}};
  frames(45,.009); frames(10,.001); frames(35,.009);
  const first=t;
  frames(36,.075); frames(60,.007);
  assert.ok(sm.firstVoice>=first && sm.firstVoice<=first+80);
  assert.equal(sm.readyToRate(),false);
  const second=t;
  frames(83,.075);
  const finish=t;
  frames(50,.003);
  assert.equal(sm.secondVoice,second+20);
  assert.equal(sm.readyToRate(),true);
  assert.equal(bus.getPersistedEvents().length,1);
  assert.ok(sm.rate("computer","tn"));
  const {anchorMs}=bus.getPersistedEvents().at(-1);
  const {windowStartMs:start,windowEndMs:end}=windowsFor([],t)(anchorMs);
  assert.ok(start<=second && end>=finish && end-start<=2500);
});

test("The public crop keeps sentence two when the call was missed or correctly ignored",()=>{
  for(const label of ["fn","tn"]) for(const gap of [0,12,40,70,100]) {
    let t=0;
    const bus=new EventBus();
    bus.startClock(()=>t);
    const sm=new FeedbackStateMachine(bus,()=>({promptId:"one"}),{eachWake:true});
    bus.emit("prompt.shown",{phraseId:"p1234abcd",text:label==="fn" ? "It’s dark. Computer, lights on." : "It’s dark. I can’t see my computer."});
    const frames=(n,rms=0)=>{for(let i=0;i<n;i++){t+=20;bus.emit("audio.chunk",{rms});}};
    frames(20); frames(46,.06); frames(gap);
    const second=t;
    frames(80,.12); frames(100);
    assert.equal(sm.rate("computer",label),true);
    const {anchorMs}=bus.getPersistedEvents().at(-1);
    const window=windowsFor([],t)(anchorMs);
    assert.ok(window.windowStartMs<=second && window.windowEndMs>=second+1600,"Missing second sentence with "+gap*20+" ms gap");
    assert.ok(window.windowEndMs-window.windowStartMs<=2500);
    sm.nextPrompt();
    assert.equal(sm.secondVoice,null);
    assert.equal(sm.twoSentences,false);
  }
});

test("A short pause, the comma after a name, and a late mention keep their place in a conversation",()=>{
  for (const label of ["fn","tn"]) {
    let time=0;
    const bus=new EventBus();
    bus.startClock(()=>time);
    const sm=new FeedbackStateMachine(bus,()=>({promptId:"one"}),{eachWake:true});
    bus.emit("prompt.shown",{id:"one",phraseId:"p1234abcd",
      text:label==="fn" ? "We’re here. Computer, open the door." : "It’s dark. I can’t see the pickles."});
    const frames=(n,rms=0)=>{for(let i=0;i<n;i++){time+=20;bus.emit("audio.chunk",{rms});}};
    frames(15); frames(38,.09); frames(9);
    assert.equal(sm.readyToRate(),false);
    const onset=time;
    frames(36,.08);
    if (label==="fn") {
      frames(35);
      assert.equal(sm.readyToRate(),false);
      frames(48,.1);
    } else frames(67,.1);
    assert.equal(sm.secondVoice,onset+20);
    const end=time;
    frames(40);
    assert.equal(sm.readyToRate(),true);
    assert.equal(bus.getPersistedEvents().length,1);
    assert.equal(sm.rate(label==="fn"?"computer":"pickles",label),true);
    const {anchorMs}=bus.getPersistedEvents().at(-1);
    const clip=windowsFor([],time)(anchorMs);
    assert.ok(clip.windowStartMs<=onset-100);
    assert.ok(clip.windowEndMs>=(label==="tn"?end:onset+720));
    assert.ok(clip.windowEndMs-clip.windowStartMs<=2500);
  }
});

test("Each wake can be rated independently, including repeats of one word",()=>{
  const bus=new EventBus();
  const feedback=new FeedbackStateMachine(bus,()=>({promptId:"test"}),{eachWake:true});
  for (const [model,tMs] of [["computer",1300],["ok_computer",2900],["computer",4500]]) {
    bus.emit("detector.activated",{model,tMs,promptId:"test"});
  }
  const [first,other,repeat]=feedback.wakes();
  assert.equal(feedback.rate("computer","tp",true,other.id),false);
  assert.equal(feedback.rate("computer","tp",true,first.id),true);
  assert.equal(feedback.rate("computer","fp",true,first.id),false);
  assert.equal(feedback.rate("computer","fp",true,repeat.id),true);
  assert.equal(feedback.rate("ok_computer","fp",true,other.id),true);
  const labels=bus.getPersistedEvents().slice(3);
  assert.deepEqual(labels.map(e=>[e.activationEventId,e.anchorMs]),[[first.id,1300],[repeat.id,4500],[other.id,2900]]);
  assert.equal(feedback.wakes().length,0);
});

test("Free listening pauses the feedback clock as well as the microphone",async()=>{
  const bus=new EventBus();
  const feedback=new FeedbackStateMachine(bus,()=>({promptId:null}),{eachWake:true});
  bus.emit("detector.activated",{model:"computer",tMs:800,countdownMs:20,promptId:null});
  await new Promise(resolve=>setTimeout(resolve,40));
  assert.equal(feedback.wakes().length,1);
  bus.emit("audio.chunk",{tMs:820,rms:0});
  assert.equal(feedback.wakes().length,0);
});

test("A prompt remains rateable across a pause but never across the next prompt",async()=>{
  const { bus, sm, prompts, activate, at } = setup();
  activate(300,3);
  await new Promise(resolve=>setTimeout(resolve,20));
  at(12300);
  assert.equal(sm.rate("computer","tp"),true);
  prompts.next();
  assert.equal(sm.hasVoice(),false);
  bus.emit("audio.chunk",{rms:.1});
  at(25000);
  assert.equal(sm.rate("computer","tn"),true);
  assert.equal(sm.rate("computer","tn"),false);
  sm.nextPrompt();
  assert.equal(sm.hasVoice(),false);
});

test("Only explicit votes count, even on expiry, a repeated detection, next prompt or Stop", async () => {
  const { bus, sm, prompts, activate, at } = setup();
  assert.equal(sm.rate("computer", "fn"), false);
  activate(200, 3, null);
  await new Promise(done => setTimeout(done, 20));
  assert.equal(sm.rate("computer", "tp"), false);
  activate(1020);
  activate(2020);
  assert.ok(sm.rate("computer", "fp"));
  activate(3040);
  prompts.next();
  assert.equal(sm.rate("computer", "tp"), false);
  at(3500);
  bus.emit("audio.chunk", { rms: .08 });
  at(4900);
  assert.ok(sm.rate("computer", "tn"));
  assert.equal(sm.rate("computer", "tn"), false);
  activate(5100);
  sm.nextPrompt();
  const events = closeTimeline(bus.getPersistedEvents(), 5200, "stopped");
  assert.deepEqual(summarize(events).counts, { tp: 0, fp: 1, fn: 0, tn: 1, unrated: 4 });
  const [, , wrong, , quiet] = reviewRows(events);
  assert.equal(quiet.anchorMs, 3500);
  assert.equal(wrong.prompt.text, "Computer.");
  assert.equal(quiet.prompt.kind, "negative");
  assert.ok(events.every(e => e.type !== "audio.chunk"));
  const revised = revise(revise(events, wrong, "tp"), quiet, null);
  const marked = markAt(revised, "computer", 5201, "fn");
  assert.deepEqual(summarize(marked).counts, { tp: 1, fp: 0, fn: 1, tn: 0, unrated: 4 });
  assert.equal(reviewRows(marked).at(-1).windowEndMs, 5200);
});

test("Names and spoken lines drop enclosing quotes without changing training prompts", () => {
  assert.equal(displayName("ok_computer"), "OK, Computer");
  assert.equal(displayName("hey_nova"), "Hey Nova");
  assert.equal(unquote("“Jeeves”"), "Jeeves");
  assert.equal(displayPrompt('Say "Okay, Jeeves, dim the lights"'), "Say Okay, Jeeves, dim the lights");
  assert.equal(displayPrompt("Read: “We need to iterate.”"), "Read We need to iterate.");
  assert.deepEqual(splitPrompt('Say softly: "Okay, Computer."'), {instr:"Say softly",quote:"Okay, Computer."});
  const line = phrase("ok_computer","positive","What time is it?");
  assert.equal(displayPrompt(line.text), "OK, Computer, what time is it?");
  assert.equal(line.text, "OK, Computer, what time is it?");
});

test("Guided links accept only available words and bounded scripts", () => {
  const p = new PromptTeleprompterProcessor(new EventBus());
  assert.equal(p.loadFromUrlParams("?script=constructor").scriptId, "");
  assert.deepEqual(p.loadFromUrlParams("?models=bad,iterate,iterate&script=computer").models,
    ["iterate"]);
  const subset = p.loadFromUrlParams("?word=Iterate&words=Okay%20Iterate,iterate&script=full-suite");
  assert.deepEqual(subset.models, ["iterate"]);
  assert.deepEqual(subset.prompts.map(p => p.expectedModel), ["iterate", "iterate", "iterate"]);
  assert.deepEqual(p.loadFromUrlParams("?word=OK,-computer&script=words").models, []);
  assert.equal(p.loadFromUrlParams("?word=OK,%20Computer&script=words").prompts[0].text, "Computer.");
  assert.equal(p.loadFromUrlParams("?words=Jeeves,computer&script=commands").prompts.length, 4);
  assert.equal(p.loadFromUrlParams("?word=nonsense").unknown, true);
  const custom = p.loadFromUrlParams("?prompts=" + encodeURIComponent(("Say: Read my emails|" + "a".repeat(300) + "|").repeat(30)));
  assert.equal(custom.prompts[0].kind, "positive");
  assert.equal(custom.prompts[1].text.length, 200);
  assert.equal(custom.prompts.length, 40);
  assert.equal(p.loadFromUrlParams("?script=endings").prompts.length,4);
  for (const name of ["iterate","ok_iterate"]) {
    const { prompts } = p.loadFromUrlParams("?script=endings&words="+name);
    assert.deepEqual(prompts.map(q=>q.kind),["positive","negative","negative","positive"]);
    assert.ok(prompts.every(q=>q.expectedModel==="iterate"));
    assert.ok(prompts.filter(q=>q.kind==="negative").every(q=>/iterat(es|ed)\./i.test(q.text)));
  }
  const all = p.loadFromUrlParams("?script=full-suite");
  assert.deepEqual(all.models, ["computer","iterate","jeeves"]);
  for(const script of ["words","commands","british-t","computer","jeeves","endings","full-suite"]) {
    const preset=p.loadFromUrlParams("?script="+script);
    assert.ok(preset.prompts.length);
    for(const q of preset.prompts){
      assert.ok(all.models.includes(q.expectedModel));
      assert.doesNotMatch(q.text,/\b(?:okay|ok|hey)\b/i);
    }
  }
  assert.ok(all.prompts.every(q => all.models.includes(q.expectedModel)));
});

test("A private session round trips atomically, stays separate from the public list and pins cohorts", async () => {
  const mf = await testWorker();
  try {
    const bucket = await mf.getR2Bucket("SESSIONS_R2");
    const url = "https://test.local/api/recordings";
    const send = async (blob, extra = {}) => mf.dispatchFetch(url, {
      method: "POST", body: await blob.arrayBuffer(),
      headers: { "content-type": recordingType, ...extra },
    });
    const { bus, sm, prompts, activate, at } = setup();
    activate(900);
    sm.rate("computer", "tp");
    at(1300);
    prompts.next();
    at(2000);
    bus.emit("audio.chunk", { rms: .1 });
    sm.rate("computer", "tn");
    at(2500);
    prompts.next();
    const events = closeTimeline(bus.getPersistedEvents(), 2500, "finished");
    const audio = await encodeWav16k([new Int16Array(40000).fill(-3276)]).arrayBuffer();
    const rec = { events, audio, speaker_id: "web_" + randomUUID(), details: { distance: "nearby" } };
    const blob = recordingBody(rec);
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const header = JSON.parse(new TextDecoder().decode(bytes.subarray(0, bytes.indexOf(10))));
    const bad = async mutate => {
      const copy = structuredClone(header);
      mutate(copy);
      assert.equal((await send(new Blob([JSON.stringify(copy), "\n", audio]))).status, 400);
    };
    await bad(d => { delete d.consent; });
    await bad(d => d.speaker_id = "not-a-browser");
    await bad(d => d.split = "train");
    await bad(d => d.details.first_t = "tap");
    await bad(d => d.events.at(-1).tMs++);
    await bad(d => d.events[0].models[0].threshold = .8);
    await bad(d => d.events[3].activationEventId = "nonexistent");
    await bad(d => d.events[3].windowStartMs++);
    await bad(d => d.events[3].model = "jeeves");
    await bad(d => d.events.splice(4, 0, { ...d.events[3], id: "double_vote" }));
    await bad(d => d.events.splice(4, 0, { ...d.events[3], id: "mic", type: "audio.chunk" }));
    assert.equal((await send(blob.slice(0, -2))).status, 400);
    assert.equal((await send(recordingBody({ ...rec, audio: new ArrayBuffer(audio.byteLength) }))).status, 400);
    assert.equal((await send(blob, { origin: "https://other.local" })).status, 403);
    assert.equal((await send(blob, { "content-type": "text/plain" })).status, 415);
    assert.equal((await bucket.list()).objects.length, 0);
    const resp = await send(blob);
    assert.equal(resp.status, 200);
    const { receipt } = await resp.json();
    assert.match(receipt, /^[a-f0-9]{64}$/);
    assert.equal((await (await send(blob)).json()).receipt, receipt);
    const conflict = recordingBody({ ...rec, events: revise(events, reviewRows(events)[0], "fp") });
    assert.equal((await send(conflict)).status, 409);
    const key = "private-recordings/v2/" + receipt + ".iwr";
    const data = new Uint8Array(await (await bucket.get(key)).arrayBuffer());
    const split = data.indexOf(10);
    const stored = JSON.parse(new TextDecoder().decode(data.subarray(0, split)));
    assert.deepEqual(data.subarray(split + 1), new Uint8Array(audio));
    assert.deepEqual(stored.summary, summarize(events));
    assert.deepEqual(stored.events, events);
    assert.deepEqual(stored.details, rec.details);
    assert.equal((await bucket.list()).objects.length, 1);
    assert.equal((await mf.dispatchFetch(url)).status, 405);
    assert.equal((await mf.dispatchFetch(url + "/" + receipt)).status, 404);
    assert.equal((await mf.dispatchFetch("https://test.local/" + key)).status, 404);
    assert.equal((await mf.dispatchFetch("https://test.local/api/sessions")).status,404);
    const ratings = async pack => (await mf.dispatchFetch("https://test.local/api/ratings/" + pack)).json();
    const result = await ratings("b".repeat(64));
    assert.deepEqual(result.studio, {
      sessions: 1, ratings: 2, at_list_limit: false,
      by_word: { computer: { correct: 1, missed: 0, incorrect: 0, quiet: 1 } },
    });
    assert.ok(!JSON.stringify(result).includes(rec.speaker_id));
    assert.equal((await ratings("a".repeat(64))).studio, undefined);
    const tuned = structuredClone(rec);
    tuned.events[0].sessionId = tuned.events.at(-1).sessionId = randomUUID();
    tuned.events[0].models[0].originalThreshold = .8;
    assert.equal((await send(recordingBody(tuned))).status, 200);
    assert.deepEqual(await ratings("b".repeat(64)), result);
    const clipResponse = await mf.dispatchFetch("https://test.local/api/models/iterate/clips", {
      method: "POST", body: JSON.stringify({ consent: "clip-training-evaluation-and-model-release-v1", client_id: randomUUID(), speaker_id: rec.speaker_id,
        label: "tp", is_pos: true, pcm16_b64: Buffer.alloc(6400).toString("base64") }),
    });
    assert.equal((await clipResponse.json()).split, stored.split);
  } finally {
    await mf.dispose();
  }
});

test("Operator export keeps the full timeline, crops votes once and keeps evaluation off the listening page", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "wake-studio-"));
  const input = path.join(root, "input");
  const destination = path.join(root, "human");
  const mf = await testWorker();
  try {
    await mkdir(input);
    const bucket = await mf.getR2Bucket("SESSIONS_R2");
    const ids = {};
    const pack = readPack("computer.ikww");
    const fixture = readWav(path.join(ROOT, "test/fixtures/computer.wav")).samples;
    const wasm = await loadWasmModule();
    const length = 6400;
    for (const kind of ["eval", "train", "validation", "tuned", "inconsistent"]) {
      const bus = new EventBus();
      const ww = new WakeWordWasmProcessor(bus, wasm);
      const [model] = ww.loadBundle(pack);
      const sm = new FeedbackStateMachine(bus, () => ({ promptId: null }));
      let t = 0;
      bus.startClock(() => t);
      bus.emit("session.started", {
        sessionId: randomUUID(), inputRate: 48000, scriptId: "", transcription: false,
        participant: "</script><img onerror=alert(1)>",
        models: [{ name: model.name, window: model.window, route: model.route,
          threshold: model.threshold, originalThreshold: model.threshold }],
        release_sha256: await sha256(readPack()), pack_sha256: await sha256(pack),
      });
      const pcm = new Int16Array(length * 16);
      pcm.set(fixture, kind === "eval" ? 3200 : kind==="validation" ? 1280 : 0);
      pcm.set(fixture, 3200 * 16);
      for (let i = 0; i < pcm.length; i += 320) {
        t += 20;
        bus.emit("audio.chunk", { rms: 0, samples16k: pcm.subarray(i, i + 320) });
        if (t === 2800) assert.ok(sm.rate("computer", "tp"));
      }
      sm.nextPrompt();
      const events = closeTimeline(bus.getPersistedEvents(), length, "stopped");
      if (kind === "tuned") {
        events[0].models[0].threshold = .8;
        for (const e of events) if (e.type === "detector.activated") e.threshold = .8;
      }
      if (kind === "inconsistent") pcm.fill(0);
      let speaker_id;
      do { speaker_id = "web_" + randomUUID(); } while (partition(speaker_id) !== (kind === "eval" ? "test" : kind === "validation" ? "validation" : "train"));
      const audio = await encodeWav16k([pcm]).arrayBuffer();
      const resp = await mf.dispatchFetch("https://test.local/api/recordings", {
        method: "POST", headers: { "Content-Type": recordingType },
        body: await recordingBody({ events, speaker_id, audio }).arrayBuffer(),
      });
      assert.equal(resp.status, 200);
      const { receipt } = await resp.json();
      ids[kind] = receipt;
      const stored = Buffer.from(await (await bucket.get("private-recordings/v2/" + receipt + ".iwr")).arrayBuffer());
      await writeFile(path.join(input, receipt + ".iwr"), stored);
      const { clips, meta } = await extract(stored, receipt);
      assert.equal(meta.verification, kind === "inconsistent" ? "different-detections" : kind === "tuned" ? "adjusted" : "matched");
      assert.equal(clips.length, kind === "tuned" || kind === "inconsistent" ? 0 : 1);
      if (clips.length) {
        const [clip] = clips;
        assert.equal(clip.split, kind);
        assert.match(clip.id, /^web_[a-f0-9]{64}$/);
        assert.equal(clip.word_end_ms, -1);
        assert.equal(clip.label, "tp");
        assert.equal(clip.is_pos, true);
        assert.equal(clip.speaker_id, speaker_id);
        assert.deepEqual(Buffer.from(clip.pcm16_b64, "base64"), Buffer.from(audio).subarray(44, 44 + (events[1].tMs + 400) * 32));
      }
      await assert.rejects(extract(stored, "b".repeat(64)), /Mismatched/);
      const modified = Buffer.from(stored.toString("latin1").replace('"split":"' + sharedCohort(speaker_id), '"split":"bad'), "latin1");
      await assert.rejects(extract(modified, receipt), /cohort/);
    }
    const out = await exportTakes({ destination, input, reserveGiB: 0 });
    assert.deepEqual({ ...out, index: "" }, {
      index: "", sessions: 5, new_sessions: 5, train_clips: 1, eval_clips: 1, validation_clips:1, adjusted: 1, unmatched: 1, unrated: 5,
    });
    const page = await readFile(out.index, "utf8");
    assert.ok(page.includes(ids.train) && !page.includes(ids.eval) && !page.includes(ids.validation));
    assert.ok(!page.includes("onerror") && !page.includes("speaker_id"));
    assert.equal((await readdir(path.join(destination, "feedback"))).length, 3);
    assert.equal((await readFile(path.join(destination, "studio", ids.train, "audio.wav"))).length, 44 + length * 32);
    const again = await exportTakes({ destination, input, reserveGiB: 0 });
    assert.deepEqual(again, { ...out, new_sessions: 0 });
    await assert.rejects(exportTakes({ input, destination: path.join(root, "limited"), reserveGiB: 99999999 }), /budget/);
  } finally {
    await mf.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test("Mute discards partial PCM, ongoing speech and queued audio before resuming",async()=>{
  const fake=installFakeWebAudio({sampleRate:16000});
  const bus=new EventBus(), mic=new AudioCaptureProcessor(bus);
  const frames=[];
  bus.on("audio.chunk",e=>frames.push(e));
  await mic.start();
  try {
    const track=mic.stream.getAudioTracks()[0];
    const feed=(length,level)=>fake.node.onaudioprocess({
      inputBuffer:{getChannelData:()=>new Float32Array(length).fill(level)},
    });
    feed(480,.25); // One complete frame and half of a second frame.
    mic.mute(true);
    assert.equal(track.enabled,false);
    feed(16000,-.6);
    assert.equal(mic.durationMs(),20);
    mic.mute(false);
    assert.equal(track.enabled,true);
    feed(3200,-.7);
    assert.equal(mic.durationMs(),20);
    feed(320,.125);
    assert.equal(mic.durationMs(),40);
    assert.deepEqual(frames.map(e=>e.rms),[.25,.125]);
    const pcm=new Int16Array(await mic.exportWavBlob().arrayBuffer(),44);
    assert.ok(pcm.subarray(0,320).every(x=>x===8192));
    assert.ok(pcm.subarray(320).every(x=>x===4096));
  } finally { mic.stop(); }
});

test("The five minute limit closes capture on an exact frame boundary", async () => {
  const fake = installFakeWebAudio({ sampleRate: 16000 });
  const bus = new EventBus();
  const mic = new AudioCaptureProcessor(bus);
  let reason, frames = 0;
  bus.on("audio.chunk", () => { frames++; });
  await mic.start(stop => {
    reason = stop;
    mic.stop();
  });
  const input = new Float32Array(512);
  const next = () => fake.node.onaudioprocess({ inputBuffer: { getChannelData: () => input } });
  for (let i = 0; i < 9374; i++) next();
  assert.equal(mic.running, true);
  next();
  assert.equal(frames, 15000);
  assert.equal(reason, "limit");
  assert.equal(mic.running, false);
  assert.equal(mic.durationMs(), 300000);
  assert.equal(mic.exportWavBlob().size, 9600044);
  assert.equal(fake.node.onaudioprocess, null);
  assert.deepEqual(bus.getPersistedEvents(), []);
});

test("Transcription starts off, cannot attach a stale response to another take and keeps sample offsets", async () => {
  const original = globalThis.fetch;
  let reply;
  const requests = [];
  globalThis.fetch = (url, options) => {
    requests.push({ url, ...options });
    return new Promise(resolve => {
      reply = () => resolve(Response.json({ text: "computer" }));
    });
  };
  try {
    const bus = new EventBus();
    const vad = new VadTranscribeProcessor(bus);
    let time = 0;
    const utterance = () => {
      for (let i = 0; i < 65; i++) {
        time += 20;
        bus.emit("audio.chunk", { rms: i < 16 || i >= 32 ? 0 : .12, tMs: time, samples16k: new Int16Array(320) });
      }
    };
    utterance();
    assert.equal(requests.length, 0);
    vad.enabled = true;
    utterance();
    assert.equal(requests[0].url, "/api/transcribe");
    vad.reset();
    assert.ok(requests[0].signal.aborted);
    reply();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(bus.getPersistedEvents(), []);
    time = 0;
    utterance();
    reply();
    await new Promise(resolve => setImmediate(resolve));
    const [event] = bus.getPersistedEvents();
    assert.equal(event.type, "transcript.segment");
    assert.equal(event.endMs, time);
    assert.equal(requests[1].body.get("file").size, 44 + (event.endMs - event.startMs) * 32);
  } finally {
    globalThis.fetch = original;
  }
});

test("A legacy link cannot list, download or replace private audio. Authenticated export preserves bytes", async t => {
  const mf = await testWorker();
  const bucket = await mf.getR2Bucket("SESSIONS_R2");
  const destination = await mkdtemp(path.join(tmpdir(), "wake-archive-"));
  t.after(async () => {
    await mf.dispose();
    await rm(destination, { recursive: true, force: true });
  });
  const key = "sessions/test_session/audio.wav";
  const bytes = Buffer.from("fixture, never public");
  await bucket.put(key, bytes);
  for (const method of ["GET", "HEAD", "PUT", "POST", "OPTIONS"]) {
    for (const path of ["api/sessions","api/sessions/","api/" + key,key,"api/sessions/test_session/events.jsonl","api/sessions/test_session/summary.json"]) {
      const resp = await mf.dispatchFetch("https://test.local/" + path, {
        method, body: ["POST","PUT"].includes(method) ? "changed" : undefined,
      });
      assert.equal(resp.status,404);
      assert.match(resp.headers.get("cache-control"),/no-store/);
      assert.ok(!(await resp.text()).includes("fixture"));
    }
  }
  assert.deepEqual(Buffer.from(await (await bucket.get(key)).arrayBuffer()),bytes);
  const old = [process.env.CLOUDFLARE_ACCOUNT_ID, process.env.CLOUDFLARE_API_TOKEN];
  t.after(() => {
    for (const [i,k] of ["CLOUDFLARE_ACCOUNT_ID","CLOUDFLARE_API_TOKEN"].entries()) {
      if (old[i] === undefined) delete process.env[k];
      else process.env[k] = old[i];
    }
  });
  process.env.CLOUDFLARE_ACCOUNT_ID = "1".repeat(32);
  process.env.CLOUDFLARE_API_TOKEN = "test-token";
  let objectKey = key;
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    assert.equal(opts.headers.Authorization,"Bearer test-token");
    assert.equal(opts.redirect,"error");
    const u = new URL(url);
    assert.equal(u.host,"api.cloudflare.com");
    if (u.pathname.endsWith("/" + key)) return new Response(bytes);
    assert.equal(u.searchParams.get("prefix"), "sessions/");
    return Response.json({ success:true, result:[{key:objectKey,size:bytes.length}] });
  });
  assert.deepEqual(await exportTakes({destination, legacy:true, reserveGiB:0}), { archived:1, files:1, bytes:bytes.length });
  const file = path.join(destination,"r2_sessions","test_session","audio.wav");
  assert.deepEqual(await readFile(file),bytes);
  objectKey = "sessions/../audio.wav";
  await assert.rejects(() => exportTakes({destination,legacy:true}),/Invalid historical/);
  await writeFile(file,"edited");
  objectKey = key;
  await assert.rejects(() => exportTakes({destination,legacy:true}),/Snapshot differs/);
  assert.equal(await readFile(file,"utf8"),"edited");
});

test("Quick Test import identifies the actual selected heads in the released pack", async () => {
  const pair = ["iterate","ok_iterate"].map(name => ({ name, bytes:readPack(name + ".ikww") }));
  const hash = await sha256(assemble(pair).bytes);
  assert.ok(validQuickPack(hash,"iterate"));
  assert.ok(validQuickPack(hash,"ok_iterate"));
  assert.ok(!validQuickPack(hash,"computer"));
  assert.ok(validQuickPack(await sha256(readPack()),"jeeves"));
  assert.ok(!validQuickPack("b".repeat(64),"iterate"));
});

test("Authenticated Quick Test export only offers consented live clips and verifies the cohort", async t => {
  const bucket = await testWorker();
  const destination = await mkdtemp(path.join(tmpdir(), "wake-quick-"));
  const old = [process.env.CLOUDFLARE_ACCOUNT_ID, process.env.CLOUDFLARE_API_TOKEN];
  t.after(async () => {
    await bucket.dispose();
    await rm(destination,{recursive:true,force:true});
    for (const [i,k] of ["CLOUDFLARE_ACCOUNT_ID","CLOUDFLARE_API_TOKEN"].entries()) {
      if (old[i] === undefined) delete process.env[k];
      else process.env[k] = old[i];
    }
  });
  let speaker_id;
  do { speaker_id = "web_" + randomUUID(); } while (partition(speaker_id) !== "train");
  const clip = {
    consent:"clip-training-evaluation-and-model-release-v1", label:"fp", is_pos:false,
    client_id:randomUUID(), speaker_id, pack_sha256:await sha256(readPack("iterate.ikww")),
    pcm16_b64:Buffer.from(new Int16Array(5000).fill(700).buffer).toString("base64"),
  };
  const sent = await bucket.dispatchFetch("https://test.local/api/models/iterate/clips", {
    method:"POST", body:JSON.stringify(clip), headers:{"Content-Type":"application/json"},
  });
  assert.equal(sent.status,200);
  const { id } = await sent.json();
  const store = await bucket.getR2Bucket("SESSIONS_R2");
  const original = await (await store.get("clips/iterate/" + id + ".json")).json();
  const clips = new Map();
  function add(row) { clips.set("clips/iterate/" + row.id + ".json",JSON.stringify(row)); }
  add(original);
  for (const [i,change] of [{consent:undefined}, {pack_sha256:undefined}, {split:"eval"},
      {pcm16_b64:"invalid"}, {sample_rate:22050}, {is_pos:true}, {pack_sha256:"b".repeat(64)},
      {pack_sha256:await sha256(readPack("computer.ikww"))}].entries()) {
    add({...original,id:"web_" + String(i).repeat(64), ...change});
  }
  const visited = [];
  process.env.CLOUDFLARE_ACCOUNT_ID = "0".repeat(32);
  process.env.CLOUDFLARE_API_TOKEN = "fake";
  t.mock.method(globalThis,"fetch",async (url,opt) => {
    const u = new URL(url);
    assert.equal(u.host,"api.cloudflare.com");
    assert.equal(opt.headers.Authorization,"Bearer fake");
    if(u.searchParams.has("prefix")) {
      const prefix = u.searchParams.get("prefix");
      visited.push(prefix);
      return Response.json({success:true,result:[...clips.entries()].filter(([k])=>k.startsWith(prefix))
        .map(([key,b])=>({ key, size:Buffer.byteLength(b) }))});
    }
    const bytes = clips.get(u.pathname.split("/objects/")[1]);
    assert.ok(bytes);
    return new Response(bytes);
  });
  const run = () => exportTakes({destination,includeClips:true,reserveGiB:0});
  assert.deepEqual((await run()).quick,{train:1,eval:0,validation:0,new_clips:1,excluded:8});
  assert.equal(new Set(visited).size,7);
  assert.deepEqual((await run()).quick,{train:1,eval:0,validation:0,new_clips:0,excluded:8});
  assert.deepEqual(await readdir(path.join(destination,"feedback")),["iterate-" + id + ".json"]);
  assert.deepEqual(JSON.parse(await readFile(path.join(destination,"feedback","iterate-" + id + ".json"))),original);
});

// gadgets 8421e87, firmware/assets/prompts/prompts_generated.inc.
// Decode prompt_hello_adpcm and prompt_call_ended_adpcm from initial
// silence with iterate_kit_ima_adpcm_decode and the declared sample counts.
for (const [name,length,sha] of [
  ["yes",5859,"4349aecf07fda7542a5467962eada961c36a341a36c4e02486ee20fa43db4082"],
  ["bye",5903,"99313dacc0110f0b432c84339cbd760906df503bdee053f5669ca8d28b5fcab5"],
]) test(`The ${name} sound is the exact decoded HAVPE prompt`,async()=>{
  const wav=await readFile(`web/public/jeeves-${name}.wav`);
  assert.equal(wav.readUInt16LE(20),1);
  assert.equal(wav.readUInt16LE(22),1);
  assert.equal(wav.readUInt32LE(24),16000);
  assert.equal(wav.readUInt16LE(34),16);
  assert.equal(wav.length,44+2*length);
  if (name==="yes") assert.equal(wav.readInt16LE(44+2*258),0);
  assert.equal(createHash("sha256").update(wav.subarray(44)).digest("hex"),sha);
});
