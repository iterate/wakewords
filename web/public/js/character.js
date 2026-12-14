import { svg, layer, smile } from "./crt.js";

// The same monitor listens on the test, the invitation and the about page.
// The keyboard and case are the very same cel as the opening shot. The
// viewBox excludes its printed rays. Only the live detector earns those.
const chassis=`<svg class="crt-shell" x="-190.865" y="-40.286" width="701.923" height="622.594"
  viewBox="641 116 584 518" overflow="hidden"><image width="1233" height="841" visibility="hidden" decoding="sync"/></svg>`;
const art=svg("-415 -106 1150 716",
  '<g class="sprite">'+layer("case")+chassis+layer("glass")+
  '<g class="crt-face">'+smile+["closed","smileEyes","curious","smallSmile","shine"].map(layer).join("")+
  '</g></g>'+layer("doze")+layer("rays"));

const icons = {
  muted: '<path d="M11 4 5 9H2v6h3l6 5zM16 9l6 6m0-6-6 6"/>',
  sound: '<path d="M11 4 5 9H2v6h3l6 5zM15.5 8.5a5 5 0 0 1 0 7M18 5a9.5 9.5 0 0 1 0 14"/>',
  share: '<path d="M12 14V3m-4 4 4-4 4 4M7 10H5a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7a2 2 0 0 0-2-2h-2"/>',
  menu: '<path stroke-width="3.5" d="M4.5 12h.1m7.4 0h.1m7.4 0h.1"/>',
  mic: '<rect x="8.5" y="2" width="7" height="13" rx="3.5"/><path d="M5 11a7 7 0 0 0 14 0m-7 7v4"/>',
  micOff: '<path d="m3 3 18 18M8.5 8.5V12a3.5 3.5 0 0 0 6 2.5M9 4.2A3.5 3.5 0 0 1 15.5 6v5M5 11a7 7 0 0 0 12 5M19 11l-.2 1.7M12 18v4"/>',
  check: '<path d="m4.5 12.5 5 5 10-11"/>',
  close: '<path d="m6 6 12 12M6 18 18 6"/>',
  next: '<path d="M4 12h16m-6-6 6 6-6 6"/>',
  again: '<path d="M3 4v6h6M3 10a9 9 0 1 1 2 8"/>',
  chart: '<path d="M5 20v-6m7 6V4m7 16V9"/>',
};

export function icon(name) {
  return `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" width="21" height="21">${icons[name]}</svg>`;
}
for (const el of document.querySelectorAll("[data-icon]")) el.innerHTML = icon(el.dataset.icon);

export function listener(node,desk="/film/desk.webp?v=19") {
  node.innerHTML = art;
  const image=node.querySelector(".crt-shell image"), movie=document.getElementById("home-film");
  // A quick Skip can land on the mic check while WebKit is still painting
  // the illustrated case. Leave the vector underneath for the first paint.
  // If the request fails, only the vector is visible.
  image.onload=()=>{
    image.removeAttribute("visibility");
    requestAnimationFrame(()=>requestAnimationFrame(()=>node.querySelector(".crt-case")?.remove()));
  };
  function load() {
    if (desk && !image.hasAttribute("href")) image.setAttribute("href",desk);
  }
  if (desk && !movie?.hidden) load();
  else if (desk) {
    const once=new MutationObserver(()=>{ once.disconnect(); load(); });
    once.observe(movie,{attributes:true,attributeFilter:["hidden"]});
  }
  let left=false, mouth, glance;
  return {
    reply() {
      if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
      const lips=node.querySelector(".crt-smile");
      if (!lips.animate) return;
      // This take opens up on the vowel at 110 ms, then narrows for the s.
      const tilt=(left=!left) ? 3 : -3;
      mouth=lips.animate([.23,.82,1.14,.88,.29,.23,1].map(y=>({transform:"scaleY("+y+")"})),350);
      glance=node.querySelector(".crt-face").animate(
        [{transform:"none"},{transform:"translateY(-5px) rotate("+tilt+"deg)"},{transform:"none"}],
        {duration:350,easing:"ease-out"});
    },
    pose(next) {
      if (next!=="sleep") load();
      if (node.dataset.pose === next) return;
      mouth?.cancel();
      glance?.cancel();
      node.dataset.pose = next;
    },
  };
}

