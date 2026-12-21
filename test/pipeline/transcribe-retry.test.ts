import { describe, expect, it } from "vitest";
import type { AsrEngine, AsrRequest, AsrSegment } from "../../src/core/asr.js";
import { hallucinatedOverSpeech, transcribeChunk } from "../../src/pipeline/transcribe.js";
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
        { start: 0, end: 12, text: " nếu nó dài hơn mà không đủ lời thoại thì báo" },
        { start: 12, end: 24, text: " đồng phục thì em chỉ còn áo màu xanh" },
      ],
    ]);
    const r = await transcribeChunk("them", chunk, audio, e, { prompt: "Cuộc họp về project." });
    expect(reqs).toEqual([{ prompt: "Cuộc họp về project." }, { temperature: 0.4 }]);
    expect(r.retried).toBe(true);
    expect(r.retryReason).toBe("hallucination");
    expect(r.engineSegments).toBe(2);
    expect(r.speechSec).toBe(25);
    expect(r.kept.map((s) => s.text).join(" ")).toContain("áo màu xanh");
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

  it("2026-11-30 outro ('like và share video … ủng hộ kênh của mình nhé') over 20s of speech is caught and retried", async () => {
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
    expect(none.retryReason).toBeUndefined();
  });

  it("no retry when the speech is there, or the outro sits on a short chunk", async () => {
    const { e, reqs } = engine([
      [
        { start: 0, end: 20, text: " mình quay tạm đi cho có tư liệu" },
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
