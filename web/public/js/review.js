import { spokenHTML } from "./words.js";
import { conditions, testConditions } from "./conditions.js";
import { displayName as phrase, displayPrompt, unquote } from "./links.js";
import { reviewRows, summarize, revise, markAt, wantsPublic, publicConsent } from "./recording.js";
import { compareSessions, studioRating, studioSettings } from "./activity.js";
import { donate } from "./take.js";
import { receiptStatus } from "./sessions.js";
import { previewRecording, previewChanged } from "./preview.js";

const $ = id => document.getElementById(id);
const labels = { tp: "Right", fp: "Wrong", fn: "Missed", tn: "Quiet" };
const clock = ms => {
  const ticks = Math.round(ms / 100);
  return Math.floor(ticks / 600) + ":" + ((ticks % 600) / 10).toFixed(1).padStart(4, "0");
};

function waveform(buffer) {
  const samples = new Int16Array(buffer, 44);
  const peaks = [];
  for (let i = 0; i < 200; i++) {
    const first = Math.floor(i * samples.length / 200);
    const end = Math.floor((i + 1) * samples.length / 200);
    let high = 0;
    for (let j = first; j < end; j++) high = Math.max(high, Math.abs(samples[j]));
    peaks.push(high);
  }
  const scale = Math.max(2048, ...peaks);
  const path = peaks.map((peak, i) => {
    const h = Math.max(1, Math.round(32 * Math.sqrt(peak / scale)));
    return `M${i * 3 + 1.5} ${36 - h}v${2 * h}`;
  }).join("");
  $("waveform").innerHTML = `<path d="${path}" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />`;
}

