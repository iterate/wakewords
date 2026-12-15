// Replay quiet answers only. No real recordings, microphone or uploads.
import { createInterface } from "node:readline";
import { EventBus } from "../../web/public/js/events.js";
import { FeedbackStateMachine } from "../../web/public/js/processors.js";
import { windowsFor } from "../../web/public/js/recording.js";

const counts={}, delays=[];
const soft=process.argv.includes("--soft");
for await (const line of createInterface({input:process.stdin})) {
  const {gap,prompt,onset,end,finish,rms}=JSON.parse(line);
  const call=prompt.kind==="positive";
  const row=counts[gap]??={calls:0,contrasts:0,cutName:0,cutContrast:0,early:0};
  row[call?"calls":"contrasts"]++;
  let now=0,ready=0;
  const bus=new EventBus();
  bus.startClock(()=>now);
  const feedback=new FeedbackStateMachine(bus,()=>({promptId:"one"}),{eachWake:true});
  bus.emit("prompt.shown",{id:"one",phraseId:prompt.id,text:prompt.text});
  // For softer speech with less initial silence, start up to 1.4 s
  // before the end of sentence one. Keep every value on the same clock.
  const skip=soft?Math.max(0,Math.floor((onset-parseInt(gap)-1400)/20)):0;
  for (const level of rms.slice(skip)) {
    now+=20;
    bus.emit("audio.chunk",{rms:soft?level/4:level});
    if (!ready && feedback.readyToRate()) ready=now;
  }
  const duration=now;
  while (!ready && now<duration+4000) {
    now+=20;
    bus.emit("audio.chunk",{rms:0});
    if (feedback.readyToRate()) ready=now;
  }
  if (!ready) throw Error("No answer cue for "+prompt.id);
  const delay=ready+skip*20-finish;
  delays.push(delay);
  if (delay < -120) row.early++;
  if (!feedback.rate(prompt.word,call?"fn":"tn")) throw Error("No speech for "+prompt.id);
  const {anchorMs}=bus.getPersistedEvents().at(-1);
  const clip=windowsFor([],duration)(anchorMs);
  if (clip.windowEndMs-clip.windowStartMs>2500) throw Error("Exceeded clip limit");
  if (clip.windowStartMs+skip*20>onset+20 || clip.windowEndMs+skip*20<end-20) row[call?"cutName":"cutContrast"]++;
}
for (const gap of ["200ms","600ms","1200ms"]) {
  if (!counts[gap]?.calls || counts[gap].calls!==counts[gap].contrasts) throw Error("Missing pairs at "+gap);
}
delays.sort((a,b)=>a-b);
const percentile=p=>delays[Math.floor(p*delays.length)];
console.log(JSON.stringify({...counts,cueAfterSpeechMs:{median:percentile(.5),p95:percentile(.95)}},null,2));
