export interface Env {
  ASSETS: Fetcher;
  SESSIONS_R2: R2Bucket;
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
const VALID_FILES = new Set(["audio.wav", "events.jsonl", "summary.json"]);

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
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

    // 1b. Word-level timestamp alignment via OpenAI whisper-1 (for exact trigger-word attribution)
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

    // 1c. LLM-driven adaptive wake-word curriculum generator (never repeats prompts, targets weak words)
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

    // 2. List recorded training sessions from R2
    if (url.pathname === "/api/sessions" && request.method === "GET") {
      const listed = await env.SESSIONS_R2.list({ prefix: "sessions/", limit: 200 });
      const byId = new Map<string, { id: string; files: string[]; uploaded: string }>();
      for (const obj of listed.objects) {
        const parts = obj.key.split("/");
        if (parts.length !== 3) continue;
        const [, id, fname] = parts;
        const rec = byId.get(id) ?? { id, files: [], uploaded: obj.uploaded.toISOString() };
        rec.files.push(fname);
        if (obj.uploaded.toISOString() > rec.uploaded) rec.uploaded = obj.uploaded.toISOString();
        byId.set(id, rec);
      }
      const sessions = [...byId.values()].sort((a, b) => b.uploaded.localeCompare(a.uploaded));
      return jsonResponse({ sessions });
    }

    // 3. Upload / download session artifacts (audio.wav, events.jsonl, summary.json)
    const sessionMatch = url.pathname.match(/^\/api\/sessions\/([^/]+)\/([^/]+)$/);
    if (sessionMatch) {
      const [, id, filename] = sessionMatch;
      if (!VALID_ID.test(id) || !VALID_FILES.has(filename)) {
        return jsonResponse({ error: "Invalid session path" }, 400);
      }
      const key = `sessions/${id}/${filename}`;
      if (request.method === "PUT") {
        const contentType = request.headers.get("Content-Type") || "application/octet-stream";
        await env.SESSIONS_R2.put(key, request.body, { httpMetadata: { contentType } });
        return jsonResponse({ ok: true, key });
      }
      if (request.method === "GET") {
        const obj = await env.SESSIONS_R2.get(key);
        if (!obj) return jsonResponse({ error: "Not found" }, 404);
        const headers = new Headers(CORS_HEADERS);
        obj.writeHttpMetadata(headers);
        return new Response(obj.body, { headers });
      }
    }

    // 4. Static assets (index.html, forge.html, wakeword*.wasm, js/*, packs/*.ikww, headers/*.h)
    const assetReq = (url.pathname === "/forge" || url.pathname === "/forge/")
      ? new Request(new URL("/forge.html", url.origin), request)
      : request;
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
