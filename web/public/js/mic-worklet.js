import { PCM16Stream } from "./capture.js";

class WakeCapture extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const fresh=()=>new PCM16Stream(sampleRate, (frame) => {
      this.port.postMessage(frame,[frame.buffer]);
    },options.processorOptions.frameLength);
    this.pcm=fresh();
    this.port.onmessage=({data})=>{
      this.pcm=data.muted ? null : fresh();
      this.port.postMessage(data.generation);
    };
  }
  process(inputs) {
    const mono = inputs[0][0];
    if (mono) this.pcm?.push(mono);
    return true;
  }
}

registerProcessor("wake-capture", WakeCapture);
