import { connectMic, micConstraints } from "./capture.js";
import { loadDetector, loadPreviousDetector } from "./detector.js";
import { RecentAudio, encodePCM, speakerId, uploadClip } from "./feedback.js";
import { conditions, testConditions } from "./conditions.js";

const $ = (id) => document.getElementById(id);
const cards = new Map();
const audio = new RecentAudio();
let speaker;
const idle = $("live-note").textContent;
const startLabel = $("mic-label").textContent;
const query = new URL(location.href).searchParams.get("test");
// Each sentence is short enough to fit in the live feedback buffer.
// A quiet result is attached to its reference word. A false alarm is
// attached to the word that fired, with the reference kept as the prompt.
const quietPrompts = [
  ["computer", "My computer froze.", "neg_mid"],
  ["ok_computer", "Okay, commuter.", "neg_conf"],
  ["iterate", "We can iterate.", "neg_mid"],
  ["ok_iterate", "Okay, generate it.", "neg_conf"],
  ["jeeves", "She leaves at six.", "neg_conf"],
  ["ok_jeeves", "Okay, cheese.", "neg_conf"],
  ["computer", "Five minutes.", "neg_conf"],
];
const requests = {
  computer: "Computer, set a timer for five minutes.",
  ok_computer: "OK, Computer, play music.",
  iterate: "Iterate, switch it off.",
  ok_iterate: "OK, Iterate, what time is it?",
  jeeves: "Jeeves, turn on the lights.",
  ok_jeeves: "OK, Jeeves, wake me in ten minutes.",
};
let quiet = query === "quiet", commands = query === "commands";
let guide = quiet || commands || query === "1";
$("compare").checked = guide && new URL(location.href).searchParams.get("compare") === "1";
let previous, previousEngine;
let currentWakes = [], previousWakes = [];
const targetWord = () => !guide ? undefined : quiet ? quietPrompts[step]?.[0] : starter.models[step];
const promptCount = () => quiet ? quietPrompts.length : starter.models.length;
let starter, mainEngine, optionalEngines;
let capture, stream, ctx, session = 0, running = false;
let step = 0, saved = 0, uploading = false;
let right = 0, misses = 0, falseWakes = 0;
let responses = [], extraWakes = 0, resultsText = "";
let ratingsCard;
let heard, missed, pending, dismissTimer, noteTimer, lastSignal;
let active = [];

function note(message, duration = 0) {
  clearTimeout(noteTimer);
  $("notice").textContent = message;
  if (duration) noteTimer = setTimeout(() => { $("notice").textContent = ""; }, duration);
}

