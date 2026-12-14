import { ratings, showRates, describeRates, percent } from "./rates.js";
import { spoken } from "./words.js";
import { liveQuery } from "./live.js";
import { legacyModels, plainWords, displayName, selection, testLink, isDefaultSelection } from "./links.js";

const $ = id => document.getElementById(id);
function el(tag, text, cls) {
  const node = document.createElement(tag);
  if (text != null) node.append(spoken(text));
  if (cls) node.className = cls;
  return node;
}
const labels = { tp: "Correct", tn: "Quiet", fn: "Missed", fp: "False wake", wake: "Unrated" };
const fmt = n => n.toLocaleString("en");
const dayLabel = n => new Date(n * 86400000).toLocaleDateString("en-GB", { timeZone: "UTC", month: "short", day: "numeric" });

const params = new URLSearchParams(location.search);
const initial = selection(params);
let words = initial.models || [...plainWords];
let report, rows = [], release, selectedDay, show = 4;
$("invalid").hidden = !initial.unknown;
for (const key of ["period", "source", "variant", "script"]) {
  const control = $(key);
  if ([...control.options].some(opt => opt.value === params.get(key))) control.value = params.get(key);
  control.onchange = () => { selectedDay = null; render(true); };
}

for (const [button, panel] of [["choose-open","choose"],["filter-open","filters"]]) {
  const dialog = $(panel);
  $(button).onclick = () => {
    dialog.showModal();
    dialog.scrollTop = 0;
  };
  dialog.onclick = event => {
    if (event.target !== dialog) return;
    const r = dialog.getBoundingClientRect();
    if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) dialog.close();
  };
}

function updateScope() {
  const labels = [words.length === plainWords.length ? "All available words" : isDefaultSelection(words) ? "Starter words" : words.length < 3 ?
    words.map(displayName).join(" + ") : words.length + " words"];
  for (const key of ["period","source","variant"]) {
    if ($(key).value) labels.push($(key).selectedOptions[0].textContent);
  }
  $("scope").replaceChildren(spoken(labels.filter(Boolean).join(" · ")));
  $("filter-open").classList.toggle("filtered", Boolean($("source").value || $("variant").value || $("period").value !== "7"));
}

function summarize(groups) {
  const counts = { tp: 0, tn: 0, fn: 0, fp: 0, wake: 0 };
  for (const row of groups) {
    for (const key of Object.keys(counts)) counts[key] += row[key] || 0;
  }
  const pass = counts.tp + counts.tn, fail = counts.fn + counts.fp;
  const rated = pass + fail;
  return { ...counts, ...ratings(counts), pass, fail, rated };
}

function choose(word) {
  $("invalid").hidden = true;
  if (!word) words = [...plainWords];
  else if (words.length === plainWords.length) words = [word];
  else if (words.length === 1 && words.includes(word)) words = [...plainWords];
  else words = plainWords.filter(w => words.includes(w) !== (w === word));
  render(true);
}
for (const name of ["", ...plainWords]) {
  const chip = el("button", name ? displayName(name) : "All available");
  chip.dataset.word = name;
  chip.onclick = () => choose(name);
  $("chips").append(chip);
}
function showLink() {
  $("url").hidden = false;
  $("url").focus();
  $("url").select();
  $("result").textContent = "Select and copy this invitation.";
}
$("copy").onclick = async () => {
  const link = $("test").href;
  try {
    await navigator.clipboard.writeText(link);
    if ($("test").href === link) $("result").textContent = "Test link copied.";
  } catch { showLink(); }
};
$("share").hidden = !navigator.share;
$("share").onclick = async () => {
  try { await navigator.share({ title: "Try the wake words", url: $("test").href }); }
  catch (e) { if (e.name !== "AbortError") showLink(); }
};

function invite(changed) {
  const all = words.length === plainWords.length;
  for (const chip of $("chips").children) {
    const name = chip.dataset.word;
    chip.setAttribute("aria-pressed", String(name ? !all && words.includes(name) : all));
  }
  $("selection").replaceChildren(spoken(all ? "all available words" : isDefaultSelection(words) ? "starter words" : words.length === 1 ? displayName(words[0]) : words.length + " words"));
  $("copy").disabled = $("share").disabled = !words.length;
  updateScope();
  if (words.length) {
    $("url").value = $("test").href = $("test-choice").href = testLink(words, $("script").value);
  } else {
    $("test").removeAttribute("href");
    $("test-choice").removeAttribute("href");
  }
  if (changed) {
    show = 4;
    $("result").textContent = "";
    $("url").hidden = true;
    const qs = new URLSearchParams();
    if (!all) qs.set("words", words.join(","));
    for (const key of ["period", "source", "variant", "script"]) {
      if ($(key).value !== ({ period:"7", script:"quick-1" }[key] ?? "")) qs.set(key, $(key).value);
    }
    history.replaceState(null, "", location.pathname + (qs.size ? "?" + qs.toString().replaceAll("%2C", ",") : ""));
  }
}

