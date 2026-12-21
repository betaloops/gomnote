import { describe, expect, it } from "vitest";
import { buildTopicPrompt, estimateWhisperTokens, TOPIC_MAX_TERMS } from "../../src/domain/lang/glossary.js";

describe("buildTopicPrompt (tầng 1 with the meeting's context)", () => {
  it("heads with the context, then a few terms it does not already say", () => {
    const r = buildTopicPrompt("Họp review project quý 1 cho khách hàng ABC.", ["project", "SLA", "go live"], 200);
    expect(r.prompt).toBe("Họp review project quý 1 cho khách hàng ABC. Bàn về SLA và go live.");
    expect(r.used).toEqual(["project", "SLA", "go live"]);
  });

  it("no terms left = the context alone; tidies spaces and the end mark", () => {
    expect(buildTopicPrompt("  Họp  về project ;  ", ["project"], 200)).toEqual({ prompt: "Họp về project.", used: ["project"] });
    expect(buildTopicPrompt("   ", ["project"], 200)).toEqual({ prompt: "", used: [] });
  });

  it("whole words only: 'PR' is not said by 'project'", () => {
    expect(buildTopicPrompt("Họp project", ["PR"], 200).prompt).toBe("Họp project. Bàn về PR.");
  });

  it(`at most ${TOPIC_MAX_TERMS} terms, in the meeting's order, within the budget`, () => {
    const terms = Array.from({ length: 12 }, (_, i) => `term${i}`);
    const r = buildTopicPrompt("Họp tuần", terms, 200);
    expect(r.used).toEqual(terms.slice(0, TOPIC_MAX_TERMS));
    const small = buildTopicPrompt("Họp tuần", terms, 12);
    expect(estimateWhisperTokens(small.prompt)).toBeLessThanOrEqual(12);
    expect(small.used.length).toBeLessThan(TOPIC_MAX_TERMS);
  });

  it("cuts an over-long context at a word to fit the budget", () => {
    const long = Array.from({ length: 80 }, () => "chiến dịch").join(" ");
    const r = buildTopicPrompt(long, ["SLA"], 40);
    expect(estimateWhisperTokens(r.prompt)).toBeLessThanOrEqual(40);
    expect(r.prompt.endsWith("dịch.") || r.prompt.endsWith("chiến.")).toBe(true);
  });
});
