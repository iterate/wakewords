// All time here is 20 ms of unmuted input, never wall time. A single tap,
// the wake chime, an empty room or a pause halfway through a sentence
// must not be taken for a complete negative example.
export const pauseFrames=42;
export function speechTurn(recognize=()=>null) {
  let state="reading", quiet=0, voiced=0, span=0, answer=[];
  function clear() {
    quiet=voiced=span=0;
    answer=[];
  }
  function reset(pending=false) {
    clear();
    state=pending ? "answer" : "reading";
  }
  // Someone can tap Correct while still finishing a command. Never take the
  // rest of that sentence for a response to the newly displayed prompt.
  function advance() {
    if (state==="tail") state="finishing";
    else reset();
  }
  function wake() {
    clear();
    state="tail";
  }
  const enough=()=>voiced>=9 && span-quiet>=11;
  // The UI and the verdict share one clock. Nothing counts down in an
  // empty room, after a tiny click, or while rating a real activation.
  function progress() {
    if (state!=="reading" || !voiced) return null;
    if (quiet<6 || !enough()) return quiet<8 ? "voice" : null;
    return pauseFrames-quiet;
  }
  function push(pcm,rms,floor) {
    const speech=rms>Math.max(.003,2.4*floor);
    quiet=speech ? 0 : quiet+1;
    if (state==="tail" || state==="finishing") {
      // Wait for the speaker to finish their command *after* a wake.
      if (quiet>=16) reset(state==="tail");
      return;
    }
    if (speech) ++voiced;
    if (voiced) ++span;
    if (state==="answer") {
      if (answer.length<78) answer.push(pcm);
      if (!voiced && answer.length>5) answer.shift();
      if (quiet<12 || !voiced) return;
      const label=voiced>=6 && span-quiet<=56 ? recognize(answer) : null;
      reset(true);
      return label;
    }
    if (quiet<pauseFrames || !voiced) return;
    const complete=enough();
    reset();
    if (complete) return "quiet";
  }
  return {push,reset,wake,advance,progress};
}
