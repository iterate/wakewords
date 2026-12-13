// All time here is 20 ms of unmuted input, never wall time. A single tap,
// the wake chime, an empty room or a pause halfway through a sentence
// must not be taken for a complete negative example.
export const pauseFrames=80;
export function speechTurn(recognize=()=>null) {
  let state="reading", quiet=0, voiced=0, span=0, answer=[];
  let elapsed=0, minimum=0, required=12, peak=0, tail=0, short=false;
  function clear() {
    quiet=voiced=span=peak=tail=0;
    short=false;
    answer=[];
  }
  function reset(pending=false) {
    clear();
    state=pending ? "answer" : "reading";
    elapsed=minimum=0;
    required=12;
  }
  // Give each line its own onset. Speech in progress at the boundary,
  // including a spoken rating, is not evidence for the new line. This
  // gates automatic labels only. Real activations still fire on any frame.
  function prompt(text) {
    reset();
    const words=text.trim().split(/\s+/).length;
    state="settling";
    minimum=Math.min(280,Math.max(150,65+words*19));
    required=Math.min(28,Math.max(12,words*4));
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
  const enough=()=>voiced>=required && span-quiet>=required;
  const remaining=()=>Math.max(pauseFrames-quiet,minimum-elapsed);
  // The UI and the verdict share one clock. Nothing counts down in an
  // empty room, after a tiny click, or while rating a real activation.
  function progress() {
    if (state!=="reading" || !voiced) return null;
    if (!enough()) return quiet<12 && voiced>=3 ? "voice" : null;
    if (quiet<14 || remaining()>pauseFrames) return "voice";
    return remaining();
  }
  // A player can report a miss at any time. Only attach a training label
  // to a fresh attempt that has speech, never a tap or the last line’s tail.
  function missState() {
    if (state!=="reading") return null;
    if (short) return "manual";
    if (voiced<6) return null;
    if (quiet>=14 && enough()) return "automatic";
    return "manual";
  }
  function push(pcm,rms,floor) {
    const speech=rms>Math.max(.003,2.4*floor);
    quiet=speech ? 0 : quiet+1;
    ++elapsed;
    if (state==="settling") {
      if (quiet>=12) { state="reading"; clear(); return "ready"; }
      return;
    }
    if (state==="tail" || state==="finishing") {
      // Wait for the speaker to finish their command *after* a wake.
      if (quiet>=16) reset(state==="tail");
      return;
    }
    if (speech) { ++voiced; short=false; }
    if (voiced) ++span;
    if (state==="answer") {
      if (answer.length<78) answer.push(pcm);
      if (!voiced && answer.length>5) answer.shift();
      if (quiet<12 || !voiced) return;
      const label=voiced>=6 && span-quiet<=56 ? recognize(answer) : null;
      reset(true);
      return label;
    }
    if (!voiced) return;
    if (speech) { peak=Math.max(peak,rms); tail=0; }
    else tail+=rms;
    // A fan can cross the adaptive threshold as the floor catches up.
    // Require a real drop in level before starting the countdown. Discard
    // separated taps here too, including their tentative clip anchors.
    if (quiet===12 && (voiced<6 || tail/quiet>=peak*.5)) { clear(); return "ready"; }
    if (quiet<pauseFrames) return;
    if (!enough()) {
      // Keep this attempt available for a manual label. Its frames do not
      // count toward an automatic verdict on a repeated attempt.
      const offer=voiced>=6;
      clear();
      short=offer;
      return;
    }
    if (remaining()>0) return;
    reset();
    return "quiet";
  }
  return {push,reset,wake,advance,progress,prompt,missState};
}
