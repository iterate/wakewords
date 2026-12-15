import { audioCheck,limits,measure,neuralRecipe } from "./readout.ts";
import { Meter,sandbox } from "./meter.ts";
import type { Units } from "./pricing.ts";
import type { Dataset,Row } from "./dataset";
import { sha256 } from "./public/js/recording.js";
import { assemble } from "./public/js/bundle.js";
import { clipKey,selectAudio,examplesOf } from "./dataset.ts";

const positive=(row:Row)=>row.label==="tp" || row.label==="fn";

// Volunteers label a whole clip. Its end can include a long command
// or silence. Without a word boundary, a timing score would be spurious.
// Count one wake on a positive, none on a negative, and omit skipped
// examples from both the denominator and the cohort fingerprint.
export function scoredClips(validation:Row[],results:unknown) {
  if (!Array.isArray(results)) return [];
  const triggers=new Map<string,number>();
  for (const r of results) {
    if (!Number.isSafeInteger(r?.triggers) || r.triggers<0 || triggers.has(r.id)) return [];
    triggers.set(r.id,r.triggers);
  }
  const rows=validation.filter(r=>r.split==="validation" && triggers.has(r.digest));
  if (rows.length!==triggers.size) return [];
  return rows.map(r=>({...r,fired:positive(r) ? triggers.get(r.digest)===1 : triggers.get(r.digest)!==0}));
}

// Only a screened training clip can receive gain. Look for sustained
// speech over a quiet floor. Never amplify a click, steady hiss or DC.
export function trainingAudio(bytes:Uint8Array,screened:boolean) {
  const pcm=new Int16Array(bytes.buffer,bytes.byteOffset,bytes.length/2);
  if (pcm.length<3200) return;
  let energy=0;
  const minimum=pcm.length*(32768*.002)**2;
  for (const v of pcm) if ((energy+=v*v)>=minimum) return bytes;
  if (!screened || energy<minimum/4) return;
  let loud=0, quiet=0;
  for (let i=0;i+320<=pcm.length;i+=320) {
    let power=0,lo=0,hi=0;
    for (let j=i;j<i+320;j++) {
      const x=pcm[j];
      power+=x*x;
      lo=Math.min(lo,x);
      hi=Math.max(hi,x);
    }
    if (power>=320*(32768*.003)**2 && lo<0 && hi>0) loud++;
    if (power<=320*(32768*.00025)**2) quiet++;
  }
  if (loud<3 || quiet<Math.floor(pcm.length/320)/10 || pcm.some(v=>Math.abs(v)>16383)) return;
  return new Uint8Array(pcm.map(v=>v*2).buffer);
}

// This trainer is the single-head C99 network. It has a different file
// format from the serving detector. Do not feed it a multi-head pack.
export async function trainNetwork(data:Dataset,bucket:R2Bucket,word:string,light:boolean,
  invoke:(request:Request)=>Promise<Response>,bill=new Meter()) {
  const train=selectAudio(data.fold(word,"train"),limits.trainPerClass);
  if (!train.some(positive) || train.every(positive)) return "Needs public examples of both classes";
  const validation=selectAudio(data.fold(word,"validation"),limits.validationPerClass);
  const recipe=neuralRecipe(word,light);
  const inputs=examplesOf(train);
  const source=await sha256(new TextEncoder().encode(JSON.stringify({recipe,inputs})));
  if (data.trained(word,source)) return "Already released";
  const classes=new Set<boolean>();
  const adjustments:{id:string,gain:number,sha256:string}[]=[];
  const samples=async(rows:Row[])=>{
    const result=[];
    for (const row of rows) {
      const obj=await bucket.get(clipKey(row.digest));
      if (!obj) throw Error("Clip unavailable");
      let sound:Uint8Array=new Uint8Array(await obj.arrayBuffer()).subarray(44);
      if (await sha256(sound)!==row.digest) throw Error("Corrupt clip");
      if (row.split==="train") {
        const prepared=trainingAudio(sound,Boolean(row.screened));
        if (prepared) classes.add(positive(row));
        if (prepared && prepared!==sound) {
          adjustments.push({id:row.digest,gain:2,sha256:await sha256(prepared)});
          sound=prepared;
        }
      }
      let raw="";
      for(let i=0;i<sound.length;i+=8192) raw+=String.fromCharCode(...sound.subarray(i,i+8192));
      result.push({id:row.digest,pcm16_b64:btoa(raw),is_pos:positive(row),
        speaker_id:row.digest,word_end_ms:-1});
    }
    return result;
  };
  const offered=await samples(train);
  if (classes.size<2) return audioCheck;
  const body=JSON.stringify({...recipe,samples:offered,eval_samples:await samples(validation)});
  const stillCurrent=()=>JSON.stringify(examplesOf(selectAudio(data.fold(word,"train"),limits.trainPerClass)))===JSON.stringify(inputs) &&
    JSON.stringify(examplesOf(selectAudio(data.fold(word,"validation"),limits.validationPerClass)))===JSON.stringify(examplesOf(validation));
  if (!stillCurrent()) throw Error("Dataset changed");
  bill.add({trainingClips:train.length,validationClips:validation.length,requestBytes:body.length});
  const response=await sandbox(bill,()=>invoke(new Request("http://container/train",{method:"POST",body,
    headers:{"Content-Type":"application/json"},signal:AbortSignal.timeout(90000)})));
  if (!response.ok) throw Error("Trainer HTTP "+response.status);
  const result=await response.json<any>();
  if (Number.isSafeInteger(result.train_ms) && result.train_ms>=0) bill.add({fitMs:result.train_ms});
  // The trainer checks the originals before creating extra examples.
  // A capacity drop can be an original or an augmentation, so in that
  // case we cannot infer how many original recordings reached the fit.
  const sampleCounts:Units={};
  for (const [name,n] of Object.entries({rejectedClips:result.rejected_sanity,droppedExamples:result.dropped_cap,
    positiveExamples:result.train_pos,negativeExamples:result.train_neg,bankClips:result.neg_bank_clips}))
    if (typeof n==="number" && Number.isSafeInteger(n) && n>=0) sampleCounts[name]=n;
  if (sampleCounts.droppedExamples===0 && sampleCounts.rejectedClips<=train.length)
    sampleCounts.acceptedClips=train.length-sampleCounts.rejectedClips;
  bill.add(sampleCounts);
  if (sampleCounts.positiveExamples===0 || sampleCounts.negativeExamples===0) return audioCheck;
  const bytes=Uint8Array.from(atob(result.ikww_b64),c=>c.charCodeAt(0));
  if (bytes.length!==30484 || bytes[8]!==1 || await sha256(bytes)!==result.sha256) throw Error("Invalid detector");
  assemble([{name:word,bytes}]); // validates model name, version, length and CRC
  if (!sampleCounts.positiveExamples || !sampleCounts.negativeExamples) throw Error("Missing training counts");
  if (!stillCurrent()) throw Error("Dataset changed");
  const checked=scoredClips(validation,result.metrics?.clip_results);
  const metrics=checked.length ? {protocol:"one-wake-v1",...measure(checked)} : null;
  const heldOut=examplesOf(checked);
  const cohort=await sha256(new TextEncoder().encode(JSON.stringify(heldOut)));
  return data.publish(bucket,word,"ikww1",bytes,{recipe,source,inputs,heldOut,cohort,sampleCounts,
    ...(adjustments.length ? {adjustments} : {}),
    validationBrowsers:new Set(checked.map(r=>r.group)).size,validationOffered:validation.length,
    train:train.length,validation:checked.length,metrics});
}
