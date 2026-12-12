/**
 * Runs audio through the exact shipped browser path in Node:
 *   web/public/wakeword.js + wakeword.wasm   (Emscripten module, loaded unmodified)
 *   web/public/js/events.js                  (EventBus)
 *   web/public/js/processors.js              (AudioCaptureProcessor resampler + WakeWordWasmProcessor)
 * Only the browser surface that Node lacks is faked: getUserMedia, AudioContext,
 * MediaStreamSource and ScriptProcessorNode. The fake ScriptProcessorNode hands the
 * real AudioCaptureProcessor.onaudioprocess handler blocks of Float32 samples at the
 * AudioContext rate, exactly like Chrome does.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import vm from "node:vm";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const PUBLIC = path.join(ROOT, "web/public");

export async function loadWasmModule() {
  const src = readFileSync(path.join(PUBLIC, "wakeword.js"), "utf8");
  const ctx = vm.createContext({ console, URL, fetch, setTimeout, clearTimeout, WebAssembly, TextDecoder, globalThis: undefined });
  ctx.globalThis = ctx;
  vm.runInContext(src, ctx, { filename: "wakeword.js" });
  const wasmBytes = readFileSync(path.join(PUBLIC, "wakeword.wasm"));
  return ctx.createWakeWordModule({
    instantiateWasm(imports, done) {
      WebAssembly.instantiate(wasmBytes, imports).then(({ instance }) => done(instance));
      return {};
    },
  });
}

export async function loadProcessors() {
  const events = await import(pathToFileURL(path.join(PUBLIC, "js/events.js")).href);
  const processors = await import(pathToFileURL(path.join(PUBLIC, "js/processors.js")).href);
  return { ...events, ...processors };
}

export function readPack(name = "iterate-pack.ikww") {
  return new Uint8Array(readFileSync(path.join(PUBLIC, "packs", name)));
}

/** Minimal PCM16 mono WAV reader. Returns { sampleRate, samples: Int16Array }. */
export function readWav(file) {
  const buf = readFileSync(file);
  if (buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WAVE") throw new Error(`${file}: not a WAV`);
  let off = 12, fmt = null;
  while (off + 8 <= buf.length) {
    const id = buf.toString("ascii", off, off + 4);
    const size = buf.readUInt32LE(off + 4);
    if (id === "fmt ") {
      fmt = { format: buf.readUInt16LE(off + 8), channels: buf.readUInt16LE(off + 10), sampleRate: buf.readUInt32LE(off + 12), bits: buf.readUInt16LE(off + 22) };
    } else if (id === "data") {
      if (!fmt || fmt.format !== 1 || fmt.channels !== 1 || fmt.bits !== 16) throw new Error(`${file}: need PCM16 mono`);
      const n = Math.min(size, buf.length - off - 8) >> 1;
      const samples = new Int16Array(n);
      for (let i = 0; i < n; i++) samples[i] = buf.readInt16LE(off + 8 + 2 * i);
      return { sampleRate: fmt.sampleRate, samples };
    }
    off += 8 + size + (size & 1);
  }
  throw new Error(`${file}: no data chunk`);
}

/** Installs fake getUserMedia/AudioContext globals; returns a handle to pump audio. */
export function installFakeWebAudio({ sampleRate = 48000 } = {}) {
  const state = { node: null, constraints: null, sampleRate };
  class FakeScriptProcessor {
    constructor(bufferSize) { this.bufferSize = bufferSize; this.onaudioprocess = null; }
    connect() {}
    disconnect() {}
  }
  class FakeAudioContext {
    constructor() { this.sampleRate = sampleRate; this.destination = {}; }
    createMediaStreamSource() { return { connect() {} }; }
    createScriptProcessor(bufferSize) { state.node = new FakeScriptProcessor(bufferSize); return state.node; }
    close() {}
  }
  globalThis.window = globalThis;
  globalThis.AudioContext = FakeAudioContext;
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: {
      mediaDevices: {
        async getUserMedia(constraints) {
          state.constraints = constraints;
          const tracks = [{ stop() {}, addEventListener() {}, readyState: "live", muted: false }];
          return { getTracks: () => tracks, getAudioTracks: () => tracks };
        },
      },
    },
  });
  /** Feed Float32 mic samples (at the AudioContext rate) in ScriptProcessor-sized blocks. */
  state.pump = (float32) => {
    const bs = state.node.bufferSize;
    for (let off = 0; off + bs <= float32.length; off += bs) {
      const block = float32.subarray(off, off + bs);
      state.node.onaudioprocess({ inputBuffer: { getChannelData: () => block } });
    }
  };
  return state;
}

