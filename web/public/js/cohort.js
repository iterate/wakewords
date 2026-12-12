// Training, validation and testing use disjoint browsers across words.
// Keep preview, upload validation and offline exports on the same split.
export function fnv1a32(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

export function sharedCohort(speakerId) {
  const historical = /^(?:web|join)_[a-z0-9]{1,8}$/i.test(speakerId);
  return !historical && fnv1a32(speakerId) % 5 === 0 ? "eval" : "train";
}

export function partition(browser) {
  if (sharedCohort(browser) === "eval") return "test";
  return fnv1a32("validation-v1/" + browser) % 5 === 0 ? "validation" : "train";
}
