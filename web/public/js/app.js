/**
 * iterate Wake Words: app shell.
 *
 * Four views behind hash routes (deep-link query params stay untouched):
 *   #listen   — live cards, teleprompter, transcript, one Start / Stop & Save action
 *   #library  — pack catalog, custom .ikww builder, flash / OTA commands
 *   #share    — deep-link builder for guided tester sessions
 *   #sessions — recorded training sessions from R2
 *
 * All audio, detection, feedback, prompt and storage logic lives in events.js and
 * processors.js. This file only renders UI from the EventBus and wires controls.
 */
import { EventBus, makeEventId, EVENT_SCHEMA_VERSION } from "/js/events.js";
import {
  AudioCaptureProcessor,
  WakeWordWasmProcessor,
  VadTranscribeProcessor,
  FeedbackStateMachine,
  PromptTeleprompterProcessor,
  SessionStorageProcessor,
  PRESET_SCRIPTS,
} from "/js/processors.js";

/* ───────────────────────── Processors (same wiring order as before) ───────────────────────── */

const bus = new EventBus();
const audioProc = new AudioCaptureProcessor(bus);
const vadProc = new VadTranscribeProcessor(bus);
const promptProc = new PromptTeleprompterProcessor(bus);
const storageProc = new SessionStorageProcessor();
const feedbackSM = new FeedbackStateMachine(bus, () => ({
  promptId: promptProc.activePromptId,
  lastTranscript: vadProc.lastTranscript,
}));
let wwProc = null; // created once the WASM module is ready

/* ───────────────────────── State ───────────────────────── */

const DEFAULT_PACK = "iterate-pack.ikww";
const VIEWS = ["listen", "library", "share", "sessions"];
const VIEW_TITLES = { listen: "Listen", library: "Library", share: "Share", sessions: "Sessions" };

let CATALOG = { models: [], packs: [] };
let guided = false;
let customPrompts = []; // prompts that arrived via ?prompts=
let sessionActive = false;
let starting = false;
let scriptCompleted = false; // the last session ran every prompt, so the teleprompter says so
let currentSessionId = null;
let timerId = null;
let last = null; // { id, wavBlob, jsonl, summary, durationMs, stats }
let drawerOpen = false;
let sessionsStale = true;
let sessionsLoading = false;

const cardRefs = new Map(); // model name -> card element refs
const thRefs = new Map(); // model name -> drawer threshold row refs
const defaultThresholds = new Map(); // model name -> threshold shipped in the pack
const share = { models: new Set(), script: "", prompts: "", name: "" };

/* ───────────────────────── Helpers ───────────────────────── */

const $ = (id) => document.getElementById(id);
const root = document.documentElement;
const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

/** "ok_iterate" -> "OK, Iterate" */
function phrase(name) {
  return String(name)
    .split("_")
    .map((w) => (w === "ok" ? "OK" : w === "tldraw" ? "tldraw" : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(", ");
}
const kb = (bytes) => `${(bytes / 1024).toFixed(1)} KB`;
const pct = (x) => `${(x * 100).toFixed(1)}%`;
function fmtTh(v) {
  const s = Number(v).toFixed(3);
  return s.endsWith("0") ? s.slice(0, -1) : s;
}
function fmtClock(ms) {
  const s = Math.floor(ms / 1000);
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}
function fmtDuration(ms) {
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
function fmtAgo(iso) {
  const diff = (new Date(iso).getTime() - Date.now()) / 1000;
  if (!Number.isFinite(diff)) return "";
  const rtf = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
  const abs = Math.abs(diff);
  if (abs < 60) return "just now";
  if (abs < 3600) return rtf.format(Math.round(diff / 60), "minute");
  if (abs < 86400) return rtf.format(Math.round(diff / 3600), "hour");
  if (abs < 86400 * 30) return rtf.format(Math.round(diff / 86400), "day");
  return new Date(iso).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

let toastTimer = null;
function toast(msg) {
  const el = $("toast");
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), 1900);
}

/** Brief in-place confirmation on the button that was just used, e.g. "Copied". */
const buttonLabels = new WeakMap();
function confirmButton(btn, text) {
  if (!btn) return;
  if (!buttonLabels.has(btn)) {
    buttonLabels.set(btn, btn.innerHTML);
    btn.style.minWidth = `${btn.offsetWidth}px`;
  }
  btn.innerHTML = `<svg class="i" viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7" /></svg>${esc(text)}`;
  btn.classList.add("is-done");
  clearTimeout(btn._confirmTimer);
  btn._confirmTimer = setTimeout(() => {
    btn.innerHTML = buttonLabels.get(btn);
    buttonLabels.delete(btn);
    btn.style.minWidth = "";
    btn.classList.remove("is-done");
  }, 1600);
}

async function copyText(text, label, btn = null) {
  try {
    await navigator.clipboard.writeText(text);
  } catch (e) {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.cssText = "position:fixed;opacity:0";
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand("copy"); } catch (e2) {}
    ta.remove();
  }
  toast(`${label} copied`);
  confirmButton(btn, "Copied");
  log(`Copied ${label}: ${text}`);
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 15000);
}

function log(msg, kind = "") {
  const el = $("eventLog");
  const line = document.createElement("div");
  line.className = `log-line ${kind}`;
  const t = document.createElement("time");
  t.textContent = new Date().toLocaleTimeString([], { hour12: false });
  line.append(t, msg);
  el.prepend(line);
  while (el.childElementCount > 250) el.lastElementChild.remove();
}

function playChime(freq1 = 660, freq2 = 990) {
  try {
    const ctx = audioProc.ctx || new (window.AudioContext || window.webkitAudioContext)();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(freq1, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(freq2, ctx.currentTime + 0.11);
    gain.gain.setValueAtTime(0.11, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.21);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.21);
  } catch (e) {}
}

