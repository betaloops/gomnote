/**
 * Minimal Ogg demuxer for Ogg Opus (RFC 3533 / RFC 7845). No dependencies.
 * Bước 2 will add the matching muxer (1 page per second).
 */

export interface OggPacket {
  data: Buffer;
  granule: bigint;
  /** True on the last packet completed in a page. */
  lastInPage: boolean;
}

export function* oggPackets(buf: Buffer): Generator<OggPacket> {
  let off = 0;
  let pending: Buffer[] = [];
  while (off + 27 <= buf.length) {
    if (buf.toString("ascii", off, off + 4) !== "OggS") throw new Error(`Bad Ogg capture pattern at ${off}`);
    const granule = buf.readBigInt64LE(off + 6);
    const nSegs = buf.readUInt8(off + 26);
    const lacing = buf.subarray(off + 27, off + 27 + nSegs);
    let p = off + 27 + nSegs;
    const completed: Buffer[] = [];
    for (let i = 0; i < nSegs; i++) {
      const len = lacing[i]!;
      pending.push(buf.subarray(p, p + len));
      p += len;
      if (len < 255) {
        completed.push(Buffer.concat(pending));
        pending = [];
      }
    }
    for (let i = 0; i < completed.length; i++) {
      yield { data: completed[i]!, granule, lastInPage: i === completed.length - 1 };
    }
    off = p;
  }
}

export interface OpusHead {
  channels: number;
  preSkip: number;
  inputSampleRate: number;
}

export function parseOpusHead(p: Buffer): OpusHead {
  if (p.toString("ascii", 0, 8) !== "OpusHead") throw new Error("Not an Ogg Opus stream (missing OpusHead)");
  return { channels: p.readUInt8(9), preSkip: p.readUInt16LE(10), inputSampleRate: p.readUInt32LE(12) };
}
