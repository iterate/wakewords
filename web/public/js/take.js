import { spoken } from "./words.js";
// A test has one private timeline. Its public projection gets only a word,
// outcome and short-lived edit tokens. It never sees the audio or take ID.
import { allModels } from "./links.js";
import { closeTimeline, labelOf, publicConsent } from "./recording.js";
import { studioRating } from "./activity.js";
import { shareRecording,receiptStatus } from "./sessions.js";
import { speakerId } from "./feedback.js";
import { conditions, testConditions } from "./conditions.js";
import { previewRecording, previewChanged } from "./preview.js";

export function recorder(bus, mic, shelf, onSave = () => {}) {
  let take, prompt, timed, nextSave, saving, position;
  // Snapshot both streams before the first await. Another take can start
  // immediately, even if a checkpoint is still being written to IndexedDB.
  const save = async (rec, reason, prior) => {
    const events = closeTimeline(bus.getPersistedEvents(), mic.durationMs(), reason);
    const audio = await mic.exportWavBlob().arrayBuffer();
    if (prior) await prior;
    rec.events = events;
    rec.audio = audio;
    rec.saved = await shelf.save(rec);
    if (take === rec) onSave(rec);
  };
  function checkpoint() {
    const rec=take;
    if (!rec || !mic.totalSamples) return;
    const update=save(rec,"checkpoint",saving).then(()=>rec.saved,()=>false);
    saving=update;
    update.then(()=>{ if (saving===update) saving=null; });
    return update;
  }
  // The first three seconds are enough to recover a short test. Bound
  // repeated WAV writes as the recording grows.
  bus.on("audio.chunk", ({tMs}) => {
    if (!take || saving || tMs < nextSave) return;
    nextSave = tMs + Math.min(30000, Math.max(8000,tMs/6));
    checkpoint();
  });
  bus.on("prompt.shown", evt => { prompt = evt; timed = false; });
  bus.on("prompt.completed", () => { prompt = null; });
  // A player can report a miss even if the mic picked up no speech.
  // It counts in the scores without creating a training clip of silence.
  const outcomes={...labelOf,"ui.reported_miss":"fn","ui.reported_quiet":"tn"};
  for (const type of ["detector.activated", ...Object.keys(outcomes)]) {
    bus.on(type, evt => {
      if (!take || !allModels.includes(evt.model)) return;
      const triggered = type === "detector.activated" || Boolean(evt.activationEventId);
      // One interval on the unmuted sample clock, even when several heads
      // wake together. Neither a replay edit nor a wake alone adds effort.
      const label=outcomes[type];
      let effort;
      if (label && prompt && !timed && evt.tMs>prompt.tMs) {
        effort={position:position+prompt.index,workMs:Math.min(300000,Math.max(100,Math.round((evt.tMs-prompt.tMs)/100)*100))};
        timed=true;
      }
      studioRating(take, { id:evt.activationEventId || evt.id, model:evt.model, triggered, prompt, effort }, label);
      if (triggered && !evt.activationEventId) return;
      const last = take.events.at(-1).durationMs || 0;
      nextSave = Math.min(nextSave, Math.max(last + Math.min(15000, Math.max(3000, evt.tMs/8)),evt.tMs+1200));
    });
  }
  return {
    begin(settings, round = crypto.randomUUID(), offset = 0) {
      // Effort is keyed by the game round and line, independently of WAV boundaries.
      position=offset;
      nextSave = 3000;
      prompt = null;
      bus.startClock(() => mic.durationMs());
      const id = crypto.randomUUID();
      bus.emit("session.started", { sessionId:id, inputRate:mic.ctx.sampleRate, ...settings });
      take = { id, round, details:{}, events:bus.getPersistedEvents() };
      return take;
    },
    current:()=>take,checkpoint,
    async finish(reason) {
      const rec = take;
      take = null;
      if (!rec || !mic.totalSamples) return null;
      const done = save(rec, reason, saving);
      mic.recordedChunks = [];
      await done;
      return rec;
    },
  };
}

