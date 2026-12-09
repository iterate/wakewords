/**
 * Modular Stream Processors for iterate Wake-Word Interactive Sessions:
 *   1. AudioCaptureProcessor      — 48k->16k PCM16 stream + full session WAV recorder
 *   2. WakeWordWasmProcessor      — exact C99 ESP32-S3 INT8 engine in WebAssembly
 *   3. VadTranscribeProcessor     — energy VAD utterance segmenter -> gpt-4o-mini-transcribe
 *   4. FeedbackStateMachine       — Tinder-style TP (auto-confirm countdown) / FP / FN labels
 *   5. PromptTeleprompterProcessor— deep-linkable guided prompts & preset scripts
 *   6. SessionStorageProcessor    — persists audio.wav + events.jsonl + summary.json to R2
 */

export function encodeWav16k(int16Chunks, sampleRate = 16000) {
  let totalSamples = 0;
  for (const c of int16Chunks) totalSamples += c.length;
  const dataBytes = totalSamples * 2;
  const buf = new ArrayBuffer(44 + dataBytes);
  const dv = new DataView(buf);
  const writeStr = (off, s) => {
    for (let i = 0; i < s.length; i++) dv.setUint8(off + i, s.charCodeAt(i));
  };
  writeStr(0, "RIFF");
  dv.setUint32(4, 36 + dataBytes, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  dv.setUint32(16, 16, true);
  dv.setUint16(20, 1, true); // PCM
  dv.setUint16(22, 1, true); // mono
  dv.setUint32(24, sampleRate, true);
  dv.setUint32(28, sampleRate * 2, true);
  dv.setUint16(32, 2, true);
  dv.setUint16(34, 16, true);
  writeStr(36, "data");
  dv.setUint32(40, dataBytes, true);
  const out = new Int16Array(buf, 44);
  let pos = 0;
  for (const c of int16Chunks) {
    out.set(c, pos);
    pos += c.length;
  }
  return new Blob([buf], { type: "audio/wav" });
}

export class AudioCaptureProcessor {
  constructor(bus) {
    this.bus = bus;
    this.ctx = null;
    this.stream = null;
    this.node = null;
    this.recordedChunks = [];
    this.totalSamples = 0;
    this.running = false;
  }

  async start() {
    this.recordedChunks = [];
    this.totalSamples = 0;
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: true },
    });
    this.ctx = new (window.AudioContext || window.webkitAudioContext)();
    const src = this.ctx.createMediaStreamSource(this.stream);
    this.node = this.ctx.createScriptProcessor(2048, 1, 1);
    const ratio = this.ctx.sampleRate / 16000.0;
    let resampleBuf = [];
    this.running = true;

    this.node.onaudioprocess = (e) => {
      if (!this.running) return;
      const input = e.inputBuffer.getChannelData(0);
      const outLen = Math.floor(input.length / ratio);
      for (let i = 0; i < outLen; i++) {
        const pos = i * ratio;
        const idx = Math.floor(pos);
        const frac = pos - idx;
        const s0 = input[idx] || 0;
        const s1 = input[idx + 1] || s0;
        const s = Math.max(-1, Math.min(1, s0 + (s1 - s0) * frac));
        resampleBuf.push(Math.round(s * 32767));
      }
      while (resampleBuf.length >= 960) {
        const chunk = new Int16Array(resampleBuf.splice(0, 960));
        let sq = 0;
        for (let i = 0; i < chunk.length; i++) {
          const f = chunk[i] / 32768.0;
          sq += f * f;
        }
        const rms = Math.sqrt(sq / chunk.length);
        this.recordedChunks.push(chunk);
        this.totalSamples += chunk.length;
        this.bus.emit("audio.chunk", {
          tMs: Math.round((this.totalSamples / 16000) * 1000),
          rms,
          samples16k: chunk,
        });
      }
    };
    src.connect(this.node);
    this.node.connect(this.ctx.destination);
  }

  stop() {
    this.running = false;
    if (this.node) { try { this.node.disconnect(); } catch (e) {} this.node = null; }
    if (this.stream) { this.stream.getTracks().forEach((t) => t.stop()); this.stream = null; }
    if (this.ctx) { try { this.ctx.close(); } catch (e) {} this.ctx = null; }
  }

  exportWavBlob() {
    return encodeWav16k(this.recordedChunks, 16000);
  }

  durationMs() {
    return Math.round((this.totalSamples / 16000) * 1000);
  }
}