/* IEEE 802.3 CRC32 matching C99 wake_word_bundle_crc32 */
const CRC32_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[i] = c >>> 0;
  }
  return t;
})();
function crc32Bytes(u8) {
  let c = 0xffffffff;
  for (let i = 0; i < u8.length; i++) c = CRC32_TABLE[(c ^ u8[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/* ───────────────────────── Pack loading & building ───────────────────────── */

/** Route overrides from the Library pack builder (defaults to each model's catalog route). */
function builderRoutes() {
  const routes = {};
  for (const m of CATALOG.models || []) routes[m.name] = m.route_context;
  document.querySelectorAll(".bld-route").forEach((inp) => { routes[inp.dataset.name] = inp.value; });
  return routes;
}

/** Assemble an IKWW1 bundle in the browser from single-model packs (byte layout unchanged). */
async function buildPackBytes(modelNames, routes = builderRoutes()) {
  const payloads = [];
  let totalPayload = 0;
  for (const name of modelNames) {
    const res = await fetch(`/packs/${encodeURIComponent(name)}.ikww`);
    if (!res.ok) continue;
    const u8 = new Uint8Array(await res.arrayBuffer());
    const rec = u8.slice(32);
    if (routes[name] != null) {
      const routeStr = String(routes[name]).trim().slice(0, 63);
      rec.fill(0, 24, 88);
      for (let i = 0; i < routeStr.length; i++) rec[24 + i] = routeStr.charCodeAt(i) & 0x7f;
    }
    payloads.push(rec);
    totalPayload += rec.length;
  }
  const totalBytes = 32 + totalPayload;
  const out = new Uint8Array(totalBytes);
  const dv = new DataView(out.buffer);
  const magic = [73, 75, 87, 87, 49, 0, 0, 0];
  for (let i = 0; i < 8; i++) out[i] = magic[i];
  let off = 32;
  for (const p of payloads) { out.set(p, off); off += p.length; }
  const crc = crc32Bytes(out.subarray(32));
  dv.setUint32(8, 1, true);
  dv.setUint32(12, payloads.length, true);
  dv.setUint32(16, totalBytes, true);
  dv.setUint32(20, crc, true);
  dv.setUint32(24, 0, true);
  dv.setUint32(28, 0, true);
  return { bytes: out, crc };
}

function installBundle(u8, logMsg) {
  wwProc.loadBundle(u8);
  defaultThresholds.clear();
  for (const m of wwProc.models) defaultThresholds.set(m.name, m.threshold);
  renderCards();
  renderThresholds();
  renderTele();
  $("listenBtn").disabled = false;
  if (logMsg) log(logMsg);
}

async function loadPackFile(filename, title) {
  const res = await fetch(`/packs/${filename}`);
  if (!res.ok) throw new Error(`Could not fetch ${filename}`);
  installBundle(new Uint8Array(await res.arrayBuffer()), `Loaded pack "${title || filename}" into WASM runtime.`);
}

async function loadModelSet(names, logMsg) {
  const { bytes } = await buildPackBytes(names);
  installBundle(bytes, logMsg || `Loaded custom subset (${names.join(", ")}) into WASM.`);
}

/** Load into Listen from another view. Refuses while a recording is in progress. */
async function testInListen(loader, label) {
  if (sessionActive) return toast("Stop the current session first");
  try {
    await loader();
    location.hash = "#listen";
    toast(`${label} loaded`);
  } catch (e) {
    toast("Could not load that pack");
    log(`Pack load failed: ${e.message}`, "bad");
  }
}

/* ───────────────────────── Listen: wake-word cards ───────────────────────── */

const ICON_CHECK = `<svg class="i" viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7" /></svg>`;
const ICON_X = `<svg class="i" viewBox="0 0 16 16" aria-hidden="true"><path d="M4.5 4.5l7 7M11.5 4.5l-7 7" /></svg>`;

/** Per state: the status line under the phrase, and the note in the card footer. */
const CARD_COPY = {
  idle: { status: "Ready", note: "" },
  listening: { status: "Listening", note: "Tap if it missed you" },
  fired: { status: "Heard it", note: "" },
  confirming: { status: "Right", note: `${ICON_CHECK}Marked right` },
  tp: { status: "Right", note: `${ICON_CHECK}Saved as right` },
  fp: { status: "Wrong", note: `${ICON_CHECK}Saved as wrong` },
  fn: { status: "Missed", note: `${ICON_CHECK}Saved as missed` },
};
const restingState = () => (sessionActive ? "listening" : "idle");

function renderCards() {
  const wrap = $("cards");
  const models = wwProc.models;
  wrap.innerHTML = "";
  cardRefs.clear();
  wrap.dataset.cols = String(Math.min(models.length, 5));
  for (const m of models) {
    const card = document.createElement("div");
    card.className = "ww-card";
    card.dataset.model = m.name;
    card.innerHTML = `
      <button class="ww-hit" type="button" aria-label="${esc(phrase(m.name))}: it missed me"></button>
      <div class="ww-head">
        <div class="ww-phrase">${esc(phrase(m.name))}</div>
        <div class="ww-status" aria-live="polite"></div>
      </div>
      <div class="ww-meter" aria-hidden="true">
        <span class="ww-meter-fill"></span>
        <span class="ww-meter-th" style="left:${Math.round(m.threshold * 100)}%"></span>
      </div>
      <div class="ww-foot">
        <span class="ww-note"></span>
        <div class="ww-verdict" role="group" aria-label="Was that right?">
          <button class="ww-btn right" type="button" data-verdict="right">${ICON_CHECK}Right</button>
          <button class="ww-btn wrong" type="button" data-verdict="wrong">${ICON_X}Wrong</button>
        </div>
      </div>
      <span class="ww-countdown" aria-hidden="true"></span>`;
    card.querySelector(".ww-hit").addEventListener("click", (e) => onCardMiss(m.name, e));
    card.querySelectorAll(".ww-btn").forEach((b) => b.addEventListener("click", () => onCardVerdict(m.name, b.dataset.verdict)));
    wrap.appendChild(card);
    cardRefs.set(m.name, {
      root: card,
      hit: card.querySelector(".ww-hit"),
      fill: card.querySelector(".ww-meter-fill"),
      th: card.querySelector(".ww-meter-th"),
      status: card.querySelector(".ww-status"),
      note: card.querySelector(".ww-note"),
      countdown: card.querySelector(".ww-countdown"),
      route: m.route,
      anim: null,
      timer: null,
      lastTap: -Infinity,
    });
    setCardState(m.name, restingState());
  }
}

function setCardState(model, state, holdMs = 0) {
  const c = cardRefs.get(model);
  if (!c) return;
  clearTimeout(c.timer);
  c.timer = null;
  if (c.anim) { c.anim.cancel(); c.anim = null; }
  c.root.dataset.state = state;
  const expected = c.root.dataset.expected === "true";
  const copy = CARD_COPY[state];
  c.status.textContent = state === "listening" && expected ? "Say it now" : copy.status;
  if (state === "idle") c.note.innerHTML = `<span class="ww-route">${esc(c.route)}</span>`;
  else if (state === "listening" && expected) c.note.textContent = "Tap if it stays dark";
  else c.note.innerHTML = copy.note;
  c.hit.disabled = !(state === "listening" || state === "idle");
  c.hit.tabIndex = state === "listening" ? 0 : -1;
  if (state === "idle") c.fill.style.transform = "scaleX(0)";
  if (holdMs) c.timer = setTimeout(() => setCardState(model, restingState()), holdMs);
}

/** Tapping a listening card reports a miss. Before Start, it points the user at the Start button. */
function onCardMiss(model, e) {
  if (e.detail > 0) e.currentTarget.blur(); // pointer taps must not leave Space bound to this card
  if (!sessionActive) {
    const dock = $("dock");
    dock.classList.remove("nudge");
    void dock.offsetWidth;
    dock.classList.add("nudge");
    return;
  }
  const c = cardRefs.get(model);
  const now = performance.now();
  if (now - c.lastTap < 350) return; // swallow accidental double-taps so they don't log a bogus miss
  // A detection still waiting for its verdict must never be turned into a miss by a stray tap.
  if (c.root.dataset.state !== "listening" || feedbackSM.getCountdownProgress(model)) return;
  c.lastTap = now;
  feedbackSM.onCardTap(model); // nothing pending, so this records feedback.missed
  setCardState(model, "fn", 1600);
  playChime(440, 380);
  navigator.vibrate?.(12);
}

/**
 * Right / Wrong on a fired card. Wrong records the false positive now. Right needs no event of its own:
 * the feedback state machine confirms the detection when its countdown ends, so the card just says so
 * and stays non-interactive until that `feedback.confirmed_tp` arrives.
 */
function onCardVerdict(model, verdict) {
  const c = cardRefs.get(model);
  if (!sessionActive || !c || c.root.dataset.state !== "fired" || !feedbackSM.getCountdownProgress(model)) return;
  c.lastTap = performance.now();
  if (verdict === "wrong") {
    feedbackSM.onCardTap(model); // pending detection, so this records feedback.false_positive
    setCardState(model, "fp", 1600);
    playChime(320, 220);
  } else {
    setCardState(model, "confirming"); // becomes "Saved as right" when feedback.confirmed_tp arrives
    playChime(660, 880);
  }
  navigator.vibrate?.(12);
}

/* ───────────────────────── Listen: teleprompter ───────────────────────── */

const isNegative = (p) => p.kind === "negative" || p.kind === "mid_sentence";

/** 'Say clearly: "Iterate, stop."' -> { instr: "Say clearly", quote: "Iterate, stop." } (display only) */
function splitPrompt(text) {
  const m = text.match(/^([^"“]{1,80}?)\s*[:：]\s*["“]([\s\S]+)["”]\s*$/);
  return m ? { instr: m[1].trim(), quote: `“${m[2].trim()}”` } : { instr: "", quote: text };
}

function scriptTitle() {
  if (promptProc.scriptId === "custom") return "Custom prompts";
  return PRESET_SCRIPTS[promptProc.scriptId]?.title || "Guided script";
}

let lastTeleText = "";

function renderTele() {
  const tele = $("tele");
  const total = promptProc.prompts.length;
  tele.hidden = total === 0;
  renderDock();
  if (!total) return markExpected(null);

  const p = sessionActive ? promptProc.current() : null;
  const finished = !sessionActive && scriptCompleted;
  const idx = p ? p.index : finished ? total : -1;
  const noun = guided ? "phrase" : "prompt";
  const plural = `${total} ${noun}${total === 1 ? "" : "s"}`;

  const segs = $("teleSegs");
  segs.hidden = total > 24;
  segs.innerHTML = Array.from({ length: total }, (_, i) => `<i class="${i < idx ? "done" : i === idx ? "now" : ""}"></i>`).join("");

  let text;
  if (p) {
    const neg = isNegative(p);
    const { instr, quote } = splitPrompt(p.text);
    tele.dataset.state = neg ? "negative" : "positive";
    $("teleStep").textContent = `${guided ? "Phrase" : "Prompt"} ${p.index + 1} of ${total}`;
    // Presets annotate negatives ("Hard negative (should NOT trigger)"); the cue line says that in plain words.
    $("teleInstr").textContent = neg ? "Read naturally" : instr || "Say";
    text = quote;
    $("teleCue").innerHTML = neg
      ? "Nothing should light up. If a card does, tap <b>Wrong</b>."
      : p.expectedModel ? `<b>${esc(phrase(p.expectedModel))}</b> should light up` : "A card should light up";
    $("nextPromptLabel").textContent = p.index + 1 >= total ? "Finish" : guided ? "Next phrase" : "Next";
    markExpected(neg ? null : p.expectedModel);
  } else if (finished) {
    tele.dataset.state = "done";
    $("teleStep").textContent = "Complete";
    $("teleInstr").textContent = "";
    text = `All ${plural} done`;
    $("teleCue").textContent = "Start again to record another take.";
    markExpected(null);
  } else {
    const who = $("participantInput").value.trim();
    tele.dataset.state = "ready";
    $("teleStep").textContent = guided ? (who ? `Hi ${who}` : "Voice test") : plural;
    $("teleInstr").textContent = guided ? "" : "Script";
    text = guided ? `Read ${plural} out loud` : scriptTitle();
    $("teleCue").textContent = guided
      ? "Press Start and they appear here one at a time. About a minute in total."
      : "Press Start, then read each prompt aloud.";
    markExpected(null);
  }
  const el = $("teleText");
  el.textContent = text;
  if (text !== lastTeleText) {
    // Retrigger the entrance so each new prompt reads as a new step.
    lastTeleText = text;
    el.style.animation = "none";
    void el.offsetWidth;
    el.style.animation = "";
  }
}

function markExpected(model) {
  for (const [name, c] of cardRefs) {
    const was = c.root.dataset.expected === "true";
    const now = Boolean(model) && name === model;
    c.root.dataset.expected = String(now);
    if (was !== now && c.root.dataset.state === "listening") setCardState(name, "listening");
  }
}

/** Next prompt; after the last one the session ends and saves itself, so nobody has to remember to stop. */
function advancePrompt() {
  if (!sessionActive || !promptProc.prompts.length || promptProc.index >= promptProc.prompts.length) return;
  promptProc.next();
  if (promptProc.index >= promptProc.prompts.length) {
    stopSession();
    return;
  }
  renderTele();
}

function renderScriptSelect() {
  const sel = $("scriptSelect");
  const opts = [`<option value="">Free listening</option>`];
  for (const [id, s] of Object.entries(PRESET_SCRIPTS)) opts.push(`<option value="${esc(id)}">Script: ${esc(s.title)}</option>`);
  if (customPrompts.length) opts.push(`<option value="custom">Script: Custom prompts (from link)</option>`);
  sel.innerHTML = opts.join("");
  sel.value = promptProc.scriptId || "";
}

async function onScriptChange(value) {
  let wanted = null;
  scriptCompleted = false;
  $("listenBtnLabel").textContent = "Start session";
  if (value === "custom") {
    promptProc.scriptId = "custom";
    promptProc.prompts = customPrompts.slice();
    promptProc.index = -1;
  } else {
    wanted = promptProc.loadPreset(value)?.models || null;
  }
  renderTele();
  // A script only makes sense if every wake word it asks for is actually loaded.
  const loaded = new Set(wwProc.models.map((m) => m.name));
  if (wanted && !wanted.every((n) => loaded.has(n))) {
    try {
      await loadModelSet(wanted, `Script "${value}" loaded its wake words: ${wanted.join(", ")}`);
    } catch (e) {
      toast("Could not load this script's wake words");
    }
  }
}

/* ───────────────────────── Listen: transcript, dock, summary ───────────────────────── */

let transcribeAvailable = true; // flipped off at boot if the server has no OpenAI key

function setTranscript(text, placeholder = false) {
  const el = $("transcriptLine");
  el.textContent = text;
  el.classList.toggle("is-placeholder", placeholder);
  el.classList.remove("is-new");
  if (!placeholder) {
    void el.offsetWidth;
    el.classList.add("is-new");
  }
}

function idleTranscriptText() {
  return $("transcribeChk").checked ? "Listening…" : "Live transcript is off.";
}

/** Ask the worker whether it can transcribe. An empty form is rejected before anything is sent to OpenAI. */
async function probeTranscription() {
  try {
    const res = await fetch("/api/transcribe", { method: "POST", body: new FormData() });
    transcribeAvailable = res.status !== 503 && res.status !== 404;
  } catch (e) {
    transcribeAvailable = false;
  }
  if (!transcribeAvailable) {
    const chk = $("transcribeChk");
    chk.checked = false;
    chk.disabled = true;
    vadProc.enabled = false;
    $("transcribeHelp").textContent = "Not available on this server (no OpenAI key), so no audio is sent for transcription.";
    log("Live transcript unavailable: /api/transcribe is not configured.", "warn");
  }
  renderDock();
}

function updateCounters() {
  $("tpCount").textContent = feedbackSM.stats.tp;
  $("fpCount").textContent = feedbackSM.stats.fp;
  $("fnCount").textContent = feedbackSM.stats.fn;
}

const LEVEL_WEIGHTS = [0.55, 0.85, 1, 0.75, 0.5];
function setLevel(rms) {
  const lvl = Math.min(1, rms * 4.5);
  const bars = $("level").children;
  for (let i = 0; i < bars.length; i++) {
    bars[i].style.transform = `scaleY(${(0.15 + 0.85 * Math.min(1, lvl * LEVEL_WEIGHTS[i] * 1.6)).toFixed(3)})`;
  }
  if (drawerOpen) $("vuFill").style.transform = `scaleX(${lvl.toFixed(3)})`;
}

/**
 * Everything around the cards that depends on session state: Start / Stop / Next, the finished
 * screen, the transcript row. Called from renderTele(), which startSession() and stopSession()
 * both run after their own DOM updates.
 */
function renderDock() {
  const scripted = promptProc.prompts.length > 0;
  const p = sessionActive ? promptProc.current() : null;
  $("dock").dataset.mode = scripted ? "script" : "free";
  $("nextPromptBtn").hidden = !p;
  $("listenBtnLabel").textContent = sessionActive
    ? "Stop"
    : guided ? (last ? "Record again" : "Start") : scriptCompleted ? "Start again" : "Start listening";
  root.classList.toggle("is-finished", guided && !sessionActive && Boolean(last));
  // A tester should not start over while their recording is still only in this tab.
  $("dock").hidden = guided && !sessionActive && Boolean(last) && !last.saved;
  $("dockNote").textContent = guided
    ? "Uses your microphone. Saves automatically."
    : "Uses your microphone. Recordings save automatically as training data.";
  $("transcript").hidden = !(sessionActive && transcribeAvailable && $("transcribeChk").checked);
  renderAutosave();
}

function statsHtml(stats) {
  return `<span class="tp">${stats.tp} TP</span> · <span class="fp">${stats.fp} FP</span> · <span class="fn">${stats.fn} FN</span>`;
}

function showSummary(state, rec) {
  const el = $("summary");
  el.hidden = false;
  el.dataset.state = state;
  const retry = $("uploadCloudBtn");
  retry.hidden = state !== "failed";
  retry.textContent = guided ? "Try again" : "Retry upload";
  retry.classList.toggle("primary", guided);
  let title, meta;
  if (guided) {
    const finished = scriptCompleted;
    [title, meta] = {
      saving: ["Saving your recording…", "This takes a moment. Please keep this page open."],
      retrying: ["Still saving…", "The connection dropped. Retrying automatically, so keep this page open."],
      saved: [finished ? "All done. Thank you!" : "Saved. Thank you!", "Your recording is saved. You can close this page."],
      failed: ["Your recording is not saved yet", "Check your connection, then tap Try again. Keep this page open."],
    }[state];
    $("summaryTitle").textContent = title;
    $("summaryMeta").textContent = meta;
    renderDock();
    return;
  }
  const base = `${fmtDuration(rec.durationMs)} · ${statsHtml(rec.stats)} · ${kb(rec.wavBlob.size)}`;
  [title, meta] = {
    saving: ["Saving session…", `${base} · uploading to R2`],
    retrying: ["Retrying upload…", `${base} · the last attempt failed, trying again`],
    saved: ["Session saved", `${base} · <span class="mono">${esc(rec.id)}</span>`],
    failed: ["Could not save to R2", `${base} · kept in this tab, so retry or download the files`],
  }[state];
  $("summaryTitle").textContent = title;
  $("summaryMeta").innerHTML = meta;
  renderDock();
}

const UPLOAD_RETRY_MS = [1500, 4000, 10000];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Final save after Stop / Finish. Retries on its own; the Retry button is only a fallback. */
async function uploadLast() {
  const rec = last;
  if (!rec || rec.uploading || rec.saved) return;
  rec.uploading = true;
  const stillCurrent = () => last === rec && !sessionActive;
  showSummary("saving", rec);
  for (let attempt = 0; ; attempt++) {
    try {
      // Queued behind any checkpoint still in flight, so the final files are always written last.
      await enqueueSave(() => storageProc.saveToCloud(rec.id, { wavBlob: rec.wavBlob, jsonlText: rec.jsonl, summary: rec.summary }));
      rec.saved = true;
      rec.uploading = false;
      sessionsStale = true;
      log(`Saved session ${rec.id} to Cloudflare R2.`, "ok");
      if (stillCurrent()) showSummary("saved", rec);
      return;
    } catch (e) {
      log(`R2 upload failed for ${rec.id} (attempt ${attempt + 1}): ${e.message}`, "bad");
      if (attempt >= UPLOAD_RETRY_MS.length) {
        rec.uploading = false;
        if (stillCurrent()) showSummary("failed", rec);
        return;
      }
      if (stillCurrent()) showSummary("retrying", rec);
      await sleep(UPLOAD_RETRY_MS[attempt]);
    }
  }
}

function micErrorMessage(err) {
  if (!navigator.mediaDevices?.getUserMedia) return "This browser cannot open the microphone here. Use https in a current browser.";
  if (err?.name === "NotAllowedError" || err?.name === "SecurityError") {
    return "Microphone access is blocked. Allow it for this site in your browser settings, then try again.";
  }
  if (err?.name === "NotFoundError" || err?.name === "OverconstrainedError") return "No microphone was found. Connect one and try again.";
  return `Microphone error: ${err?.message || err}`;
}

async function startSession() {
  if (sessionActive || starting || !wwProc?.models.length) return;
  starting = true;
  const btn = $("listenBtn");
  btn.disabled = true;
  $("micError").hidden = true;
  try {
    wwProc.reset();
    vadProc.reset();
    vadProc.enabled = $("transcribeChk").checked;
    feedbackSM.reset();
    await audioProc.start();
  } catch (err) {
    audioProc.stop();
    $("micError").textContent = micErrorMessage(err);
    $("micError").hidden = false;
    btn.disabled = false;
    starting = false;
    return;
  }

  // The session clock starts when audio starts, so wall-clock events (taps) line up with audio offsets.
  currentSessionId = makeEventId("sess");
  bus.startClock();
  sessionActive = true;
  starting = false;
  scriptCompleted = false;
  bus.emit("session.started", {
    sessionId: currentSessionId,
    models: wwProc.models.map((m) => ({ name: m.name, route: m.route, threshold: m.threshold })),
    scriptId: promptProc.scriptId || null,
    participant: $("participantInput").value.trim() || null,
  });
  if (promptProc.prompts.length) promptProc.start();

  root.classList.add("recording");
  $("summary").hidden = true;
  $("dock").dataset.state = "active";
  $("listenBtnLabel").textContent = "Stop & save";
  $("recTime").textContent = "00:00";
  $("scriptSelect").disabled = true;
  btn.disabled = false;
  updateCounters();
  setTranscript(vadProc.enabled ? "Listening…" : "Live transcript is off.", true);
  for (const m of wwProc.models) setCardState(m.name, "listening");
  renderTele();
  $("autosaveState").textContent = "Auto-save on";
  timerId = setInterval(() => { $("recTime").textContent = fmtClock(audioProc.durationMs()); }, 250);
  startAutosaveLoop();
}

/* ── Auto-save ──
 * While recording, the whole session (audio.wav, events.jsonl, summary.json) is re-uploaded to R2:
 *   - 3 s after Start, then every 10–60 s (the gap grows with the WAV so long sessions stay cheap),
 *   - 1.5 s after each answered detection, reported miss or finished prompt,
 *   - straight away when the page is hidden (phone locked, app switched, tab changed).
 * Uploads run one at a time on saveChain, so Stop's final save always lands after any checkpoint
 * that was already in flight. On pagehide the two small files also go out with keepalive; the
 * summary then says inProgress: true and the WAV header gives how much audio made it.
 */
let autosaveTimer = null;
let saveChain = Promise.resolve();
const autosave = { state: "off", lastStart: 0, savedAt: 0, audioMs: 0, queued: false, debounce: null };

function enqueueSave(task) {
  const run = saveChain.then(task);
  saveChain = run.catch(() => {});
  return run;
}

function buildLiveSummary(sessionId) {
  return {
    sessionId,
    durationMs: audioProc.durationMs(),
    participant: $("participantInput").value.trim() || null,
    scriptId: promptProc.scriptId || null,
    models: wwProc.models.map((m) => m.name),
    stats: { ...feedbackSM.stats },
    eventCount: bus.getPersistedEvents().length,
    inProgress: sessionActive,
    updatedAt: new Date().toISOString(),
  };
}

const ICON_CLOUD = `<svg class="i" viewBox="0 0 16 16" aria-hidden="true"><path d="M4.5 12.5h7a3 3 0 0 0 .4-6 4 4 0 0 0-7.7 1A2.5 2.5 0 0 0 4.5 12.5Z" /></svg>`;
const ICON_SAVED = `<svg class="i" viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7" /></svg>`;

function renderAutosave() {
  const el = $("autosaveState");
  const state = sessionActive ? autosave.state : "off";
  el.dataset.state = state;
  el.title = state === "saved"
    ? `Saved ${fmtClock(autosave.audioMs)} of audio at ${new Date(autosave.savedAt).toLocaleTimeString([], { hour12: false })}`
    : "";
  el.innerHTML = {
    off: "",
    waiting: `${ICON_CLOUD}<span class="autosave-text">Auto-save on</span>`,
    saving: `<span class="spinner" aria-hidden="true"></span><span class="autosave-text">Saving…</span>`,
    saved: `${ICON_SAVED}<span class="autosave-text">Saved</span>`,
    retrying: `${ICON_CLOUD}<span class="autosave-text">Offline, retrying</span>`,
  }[state];
}

function setAutosave(state) {
  autosave.state = state;
  renderAutosave();
}

function checkpointSession() {
  if (!sessionActive || !currentSessionId || autosave.queued) return;
  autosave.queued = true;
  const id = currentSessionId;
  return enqueueSave(async () => {
    autosave.queued = false;
    if (!sessionActive || currentSessionId !== id) return; // Stop's final save covers it
    autosave.lastStart = performance.now();
    const audioMs = audioProc.durationMs();
    if (!autosave.savedAt) setAutosave("saving");
    try {
      await storageProc.saveToCloud(id, {
        wavBlob: audioProc.exportWavBlob(),
        jsonlText: bus.toJsonl(),
        summary: buildLiveSummary(id),
      });
      if (currentSessionId !== id) return;
      autosave.savedAt = Date.now();
      autosave.audioMs = audioMs;
      setAutosave("saved");
    } catch (e) {
      if (currentSessionId === id) setAutosave("retrying");
      log(`Auto-save failed (${e.message}); retrying.`, "warn");
    }
  });
}

function autosaveGapMs() {
  if (autosave.state === "retrying") return 5000;
  if (!autosave.savedAt) return 3000;
  return Math.min(60000, Math.max(10000, audioProc.durationMs() / 6));
}

function startAutosaveLoop() {
  clearInterval(autosaveTimer);
  clearTimeout(autosave.debounce);
  Object.assign(autosave, { lastStart: performance.now(), savedAt: 0, audioMs: 0, queued: false });
  setAutosave("waiting");
  autosaveTimer = setInterval(() => {
    if (performance.now() - autosave.lastStart >= autosaveGapMs()) checkpointSession();
  }, 1000);
}

function scheduleCheckpoint(delayMs = 1500) {
  if (!sessionActive) return;
  clearTimeout(autosave.debounce);
  autosave.debounce = setTimeout(checkpointSession, delayMs);
}
for (const type of ["feedback.confirmed_tp", "feedback.false_positive", "feedback.missed", "prompt.completed"]) {
  bus.on(type, () => scheduleCheckpoint());
}

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "hidden") return;
  if (sessionActive) checkpointSession();
  else if (last && !last.saved) uploadLast();
});
window.addEventListener("online", () => {
  if (sessionActive && autosave.state === "retrying") checkpointSession();
  if (!sessionActive && last && !last.saved) uploadLast();
});

/** keepalive caps bodies at 64 KB, so only events and summary can be sent while the page unloads. */
function beaconSmallFiles(sessionId, jsonl, summary) {
  const id = encodeURIComponent(sessionId);
  try {
    fetch(`/api/sessions/${id}/events.jsonl`, { method: "PUT", headers: { "Content-Type": "application/x-ndjson" }, body: jsonl, keepalive: true });
    fetch(`/api/sessions/${id}/summary.json`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(summary, null, 2), keepalive: true });
  } catch (e) {}
}

window.addEventListener("pagehide", () => {
  if (sessionActive && currentSessionId) beaconSmallFiles(currentSessionId, bus.toJsonl(), buildLiveSummary(currentSessionId));
  else if (last && !last.saved) beaconSmallFiles(last.id, last.jsonl, last.summary);
});

/* Leaving while the final upload is still running would lose the recording, so ask first. */
window.addEventListener("beforeunload", (e) => {
  if (!sessionActive && last && last.uploading) { e.preventDefault(); e.returnValue = ""; }
});

async function stopSession() {
  if (!sessionActive) return;
  sessionActive = false;
  clearInterval(timerId);
  clearInterval(autosaveTimer);
  $("autosaveState").textContent = "";
  audioProc.stop();
  feedbackSM.flushAllAsTp();
  const durationMs = audioProc.durationMs();
  const sessionId = currentSessionId;
  const stats = { ...feedbackSM.stats };
  bus.emit("session.ended", { sessionId, durationMs, stats: { ...stats } });
  last = {
    id: sessionId,
    durationMs,
    stats,
    wavBlob: audioProc.exportWavBlob(),
    jsonl: bus.toJsonl(),
    summary: {
      sessionId,
      durationMs,
      participant: $("participantInput").value.trim() || null,
      scriptId: promptProc.scriptId || null,
      models: wwProc.models.map((m) => m.name),
      stats: { ...stats },
      eventCount: bus.getPersistedEvents().length,
      createdAt: new Date().toISOString(),
    },
  };

  scriptCompleted = promptProc.prompts.length > 0 && promptProc.index >= promptProc.prompts.length;
  root.classList.remove("recording");
  $("dock").dataset.state = "idle";
  $("listenBtnLabel").textContent = scriptCompleted ? "Start again" : "Start session";
  $("scriptSelect").disabled = false;
  setLevel(0);
  $("vuFill").style.transform = "scaleX(0)";
  for (const m of wwProc.models) setCardState(m.name, "idle");
  if (!vadProc.lastTranscript) setTranscript(idleTranscriptText(), true);
  renderTele();

  await uploadLast(); // auto-save to R2 as training data
}

/* ───────────────────────── Listen: tuning & events drawer ───────────────────────── */

function renderThresholds() {
  const list = $("thList");
  list.innerHTML = "";
  thRefs.clear();
  for (const m of wwProc.models) {
    const row = document.createElement("div");
    row.className = "th-row";
    row.innerHTML = `
      <div class="th-head">
        <span class="th-name">${esc(phrase(m.name))}</span>
        <span class="th-vals"><span class="th-score">0.00</span> / <output>${fmtTh(m.threshold)}</output></span>
      </div>
      <div class="th-meter" aria-hidden="true"><i></i><b style="left:${Math.round(m.threshold * 100)}%"></b></div>
      <input type="range" min="0.20" max="0.98" step="0.01" value="${m.threshold.toFixed(2)}" aria-label="Threshold for ${esc(phrase(m.name))}" />
      <div class="th-route mono">${esc(m.route)}</div>`;
    const input = row.querySelector("input");
    const refs = {
      input,
      score: row.querySelector(".th-score"),
      out: row.querySelector("output"),
      fill: row.querySelector(".th-meter i"),
      tick: row.querySelector(".th-meter b"),
    };
    input.addEventListener("input", () => applyThreshold(m, parseFloat(input.value)));
    thRefs.set(m.name, refs);
    list.appendChild(row);
  }
}

function applyThreshold(m, value) {
  wwProc.setThreshold(m.idx, value);
  const left = `${Math.round(value * 100)}%`;
  const r = thRefs.get(m.name);
  if (r) { r.out.textContent = fmtTh(value); r.tick.style.left = left; }
  const c = cardRefs.get(m.name);
  if (c) c.th.style.left = left;
}

function setDrawer(open) {
  drawerOpen = open;
  root.classList.toggle("drawer-open", open);
  const drawer = $("drawer");
  drawer.inert = !open;
  $("tuningBtn").setAttribute("aria-expanded", String(open));
  if (open && window.matchMedia("(max-width: 1179px)").matches) $("drawerClose").focus();
  if (!open && drawer.contains(document.activeElement)) $("tuningBtn").focus();
}

/* ───────────────────────── EventBus -> UI ───────────────────────── */

bus.on("audio.chunk", (evt) => setLevel(evt.rms));

bus.on("detector.frame", (evt) => {
  const c = cardRefs.get(evt.model);
  if (c) c.fill.style.transform = `scaleX(${Math.min(1, Math.max(0, evt.smooth)).toFixed(3)})`;
  if (!drawerOpen) return;
  const r = thRefs.get(evt.model);
  if (r) {
    r.fill.style.transform = `scaleX(${Math.min(1, Math.max(0, evt.smooth)).toFixed(3)})`;
    r.score.textContent = evt.smooth.toFixed(2);
  }
});

bus.on("detector.activated", (evt) => {
  playChime(660, 990);
  setCardState(evt.model, "fired");
  const c = cardRefs.get(evt.model);
  if (c) {
    c.anim = c.countdown.animate(
      [{ transform: "scaleX(1)" }, { transform: "scaleX(0)" }],
      { duration: evt.countdownMs || 4500, easing: "linear", fill: "forwards" },
    );
  }
  log(`detector.activated model=${evt.model} score=${evt.score} route=${evt.route}`);
});

bus.on("feedback.confirmed_tp", (evt) => {
  updateCounters();
  if (sessionActive) setCardState(evt.model, "tp", 1100);
  else setCardState(evt.model, "idle");
  log(`feedback.confirmed_tp model=${evt.model} score=${evt.score}`, "ok");
});

bus.on("feedback.false_positive", (evt) => {
  updateCounters();
  log(`feedback.false_positive model=${evt.model} window=[${evt.windowStartMs}..${evt.windowEndMs}ms]`, "bad");
});

bus.on("feedback.missed", (evt) => {
  updateCounters();
  log(`feedback.missed model=${evt.model} window=[${evt.windowStartMs}..${evt.windowEndMs}ms]`, "warn");
});

bus.on("transcript.segment", (evt) => {
  setTranscript(`“${evt.text}”`);
  log(`transcript.segment [${(evt.startMs / 1000).toFixed(1)}s]: "${evt.text}"`);
});

bus.on("prompt.shown", (evt) => log(`prompt.shown ${evt.index + 1}/${evt.total} kind=${evt.kind}`));
bus.on("prompt.completed", (evt) => log(`prompt.completed index=${evt.index}`));
bus.on("session.started", (evt) => log(`session.started ${evt.sessionId} models=${evt.models.map((m) => m.name).join(",")}`));
bus.on("session.ended", (evt) => log(`session.ended ${evt.sessionId} duration=${(evt.durationMs / 1000).toFixed(1)}s`));

/* ───────────────────────── Library ───────────────────────── */

const ICON_DOWNLOAD = `<svg class="i" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2.5v8m0 0l-3-3m3 3l3-3M3 13.5h10" /></svg>`;

function renderLibrary() {
  const byName = Object.fromEntries((CATALOG.models || []).map((m) => [m.name, m]));
  $("packList").innerHTML = (CATALOG.packs || []).map((p) => {
    const single = p.models.length === 1 ? byName[p.models[0]] : null;
    const metrics = [];
    if (single) {
      const mt = single.metrics || {};
      if (mt.recall_clean != null) metrics.push(["Recall", pct(mt.recall_clean)]);
      if (mt.recall_noisy != null) metrics.push(["Recall, noisy", pct(mt.recall_noisy)]);
      if (mt.mid_sentence_rejection_clean != null) metrics.push(["Mid-sentence rejection", pct(mt.mid_sentence_rejection_clean)]);
      if (mt.fpr_clean != null) metrics.push(["False-positive rate", pct(mt.fpr_clean)]);
      if (mt.youtube_fa_per_hr != null) metrics.push(["False accepts / hr", mt.youtube_fa_per_hr.toFixed(2)]);
      metrics.push(["Threshold", fmtTh(single.threshold)]);
      metrics.push(["Flash size", kb(p.bytes)]);
      metrics.push(["Routes to", single.route_context, "mono"]);
    } else {
      metrics.push(["Wake words", String(p.models.length)]);
      metrics.push(["Flash size", kb(p.bytes)]);
      metrics.push(["Includes", p.models.map(phrase).join(" · "), "mono"]);
    }
    return `
      <article class="pack ${single ? "" : "is-bundle"}">
        <div class="pack-top">
          <div>
            <div class="pack-title">
              <h2>${esc(p.title)}</h2>
              <span class="tag">${esc(p.filename)}</span>
            </div>
            <p class="pack-desc">${esc(p.description)}</p>
          </div>
          <button class="btn" type="button" data-action="test" data-file="${esc(p.filename)}" data-title="${esc(p.title)}">Test in Listen</button>
        </div>
        <dl class="metrics">
          ${metrics.map(([k, v, cls]) => `<div class="metric"><dt>${esc(k)}</dt><dd class="${cls || ""}">${esc(v)}</dd></div>`).join("")}
        </dl>
        <div class="pack-actions">
          <a class="btn sm ghost" href="/packs/${esc(p.filename)}" download="${esc(p.filename)}">${ICON_DOWNLOAD}.ikww</a>
          ${single ? `<a class="btn sm ghost" href="/headers/model_${esc(single.name)}.h" download="model_${esc(single.name)}.h">${ICON_DOWNLOAD}.h (C99)</a>` : ""}
          <span class="spacer"></span>
          <button class="btn sm ghost" type="button" data-action="copy" data-val="${esc(p.url)}" data-label="OTA URL">Copy OTA URL</button>
          <button class="btn sm ghost" type="button" data-action="copy" data-val="${esc(p.sha256)}" data-label="SHA-256" title="${esc(p.sha256)}">Copy SHA-256</button>
        </div>
      </article>`;
  }).join("");
}

function renderBuilder(selected) {
  const sel = selected ? new Set(selected) : null;
  $("builderList").innerHTML = (CATALOG.models || []).map((m) => `
    <div class="builder-row">
      <label>
        <input type="checkbox" class="bld-chk" data-name="${esc(m.name)}" ${!sel || sel.has(m.name) ? "checked" : ""} />
        ${esc(phrase(m.name))}
      </label>
      <div class="route-field">
        <span>routes to</span>
        <input type="text" class="input bld-route" data-name="${esc(m.name)}" value="${esc(m.route_context)}"
               maxlength="63" spellcheck="false" aria-label="Route for ${esc(phrase(m.name))}" />
      </div>
    </div>`).join("");
  updateBuilderSummary();
}

const builderSelection = () => [...document.querySelectorAll(".bld-chk:checked")].map((el) => el.dataset.name);

function updateBuilderSummary() {
  const names = new Set(builderSelection());
  const bytes = (CATALOG.models || []).filter((m) => names.has(m.name)).reduce((n, m) => n + (m.pack_bytes - 32), 32);
  $("builderSummary").textContent = names.size
    ? `${names.size} wake word${names.size === 1 ? "" : "s"} · ${kb(bytes)}`
    : "Select at least one wake word";
  $("testCustomBtn").disabled = $("dlCustomBtn").disabled = names.size === 0;
}

/* ───────────────────────── Share ───────────────────────── */

/** Classify custom prompt lines with the real deep-link parser, so the preview cannot drift from it. */
function classifyPrompts(lines) {
  if (!lines.length) return [];
  const scratch = new PromptTeleprompterProcessor({ emit: () => ({ id: null }) });
  return scratch.loadFromUrlParams(`?${new URLSearchParams({ prompts: lines.join("|") })}`).prompts;
}

const sharePromptLines = () => share.prompts.split("\n").map((s) => s.replaceAll("|", "/").trim()).filter(Boolean);

function buildShareUrl() {
  const sp = new URLSearchParams();
  const models = (CATALOG.models || []).map((m) => m.name).filter((n) => share.models.has(n));
  if (models.length) sp.set("models", models.join(","));
  if (share.script === "custom") {
    const lines = sharePromptLines();
    if (lines.length) sp.set("prompts", lines.join("|"));
  } else if (share.script) {
    sp.set("script", share.script);
  }
  if (share.name.trim()) sp.set("name", share.name.trim());
  const qs = sp.toString();
  return `${location.origin}/${qs ? `?${qs}` : ""}`;
}

function renderShare() {
  $("shareModels").innerHTML = (CATALOG.models || []).map((m) =>
    `<button type="button" class="chip" data-name="${esc(m.name)}" aria-pressed="${share.models.has(m.name)}">${esc(phrase(m.name))}</button>`,
  ).join("");

  const opts = Object.entries(PRESET_SCRIPTS).map(([id, s]) => ({
    id,
    title: s.title,
    sub: `${s.prompts.length} prompts · ${s.models.map(phrase).join(" · ")}`,
  }));
  opts.push({ id: "custom", title: "Custom prompts", sub: "Write your own, one per line" });
  opts.push({ id: "", title: "No script", sub: "Free listening. The tester sees the full app, not the guided view." });
  $("shareScripts").innerHTML = opts.map((o) => `
    <label class="opt">
      <input type="radio" name="shareScript" value="${esc(o.id)}" ${share.script === o.id ? "checked" : ""} />
      <span><span class="opt-title">${esc(o.title)}</span><span class="opt-sub">${esc(o.sub)}</span></span>
    </label>`).join("");

  $("customPromptsInput").value = share.prompts;
  $("shareNameInput").value = share.name;
  updateShare();
}

function updateShare() {
  $("customPromptsWrap").hidden = share.script !== "custom";
  if (share.script === "custom") {
    $("promptPreview").innerHTML = classifyPrompts(sharePromptLines()).map((p) => `
      <li><span class="kind ${isNegative(p) ? "negative" : "positive"}">${isNegative(p) ? "Do not trigger" : "Should trigger"}</span><span>${esc(p.text)}</span></li>`).join("");
  }
  const url = buildShareUrl();
  $("deepLinkPreview").textContent = url;
  $("previewLinkBtn").href = url;
  return url;
}

/* ───────────────────────── Sessions ───────────────────────── */

const SESSION_FILES = ["summary.json", "events.jsonl", "audio.wav"];
const sessionUrl = (id, file) => `/api/sessions/${encodeURIComponent(id)}/${file}`;

const summaryObserver = "IntersectionObserver" in window
  ? new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        summaryObserver.unobserve(e.target);
        hydrateSession(e.target);
      }
    }, { rootMargin: "300px" })
  : null;

