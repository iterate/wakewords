import { clipKey } from "./dataset.ts";
import inventory from "./public/packs/models.json" with {type:"json"};
import { slug,shipped } from "./registry";
import type { Env } from "./worker";
import { release } from "./insights";

const files = new Map(Object.entries({...inventory.files, [inventory.archive.name]:inventory.archive})
  .map(([path,asset])=>[asset.sha256+"."+path.split(".").pop(),path.split("/").join("-")]));
const noStore = { "Cache-Control":"no-store","Access-Control-Allow-Origin":"*" };
const missing = () => new Response("Not found",{status:404,headers:noStore});
const json = (data:unknown) => Response.json(data,{headers:noStore});

// iOS media controls probe the first two bytes and seek using byte ranges.
// Each approved clip fits in 80,044 bytes. Recheck visibility on every read.
export async function audio(request:Request,bucket:R2Bucket,id:string,headers:Record<string,string>) {
  const file=await bucket.get(clipKey(id));
  if (!file || file.size>80044) return new Response(null,{status:404,headers});
  const h={...headers,"Content-Type":"audio/wav","Accept-Ranges":"bytes",
    "X-Content-Type-Options":"nosniff","Content-Length":String(file.size)};
  if (request.method==="HEAD") return new Response(null,{headers:h});
  const range=request.headers.get("Range")?.match(/^bytes=(\d*)-(\d*)$/);
  if (!range) return new Response(file.body,{headers:h});
  const start=range[1]?Number(range[1]):Math.max(0,file.size-Number(range[2]));
  const end=range[1] && range[2]?Math.min(file.size-1,Number(range[2])):file.size-1;
  if (start>end) return new Response(null,{status:416,headers:{...headers,"Content-Range":"bytes */"+file.size}});
  return new Response((await file.arrayBuffer()).slice(start,end+1),{status:206,headers:{...h,
    "Content-Range":"bytes "+start+"-"+end+"/"+file.size,"Content-Length":String(end-start+1)}});
}

// Audio is revocable at the application boundary. A digest alone never
// grants access. The current, explicitly public projection must include it.
export async function openData(request:Request,env:Env) {
  const url=new URL(request.url);
  if (request.method!=="GET" && request.method!=="HEAD") return new Response(null,{status:405});
  const lab=env.LAB.getByName(release);
  if (url.pathname==="/api/open") return json({ ...inventory, words:shipped });
  const method=url.pathname.match(/^\/api\/open\/methods\/([a-f0-9]{64})\.md$/);
  if (method) {
    const source=await lab.method(method[1]);
    if (!source) return missing();
    return new Response(request.method==="HEAD" ? null : source,{headers:{...noStore,
      "Content-Type":"text/markdown; charset=utf-8","X-Content-Type-Options":"nosniff",
      "Cache-Control":"public, max-age=31536000, immutable"}});
  }
  const cost=url.pathname.match(/^\/api\/open\/costs\/([a-z0-9_]+)$/);
  if (cost) {
    const word=cost[1], before=Number(url.searchParams.get("before") || 0), runBefore=Number(url.searchParams.get("runBefore") || 0);
    if (!slug(word) || ![before,runBefore].every(n=>Number.isSafeInteger(n) && n>=0)) return missing();
    const report=await lab.costs(word,before,runBefore,url.searchParams.get("log")==="1");
    return report ? json(report) : missing();
  }
  const parts=url.pathname.match(/^\/api\/open\/(networks|releases|clips)\/([a-z0-9_]+)(?:\/([a-f0-9]{64}))?(?:\.(wav|json|ikww|npz|zip))?$/);
  if (!parts) return missing();
  const [,kind,word,id,ext]=parts;
  let name="", key="";
  if (kind==="networks") {
    const filename=word+"."+ext;
    if (id || !files.has(filename)) return missing();
    key="open/networks/"+filename;
    name=files.get(filename)!;
  } else {
    if (!slug(word)) return missing();
    if (!id && !ext) {
      const after = url.searchParams.get("after") || "";
      if (after && !/^[a-f0-9]{64}$/.test(after)) return missing();
      const requested=url.searchParams.get("build") || "";
      if (requested && !/^[a-f0-9]{64}$/.test(requested)) return missing();
      return json(kind==="clips" ? await lab.clips(word,after) : await lab.releases(word,after,requested));
    }
    if (!id) return missing();
    if (kind==="clips") {
      if (ext!=="wav" || !await lab.visible(word,id)) return missing();
      return audio(request,env.SESSIONS_R2,id,noStore);
    }
    if (!["json","ikww"].includes(ext) || !await lab.published(word,id,ext)) return missing();
    key="open/releases/"+word+"/"+id+"."+ext;
    name=word+"-"+id+"."+ext;
  }
  const blob=await env.SESSIONS_R2.get(key);
  if (!blob) return missing();
  const type=ext==="json" ? "application/json" : "application/octet-stream";
  return new Response(request.method==="HEAD" ? null : blob.body, {headers:{
    ...noStore, "Content-Type":type, "Content-Length":String(blob.size),
    "Content-Disposition":(ext==="json" ? "inline" : "attachment")+'; filename="'+name+'"',
    "X-Content-Type-Options":"nosniff",
    "Cache-Control":"public,max-age=31536000,immutable",
  }});
}
