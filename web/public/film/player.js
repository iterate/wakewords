// Play the source artwork with the final mix. The audio graph is opened
// directly on the gesture. No video codec, redirects or ranges are needed.
export function animation(canvas,refresh,failed) {
  let at=0, length=28.8, start=0, frame=0, draw, running=false, closed=false;
  let ctx, mix, source, ready, image, intent=0;
  const clock=()=>performance.now()/1000;
  const time=()=>Math.min(length,running ? (source ? ctx.currentTime : clock())-start : at);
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
    running=false;
    stopAudio();
    cancelAnimationFrame(frame);
    if (draw && !closed) refresh();
  }
  function paint() {
    if (closed || !draw) return;
    const now=time();
    try { draw(now); }
    catch { pause(); failed("Couldn’t draw this scene."); return; }
    if (now>=length && running) return pause();
    refresh();
    if (running) frame=requestAnimationFrame(paint);
  }
  function audio() {
    try {
      ctx??=new (window.AudioContext || window.webkitAudioContext)();
      ctx.resume().catch(()=>{});
      if (mix) return Promise.resolve();
      return fetch("/film/score.mp3",{signal:cancel.signal})
        .then(r=>r.ok ? r.arrayBuffer() : Promise.reject())
        .then(raw=>ctx.decodeAudioData(raw)).then(result=>{mix=result;}).catch(()=>{});
    } catch { return Promise.resolve(); }
  }
  async function load() {
    image=new Image();
    image.src="/film/screen.webp";
    const [art]=await Promise.all([import("./draw.js"),image.decode()]);
    if (closed) return;
    length=art.duration;
    draw=art.renderer(canvas,image);
  }
  async function play(edit=false) {
    pause();
    const id=intent;
    const sound=edit ? Promise.resolve() : audio();
    try { await (ready??=load()); }
    catch { if (!closed) failed("Couldn’t download the animation."); return; }
    if (closed) return;
    if (id!==intent) { if (!running) paint(); return; }
    // A blocked audio request must not strand the picture.
    await Promise.race([sound,new Promise(resolve=>setTimeout(resolve,1400))]);
    if (closed || document.hidden) return;
    if (id!==intent) { if (!running) paint(); return; }
    if (at>=length) at=0;
    if (mix && ctx.state==="running" && !edit) {
      source=ctx.createBufferSource();
      source.buffer=mix;
      source.connect(ctx.destination);
      source.start(0,at);
    }
    start=(source ? ctx.currentTime : clock())-at;
    running=!edit;
    paint();
  }
  return {
    get duration(){return length;},
    get currentTime(){return time();},
    set currentTime(seconds){pause(); at=Math.min(length,Math.max(0,seconds)); paint();},
    get paused(){return !running;},
    get silent(){return running && !source;},
    play,pause,
    close() {
      closed=true;
      pause();
      cancel.abort();
      ctx?.close().catch(()=>{});
      draw=image=mix=null;
      canvas.width=canvas.width;
    },
  };
}