async function loadSessions(force = false) {
  if (sessionsLoading || (!force && !sessionsStale)) return;
  sessionsLoading = true;
  const list = $("sessionList");
  if (!list.querySelector(".session:not(.is-skeleton)")) {
    list.innerHTML = `<div class="session is-skeleton"></div><div class="session is-skeleton"></div><div class="session is-skeleton"></div>`;
  }
  try {
    const res = await fetch("/api/sessions");
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const { sessions = [] } = await res.json();
    sessionsStale = false;
    renderSessions(sessions);
  } catch (e) {
    list.innerHTML = `
      <div class="empty">
        <h2>Could not load sessions</h2>
        <p>${esc(e.message)}</p>
        <button class="btn sm" type="button" data-action="retry">Try again</button>
      </div>`;
  } finally {
    sessionsLoading = false;
  }
}

function renderSessions(sessions) {
  const list = $("sessionList");
  if (!sessions.length) {
    list.innerHTML = `
      <div class="empty">
        <h2>No sessions yet</h2>
        <p>Recordings appear here a few seconds after you start one. They save automatically.</p>
        <a class="btn sm" href="#listen">Start one in Listen</a>
      </div>`;
    return;
  }
  list.innerHTML = sessions.map((s) => {
    const files = new Set(s.files || []);
    return `
      <article class="session" data-id="${esc(s.id)}" data-has-summary="${files.has("summary.json")}">
        <div>
          <div class="session-title">
            <h2>Session</h2>
            <span class="when" title="${esc(new Date(s.uploaded).toLocaleString())}">${esc(fmtAgo(s.uploaded))}</span>
          </div>
          <div class="session-meta"><span class="mono">${esc(s.id)}</span></div>
        </div>
        ${files.has("audio.wav")
          ? `<audio controls preload="none" src="${esc(sessionUrl(s.id, "audio.wav"))}"></audio>`
          : `<div class="no-audio">No audio uploaded</div>`}
        <div class="session-links">
          ${SESSION_FILES.filter((f) => files.has(f)).map((f) => `<a href="${esc(sessionUrl(s.id, f))}" target="_blank" rel="noreferrer">${f}</a>`).join("")}
        </div>
      </article>`;
  }).join("");
  list.querySelectorAll('.session[data-has-summary="true"]').forEach((el) => {
    if (summaryObserver) summaryObserver.observe(el);
    else hydrateSession(el);
  });
}

