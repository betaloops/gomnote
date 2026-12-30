/**
 * Summary only, from a transcript that exists (CLI `summarize`, used by gomnote-lab): the LLM phase of a run with
 * only its summary stage, the transcript file it reads, and the custom system prompt (llm.summarySystem).
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { LLMProvider } from "../../src/core/llm.js";
import { defaultConfig, type Config } from "../../src/core/config.js";
import type { PipelineEvent } from "../../src/core/pipeline-events.js";
import { DEFAULT_DEPS, appPrompt, summarizeTranscript, transcriptInput, type PipelineDeps } from "../../src/pipeline/runner.js";
import { SUMMARY_SYSTEM, summarySystem } from "../../src/domain/summarize/summarize.js";
import type { Segment } from "../../src/core/types.js";
import { summaryTrace } from "../../src/pipeline/summary-trace.js";

let tmp: string;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "summarize-only-"));
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

const SUMMARY = {
  title: "Họp thử project",
  todos: [{ owner: "Nam", task: "gửi báo cáo SLA", time: "00:00:01" }],
  sections: [{ heading: "Ngân sách", points: [{ text: "Chốt giữ budget", time: "00:00:01" }] }],
};

function setup(o: { fail?: boolean; none?: boolean } = {}) {
  const order: string[] = [];
  const systems: string[] = [];
  const users: string[] = [];
  const cfg: Config = defaultConfig();
  cfg.paths.outputDir = tmp;
  cfg.paths.glossaryFiles = [path.join(tmp, "glossary.json")];
  // On in the config: summarizeTranscript must still not run tầng 4 or write a dataset.
  cfg.layers.refine = true;
  cfg.dataset.enabled = true;
  cfg.paths.datasetDir = path.join(tmp, "dataset");
  const llm: LLMProvider = {
    name: "fake",
    label: "local:fake",
    start: async () => void order.push("llm:start"),
    stop: async () => void order.push("llm:stop"),
    json: (async (req) => {
      order.push("llm:json");
      systems.push(req.system);
      users.push(req.user);
      if (o.fail) throw new Error("rate limited");
      return SUMMARY;
    }) as LLMProvider["json"],
    text: async () => {
      throw new Error("not used");
    },
  };
  const deps: PipelineDeps = {
    ...DEFAULT_DEPS,
    resolveLlm: () => (o.none ? { kind: "none", reason: "no key" } : { kind: "local", label: llm.label, modelPath: "/m.gguf" }),
    createProvider: () => llm,
  };
  return { cfg, deps, order, systems, users };
}

const segs: Segment[] = [
  { id: "a", track: "them", start: 1.2, end: 3, text: "cái project này SLA đang trễ", speaker: "S1" },
  { id: "b", track: "me", start: 4, end: 6, text: "ok giữ budget" },
];
const speakers = [
  {
    id: "S1",
    track: "them" as const,
    label: "Người mới 1",
    name: "Nam",
    voiceId: null,
    similarity: null,
    sec: 2,
    clip: null,
    centroid: [],
  },
];

describe("summarizeTranscript", () => {
  it("loads the LLM, writes only the summary, unloads it; nothing written to disk", async () => {
    const { cfg, deps, order, users } = setup();
    const events: PipelineEvent[] = [];
    const r = await summarizeTranscript(
      cfg,
      { segments: segs, speakers },
      () => {},
      (e) => events.push(e),
      deps,
    );
    expect(order).toEqual(["llm:start", "llm:json", "llm:stop"]);
    expect(r).toMatchObject({ title: "Họp thử project", llmLabel: "local:fake", warnings: [] });
    expect(r.markdown).toBe("## Việc cần làm\n- [ ] (Nam) gửi báo cáo SLA [00:00:01]\n\n## Ngân sách\n- Chốt giữ budget [00:00:01]");
    expect(r.note).toMatchObject({ todos: [{ owner: "Nam", text: "gửi báo cáo SLA", t: 1 }] });
    expect(r.timings).toHaveProperty("summary");
    expect(events.map((e) => e.t)).toEqual(["llm-load", "summary"]);
    // The transcript reaches the model as a run's does: time, speaker name, text.
    expect(users[0]).toContain("[00:00:01] Nam: cái project này SLA đang trễ");
    expect(users[0]).toContain("[00:00:04] Tôi: ok giữ budget");
    expect(fs.readdirSync(tmp)).toEqual([]);
  });

  it("user notes go to the writing pass with the notes rule", async () => {
    const { cfg, deps, systems, users } = setup();
    await summarizeTranscript(cfg, { segments: segs, userNotes: "nhớ hỏi SLA" }, () => {}, undefined, deps);
    expect(users[0]).toContain("<my_notes>\nnhớ hỏi SLA\n</my_notes>");
    expect(systems[0]).toContain("<my_notes>");
  });

  it("llm.summarySystem replaces the built-in prompt; empty keeps it", async () => {
    const a = setup();
    a.cfg.llm.summarySystem = "  Viết biên bản thật ngắn. ";
    await summarizeTranscript(a.cfg, { segments: segs }, () => {}, undefined, a.deps);
    expect(a.systems).toEqual(["Viết biên bản thật ngắn."]);
    const b = setup();
    await summarizeTranscript(b.cfg, { segments: segs }, () => {}, undefined, b.deps);
    expect(b.systems).toEqual([SUMMARY_SYSTEM]);
  });

  it("a failing or missing LLM gives no summary and a warning, never a throw", async () => {
    const f = setup({ fail: true });
    const r = await summarizeTranscript(f.cfg, { segments: segs }, () => {}, undefined, f.deps);
    expect(r.markdown).toBeNull();
    expect(r.warnings.join(" ")).toContain("rate limited");
    expect(f.order).toEqual(["llm:start", "llm:json", "llm:stop"]);
    const n = setup({ none: true });
    const r2 = await summarizeTranscript(n.cfg, { segments: segs }, () => {}, undefined, n.deps);
    expect(r2.markdown).toBeNull();
    expect(r2.warnings.length).toBe(1);
  });
});

describe("summarySystem with a custom prompt", () => {
  it("custom first, then the notes rule when there are notes", () => {
    expect(summarySystem(false, "X")).toBe("X");
    const both = summarySystem(true, "X");
    expect(both.startsWith("X\n\n")).toBe(true);
    expect(both).toContain("<my_notes>");
    expect(summarySystem(false, "   ")).toBe(SUMMARY_SYSTEM);
  });

  it("gomnote prompt --json gives the summary prompt in use", () => {
    const c = defaultConfig();
    expect(appPrompt(c, []).summarySystem).toBe(SUMMARY_SYSTEM);
    expect(appPrompt({ ...c, llm: { ...c.llm, summarySystem: " Ngắn. " } }, []).summarySystem).toBe("Ngắn.");
  });
});

describe("transcriptInput", () => {
  it("reads a note.json: segments (sorted) and speakers", () => {
    const note = { version: 1, title: "x", segments: [segs[1], segs[0]], speakers: [{ ...speakers[0], centroid: [0.1, 0.2] }] };
    const r = transcriptInput(note);
    expect(r.segments.map((s) => s.id)).toEqual(["a", "b"]);
    expect(r.speakers?.[0]).toMatchObject({ id: "S1", name: "Nam", label: "Người mới 1", centroid: [] });
  });

  it("reads a bare array; track defaults to mixed, id to the index", () => {
    const r = transcriptInput([{ start: 0, end: 1, text: "chào" }]);
    expect(r.segments).toEqual([{ id: "s0", track: "mixed", start: 0, end: 1, text: "chào" }]);
    expect(r.speakers).toBeUndefined();
  });

  it("refuses what is not a transcript", () => {
    expect(() => transcriptInput({ foo: 1 })).toThrow(/segments/);
    expect(() => transcriptInput([{ start: "0", end: 1, text: "x" }])).toThrow(/segment 0/);
  });
});

describe("summary plan log and call trace (gomnote summarize --trace)", () => {
  it("logs the plan: one call without a context limit, parts when the transcript does not fit", async () => {
    const a = setup();
    const logs: string[] = [];
    await summarizeTranscript(a.cfg, { segments: segs }, (m) => logs.push(m), undefined, a.deps);
    expect(logs).toContain("summary: plan one (no context limit)");

    const b = setup();
    const count = async (t: string) => Math.ceil(t.length / 4);
    const big = b.deps.createProvider;
    const sys = await count(SUMMARY_SYSTEM);
    b.deps.createProvider = (...x) => Object.assign(big(...x)!, { maxInputTokens: sys + 256 + 30, countTokens: count });
    const many: Segment[] = Array.from({ length: 12 }, (_, i) => ({
      id: `s${i}`,
      track: "me",
      start: i * 10,
      end: i * 10 + 5,
      text: `câu số ${i} nói về ngân sách dự án`,
    }));
    const logs2: string[] = [];
    await summarizeTranscript(b.cfg, { segments: many }, (m) => logs2.push(m), undefined, b.deps);
    const plan = logs2.find((l) => l.startsWith("summary: plan"));
    expect(plan).toMatch(/^summary: plan parts=\d+ \(transcript \d+ tokens, budget 30\)$/);
  });

  it("records each call with its pass, size and, with texts, prompt and reply", async () => {
    const a = setup();
    let t = 0;
    const trace = summaryTrace(a.deps, { texts: true, now: () => (t += 1000) });
    await summarizeTranscript(a.cfg, { segments: segs }, () => {}, trace.emit, trace.deps);
    const r = trace.finish(10);
    expect(r.steps.map((s) => s.step)).toEqual(["generate"]);
    expect(r.calls).toHaveLength(1);
    expect(r.calls[0]).toMatchObject({ step: "generate", sec: 1, system: SUMMARY_SYSTEM, output: JSON.stringify(SUMMARY) });
    expect(r.calls[0]!.user).toContain("[00:00:01]");
    const b = setup();
    const plain = summaryTrace(b.deps);
    await summarizeTranscript(b.cfg, { segments: segs }, () => {}, plain.emit, plain.deps);
    expect(plain.finish(1).calls[0]).not.toHaveProperty("system");
  });

  it("adds up what the service counted over the requests of a call", async () => {
    const a = setup();
    const create = a.deps.createProvider;
    a.deps.createProvider = (...x) => {
      const llm = create(...x)!;
      const json = llm.json;
      llm.json = (async (req) => {
        llm.onUsage?.({ inTokens: 100, outTokens: 32000, cost: 0.02, by: "X" });
        llm.onUsage?.({ inTokens: 100, outTokens: 50, cost: 0.01, by: "Y" });
        return json(req);
      }) as LLMProvider["json"];
      return llm;
    };
    const trace = summaryTrace(a.deps);
    await summarizeTranscript(a.cfg, { segments: segs }, () => {}, trace.emit, trace.deps);
    expect(trace.finish(1).calls[0]).toMatchObject({ inTokens: 200, outTokens: 32050, requests: 2, cost: 0.03, by: ["X", "Y"] });
  });
});
