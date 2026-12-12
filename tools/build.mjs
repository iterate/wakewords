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

// Keep the policy editable and reviewable as plain text. Bundling it here
// avoids fetching a mutable prompt or interpreting a remote document.
const instructions={};
for(const name of ["word","train","phrases"])
  instructions[name]=await readFile("web/agents/"+name+".md","utf8");
await writeFile("web/generated/instructions.mjs","export default "+JSON.stringify(instructions)+";\n");
