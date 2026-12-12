import { listener, soundSwitch } from "./character.js";
import { compareSessions } from "./activity.js";
import { promptLeadSamples } from "./capture.js";
import { allModels, displayName, selection, quickPath } from "./links.js";
import { loadDetector, loadPreviousDetector, loadSelection } from "./detector.js";
import { EventBus } from "./events.js?studio=2";
import { AudioCaptureProcessor, FeedbackStateMachine } from "./processors.js";
import { SessionShelf } from "./sessions.js";
import { practice, endingWords } from "./phrases.js";
import { holdToTalk } from "./hold.js";
import { signals } from "./signals.js";
import { recorder, contribution } from "./take.js";

const $ = (id) => document.getElementById(id);
const cards = new Map();
const bus = new EventBus();
const mic = new AudioCaptureProcessor(bus);
const shelf = new SessionShelf();
const takes = recorder(bus,mic,shelf);
let promptId = null;
const feedback = new FeedbackStateMachine(bus, () => ({promptId}));
const face = listener($("face"));
const sounds = soundSwitch($("sound"));
const panel = signals(bus,$("word-tiles"),$("pickup"),$("tile-dialog"),()=>render());
const startLabel = $("mic-label").textContent;
const args = new URLSearchParams(location.search);
const query = args.get("test");
const requested = selection(args);
const paired=query==="endings";
const words = paired ? endingWords.filter(w=>!requested.models || requested.models.includes(w)) : requested.models || allModels;
const subset = words.length !== allModels.length;
const variant = subset ? "subset" : "default";
const canCompare = words.some(w => w !== "ok_computer");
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
let quiet = query === "quiet", commands = query === "commands", mixed = !query || query === "mix" || paired;
const deck=practice(words,paired ? null : args.get("phrase"),paired);
const currentMode=()=>mixed ? "mix" : quiet ? "quiet" : commands ? "commands" : guide ? "words" : "free";
const negative=()=>quiet || mixed && deck.line(step)?.kind==="negative";
const line=target=>mixed ? deck.line(step).text : quiet ? quietPrompts[step][1] : commands ? requests[target] : cards.get(target).title;
let guide = query !== "free";
$("compare").checked = guide && canCompare && args.get("compare") === "1";
let previous, previousEngine;
let currentWakes = [], previousWakes = [];
const targetWord = () => !guide ? undefined : mixed ? deck.line(step)?.word : quiet ? quietPrompts[step]?.[0] : words[step];
const promptCount = () => mixed ? deck.size() : quiet ? quietPrompts.length : words.length;
let starter, mainEngine, optionalEngines;
let session = 0, running = false, starting = false, ending = false;
let hold=false,turn="ready",pressedAt=0,quietTap=false,source="quick";
let checking=false,checkedMic=false,signalFrames=0;
let lastTake, engines = [], clippedUntil = 0;
const player = $("listen-back");
function closePlayer() {
  player.pause();
  if (player.src) { URL.revokeObjectURL(player.src); player.removeAttribute("src"); player.load(); }
  player.hidden = true;
  $("play-local").textContent = "Listen back";
}
$("play-local").onclick = () => {
  if (!player.hidden) return closePlayer();
  if (!lastTake) return;
  player.src = URL.createObjectURL(new Blob([lastTake.audio], {type:"audio/wav"}));
  player.hidden = false;
  $("play-local").textContent = "Close playback";
  player.play().catch(() => {});
};
const donate = contribution($("local-take"),shelf,{
  resultEditor:$("edit-take"),
  onStale(reason) {
    closePlayer();
    lastTake = null;
    $("play-local").hidden = $("results").hidden = true;
    $("cue").textContent = reason === "deleted" ? "Recording deleted" : "Test updated";
  },
});
let round, tally;
let leadRemaining = 0;
let step = 0;
let right = 0, misses = 0, falseWakes = 0;
let responses = [], extraWakes = 0, resultsText = "";
let heard, missed, noteTimer, lastSignal;
let active = [];

function note(message, duration = 0) {
  clearTimeout(noteTimer);
  if (message) ($("results").open ? $("peer-result") : $("mic-help")).before($("notice"));
  $("notice").textContent = message;
  if (duration) noteTimer = setTimeout(() => { $("notice").textContent = ""; }, duration);
}

