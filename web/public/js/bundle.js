/* IEEE 802.3 CRC32 matching C99 wake_word_bundle_crc32 */
const CRC32_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[i] = c >>> 0;
  }
  return t;
})();
export function crc32Bytes(u8) {
  let c = 0xffffffff;
  for (let i = 0; i < u8.length; i++) c = CRC32_TABLE[(c ^ u8[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// The shared block includes the optional ending verifier. Inspect the
// length before reading any settings. A pair of single-head files must
// share the verifier as well as the underlying networks.
function sharedBlock(bytes, view, records = 1) {
  const verifier = 32480;
  for (const count of [1, 2]) {
    const end = 32 + count * 109536;
    const size = bytes.length - end - records * (96 + count * 104);
    if (size !== 0 && size !== verifier) continue;
    const group = bytes[end + size + 95];
    if (size) {
      if (group < 1 || group > 3 || bytes[end + 15] ||
          bytes.subarray(end + 12, end + 15).some((ms) => ms > 150)) {
        throw new Error("Unsupported IKWW2 verifier settings.");
      }
      for (let i = 0; i < 12; i += 2) {
        if (Math.abs(view.getInt16(end + i, true)) > 1024) {
          throw new Error("Unsupported IKWW2 verifier threshold.");
        }
      }
    } else if (group) {
      throw new Error("Unsupported IKWW2 group without a verifier.");
    }
    return bytes.subarray(32, end + size);
  }
  throw new Error("Unexpected IKWW2 length.");
}

// Extract complete, independently verifiable files from one released pack.
// The shared networks and verifier account for almost all of each download.
// The frame engine must never see heads the recipient did not select.
export function unpackSelection(bytes, names, wanted) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  if (bytes.length < 32 || !names.length || names.length > 16 ||
      String.fromCharCode(...bytes.subarray(0, 8)) !== "IKWW2\0\0\0" ||
      dv.getUint32(8,true) !== 2 || dv.getUint32(12,true) !== names.length ||
      dv.getUint32(16,true) !== bytes.length || dv.getUint32(20,true) !== crc32Bytes(bytes.subarray(32)) ||
      bytes.subarray(24,32).some(v => v !== 0)) throw new Error("Invalid shared pack.");
  const offset = 32 + sharedBlock(bytes,dv,names.length).length;
  const stride = (bytes.length - offset) / names.length;
  return wanted.map(name => {
    const i = names.indexOf(name);
    if (i < 0) throw new Error("Unknown wake word.");
    const part = new Uint8Array(offset + stride);
    part.set(bytes.subarray(0,offset));
    part.set(bytes.subarray(offset + i*stride,offset + (i+1)*stride),offset);
    if (String.fromCharCode(...part.subarray(offset,offset+24)).split("\0")[0] !== name)
      throw new Error("Unexpected model order.");
    const view = new DataView(part.buffer);
    view.setUint32(12,1,true);
    view.setUint32(16,part.length,true);
    view.setUint32(20,crc32Bytes(part.subarray(32)),true);
    return { name, bytes:part };
  });
}

/** Stitch complete IKWW1 records or compatible IKWW2 heads. Never duplicate a trunk. */
export function assemble(parts) {
  if (!parts.length || parts.length > 16 || new Set(parts.map((p) => p.name)).size !== parts.length) {
    throw new Error("Choose 1–16 different wake words.");
  }
  const version = parts[0].bytes[8];
  let trunk, noiseFilter;
  const records = parts.map(({ bytes, name, route }) => {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
    if (bytes.length < 32 || ![1, 2].includes(version) ||
        String.fromCharCode(...bytes.subarray(0, 8)) !== "IKWW" + version + "\0\0\0" ||
        dv.getUint32(8, true) !== version || dv.getUint32(12, true) !== 1 ||
        dv.getUint32(16, true) !== bytes.length || dv.getUint32(20, true) !== crc32Bytes(bytes.subarray(32)) ||
        (version === 2 && bytes.subarray(24, 32).some((v) => v !== 0))) {
      throw new Error("Choose compatible standalone files of the same IKWW version.");
    }
    if (version === 2) {
      const incoming = sharedBlock(bytes, dv);
      if (trunk && (trunk.length !== incoming.length || incoming.some((v, i) => v !== trunk[i]))) {
        throw new Error("All IKWW2 heads must come from the same release.");
      }
      trunk = incoming;
    }
    const rec = new Uint8Array(bytes.subarray(32 + (trunk?.length ?? 0)));
    if (version === 2) {
      if (rec[93] > 8 || rec[94] > 2) throw new Error("Unsupported IKWW2 feature settings.");
      if (noiseFilter !== undefined && rec[94] !== noiseFilter) {
        throw new Error("All IKWW2 heads must use the same noise filter.");
      }
      noiseFilter = rec[94];
    }
    if (String.fromCharCode(...rec.subarray(0, 24)).split("\0")[0] !== name) {
      throw new Error("Unexpected model name.");
    }
    if (route != null) {
      if (!/^[ -~]{0,63}$/.test(route)) throw new Error("Routes use up to 63 printable ASCII characters.");
      rec.fill(0, 24, 88);
      rec.set(new TextEncoder().encode(route), 24);
    }
    return rec;
  });
  const payloads = trunk ? [trunk, ...records] : records;
  const bytes = new Uint8Array(32 + payloads.reduce((n, part) => n + part.length, 0));
  bytes.set(parts[0].bytes.subarray(0, 12));
  let offset = 32;
  for (const block of payloads) {
    bytes.set(block, offset);
    offset += block.length;
  }
  const dv = new DataView(bytes.buffer);
  const crc = crc32Bytes(bytes.subarray(32));
  dv.setUint32(12, parts.length, true);
  dv.setUint32(16, bytes.length, true);
  dv.setUint32(20, crc, true);
  return { bytes, crc };
}