function render(changed = false) {
  invite(changed);
  if (!report) return;
  const days = Number($("period").value);
  const end = report.today, start = end - days + 1;
  const source = $("source").value, variant = $("variant").value;
  rows = report.rows.filter(row => row.day >= start && row.day <= end && words.includes(row.word) &&
    (!source || row.source === source) && (!variant || row.variant === variant));
  const score = summarize(rows);
  $("report").hidden = false;
  $("limit").hidden = !report.truncated;
  $("csv").disabled = !rows.length;
  showRates($("rate"),score,1);
  $("ratio").textContent = fmt(score.pass) + " of " + fmt(score.rated) + " rated correct";
  $("empty").hidden = !!score.rated || !words.length;
  $("summary").hidden = $("meaning").hidden = $("word-table").hidden = !rows.length;
  $("pending").hidden = !score.wake;
  const play=$("test"),slot=$($("empty").hidden ? "toolbar" : "try-words");
  if (play.parentElement!==slot) slot.append(play);
  const title=$("empty").hidden ? "Play ↗" : words.length===1 ? "Try "+displayName(words[0]) : "Try these "+words.length+" names";
  if (play.textContent!==title) play.replaceChildren(spoken(title));
  $("pending").textContent = fmt(score.wake) + " unrated wake" + (score.wake === 1 ? "" : "s") + " excluded";
  $("breakdown").replaceChildren();
  $("bar").replaceChildren();
  for (const key of ["tp", "tn", "fn", "fp"]) {
    const metric = el("div", null, key);
    metric.id = "count-" + key;
    metric.append(el("span", labels[key]), el("strong", fmt(score[key])));
    $("breakdown").append(metric);
    const segment = el("i", null, key);
    segment.style.width = 100 * score[key] / (score.rated || 1) + "%";
    $("bar").append(segment);
  }
  $("byWord").replaceChildren(...words.map(name => {
    const result = summarize(rows.filter(g => g.word === name));
    const row = el("div", null, "word");
    row.dataset.word = name;
    const link = el("a", displayName(name));
    link.href = testLink([name], $("script").value);
    row.append(link);
    for (const [key,label] of Object.entries(labels)) {
      const cell = el("span", fmt(result[key]));
      cell.prepend(el("small", label + " "));
      row.append(cell);
    }
    for(const [key,label] of [["fpr","False positives"],["fnr","False negatives"]]) {
      const cell=el("strong",percent(result[key]),"rate-key "+key);
      cell.setAttribute("aria-label",label+" "+(result[key]==null ? "unavailable" : percent(result[key])));
      row.append(cell);
    }
    return row;
  }));
  const confusions = new Map();
  for (const row of rows) {
    if (!plainWords.includes(row.target) || row.target === row.word || !row.fp) continue;
    const key = displayName(row.word) + " fired on the " + displayName(row.target) + " prompt";
    confusions.set(key, (confusions.get(key) || 0) + row.fp);
  }
  $("confusion").hidden = !confusions.size;
  $("confusion").replaceChildren(spoken([...confusions].sort((a,b) => b[1] - a[1]).slice(0,3)
    .map(([pair,n]) => pair + " " + n + (n === 1 ? " time." : " times.")).join(" ")));
  const sessions = report.sessions.filter(s => s.day >= start && s.day <= end &&
    (!source || s.source === source) && (!variant || s.variant === variant))
    .map(s => ({ ...s, words: s.words.filter(row => words.includes(row.word)) })).filter(s => s.words.length);
  renderSessions(sessions);
  $("trend").hidden = days === 1 || !score.rated;
  if (!$("trend").hidden) trend(start, end);
}

