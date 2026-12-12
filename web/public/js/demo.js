import { listener, soundSwitch } from "./character.js";
import { compareSessions, report } from "./activity.js";
import { connectMic, prepareMic, micConstraints, promptLeadSamples } from "./capture.js";
import { allModels, displayName, selection, quickPath, testLink } from "./links.js";
import { loadDetector, loadPreviousDetector, loadSelection } from "./detector.js";
import { RecentAudio, encodePCM, speakerId, uploadClip } from "./feedback.js";
import { clipConsent, conditions, testConditions } from "./conditions.js";

const $ = (id) => document.getElementById(id);
const cards = new Map();
const audio = new RecentAudio();
let speaker;
const face = listener($("face"));
const sounds = soundSwitch($("sound"));
const startLabel = $("mic-label").textContent;
const args = new URLSearchParams(location.search);
const query = args.get("test");
const requested = selection(args);
const words = requested.models || allModels;
const subset = words.length !== allModels.length;
const variant = subset ? "subset" : "default";
const canCompare = words.some(w => w !== "ok_computer");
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
].filter(([word]) => words.includes(word));
const requests = {
  computer: "Computer, set a timer for five minutes.",
  ok_computer: "OK, Computer, play music.",
  iterate: "Iterate, switch it off.",
  ok_iterate: "OK, Iterate, what time is it?",
  jeeves: "Jeeves, turn on the lights.",
  ok_jeeves: "OK, Jeeves, wake me in ten minutes.",
};
let quiet = query === "quiet", commands = query === "commands";
let guide = query !== "free";
$("compare").checked = guide && canCompare && args.get("compare") === "1";
let previous, previousEngine;
let currentWakes = [], previousWakes = [];
const targetWord = () => !guide ? undefined : quiet ? quietPrompts[step]?.[0] : words[step];
const promptCount = () => quiet ? quietPrompts.length : words.length;
let starter, mainEngine, optionalEngines;
let capture, stream, ctx, session = 0, running = false, starting = false;
let round, tally;
let leadRemaining = 0;
let step = 0, saved = 0, uploading = false;
let right = 0, misses = 0, falseWakes = 0;
let responses = [], extraWakes = 0, resultsText = "";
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
  $("compare-options").hidden = Boolean(resultsText) || running || !guide || !canCompare;
  $("guide-toggle").setAttribute("aria-pressed", String(guide));
  $("guide-toggle").textContent = guide ? "Switch to free listening" : subset ? "Test in order" : "Test all six in order";
  if (running) return;
  const first = words[0] ? displayName(words[0]) : "";
  const n = promptCount();
  const title = document.querySelector(".intro h1");
  title.textContent = !first ? "Choose a wake word" : quiet ? "Can you fool me?" : "Can you wake me up?";
  const intro = $("intro");
  const name = word => el("strong","","“" + displayName(word) + "”");
  // Put the actual invitation on screen before the permission prompt.
  // A longer list would crowd out the start button on a short phone.
  const names = () => {
    intro.append(name(words[0]));
    if (words.length === 2) intro.append(" and ", name(words[1]));
  };
  intro.replaceChildren();
  if (!first) {
    intro.textContent = "This link doesn’t match an available word.";
  } else if (quiet || commands) {
    if (words.length <= 2) {
      names();
      intro.append(document.createElement("br"));
    }
    if (quiet) intro.append("Read " + (n === 1 ? "a line" : n + " lines") + ". I should stay quiet.");
    else if (n <= 2) intro.append(n === 1 ? "Read one practice command." : "Read two practice commands.");
    else intro.append(n + " practice commands. First up, ",name(words[0]),".");
  } else {
    intro.append(guide && n > 2 ? n + " words. Start with " : "Try ");
    names();
    intro.append(".");
  }
  if (first && guide && $("compare").checked) intro.append(" Compare old and new.");
  if (subset) $("studio-link").href = $("menu-record").href =
    testLink(words, guide && !quiet ? commands ? "commands" : "words" : "");
  $("show-code").hidden = subset || !guide;
  $("mic-label").textContent = guide ? startLabel : "Start listening";
}

