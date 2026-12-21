/**
 * Minimal Ogg muxer for Ogg Opus (RFC 3533 / RFC 7845). No dependencies.
 * Counterpart of ogg.ts (demuxer).
 */

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let r = i << 24;
    for (let j = 0; j < 8; j++) r = r & 0x80000000 ? (r << 1) ^ 0x04c11db7 : r << 1;
    t[i] = r >>> 0;
  }
  return t;
})();

/** Ogg CRC-32 (poly 0x04c11db7, not reflected, init 0). */
export function oggCrc(buf: Uint8Array): number {
  let crc = 0;
  for (let i = 0; i < buf.length; i++) crc = ((crc << 8) ^ CRC_TABLE[((crc >>> 24) ^ buf[i]!) & 0xff]!) >>> 0;
  return crc >>> 0;
}

export const PAGE_BOS = 0x02;
export const PAGE_EOS = 0x04;

/** Lacing segments a packet needs (a packet of exactly k·255 bytes needs a trailing 0). */
export function lacingSegments(len: number): number {
  return Math.floor(len / 255) + 1;
}

/** Build one Ogg page holding whole packets (caller keeps segments ≤ 255). */
export function oggPage(o: { flags: number; granule: bigint; serial: number; seq: number; packets: Buffer[] }): Buffer {
  const lacing: number[] = [];
  for (const p of o.packets) {
    let n = p.length;
    while (n >= 255) {
      lacing.push(255);
      n -= 255;
    }
    lacing.push(n);
  }
  if (lacing.length > 255) throw new Error(`Ogg page needs ${lacing.length} segments (max 255)`);
  const header = Buffer.alloc(27 + lacing.length);
  header.write("OggS", 0, "ascii");
  header.writeUInt8(0, 4); // version
  header.writeUInt8(o.flags, 5);
  header.writeBigInt64LE(o.granule, 6);
  header.writeUInt32LE(o.serial >>> 0, 14);
  header.writeUInt32LE(o.seq >>> 0, 18);
  header.writeUInt32LE(0, 22); // CRC placeholder
  header.writeUInt8(lacing.length, 26);
  for (let i = 0; i < lacing.length; i++) header.writeUInt8(lacing[i]!, 27 + i);
  const page = Buffer.concat([header, ...o.packets]);
  page.writeUInt32LE(oggCrc(page), 22);
  return page;
}

export function opusHeadPacket(o: { channels: number; preSkip: number; inputSampleRate: number }): Buffer {
  const b = Buffer.alloc(19);
  b.write("OpusHead", 0, "ascii");
  b.writeUInt8(1, 8); // version
  b.writeUInt8(o.channels, 9);
  b.writeUInt16LE(o.preSkip, 10);
  b.writeUInt32LE(o.inputSampleRate, 12);
  b.writeInt16LE(0, 16); // output gain
  b.writeUInt8(0, 18); // mapping family 0 (mono/stereo)
  return b;
}

export function opusTagsPacket(vendor: string, comments: Record<string, string>): Buffer {
  const parts: Buffer[] = [Buffer.from("OpusTags", "ascii")];
  const v = Buffer.from(vendor, "utf8");
  const u32 = (n: number) => {
    const b = Buffer.alloc(4);
    b.writeUInt32LE(n);
    return b;
  };
  parts.push(u32(v.length), v);
  const entries = Object.entries(comments);
  parts.push(u32(entries.length));
  for (const [k, val] of entries) {
    const c = Buffer.from(`${k}=${val}`, "utf8");
    parts.push(u32(c.length), c);
  }
  return Buffer.concat(parts);
}

export function parseOpusTags(p: Buffer): { vendor: string; comments: Record<string, string> } {
  if (p.toString("ascii", 0, 8) !== "OpusTags") throw new Error("Missing OpusTags");
  let o = 8;
  const vl = p.readUInt32LE(o);
  o += 4;
  const vendor = p.toString("utf8", o, o + vl);
  o += vl;
  const n = p.readUInt32LE(o);
  o += 4;
  const comments: Record<string, string> = {};
  for (let i = 0; i < n && o + 4 <= p.length; i++) {
    const l = p.readUInt32LE(o);
    o += 4;
    const s = p.toString("utf8", o, o + l);
    o += l;
    const eq = s.indexOf("=");
    if (eq > 0) comments[s.slice(0, eq).toUpperCase()] = s.slice(eq + 1);
  }
  return { vendor, comments };
}

/** Samples (at 48 kHz) in one Opus packet, from its TOC byte (RFC 6716 §3.1). */
export function opusPacketSamples48(p: Buffer): number {
  if (!p.length) return 0;
  const toc = p[0]!;
  const config = toc >> 3;
  let frame: number;
  if (config < 12)
    frame = [480, 960, 1920, 2880][config & 3]!; // SILK
  else if (config < 16)
    frame = [480, 960][config & 1]!; // hybrid
  else frame = [120, 240, 480, 960][config & 3]!; // CELT
  const code = toc & 3;
  const frames = code === 0 ? 1 : code === 1 || code === 2 ? 2 : (p[1] ?? 0) & 0x3f;
  return frame * frames;
}