const modeName = { mix:"Mixed practice", free:"Free listening", guided:"Guided", quiet:"Near misses", custom:"Custom", words:"Wake words", commands:"Commands" };
const settingName = { default:"Full pack", adjusted:"Tuned", subset:"Selected words" };
function renderSessions(sessions) {
  $("recent").hidden = $("pulse").hidden = !sessions.length;
  if (!sessions.length) return;
  const scores = words.map(word => ({ word, ...summarize(rows.filter(r => r.word === word)) }));
  const top = scores.sort((a,b) => b.rated - a.rated)[0];
  const rare = scores.at(-1);
  $("roundCount").textContent = fmt(sessions.length) + " rated session" + (sessions.length === 1 ? "" : "s");
  $("popular").replaceChildren(spoken(words.length === 1 ? displayName(top.word) + " · " + top.rated + " ratings" :
    "Most rated · " + displayName(top.word) + " (" + top.rated + ")"));
  $("challenge").href = testLink([rare.word],"quick-1");
  $("challenge").replaceChildren(spoken("Try " + displayName(rare.word) + " ↗"));
  $("sessionList").replaceChildren(...sessions.slice(0,show).map(s => {
    const result = summarize(s.words);
    const article = el("article");
    const content = el("div");
    const names = plainWords.filter(word => s.words.some(w => w.word === word));
    content.append(el("small", [dayLabel(s.day), s.source === "hold" ? "Hold to talk" : s.source === "quick" ? "Short test" : "Custom test", modeName[s.mode], settingName[s.variant]].join(" · ")));
    content.append(el("div", names.length === plainWords.length ? "All available words" : names.map(displayName).join(" · ")));
    const score = el("div", null, "session-score");
    score.append(el("strong", result.pass + " / " + result.rated), el("small","successful"));
    const line = el("div", null, "session-labels");
    for (const key of ["tp","tn","fn","fp"]) {
      if (result[key]) line.append(el("span", result[key] + " " + labels[key].toLowerCase(), key));
    }
    const play = el("a","Try these words ↗");
    const mode = ["commands","quiet","mix"].includes(s.mode) ? s.mode : "1";
    play.href = testLink(names, "quick-" + mode);
    line.append(play);
    article.append(content,score,line);
    return article;
  }));
  $("more").hidden = sessions.length <= show;
}
$("more").onclick = () => { show += 6; render(); };

function trend(start, end) {
  const daily = Array.from({ length: end - start + 1 }, (_, i) => ({
    day: start + i, ...summarize(rows.filter(r => r.day === start + i)),
  }));
  // Every day uses the same 0–100% baseline. Missing samples have no bar.
  if (!daily.some(d=>d.day===selectedDay)) selectedDay=null;
  const focused = document.activeElement?.dataset.day;
  $("dates").replaceChildren(el("span", dayLabel(start)), el("span", dayLabel(end) + " UTC"));
  $("chart").replaceChildren(...daily.map(d => {
    const text=dayLabel(d.day)+" · "+describeRates(d,1)+" · "+fmt(d.rated)+" rated";
    const bar = el("button");
    bar.dataset.day = String(d.day);
    bar.setAttribute("aria-label", text);
    bar.title = text;
    for (const field of ["fpr","fnr"]) {
      const part = el("i", null, field);
      if (d[field]!=null) part.style.height="max(2px, "+d[field]+"%)";
      bar.append(part);
    }
    bar.onfocus = bar.onclick = bar.onpointerenter = () => {
      selectedDay = d.day;
      $("detail").textContent = text;
    };
    if ((selectedDay ?? end) === d.day) $("detail").textContent = text;
    return bar;
  }));
  if (focused) $("chart").querySelector('[data-day="' + focused + '"]')?.focus({ preventScroll:true });
}

$("csv").onclick = () => {
  const fields = ["source","mode","variant","word","target","tp","tn","fn","fp","wake"];
  const lines = ["date_utc,pack_sha256," + fields.join(",")];
  for (const row of rows) {
    const date = new Date(row.day * 86400000).toISOString().slice(0,10);
    lines.push([date, release.sha256, ...fields.map(k => row[k] ?? (k === "target" ? "" : 0))].join(","));
  }
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([lines.join("\r\n") + "\r\n"], { type:"text/csv" }));
  link.download = "wake-words-" + release.sha256.slice(0,10) + ".csv";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 5000);
};

async function refresh() {
  if ($("refresh").disabled) return;
  $("refresh").disabled = true;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  const get = async path => {
    const r = await fetch(path, { cache:"no-store", credentials:"omit", signal:controller.signal });
    if (!r.ok) throw new Error("Cannot load data");
    return r.json();
  };
  try {
    const catalog = await get("/packs/index.json");
    const pack = catalog.packs.find(p => p.id === "iterate-pack" && p.format === "IKWW2");
    if (pack.models.join() !== legacyModels.join()) throw new Error("New release");
    const data = await get("/api/dashboard/" + pack.sha256);
    if (data.pack_sha256 !== pack.sha256 || !Number.isInteger(data.today) || !Array.isArray(data.rows) || !Array.isArray(data.sessions)) {
      throw new Error("Invalid report");
    }
    release = pack;
    report = data;
    render();
    $("problem").hidden = true;
    $("pack").textContent = pack.sha256.slice(0,8);
    $("connection").className = "live";
    $("connection").textContent = "Updated " + new Date().toLocaleTimeString([], { hour:"2-digit", minute:"2-digit" });
  } catch {
    $("connection").className = "";
    if (!report) $("connection").textContent = "Offline";
    $("problem").hidden = false;
    $("problem").textContent = "Couldn’t refresh feedback. " +
      (report ? "Showing the last successful report." : "Try again or open a test below.");
  } finally {
    clearTimeout(timer);
    $("refresh").disabled = false;
  }
}
render();
$("refresh").onclick = liveQuery(["ratings"],refresh).refresh;