function privacy() {
  const sharing = $("contribute").checked;
  $("conditions").hidden = !sharing;
  $("voice-state").textContent = sharing ? "Sharing clips" : "Audio stays here";
  $("privacy").classList.toggle("active",sharing);
  $("feedback-note").textContent = sharing ?
    "Sharing is on until the test ends. Skip never sends a clip." :
    "Audio stays here until you opt in. Ratings are always public.";
  $("contribute").disabled = uploading || Boolean(pending);
  $("audio-open").disabled = $("contribute").disabled;
  for (const { input } of settings) input.disabled = Boolean(pending);
}

function showDialog(id) {
  $(id).showModal();
  $(id).scrollTop = 0;
}
$("audio-open").onclick = () => showDialog("audio-panel");
$("more-open").onclick = () => showDialog("more");
$("compare").onchange = guideLabel;
for (const panel of document.querySelectorAll("dialog")) {
  panel.onclick = event => {
    if (event.target !== panel) return;
    const r = panel.getBoundingClientRect();
    if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) panel.close();
  };
}


function restartGuide() {
  round = crypto.randomUUID();
  tally = { tp:0, tn:0, fp:0, fn:0 };
  step = right = misses = falseWakes = extraWakes = 0;
  currentWakes = [];
  previousWakes = [];
  responses = [];
  resultsText = "";
  $("results").hidden = true;
  $("results").open = false;
  $("peer-result").marker = null;
  $("peer-result").textContent = "";
  $("results-list").replaceChildren();
}

function describeWakes(wakes) {
  if (!wakes.length) return "Quiet";
  return wakes.slice(0, 4).map((w) => cards.get(w).title).join(" → ") + (wakes.length > 4 ? " …" : "");
}