// Soft major intervals share a timbre. Live cues use the already running
// capture context so no permission, network or timer delays a wake.
export function soundSwitch(button, reply, farewell) {
  let ctx, yes, bye, speaking, enabled = true;
  try { enabled = localStorage.getItem("wake.sound") !== "off"; } catch {}
  const ringing = new Set();
  function update() {
    button.setAttribute("aria-pressed",String(enabled));
    button.innerHTML = icon(enabled ? "sound" : "muted");
  }
  function prepare() {
    if (!enabled || ctx) return;
    try { ctx = new (window.AudioContext || window.webkitAudioContext)(); }
    catch { /* Live feedback can still use the mic context. */ }
  }
  // Both WAVs contain the board's exact decoded 16 kHz mono prompts.
  function decode(audio, wav) {
    if (!audio || !wav) return;
    try {
      const samples=new DataView(wav.buffer,wav.byteOffset+44,wav.byteLength-44);
      const buffer=audio.createBuffer(1,samples.byteLength/2,16000);
      const data=buffer.getChannelData(0);
      for (let i=0;i<data.length;i++) data[i]=samples.getInt16(i*2,true)/32768;
      return buffer;
    } catch { /* Use tones on older audio implementations. */ }
  }
  function speak(audio, buffer, offset=0) {
    if (!buffer || audio.state==="closed") return false;
    try {
      const voice=audio.createBufferSource();
      voice.buffer=buffer;
      const volume=audio.createGain();
      volume.gain.value=.75;
      voice.connect(volume).connect(audio.destination);
      voice.onended=()=>{
        if (speaking!==voice) return;
        speaking=null;
        if (buffer===bye) release();
      };
      voice.start(0,offset);
      speaking=voice;
      return true;
    } catch { return false; }
  }
  function wake(audio) {
    if (!enabled || !audio || speaking) return false;
    yes ??= decode(audio,reply);
    // First quiet zero crossing immediately before the word (16 ms).
    if (audio.state==="running" && speak(audio,yes,258/16000)) return "yes";
    return chime([783.99,1174.66],audio,.058,.058);
  }
  function goodbye() {
    if (!enabled || document.hidden) return;
    // Capture has already stopped. Use the separate output context, which
    // can be interrupted by mute or an immediate new game via silence().
    silence();
    prepare();
    if (!ctx) return;
    if (ctx.state!=="running") ctx.resume().catch(()=>{});
    bye ??= decode(ctx,farewell);
    if (!speak(ctx,bye)) chime([659.25,523.25]);
  }
  function chime(notes, audio=ctx, gain=.042, gap=.085) {
    if (!enabled || !audio || audio.state === "closed") return false;
    try {
      if (audio.state === "suspended") audio.resume().catch(() => {});
      const start = audio.currentTime + .007;
      notes.forEach((freq,i) => {
        const tone = audio.createOscillator();
        const env = audio.createGain();
        const t = start + i * gap;
        tone.frequency.value = freq;
        env.gain.setValueAtTime(0,t);
        env.gain.linearRampToValueAtTime(gain,t+.009);
        env.gain.exponentialRampToValueAtTime(.0001,t+.16);
        tone.connect(env).connect(audio.destination);
        ringing.add(tone);
        tone.onended = () => ringing.delete(tone);
        tone.start(t);
        tone.stop(t+.17);
      });
      return true;
    } catch { return false; }
  }
  function silence() {
    if (speaking) {
      speaking.disconnect();
      try { speaking.stop(); } catch {}
    }
    speaking=null;
    for (const tone of ringing) tone.disconnect();
    ringing.clear();
  }
  function release() {
    silence();
    const old = ctx;
    ctx = null;
    if (old) old.close().catch(() => {});
  }
  button.onclick = () => {
    enabled = !enabled;
    try { localStorage.setItem("wake.sound",enabled ? "on" : "off"); } catch {}
    if (enabled) {
      prepare();
      yes ??= decode(ctx,reply);
      if (!document.body.classList.contains("listening")) chime([659.25,880]);
    } else release();
    update();
  };
  update();
  window.addEventListener("pagehide",release);
  document.addEventListener("visibilitychange",()=>{
    if (document.hidden && speaking?.buffer===bye && bye) release();
  });
  return {
    get enabled() { return enabled; },
    silence,
    prepare() {
      silence();
      prepare();
      yes ??= decode(ctx,reply);
    },
    ready(audio) { return chime([523.25,659.25],audio,.032,.055); },
    wake,
    goodbye,
    finish() { chime([523.25,659.25,880]); },
  };
}
