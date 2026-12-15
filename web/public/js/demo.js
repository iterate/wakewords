import { spoken } from "./words.js";
import catalog from "../packs/index.json" with {type:"json"};
import history from "../packs/history.json" with {type:"json"};
import { benchmarksByPack } from "./candidates.js";
import {home} from "./progress.js";
import { coach } from "./coach.js";
import { listener, soundSwitch } from "./character.js";
import reply from "../jeeves-yes.wav";
import farewell from "../jeeves-bye.wav";
import { compareSessions } from "./activity.js";
import { promptLeadSamples } from "./capture.js";
import { plainWords, wordCandidate, canCompare, displayName, unquote, selection, quickPath, spokenName } from "./links.js";
import { loadPreviousDetector, loadSelection } from "./detector.js";
import { EventBus } from "./events.js?studio=2";
import { AudioCaptureProcessor, FeedbackStateMachine } from "./processors.js";
import { SessionShelf } from "./sessions.js";
import { opinion } from "./opinions.js";
import { practice, endingWords, opening, pauseHint, greeting, inSentence } from "./phrases.js";
import { signals, wakeRow } from "./signals.js";
import { rounds } from "./rounds.js";
import { recorder, contribution } from "./take.js";

// Both entry points share the same player, including after a failed preload.
const film = await import("./intro.js?v=37").catch(() => import("./intro.js?v=37&retry"));
const {playback, showFilm, stopFilm, illustrated, trainingReady, leaveSetup}=film;
const $ = (id) => document.getElementById(id);
const cards = new Map();
const benchmarkHistory={...history,benchmarksByPack};
const bus = new EventBus();
const mic = new AudioCaptureProcessor(bus);
const shelf = new SessionShelf();
const takes = recorder(bus,mic,shelf);
let promptId = null;
const feedback = new FeedbackStateMachine(bus, () => ({promptId}), {eachWake:true});
const face = listener($("face"),film.limited && film.watched ? null : film.deskURL);
const sounds = soundSwitch($("sound"),reply,farewell);
const panel = signals(bus,$("word-tiles"),$("pickup"),$("focus-track"));
const startLabel = "Wake up";
const say = line => "Say “"+unquote(line)+"”";
const args = new URLSearchParams(location.search);
const query = args.get("test");
const requested = selection(args);
const onHomepage=!query && !requested.models && !args.has("phrase");
document.body.classList.toggle("home",illustrated);
// A focused test can replace the illustration with its own instructions.
if (!illustrated) $("live").prepend($("play-intro"));
const saying=$("saying");
const paired=query==="endings", greetingsOnly=query==="greetings", sentencesOnly=query==="sentences";
const special=paired || greetingsOnly || sentencesOnly;
// Invites focus the prompts only. Every game runs the same set of bare
// detectors so a call to one name can expose a false wake on another.
const listening = plainWords;
const words = paired ? endingWords.filter(w=>!requested.models || requested.models.includes(w)) : requested.models || listening;
const variant = "subset";
// A quiet result is attached to its reference word. A false alarm is
// attached to the word that fired, with the reference kept as the prompt.
const quietPrompts = words.map(word=>[word, {
  sir:"I met Sir Ian.", mom:"My mom just called.", oi:"I heard oi twice.", pickles:"I love pickles too.",
  computer:"My computer froze.", iterate:"We can iterate.", jeeves:"She leaves at six.",
}[word] || "I saw "+spokenName(word)+" today.",word==="jeeves"?"neg_conf":"neg_mid"]);
const requests = {
  computer: "Computer, set a timer for five minutes.",
  iterate: "Iterate, switch it off.",
  jeeves: "Jeeves, turn on the lights.",
};
const commandFor=word=>requests[word] || spokenName(word)+", wake up.";
let quiet = query === "quiet", commands = query === "commands", mixed = !query || query === "mix" || special;
const focusedLine=mixed && !special && args.get("phrase");
const deck=practice(words,focusedLine,query);
const currentMode=()=>mixed ? "mix" : quiet ? "quiet" : commands ? "commands" : guide ? "words" : "free";
const negative=()=>quiet || mixed && deck.line(step)?.kind==="negative";
const line=target=>mixed ? deck.line(step).text : quiet ? quietPrompts[step][1] : commands ? commandFor(target) : spokenName(target);
let guide = query !== "free";
$("compare").checked = guide && canCompare(words) && args.get("compare") === "1";
let previous, previousEngine;
let currentWakes = [], previousWakes = [];
const targetWord = () => !guide ? undefined : mixed ? deck.line(step)?.word : quiet ? quietPrompts[step]?.[0] : words[step];
const promptCount = () => mixed ? deck.size() : quiet ? quietPrompts.length : words.length;
function looping() {
  return guide && mixed && promptCount()===6;
}
let starter, mainEngine;
let session = 0, running = false, starting = false, ending = false;
let checking=false,checkedMic=false,signalFrames=0,probeFrames=0;
let between=false, stayMuted=false, interrupted=false;
// A new recording after an app switch starts its timeline at zero,
// even when the player is resuming the third line of a round.
let firstStep=0, promptStart=0, replyUntil=0;
let ratingReady=false;
const series=rounds(shelf,{
  resume() { nextRound(); render(); $("cue").focus({preventScroll:true}); },current:takes.current,
  hold() { if (!running || mic.muted) return false; mute(); return true; },
  release() { if (running && mic.muted) mute(); },
});
try { checkedMic=sessionStorage.getItem("wake.checked")==="yes"; } catch {}
let lastTake, clippedUntil = 0;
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
  playback().pause();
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
let responses = [], resultsText = "";
let missed=false, noteTimer, lastSignal;
let active = [];

function note(message, duration = 0) {
  clearTimeout(noteTimer);
  if (message) ($("results").open ? $("peer-result") : $("mic-help")).before($("notice"));
  $("notice").replaceChildren(spoken(message));
  if (duration) noteTimer = setTimeout(() => { $("notice").textContent = ""; }, duration);
}

function el(tag, className, text = "") {
  const node = document.createElement(tag);
  node.className = className;
  node.append(node.classList.contains("wake") ? text : spoken(text));
  return node;
}