async function hydrateSession(el) {
  try {
    const id = el.dataset.id;
    const res = await fetch(sessionUrl(id, "summary.json"));
    if (!res.ok) return;
    const s = await res.json();
    const script = s.scriptId ? PRESET_SCRIPTS[s.scriptId]?.title || (s.scriptId === "custom" ? "Custom prompts" : s.scriptId) : "Free listening";
    el.querySelector("h2").textContent = s.participant || "Anonymous";
    const meta = [];
    if (Number.isFinite(s.durationMs)) meta.push(`<span>${fmtDuration(s.durationMs)}</span>`);
    if (s.stats) meta.push(`<span>${statsHtml({ tp: s.stats.tp ?? 0, fp: s.stats.fp ?? 0, fn: s.stats.fn ?? 0 })}</span>`);
    meta.push(`<span>${esc(script)}</span>`);
    if (Array.isArray(s.models) && s.models.length) meta.push(`<span>${esc(s.models.map(phrase).join(" · "))}</span>`);
    meta.push(`<span class="mono">${esc(id)}</span>`);
    el.querySelector(".session-meta").innerHTML = meta.join("");
    if (s.inProgress) {
      // The page closed mid-recording: the files hold everything up to the last auto-save.
      el.querySelector(".session-title").insertAdjacentHTML("beforeend",
        `<span class="badge partial" title="Closed before it was stopped. The files hold everything up to the last auto-save.">Incomplete</span>`);
    }
  } catch (e) {
    // Summary is optional decoration; the row already links to the raw files.
  }
}

