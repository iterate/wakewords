export const types={
  installed:"wakewords/installed",
  vote:"wakewords/feedback-submitted",
  card:"wakewords/scorecard-submitted",
  promoted:"wakewords/checkpoint-selected",
  upload:"wakewords/recording-accepted",
  indexed:"wakewords/samples-indexed",
  proposal:"wakewords/word-proposed",
  archive:"wakewords/proposal-archived",
  edited:"wakewords/sample-edited",
  review:"wakewords/review-queued",
  lab:"wakewords/lab-slot-requested",
  tick:"wakewords/clock",
  finished:"wakewords/review-completed",
  question:"wakewords/owner-asked",
  estimate:"wakewords/usage-estimate-identified",
};
export const events=Object.values(types);
export const outbound={
  type:"events.iterate.com/itx/rewrite-rule-configured",idempotencyKey:"wakewords:outbound-v1",
  payload:{match:"itx.fetch",target:["itx",["cd","/"],"fetch"],
    description:"Wake Words uses the mind's normal egress and origin-pinned file binding."},
};
