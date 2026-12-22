/**
 * Load any input audio as 16 kHz mono float32.
 *
 * - wav / m4a / mp3 / aiff / caf → macOS `afconvert` (system tool, not shipped,
 *   no GPL). We deliberately do NOT use ffmpeg: Homebrew's build is --enable-gpl.
 * - .opus / .ogg (Ogg Opus, what the recorder writes) → own Ogg demuxer +
 *   opusscript (MIT; libopus BSD-3 compiled to WASM) → temp float WAV →
 *   afconvert to resample. (ogg-opus-decoder was rejected: its dependency
 *   codec-parser is LGPL-3.0.)
 *
 * Windows has no `afconvert`: .opus/.ogg are decoded by libopus at 16 kHz directly (opus.ts), and a WAV is
 * read as is when it is already 16 kHz mono. Other formats (m4a, mp3…) are refused there for now.
 */
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import OpusScript from "opusscript";
import { oggPackets, parseOpusHead } from "./ogg.js";
import { decodeOggOpusTo16k } from "./opus.js";
import { decodeWav, encodeWavFloat32 } from "./wav.js";
import type { Pcm } from "../../core/types.js";

const run = promisify(execFile);

async function afconvertTo16kMono(input: string): Promise<Pcm> {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "audio-"));
  const out = path.join(tmp, "16k.wav");
  try {
    await run("/usr/bin/afconvert", ["-f", "WAVE", "-d", "LEI16@16000", "-c", "1", input, out]);
    const { samples, sampleRate } = decodeWav(fs.readFileSync(out));
    if (sampleRate !== 16000) throw new Error(`afconvert produced ${sampleRate} Hz`);
    return { samples, sampleRate: 16000 };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/** Decode Ogg Opus to 48 kHz mono float32 (pre-skip and end-trim applied). */
export function decodeOggOpusTo48k(file: Buffer): Float32Array {
  const packets = oggPackets(file);
  const head = packets.next();
  if (head.done) throw new Error("Empty Ogg file");
  const { channels, preSkip } = parseOpusHead(head.value.data);
  packets.next(); // OpusTags
  const dec = new OpusScript(48000, channels as 1 | 2, OpusScript.Application.VOIP);
  const parts: Float32Array[] = [];
  let total = 0;
  let lastGranule = -1n;
  try {
    for (const pkt of packets) {
      const pcm = dec.decode(pkt.data); // int16 interleaved
      const frames = pcm.length / 2 / channels;
      const mono = new Float32Array(frames);
      for (let i = 0; i < frames; i++) {
        let s = 0;
        for (let c = 0; c < channels; c++) s += pcm.readInt16LE((i * channels + c) * 2);
        mono[i] = s / channels / 0x8000;
      }
      parts.push(mono);
      total += frames;
      if (pkt.lastInPage && pkt.granule >= 0n) lastGranule = pkt.granule;
    }
  } finally {
    dec.delete();
  }
  const all = new Float32Array(total);
  let o = 0;
  for (const p of parts) {
    all.set(p, o);
    o += p.length;
  }
  const end = lastGranule >= 0n ? Math.min(total, Number(lastGranule)) : total;
  return all.subarray(Math.min(preSkip, end), end);
}

async function decodeOggOpus(input: string): Promise<Pcm> {
  const pcm48 = decodeOggOpusTo48k(fs.readFileSync(input));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "opus-"));
  const wav = path.join(tmp, "src.wav");
  try {
    fs.writeFileSync(wav, encodeWavFloat32([pcm48], 48000));
    return await afconvertTo16kMono(wav);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/** Windows: no system decoder/resampler is used yet (see the header). */
function loadAudioWindows(input: string, ext: string): Pcm {
  if (ext === ".opus" || ext === ".ogg") return { samples: decodeOggOpusTo16k(fs.readFileSync(input)), sampleRate: 16000 };
  if (ext === ".wav") {
    const { samples, sampleRate } = decodeWav(fs.readFileSync(input));
    if (sampleRate === 16000) return { samples, sampleRate };
    throw new Error(`${input}: ${sampleRate} Hz WAV; on Windows only 16 kHz mono WAV is read for now`);
  }
  throw new Error(`${input}: on Windows only .opus/.ogg and 16 kHz mono .wav are read for now`);
}

export async function loadAudio(input: string): Promise<Pcm> {
  if (!fs.existsSync(input)) throw new Error(`Audio file not found: ${input}`);
  const ext = path.extname(input).toLowerCase();
  if (process.platform === "win32") return loadAudioWindows(input, ext);
  if (ext === ".opus" || ext === ".ogg") return decodeOggOpus(input);
  return afconvertTo16kMono(input);
}

export function slice(pcm: Pcm, startSec: number, endSec: number): Float32Array {
  const a = Math.max(0, Math.floor(startSec * pcm.sampleRate));
  const b = Math.min(pcm.samples.length, Math.ceil(endSec * pcm.sampleRate));
  return pcm.samples.subarray(a, b);
}
