/**
 * Ogg Opus writers for the recorder.
 *
 * - OggOpusFile: packet-level Ogg Opus file. One page is flushed (and fsync'd)
 *   per ~1 s of audio, so a crash or sleep loses at most the last second.
 * - OpusTrackWriter: 16 kHz mono float32 in → Opus (opusscript: MIT, libopus
 *   BSD-3 as WASM; no native module, so no rebuild for Electron's ABI).
 */
import fs from "node:fs";
import OpusScript from "opusscript";
import { APP } from "../../core/app.js";
import { lacingSegments, oggPage, opusHeadPacket, opusTagsPacket, PAGE_BOS, PAGE_EOS } from "../audio/ogg-mux.js";

export const SAMPLE_RATE = 16000;
/** 20 ms frames at 16 kHz. */
export const FRAME = 320;
/** One 20 ms frame in Ogg Opus granule units (always 48 kHz). */
export const FRAME_48 = 960;
/**
 * Encoder lookahead at 48 kHz (2.5 ms + 4 ms delay compensation = 6.5 ms), the
 * value opusenc writes. opusscript cannot query OPUS_GET_LOOKAHEAD, so it is fixed.
 */
export const PRE_SKIP = 312;

/** Tag keys stored in OpusTags so every part file is self-describing (join needs them). */
export const TAG = {
  start: `${APP.envPrefix}_START_MS`,
  track: `${APP.envPrefix}_TRACK`,
  part: `${APP.envPrefix}_PART`,
} as const;

export class OggOpusFile {
  private fd: number;
  private serial = (Math.random() * 0xffffffff) >>> 0;
  private seq = 0;
  private granule = 0n;
  private pending: Buffer[] = [];
  private pendingSegs = 0;
  private pendingSamples = 0;
  private closed = false;
  /** Bytes of whole pages in the file. */
  private size = 0;
  private syncedAt = 0;
  private readonly pageSamples48: number;
  private readonly doFsync: boolean;

  constructor(
    readonly file: string,
    o: { preSkip: number; inputSampleRate: number; tags: Record<string, string>; pageSamples48?: number; fsync?: boolean },
  ) {
    this.pageSamples48 = o.pageSamples48 ?? 48000;
    this.doFsync = o.fsync ?? true;
    this.fd = fs.openSync(file, "w");
    try {
      this.writePage(PAGE_BOS, 0n, [opusHeadPacket({ channels: 1, preSkip: o.preSkip, inputSampleRate: o.inputSampleRate })]);
      this.writePage(0, 0n, [opusTagsPacket(APP.id, o.tags)]);
    } catch (e) {
      this.abort();
      throw e;
    }
  }

  /** Granule position (48 kHz samples, including pre-skip) after the last packet written. */
  get position48(): bigint {
    return this.granule;
  }

  writePacket(packet: Buffer, samples48: number): void {
    if (this.closed) throw new Error("OggOpusFile closed");
    const segs = lacingSegments(packet.length);
    if (this.pendingSegs + segs > 255) this.flush();
    this.pending.push(packet);
    this.pendingSegs += segs;
    this.pendingSamples += samples48;
    this.granule += BigInt(samples48);
    if (this.pendingSamples >= this.pageSamples48) this.flush();
  }

  /** Write buffered packets as one page. */
  flush(): void {
    if (!this.pending.length) return;
    this.writePage(0, this.granule, this.pending);
  }

  /**
   * Final page with EOS. `endGranule` (≤ current position) trims trailing
   * padding so the decoded length is exact.
   */
  close(endGranule?: bigint): void {
    if (this.closed) return;
    const g = endGranule !== undefined && endGranule < this.granule ? endGranule : this.granule;
    // A page on which no packet ends must carry granule -1.
    this.writePage(PAGE_EOS, this.pending.length ? g : -1n, this.pending);
    fs.closeSync(this.fd);
    this.closed = true;
  }

  /** Close the file as it is, writing nothing: after a failed write it ends at its last whole page, like after a crash. */
  abort(): void {
    if (this.closed) return;
    this.closed = true;
    try {
      fs.closeSync(this.fd);
    } catch {
      /* the drive is gone */
    }
  }

