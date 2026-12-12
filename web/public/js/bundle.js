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

/** Stitch complete IKWW1 records or compatible IKWW2 heads. Never duplicate a trunk. */
export function assemble(parts) {
  if (!parts.length || parts.length > 16 || new Set(parts.map((p) => p.name)).size !== parts.length) {
    throw new Error("Choose 1–16 different wake words.");
  }
  const version = parts[0].bytes[8];
  let trunk;
  const records = parts.map(({ bytes, name, route }) => {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
    if (bytes.length < 32 || ![1, 2].includes(version) ||
        String.fromCharCode(...bytes.subarray(0, 8)) !== "IKWW" + version + "\0\0\0" ||
        dv.getUint32(8, true) !== version || dv.getUint32(12, true) !== 1 ||
        dv.getUint32(16, true) !== bytes.length || dv.getUint32(20, true) !== crc32Bytes(bytes.subarray(32))) {
      throw new Error("Choose compatible standalone files of the same IKWW version.");
    }
    if (version === 2) {
      const members = (bytes.length - 32 - 96) / (109536 + 104);
      if (members !== 1 && members !== 2) throw new Error("Unexpected IKWW2 length.");
      const incoming = bytes.subarray(32, 32 + members * 109536);
      if (trunk && (trunk.length !== incoming.length || incoming.some((v, i) => v !== trunk[i]))) {
        throw new Error("All IKWW2 heads must come from the same release.");
      }
      trunk = incoming;
    }
    const rec = new Uint8Array(bytes.subarray(32 + (trunk?.length ?? 0)));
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
