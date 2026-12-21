import path from "node:path";
import { describe, expect, it } from "vitest";
import { defaultConfig } from "../../src/core/config.js";
import { appPrompt, sessionPrompt } from "../../src/pipeline/runner.js";
import { selectTerms } from "../../src/domain/lang/glossary.js";
import { GlossaryRepo } from "../../src/adapters/storage/glossary.js";
import { REFINE_SYSTEM, refine } from "../../src/domain/lang/refine.js";
import type { LLMProvider } from "../../src/core/llm.js";
import type { Segment } from "../../src/core/types.js";

function cfg(asr: Partial<ReturnType<typeof defaultConfig>["asr"]> = {}) {
  const c = defaultConfig();
  c.paths.glossaryFiles = [path.join(import.meta.dirname, "../fixtures/glossary.json")];
  Object.assign(c.asr, asr);
  return c;
}

/** The terms a meeting filled from the "du-an" group (+ "core"). */
const duAn = (extra: string[] = []) => selectTerms(new GlossaryRepo(cfg().paths.glossaryFiles).load(), ["du-an"], extra);

describe("sessionPrompt: asr.promptText (benchmark knob)", () => {
  it("empty = glossary sentence from the template, with the meeting's terms in their order", () => {
    const r = sessionPrompt(cfg(), duAn());
    expect(r.prompt.startsWith("Cuộc họp về ")).toBe(true);
    expect(r.used).toContain("project");
    expect(sessionPrompt(cfg(), ["SkyTalk", "project"]).used).toEqual(["SkyTalk", "project"]);
  });

  it("replaces the sentence exactly; the meeting's terms are still its terms", () => {
    const r = sessionPrompt(cfg({ promptText: "  Họp về Project và ngân sách.  " }), duAn());
    expect(r.prompt).toBe("Họp về Project và ngân sách.");
    expect(r.used).toEqual(["project"]);
    expect(r.sessionTerms).toEqual(sessionPrompt(cfg(), duAn()).sessionTerms);
    expect(r.overBudget).toBe(false);
  });

  it("counts a term as used only as a whole word", () => {
    const c = cfg({ promptText: "Họp về project." });
    const r = sessionPrompt(c, duAn(["PR", "proj"]));
    expect(r.sessionTerms).toEqual(expect.arrayContaining(["PR", "proj", "project"]));
    expect(r.used).toEqual(["project"]);
  });

  it("is not truncated, only flagged when over the token budget", () => {
    const long = "project ".repeat(300).trim();
    const r = sessionPrompt(cfg({ promptText: long }), []);
    expect(r.prompt).toBe(long);
    expect(r.overBudget).toBe(true);
  });

  it("--no-prompt wins over promptText", () => {
    const r = sessionPrompt(cfg({ usePrompt: false, promptText: "Họp về project." }), duAn());
    expect(r.prompt).toBe("");
    expect(r.used).toEqual([]);
  });
});

describe("appPrompt (gomnote prompt)", () => {
  it("the app's sentence even when the benchmark knobs are set", () => {
    const app = sessionPrompt(cfg(), duAn(["SkyTalk"]));
    for (const c of [cfg(), cfg({ promptText: "Họp về project." }), cfg({ usePrompt: false })]) {
      const r = appPrompt(c, duAn(["SkyTalk"]));
      expect(r.prompt).toBe(app.prompt);
      expect(r.used).toEqual(app.used);
      expect(r.terms).toBe(app.sessionTerms.length);
      expect(r.tokens).toBeGreaterThan(0);
      expect(r.tokens).toBeLessThanOrEqual(r.budget);
      expect(r.refineSystem).toBe(REFINE_SYSTEM);
    }
  });

  it("tầng 4 prompt: llm.refineSystem replaces the built-in one", () => {
    const c = cfg();
    expect(appPrompt({ ...c, llm: { ...c.llm, refineSystem: "  Chỉ sửa thuật ngữ. " } }, []).refineSystem).toBe("Chỉ sửa thuật ngữ.");
  });
});

describe("refine system prompt (llm.refineSystem)", () => {
  const seg = { id: "s1", start: 0, end: 1, text: "cái prô dếch này" } as unknown as Segment;
  const fake = (seen: string[]): LLMProvider => ({
    name: "fake",
    label: "fake",
    json: async (req) => {
      seen.push(req.system);
      return { segments: [] } as never;
    },
    text: async () => "",
  });
  it("uses the given system prompt, the built-in one when empty", async () => {
    const seen: string[] = [];
    const o = { window: 40, context: 5, effort: "low" as const, sessionTerms: [] };
    await refine([seg], fake(seen), { ...o, system: "Prompt thử." }, () => {});
    await refine([seg], fake(seen), { ...o, system: "  " }, () => {});
    await refine([seg], fake(seen), o, () => {});
    expect(seen).toEqual(["Prompt thử.", REFINE_SYSTEM, REFINE_SYSTEM]);
  });
});

describe("sessionPrompt: the meeting's context", () => {
  const about = "Họp review project quý 1 cho khách hàng ABC";
  it("the context, then a few terms", () => {
    const r = sessionPrompt(cfg(), ["project", "SLA", "go live"], about);
    expect(r.prompt).toBe(`${about}. Bàn về SLA và go live.`);
    expect(r.used).toEqual(["project", "SLA", "go live"]);
  });

  it("no context (before the guess, or none picked): the glossary sentence", () => {
    const list = sessionPrompt(cfg(), ["project", "SLA"]).prompt;
    expect(list.startsWith("Cuộc họp về ")).toBe(true);
    expect(sessionPrompt(cfg(), ["project", "SLA"], "  ").prompt).toBe(list);
  });

  it("the benchmark text and --no-prompt still win", () => {
    expect(sessionPrompt(cfg({ promptText: "Họp." }), ["SLA"], about).prompt).toBe("Họp.");
    expect(sessionPrompt(cfg({ usePrompt: false }), ["SLA"], about).prompt).toBe("");
    expect(appPrompt(cfg(), ["SLA"], about).prompt).toBe(`${about}. Bàn về SLA.`);
  });
});

describe("sessionPrompt: heard terms (session.json heardTerms)", () => {
  it("open the topic prompt's terms; the meeting's others fill in after", () => {
    const r = sessionPrompt(defaultCfgForHeard(), ["project", "SLA", "go live"], "Cuộc họp tuần", ["go live", "SkyTalk"]);
    expect(r.prompt).toBe("Cuộc họp tuần. Bàn về go live, SkyTalk, project và SLA.");
  });
});

function defaultCfgForHeard() {
  const c = defaultConfig();
  c.paths.glossaryFiles = [path.join(import.meta.dirname, "../fixtures/glossary.json")];
  return c;
}
