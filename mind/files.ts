// Only binary storage, aggregate metric writes and private grants
// cross this link. All routing, validation, training and projection happen here.
import type { Batch } from "./metrics.ts";
export const origin="https://wakewords.iterate.com";
export const asset={fetch:(url:string|Request)=>files("pack",new URL(typeof url==="string"?url:url.url).pathname)} as Fetcher;
const utf8=new TextEncoder();
export function encode(data:unknown) {
  return btoa(String.fromCharCode(...utf8.encode(JSON.stringify(data))));
}
export function decode(value:string) {
  return JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(value),c=>c.charCodeAt(0))));
}
async function files(op:string,key="",options:object={},body?:BodyInit) {
  const response=await fetch(origin+"/__wakewords/files",{
    method:"POST",redirect:"manual",body,
    headers:{Authorization:'Bearer getSecret("/secrets/wakewords-files")',"X-Wake-Files":encode({op,key,options})},
  });
  if (!response.ok) throw Error("File service "+op+" failed ("+response.status+")");
  return response;
}
export async function read<T>(op:string,key="",options:object={}) {
  return (await files(op,key,options)).json<T>();
}
const dates=(v:any)=>v && {...v,uploaded:new Date(v.uploaded)};
export const bucket={
  async list({prefix="",...opts}:R2ListOptions={}) {
    const page=await read<any>("list",prefix,opts);
    return {...page,objects:page.objects.map(dates)};
  },
  async head(key:string) { return dates(await read("head",key)); },
  async put(key:string,bytes:BodyInit,{onlyIf,...opts}:R2PutOptions={}) {
    const r=await files("put",key,{...opts,once:!!onlyIf},bytes);
    return dates(await r.json());
  },
  async get(key:string,options?:R2GetOptions) {
    const r=await files("get",key,options);
    const metadata=r.headers.get("X-Wake-Info");
    if (!metadata) { await r.body?.cancel(); return null; }
    return {...dates(decode(metadata)),body:r.body,arrayBuffer:()=>r.arrayBuffer(),json:()=>r.json()};
  },
} as unknown as R2Bucket;
export async function writeMetrics(batch:Batch) {
  const r=await files("metrics","",{},JSON.stringify(batch));
  if (!await r.json()) throw Error("Measurement not acknowledged");
}
