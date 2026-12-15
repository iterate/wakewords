import { opinion } from "./opinions.js";
import { spoken, includeWord } from "./words.js";
import { displayName, unquote } from "./links.js";
export const $=id=>document.getElementById(id);
export const labels={tp:"Correct wake",fp:"False wake",fn:"Missed",tn:"Stayed quiet"};
export const durations=c=>(c.durationMs/1000).toFixed(2)+" s · "+c.split;
export function el(tag,text,className) {
  const node=document.createElement(tag);
  if (text) node.append(spoken(text));
  if (className) node.className=className;
  return node;
}
export function link(label,url,style) {
  const a=el("a",label,style);
  a.href=url;
  return a;
}
export function audio(src,label) {
  const audio=el("audio");
  audio.controls=true;
  audio.preload="none";
  audio.setAttribute("aria-label",label);
  audio.src=src;
  audio.onplay=()=>document.querySelectorAll("audio").forEach(p=>{ if (p!==audio) p.pause(); });
  return audio;
}
export function choose(words) {
  const selected=new URLSearchParams(location.search).get("word");
  const word=words.includes(selected) ? selected : words[0];
  includeWord(displayName(word));
  $("word").replaceChildren(...words.map(w=>new Option(displayName(w),w,w===word,w===word)));
  $("word").onchange=()=>location.assign(location.pathname+"?word="+$("word").value+location.hash);
  return word;
}
export async function get(url,body) {
  const r=await fetch(url,{credentials:url.startsWith("/api/owner/")?"same-origin":"omit",
    referrerPolicy:"no-referrer",redirect:"error",...(body ? {
      method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body),
    }:{})});
  if (!r.ok) {
    const message=(await r.json().catch(()=>({}))).error || "Couldn’t load this view. Refresh to try again.";
    throw Object.assign(Error(message),{status:r.status});
  }
  return r.json();
}
export function troubleRow(line) {
  if (opinion(line.text)) return tryLine(line,"Would you want a wake-up? · Feedback only");
  const fails=line.failures ?? Math.min(line.trials,line.misses+line.falseWakes);
  const result=line.trials ? [fails+" of "+line.trials+" failed",line.misses && line.misses+" missed",
    line.falseWakes && line.falseWakes+" false "+(line.falseWakes===1?"wake":"wakes")].filter(Boolean).join(" · ") :
    (line.kind==="positive"?"Should wake":"Should stay quiet");
  return tryLine(line,result);
}
export function tryLine(line,result) {
  const row=el("div","","line"), title=el("div");
  const button=link("Try","/?test=mix&words="+line.word+"&phrase="+line.id+"#mic","button good");
  button.setAttribute("aria-label","Try "+unquote(line.text));
  title.append(el("b",unquote(line.text)),el("p",result));
  row.append(title,button);
  return row;
}
