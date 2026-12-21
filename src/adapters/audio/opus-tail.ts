/**
 * Incremental Ogg Opus reader for a file that is still being written (the recorder flushes
 * one page per second). Only complete pages are consumed; a half-written page at the end is
 * left for the next read. Decodes straight to 16 kHz mono (libopus resamples internally),
 * which is what VAD and whisper take. Used by the near-live worker (pipeline/live/worker.ts).
 */
import fs from "node:fs";
import OpusScript from "opusscript";
import { parseOpusHead } from "./ogg.js";

const RATE = 16000;

/** Complete Ogg pages in buf[from..]: their packets, the offset after the last complete page, a packet still open. */
function parsePages(buf: Buffer, from: number, carry: Buffer[]): { packets: Buffer[]; next: number; pending: Buffer[] } {
  const packets: Buffer[] = [];
  let off = from;
  let pending = carry;
  while (off + 27 <= buf.length) {
    if (buf.toString("ascii", off, off + 4) !== "OggS") throw new Error(`Bad Ogg capture pattern at ${off}`);
    const nSegs = buf.readUInt8(off + 26);
    if (off + 27 + nSegs > buf.length) break;
    const lacing = buf.subarray(off + 27, off + 27 + nSegs);
    let size = 0;
    for (const l of lacing) size += l;
    if (off + 27 + nSegs + size > buf.length) break; // page not fully written yet
    let p = off + 27 + nSegs;
    const cur = [...pending];
    const done: Buffer[] = [];
    for (const len of lacing) {
      cur.push(buf.subarray(p, p + len));
      p += len;
      if (len < 255) {
        done.push(Buffer.concat(cur));
        cur.length = 0;
      }
    }
    pending = cur;
    packets.push(...done);
    off = p;
  }
  return { packets, next: off, pending };
}

export class OpusTailDecoder {
  private offset = 0;
  private carry: Buffer[] = [];
  private headerPackets = 0;
  private dec: OpusScript | null = null;
  private skip = 0; // pre-skip left to drop, in 16 kHz samples
  private channels = 1;
  /** 16 kHz samples decoded so far (after pre-skip) = file time × 16000. */
  decoded = 0;

  constructor(readonly file: string) {}

  /** New audio since the last call (empty if nothing new or the file does not exist yet). */
  read(): Float32Array {
    if (!fs.existsSync(this.file)) return new Float32Array(0);
    const fd = fs.openSync(this.file, "r");
    let buf: Buffer;
    try {
      const size = fs.fstatSync(fd).size;
      if (size <= this.offset) return new Float32Array(0);
      buf = Buffer.alloc(size - this.offset);
      fs.readSync(fd, buf, 0, buf.length, this.offset);
    } finally {
      fs.closeSync(fd);
    }
    const r = parsePages(buf, 0, this.carry);
    this.offset += r.next;
    this.carry = r.pending;
    const parts: Float32Array[] = [];
    for (const pkt of r.packets) {
      if (this.headerPackets === 0) {
        const head = parseOpusHead(pkt);
        this.channels = head.channels;
        this.skip = Math.round(head.preSkip / 3); // pre-skip is in 48 kHz samples
        this.dec = new OpusScript(RATE, head.channels as 1 | 2, OpusScript.Application.VOIP);
        this.headerPackets++;
        continue;
      }
      if (this.headerPackets === 1) {
        this.headerPackets++; // OpusTags
        continue;
      }
      const pcm = this.dec!.decode(pkt);
      const frames = pcm.length / 2 / this.channels;
      let start = 0;
      if (this.skip > 0) {
        start = Math.min(frames, this.skip);
        this.skip -= start;
      }
      const mono = new Float32Array(frames - start);
      for (let i = start; i < frames; i++) {
        let s = 0;
        for (let c = 0; c < this.channels; c++) s += pcm.readInt16LE((i * this.channels + c) * 2);
        mono[i - start] = s / this.channels / 0x8000;
      }
      parts.push(mono);
    }
    const n = parts.reduce((a, p) => a + p.length, 0);
    const out = new Float32Array(n);
    let o = 0;
    for (const p of parts) {
      out.set(p, o);
      o += p.length;
    }
    this.decoded += n;
    return out;
  }

  close(): void {
    this.dec?.delete();
    this.dec = null;
  }
}
