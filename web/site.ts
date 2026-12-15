import { access,narrow,budget,denied,type Scope } from "./access";
import { allModels } from "./public/js/links.js";
import { candidates } from "./public/js/candidates.js";
import { serveFilm } from "./film";
import { discover, discoveryLinks, pagePreview } from "./discovery";

// The browser verifies the digests in the shipped catalog. Fetching these
// pinned files never needs a manifest, a live context or a working router.
const pinned=new Set([...allModels,...candidates.map(c=>c.pack)]);

export async function site(request:Request,env:{ASSETS:Fetcher;WAKE_LIMIT?:RateLimit},route:(request:Request,scope:Scope)=>Promise<Response>) {
    // Don't relay the shared host's internal error page through the app.
    async function api(r:Request) {
      const scope=access(r);
      if (scope instanceof Response) return scope;
      if (env.WAKE_LIMIT && !await budget(r,scope,env.WAKE_LIMIT))
        return denied(429,"Please try again in a minute.");
      const response=await route(narrow(r,scope),scope).catch(()=>null);
      if (response && (![502,503,504].includes(response.status) ||
          response.headers.get("Content-Type")?.includes("application/json"))) return response;
      return Response.json({error:"Wake Words is reconnecting. Try again shortly."},
        {status:503,headers:{"Cache-Control":"no-store","Retry-After":"30"}});
    }
    const url=new URL(request.url);
    // The count of these requests in edge logs is the entire metric.
    // No context, write, error text, clip or session identifier.
    if (url.pathname.startsWith("/_fault/")) {
      if (url.search || !/^\/_fault\/(intro|film|game|models|audio|save)$/.test(url.pathname)) return denied(404,"Not found");
      if (request.method!=="POST") return denied(405,"POST only");
      if (request.headers.get("Origin")!==url.origin) return denied(403,"Origin");
      // The runtime may represent a zero-length POST as a stream.
      if (request.body && request.headers.get("Content-Length")!=="0") return denied(400,"Empty request required");
      return new Response(null,{status:204,headers:{"Cache-Control":"no-store"}});
    }
    if (url.pathname.startsWith("/api/")) return api(request);
    if (url.pathname==="/" && url.searchParams.get("state")?.startsWith("ww-"))
      return api(new Request(new URL("/api/owner/callback"+url.search,url),request));
    if (url.pathname==="/.well-known/iterate-app") {
      return Response.json({name:"Wake words",icon:"/voice.svg",for:"members",signIn:["passkey"]},
        {headers:{"Cache-Control":"no-store"}});
    }
    const info=await discover(request,url);
    if (info) return info;
    if (/^\/(?:sessions|private-recordings|private-lab|activity|clips)(?:\/|$)/.test(url.pathname))
      return new Response("Not found",{status:404,headers:{"Cache-Control":"private, no-store"}});
    const pack=/^\/packs\/([a-z0-9_]{2,24})\.ikww$/.exec(url.pathname);
    if (pack && !pinned.has(pack[1])) {
      const promoted=await api(new Request(new URL("/api"+url.pathname,url),request));
      if (promoted.status!==404) return promoted;
    }
    // 5. Static assets & minimal routing (/, /propose, /c/:word, /c/:word/join)
    if (url.pathname === "/models" || url.pathname === "/models/") {
      return Response.redirect(new URL("/", url.origin).toString(), 302);
    }
    let assetReq = request;
    if (url.pathname === "/propose" || url.pathname === "/propose/") {
      assetReq = new Request(new URL("/propose.html", url.origin), request);
    } else if (url.pathname === "/forge" || url.pathname === "/forge/") {
      assetReq = new Request(new URL("/forge", url.origin), request);
    } else if (/^\/c\/[a-z0-9_]{2,24}\/?$/.test(url.pathname)) {
      assetReq = new Request(new URL("/campaign", url.origin), request);
    } else if (/^\/c\/[a-z0-9_]{2,24}\/join\/?$/.test(url.pathname)) {
      assetReq = new Request(new URL("/join", url.origin), request);
    }
    const film=url.pathname==="/wakewords.mp4" || url.pathname==="/inline.mp4";
    // A bodyless binding response loses Content-Length on the edge. Pass
    // through the sized stream and let the HTTP server suppress it on HEAD.
    if (film && request.method==="HEAD") assetReq=new Request(request,{method:"GET"});
    const preview=["/","/runs","/charts","/open","/dashboard","/studio"].includes(url.pathname) &&
      ["word","words","panel","test","models","script","source","variant","period"].some(key=>url.searchParams.has(key)) &&
      (request.method==="GET" || request.method==="HEAD");
    if (preview) assetReq=new Request(new URL(url.pathname,url.origin));
    const res = await env.ASSETS.fetch(assetReq);
    const headers = new Headers(res.headers);
    headers.set("Access-Control-Allow-Origin", "*");
    if (url.pathname==="/") {
      headers.set("Link",discoveryLinks);
      headers.append("Vary","Accept");
    }
    if (preview && res.status===200) {
      for (const field of ["Content-Length","Content-Encoding","ETag","Last-Modified"]) headers.delete(field);
      headers.set("Cache-Control","no-cache");
      return new Response(request.method==="HEAD" ? null : pagePreview(await res.text(),url),{headers});
    }
    if (film && res.status === 200) return serveFilm(request, res, headers);
    if (url.pathname.endsWith(".ikww")) {
      headers.set("Content-Type", "application/octet-stream");
      headers.set("Cache-Control", "public, max-age=300");
    } else if (url.pathname.endsWith(".wasm")) {
      headers.set("Content-Type", "application/wasm");
      headers.set("Cache-Control", "public, max-age=3600");
    }
    return new Response(res.body, {
      status: res.status,
      statusText: res.statusText,
      headers,
    });
}
