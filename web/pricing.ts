// Public list prices in billionths of a dollar per unit. Archive each quote
// with the run. Never reconstruct earlier bills with today's price list.
export type Units=Record<string,number>;
export const tariff="2026-12-12";
// The one-off reconstruction always uses this dated speech estimate,
// including after a change to the live tariff.
export const originalSpeech={tariff:"2026-12-12",rates:{
  openaiSamples:0.015*1e9/(60*16000),geminiSamples:25*10000/16000,
}};
export const prices:Units={
  astraInput:8000,astraCached:400,astraWrite30m:10000,astraWrite12h:20000,astraOutput:40000,
  longInput:16000,longCached:800,longWrite30m:20000,longWrite12h:40000,longOutput:60000,
  // Speech/WAV endpoints can omit token usage. Preserve the original
  // duration and mark the result as an approximation in the public report.
  ...originalSpeech.rates,
  ttsMs:250,whisperMs:100,transcriptionMs:50,
  workerRequests:300,objectRequests:150,objectMs:1.5625,readRows:1,writtenRows:1000,
  classA:4500,classB:360,containerMs:4*2.5+8*.07,
};

export function quote(units:Units,rates:Units=prices) {
  let sum=0;
  for (const [key,n] of Object.entries(units)) {
    if (!Number.isFinite(n) || n<0) throw Error("Invalid measured units");
    if (Object.hasOwn(rates,key)) sum+=n*rates[key];
  }
  return Math.round(sum);
}
// Assign the rounding remainder deterministically. All receipts for a
// shared operation must add up to the price of that single operation.
export function allocate(total:number,size:number,i:number) {
  return Math.floor(total/size)+Number(i<total%size);
}
const valid=(n:number)=>Number.isSafeInteger(n) && n>=0 && n<1e9;

// Include all billed output, even for an incomplete or unparsable answer.
// Reasoning is a subset of output. Reads and writes are disjoint subsets
// of input. Retain counts for unknown rates without guessing their price.
export function modelUsage(reply:any):Units {
  const u=reply?.usage, input=u?.input_tokens, output=u?.output_tokens;
  const d=u?.input_tokens_details, cached=d?.cached_tokens, w=d?.cache_write_tokens_details;
  const short=w?.ttl_30m_tokens ?? 0, long=w?.ttl_12h_tokens ?? 0;
  const writes=d?.cache_write_tokens ?? short+long;
  const stats:Units={};
  if (valid(input)) stats.modelInput=input;
  if (valid(d?.audio_tokens)) stats.audioTokens=d.audio_tokens;
  if (valid(output)) stats.modelOutput=output;
  if (valid(u?.output_tokens_details?.reasoning_tokens)) stats.reasoning=u.output_tokens_details.reasoning_tokens;
  if (!valid(input) || !valid(output) || !/^gpt-6\.3-astra(?:-\d{4}-\d\d-\d\d)?$/.test(reply.model || "gpt-6.3-astra") ||
      !["default","standard"].includes(reply.service_tier ?? "default") ||
      ![cached,writes,short,long].every(valid) || short+long!==writes || cached+writes>input) {
    // Preserve only the counters actually returned. An unfamiliar price
    // or incomplete breakdown must not erase evidence or imply a charge.
    for (const [k,n] of Object.entries({unpricedCached:cached,unpricedWrites:d?.cache_write_tokens,
      unpricedWrite30m:w?.ttl_30m_tokens,unpricedWrite12h:w?.ttl_12h_tokens}))
      if (valid(n)) stats[k]=n;
    return {...stats,unpriced:1};
  }
  const prefix=input>272000 ? "long" : "astra";
  return {...stats,[prefix+"Input"]:input-cached-writes,[prefix+"Cached"]:cached,
    [prefix+"Write30m"]:short,[prefix+"Write12h"]:long,[prefix+"Output"]:output};
}

// Read the returned PCM payload, including streaming WAVs with placeholder
// lengths and encoders that add a metadata chunk before the samples.
export function wavMs(buffer:ArrayBuffer,byteLength=buffer.byteLength) {
  const view=new DataView(buffer);
  if (buffer.byteLength<44 || view.getUint32(0)!==0x52494646 || view.getUint32(8)!==0x57415645) return 0;
  let rate=0;
  for (let at=12;at+8<=buffer.byteLength;) {
    const tag=view.getUint32(at), size=view.getUint32(at+4,true);
    at+=8;
    if (tag===0x666d7420 && size>=16 && at+16<=buffer.byteLength) rate=view.getUint32(at+8,true);
    if (tag===0x64617461 && rate>=8000)
      return Math.round(1000*Math.min(size || Infinity,byteLength-at)/rate);
    at+=size+(size%2);
  }
  return 0;
}