function el(tag, className, text = "") {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

function makeCard(model) {
  const included = starter.models.includes(model.name);
  const title = (model.title || model.name.replaceAll("_", " ")).split(" (")[0];
  const card = el("a", "word-card");
  card.dataset.word = model.name;
  card.href = included ? quickPath([model.name]) : "/c/" + encodeURIComponent(model.name);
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
  $("capture-options").hidden=!guide;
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
  } else if (mixed && paired) {
    intro.append("“Iterate” or “Iterates”? Read "+n+" short lines.");
  } else if (mixed) {
    if (words.length<=2) { names(); intro.append(document.createElement("br")); }
    intro.append(n===1 ? "Read one tricky line." : "Read "+n+" short lines. See when I wake up.");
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
  $("show-code").hidden = subset || !guide || mixed;
  $("mic-label").textContent = guide ? startLabel : "Start listening";
}

function showDialog(id) {
  $(id).showModal();
  $(id).scrollTop = 0;
}
$("more-open").onclick = () => showDialog("more");
$("compare").onchange = guideLabel;
for (const dialog of document.querySelectorAll("dialog")) {
  dialog.addEventListener("click",event=>{
    if (event.target !== dialog) return;
    const r = dialog.getBoundingClientRect();
    if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) dialog.close();
  });
}


function restartGuide() {
  if (mixed) deck.start();
  round = crypto.randomUUID();
  tally = { tp:0, tn:0, fp:0, fn:0 };
  step = right = misses = falseWakes = extraWakes = 0;
  currentWakes = [];
  previousWakes = [];
  responses = [];
  resultsText = "";
  $("results").hidden = true;
  $("results").open = false;
  $("paths").before($("playback"));
  $("peer-result").marker = null;
  $("peer-result").textContent = "";
  $("results-list").replaceChildren();
}

function describeWakes(wakes) {
  if (!wakes.length) return "Quiet";
  return wakes.slice(0, 4).map((w) => cards.get(w).title).join(" → ") + (wakes.length > 4 ? " …" : "");
}

function showPrompt() {
  const target = targetWord();
  if (!target) return;
  if (hold) {
    panel.clear();
    turn="ready";
    quietTap=false;
    for (const engine of engines) engine.reset();
    previous?.reset();
  }
  promptId = bus.emit("prompt.shown", {
    index:step, total:promptCount(), expectedModel:target,
    text:line(target),
    ...(mixed ? {phraseId:deck.line(step).id} : {}),
    kind:mixed ? deck.line(step).kind : quiet ? (quietPrompts[step][2] === "neg_mid" ? "mid_sentence" : "negative") : "positive",
  }).id;
  if (mixed) deck.shown(step);
}

function advance(label, word, ratings=[]) {
  const target = targetWord();
  if (!target) return;
  const prompt = line(target);
  const outcome = { tp: "Correct", tn: "Stayed quiet", fn: "Missed", fp: "False wake", skip: "Skipped" }[label];
  const pass = label === "tp" || label === "tn";
  if (pass) ++right;
  else if (label === "fn") ++misses;
  else if (label === "fp") ++falseWakes;
  const comparison = previous && label !== "skip" ? [
    "Current · " + describeWakes(currentWakes),
    "Previous · " + describeWakes(previousWakes) + (target === "ok_computer" && !negative() ? " (no model for this phrase)" : ""),
  ] : [];
  if (label === "fp" && !previous) comparison.push("Heard “" + cards.get(word).title + "”");
  if (ratings.length>1) for (const [name,verdict] of ratings) {
    comparison.push(cards.get(name).title+" · "+({tp:"Correct wake",fp:"False wake",tn:"Stayed quiet",fn:"Missed"})[verdict]);
  }
  responses.push({ prompt, outcome, pass, comparison, label });
  currentWakes = [];
  previousWakes = [];
  bus.emit("prompt.completed", { promptId, index:step });
  promptId = null;
  ++step;
  if (step < promptCount()) return showPrompt();

  // Keep the finished scorecard on screen after stopping the mic. No IDs,
  // audio or time stamps belong in a result someone may choose to copy.
  if (mixed && !args.has("phrase")) void deck.refresh(starter.sha256);
  const heading = mixed ? (paired ? "Similar endings" : "Mixed practice") : quiet ? "False wake checks" : commands ? "Commands" : "Wake words";
  const extra = extraWakes ? extraWakes + " additional incorrect " + (extraWakes === 1 ? "wake" : "wakes") : "";
  const footer = "Pack " + mainEngine.sha256.slice(0, 10) +
    (previous ? " · Previous " + previous.sha256.slice(0, 10) : "") + (extra ? " · " + extra : "");
  resultsText = [heading, ...responses.flatMap((r) => [r.prompt + " — " + r.outcome, ...r.comparison]), footer].join("\n");
  for (const r of responses) {
    const li = el("li", r.pass ? "pass" : r.label);
    const line = el("span", "", r.prompt);
    for (const detail of r.comparison) line.append(el("small", "comparison", detail));
    li.append(line, el("span", "", r.outcome));
    $("results-list").append(li);
  }
  $("results-list").before($("playback"));
  $("results-detail").textContent = extra;
}

