import { plainWords,displayName } from "./links.js";

// Live deltas use the processor contract slug, shared by every viewer.
export const streamKey="wakewords";
export const panels={
  scores:{title:"Model scores",width:736,height:536,place:"center"},
  feedback:{title:"Player feedback",width:576,height:392,place:"right"},
  training:{title:"Training cost",width:576,height:520,place:"right"},
  runs:{title:"Agent runs",width:736,height:454,place:"center"},
};
export function selectionOf(panel,word="") {
  if (!Object.hasOwn(panels,panel) || typeof panel!=="string" ||
      (word!=="" && !plainWords.includes(word))) return null;
  return {panel,word:panel==="training" && !word ? plainWords[0] : word};
}
export function heading(panel,word) {
  return panels[panel].title+(word?" · "+displayName(word):"");
}
export function snippet(panel,word) {
  return 'await itx.append(await itx.cd("/wakewords").facets.get("app").widget('+
    JSON.stringify(panel)+(word?', '+JSON.stringify(word):"")+'))';
}