function advance(label, word) {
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
  responses.push({ prompt, outcome, pass, comparison, label });
  currentWakes = [];
  previousWakes = [];
  ++step;
  if (step < promptCount()) return;

  // Keep the finished scorecard on screen after stopping the mic. No IDs,
  // audio or time stamps belong in a result someone may choose to copy.
  const heading = quiet ? "False wake checks" : commands ? "Commands" : "Wake words";
  const footer = "Pack " + mainEngine.sha256.slice(0, 10) +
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
  void compareSessions($("peer-result"), starter.sha256, round, {
    source: "quick", variant, mode: quiet ? "quiet" : commands ? "commands" : "words",
  }, words, tally, { showOwn:false });
}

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
  privacy();
  const completed = guide && Boolean(resultsText) && !pending && !uploading;
  if (running && resultsText && pending) {
    // The final clip is frozen. A slow or failed upload must not extend capture.
    disconnectMic();
    $("mic-label").textContent = "Finish";
    $("live-note").textContent = "";
  }
  // Once the last response has settled there is no reason to leave a
  // microphone open on a scorecard or while the native share sheet is up.
  if (running && completed) {
    stop();
    if (right || misses || falseWakes || extraWakes) sounds.finish();
    return;
  }
  const target = targetWord();
  const check = quiet && Boolean(target);
  const showDeck = (running && !leadRemaining) || completed;
  document.body.classList.toggle("finished",completed);
  $("welcome").hidden = running || completed;
  $("share").hidden = completed;
  $("controls").hidden = running || starting;
  $("privacy").hidden = starting;
  $("deck").hidden = !showDeck;
  $("done-panel").hidden = $("extra-test").hidden = $("stats-after").hidden = !completed;
  $("results").hidden = !completed;
  $("guide-toggle").disabled = running || starting;
  $("step").hidden = !showDeck;
  $("progress").hidden = !showDeck || !guide || promptCount() < 2 || promptCount() > 10;
  if (!showDeck) {
    face.pose(running ? "wait" : "sleep");
    return;
  }
  const size = promptCount();
  if (!$("progress").hidden) {
    const pieces = Array.from({ length:size }, (_,i) => el("i",responses[i]?.label || (i === step ? "now" : "")));
    $("progress").replaceChildren(...pieces);
  }
  const sharing = $("contribute").checked;
  const label = check ? "False wake check" : commands ? "Command" : "Phrase";
  $("step").textContent = completed ? "Complete · Mic off" :
    pending ? (resultsText ? "Voice clip · Mic off" : "Voice clip") : !guide ? "Listening" : label + " " + (step + 1) + " / " + size;
  $("test-next").textContent = quiet ? "Try names" : "Check false wakes";
  $("test-commands").textContent = commands ? "Try names" : "Try commands";
  $("judge").hidden = completed || !(heard || check) || Boolean(missed || pending);
  $("correct").hidden = Boolean(check && heard);
  $("correct").textContent = check ? "It stayed quiet" : "Correct";
  $("incorrect").hidden = check && !heard;
  $("incorrect").textContent = check ? "Report false wake" : "Incorrect";
  $("retry-row").hidden = !pending || uploading;
  $("choices").hidden = !missed || Boolean(pending);
  $("prompt-options").hidden = completed || Boolean(pending);
  $("skip").hidden = !(guide || heard || missed);
  $("skip").textContent = missed ? "Cancel" : heard && !target ? "Dismiss" : "Skip";
  $("target-miss").hidden = !target || check || Boolean(missed || heard);
  $("missed").hidden = Boolean(check || missed || (target && (!heard || heard.word === target)));
  $("missed").textContent = "Missed a word?";
  const waiting = !heard && !check && !missed && !pending;
  face.pose(completed ? "finish" : pending ? "wait" : missed ? "think" : heard ?
    (check || (target && heard.word !== target) ? "think" : "heard") : "listen");

  let cue, hint;
  if (completed) {
    const rated = right + misses + falseWakes + extraWakes;
    const errors = falseWakes + extraWakes;
    const skipped = step - right - misses - falseWakes;
    cue = rated ? right + " / " + rated : "All skipped";
    hint = (quiet ? right + " stayed quiet" : right + " correct · " + misses + " missed") +
      (errors || quiet ? " · " + errors + (errors === 1 ? " false wake" : " false wakes") : "") + " · " + skipped + " skipped";
  } else if (pending) {
    cue = uploading ? "Sending clip…" : "Clip unconfirmed";
    hint = uploading ? "Your rating counts either way." : "Retry or discard the local clip. Your rating still counts.";
  } else if (missed) {
    cue = "What did you say?";
    hint = sharing ? "Pick a word to send the last clip as a miss." : "Pick the word I missed.";
  } else if (check) {
    cue = "Say “" + quietPrompts[step][1] + "”";
    hint = heard ? "I heard “" + cards.get(heard.word).title + "”. Was that a false wake?" : "I should stay quiet.";
  } else if (commands && target) {
    cue = "Say “" + requests[target] + "”";
    hint = heard ? "Heard “" + cards.get(heard.word).title + "”. Did I wake at the start?" : "Read the whole line in one go.";
  } else if (heard) {
    cue = "Heard “" + cards.get(heard.word).title + "”";
    hint = "Did I get it right?";
  } else if (target) {
    cue = "Say “" + cards.get(target).title + "”";
    hint = "Pause for a second, then speak.";
  } else {
    cue = "Say a wake word";
    hint = "Try “" + (cards.get(words[0])?.title || "Computer") + "”.";
  }
  if (heard && !missed && !check && !pending && target) {
    if (heard.count > 1 && commands) {
      hint = "Heard " + heard.count + " wakes. Last was “" + cards.get(heard.word).title + "”. Late wake? Tap Incorrect.";
    } else if (heard.word !== target) {
      hint = (commands ? "Heard “" + cards.get(heard.word).title + "”. " : "") +
        "If you said “" + cards.get(target).title + "”, tap Missed a word.";
    }
  }
  $("hint").hidden = completed && right === step && !extraWakes;
  $("cue").textContent = cue;
  $("cue").dataset.long = String(cue.length > 23);
  $("hint").textContent = hint;
  $("deck").classList.toggle("waiting",waiting);
}


function eventFor(word, label, token) {
  if (!starter.models.includes(word)) return;
  if (label !== "wake") tally[label]++;
  return report(starter.sha256, token, {
    round, source: "quick", mode: !targetWord() ? "free" : quiet ? "quiet" : commands ? "commands" : "words",
    variant, word, label, target: targetWord(),
  });
}

