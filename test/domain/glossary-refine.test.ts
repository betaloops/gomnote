import { describe, expect, it } from "vitest";
import path from "node:path";
import { buildPrompt, estimateWhisperTokens, selectTerms } from "../../src/domain/lang/glossary.js";
import { GlossaryRepo } from "../../src/adapters/storage/glossary.js";
import { acceptEdit } from "../../src/domain/lang/refine.js";
import { decodeWav, encodeWavPcm16 } from "../../src/adapters/audio/wav.js";
import { assertLicenseAllowed, MODELS } from "../../src/adapters/models/registry.js";

const g = new GlossaryRepo([path.resolve("test/fixtures/glossary.json")]).load();

describe("glossary / tầng 1", () => {
  it("seed has ~30+ terms", () => {
    expect(g.terms.length).toBeGreaterThanOrEqual(30);
  });

  it("selects core + topic terms by priority", () => {
    const t = selectTerms(g, ["du-an"]);
    expect(t[0]).toBe("project");
    expect(t).toContain("go live");
    expect(t).not.toContain("CEO");
    expect(selectTerms(g, ["van-hanh"])).toContain("CEO");
  });

  it("builds a natural Vietnamese sentence within budget", () => {
    const { prompt, used } = buildPrompt(g.promptTemplate, ["project", "SLA", "go live", "team building"], 200);
    expect(prompt).toBe("Cuộc họp về project, SLA, go live và team building.");
    expect(used).toHaveLength(4);
  });

  it("stops adding terms when the token budget is reached", () => {
    const all = selectTerms(g, ["all"]);
    const { prompt, used } = buildPrompt(g.promptTemplate, all, 40);
    expect(used.length).toBeLessThan(all.length);
    expect(estimateWhisperTokens(prompt)).toBeLessThanOrEqual(40);
  });
});

describe("tầng 4 edit validation", () => {
  it("accepts a term fix", () => {
    expect(acceptEdit("cái prô dếch này gấp quá anh ơi", "cái project này gấp quá anh ơi").ok).toBe(true);
  });
  it("rejects shortening / summarizing", () => {
    expect(acceptEdit("thì mình sẽ phải xem lại cái budget của tuần sau nha mọi người", "xem lại budget tuần sau").ok).toBe(false);
  });
  it("rejects paraphrase", () => {
    expect(acceptEdit("ừ thì cứ chạy tiếp đi", "được, hãy tiếp tục triển khai").ok).toBe(false);
  });
  it("rejects emptying", () => {
    expect(acceptEdit("ờ", "").ok).toBe(false);
  });
});

describe("misc", () => {
  it("wav roundtrip", () => {
    const s = new Float32Array([0, 0.5, -0.5, 0.25]);
    const d = decodeWav(encodeWavPcm16(s, 16000));
    expect(d.sampleRate).toBe(16000);
    expect(Array.from(d.samples).map((x) => Math.round(x * 100) / 100)).toEqual([0, 0.5, -0.5, 0.25]);
  });
  it("model license whitelist", () => {
    for (const m of MODELS) expect(() => assertLicenseAllowed(m)).not.toThrow();
    expect(() => assertLicenseAllowed({ id: "x", license: "GPL-3.0" })).toThrow();
    expect(() => assertLicenseAllowed({ id: "x", license: "CC-BY-NC-4.0" })).toThrow();
  });
});
