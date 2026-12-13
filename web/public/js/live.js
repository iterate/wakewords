// Subscribe before the first read. Re-read on open, including reconnects
// after a backgrounded tab. A burst during a query costs one trailing read.
export function liveQuery(views, read) {
  let ws, retry, fallback, queued, reading, again, paused = false;
  const active = () => !document.hidden && !paused;
  async function refresh() {
    if (!active()) return;
    if (reading) { again = true; return; }
    reading = true;
    try { await read(); }
    finally {
      reading = false;
      if (again) { again = false; schedule(); }
    }
  }
  function schedule() {
    queued ??= setTimeout(()=>{ queued = null; void refresh(); },500);
  }
  function disconnect() {
    clearTimeout(retry);
    clearTimeout(fallback);
    clearTimeout(queued);
    queued = null;
    ws?.close();
    ws = null;
  }
  function connect() {
    disconnect();
    if (!active()) return;
    function offline() {
      clearTimeout(fallback);
      void refresh();
      retry = setTimeout(connect,30000);
    }
    try {
      const url = new URL("/api/progress/live",location.href);
      url.protocol = url.protocol==="https:" ? "wss:" : "ws:";
      const socket = ws = new WebSocket(url);
      fallback = setTimeout(()=>socket.close(),2400);
      socket.onopen = () => {
        if (socket!==ws) return;
        clearTimeout(fallback);
        void refresh();
      };
      socket.onmessage = e => { if (socket===ws && views.includes(e.data)) schedule(); };
      socket.onclose = () => { if (socket===ws) offline(); };
    } catch { offline(); }
  }
  document.addEventListener("visibilitychange",connect);
  window.addEventListener("pagehide",disconnect);
  window.addEventListener("pageshow",e=>{ if (e.persisted) connect(); });
  window.addEventListener("online",connect);
  connect();
  return {
    refresh,
    pause(value) { if (paused!==value) { paused=value; connect(); } },
  };
}

export function reviewTime(review) {
  if (!review?.at) return "";
  if (review.at<=Date.now()) return "Review due now.";
  const time=new Date(review.at).toLocaleString(undefined,{day:"numeric",month:"short",hour:"numeric",minute:"2-digit"});
  return "Next review around "+time+".";
}
