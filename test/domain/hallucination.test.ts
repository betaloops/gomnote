import { describe, expect, it } from "vitest";
import { filterSegments, findRepetition, overlapWords } from "../../src/domain/asr/hallucination.js";
import type { Segment } from "../../src/core/types.js";

const seg = (text: string, extra: Partial<Segment> = {}): Segment => ({ id: "x", track: "mixed", start: 0, end: 1, text, ...extra });

describe("hallucination filter", () => {
  it("detects n-gram loops and collapses them", () => {
    const r = findRepetition("ok mình chạy project này đi đi đi đi đi đi");
    expect(r.looped).toBe(true);
    expect(r.collapsed).toBe("ok mình chạy project này đi");
    const r2 = findRepetition("cảm ơn anh cảm ơn anh cảm ơn anh cảm ơn anh");
    expect(r2.looped).toBe(true);
  });

  it("does not flag normal speech", () => {
    expect(findRepetition("cái project này SLA đang gắt, mình pause go live đi").looped).toBe(false);
    expect(findRepetition("ừ ừ được").looped).toBe(false);
  });

  it("drops known Vietnamese silence hallucinations", () => {
    const f = filterSegments([seg("Hãy subscribe cho kênh Ghiền Mì Gõ để không bỏ lỡ những video hấp dẫn"), seg("SLA đang gắt")]);
    expect(f.kept.map((s) => s.text)).toEqual(["SLA đang gắt"]);
    expect(f.dropped[0]!.flags).toContain("known-hallucination");
  });

  it("drops other YouTube/film outros seen in real meetings", () => {
    const f = filterSegments([
      seg("Chào mừng quý vị đến với bộ phim Chắc chắn."),
      seg("Các bạn có thể nhìn thấy các bài hát này trong phần bình luận."),
      seg("Chào mừng các bạn đến với kênh youtube của mình."),
      seg("key trial vẫn đang hoạt động"),
    ]);
    expect(f.kept.map((s) => s.text)).toEqual(["key trial vẫn đang hoạt động"]);
  });

  it("drops the 'like và share video … ủng hộ kênh của mình nhé' outro and its wrapped tail, not channel talk", () => {
    const f = filterSegments([
      seg("Các bạn có thể nhớ like và share video này để ủng hộ", { start: 0, end: 10 }),
      seg("kênh của mình nhé.", { start: 10.2, end: 12 }),
      seg("Kênh TikTok của mình tuần này tăng follow, cảm ơn mọi người ủng hộ kênh.", { start: 13, end: 20 }),
    ]);
    expect(f.kept.map((s) => s.text)).toEqual(["Kênh TikTok của mình tuần này tăng follow, cảm ơn mọi người ủng hộ kênh."]);
  });

  it("drops no-speech segments and repeated identical segments", () => {
    const f = filterSegments([seg("ờ", { noSpeechProb: 0.9, avgLogprob: -1.5 }), seg("chạy tiếp"), seg("chạy tiếp"), seg("chạy tiếp")]);
    expect(f.kept).toHaveLength(2);
    expect(f.looped).toBe(true);
  });

  it("finds overlap words between force-cut chunks", () => {
    expect(overlapWords("mình sẽ tăng budget cho go live", "cho go live này nữa")).toBe(3);
    expect(overlapWords("abc", "xyz")).toBe(0);
  });
});

import { joinSplitWords, joinSentences, splitAtGaps } from "../../src/pipeline/transcribe.js";
describe("joinSplitWords", () => {
  const seg = (text: string, start = 0) => ({ start, end: start + 1, text });
  it("moves a word fragment back to the previous segment", () => {
    const r = joinSplitWords([seg(" các bước tăng ngân s"), seg("ách, SLA được thu nhỏ", 1)]);
    expect(r.map((s) => s.text)).toEqual([" các bước tăng ngân sách,", " SLA được thu nhỏ"]);
  });
  it("leaves normal boundaries alone", () => {
    const r = joinSplitWords([seg(" xin chào"), seg(" mọi người."), seg(" Ok.")]);
    expect(r.map((s) => s.text)).toEqual([" xin chào", " mọi người.", " Ok."]);
  });
  it("drops a segment that was only the fragment", () => {
    const r = joinSplitWords([seg(" ngân s"), seg("ách")]);
    expect(r.map((s) => s.text)).toEqual([" ngân sách"]);
  });
});

describe("splitAtGaps", () => {
  // piece 0: chunk 0–2 s (meeting 3–5 s); piece 1: chunk 3–10 s (meeting 60–67 s); 1 s collapsed gap.
  const chunk = {
    index: 0,
    dstDuration: 10,
    overlapPrevSec: 0,
    pieces: [
      { srcStart: 3, srcEnd: 5, dstStart: 0 },
      { srcStart: 60, srcEnd: 67, dstStart: 3 },
    ],
  };
  const w = (text: string, t: number) => ({ text, start: t, end: t });
  it("moves words said after the gap to their own segment", () => {
    const r = splitAtGaps(
      [
        {
          start: 0,
          end: 9,
          text: "",
          words: [w(" chào", 0.5), w(" anh", 1), w(" chị", 1.4), w(" hôm", 3.5), w(" nay", 4), w(" mình", 4.5), w(" review", 5)],
        },
      ],
      chunk,
    );
    expect(r.map((s) => [s.start, s.text])).toEqual([
      [0.5, " chào anh chị"],
      [3.5, " hôm nay mình review"],
    ]);
  });
  it("does not trust a one- or two-word part: it joins the next one", () => {
    const r = splitAtGaps(
      [
        {
          start: 0,
          end: 9,
          text: " Em thấy team làm tốt",
          words: [w(" Em", 0.2), w(" thấy", 3.4), w(" team", 3.6), w(" làm", 4), w(" tốt", 4.2)],
        },
      ],
      chunk,
    );
    expect(r.map((s) => [s.start, s.text])).toEqual([[3.4, " Em thấy team làm tốt"]]);
  });
  it("keeps segments without word timing", () => {
    const s = { start: 0, end: 9, text: " x" };
    expect(splitAtGaps([s], chunk)).toEqual([s]);
  });
});