export class WakeWordWasmProcessor {
  constructor(bus, wasmModule) {
    this.bus = bus;
    this.ww = wasmModule;
    this.models = [];
    this.pcmPtr = this.ww._malloc(1600 * 2);
    this.countdownMs = 4500;
    this._unsub = this.bus.on("audio.chunk", (evt) => this._onAudio(evt));
  }

  loadBundle(u8) {
    const ptr = this.ww._malloc(u8.length);
    this.ww.HEAPU8.set(u8, ptr);
    const count = this.ww._ww_load_bundle(ptr, u8.length);
    this.ww._free(ptr);
    if (!count) throw new Error("Invalid IKWW1 (.ikww) bundle");
    this.models = [];
    for (let i = 0; i < count; i++) {
      this.models.push({
        idx: i,
        name: this.ww.UTF8ToString(this.ww._ww_model_name(i)),
        route: this.ww.UTF8ToString(this.ww._ww_model_route(i)) || "(default)",
        threshold: this.ww._ww_model_threshold(i),
        window: this.ww._ww_model_window(i),
      });
    }
    return this.models;
  }

  setThreshold(idx, threshold) {
    if (!this.models[idx]) return;
    this.models[idx].threshold = threshold;
    this.ww._ww_set_params(idx, threshold, this.models[idx].window);
  }

  reset() {
    this.ww._ww_reset();
  }

  _onAudio(evt) {
    if (!this.models.length) return;
    const chunk = evt.samples16k;
    this.ww.HEAP16.set(chunk, this.pcmPtr >> 1);
    this.ww._ww_feed_pcm16(this.pcmPtr, chunk.length);
    for (const m of this.models) {
      const prob = this.ww._ww_get_prob(m.idx);
      const smooth = this.ww._ww_get_smooth(m.idx);
      const triggered = this.ww._ww_get_triggered(m.idx);
      this.bus.emit("detector.frame", {
        tMs: evt.tMs,
        modelIdx: m.idx,
        model: m.name,
        prob,
        smooth,
        threshold: m.threshold,
        rms: evt.rms,
      });
      if (triggered) {
        this.bus.emit("detector.activated", {
          tMs: evt.tMs,
          modelIdx: m.idx,
          model: m.name,
          score: Number(smooth.toFixed(4)),
          threshold: Number(m.threshold.toFixed(3)),
          route: m.route,
          countdownMs: this.countdownMs,
        });
      }
    }
  }
}

/**
 * Energy-based VAD utterance segmenter -> POST /api/transcribe (gpt-4o-mini-transcribe).
 * Emits `transcript.segment` with exact [startMs, endMs] audio offsets.
 */
export class VadTranscribeProcessor {
  constructor(bus) {
    this.bus = bus;
    this.enabled = true;
    this.inSpeech = false;
    this.preRoll = [];
    this.speechChunks = [];
    this.startMs = 0;
    this.silenceChunks = 0;
    this.inFlight = 0;
    this.lastTranscript = "";
    this.bus.on("audio.chunk", (evt) => this._onAudio(evt));
  }

  reset() {
    this.inSpeech = false;
    this.preRoll = [];
    this.speechChunks = [];
    this.silenceChunks = 0;
    this.lastTranscript = "";
  }

