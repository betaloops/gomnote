/**
 * "Xuất bản ghi âm": a meeting's full recording as one file people can open anywhere.
 *
 * A recorded meeting is two Ogg Opus tracks (me.opus = mic, them.opus = system audio) in
 * meeting time; they are mixed into one mono track and encoded to AAC (.m4a) by the system: macOS
 * `afconvert`, Media Foundation on Windows (no ffmpeg, see decode.ts). Decoding and mixing stream block by block, so an
 * hour-long meeting never sits in memory as PCM. An imported meeting is exported as its
 * source file, untouched.
 */
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { encodeWithWindows, WINDOWS_AAC_RATE } from "./media-foundation.js";
import { opusBlocks } from "./opus.js";
import { t as tr } from "../../core/i18n/index.js";
import { replaceFile } from "../storage/replace.js";

const run = promisify(execFile);
/** AAC bitrate on macOS: plenty for 16 kHz mono speech (~22 MB per hour). Windows starts at 96 kbit/s (~43 MB). */
const AAC_BPS = 48_000;

/** Pulls exactly n samples at a time from a block generator (zeros once it is done). */
class Reader {
  private buf: Float32Array = new Float32Array(0);
  private pos = 0;
  done = false;
  constructor(private it: Generator<Float32Array>) {}
  /** Adds the next n samples into `out` (mixing); returns how many real samples there were. */
  addInto(out: Float32Array): number {
    let o = 0;
    while (o < out.length) {
      if (this.pos >= this.buf.length) {
        const r = this.it.next();
        if (r.done) {
          this.done = true;
          return o;
        }
        this.buf = r.value;
        this.pos = 0;
      }
      const n = Math.min(out.length - o, this.buf.length - this.pos);
      for (let i = 0; i < n; i++) out[o + i]! += this.buf[this.pos + i]!;
      this.pos += n;
      o += n;
    }
    return o;
  }
}

function wavHeader(dataBytes: number, rate: number): Buffer {
  const h = Buffer.alloc(44);
  h.write("RIFF", 0);
  h.writeUInt32LE(36 + dataBytes, 4);
  h.write("WAVE", 8);
  h.write("fmt ", 12);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20); // PCM
  h.writeUInt16LE(1, 22); // mono
  h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write("data", 36);
  h.writeUInt32LE(dataBytes, 40);
  return h;
}

/**
 * Mix Ogg Opus tracks that start together (one meeting's me/them) into a mono PCM16 WAV.
 * The result is as long as the longest track; the sum is clipped, not scaled (rarely both loud at once).
 */
export function mixOpusToWav(files: string[], out: string, rate: 16000 | 48000 = 16000): { seconds: number } {
  const readers = files.map((f) => new Reader(opusBlocks(fs.readFileSync(f), rate)));
  const fd = fs.openSync(out, "w");
  let samples = 0;
  try {
    fs.writeSync(fd, wavHeader(0, rate));
    const block = new Float32Array(rate * 10);
    const pcm = Buffer.alloc(block.length * 2);
    while (!readers.every((r) => r.done)) {
      block.fill(0);
      const n = Math.max(...readers.map((r) => r.addInto(block)));
      for (let i = 0; i < n; i++) {
        const s = Math.max(-1, Math.min(1, block[i]!));
        pcm.writeInt16LE(Math.round(s < 0 ? s * 0x8000 : s * 0x7fff), i * 2);
      }
      if (n) fs.writeSync(fd, pcm, 0, n * 2);
      samples += n;
    }
    fs.writeSync(fd, wavHeader(samples * 2, rate), 0, 44, 0);
  } finally {
    fs.closeSync(fd);
  }
  return { seconds: samples / rate };
}

/**
 * Write a meeting's audio to `out`: the source file of an imported meeting (copied), or the
 * recorded tracks mixed and encoded to AAC (.m4a). Written beside `out` first, then renamed,
 * so a failed export never leaves half a file under the chosen name.
 */
export async function exportMeetingAudio(src: { source: string } | { tracks: string[] }, out: string): Promise<{ seconds: number | null }> {
  const tmpOut = path.join(path.dirname(out), `.${path.basename(out)}.${process.pid}.tmp`);
  try {
    if ("source" in src) {
      fs.copyFileSync(src.source, tmpOut);
      replaceFile(tmpOut, out);
      return { seconds: null };
    }
    if (!src.tracks.length) throw new Error(tr("This meeting has no recording."));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "export-"));
    try {
      const wav = path.join(dir, "mix.wav");
      const windows = process.platform === "win32";
      const { seconds } = mixOpusToWav(src.tracks, wav, windows ? WINDOWS_AAC_RATE : 16000);
      if (windows) await encodeWithWindows(wav, tmpOut);
      else await run("/usr/bin/afconvert", ["-f", "m4af", "-d", "aac", "-b", String(AAC_BPS), wav, tmpOut]);
      replaceFile(tmpOut, out);
      return { seconds };
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(tmpOut, { force: true });
  }
}
