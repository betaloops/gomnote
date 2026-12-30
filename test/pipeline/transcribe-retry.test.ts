import { describe, expect, it } from "vitest";
import type { AsrEngine, AsrRequest, AsrSegment } from "../../src/core/asr.js";
import { hallucinatedOverSpeech, tooFewWords, transcribeChunk } from "../../src/pipeline/transcribe.js";
import { filterSegments } from "../../src/domain/asr/hallucination.js";
import type { Chunk } from "../../src/domain/vad/chunker.js";

/** One 25s piece of speech starting at 360s of the meeting. */
const chunk: Chunk = { index: 7, pieces: [{ srcStart: 360, srcEnd: 385, dstStart: 0 }], dstDuration: 25, overlapPrevSec: 0 };
const audio = new Float32Array(16000 * 25);
const OUTRO = " Hãy subscribe cho kênh Ghiền Mì Gõ Để không bỏ lỡ những video hấp dẫn";

function engine(replies: AsrSegment[][]): { e: AsrEngine; reqs: (AsrRequest | undefined)[] } {
  const reqs: (AsrRequest | undefined)[] = [];
  const e: AsrEngine = {
    label: "fake",
    start: async () => {},
    stop: async () => {},
    transcribe: async (_wav: Buffer, req?: AsrRequest) => {
      reqs.push(req);
      return replies[Math.min(reqs.length - 1, replies.length - 1)]!;
    },
  } as unknown as AsrEngine;
  return { e, reqs };
}

describe("retry a chunk whose speech came back as a known hallucination", () => {
  it("retries once without prompt at T=0.4 and keeps the speech", async () => {
    const { e, reqs } = engine([
      [{ start: 0, end: 25, text: OUTRO }],
      [
        { start: 0, end: 12, text: " nếu lịch đổi mà không kịp chuẩn bị thì báo" },
        { start: 12, end: 24, text: " phòng họp thì em chỉ còn phòng tầng hai" },
      ],
    ]);
    const r = await transcribeChunk("them", chunk, audio, e, { prompt: "Cuộc họp về project." });
    expect(reqs).toEqual([{ prompt: "Cuộc họp về project." }, { temperature: 0.4 }]);
    expect(r.retried).toBe(true);
    expect(r.retryReason).toBe("hallucination");
    expect(r.engineSegments).toBe(2);
    expect(r.speechSec).toBe(25);
    expect(r.kept.map((s) => s.text).join(" ")).toContain("phòng tầng hai");
    expect(r.kept[0]!.start).toBe(360);
  });

  it("keeps the first result when the retry is no better", async () => {
    const { e, reqs } = engine([
      [
        { start: 0, end: 3, text: " ok vậy đi" },
        { start: 3, end: 25, text: OUTRO },
      ],
      [{ start: 0, end: 25, text: OUTRO }],
    ]);
    const r = await transcribeChunk("them", chunk, audio, e, { prompt: "" });
    expect(reqs).toHaveLength(2);
    expect(r.kept.map((s) => s.text)).toEqual(["ok vậy đi"]);
  });

  it("an outro ('like và share video … ủng hộ kênh của mình nhé') over 20s of speech is caught and retried", async () => {
    const { e, reqs } = engine([
      [{ start: 0, end: 20, text: " Các bạn có thể nhớ like và share video này để ủng hộ kênh của mình nhé!" }],
      [{ start: 0, end: 20, text: " Ok bắt đầu báo cáo tuần này nhé" }],
    ]);
    const r = await transcribeChunk("them", chunk, audio, e, { prompt: "" });
    expect(reqs).toHaveLength(2);
    expect(r.kept.map((s) => s.text)).toEqual(["Ok bắt đầu báo cáo tuần này nhé"]);
  });

  it("a deterministic engine (Soniox) is not asked twice for the same audio", async () => {
    const { e, reqs } = engine([[{ start: 0, end: 25, text: OUTRO }]]);
    const r = await transcribeChunk("them", chunk, audio, { ...e, deterministic: true, transcribe: e.transcribe }, { prompt: "" });
    expect(reqs).toHaveLength(1);
    expect(r.retried).toBe(false);
  });

  it("an empty result reports what the engine returned", async () => {
    const none = await transcribeChunk("them", chunk, audio, engine([[]]).e, { prompt: "" });
    expect(none.kept).toEqual([]);
    expect(none.engineSegments).toBe(0);
    expect(none.retryReason).toBe("sparse"); // 25s of speech and not one word: asked again
  });

  it("no retry when the speech is there, or the outro sits on a short chunk", async () => {
    const { e, reqs } = engine([
      [
        {
          start: 0,
          end: 20,
          text:
            ` ${"mình xem lại kế hoạch cho cả tuần rồi gửi qua nhóm ".repeat(2)}${"để mọi người xem trước buổi họp tuần sau nhé ".repeat(2)}` +
            "còn phần ngân sách thì chờ chị Lan duyệt",
        },
        { start: 20, end: 25, text: OUTRO },
      ],
    ]);
    await transcribeChunk("them", chunk, audio, e, { prompt: "" });
    expect(reqs).toHaveLength(1);
    const short: Chunk = { ...chunk, pieces: [{ srcStart: 0, srcEnd: 3, dstStart: 0 }], dstDuration: 3 };
    const f = filterSegments([{ id: "x", track: "them", start: 0, end: 3, text: OUTRO }]);
    expect(hallucinatedOverSpeech(short, f)).toBe(false);
    expect(hallucinatedOverSpeech(chunk, f)).toBe(true);
  });
});

