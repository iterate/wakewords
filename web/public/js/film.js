import {examples} from "./examples.js";
import {displayName,plainWords,selection} from "./links.js";
import {animation,illustratedFilm,limited,preload,downshift} from "../film/player.js?v=30";
export {deskURL,limited} from "../film/player.js?v=30";
// The player runs before the training app. A slow model or a blocked
// microphone must never cost us the tap that authorizes playback.
const $=id=>document.getElementById(id);
export const movie=$("home-film");
const cover=$("film-entry"), pause=$("pause-film"), sound=$("film-unmute");
const wait=$("film-wait"), error=$("film-error"), notes=$("film-notes");
const master="/wakewords.mp4?v=19", stream=$("film-error").querySelector("a").href;
const canvas=$("motion-film"), seek=$("motion-position");
// The artwork labels the same play button.
const entry=$("play-intro"), skip=$("skip-film");
if (!illustratedFilm) movie.src=stream;
let reel;
export const playback=()=>reel || movie;
const mic=$("mic-btn"), screen=document.body.classList;
// Only the explicit handoff from the standalone film starts at the mic.
// A fresh visit, including a reload in the same tab, always starts on Play.
export let watched=location.hash==="#mic";
// Preload the film, but leave the mind alone until someone presses Play.
// A slow game bundle can join the same handoff after playback has started.
let engage;
export const engaged=watched ? Promise.resolve() : new Promise(resolve=>{ engage=resolve; });
function warm() {
  if (!watched && movie.hidden && !reel) preload(movie);
}
if (document.hidden) document.addEventListener("visibilitychange",warm,{once:true});
else warm();
// The game can wait for the compact film to finish downloading. A Skip
// or a tap on a menu must release it immediately, even on a failed film.
let requestGame;
export const gamePriority=limited && !watched && !navigator.connection?.saveData ?
  new Promise(resolve=>{
    requestGame=resolve;
    $("more-open").addEventListener("click",resolve,{once:true});
    setTimeout(()=>{ if (movie.hidden) resolve(); },6000);
  }) : null;
let connect, prepare, retryApp, retrySetup, greeting=false, buffered=false;
export function setupStatus(message,{busy=false,retry,percent=0}={}) {
  retrySetup=retry;
  mic.disabled=busy;
  if (busy) mic.setAttribute("aria-busy","true");
  else mic.removeAttribute("aria-busy");
  mic.classList.toggle("retry",!!retry);
  // Keep the live caption stable. The same button shows either a spinner,
  // real download progress, or the mic. None of these moves the tap target.
  if (percent) {
    mic.dataset.percent=percent+"%";
    mic.style.setProperty("--loaded",mic.dataset.percent);
  } else delete mic.dataset.percent;
  mic.setAttribute("aria-label",retry ? "Retry download" : busy ?
    message+(percent ? " "+mic.dataset.percent : "") : "Turn on mic");
  const hint=$("preflight").querySelector("p");
  if (hint.textContent!==message) hint.textContent=message;
}
export function fault(step) {
  document.dispatchEvent(new CustomEvent("wakewords.fault",{detail:step}));
}
export function trainingFailed(retry=()=>location.reload()) {
  retryApp=retry;
  if (!watched) return;
  fault("game");
  screen.add("setup","watched");
  $("preflight").hidden=false;
  setupStatus("Game unavailable. Tap to retry.",{retry:()=>{
    setupStatus("Loading game…",{busy:true});
    retryApp=null;
    retry();
  }});
}
function readyForGame() {
  if (!limited || navigator.connection?.saveData) return;
  requestGame?.();
  buffered=true;
  prepare?.();
}
export function trainingReady(start,load) {
  prepare=load;
  if (buffered) prepare();
  connect=start;
  if (screen.contains("setup")) setupStatus("Loading game…");
  else mic.disabled=false;
  if (watched) screen.add("watched");
  $("startup-error").hidden=true;
  if (screen.contains("setup")) connect(false,greeting);
}
// The last painted microphone is a real hit target. Only an explicit tap
// requests permission, even if the film finishes in a background tab.
function cueMic() {
  const available=notes.hidden && !movie.hidden && playback().currentTime>=49.48;
  if (available===screen.contains("handoff")) return;
  screen.toggle("handoff",available);
  mic.setAttribute("aria-label",available ? "Turn on mic" : $("mic-label").textContent);
  mic.title=available ? "Turn on mic" : "";
}
function checkLink() {
  if (downshift() && movie.hasAttribute("src")) {
    movie.removeAttribute("src");
    movie.load();
  }
}
function complete() {
  if (movie.hidden || !notes.hidden) return;
  requestGame?.();
  watched=true;
  greeting=screen.contains("handoff");
  stopFilm();
  checkLink();
  screen.add("setup","watched");
  $("preflight").hidden=false;
  mic.title="";
  $("mic-label").textContent="Turn on mic";
  mic.setAttribute("aria-label","Turn on mic");
  if (connect) connect(false,greeting);
  else if (retryApp) trainingFailed(retryApp);
  else setupStatus("Loading game…",{busy:true});
  if (!document.hidden && !mic.hidden) mic.focus({preventScroll:true});
}
export function leaveSetup() {
  screen.remove("setup");
  $("preflight").hidden=true;
  setupStatus("");
}
movie.addEventListener("ended",complete);
movie.addEventListener("timeupdate",cueMic);

