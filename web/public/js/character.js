// The same little listener appears on the quick test and recording invitations.
// CSS handles idle motion. Only the meter bars need microphone frames.
const art = `<svg viewBox="0 0 240 146" fill="none" aria-hidden="true" focusable="false">
  <g class="meter-bars" stroke="currentColor" stroke-width="10" stroke-linecap="round">
    <path d="M19 77v9"/><path d="M37 65v33"/><path d="M55 50v63"/>
    <path d="M185 55v53"/><path d="M203 62v39"/><path d="M221 76v11"/>
  </g>
  <g class="sprite">
    <path fill="currentColor" d="M120 20C153 20 171 42 171 82S153 135 120 135 69 122 69 82 87 20 120 20Z"/>
    <g class="face" fill="#241b16">
      <g class="eyes"><rect x="94" y="60" width="11" height="20" rx="5.5"/><rect x="135" y="60" width="11" height="20" rx="5.5"/></g>
      <g stroke="#241b16" stroke-linecap="round" stroke-linejoin="round">
        <path class="lid" d="M90 76q9 9 18 0m24 0q9 9 18 0" stroke-width="5.4"/>
        <path class="happy" d="M90 73q9-15 18 0m24 0q9-15 18 0" stroke-width="5.4"/>
        <path class="smile" d="M107 94q13 14 26 0" stroke-width="5"/>
        <path class="flat" d="M114 99h12" stroke-width="4.5"/>
      </g>
      <ellipse class="oh" cx="120" cy="99" rx="5" ry="6"/>
      <circle class="cheek" cx="90" cy="90" r="6" fill="#ffbea0"/>
      <circle class="cheek" cx="150" cy="90" r="6" fill="#ffbea0"/>
    </g>
  </g>
  <g stroke="currentColor" stroke-width="3.7" stroke-linecap="round" stroke-linejoin="round">
    <path class="zzz" d="M168 25l10-3-7 13 11-3M185 8l13-3-9 16 14-4"/>
    <path class="accent" d="M61 34l-8-12m23 4-3-14m-22 33-14-5m137-8 9-13m3 22 13-5"/>
  </g>
</svg>`;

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

export function listener(node) {
  node.innerHTML = art;
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const bars = [...node.querySelectorAll(".meter-bars path")];
  const weights = [1.7,1.15,.94,.85,1,1.9];
  let smooth = 0, phase = 0;
  return {
    pose(next) {
      if (node.dataset.pose === next) return;
      node.dataset.pose = next;
      smooth = 0;
      for (const bar of bars) bar.style.removeProperty("transform");
    },
    level(rms) {
      if (!["listen","heard"].includes(node.dataset.pose) || reduced.matches || node.hidden) return;
      const value = Math.min(1, Math.sqrt(rms * 11));
      smooth += (value - smooth) * (value > smooth ? .7 : .3);
      if (++phase % 3 || (smooth < .005 && value === 0)) return;
      bars.forEach((bar,i) => {
        const n = .3 + smooth * weights[i] * (1.05 + .35 * Math.sin(phase * .22 - i*.85));
        bar.style.transform = "scaleY(" + n.toFixed(2) + ")";
      });
    },
  };
}

// Soft major intervals share a timbre. Live cues use the already running
// capture context so no permission, network or timer delays a wake.
export function soundSwitch(button) {
  let ctx, enabled = true;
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
      if (!document.body.classList.contains("listening")) chime([659.25,880]);
    } else release();
    update();
  };
  update();
  window.addEventListener("pagehide",release);
  return {
    silence,
    prepare() {
      silence();
      prepare();
    },
    ready(audio) { return chime([523.25,659.25],audio,.032,.055); },
    wake(audio) { return chime([783.99,1174.66],audio,.058,.058); },
    finish() { chime([523.25,659.25,880]); },
  };
}
