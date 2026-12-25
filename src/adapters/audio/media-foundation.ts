/**
 * Windows: tools/audio-convert (vendor/audio-convert.exe) decodes and encodes with the codecs of Windows (Media Foundation), where macOS
 * has `afconvert`. Decoding gives a mono WAV at the file's own rate; it is brought to 16 kHz here (resample.ts).
 */
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { env, exe } from "../../core/app.js";
import { t as tr } from "../../core/i18n/index.js";
import type { Pcm } from "../../core/types.js";
import { Resampler } from "./resample.js";

const RATE = 16000;
/** Exit code of a program whose DLLs are missing: Windows editions "N" come without Media Foundation. */
const DLL_NOT_FOUND = 0xc0000135;

function convert(args: string[]): Promise<void> {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
  const bin = env("AUDIO_CONVERT") ?? path.join(root, "vendor", exe("audio-convert"));
  if (!fs.existsSync(bin)) {
    throw new Error(tr("The helper {bin} is missing: run {cmd}", { bin, cmd: "node tools/audio-convert/build-windows.mjs" }));
  }
  return new Promise((resolve, reject) => {
    execFile(bin, args, { windowsHide: true }, (e, _out, stderr) => {
      if (!e) return resolve();
      if (typeof e.code === "number" && e.code >>> 0 === DLL_NOT_FOUND) {
        return reject(
          new Error(
            tr("Windows has no audio codecs here (an “N” edition): install the Media Feature Pack in Settings → Optional features."),
          ),
        );
      }
      reject(new Error(stderr.trim().split(/\r?\n/).at(-1) || e.message));
    });
  });
}

/** Mono 16-bit WAV with the plain 44-byte header the helper writes → 16 kHz, read in blocks. */
export function readWavTo16k(file: string): Pcm {
  const fd = fs.openSync(file, "r");
  try {
    const head = Buffer.alloc(44);
    fs.readSync(fd, head, 0, 44, 0);
    if (head.toString("ascii", 0, 4) !== "RIFF" || head.toString("ascii", 36, 40) !== "data" || head.readUInt16LE(22) !== 1)
      throw new Error("audio-convert wrote an unexpected WAV");
    const rate = head.readUInt32LE(24);
    const total = Math.floor(head.readUInt32LE(40) / 2);
    const samples = new Float32Array(Resampler.length(total, rate, RATE));
    const r = rate === RATE ? null : new Resampler(rate, RATE);
    const bytes = Buffer.alloc(rate * 2 * 10); // 10 s
    let at = 0;
    const add = (x: Float32Array) => {
      samples.set(x, at);
      at += x.length;
    };
    for (let pos = 44; ; ) {
      const n = fs.readSync(fd, bytes, 0, bytes.length, pos) >> 1;
      if (!n) break;
      pos += n * 2;
      const x = new Float32Array(n);
      for (let i = 0; i < n; i++) x[i] = bytes.readInt16LE(i * 2) / 0x8000;
      add(r ? r.push(x) : x);
    }
    if (r) add(r.end());
    return { samples: samples.subarray(0, at), sampleRate: RATE };
  } finally {
    fs.closeSync(fd);
  }
}

/** Any audio file Windows can play (m4a, mp3, wav, flac, wma…) → 16 kHz mono. */
export async function decodeWithWindows(input: string): Promise<Pcm> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "audio-"));
  try {
    const wav = path.join(dir, "decoded.wav");
    await convert(["decode", path.resolve(input), wav]).catch((e: Error) => {
      throw new Error(`${input}: ${e.message}`);
    });
    return readWavTo16k(wav);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** Windows' AAC encoder takes 44.1 and 48 kHz only. */
export const WINDOWS_AAC_RATE = 48000;

/** Mono 16-bit WAV at WINDOWS_AAC_RATE → AAC in an .m4a, whatever `out` is called. */
export function encodeWithWindows(wav: string, out: string): Promise<void> {
  return convert(["encode", wav, path.resolve(out)]);
}