function motionControls() {
  if (!reel || movie.hidden) return;
  cueMic();
  if (reel.waiting) {
    if (wait.hidden) timer=setTimeout(()=>problem("Still waiting for the soundtrack."),30000);
    wait.hidden=false;
    return;
  }
  if (!wait.hidden) clearStatus();
  if (canvas.hidden) canvas.hidden=false;
  if (pause.hidden || pause.classList.contains("resume")!==reel.paused) {
    pause.classList.toggle("resume",reel.paused);
    pause.setAttribute("aria-label",reel.paused ? "Play film" : "Pause film");
    pause.hidden=false;
    seek.hidden=!reel.paused;
  }
  if (sound.hidden===reel.silent) sound.hidden=!reel.silent;
  if (reel.paused) seek.value=reel.currentTime;
  if (!notes.hidden) movie.dispatchEvent(new Event("timeupdate"));
}
function drawFilm(edit) {
  release();
  movie.pause();
  movie.controls=false;
  clearStatus();
  pause.hidden=seek.hidden=sound.hidden=true;
  wait.hidden=false;
  if (limited && !edit && screen.contains("home") && !screen.contains("setup")) {
    screen.add("priming");
    cover.hidden=false;
    cover.inert=true;
  }
  timer=setTimeout(()=>problem("Still waiting for the animation."),45000);
  reel??=animation(canvas,motionControls,problem,complete,readyForGame);
  reel.play(edit).catch(()=>problem("Couldn’t start the animation."));
}
function leaveMotion() {
  if (!reel) return;
  reel.close();
  reel=null;
  canvas.hidden=seek.hidden=pause.hidden=sound.hidden=true;
  pause.classList.remove("resume");
  pause.setAttribute("aria-label","Pause film");
}
seek.oninput=()=>{ if (reel) reel.currentTime=Number(seek.value); };
canvas.onclick=()=>{if (!notes.hidden) $("note-play").click();};
let attempt=0, timer, mutedFallback=false, download, local;
function release() {
  ++attempt;
  download?.abort();
  download=null;
  if (local) URL.revokeObjectURL(local);
  local=null;
}

function clearStatus() {
  if (screen.contains("priming")) {
    screen.remove("priming");
    cover.hidden=!movie.hidden;
    cover.inert=false;
  }
  clearTimeout(timer);
  wait.hidden=error.hidden=true;
}
function problem(message) {
  if (movie.hidden) return;
  requestGame?.();
  leaveMotion();
  clearStatus();
  pause.hidden=sound.hidden=true;
  error.querySelector("span").textContent=message;
  error.hidden=false;
  fault("film");
}
function loading() {
  if (movie.hidden || !notes.hidden || !wait.hidden || !error.hidden) return;
  pause.hidden=sound.hidden=true;
  movie.controls=false;
  wait.hidden=false;
  timer=setTimeout(()=>download || local ? problem("Still waiting for the film.") : recover(),8000);
}

export function showFilm(edit=false) {
  if ($("film-menu").hidden) return false;
  engage?.();
  $("more").close();
  if (window.scrollY) window.scrollTo(0,0);
  screen.add("screening");
  skip.hidden=false;
  cover.hidden=true;
  movie.hidden=false;
  // Notes refer to the original edit. The illustrated player can draw
  // individual frames. Native playback switches to the 60 fps master.
  if (edit && (illustratedFilm || reel)) {
    if (reel) reel.pause(); else drawFilm(true);
    return true;
  }
  if (edit) {
    release();
    clearStatus();
    movie.pause();
    if (movie.getAttribute("src")!==master) {
      const at=movie.currentTime;
      movie.preload="auto";
      movie.src=master;
      movie.load();
      movie.currentTime=at;
    }
  }
  return true;
}
export function stopFilm() {
  if (movie.hidden) return;
  requestGame?.();
  release();
  movie.pause();
  if (!notes.hidden) $("notes-back").click();
  leaveMotion();
  movie.hidden=pause.hidden=sound.hidden=true;
  clearStatus();
  cover.hidden=false;
  screen.remove("screening","handoff");
  skip.hidden=true;
  mic.title="";
  mic.setAttribute("aria-label",$("mic-label").textContent);
  if (mutedFallback) movie.muted=mutedFallback=false;
  if (illustratedFilm) return;
  if (movie.src!==stream || movie.error || movie.networkState===movie.NETWORK_LOADING) {
    movie.preload="none";
    movie.src=stream;
    movie.load();
  } else if (movie.readyState) movie.currentTime=0;
}