/** Band-limited (windowed-sinc) resampler used to synthesise a "microphone" stream at 44.1/48 kHz. */
export function resampleSinc(int16, fromRate, toRate) {
  const ratio = toRate / fromRate;
  const outLen = Math.floor(int16.length * ratio);
  const out = new Float32Array(outLen);
  const cutoff = Math.min(1, ratio) * 0.95;
  const half = 32;
  for (let i = 0; i < outLen; i++) {
    const t = i / ratio;
    const c = Math.floor(t);
    let acc = 0, wsum = 0;
    for (let k = c - half + 1; k <= c + half; k++) {
      if (k < 0 || k >= int16.length) continue;
      const x = t - k;
      const sinc = x === 0 ? 1 : Math.sin(Math.PI * cutoff * x) / (Math.PI * cutoff * x);
      const w = 0.5 * (1 + Math.cos((Math.PI * x) / half));
      acc += (int16[k] / 32768) * sinc * w * cutoff;
      wsum += sinc * w * cutoff;
    }
    out[i] = acc;
  }
  return out;
}

/**
 * Score a clip through the shipped path.
 * mode "direct": 16 kHz PCM16 straight into WakeWordWasmProcessor as 320-sample audio.chunk events
 *                (what AudioCaptureProcessor emits; equals what is in the recorded WAV).
 * mode "capture": clip upsampled to `micRate` (or `micSamples`, Float32 already at `micRate`), pumped
 *                 through the real AudioCaptureProcessor resampler (ScriptProcessor 512 blocks),
 *                 which then emits audio.chunk.
 */
export async function scoreShipped(samples16k, { mode = "direct", micRate = 48000, micSamples = null, pack = "iterate-pack.ikww", wasm, mods } = {}) {
  mods ??= await loadProcessors();
  wasm ??= await loadWasmModule();
  const { EventBus, WakeWordWasmProcessor, AudioCaptureProcessor } = mods;
  const bus = new EventBus();
  const ww = new WakeWordWasmProcessor(bus, wasm);
  ww.loadBundle(readPack(pack));
  ww.reset();
  const peaks = Object.fromEntries(ww.models.map((m) => [m.name, { threshold: m.threshold, peakProb: 0, peakSmooth: 0, peakMs: 0, triggers: [] }]));
  bus.on("detector.frame", (e) => {
    const p = peaks[e.model];
    if (e.prob > p.peakProb) p.peakProb = e.prob;
    if (e.smooth > p.peakSmooth) { p.peakSmooth = e.smooth; p.peakMs = e.tMs; }
  });
  bus.on("detector.activated", (e) => peaks[e.model].triggers.push(e.tMs));
  let captured = null;
  if (mode === "direct") {
    let total = 0;
    for (let off = 0; off + 320 <= samples16k.length; off += 320) {
      const chunk = samples16k.slice(off, off + 320);
      total += chunk.length;
      bus.emit("audio.chunk", { tMs: Math.round((total / 16000) * 1000), rms: 0, samples16k: chunk });
    }
  } else {
    const fake = installFakeWebAudio({ sampleRate: micRate });
    const cap = new AudioCaptureProcessor(bus);
    await cap.start();
    fake.pump(micSamples ?? resampleSinc(samples16k, 16000, micRate));
    cap.stop();
    captured = { constraints: fake.constraints, chunks: cap.recordedChunks };
  }
  ww._unsub?.();
  return { models: peaks, captured };
}