function makeCard(model) {
  const title = model.title ? unquote(model.title.split(" (")[0]) : displayName(model.name);
  const card = el("a", "word-card");
  card.dataset.word = model.name;
  card.href = quickPath([model.name],"mix");
  const meta = el("div", "word-meta");
  const hits = el("span", "hits");
  const status = el("span", "acc", "Ready");
  meta.append(el("span", "dot"), status, el("span", "heard", "Heard"), hits);
  card.append(el("div", "word-name wake", title), meta);
  $("word-grid").append(card);
  cards.set(model.name, { card, hits, title, status, count: 0, model, timer: 0 });
}

function guideLabel() {
  $("compare-options").hidden = !canCompare(words) || Boolean(resultsText) || running || !guide || !words.length;
  $("guide-toggle").setAttribute("aria-pressed", String(guide));
  $("guide-toggle").textContent = guide ? "Switch to free listening" : "Test in order";
  if (running) return;
  const first = words[0];
  const n = promptCount();
  const title = document.querySelector(".intro h1");
  const story=illustrated && mixed && first;
  if (story) {
    if (title.firstChild!==saying) title.replaceChildren(saying);
  } else title.textContent = !first ? "Choose a wake word" : quiet ? "Can you fool me?" : "Can you wake me up?";
  const intro = $("intro");
  const name = word => el("strong","",displayName(word));
  // Put the actual invitation on screen before the permission prompt.
  // A longer list would crowd out the start button on a short phone.
  const names = () => {
    intro.append(name(words[0]));
    if (words.length === 2) intro.append(" and ", name(words[1]));
  };
  $("mic-label").textContent = document.body.classList.contains("setup") ? "Turn on mic" :
    interrupted ? "Resume" : guide ? startLabel : "Start listening";
  intro.hidden=!!story;
  intro.replaceChildren();
  if (story) return;
  if (!first) {
    intro.textContent = "This link doesn’t match an available word.";
  } else if (mixed && paired) {
    intro.append(spoken("Iterate or Iterates? Read "+n+" short lines."));
  } else if (mixed && (greetingsOnly || sentencesOnly)) {
    if (words.length<=2) { names(); intro.append(document.createElement("br")); }
    intro.append(sentencesOnly ? "Read each line. Would you want me to wake up?" :
      "Read each line. I should only wake up when you call me.");
  } else if (mixed) {
    if (words.length<=2) { names(); intro.append(document.createElement("br")); }
    intro.append(n===1 ? "Read one tricky line." : "Read aloud. Was I right to wake up?");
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
}

function showDialog(id) {
  playback().pause();
  $(id).showModal();
  $(id).scrollTop = 0;
}
$("more-open").onclick = () => showDialog("more");

$("film-feedback").onclick=async()=>{
  if (!showFilm(true)) return;
  try { (await import("./film-notes.js?v=19")).review(playback); }
  catch { note("Couldn’t load film notes. Please try again."); }
};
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
  step = right = misses = falseWakes = 0;
  currentWakes = [];
  previousWakes = [];
  responses = [];
  resultsText = "";
  $("results").hidden = true;
  $("results").open = false;
  $("results").before($("playback"));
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
  panel.focus(target);
  promptStart=mic.durationMs();
  ratingReady=false;
  if (!target) return;
  promptId = bus.emit("prompt.shown", {
    index:step-firstStep, total:promptCount()-firstStep, expectedModel:target,
    text:line(target),
    ...(mixed ? {phraseId:deck.line(step).id} : {}),
    kind:mixed ? deck.line(step).kind : quiet ? (quietPrompts[step][2] === "neg_mid" ? "mid_sentence" : "negative") : "positive",
  }).id;
  if (mixed) deck.shown(step);
  hints.cue("prompt",4600);
}

function advance(label, word, ratings=[]) {
  const target = targetWord();
  if (!target) return;
  const prompt = unquote(line(target));
  const choice=opinion(prompt);
  const outcome = choice ? "Feedback only" : { tp: "Correct", tn: "Stayed quiet", fn: "Missed", fp: "False wake" }[label];
  const pass = label === "tp" || label === "tn";
  if (!choice) {
    if (pass) ++right;
    else if (label === "fn") ++misses;
    else if (label === "fp") ++falseWakes;
  }
  const comparison = previous ? [
    "Current · " + describeWakes(currentWakes),
    "Previous · " + describeWakes(previousWakes),
  ] : [];
  if (label === "fp" && !previous && ratings.length===1) comparison.push("Heard " + cards.get(word).title);
  if (ratings.length>1) for (const [name,verdict] of ratings) {
    comparison.push(cards.get(name).title+" · "+({tp:"Correct wake",fp:"False wake",tn:"Stayed quiet",fn:"Missed"})[verdict]);
  }
  responses.push(choice ? {prompt,outcome,comparison:[],label:"vote"} : {prompt,outcome,pass,comparison,label});
  currentWakes = [];
  previousWakes = [];
  if (mixed && !choice) deck.judged(step,ratings);
  bus.emit("prompt.completed", { promptId, index:step-firstStep });
  promptId = null;
  ++step;
  if (step < promptCount()) {
    if (looping()) {
      if (series.sharing) {
        // Seal at the rating, not at Stop. Reset the sample clock and
        // detector together so a replay from zero sees the same triggers.
        void series.save(takes.finish("finished"));
        resetAudio();
        beginRecording();
      } else void series.save(takes.checkpoint());
    }
    return showPrompt();
  }
  if (mixed && !focusedLine) void deck.refresh(starter.sha256);
  // Keep bounded, replayable recordings without breaking the flow of
  // prompts or turning the mic off at a file boundary.
  if (looping() && series.decided) {
    void series.save(takes.finish("finished"));
    return nextRound();
  }

  // Keep the finished scorecard on screen after stopping the mic. No IDs,
  // audio or time stamps belong in a result someone may choose to copy.
  const heading = mixed ? (paired ? "Similar endings" : greetingsOnly ? "Greetings" : sentencesOnly ? "Names in sentences" : "Mixed practice") : quiet ? "False wake checks" : commands ? "Commands" : "Wake words";
  const footer = "Pack " + mainEngine.sha256.slice(0, 10) +
    (previous ? " · Previous " + previous.sha256.slice(0, 10) : "");
  resultsText = [heading, ...responses.flatMap((r) => [r.prompt + " — " + r.outcome, ...r.comparison]), footer].join("\n");
  for (const r of responses) {
    const li = el("li", r.pass ? "pass" : r.label);
    const line = el("span", "", r.prompt);
    for (const detail of r.comparison) line.append(el("small", "comparison", detail));
    li.append(line, el("span", "", r.outcome));
    $("results-list").append(li);
  }
  $("results-list").before($("playback"));
}

