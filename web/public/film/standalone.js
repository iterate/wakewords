// A standalone watch page and a cross-origin player card. Native controls
// and a direct MP4 work without scripts. No application state or telemetry.
import {animation,illustratedFilm,preload} from "./player.js?v=30";

const film=document.querySelector("video");
const cover=document.getElementById("film-toggle");
function playing(active) {
  document.body.classList.toggle("playing",active);
}
film.addEventListener("play",()=>playing(true));
film.addEventListener("pause",()=>playing(false));
function done() {
  playing(false);
  const link=document.querySelector("a.play");
  if (!link) return;
  link.href="/#mic";
  link.textContent="Mic check";
}
film.addEventListener("ended",done);
if (cover) preload(film);
if (illustratedFilm) illustrate();
else {
  film.addEventListener("error",illustrate,{once:true});
  if (cover) {
    film.controls=false;
    cover.hidden=false;
    cover.onclick=()=>{
      cover.hidden=true;
      film.controls=true;
      film.setAttribute("aria-keyshortcuts","Space");
      film.play().catch(()=>{ /* Native controls allow another gesture. */ });
    };
  }
}

function illustrate() {
  film.pause();
  film.controls=false;
  film.removeAttribute("src");
  film.removeAttribute("aria-keyshortcuts");
  film.load();
  const add=(tag,id,attrs={})=>{
    const node=document.createElement(tag);
    node.id=id;
    for (const [k,v] of Object.entries(attrs)) node.setAttribute(k,v);
    film.parentElement.append(node);
    return node;
  };
  const canvas=add("canvas","film-canvas",{width:1080,height:1350,"aria-label":"Wake words film"});
  const toggle=cover || add("button","film-toggle",{"aria-keyshortcuts":"Space"});
  const label=document.createElement("span");
  toggle.replaceChildren(label);
  film.parentElement.append(toggle);
  const seek=add("input","film-scrub",{type:"range",min:0,max:51.5,step:"any","aria-label":"Film position"});
  const sound=add("button","film-sound",{"aria-keyshortcuts":"U"});
  sound.textContent="Sound on";
  toggle.hidden=false;
  canvas.hidden=seek.hidden=sound.hidden=true;
  let reel,timer;
  function badge(value) {
    label.textContent=value;
    label.hidden=!value;
    toggle.setAttribute("aria-label",value ? value.startsWith("▶") ? "Play film" : value : "Pause film");
  }
  badge("▶ 0:52");
  function failed() {
    playing(false);
    clearTimeout(timer);
    reel?.close();
    reel=null;
    canvas.hidden=seek.hidden=sound.hidden=true;
    badge("Retry");
  }
  function refresh() {
    if (canvas.hidden) { clearTimeout(timer); canvas.hidden=false; }
    if (reel.waiting) return badge("Loading…");
    if (seek.hidden===reel.paused || label.textContent==="Loading…") {
      playing(!reel.paused);
      seek.hidden=!reel.paused;
      toggle.classList.toggle("still",reel.paused);
      badge(reel.paused ? "▶" : "");
    }
    if (reel.paused) seek.value=reel.currentTime;
    if (sound.hidden===reel.silent) sound.hidden=!reel.silent;
  }
  toggle.onclick=()=>{
    if (!reel) {
      badge("Loading…");
      timer=setTimeout(failed,45000);
      reel=animation(canvas,refresh,failed,done);
    } else if (canvas.hidden) { failed(); return; }
    if (reel.paused) reel.play().catch(failed);
    else reel.pause();
  };
  sound.onclick=()=>reel.audio();
  seek.oninput=()=>{reel.currentTime=Number(seek.value);};
  document.addEventListener("visibilitychange",()=>{
    if (document.hidden && reel) { if (canvas.hidden) failed(); else reel.pause(); }
  });
  if (!cover) document.addEventListener("keydown",e=>{
    if (e.repeat || e.altKey || e.ctrlKey || e.metaKey || e.target!==document.body) return;
    if (e.key===" ") { e.preventDefault(); toggle.click(); }
    else if (e.key.toLowerCase()==="u" && !sound.hidden) sound.click();
  });
}
