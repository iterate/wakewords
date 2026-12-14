let playback;
// A note is tied to the paused picture and this cut. No film feedback is
// posted to the wake-word dataset or sent to another person by this page.
const $=id=>document.getElementById(id);
const panel=$("film-notes"), film=$("home-film");
const field=$("film-comment"), status=$("note-status");
const key="wakewords.film.notes."+panel.dataset.cut;
const fps=60;
const stamp=t=>"0:"+t.toFixed(3).padStart(6,"0");
let notes=[], editing, at;
try {
  notes=JSON.parse(localStorage.getItem(key) || "[]").filter(n=>
    Number.isFinite(n.t) && n.t>=0 && n.t<=Number($("film-position").max) && typeof n.text==="string");
} catch { /* Review and copy still work without persistent storage. */ }

function refresh() {
  if (panel.hidden) return;
  $("frame-time").textContent=stamp(playback().currentTime);
  $("film-position").value=playback().currentTime;
  $("film-position").setAttribute("aria-valuetext",stamp(playback().currentTime));
  $("note-play").textContent=playback().paused?"▶":"Ⅱ";
  $("note-play").setAttribute("aria-label",playback().paused?"Play film":"Pause film");
}
for(const event of ["timeupdate","seeked","pause","play"]) film.addEventListener(event,refresh);

// Loading the master can take longer than opening the notes. Retain
// the last requested frame until a real seek is possible.
let pending;
film.addEventListener("loadedmetadata",()=>{
  if (!panel.hidden && pending!=null) seek(pending);
});
function seek(t) {
  playback().pause();
  if (!Number.isFinite(playback().duration)) { pending=t; return; }
  pending=undefined;
  playback().currentTime=Math.max(0,Math.min(t,playback().duration-1/1000));
  refresh();
}
function step(delta) {
  const frame=Math.floor(playback().currentTime*fps+.0001);
  seek((frame+delta+.5)/fps);
}
$("film-position").oninput=e=>seek(+e.target.value);
$("note-play").onclick=()=>{ if (playback().paused) playback().play().catch(()=>{}); else playback().pause(); };
$("prev-frame").onclick=()=>step(-1);
$("next-frame").onclick=()=>step(1);

function update() {
  const filled=!!field.value.trim();
  $("save-note").disabled=!filled;
  if (!filled) at=editing?.t;
  $("save-note").textContent=filled ? (editing ? "Update " : "Save ")+stamp(at) : "Save note";
}
field.onfocus=()=>playback().pause();
field.oninput=()=>{ at??=playback().currentTime; update(); };
field.onkeydown=e=>{
  if (e.key==="Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    if (!e.repeat) $("save-note").click();
  }
};
function clear() {
  at=editing=undefined;
  field.value="";
  field.blur();
  update();
}
function button(text,label,action) {
  const b=document.createElement("button");
  b.type="button";
  b.textContent=text;
  b.setAttribute("aria-label",label);
  b.onclick=action;
  return b;
}
function render() {
  $("copy-notes").disabled=notes.length===0;
  $("note-export").hidden=true;
  const list=$("note-list");
  list.replaceChildren();
  for (const note of notes) {
    const time=stamp(note.t);
    const li=document.createElement("li");
    li.append(button(time,"Go to "+time,()=>seek(note.t)),
      button(note.text,"Edit note at "+time,()=>{
        seek(note.t);
        editing=note;
        at=note.t;
        field.value=note.text;
        update();
        field.focus();
      }),
      button("×","Remove note at "+time,()=>{
        if (note===editing) clear();
        notes=notes.filter(n=>n!==note);
        save();
      }));
    list.append(li);
  }
}
function save() {
  notes.sort((a,b)=>a.t-b.t);
  render();
  try {
    localStorage.setItem(key,JSON.stringify(notes));
    status.textContent=notes.length ? "On this device only. Copy notes to share." : "No notes saved.";
  } catch {
    status.textContent="Storage unavailable. Copy your notes before leaving.";
  }
}
$("film-form").onsubmit=e=>{
  e.preventDefault();
  const text=field.value.trim();
  if (!text) return;
  if (editing) editing.text=text;
  else notes.push({t:at ?? playback().currentTime,text});
  clear();
  save();
};
$("copy-notes").onclick=async()=>{
  const text=["Wake words · Cut "+panel.dataset.cut,...notes.map(n=>stamp(n.t)+"  "+n.text)].join("\n");
  try {
    await navigator.clipboard.writeText(text);
    status.textContent="Copied. Paste your notes into the chat.";
  } catch {
    const output=$("note-export");
    output.hidden=false;
    output.value=text;
    output.select();
    status.textContent="Select and copy the notes below.";
  }
};
$("notes-back").onclick=()=>{
  pending=undefined;
  playback().pause();
  film.controls=true;
  film.setAttribute("aria-keyshortcuts","Space");
  film.onclick=null;
  panel.hidden=true;
  film.focus({preventScroll:true});
};
export function review(player) {
  playback=player;
  if (film.hidden) return;
  playback().pause();
  film.controls=false;
  film.removeAttribute("aria-keyshortcuts");
  film.onclick=$("note-play").onclick;
  panel.hidden=false;
  render();
  refresh();
  $("notes-back").focus({preventScroll:true});
}
