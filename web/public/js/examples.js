import { heroFace } from "./crt.js";

// The first line is in the HTML, including on a slow connection. Keep
// examples separate from the prompts that actually enter a recording.
export const requests = [
  "wake up!", "play some jazz.", "set a timer.", "dim the lights.", "tell me a joke.",
  "read to me.", "flip a coin.", "find my phone.", "start the car.", "more bass!",
  "show the moon.", "call Mum.", "open the blinds.", "what time is it?", "next song.",
  "take us home.", "sing with me!", "start the kettle.", "save my spot.", "order pizza.",
  "how’s traffic?", "open the gate.", "read the news.", "roll the dice.", "take a photo.",
  "check the oven.", "one more song!", "start a list.", "water the fern.", "turn the page.",
  "is it raining?", "play it again.", "speak softly.", "start a workout.", "let’s dance!",
  "send it.", "close the roof.", "where’s Mars?", "set an alarm.", "lights out.",
];

export function showRequest(line,text) {
  line.textContent=text;
  line.classList.toggle("long",text.length>12);
  line.classList.toggle("short",text.length<10);
}

export function examples(bubble,player,menu,names) {
  const name=bubble.querySelector(".wake");
  name.textContent=names[0]+",";
  const line=bubble.querySelector(".request");
  const cover=document.getElementById("film-entry");
  cover.insertAdjacentHTML("beforeend",heroFace);
  const face=cover.lastElementChild;
  const reduce=matchMedia("(prefers-reduced-motion: reduce)");
  let index=0, timer, nap, hint, paused=false;
  const ready=()=>!paused && !reduce.matches && !document.hidden && player.hidden &&
    bubble.isConnected && !bubble.closest("[hidden]") && !document.body.classList.contains("setup");
  function schedule() {
    clearTimeout(timer);
    clearTimeout(nap);
    clearTimeout(hint);
    bubble.removeAttribute("data-hint");
    cover.removeAttribute("data-snooze");
    menu.hidden=reduce.matches || !bubble.isConnected || !!bubble.closest("[hidden]");
    if (reduce.matches && index) {
      index=0;
      name.textContent=names[0]+",";
      showRequest(line,requests[0]);
    }
    if (!ready()) return;
    if (!index) cover.setAttribute("data-snooze","");
    else nap=setTimeout(()=>cover.setAttribute("data-snooze",""),1470);
    hint=setTimeout(()=>bubble.setAttribute("data-hint",""),2660);
    timer=setTimeout(next,3600);
  }
  async function next() {
    if (ready() && !document.querySelector("dialog[open]") && bubble.getBoundingClientRect().bottom>0) {
      await line.animate([{transform:"none",opacity:1},{transform:"translateY(-17%)",opacity:0}],
        {duration:125,easing:"cubic-bezier(.23,1,.32,1)"}).finished;
      if (ready() && !document.querySelector("dialog[open]")) {
        index=(index+1)%requests.length;
        if (names.length>1) name.textContent=names[index%names.length]+",";
        showRequest(line,requests[index]);
        // Read the new line, look back to the speaker. Blinks are infrequent.
        const pupils=face.querySelector(".crt-pupils");
        pupils.animate([{transform:"none"},{transform:"translate(11px,-11px)",offset:.22},
          {transform:"translate(11px,-11px)",offset:.65},{transform:"none"}],
          {duration:970,easing:"cubic-bezier(.23,1,.32,1)"});
        if (index%2===1) face.querySelector(".crt-eyes").animate(
          [{transform:"none"},{transform:"scaleY(.08)"},{transform:"none"}],
          {duration:150,delay:740});
        line.animate([{transform:"translateY(22%)",opacity:0},{transform:"none",opacity:1}],
          {duration:200,easing:"cubic-bezier(.23,1,.32,1)"});
      }
    }
    schedule();
  }
  menu.onclick=()=>{
    paused=!paused;
    menu.textContent=paused ? "Resume headline" : "Pause headline";
    menu.toggleAttribute("data-paused",paused);
    schedule();
  };
  reduce.addEventListener("change",schedule);
  document.addEventListener("visibilitychange",schedule);
  const observer=new MutationObserver(schedule);
  for (const node of [player,bubble.closest("#welcome")])
    observer.observe(node,{attributes:true,attributeFilter:["hidden"]});
  observer.observe(bubble.parentElement,{childList:true});
  observer.observe(document.body,{attributes:true,attributeFilter:["class"]});
  schedule();
}
