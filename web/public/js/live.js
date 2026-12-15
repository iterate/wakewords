// Subscribe before the first read. Re-read on open, including reconnects
// after a backgrounded tab. A burst during a query costs one trailing read.
export function liveQuery(views, read, {watch=true}={}) {
  let source, retry, fallback, queued, reading, again, paused = false;
  const dirty=new Set();
  const active = () => !document.hidden && !paused;
  async function refresh(changes=views) {
    if (!active()) return;
    if (reading) {
      for(const change of changes) dirty.add(change);
      again=true;
      return;
    }
    reading = true;
    try { await read(changes); }
    finally {
      reading = false;
      if (again) { again = false; schedule(); }
    }
  }
  function schedule(change) {
    if(change) dirty.add(change);
    queued ??= setTimeout(()=>{
      queued=null;
      const changes=dirty.size ? [...dirty] : views;
      dirty.clear();
      void refresh(changes);
    },500);
  }
  function disconnect() {
    clearTimeout(retry);
    clearTimeout(fallback);
    clearTimeout(queued);
    dirty.clear();
    again = false;
    queued = null;
    source?.close();
    source = null;
  }
  function connect() {
    disconnect();
    if (!active() || !watch) return;
    function offline() {
      source?.close();
      source=null;
      clearTimeout(fallback);
      void refresh();
      retry = setTimeout(connect,25000 + Math.random()*10000);
    }
    try {
      const stream = source = new EventSource("/api/progress/live");
      // All viewers share an eight-second pulse. A sleeping phone or
      // proxy can lose the stream without ever reporting CLOSED.
      function arm(ms=25000 + Math.random()*5000) {
        clearTimeout(fallback);
        fallback=setTimeout(()=>{ if (source===stream) offline(); },ms);
      }
      arm(2400);
      stream.onopen = () => {
        if (stream!==source) return;
        arm();
        void refresh();
      };
      stream.onmessage = e => {
        if (stream!==source) return;
        arm();
        if (views.includes(e.data)) schedule(e.data);
      };
      stream.onerror = () => { if (stream===source) offline(); };
    } catch { offline(); }
  }
  document.addEventListener("visibilitychange",connect);
  window.addEventListener("pagehide",disconnect);
  window.addEventListener("pageshow",e=>{ if (e.persisted) connect(); });
  window.addEventListener("online",connect);
  connect();
  return {
    refresh:()=>refresh(),
    watch(value) { if (watch!==value) { watch=value; connect(); } },
    pause(value) { if (paused!==value) { paused=value; connect(); } },
  };
}

// Earlier possible misses and validation labels need a human listener.
// Only the new, opted-in training queue goes to the audio model.
export function reviewCounts({pending,queued}) {
  if (!pending) return "";
  const clips=n=>n+(n===1?" clip":" clips");
  if (queued==null || queued>pending) return clips(pending)+" awaiting review.";
  const owner=pending-queued;
  return [queued && clips(queued)+" queued for Astra.",
    owner && owner+(owner===1?" possible miss needs":" possible misses need")+" owner review."].filter(Boolean).join(" ");
}

export function reviewTime(review) {
  if (!review) return "";
  const {signals,negatives,at,needsFit}=review;
  const status=signals===0 && negatives>0 ? "Training needs a confirmed wake." :
    negatives===0 && signals>0 ? "Training needs an example that should stay quiet." :
    needsFit ? "Ready for a new fit." : "";
  const next=!at ? (needsFit ? "No review queued." : "") :
    at<=Date.now() ? "Review due now." : "Next review around "+
      new Date(at).toLocaleString(undefined,{day:"numeric",month:"short",hour:"numeric",minute:"2-digit"})+".";
  return [status,next].filter(Boolean).join(" ");
}
