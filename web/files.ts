// The original account owns an unlisted bucket, immutable audio and Analytics
// SQL. The Iterate app requests this small fixed set of operations. No SQL,
// user-supplied request URL, redirects, delete operation or general proxy.
import { benchmarks, publishBenchmarks } from "./insights";
import { publish,type Batch } from "../mind/metrics.ts";
import type { Env } from "./worker";
const encode=(x:unknown)=>btoa(unescape(encodeURIComponent(JSON.stringify(x))));
const decode=(s:string)=>JSON.parse(decodeURIComponent(escape(atob(s))));
const allowed=/^(?:activity\/v1|private-recordings\/v2|private-lab|open\/(?:networks|rated|releases)|clips|ratings|checkpoints)\//;
export const filesPath="/__wakewords/files";
export async function files(req:Request,env:Env) {
  const encoder=new TextEncoder();
  const supplied=encoder.encode(req.headers.get("Authorization")||"");
  const expected=encoder.encode("Bearer "+env.WAKE_FILES);
  if (!env.WAKE_FILES || req.method!=="POST" || supplied.length!==expected.length ||
      !crypto.subtle.timingSafeEqual(supplied,expected)) return new Response(null,{status:404});
  const h={"Cache-Control":"private, no-store"};
  const json=(value:unknown)=>Response.json(value,{headers:h});
  const {op,key,options={}}=decode(req.headers.get("X-Wake-Files")||"");
  if (op==="pack" && /^\/packs\/[\w-]+\.ikww$/.test(key))
    return env.ASSETS.fetch(new URL(key,req.url).href);
  if (op==="grants") return json(JSON.parse(env.WAKEWORD_OWNERS || "{}"));
  if (op==="metrics") {
    const size=Number(req.headers.get("Content-Length"));
    if (!size || size>160000 || req.headers.has("Content-Encoding")) return new Response(null,{status:400});
    const batch=await req.json<Batch>().catch(()=>null);
    return batch && publish(env.WAKE_METRICS,batch) ? json(true) : new Response(null,{status:400});
  }
  if (op==="benchmarks") {
    if (options.publish) publishBenchmarks(env.METRICS);
    return json(await benchmarks(env.ANALYTICS,options.at));
  }
  if(typeof key!=="string") return new Response(null,{status:404});
  const r2=env.SESSIONS_R2;
  if (!allowed.test(key) || key.includes("..")) return new Response(null,{status:403});
  if (op==="list") {
    const result=await r2.list({prefix:key,limit:Math.min(options.limit||500,500),cursor:options.cursor,include:["customMetadata"]});
    return json({objects:result.objects.map(info),truncated:result.truncated,cursor:result.truncated ? result.cursor : undefined});
  }
  if (op==="head") return json(info(await r2.head(key)));
  if (op==="get") {
    const value=await r2.get(key,options.range ? {range:options.range} : {});
    return value ? new Response(value.body,{headers:{...h,"X-Wake-Info":encode(info(value))}}) : json(null);
  }
  if (op==="put" && !key.startsWith("open/networks/")) {
    const value=await r2.put(key,await req.arrayBuffer(),{
      ...(options.once || /^(?:private-recordings|open|clips)\//.test(key) ? {onlyIf:new Headers({"If-None-Match":"*"})} : {}),
      httpMetadata:options.httpMetadata,customMetadata:options.customMetadata,
    });
    return json(info(value));
  }
  return new Response(null,{status:404});
}
function info(v:R2Object|null) {
  if (!v) return null;
  const {key,uploaded,size,customMetadata}=v;
  return {key,uploaded,size,customMetadata};
}
