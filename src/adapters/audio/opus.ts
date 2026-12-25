/**
 * Ogg Opus → mono at 16 kHz (or 48), decoded by libopus itself at that rate (opusscript, MIT; libopus BSD-3 as WASM).
 * Used by the audio export (export.ts) and, on Windows, by loadAudio (decode.ts), where macOS `afconvert`
 * does not exist.
 */
import OpusScript from "opusscript";
import { oggPackets, parseOpusHead } from "./ogg.js";

/** Mono samples of an Ogg Opus file at `rate`, in blocks, with pre-skip dropped and the end trimmed. */
export function* opusBlocks(buf: Buffer, rate: 16000 | 48000 = 16000): Generator<Float32Array> {
  let lastGranule = -1n;
  for (const p of oggPackets(buf)) if (p.lastInPage && p.granule >= 0n) lastGranule = p.granule;
  const packets = oggPackets(buf);
  const head = packets.next();
  if (head.done) throw new Error("Empty Ogg file");
  const { channels, preSkip } = parseOpusHead(head.value.data);
  packets.next(); // OpusTags
  // Granules count 48 kHz samples, whatever rate this decoder runs at.
  const per = 48000 / rate;
  let skip = Math.round(preSkip / per);
  let left = lastGranule >= 0n ? Math.max(0, Math.floor((Number(lastGranule) - preSkip) / per)) : Infinity;
  const dec = new OpusScript(rate, channels as 1 | 2, OpusScript.Application.VOIP);
  try {
    for (const pkt of packets) {
      if (left <= 0) break;
      const pcm = dec.decode(pkt.data); // int16 interleaved
      const frames = pcm.length / 2 / channels;
      const from = Math.min(skip, frames);
      skip -= from;
      const n = Math.min(frames - from, left);
      if (n <= 0) continue;
      const mono = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        let s = 0;
        for (let c = 0; c < channels; c++) s += pcm.readInt16LE(((from + i) * channels + c) * 2);
        mono[i] = s / channels / 0x8000;
      }
      left -= n;
      yield mono;
    }
  } finally {
    dec.delete();
  }
}

/** A whole Ogg Opus file as one 16 kHz mono buffer. */
export function decodeOggOpusTo16k(buf: Buffer): Float32Array {
  const parts = [...opusBlocks(buf)];
  const all = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    all.set(p, o);
    o += p.length;
  }
  return all;
}
