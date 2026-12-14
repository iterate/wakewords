import { spoken } from "./words.js";
// A read-only view of the proposed submission. All data comes from this
// take, including unsaved recordings. Closing it never grants permission.
import { partition } from "./cohort.js";
import { conditions } from "./conditions.js";
import { speakerId } from "./feedback.js";
import { displayName, displayPrompt, unquote } from "./links.js";
import { reviewRows, labelledClips, clipWav, publicConsent, wantsPublic } from "./recording.js";
import { recordingHeader } from "./sessions.js";

const count = (n, noun) => n + " " + noun + (n === 1 ? "" : "s");
const previewed = new WeakMap();

// Another tab can make the first donation while this one is still open.
// Ask again before using an ID different from the one we just showed.
export function previewChanged(rec, details) {
  if (!previewed.has(rec) || rec.speaker_id || previewed.get(rec) === speakerId({persist:false})) return false;
  previewRecording(rec, {details, changed:true});
  return true;
}

function benefit(rows, models, locked) {
  if (models.some(m => m.threshold !== m.originalThreshold))
    return "You changed the detection settings. The team can study this example, but it won’t train the automatic model.";
  if (rows && !rows.some(r => r.label))
    return "This test has no ratings. The team can listen, but automatic training needs ratings." +
      (locked ? "" : " You can add them in History before sharing.");
  const miss = rows?.find(r => r.label === "fn");
  const falseWake = rows?.find(r => r.label === "fp");
  if (miss) return "I missed " + displayName(miss.model) + ". Your example can help future versions catch it the first time you say it.";
  if (falseWake) return "I heard " + displayName(falseWake.model) + " by mistake. Your example can help future versions ignore sounds like that.";
  if (rows?.some(r => r.label === "tn")) return "Sounds like these help us check that similar words don’t wake me by mistake.";
  return "Hearing real voices in different rooms can help future versions catch your wake words and ignore similar sounds.";
}

// Show plain-language values first. Render even custom prompts, tags and
// transcript segments as text, never as markup.
function showData(data, header, rows) {
  const list = data.querySelector("dl");
  const add = (label, value) => {
    const term = document.createElement("dt"), description = document.createElement("dd");
    term.append(spoken(label));
    description.append(spoken(value));
    list.append(term, description);
  };
  const first = header.events[0];
  add("Audio", "WAV · mono · 16 kHz · 16 bit");
  if (first.capture==="live") add("Microphone", "The mic check and muted time are left out." +
    (header.events.some(e=>e.chime) ? " The full recording can include wake sounds. Public clips are trimmed around them." : ""));
  if (first.capture==="hold") add("Hold to talk",header.events.some(e=>e.chime) ?
    "The full test can include wake sounds. The public clips are trimmed around those cues. The mic check and time between holds are omitted." :
    "The mic check and time between holds are omitted.");
  add("Started", new Date(first.wallIso).toLocaleString());
  add("Words", first.models.map(m => displayName(m.name)).join(" · "));
  for (const [key, value] of Object.entries(header.details)) {
    const field = conditions[key];
    add(field?.[0] || key, field?.[1]?.[value] || value);
  }
  const outcomes = {tp:"Correct wake", fp:"False wake", fn:"Missed", tn:"Stayed quiet"};
  for (const e of header.events) {
    if (e.type === "prompt.shown") add("Prompt", displayPrompt(e.text));
    if (e.type === "transcript.segment") add("Transcript", unquote(e.text));
  }
  for (const row of rows) {
    add((row.anchorMs / 1000).toFixed(2) + " s", displayName(row.model) + " · " + (outcomes[row.label] || "Unrated") + (row.method==="automatic" ? " (automatic)" : row.method==="voice" ? " (voice)" : ""));
  }
  data.querySelector("details").ontoggle = e => {
    if (e.target.open) data.querySelector("pre").textContent = JSON.stringify(header, null, 2);
  };
}