function el(tag, className, text = "") {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

const settings = Object.entries(conditions).map(([key, [title, choices]]) => {
  const label = el("label", "", title);
  const input = el("select", "");
  input.id = "test-" + key;
  input.autocomplete = "off";
  input.add(new Option("Leave blank", ""));
  for (const [value, text] of Object.entries(choices)) input.add(new Option(text, value));
  label.append(input);
  $("conditions").append(label);
  return { key, input };
});

function clearSettings() {
  $("conditions").open = false;
  $("conditions").hidden = true;
  for (const { input } of settings) input.value = "";
}

function makeCard(model) {
  const included = starter.models.includes(model.name);
  const title = (model.title || model.name.replaceAll("_", " ")).split(" (")[0];
  const card = el("a", "word-card");
  card.dataset.word = model.name;
  card.href = "/c/" + encodeURIComponent(model.name);
  const meta = el("div", "word-meta");
  const hits = el("span", "hits");
  const status = el("span", "acc", included ? "Ready" : "Optional");
  meta.append(el("span", "dot"), status, el("span", "heard", "Heard"), hits);
  const bar = el("div", "bar");
  const fill = el("div", "bar-fill");
  bar.append(fill);
  card.append(el("div", "word-name", title), meta, bar);
  $(included ? "word-grid" : "extra-grid").append(card);
  cards.set(model.name, { card, hits, title, status, bar, fill, included, count: 0, model, timer: 0 });
}

function guideLabel() {
  $("compare-options").hidden = running || !guide;
  $("guide-toggle").setAttribute("aria-pressed", String(guide));
  $("guide-toggle").textContent = guide ? "Switch to free listening" : "Test all six in order";
  if (!running) $("live-note").textContent = quiet ? "Seven checks. Sharing clips is optional." :
    guide ? "Six prompts. Sharing clips is optional." : idle;
  $("intro").textContent = quiet ? "Read short sentences that should stay quiet, then report what happened." :
    commands ? "Try six short commands. Listen for a wake at the start. No actions will run." :
    "Pause for a second, then say a phrase on its own or before a command.";
}

function restartGuide() {
  step = right = misses = falseWakes = extraWakes = 0;
  currentWakes = [];
  previousWakes = [];
  responses = [];
  resultsText = "";
  ratingsCard = null;
  $("submit-summary").hidden = true;
  $("results").hidden = true;
  $("results").open = false;
  $("results-list").replaceChildren();
}

function describeWakes(wakes) {
  if (!wakes.length) return "Quiet";
  return wakes.slice(0, 4).map((w) => cards.get(w).title).join(" → ") + (wakes.length > 4 ? " …" : "");
}

function advance(label, word, shared = false) {
  const target = targetWord();
  if (!target) return;
  const prompt = quiet ? quietPrompts[step][1] : commands ? requests[target] : cards.get(target).title;
  const outcome = { tp: "Correct", tn: "Stayed quiet", fn: "Missed", fp: "False wake", skip: "Skipped" }[label];
  const pass = label === "tp" || label === "tn";
  if (pass) ++right;
  else if (label === "fn") ++misses;
  else if (label === "fp") ++falseWakes;
  const comparison = previous && label !== "skip" ? [
    "Current · " + describeWakes(currentWakes),
    "Previous · " + describeWakes(previousWakes) + (target === "ok_computer" && !quiet ? " (no model for this phrase)" : ""),
  ] : [];
  if (label === "fp" && !previous) comparison.push("Heard “" + cards.get(word).title + "”");
  const rating = !shared && label !== "skip" && starter.models.includes(word) ? { step, word, label } : null;
  responses.push({ prompt, outcome, pass, comparison, rating });
  currentWakes = [];
  previousWakes = [];
  ++step;
  if (step < promptCount()) return;

  // Keep the finished scorecard on screen after stopping the mic. No IDs,
  // audio or time stamps belong in a result someone may choose to copy.
  const heading = quiet ? "False wake checks" : commands ? "Commands" : "Wake words";
  const footer = "Pack " + starter.sha256.slice(0, 10) +
    (previous ? " · Previous " + previous.sha256.slice(0, 10) : "") +
    (extraWakes ? " · " + extraWakes + " additional incorrect " + (extraWakes === 1 ? "wake" : "wakes") : "");
  resultsText = [heading, ...responses.flatMap((r) => [r.prompt + " — " + r.outcome, ...r.comparison]), footer].join("\n");
  for (const r of responses) {
    const li = el("li", r.pass ? "pass" : "");
    const line = el("span", "", r.prompt);
    for (const detail of r.comparison) line.append(el("small", "comparison", detail));
    li.append(line, el("span", "", r.outcome));
    $("results-list").append(li);
  }
  $("results-detail").textContent = footer;
  const answers = responses.flatMap((r) => r.rating ? [r.rating] : []);
  if (answers.length) {
    ratingsCard = {
      mode: quiet ? "quiet" : commands ? "commands" : "words",
      answers,
    };
    $("submit-summary").hidden = false;
    $("send-ratings").disabled = false;
    $("send-ratings").textContent = "Send ratings without audio";
    $("send-summary").textContent = "Contribute " + answers.length +
      (answers.length === 1 ? " unsent rating" : " unsent ratings") +
      " to Community feedback. Sends prompt numbers, phrases, outcomes, test type, pack and a random test ID. No voice, browser ID or comparison results.";
  }
  $("results").hidden = false;
}

$("send-ratings").onclick = async () => {
  const card = ratingsCard;
  const button = $("send-ratings");
  if (!card || button.disabled) return;
  button.disabled = true;
  button.textContent = "Sending ratings…";
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  try {
    card.test_id ??= crypto.randomUUID();
    const response = await fetch("/api/ratings/" + starter.sha256, {
      method: "POST", credentials: "omit", referrerPolicy: "no-referrer",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(card), signal: controller.signal,
    });
    if (!response.ok) throw new Error();
    const saved = await response.json();
    if (!saved.ok || saved.count !== card.answers.length) throw new Error();
    if (card !== ratingsCard) return;
    ratingsCard = null;
    button.textContent = "Ratings sent";
    $("send-summary").textContent = "Thanks. Your ratings were saved without audio.";
    if ($("community").open) void community();
  } catch {
    if (card !== ratingsCard) return;
    button.textContent = "Retry without audio";
    $("send-summary").textContent = "Couldn’t confirm your ratings. Retrying sends the same test once.";
    button.disabled = false;
  } finally {
    clearTimeout(timeout);
  }
};

$("copy-results").onclick = async () => {
  try {
    await navigator.clipboard.writeText(resultsText);
    note("Results copied without audio.", 2600);
  } catch {
    note("To copy the results, select the text in the list.");
  }
};

function resetChoice() {
  clearTimeout(dismissTimer);
  heard = missed = null;
  $("choices").replaceChildren();
}

function clearFeedback() {
  resetChoice();
  audio.clear();
  lastSignal = 0;
}

function render() {
  guideLabel();
  $("guide-toggle").disabled = uploading || Boolean(pending);
  $("contribute").disabled = uploading || Boolean(pending);
  $("deck").hidden = !running;
  if (!running) return;
  const target = targetWord();
  const done = guide && !target;
  const check = quiet && !done;
  $("step").textContent = guide ? (done ? step + " / " + promptCount() + " · Complete" :
    (check ? "False wake check " : commands ? "Command " : "Phrase ") + (step+1) + " / " + promptCount()) : "Free listening";
  $("extra-test").hidden = !done || Boolean(heard || missed || pending);
  $("test-next").textContent = quiet ? "Try all six wake words" : "Check for false wakes";
  $("test-commands").textContent = commands ? "Try just the words" : "Try commands";
  $("judge").hidden = !(heard || check) || Boolean(missed || pending);
  $("correct").hidden = Boolean(check && heard);
  $("correct").textContent = check ? "It stayed quiet" : "Correct";
  $("incorrect").hidden = check && !heard;
  $("incorrect").textContent = check ? "Report false wake" : "Incorrect";
  $("retry-row").hidden = !pending || uploading;
  $("choices").hidden = !missed || Boolean(pending);
  $("skip").hidden = !(guide || heard || missed) || Boolean(pending);
  $("skip").textContent = missed ? "Cancel" : heard && target ? "Skip feedback" : heard ? "Dismiss" : done ? "Repeat" : "Skip";
  $("missed").hidden = Boolean(check || missed || pending);
  $("missed").textContent = "Missed a word?";
  const sharing = $("contribute").checked;
  $("conditions").hidden = !sharing;
  for (const { input } of settings) input.disabled = Boolean(pending);
  $("feedback-note").textContent = sharing ?
    "Each rating sends up to 2.5 seconds of audio and a random browser ID to iterate. Skip sends nothing." :
    "Ratings stay on this device. Sharing sends up to 2.5 seconds of audio per rating and a random browser ID to iterate.";
  let cue, hint;
  if (pending) {
    cue = uploading ? "Sending feedback…" : "Clip hasn’t been saved";
    hint = uploading ? "Waiting for confirmation." : "Check your connection, then retry or discard this clip.";
  } else if (missed) {
    cue = "Which word did you say?";
    hint = sharing ? "Tap a word to send the last clip as a miss." : "Tap the word you meant to wake it with.";
  } else if (check) {
    cue = "Say “" + quietPrompts[step][1] + "”";
    hint = heard ? "It heard “" + cards.get(heard.word).title + "”. Report it if you read the sentence." :
      "This should not wake it. Read the sentence once, then rate the result.";
  } else if (commands && target) {
    // Leave the request visible while the speaker finishes reading it.
    cue = "Say “" + requests[target] + "”";
    hint = heard ? "Heard “" + cards.get(heard.word).title + "”. Did it wake at the start of the command?" :
      "Pause for a second, then read it in one go. It should wake at the start. No command will run.";
  } else if (heard) {
    cue = "Heard “" + cards.get(heard.word).title + "”";
    hint = "Did you mean to wake it with that phrase?";
  } else if (target) {
    cue = "Say “" + cards.get(target).title + "”";
    hint = "Pause for a second, then say it once. If nothing happens, tap Missed a word.";
  } else if (done) {
    cue = "Test complete";
    const errors = falseWakes + (falseWakes === 1 ? " false wake · " : " false wakes · ");
    hint = (quiet ? right + " stayed quiet · " + errors :
      right + " correct · " + misses + " missed · " + (falseWakes ? errors : "")) +
      (step - right - misses - falseWakes) + " skipped. " +
      (ratingsCard ? "Open Review this test to send ratings without audio." : "Open Review this test for your results.");
  } else {
    cue = "Say a wake word";
    hint = "Try “Computer, set a timer for five minutes.”";
  }
  if (heard && !missed && !check && !pending && target) {
    if (heard.count > 1 && commands) {
      hint = "Heard " + heard.count + " wakes. The last was “" + cards.get(heard.word).title +
        "”. Mark it Incorrect if it came during the command.";
    } else if (heard.word !== target) {
      hint = (commands ? "Heard “" + cards.get(heard.word).title + "”. " : "") +
        "If you said “" + cards.get(target).title + "”, tap Missed a word. For an accidental wake, tap Incorrect.";
    }
  }
  $("cue").textContent = cue;
  $("hint").textContent = hint;
  $("deck").classList.toggle("listening", Boolean(heard && !check && !missed && !pending));
}

function scoreRating(word, label, shared = false) {
  if (!targetWord()) return;
  // An incorrect wake anywhere in a command is the outcome for that prompt.
  // In word practice an accidental wake leaves the target available to retry.
  if (quiet || (commands && label === "fp") || (word === targetWord() && label !== "fp")) advance(label, word, shared);
  else if (label === "fp") ++extraWakes;
}

async function send(item) {
  if (uploading || !item || item !== pending) return;
  uploading = true;
  render();
  try {
    await uploadClip(item.word, item.record);
    if (item !== pending) return;
    saved++;
    $("saved-count").textContent = saved + (saved === 1 ? " clip saved" : " clips saved");
    note("Saved · " + cards.get(item.word).title + " · " + ({ tp: "Correct", fp: "Incorrect", fn: "Missed", tn: "Stayed quiet" })[item.record.label], 2600);
    scoreRating(item.word, item.record.label, true);
    pending = null;
    clearFeedback();
  } catch {
    if (item === pending) note("Upload failed. Your clip is still in this tab.");
  } finally {
    if (item.session === session) {
      uploading = false;
      render();
    }
  }
}

function audible(pcm) {
  return pcm.length >= 3200 && pcm.some((v) => Math.abs(v) > 4);
}

function submit(word, label, pcm) {
  if (!running || pending || !pcm) return;
  if (!audible(pcm)) {
    note("No sound in that clip. Try speaking again.", 3500);
    return;
  }
  const info = cards.get(word);
  if (!$("contribute").checked) {
    scoreRating(word, label);
    clearFeedback();
    note("Rated on this device. No clip sent.", 2000);
    render();
    return;
  }
  const activation = label === "fn" ? null : heard;
  const check = quiet && quietPrompts[step];
  const request = commands && targetWord() === word && label !== "fp" && requests[word];
  pending = {
    word, session,
    record: {
      client_id: crypto.randomUUID(),
      pcm16_b64: encodePCM(pcm),
      label, is_pos: label === "tp" || label === "fn", word_end_ms: -1,
      // An accidental wake says nothing about which words were actually spoken.
      text: check ? check[1] : label === "fp" ? "" : request || info.title,
      category: check ? check[2] : label === "fp" ? "neg" : request ? "pos_cmd" : "pos_solo",
      speaker_id: speaker ??= speakerId(),
      pack_sha256: info.sha256,
      conditions: testConditions(Object.fromEntries(settings.map(({ key, input }) => [key, input.value])), word),
      prompt: targetWord(),
      detected_word: heard?.word,
      activation_ms: activation ? Math.round(pcm.length / 16 - (activation.tail === 15 ? 300 : 0)) : null,
      score: activation?.score, guided: guide, sample_rate: 16000,
    },
  };
  resetChoice();
  note("");
  void send(pending);
}

$("contribute").onchange = () => {
  if ($("contribute").checked) {
    // The old ring and any waiting decision predate the speaker's choice.
    const repeat = heard || missed || audio.lastSpeech;
    clearFeedback();
    currentWakes = [];
    previousWakes = [];
    note(repeat ? "Sharing starts now. Say the prompt again before rating." : "", 5000);
  } else {
    clearSettings();
    note("");
  }
  render();
};
$("correct").onclick = () => {
  if (quiet && targetWord()) {
    if (heard) return;
    if (!audio.lastSpeech || audio.frames - audio.lastSpeech > 400) {
      $("hint").textContent = "Say the sentence first, then tap It stayed quiet.";
      return;
    }
    submit(targetWord(), "tn", audio.recent());
  } else if (heard) submit(heard.word, "tp", heard.pcm);
};
$("incorrect").onclick = () => { if (heard) submit(heard.word, "fp", heard.pcm); };
$("retry").onclick = () => { note(""); void send(pending); };
$("discard").onclick = () => { pending = null; clearFeedback(); note("Clip discarded.", 2000); render(); };
$("missed").onclick = () => {
  if (pending || missed) return;
  // Freeze before presenting the choices. Reading the list cannot move the clip.
  const clip = heard?.pcm || audio.recent();
  if (!audible(clip)) {
    $("hint").textContent = "No new audio yet. Say the phrase, then tap Missed a word.";
    return;
  }
  missed = clip;
  clearTimeout(dismissTimer);
  const choices = $("choices");
  choices.replaceChildren();
  for (const word of active) {
    const btn = el("button", "btn", cards.get(word).title);
    btn.dataset.missed = word;
    btn.type = "button";
    btn.onclick = () => submit(word, "fn", missed);
    choices.append(btn);
  }
  render();
};
$("skip").onclick = () => {
  if (!missed && guide) {
    if (step < promptCount()) advance("skip");
    else if (!heard) restartGuide();
  }
  clearFeedback();
  render();
};
function changeTest(mode) {
  guide = mode !== "free";
  quiet = mode === "quiet";
  commands = mode === "commands";
  restartGuide();
  clearFeedback();
  render();
}
$("guide-toggle").onclick = () => changeTest(guide ? "free" : "words");
$("test-next").onclick = () => changeTest(quiet ? "words" : "quiet");
$("test-commands").onclick = () => changeTest(commands ? "words" : "commands");
function invitation() {
  const mode = quiet ? "quiet" : commands ? "commands" : "1";
  const compare = guide && $("compare").checked;
  return {
    path: "/?test=" + mode + (compare ? "&compare=1" : ""),
    code: "/invite/" + mode + (compare ? "-compare" : "") + ".png",
    title: (quiet ? "Check for false wakes" : commands ? "Try six commands" : "Try six wake words") +
      (compare ? " · Compare versions" : ""),
  };
}
$("show-code").onclick = () => {
  const { path, code, title } = invitation();
  $("invite-link").href = "https://wakewords.iterate.com" + path;
  $("invite-mode").textContent = title;
  $("invite-code").src = code;
  $("invite").showModal();
};
$("share").onclick = async () => {
  const invite = invitation();
  const url = location.origin + invite.path;
  try {
    if (navigator.share) await navigator.share({ title: invite.title, url });
    else {
      await navigator.clipboard.writeText(url);
      note("Test link copied.", 2600);
    }
  } catch (err) {
    if (err.name !== "AbortError") note("Share this link · " + url);
  }
};

function activate(word, score) {
  const c = cards.get(word);
  c.hits.textContent = String(++c.count) + "×";
  c.card.classList.add("hit");
  clearTimeout(c.timer);
  c.timer = setTimeout(() => c.card.classList.remove("hit"), 1000);
  if (missed || pending) return;
  clearTimeout(dismissTimer);
  heard = { word, score, pcm: audio.snapshot(), tail: 0, count: (heard?.count || 0) + 1 };
  if (!(quiet && targetWord())) dismissTimer = setTimeout(() => { resetChoice(); render(); }, 9500);
  render();
}

function listen(frame, engines) {
  const level = audio.push(frame, commands && Boolean(targetWord()));
  if (level > .0025) lastSignal = audio.frames;
  if (audio.frames % 3 === 0) {
    $("level").style.transform = "scaleX(" + Math.min(1, Math.sqrt(level * 9)) + ")";
    const status = audio.clipping ? "Too loud. Move back a little." :
      audio.frames - lastSignal > 240 ? "Very quiet. Check your mic." : "Listening for " + active.length + " words";
    if ($("live-note").textContent !== status) $("live-note").textContent = status;
  }
  // Retain consonants and a small amount of speech following a detection.
  if (heard && !missed && heard.tail < 15) {
    ++heard.tail;
    if (heard.tail === 15) heard.pcm = audio.snapshot();
  }
  // Both versions get the same continuous frames, even when ratings are
  // pending. Compare only within each prompt. No legacy events are uploaded.
  const compareNow = previous && targetWord() && !pending && !missed;
  if (previous) {
    previous.feed(frame);
    if (compareNow && previousWakes.length < 5) {
      previous.names.forEach((word, i) => { if (previous.triggered(i)) previousWakes.push(word); });
    }
  }
  for (const engine of engines) {
    engine.feed(frame);
    engine.names.forEach((word, i) => {
      const score = engine.smooth(i);
      const fill = cards.get(word).fill;
      const width = Math.round(score*100) + "%";
      if (fill.style.width !== width) fill.style.width = width;
      if (engine.triggered(i)) {
        if (compareNow && engine === mainEngine && currentWakes.length < 5) currentWakes.push(word);
        activate(word, score);
      }
    });
  }
}

function stop() {
  ++session;
  $("contribute").checked = false;
  clearSettings();
  running = uploading = false;
  // The module stays loaded across sessions. Drop its audio and history
  // at stop time, including when the page goes into the back/forward cache.
  mainEngine?.reset();
  previous?.reset();
  for (const engine of optionalEngines || []) engine.reset();
  previous = null;
  $("compare").disabled = false;
  capture?.disconnect();
  capture = null;
  if (stream) stream.getTracks().forEach((track) => track.stop());
  stream = null;
  if (ctx) ctx.close().catch(() => {});
  ctx = null;
  pending = null;
  clearFeedback();
  document.body.classList.remove("listening");
  $("live").classList.remove("on");
  $("mic-label").textContent = startLabel;
  $("mic-btn").disabled = !starter;
  $("include-extras").disabled = false;
  $("level").style.transform = "scaleX(0)";
  cards.forEach((c) => {
    c.fill.style.width = "0%";
    c.card.classList.remove("hit", "active");
    c.bar.classList.remove("show");
    c.status.textContent = c.included ? "Ready" : "Optional";
  });
  render();
}

async function start() {
  const id = ++session;
  $("mic-label").textContent = "Getting ready…";
  $("mic-btn").disabled = $("include-extras").disabled = true;
  $("compare").disabled = true;
  $("guide-toggle").disabled = true;
  note("");
  try {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error("Open this link in Safari or Chrome to use the microphone.");
    // Both calls start directly in the tap handler for mobile browser permission policies.
    ctx = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: "interactive" });
    const local = ctx;
    const resume = ctx.resume();
    const permission = navigator.mediaDevices.getUserMedia(micConstraints).then((source) => {
      if (id !== session) { source.getTracks().forEach((t) => t.stop()); return; }
      stream = source;
    });
    const loadMain = mainEngine || loadDetector("/packs/iterate-pack.ikww", starter.models, starter.sha256);
    const useExtra = $("include-extras").checked;
    const loadOther = useExtra && !optionalEngines ? Promise.all([...cards.values()].filter((c) => !c.included)
      .map(({ model }) => loadDetector("/packs/" + encodeURIComponent(model.name) + ".ikww", [model.name]))) : optionalEngines;
    const compare = guide && $("compare").checked;
    const reference = compare ? previousEngine || loadPreviousDetector().catch(() => null) : null;
    const [, , engine, other, old] = await Promise.all([resume, permission, loadMain, loadOther, reference]);
    if (id !== session) return;
    mainEngine = engine;
    previous = old;
    if (old) {
      previousEngine = old;
      previous.reset();
    } else if (compare) {
      note("The previous version couldn’t load. Testing the current pack only.");
    }
    optionalEngines = other;
    const engines = useExtra ? [engine, ...other] : [engine];
    active = engines.flatMap((e) => e.names);
    for (const e of engines) e.reset();
    for (const word of active) {
      const c = cards.get(word);
      c.sha256 = engines.find((e) => e.names.includes(word)).sha256;
      c.count = 0;
      c.hits.textContent = "";
      c.card.classList.add("active");
      c.bar.classList.add("show");
      c.status.textContent = "Listening";
    }
    const interrupted = () => {
      if (id !== session) return;
      stop();
      note("Microphone interrupted. Tap Try live to restart.");
    };
    stream.getTracks().forEach((track) => track.addEventListener("ended", interrupted, { once: true }));
    const node = await connectMic(local, stream, (frame) => {
      if (id === session && running) listen(frame, engines);
    }, 320, interrupted);
    if (id !== session) { node.disconnect(); return; }
    capture = node;
    local.onstatechange = () => {
      if (local.state === "interrupted" || local.state === "suspended") interrupted();
    };
    restartGuide();
    lastSignal = 0;
    running = true;
    document.body.classList.add("listening");
    $("live").classList.add("on");
    $("mic-label").textContent = "Stop listening";
    $("live-note").textContent = "Listening for " + active.length + " words";
    render();
  } catch (err) {
    if (id !== session) return;
    stop();
    note(err.name === "NotAllowedError" ? "Allow microphone access in site settings, then tap Try live again." :
      "Couldn’t start listening. " + err.message);
  } finally {
    if (id === session) $("mic-btn").disabled = false;
  }
}