// A retry reuses the exact bytes and receipt key. The pending flag also
// locks edits after a lost acknowledgement, including after a reload.
export async function donate(rec, shelf, permitted=()=>true) {
  if (rec.receipt) return;
  rec.speaker_id ??= speakerId();
  rec.pending = true;
  rec.saved = await shelf.save(rec);
  if (rec.stale) { rec.pending = false; return; }
  if (!permitted()) {
    rec.pending=false;
    rec.saved=await shelf.save(rec);
    return;
  }
  rec.receipt = await shareRecording(rec);
  rec.pending = false;
  rec.saved = await shelf.save(rec);
}

// One explicit choice per take, shared by short tests and custom scripts.
// Until a normal stop, the choice is revocable and nothing has been sent.
export function contribution(root, shelf, {resultEditor, onStale} = {}) {
  const dialog = document.createElement("dialog");
  dialog.className = "permission";
  dialog.setAttribute("aria-labelledby","donation-title");
  dialog.innerHTML = `<h2 id="donation-title" tabindex="-1" autofocus>Publish voice clips?</h2>
    <div class="permission-info">
      <p id="scope"></p>
      <p>OpenAI’s Astra checks training clips. Anyone can reuse rated clips (up to 2.5 s) and labels under <a href="https://creativecommons.org/publicdomain/zero/1.0/" target="_blank" rel="noreferrer">CC0</a>, even commercially. Get everyone’s permission.</p>
      <button type="button" class="preview-link" aria-haspopup="dialog"></button>
      <details><summary>Accent and room (optional)</summary></details>
    </div>
    <button type="button" id="give"></button>
    <button type="button" id="keep">Keep it local</button>`;
  document.body.append(dialog);
  const find = id => dialog.querySelector(id);
  const fields = find("details");
  const action = root.querySelector("button");
  const state = root.querySelector("span");
  const learn = document.createElement("button");
  learn.type = "button";
  learn.id = "preview-take";
  learn.setAttribute("aria-haspopup","dialog");
  learn.textContent = "What would I share?";
  root.append(learn);
  let rec, active, agreed, sending, muted;
  function reviewLink(label) {
    const link = document.createElement("a");
    link.href = "/studio#sessions";
    link.textContent = label;
    // Open just this take in the same tab. No private ID in the URL.
    link.onclick = () => {
      try { sessionStorage.setItem("review-take",rec.id); } catch { /* Open History. */ }
    };
    return link;
  }
  function render() {
    root.querySelector(".receipt-status")?.remove();
    root.hidden = !rec;
    resultEditor?.replaceChildren();
    if (!rec) return;
    const finished = resultEditor && !active && rec.events.at(-1).reason === "finished";
    const cancel = active && agreed;
    root.dataset.live = String(active);
    root.dataset.muted = String(active && muted);
    root.dataset.sharing = String(cancel || Boolean(rec.receipt));
    root.classList.toggle("retry",Boolean(rec.pending && !sending));
    action.hidden = Boolean(rec.stale || rec.receipt || sending || (!active && rec.audio.byteLength < 6444) ||
      rec.events[0].models.some(m => !allModels.includes(m.name)));
    learn.hidden = !finished || action.hidden || Boolean(rec.pending);
    action.setAttribute("aria-haspopup", rec.pending || cancel ? "false" : "dialog");
    action.textContent = cancel ? "Cancel sharing" : rec.pending ? "Retry upload" :
      finished ? "Contribute recording" : "Contribute to training";
    if (active) state.textContent = muted ? (agreed ? "Muted · Sharing at end" : "Mic muted") :
      agreed ? "Sharing at the end" : "Recording locally";
    else if (sending) state.textContent = "Sending recording…";
    else if (rec.receipt) {
      state.textContent = "Recording sent. Thank you!";
      root.append(receiptStatus(rec));
    }
    else if (rec.stale) {
      onStale?.(rec.stale);
      state.textContent = "Upload cancelled.";
      if (rec.stale === "changed") state.append(" ",reviewLink("Review changes"));
    } else if (rec.pending) state.textContent = "We couldn’t confirm the upload.";
    else if (!rec.saved) state.textContent = "Recording only in this tab";
    else if (finished) {
      state.textContent = action.hidden ? "Saved locally" : "";
      resultEditor.append(reviewLink("Edit ratings"));
    } else {
      const link = reviewLink("Saved locally");
      link.setAttribute("aria-label","Saved locally. Review recording and ratings");
      state.replaceChildren(link);
    }
  }
  async function send() {
    const current = rec;
    sending = true;
    render();
    try { await donate(current, shelf); }
    catch { /* The saved take remains available for a manual retry. */ }
    if (current === rec) { sending = false; render(); }
  }
  function confirmSharing() {
    if (!rec || sending || rec.receipt || rec.stale) return;
    if (agreed && active) { agreed = false; rec.details = {}; delete rec.consent; render(); return; }
    if (rec.pending) return void send();
    const first = rec.events[0];
    find("#scope").textContent = first.capture==="hold" ? (active
      ? "When you finish, we get all your recorded turns for training, including earlier ones. Muted time is left out."
      : "We get your recorded turns for training. Muted time is left out. Models are public.") : (active
      ? "When you finish, we get the full test, including earlier audio, for training."
      : "We get the full test to train public models.") +
      (first.capture==="live" ? " We omit the mic check and muted time." : "") +
      (first.participant ? " Your test tag will be included." : "") +
      (first.transcription ? " Your transcript will be included." : "");
    find("#give").textContent = active ? "Publish clips when I finish" : "Share test & publish clips";
    find(".preview-link").textContent = active ? "What would I share?" : "Preview audio and data";
    fields.open = false;
    for (const old of fields.querySelectorAll("label")) old.remove();
    for (const [key,[name,choices]] of Object.entries(conditions)) {
      if (key === "first_t" && !first.models.some(m => m.name.endsWith("iterate"))) continue;
      const label = document.createElement("label"), input = document.createElement("select");
      input.name = key;
      input.add(new Option("Skip",""));
      for (const [v,title] of Object.entries(choices)) input.add(new Option(title,v));
      label.append(spoken(name),input);
      fields.append(label);
    }
    dialog.showModal();
    find(".permission-info").scrollTop = 0;
  }
  action.onclick = confirmSharing;
  learn.onclick = () => previewRecording(rec, { proceed:confirmSharing });
  function selectedDetails() {
    const answers = [...fields.querySelectorAll("select")].map(s => [s.name,s.value]);
    const models = rec.events[0].models;
    const target = models.find(m => m.name.endsWith("iterate")) || models[0];
    return testConditions(Object.fromEntries(answers),target.name) || {};
  }
  find(".preview-link").onclick = () => previewRecording(rec,{live:active, muted, details:selectedDetails()});
  find("#keep").onclick = () => dialog.close();
  find("#give").onclick = () => {
    if (!rec || !dialog.open || sending) return;
    const details = selectedDetails();
    if (previewChanged(rec, details)) return;
    rec.details = details;
    rec.consent = publicConsent;
    agreed = true;
    dialog.close();
    if (active) render(); else void send();
  };
  return {
    mute(value) { muted=value; render(); },
    start(recording) {
      rec = recording;
      muted=rec.events[0].capture==="hold";
      active = true;
      sending = agreed = false;
      render();
    },
    seal() { document.querySelector(".recording-preview[open]")?.close(); dialog.close(); root.hidden = true; },
    async finish(recording, reason, review = false) {
      // Quick tests first reach this control after the mic is off.
      // Consent belongs only to the specific recording being finished.
      const optedIn = active && rec === recording && agreed;
      active = false;
      dialog.close();
      agreed = false;
      rec = recording;
      if (optedIn && rec && ["finished","stopped","limit"].includes(reason) && rec.audio.byteLength >= 6444) await send();
      if (review) rec = null;
      render();
    },
    clear() { dialog.close(); active = agreed = false; rec = null; render(); },
    busy() { return sending; },
  };
}
