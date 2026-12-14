import { array, choice, model, object, respond } from "./agent.ts";
import { clipKey, type Dataset } from "./dataset.ts";
import instructions from "./generated/instructions.mjs";
import { Meter } from "./meter.ts";
import { sha256, clipWav } from "./public/js/recording.js";

const reasons=["no_speech","cut_off","overlap","distortion","privacy","uncertain"];
const ms={type:"integer"};
const schema=object({clips:array({number:ms,action:choice("keep","trim","discard"),heard:choice("address","other","unsure"),
  reason:choice("usable","padding",...reasons),startMs:ms,endMs:ms})});
type Verdict={number:number,heard:"address"|"other"|"unsure",action:"keep"|"trim"|"discard",reason:string,startMs:number,endMs:number};
export type Decision={hash:string,label:string,state:Verdict["action"],reason:string,
  audio?:string,lo?:number,hi?:number};
export type Candidate={hash:string,label:string};

// The model can suggest a crop, never cut speech. Retain *both* the
// proposed interval and every loud sample, plus 160 ms on each side.
export function quietCrop(pcm:Int16Array,start:number,end:number) {
  let lo=start*16, hi=end*16;
  for (let i=0;i<pcm.length;i++) if (Math.abs(pcm[i])>96) {
    lo=Math.min(lo,i);
    hi=Math.max(hi,i+1);
  }
  lo=Math.max(0,Math.floor(lo/160)*10-160);
  hi=Math.min(pcm.length/16,Math.ceil(hi/160)*10+160);
  if (hi-lo<400 || pcm.length/16-(hi-lo)<80) return;
  return {lo,hi,sound:pcm.subarray(lo*16,hi*16)};
}

function valid(v:Verdict,i:number,length:number) {
  if (v?.number!==i+1 || !["address","other","unsure"].includes(v.heard)) return false;
  if (v.action==="trim") return v.reason==="padding" &&
    Number.isSafeInteger(v.startMs) && Number.isSafeInteger(v.endMs) &&
    v.startMs>=0 && v.startMs<v.endMs && v.endMs<=length;
  return v.startMs===0 && v.endMs===0 && ((v.action==="keep" && v.reason==="usable") ||
    (v.action==="discard" && reasons.includes(v.reason)));
}

export async function screen(key:string,word:string,batch:Candidate[],data:Dataset,bucket:R2Bucket,bill=new Meter()) {
  const content:object[]=[];
  const sounds:Int16Array[]=[];
  for (const {hash} of batch) {
    const item=await bucket.get(clipKey(hash));
    if (!item || item.size>80044 || item.size<6444) throw Error("Missing clip");
    const pcm=new Int16Array(await item.arrayBuffer(),44);
    if (await sha256(pcm)!==hash) throw Error("Corrupt clip");
    const wav=clipWav(pcm);
    let binary="";
    for (let i=0;i<wav.length;i+=8192) binary+=String.fromCharCode(...wav.subarray(i,i+8192));
    // Hide both the prompt and the game’s verdict from the listener.
    content.push({type:"input_text",text:JSON.stringify({word:word.replaceAll("_"," "),number:sounds.length+1,
      durationMs:pcm.length/16})},{type:"input_audio",audio_url:"data:audio/wav;base64,"+btoa(binary)});
    sounds.push(pcm);
  }
  if (!data.current(word,batch)) throw Error("Samples changed");
  bill.add({audioClips:sounds.length,audioMs:sounds.reduce((ms,s)=>ms+s.length/16,0)});
  const {value,used}=await respond(key,{
    model,store:false,reasoning:{effort:"low"},max_output_tokens:1800,
    instructions:instructions.screen,input:[{role:"user",content}],
    text:{format:{type:"json_schema",name:"clip_review",strict:true,schema}},
  },bill);
  const verdicts:Verdict[]=value?.clips;
  if (!Array.isArray(verdicts) || verdicts.length!==batch.length ||
      !verdicts.every((v,i)=>valid(v,i,sounds[i].length/16))) throw Error("Invalid clip review");
  const decisions:Decision[]=[];
  for (const [i,v] of verdicts.entries()) {
    const d:Decision={...batch[i],state:v.action,reason:v.reason};
    const expected=d.label==="tp" || d.label==="fn" ? "address" : "other";
    if (d.state!=="discard" && v.heard!==expected) {
      d.state="discard";
      d.reason=v.heard==="unsure" ? "uncertain" : "wrong_label";
    }
    if (d.state==="trim") {
      const crop=quietCrop(sounds[i],v.startMs,v.endMs);
      if (crop) {
        d.audio=await sha256(crop.sound);
        d.lo=crop.lo; d.hi=crop.hi;
        await bucket.put(clipKey(d.audio),clipWav(crop.sound),{onlyIf:new Headers({"If-None-Match":"*"})});
      } else {
        d.state="keep"; d.reason="usable";
      }
    }
    decisions.push(d);
  }
  const result=data.accept(word,decisions,used);
  bill.add({clipsKept:result.kept,clipsTrimmed:result.trimmed,clipsDiscarded:result.discarded,confirmedMisses:result.confirmed});
  return {...result,model:used};
}
