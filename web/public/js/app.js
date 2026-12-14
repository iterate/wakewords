import { percent, timed } from "./rates.js";
import { spoken, spokenHTML } from "./words.js";
/**
 * Wake words app shell.
 *
 * Four views behind hash routes (deep-link query params stay untouched):
 *   #listen   — live cards, teleprompter, transcript, record and review
 *   #library  — pack catalog, custom .ikww builder
 *   #share    — deep-link builder for guided tester sessions
 *   #sessions — private recordings on this device
 *
 * All audio, detection, feedback, prompt and storage logic lives in events.js and
 * processors.js. This file only renders UI from the EventBus and wires controls.
 */
import { speechTurn } from "./turn.js";
import { prepareReplies,reply } from "./reaction.js";
import { listener } from "./character.js";
import { plainWords, defaultWords, displayName as phrase, displayPrompt, unquote, splitPrompt, isDefaultSelection, quickPath } from "./links.js";
import { selectedPack } from "./detector.js";
import { groupByPack } from "./groups.js";
import { promptLeadSamples } from "./capture.js";
import { recorder, contribution } from "./take.js";
import { SessionShelf } from "./sessions.js";
import { sha256, summarize } from "./recording.js";
import { createReview } from "./review.js";
import { EventBus, EVENT_SCHEMA_VERSION } from "/js/events.js?studio=2";
import {
  AudioCaptureProcessor,
  WakeWordWasmProcessor,
  VadTranscribeProcessor,
  FeedbackStateMachine,
  PromptTeleprompterProcessor,
  PRESET_SCRIPTS,
} from "/js/processors.js?studio=3";

/* ───────────────────────── Processors (same wiring order as before) ───────────────────────── */

