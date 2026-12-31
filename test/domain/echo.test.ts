/** Echo of the speakers in the mic (src/domain/echo/), on made-up signals: noise in syllable-long bursts through a small room. */
import { describe, expect, it } from "vitest";
import { echoDelay } from "../../src/domain/echo/delay.js";
import { Fft } from "../../src/domain/echo/fft.js";
import { cancelLinear } from "../../src/domain/echo/linear.js";
import { meanPower, muteEchoOnly, noiseFloor, soundRanges, toDb } from "../../src/domain/echo/spans.js";
import { burst, rng, room, SR, sum } from "../helpers/echo.js";

describe("fft", () => {
  it("puts a cosine in its bin and comes back", () => {
    const fft = new Fft(64);
    const re = Float64Array.from({ length: 64 }, (_, i) => Math.cos((2 * Math.PI * 5 * i) / 64));
    const im = new Float64Array(64);
    const x = re.slice();
    fft.run(re, im);
    expect(re[5]).toBeCloseTo(32);
    expect(Math.hypot(re[6]!, im[6]!)).toBeCloseTo(0);
    fft.run(re, im, true);
    for (let i = 0; i < 64; i++) expect(re[i]).toBeCloseTo(x[i]!);
    expect(() => new Fft(100)).toThrow();
  });
});

describe("echoDelay", () => {
  const far = burst(rng(1), 12);
  it("finds how late the speakers arrive in the mic, also under the user's voice", () => {
    const mic = sum(room(far, 2200, 0.3), burst(rng(2), 12));
    const d = echoDelay(mic, far);
    expect(Math.abs(d.lag - 2200)).toBeLessThan(20);
    expect(d.peak).toBeGreaterThan(8);
  });
  it("sees no peak with headphones, nor when the computer is silent", () => {
    expect(echoDelay(burst(rng(2), 12), far).peak).toBeLessThan(8);
    expect(echoDelay(far, new Float32Array(far.length))).toEqual({ lag: 0, peak: 0 });
  });
});

describe("cancelLinear", () => {
  it("removes the echo from the first second on and leaves the user's voice", () => {
    const far = burst(rng(3), 10);
    const me = burst(rng(4), 10);
    me.fill(0, 0, 5 * SR); // the user speaks in the second half, over the echo
    const echo = room(far, 160, 0.5);
    const out = cancelLinear(sum(echo, me), far);
    const first = { start: 0, end: SR };
    expect(toDb(meanPower(echo, first)) - toDb(meanPower(out, first))).toBeGreaterThan(20);
    const both = { start: 6 * SR, end: 10 * SR };
    const err = Float32Array.from(out, (x, i) => x - me[i]!);
    expect(toDb(meanPower(me, both)) - toDb(meanPower(err, both))).toBeGreaterThan(10);
  });
  it("changes nothing when the speakers are silent", () => {
    const me = burst(rng(5), 2);
    const out = cancelLinear(me, new Float32Array(me.length));
    for (let i = 0; i < me.length; i += 97) expect(out[i]).toBeCloseTo(me[i]!, 5);
  });
});

describe("spans", () => {
  it("covers the computer's sound with some room around it, joined where close", () => {
    const x = new Float32Array(10 * SR);
    x.fill(0.1, 2 * SR, 3 * SR);
    x.fill(0.1, 3.5 * SR, 4 * SR);
    x.fill(0.1, 8 * SR, 9 * SR);
    expect(soundRanges(x).map((r) => [r.start / SR, r.end / SR])).toEqual([
      [1.8, 4.8],
      [7.8, 9.8],
    ]);
    expect(soundRanges(new Float32Array(SR))).toEqual([]);
  });
  it("takes the noise of the mic from its quietest moments", () => {
    const x = Float32Array.from({ length: 10 * SR }, (_, i) => (i < 8 * SR ? 0.1 : 0.001));
    expect(noiseFloor(x)).toBeCloseTo(-60, 0);
    expect(noiseFloor(new Float32Array(SR))).toBe(-80);
  });
  it("mutes where nearly everything was echo, keeps where the user speaks", () => {
    const mic = new Float32Array(3 * SR).fill(0.1);
    const clean = mic.slice();
    clean.fill(0.01, SR, 2 * SR); // 20 dB less
    muteEchoOnly(mic, clean, 10);
    expect(clean[1.5 * SR]).toBe(0);
    expect(clean[0.5 * SR]).toBeCloseTo(0.1);
    expect(clean[2.5 * SR]).toBeCloseTo(0.1);
  });
});
