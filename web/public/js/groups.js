// A selection can span incompatible neural networks. Keep each shared trunk
// once and never feed an unselected head, even while replaying a recording.
import { allModels, wordCandidate } from "./links.js";
import { sha256 } from "./recording.js";

export const packId = word => wordCandidate(word)?.pack || "iterate-pack";
export const groupNames = id => allModels.filter(word => packId(word) === id);

export function groupByPack(models) {
  const groups = new Map();
  for (const model of models) {
    const id = packId(model.name);
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(model);
  }
  if (!groups.size || new Set(models.map(m => m.name)).size !== models.length)
    throw new Error("Choose different wake words.");
  return [...groups];
}

// IKWW headers contain the exact byte length. Hashing the selected files in
// catalog order binds routes and thresholds too. Single-file hashes stay valid.
export function selectionHash(groups) {
  if (groups.length === 1) return sha256(groups[0].bytes);
  const mode = new TextEncoder().encode("ikww2/independent/v1\0");
  const all = new Uint8Array(groups.reduce((n,g) => n + g.bytes.length, mode.length));
  all.set(mode);
  let offset = mode.length;
  for (const {bytes} of groups) {
    all.set(bytes, offset);
    offset += bytes.length;
  }
  return sha256(all);
}
