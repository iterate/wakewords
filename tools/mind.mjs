// Compile a tiny, immutable Worker tree. A snapshot of the whole source
// repo would bring 60+ MB of video and training artifacts into each loader.
import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { widgetHTML } from "./widget.mjs";
import { trainerId } from "./sandbox.mjs";
import { events, outbound } from "../mind/events.ts";

export async function bundle(entry="mind/app.ts") {
  const result=await build({
    entryPoints:[entry],bundle:true,format:"esm",platform:"neutral",target:"es2023",
    external:["cloudflare:*","iterate/*","node:*"],write:false,
    define:{WIDGET_HTML:JSON.stringify(await widgetHTML()),TRAINER_ID:JSON.stringify(trainerId)},legalComments:"none",
    plugins:[{name:"compiled-wasm",setup(build) {
      build.onResolve({filter:/wakeword\.wasm$/},()=>({path:"./wakeword.wasm",external:true}));
    }}],
  });
  return {"worker.js":result.outputFiles[0].contents,"wakeword.wasm":readFileSync("web/public/wakeword.wasm")};
}
const url="https://git.iterate.com/repos/wakewords";
const ref="refs/heads/userspace";
const git=(args,input)=>execFileSync("git",args,{input,encoding:"utf8",env:{...process.env,GIT_TERMINAL_PROMPT:"0"}}).trim();
export async function publish() {
  const files=await bundle();
  const rows=Object.entries(files).map(([name,buf])=>"100644 blob "+git(["hash-object","-w","--stdin"],buf)+"\t"+name);
  const tree=git(["mktree"],rows.join("\n")+"\n");
  const parent=git(["ls-remote",url,ref]).split(/\s/)[0];
  if(parent) {
    git(["fetch","-q",url,ref]);
    if(git(["rev-parse",parent+"^{tree}"])===tree) return parent;
  }
  const oid=git(["commit-tree",tree,...(parent?["-p",parent]:[]),"-m","Wake Words runtime "+tree.slice(0,12)]);
  git(["push","-q",url,oid+":"+ref]);
  return oid;
}
export function spec(commitOid) {
  if(!/^[0-9a-f]{40}$/.test(commitOid)) throw Error("Expected runtime commit");
  return {source:["itx",["cd","/"],"repos",["get","/repos/wakewords"],["files",{commitOid}]],
    mainModule:"worker.js",cacheKey:"wakewords:"+commitOid};
}
export async function install(root,oid) {
  const app=root.cd("/wakewords");
  const code=spec(oid);
  if(!await app.rewriteRules.get("itx.fetch")) await app.append(outbound);
  await app.processors.enable("app",{...code,className:"WakeWords",consumes:events});
  // Replacing a loaded processor can invalidate the first facet call.
  // Reacquire only for that transition and only repeat the idempotent write.
  const configure=()=>app.facets.get("app").configure({...code,className:"Coach"});
  try { await configure(); }
  catch(error) {
    if (error.code!=="FACET_RESTARTED") throw error;
    await configure();
  }
  return await app.facets.get("app").status();
}

if(import.meta.main) {
  const mode=process.argv[2]||"status";
  if(!["install","status","board"].includes(mode)) throw Error("Expected install, board or status");
  const {connectMind}=await import(process.env.ITERATE_SDK||"iterate/node");
  const address="iterate.iterate.com";
  const connection=await connectMind({address,signIn:false});
  try {
    const root=connection.itx;
    if((await root.whoami()).mindSlug!==address) throw Error("Unexpected mind");
    if(mode==="install") {
      const {prepare}=await import("./sandbox.mjs");
      console.log(await prepare(root));
      console.log(await install(root,await publish()));
    }
    if(mode==="status") {
      const route=await root.fetchRoutes.match({url:"https://wakewords.iterate.com/api/progress",headers:{}});
      const paths=(await root.contexts.list({under:"/wakewords"})).map(c=>c.path).sort();
      console.log({...await root.cd("/wakewords").facets.get("app").status(),
        publicTarget:route?.target,contexts:paths.length,paths});
    } else {
      const {board}=await import("./board.mjs");
      console.log(await board(root));
    }
  } finally {connection[Symbol.dispose]();}
}
