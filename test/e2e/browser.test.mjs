/**
 * True end-to-end: headless Chromium + fake microphone playing the fixtures, through the real
 * page (getUserMedia constraints, AudioContext, ScriptProcessorNode resampler, wakeword.wasm).
 *
 *   npm run test:e2e          (needs a Chromium/Chrome binary; set CHROMIUM_PATH if not /usr/bin/chromium)
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { ROOT, readWav, resampleSinc } from "../lib/shipped-path.mjs";
import { findChromium, runBrowser } from "../lib/browser-e2e.mjs";

const FIX = path.join(ROOT, "test/fixtures");
const SEQUENCE = ["iterate", "ok_iterate", "jeeves", "neg_mid_sentence", "ok_jeeves", "ok_tldraw"];
const EXPECTED = SEQUENCE.filter((n) => !n.startsWith("neg_")).sort();

function writeWav48k(file, float32) {
  const buf = Buffer.alloc(44 + float32.length * 2);
  buf.write("RIFF", 0); buf.writeUInt32LE(36 + float32.length * 2, 4); buf.write("WAVEfmt ", 8);
  buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22); buf.writeUInt32LE(48000, 24);
  buf.writeUInt32LE(96000, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34); buf.write("data", 36);
  buf.writeUInt32LE(float32.length * 2, 40);
  for (let i = 0; i < float32.length; i++) buf.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(float32[i] * 32767))), 44 + 2 * i);
  writeFileSync(file, buf);
}

test("Chromium fake-mic session triggers each wake word once and nothing on the mid-sentence negative", { timeout: 120000 }, async (t) => {
  if (!findChromium()) return t.skip("no Chromium binary found (set CHROMIUM_PATH)");
  const gap = new Int16Array(16000 * 1.5);
  const parts = [new Int16Array(16000 * 2)];
  for (const name of SEQUENCE) parts.push(readWav(path.join(FIX, `${name}.wav`)).samples, gap);
  const total = parts.reduce((a, p) => a + p.length, 0);
  const seq16 = new Int16Array(total);
  let o = 0;
  for (const p of parts) { seq16.set(p, o); o += p.length; }
  const wav = path.join(mkdtempSync(path.join(tmpdir(), "ww-e2e-")), "fake-mic-48k.wav");
  writeWav48k(wav, resampleSinc(seq16, 16000, 48000));

  const r = await runBrowser(wav, { seconds: total / 16000 + 1.5 });
  const got = r.activations.map((a) => a.model).sort();
  const scores = Object.entries(r.peaks).map(([m, p]) => `${m}=${p.peakSmooth.toFixed(3)}/${p.threshold.toFixed(3)}`).join(" ");
  t.diagnostic(`AudioContext ${r.contextRate} Hz; track ${JSON.stringify(r.settings)}`);
  t.diagnostic(`activations ${JSON.stringify(r.activations)}; peaks ${scores}`);
  assert.equal(r.settings.echoCancellation, false);
  assert.equal(r.settings.noiseSuppression, false);
  assert.deepEqual(got, EXPECTED, scores);
});
