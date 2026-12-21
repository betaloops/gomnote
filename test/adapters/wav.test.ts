import { describe, expect, it } from "vitest";
import { decodeWav, encodeWavPcm16 } from "../../src/adapters/audio/wav.js";

/** The same PCM16 data, with the fmt chunk rewritten as WAVE_FORMAT_EXTENSIBLE (what afconvert writes for some m4a). */
function extensible(pcm16: Buffer): Buffer {
  const data = pcm16.subarray(44);
  const fmt = Buffer.alloc(8 + 40);
  fmt.write("fmt ", 0, "ascii");
  fmt.writeUInt32LE(40, 4);
  fmt.writeUInt16LE(0xfffe, 8); // format tag
  fmt.writeUInt16LE(1, 10); // channels
  fmt.writeUInt32LE(16000, 12);
  fmt.writeUInt32LE(32000, 16);
  fmt.writeUInt16LE(2, 20);
  fmt.writeUInt16LE(16, 22); // bits
  fmt.writeUInt16LE(22, 24); // cbSize
  fmt.writeUInt16LE(16, 26); // valid bits
  fmt.writeUInt32LE(4, 28); // channel mask (front center)
  fmt.writeUInt16LE(1, 32); // SubFormat GUID starts with 0x0001 = PCM
  const head = Buffer.from("RIFF0000WAVE", "ascii");
  const dataHead = Buffer.alloc(8);
  dataHead.write("data", 0, "ascii");
  dataHead.writeUInt32LE(data.length, 4);
  const out = Buffer.concat([head, fmt, dataHead, data]);
  out.writeUInt32LE(out.length - 8, 4);
  return out;
}

describe("decodeWav", () => {
  const samples = new Float32Array([0, 0.5, -0.5, 0.25]);
  it("reads WAVE_FORMAT_EXTENSIBLE PCM16", () => {
    const r = decodeWav(extensible(encodeWavPcm16(samples, 16000)));
    expect(r.sampleRate).toBe(16000);
    expect([...r.samples].map((x) => Math.round(x * 4) / 4)).toEqual([0, 0.5, -0.5, 0.25]);
  });
});
