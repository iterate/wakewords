// Each card gets an edit token. A separate random round groups one test.
// Neither token identifies a browser or connects to the optional voice upload.
const queue = new Map();
let timer, inFlight=0, delay=2000;
const status = () => {
  const message = [...queue.values()].some(e=>!e.active) ? "Some ratings are waiting for a connection." : "";
  document.querySelectorAll("[data-event-status]").forEach(el => { el.textContent = message; });
};

async function send(entry) {
  const { data } = entry;
  // Start the keepalive request before a user can navigate away. An older
  // revision may still be in flight. The server counts only the newest.
  if (entry.active) return;
  entry.active = true;
  inFlight++;
  let retryAfter=0;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);
  try {
    const response = await fetch("/api/events/" + entry.pack, {
      method: "POST", body: JSON.stringify(data), credentials: "omit", keepalive: true,
      headers: { "Content-Type": "application/json" }, referrerPolicy: "no-referrer",
      redirect: "error", signal: controller.signal,
    });
    // Retrying a rejected payload cannot fix it. Busy and timed-out
    // responses are transient, as is losing an acknowledgement.
    if (response.status===408 || response.status===429 || response.status>=500)
      retryAfter=Number(response.headers.get("Retry-After"))*1000 || 0;
    else if (response.status>=400 || (response.ok && (await response.json()).ok)) {
      if (queue.get(data.id) === entry) queue.delete(data.id);
    }
  } catch { /* Keep this revision until the connection recovers. */ }
  finally {
    clearTimeout(timeout);
    entry.active = false;
    inFlight--;
    if (queue.get(data.id) === entry && !timer) {
      // One cooldown per tab, even if the player keeps rating. Spread
      // retries across browsers and drain the backlog a few at a time.
      const wait=Math.max(delay,Math.min(retryAfter,120000));
      timer=setTimeout(recover, wait*(1+Math.random()*.25));
      delay=Math.min(60000,delay*2);
    }
    flush();
  }
}

function flush() {
  if (!queue.size) delay=2000;
  for (const item of queue.values()) {
    if (timer || inFlight>=4) break;
    if (!item.active) void send(item);
  }
  status();
}
function recover() {
  clearTimeout(timer);
  timer=null;
  flush();
}

if (typeof window !== "undefined") {
  window.addEventListener("online", recover);
  window.addEventListener("pagehide", recover);
}

export function report(pack, previous, { round, source, mode, variant, word, target, label, phrase, effort }) {
  const id = previous?.id || crypto.randomUUID();
  const day = previous?.day ?? Math.floor(Date.now() / 86400000);
  const revision = (previous?.revision ?? -1) + 1;
  const data = { id, round, day, revision, source, mode, variant, word, target: target || null, label };
  if (mode==="mix" && phrase) data.phrase=phrase;
  if (effort) {
    data.workMs=effort.workMs;
    data.position=effort.position;
  }
  const entry = { pack, data };
  if (queue.size >= 128 && !queue.has(id)) queue.delete(queue.keys().next().value);
  queue.set(id, entry);
  flush();
  return { id, day, revision };
}

// Studio identifiers for editing live only on the device. They are deliberately
// separate from the event IDs in the optional audio submission.
export function studioSettings(first) {
  const adjusted = first.models.some(m => m.originalThreshold !== m.threshold);
  const quick = /^quick-(words|commands|free|quiet|mix)$/.exec(first.scriptId);
  if (quick) return {
    source:first.capture==="hold"?"hold":"quick", mode:quick[1], variant:first.pack_sha256 === first.release_sha256 ? "default" : "subset",
  };
  return {
    source: "studio", mode: first.scriptId === "custom" ? "custom" : first.scriptId ? "guided" : "free",
    variant: adjusted ? "adjusted" : first.pack_sha256 === first.release_sha256 ? "default" : "subset",
  };
}

export function studioRating(rec, row, label) {
  const first = rec.events[0];
  const token = rec.tokens?.[row.id];
  rec.tokens = { ...rec.tokens };
  rec.round ??= crypto.randomUUID();
  rec.tokens[row.id] = report(first.release_sha256, token, {
    round: rec.round, ...studioSettings(first),
    word: row.model, target: row.prompt?.expectedModel, phrase:row.prompt?.phraseId, effort:row.effort,
    label: label || (row.triggered ? "wake" : "removed"),
  });
}

// Peer comparisons omit this practice run on the server. The random token
// stays out of URLs, recorder uploads and public responses.
export async function compareSessions(node, pack, round, settings, names, score, { showOwn = true } = {}) {
  const marker = Symbol();
  node.marker = marker;
  node.textContent = "";
  const ownPass = score.tp + score.tn;
  const ownTotal = ownPass + score.fp + score.fn;
  if (!ownTotal || !round) return;
  const mine = showOwn ? "This test · " + ownPass + " of " + ownTotal + " successful." : "";
  node.textContent = mine;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const response = await fetch("/api/dashboard/" + pack, {
      headers: { "X-Exclude-Round": round }, cache: "no-store", credentials: "omit",
      referrerPolicy: "no-referrer", redirect: "error", signal: controller.signal,
    });
    if (!response.ok) return;
    const data = await response.json();
    if (node.marker !== marker || data.pack_sha256 !== pack || !Array.isArray(data.sessions)) return;
    let sessions = 0, passed = 0, total = 0;
    for (const other of data.sessions) {
      if (other.mode !== settings.mode || other.source !== settings.source || other.variant !== settings.variant) continue;
      const rows = other.words.filter(row => names.includes(row.word));
      if (!rows.length) continue;
      sessions++;
      for (const row of rows) {
        const good = (row.tp || 0) + (row.tn || 0);
        passed += good;
        total += good + (row.fn || 0) + (row.fp || 0);
      }
    }
    if (!sessions && !showOwn) return;
    const peers = sessions
      ? (sessions === 1 ? "One other session" : sessions + " other sessions") + " · " + passed + " of " + total + " ratings successful in 30 days."
      : "First test of these words in this mode in 30 days.";
    node.textContent = [mine,peers].filter(Boolean).join(" ");
    if (data.truncated) node.textContent += " Recent reports only.";
  } catch { /* This test is still available offline. */ }
  finally { clearTimeout(timer); }
}