/* ───────────────────────── Router ───────────────────────── */

function currentView() {
  const v = location.hash.replace(/^#\/?/, "");
  return guided || !VIEWS.includes(v) ? "listen" : v;
}

function route() {
  const view = currentView();
  document.querySelectorAll(".view").forEach((el) => { el.hidden = el.dataset.view !== view; });
  document.querySelectorAll(".tab").forEach((el) => {
    if (el.dataset.view === view) el.setAttribute("aria-current", "page");
    else el.removeAttribute("aria-current");
  });
  document.title = view === "listen" ? "iterate Wake Words" : `${VIEW_TITLES[view]} · iterate Wake Words`;
  if (view !== "listen" && drawerOpen) setDrawer(false);
  if (view === "sessions") loadSessions();
  if (view === "share") updateShare();
  window.scrollTo(0, 0);
}

function exitGuided() {
  guided = false;
  root.classList.remove("guided");
  renderScriptSelect();
  renderTele();
  for (const name of cardRefs.keys()) setCardState(name, restingState());
  if (last && !$("summary").hidden) showSummary($("summary").dataset.state, last);
}

/* ───────────────────────── Wiring ───────────────────────── */

window.addEventListener("hashchange", route);

$("listenBtn").addEventListener("click", () => (sessionActive ? stopSession() : startSession()));
$("nextPromptBtn").addEventListener("click", advancePrompt);
$("scriptSelect").addEventListener("change", (e) => onScriptChange(e.target.value));
$("transcribeChk").addEventListener("change", (e) => {
  vadProc.enabled = e.target.checked;
  setTranscript(idleTranscriptText(), true);
  renderDock();
});
$("participantInput").addEventListener("input", () => { if (!sessionActive) renderTele(); });

/* Space advances the teleprompter (never while typing or choosing from a control). */
const spaceIsForPrompts = (e) =>
  e.code === "Space" && sessionActive && promptProc.prompts.length > 0 &&
  !["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName);
window.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && drawerOpen) return setDrawer(false);
  if (!spaceIsForPrompts(e)) return;
  e.preventDefault();
  if (!e.repeat) advancePrompt();
});
window.addEventListener("keyup", (e) => { if (spaceIsForPrompts(e)) e.preventDefault(); });

