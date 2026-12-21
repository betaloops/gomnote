import { describe, expect, it } from "vitest";
import { AudioRing, pickVoice, speechInSpan, spread } from "../../src/adapters/speaker/live.js";
import { VAD_FRAME_SEC } from "../../src/adapters/vad/silero.js";
import type { Voice } from "../../src/core/data.js";

const voice = (name: string, centroid: number[]): Voice => ({ id: name, name, centroid, sec: 60, createdAt: "", updatedAt: "" });
const ramp = (from: number, n: number) => Float32Array.from({ length: n }, (_, i) => from + i);

describe("AudioRing", () => {
  it("returns audio across chunks by track sample", () => {
    const r = new AudioRing(1000);
    r.push(ramp(0, 300));
    r.push(ramp(300, 300));
    expect(Array.from(r.audio(250, 360)!)).toEqual(Array.from(ramp(250, 110)));
    expect(r.total).toBe(600);
  });

  it("drops old audio past keepSamples, and says so instead of returning a wrong slice", () => {
    const r = new AudioRing(1000);
    for (let i = 0; i < 6; i++) r.push(ramp(i * 400, 400));
    expect(r.audio(0, 100)).toBeNull(); // gone
    expect(r.audio(2300, 2500)).toBeNull(); // not recorded yet
    expect(Array.from(r.audio(1500, 1600)!)).toEqual(Array.from(ramp(1500, 100)));
  });

  it("keeps frame probabilities aligned with the audio it drops", () => {
    const r = new AudioRing(1024);
    for (let i = 0; i < 8; i++) {
      r.push(new Float32Array(512));
      r.pushProbs([i / 10]);
    }
    // Frames 0..7 pushed; at most ~1024 samples (+ one chunk) of audio kept → old frames dropped.
    const f = r.frames(0, 8);
    expect(f.first).toBeGreaterThan(0);
    expect(f.probs).toEqual(Array.from({ length: 8 - f.first }, (_, i) => (f.first + i) / 10));
  });
});

describe("speechInSpan", () => {
  const vad = { threshold: 0.5, redemptionMs: 600, minSpeechMs: 250, speechPadMs: 0 };
  it("keeps only the speech inside the segment", () => {
    // 1 s silence, 2 s speech, 2 s silence, starting at track second 10.
    const n = (s: number) => Math.round(s / VAD_FRAME_SEC);
    const probs = [...Array(n(1)).fill(0), ...Array(n(2)).fill(0.9), ...Array(n(2)).fill(0)];
    const r = speechInSpan(probs, 10, vad, 11.5, 14);
    expect(r).toHaveLength(1);
    expect(r[0]!.start).toBe(11.5);
    expect(r[0]!.end).toBeCloseTo(13, 1);
  });
  it("finds nothing in silence", () => {
    expect(speechInSpan(Array(100).fill(0.1), 0, vad, 0, 3)).toEqual([]);
  });
});

describe("pickVoice", () => {
  const voices = [voice("A", [1, 0, 0]), voice("B", [0, 1, 0])];
  const o = { threshold: 0.62, margin: 0.15 };
  it("names a clear match", () => {
    const m = pickVoice([0.9, 0.1, 0.1], voices, o);
    expect(m?.voice.name).toBe("A");
    expect(m!.similarity).toBeGreaterThan(0.9);
  });
  it("no name below the threshold", () => {
    expect(pickVoice([0.5, 0, 0.87], voices, o)).toBeNull();
  });
  it("no name when two voices are close (not sure who)", () => {
    expect(pickVoice([0.7, 0.62, 0.1], voices, o)).toBeNull();
  });
  it("one saved voice: only the threshold applies", () => {
    expect(pickVoice([0.9, 0.1, 0], [voices[0]!], o)?.voice.name).toBe("A");
  });
  it("no voices", () => {
    expect(pickVoice([1, 0, 0], [], o)).toBeNull();
  });
});

describe("spread", () => {
  it("keeps all when few, spreads evenly when many", () => {
    expect(spread([1, 2, 3], 5)).toEqual([1, 2, 3]);
    expect(spread([0, 1, 2, 3, 4, 5, 6, 7], 4)).toEqual([0, 2, 4, 6]);
  });
});
