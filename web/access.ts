import history from "./public/packs/history.json" with {type:"json"};
import catalog from "./public/packs/index.json" with {type:"json"};

// Visiting an archived dashboard can initialize its projection. Keep this
// namespace finite, even when a caller supplies a well-formed digest.
const releases=new Set([...history.runs,...catalog.packs].map(row=>row.sha256));

// The entire public HTTP surface. A matched route never takes an itx
// expression, event type, context path, query text or upstream URL.
// Check both before the service binding and in the userspace app.
export type Scope="read"|"live"|"vote"|"proposal"|"upload"|"status"|"login"|"owner"|"speech";
const routes:readonly [RegExp,string,Scope,number?][]=[
  [/^(?:system|phrases|progress|charts\/(?:scores|training|feedback|runs)|dashboard\/[a-f0-9]{64})$/, "GET", "read"],
  [/^progress\/live$/, "GET", "live"],
  [/^open(?:\/(?:methods\/[a-f0-9]{64}\.md|costs\/[a-z0-9_]{2,24}|networks\/[a-f0-9]{64}\.[a-z0-9]+|(?:clips|releases)\/[a-z0-9_]{2,24}(?:\/[a-f0-9]{64}\.(?:wav|json|ikww|npz|zip))?))?$/, "GET HEAD", "read"],
  [/^(?:packs\/[a-z0-9_]{2,24}\.ikww|models\/[a-z0-9_]{2,24}\/checkpoints(?:\/v\d+\.ikww)?)$/, "GET", "read"],
  [/^events\/[a-f0-9]{64}$/, "POST", "vote", 1536],
  [/^ratings\/[a-f0-9]{64}$/, "GET POST", "vote", 1536],
  [/^proposals$/, "POST", "proposal", 4096],
  [/^contribution-status$/, "POST", "status", 64],
  [/^recordings$/, "POST", "upload", 10*1024*1024],
  [/^models\/[a-z0-9_]{2,24}\/clips$/, "POST", "upload", 128*1024],
  [/^owner\/(?:login|callback)$/, "GET", "login"],
  [/^owner\/logout$/, "POST", "login"],
  [/^(?:owner\/[a-z0-9_]{2,24}(?:\/[a-f0-9]{64}\.wav)?|container\/health)$/, "GET", "owner"],
  [/^owner\/proposals$/, "POST", "owner", 1024],
  [/^owner\/[a-z0-9_]{2,24}\/(?:edit|ask)$/, "POST", "owner", 6000],
  [/^models\/[a-z0-9_]{2,24}\/(?:train|evaluate|promote)$/, "POST", "owner", 4096],
  [/^forge\/tts$/, "POST", "speech", 4096],
  [/^(?:transcribe|forge\/align)$/, "POST", "speech", 1024*1024],
];

export function denied(status:number,error:string) {
  return Response.json({error},{status,headers:{"Cache-Control":"private, no-store",
    "X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer",
    ...(status===429 ? {"Retry-After":"60"}:{})}});
}

export function access(request:Request):Scope|Response {
  const {pathname,origin}=new URL(request.url);
  const {method,headers}=request;
  if (!pathname.startsWith("/api/") || headers.has("Upgrade")) return denied(404,"Not found");
  if (request.url.length>4096) return denied(414,"Request too long");
  const path=pathname.slice(5);
  let found=false;
  for (const [pattern,methods,scope,max] of routes) {
    if (!pattern.test(path)) continue;
    found=true;
    if (!methods.split(" ").includes(method)) continue;
    if (method==="POST") {
      const from=headers.get("Origin");
      if (from && from!==origin) return denied(403,"Origin");
      if (request.body) {
        if (headers.has("Content-Encoding")) return denied(415,"Unsupported encoding");
        const size=Number(headers.get("Content-Length"));
        if (!headers.has("Content-Length") || !Number.isSafeInteger(size) || size<0) return denied(411,"Expected a fixed length");
        if (size>(max??0)) return denied(413,"Request too large");
      }
    }
    if ((path.startsWith("dashboard/") || (scope==="vote" && method==="POST")) &&
        !releases.has(path.split("/")[1])) return denied(404,"Unknown release");
    if (scope==="owner" || scope==="speech") {
      // Cheap early rejection only. owners.ts verifies the credential,
      // OAuth audience, membership, origin and word grant in the app.
      const token=/^Bearer \S{1,2048}$/i.test(headers.get("Authorization") || "");
      if (!token && method==="POST" && headers.get("Origin")!==origin) return denied(403,"Origin");
      if (!token &&
          !/(?:^|; *)__Host-word-session=[^;]+/.test(headers.get("Cookie") || ""))
        return denied(401,"Sign in to manage your wake words");
    }
    return scope==="vote" && method==="GET" ? "read" : scope;
  }
  return found ? denied(405,"Method not allowed") : denied(404,"Not found");
}

// Pass the protocol fields this app uses, never general browser identity,
// platform routing headers or credentials supplied to a public endpoint.
export function narrow(request:Request,scope:Scope) {
  const headers=new Headers();
  for (const name of ["Accept","Origin","Range","Content-Type","Content-Length","X-Exclude-Round"]) {
    const value=request.headers.get(name);
    if (value!==null) headers.set(name,value);
  }
  if (scope==="owner" || scope==="speech") {
    const auth=request.headers.get("Authorization");
    if (auth) headers.set("Authorization",auth);
  }
  if (scope==="login" || scope==="owner" || scope==="speech") {
    const name=scope==="login" ? "__Host-word-login=" : "__Host-word-session=";
    const cookie=request.headers.get("Cookie")?.split(/; */).find(c=>c.startsWith(name));
    if (cookie) headers.set("Cookie",cookie);
  }
  return new Request(request,{headers});
}

// A short-lived edge counter, never a cookie, context or analytics field.
// Keep ordinary shared networks usable and bound costly uploads by size.
const weight:Record<Scope,number>={
  read:1,live:20,vote:4,proposal:200,upload:10,status:4,login:20,owner:10,speech:20,
};
export async function budget(request:Request,scope:Scope,binding:RateLimit) {
  const source=request.headers.get("CF-Connecting-IP") || "unknown";
  const hour=Math.floor(Date.now()/3600000);
  const bytes=new TextEncoder().encode("wakewords/"+hour+"/"+source);
  const digest=await crypto.subtle.digest("SHA-256",bytes);
  const key=scope+"/"+Array.from(new Uint8Array(digest,0,12),b=>b.toString(16).padStart(2,"0")).join("");
  const size=Number(request.headers.get("Content-Length")) || 0;
  const units=scope==="upload" ? Math.max(1,Math.ceil(size/262144)) : 1;
  return (await binding.limit({key,delta:weight[scope]*units})).success;
}
