// Pointer capture keeps a release outside the button reliable on touch
// screens. Close on loss of focus, a cancelled gesture or a stuck pointer.
export function holdToTalk(button,open,close) {
  let owner=null, timer, key;
  function begin(id) {
    if (owner!==null || button.hidden || !open()) return false;
    owner=id;
    timer=setTimeout(release,12000);
    return true;
  }
  function release() {
    if (owner===null) return;
    clearTimeout(timer);
    owner=null;
    close();
  }
  button.oncontextmenu=e=>e.preventDefault();
  button.onpointerdown=e=>{
    if (!e.isPrimary || e.button!==0) return;
    e.preventDefault();
    if (begin(e.pointerId)) {
      try { button.setPointerCapture(e.pointerId); } catch { release(); }
    }
  };
  const end=e=>{ if (owner===e.pointerId) release(); };
  button.onlostpointercapture=end;
  for (const event of ["pointerup","pointercancel"]) window.addEventListener(event,end,true);
  // Space works on the test surface even after a click on the prompt.
  // Preserve typing, playback shortcuts and native activation of other controls.
  const name=e=>e.code==="Space" || e.key===" " ? "Space" : e.key;
  window.addEventListener("keydown",e=>{
    const id=name(e);
    if (key===id) return e.preventDefault();
    if (button.hidden || e.repeat || e.defaultPrevented || e.isComposing ||
        e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || document.querySelector("dialog[open]")) return;
    if (id!=="Space" && !(id==="Enter" && e.target===button)) return;
    if (e.target!==button && (e.target.isContentEditable ||
        e.target.closest?.("a,button,input,textarea,select,summary,audio,video,[role=textbox],[role=slider]"))) return;
    if (begin(id)) {
      key=id;
      e.preventDefault();
    }
  });
  window.addEventListener("keyup",e=>{
    if (name(e)!==key) return;
    e.preventDefault();
    if (owner===key) release();
    key=null;
  },true);
  // Assistive technologies can activate a button without a pointer.
  button.onclick=e=>{
    if (e.detail===0 && !e.pointerType) owner==="assist" ? release() : begin("assist");
  };
  button.onblur=release;
  window.addEventListener("blur",()=>{ key=null; release(); });
  window.addEventListener("pagehide",()=>{ key=null; release(); });
  return release;
}
