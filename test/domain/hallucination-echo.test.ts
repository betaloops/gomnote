import { describe, expect, it } from "vitest";
import { filterSegments } from "../../src/domain/asr/hallucination.js";

const seg = (start: number, text: string) => ({ id: String(start), track: "them" as const, start, end: start + 3, text });

describe("prompt echo", () => {
  const prompt = "Cuộc họp rà soát video Lumen. Bàn về onboarding, KPI, SkyTalk, CSR, NPS và ETC.";
  it("drops a segment made of the prompt's words (seen in a real meeting), keeps real speech that uses a term", () => {
    const r = filterSegments(
      [seg(1, "Bàn về onboarding,"), seg(3, "KPI, SkyTalk, CSR, NPS và ETC."), seg(6, "SkyTalk tuần này tăng."), seg(9, "KPI")],
      prompt,
    );
    expect(r.dropped.map((s) => [s.text, s.flags])).toEqual([
      ["Bàn về onboarding,", ["prompt-echo"]],
      ["KPI, SkyTalk, CSR, NPS và ETC.", ["prompt-echo"]],
    ]);
    expect(r.kept.map((s) => s.text)).toEqual(["SkyTalk tuần này tăng.", "KPI"]);
  });
  it("no prompt, no echo check", () => {
    expect(filterSegments([seg(1, "Bàn về onboarding")]).kept).toHaveLength(1);
  });
});

describe("outro phrases", () => {
  it("“hãy đăng kí cho kênh” (kí or ký) is dropped; “đăng ký cho kênh TikTok mới” is speech", () => {
    const r = filterSegments([
      { id: "a", track: "them", start: 238, end: 248, text: "Các bạn hãy đăng kí cho kênh lalaschool Để không" },
      { id: "b", track: "them", start: 250, end: 253, text: "Mình đăng ký cho kênh TikTok mới nhé." },
    ]);
    expect(r.dropped.map((s) => s.id)).toEqual(["a"]);
  });
});
