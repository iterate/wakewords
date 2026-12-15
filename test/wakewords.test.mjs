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
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { ROOT, loadWasmModule, loadProcessors, readWav, readPack, scoreShipped } from "./lib/shipped-path.mjs";

const FIX = path.join(ROOT, "test/fixtures");
const manifest=JSON.parse(new TextDecoder().decode(readPack("index.json")));
const catalogHead=name=>({name,bytes:readPack(manifest.packs.find(p=>p.id===name).filename)});
const MODELS = ["computer", "ok_computer", "iterate", "ok_iterate", "jeeves", "ok_jeeves"];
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

test("shipped pack loads all six models with their pack thresholds", () => {
  const { EventBus, WakeWordWasmProcessor } = mods;
  const ww = new WakeWordWasmProcessor(new EventBus(), wasm);
  const models = ww.loadBundle(readPack("iterate-pack.ikww"));
  assert.deepEqual(models.map((m) => m.name), MODELS);
  for (const m of models) assert.ok(m.threshold > 0.3 && m.threshold < 1.0, `${m.name} threshold ${m.threshold}`);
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
  assert.ok(res.captured.chunks.every(c => c.length === 320));
  assert.ok(Math.abs(n - samples.length) < 2 * 320, `captured ${n} samples for ${samples.length} input samples`);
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
  const { samples } = readWav(path.join(FIX, "iterate.wav"));
  const before = await scoreShipped(samples, { mode: "direct", wasm, mods });
  const sizeBefore = wasm.HEAPU8.length;
  const big = wasm._malloc(32 * 1024 * 1024); // INITIAL_MEMORY is 4 MiB, so this must grow memory
  assert.ok(big !== 0 && wasm.HEAPU8.length > sizeBefore, "heap grew");
  const after = await scoreShipped(samples, { mode: "direct", wasm, mods });
  wasm._free(big);
  for (const m of MODELS) assert.equal(after.models[m].peakSmooth, before.models[m].peakSmooth, m);
  assert.deepEqual(fired(after), ["iterate"]);
});

