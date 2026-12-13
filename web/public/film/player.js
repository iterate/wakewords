export const apple=/iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform==="MacIntel" && navigator.maxTouchPoints>1);

// Play the source artwork with the final mix. The audio graph is opened
// directly on the gesture. No video codec, redirects or ranges are needed.
let retries=0;
export function animation(canvas,refresh,failed,ended=()=>{}) {
  let at=0, length=28.8, start=0, frame=0, draw, running=false, closed=false;
  let ctx, mix, fetching, source, ready, frames, capture, buffering=false, intent=0;
  const clock=()=>performance.now()/1000;
  const time=()=>Math.min(length,running && !buffering ? (source ? ctx.currentTime : clock())-start : at);
  const cancel=new AbortController();
  const stopAudio=()=>{
    if (!source) return;
    source.stop();
    source.disconnect();
    source=null;
  };
  function pause() {
    ++intent;
    at=time();
    running=buffering=false;
    stopAudio();
    cancelAnimationFrame(frame);
    if (draw && !closed) refresh();
  }
  // A seek straight into the game (or a very slow link) can beat
  // the download. Hold the picture and the soundtrack at the same cue.
  const needsGame=now=>frames && capture && now>=capture[0] && now<=capture[1];
  async function waitForGame(now) {
    const id=intent;
    at=now;
    buffering=true;
    stopAudio();
    refresh();
    let timer;
    const ok=await Promise.race([frames,new Promise(resolve=>{timer=setTimeout(()=>resolve(false),10000);})]);
    clearTimeout(timer);
    if (closed || id!==intent) return;
    if (!ok) { retries++; failed("Couldn’t load the game footage."); return; }
    buffering=false;
    start=clock()-at;
    sync();
    paint();
  }
  function paint() {
    if (closed || !draw) return;
    const now=time();
    if (needsGame(now)) return waitForGame(now);
    try { draw(now); }
    catch { pause(); failed("Couldn’t draw this scene."); return; }
    if (now>=length && running) { pause(); ended(); return; }
    refresh();
    if (running) frame=requestAnimationFrame(paint);
  }
  // The animation may already be moving when a slow soundtrack or an
  // interrupted audio session becomes available. Join its current frame.
  function sync() {
    if (!running || buffering || closed || !mix || source || document.hidden || ctx.state!=="running") return;
    const offset=time();
    if (offset>=mix.duration || offset>=length) return;
    const node=ctx.createBufferSource();
    node.buffer=mix;
    node.connect(ctx.destination);
    node.start(0,offset);
    source=node;
    start=ctx.currentTime-offset;
    refresh();
  }
  async function audio() {
    try {
      if (!ctx) {
        ctx=new (window.AudioContext || window.webkitAudioContext)();
        ctx.onstatechange=()=>{
          if (ctx.state==="running") sync();
          else if (source) pause();
        };
      }
      ctx.resume().catch(()=>{});
      if (!mix) {
        fetching??=fetch("/film/score.mp3?v=10",{signal:cancel.signal})
          .then(r=>r.ok ? r.arrayBuffer() : Promise.reject())
          .then(raw=>ctx.decodeAudioData(raw))
          .finally(()=>{fetching=null;});
        const decoded=await fetching;
        if (!closed) mix=decoded;
      }
      sync();
    } catch { /* The illustration and sound retry stay usable offline. */ }
  }
  async function load() {
    document.fonts.load("400 36px Bangers").catch(()=>{});
    // A failed import can stay cached until reload. A deliberate retry
    // must re-request the module even in an in-app browser.
    const file="/film/draw.js?v=10"+(retries ? "&retry="+retries : "");
    const desk=new Image();
    desk.src="/film/desk.webp?v=10";
    // The opening only needs the illustration and mix. Decode the game
    // in parallel, at lower priority, and retry a lost response once.
    const image=new Image();
    image.fetchPriority="low";
    image.src="/film/screen.webp?v=10";
    frames=image.decode().catch(()=>{
      if (closed) return;
      image.src+="&retry";
      return image.decode();
    }).then(()=>{ frames=null; return true; },()=>false);
    const [art]=await Promise.all([import(file),desk.decode()]);
    if (closed) return;
    length=art.duration;
    capture=art.capture;
    // The scene and its typography are drawn directly at display density.
    // Reserve some room to rotate the phone without a second asset request.
    const pixels=Math.max(innerWidth,screen.width)*devicePixelRatio;
    const width=Math.min(1440,Math.max(1080,Math.ceil(pixels/8)*8));
    canvas.width=width;
    canvas.height=width*5/4;
    draw=art.renderer(canvas,image,desk);
  }
  async function play(edit=false) {
    pause();
    const id=intent;
    const sound=edit ? Promise.resolve() : audio();
    try { await (ready??=load()); }
    catch { if (!closed) { retries++; failed("Couldn’t download the animation."); } return; }
    if (closed) return;
    if (id!==intent) { if (!running) paint(); return; }
    // A blocked audio request must not strand the picture.
    await Promise.race([sound,new Promise(resolve=>setTimeout(resolve,1400))]);
    if (closed || document.hidden) return;
    if (id!==intent) { if (!running) paint(); return; }
    if (at>=length) at=0;
    start=clock()-at;
    running=!edit;
    if (needsGame(at)) return waitForGame(at);
    sync();
    paint();
  }
  return {
    get duration(){return length;},
    get currentTime(){return time();},
    set currentTime(seconds){pause(); at=Math.min(length,Math.max(0,seconds)); paint();},
    get paused(){return !running;},
    get silent(){return running && !buffering && !source;},
    play,pause,audio,
    close() {
      closed=true;
      pause();
      cancel.abort();
      if (ctx) { ctx.onstatechange=null; ctx.close().catch(()=>{}); }
      draw=mix=null;
      canvas.width=canvas.width;
    },
  };
}
