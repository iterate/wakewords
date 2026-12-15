// Replay quiet answers only. No real recordings, microphone or uploads.
import { createInterface } from "node:readline";
import { EventBus } from "../../web/public/js/events.js";
import { FeedbackStateMachine } from "../../web/public/js/processors.js";
import { windowsFor } from "../../web/public/js/recording.js";

const counts={};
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
  for (const level of rms) {
    now+=20;
    bus.emit("audio.chunk",{rms:level});
    if (!ready && feedback.readyToRate()) ready=now;
  }
  if (ready && ready<finish-120) row.early++;
  if (!feedback.rate(prompt.word,call?"fn":"tn")) throw Error("No speech for "+prompt.id);
  const {anchorMs}=bus.getPersistedEvents().at(-1);
  const clip=windowsFor([],now)(anchorMs);
  if (clip.windowEndMs-clip.windowStartMs>2500) throw Error("Exceeded clip limit");
  if (clip.windowStartMs>onset+20 || clip.windowEndMs<end-20) row[call?"cutName":"cutContrast"]++;
}
for (const gap of ["200ms","600ms","1200ms"]) {
  if (!counts[gap]?.calls || counts[gap].calls!==counts[gap].contrasts) throw Error("Missing pairs at "+gap);
}
console.log(JSON.stringify(counts,null,2));
