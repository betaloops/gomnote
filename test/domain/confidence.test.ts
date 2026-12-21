import { describe, expect, it } from "vitest";
import { doubtRanges, doubtsIn, doubtsOf } from "../../src/domain/asr/confidence.js";
import { fromVerboseJson } from "../../src/adapters/asr/engine.js";
import { tokensToSegments } from "../../src/adapters/asr/soniox/soniox.js";
import { joinSentences } from "../../src/pipeline/transcribe.js";
import { Lexicon } from "../../src/domain/lang/lexicon.js";
import { splitBySpeaker } from "../../src/adapters/speaker/diarize.js";
import type { Segment } from "../../src/core/types.js";

describe("doubtful words from token probabilities", () => {
  it("groups tokens into words, takes the least sure piece, ignores punctuation", () => {
    const d = doubtsOf([
      { text: " cái", p: 0.98 },
      { text: " pro", p: 0.41 },
      { text: " jếch", p: 0.35 },
      { text: ",", p: 0.1 }, // unsure comma: not a doubt about "jếch"
      { text: " proj", p: 0.95 },
      { text: "ect", p: 0.6 },
      { text: " ", p: 0.2 },
      { text: "này", p: 0.99 },
    ]);
    expect(d).toEqual([
      { w: "pro", p: 0.41 },
      { w: "jếch", p: 0.35 },
      { w: "project", p: 0.6 },
    ]);
  });

  it("is undefined when the engine gave no probability, empty when all are sure", () => {
    expect(doubtsOf([{ text: " a" }, { text: " b" }])).toBeUndefined();
    expect(doubtsOf(undefined)).toBeUndefined();
    expect(doubtsOf([{ text: " a", p: 0.99 }])).toEqual([]);
  });

  it("reads whisper-server's probability and Soniox's confidence", () => {
    const w = fromVerboseJson([
      {
        start: 0,
        end: 1,
        text: " xin chào",
        words: [
          { word: " xin", start: 0, end: 0.5, probability: 0.3 },
          { word: " chào", start: 0.5, end: 1 },
        ],
      },
    ]);
    expect(w[0]!.words).toEqual([
      { text: " xin", start: 0, end: 0.5, p: 0.3 },
      { text: " chào", start: 0.5, end: 1 },
    ]);
    const s = tokensToSegments([
      { text: "Pause", start_ms: 0, end_ms: 300, confidence: 0.9 },
      { text: " go", start_ms: 300, end_ms: 500, confidence: 0.4 },
      { text: "live", start_ms: 500, end_ms: 700, confidence: 0.7 },
      { text: ".", start_ms: 700, end_ms: 720, confidence: 0.1 },
    ]);
    expect(doubtsOf(s[0]!.words)).toEqual([{ w: "golive", p: 0.4 }]);
  });

  it("finds doubts in order, whole words only, and skips ones a layer rewrote", () => {
    const text = "cái project này pro thật, pro jếch";
    // "pro" is not inside "project"; the first standalone "pro" is taken, then "jếch" after it.
    expect(
      doubtRanges(text, [
        { w: "pro", p: 0.4 },
        { w: "jếch", p: 0.3 },
      ]),
    ).toEqual([
      { from: 16, to: 19, p: 0.4 },
      { from: 30, to: 34, p: 0.3 },
    ]);
    // Rewritten by tầng 3: not found, nothing underlined, later doubts still found.
    expect(
      doubtRanges("cái project này", [
        { w: "jếch", p: 0.3 },
        { w: "này", p: 0.5 },
      ]),
    ).toEqual([{ from: 12, to: 15, p: 0.5 }]);
  });

  it("drops a doubt that tầng 3 corrected", () => {
    const lex = new Lexicon([{ term: "project", variants: ["pro jếch"] }], ["project"]);
    const seg: Segment = {
      id: "x",
      track: "them",
      start: 0,
      end: 1,
      text: "cái pro jếch này",
      doubt: [
        { w: "pro", p: 0.4 },
        { w: "jếch", p: 0.3 },
      ],
    };
    const out = lex.apply([seg]).segments[0]!;
    expect(out.text).toBe("cái project này");
    expect(doubtRanges(out.text, out.doubt)).toEqual([]);
  });

  it("keeps doubts through joinSentences and splitBySpeaker", () => {
    const a: Segment = { id: "a", track: "them", start: 0, end: 1, text: "Anh gửi file", doubt: [{ w: "file", p: 0.3 }] };
    const b: Segment = { id: "b", track: "them", start: 1, end: 2, text: "trước thứ sáu.", doubt: [{ w: "sáu", p: 0.2 }] };
    expect(joinSentences([a, b])[0]!.doubt).toEqual([
      { w: "file", p: 0.3 },
      { w: "sáu", p: 0.2 },
    ]);

    const tok = (pairs: [string, number][]) => pairs.map(([text, start]) => ({ text, start }));
    const seg: Segment = {
      id: "s",
      track: "them",
      start: 0,
      end: 6,
      text: "Anh gửi file trước thứ sáu nhé. Dạ vâng em gửi luôn",
      words: tok([
        [" Anh", 0],
        [" gửi", 0.5],
        [" file", 1],
        [" trước", 1.4],
        [" thứ", 2.2],
        [" sáu", 2.8],
        [" nhé", 3.3],
        [".", 3.6],
        [" Dạ", 4.1],
        [" vâng", 4.5],
        [" em", 4.9],
        [" gửi", 5.2],
        [" luôn", 5.6],
      ]),
      doubt: [
        { w: "gửi", p: 0.3 },
        { w: "vâng", p: 0.4 },
        { w: "gửi", p: 0.5 },
      ],
    };
    const windows = [0, 0.75, 1.5, 2.25, 3, 3.75, 4.5].map((s) => ({ start: s, end: s + 1.5 }));
    const parts = splitBySpeaker(seg, windows, [0, 0, 0, 0, 0, 1, 1], { minPartSec: 1, minPartWords: 2 })!;
    expect(parts.map((p) => p.seg.doubt)).toEqual([
      [{ w: "gửi", p: 0.3 }],
      [
        { w: "vâng", p: 0.4 },
        { w: "gửi", p: 0.5 },
      ],
    ]);
    expect(doubtsIn("a b", undefined, 0, 3)).toBeUndefined();
  });
});
