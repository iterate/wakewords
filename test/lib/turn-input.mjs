// Use the real capture callback, recorder and WASM with a sample clock
// controlled by the test. Never play feedback on the host.
import {fakeInput} from "./fake-input.mjs";

export async function turnInput(page,options) {
  await fakeInput(page,options);
  await page.addInitScript(()=>{
    window.AudioWorkletNode=undefined;
    const Audio=window.AudioContext;
    window.AudioContext=class extends Audio {
      constructor(opts) { super({...opts,sampleRate:16000}); }
      createScriptProcessor(...args) {
        const node=super.createScriptProcessor(...args);
        const rate=this.sampleRate;
        Object.defineProperty(node,"onaudioprocess",{set(fn) {
          window.feed=fn && ((pcm)=>{
            const input=Float32Array.from({length:Math.round(pcm.length*rate/16000)},
              (_,i)=>(pcm[Math.floor(i*16000/rate)]||0)/32768);
            fn({inputBuffer:{getChannelData:()=>input}});
          });
        }});
        return node;
      }
    };
    window.gap=ms=>window.feed(new Int16Array(ms*16));
    window.readLine=(ms=700,hz=220)=>{
      window.gap(400);
      window.feed(Int16Array.from({length:ms*16},(_,i)=>2100*Math.sin(i*2*Math.PI*hz/16000)));
      window.gap(4800);
    };
  });
}