$("results").ontoggle = () => {
  if (!$("results").open) return closePlayer();
  const peer = $("peer-result");
  if (!peer.marker) void compareSessions(peer, starter.sha256, round, {
    source, variant, mode: currentMode(),
  }, words, tally, { showOwn:false });
};

$("copy-results").onclick = async () => {
  try {
    await navigator.clipboard.writeText(resultsText);
    note("Results copied without audio.", 2600);
  } catch {
    note("To copy the results, select the text in the list.");
  }
};

function clearFeedback() {
  heard = missed = null;
  panel.clear();
  feedback.nextPrompt();
  $("choices").replaceChildren();
}

function mute(value) {
  mic.mute(value);
  donate.mute(value);
  $("mute").textContent=value ? "Unmute" : "Mute";
  $("live").classList.toggle("on",!value && !leadRemaining);
  $("live-note").textContent="";
  $("live-note").classList.remove("warn");
  $("level").style.transform="scaleX(0)";
  face.level(0);
  lastSignal=mic.durationMs();
}
$("mute").onclick=()=>{
  if (!running || hold) return;
  mute(!mic.muted);
  render();
};
function checkLevel(rms) {
  panel.input.level(rms);
  face.level(rms);
  if (rms>.002 && signalFrames<5 && ++signalFrames===5) {
    sounds.ready(mic.ctx);
    render();
  }
}
function beginTurns() {
  mic.monitor=null;
  checkedMic=true;
  checking=false;
  showPrompt();
  render();
  $("talk").focus({preventScroll:true});
}
const releaseTalk=holdToTalk($("talk"),()=>{
  if (!running || !hold || turn!=="ready" || document.hidden || document.querySelector("dialog[open]")) return false;
  pressedAt=mic.durationMs();
  sounds.silence();
  panel.clear();
  signalFrames=0;
  turn="speaking";
  quietTap=false;
  mute(false);
  render();
  return true;
},()=>{
  if (!running || !mic.running || turn!=="speaking") return;
  mute(true);
  if (checking) {
    if (signalFrames>=5) return beginTurns();
    quietTap=true;
    turn="ready";
    render();
    return;
  }
  const elapsed=mic.durationMs()-pressedAt;
  if (elapsed) mic.flushTurn();
  quietTap=!heard && (elapsed<200 || !feedback.hasVoice());
  turn=quietTap ? "ready" : "rate";
  if (quietTap) feedback.nextPrompt();
  $("live-note").textContent="";
  render();
  if (turn==="rate") {
    const choice=$(!$("judge").hidden ? ($("correct").hidden ? "incorrect" : "correct") : "target-miss");
    if (document.activeElement===$("talk") || document.activeElement===document.body)
      choice.focus({preventScroll:true});
  }
});

