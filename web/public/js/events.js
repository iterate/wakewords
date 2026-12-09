/**
 * Versioned Event Contracts & Typed EventBus for iterate Wake-Word Training Sessions.
 *
 * Every state transition, detection, transcript segment, prompt, and Tinder-style
 * TP/FP/FN user label flows through this bus as an immutable, timestamped event.
 * Persisted events are serialized 1-to-1 as append-only JSONL for training pipelines.
 */

export const EVENT_SCHEMA_VERSION = "1.0";

/** Event types persisted to sessions/<id>/events.jsonl (high-rate frame/audio events stay in-memory). */
export const PERSISTED_EVENT_TYPES = new Set([
  "session.started",
  "detector.activated",
  "transcript.segment",
  "prompt.shown",
  "prompt.completed",
  "feedback.confirmed_tp",
  "feedback.false_positive",
  "feedback.missed",
  "session.ended",
]);

let _seq = 0;

export function makeEventId(prefix = "evt") {
  _seq += 1;
  return `${prefix}_${Date.now().toString(36)}_${_seq.toString(36)}`;
}

export class EventBus {
  constructor() {
    this._listeners = new Map();
    this._log = [];
    this._sessionStartWallMs = 0;
  }

  startClock() {
    this._sessionStartWallMs = performance.now();
    this._log = [];
  }

  /** Milliseconds elapsed since session start. */
  nowMs() {
    return this._sessionStartWallMs ? Math.round(performance.now() - this._sessionStartWallMs) : 0;
  }

  on(type, handler) {
    if (!this._listeners.has(type)) this._listeners.set(type, new Set());
    this._listeners.get(type).add(handler);
    return () => this._listeners.get(type)?.delete(handler);
  }

  emit(type, payload = {}) {
    const evt = {
      schema: EVENT_SCHEMA_VERSION,
      id: payload.id || makeEventId(type.split(".")[0]),
      type,
      tMs: payload.tMs ?? this.nowMs(),
      wallIso: new Date().toISOString(),
      ...payload,
    };
    if (PERSISTED_EVENT_TYPES.has(type)) {
      this._log.push(evt);
    }
    const specific = this._listeners.get(type);
    if (specific) {
      for (const fn of specific) fn(evt);
    }
    const wildcard = this._listeners.get("*");
    if (wildcard) {
      for (const fn of wildcard) fn(evt);
    }
    return evt;
  }

  getPersistedEvents() {
    return this._log.slice();
  }

  toJsonl() {
    return this._log.map((e) => JSON.stringify(e)).join("\n") + (this._log.length ? "\n" : "");
  }
}
