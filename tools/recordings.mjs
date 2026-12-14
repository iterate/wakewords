#!/usr/bin/env node
/** Export full-session donations and bounded Kit review candidates. Never train here. */
import { createHash } from "node:crypto";
import { mkdir, link, readFile, readdir, realpath, stat, statfs, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { decodeStored, sharedCohort } from "../web/recordings.ts";
import { legacyModels } from "../web/public/js/links.js";
import { partition } from "../web/readout.ts";
import { replay, validQuickPack } from "./replay.mjs";
import { reviewRows } from "../web/public/js/recording.js";
import { clipConsent, testConditions } from "../web/public/js/conditions.js";

const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const json = data => Buffer.from(JSON.stringify(data) + "\n");
const KEY = /^private-recordings\/v2\/([a-f0-9]{64})\.iwr$/;
const MAX_SIZE = 10 * 1024 ** 2;
const DIR = { recursive: true, mode: 0o700 };

export async function extract(bytes, receipt) {
  if (bytes.length > MAX_SIZE) throw new Error("Recording exceeds limit");
  const rec = decodeStored(bytes);
  const { summary, audio, events, details, speaker_id, consent } = rec;
  // Keep "eval" for the established Kit test set. Kit excludes any other
  // split, so browsers in live validation cannot enter offline training.
  const split = partition(speaker_id)==="validation" ? "validation" : rec.split;
  if (receipt !== digest(speaker_id + "/" + summary.id)) throw new Error("Mismatched session ID");
  const adjusted = summary.models.some(m => m.originalThreshold !== m.threshold);
  const verification = await replay(rec);
  const clips = [];
  const moments = [];
  for (const row of reviewRows(events)) {
    const { label, model, anchorMs, windowStartMs, windowEndMs } = row;
    const clip = { word: model, label, anchor_ms: anchorMs, start_ms: windowStartMs, end_ms: windowEndMs };
    moments.push(clip);
    // The original object cannot know about later owner corrections.
    // Keep inferred misses in the review timeline. Use the public index
    // for the current owner-reviewed labels.
    if (label==="fn" && row.method==="automatic") { clip.pending=true; continue; }
    // Keep personalised threshold experiments available as complete takes.
    if (verification !== "matched" || !label) continue;
    const pcm = audio.subarray(44 + windowStartMs * 32, 44 + windowEndMs * 32);
    if (pcm.length < 6400 || pcm.length > 80000 || pcm.length % 2) throw new Error("Invalid crop");
    const id = "web_" + digest([receipt, row.id, label, model].join("/"));
    const positive = label === "fn" || label === "tp";
    clip.id = id;
    clips.push({
      id, consent, word: model, label, is_pos: positive, speaker_id, split, sample_rate: 16000,
      pcm16_b64: Buffer.from(pcm).toString("base64"), word_end_ms: -1,
      pack_sha256: summary.pack_sha256, release_sha256: summary.release_sha256,
      conditions: testConditions(details, model), source: "studio-v2", session: receipt,
      anchor_ms: anchorMs, window_start_ms: windowStartMs, window_end_ms: windowEndMs,
    });
  }
  return {
    audio, events, clips,
    meta: { ...summary, schema:4, consent, receipt, split, details, adjusted, verification, moments, source_sha256: digest(bytes) },
  };
}

async function exists(name) {
  try { return await stat(name); }
  catch (err) { if (err.code !== "ENOENT") throw err; }
}

// The summary is the completion marker. A partial export can resume in place,
// but a changed local review candidate must never be silently overwritten.
async function save(file, bytes, budget) {
  if (await exists(file)) {
    if (digest(await readFile(file)) !== digest(bytes)) throw new Error("Snapshot differs from the original");
    return;
  }
  const { bavail, bsize } = await statfs(path.dirname(file));
  if (budget.left < bytes.length || bavail * bsize - bytes.length < budget.reserve) {
    throw new Error("Reached the local snapshot budget. Rerun to resume.");
  }
  const tmp = file + "." + crypto.randomUUID() + ".part";
  try {
    await writeFile(tmp, bytes, { mode: 0o600, flag: "wx" });
    await link(tmp, file);
    budget.left -= bytes.length;
  } finally {
    await unlink(tmp).catch(() => {});
  }
}

async function saveTake(folder, receipt, bytes, budget) {
  const take = await extract(bytes, receipt);
  const dest = path.join(folder, "studio", receipt);
  await mkdir(dest, DIR);
  if (await realpath(dest) !== dest) throw new Error("Refusing redirected destination");
  await save(path.join(dest, "audio.wav"), take.audio, budget);
  await save(path.join(dest, "events.jsonl"), Buffer.from(take.events.map(e => JSON.stringify(e)).join("\n") + "\n"), budget);
  for (const clip of take.clips) {
    await save(path.join(folder, "feedback", clip.word + "-" + clip.id + ".json"), json(clip), budget);
  }
  await save(path.join(dest, "summary.json"), json(take.meta), budget);
  return take.meta;
}

async function* localFiles(input) {
  for (const name of (await readdir(input)).sort()) {
    if (!/^[a-f0-9]{64}\.iwr$/.test(name)) continue;
    const file = path.join(input, name);
    yield { receipt: name.slice(0, -4), size: (await stat(file)).size, read: () => readFile(file) };
  }
}

async function get(suffix) {
  const { CLOUDFLARE_ACCOUNT_ID: account, CLOUDFLARE_API_TOKEN: token } = process.env;
  if (!token || !/^[a-f0-9]{32}$/.test(account || "")) throw new Error("Expected Cloudflare R2 read credentials");
  const base = `https://api.cloudflare.com/client/v4/accounts/${account}/r2/buckets/iterate-wakewords-sessions/objects`;
  const result = await fetch(base + suffix, {
    headers: { Authorization: "Bearer " + token }, redirect: "error", signal: AbortSignal.timeout(90000),
  });
  if (!result.ok) throw new Error(`R2 read failed (HTTP ${result.status})`);
  return result;
}

export const readObject = async key => Buffer.from(await (await get("/" + key)).arrayBuffer());

async function* objects(prefix) {
  const params = new URLSearchParams({ prefix, per_page: "100" });
  const cursors = new Set();
  while (true) {
    const page = await (await get("?" + params)).json();
    if (!page.success || !Array.isArray(page.result)) throw new Error("Invalid R2 list");
    for (const item of page.result) {
      if (!item.key?.startsWith(prefix)) throw new Error("R2 prefix mismatch");
      yield {
        key: item.key, size: Number(item.size),
        read: () => readObject(item.key),
      };
    }
    const cursor = page.result_info?.cursor;
    if (!cursor) break;
    if (cursors.has(cursor)) throw new Error("R2 list did not advance");
    cursors.add(cursor);
    params.set("cursor", cursor);
  }
}

// A local, read-only listening index. Evaluation audio, free text and participant
// identifiers stay off the page. The separate Kit review still requires marks.
function trainingPage(takes) {
  const data = takes.filter(t => t.split === "train").map(t => ({
    receipt: t.receipt, date: t.started, duration: t.duration_ms,
    verification: t.verification, pack: t.pack_sha256, moments: t.moments,
  }));
  return Buffer.from(`<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; media-src file:; script-src 'unsafe-inline'; style-src 'unsafe-inline'">
<title>Training sessions · Private</title>
<style>
body{max-width:48rem;padding:1rem;margin:auto;background:#111317;color:#e8eaf2;font:16px/1.5 system-ui}
h1{margin-bottom:0}h2{font-size:17px}article{border-top:1px solid #44495a;padding:1rem 0}
audio{width:100%;margin-bottom:.7rem}button{padding:.75rem;border:1px solid #53596b;background:#232632;border-radius:.5rem;color:inherit;font:inherit;cursor:pointer;margin:0 .4rem .4rem 0}
button:hover{border-color:#b9c2ff}button[data-label="fp"],button[data-label="fn"]{color:#ffb891}
small,p{color:#b8bccd}</style>
<h1>Training sessions</h1>
<p>Private · ${data.length} ${data.length === 1 ? "take" : "takes"}. Select a moment to hear the lead-in. Evaluation takes are excluded.
Review clips and mark boundaries separately before training.</p>
<main></main><script>
const data = ${JSON.stringify(data).replaceAll("<", "\\u003c")};
const main = document.querySelector("main");
let playing;
const clock = n => Math.floor(n / 60000) + ":" + (n / 1000 % 60).toFixed(1).padStart(4,"0");
const labels = { tp:"Right", fp:"Wrong", fn:"Missed", tn:"Quiet" };
for (const row of data) {
  const section = document.createElement("article");
  const add = (tag,text) => {
    const el = document.createElement(tag);
    if (text) el.textContent = text;
    section.append(el);
    return el;
  };
  add("small", row.receipt.slice(0,12) + " · " + row.pack.slice(0,12) + (" · " + row.verification));
  add("h2", new Date(row.date).toLocaleString() + " · " + clock(row.duration));
  const player = add("audio");
  player.controls = true;
  player.preload = "none";
  player.src = "./" + row.receipt + "/audio.wav";
  player.onplay = () => {
    if (playing && playing !== player) playing.pause();
    playing = player;
  };
  for (const moment of row.moments) {
    const name=moment.word.split("_").map(w=>w==="ok"?"OK":w[0].toUpperCase()+w.slice(1)).join(", ");
    const btn = add("button", clock(moment.anchor_ms) + " · “" + name + "” · " + (moment.pending ? "Check miss" : labels[moment.label] || "Unrated"));
    btn.dataset.label = moment.label;
    btn.onclick = () => { player.currentTime = moment.start_ms / 1000; player.play(); };
  }
  main.append(section);
}
</script></html>`);
}

// Quick Test uses short clips. A prompted recording from a join page is
// training material for that campaign, never evidence of a live detection.
// Only import reviewed-permission live donations with a release fingerprint.
async function quickClips(folder, budget) {
  const out = { train: 0, eval: 0, validation:0, new_clips: 0, excluded: 0 };
  // New words use session replay. Only the original detectors issued these legacy clips.
  for (const word of legacyModels) {
    const prefix = "clips/" + word + "/";
    for await (const item of objects(prefix)) {
      const filename = item.key.slice(prefix.length);
      if (!/^web_[a-f0-9]{64}\.json$/.test(filename) || !Number.isSafeInteger(item.size) ||
          item.size < 1 || item.size > 128 * 1024) {
        out.excluded++;
        continue;
      }
      const name = word+"-"+filename;
      const file = path.join(folder,"feedback",name);
      const validation = path.join(folder,"validation",name);
      const saved = await exists(file) ? file : validation;
      const have = await exists(saved);
      if (!have && item.size > budget.left) throw new Error("Clip exceeds remaining export budget");
      const bytes = have ? await readFile(saved) : await item.read();
      if (!have && bytes.length !== item.size) throw new Error("Incomplete clip download");
      const clip = JSON.parse(bytes);
      if (clip.word !== word || clip.id + ".json" !== filename) throw new Error("Unexpected clip identity");
      if (clip.consent !== clipConsent || !validQuickPack(clip.pack_sha256, word) ||
          clip.sample_rate !== 16000 || !["tp","tn","fp","fn"].includes(clip.label) ||
          clip.is_pos !== ["tp","fn"].includes(clip.label) || typeof clip.speaker_id !== "string" ||
          !/^web_[a-zA-Z0-9_-]{1,44}$/.test(clip.speaker_id) ||
          clip.split !== sharedCohort(clip.speaker_id) || typeof clip.pcm16_b64 !== "string") {
        out.excluded++;
        continue;
      }
      const pcm = Buffer.from(clip.pcm16_b64, "base64");
      if (pcm.length < 6400 || pcm.length > 80000 || pcm.length % 2 ||
          pcm.toString("base64") !== clip.pcm16_b64) {
        out.excluded++;
        continue;
      }
      const held = partition(clip.speaker_id)==="validation";
      if (have && saved!==(held ? validation:file)) throw Error("Older split. Export to a fresh private directory");
      if (!have) {
        await save(held ? validation:file, bytes, budget);
        out.new_clips++;
      }
      out[held ? "validation":clip.split]++;
    }
  }
  return out;
}

async function* remoteFiles() {
  for await (const { key, size, read } of objects("private-recordings/v2/")) {
    const match = KEY.exec(key);
    if (!match) throw new Error("Unexpected R2 key");
    yield { receipt: match[1], size, read };
  }
}

// Retired Studio v1. Preserve the original layout and bytes for private
// review only. Never infer new permission or import these as v2 feedback.
async function archive(folder, budget) {
  let files = 0, bytes = 0;
  const ids = new Set();
  for await (const item of objects("sessions/")) {
    const parts = /^sessions\/([a-zA-Z0-9_-]{4,64})\/(audio\.wav|events\.jsonl|summary\.json)$/.exec(item.key);
    if (!parts || !Number.isSafeInteger(item.size) || item.size < 1 || item.size > 64 * 1024 ** 2) {
      throw new Error("Invalid historical recording");
    }
    const dir = path.join(folder, "r2_sessions", parts[1]);
    await mkdir(dir, DIR);
    if (await realpath(dir) !== dir) throw new Error("Refusing redirected destination");
    const file = path.join(dir, parts[2]);
    const have = await exists(file);
    if (!have && item.size > budget.left) throw new Error("Recording exceeds remaining budget");
    const data = await item.read();
    if (data.length !== item.size) throw new Error("Incomplete recording");
    await save(file, data, budget);
    files++;
    bytes += data.length;
    ids.add(parts[1]);
  }
  return { archived: ids.size, files, bytes };
}

export async function exportTakes({ destination, input, legacy = false, includeClips = false, maxMiB = 256, reserveGiB = 1 }) {
  if (!Number.isSafeInteger(maxMiB) || !Number.isSafeInteger(reserveGiB) || maxMiB <= 0 || reserveGiB < 0) {
    throw new Error("Expected positive MiB budget and nonnegative GiB reserve");
  }
  const budget = { left: maxMiB * 1024 ** 2, reserve: reserveGiB * 1024 ** 3 };
  await mkdir(destination, DIR);
  const folder = await realpath(destination);
  const assets = await realpath(new URL("../web/public", import.meta.url));
  if (folder === assets || folder.startsWith(assets + path.sep)) throw new Error("Choose a private directory");
  if (includeClips && (input || legacy)) throw new Error("Quick Test requires a remote v2 export");
  if (legacy) {
    if (input) throw new Error("Historical export requires authenticated storage");
    return archive(folder, budget);
  }
  for (const subdir of ["studio", "feedback", "validation"]) {
    const dest = path.join(folder, subdir);
    await mkdir(dest, DIR);
    if (await realpath(dest) !== dest) throw new Error("Refusing redirected destination");
  }
  const summary = { sessions: 0, new_sessions: 0, train_clips: 0, eval_clips: 0, validation_clips:0, adjusted: 0, unmatched: 0, unrated: 0 };
  if (includeClips) summary.quick = await quickClips(folder, budget);
  const takes = [];
  for await (const { receipt, size, read } of input ? localFiles(input) : remoteFiles()) {
    if (!Number.isSafeInteger(size) || size < 44 || size > MAX_SIZE) throw new Error("Invalid recording size");
    const file = path.join(folder, "studio", receipt, "summary.json");
    let meta;
    if (await exists(file)) {
      meta = JSON.parse(await readFile(file, "utf8"));
      if (meta.schema!==4 && (meta.schema!==3 || meta.moments.some(m=>m.id && m.label==="fn")))
        throw Error("Older split or unchecked misses. Export to a fresh private directory");
      if (meta.receipt !== receipt || !["train", "validation", "eval"].includes(meta.split)) throw new Error("Invalid cache");
      if (input && digest(await read()) !== meta.source_sha256) throw new Error("Local source changed");
    } else {
      const bytes = await read();
      if (bytes.length !== size) throw new Error("Incomplete recording");
      meta = await saveTake(folder, receipt, bytes, budget);
      summary.new_sessions++;
    }
    summary.sessions++;
    summary[meta.split + "_clips"] += meta.moments.filter(m => m.id).length;
    summary.adjusted += Number(meta.adjusted);
    summary.unmatched += Number(!["matched", "adjusted"].includes(meta.verification));
    summary.unrated += meta.counts.unrated;
    takes.push(meta);
  }
  takes.sort((a, b) => b.started.localeCompare(a.started));
  const page = trainingPage(takes);
  const index = path.join(folder, "studio", "training-" + digest(page).slice(0, 12) + ".html");
  await save(index, page, budget);
  return { ...summary, index };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const { values } = parseArgs({ options: {
    destination: { type: "string" }, input: { type: "string" }, legacy: { type: "boolean" },
    "include-clips": { type: "boolean" }, "max-mib": { type: "string" }, "reserve-gib": { type: "string" }, help: { type: "boolean" },
  } });
  if (!values.destination || values.help) {
    console.log("node tools/recordings.mjs --destination PRIVATE_HUMAN_DIR [--input LOCAL_IWR_DIR | --legacy | --include-clips] [--max-mib 256] [--reserve-gib 1]");
    if (!values.help) process.exitCode = 2;
  } else {
    const result = await exportTakes({
      destination: values.destination, input: values.input, legacy: values.legacy, includeClips: values["include-clips"], maxMiB: Number(values["max-mib"] ?? 256),
      reserveGiB: Number(values["reserve-gib"] ?? 1),
    });
    console.log(result);
  }
}
