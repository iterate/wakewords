// Snapshot only the public training view. Use a fresh directory on each
// export so that ejected examples never linger in a new training set.
import { createHash } from "node:crypto";
import { mkdir,writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

export async function snapshot(word,dest,fetcher=fetch,budget=256*1024**2) {
  if (!/^[a-z0-9_]{2,24}$/.test(word) || !dest) throw Error("Usage: node tools/dataset.mjs WORD NEW_DIRECTORY");
  const origin="https://wakewords.iterate.com";
  const base="/api/open/clips/"+word;
  const load=async url=>{
    const response=await fetcher(origin+url,{redirect:"error",signal:AbortSignal.timeout(30000)});
    if (!response.ok) throw Error("Public data changed or unavailable. Retry with a new destination.");
    return response;
  };
  const files=[];
  let after="",release;
  await mkdir(dest);
  do {
    const page=await (await load(base+"?after="+after)).json();
    if (page.word!==word || page.license!=="CC0-1.0" || !/^[a-f0-9]{64}$/.test(page.release) ||
        release && page.release!==release) throw Error("Inconsistent page");
    release=page.release;
    for (const sample of page.clips) {
      const {id,split,label,url}=sample;
      if (!/^[0-9a-f]{64}$/.test(id) || id<=after || url!==base+"/"+id+".wav" ||
          !["train","validation","test"].includes(split) || !["tp","fp","fn","tn"].includes(label)) throw Error("Invalid clip");
      const bytes=Buffer.from(await (await load(url)).arrayBuffer());
      if (bytes.length>80044 || bytes.length<6444 || bytes.length!==44+32*sample.durationMs ||
          createHash("sha256").update(bytes.subarray(44)).digest("hex")!==id) throw Error("Invalid PCM");
      if ((budget-=bytes.length)<0) throw Error("Snapshot exceeds the byte limit");
      await writeFile(path.join(dest,id+".wav"),bytes,{flag:"wx"});
      files.push(sample);
      after=id;
    }
    if (page.after && (page.after!==after || !page.clips.length)) throw Error("Invalid continuation");
    if (!page.after) break;
  } while(true);
  const manifest={word,release,license:"CC0-1.0",clips:files};
  await writeFile(path.join(dest,"dataset.json"),JSON.stringify(manifest,null,2)+"\n",{flag:"wx"});
  return files.length;
}
if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href)
  console.log("Public examples",await snapshot(process.argv[2],process.argv[3]));
