import { consent, recordingType, summarize } from "./recording.js";

// Browser only. A small separate index makes history cheap even with many WAVs.
// Both writes share a transaction. A timer can never overwrite a newer Stop.
function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open("iterate-wake-sessions", 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore("takes", { keyPath: "id" });
      req.result.createObjectStore("index", { keyPath: "id" });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error("Local history locked"));
  });
}

async function transaction(mode, fn) {
  const db = await openDB();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(["takes", "index"], mode);
      tx.onabort = () => reject(tx.error || new Error("Changed in another tab"));
      const result = fn(tx.objectStore("takes"), tx.objectStore("index"), tx);
      tx.oncomplete = () => resolve(result?.result);
    });
  } finally {
    db.close();
  }
}

function card(rec) {
  return {
    ...summarize(rec.events), receipt: rec.receipt, revision: rec.revision,
    pending: rec.pending, bytes: rec.audio.byteLength,
  };
}

export class SessionShelf {
  constructor() {
    this.queue = Promise.resolve();
    this.unsaved = new Map();
  }

  save(rec) {
    const version = rec.revision || 0;
    const snapshot = {
      id: rec.id, speaker_id: rec.speaker_id, consent: rec.consent, events: rec.events, audio: rec.audio,
      details: rec.details, receipt: rec.receipt, pending: rec.pending, round: rec.round, tokens: rec.tokens, revision: version + 1,
    };
    rec.revision = snapshot.revision;
    this.queue = this.queue.then(async () => {
      if (rec.stale) return false;
      try {
        await transaction("readwrite", (takes, index, tx) => {
          const compare = index.get(rec.id);
          compare.onsuccess = () => {
            const expected = this.unsaved.get(rec.id)?.baseRevision ?? version;
            if ((compare.result?.revision || 0) !== expected) {
              // A superseded copy must never shadow History or be uploaded.
              rec.stale = compare.result ? "changed" : "deleted";
              return tx.abort();
            }
            takes.put(snapshot);
            index.put(card(snapshot));
          };
        });
        this.unsaved.delete(rec.id);
        return true;
      } catch {
        if (rec.stale) {
          this.unsaved.delete(rec.id);
          return false;
        }
        // Quota errors or private mode. Keep review and file export usable.
        const baseRevision = this.unsaved.get(rec.id)?.baseRevision ?? version;
        this.unsaved.set(rec.id, { ...snapshot, baseRevision });
        return false;
      }
    });
    return this.queue;
  }

  async list() {
    await this.queue;
    const index = new Map();
    let available = true;
    try {
      const rows = await transaction("readonly", (_, meta) => meta.getAll());
      for (const row of rows) index.set(row.id, row);
    } catch { available = false; }
    for (const rec of this.unsaved.values()) index.set(rec.id, { ...card(rec), volatile: true });
    return { available, rows: [...index.values()].sort((a, b) => b.started.localeCompare(a.started)) };
  }

  async get(id) {
    await this.queue;
    const fromTab = this.unsaved.get(id);
    if (fromTab) return { ...fromTab, saved: false };
    const rec = await transaction("readonly", takes => takes.get(id));
    if (!rec) throw new Error("Recording unavailable");
    return { ...rec, saved: true };
  }

  async remove(id) {
    await this.queue;
    try {
      await transaction("readwrite", (takes, index) => {
        takes.delete(id);
        index.delete(id);
      });
    } catch (e) {
      if (this.unsaved.get(id)?.baseRevision !== 0) throw e;
    }
    this.unsaved.delete(id);
  }
}

// The preview and the wire format share this allowlist. Local editing
// tokens, history revisions and receipt state never enter the header.
export function recordingHeader(rec) {
  return {
    consent: rec.consent ?? consent, speaker_id: rec.speaker_id, details: rec.details || {}, events: rec.events,
  };
}

// One JSON line and a complete WAV. No half-written sessions on the server.
export function recordingBody(rec) {
  return new Blob([JSON.stringify(recordingHeader(rec)), "\n", rec.audio], { type: recordingType });
}

export async function shareRecording(rec) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 60000);
  try {
    const response = await fetch("/api/recordings", {
      method: "POST", signal: controller.signal, body: recordingBody(rec), redirect: "error",
      referrerPolicy: "no-referrer", credentials: "omit",
    });
    if (response.status === 409) throw new Error("A different version of this session was already received.");
    if (response.status === 400 || response.status === 413) {
      throw new Error("This session could not be accepted. You can still download your files.");
    }
    if (response.ok) {
      const { receipt } = await response.json();
      if (/^[a-f0-9]{64}$/.test(receipt)) return receipt;
    }
  } finally {
    clearTimeout(timeout);
  }
  throw new Error("No upload confirmation");
}