window.addEventListener("beforeunload", (e) => {
  if (sessionActive) { e.preventDefault(); e.returnValue = ""; }
});

/* Summary */
$("uploadCloudBtn").addEventListener("click", uploadLast);
$("dlWavBtn").addEventListener("click", () => { if (last) downloadBlob(last.wavBlob, `${last.id}.wav`); });
$("dlJsonlBtn").addEventListener("click", () => {
  if (last) downloadBlob(new Blob([last.jsonl], { type: "application/x-ndjson" }), `${last.id}.events.jsonl`);
});
$("summaryClose").addEventListener("click", () => { $("summary").hidden = true; });

/* Drawer */
$("tuningBtn").addEventListener("click", () => setDrawer(!drawerOpen));
$("drawerClose").addEventListener("click", () => setDrawer(false));
$("scrim").addEventListener("click", () => setDrawer(false));
$("clearLogBtn").addEventListener("click", () => { $("eventLog").innerHTML = ""; });
$("resetThBtn").addEventListener("click", () => {
  for (const m of wwProc?.models || []) {
    const def = defaultThresholds.get(m.name);
    if (def == null) continue;
    applyThreshold(m, def);
    const r = thRefs.get(m.name);
    if (r) r.input.value = def.toFixed(2);
  }
  toast("Thresholds reset");
});
$("exitGuidedBtn").addEventListener("click", exitGuided);

