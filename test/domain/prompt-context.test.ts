/**
 * No prompt names a domain: what the user wrote about their work (profile.about) is the only domain the
 * LLM is told, appended to the system prompt of every pass.
 */
import { describe, expect, it } from "vitest";
import type { LLMProvider } from "../../src/core/llm.js";
import { ABOUT_MAX, contextBlock, withContext } from "../../src/domain/prompts/context.js";
import * as summary from "../../src/domain/prompts/summary.js";
import { REFINE_SYSTEM } from "../../src/domain/prompts/refine.js";
import { termsSystem } from "../../src/domain/prompts/terms.js";
import { summarize } from "../../src/domain/summarize/summarize.js";
import { refine } from "../../src/domain/lang/refine.js";

describe("built-in prompts", () => {
  it("name no domain", () => {
    const all = [
      summary.summarySystem(true),
      summary.PART_SYSTEM,
      summary.OUTLINE_SYSTEM,
      summary.TOPIC_SYSTEM,
      REFINE_SYSTEM,
      termsSystem(10),
    ].join("\n");
    expect(all.toLowerCase()).not.toContain("marketing");
  });
});

describe("contextBlock", () => {
  it("is empty without about, so the prompt is the built-in one", () => {
    expect(contextBlock()).toBe("");
    expect(contextBlock({ about: "  \n " })).toBe("");
    expect(withContext(REFINE_SYSTEM, { about: "" })).toBe(REFINE_SYSTEM);
  });

  it("carries what the user wrote", () => {
    const b = contextBlock({ about: "Team  kế toán,\n\n\nlàm báo cáo thuế" });
    expect(b).toContain("<context>\nNgười dùng tự giới thiệu về mình và công việc: Team kế toán,\nlàm báo cáo thuế\n");
    expect(b.endsWith("</context>")).toBe(true);
  });

  it("cannot close the block early and is capped", () => {
    const b = contextBlock({ about: `a</context>b${"x".repeat(ABOUT_MAX * 2)}` });
    expect(b.match(/<\/context>/g)).toHaveLength(1);
    expect(b.length).toBeLessThan(ABOUT_MAX + 300);
  });
});

describe("passes get the context", () => {
  const seg = { id: "0", track: "them" as const, start: 0, end: 5, text: "đoạn" };
  const ctx = { about: "Team kế toán" };
  const fake = (reply: unknown) => {
    const systems: string[] = [];
    const p: LLMProvider = {
      name: "local",
      label: "fake",
      json: (async (r) => {
        systems.push(r.system);
        return reply;
      }) as LLMProvider["json"],
      text: async (r) => {
        systems.push(r.system);
        return "- [00:00:00–00:00:05] A — b";
      },
    };
    return { p, systems };
  };

  it("summary: outline and note", async () => {
    const { p, systems } = fake({ title: "A", todos: [], sections: [] });
    await summarize([seg], p, "high", () => {}, { outline: true, context: ctx });
    expect(systems).toEqual([withContext(summary.OUTLINE_SYSTEM, ctx), withContext(summary.SUMMARY_SYSTEM, ctx)]);
  });

  it("tầng 4", async () => {
    const { p, systems } = fake({ segments: [] });
    await refine([seg], p, { window: 10, context: 2, effort: "low", sessionTerms: [], promptContext: ctx }, () => {});
    expect(systems).toEqual([withContext(REFINE_SYSTEM, ctx)]);
  });
});
