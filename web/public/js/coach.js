// Brief spoken help for a first game. Keep the captured clock, detector
// and recording paused together. The user can interrupt any hint.
export function coach(mic,sounds,boundary,allowed,changed) {
  const clips=new Map(), done=new Set();
  let pending, current, watchdog;
  try {
    for (const key of ["read","judge","multiple"])
      if (sessionStorage.getItem("hint."+key)) done.add(key);
  } catch {}
  function remember(key) {
    done.add(key);
    try { sessionStorage.setItem("hint."+key,"1"); } catch {}
  }
  function cancel() {
    clearTimeout(pending?.timer);
    pending=null;
    if (!current) return;
    clearTimeout(watchdog);
    current.onended=null;
    current.disconnect();
    try { current.stop(); } catch {}
    current=null;
    mic.guide(false);
    changed();
  }
  function cue(name,delay) {
    const key=name==="guide" || name==="prompt" ? "read" : name;
    if (done.has(key) || !sounds.enabled || current || !mic.running || mic.muted) return;
    if (pending?.name===name) return;
    cancel();
    const ctx=mic.ctx;
    if (!clips.has(name)) {
      const clip=fetch("/guide/"+name+".mp3",{credentials:"omit",signal:globalThis.AbortSignal?.timeout?.(4500)})
        .then(r=>r.ok ? r.arrayBuffer() : null)
        .then(bytes=>bytes && ctx.decodeAudioData(bytes)).catch(()=>null);
      clips.set(name,clip);
    }
    // A late download never starts a new instruction mid-sentence.
    const request=pending={name};
    request.timer=setTimeout(async()=>{
      const buffer=await clips.get(name);
      if (request!==pending) return;
      pending=null;
      if (!buffer || ctx!==mic.ctx || ctx.state!=="running" || !sounds.enabled ||
          !mic.running || mic.muted || document.hidden || !allowed(name)) return;
      try {
        const source=ctx.createBufferSource(), gain=ctx.createGain();
        gain.gain.value=.85;
        source.buffer=buffer;
        source.connect(gain).connect(ctx.destination);
        current=source;
        source.onended=()=>{
          if (current!==source) return;
          remember(key);
          cancel();
        };
        mic.guide(true);
        boundary();
        changed();
        source.start();
        // A suspended output route can swallow the ended event on mobile.
        watchdog=setTimeout(cancel,buffer.duration*1000+500);
      } catch { cancel(); }
    },delay);
  }
  return {cue,cancel,
    answered(many=false) {
      remember("read");
      remember("judge");
      if (many) remember("multiple");
      cancel();
    },
  };
}
