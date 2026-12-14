import { EVENT_SCHEMA_VERSION } from "./public/js/events.js";
import { isLabel, labelOf, windowsFor, summarize, maxDurationMs, recordingType, consent, publicConsent, sha256 } from "./public/js/recording.js";
import { testConditions } from "./public/js/conditions.js";

import { allModels } from "./public/js/links.js";

export const SHARED_WORDS = new Set<string>(allModels);

import { sharedCohort } from "./public/js/cohort.js";
export { fnv1a32, sharedCohort } from "./public/js/cohort.js";

// One bounded write per consented recording. Never serve or list this prefix.
const HEADER_LIMIT = 512 * 1024;
const MAX_BYTES = HEADER_LIMIT + 1 + 44 + 32 * maxDurationMs;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const SHA = /^[a-f0-9]{64}$/;
const text = (s: unknown, max: number) => typeof s === "string" && s.length <= max;
const unit = (n: unknown) => typeof n === "number" && n >= 0 && n <= 1;
const fields = (o: object, keys: string) => {
  const allowed = keys.split(" ");
  return Object.keys(o).every(k => allowed.includes(k));
};
const encoder = new TextEncoder();

function audioDuration(audio: Uint8Array) {
  if (audio.length < 44 + 200 * 32 || audio.length > 44 + maxDurationMs * 32) return 0;
  const dv = new DataView(audio.buffer, audio.byteOffset, audio.byteLength);
  const n = audio.length - 44;
  if (n % 640 || dv.getUint32(0) !== 0x52494646 || dv.getUint32(4, true) !== n + 36 ||
      dv.getUint32(8) !== 0x57415645 || dv.getUint32(12) !== 0x666d7420 ||
      dv.getUint32(16, true) !== 16 || dv.getUint16(20, true) !== 1 || dv.getUint16(22, true) !== 1 ||
      dv.getUint32(24, true) !== 16000 || dv.getUint32(28, true) !== 32000 ||
      dv.getUint16(32, true) !== 2 || dv.getUint16(34, true) !== 16 ||
      dv.getUint32(36) !== 0x64617461 || dv.getUint32(40, true) !== n) return 0;
  return n / 32;
}

