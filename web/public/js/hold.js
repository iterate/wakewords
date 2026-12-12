// Pointer capture keeps a release outside the button reliable on touch
// screens. Close on loss of focus, a cancelled gesture or a stuck pointer.
export function holdToTalk(button,open,close) {
  let owner=null, timer;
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
  button.onkeydown=e=>{
    if (![" ","Enter"].includes(e.key)) return;
    e.preventDefault();
    if (!e.repeat) begin(e.key);
  };
  button.onkeyup=e=>{ if (e.key===owner) { e.preventDefault(); release(); } };
  // Assistive technologies can activate a button without a pointer.
  button.onclick=e=>{
    if (e.detail===0 && !e.pointerType) owner==="assist" ? release() : begin("assist");
  };
  button.onblur=release;
  window.addEventListener("blur",release);
  return release;
}
