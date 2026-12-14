import { gameWords, gameFiles } from "../lib/roster.mjs";
/**
 * True end-to-end: headless Chromium + fake microphone playing the fixtures, through the real
 * page (getUserMedia constraints, AudioContext, AudioWorklet resampler, wakeword.wasm).
 *
 *   npm run test:e2e          (needs a Chromium/Chrome binary; set CHROMIUM_PATH if not /usr/bin/chromium)
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { ROOT, readWav, resampleSinc } from "../lib/shipped-path.mjs";
import { findChromium, runBrowser } from "../lib/browser-e2e.mjs";

const FIX = path.join(ROOT, "test/fixtures");
const released = ["computer", "iterate", "jeeves", "neg_mid_sentence"];

function writeWav48k(file, float32) {
  const buf = Buffer.alloc(44 + float32.length * 2);
  buf.write("RIFF", 0); buf.writeUInt32LE(36 + float32.length * 2, 4); buf.write("WAVEfmt ", 8);
  buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22); buf.writeUInt32LE(48000, 24);
  buf.writeUInt32LE(96000, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34); buf.write("data", 36);
  buf.writeUInt32LE(float32.length * 2, 40);
  for (let i = 0; i < float32.length; i++) buf.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(float32[i] * 32767))), 44 + 2 * i);
  writeFileSync(file, buf);
}

for (const legacy of [false,true]) test("Chromium · "+(legacy?"older six-name invite":"full catalog")+" each fires once and ignores mid-sentence speech", { timeout: 120000 }, async (t) => {
  if (!findChromium()) return t.skip("no Chromium binary found (set CHROMIUM_PATH)");
  const sequence=legacy ? [...released].reverse() : released;
  const expected=sequence.filter(w=>!w.startsWith("neg_"));
  const gap = new Int16Array(16000 * 1.5);
  const parts = [new Int16Array(16000 * 2)];
  for (const name of sequence) parts.push(readWav(path.join(FIX, `${name}.wav`)).samples, gap);
  const total = parts.reduce((a, p) => a + p.length, 0);
  const seq16 = new Int16Array(total);
  let o = 0;
  for (const p of parts) { seq16.set(p, o); o += p.length; }
  const wav = path.join(mkdtempSync(path.join(tmpdir(), "ww-e2e-")), "fake-mic-48k.wav");
  t.after(() => rmSync(path.dirname(wav), { recursive: true, force: true }));
  writeWav48k(wav, resampleSinc(seq16, 16000, 48000));

  const r = await runBrowser(wav, { seconds: total / 16000 + 1.5,legacy });
  t.diagnostic(JSON.stringify(r));
  assert.deepEqual(r.errors, []);
  for (const p of r.posts) assert.match(p.path, /^\/api\/events\/[a-f0-9]{64}$/);
  // Speech and silence alone never submit a verdict.
  assert.deepEqual(r.posts.map(p=>[p.label,p.word]),expected.map(word=>["wake",word]));
  assert.deepEqual(r.packs.sort(),gameFiles);
  assert.equal(r.activeCards,gameWords.length);
  assert.equal(r.constraints.channelCount, 1);
  assert.equal(r.constraints.echoCancellation,false);
  assert.equal(r.constraints.noiseSuppression,false);
  if (!r.webAudio) {
    assert.equal(r.settings.echoCancellation, false);
    assert.equal(r.settings.noiseSuppression, false);
  } else assert.equal(r.settings.sampleRate,r.contextRate);
  assert.equal(r.stopped, true);
  assert.deepEqual(r.activations.map((a) => a.model), expected);
});