function compileNative(t) {
  try {
    const dir = mkdtempSync(path.join(tmpdir(), "ww-native-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const bin = path.join(dir, "ww_native");
    const rt = path.join(ROOT, "runtime");
    execFileSync("cc", ["-O2", "-std=c99", "-ffp-contract=off", `-I${rt}`, path.join(ROOT, "test/native_harness.c"),
      ...["wasm_bridge.c", "wake_word_net.c", "wake_word_dsp.c", "wake_word_tcn.c", "wake_word_bundle.c"].map((f) => path.join(rt, f)), "-lm", "-o", bin], { stdio: "pipe" });
    return bin;
  } catch (err) {
    if (err.code !== "ENOENT") throw err;
    return null;
  }
}

test("native C99 build and wakeword.wasm agree on every fixture", async (t) => {
  const bin = compileNative(t);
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

test("legacy standalone still detects OK tldraw, including after a rejected reload", async () => {
  const { EventBus, WakeWordWasmProcessor } = mods;
  const detector = new WakeWordWasmProcessor(new EventBus(), wasm);
  assert.equal(detector.loadBundle(readPack("ok_tldraw.ikww"))[0].name, "ok_tldraw");
  const pack = readPack();
  pack[1000] ^= 1;
  assert.throws(() => detector.loadBundle(pack), /Invalid/);
  assert.equal(wasm._ww_model_count(), 1);
  assert.equal(wasm.UTF8ToString(wasm._ww_model_name(0)), "ok_tldraw");
  const samples = readWav(path.join(FIX, "ok_tldraw.wav")).samples;
  let hits = 0;
  detector.bus.on("detector.activated", () => hits++);
  for (let i = 0; i + 320 <= samples.length; i += 320) {
    detector.bus.emit("audio.chunk", { tMs: (i + 320) / 16, samples16k: samples.slice(i, i + 320) });
  }
  assert.equal(hits, 1);
  detector._unsub();
});

test("no drift across arbitrary microphone callback boundaries, exact signed clipping at 16 kHz", async () => {
  const { PCM16Stream } = await import("../web/public/js/capture.js");
  for (const rate of [8000, 16000, 32000, 44100, 48000, 96000]) {
    const signal = Float32Array.from({ length: rate * 2 }, (_, i) => 0.3 * Math.sin(2 * Math.PI * i * 690 / rate));
    const capture = (block) => {
      const result = [];
      const stream = new PCM16Stream(rate, (chunk) => result.push(...chunk));
      for (let i = 0; i < signal.length; i += block) stream.push(signal.subarray(i, i + block));
      assert.equal(result.length, 32000);
      return result;
    };
    assert.deepEqual(capture(128), capture(2048));
    assert.deepEqual(capture(361), capture(signal.length));
  }
  let actual;
  new PCM16Stream(16000, (out) => { actual = [...out]; }, 7).push([-2,-1,-0.5,0,0.5,1,2]);
  assert.deepEqual(actual, [-32768,-32768,-16384,0,16384,32767,32767]);
});

test("the microphone anti-alias filter suppresses a 12 kHz tone without muting speech frequencies", async () => {
  const { PCM16Stream } = await import("../web/public/js/capture.js");
  for (const rate of [44100, 48000]) {
    const rms = (hz) => {
      const result = [];
      const stream = new PCM16Stream(rate, (chunk) => result.push(...chunk));
      stream.push(Float32Array.from({ length: rate }, (_, i) => Math.sin(2 * Math.PI * i * hz / rate)));
      return Math.sqrt(result.slice(320).reduce((s, v) => s + (v / 32768) ** 2, 0) / (result.length - 320));
    };
    assert.ok(rms(1000) > .69);
    assert.ok(rms(12000) < .002);
  }
});

test("catalog checksums, names, routes and thresholds match the actual binaries", async () => {
  const { readFileSync } = await import("node:fs");
  const { createHash } = await import("node:crypto");
  const { crc32Bytes, assemble } = await import("../web/public/js/bundle.js");
  const catalog = JSON.parse(new TextDecoder().decode(readPack("index.json")));
  const detector = new mods.WakeWordWasmProcessor(new mods.EventBus(), wasm);
  assert.deepEqual(JSON.parse(readFileSync(path.join(ROOT, "packs/index.json"))), catalog);
  for (const {name,legacy} of catalog.models) if (legacy) {
    const filename=path.basename(new URL(legacy.pack_url).pathname);
    const bytes=readPack(filename);
    assert.deepEqual(new Uint8Array(readFileSync(path.join(ROOT,"packs",filename))),bytes);
    assert.equal(createHash("sha256").update(bytes).digest("hex"),legacy.pack_sha256);
    assert.equal(legacy.name,name);
    assert.notEqual(filename,catalog.packs.find(p=>p.id===name).filename);
  }
  if (catalog.benchmark_url) {
    const report = JSON.parse(new TextDecoder().decode(readPack("benchmark.json")));
    assert.deepEqual(report, JSON.parse(readFileSync(path.join(ROOT, "packs/benchmark.json"))));
    assert.equal(report.sha256, catalog.packs.find((pack) => pack.id === "iterate-pack").sha256);
    const suites = [report.continuous, report.radio, report.interviews, report.panels, report.world, report.community];
    assert.ok(report.community.hours >= 25);
    for (const suite of suites) {
      assert.ok(suite.hours >= 20 && suite.events_per_hour < .5);
      assert.equal(suite.events_per_hour, suite.events / suite.hours);
      assert.equal(suite.events, Object.values(suite.by_head).reduce((a, b) => a + b, 0));
    }
    assert.equal(report.combined.events, suites.reduce((total, suite) => total + suite.events, 0));
    assert.ok(Math.abs(report.combined.hours - suites.reduce((total, suite) => total + suite.hours, 0)) < 1e-8);
    for (const setting of ["gain_18", "gain_36", "gain_54", "overload", "snr_24", "snr_12", "snr_6", "snr_0"]) {
      const { n, ...counts } = report.levels[setting];
      assert.equal(n, report.picovoice.exact["clean/positive/all"].n);
      assert.equal(n, Object.values(counts).reduce((sum, count) => sum + count, 0));
    }
    for (const condition of ["clean", "quiet", "stress"]) {
      const reference = report.picovoice.exact[condition + "/positive/all"];
      for (const rate of [16000, 44100, 48000]) {
        const replay = report.webcapture[condition + "/" + rate];
        assert.equal(replay.n, reference.n);
        assert.equal(replay.hit, reference.success + (replay.gained || 0) - (replay.lost || 0));
      }
    }
    for (const condition of ["clean", "room"]) {
      for (const pause of [500, 750, 1200, 2000]) {
        const seq = report.sequence_test[condition + "/" + pause];
        assert.equal(seq.trials, seq.runs * 6);
        assert.equal(seq.hit, seq.first_hit + seq.following_hits);
        assert.ok(seq.full_runs <= seq.first_hit && seq.first_hit <= seq.runs && seq.runs > 0);
      }
    }
    const aligned = Object.values(report.reading.printed_context);
    assert.equal(report.reading.events, aligned.reduce((total, row) => total + row.activated, report.reading.other_events));
    assert.equal(report.contexts.n, 98);
    assert.equal(report.followup.n, 47);
    assert.equal(report.stories.chapters, 15);
    assert.equal(report.stories.readers, 8);
    const roles = Object.values(report.stories.printed_context);
    assert.ok(roles.every((row) => row.activated <= row.n && row.crop <= row.n));
    assert.equal(report.stories.events, roles.reduce((total, row) => total + row.activated, report.stories.other_events));
    for (const condition of ["clean", "room"]) {
      assert.equal(report.lexicon[condition + "/positive/all"].n, 66);
      assert.equal(report.lexicon[condition + "/near/all"].n, 26);
      const totals = report.contrasts_test[condition + "/near/all"];
      const contrasts = Object.entries(report.contrasts_detail.pairs)
        .filter(([key]) => key.startsWith(condition + "/") && !key.endsWith("/complete"));
      assert.ok(contrasts.every(([, item]) => item.n === report.contrasts_detail.voices));
      assert.equal(totals.n, contrasts.reduce((total, [, item]) => total + item.n, 0));
      assert.equal(totals.counts.false, contrasts.reduce((total, [, item]) => total + item.false, 0));
      assert.ok(report.variety_test[condition + "/positive/all"].n > 0);
    }
    assert.equal(report.stress_test["recorded_4/positive/all"].n, 2 * report.mswc["isolated/positive/all"].n);
    for (const word of MODELS) {
      const published = catalog.models.find((m) => m.name === word);
      for (const condition of ["clean", "room"]) {
        const { success, n } = report.synthetic[condition + "/positive/" + word];
        assert.deepEqual(published.metrics["synthetic_" + condition], { timely: success, n });
      }
    }
  }
  for (const p of catalog.packs) {
    const bytes = readPack(p.filename);
    assert.equal(bytes.length, p.bytes);
    assert.equal(createHash("sha256").update(bytes).digest("hex"), p.sha256);
    assert.equal(crc32Bytes(bytes.subarray(32)), Number(p.crc32));
    assert.deepEqual(new Uint8Array(readFileSync(path.join(ROOT, "packs", p.filename))), bytes);
    const heads = detector.loadBundle(bytes);
    assert.deepEqual(heads.map((m) => m.name), p.models);
    if (p.format === "IKWW2") {
      for (const m of heads) {
        const entry = catalog.models.find((item) => item.name === m.name);
        const starter=MODELS.includes(m.name);
        if (starter) assert.equal(entry.network_count,2);
        else assert.ok([1,2].includes(entry.network_count));
        const stride=96 + 104 * entry.network_count;
        const base=32 + entry.network_count * 109536 + (starter ? 32480 : 0);
        assert.equal(bytes.length,base+stride*p.models.length);
        const header=base+stride*p.models.indexOf(m.name);
        assert.equal(bytes[header + 93], entry.onset_profile);
        assert.equal(bytes[header + 94], entry.noise_filter);
        assert.equal(bytes[header + 95], entry.verification_group);
        assert.equal(entry.verification_group, starter ? 1 + Math.floor(MODELS.indexOf(m.name) / 2) : 0);
        assert.equal(m.route, entry.route_context);
        assert.equal(m.threshold, entry.threshold);
        assert.equal(m.window, entry.window_frames);
      }
    }
  }
  const single = (name) => ({ name, bytes: readPack(name + ".ikww") });
  assert.deepEqual(assemble(MODELS.map(single)).bytes, readPack());
  const subset = assemble([single("iterate"), { ...single("computer"), route: "/agents/custom" }]);
  assert.equal(detector.loadBundle(subset.bytes)[1].route, "/agents/custom");
  assert.throws(() => assemble([single("computer"), single("ok_tldraw")]), /compatible/);
  assert.throws(() => assemble([single("computer"), single("computer")]), /different/);
  const changed = (byte, value) => {
    const { name, bytes } = single("computer");
    const copy = new Uint8Array(bytes);
    copy[copy.length - 304 + byte] = value;
    new DataView(copy.buffer).setUint32(20, crc32Bytes(copy.subarray(32)), true);
    return { name, bytes: copy };
  };
  const mode = catalog.models.find((item) => item.name === "computer").noise_filter;
  assert.equal(mode, 2);
  assert.throws(() => assemble([single("jeeves"), changed(94, 0)]), /same noise filter/);
  const verifier = -32480;
  for (const [byte, value] of [[93, 9], [94, 3], [95, 0], [95, 4],
    [verifier + 1, 127], [verifier + 13, 151], [verifier + 15, 1]]) {
    assert.throws(() => assemble([changed(byte, value)]), /Unsupported/);
    assert.throws(() => detector.loadBundle(changed(byte, value).bytes));
  }
  assert.equal(detector.loadBundle(assemble([changed(94, 0)]).bytes).length, 1);
  const withCheck = single("computer").bytes;
  const old = new Uint8Array(withCheck.length - 32480);
  old.set(withCheck.subarray(0, old.length - 304));
  old.set(withCheck.subarray(-304), old.length - 304);
  old[old.length - 304 + 94] = 0;
  old[old.length - 304 + 95] = 0;
  const dv = new DataView(old.buffer);
  dv.setUint32(16, old.length, true);
  dv.setUint32(20, crc32Bytes(old.subarray(32)), true);
  const earlier = {name: "computer", bytes: old};
  assert.equal(detector.loadBundle(assemble([earlier]).bytes).length, 1);
  assert.throws(() => assemble([earlier, single("jeeves")]), /same release/);
  assert.equal(detector.loadBundle(assemble([single("alfred"), single("ok_tldraw")]).bytes).length, 2);
  detector._unsub();
});

test("a verified activation can arrive later or be suppressed despite the same first-stage scores", async () => {
  const { crc32Bytes } = await import("../web/public/js/bundle.js");
  const bus = new mods.EventBus();
  const detector = new mods.WakeWordWasmProcessor(bus, wasm);
  const samples = readWav(path.join(FIX, "iterate.wav")).samples;
  const verifier = 32 + 2 * 109536;
  const trace = (deadline, cut) => {
    // Use the real detector with a constant second-stage output so the
    // verdict and additional wait are independent of the trained weights.
    const bytes = new Uint8Array(readPack("iterate.ikww"));
    const view = new DataView(bytes.buffer);
    bytes.fill(0, verifier, verifier + 32480);
    assert.equal(bytes[verifier + 32480 + 95], 2);
    view.setInt16(verifier + 8, cut, true);
    bytes[verifier + 13] = deadline;
    view.setUint32(20, crc32Bytes(bytes.subarray(32)), true);
    detector.loadBundle(bytes);
    const hits = [], scores = [];
    const stopHit = bus.on("detector.activated", (event) => hits.push(event.tMs));
    const stopFrame = bus.on("detector.frame", (event) => scores.push(event.smooth));
    for (let i = 0; i + 320 <= samples.length; i += 320) {
      bus.emit("audio.chunk", { samples16k: samples.subarray(i, i + 320), tMs: i / 16 });
    }
    stopHit();
    stopFrame();
    return { hits, scores };
  };
  try {
    const immediate = trace(0, 0);
    const deferred = trace(140, 0);
    const suppressed = trace(140, -1);
    assert.equal(immediate.hits.length, 1);
    assert.deepEqual(deferred.hits, [immediate.hits[0] + 100]);
    assert.deepEqual(suppressed.hits, []);
    assert.deepEqual(deferred.scores, immediate.scores);
    assert.deepEqual(suppressed.scores, immediate.scores);
  } finally {
    detector._unsub();
    wasm._free(detector.pcmPtr);
  }
});

for (const [reply,offset] of [["yes",258],["bye",0]]) test(`Hearing the HAVPE ${reply} prompt leaves all game detectors asleep`,async()=>{
  const {assemble}=await import("../web/public/js/bundle.js");
  const {plainWords}=await import("../web/public/js/links.js");
  const {groupByPack}=await import("../web/public/js/groups.js");
  const cue=readWav(path.join(ROOT,`web/public/jeeves-${reply}.wav`)).samples.subarray(offset);
  const bus=new mods.EventBus(), detector=new mods.WakeWordWasmProcessor(bus,wasm);
  const hits=[];
  bus.on("detector.activated",e=>hits.push(e.model));
  try {
    for (const [,group] of groupByPack(plainWords.map(catalogHead))) {
      detector.loadBundle(assemble(group).bytes,true);
      // Synthetic loopback with different gains and a delayed reflection.
      for (const gain of [.08,.3,.75,1]) {
        const pcm=new Int16Array(32000);
        for (let i=0;i<cue.length;i++) {
          pcm[4800+i]+=cue[i]*gain;
          pcm[5600+i]+=cue[i]*gain*.27;
        }
        detector.reset();
        for (let i=0;i<pcm.length;i+=320)
          bus.emit("audio.chunk",{samples16k:pcm.subarray(i,i+320),tMs:(i+320)/16});
      }
    }
    assert.deepEqual(hits,[]);
  } finally {
    detector._unsub();
    wasm._free(detector.pcmPtr);
  }
});

test("the game preserves simultaneous wakes and matches isolated per-word scores and verifiers", async () => {
  const { assemble, crc32Bytes } = await import("../web/public/js/bundle.js");
  const { plainWords } = await import("../web/public/js/links.js");
  const { groupByPack } = await import("../web/public/js/groups.js");
  const bus = new mods.EventBus();
  const detector = new mods.WakeWordWasmProcessor(bus, wasm);
  const input = ["iterate","computer","jeeves","iterate"].map(name => readWav(path.join(FIX, name+".wav")).samples);
  function trace(bytes, independent=false) {
    const series = Object.fromEntries(detector.loadBundle(bytes, independent).map(m => [m.name, { scores:[], hits:[] }]));
    const frame = bus.on("detector.frame", e => series[e.model].scores.push(e.smooth));
    const hit = bus.on("detector.activated", e => series[e.model].hits.push(e.tMs));
    let tMs = 0;
    for (const clip of input)
      for (let i=0; i+320<=clip.length; i+=320)
        bus.emit("audio.chunk", { samples16k:clip.subarray(i,i+320), tMs:tMs+=20 });
    frame(); hit();
    return series;
  }
  try {
    const files=plainWords.map(catalogHead);
    for (const [,singles] of groupByPack(files)) {
      const actual = trace(assemble(singles).bytes, true);
      for (const {name,bytes} of singles) assert.deepEqual(actual[name], trace(bytes)[name], name);
    }
    // Give two names exactly the same head so their verified decisions coincide.
    const source = {name:"iterate",bytes:readPack("iterate.ikww")};
    const copy = new Uint8Array(source.bytes);
    copy.set(new TextEncoder().encode("copycat"),copy.length-304);
    new DataView(copy.buffer).setUint32(20,crc32Bytes(copy.subarray(32)),true);
    const pair=assemble([source,{name:"copycat",bytes:copy}]).bytes;
    const both=trace(pair,true);
    assert.equal(both.iterate.hits.length,2);
    assert.deepEqual(both.copycat,both.iterate);
    assert.deepEqual(trace(pair).copycat.hits,[], "normal pack still chooses a single winner");
  } finally {
    detector._unsub();
    wasm._free(detector.pcmPtr);
  }
});

test("streaming chunks do not change the number or identity of activations", () => {
  const detector = new mods.WakeWordWasmProcessor(new mods.EventBus(), wasm);
  detector.loadBundle(readPack());
  const samples = readWav(path.join(FIX, "iterate.wav")).samples;
  const count = (chunkSize) => {
    const found = [];
    const unsub = detector.bus.on("detector.activated", (evt) => found.push(evt.model));
    detector.reset();
    for (let i = 0; i < samples.length; i += chunkSize) {
      detector.bus.emit("audio.chunk", { samples16k: samples.subarray(i,i+chunkSize), tMs: i/16 });
    }
    unsub();
    return found;
  };
  for (const n of [1, 137, 319, 320, 641, 960, 1600]) assert.deepEqual(count(n), ["iterate"]);
  detector._unsub();
});

test("every nonempty selection is byte-identical from one shared download", async () => {
  const { unpackSelection, assemble } = await import("../web/public/js/bundle.js");
  const pack = readPack();
  const single = name => ({ name, bytes:readPack(name + ".ikww") });
  for (let mask = 1; mask < (1 << MODELS.length); mask++) {
    const names = MODELS.filter((_,i) => (1 << i) & mask);
    const parts = unpackSelection(pack, MODELS, names);
    assert.deepEqual(parts,names.map(single));
    assert.deepEqual(assemble(parts),assemble(names.map(single)));
  }
  const names = ["iterate","computer"];
  const parts = unpackSelection(pack,MODELS,names);
  parts[1].route = "/agents/custom";
  assert.deepEqual(assemble(parts),assemble([single("iterate"),{ ...single("computer"),route:"/agents/custom" }]));
  assert.throws(() => unpackSelection(pack,MODELS,["other"]),/Unknown/);
  assert.throws(() => unpackSelection(pack,[...MODELS].reverse(),names),/order/);
  assert.throws(() => unpackSelection(pack.subarray(0,-1),MODELS,names),/Invalid/);
  pack[42] ^= 1;
  assert.throws(() => unpackSelection(pack,MODELS,names),/Invalid/);
});

test("a bad runtime can be retried without trusting bytes for a changed selection",async t=>{
  const {loadSelection}=await import("../web/public/js/detector.js");
  const release=manifest.packs.find(p=>p.id==="iterate-pack");
  const model=manifest.models.find(m=>m.name==="computer");
  let files=0,code=0;
  t.mock.method(globalThis,"fetch",async path=>{
    if (path.startsWith("/wakeword.wasm")) {
      code++;
      return new Response("partial wasm");
    }
    files++;
    return new Response(readPack(path.split("/").at(-1)));
  });
  for (const current of [model,model,{...model,pack_sha256:"0".repeat(64)}]) {
    const updates=[];
    await assert.rejects(loadSelection([current],release,n=>updates.push(n)),WebAssembly.CompileError);
    if (current===model) assert.equal(updates.at(-1),100,"Retry waits for verification to settle");
    else assert.notEqual(updates.at(-1),100,"A mismatched digest must not count as ready");
  }
  assert.equal(code,3);
  assert.equal(files,2);
});
