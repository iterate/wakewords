import type { Env } from "./worker";
import { release } from "./insights";
import { audio } from "./open";
import { registered,slug } from "./registry";

const app="https://wakewords.iterate.com", issuer="https://iterate.iterate.com";
const base={client_id:app,resource:app,redirect_uri:app+"/"};
const session="__Host-word-session", pending="__Host-word-login";
const b64=(bytes:Uint8Array)=>btoa(String.fromCharCode(...bytes)).replaceAll("+","-").replaceAll("/","_").replace(/=+$/,"");
const random=()=>b64(crypto.getRandomValues(new Uint8Array(32)));
const cookie=(name:string,value:string,age:number)=>name+"="+encodeURIComponent(value)+
  "; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age="+age;
const read=(request:Request,name:string)=>{
  const text=request.headers.get("Cookie")?.split(/; */).find(c=>c.startsWith(name+"="));
  try { return decodeURIComponent(text?.slice(name.length+1) || ""); } catch { return ""; }
};

export const privateHeaders={"Cache-Control":"private,no-store","Referrer-Policy":"no-referrer",
  "X-Content-Type-Options":"nosniff","Cross-Origin-Resource-Policy":"same-origin"};
export const answer=(body:object,status=200)=>Response.json(body,{headers:privateHeaders,status});

function go(location:string,...cookies:string[]) {
  const headers=new Headers({...privateHeaders,location});
  for (const c of cookies) headers.append("Set-Cookie",c);
  return new Response(null,{status:303,headers});
}

// Use the existing origin client. Tokens have only identity scope for this
// one site and never enter browser JS, URLs, storage or the agent context.
export async function login(request:Request) {
  const {pathname,origin,searchParams:q}=new URL(request.url);
  if (origin!==app) return answer({error:"Use the wake words website"},403);
  if (pathname==="/api/owner/logout") {
    if (request.method!=="POST" || request.headers.get("Origin")!==app) return answer({error:"Origin"},403);
    return go("/manage",cookie(session,"",0),cookie(pending,"",0));
  }
  if (request.method!=="GET") return answer({error:"GET only"},405);
  if (pathname==="/api/owner/login") {
    const verifier=random(),state="ww-"+random();
    const challenge=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(verifier));
    const query=new URLSearchParams({...base,scope:"identity",state,response_type:"code",
      code_challenge:b64(new Uint8Array(challenge)),code_challenge_method:"S256"});
    return go(issuer+"/oauth2/auth?"+query,cookie(pending,state+"."+verifier,600));
  }
  const [state,verifier]=read(request,pending).split(".");
  const code=q.get("code"),clear=cookie(pending,"",0);
  const fail=()=>go("/manage?signin=failed",clear);
  if (!state || q.get("state")!==state || !verifier || !code || code.length>2048 ||
      q.has("iss") && q.get("iss")!==issuer) return fail();
  try {
    const r=await fetch(issuer+"/oauth2/token",{method:"POST",redirect:"manual",signal:AbortSignal.timeout(12000),
      body:new URLSearchParams({...base,grant_type:"authorization_code",code,code_verifier:verifier})});
    if (!r.ok) return fail();
    const {access_token,expires_in}=await r.json<{access_token:string,expires_in:number}>();
    if (!access_token || typeof access_token!=="string") return fail();
    return go("/manage",clear,cookie(session,access_token,Math.min(Number(expires_in)||3600,86400)));
  } catch { return fail(); }
}

export type Owner={sub:string; words:string[]; reviewProposals?:boolean};
export async function owner(request:Request,env:Env):Promise<Owner|Response> {
  const origin=request.headers.get("Origin");
  const bearer=request.headers.get("Authorization")?.match(/^Bearer (\S+)$/i)?.[1];
  if (origin && origin!==app || !bearer && (new URL(request.url).origin!==app ||
      request.method!=="GET" && origin!==app)) return answer({error:"Origin"},403);
  const token=bearer || read(request,session);
  const denied=()=>answer({error:"Sign in to manage your wake words"},401);
  if (!token || token.length>2048) return denied();
  try {
    const r=await fetch(issuer+"/oauth2/userinfo?resource="+encodeURIComponent(app),{
      headers:{authorization:"Bearer "+token},redirect:"manual",signal:AbortSignal.timeout(8000),
    });
    if (!r.ok) return denied();
    const who=await r.json<{resource:string;member:boolean;sub:string;email?:string}>();
    if (!who.sub || who.resource!==app || who.member!==true) return answer({error:"Members only"},403);
    // No first-visitor claiming. The private binding maps a word to allowed
    // member IDs or verified email addresses. An explicit list overrides '*'.
    const acl=JSON.parse(env.WAKEWORD_OWNERS || "{}");
    const owns=(word:string)=>{
      const allowed=Object.hasOwn(acl,word) ? acl[word] : acl["*"];
      return Array.isArray(allowed) && allowed.some(id=>id===who.sub || !!who.email && id===who.email.toLowerCase());
    };
    const words=registered(env).filter(owns);
    const url=new URL(request.url);
    const requested=url.searchParams.get("word") || url.pathname.split("/")[3] || "";
    if (requested!=="me" && slug(requested) && owns(requested) && !words.includes(requested)) words.push(requested);
    return {sub:who.sub,words,...(owns("*") ? {reviewProposals:true} : {})};
  } catch { return answer({error:"Sign-in unavailable"},503); }
}

export async function manage(request:Request,env:Env,user:Owner) {
  const url=new URL(request.url);
  const path=url.pathname.match(/^\/api\/owner\/([a-z0-9_]+)(?:\/(ask|edit|[a-f0-9]{64}\.wav))?$/);
  if (!path) return answer({error:"Not found"},404);
  const [,word,operation]=path;
  if (!user.words.includes(word)) return answer({error:"Owner only"},403);
  const after=url.searchParams.get("after") || "";
  if (after && !/^[a-f0-9]{64}$/.test(after)) return answer({error:"Invalid page"},400);
  const lab=env.LAB.getByName(release);
  if (request.method==="GET" && !operation) return answer(await lab.manager(word,after));
  if (request.method==="GET" && operation.endsWith(".wav")) {
    const id=operation.slice(0,-4);
    if (await lab.forOwner(word,id)) return audio(request,env.SESSIONS_R2,id,privateHeaders);
    return answer({error:"Clip unavailable"},404);
  }
  if (request.method!=="POST") return answer({error:"Method"},405);
  const bytes=Number(request.headers.get("Content-Length"));
  if (!bytes || bytes>6000 || !request.headers.get("Content-Type")?.startsWith("application/json")) return answer({error:"Expected JSON"},400);
  const input=await request.json<{message?:string,id?:string,action?:string}>().catch(()=>null);
  if (operation==="edit" && typeof input?.id==="string" && /^[a-f0-9]{64}$/.test(input.id) && typeof input.action==="string") {
    return await lab.edit(word,input.id,input.action,user.sub) ? answer({ok:true}) : answer({error:"Invalid sample or label"},400);
  }
  if (operation==="ask" && typeof input?.message==="string" && input.message.trim() && input.message.length<=1500) {
    return await lab.ask(word,input.message.trim(),after) ? answer({ok:true}) : answer({error:"A run is in progress. Try again shortly."},429);
  }
  return answer({error:"Invalid request"},400);
}