const bus = new EventBus();
const turn = speechTurn(reply);
bus.on("prompt.shown",({text})=>turn.prompt(text));
let lastPause = 0;
const audioProc = new AudioCaptureProcessor(bus);
const vadProc = new VadTranscribeProcessor(bus);
const promptProc = new PromptTeleprompterProcessor(bus);
const feedbackSM = new FeedbackStateMachine(bus, () => ({
  promptId: promptProc.activePromptId,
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
let awaitingAudio = false;
let starting = false;
let scriptCompleted = false; // the last session ran every prompt, so the teleprompter says so
let loading = false, ending = false, release, packDigest;
let timerId = null;
let last = null;
let drawerOpen = false;

const cardRefs = new Map(); // model name -> card element refs
const thRefs = new Map(); // model name -> drawer threshold row refs
const defaultThresholds = new Map(); // model name -> threshold shipped in the pack
const share = { models: new Set(), script: "", prompts: "", name: "" };

/* ───────────────────────── Helpers ───────────────────────── */

const $ = (id) => document.getElementById(id);
const root = document.documentElement;
const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const kb = (bytes) => `${(bytes / 1024).toFixed(1)} KB`;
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
    let copied = false;
    try { copied = document.execCommand("copy"); } catch { /* Show the manual option. */ }
    ta.remove();
    if (!copied) return toast("Select the text and copy it manually.");
  }
  toast(`${label} copied`);
  confirmButton(btn, "Copied");
  log(`Copied ${label}.`);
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

/** Route overrides from the Library pack builder (defaults to each model's catalog route). */
function builderRoutes() {
  const routes = {};
  for (const m of CATALOG.models || []) routes[m.name] = m.route_context;
  document.querySelectorAll(".bld-route").forEach((inp) => { routes[inp.dataset.name] = inp.value; });
  return routes;
}

async function buildPackBytes(modelNames, routes = builderRoutes()) {
  const models = modelNames.map(name => CATALOG.models.find(m => m.name === name));
  if (models.some(m => !m)) throw new Error("Unknown wake word.");
  return selectedPack(models, release, routes);
}

async function installBundle(u8, names, logMsg, expected) {
  const digest = await sha256(u8);
  if (expected && digest !== expected) throw new Error("Pack changed. Reload this page.");
  if (sessionActive || starting) throw new Error("Stop the session first");
  wwProc.loadBundle(u8);
  if (wwProc.models.map(m => m.name).join() !== names.join()) throw new Error("Unexpected model order");
  packDigest = digest;
  defaultThresholds.clear();
  for (const m of wwProc.models) defaultThresholds.set(m.name, m.threshold);
  renderCards();
  renderThresholds();
  renderTele();
  if (logMsg) log(logMsg);
}

async function loadPackFile(filename, title) {
  const pack = CATALOG.packs.find(p => p.filename === filename);
  if (!pack) throw new Error("Unknown pack");
  const res = await fetch(`/packs/${filename}`, { cache: "no-cache" });
  if (!res.ok) throw new Error(`Could not fetch ${filename}`);
  await installBundle(new Uint8Array(await res.arrayBuffer()), pack.models,
    `Loaded pack "${title || filename}" into WASM runtime.`, pack.sha256);
}

async function loadModelSet(names, logMsg) {
  const models=names.map(name=>CATALOG.models.find(model=>model.name===name)).filter(Boolean);
  if (groupByPack(models).length!==1)
    throw new Error("This selection uses multiple model packs. Try it in Quick test.");
  const { bytes } = await buildPackBytes(names);
  await installBundle(bytes, names, logMsg || `Loaded custom subset (${names.join(", ")}) into WASM.`);
}

/** Load into Listen from another view. Refuses while a recording is in progress. */
async function testInListen(loader, label) {
  if (sessionActive || loading || starting || ending) return toast("Wait for the current action to finish");
  loading = true;
  renderDock();
  try {
    await loader();
    if (promptProc.prompts.some(p => p.expectedModel && !cardRefs.has(p.expectedModel))) {
      promptProc.loadPreset("");
      renderScriptSelect();
      renderTele();
    }
    location.hash = "#listen";
    toast(`${label} loaded`);
  } catch (e) {
    toast("Could not load that pack");
    log(`Pack load failed: ${e.message}`, "bad");
  } finally {
    loading = false;
    renderDock();
  }
}

/* ───────────────────────── Listen: wake-word cards ───────────────────────── */

const ICON_CHECK = `<svg class="i" viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7" /></svg>`;
const ICON_X = `<svg class="i" viewBox="0 0 16 16" aria-hidden="true"><path d="M4.5 4.5l7 7M11.5 4.5l-7 7" /></svg>`;

/** Per state: the status line under the phrase, and the note in the card footer. */
// A shared invitation shows one decision at a time. Keep the regular cards
// and handlers so that an unexpected activation can still be rated by name.
const face = listener($("studioFace"));
let expanded = false;
function focusCards() {
  const p = sessionActive && !awaitingAudio ? promptProc.current() : null;
  const target = p && !isNegative(p) ? p.expectedModel : null;
  let fired = false, unexpected = false;
  for (const [name, c] of cardRefs) {
    const active = c.root.dataset.state === "fired";
    if (active) {
      fired = true;
      if (target !== name) unexpected = true;
    }
    c.root.hidden = guided && (!p || !(expanded || active || name === target));
    if (guided && c.root.dataset.state === "listening") {
      c.note.replaceChildren(spoken(expanded ? "Missed " + phrase(name) : "It missed me"));
    }
  }
  const more = $("otherWords");
  more.hidden = !guided || !p || (isNegative(p) && p.expectedModel) ||
    (target && cardRefs.size < 2);
  more.textContent = expanded ? "Show less" : target ? "Other words" : "Missed a word?";
  more.setAttribute("aria-expanded",String(expanded));
  $("cards").classList.toggle("expanded",expanded);
  if (guided) face.pose(!sessionActive ? "sleep" : !p ? "wait" : !fired ? "listen" :
    isNegative(p) || (target && unexpected) ? "think" : "heard");
}
$("otherWords").onclick = () => {
  expanded = !expanded;
  focusCards();
};

// In guided mode a rating moves to the next phrase. Let people finish
// judging distinct simultaneous detections before clearing the cards.
function advanceRated() {
  if (guided && !feedbackSM.pending.size) advancePrompt();
}

const CARD_COPY = {
  idle: { status: "Ready", note: "" },
  waiting: { status: "Getting ready…", note: "" },
  listening: { status: "Listening", note: "Tap for a miss" },
  fired: { status: "Heard it", note: "" },
  tp: { status: "Right", note: `${ICON_CHECK}Saved as right` },
  fp: { status: "Wrong", note: `${ICON_CHECK}Saved as wrong` },
  fn: { status: "Missed", note: `${ICON_CHECK}Saved as missed` },
};
const restingState = () => awaitingAudio ? "waiting" : sessionActive ? "listening" : "idle";

function renderCards() {
  const wrap = $("cards");
  const models = wwProc.models;
  wrap.innerHTML = "";
  cardRefs.clear();
  wrap.dataset.cols = String(models.length);
  for (const m of models) {
    const card = document.createElement("div");
    card.className = "ww-card";
    card.dataset.model = m.name;
    card.innerHTML = `
      <button class="ww-hit" type="button" aria-label="${esc(phrase(m.name))}: it missed me"></button>
      <div class="ww-head">
        <div class="ww-phrase wake">${esc(phrase(m.name))}</div>
        <div class="ww-status" aria-live="polite"></div>
      </div>
      <div class="ww-meter" aria-hidden="true">
        <span class="ww-meter-fill"></span>
        <span class="ww-meter-th" style="left:${Math.round(m.threshold * 100)}%"></span>
      </div>
      <div class="ww-foot">
        <span class="ww-note"></span>
        <div class="ww-verdict" role="group" aria-label="Was that right?">
          <button class="ww-btn right" type="button" data-verdict="right">${ICON_CHECK}Correct</button>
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
  else if (state === "listening" && expected) c.note.textContent = "It missed me";
  else c.note.innerHTML = copy.note;
  c.hit.disabled = !(state === "listening" || state === "idle");
  c.hit.tabIndex = state === "listening" ? 0 : -1;
  if (state === "idle") c.fill.style.transform = "scaleX(0)";
  if (guided) focusCards();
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
  if (c.root.dataset.state !== "listening" || feedbackSM.pending.has(model)) return;
  c.lastTap = now;
  if (!feedbackSM.rate(model, "fn")) {
    toast("Say the phrase first, then report a miss.");
    return;
  }
  setCardState(model, "fn", 1600);
  advanceRated();
}

function onCardVerdict(model, verdict, method) {
  const c = cardRefs.get(model);
  if (!sessionActive || !c || c.root.dataset.state !== "fired") return;
  c.lastTap = performance.now();
  if (!feedbackSM.rate(model, verdict === "right" ? "tp" : "fp",false,null,method)) return;
  if (verdict === "wrong") setCardState(model, "fp", 1600);
  advanceRated();
}

// Share the main test’s 20 ms turn clock. Run this listener after the
// detector so a wake at the end of a sentence always wins over silence.
function finishTurn({samples16k,rms}) {
  if (!sessionActive || awaitingAudio) return;
  const p = promptProc.current();
  const first = feedbackSM.pending.keys().next().value;
  if (!p && !first) return;
  const end = turn.push(samples16k,rms,feedbackSM.floor);
  if (end==="ready") feedbackSM.clearVoice();
  if (end === "quiet" && p?.expectedModel && cardRefs.has(p.expectedModel) && !feedbackSM.hadActivation) {
    // Free-form invitations have no target. In the manual editor leave
    // positive labels to the tester and only infer scripted rejections.
    if (guided || isNegative(p)) {
      const label = isNegative(p) ? "tn" : "fn";
      if (feedbackSM.rate(p.expectedModel,label,false,null,"automatic")) advanceRated();
    }
  } else if (first && (end === "tp" || end === "fp")) {
    onCardVerdict(first,end === "tp" ? "right" : "wrong","voice");
  }
}

function replyKeys() {
  const first = feedbackSM.pending.keys().next().value;
  for (const [name,c] of cardRefs) {
    for (const b of c.root.querySelectorAll(".ww-btn")) {
      if (name === first) b.setAttribute("aria-keyshortcuts",b.dataset.verdict === "right" ? "J" : "K");
      else b.removeAttribute("aria-keyshortcuts");
    }
  }
}

const isNegative = (p) => p.kind === "negative" || p.kind === "mid_sentence";

function scriptTitle() {
  if (promptProc.scriptId === "custom") return "Custom prompts";
  return PRESET_SCRIPTS[promptProc.scriptId]?.title || "Guided script";
}

let lastTeleText = "";

function renderTele() {
  const tele = $("tele");
  expanded = false;
  const total = promptProc.prompts.length;
  tele.hidden = total === 0;
  renderDock();
  if (!total) return markExpected(null);

  const p = sessionActive && !awaitingAudio ? promptProc.current() : null;
  const finished = !sessionActive && scriptCompleted;
  const idx = p ? p.index : finished ? total : -1;
  const noun = guided ? "phrase" : "prompt";
  const plural = `${total} ${noun}${total === 1 ? "" : "s"}`;

  const segs = $("teleSegs");
  segs.hidden = total > 24;
  segs.innerHTML = Array.from({ length: total }, (_, i) => `<i class="${i < idx ? "done" : i === idx ? "now" : ""}"></i>`).join("");

  let text;
  if (awaitingAudio) {
    tele.dataset.state = "waiting";
    $("teleStep").textContent = "Recording";
    $("teleInstr").textContent = "";
    text = "Getting ready…";
    $("teleCue").textContent = "Wait for the first prompt before speaking.";
    markExpected(null);
  } else if (p) {
    const neg = isNegative(p);
    const { instr, quote } = splitPrompt(p.text);
    tele.dataset.state = neg ? "negative" : "positive";
    $("teleStep").textContent = `${guided ? "Phrase" : "Prompt"} ${p.index + 1} of ${total}`;
    // Presets annotate negatives ("Hard negative (should NOT trigger)"); the cue line says that in plain words.
    $("teleInstr").textContent = neg ? "Read naturally" : instr || "Say";
    text = "“"+quote+"”";
    if (guided) {
      $("teleCue").textContent = neg ? "I should stay quiet." : "";
      $("nextPromptLabel").textContent = p.index + 1 >= total ? "Finish" : "Next";
    } else {
      $("teleCue").replaceChildren(spoken(neg ? "I should stay quiet." :
        p.expectedModel ? `${phrase(p.expectedModel)} should light up` : "A word should light up"));
      $("nextPromptLabel").textContent = p.index + 1 >= total ? "Finish" : "Next";
    }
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
    $("teleStep").textContent = guided ? (who ? `Hi ${who}` : "") : plural;
    $("teleInstr").textContent = guided ? "" : "Script";
    if (guided) {
      const first = promptProc.prompts[0].expectedModel;
      const names = new Set(promptProc.prompts.map(p => p.expectedModel));
      text = first && names.size === 1 ? `Test ${phrase(first)}` : "Can you wake me up?";
      $("teleCue").textContent = `Read aloud. Was I right to wake up?`;
    } else {
      text = scriptTitle();
      $("teleCue").textContent = "Read each line when it appears.";
    }
    markExpected(null);
  }
  const el = $("teleText");
  el.replaceChildren(spoken(text));
  el.dataset.long = String(text.length > 22);
  focusCards();
  if (text !== lastTeleText) {
    // Retrigger the entrance so each new prompt reads as a new step.
    lastTeleText = text;
    el.style.animation = "none";
    void el.offsetWidth;
    el.style.animation = "";
  }
  // Switching from the invitation to the recorder can anchor a short phone
  // viewport on the Start button and leave the first line above the screen.
  if (p && guided && window.scrollY) window.scrollTo(0,0);
  else if (p && !guided) tele.scrollIntoView({ block: "nearest" });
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
  if (!sessionActive || awaitingAudio || !promptProc.prompts.length || promptProc.index >= promptProc.prompts.length) return;
  for (const name of cardRefs.keys()) setCardState(name, "listening");
  turn.advance();
  promptProc.next();
  replyKeys();
  if (promptProc.index >= promptProc.prompts.length) {
    stopSession();
    return;
  }
  renderTele();
}

function renderScriptSelect() {
  const sel = $("scriptSelect");
  const opts = [`<option value="">Free listening</option>`];
  for (const [id, s] of Object.entries(PRESET_SCRIPTS)) {
    const style = s.title.includes("“") ? ' class="wake"' : "";
    opts.push(`<option value="${esc(id)}"${style}>Script: ${esc(s.title.replace(/[“”]/g,""))}</option>`);
  }
  if (customPrompts.length) opts.push(`<option value="custom">Script: Custom prompts (from link)</option>`);
  sel.innerHTML = opts.join("");
  sel.value = promptProc.scriptId || "";
}

async function onScriptChange(value) {
  if (loading || sessionActive || starting || ending) return;
  let wanted = null;
  scriptCompleted = false;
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
    loading = true;
    renderDock();
    try {
      await loadModelSet(wanted, `Script "${value}" loaded its wake words: ${wanted.join(", ")}`);
    } catch (e) {
      toast("Could not load this script's wake words");
      promptProc.loadPreset("");
      renderScriptSelect();
    } finally {
      loading = false;
      renderTele();
    }
  }
}

/* ───────────────────────── Listen: transcript, dock, summary ───────────────────────── */

let transcribeAvailable = true;

function setTranscript(text, placeholder = false) {
  const el = $("transcriptLine");
  el.replaceChildren(spoken(text));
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
  const p = sessionActive && !awaitingAudio ? promptProc.current() : null;
  $("dock").dataset.mode = promptProc.prompts.length ? "script" : "free";
  $("dock").dataset.state = sessionActive ? "active" : "idle";
  $("mute-studio").hidden=!sessionActive;
  $("mute-studio").textContent=audioProc.muted ? "Unmute" : "Mute";
  $("dock").toggleAttribute("data-muted",sessionActive && audioProc.muted);
  $("nextPromptBtn").hidden = !p;
  $("listenBtn").setAttribute("aria-keyshortcuts",sessionActive ? "T" : "Enter");
  $("listenBtnLabel").textContent = starting ? "Opening mic…" : sessionActive
    ? "Stop" : ending ? "Saving…" : last ? "Again" : "Try it";
  const frozen = sessionActive || starting || ending;
  $("listenBtn").disabled = starting || ending || loading || !wwProc?.models.length;
  $("scriptSelect").disabled = frozen || loading;
  $("participantInput").disabled = $("resetThBtn").disabled = frozen;
  $("transcribeChk").disabled = frozen || !transcribeAvailable;
  for (const ref of thRefs.values()) ref.input.disabled = frozen;
  root.classList.toggle("recording", sessionActive);
  root.classList.toggle("is-finished", guided && !sessionActive && Boolean(last));
  $("dockNote").textContent = $("transcribeChk").checked
    ? "Live transcription sends speech to OpenAI. Review your recording before sharing it."
    : sessionActive ? "Ends at five minutes."
    : "Up to five minutes.";
  $("transcript").hidden = !(sessionActive && $("transcribeChk").checked);
}

function showSummary() {
  $("summary").hidden = !last || sessionActive;
  if (last) {
    const { duration_ms, counts } = summarize(last.events);
    $("summaryTitle").textContent = last.receipt ? "Recording received" : last.pending ? "Sending unconfirmed"
      : last.saved ? "Saved in this browser" : "Only in this tab";
    $("summaryMeta").textContent = `${fmtDuration(duration_ms)} · ${counts.tp} right · ${counts.fp} wrong · ${counts.fn} missed · ${counts.tn} quiet · ${counts.unrated} unrated`;
  }
  renderDock();
}

const shelf = new SessionShelf();
const donate = contribution($("local-take"),shelf);
$("mute-studio").onclick=()=>{
  if (!sessionActive) return;
  audioProc.mute(!audioProc.muted);
  const p=promptProc.current();
  if (p && !feedbackSM.pending.size) turn.prompt(p.text);
  else turn.reset(feedbackSM.pending.size>0);
  if (audioProc.muted) {
    const time = audioProc.durationMs();
    if (time > lastPause) {
      bus.emit("capture.paused");
      lastPause = time;
    }
    wwProc.reset();
    vadProc.reset();
    setLevel(0);
  }
  donate.mute(audioProc.muted);
  renderDock();
};
const takes = recorder(bus,audioProc,shelf,rec => {
  $("autosaveState").textContent = rec.saved ? "Saved here" : "Tab only";
  $("autosaveState").dataset.state = rec.saved ? "saved" : "failed";
});
const review = createReview({
  shelf, esc, downloadBlob,
  onUpdate(rec, deleted = false) {
    if (last?.id === rec.id) {
      last = deleted ? null : rec;
      showSummary();
    }
    if (currentView() === "sessions") loadSessions();
  },
});

$("copyTest").onclick = async () => {
  // Reopen the same words and script in a standalone browser. Leave private
  // tags, unrelated query parameters, and recording identifiers behind.
  const url = new URL("/studio",location.origin);
  if (!isDefaultSelection(wwProc.models.map(m=>m.name)))
    url.searchParams.set("words", wwProc.models.map(m => m.name).join(","));
  if (promptProc.scriptId === "custom")
    url.searchParams.set("prompts",promptProc.prompts.map(p => p.text).join("|"));
  else if (promptProc.scriptId) url.searchParams.set("script",promptProc.scriptId);
  const text = url.href.replace(/^(.*?\?words=[^&]+)/, m => m.replaceAll("%2C",","));
  try {
    await navigator.clipboard.writeText(text);
    $("copyTest").textContent = "Link copied";
  } catch {
    $("copyAddress").hidden = false;
    $("copyAddress").value = text;
    $("copyAddress").select();
  }
};

function micErrorMessage(err) {
  if (!navigator.mediaDevices?.getUserMedia) return "No mic access here. Open in Safari or Chrome.";
  if (err?.name === "NotAllowedError" || err?.name === "SecurityError") {
    return "Mic blocked. Allow access or open this test in Safari or Chrome.";
  }
  if (err?.name === "NotFoundError" || err?.name === "OverconstrainedError") return "No microphone was found. Connect one and try again.";
  return `Microphone error: ${err?.message || err}`;
}

let startSerial = 0;

function micError(message) {
  $("micError").textContent = message;
  $("micError").hidden = false;
}

async function startSession() {
  if (sessionActive || starting || ending || loading || !wwProc?.models.length || $("review").open) return;
  if (shelf.unsaved.size >= 3) {
    micError("Storage unavailable. Download and delete a tab-only take in Sessions before recording more.");
    return;
  }
  const serial = ++startSerial;
  starting = true;
  $("micError").hidden = true;
  $("copyHelp").hidden = $("copyAddress").hidden = true;
  $("copyTest").textContent = "Copy test link";
  renderDock();
  try {
    wwProc.reset();
    vadProc.reset();
    vadProc.enabled = $("transcribeChk").checked;
    feedbackSM.reset();
    lastPause = 0;
    turn.reset();
    prepareReplies();
    await audioProc.start(stopSession);
    if (serial !== startSerial) return;
  } catch (err) {
    if (serial !== startSerial) return;
    audioProc.stop();
    micError(micErrorMessage(err));
    $("copyHelp").hidden = Boolean(navigator.mediaDevices?.getUserMedia) &&
      err.name !== "NotAllowedError" && err.name !== "SecurityError";
    starting = false;
    renderDock();
    return;
  }

  sessionActive = true;
  if (document.activeElement === $("listenBtn")) $("listenBtn").blur();
  awaitingAudio = true;
  starting = false;
  last = null;
  scriptCompleted = false;
  const take = takes.begin({
    capture:"live", pack_sha256: packDigest, release_sha256: release.sha256, transcription: vadProc.enabled,
    models: wwProc.models.map(m => ({
      name: m.name, route: m.route, threshold: m.threshold,
      originalThreshold: defaultThresholds.get(m.name), window: m.window,
    })),
    scriptId: promptProc.scriptId, participant: $("participantInput").value.trim().slice(0, 48),
  });
  donate.start(take);
  promptProc.start();
  $("summary").hidden = true;
  $("recTime").textContent = "00:00";
  $("autosaveState").textContent = "Local only";
  $("autosaveState").dataset.state = "on";
  updateCounters();
  setTranscript(idleTranscriptText(), true);
  for (const m of wwProc.models) setCardState(m.name, "waiting");
  renderTele();
  if (window.scrollY) window.scrollTo(0,0);
  timerId = setInterval(() => { $("recTime").textContent = fmtClock(audioProc.durationMs()); },250);
  if (document.hidden) stopSession("interrupted");
}

async function stopSession(reason = "stopped") {
  if (starting) {
    startSerial++;
    audioProc.stop();
    starting = false;
    renderDock();
    return;
  }
  if (!sessionActive || ending) return;
  ending = true;
  sessionActive = false;
  awaitingAudio = false;
  audioProc.stop();
  donate.seal();
  clearInterval(timerId);
  feedbackSM.nextPrompt();
  replyKeys();
  turn.reset();
  vadProc.reset();
  vadProc.enabled = false;
  $("transcribeChk").checked = false;
  scriptCompleted = promptProc.prompts.length > 0 && promptProc.index >= promptProc.prompts.length;
  setLevel(0);
  $("vuFill").style.transform = "scaleX(0)";
  for (const m of wwProc.models) setCardState(m.name, "idle");
  renderTele();
  if (drawerOpen) setDrawer(false);
  try {
    const why = scriptCompleted ? "finished" : reason;
    last = await takes.finish(why);
    await donate.finish(last,why,true);
    if (!last) return micError("No audio received. Check the microphone and try again.");
    log(`Session ended · ${fmtClock(audioProc.durationMs())} · ${last.saved ? "on device" : "in tab"}`);
    if (currentView() === "listen" && !document.hidden) review(last);
    if (currentView() === "sessions") loadSessions();
  } catch (e) {
    micError("Could not finish this take. Check Sessions for the last autosave.");
  } finally {
    ending = false;
    showSummary();
  }
}

function interruptCapture() {
  if (starting || sessionActive) stopSession("interrupted");
}
window.addEventListener("pagehide", interruptCapture);
document.addEventListener("visibilitychange", () => { if (document.hidden) interruptCapture(); });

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
        <span class="th-name wake">${esc(phrase(m.name))}</span>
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

bus.on("audio.chunk", (evt) => {
  setLevel(evt.rms);
  if (awaitingAudio && audioProc.totalSamples >= promptLeadSamples) {
    awaitingAudio = false;
    for (const [name, c] of cardRefs) {
      if (c.root.dataset.state === "waiting") setCardState(name, "listening");
    }
    renderTele();
  }
});

bus.on("detector.frame", (evt) => {
  const c = cardRefs.get(evt.model);
  if (c && !guided) c.fill.style.transform = `scaleX(${Math.min(1, Math.max(0, evt.smooth)).toFixed(3)})`;
  if (!drawerOpen) return;
  const r = thRefs.get(evt.model);
  if (r) {
    r.fill.style.transform = `scaleX(${Math.min(1, Math.max(0, evt.smooth)).toFixed(3)})`;
    r.score.textContent = evt.smooth.toFixed(2);
  }
});

bus.on("detector.activated", (evt) => {
  turn.wake();
  replyKeys();
  setCardState(evt.model, "fired");
  const c = cardRefs.get(evt.model);
  if (c && !evt.promptId && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
    c.anim = c.countdown.animate(
      [{ transform: "scaleX(1)" }, { transform: "scaleX(0)" }],
      { duration: evt.countdownMs || 8000, easing: "linear", fill: "forwards" },
    );
  }
  log(`detector.activated model=${evt.model} score=${evt.score} route=${evt.route}`);
});

bus.on("ui.expired", evt => {
  replyKeys();
  turn.reset(feedbackSM.pending.size>0);
  if (sessionActive) setCardState(evt.model, "listening");
});
bus.on("feedback.correct_rejection", evt => {
  log(`Marked quiet · ${evt.model}`, "ok");
});
bus.on("feedback.confirmed_tp", (evt) => {
  replyKeys();
  updateCounters();
  if (sessionActive) setCardState(evt.model, "tp", 1100);
  else setCardState(evt.model, "idle");
  log(`feedback.confirmed_tp model=${evt.model}`, "ok");
});

bus.on("feedback.false_positive", (evt) => {
  replyKeys();
  updateCounters();
  log(`feedback.false_positive model=${evt.model} at=${evt.anchorMs}ms`, "bad");
});

bus.on("feedback.missed", (evt) => {
  updateCounters();
  log(`feedback.missed model=${evt.model} at=${evt.anchorMs}ms`, "warn");
});

bus.on("transcript.segment", (evt) => {
  setTranscript(unquote(evt.text));
  log(`transcript.segment [${(evt.startMs / 1000).toFixed(1)}s]: "${evt.text}"`);
});

bus.on("prompt.shown", (evt) => log(`prompt.shown ${evt.index + 1}/${evt.total} kind=${evt.kind}`));
bus.on("prompt.completed", (evt) => log(`prompt.completed index=${evt.index}`));
bus.on("session.started", (evt) => log(`session.started ${evt.sessionId} models=${evt.models.map((m) => m.name).join(",")}`));
bus.on("session.ended", (evt) => log(`session.ended ${evt.sessionId} duration=${(evt.durationMs / 1000).toFixed(1)}s`));

/* ───────────────────────── Library ───────────────────────── */

const ICON_DOWNLOAD = `<svg class="i" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2.5v8m0 0l-3-3m3 3l3-3M3 13.5h10" /></svg>`;

function renderLibrary(history) {
  const byName = Object.fromEntries((CATALOG.models || []).map((m) => [m.name, m]));
  $("packList").innerHTML = (CATALOG.packs || []).map((p) => {
    const title = p.filename === DEFAULT_PACK ? "Starter pack" : unquote(p.title);
    const single = p.models.length === 1 ? byName[p.models[0]] : null;
    const metrics = [];
    if (single) {
      if (history?.runs.at(-1).sha256===release.sha256 && history.tests[single.name]) {
        const rates=timed(history.tests[single.name],history.runs.at(-1).counts[single.name]);
        metrics.push(["Six-word test · false positives",percent(rates.fpr,2)]);
        metrics.push(["Six-word test · false negatives",percent(rates.fnr,2)]);
      } else metrics.push(["Synthetic score","Not yet measured"]);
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
              <h2>${spokenHTML(title)}</h2>
              <span class="tag">${esc(p.filename)}</span>
            </div>
            <p class="pack-desc">${spokenHTML(p.description)}</p>
          </div>
          <button class="btn" type="button" data-action="test" data-file="${esc(p.filename)}" data-title="${esc(title)}">Test in Listen</button>
        </div>
        <dl class="metrics">
          ${metrics.map(([k, v, cls]) => `<div class="metric"><dt>${esc(k)}</dt><dd class="${cls || ""}">${spokenHTML(v)}</dd></div>`).join("")}
        </dl>
        <div class="pack-actions">
          <a class="btn sm ghost" href="/packs/${esc(p.filename)}" download="${esc(p.filename)}">${ICON_DOWNLOAD}.ikww</a>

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
        ${spokenHTML(phrase(m.name))}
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
  const models=CATALOG.models.filter(model=>names.has(model.name));
  const groups=models.length ? groupByPack(models) : [];
  $("builderSummary").textContent = !names.size ? "Select at least one wake word" : groups.length===1
    ? `${names.size} wake word${names.size === 1 ? "" : "s"} · one model pack`
    : `${names.size} wake words · ${groups.length} model packs · use Quick test to combine them`;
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
  const implied = PRESET_SCRIPTS[share.script]?.models || defaultWords;
  const usePreset = models.length === implied.length && models.every(m => implied.includes(m));
  if (models.length && !usePreset) sp.set("models", models.join(","));
  if (share.script === "custom") {
    const lines = sharePromptLines();
    if (lines.length) sp.set("prompts", lines.join("|"));
  } else if (share.script) {
    sp.set("script", share.script);
  }
  if (share.name.trim()) sp.set("name", share.name.trim());
  const qs = sp.toString().replace(/^(models=[^&]+)/, s => s.replaceAll("%2C", ","));
  return `${location.origin}/studio${qs ? `?${qs}` : ""}`;
}

function renderShare() {
  $("shareModels").innerHTML = (CATALOG.models || []).map((m) =>
    `<button type="button" class="chip wake" data-name="${esc(m.name)}" aria-pressed="${share.models.has(m.name)}">${esc(phrase(m.name))}</button>`,
  ).join("");

  const opts = Object.entries(PRESET_SCRIPTS).map(([id, s]) => ({
    id,
    title: s.title,
    sub: isDefaultSelection(s.models) ? "Fits your selected words" : s.models.map(phrase).join(" · "),
  }));
  opts.push({ id: "custom", title: "Custom prompts", sub: "Write your own, one per line" });
  opts.push({ id: "", title: "No script", sub: "Free listening. The tester sees the full app, not the guided view." });
  $("shareScripts").innerHTML = opts.map((o) => `
    <label class="opt">
      <input type="radio" name="shareScript" value="${esc(o.id)}" ${share.script === o.id ? "checked" : ""} />
      <span><span class="opt-title">${spokenHTML(o.title)}</span><span class="opt-sub">${spokenHTML(o.sub)}</span></span>
    </label>`).join("");

  $("customPromptsInput").value = share.prompts;
  $("shareNameInput").value = share.name;
  updateShare();
}

function updateShare() {
  $("customPromptsWrap").hidden = share.script !== "custom";
  if (share.script === "custom") {
    $("promptPreview").innerHTML = classifyPrompts(sharePromptLines()).map((p) => `
      <li><span class="kind ${isNegative(p) ? "negative" : "positive"}">${isNegative(p) ? "Do not trigger" : "Should trigger"}</span><span>${spokenHTML(displayPrompt(p.text))}</span></li>`).join("");
  }
  const url = buildShareUrl();
  $("deepLinkPreview").textContent = url;
  const custom = sharePromptLines();
  const preset = PRESET_SCRIPTS[share.script];
  const active = preset?.prompts.filter(p => share.models.has(p.expectedModel));
  const warning = !share.models.size ? "Select at least one wake word."
    : active && !active.length ? "This script covers different words. Choose another script or change your words."
    : share.script === "custom" && (!custom.length || custom.length > 40 || custom.some(s => s.length > 200))
      ? "Use 1–40 prompts, up to 200 characters each."
      : url.length > 7600 ? "Shorten this link by using fewer or shorter prompts." : "";
  $("inviteWarning").hidden = !warning;
  $("inviteWarning").textContent = warning;
  const { pathname, search } = new URL(url);
  const path = pathname + search;
  const standard = !warning && !preset?.linkOnly && (!share.script ? path === "/studio"
    : Object.hasOwn(PRESET_SCRIPTS, share.script) && path === "/studio?script=" + share.script);
  $("studioQr").hidden = !standard;
  if (standard) {
    if ($("studioQr").open) $("studioQrImage").src = "/invite/studio-" + (share.script || "free") + ".png";
    $("studioQrLink").href = "https://wakewords.iterate.com" + path;
    $("studioQrLink").textContent = $("studioQrLink").href;
  } else {
    $("studioQr").open = false;
    $("studioQrImage").removeAttribute("src");
  }
  $("nativeInvite").hidden = !navigator.share;
  $("copyDeepLinkBtn").disabled = $("nativeInvite").disabled = Boolean(warning);
  if (warning) $("previewLinkBtn").removeAttribute("href");
  else $("previewLinkBtn").href = url;
  return url;
}

/* ───────────────────────── Sessions ───────────────────────── */

let historyLoad = 0;
async function loadSessions() {
  const serial = ++historyLoad;
  const { rows, available } = await shelf.list();
  if (serial !== historyLoad) return;
  const panel = $("sessionList");
  const title = row => row.script?.startsWith("quick-") ?
    (row.models.length <= 3 ? row.models.map(m => phrase(m.name)).join(" · ") : row.models.length + " words") :
    PRESET_SCRIPTS[row.script]?.title || (row.script === "custom" ? "Custom prompts" : "Free listening");
  const warning = available ? "" : "<p>Storage unavailable. Only takes kept in this tab are shown.</p>";
  panel.innerHTML = warning + (rows.length ? rows.map(row => {
    const date = new Date(row.started).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
    const status = row.receipt ? "Shared" : row.pending ? "Unconfirmed" : row.volatile ? "Tab only"
      : row.reason === "checkpoint" ? "Recovered" : "Local only";
    const { tp, fp, fn, tn, unrated } = row.counts;
    return `<article class="take-saved">
      <div>
        <p class="take-date">${esc(date)} · ${fmtDuration(row.duration_ms)} · ${kb(row.bytes)}</p>
        <h2>${spokenHTML(title(row))}${row.participant ? " · " + esc(row.participant) : ""}</h2>
        <p>${tp} right · ${fp} wrong · ${fn} missed · ${tn} quiet · ${unrated} unrated</p>
      </div>
      <div class="take-actions"><span>${status}</span><button class="btn sm" data-id="${esc(row.id)}" type="button">Review</button></div>
    </article>`;
  }).join("") : `<div class="empty-takes">
    <h2>Your first session will appear here</h2>
    <p>Record a few words, then play them back and check what the cards heard.</p>
    <a class="btn primary" href="/">Try it</a>
  </div>`);
}

$("refreshSessionsBtn").addEventListener("click", loadSessions);
$("sessionList").addEventListener("click", e => openSaved(e.target.closest("[data-id]")?.dataset.id));
async function openSaved(id) {
  if (!id || ending || sessionActive) return;
  try {
    const rec = await shelf.get(id);
    if (currentView() === "sessions") review(rec);
  } catch {
    toast("Could not load this take. Refresh and try again.");
  }
}

function currentView() {
  const v = location.hash.replace(/^#\/?/, "");
  return guided || !VIEWS.includes(v) ? "listen" : v;
}

function route() {
  const view = currentView();
  if (view !== "listen") interruptCapture();
  if ($("review").open && !$("reviewClose").disabled) $("review").close();
  document.querySelectorAll(".view").forEach((el) => { el.hidden = el.dataset.view !== view; });
  document.querySelectorAll(".tab").forEach((el) => {
    if (el.dataset.view === view) el.setAttribute("aria-current", "page");
    else el.removeAttribute("aria-current");
  });
  document.title = view === "listen" ? "Wake words" : `${VIEW_TITLES[view]} · Wake words`;
  if (view !== "listen" && drawerOpen) setDrawer(false);
  if (view === "sessions") loadSessions();
  if (view === "share") updateShare();
  window.scrollTo(0, 0);
}

function exitGuided() {
  if (sessionActive || starting) return toast("Finish recording first");
  guided = false;
  history.replaceState(null, "", "/studio#listen");
  root.classList.remove("guided");
  renderScriptSelect();
  renderTele();
  for (const name of cardRefs.keys()) setCardState(name, restingState());
  showSummary();
}

/* ───────────────────────── Wiring ───────────────────────── */

window.addEventListener("hashchange", route);

$("listenBtn").addEventListener("click", () => (sessionActive ? stopSession() : startSession()));
$("nextPromptBtn").addEventListener("click", advancePrompt);
$("scriptSelect").addEventListener("change", (e) => onScriptChange(e.target.value));
$("transcribeChk").addEventListener("change", (e) => {
  if (e.target.checked) probeTranscription();
  vadProc.enabled = e.target.checked;
  setTranscript(idleTranscriptText(), true);
  renderDock();
});
$("participantInput").addEventListener("input", () => { if (!sessionActive) renderTele(); });

window.addEventListener("keydown", e => {
  if (e.key === "Escape" && drawerOpen && !document.querySelector("dialog[open]")) setDrawer(false);
});

window.addEventListener("beforeunload", (e) => {
  if (sessionActive || ending || shelf.unsaved.size || $("reviewClose").disabled) { e.preventDefault(); e.returnValue = ""; }
});

$("reviewAgain").addEventListener("click", () => { if (last) review(last); });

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
  const models=CATALOG.models.filter(model=>names.includes(model.name));
  if (groupByPack(models).length!==1) return location.assign(quickPath(names,"mix"));
  testInListen(() => loadModelSet(names), "Custom pack");
});
$("dlCustomBtn").addEventListener("click", async () => {
  const names = builderSelection();
  if (!names.length) return toast("Select at least one wake word");
  const models=CATALOG.models.filter(model=>names.includes(model.name));
  if (groupByPack(models).length!==1) return toast("Download each model from Open lab, or combine them in Quick test.");
  let built;
  try { built = await buildPackBytes(names); }
  catch (err) { return toast(err.message); }
  const { bytes, crc } = built;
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
  if (preset && (!isDefaultSelection(preset.models) || !share.models.size)) {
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

$("studioQr").addEventListener("toggle", e => {
  if (e.currentTarget.open) {
    updateShare();
    e.currentTarget.scrollIntoView({ block: "nearest" });
  }
});
$("nativeInvite").addEventListener("click", async () => {
  try {
    await navigator.share({ title: "Try the wake words", url: updateShare() });
  } catch (err) {
    if (err.name !== "AbortError") toast("Use Copy link to send this test.");
  }
});

async function boot() {
  $("schemaTag").textContent = `schema v${EVENT_SCHEMA_VERSION}`;

  // Deep-link parameters (?models=...&script=...&prompts=...&name=...)
  const dl = promptProc.loadFromUrlParams(location.search);
  guided = dl.prompts.length > 0;
  root.classList.toggle("guided", guided);
  if (dl.scriptId === "custom") customPrompts = dl.prompts.slice();
  if (dl.participant) $("participantInput").value = dl.participant;
  $("transcribeChk").checked = false;
  $("guidedTag").textContent = guided ? "Voice test" : "";
  loading = true;
  renderScriptSelect();
  renderTele();
  route();
  try {
    const id = sessionStorage.getItem("review-take");
    sessionStorage.removeItem("review-take");
    if (currentView() === "sessions") void openSaved(id);
  } catch { /* History is still available without session storage. */ }

  try {
    const [mod, catalog] = await Promise.all([
      window.createWakeWordModule({ locateFile: file => "/" + file + "?v=3" }),
      window.wakeCatalog,
    ]);
    release = catalog.packs.find(p => p.filename === DEFAULT_PACK && p.format === "IKWW2");
    CATALOG = {
      models: plainWords.map(name => catalog.models.find(m => m.name === name && m.format === "IKWW2")).filter(Boolean),
      packs: catalog.packs.filter(p => p.format === "IKWW2" && p.models.every(name => plainWords.includes(name))),
    };
    wwProc = new WakeWordWasmProcessor(bus, mod, () => promptProc.activePromptId);
    bus.on("audio.chunk",finishTurn);
  } catch (e) {
    $("cards").innerHTML = `<div class="cards-error">The wake-word engine could not start. Reload to try again.<br /><span class="mono">${esc(e.message)}</span></div>`;
    return;
  }

  if (dl.models?.length === 0) {
    $("cards").innerHTML = '<div class="cards-error">These words aren’t in this release. <a href="/studio">Choose a supported wake word</a>.</div>';
    return;
  }
  if (dl.unknown) toast("Some words aren’t available. Only supported words were loaded.");
  renderBuilder(dl.models);
  renderLibrary();
  // The optional summary must never hold up microphone startup.
  fetch("/packs/history.json").then(r=>r.json()).then(renderLibrary).catch(()=>{});

  try {
    const names = dl.models || defaultWords;
    if (groupByPack(names.map(name=>CATALOG.models.find(model=>model.name===name)).filter(Boolean)).length!==1) {
      $("cards").innerHTML = `<div class="cards-error">This selection uses more than one model pack. <a href="${esc(quickPath(names,"mix"))}">Open Quick test</a> to try them together.</div>`;
      return;
    }
    const routes = Object.fromEntries(CATALOG.models.map(m => [m.name, m.route_context]));
    const { bytes } = await buildPackBytes(names, routes);
    await installBundle(bytes, names, "Loaded the selected wake words.");
  } catch (e) {
    $("cards").innerHTML = `<div class="cards-error">Could not verify the pack. Reload and try again.<br>${esc(e.message)}</div>`;
    return;
  }
  loading = false;
  renderDock();

  // Preserve the active selection when sharing a script.
  share.script = promptProc.scriptId || (dl.models ? "" : "full-suite");
  share.models = new Set(wwProc.models.map(m => m.name));
  share.prompts = customPrompts.map(p => p.text).join("\n");
  share.name = "";
  renderShare();
}

boot();
