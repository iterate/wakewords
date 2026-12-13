import { limits,neuralRecipe } from "./readout.ts";
import { count,sandbox } from "./meter.ts";
import type { Dataset,Row } from "./dataset";
import { sha256 } from "./public/js/recording.js";
import { assemble } from "./public/js/bundle.js";
import { clipKey,selectAudio,examplesOf } from "./dataset.ts";

const positive=(row:Row)=>row.label==="tp" || row.label==="fn";

// This trainer is the single-head C99 network. It has a different file
// format from the serving detector. Do not feed it a multi-head pack.
export async function trainNetwork(data:Dataset,bucket:R2Bucket,word:string,light:boolean,
  invoke:(request:Request)=>Promise<Response>) {
  const train=selectAudio(data.fold(word,"train"),limits.trainPerClass);
  if (!train.some(positive) || train.every(positive)) return "Needs public examples of both classes";
  const validation=selectAudio(data.fold(word,"validation"),limits.validationPerClass);
  const recipe=neuralRecipe(word,light);
  const inputs=examplesOf(train);
  const source=await sha256(new TextEncoder().encode(JSON.stringify({recipe,inputs})));
  if (data.trained(word,source)) return "Already released";
  const samples=async(rows:Row[])=>{
    const result=[];
    for (const row of rows) {
      const obj=await bucket.get(clipKey(row.digest));
      if (!obj) throw Error("Clip unavailable");
      const sound=new Uint8Array(await obj.arrayBuffer()).subarray(44);
      if (await sha256(sound)!==row.digest) throw Error("Corrupt clip");
      let raw="";
      for(let i=0;i<sound.length;i+=8192) raw+=String.fromCharCode(...sound.subarray(i,i+8192));
      result.push({id:row.digest,pcm16_b64:btoa(raw),is_pos:positive(row),
        speaker_id:row.digest,word_end_ms:-1});
    }
    return result;
  };
  const body=JSON.stringify({...recipe,samples:await samples(train),eval_samples:await samples(validation)});
  const stillCurrent=()=>JSON.stringify(examplesOf(selectAudio(data.fold(word,"train"),limits.trainPerClass)))===JSON.stringify(inputs) &&
    JSON.stringify(examplesOf(selectAudio(data.fold(word,"validation"),limits.validationPerClass)))===JSON.stringify(examplesOf(validation));
  if (!stillCurrent()) throw Error("Dataset changed");
  count({trainingClips:train.length,validationClips:validation.length,requestBytes:body.length});
  const response=await sandbox(()=>invoke(new Request("http://container/train",{method:"POST",body,
    headers:{"Content-Type":"application/json"},signal:AbortSignal.timeout(90000)})));
  if (!response.ok) throw Error("Trainer HTTP "+response.status);
  const result=await response.json<any>();
  if (Number.isSafeInteger(result.train_ms) && result.train_ms>=0) count({fitMs:result.train_ms});
  const bytes=Uint8Array.from(atob(result.ikww_b64),c=>c.charCodeAt(0));
  if (bytes.length!==30484 || bytes[8]!==1 || await sha256(bytes)!==result.sha256) throw Error("Invalid detector");
  assemble([{name:word,bytes}]); // validates model name, version, length and CRC
  if (!stillCurrent()) throw Error("Dataset changed");
  const {pos_total,pos_timely,neg_total,neg_rej}=result.metrics || {};
  const metrics=[pos_total,pos_timely,neg_total,neg_rej].every(x=>x===null || Number.isFinite(x))
    ? {pos_total,pos_timely,neg_total,neg_rej} : null;
  const heldOut=examplesOf(validation);
  const cohort=await sha256(new TextEncoder().encode(JSON.stringify(heldOut)));
  return data.publish(bucket,word,"ikww1",bytes,{recipe,source,inputs,heldOut,cohort,
    validationBrowsers:new Set(validation.map(r=>r.group)).size,
    train:train.length,validation:validation.length,metrics});
}
