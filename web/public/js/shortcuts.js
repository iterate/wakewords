// Common actions advertise a direct shortcut. Press ? anywhere to put
// one-shot hints on the other controls, including newly rendered ones.
const controls="button,a[href],summary,input,textarea,select,audio[controls],video[controls],[role=slider],[role=button]";
const native="textarea,select,input,audio,video,[role=slider],[role=textbox]";
const keys="1234567890ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const help=document.createElement("button");
help.type="button";
help.id="keyboard-help";
help.title="Keyboard shortcuts (?)";
help.setAttribute("aria-label","Show keyboard shortcuts");
help.setAttribute("aria-keyshortcuts","?");
help.textContent="Shortcuts";
const layer=document.createElement("div");
layer.id="key-hints";
layer.setAttribute("aria-hidden","true");
const quick=document.getElementById("controls");
if (quick && document.querySelector(".brand")) quick.append(help);

let hints=new Map(), prefix="", pending=0;
const scope=()=>document.activeElement?.closest("dialog[open]") ||
  [...document.querySelectorAll("dialog[open]")].at(-1) ||
  document.querySelector(".drawer-open #drawer:not([inert])") || document.body;

function hit(node) {
  if (node===help || node.matches(":disabled,[aria-disabled=true]") || node.closest("[inert],[hidden]")) return;
  for (const r of node.getClientRects()) {
    const left=Math.max(0,r.left), right=Math.min(innerWidth,r.right);
    const top=Math.max(0,r.top), bottom=Math.min(innerHeight,r.bottom);
    if (right>left && bottom>top && node.contains(document.elementFromPoint((left+right)/2,(top+bottom)/2)))
      return {left,top,right,bottom};
  }
}

// No observers or geometry reads on the audio path while hints are closed.
const refresh=()=>{ if (layer.isConnected && !pending) pending=requestAnimationFrame(show); };
const observer=new MutationObserver(refresh);
function hide() {
  observer.disconnect();
  cancelAnimationFrame(pending);
  pending=0;
  prefix="";
  hints.clear();
  layer.remove();
  help.setAttribute("aria-pressed","false");
}
function show() {
  hide();
  const root=scope();
  const visible=[...root.querySelectorAll(controls)].map(node=>({node,box:hit(node)})).filter(o=>o.box);
  const free=[...keys].filter(k=>!visible.some(o=>o.node.getAttribute("aria-keyshortcuts")===k));
  const others=visible.filter(o=>!o.node.hasAttribute("aria-keyshortcuts"));
  // Use a fixed length within the generated set so no hint can be a
  // prefix of another. A long list of recordings can always be scrolled.
  let pool=free;
  while (pool.length<others.length && pool.length) pool=pool.flatMap(a=>[...keys].map(b=>a+b));
  const slots=[];
  layer.replaceChildren();
  for (const {node,box} of visible) {
    const key=node.getAttribute("aria-keyshortcuts") || pool.shift();
    if (!key) continue;
    const badge=document.createElement("kbd");
    badge.textContent=key;
    const x=Math.max(1,Math.min(innerWidth-55,box.left-6));
    let y=Math.max(1,Math.min(innerHeight-23,box.top-8));
    const w=Math.max(22,key.length*8+10);
    // Adjacent chart bars are sometimes narrower than a keycap.
    while(slots.some(s=>x<s.x+s.w && x+w>s.x && Math.abs(y-s.y)<22) && y<innerHeight-45) y+=22;
    slots.push({x,y,w});
    badge.style.left=x+"px";
    badge.style.top=y+"px";
    hints.set(key,{node,badge});
    layer.append(badge);
  }
  root.append(layer);
  help.setAttribute("aria-pressed","true");
  observer.observe(root,{childList:true,subtree:true,attributes:true,attributeFilter:["hidden","disabled","open","inert"]});
}
function toggle() { if (layer.isConnected) hide(); else show(); }
help.onclick=()=>{ help.blur(); toggle(); };
addEventListener("scroll",refresh,true);
addEventListener("resize",refresh);
addEventListener("blur",hide);
addEventListener("pointerdown",e=>{ if(e.target!==help) hide(); },true);
addEventListener("keydown",e=>{
  if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.isComposing || document.hidden) return;
  const target=e.target;
  if (target.isContentEditable || target.closest?.("textarea,input:not([type=checkbox]):not([type=radio]),[role=textbox]")) return;
  if (e.key==="?") {
    e.preventDefault();
    if (!e.repeat) toggle();
    return;
  }
  if (e.shiftKey) return;
  const key=e.key===" " ? "Space" : e.key.length===1 ? e.key.toUpperCase() : e.key;
  const open=layer.isConnected;
  if (key==="Tab") return hide();
  if (key==="Escape" && open) {
    e.preventDefault();
    e.stopPropagation();
    return hide();
  }
  if (!["Enter","Space"].includes(key) && !/^[A-Z0-9]$/.test(key)) return;
  // Keep the word picker and recording history one keystroke away.
  if (!prefix && (key==="W" || key==="H") && scope()===document.body && !target.closest?.(native)) {
    const menu=document.getElementById("more-open");
    const action=document.querySelector('#more [aria-keyshortcuts="'+key+'"]');
    if (menu && action && hit(menu)) {
      e.preventDefault();
      hide();
      if (!e.repeat) action.click();
      return;
    }
  }
  let node;
  if (open) {
    const code=prefix+key;
    node=hints.get(code)?.node;
    if (!node) {
      if (![...hints.keys()].some(k=>k.startsWith(code))) return hide();
      e.preventDefault();
      if (!e.repeat) {
        prefix=code;
        for (const [k,{badge}] of hints) badge.hidden=!k.startsWith(code);
      }
      return;
    }
    hide();
  } else {
    if (target.closest?.(native) || (["Enter","Space"].includes(key) && target.closest?.(controls) &&
        target.getAttribute("aria-keyshortcuts")!==key)) return;
    // Keep muscle memory for the old keys without taking over Film notes.
    const vote=key==="Y" ? "J" : key==="N" ? "K" : "";
    if (vote) node=[...scope().querySelectorAll(':is(#judge,#responses,.ww-card) [aria-keyshortcuts="'+vote+'"]')].find(hit);
    node??=[...scope().querySelectorAll('[aria-keyshortcuts="'+key+'"]')].find(hit);
  }
  if (!node || !hit(node) || !scope().contains(node)) return;
  e.preventDefault();
  e.stopPropagation();
  if (e.repeat) return;
  // Leave the final Enter to the user for publication and destructive actions.
  if (node.matches("#give,#opt-in,#allow-rounds,#deleteTake,#uploadCloudBtn,.retry button,#workspace button:not(#prev,#next,#refresh)")) {
    node.focus();
    return;
  }
  if (node.matches("audio,video")) {
    node.focus();
    if (node.paused) node.play().catch(()=>{}); else node.pause();
  } else if (node.matches(native) && !node.matches("[type=checkbox],[type=radio]")) {
    node.focus();
  } else node.click();
},true);
