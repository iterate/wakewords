/**
 * Proves real WAVs trigger the shipped wake-word models through the shipped browser code:
 * web/public/wakeword.js + wakeword.wasm, events.js EventBus, and processors.js
 * (WakeWordWasmProcessor, plus AudioCaptureProcessor's resampler fed at 48 and 44.1 kHz).
 *
 *   npm test
 */
import { test, describe, before } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { ROOT, loadWasmModule, loadProcessors, readWav, readPack, scoreShipped } from "./lib/shipped-path.mjs";

const FIX = path.join(ROOT, "test/fixtures");
const MODELS = ["iterate", "ok_iterate", "jeeves", "ok_jeeves", "ok_tldraw"];
const POSITIVES = MODELS.map((m) => ({ file: `${m}.wav`, expect: m }));
const NEGATIVES = ["neg_mid_sentence.wav"];
const PATHS = [
  { name: "WakeWordWasmProcessor (16 kHz audio.chunk)", opts: { mode: "direct" } },
  { name: "AudioCaptureProcessor @48 kHz -> WakeWordWasmProcessor", opts: { mode: "capture", micRate: 48000 } },
  { name: "AudioCaptureProcessor @44.1 kHz -> WakeWordWasmProcessor", opts: { mode: "capture", micRate: 44100 } },
];

let wasm, mods;
before(async () => {
  wasm = await loadWasmModule();
  mods = await loadProcessors();
});

const fired = (res) => Object.entries(res.models).filter(([, m]) => m.triggers.length).map(([n]) => n);
const describeScores = (res) => Object.entries(res.models).map(([n, m]) => `${n}=${m.peakSmooth.toFixed(3)}/${m.threshold.toFixed(3)}`).join(" ");

test("shipped pack loads all five models with their pack thresholds", () => {
  const { EventBus, WakeWordWasmProcessor } = mods;
  const ww = new WakeWordWasmProcessor(new EventBus(), wasm);
  const models = ww.loadBundle(readPack("iterate-pack.ikww"));
  assert.deepEqual(models.map((m) => m.name), MODELS);
  for (const m of models) assert.ok(m.threshold > 0.3 && m.threshold < 0.95, `${m.name} threshold ${m.threshold}`);
  ww._unsub();
});

for (const p of PATHS) {
  describe(p.name, () => {
    for (const { file, expect } of POSITIVES) {
      test(`${file} triggers ${expect} and nothing else`, async () => {
        const { samples } = readWav(path.join(FIX, file));
        const res = await scoreShipped(samples, { ...p.opts, wasm, mods });
        assert.deepEqual(fired(res), [expect], describeScores(res));
        assert.equal(res.models[expect].triggers.length, 1, `exactly one activation (800 ms refractory): ${describeScores(res)}`);
      });
    }
    for (const file of NEGATIVES) {
      test(`${file} triggers nothing`, async () => {
        const { samples } = readWav(path.join(FIX, file));
        const res = await scoreShipped(samples, { ...p.opts, wasm, mods });
        assert.deepEqual(fired(res), [], describeScores(res));
      });
    }
  });
}

test("capture path requests the same getUserMedia constraints and records exactly what the detector saw", async () => {
  const { samples } = readWav(path.join(FIX, "ok_iterate.wav"));
  const res = await scoreShipped(samples, { mode: "capture", micRate: 48000, wasm, mods });
  assert.deepEqual(res.captured.constraints, {
    audio: { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: true },
  });
  const n = res.captured.chunks.reduce((a, c) => a + c.length, 0);
  assert.ok(Math.abs(n - samples.length) < 2 * 960, `captured ${n} samples for ${samples.length} input samples`);
});

test("10 s of room-like background noise triggers nothing", async () => {
  // Seeded brown (HVAC rumble) + white noise, about -36 dBFS RMS, deterministic.
  let s = 12345;
  const rnd = () => ((s = (s * 1103515245 + 12345) >>> 0) / 2 ** 32) * 2 - 1;
  const out = new Int16Array(16000 * 10);
  let brown = 0;
  for (let i = 0; i < out.length; i++) {
    brown = 0.98 * brown + 0.02 * rnd();
    out[i] = Math.round((brown * 0.25 + rnd() * 0.01) * 32767);
  }
  const res = await scoreShipped(out, { mode: "direct", wasm, mods });
  assert.deepEqual(fired(res), [], describeScores(res));
});

test("forced WASM heap growth does not change detection (no stale HEAP16/HEAPU8 views)", async () => {
  const { samples } = readWav(path.join(FIX, "ok_tldraw.wav"));
  const before = await scoreShipped(samples, { mode: "direct", wasm, mods });
  const sizeBefore = wasm.HEAPU8.length;
  const big = wasm._malloc(32 * 1024 * 1024); // INITIAL_MEMORY is 4 MiB, so this must grow memory
  assert.ok(big !== 0 && wasm.HEAPU8.length > sizeBefore, "heap grew");
  const after = await scoreShipped(samples, { mode: "direct", wasm, mods });
  wasm._free(big);
  for (const m of MODELS) assert.equal(after.models[m].peakSmooth, before.models[m].peakSmooth, m);
  assert.deepEqual(fired(after), ["ok_tldraw"]);
});

function compileNative() {
  try {
    const dir = mkdtempSync(path.join(tmpdir(), "ww-native-"));
    const bin = path.join(dir, "ww_native");
    const rt = path.join(ROOT, "runtime");
    execFileSync("cc", ["-O2", "-std=c99", `-I${rt}`, path.join(ROOT, "test/native_harness.c"),
      ...["wasm_bridge.c", "wake_word_dsp.c", "wake_word_tcn.c", "wake_word_bundle.c"].map((f) => path.join(rt, f)), "-lm", "-o", bin], { stdio: "pipe" });
    return bin;
  } catch {
    return null;
  }
}

test("native C99 build and wakeword.wasm agree on every fixture", async (t) => {
  const bin = compileNative();
  if (!bin) return t.skip("no C compiler available");
  for (const file of [...POSITIVES.map((p) => p.file), ...NEGATIVES]) {
    const wav = path.join(FIX, file);
    const native = JSON.parse(execFileSync(bin, [path.join(ROOT, "web/public/packs/iterate-pack.ikww"), wav, "--json"]).toString());
    const { samples } = readWav(wav);
    const res = await scoreShipped(samples, { mode: "direct", wasm, mods });
    for (const m of native.models) {
      assert.ok(Math.abs(m.peak_smooth - res.models[m.name].peakSmooth) < 1e-3, `${file} ${m.name}: native ${m.peak_smooth} vs wasm ${res.models[m.name].peakSmooth}`);
      assert.equal(m.triggers.length, res.models[m.name].triggers.length, `${file} ${m.name} trigger count`);
    }
  }
});
