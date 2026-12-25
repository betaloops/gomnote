import { describe, expect, it } from "vitest";
import { Resampler } from "../../src/adapters/audio/resample.js";

const sine = (seconds: number, hz: number, rate: number) =>
  Float32Array.from({ length: Math.round(seconds * rate) }, (_, i) => 0.5 * Math.sin((2 * Math.PI * hz * i) / rate));

function resample(x: Float32Array, from: number, to: number, block = 4096): Float32Array {
  const r = new Resampler(from, to);
  const out: number[] = [];
  for (let i = 0; i < x.length; i += block) out.push(...r.push(x.subarray(i, i + block)));
  out.push(...r.end());
  return Float32Array.from(out);
}

/** Largest difference, away from the edges (the filter sees silence there). */
const worst = (a: Float32Array, b: Float32Array, edge = 200) => {
  let m = 0;
  for (let i = edge; i < Math.min(a.length, b.length) - edge; i++) m = Math.max(m, Math.abs(a[i]! - b[i]!));
  return m;
};

describe("Resampler", () => {
  it.each([48000, 44100, 32000, 24000, 22050, 11025, 8000])("%i Hz → 16 kHz: same sound, same level, not shifted in time", (from) => {
    const out = resample(sine(1, 1000, from), from, 16000);
    expect(out.length).toBe(16000);
    expect(worst(out, sine(1, 1000, 16000))).toBeLessThan(0.001);
  });

  it("filters out what 16 kHz cannot hold instead of folding it back", () => {
    const out = resample(sine(1, 10000, 48000), 48000, 16000);
    expect(worst(out, new Float32Array(16000))).toBeLessThan(0.001);
  });

  it("the size of the blocks changes nothing", () => {
    const x = sine(0.3, 440, 44100);
    const whole = resample(x, 44100, 16000, x.length);
    for (const block of [1, 7, 1024]) expect(resample(x, 44100, 16000, block)).toEqual(whole);
  });

  it("the length is the input's, also for a few samples or none", () => {
    for (const n of [0, 1, 2, 3, 100, 44101]) {
      expect(resample(new Float32Array(n), 44100, 16000).length).toBe(Resampler.length(n, 44100, 16000));
    }
  });
});
