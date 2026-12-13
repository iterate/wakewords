// The player runs before the training app. A slow model or a blocked
// microphone must never cost us the tap that authorizes playback.
const $=id=>document.getElementById(id);
export const movie=$("home-film");
const cover=$("film-entry"), pause=$("pause-film"), sound=$("film-unmute");
const wait=$("film-wait"), error=$("film-error"), notes=$("film-notes");
const master="/wakewords.mp4?v=4";
let attempt=0, timer, mutedFallback=false, download, local;
function release() {
  ++attempt;
  download?.abort();
  download=null;
  if (local) URL.revokeObjectURL(local);
  local=null;
}

function clearStatus() {
  clearTimeout(timer);
  wait.hidden=error.hidden=true;
}
function problem(message) {
  if (movie.hidden) return;
  clearStatus();
  pause.hidden=sound.hidden=true;
  error.querySelector("span").textContent=message;
  error.hidden=false;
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
  $("more").close();
  cover.hidden=true;
  movie.hidden=false;
  // Notes refer to exact 60 fps frames in the master. Normal phone
  // playback uses the same cut at 30 fps with a smaller first segment.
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
  release();
  movie.pause();
  if (!notes.hidden) $("notes-back").click();
  movie.hidden=pause.hidden=sound.hidden=true;
  clearStatus();
  cover.hidden=false;
  if (mutedFallback) movie.muted=mutedFallback=false;
  if (movie.src!==cover.href || movie.error || !movie.readyState) {
    movie.preload="none";
    movie.src=cover.href;
    movie.load();
  } else movie.currentTime=0;
}

// A native media request can fail on an iPhone even when ordinary HTTP
// works. Retry once without byte ranges or the cached partial response.
// Play the downloaded file in this same element, including its captions.
async function recover() {
  if (movie.hidden || download) return;
  if (local || !notes.hidden || movie.getAttribute("src")===master) return problem("Couldn’t load the film.");
  const id=++attempt, at=movie.currentTime;
  download=new AbortController();
  movie.pause();
  clearStatus();
  loading();
  try {
    const res=await fetch("/inline.mp4?complete=4",{cache:"no-store",signal:download.signal});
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
    if (id===attempt) problem("Couldn’t load the film.");
  } finally {
    if (id===attempt) download=null;
  }
}
function play(event) {
  event.preventDefault();
  if (!showFilm()) return;
  const retry=!error.hidden || movie.error;
  clearStatus();
  if (retry) {
    release();
    movie.preload="none";
    movie.src=cover.href;
    movie.load();
  }
  start(++attempt);
}
function start(id) {
  loading();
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
cover.onclick=$("film-menu").onclick=$("film-retry").onclick=play;
pause.onclick=()=>movie.pause();
sound.onclick=()=>{
  movie.muted=mutedFallback=false;
  sound.hidden=true;
  movie.play().catch(()=>problem("Couldn’t turn on sound."));
};
function controls() {
  if (movie.hidden || $("film-menu").hidden) return movie.pause();
  const full=document.fullscreenElement || movie.webkitDisplayingFullscreen;
  const active=!movie.paused && !full && notes.hidden && wait.hidden && error.hidden;
  pause.hidden=!active;
  sound.hidden=!active || !mutedFallback;
  movie.controls=!active && notes.hidden && wait.hidden && error.hidden;
}
movie.onplay=()=>{
  if (movie.hidden || $("film-menu").hidden) return movie.pause();
  if (movie.readyState<3) loading();
};
movie.onwaiting=()=>{ if (!movie.paused) loading(); };
movie.onplaying=()=>{ clearStatus(); controls(); };
movie.onpause=()=>{
  if (!movie.paused || movie.error || download) return;
  if (!wait.hidden) clearStatus();
  controls();
};
movie.onerror=()=>{ if (movie.error) recover(); };
document.addEventListener("visibilitychange",()=>{
  if (document.hidden && (download || !wait.hidden)) stopFilm();
});
document.addEventListener("fullscreenchange",controls);
document.addEventListener("keydown",event=>{
  if (movie.hidden || event.defaultPrevented || event.repeat || event.altKey || event.ctrlKey ||
      event.metaKey || event.shiftKey || document.querySelector("dialog[open]") ||
      event.target.closest("input,textarea,select")) return;
  if (event.key==="Escape" && !document.fullscreenElement) {
    if (!notes.hidden) $("notes-back").click();
    else { stopFilm(); cover.focus({preventScroll:true}); }
  } else if (event.key.toLowerCase()==="n" && notes.hidden) $("film-feedback").click();
});
