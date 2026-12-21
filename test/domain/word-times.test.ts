import { describe, expect, it } from "vitest";
import { tokenSpans, wordTimes } from "../../src/domain/output/word-times.js";

const raw = (pairs: [string, number][]) => pairs.map(([text, start]) => ({ text, start }));

describe("wordTimes", () => {
  it("one time per whitespace token of the final text", () => {
    const text = "Cái project này, SLA đang gắt.";
    expect(tokenSpans(text).map((t) => text.slice(t.from, t.to))).toEqual(["Cái", "project", "này,", "SLA", "đang", "gắt."]);
    const r = raw([
      [" Cái", 10],
      [" project", 10.4],
      [" này,", 11],
      [" SLA", 11.5],
      [" đang", 12],
      [" gắt.", 12.4],
    ]);
    expect(wordTimes(text, r, 10, 13)).toEqual([10, 10.4, 11, 11.5, 12, 12.4]);
  });

  it("a word tầng 3 rewrote takes the time of the raw words it replaced", () => {
    // "prô dếch" → "project", "tim biu đinh" → "team building"
    const r = raw([
      [" Cái", 0],
      [" prô", 0.5],
      [" dếch", 0.8],
      [" chạy", 1.2],
      [" tim", 2],
      [" biu", 2.3],
      [" đinh", 2.6],
      [" mới", 3],
    ]);
    expect(wordTimes("Cái project chạy team building mới", r, 0, 4)).toEqual([0, 0.5, 1.2, 2, 2.3, 3]);
  });

  it("an inserted word sits between its neighbours; punctuation and case do not break a match", () => {
    const r = raw([
      [" ok", 0],
      [" pause", 1],
      [" go", 2],
      [" live", 2.4],
      [" đi", 3],
    ]);
    expect(wordTimes("Ok, pause cái go live đi.", r, 0, 4)).toEqual([0, 1, 1.5, 2, 2.4, 3]);
  });

  it("monotonic, inside the segment; no raw words = no timing", () => {
    const r = raw([
      [" a", 5],
      [" b", 4.9],
      [" c", 9],
    ]);
    expect(wordTimes("a b c", r, 5, 8)).toEqual([5, 5, 8]);
    expect(wordTimes("a b", [], 0, 1)).toBeUndefined();
    expect(wordTimes("", r, 0, 1)).toBeUndefined();
  });
});