function checkEvents(events: any[], duration: number, allowed: Set<string>) {
  if (!duration || !Array.isArray(events) || events.length < 2 || events.length > 1800) return false;
  const start = events[0], end = events.at(-1);
  if (start.type !== "session.started" || start.tMs !== 0 || typeof start.sessionId !== "string" ||
      !UUID.test(start.sessionId) || !Array.isArray(start.models) || start.models.length < 1 ||
      start.models.length > allowed.size || typeof start.transcription !== "boolean" ||
      !SHA.test(start.pack_sha256) || !SHA.test(start.release_sha256) ||
      typeof start.pack_sha256 !== "string" || typeof start.release_sha256 !== "string" ||
      !text(start.scriptId, 48) || !text(start.participant, 48) ||
      !Number.isInteger(start.inputRate) || start.inputRate < 8000 || start.inputRate > 384000 ||
      end.type !== "session.ended" || end.sessionId !== start.sessionId ||
      end.durationMs !== duration || end.tMs !== duration ||
      !["finished", "stopped", "interrupted", "checkpoint", "limit"].includes(end.reason)) return false;
  const models = new Map();
  for (const m of start.models) {
    if (!fields(m, "name route threshold originalThreshold window") ||
        !allowed.has(m.name) || models.has(m.name) || !unit(m.threshold) || !unit(m.originalThreshold) ||
        !Number.isInteger(m.window) || m.window < 1 || m.window > 128 || !text(m.route, 63) ||
        !/^[ -~]*$/.test(m.route)) return false;
    models.set(m.name, m);
  }
  const all = new Set(), voted = new Set(), activations = new Map(), prompts = new Map();
  const held=start.capture==="hold", live=start.capture==="live", bounds=windowsFor(events,duration);
  const time = (n: number) => Number.isInteger(n) && n >= 0 && n <= duration;
  let active = null, lastDetection = -1, lastHead = -1, nextPrompt = 0, scriptLength = 0, lastPromptTime = 0, lastPause = 0;
  for (const event of events) {
    const { schema, id, wallIso, tMs, type, model, promptId, activationEventId, anchorMs } = event;
    const has = (keys: string) => fields(event, "schema id wallIso tMs type " + keys);
    if (schema !== EVENT_SCHEMA_VERSION || !text(id, 80) || !/^[a-z0-9_-]+$/.test(id) || all.has(id) ||
        !time(tMs) || !text(wallIso, 32) || !Number.isFinite(Date.parse(wallIso)) ||
        !text(type, 32)) return false;
    all.add(id);
    if (event === start) {
      if (!has("sessionId models scriptId participant transcription inputRate pack_sha256 release_sha256 capture") ||
          ("capture" in start && !live && !(held && /^quick-(mix|commands|quiet|words)$/.test(start.scriptId)))) return false;
    } else if (event === end) {
      if (!has("sessionId durationMs reason")) return false;
    } else if (type === "capture.paused") {
      if (!live || !has("") || tMs%20 || tMs<=lastPause || tMs<lastDetection || tMs<lastPromptTime) return false;
      lastPause=tMs;
    } else if (type === "prompt.shown") {
      if (held && (tMs!==lastPromptTime || tMs%20)) return false;
      if (live && (tMs<lastPause || tMs%20)) return false;
      if (!has("index total kind expectedModel text phraseId") ||
          ("phraseId" in event && (start.scriptId!=="quick-mix" || !text(event.phraseId,9) || !/^p[a-f0-9]{8}$/.test(event.phraseId))) || active || !text(event.text, 200) ||
          !Number.isInteger(event.total) || event.total < 1 || event.total > 40 ||
          (scriptLength && event.total !== scriptLength) || event.index !== nextPrompt++ ||
          event.index >= event.total || tMs < lastPromptTime ||
          !["positive", "negative", "mid_sentence"].includes(event.kind) ||
          (event.expectedModel !== null && !models.has(event.expectedModel))) return false;
      scriptLength = event.total;
      active = id;
      lastPromptTime = tMs;
      prompts.set(id, event);
    } else if (type === "prompt.completed") {
      if ((held || live) && (tMs%20 || tMs<lastPause)) return false;
      if (!has("promptId index") || !active || active !== promptId ||
          tMs < lastPromptTime || event.index !== prompts.get(active).index) return false;
      active = null;
      lastPromptTime = tMs;
    } else if (type === "detector.activated") {
      if (!has("modelIdx model score threshold route countdownMs promptId chime") ||
          ("chime" in event && ((!held && !live) || (event.chime!==true && !(live && event.chime==="yes")))) ||
          !models.has(model) || start.models[event.modelIdx]?.name !== model ||
          !Number.isInteger(event.modelIdx) || !unit(event.score) || !unit(event.threshold) ||
          event.route !== models.get(model).route || event.countdownMs !== 8000 ||
          Math.abs(event.threshold - models.get(model).threshold) > .00051 ||
          tMs < lastPromptTime || tMs < lastDetection ||
          (tMs===lastDetection && event.modelIdx<=lastHead) || (live && tMs<=lastPause) || tMs % 20 || promptId !== active ||
          (held && (!active || tMs===lastPromptTime))) return false;
      // Separate networks can both fire on one hop. The engine visits
      // heads in index order, exactly once each, before reading the next.
      lastDetection = tMs;
      lastHead = event.modelIdx;
      activations.set(id, event);
    } else if (type === "transcript.segment") {
      if (!has("startMs endMs text model") || !start.transcription || !text(event.text, 500) ||
          !text(model, 64) || !time(event.startMs) || event.startMs >= tMs || event.endMs !== tMs) return false;
    } else if (isLabel(event)) {
      if (!has("model promptId anchorMs activationEventId windowStartMs windowEndMs reviewed method") ||
          ("method" in event && (!live || event.reviewed || event.method!==(activationEventId===null ? "automatic" : "voice"))) ||
          !models.has(model) || !time(anchorMs) || tMs < anchorMs ||
          (event.reviewed !== undefined && event.reviewed !== true) ||
          (promptId !== null && (!prompts.has(promptId) || prompts.get(promptId).tMs > anchorMs))) return false;
      if (event.method==="automatic") {
        const target=prompts.get(promptId);
        if (!target || target.expectedModel!==model || labelOf[type] !== (target.kind==="positive" ? "fn" : "tn")) return false;
      }
      const window = bounds(anchorMs,promptId);
      if (event.windowStartMs !== window.windowStartMs || event.windowEndMs !== window.windowEndMs) return false;
      if (["tp", "fp"].includes(labelOf[type])) {
        const act = activations.get(activationEventId);
        if (!act || voted.has(activationEventId) || act.model !== model ||
            act.tMs !== anchorMs || act.promptId !== promptId) return false;
        voted.add(activationEventId);
      } else if (activationEventId !== null) return false;
    } else return false;
  }
  return true;
}

function parse(body: Uint8Array, allowed: Set<string>) {
  const newline = body.subarray(0, HEADER_LIMIT + 1).indexOf(10);
  if (newline < 1) return null;
  const input = JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(body.subarray(0, newline)));
  const { events, speaker_id, details } = input;
  if (![consent,publicConsent].includes(input.consent) || !fields(input, "consent events speaker_id details") ||
      typeof speaker_id !== "string" || !speaker_id.startsWith("web_") ||
      !(UUID.test(speaker_id.slice(4)) || /^[a-z0-9]{1,8}$/i.test(speaker_id.slice(4))) ||
      !details || typeof details !== "object" || Array.isArray(details)) return null;
  const audio = body.subarray(newline + 1);
  if (!checkEvents(events, audioDuration(audio), allowed)) return null;
  const summary = summarize(events);
  const hasIterate = summary.models.some((m: { name: string }) => m.name.endsWith("iterate"));
  const settings = testConditions(details, hasIterate ? "iterate" : "computer") || {};
  if (Object.keys(details).length !== Object.keys(settings).length) return null;
  return { audio, events, speaker_id, details: settings, summary, consent:input.consent as string };
}

