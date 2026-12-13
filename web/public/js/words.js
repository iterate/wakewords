import { allModels } from "./links.js";

// Style quoted speech at render time. Names, prompts, captions, recordings
// and event payloads stay plain strings. Include custom campaign names as
// literal text, never as HTML or regular expressions.
const names = new Set(allModels.map(word=>word.replace(/^ok_/,"")));
let pattern;
export function includeWord(name) {
  const text = name.replace(/[“”]/g,"").trim().toLowerCase();
  if (text && !names.has(text)) { names.add(text); pattern=null; }
}

export function spoken(text) {
  if (typeof text!=="string" || !text.includes("“")) return text;
  if (!pattern) {
    const choices=[...names].sort((a,b)=>b.length-a.length).map(name=>name.replace(/[.*+?^${}()|[\]\\]/g,"\\$&"));
    pattern=new RegExp("\\b(?:ok(?:ay)?[, ]+)?(?:"+choices.join("|")+")\\b","giu");
  }
  // A single inline wrapper also preserves spacing inside flex buttons.
  const line=document.createElement("span");
  for (const part of text.split(/(“[^“”]*”)/u)) {
    if (!part.startsWith("“")) { line.append(part); continue; }
    let end=0;
    for (const m of part.matchAll(pattern)) {
      const whole=m[0].length===part.length-2;
      const word=document.createElement("span");
      word.className="wake";
      word.textContent=whole ? part : m[0];
      if (whole && part===text) return word;
      line.append(part.slice(end,whole ? 0 : m.index),word);
      end=whole ? part.length : m.index+m[0].length;
    }
    line.append(part.slice(end));
  }
  return line.childElementCount ? line : text;
}

// The older studio renders HTML templates. Serialize text nodes so that
// even a participant’s custom script is escaped before insertion.
export function spokenHTML(text) {
  const span=document.createElement("span");
  span.append(spoken(text));
  return span.innerHTML;
}
