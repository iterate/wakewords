// Rebuild the five Open Graph layouts in /previews from the same illustrations as the game.
// Run after npm run build. No media devices, API calls or network assets are needed.
import { chromium } from "playwright-core";
import { mkdir } from "node:fs/promises";
import { findChromium } from "../test/lib/browser-e2e.mjs";
import { startStaticServer } from "../test/lib/static-server.mjs";
import { ROOT } from "../test/lib/shipped-path.mjs";

const dest=ROOT+"/web/public/cards";
await mkdir(dest,{recursive:true});
const server=await startStaticServer(ROOT+"/web/public",0);
const root="http://127.0.0.1:"+server.address().port;
const browser=await chromium.launch({headless:true,executablePath:findChromium(),args:["--mute-audio","--disable-gpu","--renderer-process-limit=1","--num-raster-threads=1"]});
const candidates=[
 {id:"a",art:'<div class="bubble call"><em>Computer,</em><br>wake up!</div><img class="crew" src="/film-hero.webp">'},
 {id:"b",art:'<h1>Say<br><em>Computer.</em></h1><div id="wave"></div><div class="listener" data-pose="sleep"></div>'},
 {id:"c",art:'<div class="listener" data-pose="listen"></div><em class="bubble one">Computer</em><em class="bubble two">Garple</em><em class="bubble three">Itty</em><em class="bubble four">Jeeves</em>'},
 {id:"d",art:'<div class="bubble call"><em>Jeeves?</em></div><div class="bubble reply">Yes?</div><div class="listener" data-pose="heard"></div>'},
 {id:"e",art:'<div id="wave"></div><div class="listener" data-pose="listen"></div>'}
];
try {
 const page=await browser.newPage({viewport:{width:1200,height:630},reducedMotion:'reduce',colorScheme:"light"});
 await page.route("**/*",route=>{
   if(route.request().url()===root+"/card-ui")return route.fulfill({contentType:"text/html",body:'<!DOCTYPE html><html lang="en" class="quick"><head><meta charset="utf-8"><link rel="stylesheet" href="/character.css"><link rel="stylesheet" href="/words.css"></head><body></body></html>'});
   return route.request().url().startsWith(root+"/") ? route.continue() : route.abort();
 });
 await page.goto(root+"/card-ui");
 await page.addStyleTag({content:`
 *{box-sizing:border-box;animation:none!important;transition:none!important}
 body{margin:0;font:750 96px/1.05 var(--ui);letter-spacing:-.038em;position:relative;background:var(--paper);color:var(--ink);height:630px;width:1200px;overflow:hidden}
 em{color:#106443;font-weight:730;letter-spacing:-.031em}
 .bubble{font-size:inherit;display:block;position:absolute;background:var(--c,#deeee4);border-radius:.61em;text-align:center;padding:.26em .48em .34em;white-space:nowrap;z-index:2}
 .bubble::after{content:"";position:absolute;inset:auto auto -.32em 28%;background:inherit;width:.66em;height:.52em;clip-path:polygon(0 0,100% 0,0 100%)}
 .listener{position:absolute;inset:auto;height:auto;aspect-ratio:1150/716}
 .listener>svg{display:block;height:100%;width:100%}
 .a .call{font-size:84px;top:141px;left:49px;padding:.34em .45em .41em}
 .a .call::after{left:unset;bottom:15%;right:-.50em;height:.79em;width:.85em;clip-path:polygon(0 0,100% 20%,0 100%)}
 .a .crew{position:absolute;width:675px;right:15px;top:113px}
 .b{background:#f5f6ee}
 .b h1{position:absolute;top:107px;left:71px;line-height:.99;font:inherit;font-weight:710;font-size:103px;letter-spacing:-.032em;margin:0}
 .b h1 em{font-size:1.03em}
 .b .listener{width:798px;right:-62px;top:72px}
 .b .crt-doze{color:#43735a!important}
 #wave{height:105px;width:466px;position:absolute;left:81px;top:380px;display:flex;gap:8px;align-items:center}
 #wave b{height:var(--h);width:11px;background:#35ad79;border-radius:999px}
 .c .listener{width:755px;left:224px;top:74px}
 .c .bubble{font-size:67px;font-weight:710;padding:.29em .54em .33em;border-radius:.65em}
 .c .one{top:100px;left:54px;transform:rotate(-6deg)}
 .c .one::after{left:71%;transform:scaleX(-1)}
 .c .two{top:350px;left:90px;transform:rotate(6deg);--c:#f9e4d5;color:#98451c}
 .c .two::after{left:68%;bottom:unset;top:-.27em;transform:scale(-1)}
 .c .three{top:100px;right:145px;transform:rotate(8deg);--c:#dfeaf7;color:#2c5fa6}
 .c .four{top:354px;right:60px;transform:rotate(-5deg);--c:#eee5f6;color:#6d48a3}
 .c .four::after{top:-.3em;bottom:unset;transform:scaleY(-1)}
 .d .call{top:107px;left:64px;font-size:114px}
 .d .call::after{left:22%}
 .d .reply{top:338px;left:265px;font-size:92px;--c:#ffe5c2;color:#813f1d}
 .d .reply::after{left:auto;right:-.29em;bottom:41%;width:.70em;height:.59em;clip-path:polygon(0 0,100% 0,0 100%)}
 .d .listener{width:785px;right:-48px;top:91px}
 .e{background:#e1f2e9}
 .e .listener{width:875px;left:148px;top:44px}
 .e #wave{width:1090px;left:55px;top:239px;justify-content:space-between}
 .e #wave b{background:#65bc94;width:14px;height:calc(1.86 * var(--h))}
 .e #wave b:nth-child(n+8):nth-child(-n+20){visibility:hidden}
 `});
 for(const {id,art} of candidates){
   await page.evaluate(async({id,art})=>{
     document.body.className=id;document.body.innerHTML=art;
     const el=document.querySelector(".listener");if(el){
       (await import("/js/character.js")).listener(el);
     }
     const w=document.querySelector("#wave");
     if(w) for(const h of [13,18,30,54,94,62,37,17,24,44,64,48,30,48,82,105,71,52,22,34,67,56,33,22,15,11])
       w.innerHTML+='<b style="--h:'+h+'px"></b>';
     await document.fonts.ready;
     await Promise.all([...document.images].map(i=>i.decode()));
   },{id,art});
   if(id!=='a') {
     await page.waitForSelector(".crt-shell image:not([visibility])",{state:"attached"});
     await page.waitForSelector(".crt-case",{state:"detached"});
   }
   await page.screenshot({path:dest+'/'+id+'.png'});
 }
} finally {await browser.close();server.close()}