export function previewRecording(rec, { live = false, muted = false, details = rec.details, proceed, changed } = {}) {
  const first = rec.events[0];
  const dialog = document.createElement("dialog");
  dialog.className = "permission recording-preview";
  dialog.setAttribute("aria-labelledby", "preview-title");
  dialog.innerHTML = `
    <header><h2 id="preview-title" tabindex="-1" autofocus>What would I share?</h2>
      <button type="button" class="done">Done</button></header>
    <div class="preview-body">
      <div class="preview-take">
        <strong></strong>
        <audio controls preload="metadata" aria-label="Your full recording"></audio>
        <p></p>
      </div>
      <section class="published">
        <h3>What becomes public</h3>
        <p>Anyone can download, copy and reuse the marked voice clips and labels, even commercially, under <a href="https://creativecommons.org/publicdomain/zero/1.0/" target="_blank" rel="noreferrer">CC0</a>. Clips can include background voices and overlap to cover a short test. Others can keep copies forever.</p>
        <p>OpenAI’s GPT-6.3 Astra checks new training clips for speech, label errors and extra silence. It gets the short clip, duration and wake word. We hide the game’s verdict so it can independently check misses. It can trim silence or flag a clip for exclusion. It never gets your full session, test clips or browser ID.</p>
        <p class="clip-count"></p>
        <div class="clip-list"></div>
      </section>
      <h3>How it helps</h3>
      <p class="benefit"></p>
      <h3>What our team gets privately</h3>
      <p class="included"></p>
      <p class="extra"></p>
      <p class="transcription"></p>
      <details><summary>See the exact data</summary>
        <dl></dl>
        <details><summary>All fields as JSON</summary>
          <pre tabindex="0" aria-label="Recording data in JSON"></pre>
        </details>
      </details>
      <h3>What happens next</h3>
      <p>Our team can listen to the full test. We replay it to check the labels and separate training, validation and test examples by browser. Only verified clips qualify.</p>
      <p>We publish every trained model on the <a href="/open" target="_blank" rel="noreferrer">releases page</a>. Your browser ID, transcript, tag and full session file stay private. Deleting from History only removes your copy.</p>
      <p>Ratings and detections go to public scores separately. Tap a word on the home page to track progress.</p>
    </div>`;
  const find = selector => dialog.querySelector(selector);
  const text = (selector, value) => { find(selector).replaceChildren(spoken(value)); };
  const player = find("audio");
  const open = wantsPublic(rec);
  find(".published").hidden = !open;
  if (open) text(".clip-count", "Each rated moment can share up to 2.5 seconds with the wake word, result, model version and dataset split. Wait until you finish to listen first.");
  const data = find("details");
  const extras = Object.entries(details || {}).map(([key,value]) => conditions[key]?.[1]?.[value] || value);
  if (first.participant) extras.push("Test tag “" + first.participant + "”");
  if (first.transcription) {
    extras.push(live ? "Transcript" : count(rec.events.filter(e => e.type === "transcript.segment").length, "transcript segment"));
    text(".transcription", "You enabled live transcription. It can send speech to OpenAI during the test, separately from this contribution.");
  }
  text(".extra", extras.join(" · "));
  const rows = live ? null : reviewRows(rec.events);
  text(".benefit", benefit(rows, first.models, rec.pending || rec.receipt));
  if (live) {
    player.hidden = data.hidden = true;
    text(".preview-take strong", muted ? "Microphone muted" : "Your microphone is still on");
    text(".preview-take p", (first.capture==="hold" ? "Only audio from while you hold the button is recorded, including nearby voices." : "The whole test includes what you’ve already said, background sounds and anyone nearby.")+" To listen first, keep it local and decide when the test ends.");
    text(".included", "Prompts, detections, ratings, times, settings, any details you choose, your consent and random test and browser IDs.");
  } else {
    if (changed) text("#preview-title", "Browser ID changed. Please review again.");
    if (rec.receipt) text("#preview-title", "What did I share?");
    const seconds = (rec.events.at(-1).durationMs / 1000).toFixed(1);
    text(".preview-take strong", "Full recording · " + seconds + " s · " + (rec.audio.byteLength / 1024).toFixed(1) + " KB");
    text(".preview-take p", rec.receipt ? "This is your local copy of the audio you sent, including background voices and sounds." :
      first.capture==="hold" ? "Only your holds are included, with a short silent gap between them. Listening here won’t send your audio." :
      "Includes background voices and sounds. Listening here won’t send your audio.");
    text(".included", [count(rec.events.filter(e => e.type === "prompt.shown").length, "prompt"),
      count(rows.filter(r => r.triggered).length, "detection"), count(rows.filter(r => r.label).length, "rating")].join(" · ") +
      ". Includes times, settings, your consent and random test and browser IDs.");
    const header = recordingHeader({ consent: open ? publicConsent : rec.consent, events: rec.events, details, speaker_id: rec.speaker_id ?? speakerId({ persist:false }) });
    if (open) {
      const split=partition(header.speaker_id);
      const purpose={train:"training · helps fit new models",validation:"validation · compares candidates",test:"test · reserved for evaluation"}[split];
      const clips = [...labelledClips(rec.events, rec.audio)];
      text(".clip-count", clips.length ? count(clips.length,"clip") +
        " for "+purpose+". Includes the word, result and model version "+first.release_sha256.slice(0,10)+"." :
        "No eligible clips. Only our team receives this test.");
      for (const {row, sound} of clips) {
        const name = document.createElement("strong"), clip = document.createElement("audio");
        name.replaceChildren(spoken(displayName(row.model) + " · " +
          ({tp:"Correct wake",fp:"False wake",fn:"Missed",tn:"Stayed quiet"})[row.label] +
          " · " + (row.windowStartMs/1000).toFixed(2) + "–" + (row.windowEndMs/1000).toFixed(2) + " s"));
        clip.controls = true;
        clip.preload = "none";
        clip.setAttribute("aria-label",name.textContent);
        clip.src = URL.createObjectURL(new Blob([clipWav(sound)], {type:"audio/wav"}));
        find(".clip-list").append(name,clip);
      }
    }
    previewed.set(rec,header.speaker_id);
    showData(data, header, rows);
    for (const other of document.querySelectorAll("audio")) other.pause();
    player.src = URL.createObjectURL(new Blob([rec.audio], {type:"audio/wav"}));
  }
  if (proceed) {
    const next = document.createElement("button");
    next.type = "button";
    next.className = "continue";
    next.textContent = "Continue";
    next.onclick = () => { dialog.close(); proceed(); };
    dialog.append(next);
  }
  const players = [...dialog.querySelectorAll("audio")];
  for (const audio of players) audio.onplay = () => players.forEach(p => { if (p !== audio) p.pause(); });
  const pause = () => { if (document.hidden) players.forEach(p => p.pause()); };
  document.addEventListener("visibilitychange", pause);
  find(".done").onclick = () => dialog.close();
  dialog.onclose = () => {
    document.removeEventListener("visibilitychange", pause);
    for (const audio of players) {
      audio.pause();
      if (audio.src) URL.revokeObjectURL(audio.src);
    }
    dialog.remove();
  };
  document.body.append(dialog);
  dialog.showModal();
}