describe("joinSentences", () => {
  const s = (text: string, start: number, end: number, track: "me" | "them" = "me") => ({ id: String(start), track, start, end, text });
  it("joins 60-char pieces of one sentence", () => {
    const r = joinSentences([s("vẫn đang ở trạng", 0, 3), s("thái mới.", 3, 4), s("Ý kiến gì không?", 4.5, 6)]);
    expect(r.map((x) => x.text)).toEqual(["vẫn đang ở trạng thái mới.", "Ý kiến gì không?"]);
  });
  it("does not join across a long silence", () => {
    expect(joinSentences([s("Ít thế à", 0, 2), s("Không biết", 10, 11)]).length).toBe(2);
  });
});

describe("joinSentences punctuation", () => {
  it("adds no space before a leading comma", () => {
    const r = joinSentences([
      { id: "a", track: "me", start: 0, end: 1, text: "ở 5 bang" },
      { id: "b", track: "me", start: 1, end: 2, text: ", tuần 23." },
    ]);
    expect(r[0]!.text).toBe("ở 5 bang, tuần 23.");
  });
});

describe("splitAtGaps keeps spaces that whisper emits as their own token", () => {
  const chunk = {
    index: 0,
    dstDuration: 10,
    overlapPrevSec: 0,
    pieces: [
      { srcStart: 0, srcEnd: 2, dstStart: 0 },
      { srcStart: 60, srcEnd: 67, dstStart: 3 },
    ],
  };
  it("hình ảnh, not hìnhảnh", () => {
    const w = (text: string, t: number) => ({ text, start: t, end: t });
    const r = splitAtGaps(
      [
        {
          start: 0,
          end: 9,
          text: "",
          words: [
            w(" chào", 0.5),
            w(" anh", 1),
            w(" chị", 1.4),
            w(" những", 3.2),
            w(" cái", 3.4),
            w(" h", 3.6),
            w("ình", 3.7),
            w(" ", 3.8),
            w("ảnh", 3.9),
            w(" đẹp", 4.1),
          ],
        },
      ],
      chunk,
    );
    expect(r.map((s) => s.text)).toEqual([" chào anh chị", " những cái hình ảnh đẹp"]);
  });
});

describe("hallucination phrase wrapped over two segments", () => {
  it("drops the tail too", () => {
    const r = filterSegments([
      seg("Ok, thử cái đó đi.", { start: 0, end: 2 }),
      seg("Hãy subscribe cho kênh Ghiền Mì Gõ Để không bỏ lỡ những", { start: 30, end: 34 }),
      seg("video hấp dẫn", { start: 34, end: 35 }),
      seg("Nên nếu mà đồng phục á là em chỉ còn áo màu xanh.", { start: 36, end: 40 }),
    ]);
    expect(r.kept.map((s) => s.text)).toEqual(["Ok, thử cái đó đi.", "Nên nếu mà đồng phục á là em chỉ còn áo màu xanh."]);
  });
  it("keeps 'video hấp dẫn' said for real, not after a hallucination", () => {
    expect(filterSegments([seg("video hấp dẫn", { start: 0, end: 1 })]).kept.length).toBe(1);
  });
});

describe("splitAtGaps never rebuilds broken UTF-8", () => {
  const chunk = {
    index: 0,
    dstDuration: 10,
    overlapPrevSec: 0,
    pieces: [
      { srcStart: 0, srcEnd: 2, dstStart: 0 },
      { srcStart: 60, srcEnd: 67, dstStart: 3 },
    ],
  };
  const w = (text: string, t: number) => ({ text, start: t, end: t });
  it("keeps whisper's own text", () => {
    const s = {
      start: 0,
      end: 9,
      text: " mình sẽ quay ở dưới nhà",
      words: [w(" mình", 0.3), w(" sẽ", 0.5), w(" quay", 0.8), w(" ở", 3.4), w(" dư�", 3.5), w("�i", 3.6), w(" nhà", 4)],
    };
    expect(splitAtGaps([s], chunk)).toEqual([s]);
  });
});

describe("splitAtGaps, one part", () => {
  it("keeps the text but takes the time from the words", () => {
    const chunk = {
      index: 0,
      dstDuration: 10,
      overlapPrevSec: 0,
      pieces: [
        { srcStart: 0, srcEnd: 2, dstStart: 0 },
        { srcStart: 60, srcEnd: 67, dstStart: 3 },
      ],
    };
    const s = {
      start: 0,
      end: 9,
      text: " Em thấy",
      words: [
        { text: " Em", start: 3.4, end: 3.4 },
        { text: " thấy", start: 3.6, end: 3.6 },
      ],
    };
    expect(splitAtGaps([s], chunk)).toEqual([{ ...s, start: 3.4 }]);
  });
});
