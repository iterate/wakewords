import { Container, getContainer } from "@cloudflare/containers";
import { clipConsent, testConditions } from "./public/js/conditions.js";
import { countSessionRatings, fnv1a32, receiveRecording, SHARED_WORDS, sharedCohort } from "./recordings";
import { dashboard, submitEvent } from "./activity";
import { WordLab } from "./lab";
import { release } from "./insights";
export { WordLab };
import { countRatings, submitRatings } from "./ratings";

export class TrainerContainer extends Container {
  defaultPort = 8080;
  sleepAfter = "5m";
}

export interface Env {
  ASSETS: Fetcher;
  LAB: DurableObjectNamespace<WordLab>;
  ANALYTICS: AnalyticsSQLBinding;
  METRICS: AnalyticsEngineDataset;
  SESSIONS_R2: R2Bucket;
  TRAINER_CONTAINER: DurableObjectNamespace<TrainerContainer>;
  OPENAI_API_KEY?: string;
}

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", ...CORS_HEADERS },
  });
}

const VALID_ID = /^[a-zA-Z0-9_-]{4,64}$/;
const VALID_WORD = /^[a-z0-9_]{2,24}$/;

function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

interface CheckpointRecord {
  version: string;
  created_at: string;
  bytes: number;
  crc32: string;
  sha256: string;
  threshold: number;
  window_frames: number;
  train_ms: number;
  train_pos: number;
  train_neg: number;
  eval_clips: number;
  parent_version: string;
  metrics: Record<string, unknown>;
}

interface CheckpointManifest {
  word: string;
  promoted_version: string; // "static" or "v1", "v2", ...
  checkpoints: CheckpointRecord[];
}

async function getManifest(r2: R2Bucket, word: string): Promise<CheckpointManifest> {
  const obj = await r2.get(`checkpoints/${word}/manifest.json`);
  if (!obj) {
    return { word, promoted_version: "static", checkpoints: [] };
  }
  return (await obj.json()) as CheckpointManifest;
}

async function saveManifest(r2: R2Bucket, word: string, manifest: CheckpointManifest): Promise<void> {
  await r2.put(`checkpoints/${word}/manifest.json`, JSON.stringify(manifest, null, 2), {
    httpMetadata: { contentType: "application/json" },
  });
}

async function listAllObjects(r2: R2Bucket, prefix: string, maxItems = 1000): Promise<R2Object[]> {
  const out: R2Object[] = [];
  let cursor: string | undefined;
  while (out.length < maxItems) {
    const page = await r2.list({ prefix, limit: Math.min(500, maxItems - out.length), cursor, include: ["customMetadata"] });
    out.push(...page.objects);
    if (!page.truncated) break;
    cursor = page.cursor;
  }
  return out;
}

