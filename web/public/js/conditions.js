export const clipConsent = "clip-training-evaluation-and-model-release-v1";

export const publicClipConsent = "public-clip-and-label-cc0-1.0-v1";

// Shared by the opt-in form and Worker. Never infer these from the browser.
export const conditions = {
  accent: ["English accent", {
    gb: "British", gb_north: "Northern English", gb_scotland: "Scottish", gb_wales: "Welsh",
    ie: "Irish", us: "American", ca: "Canadian", au: "Australian",
    nz: "New Zealand", in: "Indian", za: "South African", other: "Other or mixed",
  }],
  distance: ["Distance from microphone", {
    close: "Within arm’s reach", nearby: "About 1–2 metres", far: "Over 2 metres",
  }],
  background: ["Background sound", {
    quiet: "Quiet", people: "Conversation", media: "Music, TV or radio", noise: "Other noise",
  }],
  first_t: ["First T in “Iterate” (only sent for this word)", {
    clear: "Clear T, like “tea”", tap: "Quick tap, like American “city”", other: "Another sound",
  }],
};

// Return only fields the contributor explicitly chose. In particular, do
// not copy arbitrary text, location or extra fields into the stored record.
export function testConditions(input, word) {
  const selected = {};
  for (const [key, [, choices]] of Object.entries(conditions)) {
    if (key === "first_t" && word !== "iterate" && word !== "ok_iterate") continue;
    const value = input?.[key];
    if (typeof value === "string" && Object.hasOwn(choices, value)) selected[key] = value;
  }
  return Object.keys(selected).length ? selected : undefined;
}
