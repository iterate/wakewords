// Safari doesn't expose Network Information. The first stylesheet and the
// document are already on the critical path and give us a free timing sample.
const link=navigator.connection;
const nav=performance.getEntriesByType("navigation")[0];
const css=performance.getEntriesByType("resource").find(e=>e.name.includes("/home.css"));
const latency=nav?.responseStart-nav?.requestStart;
// A fresh Chromium profile may report 1.5 Mbps and 100 ms even on a
// local connection. Require a measured delay before trusting that estimate.
const slowLink=()=>link?.saveData || /2g|3g/.test(link?.effectiveType) ||
  link?.downlink>0 && link.downlink<3.5 && latency>80;
export let limited=!!(slowLink() || latency>160 ||
  css?.responseEnd-css?.responseStart>100 && css?.transferSize>0);
export let illustratedFilm=limited || /iPhone|iPad|iPod/.test(navigator.userAgent) ||
  navigator.platform==="MacIntel" && navigator.maxTouchPoints>1;
const compactDesk="/film/desk-compact.webp?v=19";
export let deskURL=limited ? compactDesk : "/film/desk.webp?v=19";

let retries=0, warmed;
// Check again between stages, never change an in-flight audio clock.
export function downshift() {
  if (limited || !slowLink()) return false;
  warmed?.cancel.abort();
  warmed=null;
  deskURL=compactDesk;
  illustratedFilm=limited=true;
  return true;
}
async function soundtrack(signal,i=0) {
  const url=limited ? "/film/line-"+i+".mp3?v=19" : "/film/score.mp3?v=19";
  const response=await fetch(url,{signal,priority:limited?"high":"low"});
  if (!response.ok) throw Error("Soundtrack unavailable");
  return response.arrayBuffer();
}
async function artwork(signal) {
  // A failed import stays cached. Give the next attempt a fresh URL.
  const file="/film/draw.js?v=19b"+(retries ? "&retry="+retries : "");
  const desk=new Image();
  desk.fetchPriority=limited?"high":"low";
  const abandon=()=>desk.removeAttribute("src");
  signal.addEventListener("abort",abandon,{once:true});
  desk.src=deskURL;
  try {
    const [art]=await Promise.all([import(file),desk.decode()]);
    return {art,desk};
  } catch (error) { if (!signal.aborted) ++retries; throw error; }
  finally { signal.removeEventListener("abort",abandon); }
}

// Never create an AudioContext, play a frame or ask for the mic here.
export function preload(film) {
  if (link?.saveData || document.hidden) return;
  if (!illustratedFilm) film.preload="auto";
  else if (!warmed) {
    const cancel=new AbortController();
    warmed={cancel,art:artwork(cancel.signal).catch(()=>null),score:soundtrack(cancel.signal).catch(()=>null)};
  }
}