  /**
   * fsync at most twice per wall-clock second (and always for the first and last page): while recording (one page
   * per second of audio, arriving in real time) that is every page, as before. A long gap padded at once is
   * thousands of pages in a row; one fsync each (~5 ms) took ~19 s per hour of padding. Still ~1 s lost on a crash.
   *
   * Throws when the page cannot be written whole (disk full): half a page is cut off again. The file must then be left
   * alone (`abort`): with a page missing in the middle, everything after it would be heard too early.
   */
  private writePage(flags: number, granule: bigint, packets: Buffer[]): void {
    const page = oggPage({ flags, granule, serial: this.serial, seq: this.seq++, packets });
    const now = Date.now();
    try {
      // A nearly full disk takes part of it, without an error.
      for (let done = 0; done < page.length; ) done += fs.writeSync(this.fd, page, done);
      if (this.doFsync && (flags !== 0 || now - this.syncedAt >= 500)) {
        fs.fsyncSync(this.fd);
        this.syncedAt = now;
      }
    } catch (e) {
      try {
        fs.ftruncateSync(this.fd, this.size);
      } catch {
        /* the drive is gone */
      }
      throw e;
    }
    this.size += page.length;
    this.pending = [];
    this.pendingSegs = 0;
    this.pendingSamples = 0;
  }
}

export class OpusTrackWriter {
  private enc: OpusScript;
  private ogg: OggOpusFile;
  private frame = Buffer.alloc(FRAME * 2);
  private fill = 0;
  /**
   * Long gaps: once the encoder, fed only zeros, puts out the same packet twice in a row, that packet is written
   * again for every further silent frame instead of encoding it. Encoding each frame ran on the main process at
   * ~70× real time: an hour-long pad (the whole meeting, when the capture clock was off) froze the app ~2 min at stop.
   * `lastSilent`: the previous packet of the current run of silent frames (null after real audio).
   */
  private lastSilent: Buffer | null = null;
  private steadySilent: Buffer | null = null;
  /** 16 kHz samples accepted so far (audio + silence padding). */
  samples = 0;

  constructor(file: string, tags: Record<string, string>, o: { bitrate?: number; fsync?: boolean } = {}) {
    this.enc = new OpusScript(SAMPLE_RATE, 1, OpusScript.Application.VOIP);
    this.enc.setBitrate(o.bitrate ?? 32000);
    this.ogg = new OggOpusFile(file, { preSkip: PRE_SKIP, inputSampleRate: SAMPLE_RATE, tags, fsync: o.fsync });
  }

  write(pcm: Float32Array): void {
    if (pcm.length) this.lastSilent = this.steadySilent = null;
    for (let i = 0; i < pcm.length; i++) {
      const s = Math.max(-1, Math.min(1, pcm[i]!));
      this.frame.writeInt16LE(Math.round(s * 32767), this.fill * 2);
      if (++this.fill === FRAME) this.encodeFrame();
    }
    this.samples += pcm.length;
  }

  /** Gaps are written as silence so file time == meeting time. */
  writeSilence(n: number): void {
    let left = n;
    while (left > 0) {
      if (this.fill === 0 && left >= FRAME) {
        this.silentFrame();
        left -= FRAME;
        continue;
      }
      const take = Math.min(left, FRAME - this.fill);
      this.frame.fill(0, this.fill * 2, (this.fill + take) * 2);
      this.fill += take;
      left -= take;
      if (this.fill === FRAME) this.encodeFrame();
    }
    this.samples += n;
  }

  close(): void {
    // Flush the partial frame, then keep encoding silence until the decoder,
    // after discarding pre-skip, can produce every real sample.
    const end = BigInt(PRE_SKIP + this.samples * 3);
    if (this.fill > 0) {
      this.frame.fill(0, this.fill * 2);
      this.encodeFrame();
    }
    while (this.ogg.position48 < end) {
      this.frame.fill(0);
      this.encodeFrame();
    }
    this.ogg.close(end);
    this.enc.delete();
  }

  /** After a failed write: see OggOpusFile.abort. */
  abort(): void {
    this.ogg.abort();
    this.enc.delete();
  }

  /** One whole frame of zeros (see `lastSilent`). */
  private silentFrame(): void {
    if (this.steadySilent) {
      this.ogg.writePacket(this.steadySilent, FRAME_48);
      return;
    }
    this.frame.fill(0);
    const packet = Buffer.from(this.enc.encode(this.frame, FRAME));
    this.ogg.writePacket(packet, FRAME_48);
    if (this.lastSilent?.equals(packet)) this.steadySilent = packet;
    this.lastSilent = packet;
  }

  private encodeFrame(): void {
    const packet = this.enc.encode(this.frame, FRAME);
    this.ogg.writePacket(Buffer.from(packet), FRAME_48);
    this.fill = 0;
  }
}