  _onAudio(evt) {
    if (!this.enabled) return;
    const isVoice = evt.rms > 0.014;
    if (!this.inSpeech) {
      this.preRoll.push(evt.samples16k);
      if (this.preRoll.length > 5) this.preRoll.shift(); // ~300 ms pre-roll
      if (isVoice) {
        this.inSpeech = true;
        this.speechChunks = [...this.preRoll];
        this.startMs = Math.max(0, evt.tMs - this.preRoll.length * 60);
        this.silenceChunks = 0;
      }
    } else {
      this.speechChunks.push(evt.samples16k);
      if (isVoice) {
        this.silenceChunks = 0;
      } else {
        this.silenceChunks += 1;
      }
      // Flush after ~660 ms of silence OR max 6.5 s utterance
      const durChunks = this.speechChunks.length;
      if (this.silenceChunks >= 11 || durChunks >= 108) {
        const chunks = this.speechChunks;
        const startMs = this.startMs;
        const endMs = evt.tMs;
        this.inSpeech = false;
        this.speechChunks = [];
        this.silenceChunks = 0;
        if (chunks.length >= 7) {
          this._transcribe(chunks, startMs, endMs);
        }
      }
    }
  }

  async _transcribe(chunks, startMs, endMs) {
    if (this.inFlight >= 3) return;
    this.inFlight += 1;
    try {
      const wav = encodeWav16k(chunks, 16000);
      const fd = new FormData();
      fd.append("file", wav, "utterance.wav");
      const res = await fetch("/api/transcribe", { method: "POST", body: fd });
      if (!res.ok) return;
      const data = await res.json();
      const text = (data.text || "").trim();
      if (text) {
        this.lastTranscript = text;
        this.bus.emit("transcript.segment", {
          tMs: endMs,
          startMs,
          endMs,
          text,
          model: data.model || "gpt-4o-mini-transcribe",
        });
      }
    } catch (e) {
      // Non-fatal: transcription is best-effort live feedback
    } finally {
      this.inFlight -= 1;
    }
  }
}

/**
 * Tinder-style feedback state machine:
 * - On `detector.activated`: opens a 4.5s countdown. Auto-commits `feedback.confirmed_tp`
 *   when countdown ends UNLESS the user taps the card -> `feedback.false_positive`.
 * - If user taps a card that is NOT in countdown -> `feedback.missed` (False Negative!).
 */
export class FeedbackStateMachine {
  constructor(bus, getContext) {
    this.bus = bus;
    this.getContext = getContext;
    this.pending = new Map(); // model -> { activationEvt, expiresAt, durationMs, timerId }
    this.stats = { tp: 0, fp: 0, fn: 0 };
    this.bus.on("detector.activated", (evt) => this._onActivated(evt));
  }

  reset() {
    for (const p of this.pending.values()) clearTimeout(p.timerId);
    this.pending.clear();
    this.stats = { tp: 0, fp: 0, fn: 0 };
  }

  _onActivated(evt) {
    const existing = this.pending.get(evt.model);
    if (existing) {
      clearTimeout(existing.timerId);
      this._commitTp(existing.activationEvt);
    }
    const durationMs = evt.countdownMs || 4500;
    const expiresAt = performance.now() + durationMs;
    const timerId = setTimeout(() => {
      if (this.pending.get(evt.model)?.activationEvt.id === evt.id) {
        this.pending.delete(evt.model);
        this._commitTp(evt);
      }
    }, durationMs);
    this.pending.set(evt.model, { activationEvt: evt, expiresAt, durationMs, timerId });
  }

  _commitTp(actEvt) {
    this.stats.tp += 1;
    const ctx = this.getContext();
    this.bus.emit("feedback.confirmed_tp", {
      activationEventId: actEvt.id,
      model: actEvt.model,
      score: actEvt.score,
      windowStartMs: Math.max(0, actEvt.tMs - 2200),
      windowEndMs: actEvt.tMs + 400,
      promptId: ctx.promptId,
      transcript: ctx.lastTranscript,
    });
  }