$("results").ontoggle = () => {
  if (!$("results").open) return closePlayer();
  const peer = $("peer-result");
  if (!peer.marker) void compareSessions(peer, starter.sha256, round, {
    source:"quick", variant, mode: currentMode(),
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

const ratings = new Map(), rows = new Map();
let lastPause = 0;
function clearFeedback() {
  missed = false;
  ratings.clear();
  rows.clear();
  panel.clear();
  feedback.nextPrompt();
  $("responses").replaceChildren();
  $("choices").replaceChildren();
}

function pauseInput() {
  // A pending answer still refers to the original wake after a pause.
  const time = mic.durationMs();
  if (time > lastPause) {
    bus.emit("capture.paused");
    lastPause = time;
  }
  mainEngine.reset();
  previous?.reset();
  panel.clear();
}
const quietSinceSpeech=()=>mic.durationMs()-Math.max(feedback.lastVoice??0,feedback.lastActivation??0);
const hints=coach(mic,sounds,pauseInput,name=>{
  if (!running || !guide || between || missed || document.querySelector("dialog[open]")) return false;
  if (checking) return name==="guide" && signalFrames>=5;
  if (!promptId || name==="guide" || mic.durationMs()-lastSignal<400) return false;
  if (name==="prompt") return !feedback.hasVoice() && !feedback.pending.size;
  return quietSinceSpeech()>=1600 && (name==="multiple" ? feedback.pending.size>1 :
    feedback.pending.size===1 || feedback.hasVoice());
},updateMicStatus);
$("sound").addEventListener("click",()=>hints.cancel());
function mute() {
  if (!running || between) return;
  mic.mute(!mic.muted);
  if (mic.muted) {
    hints.cancel();
    sounds.silence();
    pauseInput();
  }
  clippedUntil = 0;
  lastSignal = mic.durationMs();
  $("live-note").textContent = "";
  render();
}
$("mute").onclick = mute;
// The level probe is never recorded, rated or run through a word model.
$("begin").onclick=beginTest;
function checkLevel(rms) {
  if (leadRemaining) {
    leadRemaining -= 320;
    if (!leadRemaining) render();
    return;
  }
  panel.input.level(rms);
  if (++probeFrames===250 && signalFrames<5) render();
  if (rms>.002 && signalFrames<5 && ++signalFrames===5) {
    sounds.ready(mic.ctx);
    if (guide) hints.cue("guide",520);
    render();
  }
}
function beginTest() {
  if (!running || !checking || signalFrames<5) return;
  hints.cancel();
  checking=false;
  checkedMic=true;
  try { sessionStorage.setItem("wake.checked","yes"); } catch {}
  sounds.silence();
  const paused=mic.muted;
  if (!paused) mic.mute(true);
  mic.monitor=null;
  panel.clear();
  if (!paused) mic.mute(false);
  showPrompt();
  render();
  $("cue").focus({preventScroll:true});
}

function showProgress(visible) {
  const bar=$("progress"), size=promptCount();
  bar.hidden=!visible || !guide || size<2;
  if (!visible || !guide) return;
  const type=negative() ? "False wake check" : commands ? "Command" : "Phrase";
  const name=type+" "+(step+1)+" of "+size;
  if (bar.getAttribute("aria-valuetext")===name && bar.round===round) return;
  bar.round=round;
  bar.setAttribute("aria-valuetext",name);
  bar.setAttribute("aria-valuenow",step+1);
  bar.setAttribute("aria-valuemax",size);
  bar.replaceChildren(...Array.from({length:size},(_,i)=>el("i",responses[i]?.label || (i===step?"now":""))));
}

function stageRating(event,label,method) {
  const key=event.id;
  if (!feedback.pending.has(key) || !running || checking || between) return;
  hints.cancel();
  if (ratings.get(key)?.label===label) ratings.delete(key);
  else ratings.set(key,{word:event.model,label,id:event.id,method});
  if (feedback.wakes().every(w=>ratings.has(w.id))) submit([...ratings.values()]);
  else render();
}
function showRows(wakes) {
  const list=$("responses");
  const seen=new Map();
  let first=true;
  for (const evt of wakes) {
    const count=1+(seen.get(evt.model)||0);
    seen.set(evt.model,count);
    if (!rows.has(evt.id)) {
      const row=wakeRow(evt,count,stageRating);
      rows.set(evt.id,row);
      list.append(row);
    }
    for (const btn of rows.get(evt.id).querySelectorAll("button")) {
      btn.setAttribute("aria-pressed",String(ratings.get(evt.id)?.label===btn.dataset.rating));
      if (first && !ratings.has(evt.id)) btn.setAttribute("aria-keyshortcuts",btn.dataset.rating==="tp" ? "J" : "K");
      else btn.removeAttribute("aria-keyshortcuts");
    }
    if (!ratings.has(evt.id)) first=false;
  }
}

function updateMicStatus() {
  const paused=running && mic.muted && !between;
  const playing=running && !leadRemaining && !between && !checking;
  const action=paused ? "Unmute" : "Mute";
  $("mute-label").textContent=action;
  const status=between ? "Microphone paused between rounds" : paused ? "Mic muted" : mic.coaching ? "Mic paused during tip" : checking ? "Mic check" : "Recording locally";
  $("mute").title=status+" · "+action+" (Space)";
  $("mic-status").textContent=running ? status : "";
  $("mic-btn").setAttribute("aria-label",running ? "Stop" : $("mic-label").textContent);
  $("mute").setAttribute("aria-label",action+" microphone");
  $("live").classList.toggle("warming",running && !!leadRemaining);
  $("live").classList.toggle("on",playing && !paused && !mic.coaching);
  const pickup=$("listening-level");
  if (mic.coaching) pickup.dataset.tip=status;
  else delete pickup.dataset.tip;
  $("live-note").textContent=leadRemaining && !paused ? "Waiting for microphone audio…" : "";
}
function render() {
  guideLabel();
  const completed=guide && Boolean(resultsText);
  if (running && completed && !between) {
    if (looping()) {
      void checkpoint();
      sounds.finish();
    } else endGame("finished");
    return;
  }
  const visible=running && !leadRemaining && !between;
  const playing=visible && !checking;
  const paused=running && mic.muted && !between;
  const target=targetWord();
  const wakes=feedback.wakes();
  const first=wakes[0];
  const hit=checking ? signalFrames>=5 : Boolean(first);
  const batch=playing && wakes.length>1;
  document.body.classList.toggle("checking",checking);
  document.body.classList.toggle("finished",completed && !between);
  document.body.classList.toggle("between",between);
  $("giving").hidden=!playing || !looping();
  $("mic-btn").setAttribute("aria-keyshortcuts",running ? "T" : "Enter");
  document.body.classList.toggle("paused",paused);
  document.body.classList.toggle("woke",running && hit);
  document.body.classList.toggle("batch",Boolean(batch));
  $("mute").hidden=!running || between;
  updateMicStatus();
  scores?.pause(running || starting || completed || interrupted);
  document.body.classList.toggle("interrupted",interrupted);
  document.body.classList.toggle("home",illustrated && !interrupted);
  $("paused-title").hidden=$("end-pause").hidden=!interrupted;
  $("end-pause").disabled=starting;
  $("welcome").hidden=running || completed || interrupted;
  // The speaker switches spoken hints and detector replies. The film has its own controls.
  if (illustrated) {
    const before=running ? $("share") : $("film-feedback");
    if ($("sound").nextElementSibling!==before) before.before($("sound"));
  }
  $("share").hidden=completed;
  $("more-lines").hidden=!completed || between;
  if (completed) $("more-lines").href=quickPath(words,"mix",$("compare").checked);
  $("controls").hidden=starting;
  $("deck").hidden=!visible && !completed;
  $("extra-test").hidden=$("results").hidden=!completed || between;
  $("guide-toggle").disabled=running || starting;
  $("film-feedback").hidden=$("film-menu").hidden=running || starting || completed || interrupted;
  $("listening-level").hidden=!visible || missed;
  $("signals").hidden=!playing || missed;
  $("signals").querySelector("summary").inert=checking || paused;
  $("word-tiles").hidden=checking || paused;
  $("focus-track").hidden=checking;
  showProgress(playing && !looping());
  if (!visible && !completed) {
    face.pose(document.body.classList.contains("setup") ? "listen" : running && !paused ? "wait" : "sleep");
    return;
  }
  $("test-next").textContent=quiet ? "Try names" : "Check false wakes";
  $("test-commands").textContent=commands ? "Try names" : "Try commands";
  $("begin").hidden=!(checking && hit);
  // Reserve the decision area while people read. Multiple activations
  // get separate controls, including repeated names.
  const single=playing && !missed && !batch && (hit || Boolean(promptId));
  $("judge").hidden=$("outcome").hidden=!single;
  $("responses").hidden=!batch || missed;
  if (batch) showRows(wakes);
  const teaching=playing && guide && !!target && !missed;
  const salutation=teaching && greeting(line(target));
  const preference=teaching && opinion(line(target));
  $("rule").hidden=!teaching;
  if (teaching) {
    const tokens=line(target).toLowerCase().match(/[a-z]+/g) || [];
    const rule=preference ? "You decide · feedback only" :
      salutation || inSentence(line(target)) ?
      (!negative() ? "Calling by name → should wake up" :
        tokens.includes(target) ? "Just a mention → should stay asleep" : "Different word → should stay asleep") :
      feedback.twoSentences ?
      (!negative() ? "Second sentence → should wake up" :
        tokens.includes(target) ? "Just a mention → should stay asleep" : "Similar sound → should stay asleep") :
      !negative() ? "Name first → should wake up" :
      tokens.at(-1)===target ? "Name last → should stay asleep" :
      tokens.includes(target) ? "Name in the middle → should stay asleep" :
      "Different word → should stay asleep";
    if ($("rule").textContent!==rule) $("rule").textContent=rule;
  }
  if (single) {
    const text=first ? cards.get(first.model).title+" woke up" : "Stayed asleep";
    if ($("outcome").textContent!==text) $("outcome").replaceChildren(spoken(text));
    const ask=preference && !first;
    $("judge").setAttribute("aria-label",text+". "+(ask ? "Should I wake up?" : first ? "Was that right?" : "Did you call it?"));
    // A bare “Correct” can sound like a question about how the player read
    // the line. Ask about their intent. Never infer a vote from the script.
    // A visitor may have loaded the previous markup before playing the film.
    ($("match-label") || $("correct").lastChild).textContent=first ? "Correct" : ask ? "Stay asleep" : "Just talking";
    $("error-label").textContent=first ? "False alarm" : ask ? "Wake up" : "It missed me";
    for (const id of ["correct","incorrect"]) $(id).disabled=paused && !hit && !feedback.hasVoice();
  }
  $("answer").hidden=!single && !batch;
  $("question").hidden=!single && !batch;
  promptPhase();
  $("choices").hidden=!missed;
  $("missed").hidden=!playing || guide || hit;
  $("missed").textContent=missed ? "Cancel" : "Missed a word?";
  $("prompt-options").hidden=$("missed").hidden;
  face.pose(completed ? "finish" : paused ? "sleep" : missed ? "think" : hit ? "heard" : promptId ? "sleep":"listen");

  let cue, hint="";
  if (between) {
    cue="Help train these words?";
  } else if (completed) {
    const rated=right+misses+falseWakes;
    cue=looping() || !rated ? "Thanks for helping!" : rated>1 ? "I got "+right+" of "+rated+" right" :
      right ? "I got it right!" : misses ? "I missed it" : "I woke up by mistake";
  } else if (checking) {
    cue=hit ? "Mic works!" : say("hello");
    hint=hit ? "" :
      probeFrames>=250 ? "Still quiet. Check your mic or move closer." : "A quick mic check. Nothing saved.";
  } else if (missed) {
    cue="What did you say?";
  } else if (target) {
    cue=say(line(target));
    const pronunciation=wordCandidate(target)?.pronunciation;
    if (pronunciation && line(target).toLowerCase().includes(target))
      hint=pronunciation;
  } else {
    cue="Say a wake word";
  }
  $("announced").textContent=batch ?
    wakes.map(e=>cards.get(e.model).title).join(", ")+" activated" : "";
  $("cue").classList.toggle("sr-only",!cue);
  if ($("cue").textContent!==cue) {
    const lead=feedback.twoSentences && opening(cue);
    if (lead) $("cue").replaceChildren(spoken(lead),document.createElement("br"),spoken(cue.slice(lead.length)));
    else if (salutation) {
      // A greeting belongs to the sentence, even on archived “OK” links.
      const from=cue.indexOf(salutation)+salutation.length;
      $("cue").replaceChildren(cue.slice(0,from),spoken(cue.slice(from)));
    }
    else $("cue").replaceChildren(spoken(cue));
    $("cue").dataset.long=String(cue.length>23);
    if (playing && !matchMedia("(prefers-reduced-motion:reduce)").matches)
      $("cue").animate?.([{opacity:.45,transform:"translateY(4px)"},{opacity:1,transform:"none"}],{duration:200,easing:"ease-out"});
  }
  if ($("hint").textContent!==hint) $("hint").replaceChildren(spoken(hint));
}

// This is a cue to answer, never a timeout or an automatic vote. The
// detector can still replace silence with a wake until the player rates it.
function promptPhase() {
  const state=$("deck").dataset;
  let phase="answer";
  if (promptId && !feedback.pending.size && !between && !checking && !missed) {
    // Give pauses between words some room. Once the buttons appear, keep
    // them in place for the rest of this prompt, even if speech resumes.
    const now=mic.durationMs();
    const beforeSecond=feedback.twoSentences && feedback.secondVoice===null;
    if (feedback.hasVoice()) {
      ratingReady ||= mic.muted || feedback.readyToRate();
      phase=ratingReady ? "quiet" : "voice";
    } else if (mic.muted) phase="muted";
    else {
      // A player with a silent mic can still report a miss.
      ratingReady ||= now-promptStart>=(beforeSecond ? 5200 : 2800);
      phase=ratingReady ? "low" : "read";
    }
  }
  const ask=mixed && promptId && !feedback.pending.size && opinion(deck.line(step)?.text);
  if (state.phase===phase && state.multi===String(feedback.pending.size>1) && state.ask===String(!!ask)) return;
  state.ask=String(!!ask);
  state.phase=phase;
  state.multi=String(feedback.pending.size>1);
  $("question").textContent=feedback.pending.size>1 ? "Rate each wake-up" :
    ask ? "Should I wake up?" : phase==="low" ? "Still asleep. Did you call it?" : phase==="quiet" ? "Did you call it?" : "Was that right?";
  $("turn-tip").textContent=phase==="muted" ? "Mic muted" : phase==="voice" ? "I hear you…" :
    !feedback.twoSentences ? "Listening…" :
    pauseHint(deck.line(step)?.text) ? "Pause a second between sentences" : "Read both sentences naturally";
}

function submit(decisions) {
  if (!running || checking || between || !decisions.length) return;
  if (feedback.wakes().some(e=>!decisions.some(d=>d.id===e.id))) return;
  const saved=[], choice=mixed && promptId && opinion(deck.line(step)?.text);
  for (const {word,label,id,method,unheard} of decisions) {
    if (unheard) bus.emit(label==="fn" ? "ui.reported_miss" : "ui.reported_quiet",{model:word,promptId});
    else if (!feedback.rate(word,label,decisions.length>1,id,method)) continue;
    if (!choice) tally[label]++;
    saved.push([word,label]);
  }
  if (!saved.length) {
    $("hint").textContent=mic.muted ? "Unmute to speak." : "Say the line first.";
    return;
  }
  // One result per prompt, one explicit label per rated activation.
  const result=saved.find(([,label])=>label==="fn") || saved.find(([,label])=>label==="fp") || saved[0];
  if (promptId) hints.answered(saved.length>1);
  clearFeedback();
  advance(result[1],result[0],saved);
  note("");
  render();
  if (running) $("cue").focus({preventScroll:true});
}
// A late detection can arrive between touch-down and touch-up. Never
// apply a tap (or the second half of a double tap) to a different result.
const resultId=()=>feedback.wakes()[0]?.id || promptId;
let lastClick=-Infinity;
for (const [id,correct] of [["correct",true],["incorrect",false]]) {
  const button=$(id);
  let pressed;
  button.onpointerdown=()=>{ pressed=resultId(); };
  button.onclick=event=>{
    if ($("judge").hidden || !running || checking || between) return;
    const down=pressed;
    pressed=null;
    if (event.detail && down && down!==resultId()) return;
    if (event.detail>1 && performance.now()-lastClick<350) return;
    lastClick=performance.now();
    const [wake]=feedback.wakes();
    if (wake) return stageRating(wake,correct?"tp":"fp");
    if (!promptId || mic.muted && !feedback.hasVoice()) return;
    submit([{word:targetWord(),label:correct?"tn":"fn",unheard:!feedback.hasVoice()}]);
  };
}
$("missed").onclick=()=>{
  if (missed) { missed=false; render(); return; }
  if (!feedback.hasVoice()) {
    $("hint").textContent="Say a word first.";
    return;
  }
  missed=true;
  const choices=$("choices");
  choices.replaceChildren();
  for (const word of active) {
    if (feedback.wakes().some(e=>e.model===word)) continue;
    const btn=el("button","btn",cards.get(word).title);
    btn.dataset.missed=word;
    btn.type="button";
    btn.onclick=()=>submit([{word,label:"fn"}]);
    choices.append(btn);
  }
  render();
};

function changeTest(mode) {
  interrupted=false;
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
$("rehearse").onclick=()=>{ checkedMic=false; void start(); };
$("test-next").onclick = () => void start(quiet ? "words" : "quiet");
$("test-commands").onclick = () => void start(commands ? "words" : "commands");
let picked;
function updatePick() {
  const all = picked.length === plainWords.length;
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
for (const name of ["", ...plainWords]) {
  const chip = el("button","btn",name ? displayName(name) : "All words");
  chip.type = "button";
  chip.dataset.word = name;
  chip.onclick = () => {
    if (!name) picked = [...plainWords];
    else if (picked.length === plainWords.length) picked = [name];
    else if (picked.length === 1 && picked.includes(name)) picked = [...plainWords];
    else picked = plainWords.filter(w => picked.includes(w) !== (w === name));
    updatePick();
  };
  $("pick-words").append(chip);
}
$("pick-more").onclick = () => {
  $("more").close();
  picked = words.filter(w=>plainWords.includes(w));
  if (!picked.length) picked=[...listening];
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
  const mode = mixed && special ? query : currentMode()==="words" ? "1" : currentMode();
  const compare = guide && $("compare").checked;
  if (onHomepage && mode==="mix" && !compare) return {path:"/",title:document.title};
  return {
    path: quickPath(words, mode, compare)+(mixed && focusedLine && deck.focused() ? "&phrase="+focusedLine : ""),
    title: "Try " + words.map(displayName).join(" · ") + (compare ? " · Compare versions" : ""),
  };
}
function manualCopy(text) {
  ($("results").open ? $("notice") : $("mic-help")).after($("copy-url"));
  $("copy-url").hidden = false;
  $("copy-url").value = text;
  $("copy-url").select();
}

$("copy-test").onclick = async () => {
  const url = location.origin + invitation().path;
  if (starting) { stop(); micHelp(); }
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
  const total = right + misses + falseWakes;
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

bus.on("detector.activated", ({model:word,chime})=>{
  hints.cancel();
  const c=cards.get(word);
  c.hits.textContent=String(++c.count)+"×";
  c.card.classList.add("hit");
  clearTimeout(c.timer);
  c.timer=setTimeout(()=>c.card.classList.remove("hit"),1000);
  missed=false;
  render();
  if (chime==="yes") face.reply();
});
bus.on("ui.expired", ({activationEventId:id})=>{
  rows.get(id)?.remove();
  rows.delete(id);
  ratings.delete(id);
  render();
});

bus.on("audio.chunk", ({samples16k:frame,rms:level,tMs})=>{
  if (!running || between) return;
  if (level>.0025) lastSignal=tMs;
  if (leadRemaining) {
    leadRemaining-=frame.length;
    if (!leadRemaining) {
      showPrompt();
      render();
    }
  }
  if (!leadRemaining && !missed && !feedback.pending.size) {
    // Eyes droop in a quiet room. The detector continues to listen.
    face.pose(promptId || tMs-lastSignal>3400 ? "sleep" : "listen");
    let clipped=0;
    for (const v of frame) if (v===32767 || v===-32768) clipped++;
    if (clipped>=8) clippedUntil=tMs+1500;
    const status=tMs<clippedUntil ? "Too loud. Move back a little." : "";
    if ($("live-note").textContent!==status) $("live-note").textContent=status;
  }
  const compareNow=previous && targetWord() && !missed;
  if (previous) {
    previous.feed(frame);
    if (compareNow && previousWakes.length<5) {
      previous.names.forEach((word,i)=>{ if (previous.triggered(i)) previousWakes.push(word); });
    }
  }
  if (guide && promptId && !feedback.pending.size) promptPhase();
  if (guide && promptId && (feedback.hasVoice() || feedback.pending.size) && quietSinceSpeech()===1600)
    hints.cue(feedback.pending.size>1 ? "multiple" : "judge",750);
  mainEngine.feed(frame);
  // Schedule a single reply before rendering the meters or feedback rows.
  // Every fired model still gets its own independently rateable event.
  const fired=[];
  mainEngine.names.forEach((_,i)=>{ if (mainEngine.triggered(i)) fired.push(i); });
  const chime=fired.length && sounds.wake(mic.ctx);
  if (chime==="yes") replyUntil=tMs+700;
  mainEngine.names.forEach((word,i)=>{
    const score=mainEngine.smooth(i);
    bus.emit("detector.frame",{model:word,smooth:score});
    if (!fired.includes(i)) return;
    if (compareNow && words.includes(word) && currentWakes.length<5) currentWakes.push(word);
    const model=mainEngine.models[i];
    bus.emit("detector.activated",{
      ...(chime && i===fired[0] ? {chime} : {}),
      modelIdx:i, model:word, threshold:Number(model.threshold.toFixed(3)),
      route:model.route, score:Number(score.toFixed(4)), promptId, countdownMs:8000,
    });
  });
});

function beginRecording() {
  firstStep=step;
  const mode = currentMode();
  takes.begin({
    capture:"live",
    models:mainEngine.models, transcription:false, participant:"",
    scriptId:"quick-"+mode, pack_sha256:mainEngine.sha256, release_sha256:starter.sha256,
  },round,firstStep);
}

// Keep the permission grant between rounds, but disable the actual track
// and finish the WAV before asking for a decision. A late save cannot
// resume capture or send anything after Stop, interruption or tab switch.
async function checkpoint() {
  const id=session;
  between=true;
  stayMuted=mic.muted;
  mic.mute(true);
  ending=true;
  render();
  try {
    const rec=await takes.finish("finished");
    if (id!==session || !between) {
      if (rec && !running) {
        lastTake=rec;
        $("play-local").hidden=false;
        await donate.finish(rec,"finished");
      }
      return;
    }
    if (!rec) throw Error("Missing recording");
    lastTake=rec;
    series.offer(rec);
    $("cue").focus({preventScroll:true});
  } catch {
    if (id===session) { stop(); note("Recording interrupted. Check History."); film.fault("save"); }
  } finally { ending=false; }
}
function resetAudio() {
  // A quick tap can split a file while “yes” is still audible. Do not
  // let the new recording inherit the reply without its exclusion event.
  mic.drain=Math.max(mic.drain,16*(replyUntil-mic.durationMs()));
  replyUntil=0;
  lastPause=lastSignal=clippedUntil=0;
  mic.resetRecording();
  feedback.reset();
  mainEngine.reset();
  previous?.reset();
}
function nextRound() {
  if (!running || document.hidden) return;
  if (shelf.unsaved.size>=3) {
    stop();
    note("Storage unavailable. Save the local copies in History.");
    film.fault("save");
    return;
  }
  lastTake=null;
  if (between && !stayMuted) mic.mute(false);
  between=false;
  resetAudio();
  if (!mixed) {
    quiet=commands=false;
    mixed=true;
    void deck.refresh(starter.sha256);
  }
  restartGuide();
  beginRecording();
  showPrompt();
}

async function finish(reason) {
  ending = true;
  const wasUploading=series.sharing;
  donate.seal();
  try {
    lastTake = await takes.finish(reason);
    // After a submitted line the next recording may be mere silence.
    // Keep it local. The receipt is the one summary the player needs.
    if (!lastTake || wasUploading && !lastTake.events.some(e=>e.type==="prompt.completed")) return donate.clear();
    $("play-local").hidden = false;
    await donate.finish(lastTake,reason);
  } catch { note("Check History for the last local copy."); }
  finally { ending = false; }
}

function endGame(reason) {
  stop(reason);
  sounds.goodbye();
}

function stop(reason = "stopped") {
  ++session;
  hints.cancel();
  sounds.silence();
  mic.stop();
  if (running && !between) void finish(reason);
  if (between) donate.seal();
  if (between && lastTake) {
    $("play-local").hidden=false;
    void donate.finish(lastTake,"finished");
  }
  series.end();
  between=false;
  if (starting) film.setupStatus(invite());
  starting = running = false;
  checking=false;
  mainEngine?.reset();
  previous?.reset();
  previous = null;
  $("compare").disabled = !canCompare(words);
  clearFeedback();
  document.body.classList.remove("listening");
  leadRemaining = 0;
  $("live").classList.remove("on", "warming");
  $("live").prepend($("mic-btn"));
  $("live-note").textContent = "";
  $("mic-label").textContent = startLabel;
  $("mic-btn").disabled = !starter;
  cards.forEach((c) => {
    c.card.classList.remove("hit", "active");
    c.status.textContent = "Ready";
  });
  render();
}

const canCapture=()=>Boolean(navigator.mediaDevices?.getUserMedia && (window.AudioContext || window.webkitAudioContext));
// Try capture in the current browser first. Embedded browsers on the
// same OS can have completely different permission policies.
const inApp=/Twitter|XClient|TWTR|X for iPhone|FBAN|Instagram|; wv\)/i.test(navigator.userAgent) ||
  /^(twitter|x)$/i.test(args.get("via") || args.get("utm_source")) ||
  /(^|\.)t\.co$/.test(document.referrer && new URL(document.referrer).hostname);
function micHelp(denied=false) {
  const browser=/Android/i.test(navigator.userAgent)?"Chrome":"Safari";
  $("mic-help").hidden=false;
  const blocked=inApp || !canCapture();
  document.body.classList.toggle("blocked",blocked);
  $("mic-instructions").textContent=blocked
    ? "This browser can’t use the mic. Paste the link in "+browser+" to play."
    : "If it’s blocked here, open this link in Safari or Chrome.";
  if (blocked) {
    if (saying.isConnected) {
      $("mic-instructions").textContent="This browser can’t use the mic. Open in "+browser+" to train with us.";
    } else document.querySelector(".intro h1").textContent="Open in "+browser;
    $("mic-label").textContent="Try mic again";
    $("mic-btn").setAttribute("aria-label","Try mic again");
    note("");
  } else note(denied ? "Allow microphone access to play." : "The mic isn’t available here.");
}
// On a slow link, use the rest of the film to get the detectors ready.
// A Skip joins that exact promise. Never open or queue the mic for it.
let preparing, progress=0;
const invite=()=>checkedMic ? "Tap the mic to play" : "Tap the mic, then say “hello”";
function loadingWords(value) {
  progress=value;
  if ($("preflight").hidden) return;
  film.setupStatus(value===100 ? "Checking wake words…" : "Loading wake words…",
    {busy:true,percent:value<100 ? value : 0});
}
function prepareWords() {
  if (mainEngine || !starter || !canCapture()) return;
  loadingWords(progress);
  if (preparing) return;
  preparing=loadSelection(listening.map(word=>cards.get(word).model),starter,loadingWords)
    .then(engine=>{mainEngine=engine;})
    .catch(()=>{ /* A failed background fetch can be retried at mic check. */ })
    .finally(()=>{
      preparing=null;
      progress=0;
      if ($("preflight").hidden || starting) return;
      if (!mainEngine) {
        film.fault("models");
        return film.setupStatus("Download failed. Tap to retry.",{retry:prepareWords});
      }
      film.setupStatus(invite());
      showScores();
    });
}
function showScores() {
  try { scores ??= home(requested.models || plainWords,starter.sha256,benchmarkHistory); }
  catch { /* A missing chart must never disable the mic. */ }
}
async function start(mode) {
  $("more").close();
  if (running || starting || preparing || !starter) return;
  if (!film.watched) return $("play-intro").click();
  if (ending || donate.busy()) return note("Finishing the previous test…",1500);
  if (shelf.unsaved.size >= 3) return note("Storage unavailable. Save your recordings before starting another test.");
  stopFilm();
  closePlayer();
  donate.clear();
  lastTake = null;
  $("play-local").hidden = true;
  promptId = null;
  feedback.reset();
  const id = ++session;
  sounds.prepare();
  if (mode) changeTest(mode);
  else if (interrupted) {
    // Keep the deck and the current prompt, never the interrupted audio,
    // pending activation, partial comparison or permission to upload.
    currentWakes=[];
    previousWakes=[];
    round=crypto.randomUUID();
  } else restartGuide();
  starting = true;
  document.body.classList.remove("blocked");
  lastPause=0;
  signalFrames=probeFrames=0;
  $("mic-help").hidden = $("copy-url").hidden = true;
  if (window.scrollY) window.scrollTo(0,0);
  $("copy-test").textContent = "Copy test link";
  render();
  $("mic-label").textContent = "Getting ready…";
  film.setupStatus("Starting mic…",{busy:true});
  $("compare").disabled = true;
  $("guide-toggle").disabled = true;
  note("");
  const recovery=setTimeout(()=>{
    if (starting && id===session && !mic.stream) {
      $("mic-help").hidden=false;
      $("mic-instructions").textContent="No mic prompt? Open this link in "+
        (/Android/i.test(navigator.userAgent)?"Chrome.":"Safari.");
    }
  },6500);
  let failedPart="audio";
  try {
    if (!canCapture()) throw new Error("Microphone access unavailable.");
    const began=performance.now();
    const loadMain=mainEngine || loadSelection(listening.map(word=>cards.get(word).model),starter,value=>{
      // Timing estimates can miss a slowdown after permission was tapped.
      if (id===session && starting && performance.now()-began>750) loadingWords(value);
    }).catch(err=>{failedPart="models";throw err;});
    const compare = guide && $("compare").checked;
    const reference = compare ? previousEngine || loadPreviousDetector(words).catch(() => null) : null;
    const ready = Promise.all([loadMain,reference]);
    await mic.start(reason => {
      if (id !== session) return;
      if (reason==="interrupted") return interrupt();
      stop(reason);
      note("Five-minute test saved.");
    },ready);
    const [engine,old] = await ready;
    if (id !== session) return;
    $("mic-help").hidden=$("copy-url").hidden=true;
    mainEngine = engine;
    previous = old;
    if (old) {
      previousEngine = old;
      previous.reset();
    } else if (compare) {
      note("The previous version couldn’t load. Testing the current pack only.");
    }
    active = engine.names;
    engine.reset();
    for (const word of active) {
      const c = cards.get(word);
      c.sha256 = engine.sha256;
      c.count = 0;
      c.hits.textContent = "";
      c.card.classList.add("active");
      c.status.textContent = "Getting ready…";
    }
    series.start();
    beginRecording();
    starting = false;
    lastSignal = clippedUntil = replyUntil = 0;
    running = true;
    interrupted=false;
    leaveSetup();
    document.body.classList.add("listening");
    leadRemaining=promptLeadSamples;
    panel.load(engine.models);
    checking=!checkedMic;
    if (checking) mic.monitor=checkLevel;
    $("stop-slot").append($("mic-btn"));
    $("mic-label").textContent="Stop";
    $("mic-btn").blur();
    render();
  } catch (err) {
    if (id !== session) return;
    stop();
    const denied=err.name==="NotAllowedError" || err.name==="SecurityError";
    if (!denied && canCapture() && !document.hidden && err.name!=="AbortError") film.fault(failedPart);
    if (denied || !canCapture() || inApp || ["NotReadableError","NotFoundError","AbortError"].includes(err.name)) micHelp(denied);
    else note("Couldn’t start listening. "+err.message);
  } finally {
    clearTimeout(recovery);
    if (id === session) $("mic-btn").disabled = false;
  }
}

function activate(tap,greeting=false) {
  if (running) return endGame("stopped");
  if (!tap) {
    // Match the spoken mic check in the last frames. An early Skip can
    // reuse this tab’s successful check, but still needs a tap to listen.
    if (greeting) checkedMic=false;
    $("preflight").querySelector("h2").textContent=checkedMic ? "Your turn" : "Mic check";
    film.setupStatus(invite());
    face.pose("listen");
    // The scorecards are below the mic check. Keep their chart library
    // and live subscription out of the cover and the opening frames.
    if (film.limited && canCapture() && !mainEngine) return prepareWords();
    showScores();
    if (!canCapture()) {
      $("mic-btn").hidden=true;
      micHelp();
    }
    return;
  }
  if (film.limited && !mainEngine && canCapture()) return prepareWords();
  void start();
}
// WebKit can suspend the audio context before it hides the document,
// or end the track after hiding it. Handle every active word as one interruption.
// Release the hardware immediately. Only Resume opens a fresh stream.
function interrupt() {
  if (!running && !starting) return;
  interrupted=!between && !resultsText;
  if (interrupted) {
    leaveSetup();
    note("");
    $("mic-help").hidden=$("copy-url").hidden=true;
  }
  stop("interrupted");
  if (interrupted && !document.hidden) $("paused-title").focus({preventScroll:true});
}
$("end-pause").onclick=()=>{
  if (!interrupted) return;
  interrupted=false;
  sounds.goodbye();
  note("");
  render();
  $(illustrated ? "play-intro" : "mic-btn").focus({preventScroll:true});
};
window.addEventListener("pagehide", interrupt);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) return;
  player.pause();
  playback().pause();
  interrupt();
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
      " · Last 30 days, selected-word tests." +
      (totals.truncated ? " Recent reports only." : "");
  } catch {
    controller.abort();
    $("ratings").hidden = true;
    $("ratings-status").textContent = "Couldn’t load ratings. Try again.";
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
async function boot(idx) {
  starter = idx.packs.find((p) => p.id === "iterate-pack");
  if (!starter?.models.length) throw new Error("Missing starter pack");
  if (requested.unknown) note("Some names are unavailable. Try the full game.");
  if (!words.length) { starter = null; $("mic-btn").disabled=true; return; }
  for (const model of idx.models) if (listening.includes(model.name)) makeCard(model);
  if (listening.some(word => !cards.has(word))) throw new Error("Incomplete catalog");
  $("word-count").textContent = listening.length;
  $("pack-title").textContent = "Listening for";
  $("say-example").replaceChildren(spoken(say(commandFor(words[0]))+" Pause before the wake word."));
  for (const a of document.querySelectorAll(".stats-link")) a.href = "/dashboard?words=" + words.join(",");
  for (const a of document.querySelectorAll(".more-tests a")) a.href = quickPath(words, new URL(a.href).searchParams.get("test"));
  if (mixed && !paired) {
    const ready=film.engaged.then(()=>deck.refresh(starter.sha256));
    if (focusedLine) {
      await ready;
      guideLabel();
      if (!deck.focused()) note("That line is unavailable. Try this mix instead.");
    }
  }
  $("community").hidden = false;
  if (location.hash==="#mic") {
    // Consume the standalone player's handoff once. Refreshing or sharing
    // this page should still begin on the same Play screen as a new visit.
    window.history.replaceState(window.history.state,"",location.pathname+location.search);
    document.body.classList.add("setup");
    $("preflight").hidden=false;
    guideLabel();
    $("mic-btn").setAttribute("aria-label","Turn on mic");
  }
  trainingReady(activate,prepareWords);
}
boot(catalog).catch(() => {
  starter = null;
  film.trainingFailed();
});
