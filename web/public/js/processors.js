import { endingWords, endings, opening } from "./phrases.js";
import { plainWords, defaultWords, spokenName, selection } from "./links.js";
import { connectMic, prepareMic, micConstraints, promptLeadSamples } from "./capture.js";

import { feedbackTypes, maxDurationMs } from "./recording.js";
import { pauseFrames } from "./turn.js";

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
    this.resetRecording();
    this.running = false;
  }

  resetRecording() {
    this.recordedChunks = [];
    this.totalSamples = 0;
  }

  async start(onStop = () => this.stop(), ready, muted = false) {
    this.muted = muted;
    this.coaching = false;
    this.drain = 0;
    this.resetRecording();
    const ctx = this.ctx = new (window.AudioContext || window.webkitAudioContext)({ latencyHint:"interactive" });
    const interrupted = () => this.ctx !== ctx || globalThis.document?.hidden;
    try {
      // Both permission and playback must originate in the tap. Wait for
      // the detector before delivering the very first recorded audio block.
      prepareMic(ctx);
      const opened = navigator.mediaDevices.getUserMedia(micConstraints).then(stream => {
        if (interrupted()) {
          stream.getTracks().forEach(t => t.stop());
          throw new Error("Recording cancelled");
        }
        if (muted) for (const track of stream.getAudioTracks()) track.enabled=false;
        return this.stream = stream;
      });
      const [stream] = await Promise.all([opened,ctx.resume?.(),ready]);
      if (interrupted()) throw new Error("Recording cancelled");
      const node = await connectMic(ctx, stream, (chunk) => {
        if (!this.running || this.muted || this.coaching || this.ctx !== ctx) return;
        // WebKit can deliver queued source audio after re-enabling a track,
        // even after the worklet and resampler have been reset. Drain real
        // frames upstream of the probe, recorder, clock and detectors.
        if (this.drain>0) { this.drain-=chunk.length; return; }
        this.append(chunk);
        if (this.durationMs() >= maxDurationMs) onStop("limit");
      }, 320, () => { if (this.ctx === ctx) onStop("interrupted"); });
      if (interrupted()) {
        node.disconnect();
        throw new Error("Recording cancelled");
      }
      this.node = node;
      if (muted) node.mute(true);
      ctx.onstatechange = () => {
        if (this.ctx === ctx && (ctx.state === "interrupted" || ctx.state === "suspended")) onStop("interrupted");
      };
      for (const track of stream.getAudioTracks()) {
        track.addEventListener("ended", () => { if (this.ctx === ctx) onStop("interrupted"); }, { once: true });
      }
      this.running = true;
    } catch (err) {
      if (this.ctx === ctx) this.stop();
      throw err;
    }
  }

  append(chunk) {
    let sq = 0;
    for (const sample of chunk) sq += (sample / 32768) ** 2;
    const rms=Math.sqrt(sq/chunk.length);
    // Mic check is a level probe. Never put these samples on the recording
    // clock, the event bus or a replay path.
    if (this.monitor) return this.monitor(rms);
    this.recordedChunks.push(chunk);
    this.totalSamples += chunk.length;
    this.bus.emit("audio.chunk", {
      tMs: this.durationMs(),rms,samples16k:chunk,
    });
  }

  mute(value) { this.setGate(value,this.coaching); }
  guide(value) { this.setGate(this.muted,value); }

  // Ending a voice hint must never undo a manual mute. Stop the physical
  // input and the worklet, then drain queued samples before either resumes.
  setGate(muted,coaching) {
    if (!this.running) return;
    const previous=this.muted || this.coaching;
    this.muted=muted;
    this.coaching=coaching;
    const closed=muted || coaching;
    if (closed===previous) return;
    this.drain=closed ? 0 : promptLeadSamples;
    this.node.mute(closed);
    for (const track of this.stream.getAudioTracks()) track.enabled=!closed;
  }

  stop() {
    this.running = false;
    this.monitor = null;
    if (this.node) { try { this.node.disconnect(); } catch (e) {} this.node = null; }
    if (this.stream) { this.stream.getTracks().forEach((t) => t.stop()); this.stream = null; }
    if (this.ctx) { this.ctx.onstatechange = null; try { this.ctx.close(); } catch (e) {} this.ctx = null; }
  }

  exportWavBlob() {
    return encodeWav16k(this.recordedChunks, 16000);
  }

  durationMs() {
    return Math.round((this.totalSamples / 16000) * 1000);
  }
}

