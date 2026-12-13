// The player runs before the training app. A slow model or a blocked
// microphone must never cost us the tap that authorizes playback.
const $=id=>document.getElementById(id);
export const movie=$("home-film");
const cover=$("film-entry"), pause=$("pause-film"), sound=$("film-unmute");
const wait=$("film-wait"), error=$("film-error"), notes=$("film-notes");
const master="/wakewords.mp4?v=4";
let attempt=0, timer, mutedFallback=false;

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
  timer=setTimeout(()=>problem("Still waiting for the film."),8000);
}

export function showFilm(edit=false) {
  if ($("film-menu").hidden) return false;
  $("more").close();
  cover.hidden=true;
  movie.hidden=false;
  // Notes refer to exact 60 fps frames in the master. Normal phone
  // playback uses the same cut at 30 fps with a smaller first segment.
  if (edit) {
    ++attempt;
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
  ++attempt;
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

function play(event) {
  event.preventDefault();
  if (!showFilm()) return;
  const id=++attempt;
  const retry=!error.hidden || movie.error;
  clearStatus();
  if (retry) {
    movie.preload="none";
    movie.src=cover.href;
    movie.load();
  }
  loading();
  // Keep play() in the tap itself. Waiting for metadata or an import
  // first loses the user gesture in some in-app browsers.
  movie.play().catch(async err=>{
    if (id!==attempt || movie.hidden) return;
    if (err.name==="NotAllowedError" && !movie.muted) {
      movie.muted=mutedFallback=true;
      try { await movie.play(); return; } catch {}
    }
    if (id===attempt && !movie.hidden) problem("Couldn’t play here.");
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
  if (!movie.paused || movie.error) return;
  if (!wait.hidden) clearStatus();
  controls();
};
movie.onerror=()=>problem("Couldn’t load the film.");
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