function scoreRating(word, label) {
  if (!targetWord()) return;
  // An incorrect wake anywhere in a command is the outcome for that prompt.
  // In word practice an accidental wake leaves the target available to retry.
  if (quiet || (commands && label === "fp") || (word === targetWord() && label !== "fp")) advance(label, word);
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
    pending = null;
    clearFeedback();
  } catch {
    if (item === pending) note("Your rating still counts. Retry or discard the local clip.");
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
  const verdict = label === "tp" || label === "fp";
  eventFor(word, label, verdict ? heard?.vote : null);
  if (!$("contribute").checked) {
    scoreRating(word, label);
    clearFeedback();
    note("");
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
      consent: clipConsent,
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
  // A verdict is independent of the optional clip. Keep the score even
  // if the upload fails, is discarded, or is retried on a poor connection.
  scoreRating(word, label);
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
$("discard").onclick = () => { pending = null; clearFeedback(); note("Clip discarded. Your rating still counts.", 3000); render(); };
$("target-miss").onclick = () => {
  const target = targetWord();
  if (!target || quiet || heard || pending || !running) return;
  const clip = audio.recent();
  if (!audible(clip) || !audio.lastSpeech || audio.frames - audio.lastSpeech > 400) {
    $("hint").textContent = "No new audio. Say the phrase first.";
    return;
  }
  submit(target, "fn", clip);
};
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
$("guide-toggle").onclick = () => {
  $("more").close();
  changeTest(guide ? "free" : "words");
};
$("again").onclick = () => void start();
$("test-next").onclick = () => { changeTest(quiet ? "words" : "quiet"); void start(); };
$("test-commands").onclick = () => { changeTest(commands ? "words" : "commands"); void start(); };
let picked = [...words];
function updatePick() {
  const all = picked.length === allModels.length;
  for (const chip of $("pick-words").children) {
    const name = chip.dataset.word;
    chip.setAttribute("aria-pressed", String(name ? !all && picked.includes(name) : all));
  }
  const mode = $("pick-mode").value;
  const url = location.origin + quickPath(picked, mode, $("compare").checked);
  $("pick-url").value = $("pick-play").href = url;
  $("pick-url").hidden = true;
  $("pick-status").textContent = "";
  $("pick-studio").href = testLink(picked, mode === "1" ? "words" : mode === "commands" ? "commands" : "");
}
for (const name of ["", ...allModels]) {
  const chip = el("button","btn",name ? displayName(name) : "All words");
  chip.type = "button";
  chip.dataset.word = name;
  chip.onclick = () => {
    if (!name) picked = [...allModels];
    else if (picked.length === allModels.length) picked = [name];
    else if (picked.length === 1 && picked.includes(name)) picked = [...allModels];
    else picked = allModels.filter(w => picked.includes(w) !== (w === name));
    updatePick();
  };
  $("pick-words").append(chip);
}
$("pick-open").onclick = $("pick-more").onclick = () => {
  $("more").close();
  picked = words.length ? [...words] : [...allModels];
  $("pick-mode").value = quiet ? "quiet" : commands ? "commands" : !guide ? "free" : "1";
  $("pick-share").hidden = !navigator.share;
  updatePick();
  $("word-picker").showModal();
};
$("pick-mode").onchange = updatePick;
$("pick-copy").onclick = $("pick-share").onclick = async e => {
  const url = $("pick-play").href;
  try {
    if (e.currentTarget.id === "pick-share") await navigator.share({title:"Try these wake words",url});
    else {
      await navigator.clipboard.writeText(url);
      if ($("pick-play").href === url) $("pick-status").textContent = "Test link copied.";
    }
  } catch (err) {
    if (err.name === "AbortError") return;
    $("pick-url").hidden = false;
    $("pick-url").select();
    $("pick-status").textContent = "Copy this link to invite someone.";
  }
};
function invitation() {
  const mode = quiet ? "quiet" : commands ? "commands" : !guide ? "free" : "1";
  const compare = guide && $("compare").checked;
  return {
    path: quickPath(words, mode, compare),
    code: "/invite/" + mode + (compare ? "-compare" : "") + ".png",
    title: (subset ? "Try " + words.map(displayName).join(" · ") : quiet ? "Check for false wakes" : commands ? "Try six commands" : "Try six wake words") +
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
function manualCopy(text) {
  $("copy-url").hidden = false;
  $("copy-url").value = text;
  $("copy-url").select();
}

$("copy-test").onclick = async () => {
  const url = location.origin + invitation().path;
  try {
    await navigator.clipboard.writeText(url);
    $("copy-test").textContent = "Link copied";
  } catch {
    manualCopy(url);
  }
};

$("share").onclick = $("share-score").onclick = async event => {
  const invite = invitation();
  const url = location.origin + invite.path;
  const total = right + misses + falseWakes + extraWakes;
  const score = event.currentTarget.id === "share-score" && total ?
    "I got " + right + "/" + total + " on the iterate voice test. How about you?" : "";
  const message = score ? score + " " + url : url;
  try {
    if (navigator.share) await navigator.share({ title: invite.title, url, ...(score ? { text:score } : {}) });
    else {
      await navigator.clipboard.writeText(message);
      note(score ? "Score and test link copied." : "Test link copied.", 2600);
    }
  } catch (err) {
    if (err.name !== "AbortError") {
      note("Copy the link below to share.");
      manualCopy(message);
    }
  }
};

function activate(word, score) {
  const c = cards.get(word);
  c.hits.textContent = String(++c.count) + "×";
  c.card.classList.add("hit");
  clearTimeout(c.timer);
  c.timer = setTimeout(() => c.card.classList.remove("hit"), 1000);
  const vote = eventFor(word, "wake");
  if (missed || pending) return;
  clearTimeout(dismissTimer);
  heard = { word, score, vote, pcm: audio.snapshot(), tail: 0, count: (heard?.count || 0) + 1 };
  if (!(quiet && targetWord())) dismissTimer = setTimeout(() => { resetChoice(); render(); }, 9500);
  render();
}

function listen(frame, engines) {
  const level = audio.push(frame, commands && Boolean(targetWord()));
  face.level(level);
  if (level > .0025) lastSignal = audio.frames;
  const firstPrompt = leadRemaining > 0 && leadRemaining <= frame.length;
  if (leadRemaining > 0) {
    leadRemaining = Math.max(0, leadRemaining - frame.length);
    if (leadRemaining === 0) {
      $("live").classList.replace("warming", "on");
      for (const word of active) cards.get(word).status.textContent = "Listening";
      render();
    }
  }
  if (!leadRemaining && (firstPrompt || audio.frames % 3 === 0)) {
    $("level").style.transform = "scaleX(" + Math.min(1, Math.sqrt(level * 9)) + ")";
    const status = audio.clipping ? "Too loud. Move back a little." :
      audio.frames - lastSignal > 240 ? "Very quiet. Check your mic." : "Listening for " + active.length + (active.length === 1 ? " word" : " words");
    if ($("live-note").textContent !== status) {
      $("live-note").classList.toggle("warn", audio.clipping || audio.frames - lastSignal > 240);
      $("live-note").textContent = status;
    }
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

function disconnectMic() {
  capture?.disconnect();
  capture = null;
  if (stream) stream.getTracks().forEach((track) => track.stop());
  stream = null;
  if (ctx) {
    ctx.onstatechange = null;
    ctx.close().catch(() => {});
  }
  ctx = null;
}

function stop() {
  ++session;
  $("contribute").checked = false;
  clearSettings();
  starting = running = uploading = false;
  $("audio-panel").close();
  // The module stays loaded across sessions. Drop its audio and history
  // at stop time, including when the page goes into the back/forward cache.
  mainEngine?.reset();
  previous?.reset();
  for (const engine of optionalEngines || []) engine.reset();
  previous = null;
  $("compare").disabled = false;
  disconnectMic();
  pending = null;
  clearFeedback();
  document.body.classList.remove("listening");
  leadRemaining = 0;
  $("live").classList.remove("on", "warming");
  $("live").prepend($("mic-btn"));
  $("live-note").textContent = "";
  $("live-note").classList.remove("warn");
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
  if (running || starting || !starter) return;
  const id = ++session;
  sounds.quiet();
  restartGuide();
  starting = true;
  saved = 0;
  $("saved-count").textContent = "";
  $("mic-help").hidden = $("copy-url").hidden = true;
  if (window.scrollY) window.scrollTo(0,0);
  $("copy-test").textContent = "Copy test link";
  render();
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
    prepareMic(ctx);
    const permission = navigator.mediaDevices.getUserMedia(micConstraints).then((source) => {
      if (id !== session) { source.getTracks().forEach((t) => t.stop()); return; }
      stream = source;
    });
    const loadMain = mainEngine || (subset ? loadSelection(words.map(word => cards.get(word).model), starter) :
      loadDetector("/packs/iterate-pack.ikww", starter.models, starter.sha256));
    const useExtra = !subset && $("include-extras").checked;
    const loadOther = useExtra && !optionalEngines ? Promise.all([...cards.values()].filter((c) => !c.included)
      .map(({ model }) => loadDetector("/packs/" + encodeURIComponent(model.name) + ".ikww", [model.name]))) : optionalEngines;
    const compare = guide && $("compare").checked;
    const reference = compare ? previousEngine || loadPreviousDetector(words).catch(() => null) : null;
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
      c.status.textContent = "Getting ready…";
    }
    const interrupted = () => {
      if (id !== session) return;
      stop();
      note("Microphone interrupted. Tap Start to try again.");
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
    starting = false;
    lastSignal = 0;
    running = true;
    document.body.classList.add("listening");
    leadRemaining = promptLeadSamples;
    $("live").classList.add("warming");
    $("stop-slot").append($("mic-btn"));
    $("mic-label").textContent = "Stop";
    $("live-note").textContent = "Waiting for microphone audio…";
    render();
  } catch (err) {
    if (id !== session) return;
    stop();
    const denied = err.name === "NotAllowedError" || err.name === "SecurityError" ||
      !navigator.mediaDevices?.getUserMedia;
    $("mic-help").hidden = !denied;
    note(denied ? "Allow microphone access to play." : "Couldn’t start listening. " + err.message);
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
    const votes = await fetch("/api/dashboard/" + starter.sha256, { cache: "no-store", signal: controller.signal });
    if (!votes.ok) throw new Error();
    const totals = await votes.json();
    if (totals.pack_sha256 !== starter.sha256 || !Array.isArray(totals.rows)) throw new Error();
    const rows = words.map(word => {
      const scores = totals.rows.filter(r => r.word === word && r.variant === variant);
      const row = el("tr", "");
      const label = el("th", "");
      label.scope = "row";
      const link = el("a", "", cards.get(word).title);
      link.href = "/dashboard?words=" + word;
      label.append(link);
      row.append(label);
      for (const field of ["tp", "fn", "fp", "tn"]) {
        row.append(el("td", "", String(scores.reduce((n, r) => n + (r[field] || 0), 0))));
      }
      return row;
    });
    $("ratings-body").replaceChildren(...rows);
    $("ratings").hidden = false;
    $("ratings-status").textContent = "Pack " + starter.sha256.slice(0, 10) +
      (subset ? " · Last 30 days, selected-word tests." : " · Last 30 days, all six enabled at default thresholds.") +
      (totals.truncated ? " Recent reports only." : "");
  } catch {
    controller.abort();
    $("ratings").hidden = true;
    $("ratings-status").textContent = subset ? "Couldn’t load ratings. Try again." : "Couldn’t load all six phrases. Try refreshing the feedback.";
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

render();
window.wakeCatalog.then((idx) => {
  starter = idx.packs.find((p) => p.id === "iterate-pack");
  if (!starter?.models.length) throw new Error("Missing starter pack");
  if (requested.unknown) note("Some requested words aren’t in this release. Use Choose words to select another test.");
  if (!words.length) { starter = null; return; }
  for (const model of idx.models) if (!subset || words.includes(model.name)) makeCard(model);
  if (words.some(word => !cards.has(word) || !starter.models.includes(word))) throw new Error("Incomplete catalog");
  $("word-count").textContent = words.length;
  if (subset) {
    $("pack-title").textContent = "Selected words";
    if (!words.includes("ok_computer")) $("compare-help").textContent = "Both listen locally. Review the results at the end.";
    $("say-example").textContent = "Try “" + requests[words[0]] + "” Pause before the wake word.";
    $("show-code").hidden = $("extras").hidden = true;
    for (const a of document.querySelectorAll(".stats-link")) a.href = "/dashboard?words=" + words.join(",");
    for (const a of document.querySelectorAll(".more-tests a")) a.href = quickPath(words, new URL(a.href).searchParams.get("test"));
  }
  $("community").hidden = false;
  $("mic-btn").disabled = false;
}).catch(() => {
  starter = null;
  note("Couldn’t load wake words. Refresh this page to try again.");
});