// Retry a failing media stream once without ranges or the cached
// partial response. If a browser cannot decode the full file either,
// use the same illustrated player as iPhone.
async function recover() {
  if (illustratedFilm || movie.hidden || download || reel) return;
  if (!notes.hidden || movie.getAttribute("src")===master) return problem("Couldn’t load the film.");
  if (local) return drawFilm(false);
  const id=++attempt, at=movie.currentTime;
  download=new AbortController();
  movie.pause();
  clearStatus();
  loading();
  try {
    const res=await fetch("/inline.mp4?complete=19",{cache:"no-store",signal:download.signal});
    if (res.status!==200 || !res.headers.get("content-type")?.startsWith("video/mp4")) throw Error();
    const file=await res.blob();
    if (id!==attempt) return;
    if (document.hidden || $("film-menu").hidden || document.querySelector("dialog[open]")) return stopFilm();
    local=URL.createObjectURL(file);
    movie.src=local;
    movie.load();
    if (at>0) movie.currentTime=at;
    start(id);
  } catch {
    if (id===attempt) drawFilm(false);
  } finally {
    if (id===attempt) download=null;
  }
}
function play(event) {
  event.preventDefault();
  if (!showFilm()) return;
  if (!reel && movie.readyState<3) checkLink();
  if (illustratedFilm) {
    if (!error.hidden) leaveMotion();
    drawFilm(false);
    return;
  }
  const retry=!error.hidden || movie.error;
  clearStatus();
  if (retry) {
    release();
    movie.preload="none";
    movie.src=stream;
    movie.load();
  }
  start(++attempt);
}
function start(id) {
  if (movie.readyState<3) loading();
  // Keep play() in the tap itself. Waiting for metadata or an import
  // first loses the user gesture in some in-app browsers.
  movie.play().catch(async err=>{
    if (id!==attempt || movie.hidden) return;
    if (err.name==="NotAllowedError" && !movie.muted) {
      movie.muted=mutedFallback=true;
      try { await movie.play(); return; } catch {}
    }
    if (id!==attempt || movie.hidden) return;
    if (err.name==="NotAllowedError") {
      // Some WebViews need a new tap even to start a muted local file.
      clearStatus();
      movie.controls=true;
    } else if (err.name!=="AbortError" || movie.error) recover();
  });
}
entry.onclick=$("film-menu").onclick=$("film-retry").onclick=play;
skip.onclick=complete;
$("startup-error").hidden=true;
mic.onclick=()=>{
  if (screen.contains("handoff")) {
    complete();
    if (mic.hidden || mic.disabled) return;
  }
  if (!watched || mic.disabled) return;
  if (retrySetup) return retrySetup();
  checkLink();
  if (connect) connect(true);
};
const query=new URLSearchParams(location.search);
const requested=selection(query);
const names=requested.models || plainWords;
export const illustrated=(!query.has("test") || query.get("test")==="mix") && !query.has("phrase") &&
  !requested.unknown && names.every(word=>plainWords.includes(word));
if (illustrated) examples($("saying"),movie,$("pause-examples"),names.map(displayName));
pause.onclick=()=>reel?.paused ? reel.play() : playback().pause();
sound.onclick=()=>{
  if (reel) return reel.audio();
  movie.muted=mutedFallback=false;
  sound.hidden=true;
  movie.play().catch(()=>problem("Couldn’t turn on sound."));
};
function controls() {
  if (reel) return;
  if (movie.hidden || $("film-menu").hidden) return movie.pause();
  const full=document.fullscreenElement || movie.webkitDisplayingFullscreen;
  const active=!movie.paused && !full && notes.hidden && wait.hidden && error.hidden;
  pause.hidden=!active;
  sound.hidden=!active || !mutedFallback;
  movie.controls=!active && notes.hidden && wait.hidden && error.hidden;
}
movie.onplay=()=>{
  if (illustratedFilm || movie.hidden || $("film-menu").hidden) return movie.pause();
  if (movie.readyState<3) loading();
};
movie.onwaiting=()=>{ if (!movie.paused) loading(); };
movie.onplaying=()=>{ clearStatus(); controls(); };
movie.onpause=()=>{
  if (reel || !movie.paused || movie.error || download) return;
  if (!wait.hidden) clearStatus();
  controls();
};
movie.onerror=()=>{ if (movie.error) recover(); };
document.addEventListener("visibilitychange",()=>{
  if (document.hidden && (download || !wait.hidden)) stopFilm();
  else if (document.hidden && reel) reel.pause();
});
document.addEventListener("fullscreenchange",controls);
document.addEventListener("keydown",event=>{
  if (event.defaultPrevented || event.repeat || event.altKey || event.ctrlKey ||
      event.metaKey || event.shiftKey || document.querySelector("dialog[open]") ||
      event.target.closest("input,textarea,select")) return;
  if (movie.hidden) {
    if (entry.getClientRects().length && (event.key.toLowerCase()==="f" ||
        event.code==="Space" && event.target===document.body)) play(event);
    if (entry.getClientRects().length && event.key.toLowerCase()==="a" && !$("pause-examples").hidden)
      $("pause-examples").click();
    return;
  }
  if (event.key==="Escape" && !document.fullscreenElement) {
    if (!notes.hidden) $("notes-back").click();
    else {
      stopFilm();
      (screen.contains("setup") ? mic : entry).focus({preventScroll:true});
    }
  } else if (event.key.toLowerCase()==="n" && notes.hidden) $("film-feedback").click();
});