function render() {
  guideLabel();
  const completed = guide && Boolean(resultsText);
  if (running && completed) {
    stop("finished");
    if (right || misses || falseWakes || extraWakes) sounds.finish();
    return;
  }
  const target = targetWord();
  const check = negative() && Boolean(target);
  const waitingToRate=running && hold && turn!=="rate";
  const reviewing=running && hold && turn==="rate" && !missed;
  const staged=reviewing && panel.ratings.size>0;
  const woke=checking ? signalFrames>=5 : Boolean(heard);
  document.body.classList.toggle("holding",running && hold);
  document.body.classList.toggle("checking",checking);
  panel.display({visible:running && hold && !missed,checking,review:reviewing});
  $("talk").toggleAttribute("data-hit",waitingToRate && woke);
  $("talk-live").textContent=!woke ? "Listening…" : checking ? "✓ Mic works!" : "✓ "+cards.get(heard.word).title;
  $("save-ratings").hidden=!staged;
  if (staged) $("save-ratings").textContent=panel.ratings.size===1 ? "Save rating" : "Save "+panel.ratings.size+" ratings";
  $("talk").hidden=!waitingToRate;
  $("talk").setAttribute("aria-pressed",String(waitingToRate && !mic.muted));
  $("mute").hidden=!running || hold;
  const showDeck = (running && !leadRemaining) || completed;
  document.body.classList.toggle("finished",completed);
  scores?.pause(running || starting || completed);
  $("welcome").hidden = running || completed;
  $("share").hidden = completed;
  $("controls").hidden = (running && !hold) || starting;
  $("privacy").hidden = running || starting || completed;
  $("deck").hidden = !showDeck;
  $("extra-test").hidden = $("results").hidden = !completed;
  $("guide-toggle").disabled = running || starting;
  $("step").hidden = !showDeck || completed;
  $("progress").hidden = checking || $("step").hidden || !guide || promptCount() < 2 || promptCount() > 10;
  if (!showDeck) {
    face.pose(running ? "wait" : "sleep");
    return;
  }
  const size = promptCount();
  if (!$("progress").hidden) {
    const pieces = Array.from({ length:size }, (_,i) => el("i",responses[i]?.label || (i === step ? "now" : "")));
    $("progress").replaceChildren(...pieces);
  }
  const label = check ? "False wake check" : commands ? "Command" : "Phrase";
  if (!$("step").hidden) $("step").textContent = checking ? "Mic check" : !guide ? "Listening" : label + " " + (step + 1) + " / " + size;
  $("test-next").textContent = quiet ? "Try names" : "Check false wakes";
  $("test-commands").textContent = commands ? "Try names" : "Try commands";
  $("judge").hidden = staged || completed || waitingToRate || !(heard || check) || Boolean(missed);
  $("correct").hidden = Boolean(check && heard);
  $("correct").textContent = check ? "It stayed quiet" : "Correct";
  $("incorrect").hidden = check && !heard;
  $("incorrect").textContent = check ? "Report false wake" : "Incorrect";
  $("choices").hidden = !missed;
  $("prompt-options").hidden = completed;
  $("skip").hidden = !(guide || heard || missed);
  $("skip").textContent = checking ? "Skip check" : staged ? "Clear" : missed ? "Cancel" : heard && !target ? "Dismiss" : "Skip";
  $("target-miss").hidden = staged || waitingToRate || !target || check || Boolean(missed || heard);
  $("missed").hidden = staged || (hold && active.length>1) || waitingToRate || Boolean(check || missed || (target && (!heard || heard.word === target)));
  $("missed").textContent = "Missed a word?";
  const waiting = !heard && !check && !missed;
  face.pose(completed ? "finish" : waitingToRate ? (mic.muted ? "wait" : woke ? "heard" : "listen") : missed || (hold && !heard && !check) ? "think" : heard ?
    (check || (target && heard.word !== target) ? "think" : "heard") : "listen");

  let cue, hint;
  if (completed) {
    const rated = right + misses + falseWakes + extraWakes;
    cue = !rated ? "All skipped" : rated > 1 ? `I got ${right} of ${rated} right` :
      right ? "I got it right!" : misses ? "I missed it" : "I woke up by mistake";
    hint = "";
  } else if (missed) {
    cue = "What did you say?";
    hint = "Pick the word I missed.";
  } else if (check) {
    cue = "Say “" + line(target) + "”";
    hint = heard ? "I heard “" + cards.get(heard.word).title + "”. Was that a false wake?" : "I should stay quiet.";
  } else if ((commands || mixed) && target) {
    cue = "Say “" + line(target) + "”";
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
  if (heard && !missed && !check && target) {
    if (heard.count > 1 && (commands || mixed)) {
      hint = "Heard " + heard.count + " wakes. Last was “" + cards.get(heard.word).title + "”. Late wake? Tap Incorrect.";
    } else if (heard.word !== target) {
      hint = (commands || mixed ? "Heard “" + cards.get(heard.word).title + "”. " : "") +
        "If you said “" + cards.get(target).title + "”, tap Missed a word.";
    }
  }
  if (checking) {
    cue="Say “hello!”";
    hint=woke ? "Release to start." : quietTap ? "Too quiet. Try moving closer." : "Just a warm-up. This won’t be saved.";
  } else if (waitingToRate) {
    cue="“"+line(target)+"”";
    hint=quietTap ? "I didn’t hear you. Hold as you speak." :
      !mic.muted ? "Release when you finish." : check ? "I should stay quiet." : "I should wake up.";
  } else if (running && hold && target && !missed) {
    cue=heard ? "I heard “"+cards.get(heard.word).title+"”" : "I stayed quiet";
    hint=check ? (heard ? "I should have stayed quiet." : "Did you say the line?") :
      heard ? "Did I get it right?" : "Did you say “"+cards.get(target).title+"”?";
    if (active.length>1) hint=staged ? "Tap another word or save." :
      check ? "I should stay quiet. Tap a word to rate it." : "Tap a word to rate it separately.";
  }
  if (waitingToRate && $("cue").textContent!==cue && !matchMedia("(prefers-reduced-motion:reduce)").matches) {
    $("cue").animate?.([{opacity:.45,transform:"translateY(5px)"},{opacity:1,transform:"none"}],{duration:210,easing:"ease-out"});
  }
  $("cue").textContent = cue;
  $("cue").dataset.long = String(cue.length > 23);
  $("hint").textContent = hint;
  $("deck").classList.toggle("waiting",waiting);
}


function scoreRating(word, label) {
  if (!targetWord()) return;
  // An incorrect wake anywhere in a command is the outcome for that prompt.
  // In word practice an accidental wake leaves the target available to retry.
  if (negative() || hold || ((commands || mixed) && label === "fp") || (word === targetWord() && label !== "fp")) advance(label, word);
  else if (label === "fp") ++extraWakes;
}

function submit(word, label) {
  if (hold && turn!=="rate") return;
  if (!running || !feedback.rate(word,label)) {
    $("hint").textContent = label === "tn" ? "Say the sentence first, then tap It stayed quiet." : "No new audio. Say the phrase first.";
    return;
  }
  tally[label]++;
  scoreRating(word,label);
  clearFeedback();
  note("");
  render();
  if (running && hold) $("talk").focus({preventScroll:true});
}
$("save-ratings").onclick=()=>{
  if (!running || !hold || turn!=="rate" || !panel.ratings.size) return;
  const ratings=[...panel.ratings];
  // One verdict per detector. The round still has one result per line.
  const result=ratings.find(([,label])=>label==="fp" || label==="fn") ||
    ratings.find(([word])=>word===targetWord()) || ratings[0];
  for (const [word,label] of ratings) {
    if (feedback.rate(word,label,true)) tally[label]++;
  }
  advance(result[1],result[0],ratings);
  clearFeedback();
  render();
  if (running) $("talk").focus({preventScroll:true});
};
$("correct").onclick = () => {
  if (negative() && targetWord() && !heard) submit(targetWord(),"tn");
  else if (heard) submit(heard.word,"tp");
};
$("incorrect").onclick = () => { if (heard) submit(heard.word,"fp"); };
$("target-miss").onclick = () => {
  if (targetWord() && !negative() && !heard) submit(targetWord(),"fn");
};
$("missed").onclick = () => {
  if (missed) return;
  if (!feedback.hasVoice()) {
    $("hint").textContent = "No new audio yet. Say the phrase, then tap Missed a word.";
    return;
  }
  missed = true;
  const choices = $("choices");
  choices.replaceChildren();
  for (const word of active) {
    const btn = el("button", "btn", cards.get(word).title);
    btn.dataset.missed = word;
    btn.type = "button";
    btn.onclick = () => submit(word, "fn");
    choices.append(btn);
  }
  render();
};
$("skip").onclick = () => {
  if (hold && turn==="speaking") return;
  if (checking) return beginTurns();
  if (panel.ratings.size) { panel.ratings.clear(); render(); return; }
  if (!missed && guide) {
    if (step < promptCount()) advance("skip");
    else if (!heard) restartGuide();
  }
  clearFeedback();
  render();
  if (running && hold) $("talk").focus({preventScroll:true});
};
function changeTest(mode) {
  guide = mode !== "free";
  quiet = mode === "quiet";
  commands = mode === "commands";
  mixed = mode === "mix";
  restartGuide();
  clearFeedback();
  render();
}
$("guide-toggle").onclick = () => {
  $("more").close();
  changeTest(guide ? "free" : "words");
};
$("again").onclick = () => void start();
$("test-next").onclick = () => void start(quiet ? "words" : "quiet");
$("test-commands").onclick = () => void start(commands ? "words" : "commands");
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
  $("pick-mode").value = currentMode()==="words" ? "1" : currentMode();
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
  const mode = mixed && paired ? "endings" : currentMode()==="words" ? "1" : currentMode();
  const compare = guide && $("compare").checked;
  return {
    path: quickPath(words, mode, compare)+(mixed && !paired && deck.focused() && args.get("phrase") ? "&phrase="+args.get("phrase") : ""),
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
  ($("results").open ? $("notice") : $("mic-help")).after($("copy-url"));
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
    "I got " + right + "/" + total + " on the wake word test. How about you?" : "";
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

bus.on("detector.activated", ({model:word}) => {
  const c = cards.get(word);
  c.hits.textContent = String(++c.count) + "×";
  c.card.classList.add("hit");
  clearTimeout(c.timer);
  c.timer = setTimeout(() => c.card.classList.remove("hit"), 1000);
  if (missed) return;
  heard = {word, count:(heard?.count || 0)+1};
  render();
});
bus.on("ui.expired", ({model}) => {
  if (heard?.word === model && !missed) { heard = null; render(); }
});

bus.on("audio.chunk", ({samples16k:frame, rms:level, tMs}) => {
  if (!running) return;
  face.level(level);
  if (level > .0025) lastSignal = tMs;
  let clipped = 0;
  for (const v of frame) if (v === 32767 || v === -32768) clipped++;
  if (clipped >= 8) clippedUntil = tMs+2000;
  const firstPrompt = leadRemaining > 0 && leadRemaining <= frame.length;
  if (leadRemaining > 0) {
    leadRemaining = Math.max(0, leadRemaining - frame.length);
    if (leadRemaining === 0) {
      showPrompt();
      $("live").classList.replace("warming", "on");
      for (const word of active) cards.get(word).status.textContent = "Listening";
      render();
    }
  }
  if (!hold && !leadRemaining && (firstPrompt || tMs % 60 === 0)) {
    $("level").style.transform = "scaleX(" + Math.min(1, Math.sqrt(level * 9)) + ")";
    const status = tMs < clippedUntil ? "Too loud. Move back a little." :
      tMs - lastSignal > 4800 ? "Very quiet. Check your mic." : "Listening for " + active.length + (active.length === 1 ? " word" : " words");
    if ($("live-note").textContent !== status) {
      $("live-note").classList.toggle("warn", tMs < clippedUntil || tMs - lastSignal > 4800);
      $("live-note").textContent = status;
    }
  }
  const compareNow = previous && targetWord() && !missed;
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
      if (hold) bus.emit("detector.frame",{model:word,smooth:score});
      const fill = cards.get(word).fill;
      const width = Math.round(score*100) + "%";
      if (fill.style.width !== width) fill.style.width = width;
      if (engine.triggered(i)) {
        if (compareNow && engine === mainEngine && currentWakes.length < 5) currentWakes.push(word);
        const model = engine.models[i];
        const chime=hold && sounds.wake(mic.ctx);
        bus.emit("detector.activated", {
          ...(chime && !mic.muted ? {chime:true} : {}),
          modelIdx:active.indexOf(word), model:word, threshold:Number(model.threshold.toFixed(3)),
          route:model.route, score:Number(score.toFixed(4)), promptId, countdownMs:8000,
        });
      }
    });
  }
});

