/**
 * The progress channel between `cli run` and the app (src/core/pipeline-events.ts) and what the app shows
 * for each event (src/app/stage.ts). Replaces matching the CLI's human log with regexes.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { APP } from "../../src/core/app.js";
import {
  EVENTS_FD_VAR,
  PIPELINE_EVENTS_VERSION,
  emitterFromEnv,
  eventLineReader,
  noEmit,
  parsePipelineEvent,
  type PipelineEvent,
} from "../../src/core/pipeline-events.js";
import { applyStep, finishSteps, stageLabel, stagePhase, stepOf } from "../../src/app/stage.js";
import type { ProcessingStep } from "../../src/core/data.js";
import { refine } from "../../src/domain/lang/refine.js";
import type { LLMProvider } from "../../src/core/llm.js";
import { summarize } from "../../src/domain/summarize/summarize.js";

const VAR = `${APP.envPrefix}_${EVENTS_FD_VAR}`;

describe("parsePipelineEvent", () => {
  it("reads known events and ignores anything else", () => {
    expect(parsePipelineEvent('{"t":"transcribe","track":"me","done":2,"total":9}')).toEqual({
      t: "transcribe",
      track: "me",
      done: 2,
      total: 9,
    });
    expect(parsePipelineEvent('  {"t":"lexicon"}  ')).toEqual({ t: "lexicon" });
    expect(parsePipelineEvent("")).toBeNull();
    expect(parsePipelineEvent("[12:00:00] asr: whisper")).toBeNull();
    expect(parsePipelineEvent("{not json")).toBeNull();
    // A newer CLI may send kinds this app does not know: ignored, not an error.
    expect(parsePipelineEvent('{"t":"something-new","x":1}')).toBeNull();
    expect(parsePipelineEvent('{"x":1}')).toBeNull();
  });
});

describe("eventLineReader", () => {
  it("joins lines split across chunks, including a UTF-8 character cut in two", () => {
    const got: PipelineEvent[] = [];
    const feed = eventLineReader((e) => got.push(e));
    const bytes = Buffer.from('{"t":"asr","cloud":true,"name":"Máy chủ"}\n{"t":"speakers"}\n', "utf8");
    const cut = bytes.indexOf(Buffer.from("á", "utf8")) + 1; // inside "á"
    feed(bytes.subarray(0, cut));
    expect(got).toEqual([]);
    feed(bytes.subarray(cut, cut + 20));
    feed(bytes.subarray(cut + 20));
    expect(got).toEqual([{ t: "asr", cloud: true, name: "Máy chủ" }, { t: "speakers" }]);
  });
});

describe("emitterFromEnv", () => {
  const saved = process.env[VAR];
  afterEach(() => {
    if (saved === undefined) delete process.env[VAR];
    else process.env[VAR] = saved;
  });

  it("without the variable writes nothing (terminal runs and gomnote-lab are unchanged)", () => {
    delete process.env[VAR];
    expect(emitterFromEnv()).toBe(noEmit);
    // stdin/stdout/stderr are never the events channel: stdout is the human log.
    for (const bad of ["1", "2", "x", ""]) {
      process.env[VAR] = bad;
      expect(emitterFromEnv(), bad).toBe(noEmit);
    }
  });

  it("writes hello then one JSON line per event to the fd; a closed fd stops writing without throwing", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ev-"));
    const file = path.join(dir, "ev.jsonl");
    const fd = fs.openSync(file, "w");
    process.env[VAR] = String(fd);
    const emit = emitterFromEnv();
    emit({ t: "transcribe", track: "them", done: 0, total: 3 });
    emit({ t: "summary", step: "part", done: 1, total: 2 });
    fs.closeSync(fd);
    expect(() => emit({ t: "lexicon" })).not.toThrow();
    const lines = fs.readFileSync(file, "utf8").trim().split("\n").map(parsePipelineEvent);
    expect(lines).toEqual([
      { t: "hello", v: PIPELINE_EVENTS_VERSION },
      { t: "transcribe", track: "them", done: 0, total: 3 },
      { t: "summary", step: "part", done: 1, total: 2 },
    ]);
  });
});

describe("stageLabel", () => {
  it("gives a line for every progress event, none for hello", () => {
    expect(stageLabel({ t: "hello", v: 1 })).toBeNull();
    expect(stageLabel({ t: "asr", cloud: true, name: "Soniox" })).toBe("Connecting to Soniox…");
    expect(stageLabel({ t: "asr", cloud: false, name: "Whisper large-v3" })).toBe("Loading the speech recognition model…");
    expect(stageLabel({ t: "transcribe", track: "me", done: 3, total: 10 })).toBe("Transcribing Me · 3/10");
    expect(stageLabel({ t: "refine", done: 40, total: 120 })).toBe("Proofreading terms · 40/120 passages");
    expect(stageLabel({ t: "summary", step: "part", done: 1, total: 3 })).toBe("Writing the summary · part 1/3");
    for (const e of [
      { t: "speakers" },
      { t: "lexicon" },
      { t: "llm-load" },
      { t: "note" },
      ...(["generate", "outline", "from-outline", "combine", "missing-topic"] as const).map((step) => ({ t: "summary", step })),
    ] as PipelineEvent[]) {
      expect(stageLabel(e), JSON.stringify(e)).toBeTruthy();
    }
  });
});

describe("steps", () => {
  it("turns events into a checklist: progress updates the step, the next step ends it, the run ends the last", () => {
    const steps: ProcessingStep[] = [];
    const ev: [PipelineEvent, number][] = [
      [{ t: "hello", v: 1 }, 0],
      [{ t: "asr", cloud: false, name: "Whisper large-v3" }, 1000],
      [{ t: "transcribe", track: "me", done: 0, total: 4 }, 3000],
      [{ t: "transcribe", track: "me", done: 4, total: 4 }, 9000],
      [{ t: "transcribe", track: "them", done: 2, total: 6 }, 9500],
      [{ t: "summary", step: "outline" }, 20_000],
      [{ t: "summary", step: "generate" }, 25_000],
    ];
    for (const [e, at] of ev) applyStep(steps, e, at);
    expect(steps.map((s) => [s.key, s.state, s.detail, s.startedAt, s.endedAt])).toEqual([
      ["asr", "done", "Whisper large-v3", 1000, 3000],
      ["transcribe-me", "done", "4/4 chunks", 3000, 9500],
      ["transcribe-them", "done", "2/6 chunks", 9500, 20_000],
      ["summary", "running", "outlining", 20_000, undefined],
    ]);
    finishSteps(steps, false, 30_000);
    expect(steps.at(-1)).toMatchObject({ state: "failed", endedAt: 30_000 });
  });

  it("gives every progress event a step title", () => {
    expect(stepOf({ t: "hello", v: 1 })).toBeNull();
    for (const e of [
      { t: "speakers" },
      { t: "lexicon" },
      { t: "llm-load" },
      { t: "refine", done: 1, total: 3 },
      { t: "note" },
    ] as PipelineEvent[]) {
      expect(stepOf(e)?.title, JSON.stringify(e)).toBeTruthy();
    }
  });
});

describe("stagePhase", () => {
  it("names the model each step runs on, so the UI does not say Whisper while the LLM summarizes", () => {
    expect(stagePhase({ t: "hello", v: 1 })).toBeNull();
    expect(stagePhase({ t: "asr", cloud: false, name: "Whisper" })).toBe("asr");
    expect(stagePhase({ t: "transcribe", track: "them", done: 1, total: 4 })).toBe("asr");
    expect(stagePhase({ t: "speakers" })).toBe("speakers");
    expect(stagePhase({ t: "lexicon" })).toBe("lexicon");
    expect(stagePhase({ t: "refine", done: 1, total: 2 })).toBe("llm");
    expect(stagePhase({ t: "llm-load" })).toBe("llm");
    expect(stagePhase({ t: "summary", step: "outline" })).toBe("llm");
  });
});

describe("progress callbacks", () => {
  const seg = (i: number) => ({ id: String(i), track: "them" as const, start: i * 5, end: i * 5 + 5, text: `đoạn ${i}` });

  it("refine reports segments done after each window", async () => {
    const p: LLMProvider = {
      name: "fake",
      label: "fake",
      json: async () => ({ segments: [] }) as never,
      text: async () => "",
    };
    const seen: [number, number][] = [];
    const segs = [0, 1, 2, 3, 4].map(seg);
    await refine(segs, p, { window: 2, context: 0, effort: "low", sessionTerms: [], onProgress: (d, t) => seen.push([d, t]) }, () => {});
    expect(seen).toEqual([
      [2, 5],
      [4, 5],
      [5, 5],
    ]);
  });

  it("summarize reports its passes (local outline: outline, then writing from it)", async () => {
    const p: LLMProvider = {
      name: "local",
      label: "fake",
      maxInputTokens: 100_000,
      countTokens: async (t) => Math.ceil(t.length / 4),
      json: (async () => ({ title: "A", todos: [], sections: [] })) as LLMProvider["json"],
      text: async () => "- [00:00:00–00:00:05] A — b",
    };
    const steps: string[] = [];
    await summarize([seg(0)], p, "high", () => {}, { outline: true, onStep: (s) => steps.push(s) });
    expect(steps).toEqual(["outline", "from-outline"]);
  });
});
