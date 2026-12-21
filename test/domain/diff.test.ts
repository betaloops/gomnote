import { describe, expect, it } from "vitest";
import { lcsPairs, transcriptDiff } from "../../src/domain/output/diff.js";

/** Reference: LCS length by dynamic programming. */
function lcsLength(a: string[], b: string[]): number {
  const dp = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++)
      dp[i]![j] = a[i - 1] === b[j - 1] ? dp[i - 1]![j - 1]! + 1 : Math.max(dp[i - 1]![j]!, dp[i]![j - 1]!);
  return dp[a.length]![b.length]!;
}

function rng(seed: number) {
  return () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
}

describe("lcsPairs (Myers, linear space)", () => {
  it("finds a longest common subsequence: random inputs against the DP", () => {
    const r = rng(7);
    for (let n = 0; n < 400; n++) {
      const alpha = 1 + Math.floor(r() * 5);
      const gen = (len: number) => Array.from({ length: len }, () => String(Math.floor(r() * alpha)));
      const a = gen(Math.floor(r() * 30));
      const b = gen(Math.floor(r() * 30));
      const p = lcsPairs(a, b);
      expect(p.length).toBe(lcsLength(a, b));
      for (let k = 0; k < p.length; k++) {
        const [i, j] = p[k]!;
        expect(a[i]).toBe(b[j]);
        if (k) expect(i > p[k - 1]![0] && j > p[k - 1]![1]).toBe(true);
      }
    }
  });

  it("is fast on a long meeting with many differences", () => {
    const r = rng(3);
    const a = Array.from({ length: 12000 }, () => `w${Math.floor(r() * 2000)}`);
    const b = a.map((w) => (r() < 0.3 ? `x${Math.floor(r() * 2000)}` : w));
    const t = Date.now();
    const p = lcsPairs(a, b);
    expect(p.length).toBeGreaterThan(8000);
    expect(Date.now() - t).toBeLessThan(3000);
  });
});

describe("transcriptDiff", () => {
  it("marks changed words in the transcript shown, with what the other version says", () => {
    const d = transcriptDiff(
      [
        { id: "a1", text: "Cái project này SLA đang gắt." },
        { id: "a2", text: "Ừ, pause go live đi." },
      ],
      [{ id: "b1", text: "cái prô dếch này SLA đang gắt, ừ pause go live đi" }],
    );
    expect(d.marks).toEqual({ a1: [{ from: 4, to: 11, other: "prô dếch" }] });
    expect(d).toMatchObject({ changes: 1, changedWords: 1, words: 11 });
  });

  it("segment boundaries, case and punctuation do not count; diacritics do", () => {
    const d = transcriptDiff(
      [{ id: "a", text: "Mình chốt cái này." }],
      [
        { id: "x", text: "mình" },
        { id: "y", text: "chốt cài này" },
      ],
    );
    expect(d.marks).toEqual({ a: [{ from: 10, to: 13, other: "cài" }] });
  });

  it("a run spanning segments is marked in each; words only the other version has are a point", () => {
    const d = transcriptDiff(
      [
        { id: "a", text: "một hai ba" },
        { id: "b", text: "bốn năm" },
      ],
      [{ id: "x", text: "một XX bốn năm sáu bảy" }],
    );
    expect(d.marks.a).toEqual([{ from: 4, to: 10, other: "XX" }]);
    expect(d.marks.b).toEqual([{ from: 7, to: 7, other: "sáu bảy" }]);
    expect(d.changes).toBe(2);
  });

  it("identical transcripts: nothing marked", () => {
    const s = [{ id: "a", text: "giống hệt nhau" }];
    expect(transcriptDiff(s, s)).toEqual({ marks: {}, changes: 0, changedWords: 0, words: 3 });
  });
});