  /** User clicked/tapped a wake-word card. Returns "false_positive" or "missed". */
  onCardTap(modelName) {
    const ctx = this.getContext();
    const p = this.pending.get(modelName);
    if (p) {
      clearTimeout(p.timerId);
      this.pending.delete(modelName);
      this.stats.fp += 1;
      this.bus.emit("feedback.false_positive", {
        activationEventId: p.activationEvt.id,
        model: modelName,
        score: p.activationEvt.score,
        windowStartMs: Math.max(0, p.activationEvt.tMs - 2200),
        windowEndMs: p.activationEvt.tMs + 400,
        promptId: ctx.promptId,
        transcript: ctx.lastTranscript,
      });
      return "false_positive";
    }
    this.stats.fn += 1;
    const nowMs = this.bus.nowMs();
    this.bus.emit("feedback.missed", {
      model: modelName,
      windowStartMs: Math.max(0, nowMs - 2600),
      windowEndMs: nowMs,
      promptId: ctx.promptId,
      transcript: ctx.lastTranscript,
    });
    return "missed";
  }

  /** Flush any pending activations as confirmed TPs when session stops. */
  flushAllAsTp() {
    for (const [model, p] of [...this.pending.entries()]) {
      clearTimeout(p.timerId);
      this.pending.delete(model);
      this._commitTp(p.activationEvt);
    }
  }

  getCountdownProgress(modelName) {
    const p = this.pending.get(modelName);
    if (!p) return null;
    const rem = Math.max(0, p.expiresAt - performance.now());
    return { remainingMs: rem, ratio: rem / p.durationMs };
  }
}

export const PRESET_SCRIPTS = {
  "british-t": {
    title: "British /t/ & Mid-Sentence Sprint",
    models: ["iterate", "ok_iterate"],
    prompts: [
      { kind: "positive", expectedModel: "iterate", text: 'Say clearly: "Iterate, turn on the lights."' },
      { kind: "positive", expectedModel: "iterate", text: 'Say briskly: "Iterate, set a timer for five minutes."' },
      { kind: "mid_sentence", expectedModel: null, text: 'Read naturally (should NOT trigger): "We need to iterate on this design before Friday."' },
      { kind: "positive", expectedModel: "ok_iterate", text: 'Say: "Okay, iterate, what is the weather today?"' },
      { kind: "mid_sentence", expectedModel: null, text: 'Read naturally (should NOT trigger): "Good teams iterate quickly based on real feedback."' },
      { kind: "positive", expectedModel: "iterate", text: 'Say quietly from further back: "Iterate, stop."' },
    ],
  },
  "tldraw-sprint": {
    title: "OK, tldraw (tee-el-draw) Calibration",
    models: ["ok_tldraw", "iterate", "ok_iterate"],
    prompts: [
      { kind: "positive", expectedModel: "ok_tldraw", text: 'Say: "Okay, T-L-draw, draw a box."' },
      { kind: "positive", expectedModel: "ok_tldraw", text: 'Say: "OK, T-L-draw, clear the canvas."' },
      { kind: "mid_sentence", expectedModel: null, text: 'Read naturally (should NOT trigger): "Let us open T-L-draw to sketch this architecture."' },
      { kind: "negative", expectedModel: null, text: 'Confusable (should NOT trigger): "Okay, draw a circle."' },
      { kind: "positive", expectedModel: "ok_tldraw", text: 'Say quickly: "Okay T-L-draw, zoom in."' },
      { kind: "negative", expectedModel: null, text: 'Without OK (should NOT trigger): "T-L-draw, make a diagram."' },
    ],
  },
  "full-suite": {
    title: "All 5 Wake Words — Full Routing Check",
    models: ["iterate", "ok_iterate", "jeeves", "ok_jeeves", "ok_tldraw"],
    prompts: [
      { kind: "positive", expectedModel: "iterate", text: 'Say: "Iterate, what time is it?"' },
      { kind: "positive", expectedModel: "ok_iterate", text: 'Say: "Okay, iterate, play some music."' },
      { kind: "positive", expectedModel: "jeeves", text: 'Say: "Jeeves, dim the lights."' },
      { kind: "positive", expectedModel: "ok_jeeves", text: 'Say: "Okay, Jeeves, what is on my calendar?"' },
      { kind: "positive", expectedModel: "ok_tldraw", text: 'Say: "Okay, T-L-draw, sketch a flowchart."' },
      { kind: "mid_sentence", expectedModel: null, text: 'Hard negative (should NOT trigger): "We should iterate on the T-L-draw board and ask Jeeves later."' },
    ],
  },
};