/* Library */
$("packList").addEventListener("click", (e) => {
  const btn = e.target.closest("[data-action]");
  if (!btn) return;
  if (btn.dataset.action === "copy") copyText(btn.dataset.val, btn.dataset.label, btn);
  if (btn.dataset.action === "test") {
    testInListen(() => loadPackFile(btn.dataset.file, btn.dataset.title), btn.dataset.title);
  }
});
$("builderList").addEventListener("input", updateBuilderSummary);
$("testCustomBtn").addEventListener("click", () => {
  const names = builderSelection();
  if (!names.length) return toast("Select at least one wake word");
  testInListen(() => loadModelSet(names), "Custom pack");
});
$("dlCustomBtn").addEventListener("click", async () => {
  const names = builderSelection();
  if (!names.length) return toast("Select at least one wake word");
  const { bytes, crc } = await buildPackBytes(names);
  const filename = `custom-${names.join("-")}.ikww`;
  downloadBlob(new Blob([bytes], { type: "application/octet-stream" }), filename);
  log(`Downloaded ${filename} (${kb(bytes.length)}, crc32=0x${crc.toString(16)})`);
  toast(`${filename} downloaded`);
  confirmButton($("dlCustomBtn"), "Downloaded");
});
document.querySelectorAll("[data-copy-from]").forEach((btn) => {
  btn.addEventListener("click", () => copyText($(btn.dataset.copyFrom).textContent, btn.dataset.copyLabel, btn));
});

