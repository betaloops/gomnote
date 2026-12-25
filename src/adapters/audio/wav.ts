/** Minimal WAV read/write (PCM16 / float32). No dependencies. */
import fs from "node:fs";

export function encodeWavPcm16(samples: Float32Array, sampleRate: number): Buffer {
  const dataBytes = samples.length * 2;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write("WAVE", 8);
  buf.write("fmt ", 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(1, 22); // mono
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36);
  buf.writeUInt32LE(dataBytes, 40);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]!));
    buf.writeInt16LE(Math.round(s < 0 ? s * 0x8000 : s * 0x7fff), 44 + i * 2);
  }
  return buf;
}

export function encodeWavFloat32(channels: Float32Array[], sampleRate: number): Buffer {
  const n = channels[0]?.length ?? 0;
  const ch = channels.length;
  const dataBytes = n * ch * 4;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write("WAVE", 8);
  buf.write("fmt ", 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(3, 20); // IEEE float
  buf.writeUInt16LE(ch, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * ch * 4, 28);
  buf.writeUInt16LE(ch * 4, 32);
  buf.writeUInt16LE(32, 34);
  buf.write("data", 36);
  buf.writeUInt32LE(dataBytes, 40);
  let o = 44;
  for (let i = 0; i < n; i++) for (let c = 0; c < ch; c++, o += 4) buf.writeFloatLE(channels[c]![i]!, o);
  return buf;
}

/** Decode a mono PCM16 or float32 WAV. Walks chunks, so extra chunks (LIST, FLLR…) are fine. */
export function decodeWav(buf: Buffer): { samples: Float32Array; sampleRate: number } {
  if (buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WAVE") {
    throw new Error("Not a WAV file");
  }
  let off = 12;
  let fmt: { format: number; channels: number; rate: number; bits: number } | undefined;
  while (off + 8 <= buf.length) {
    const id = buf.toString("ascii", off, off + 4);
    const size = buf.readUInt32LE(off + 4);
    const body = off + 8;
    if (id === "fmt ") {
      // WAVE_FORMAT_EXTENSIBLE (0xFFFE): afconvert writes it when the source has a channel
      // layout (e.g. some m4a). The real format is the first 2 bytes of the SubFormat GUID.
      const tag = buf.readUInt16LE(body);
      fmt = {
        format: tag === 0xfffe && size >= 40 ? buf.readUInt16LE(body + 24) : tag,
        channels: buf.readUInt16LE(body + 2),
        rate: buf.readUInt32LE(body + 4),
        bits: buf.readUInt16LE(body + 14),
      };
    } else if (id === "data") {
      if (!fmt) throw new Error("WAV data before fmt");
      if (fmt.channels !== 1) throw new Error(`Expected mono WAV, got ${fmt.channels} channels`);
      const end = Math.min(buf.length, body + size);
      if (fmt.format === 1 && fmt.bits === 16) {
        const n = (end - body) >> 1;
        const out = new Float32Array(n);
        for (let i = 0; i < n; i++) out[i] = buf.readInt16LE(body + i * 2) / 0x8000;
        return { samples: out, sampleRate: fmt.rate };
      }
      if (fmt.format === 3 && fmt.bits === 32) {
        const n = (end - body) >> 2;
        const out = new Float32Array(n);
        for (let i = 0; i < n; i++) out[i] = buf.readFloatLE(body + i * 4);
        return { samples: out, sampleRate: fmt.rate };
      }
      throw new Error(`Unsupported WAV format ${fmt.format}/${fmt.bits}`);
    }
    off = body + size + (size & 1);
  }
  throw new Error("WAV has no data chunk");
}

/** `file` is a WAV decodeWav reads and already 16 kHz: PCM16 or float32, mono. Looks at the header only. */
export function isWav16kMono(file: string): boolean {
  const head = Buffer.alloc(64 * 1024);
  const fd = fs.openSync(file, "r");
  let n: number;
  try {
    n = fs.readSync(fd, head, 0, head.length, 0);
  } finally {
    fs.closeSync(fd);
  }
  try {
    return decodeWav(head.subarray(0, n)).sampleRate === 16000;
  } catch {
    return false;
  }
}