export class PromptTeleprompterProcessor {
  constructor(bus) {
    this.bus = bus;
    this.scriptId = "";
    this.prompts = [];
    this.index = -1;
    this.activePromptId = null;
  }

  loadFromUrlParams(search = location.search) {
    const sp = new URLSearchParams(search);
    const modelsParam = sp.get("models");
    const scriptParam = sp.get("script");
    const promptsParam = sp.get("prompts");
    const participant = sp.get("name") || "";

    let models = modelsParam ? modelsParam.split(",").map((s) => s.trim()).filter(Boolean) : null;
    if (promptsParam) {
      this.scriptId = "custom";
      this.prompts = promptsParam.split("|").map((raw) => {
        const s = raw.trim();
        const isNeg = /should not|negative|mid-sentence|read/i.test(s);
        return { kind: isNeg ? "negative" : "positive", expectedModel: null, text: s };
      }).filter((p) => p.text);
    } else if (scriptParam && PRESET_SCRIPTS[scriptParam]) {
      this.scriptId = scriptParam;
      this.prompts = PRESET_SCRIPTS[scriptParam].prompts.slice();
      if (!models) models = PRESET_SCRIPTS[scriptParam].models.slice();
    } else {
      this.scriptId = "";
      this.prompts = [];
    }
    this.index = -1;
    return { models, scriptId: this.scriptId, prompts: this.prompts, participant };
  }

  loadPreset(scriptId) {
    const preset = PRESET_SCRIPTS[scriptId];
    if (!preset) {
      this.scriptId = "";
      this.prompts = [];
      this.index = -1;
      return null;
    }
    this.scriptId = scriptId;
    this.prompts = preset.prompts.slice();
    this.index = -1;
    return preset;
  }

  start() {
    if (!this.prompts.length) return null;
    this.index = 0;
    return this._emitCurrent();
  }

  next() {
    if (!this.prompts.length) return null;
    if (this.activePromptId) {
      this.bus.emit("prompt.completed", { promptId: this.activePromptId, index: this.index });
    }
    this.index += 1;
    if (this.index >= this.prompts.length) {
      this.activePromptId = null;
      return null;
    }
    return this._emitCurrent();
  }

  current() {
    if (this.index < 0 || this.index >= this.prompts.length) return null;
    return { ...this.prompts[this.index], index: this.index, total: this.prompts.length };
  }

  _emitCurrent() {
    const p = this.current();
    if (!p) return null;
    const evt = this.bus.emit("prompt.shown", {
      index: p.index,
      total: p.total,
      kind: p.kind,
      expectedModel: p.expectedModel,
      text: p.text,
    });
    this.activePromptId = evt.id;
    return p;
  }
}

export class SessionStorageProcessor {
  async saveToCloud(sessionId, { wavBlob, jsonlText, summary }) {
    const uploads = [
      fetch(`/api/sessions/${encodeURIComponent(sessionId)}/events.jsonl`, {
        method: "PUT",
        headers: { "Content-Type": "application/x-ndjson" },
        body: jsonlText,
      }),
      fetch(`/api/sessions/${encodeURIComponent(sessionId)}/summary.json`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(summary, null, 2),
      }),
      fetch(`/api/sessions/${encodeURIComponent(sessionId)}/audio.wav`, {
        method: "PUT",
        headers: { "Content-Type": "audio/wav" },
        body: wavBlob,
      }),
    ];
    const results = await Promise.all(uploads);
    if (!results.every((r) => r.ok)) {
      throw new Error("Cloud session upload failed");
    }
    return {
      sessionId,
      audioUrl: `/api/sessions/${sessionId}/audio.wav`,
      eventsUrl: `/api/sessions/${sessionId}/events.jsonl`,
      summaryUrl: `/api/sessions/${sessionId}/summary.json`,
    };
  }
}
