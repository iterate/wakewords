// Public vocabulary in the same order as the starter pack. Invitation text
// never becomes a filename, a detector slug or an arbitrary test prompt.
export const allModels = ["computer", "ok_computer", "iterate", "ok_iterate", "jeeves", "ok_jeeves"];
export const displayName = name => name.split("_").filter(Boolean).map(s => s === "ok" ? "OK" : s[0].toUpperCase() + s.slice(1)).join(", ");

export function selection(params) {
  const values = ["word", "words", "models"].flatMap(key => params.getAll(key));
  if (!values.length) return { models: null, unknown: false };
  const wanted = new Set(values.flatMap(s => s.toLowerCase().replace(/\bok(?:ay)?,\s*/g, "ok_")
    .split(",")).map(v => v.trim().replace(/[\s-]+/g, "_").replace(/^okay_/, "ok_")).filter(Boolean));
  const models = allModels.filter(name => wanted.has(name));
  return { models, unknown: !models.length || wanted.size > models.length };
}

export function quickPath(words, mode = "1", compare = false) {
  const names = words.length === allModels.length ? "" : "&words=" + words.join(",");
  const previous = compare && mode !== "free" && words.some(w => w !== "ok_computer");
  return "/?test=" + mode + names + (previous ? "&compare=1" : "");
}

export function testLink(words, script = "") {
  if (script.startsWith("quick-")) return location.origin + quickPath(words, script.slice(6));
  const url = new URL("/studio", location.origin);
  if (words.length !== allModels.length) url.searchParams.set("words", words.join(","));
  if (script) url.searchParams.set("script", script);
  return url.href.replaceAll("%2C", ",");
}
