import { StreamProcessorTarget } from "iterate/stream/target";
import { StreamProcessor, type ProcessEventArgs, type ReduceArgs, defineProcessorContract } from "iterate/stream/processor";
import * as v from "iterate/validation";
import { advance, consumes, effect, failed, keyFor, outcomes, requested, review, type Turn, type Execute } from "./loop.ts";

type State={turn:Turn|null};
export const coachContract=defineProcessorContract({
  slug:"wakewords-coach",version:"1",description:"Review samples, plan the next prompts and check the resulting detector.",
  stateSchema:v.object({turn:v.optional(v.nullable(v.any()),null)}),
  events:Object.fromEntries(consumes.map(type=>[type,{description:type,payloadSchema:v.looseObject({})}])),
  consumes,emits:[requested,failed,...Object.values(outcomes)],
});
export class CoachProcessor extends StreamProcessor<State> {
  contract=coachContract;
  constructor(private invoke:Execute) { super(); }
  reduce({event,state}:ReduceArgs<State>) {
    const turn=advance(state.turn,event);
    return turn===state.turn ? state : {turn};
  }
  projectLiveState({turn}:State) {
    return turn ? {word:turn.job.word,run:turn.job.run,step:turn.step,since:turn.since} : null;
  }
  #busy=new Set<string>();
  processEvent({state,delivery,runInBackground,blockProcessorWhile,append}:ProcessEventArgs<State>):undefined {
    const turn=state.turn;
    if (!delivery.caughtUp || !turn || turn.step==="waiting") return;
    const key=keyFor(turn.job,turn.step);
    if (this.#busy.has(key)) return;
    this.#busy.add(key);
    const launch=turn.step==="request" ? blockProcessorWhile : runInBackground;
    launch(async()=>{
      try { await append(await effect(turn,this.invoke)); }
      finally { this.#busy.delete(key); }
    });
  }
}
export class Coach extends StreamProcessorTarget<State> {
  processor=new CoachProcessor(async turn=>{
    using itx=this.getItx();
    return await itx.cd("/wakewords").facets.get<{execute:Execute}>("app").execute(turn);
  });
}