const TALK =
  "tuần này bên thiết kế gửi bản nháp trang chủ, anh Nam xem qua thấy phần đầu hơi dài nên muốn cắt bớt hai đoạn. " +
  "Còn ngân sách quảng cáo tháng sau thì kế toán chưa duyệt, em sẽ hỏi lại vào sáng thứ năm rồi báo mọi người. " +
  "Khách ở Đà Nẵng cũng vừa gọi, họ cần thêm báo giá cho gói bảo trì, chị Lan nhận việc đó nhé";
/** The first n words of ordinary talk (made-up words trip the loop filter). */
const words = (n: number) => TALK.split(" ").slice(0, n).join(" ");

describe("retry a chunk with too few words for its speech", () => {
  const said = (text: string): AsrSegment[] => [{ start: 0, end: 25, text: ` ${text}` }];

  it("25s of speech came back as five words, the retry has the rest", async () => {
    const { e, reqs } = engine([said("Dạ để em xem lại."), said(words(65))]);
    const r = await transcribeChunk("them", chunk, audio, e, { prompt: "Cuộc họp về plan." });
    expect(reqs).toEqual([{ prompt: "Cuộc họp về plan." }, { temperature: 0.4 }]);
    expect(r.retryReason).toBe("sparse");
    expect(r.kept[0]!.text).toBe(words(65));
  });

  it("the first result stays when the retry has only slightly more words, or loops", async () => {
    const few = words(33);
    for (const retry of [words(47), "nhìn ".repeat(90)]) {
      const r = await transcribeChunk("them", chunk, audio, engine([said(few), said(retry)]).e, { prompt: "" });
      expect(r.retried).toBe(true);
      expect(r.kept.map((s) => s.text)).toEqual([few]);
    }
  });

  it("normal speech and short chunks are sent once", async () => {
    const { e, reqs } = engine([said(words(60))]);
    const r = await transcribeChunk("them", chunk, audio, e, { prompt: "" });
    expect(reqs).toHaveLength(1);
    expect(r.retryReason).toBeUndefined();
    const short: Chunk = { ...chunk, pieces: [{ srcStart: 0, srcEnd: 5, dstStart: 0 }], dstDuration: 5 };
    expect(tooFewWords(short, filterSegments([{ id: "x", track: "them", start: 0, end: 5, text: "Dạ vâng." }]))).toBe(false);
  });

  it("a deterministic engine is not asked again", async () => {
    const { e, reqs } = engine([said("Dạ vâng.")]);
    const r = await transcribeChunk("them", chunk, audio, { ...e, deterministic: true, transcribe: e.transcribe }, { prompt: "" });
    expect(reqs).toHaveLength(1);
    expect(r.retryReason).toBeUndefined();
  });
});