/* Share */
$("shareModels").addEventListener("click", (e) => {
  const chip = e.target.closest(".chip");
  if (!chip) return;
  const name = chip.dataset.name;
  if (share.models.has(name)) share.models.delete(name);
  else share.models.add(name);
  chip.setAttribute("aria-pressed", String(share.models.has(name)));
  updateShare();
});
$("shareScripts").addEventListener("change", (e) => {
  share.script = e.target.value;
  const preset = PRESET_SCRIPTS[share.script];
  if (preset) {
    share.models = new Set(preset.models);
    document.querySelectorAll("#shareModels .chip").forEach((chip) => {
      chip.setAttribute("aria-pressed", String(share.models.has(chip.dataset.name)));
    });
  }
  updateShare();
  if (share.script === "custom") $("customPromptsInput").focus();
});
$("customPromptsInput").addEventListener("input", (e) => { share.prompts = e.target.value; updateShare(); });
$("shareNameInput").addEventListener("input", (e) => { share.name = e.target.value; updateShare(); });
$("copyDeepLinkBtn").addEventListener("click", (e) => copyText(updateShare(), "Tester link", e.currentTarget));

/* Sessions */
$("refreshSessionsBtn").addEventListener("click", () => loadSessions(true));
$("sessionList").addEventListener("click", (e) => {
  if (e.target.closest('[data-action="retry"]')) loadSessions(true);
});

/* ───────────────────────── Boot ───────────────────────── */

async function boot() {
  $("schemaTag").textContent = `schema v${EVENT_SCHEMA_VERSION}`;

  // Deep-link parameters (?models=...&script=...&prompts=...&name=...)
  const dl = promptProc.loadFromUrlParams(location.search);
  guided = dl.prompts.length > 0;
  root.classList.toggle("guided", guided);
  if (dl.scriptId === "custom") customPrompts = dl.prompts.slice();
  if (dl.participant) $("participantInput").value = dl.participant;
  probeTranscription();
  renderScriptSelect();
  renderTele();
  route();

  try {
    const [mod, catalog] = await Promise.all([
      window.createWakeWordModule(),
      fetch("/packs/index.json").then((r) => {
        if (!r.ok) throw new Error(`Catalog HTTP ${r.status}`);
        return r.json();
      }),
    ]);
    CATALOG = catalog;
    wwProc = new WakeWordWasmProcessor(bus, mod);
  } catch (e) {
    $("cards").innerHTML = `<div class="cards-error">The wake-word engine could not start. Reload to try again.<br /><span class="mono">${esc(e.message)}</span></div>`;
    return;
  }

  renderBuilder(dl.models);
  renderLibrary();

  let loaded = false;
  if (dl.models && dl.models.length) {
    try {
      await loadModelSet(dl.models, `Deep-link loaded models: ${dl.models.join(", ")}`);
      loaded = true;
    } catch (e) {
      log(`Deep-link models could not be loaded (${dl.models.join(", ")}); using the default pack.`, "warn");
    }
  }
  if (!loaded) {
    const res = await fetch(`/packs/${DEFAULT_PACK}`);
    installBundle(new Uint8Array(await res.arrayBuffer()), `Loaded default ${DEFAULT_PACK} into C99 WASM runtime.`);
  }

  // Share defaults: the active script if there is one, otherwise the widest preset.
  const presetIds = Object.keys(PRESET_SCRIPTS);
  share.script = PRESET_SCRIPTS[promptProc.scriptId] ? promptProc.scriptId : presetIds.includes("full-suite") ? "full-suite" : presetIds[0] || "";
  share.models = new Set(PRESET_SCRIPTS[share.script]?.models || wwProc.models.map((m) => m.name));
  share.name = "";
  renderShare();
}

// Small debugging handle; nothing in the app depends on it.
window.__wakewords = { bus, feedbackSM, promptProc, vadProc, audioProc, get wwProc() { return wwProc; } };

boot();
