#!/usr/bin/env node
// Rebuild one private checkpoint without looking at any unrelated take.
import { pathToFileURL } from "node:url";
import { readObject } from "./recordings.mjs";
import { readPack, loadWasmModule } from "../test/lib/shipped-path.mjs";
import { engineFrom } from "../web/replay.js";
import { SHARED_WORDS } from "../web/recordings.ts";
import { examples } from "../web/features.js";
import { calibrationRecipe } from "../web/recipe.ts";
import { fit } from "../web/readout.ts";
import { describe, modelKey } from "../web/dataset.ts";

export async function reproduce(word,digest,read=readObject) {
  if (!SHARED_WORDS.has(word) || !/^[a-f0-9]{64}$/.test(digest)) throw Error("Expected WORD CHECKPOINT_SHA256");
  const saved = JSON.parse(await read(modelKey(word,digest)));
  const { manifest, weights } = saved;
  if (!Array.isArray(manifest) || manifest.length<2 || manifest.length>1024) throw Error("Invalid training set");
  // Verify the whole recipe and manifest against the requested ID before
  // fetching any audio. Re-read each referenced take exactly once.
  const {epochs,step,ridge}=saved.recipe || {};
  const recipe=calibrationRecipe({epochs,step,ridge});
  const expected = await describe(word,manifest,recipe);
  if (expected.digest!==digest || JSON.stringify({...expected.input,weights})!==JSON.stringify(saved)) {
    throw Error("Checkpoint identity mismatch");
  }
  const rows = new Map();
  const wanted = new Map(manifest.map(row=>[row.digest,row]));
  const detector = { pack:readPack(), engine:engineFrom(await loadWasmModule()) };
  const keys = new Set(manifest.map(m=>m.key));
  for (const key of keys) {
    if (!/^private-recordings\/v2\/[a-f0-9]{64}\.iwr$/.test(key)) throw Error("Invalid training key");
    for (const row of await examples(key,await read(key),()=>detector)) {
      if (row.split!=="train") throw Error("Holdout in training set");
      const claimed = wanted.get(row.digest);
      if (row.word===word && claimed?.key===key && claimed.start===row.start) {
        if (row.open && claimed.recordedLabel===row.label &&
            (row.fired ? ["tp","fp"] : ["fn","tn"]).includes(claimed.label)) {
          row.recordedLabel=row.label;
          row.label=claimed.label;
        }
        rows.set(row.digest,row);
      }
    }
  }
  const train = manifest.map(({digest},i)=>{
    if (!rows.has(digest) || i>0 && digest<=manifest[i-1].digest) throw Error("Missing or duplicate example");
    return rows.get(digest);
  });
  if ((await describe(word,train,recipe)).digest!==digest) throw Error("Training labels or windows changed");
  const actual = fit(train,recipe);
  if (!actual || !Array.isArray(weights) || actual.length!==weights.length ||
      actual.some((v,i)=>!Number.isFinite(weights[i]) || Math.abs(v-weights[i])>1e-12)) {
    throw Error("Rebuilt weights differ");
  }
  return { word, digest, takes:keys.size, windows:train.length, exact:actual.every((v,i)=>v===weights[i]) };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  console.log(await reproduce(process.argv[2], process.argv[3]));
}
