import { describe, expect, it } from "vitest";
import { RATE_DEFAULTS, RateValve } from "../../src/adapters/llm/llama-local/rate.js";
import { SlowLlmError } from "../../src/core/errors.js";

/** Feed `rate` tokens/s from `from` to `to` (ms). */
const feed = (v: RateValve, rate: number, from: number, to: number) => {
  for (let t = from; t < to; t += 1000 / rate) v.token(t);
};

describe("LLM speed valve", () => {
  it("normal M1 speed (~20 tok/s) never trips, thinking included", () => {
    const v = new RateValve(RATE_DEFAULTS, 4000, 0);
    expect(v.check(20_000)).toBeNull(); // reading a 4k prompt
    feed(v, 20, 25_000, 300_000);
    expect(v.check(300_000)).toBeNull();
  });

  it("a swapping machine (~1.2 tok/s) stops a minute after the first token, not at 15 min", () => {
    const v = new RateValve(RATE_DEFAULTS, 4000, 0);
    feed(v, 1.2, 10_000, 60_000);
    expect(v.check(60_000)).toBeNull(); // first window not complete yet
    feed(v, 1.2, 60_000, 71_000);
    const e = v.check(71_000);
    expect(e).toBeInstanceOf(SlowLlmError);
    expect(e!.phase).toBe("generation");
    expect(e!.message).toContain("~1.2 tokens/s");
  });

  it("a slow start that recovers is fine: only the last minute counts", () => {
    const v = new RateValve(RATE_DEFAULTS, 1000, 0);
    feed(v, 1, 5_000, 40_000);
    feed(v, 15, 40_000, 120_000);
    expect(v.check(120_000)).toBeNull();
  });

  it("prompt phase: allowed grace + tokens / 20 per second, then stops", () => {
    const v = new RateValve(RATE_DEFAULTS, 4000, 0); // 30s + 200s
    expect(v.check(229_000)).toBeNull();
    const e = v.check(231_000);
    expect(e?.phase).toBe("prompt");
    expect(e!.message).toContain("reads the prompt");
  });

  it("0 turns either phase off", () => {
    const v = new RateValve({ ...RATE_DEFAULTS, minTokPerSec: 0, minPromptTokPerSec: 0 }, 4000, 0);
    expect(v.check(3_600_000)).toBeNull();
    feed(v, 0.5, 3_600_000, 3_800_000);
    expect(v.check(3_800_000)).toBeNull();
  });
});
