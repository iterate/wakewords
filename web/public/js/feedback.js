/** Each clip is at most 2.5 s. No disk, upload, timers, or microphone ownership. */
export class RecentAudio {
  constructor() {
    this.ring = new Int16Array(40000);
    this.clear();
  }
  clear() {
    this.ring.fill(0);
    this.pos = this.length = this.frames = 0;
    this.lastSpeech = this.lastVoiceClip = null;
    this.commandStart = this.commandClip = null;
    this.floor = 0.002;
    this.clippedUntil = 0;
  }
  get clipping() {
    return this.frames < this.clippedUntil;
  }
  push(frame, command = false) {
    if (frame.length !== 320) throw new Error("Expected one 20 ms frame");
    this.ring.set(frame, this.pos);
    this.pos = (this.pos + frame.length) % this.ring.length;
    this.length = Math.min(this.ring.length, this.length + frame.length);
    this.frames++;
    let power = 0, clipped = 0;
    for (const v of frame) {
      power += (v / 32768) ** 2;
      if (v === 32767 || v === -32768) ++clipped;
    }
    // Allow an occasional full-scale peak. Keep the warning visible
    // long enough to read on a phone, without changing inference.
    if (clipped >= 8) this.clippedUntil = this.frames + 100;
    const rms = Math.sqrt(power / frame.length);
    this.floor += (rms - this.floor) * (rms < this.floor ? 0.16 : 0.003);
    if (rms > Math.max(.003, this.floor * 2.4)) {
      if (command && (!this.lastSpeech || this.frames - this.lastSpeech > 40)) {
        this.commandStart = this.frames;
        this.commandClip = null;
      }
      this.lastSpeech = this.frames;
      this.lastVoiceClip = null;
    }
    // Preserve an utterance through a short pause while the user finds Missed.
    if (this.lastSpeech && this.frames - this.lastSpeech === 16) this.lastVoiceClip = this.snapshot();
    if (this.lastVoiceClip && this.frames - this.lastSpeech > 400) this.lastVoiceClip = null;
    // A slow command can outlast the ring. Save its first two seconds,
    // with some lead-in, so a miss includes the name and not just the tail.
    if (!command || (this.commandStart && this.frames - this.commandStart > 400)) {
      this.commandStart = this.commandClip = null;
    } else if (this.commandStart && this.frames - this.commandStart === 105) {
      this.commandClip = this.snapshot();
    }
    return rms;
  }
  snapshot() {
    const pcm = new Int16Array(this.length);
    const first = (this.pos + this.ring.length - this.length) % this.ring.length;
    const n = Math.min(this.length, this.ring.length - first);
    pcm.set(this.ring.subarray(first, first+n));
    pcm.set(this.ring.subarray(0, this.length-n), n);
    return pcm;
  }
  recent() { return this.commandClip || this.lastVoiceClip || this.snapshot(); }
}

// A preview can show the proposed ID without setting anything on the device.
// Reuse it on confirmation, even if the browser blocks local storage.
let provisional;
export function speakerId({ persist = true } = {}) {
  const key = "iterate_ww_speaker_id";
  try {
    const known = localStorage.getItem(key);
    if (known) return known;
  } catch { /* Private browsing may deny storage. */ }
  const id = provisional ??= "web_" + crypto.randomUUID();
  if (persist) {
    try { localStorage.setItem(key, id); provisional = null; } catch { /* Use this tab only. */ }
  }
  return id;
}

export function encodePCM(pcm) {
  const bytes = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x4000) {
    text += String.fromCharCode(...bytes.subarray(i, i + 0x4000));
  }
  return btoa(text);
}

export async function uploadClip(word, record) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch("/api/models/" + encodeURIComponent(word) + "/clips", {
      method: "POST", signal: controller.signal, headers: { "Content-Type": "application/json" },
      body: JSON.stringify(record),
    });
    if (!response.ok) throw new Error("Upload failed");
    const result = await response.json();
    if (!result.ok || !result.id) throw new Error("Upload not confirmed");
    return result;
  } finally {
    clearTimeout(timeout);
  }
}