export function createReview({ shelf, esc, downloadBlob, onUpdate }) {
  const modal = $("review");
  const player = $("playback");
  const seek = $("seek");
  let rec, rows, summary, url, clipEnd, uploading = false, closing = false;
  const locked = () => Boolean(rec.receipt || rec.pending || rec.stale);
  const file = () => new Blob([rec.audio], { type: "audio/wav" });

  function status() {
    const state = rec.receipt ? "Recording received" : rec.pending ? "Upload unconfirmed" : "";
    $("reviewStatus").textContent = rec.saved ? state || "Private on this device" :
      [state, "Only in this tab · download before leaving"].filter(Boolean).join(" · ");
    if (rec.stale && !rec.receipt) $("reviewStatus").textContent = rec.stale === "deleted"
      ? "Recording deleted from History." : "Test changed. Reopen it in History.";
    $("reviewStatus").classList.toggle("warning", !rec.saved);
  }

  async function save() {
    const take = rec;
    take.saved = await shelf.save(take);
    if (rec === take) {
      if (take.stale) { drawRows(); renderShare(); }
      else status();
    }
    onUpdate(take);
  }

  function setTime(atMs) {
    seek.value = Math.round(atMs);
    $("playhead").style.left = `${Math.min(100, 100 * atMs / summary.duration_ms)}%`;
    $("markTime").textContent = clock(atMs);
  }

  function play(start, end) {
    clipEnd = end / 1000;
    player.currentTime = start / 1000;
    setTime(start);
    player.play().catch(() => {
      if (modal.open) $("reviewStatus").textContent = "Tap Play in the audio player to hear this moment.";
    });
  }

  player.ontimeupdate = () => {
    if (!rec) return;
    if (clipEnd && player.currentTime >= clipEnd) {
      player.pause();
      clipEnd = null;
    }
    setTime(player.currentTime * 1000);
  };
  player.onpause = () => { clipEnd = null; };
  seek.oninput = () => {
    player.pause();
    setTime(Number(seek.value));
    player.currentTime = Number(seek.value) / 1000;
  };

  function drawRows() {
    rows = reviewRows(rec.events);
    summary = summarize(rec.events);
    const counts = summary.counts;
    clearTimeout($("peerResult").timer);
    $("peerResult").textContent = "";
    $("peerResult").timer = setTimeout(() => {
      if (!rec) return;
      void compareSessions($("peerResult"), summary.release_sha256, rec.round, studioSettings(rec.events[0]),
        summary.models.map(m => m.name), counts);
    }, 250);
    $("reviewCounts").innerHTML = Object.entries(counts).map(([label, n]) =>
      `<span data-label="${label}"${n ? "" : " hidden"}><b>${n}</b> ${labels[label] || "Unrated"}</span>`).join("");
    $("waveMarkers").innerHTML = rows.map(row =>
      `<i data-label="${row.label}" style="left:${100 * row.anchorMs / summary.duration_ms}%"></i>`).join("");
    $("timelineIntro").hidden = !rows.length;
    $("timelineIntro").querySelector("p").textContent = locked()
      ? "Replay the moments you shared. Shared labels are locked."
      : "Tap a time to replay. Tap a label to change it.";
    $("moments").innerHTML = rows.map((row, i) => {
      const options = row.triggered ? ["tp", "fp", null] : ["fn", "tn", null];
      const decision = locked()
        ? `<span data-label="${row.label}">${labels[row.label] || "Unrated"}</span>`
        : `<div class="choices" role="group" aria-label="Rate ${esc(phrase(row.model))} at ${clock(row.anchorMs)}">
            ${options.map(label =>
              `<button type="button" data-label="${label || ""}" aria-pressed="${row.label === label}">${labels[label] || (row.triggered ? "Unrated" : "Remove")}</button>`
            ).join("")}</div>`;
      return `<li data-row="${i}">
        <div class="moment-head">
          <button type="button" class="replay" aria-label="Play ${esc(phrase(row.model))} at ${clock(row.anchorMs)}">▶ ${clock(row.anchorMs)}</button>
          <strong class="wake">${esc(phrase(row.model))}</strong>
          <small>${row.triggered ? Math.round(row.score * 100) + "% score" : "No wake"}</small>
        </div>
        ${row.prompt ? `<p class="review-note">${spokenHTML(displayPrompt(row.prompt.text))}</p>` : ""}
        ${decision}
      </li>`;
    }).join("");
    $("addMoment").hidden = locked();
    $("markQuiet").disabled = $("markMiss").disabled = rec.events.length >= 1650;
  }

  $("moments").onclick = e => {
    const btn = e.target.closest("button");
    if (!btn) return;
    const row = rows[Number(btn.closest("li").dataset.row)];
    if (btn.classList.contains("replay")) return play(row.windowStartMs, row.windowEndMs);
    if (locked()) return;
    const label = btn.dataset.label || null;
    const index = btn.closest("li").dataset.row;
    if (label === row.label) return;
    rec.events = revise(rec.events, row, label);
    studioRating(rec, row, label);
    drawRows();
    $("moments").querySelector(`li[data-row="${index}"] button[data-label="${label || ""}"]`)?.focus({ preventScroll: true });
    save();
  };

  function add(label) {
    if (locked()) return;
    player.pause();
    const model = $("markWord").value;
    const at = Number(seek.value);
    if (at < 200) {
      $("reviewStatus").textContent = "Move the playhead just after the sound first.";
      return;
    }
    if (rows.some(r => r.model === model && Math.abs(r.anchorMs - at) < 400)) {
      $("reviewStatus").textContent = "This moment is already listed. Check its label above.";
      return;
    }
    rec.events = markAt(rec.events, model, at, label);
    drawRows();
    const index = rows.findIndex(r => r.model === model && r.anchorMs === at);
    studioRating(rec, rows[index], label);
    $("moments").children[index]?.scrollIntoView({ block: "nearest" });
    save();
  }
  $("markMiss").onclick = () => add("fn");
  $("markQuiet").onclick = () => add("tn");

  function prompts() {
    const lines = rec.events.filter(e => ["prompt.shown", "transcript.segment"].includes(e.type))
      .sort((a, b) => a.tMs - b.tMs);
    $("reviewScript").hidden = !lines.length;
    $("scriptHeading").textContent = summary.transcribed ? "Prompts and live transcript" : "Prompts";
    $("scriptMoments").innerHTML = lines.map((e, i) => {
      const start = e.startMs ?? e.tMs;
      const end = e.endMs ?? rec.events.find(x => x.type === "prompt.completed" && x.promptId === e.id)?.tMs ?? summary.duration_ms;
      const kind = e.type === "transcript.segment" ? "Transcript" : e.kind === "positive" ? "Say" : "Stay quiet";
      return `<li><button class="replay" type="button" data-start="${start}" data-end="${end}" aria-label="Play segment ${i+1}">▶ ${clock(start)}</button>
        <span>${kind} · ${spokenHTML(e.type === "transcript.segment" ? unquote(e.text) : displayPrompt(e.text))}</span></li>`;
    }).join("");
  }
  $("scriptMoments").onclick = e => {
    const btn = e.target.closest("button");
    if (btn) play(+btn.dataset.start, +btn.dataset.end);
  };

  function renderShare() {
    const tooShort = summary.duration_ms < 200;
    $("donate").hidden = Boolean(rec.stale && !rec.receipt);
    if (rec.stale) $("timelineIntro").hidden = true;
    $("donate").querySelector("h3").textContent = rec.receipt ? "Thanks for helping" : "Help improve wake words";
    $("consentDetails").textContent = rec.receipt
      ? "The team received your full recording. Deleting the browser copy will leave the submitted copy in place."
      : tooShort ? "This take is too short to share."
      : `Our team receives the full recording, including background voices, test data${summary.participant ? `, tag “${summary.participant}”` : ""}${summary.transcribed ? ", transcript" : ""} and a random browser ID to train and test public models.`;
    $("consentLabel").querySelector("span").textContent = wantsPublic(rec)
      ? "I have everyone’s permission to share this test and publish rated clips (up to 2.5 s) and labels under CC0 for anyone to reuse, even commercially. OpenAI’s Astra checks short training clips."
      : "I have everyone’s permission to retry sharing the full test privately for training and evaluation.";
    $("circumstances").hidden = locked() || tooShort;
    $("previewShare").hidden = tooShort || uploading;
    $("previewShare").textContent = rec.receipt ? "What did I share?" : "Preview audio and data";
    $("consentLabel").hidden = $("uploadCloudBtn").hidden = Boolean(rec.receipt || tooShort);
    $("jumpToShare").hidden = Boolean(rec.stale || rec.receipt || tooShort || uploading);
    $("consent").disabled = uploading;
    $("uploadCloudBtn").disabled = uploading || !$("consent").checked;
    $("uploadCloudBtn").textContent = uploading ? "Sending…" : rec.pending ? "Retry sharing" : "Share test & publish clips";
    $("deleteTake").disabled = uploading || Boolean(rec.stale);
    $("reviewClose").disabled = uploading;
    if (rec.receipt) $("uploadResult").replaceChildren("Receipt · " + rec.receipt.slice(0,10),receiptStatus(rec));
    status();
  }

  function details() {
    const forIterate = summary.models.some(m => m.name.endsWith("iterate"));
    $("detailChoices").innerHTML = Object.entries(conditions).filter(([k]) => k !== "first_t" || forIterate)
      .map(([key, [title, choices]]) => `<label>${spokenHTML(title)}
        <select name="${key}"><option value="">Skip</option>
          ${Object.entries(choices).map(([id, text]) =>
            `<option value="${id}" ${rec.details?.[key] === id ? "selected" : ""}>${esc(text)}</option>`).join("")}
        </select></label>`).join("");
    $("detailChoices").onchange = () => {
      if (locked()) return;
      const inputs = [...$("detailChoices").querySelectorAll("select")];
      const values = Object.fromEntries(inputs.map(el => [el.name, el.value]));
      rec.details = testConditions(values, forIterate ? "iterate" : "computer") || {};
      save();
    };
  }

  $("jumpToShare").onclick = () => {
    $("donate").focus({ preventScroll: true });
    $("donate").scrollIntoView({ block: "start" });
  };
  $("consent").onchange = renderShare;
  $("previewShare").onclick = () => previewRecording(rec);
  $("uploadCloudBtn").onclick = async () => {
    if (uploading || rec.receipt || !$("consent").checked) return;
    if (previewChanged(rec)) {
      $("consent").checked = false;
      return renderShare();
    }
    uploading = true;
    if (!rec.pending) rec.consent = publicConsent;
    rec.pending = true;
    player.pause();
    drawRows();
    renderShare();
    $("uploadResult").textContent = "Keep this window open until you see a receipt.";
    try {
      await donate(rec,shelf);
    } catch (e) {
      $("uploadResult").textContent = /^A different version|^This session/.test(e.message)
        ? e.message : "No confirmation. Check your connection and retry. Retrying sends the same take only once.";
    } finally {
      uploading = false;
      onUpdate(rec,false);
      $("consent").checked = false;
      renderShare();
    }
  };

  $("dlWavBtn").onclick = () => downloadBlob(file(), rec.id + ".wav");
  $("dlJsonlBtn").onclick = () => downloadBlob(new Blob([rec.events.map(e => JSON.stringify(e)).join("\n") + "\n"],
    { type: "application/x-ndjson" }), rec.id + ".events.jsonl");
  $("dlMetaBtn").onclick = () => downloadBlob(new Blob([
    JSON.stringify({ ...summary, details: rec.details, receipt: rec.receipt }, null, 2),
  ], { type: "application/json" }), rec.id + ".summary.json");
  $("deleteTake").onclick = async () => {
    if (uploading || !confirm("Delete this recording and labels from this browser? Any copy already sent will remain with the team.")) return;
    try {
      closing = true;
      await shelf.remove(rec.id);
      onUpdate(rec, true);
      modal.close();
    } catch {
      $("reviewStatus").textContent = "Could not remove the local copy. Please try again.";
    } finally {
      closing = false;
    }
  };

  $("reviewClose").onclick = () => { if (!uploading && !closing) modal.close(); };
  modal.oncancel = e => { if (uploading || closing) e.preventDefault(); };
  modal.onclose = () => {
    player.pause();
    player.removeAttribute("src");
    player.load();
    URL.revokeObjectURL(url);
    clearTimeout($("peerResult").timer);
    rec = null;
    rows = [];
    $("moments").replaceChildren();
    $("scriptMoments").replaceChildren();
    $("waveform").replaceChildren();
    $("uploadResult").textContent = "";
  };
  document.addEventListener("visibilitychange", () => { if (document.hidden) player.pause(); });

  return function open(take) {
    if (modal.open) return;
    rec = take;
    for (const section of modal.querySelectorAll("details")) section.open = false;
    $("consent").checked = false;
    $("uploadResult").textContent = "";
    drawRows();
    const reason = {
      checkpoint: "Recovered autosave", limit: "5-minute limit", interrupted: "Microphone interrupted",
      finished: "", stopped: "",
    }[summary.reason];
    const progress = summary.completed ? summary.completed + (summary.completed === 1 ? " line" : " lines") : "";
    const custom = summary.models.some(m => m.threshold !== m.originalThreshold);
    $("reviewMeta").textContent = [clock(summary.duration_ms),reason,progress,custom ? "Adjusted thresholds" : ""].filter(Boolean).join(" · ");
    $("markWord").innerHTML = summary.models.map(m =>
      `<option value="${esc(m.name)}">${esc(phrase(m.name))}</option>`).join("");
    seek.max = String(summary.duration_ms);
    url = URL.createObjectURL(file());
    player.src = url;
    setTime(0);
    waveform(rec.audio);
    prompts();
    details();
    renderShare();
    modal.showModal();
    modal.scrollTop = 0;
    modal.querySelector(".review-body").scrollTop = 0;
  };
}