$("mic-btn").onclick = () => { if (running) stop(); else void start(); };
window.addEventListener("pagehide", stop);
document.addEventListener("visibilitychange", () => {
  if (document.hidden && ctx) {
    stop();
    note("Listening stopped while this tab was away.");
  }
});

// Fetch aggregate counts only on demand. Never mix packs or treat missing
// responses as zero reports. Guided and free listening share the same pack.
async function community() {
  const refresh = $("ratings-refresh");
  if (!starter || refresh.disabled || !$("community").open) return;
  refresh.disabled = true;
  $("ratings-status").textContent = "Loading ratings…";
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);
  try {
    const votes = await fetch("/api/ratings/" + starter.sha256, { cache: "no-store", signal: controller.signal });
    if (!votes.ok) throw new Error();
    const totals = await votes.json();
    if (totals.pack_sha256 !== starter.sha256 || !totals.by_word || !Number.isSafeInteger(totals.ratings)) throw new Error();
    const rows = await Promise.all(starter.models.map(async (word) => {
      const response = await fetch("/api/models/" + encodeURIComponent(word) + "/checkpoints",
        { cache: "no-store", signal: controller.signal });
      if (!response.ok) throw new Error();
      const { clip_stats } = await response.json();
      const counts = clip_stats.feedback_by_pack[starter.sha256];
      const row = el("tr", "");
      const label = el("th", "");
      label.scope = "row";
      const link = el("a", "", cards.get(word).title);
      link.href = cards.get(word).card.href;
      label.append(link);
      row.append(label);
      for (const field of ["correct", "missed", "incorrect", "quiet"]) {
        row.append(el("td", "", String((counts?.[field] ?? 0) + (totals.by_word[word]?.[field] ?? 0))));
      }
      return { row, limited: clip_stats.at_list_limit };
    }));
    $("ratings-body").replaceChildren(...rows.map((r) => r.row));
    $("ratings").hidden = false;
    $("ratings-status").textContent = "Pack " + starter.sha256.slice(0, 10) +
      " · " + totals.ratings + (totals.ratings === 1 ? " rating" : " ratings") + " without audio included." +
      (rows.some((r) => r.limited) || totals.at_list_limit ? " Up to 1,000 tests and 1,000 clips per phrase." : "");
  } catch {
    controller.abort();
    $("ratings").hidden = true;
    $("ratings-status").textContent = "Couldn’t load all six phrases. Try refreshing the feedback.";
  } finally {
    clearTimeout(timeout);
    refresh.disabled = false;
  }
}
$("community").ontoggle = community;
$("ratings-refresh").onclick = community;

$("create-form").onsubmit = (event) => {
  event.preventDefault();
  const raw = $("word-input").value.trim();
  const slug = raw.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 23);
  if (slug.length < 2) return;
  const invite = location.origin + "/c/" + encodeURIComponent(slug) + "/join";
  navigator.clipboard?.writeText(invite).catch(() => {});
  location.href = "/c/" + encodeURIComponent(slug) + "?created=1";
};

guideLabel();
fetch("/packs/index.json", { cache: "no-cache" }).then((res) => res.json()).then((idx) => {
  starter = idx.packs.find((p) => p.id === "iterate-pack");
  if (!starter?.models.length) throw new Error("Missing starter pack");
  for (const model of idx.models) makeCard(model);
  if (starter.models.some((word) => !cards.has(word))) throw new Error("Incomplete catalog");
  $("word-count").textContent = starter.models.length;
  $("community").hidden = false;
  $("mic-btn").disabled = false;
}).catch(() => {
  starter = null;
  note("Couldn’t load wake words. Refresh this page to try again.");
});
