/** Exercise the shipping Worker and real R2 API against a disposable, in-memory bucket. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { access,auth } from "./lib/identity.mjs";
import { testWorker } from "./lib/worker.mjs";
import { ROOT, readWav } from "./lib/shipped-path.mjs";
import { RecentAudio, encodePCM } from "../web/public/js/feedback.js";
import { connectMic } from "../web/public/js/capture.js";
import { release } from "../web/insights.ts";
import { testConditions } from "../web/public/js/conditions.js";

test("test details preserve only explicit options", () => {
  assert.equal(testConditions(), undefined);
  assert.equal(testConditions({ accent: "", distance: null, background: "constructor" }), undefined);
  assert.equal(testConditions({ first_t: "clear" }, "computer"), undefined);
  assert.deepEqual(testConditions({ first_t: "tap" }, "ok_iterate"), { first_t: "tap" });
  assert.deepEqual(testConditions({ first_t: "clear" }, "iterate"), { first_t: "clear" });
  assert.deepEqual(testConditions({ accent: "ie", distance: "far", background: "noise", freeform: "discard" }),
    { accent: "ie", distance: "far", background: "noise" });
});

test("the level hint distinguishes occasional peaks from sustained full scale and clears", () => {
  const audio = new RecentAudio();
  const frame = new Int16Array(320);
  assert.equal(audio.clipping, false);
  frame[0] = 32767;
  audio.push(frame);
  assert.equal(audio.clipping, false);
  frame.fill(-32768, 1, 8);
  audio.push(frame);
  assert.equal(audio.clipping, true);
  assert.deepEqual(audio.snapshot().slice(-320), frame);
  for (let i = 0; i < 100; ++i) audio.push(new Int16Array(320));
  assert.equal(audio.clipping, false);
  audio.push(frame.fill(32767));
  assert.equal(audio.clipping, true);
  audio.clear();
  assert.equal(audio.clipping, false);
});

test("the mic tolerates silence and brief mutes, then stops on a stalled source", async (t) => {
  const timers = new Set();
  t.mock.method(globalThis, "setInterval", (fn, ms) => {
    assert.equal(ms, 1000);
    timers.add(fn);
    return fn;
  });
  t.mock.method(globalThis, "clearInterval", (fn) => timers.delete(fn));
  for (const reason of ["paused", "muted", "closed"]) {
    const track = { muted: false, readyState: "live" };
    const node = { connect() {}, disconnect() {} };
    const context = {
      sampleRate: 16000,
      createMediaStreamSource: () => node,
      createScriptProcessor: () => node,
    };
    const stream = { getAudioTracks: () => [track] };
    let stops = 0;
    const connection = await connectMic(context, stream, () => {}, 320, () => stops++);
    const tick = (withFrames = true) => {
      if (withFrames) node.onaudioprocess({ inputBuffer: { getChannelData: () => new Float32Array(320) } });
      timers.forEach((fn) => fn());
    };
    for (let i = 0; i < 10; ++i) tick();
    track.muted = true;
    for (let i = 0; i < 4; ++i) tick();
    track.muted = false;
    tick();
    for (let i = 0; i < 4; ++i) tick(false);
    assert.equal(stops, 0);
    if (reason === "closed") {
      connection.disconnect();
      assert.equal(timers.size, 0);
      continue;
    }
    tick();
    track.muted = reason === "muted";
    for (let i = 0; i < 7; ++i) tick(track.muted);
    assert.equal(stops, 1);
    connection.disconnect();
    assert.equal(timers.size, 0);
  }
});

test("a miss preserves the most recent utterance, expires and clears on stop", () => {
  const audio = new RecentAudio();
  const silence = new Int16Array(320);
  for (let i = 0; i < 150; ++i) audio.push(silence);
  audio.push(new Int16Array(320).fill(555));
  for (let i = 0; i < 160; ++i) audio.push(silence);
  assert.equal(audio.recent().length, 40000);
  assert.equal(audio.recent().at(-17 * 320), 555);
  assert.ok(!audio.snapshot().some(Boolean));
  for (let i = 0; i < 250; ++i) audio.push(silence);
  assert.ok(!audio.recent().some(Boolean));
  audio.clear();
  assert.equal(audio.recent().length, 0);
});

test("a missed long command keeps its beginning until another request or expiry", () => {
  const audio = new RecentAudio();
  const silence = new Int16Array(320);
  const push = (n, v) => {
    const frame = v ? new Int16Array(320).fill(v) : silence;
    for (let i = 0; i < n; i++) audio.push(frame, true);
  };
  push(50, 0);
  push(25, 7200);
  push(185, 2700);
  push(60, 0);
  assert.ok(!audio.snapshot().includes(7200));
  assert.equal(audio.recent().length, 40000);
  assert.ok(audio.recent().includes(7200));
  push(15, 5200);
  push(150, 0);
  assert.ok(audio.recent().includes(5200));
  assert.ok(!audio.recent().includes(7200));
  push(270, 0);
  assert.ok(!audio.recent().some(Boolean));
});

test("Worker stores one bounded clip per retry, keeps a contributor together and pins all six routes", async () => {
  const mf = await testWorker();
  const req = (slug, path, data) => mf.dispatchFetch("https://test.local/api/models/" + slug + "/" + path,
    data ? { method: "POST", body: JSON.stringify(data) } : {});
  const clip = {
    consent: "clip-training-evaluation-and-model-release-v1",
    client_id: randomUUID(), speaker_id: "web_" + randomUUID(),
    label: "fn", is_pos: true, pack_sha256: release,
    guided: true, prompt: "ok_computer", detected_word: "computer",
    conditions: { accent: "gb", distance: "nearby", first_t: "tap", background: "invalid", unexpected: true },
    pcm16_b64: encodePCM(readWav(path.join(ROOT, "test/fixtures/computer.wav")).samples.slice(0, 40000)),
  };
  try {
    const bucket = await mf.getR2Bucket("SESSIONS_R2");
    let split;
    for (const word of ["computer", "ok_computer", "iterate", "ok_iterate", "jeeves", "ok_jeeves"]) {
      const one = await (await req(word, "clips", clip)).json();
      const two = await (await req(word, "clips", clip)).json();
      assert.equal(one.ok, true);
      assert.equal(one.id, two.id);
      assert.equal(two.stats.total_clips, 1);
      split ??= one.split;
      assert.equal(two.split, split);
      const obj = await bucket.get("clips/" + word + "/" + one.id + ".json");
      const record = await obj.json();
      assert.equal(record.consent, clip.consent);
      assert.equal(record.pcm16_b64, clip.pcm16_b64);
      assert.equal(record.sample_rate, 16000);
      assert.equal(record.pack_sha256, clip.pack_sha256);
      assert.equal(record.prompt, clip.prompt);
      assert.equal(record.detected_word, "computer");
      assert.deepEqual(record.conditions, {
        accent: "gb", distance: "nearby", ...(word.endsWith("iterate") ? { first_t: "tap" } : {}),
      });
      assert.equal(record.split, split);
      assert.equal(record.word, word);
      const { clip_stats, promoted_version, shared_pack } = await (await req(word, "checkpoints")).json();
      assert.equal(shared_pack, true);
      assert.equal(promoted_version, "static");
      assert.equal(clip_stats.unique_speakers, 1);
      assert.equal(JSON.stringify(clip_stats).includes("nearby"), false);
      assert.equal(clip_stats.fn_clips, 1);
      assert.deepEqual(clip_stats.feedback_by_pack[clip.pack_sha256], { correct: 0, missed: 1, incorrect: 0, quiet: 0 });
      assert.equal((await req(word, "promote", { version: "v2" })).status, 403);
    }
    const fp = await (await req("computer", "clips", { ...clip, is_pos: false, label: "fp", client_id: randomUUID() })).json();
    assert.equal(fp.stats.fp_clips, 1);
    assert.equal(fp.stats.total_clips, 2);
    assert.equal(fp.stats.unique_speakers, 1);
    const prompt = await (await req("computer", "clips", {
      ...clip, client_id: randomUUID(), label: "tp", pack_sha256: undefined,
    })).json();
    assert.equal(prompt.stats.total_clips, 3);
    assert.deepEqual(prompt.stats.feedback_by_pack[clip.pack_sha256], { correct: 0, missed: 1, incorrect: 1, quiet: 0 });
    const quiet = await (await req("computer", "clips", {
      ...clip, client_id: randomUUID(), is_pos: false, label: "tn", text: "My computer froze.",
      prompt: "computer", detected_word: undefined, category: "neg_mid",
    })).json();
    assert.deepEqual(quiet.stats.feedback_by_pack[clip.pack_sha256], { correct: 0, missed: 1, incorrect: 1, quiet: 1 });
    for (const change of [
      { pcm16_b64: "malformed!" }, { pcm16_b64: "AA==" }, { pcm16_b64: Buffer.alloc(80002).toString("base64") },
      { consent: undefined }, { consent: "yes" }, { label: "fp" }, { speaker_id: 123 }, { client_id: "?" },
    ]) assert.equal((await req("computer", "clips", { ...clip, ...change })).status, 400);
    for (const change of [
      {client_id:undefined,pcm16_b64:undefined,wav_b64:"untyped"},
      {client_id:undefined,pcm16_b64:"bad"}, {speaker_id:undefined}, {speaker_id:"a".repeat(49)},
      {category:["command"]}, {text:{}}, {pack_sha256:[clip.pack_sha256]}, {detected_word:["computer"]},
      {word_end_ms:3000}, {word_end_ms:-2}, {word_end_ms:[]},
    ]) assert.equal((await req("my_campaign","clips",{...clip,...change})).status,400);
    assert.equal((await bucket.list()).objects.length, 9); // six misses, a false wake, a prompt and a rejection
    const custom=await (await req("my_campaign","clips",{...clip,weight:1e20})).json();
    const stored=await (await bucket.get("clips/my_campaign/"+custom.id+".json")).json();
    assert.equal(stored.weight,3.5);
    assert.equal(stored.sample_rate,16000);
    const ratings = (data, sha = clip.pack_sha256) => mf.dispatchFetch(
      "https://test.local/api/ratings/" + sha,
      data ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) } : {},
    );
    const vote = {
      test_id: randomUUID(), mode: "words", answers: [
        { step: 0, word: "computer", label: "tp" }, { step: 3, word: "ok_iterate", label: "fn" },
      ],
    };
    for (const change of [
      { speaker_id: clip.speaker_id }, { pcm16_b64: clip.pcm16_b64 }, { test_id: "no" },
      { mode: "other" }, { mode: "quiet" }, { answers: [] }, { answers: [vote.answers[0], vote.answers[0]] },
      { answers: [{ ...vote.answers[0], word: "iterate" }] }, { answers: [{ ...vote.answers[1], text: "me" }] },
      { answers: [{ ...vote.answers[1], step: 6 }] }, { answers: [{ ...vote.answers[1], label: "skip" }] },
    ]) assert.equal((await ratings({ ...vote, ...change })).status, change.pcm16_b64 ? 413 : 400);
    const receipt = await (await ratings(vote)).json();
    assert.equal(receipt.count, 2);
    assert.deepEqual(await (await ratings({ ...vote, answers: [...vote.answers].reverse() })).json(), receipt);
    const raw = await (await bucket.get("ratings/" + clip.pack_sha256 + "/" + receipt.id + ".json")).json();
    assert.deepEqual(raw, { mode: vote.mode, answers: vote.answers });
    const tail = { step: 0, word: "jeeves", label: "fp" };
    assert.equal((await ratings({ ...vote, answers: [tail] })).status, 400);
    assert.equal((await ratings({ ...vote, mode: "commands", answers: [{ ...tail, label: "tn" }] })).status, 400);
    await ratings({ ...vote, test_id: randomUUID(), mode: "commands", answers: [tail, vote.answers[1]] });
    await ratings({ test_id: randomUUID(), mode: "quiet", answers: [
      { step: 6, word: "computer", label: "tn" }, { step: 3, word: "jeeves", label: "fp" },
    ] });
    const totals = await (await ratings()).json();
    assert.deepEqual(totals, { pack_sha256: clip.pack_sha256, tests: 3, ratings: 6, at_list_limit: false,
      by_word: {
        computer: { correct: 1, missed: 0, incorrect: 0, quiet: 1 },
        jeeves: { correct: 0, missed: 0, incorrect: 2, quiet: 0 },
        ok_iterate: { correct: 0, missed: 2, incorrect: 0, quiet: 0 },
      } });
    assert.equal((await (await ratings(undefined, "b".repeat(64))).json()).ratings, 0);
    assert.equal((await bucket.list({ prefix: "clips/" })).objects.length, 10); // includes the custom campaign
    assert.equal((await bucket.list({ prefix: "ratings/" })).objects.length, 3);
  } finally {
    await mf.dispose();
  }
});

test("The old checkpoint trainer skips historical clips and never trains on evaluation voices",async t=>{
  const mf = await testWorker(access);
  t.after(()=>mf.dispose());
  const bucket = await mf.getR2Bucket("SESSIONS_R2");
  for (const word of ["iterate","personal"]) {
    await bucket.put("clips/"+word+"/old.json",JSON.stringify({ word, split:"train" }));
    await bucket.put("clips/"+word+"/holdout.json",JSON.stringify({
      consent:"clip-training-evaluation-and-model-release-v1", word, split:"eval",
    }));
    const url="https://test.local/api/models/"+word+"/train";
    const resp = await mf.dispatchFetch(url,{ method:"POST",headers:auth,body:"{}" });
    if(word==="personal") { assert.equal(resp.status,403); continue; }
    assert.equal(resp.status,400);
    assert.match((await resp.json()).error,/No eligible training/);
  }
  assert.equal((await bucket.list({prefix:"checkpoints/"})).objects.length,0);
});