export class WakeWordWasmProcessor {
  constructor(bus, wasmModule, promptId = () => null) {
    this.promptId = promptId;
    this.bus = bus;
    this.ww = wasmModule;
    this.models = [];
    this.pcmPtr = this.ww._malloc(1600 * 2);
    this.countdownMs = 8000;
    this._unsub = this.bus.on("audio.chunk", (evt) => this._onAudio(evt));
  }

  loadBundle(u8, independent=false) {
    const ptr = this.ww._malloc(u8.length);
    this.ww.HEAPU8.set(u8, ptr);
    const count = this.ww._ww_load_bundle(ptr, u8.length);
    this.ww._free(ptr);
    if (!count) throw new Error("Invalid wake-word bundle");
    if (independent) this.ww._ww_set_independent(1);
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
    if (chunk.length > 1600) throw new RangeError("PCM chunk too large");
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
          promptId: this.promptId(),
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
    this.enabled = false;
    this.requests = new Set();
    this.inSpeech = false;
    this.preRoll = [];
    this.speechChunks = [];
    this.startMs = 0;
    this.silenceChunks = 0;
    this.lastTranscript = "";
    this.bus.on("audio.chunk", (evt) => this._onAudio(evt));
  }

  reset() {
    for (const controller of this.requests) controller.abort();
    this.requests.clear();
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
      if (this.preRoll.length > 15) this.preRoll.shift(); // ~300 ms pre-roll
      if (isVoice) {
        this.inSpeech = true;
        this.speechChunks = [...this.preRoll];
        this.startMs = Math.max(0, evt.tMs - this.preRoll.length * 20);
        this.preRoll = [];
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
      if (this.silenceChunks >= 33 || durChunks >= 324) {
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
    if (this.requests.size >= 3) return;
    const controller = new AbortController();
    this.requests.add(controller);
    try {
      const wav = encodeWav16k(chunks, 16000);
      const fd = new FormData();
      fd.append("file", wav, "utterance.wav");
      const res = await fetch("/api/transcribe", { method: "POST", signal: controller.signal, body: fd });
      if (!res.ok) return;
      const data = await res.json();
      const text = (data.text || "").trim().slice(0, 500);
      if (text && this.enabled && !controller.signal.aborted) {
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
      this.requests.delete(controller);
    }
  }
}

/** The game waits for an explicit verdict. Only free listening expires unanswered activations. */
export class FeedbackStateMachine {
  constructor(bus, getContext, { eachWake = false } = {}) {
    this.bus = bus;
    this.getContext = getContext;
    this.eachWake = eachWake;
    this.pending = new Map();
    this.reset();
    bus.on("detector.activated", (evt) => this._onActivated(evt));
    bus.on("audio.chunk", (evt) => {
      // Free listening counts captured milliseconds, so Mute also pauses
      // the time available to rate a detection.
      const guided = Boolean(this.getContext().promptId);
      if (this.eachWake && this.pending.size && !guided) {
        for (const [id,{evt:wake}] of this.pending) {
          if (evt.tMs-wake.tMs >= (wake.countdownMs || 8000)) this.expire(id,wake);
        }
      }
      this.floor += (evt.rms - this.floor) * (evt.rms < this.floor ? .16 : .003);
      if (evt.rms > Math.max(.003, this.floor * 2.4)) {
        // A 200 ms break can be shorter at the mic if a consonant rings
        // out. Keep the first restart after a spoken lead. A later pause
        // after the name must never move the crop past the name itself.
        if (this.twoSentences && this.secondVoice === null && this.lastVoice !== null &&
            this.lastVoice-this.firstVoice >= 300 && evt.tMs-this.lastVoice >= 180)
          this.secondVoice = evt.tMs;
        // Long silences start a new take, even if it repeats the line.
        if (this.lastVoice === null || evt.tMs - this.lastVoice > (guided ? pauseFrames * 20 : 800)) {
          this.clearVoice();
          this.firstVoice = evt.tMs;
          if (this.secondVoice !== null) this.secondVoice = evt.tMs;
        }
        this.lastVoice = evt.tMs;
      }
      // Keep only rising levels, never another copy of the audio. A 1%
      // increase bounds the list even if the mic is left open for minutes.
      if (guided && this.firstVoice !== null && !this.hadActivation) {
        this.level += .25 * (evt.rms - this.level);
        if (this.level > (this.highs.at(-1)?.level || 0) * 1.01) {
          this.highs.push({ t:evt.tMs, level:this.level });
          if (this.twoSentences) {
            // A fan can look like a whole first sentence before speech
            // begins. Recheck that start when a louder syllable arrives.
            const start=this.speechStart();
            if (start-this.firstVoice>=300) {
              this.firstVoice=start;
              if (this.secondVoice!==null && this.secondVoice-start<300) this.secondVoice=null;
            }
          }
        }
      }
    });
    bus.on("prompt.shown", evt => this.nextPrompt(evt));
  }

  reset() {
    this.nextPrompt();
    this.floor = .002;
    this.stats = { tp: 0, fp: 0, fn: 0, tn: 0 };
  }

  nextPrompt(prompt) {
    this.twoSentences = Boolean(prompt?.phraseId && opening(prompt.text));
    this.secondVoice = null;
    for (const { timer } of this.pending.values()) clearTimeout(timer);
    this.pending.clear();
    this.clearVoice();
    this.hadActivation = false;
    this.lastActivation = null;
    this.ratedQuiet = false;
  }

  _onActivated(evt) {
    this.hadActivation = true;
    this.lastActivation = evt.tMs;
    const key = this.eachWake ? evt.id : evt.model;
    clearTimeout(this.pending.get(key)?.timer);
    // A prompt already has an explicit boundary. Reading the contribution
    // dialog or pausing to think must not discard the answer.
    const timer = evt.promptId || this.eachWake ? null : setTimeout(() => this.expire(key,evt),evt.countdownMs || 8000);
    this.pending.set(key, { evt, timer });
  }

  expire(key,evt) {
    if (this.pending.get(key)?.evt !== evt) return;
    this.pending.delete(key);
    this.bus.emit("ui.expired", { model: evt.model, activationEventId: evt.id });
  }

  wakes() {
    return Array.from(this.pending.values(), entry => entry.evt);
  }

  clearVoice() {
    this.firstVoice = this.lastVoice = null;
    this.highs = [];
    this.level = 0;
  }

  speechStart() {
    const target = Math.min(.03, this.highs.at(-1).level / 2);
    return this.highs.find(point => point.level >= target).t;
  }

  // Allow 200 ms before speech and 400 ms after it in the 2.5 s clip.
  // For longer lines start 800 ms before the first strong syllable. Cap
  // the level so a louder command is less likely to obscure the name.
  promptAnchor() {
    if (!this.highs.length || this.lastVoice - this.firstVoice <= 1900) return this.lastVoice;
    return Math.min(this.lastVoice, Math.max(this.firstVoice + 1550, this.speechStart() + 1300));
  }

  hasVoice() {
    return this.lastVoice !== null && (Boolean(this.getContext().promptId) || this.bus.nowMs()-this.lastVoice<=8000);
  }

  // Only a visual cue. A pause never casts a vote. Allow a beat for a
  // comma in the second sentence and longer between the two sentences.
  readyToRate() {
    if (!this.hasVoice()) return false;
    const beforeSecond=this.twoSentences && this.secondVoice===null;
    const now=this.bus.nowMs();
    const quiet=now-Math.max(this.lastVoice,this.lastActivation ?? 0);
    return quiet>=(beforeSecond ? 1800 : this.twoSentences ? 800 : 640) ||
      now-(this.secondVoice ?? this.firstVoice)>=(beforeSecond ? 5200 : 3500);
  }

  rate(model, label, perWord=false, activationId, method) {
    if (!["tp", "fp", "fn", "tn"].includes(label)) return false;
    const key = this.eachWake ? activationId : model;
    const pending = this.pending.get(key);
    let activation = null;
    let anchor;
    if (label === "tp" || label === "fp") {
      if (!pending || pending.evt.model !== model) return false;
      clearTimeout(pending.timer);
      this.pending.delete(key);
      activation = pending.evt;
      anchor = activation.tMs;
    } else {
      if (this.wakes().some(e => e.model === model) || (!this.hasVoice() && !(perWord && this.hadActivation))) return false;
      if (label === "tn" && !perWord) {
        if (this.hadActivation || this.ratedQuiet) return false;
        this.ratedQuiet = true;
      }
      // Include the beginning of longer commands instead of a tail such as "minutes".
      if (!this.hasVoice()) anchor = this.lastActivation;
      // The name can come last in a contrast. Allow up to 2.2 s after
      // the restart and keep 300 ms of lead-in within the same 2.5 s cap.
      else if (this.twoSentences) anchor = Math.min(this.lastVoice, (this.secondVoice ?? this.firstVoice + 850) + 1800);
      else if (method === "automatic") anchor = this.promptAnchor();
      else anchor = Math.min(this.lastVoice, this.firstVoice + 1550);
    }
    this.stats[label]++;
    this.bus.emit(feedbackTypes[label], {
      ...(method ? {method} : {}),
      anchorMs: anchor, model, promptId: activation ? activation.promptId : this.getContext().promptId,
      activationEventId: activation?.id ?? null,
    });
    return true;
  }
}


const command = (model, text) => ({ kind: "positive", expectedModel: model, text });
const nearMiss = (model, text) => ({ kind: "negative", expectedModel: model, text });
export const PRESET_SCRIPTS = {
  "full-suite": {
    title: "Commands and near misses",
    models: defaultWords,
    prompts: [
      command("computer", "Computer, turn on the lights."),
      command("iterate", "Iterate, set a timer for five minutes."),
      command("jeeves", "Jeeves, dim the lights."),
      command("computer", "Computer, what time is it?"),
      command("iterate", "Iterate, play some music."),
      command("jeeves", "Jeeves, what’s on my calendar?"),
      nearMiss("iterate", "We should iterate on this design by Friday."),
      nearMiss("jeeves", "Pass the cheese."),
      nearMiss("computer", "A commuter missed the bus."),
    ],
  },
  "british-t": {
    title: "“Iterate” · clear T and a quick tap",
    models: ["iterate"],
    prompts: [
      command("iterate", 'In your normal accent: "Iterate."'),
      command("iterate", 'Without pausing: "Iterate, turn on the lights."'),
      command("iterate", 'Say briskly: "Iterate, set a timer for five minutes."'),
      nearMiss("iterate", "We need to iterate on this design before Friday."),
      nearMiss("iterate", "The team iterates quickly."),
      command("iterate", 'From a little further away: "Iterate."'),
      command("iterate", 'Say quietly: "Iterate, stop."'),
    ],
  },
  endings: {
    title: "“Iterate” · similar endings",
    models: endingWords,
    linkOnly: true,
    prompts: endings.map(({word:expectedModel,kind,text})=>({expectedModel,kind,text})),
  },
  "computer": {
    title: "“Computer” · near and far",
    models: ["computer"],
    prompts: [
      command("computer", "Computer."),
      command("computer", "Computer, play my playlist."),
      nearMiss("computer", "I left the computer downstairs."),
      nearMiss("computer", "A commuter missed the bus."),
      command("computer", 'From a little further away: "Computer, turn off the lights."'),
      command("computer", 'Say softly: "Computer."'),
    ],
  },
  "jeeves": {
    title: "“Jeeves” · names and soundalikes",
    models: ["jeeves"],
    prompts: [
      command("jeeves", "Jeeves."),
      command("jeeves", "Jeeves, what time is it?"),
      nearMiss("jeeves", "We should ask Jeeves about that."),
      nearMiss("jeeves", "Pass the cheese."),
      command("jeeves", 'Say briskly: "Jeeves, start a timer for five minutes."'),
      command("jeeves", 'From a little further away: "Jeeves."'),
    ],
  },
};

PRESET_SCRIPTS.words = {
  title: "Wake words only",
  models: defaultWords,
  prompts: defaultWords.map(m => command(m, spokenName(m) + ".")),
};
PRESET_SCRIPTS.commands = {
  title: "Commands only",
  models: defaultWords,
  prompts: PRESET_SCRIPTS["full-suite"].prompts.filter(p => p.kind === "positive"),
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
    let { models, unknown } = selection(sp);
    const scriptParam = sp.get("script");
    const promptsParam = sp.get("prompts");
    const participant = (sp.get("name") || "").trim().slice(0, 48);

    if (promptsParam) {
      this.scriptId = "custom";
      this.prompts = promptsParam.split("|").slice(0, 40).map((raw) => {
        const s = raw.trim().slice(0, 200);
        const isNeg = /^(?:read|negative|mid-sentence)\b|\bshould not trigger\b/i.test(s);
        return { kind: isNeg ? "negative" : "positive", expectedModel: null, text: s };
      }).filter((p) => p.text);
    } else if (scriptParam && Object.hasOwn(PRESET_SCRIPTS, scriptParam)) {
      this.scriptId = scriptParam;
      const preset = PRESET_SCRIPTS[scriptParam];
      models ??= preset.models.slice();
      this.prompts = preset.prompts.filter(p => models.includes(p.expectedModel));
      if (models.length && !this.prompts.length) {
        this.scriptId = "words";
        this.prompts = PRESET_SCRIPTS.words.prompts.filter(p => models.includes(p.expectedModel));
      }
    } else {
      this.scriptId = "";
      this.prompts = [];
    }
    this.index = -1;
    return { models, unknown, scriptId: this.scriptId, prompts: this.prompts, participant };
  }

  loadPreset(scriptId) {
    const preset = PRESET_SCRIPTS[scriptId];
    if (!Object.hasOwn(PRESET_SCRIPTS, scriptId)) {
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
    this.index = -1;
    this.activePromptId = null;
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
