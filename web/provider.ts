import type { Env } from "./worker.ts";
import { shipped } from "./registry.ts";
import { release } from "./insights.ts";
import { type Units,wavMs } from "./pricing.ts";

type Tool="synthesis"|"alignment"|"transcription"|"sandbox";

// Standalone experiments in Forge, Studio and the legacy evaluator are
// reported separately. No provider input, response or private name belongs
// in the cost event. Only known detector names can get a public dimension.
export async function provider(env:Env,stage:Tool,target:unknown,invoke:()=>Promise<Response>,units:Units={}) {
  const word=typeof target==="string" && shipped.includes(target) ? target : "shared";
  const lab=env.LAB.getByName(release);
  const n=await lab.beginTool(word,stage);
  const start=Date.now();
  let ok=false, priced=false;
  try {
    const result=await invoke();
    ok=result.ok;
    if (!ok) return result;
    if (stage==="sandbox") {
      priced=true;
      return result;
    }
    // These responses are small. Read once and recreate the response for
    // the existing handler. Missing telemetry must not drop the audio.
    const bytes=await result.arrayBuffer();
    units.responseBytes=bytes.byteLength;
    if (stage==="synthesis") {
      const duration=wavMs(bytes);
      if (duration) { units.ttsMs=duration; priced=true; }
    } else {
      try {
        const {duration,usage}=JSON.parse(new TextDecoder().decode(bytes));
        const ms=Number.isFinite(duration) && duration>0 ? Math.round(1000*duration) : units.audioMs;
        if (ms>0 && Number.isSafeInteger(ms)) {
          units[stage==="alignment"?"whisperMs":"transcriptionMs"]=ms;
          priced=true;
        }
        if (Number.isSafeInteger(usage?.input_tokens) && usage.input_tokens>=0) units.speechInput=usage.input_tokens;
        if (Number.isSafeInteger(usage?.output_tokens) && usage.output_tokens>=0) units.speechOutput=usage.output_tokens;
      } catch { ok=false; }
    }
    return new Response(bytes,{headers:result.headers,status:result.status});
  } catch (error) {
    ok=false;
    throw error;
  } finally {
    const elapsed=Date.now()-start;
    if (stage==="sandbox") {
      units.containerMs=Math.max(10,Math.ceil(elapsed/10)*10);
      units.containerCalls=1;
    } else units.speechCalls=1;
    if (!priced) units.unpriced=1;
    // When accounting storage is interrupted, keep the pending estimate
    // visible. Retrying a successfully billed provider call would cost more.
    await lab.finishTool(n,word,{...units,elapsedMs:elapsed,workerRequests:1,objectRequests:2},!ok)
      .catch(()=>console.warn("Pending usage record",stage));
  }
}

export async function audioUnits(file:Blob):Promise<Units> {
  return {inputBytes:file.size,audioMs:wavMs(await file.slice(0,4096).arrayBuffer(),file.size)};
}
