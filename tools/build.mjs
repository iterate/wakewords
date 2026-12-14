import { readParameters } from "../web/recipe.ts";
import { createHash } from "node:crypto";
import { build } from "esbuild";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";

// Only these two synthetic test fixtures go to the interactive explanation.
await mkdir("web/public/examples",{recursive:true});
for (const sample of ["iterate.wav","neg_mid_sentence.wav"])
  await copyFile("test/fixtures/"+sample,"web/public/examples/"+sample);

// Emscripten emits a classic script for the browser. Export exactly that
// factory for use with the Worker's precompiled WebAssembly binding.
await mkdir("web/generated", { recursive:true });
const loader = await readFile("web/public/wakeword.js","utf8");
if (!loader.includes(";if(typeof exports")) throw Error("Unexpected WASM loader");
await writeFile("web/generated/engine.mjs",
  loader.slice(0,loader.lastIndexOf(";if(typeof exports")) + ";export default createWakeWordModule;\n");

await build({
  entryPoints:["web/charts.js"], outfile:"web/public/js/plot.js", bundle:true,
  format:"esm", target:["safari16","chrome110"], minify:true,
  define:{"process.env.NODE_ENV":'"production"'},
});

// Keep style sheets next to their features in the source. The opening
// screen needs only one render-blocking style request on a cold visit.
const styles=["character","quick","signals","progress","cinema","rates","words","shortcuts"];
await build({
  stdin:{contents:styles.map(name=>'@import "./'+name+'.css";').join("\n"),
    resolveDir:new URL("../web/public/",import.meta.url).pathname,loader:"css"},
  bundle:true,loader:{".webp":"dataurl"},external:["/fonts/*"],minify:true,outfile:"web/public/home.css",
});

// A single request can start the film on a cold phone. Keep the detector,
// catalog and score history in a separate, coherent release. Charts and
// film notes still load only when opened.
const browser={bundle:true,format:"esm",target:["safari16","chrome110"],minify:true};
await build({...browser,entryPoints:["web/public/js/film.js"],outfile:"web/public/js/intro.js"});
await build({...browser,entryPoints:["web/public/js/demo.js"],outfile:"web/public/js/wake.js",
  // The short HAVPE reply must be in memory for the very first detection.
  loader:{".wav":"binary"},
  external:["./intro.js?*","./plot.js","./film-notes.js?*"],
  banner:{js:loader.slice(0,loader.lastIndexOf(";if(typeof exports"))+";"},
});

// Keep the policy editable and reviewable as plain text. Bundling it here
// avoids fetching a mutable prompt or interpreting a remote document.
const markdown=await readFile("web/public/training.md","utf8");
const method=createHash("sha256").update(markdown).digest("hex");
const sections=markdown.split(/^## /m);
const instructions={};
for (const [name,title] of Object.entries({word:"Word context",train:"When the scheduled run wakes up",phrases:"Practice lines",screen:"Check a voice clip"})) {
  const text=sections.filter(section=>section.startsWith(title+"\n"));
  if (text.length!==1) throw Error("Expected one training section for "+name);
  instructions[name]="## "+text[0].trimEnd();
}
const bootstrap=await readFile("web/public/skills/bootstrap-wake-word/SKILL.md","utf8");
await writeFile("web/generated/instructions.mjs",
  "export const bootstrapSkill="+JSON.stringify(bootstrap)+";\n"+
  "export const method="+JSON.stringify(method)+",markdown="+JSON.stringify(markdown)+";\n"+
  "export const parameters="+JSON.stringify(readParameters(markdown))+";\n"+
  "export default "+JSON.stringify(instructions)+";\n");