function answer(status: number, result: object) {
  return Response.json(result, { status, headers: { "Cache-Control": "no-store" } });
}

type Count = { correct: number, missed: number, incorrect: number, quiet: number };
const field = { tp: "correct", fn: "missed", fp: "incorrect", tn: "quiet" } as const;
const emptyCount = () => ({ correct: 0, missed: 0, incorrect: 0, quiet: 0 });

function publicVotes(data: NonNullable<ReturnType<typeof parse>>): Record<string, string> {
  // Never mix threshold experiments or subsets into the starter's results.
  if (data.summary.models.some((m: { threshold: number; originalThreshold: number }) =>
      m.threshold !== m.originalThreshold)) return {};
  const votes: Record<string, Count> = {};
  for (const event of data.events) {
    if (!isLabel(event)) continue;
    const counts = votes[event.model] ??= emptyCount();
    counts[field[labelOf[event.type] as keyof typeof field]]++;
  }
  if (!Object.keys(votes).length) return {};
  return { pack: data.summary.pack_sha256, votes: JSON.stringify(votes) };
}

export function countSessionRatings(objects: R2Object[], pack: string, words: Set<string>) {
  const by_word: Record<string, Count> = {};
  let sessions = 0, ratings = 0;
  for (const object of objects) {
    const meta = object.customMetadata;
    if (meta?.pack !== pack || !meta.votes) continue;
    const votes = JSON.parse(meta.votes);
    sessions++;
    for (const word of words) {
      if (!votes[word]) continue;
      const totals = by_word[word] ??= emptyCount();
      for (const key of Object.values(field)) {
        const n = votes[word][key];
        if (Number.isSafeInteger(n) && n > 0) {
          totals[key] += n;
          ratings += n;
        }
      }
    }
  }
  return { sessions, ratings, by_word, at_list_limit: objects.length === 1000 };
}

// Authenticated offline export uses the same validation and split as intake.
// Rebuild the compact manifest rather than trusting stored counts or crop bounds.
export function decodeStored(bytes: Uint8Array) {
  const newline = bytes.subarray(0, HEADER_LIMIT + 8192).indexOf(10);
  if (newline < 0 || bytes.length > MAX_BYTES + 8192) throw new Error("Invalid recording size");
  const doc = JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes.subarray(0, newline)));
  const { events, consent: permission, speaker_id, details } = doc;
  if (doc.version !== 2 || ![consent,publicConsent].includes(permission) || typeof speaker_id !== "string" ||
      doc.split !== sharedCohort(speaker_id)) throw new Error("Invalid consent or cohort");
  const header = encoder.encode(JSON.stringify({ events, consent: permission, speaker_id, details }) + "\n");
  const audio = bytes.subarray(newline + 1);
  const request = new Uint8Array(header.length + audio.length);
  request.set(header);
  request.set(audio, header.length);
  const parsed = parse(request, SHARED_WORDS);
  if (!parsed) throw new Error("Invalid recording");
  return { ...parsed, split: doc.split };
}

export async function receiveRecording(request: Request, r2: R2Bucket, committed?:(key:string, release:string)=>Promise<void>) {
  if (request.method !== "POST") return answer(405, { error: "POST only" });
  const origin = request.headers.get("Origin");
  if (origin && origin !== new URL(request.url).origin) return answer(403, { error: "Origin" });
  if (request.headers.get("Content-Type") !== recordingType || request.headers.has("Content-Encoding")) {
    return answer(415, { error: "Expected session recording" });
  }
  const length = Number(request.headers.get("Content-Length"));
  if (!Number.isSafeInteger(length) || !length) return answer(411, { error: "Expected a fixed length" });
  if (length > MAX_BYTES) return answer(413, { error: "Recording too large" });
  let parsed;
  try {
    const bytes = new Uint8Array(await request.arrayBuffer());
    if (bytes.length === length) parsed = parse(bytes, SHARED_WORDS);
  } catch { /* Invalid encoding or timeline */ }
  if (!parsed) return answer(400, { error: "Invalid recording" });
  const { audio, consent, ...data } = parsed;
  const split = sharedCohort(data.speaker_id);
  const header = { version: 2, consent, split, ...data };
  const content = await new Blob([JSON.stringify(header), "\n", audio]).arrayBuffer();
  const digest = await sha256(content);
  const receipt = await sha256(encoder.encode([data.speaker_id, data.summary.id].join("/")));
  const key = "private-recordings/v2/" + receipt + ".iwr";
  // The receipt identifies the original take, including after a lost response.
  // Reject conflicting retries instead of silently revising an approved recording.
  const saved = await r2.put(key, content, {
    onlyIf: new Headers({ "If-None-Match": "*" }),
    httpMetadata: { contentType: recordingType },
    customMetadata: { digest, split, release: data.summary.release_sha256, ...publicVotes(parsed) },
  });
  if (!saved && (await r2.head(key))?.customMetadata?.digest !== digest) {
    return answer(409, { error: "Already submitted" });
  }
  await committed?.(key,data.summary.release_sha256);
  return answer(200, { ok: true, receipt });
}
