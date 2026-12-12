import { readWav, ROOT } from "./shipped-path.mjs";
import path from "node:path";

const synthetic = Array.from(readWav(path.join(ROOT, "test/fixtures/computer.wav")).samples);

export async function fakeInput(page,{handsFree=false}={}) {
  if (handsFree) await page.addInitScript(()=>{
    document.addEventListener("DOMContentLoaded",()=>{
      const option=document.querySelector("#hands-free");
      if (option) option.checked=true;
    });
  });
  await page.addInitScript((pcm) => {
    const RealContext = window.AudioContext || window.webkitAudioContext;
    window.tones=[];
    window.AudioContext = class extends RealContext {
      createOscillator() {
        // Observe real scheduling without playing a sound on the host.
        const tone={frequency:{},connect:gain=>gain,disconnect:()=>tone.disconnected=true,
          start:at=>window.tones.push({enabled:window.testTrack?.enabled,at,hz:tone.frequency.value}),stop(){}};
        return tone;
      }
      constructor(options) {
        super(options);
        window.testContext = this;
        if (location.pathname.includes("join") && this.audioWorklet) {
          this.audioWorklet.addModule = async () => { throw new Error("Simulated module failure"); };
        }
      }
    };
    // Play the synthetic fixture through a real MediaStream, microphone graph,
    // browser resampler and WASM. This also works in WebKit without a fake device.
    const capture = async () => {
      if (window.denied) throw new DOMException("Not allowed", "NotAllowedError");
      const ctx = window.testContext;
      const sink = ctx.createMediaStreamDestination();
      window.testTrack = sink.stream.getAudioTracks()[0];
      window.speak = (miss = false, audio = pcm) => {
        const buffer = ctx.createBuffer(1, miss ? 11200 : audio.length, 16000);
        const samples = buffer.getChannelData(0);
        if (miss) {
          for (let i = 0; i < samples.length; ++i) samples[i] = .05 * Math.sin(2*Math.PI*220*i/16000);
        } else samples.set(audio.map((n) => n / 32768));
        const source = ctx.createBufferSource();
        source.buffer = buffer;
        source.connect(sink);
        window.finishedSpeaking = new Promise((resolve) => { source.onended = () => resolve(true); });
        source.start(ctx.currentTime + .3);
      };
      return sink.stream;
    };
    Object.defineProperty(navigator, "mediaDevices", { value: { getUserMedia: capture } });
    Object.defineProperty(navigator, "share", { value: async (options) => { window.shared = options.url; window.shareText = options.text; } });
    Object.defineProperty(navigator, "clipboard", { value: { writeText: async (s) => { window.copied = s; } } });
  }, synthetic);
}
