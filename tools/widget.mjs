import { build } from "esbuild";
import { readFileSync } from "node:fs";

// Keep the canvas independent of the site's deploy, cookies and CSP.
// It uses the same renderer and chart library as the public reports.
export async function widgetHTML() {
  const js=await build({
    stdin:{contents:'import {attach} from "./widget.js";attach(window.ui,document.querySelector(".panel"))',
      resolveDir:new URL("../web/public/js",import.meta.url).pathname},
    platform:"browser",format:"iife",bundle:true,write:false,target:["safari16","chrome110"],
    minify:true,legalComments:"none",
  });
  const css=["rates","scoreboard","charts"].map(name=>readFileSync("web/public/"+name+".css","utf8")).join("\n");
  return '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'+
    '<style>'+css+'</style><main class="panel"></main><script>'+js.outputFiles[0].text.replaceAll(/<\/script/gi,"<\\/script")+'</script>';
}
