// Render and label a positive/negative pair for a disposable Worker.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { loadWasmModule, readPack, readWav } from "./shipped-path.mjs";
import { partition } from "../../web/readout.ts";
import { engineFrom } from "../../web/replay.js";
import { encodeWav16k } from "../../web/public/js/processors.js";
import { closeTimeline, markAt, reviewRows, revise, sha256 } from "../../web/public/js/recording.js";
import { recordingBody } from "../../web/public/js/sessions.js";

const release = await sha256(readPack());
let net;
export async function take(split,gain,consent,inferred=false) {
  const engine = net ??= engineFrom(await loadWasmModule());
  let speaker_id;
  do { speaker_id="web_"+randomUUID(); } while (partition(speaker_id)!==split);
  const pack = readPack("computer.ikww");
  const [m] = engine.detector.loadBundle(pack);
  const bus = engine.bus;
  bus.startClock(()=>0);
  bus.emit("session.started",{
    sessionId:randomUUID(), inputRate:48000,scriptId:"quick-words",participant:"do-not-echo",transcription:false,
    ...(inferred ? {capture:"live"} : {}),
    models:[{name:m.name,route:m.route,window:m.window,threshold:m.threshold,originalThreshold:m.threshold}],
    release_sha256:release,pack_sha256:await sha256(pack),
  });
  const pcm = new Int16Array(16*6000);
  pcm.set(readWav("test/fixtures/computer.wav").samples);
  pcm.set(readWav("test/fixtures/iterate.wav").samples,16*3200);
  for (let i=0;i<pcm.length;i++) pcm[i]*=gain;
  for (let i=0;i<pcm.length;i+=320) bus.emit("audio.chunk",{tMs:(i+320)/16,samples16k:pcm.subarray(i,i+320)});
  // The second clip says a different word. An inferred miss during this
  // prompt must stay out of the fit until a listener checks it.
  if (inferred) bus.emit("prompt.shown",{index:0,total:1,kind:"positive",expectedModel:"computer",
    text:"Computer",tMs:3200});
  let events = closeTimeline(bus.getPersistedEvents(),6000,"finished");
  const [wake] = reviewRows(events);
  assert.ok(wake && wake.anchorMs<3000);
  events = revise(events,wake,"tp");
  events = markAt(events,"computer",5260,inferred ? "fn" : "tn");
  if (inferred) {
    const miss=events.at(-2);
    delete miss.reviewed;
    miss.method="automatic";
  }
  return recordingBody({events,speaker_id,consent,audio:await encodeWav16k([pcm]).arrayBuffer()}).arrayBuffer();
}
