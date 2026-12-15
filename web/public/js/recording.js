// Common session format for the recorder, review screen and upload validator.
// Milliseconds always refer to 16 kHz PCM, never to the browser's wall clock.
import { opinion } from "./opinions.js";
import { EVENT_SCHEMA_VERSION, makeEventId } from "./events.js?studio=2";

export const maxDurationMs = 5 * 60 * 1000;
export const recordingType = "application/vnd.iterate.recording.v2";
export const consent = "full-session-training-evaluation-and-model-release-v1";
// Never change the meaning of 'consent'. Old tabs and retries are private.
export const publicConsent = "private-session-public-rated-clips-cc0-1.0-v1";
export const wantsPublic = rec => !(rec.pending || rec.receipt) || rec.consent === publicConsent;

// One crop implementation for the browser preview and the replay worker.
export function* labelledClips(events, audio) {
  if (events[0].models.some(m => m.threshold !== m.originalThreshold)) return;
  const pcm = new Int16Array(new Uint8Array(audio).slice(44).buffer);
  for (const row of reviewRows(events).filter(r => r.label).slice(0,64)) {
    // A later noun cannot supervise an earlier wake. Keep the player’s
    // vote but never export these two preference questions as examples.
    if (opinion(row.prompt?.text)) continue;
    const sound = pcm.subarray(row.windowStartMs * 16, row.windowEndMs * 16);
    if (sound.length >= 6400 && sound.some(n => Math.abs(n)>160)) yield {row, sound};
  }
}

// Rebuild the entire header. No filename, metadata or surrounding samples.
export function clipWav(sound) {
  const wav = new Uint8Array(44 + sound.byteLength);
  const view = new DataView(wav.buffer);
  for (const [offset, text] of [[0,"RIFF"],[8,"WAVEfmt "],[36,"data"]])
    wav.set(new TextEncoder().encode(text), offset);
  for (const [offset,n] of [[4,wav.length-8],[16,16],[24,16000],[28,32000],[40,sound.byteLength]])
    view.setUint32(offset,n,true);
  // PCM format, channel count, block alignment and bits per sample.
  for (const [offset,n] of [[20,1],[22,1],[32,2],[34,16]]) view.setUint16(offset,n,true);
  wav.set(new Uint8Array(sound.buffer, sound.byteOffset, sound.byteLength),44);
  return wav;
}
export const feedbackTypes = {
  tp: "feedback.confirmed_tp", fp: "feedback.false_positive",
  fn: "feedback.missed", tn: "feedback.correct_rejection",
};
export const labelOf = Object.fromEntries(Object.entries(feedbackTypes).map(([k, v]) => [v, k]));
export const isLabel = e => Object.hasOwn(labelOf, e.type);

export function crop(anchorMs, durationMs) {
  const end = Math.min(durationMs, Math.max(400, anchorMs + 400));
  return { windowStartMs: Math.max(0, end - 2500), windowEndMs: end };
}

// The sample clock pauses while muted. Two different speakers can be
// adjacent in the WAV, so clip both ends to the current prompt.
export function windowsFor(events,duration) {
  const live=events[0]?.capture==="live";
  if (!live && events[0]?.capture!=="hold") return anchor=>crop(anchor,duration);
  const turns=new Map(), pauses=[];
  let ringingUntil=0;
  // Free listening and the brief lead-in have no prompt.
  if (live) turns.set(null,{start:0,end:duration,ringingUntil,chimes:[]});
  for (const e of events) {
    if (e.type==="capture.paused") pauses.push(e.tMs);
    if (e.type==="prompt.shown") {
      if (live && turns.size===1) turns.get(null).end=e.tMs;
      turns.set(e.id,{start:e.tMs,end:duration,ringingUntil,chimes:[]});
    }
    if (e.type==="prompt.completed" && turns.has(e.promptId)) turns.get(e.promptId).end=e.tMs;
    if (e.type==="detector.activated" && e.chime) {
      // Cover both the original 510 ms reply and the shorter board cue,
      // with room for speaker latency and echo. Preserve historical crops.
      const until=e.tMs+(e.chime==="yes" ? 700 : 320);
      turns.get(e.promptId)?.chimes.push({at:e.tMs,until});
      if (live) ringingUntil=Math.max(ringingUntil,until);
    }
  }
  return (anchor,promptId)=>{
    const turn=turns.get(promptId ?? null);
    if (!turn || anchor<turn.start || anchor>turn.end) throw Error("Invalid recording turn");
    // Stop at the decision, before the speaker can play the cue back into
    // this example. A later label must also exclude the reply.
    let {start,end}=turn;
    // Someone can tap Correct before the previous line's cue finishes.
    if (turn.ringingUntil>anchor) return {windowStartMs:anchor,windowEndMs:anchor};
    if (turn.ringingUntil>start) start=turn.ringingUntil;
    for (const pause of pauses) {
      if (pause>=anchor) { end=Math.min(end,pause); break; }
      start=Math.max(start,pause);
    }
    for (const {at,until} of turn.chimes) {
      if (at<start || at>end) continue;
      if (Math.max(at+400,until)>=anchor) { end=Math.min(end,at); break; }
      start=until;
    }
    const window=crop(anchor-start,end-start);
    return {windowStartMs:start+window.windowStartMs,windowEndMs:start+window.windowEndMs};
  };
}

