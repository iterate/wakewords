// The word agent. The log is its program counter. Reducing events never calls
// a model, reads SQL or trains. An effect can run only at the head of its log.
export const configured="events.iterate.com/agent/configured";
export const started="events.iterate.com/llm-request/attempt-started";
// The planner and clip reviewer use the same mind-managed OpenAI account.
// Only the egress service resolves the placeholder. No key enters a log.
export const openAIKey='getSecret("/secrets/openai")';
export const boot={type:configured,idempotencyKey:"wakewords:planner-v2",payload:{kind:"agent",config:{
  llmProviders:{openai:{api:"openai-responses",baseUrl:"https://api.openai.com/v1",
    headers:{authorization:"Bearer "+openAIKey}}},
}}};
export const requested="events.iterate.com/llm-request/requested";
export const settled="events.iterate.com/llm-request/settled";
export const review="wakewords/review-requested";
export const done="wakewords/review-finished";
export const failed="wakewords/step-failed";
export const outcomes={
  screen:"wakewords/samples-screened",
  evaluate:"wakewords/evidence-prepared",
  decide:"wakewords/plan-applied",
  calibrate:"wakewords/calibration-checked",
  fit:"wakewords/network-checked",
  finish:done,
};
export const consumes=[review,configured,started,requested,settled,failed,...Object.values(outcomes)];
export type Step=keyof typeof outcomes;
export type Job={word:string; id:string; kind:"schedule"|"owner"; run:number; started:number};
export type Turn={job:Job; step:Step|"request"|"waiting"; input:any; since:number};
export type Fact={type:string; payload?:any; offset?:number; createdAt?:string; idempotencyKey?:string};
export const keyFor=(job:Job,step:string)=>"wakewords/"+job.id+"/"+step;
export function advance(turn:Turn|null,fact:Fact):Turn|null {
  const {type,payload:p}=fact;
  const since=Date.parse(fact.createdAt!);
  if (type===review) {
    if (turn && (turn.job.id===p.id || turn.job.started>=p.started)) return turn;
    return {job:p,step:p.kind==="owner"?"evaluate":"screen",input:{},since};
  }
  if (!turn) return null;
  const {job,step,input}=turn;
  const next=(step:Turn["step"],input:any={})=>({job,step,input,since});
  if (type===requested) {
    return step==="request" && fact.idempotencyKey===requestKey(turn)
      ? next("waiting",{offset:fact.offset,request:p}) : turn;
  }
  if (type===started && step==="waiting" && p.llmRequestOffset===input.offset)
    return next("waiting",{offset:input.offset,attempted:true});
  // LlmApiFacet ignores requests that predate its first configuration.
  // Only the first installation marker can resume one, and only before
  // an attempt. Keep the same reservation, evidence and cost receipt.
  if (type===configured && fact.idempotencyKey==="wakewords:planner-v1" && step==="waiting" &&
      input.request && !input.attempted && input.request.triggerOffset===undefined)
    return next("request",{...input.request,triggerOffset:input.offset,expiresAtMs:since+85000});
  if (type===settled) {
    if (step!=="waiting" || p.llmRequestOffset!==input.offset) return turn;
    // Omit provider history, hidden reasoning and error details.
    const {status,text,usage,cutOff}=p.result;
    return next("decide",{ok:status==="succeeded"&&!cutOff,text:text??"",usage:usage??null,
      attempt:p.attempt,offset:p.llmRequestOffset,durationMs:p.durationMs??0});
  }
  if (p?.id!==job.id) return turn;
  if (type===failed && p.step===step) return next("finish",{failed:true});
  if (step==="request" || step==="waiting" || outcomes[step]!==type) return turn;
  switch (step) {
    case "screen": return next("evaluate");
    case "evaluate": return p.result.request ? next("request",p.result.request) :
      next(p.result.needsFit?"calibrate":"finish");
    case "decide": return next(p.result.train?"calibrate":"finish",p.result);
    case "calibrate": return next(input.network?"fit":"finish",input);
    case "fit": return next("finish",input);
    case "finish": return null;
  }
}
const requestKey=({job,input}:Turn)=>keyFor(job,"request"+(input.triggerOffset?"/"+input.triggerOffset:""));
export type Execute=(turn:Turn)=>Promise<object>;
export async function effect(turn:Turn,invoke:Execute):Promise<Fact> {
  const {step,job}=turn;
  const idempotencyKey=keyFor(job,step);
  if(step==="waiting") throw Error("Waiting for settlement");
  if(step==="request") return {type:requested,idempotencyKey:requestKey(turn),payload:turn.input};
  try {
    const result=await invoke(turn);
    return {type:outcomes[step],idempotencyKey,payload:{id:job.id,result}};
  } catch(error) {
    if (step==="finish") throw error;
    return {type:failed,idempotencyKey,payload:{id:job.id,step}};
  }
}