async function finish(reason) {
  ending = true;
  donate.seal();
  try {
    lastTake = await takes.finish(reason);
    if (!lastTake) return donate.clear();
    $("play-local").hidden = false;
    await donate.finish(lastTake,reason);
  } catch { note("Check History for the last local copy."); }
  finally { ending = false; }
}

function stop(reason = "stopped") {
  ++session;
  mic.stop();
  releaseTalk();
  if (running) void finish(reason);
  starting = running = false;
  checking=false;
  hold=false;
  mainEngine?.reset();
  previous?.reset();
  for (const engine of optionalEngines || []) engine.reset();
  previous = null;
  $("compare").disabled = false;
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

async function start(mode) {
  $("more").close();
  if (running || starting || !starter) return;
  if (ending || donate.busy()) return note("Finishing the previous test…",1500);
  if (shelf.unsaved.size >= 3) return note("Storage unavailable. Save your recordings before starting another test.");
  closePlayer();
  donate.clear();
  lastTake = null;
  $("play-local").hidden = true;
  promptId = null;
  feedback.reset();
  const id = ++session;
  sounds.prepare();
  if (mode) changeTest(mode); else restartGuide();
  starting = true;
  hold=guide && !$("hands-free").checked;
  source=hold ? "hold" : "quick";
  turn="ready";
  quietTap=false;
  signalFrames=0;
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
    const loadMain = mainEngine || (subset ? loadSelection(words.map(word => cards.get(word).model), starter) :
      loadDetector("/packs/iterate-pack.ikww", starter.models, starter.sha256));
    const useExtra = !subset && $("include-extras").checked;
    const loadOther = useExtra && !optionalEngines ? Promise.all([...cards.values()].filter((c) => !c.included)
      .map(({ model }) => loadDetector("/packs/" + encodeURIComponent(model.name) + ".ikww", [model.name]))) : optionalEngines;
    const compare = guide && $("compare").checked;
    const reference = compare ? previousEngine || loadPreviousDetector(words).catch(() => null) : null;
    const ready = Promise.all([loadMain,loadOther,reference]);
    await mic.start(reason => {
      if (id !== session) return;
      stop(reason);
      note(reason === "limit" ? "Five-minute test saved." : "Microphone interrupted. Tap Start to try again.");
    },ready,hold);
    const [engine,other,old] = await ready;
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
    engines = useExtra ? [engine, ...other] : [engine];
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
    const mode = currentMode();
    const rec = takes.begin({
      ...(hold ? {capture:"hold"} : {}),
      models:engines.flatMap(e => e.models), transcription:false, participant:"",
      scriptId:"quick-"+mode, pack_sha256:mainEngine.sha256, release_sha256:starter.sha256,
    },round);
    donate.start(rec);
    starting = false;
    lastSignal = clippedUntil = 0;
    running = true;
    document.body.classList.add("listening");
    leadRemaining = hold ? 0 : promptLeadSamples;
    if (hold) {
      panel.load(engines.flatMap(e=>e.models));
      checking=!checkedMic;
      if (checking) mic.monitor=checkLevel;
      else showPrompt();
    } else $("live").classList.add("warming");
    $("stop-slot").append($("mic-btn"));
    $("mic-label").textContent = "Stop";
    $("mute").textContent="Mute";
    $("live-note").textContent = hold ? "" : "Waiting for microphone audio…";
    render();
    if (hold) $("talk").focus({preventScroll:true});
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
window.addEventListener("pagehide", () => { if (running || starting) stop("interrupted"); });
document.addEventListener("visibilitychange", () => {
  if (document.hidden) player.pause();
  if (document.hidden && (running || starting)) {
    stop("interrupted");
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

let scores;
render();
window.wakeCatalog.then(async (idx) => {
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
  if (mixed && !paired) {
    const ready=deck.refresh(starter.sha256);
    if (args.has("phrase")) {
      await ready;
      guideLabel();
      if (!deck.focused()) note("That line is unavailable. Try this mix instead.");
    }
  }
  $("community").hidden = false;
  $("mic-btn").disabled = false;
  import("./progress.js").then(({home})=>{
    scores = home(words,starter.sha256);
    scores.pause(running || starting || document.body.classList.contains("finished"));
  }).catch(()=>{ /* A chart failure must never disable the mic. */ });
}).catch(() => {
  starter = null;
  note("Couldn’t load wake words. Refresh this page to try again.");
});