// Checkpoints have a real, playable WAV end even if the tab never runs Stop.
export function closeTimeline(events, durationMs, reason) {
  const started = events[0];
  const window=windowsFor(events,durationMs);
  const timeline = events.map(evt => isLabel(evt) ? { ...evt, ...window(evt.anchorMs,evt.promptId) } : evt);
  timeline.push({
    schema: EVENT_SCHEMA_VERSION, id: makeEventId("session"), type: "session.ended",
    sessionId: started.sessionId, tMs: durationMs, durationMs, reason, wallIso: new Date().toISOString(),
  });
  return timeline;
}

export function reviewRows(events) {
  const prompts = new Map(events.filter(e => e.type === "prompt.shown").map(e => [e.id, e]));
  const votes = new Map(events.filter(e => isLabel(e) && e.activationEventId).map(e => [e.activationEventId, e]));
  const window=windowsFor(events,events.at(-1).durationMs);
  return events.filter(e => e.type === "detector.activated" || (isLabel(e) && !e.activationEventId)).map(e => {
    const triggered = e.type === "detector.activated";
    const vote = triggered ? votes.get(e.id) : e;
    const anchorMs = triggered ? e.tMs : e.anchorMs;
    return {
      id: e.id, anchorMs, model: e.model, triggered,
      ...(vote?.method ? {method:vote.method} : {}),
      prompt: prompts.get(e.promptId), label: vote ? labelOf[vote.type] : null,
      score: e.score, ...window(anchorMs,e.promptId),
    };
  }).sort((a, b) => a.anchorMs - b.anchorMs);
}

export function summarize(events) {
  const counts = { tp: 0, fp: 0, fn: 0, tn: 0, unrated: 0 };
  for (const row of reviewRows(events)) counts[row.label || "unrated"]++;
  const first = events[0], last = events.at(-1);
  return {
    id: first.sessionId, started: first.wallIso, duration_ms: last.durationMs,
    reason: last.reason, sample_rate: 16000, models: first.models, script: first.scriptId,
    pack_sha256: first.pack_sha256, release_sha256: first.release_sha256,
    participant: first.participant, transcribed: first.transcription, counts,
    prompts: events.filter(e => e.type === "prompt.shown").length,
    completed: events.filter(e => e.type === "prompt.completed").length,
  };
}

// Replace a decision in the review copy, e.g. correcting a premature live tap.
// A withdrawn decision leaves the raw detection in the timeline, always unrated.
export function revise(events, row, label) {
  if (!(row.triggered ? ["tp", "fp", null] : ["fn", "tn", null]).includes(label)) {
    throw new Error("Invalid choice");
  }
  const revised = events.filter(e => !isLabel(e) ||
    (row.triggered ? e.activationEventId !== row.id : e.id !== row.id));
  if (label) {
    const { model, anchorMs } = row;
    const vote = {
      schema: EVENT_SCHEMA_VERSION, id: row.triggered ? makeEventId("feedback") : row.id,
      type: feedbackTypes[label], tMs: anchorMs, wallIso: new Date().toISOString(),
      model, anchorMs, promptId: row.prompt?.id ?? null, reviewed: true,
      activationEventId: row.triggered ? row.id : null,
      ...windowsFor(events,events.at(-1).durationMs)(anchorMs,row.prompt?.id),
    };
    revised.splice(revised.length - 1, 0, vote);
  }
  return revised;
}

export function markAt(events, model, anchorMs, label) {
  const t = Math.max(0, Math.min(events.at(-1).durationMs, Math.round(anchorMs)));
  const prompt = events.filter(e => e.type === "prompt.shown" && e.tMs <= t).at(-1);
  return revise(events, { id: makeEventId("feedback"), model, anchorMs: t, prompt, triggered: false }, label);
}

export async function sha256(bytes) {
  const result = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(result), x => x.toString(16).padStart(2, "0")).join("");
}
