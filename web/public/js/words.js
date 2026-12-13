import { allModels } from "./links.js";

// Style wake words in plain text at render time. Names, prompts, captions, recordings
// and event payloads stay plain strings. Include custom campaign names as
// literal text, never as HTML or regular expressions.
const names = new Set(allModels.map(word=>word.replace(/^ok_/,"")));
let pattern;
export function includeWord(name) {
  const text = name.replace(/[“”]/g,"").trim().toLowerCase();
  if (text && !names.has(text)) { names.add(text); pattern=null; }
}

export function spoken(text) {
  if (typeof text!=="string" || !text) return text;
  if (!pattern) {
    const choices=[...names].sort((a,b)=>b.length-a.length).map(name=>name.replace(/[.*+?^${}()|[\]\\]/g,"\\$&"));
    pattern=new RegExp("\\b(?:ok(?:ay)?[, ]+)?(?:"+choices.join("|")+")\\b","giu");
  }
  let line, end=0;
  for (const m of text.matchAll(pattern)) {
    const word=document.createElement("span");
    word.className="wake";
    word.textContent=m[0];
    if (m[0]===text) return word;
    line ??= document.createElement("span");
    line.append(text.slice(end,m.index),word);
    end=m.index+m[0].length;
  }
  if (!line) return text;
  line.append(text.slice(end));
  return line;
}

// The older studio renders HTML templates. Serialize text nodes so that
// even a participant’s custom script is escaped before insertion.
export function spokenHTML(text) {
  const span=document.createElement("span");
  span.append(spoken(text));
  return span.innerHTML;
}
