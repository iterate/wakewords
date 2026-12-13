// Public vocabulary in the same order as the starter pack. Invitation text
// never becomes a filename, a detector slug or an arbitrary test prompt.
export const allModels = ["computer", "ok_computer", "iterate", "ok_iterate", "jeeves", "ok_jeeves"];

// A pack is a historical release. Only the three bare names are playable.
export const plainWords = allModels.filter(name => !name.startsWith("ok_"));

// An old invite can list both spellings. Deduplicate before the detector,
// prompt deck, result cards and share links see the selection.
const bareName = name => allModels.includes(name) ? name.replace(/^ok_/, "") : name;
export function playableWords(names) {
  const requested = new Set(names.map(bareName));
  return plainWords.filter(name => requested.has(name));
}
export const playableLine = p => plainWords.includes(p.word) && !/\b(?:ok(?:ay)?|hey)\b/i.test(p.text);

// Keep typography out of spoken prompts, recordings and training data.
export const spokenName = name => name.split("_").filter(Boolean)
  .map(s => s === "ok" ? "OK" : s[0].toUpperCase() + s.slice(1)).join(", ");
export const campaignName = name => name.replace(/_/g, " ").replace(/\b\w/g, c => c.toUpperCase()).replace(/^Ok /, "OK, ");
export const unquote = text => text.trim().replace(/^["“](.*)["”]$/s, "$1");
export const displayName = name => unquote(campaignName(name).replace(/\bTldraw\b/, "tldraw"));

// Old links can still separate a direction from the line with quotation marks.
export function splitPrompt(text) {
  const m = text.match(/^([^"“]{1,80}?)\s*[:：]\s*["“]([\s\S]+)["”]\s*$/)
    || text.match(/^(Say|Read)(?:\s*[:：]\s*|\s+(?=["“]))(.+)$/i);
  return { instr: m ? m[1].trim() : "", quote: unquote(m ? m[2] : text) };
}
export function displayPrompt(text) {
  const line = splitPrompt(text);
  return line.instr ? line.instr + " " + line.quote : line.quote;
}

export function selection(params) {
  const values = ["word", "words", "models"].flatMap(key => params.getAll(key));
  if (!values.length) return { models: null, unknown: false };
  const wanted = new Set(values.flatMap(s => s.toLowerCase().replace(/\bok(?:ay)?,\s*/g, "ok_")
    .split(",")).map(v => v.trim().replace(/[\s-]+/g, "_").replace(/^okay_/, "ok_")).filter(Boolean));
  const models = playableWords([...wanted]);
  return { models, unknown: !models.length || [...wanted].some(name => !allModels.includes(name)) };
}

export function quickPath(words, mode = "1", compare = false) {
  words = playableWords(words);
  const names = words.length === plainWords.length ? "" : "&words=" + words.join(",");
  const previous = compare && mode !== "free" && words.length > 0;
  return "/?test=" + mode + names + (previous ? "&compare=1" : "");
}

export function testLink(words, script = "") {
  if (script.startsWith("quick-")) return location.origin + quickPath(words, script.slice(6));
  const url = new URL("/studio", location.origin);
  words = playableWords(words);
  if (words.length !== plainWords.length) url.searchParams.set("words", words.join(","));
  if (script) url.searchParams.set("script", script);
  return url.href.replaceAll("%2C", ",");
}
