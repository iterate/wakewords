// Both the Worker and offline reproducer supply the shipped engine.
import { publicClipConsent } from "./public/js/conditions.js";
import { slug } from "./registry.ts";
import { verify } from "./replay.js";
import { reviewRows, sha256, labelledClips, publicConsent, clipWav } from "./public/js/recording.js";
import { decodeStored } from "./recordings.ts";
import { partition } from "./readout.ts";
import { release } from "./insights.ts";

export async function examples(key, bytes, loadDetector, stageClip) {
  const take = decodeStored(bytes);
  const rated = reviewRows(take.events).filter(r => r.label);
  if (!rated.length || take.summary.release_sha256 !== release) return [];
  const receipt = await sha256(new TextEncoder().encode(take.speaker_id + "/" + take.summary.id));
  if (key !== "private-recordings/v2/" + receipt + ".iwr") throw Error("Recording key mismatch");
  const { engine, pack } = await loadDetector();
  if (await sha256(pack) !== release) throw Error("Pack changed");
  // At most 15,000 frames per head. Retain two floats, never frame objects.
  const frames = new Map(take.summary.models.map(m =>
    [m.name,new Float32Array(Math.ceil(take.summary.duration_ms/20)*2)]));
  const off = engine.bus.on("detector.frame", e => {
    const track = frames.get(e.model), i = e.tMs/10;
    track[i-2] = e.prob;
    track[i-1] = e.smooth;
  });
  try {
    if (await verify(engine,pack,take) !== "matched") return [];
  } finally { off(); }
  const group = await sha256(new TextEncoder().encode(take.speaker_id));
  const split = partition(take.speaker_id);
  /** @type {import("./dataset.ts").Row[]} */
  const rows = [];
  for (const {row, sound} of labelledClips(take.events,take.audio)) {
    const { windowStartMs:start, windowEndMs:end, model:word, label } = row;
    const digest = await sha256(sound);
    const open = take.consent === publicConsent;
    if (open && stageClip) await stageClip(digest,clipWav(sound));
    // Frozen network features, including near-threshold responses on
    // misses and correct silences. Never include the tester's verdict in x.
    let peak=0, instant=0, area=0, late=0;
    const track = frames.get(word);
    for (let t=Math.floor(start/20)*20+20; t<=end; t+=20) {
      const smooth = track[t/10-1];
      peak = Math.max(peak,smooth);
      instant = Math.max(instant,track[t/10-2]);
      area += smooth;
      if (t>end-700) late = Math.max(late,smooth);
    }
    const x = [1,peak,instant,Math.min(1,area/10),late];
    rows.push({ key, word, split, group, start, end, label, digest, x, fired:row.triggered, open, method:row.method });
  }
  return rows;
}

// A direct correction from a campaign has no detector replay. It is useful
// raw PCM for the container, never a fabricated response trace for the live model.
/** @returns {Promise<import("./dataset.ts").Row[]>} */
export async function standalone(key,bytes,stageClip) {
  const item=JSON.parse(new TextDecoder().decode(bytes));
  if (item.consent!==publicClipConsent || !slug(item.word) || key!=="clips/"+item.word+"/"+item.id+".json" ||
      typeof item.speaker_id!=="string" || !["tp","fp","fn","tn"].includes(item.label)) return [];
  const pcm=Uint8Array.from(atob(item.pcm16_b64),s=>s.charCodeAt(0));
  if (pcm.length<6400 || pcm.length>80000 || pcm.length%2) return [];
  const sound=new Int16Array(pcm.buffer);
  if (!sound.some(n=>Math.abs(n)>160)) return [];
  const digest=await sha256(sound);
  await stageClip(digest,clipWav(sound));
  return [{key,digest,word:item.word,label:item.label,split:partition(item.speaker_id),
    group:await sha256(new TextEncoder().encode(item.speaker_id)),start:0,end:pcm.length/32,
    fired:["tp","fp"].includes(item.label),x:[],open:true,direct:true}];
}
