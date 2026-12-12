/** One capture path for the microphone demo, feedback, and session recorder. */
export const micConstraints = {
  audio: { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: true },
};

const RATE = 16000;
// Feed the detector from sample one. Wait for 200 ms of real capture before
// asking anyone to speak. Wall time can elapse while a phone mic is stalled.
export const promptLeadSamples = RATE / 5;
const TAPS = 64;
const clamp16 = (x) => Math.max(-32768, Math.min(32767, Math.round(32768 * x)));

/**
 * Causal Hann-windowed sinc. The time accumulator is in integer ticks, so a
 * block boundary never changes the sample rate or the phase of the filter.
 * There is one coefficient row at 48 kHz, 160 different rows at 44.1 kHz.
 */
export class PCM16Stream {
  constructor(rate, onFrame, frameLength = 320) {
    if (!(rate > 0 && Number.isFinite(rate))) throw new Error("Invalid microphone rate");
    this.rate = rate;
    this.onFrame = onFrame;
    this.phase = this.pos = this.used = 0;
    this.ring = new Float32Array(TAPS);
    this.frame = new Int16Array(frameLength);
    this.coefficients = new Map();
  }

  kernel() {
    // Fractional delay behind the most recent input sample. Bound the table
    // even for hardware reporting a nonstandard fractional sample rate.
    const phase = Math.round(this.phase / RATE * 1600);
    let row = this.coefficients.get(phase);
    if (row) return row;
    const cutoff = 0.91 * Math.min(1, RATE / this.rate);
    row = new Float32Array(TAPS);
    let total = 0;
    for (let i = 0; i < TAPS; i++) {
      const x = i - (TAPS / 2 - 1) - phase / 1600;
      const window = 0.5 * (1 + Math.cos(2 * Math.PI * x / TAPS));
      row[i] = window * (x === 0 ? cutoff : Math.sin(Math.PI * cutoff * x) / (Math.PI * x));
      total += row[i];
    }
    for (let i = 0; i < TAPS; i++) row[i] /= total;
    this.coefficients.set(phase, row);
    return row;
  }

  put(sample) {
    this.frame[this.used++] = clamp16(sample);
    if (this.used !== this.frame.length) return;
    const complete = this.frame;
    this.frame = new Int16Array(complete.length);
    this.used = 0;
    this.onFrame(complete);
  }

  push(input) {
    if (this.rate === RATE) {
      for (let i = 0; i < input.length; i++) this.put(input[i]);
      return;
    }
    for (let i = 0; i < input.length; i++) {
      this.ring[this.pos] = input[i];
      this.phase += RATE;
      while (this.phase >= this.rate) {
        this.phase -= this.rate;
        const row = this.kernel();
        let acc = 0;
        for (let j = 0; j < TAPS; j++) acc += row[j] * this.ring[(this.pos - j) & (TAPS - 1)];
        this.put(acc);
      }
      this.pos = (this.pos + 1) & (TAPS - 1);
    }
  }
}

// Start loading the capture module during the same tap as the permission
// prompt. There is no audio connection until connectMic receives a stream.
const worklets = new WeakMap();
export function prepareMic(ctx) {
  if (!ctx.audioWorklet || typeof AudioWorkletNode === "undefined") return;
  if (!worklets.has(ctx)) {
    const ready = Promise.resolve().then(() => ctx.audioWorklet.addModule("/js/mic-worklet.js"))
      .then(() => null, error => error);
    worklets.set(ctx,ready);
  }
  return worklets.get(ctx);
}

export async function connectMic(ctx, stream, onFrame, frameLength = 320, onStall) {
  const source = ctx.createMediaStreamSource(stream);
  let received = false, muted = false, generation = 0, acknowledged = 0;
  const deliver = (frame) => {
    if (muted || acknowledged!==generation) return;
    received = true;
    onFrame(frame);
  };
  let node,resampler;
  if (ctx.audioWorklet && typeof AudioWorkletNode !== "undefined") {
    try {
      const error = await prepareMic(ctx);
      if (error) throw error;
      node = new AudioWorkletNode(ctx, "wake-capture", {
        channelCount: 1, channelCountMode: "explicit", outputChannelCount: [1],
        processorOptions: { frameLength },
      });
      node.port.onmessage = (event) => {
        if (typeof event.data==="number") acknowledged=event.data;
        else deliver(event.data);
      };
    } catch (error) {
      if (!ctx.createScriptProcessor || ctx.state === "closed") throw error;
    }
  }
  if (!node) {
    // Older WebViews and browsers where the Worklet module failed to load.
    resampler = new PCM16Stream(ctx.sampleRate, deliver, frameLength);
    node = ctx.createScriptProcessor(512, 1, 1);
    node.onaudioprocess = (event) => {
      if (!muted) resampler.push(event.inputBuffer.getChannelData(0));
    };
  }
  source.connect(node);
  node.connect(ctx.destination); // output is always silent
  // Phones can interrupt capture without ending the track or suspending
  // the context. Digital silence is still a valid stream of frames.
  let inactive = 0;
  const timer = onStall && setInterval(() => {
    if (muted) { inactive=0; return; }
    const stalled = stream.getAudioTracks().every((t) => t.muted || t.readyState === "ended");
    inactive = received && !stalled ? 0 : inactive + 1;
    received = false;
    if (inactive === 5) {
      clearInterval(timer);
      onStall();
    }
  }, 1000);
  return {
    // The track is also disabled by the caller. Drop queued messages
    // and reset the resampler so a partial frame cannot cross turns.
    mute(value) {
      muted=value;
      inactive=0;
      if (node.port) node.port.postMessage({muted,generation:++generation});
      else resampler=new PCM16Stream(ctx.sampleRate,deliver,frameLength);
    },
    disconnect() {
      if (timer !== undefined) clearInterval(timer);
      if (node.port) node.port.close();
      else node.onaudioprocess = null;
      source.disconnect?.();
      node.disconnect();
    },
  };
}