export function animation(canvas,refresh,failed,ended=()=>{},buffered=()=>{}) {
  let at=0, length=51.5, start=0, frame=0, draw, running=false, closed=false;
  let ctx, fetching, ready, intent=0, cues=[0], through=length;
  const mix=[], sources=[];
  const clock=()=>performance.now()/1000;
  const time=()=>running ? Math.min(Math.max(at,through),(sources.length ? ctx.currentTime : clock())-start) : at;
  const assets=warmed;
  const cancel=assets?.cancel ?? new AbortController();
  warmed=null;
  function pause() {
    ++intent;
    at=time();
    running=false;
    for (const node of sources.splice(0)) { if (node) { node.stop(); node.disconnect(); } }
    cancelAnimationFrame(frame);
    if (draw && !closed) refresh();
  }
  function paint() {
    if (closed || !draw) return;
    const now=time();
    try { draw(now); }
    catch { pause(); failed("Couldn’t draw this scene."); return; }
    if (now>=length && running) { pause(); ended(); return; }
    refresh();
    if (running && now<through) frame=requestAnimationFrame(paint);
  }
  // Schedule on the audio clock, including across pause and seek. If a
  // section is late, hold the scene at the end of the last spoken line.
  function sync(offset=time()) {
    if (!running || closed || !mix.length || document.hidden || ctx.state!=="running") return;
    const stalled=offset>=through && through<length;
    if (!sources.length || stalled) start=ctx.currentTime-offset;
    through=cues[mix.length]??length;
    for (let i=sources.length;i<mix.length;i++) {
      const from=Math.max(offset,cues[i]);
      const end=cues[i+1]??length;
      const node=from<end ? ctx.createBufferSource() : null;
      if (node) {
        node.buffer=mix[i];
        node.connect(ctx.destination);
        // Some decoders retain the 576-sample encoder delay and trailing
        // padding on 32 kHz MP3s. Gapless decoders return the exact duration.
        const delay=limited && mix[i].duration>end-cues[i]+.035 ? 576/32000 : 0;
        node.start(start+from,from-cues[i]+delay,end-from);
      }
      sources.push(node);
    }
    if (stalled && through>offset) paint();
    else refresh();
  }
  async function decode(i) {
    const raw=(i===0 && await assets?.score) || await soundtrack(cancel.signal,i);
    if (assets) assets.score=null;
    if (closed) return;
    const decoded=await ctx.decodeAudioData(raw);
    if (closed) return;
    mix.push(decoded);
    sync();
    if (i===0 && running) filling??=fill();
  }
  async function audio() {
    try {
      if (!ctx) {
        ctx=new (window.AudioContext || window.webkitAudioContext)();
        ctx.onstatechange=()=>{
          if (ctx.state==="running") sync();
          else if (sources.length) pause();
        };
      }
      const resumed=ctx.resume().catch(()=>{});
      if (!mix.length) {
        fetching??=decode(0).finally(()=>{fetching=null;});
        await fetching;
      }
      // WebKit can finish decoding before the audio device is running.
      // Keep the opening intact without hanging on a denied resume.
      if (ctx.state!=="running") await Promise.race([resumed,new Promise(resolve=>setTimeout(resolve,250))]);
      sync();
    } catch { /* The illustration and sound retry stay usable offline. */ }
  }
  let filling;
  async function fill() {
    try {
      for (let i=1;i<cues.length && !closed;i++) await decode(i);
      if (!closed) buffered();
    } catch { if (!closed) failed("Couldn’t download the next line."); }
  }
  async function load() {
    const cached=await assets?.art;
    if (closed) return;
    const {art,desk}=cached || await artwork(cancel.signal);
    if (closed) return;
    length=art.duration;
    if (limited) cues=art.cues;
    const pixels=Math.max(innerWidth,screen.width)*devicePixelRatio;
    const width=Math.min(1440,Math.max(1080,Math.ceil(pixels/8)*8));
    canvas.width=width;
    canvas.height=width*5/4;
    draw=art.renderer(canvas,desk);
  }
  async function play(edit=false) {
    pause();
    const id=intent;
    const sound=edit ? Promise.resolve() : audio();
    try { await (ready??=load()); }
    catch { if (!closed) failed("Couldn’t download the animation."); return; }
    if (closed) return;
    if (id!==intent) { if (!running) paint(); return; }
    // Don't skip the narrator's opening question on a slow link.
    await Promise.race([sound,new Promise(resolve=>setTimeout(resolve,limited?30000:3500))]);
    if (closed || document.hidden) return;
    if (id!==intent) { if (!running) paint(); return; }
    if (at>=length) at=0;
    start=clock()-at;
    running=!edit;
    sync(at);
    paint();
    if (!edit && mix.length) filling??=fill();
  }
  return {
    get duration(){return length;},
    get currentTime(){return time();},
    set currentTime(seconds){pause(); at=Math.min(length,Math.max(0,seconds)); paint();},
    get paused(){return !running;},
    get waiting(){return running && through<length && time()>=through;},
    get silent(){return running && !sources.length;},
    play,pause,audio,
    close() {
      closed=true;
      pause();
      cancel.abort();
      if (ctx) { ctx.onstatechange=null; ctx.close().catch(()=>{}); }
      mix.length=0;
      draw=null;
      canvas.width=canvas.width;
    },
  };
}