async function fetchContainerWithRetry(env: Env, req: Request, retries = 2): Promise<Response> {
  const container = getContainer(env.TRAINER_CONTAINER, "trainer-v2");
  let lastErr: unknown = null;
  for (let i = 0; i <= retries; i++) {
    try {
      const res = await container.fetch(req.clone());
      if (res.status < 502) return res;
    } catch (e) {
      lastErr = e;
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
  throw lastErr || new Error("Container unavailable after retries");
}

async function getClipStats(r2: R2Bucket, word: string) {
  const objs = await listAllObjects(r2, `clips/${word}/`, 1000);
  const speakers = new Set<string>();
  let eligibleTraining = 0;
  let trainCount = 0;
  let evalCount = 0;
  let fnCount = 0;
  let fpCount = 0;
  const feedbackByPack: Record<string, { correct: number; missed: number; incorrect: number; quiet: number }> = {};
  for (const obj of objs) {
    const meta = obj.customMetadata || {};
    if (meta.speaker_id) speakers.add(meta.speaker_id);
    if (meta.consent === clipConsent && meta.split === "train") eligibleTraining++;
    if (meta.split === "eval") evalCount++;
    else trainCount++;
    if (meta.label === "fn") fnCount++;
    if (meta.label === "fp") fpCount++;
    // Only a live test has a detector hash. Prompted recordings also carry
    // training labels but must never count as successful detections.
    const sha = meta.pack_sha256;
    if (sha && /^[a-f0-9]{64}$/.test(sha)) {
      const tally = feedbackByPack[sha] ??= { correct: 0, missed: 0, incorrect: 0, quiet: 0 };
      if (meta.label === "tp") tally.correct++;
      if (meta.label === "fn") tally.missed++;
      if (meta.label === "fp") tally.incorrect++;
      if (meta.label === "tn") tally.quiet++;
    }
  }
  return {
    total_clips: objs.length,
    train_clips: trainCount,
    eligible_train_clips: eligibleTraining,
    eval_clips: evalCount,
    unique_speakers: speakers.size,
    fn_clips: fnCount,
    fp_clips: fpCount,
    feedback_by_pack: feedbackByPack,
    at_list_limit: objs.length === 1000,
  };
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    // Historical donations stay in R2. No public listing, reads or writes,
    // even for someone holding an old audio URL. Operators use R2 directly.
    if (/^\/(?:api\/sessions|sessions|private-recordings|private-lab|activity|clips)(?:\/|$)/.test(url.pathname) ||
        url.pathname.startsWith("/api/recordings/")) {
      return new Response("Not found", { status: 404, headers: { "Cache-Control":"private, no-store" } });
    }
    const lab = () => env.LAB.getByName(release);
    if (url.pathname === "/api/progress" || url.pathname === "/api/progress/live") {
      if (request.method!=="GET") return new Response(null,{status:405});
      if (url.pathname.endsWith("/live")) {
        const origin = request.headers.get("Origin");
        if (origin && origin!==url.origin) return new Response(null,{status:403});
        if (request.headers.get("Upgrade")?.toLowerCase()!=="websocket") return new Response(null,{status:426});
        return lab().fetch(request);
      }
      return Response.json(await lab().progress(),{headers:{"Cache-Control":"no-store"}});
    }
    const activity = url.pathname.match(/^\/api\/(events|dashboard)\/([0-9a-f]{64})$/);
    if (activity) {
      const pack = activity[2];
      const context = env.LAB.getByName(pack);
      return activity[1] === "events"
        ? submitEvent(request,env.SESSIONS_R2,pack,entry=>context.append({type:"rating",entry}))
        : dashboard(request,pack,exclude=>context.ratings(exclude));
    }
    if (url.pathname === "/api/recordings") {
      return receiveRecording(request, env.SESSIONS_R2,async(key,pack)=>{
        if (pack===release) await lab().append({type:"contribution",key});
      });
    }
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const feedback = url.pathname.match(/^\/api\/ratings\/([a-f0-9]{64})$/);
    if (feedback) {
      const prefix = "ratings/" + feedback[1] + "/";
      if (request.method === "GET") {
        const [rows, recordings] = await Promise.all([
          listAllObjects(env.SESSIONS_R2, prefix),
          listAllObjects(env.SESSIONS_R2, "private-recordings/v2/"),
        ]);
        const studio = countSessionRatings(recordings, feedback[1], SHARED_WORDS);
        return jsonResponse({
          pack_sha256: feedback[1], ...countRatings(rows),
          studio: studio.sessions || studio.at_list_limit ? studio : undefined,
        });
      }
      if (request.method !== "POST") return jsonResponse({ error: "Expected GET or POST" }, 405);
      const saved = await submitRatings(request, env.SESSIONS_R2, prefix);
      return saved ? jsonResponse(saved) : jsonResponse({ error: "Invalid ratings" }, 400);
    }

    // 1. Live transcription proxy via OpenAI gpt-4o-mini-transcribe
    if (url.pathname === "/api/transcribe" && request.method === "POST") {
      if (!env.OPENAI_API_KEY) {
        return jsonResponse({ error: "OPENAI_API_KEY not configured" }, 503);
      }
      const form = await request.formData();
      const file = form.get("file");
      if (!file || !(file instanceof Blob)) {
        return jsonResponse({ error: "Missing audio file" }, 400);
      }
      const upstreamForm = new FormData();
      upstreamForm.append("file", file, "utterance.wav");
      upstreamForm.append("model", "gpt-4o-mini-transcribe");
      upstreamForm.append("language", "en");
      upstreamForm.append("response_format", "json");
      const res = await fetch("https://api.openai.com/v1/audio/transcriptions", {
        method: "POST",
        headers: { Authorization: `Bearer ${env.OPENAI_API_KEY}` },
        body: upstreamForm,
      });
      if (!res.ok) {
        const err = await res.text();
        return jsonResponse({ error: "Transcription failed", detail: err.slice(0, 300) }, res.status);
      }
      const body = (await res.json()) as { text?: string };
      return jsonResponse({ text: body.text ?? "", model: "gpt-4o-mini-transcribe" });
    }

    // 1b. Word-level timestamp alignment via OpenAI whisper-1
    if (url.pathname === "/api/forge/align" && request.method === "POST") {
      if (!env.OPENAI_API_KEY) {
        return jsonResponse({ error: "OPENAI_API_KEY not configured" }, 503);
      }
      const form = await request.formData();
      const file = form.get("file");
      if (!file || !(file instanceof Blob)) {
        return jsonResponse({ error: "Missing audio file" }, 400);
      }
      const upstreamForm = new FormData();
      upstreamForm.append("file", file, "turn.wav");
      upstreamForm.append("model", "whisper-1");
      upstreamForm.append("language", "en");
      upstreamForm.append("response_format", "verbose_json");
      upstreamForm.append("timestamp_granularities[]", "word");
      const res = await fetch("https://api.openai.com/v1/audio/transcriptions", {
        method: "POST",
        headers: { Authorization: `Bearer ${env.OPENAI_API_KEY}` },
        body: upstreamForm,
      });
      if (!res.ok) {
        const err = await res.text();
        return jsonResponse({ error: "Alignment failed", detail: err.slice(0, 300) }, res.status);
      }
      const body = (await res.json()) as {
        text?: string;
        words?: Array<{ word: string; start: number; end: number }>;
      };
      return jsonResponse({ text: body.text ?? "", words: body.words ?? [] });
    }

    // 1c. LLM-driven adaptive wake-word curriculum generator
    if (url.pathname === "/api/forge/curriculum" && request.method === "POST") {
      if (!env.OPENAI_API_KEY) {
        return jsonResponse({ error: "OPENAI_API_KEY not configured" }, 503);
      }
      const reqBody = (await request.json()) as {
        word?: string;
        seen?: string[];
        weakWords?: string[];
      };
      const word = (reqBody.word || "").trim().slice(0, 40);
      if (!word) return jsonResponse({ error: "Missing word" }, 400);
      const seen = (reqBody.seen || []).slice(-30);
      const weak = (reqBody.weakWords || []).slice(-10);

      const sysPrompt = `You design training prompts for a custom on-device wake-word detector.
Return ONLY valid JSON: {"prompts":[{"text":"...","kind":"green"|"red","category":"solo"|"command"|"confusable"|"mid_sentence","delivery":"normal"|"fast"|"quiet"|"far"}]}
Rules:
- Generate 16 completely fresh, diverse, natural English prompts for wake word "${word}".
- Mix: 5 "command" (kind:"green", MUST start with "${word}, <varied short command>"), 3 "solo" (kind:"green", just "${word}" with varied delivery), 4 "confusable" (kind:"red", phonetically similar near-misses/rhymes that do NOT contain "${word}"), 4 "mid_sentence" (kind:"red", natural sentences containing "${word}" in the MIDDLE, never at the start).
- Never repeat any text in: ${JSON.stringify(seen)}.
${weak.length ? `- The model recently false-triggered on these words: ${JSON.stringify(weak)}. Include at least 3 red traps featuring those words!` : ""}`;

      const res = await fetch("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${env.OPENAI_API_KEY}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: "gpt-4o-mini",
          temperature: 0.9,
          response_format: { type: "json_object" },
          messages: [
            { role: "system", content: sysPrompt },
            { role: "user", content: `Generate 16 training prompts for wake word: "${word}"` },
          ],
        }),
      });
      if (!res.ok) {
        const err = await res.text();
        return jsonResponse({ error: "Curriculum failed", detail: err.slice(0, 300) }, res.status);
      }
      const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
      const raw = data.choices?.[0]?.message?.content || '{"prompts":[]}';
      try {
        return jsonResponse(JSON.parse(raw));
      } catch {
        return jsonResponse({ prompts: [] });
      }
    }

    // 1d. Synthetic multi-voice TTS endpoint for in-browser Self-Play Boost
    if (url.pathname === "/api/forge/tts" && request.method === "POST") {
      if (!env.OPENAI_API_KEY) {
        return jsonResponse({ error: "OPENAI_API_KEY not configured" }, 503);
      }
      const reqBody = (await request.json()) as {
        text?: string;
        voice?: string;
        instructions?: string;
      };
      const text = (reqBody.text || "").trim().slice(0, 140);
      if (!text) return jsonResponse({ error: "Missing text" }, 400);
      const allowedVoices = new Set(["alloy", "ash", "ballad", "coral", "echo", "fable", "nova", "onyx", "sage", "shimmer"]);
      const voice = allowedVoices.has(reqBody.voice || "") ? reqBody.voice! : "alloy";
      const res = await fetch("https://api.openai.com/v1/audio/speech", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${env.OPENAI_API_KEY}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: "gpt-4o-mini-tts",
          voice,
          input: text,
          instructions: (reqBody.instructions || "Speak clearly and naturally.").slice(0, 200),
          response_format: "wav",
        }),
      });
      if (!res.ok) {
        const err = await res.text();
        return jsonResponse({ error: "TTS failed", detail: err.slice(0, 300) }, res.status);
      }
      return new Response(res.body, {
        status: 200,
        headers: { "Content-Type": "audio/wav", ...CORS_HEADERS },
      });
    }

    // 2. Cloudflare Container Sandbox Health Check (with cold-start retry)
    if (url.pathname === "/api/container/health" && request.method === "GET") {
      const res = await fetchContainerWithRetry(env, new Request("http://container/health"));
      const body = await res.json();
      return jsonResponse(body, res.status);
    }

    // 2b. Collaborative Crowdsourced Clip Pool: POST /api/models/:word/clips
    const clipsMatch = url.pathname.match(/^\/api\/models\/([a-z0-9_]{2,24})\/clips$/);
    if (clipsMatch && request.method === "POST") {
      const word = clipsMatch[1];
      const body = (await request.json().catch(() => null)) as {
        consent?: string;
        pcm16_b64?: string;
        wav_b64?: string;
        is_pos?: boolean;
        word_end_ms?: number;
        text?: string;
        speaker_id?: string;
        category?: string;
        label?: string;
        weight?: number;
        client_id?: string;
        conditions?: unknown;
        pack_sha256?: string;
        prompt?: string;
        detected_word?: string;
        activation_ms?: number;
        score?: number;
        guided?: boolean;
      };
      if (!body || (!body.pcm16_b64 && !body.wav_b64)) {
        return jsonResponse({ error: "Missing pcm16_b64 or wav_b64" }, 400);
      }
      if (body.consent !== clipConsent) {
        return jsonResponse({ error: "Permission to contribute this clip is required. Reload the page to review." }, 400);
      }
      if ((body.speaker_id && typeof body.speaker_id !== "string") ||
          (body.label && typeof body.label !== "string") ||
          (body.category && typeof body.category !== "string") ||
          (body.text && typeof body.text !== "string")) {
        return jsonResponse({ error: "Invalid clip metadata" }, 400);
      }
      if (body.client_id !== undefined || SHARED_WORDS.has(word)) {
        if (typeof body.client_id !== "string" || !VALID_ID.test(body.client_id) ||
            typeof body.pcm16_b64 !== "string" || body.pcm16_b64.length > 106668 ||
            body.wav_b64 !== undefined || !["tp", "fp", "fn", "tn"].includes(body.label || "") ||
            body.is_pos !== (body.label === "tp" || body.label === "fn")) {
          return jsonResponse({ error: "Invalid feedback clip" }, 400);
        }
        let size = 0;
        try { size = atob(body.pcm16_b64).length; } catch { /* Reject malformed base64 below. */ }
        if (size < 6400 || size > 80000 || size % 2) {
          return jsonResponse({ error: "Expected 0.2 to 2.5 seconds of mono 16 kHz PCM16" }, 400);
        }
      }
      const speakerId = (body.speaker_id || "anon_" + crypto.randomUUID().slice(0, 8)).slice(0, 48);
      // IKWW2 shares one feature extractor. Keep a contributor in one cohort
      // across all six words, independent of submission order. Existing short
      // browser IDs predate the holdout policy and may have trained V1.
      let split: "train" | "eval";
      if (SHARED_WORDS.has(word)) {
        split = sharedCohort(speakerId);
      } else {
        const prior = await listAllObjects(env.SESSIONS_R2, "clips/" + word + "/");
        const speakers = new Map(prior.map((o) => [o.customMetadata?.speaker_id, o.customMetadata?.split]));
        const byHash = speakers.size >= 2 && fnv1a32(speakerId) % 5 === 0;
        split = (speakers.has(speakerId) ? speakers.get(speakerId) === "eval" : byHash) ? "eval" : "train";
      }
      let clipId = `${Date.now()}_${crypto.randomUUID().slice(0, 8)}`;
      if (body.client_id) {
        // The same explicitly retried upload writes one object, even when
        // the first request reached R2 but the phone lost the response.
        const key = new TextEncoder().encode(JSON.stringify([word, speakerId, body.client_id, body.label, body.pcm16_b64]));
        const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", key));
        clipId = "web_" + Array.from(digest, (n) => n.toString(16).padStart(2, "0")).join("");
      }
      const isPos = Boolean(body.is_pos);
      const label = (body.label || (isPos ? "tp" : "tn")).slice(0, 16);
      const category = (body.category || (isPos ? "pos_solo" : "neg")).slice(0, 24);
      const record = {
        id: clipId,
        consent: body.consent,
        word,
        speaker_id: speakerId,
        split,
        is_pos: isPos,
        word_end_ms: body.word_end_ms ?? -1,
        text: (body.text || "").slice(0, 200),
        category,
        label,
        weight: body.weight ?? (label === "fn" ? 3.5 : label === "fp" ? 4.5 : isPos ? 1.5 : 2.5),
        pcm16_b64: body.pcm16_b64,
        sample_rate: body.client_id ? 16000 : undefined,
        conditions: body.client_id ? testConditions(body.conditions, word) : undefined,
        wav_b64: body.wav_b64,
        pack_sha256: /^[a-f0-9]{64}$/.test(body.pack_sha256 ?? "") ? body.pack_sha256 : undefined,
        prompt: SHARED_WORDS.has(body.prompt || "") ? body.prompt : undefined,
        detected_word: /^[a-z0-9_]{2,24}$/.test(body.detected_word ?? "") ? body.detected_word : undefined,
        activation_ms: typeof body.activation_ms === "number" ? body.activation_ms : undefined,
        score: typeof body.score === "number" ? body.score : undefined,
        guided: body.guided === true,
        created_at: new Date().toISOString(),
      };
      await env.SESSIONS_R2.put(`clips/${word}/${clipId}.json`, JSON.stringify(record), {
        httpMetadata: { contentType: "application/json" },
        customMetadata: {
          consent: clipConsent,
          speaker_id: speakerId,
          split,
          label,
          category,
          is_pos: isPos ? "1" : "0",
          ...(record.pack_sha256 ? { pack_sha256: record.pack_sha256 } : {}),
        },
      });
      const stats = await getClipStats(env.SESSIONS_R2, word);
      return jsonResponse({ ok: true, id: clipId, split, stats });
    }

    // 2c. Checkpoint History & Clip Stats: GET /api/models/:word/checkpoints
    const ckptListMatch = url.pathname.match(/^\/api\/models\/([a-z0-9_]{2,24})\/checkpoints$/);
    if (ckptListMatch && request.method === "GET") {
      const word = ckptListMatch[1];
      const [manifest, stats] = await Promise.all([
        getManifest(env.SESSIONS_R2, word),
        getClipStats(env.SESSIONS_R2, word),
      ]);
      const shared = SHARED_WORDS.has(word);
      return jsonResponse({
        ...manifest, clip_stats: stats, shared_pack: shared,
        promoted_version: shared ? "static" : manifest.promoted_version,
      });
    }

    // 2d. Download immutable checkpoint: GET /api/models/:word/checkpoints/:ver.ikww
    const ckptDlMatch = url.pathname.match(/^\/api\/models\/([a-z0-9_]{2,24})\/checkpoints\/(v\d+)\.ikww$/);
    if (ckptDlMatch && request.method === "GET") {
      const [, word, ver] = ckptDlMatch;
      const obj = await env.SESSIONS_R2.get(`checkpoints/${word}/${ver}.ikww`);
      if (!obj) return jsonResponse({ error: "Checkpoint not found" }, 404);
      return new Response(obj.body, {
        status: 200,
        headers: {
          "Content-Type": "application/octet-stream",
          "Cache-Control": "public, max-age=31536000, immutable",
          ...CORS_HEADERS,
        },
      });
    }

    // 2e. Train next versioned checkpoint inside Cloudflare Container: POST /api/models/:word/train
    const trainMatch = url.pathname.match(/^\/api\/models\/([a-z0-9_]{2,24})\/train$/);
    if (trainMatch && request.method === "POST") {
      const word = trainMatch[1];
      const opts = (await request.json().catch(() => ({}))) as {
        route?: string;
        force_promote?: boolean;
        rounds?: number;
        steps_per_round?: number;
      };
      const manifest = await getManifest(env.SESSIONS_R2, word);

      // Only new, explicitly permitted donations may enter a new checkpoint.
      const clipObjs = await listAllObjects(env.SESSIONS_R2, `clips/${word}/`, 600);
      const trainSamples: unknown[] = [];
      const evalSamples: unknown[] = [];
      const evalIds: string[] = [];
      for (const obj of clipObjs) {
        const clipObj = await env.SESSIONS_R2.get(obj.key);
        if (!clipObj) continue;
        const clip = (await clipObj.json()) as Record<string, unknown>;
        if (clip.consent !== clipConsent || clip.word !== word) continue;
        if (clip.split === "eval") {
          evalSamples.push(clip);
          evalIds.push(String(clip.id || obj.key));
        } else if (clip.split === "train") {
          trainSamples.push(clip);
        }
      }
      // The evaluation set remains held out even during cold start.
      if (trainSamples.length === 0) {
        return jsonResponse({ error: "No eligible training clips yet. Invite a speaker to share a recording for training and model release." }, 400);
      }

      // Load current champion .ikww (from R2 promoted checkpoint or static asset)
      let baseBytes: Uint8Array | null = null;
      let parentVersion = manifest.promoted_version || "static";
      if (parentVersion !== "static") {
        const r2Base = await env.SESSIONS_R2.get(`checkpoints/${word}/${parentVersion}.ikww`);
        if (r2Base) baseBytes = new Uint8Array(await r2Base.arrayBuffer());
      }
      if (!baseBytes) {
        // The live container has a V1 fine-tuner. Never pass it a V2 pack.
        const dir = SHARED_WORDS.has(word) ? "legacy" : "packs";
        const assetRes = await env.ASSETS.fetch(new Request(new URL(`/${dir}/${word}.ikww`, url.origin)));
        if (assetRes.ok) {
          baseBytes = new Uint8Array(await assetRes.arrayBuffer());
          parentVersion = SHARED_WORDS.has(word) ? "legacy" : "static";
        }
      }

      const evalSetHash = evalIds.length
        ? "e_" + fnv1a32(evalIds.sort().join(",")).toString(16).padStart(8, "0")
        : "none";

      // Dispatch to Cloudflare Container sandbox (exact C99 v3 trainer + acoustic aug!)
      const cRes = await fetchContainerWithRetry(
        env,
        new Request("http://container/train", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            word,
            route: opts.route || `/agents/${word}`,
            base_ikww_b64: baseBytes ? bytesToBase64(baseBytes) : undefined,
            reset_head: baseBytes ? 0 : 1,
            samples: trainSamples,
            eval_samples: evalSamples,
            rounds: opts.rounds || 6,
            steps_per_round: opts.steps_per_round || 18,
          }),
        })
      );
      const trained = (await cRes.json()) as Record<string, unknown>;
      if (!cRes.ok || !trained.ikww_b64) {
        return jsonResponse({ error: "Container training failed" }, 500);
      }

      // Paired evaluation of current champion on the EXACT same locked eval manifest!
      let champEvalRecall = 0;
      if (baseBytes && evalSamples.length > 0) {
        const champRes = await fetchContainerWithRetry(
          env,
          new Request("http://container/evaluate", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ ikww_b64: bytesToBase64(baseBytes), eval_samples: evalSamples }),
          })
        );
        if (champRes.ok) {
          const champOut = (await champRes.json()) as { metrics?: { timely_recall?: number } };
          champEvalRecall = Number(champOut.metrics?.timely_recall ?? 0);
        }
      }

      const nextVer = `v${manifest.checkpoints.length + 1}`;
      const ikwwBytes = base64ToBytes(String(trained.ikww_b64));
      await env.SESSIONS_R2.put(`checkpoints/${word}/${nextVer}.ikww`, ikwwBytes, {
        httpMetadata: { contentType: "application/octet-stream" },
      });

      const rec = {
        version: nextVer,
        created_at: new Date().toISOString(),
        bytes: Number(trained.bytes),
        crc32: String(trained.crc32),
        sha256: String(trained.sha256),
        threshold: Number(trained.threshold),
        window_frames: Number(trained.window_frames),
        train_ms: Number(trained.train_ms),
        train_pos: Number(trained.train_pos),
        train_neg: Number(trained.train_neg),
        eval_clips: evalSamples.length,
        eval_set_hash: evalSetHash,
        parent_version: parentVersion,
        metrics: (trained.metrics as Record<string, unknown>) || {},
      };
      manifest.checkpoints.push(rec);

      const newCalFpr = Number(rec.metrics.cal_neg_fpr ?? 1);
      const newRecall = Number(rec.metrics.timely_recall ?? rec.metrics.train_pos_recall ?? 0);
      const promoted = !SHARED_WORDS.has(word) &&
        (Boolean(opts.force_promote) || (newCalFpr <= 0.02 && newRecall >= champEvalRecall - 0.005));
      if (promoted) {
        manifest.promoted_version = nextVer;
      }
      await saveManifest(env.SESSIONS_R2, word, manifest);

      return jsonResponse({ ok: true, promoted, eval_set_hash: evalSetHash, checkpoint: rec, promoted_version: SHARED_WORDS.has(word) ? "static" : manifest.promoted_version });
    }

    // 2f. Re-evaluate any historical checkpoint against latest locked eval pool: POST /api/models/:word/evaluate
    const evalMatch = url.pathname.match(/^\/api\/models\/([a-z0-9_]{2,24})\/evaluate$/);
    if (evalMatch && request.method === "POST") {
      const word = evalMatch[1];
      const body = (await request.json().catch(() => ({}))) as { version?: string };
      const ver = body.version || "static";
      if (ver === "static" && SHARED_WORDS.has(word)) {
        return jsonResponse({ error: "Use the IKWW2 evaluator for the shared pack. Container evaluation accepts legacy checkpoints." }, 409);
      }
      let ikwwBytes: Uint8Array | null = null;
      if (ver === "static") {
        const res = await env.ASSETS.fetch(new Request(new URL(`/packs/${word}.ikww`, url.origin)));
        if (res.ok) ikwwBytes = new Uint8Array(await res.arrayBuffer());
      } else {
        const obj = await env.SESSIONS_R2.get(`checkpoints/${word}/${ver}.ikww`);
        if (obj) ikwwBytes = new Uint8Array(await obj.arrayBuffer());
      }
      if (!ikwwBytes) return jsonResponse({ error: "Checkpoint not found" }, 404);

      const listed = await env.SESSIONS_R2.list({ prefix: `clips/${word}/`, limit: 250, include: ["customMetadata"] });
      const evalSamples: unknown[] = [];
      for (const obj of listed.objects) {
        if (obj.customMetadata?.split !== "eval") continue;
        const clipObj = await env.SESSIONS_R2.get(obj.key);
        if (!clipObj) continue;
        const clip = await clipObj.json<Record<string, unknown>>();
        if (clip.consent === clipConsent && clip.word === word && clip.split === "eval") evalSamples.push(clip);
      }
      const container = getContainer(env.TRAINER_CONTAINER, "trainer-primary");
      const cRes = await container.fetch(
        new Request("http://container/evaluate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ikww_b64: bytesToBase64(ikwwBytes), eval_samples: evalSamples }),
        })
      );
      const out = await cRes.json();
      return jsonResponse({ word, version: ver, ...(out as Record<string, unknown>) }, cRes.status);
    }

    // 2g. Promote or rollback to any version: POST /api/models/:word/promote
    const promoteMatch = url.pathname.match(/^\/api\/models\/([a-z0-9_]{2,24})\/promote$/);
    if (promoteMatch && request.method === "POST") {
      const word = promoteMatch[1];
      if (SHARED_WORDS.has(word)) {
        return jsonResponse({ error: "Shared words are released together. A legacy checkpoint can be tested or downloaded." }, 409);
      }
      const body = (await request.json()) as { version?: string };
      const ver = body.version || "";
      const manifest = await getManifest(env.SESSIONS_R2, word);
      if (ver !== "static" && !manifest.checkpoints.some((c) => c.version === ver)) {
        return jsonResponse({ error: `Unknown version: ${ver}` }, 404);
      }
      manifest.promoted_version = ver;
      await saveManifest(env.SESSIONS_R2, word, manifest);
      return jsonResponse({ ok: true, word, promoted_version: ver });
    }

    // 4. Transparent promoted checkpoint serving for /packs/:word.ikww
    const packMatch = url.pathname.match(/^\/packs\/([a-z0-9_]{2,24})\.ikww$/);
    if (packMatch && request.method === "GET" && !SHARED_WORDS.has(packMatch[1])) {
      const word = packMatch[1];
      const manifest = await getManifest(env.SESSIONS_R2, word);
      if (manifest.promoted_version && manifest.promoted_version !== "static") {
        const obj = await env.SESSIONS_R2.get(`checkpoints/${word}/${manifest.promoted_version}.ikww`);
        if (obj) {
          return new Response(obj.body, {
            status: 200,
            headers: {
              "Content-Type": "application/octet-stream",
              "Cache-Control": "public, max-age=60",
              "X-WakeWord-Version": manifest.promoted_version,
              ...CORS_HEADERS,
            },
          });
        }
      }
    }

    // 5. Static assets & minimal 3-page routing (/, /c/:word, /c/:word/join)
    if (url.pathname === "/models" || url.pathname === "/models/") {
      return Response.redirect(new URL("/", url.origin).toString(), 302);
    }
    let assetReq = request;
    if (url.pathname === "/forge" || url.pathname === "/forge/") {
      assetReq = new Request(new URL("/forge", url.origin), request);
    } else if (/^\/c\/[a-z0-9_]{2,24}\/?$/.test(url.pathname)) {
      assetReq = new Request(new URL("/campaign", url.origin), request);
    } else if (/^\/c\/[a-z0-9_]{2,24}\/join\/?$/.test(url.pathname)) {
      assetReq = new Request(new URL("/join", url.origin), request);
    }
    const res = await env.ASSETS.fetch(assetReq);
    const headers = new Headers(res.headers);
    headers.set("Access-Control-Allow-Origin", "*");
    if (url.pathname.endsWith(".ikww")) {
      headers.set("Content-Type", "application/octet-stream");
      headers.set("Cache-Control", "public, max-age=300");
    } else if (url.pathname.endsWith(".wasm")) {
      headers.set("Content-Type", "application/wasm");
      headers.set("Cache-Control", "public, max-age=3600");
    }
    return new Response(res.body, {
      status: res.status,
      statusText: res.statusText,
      headers,
    });
  },
};
