/**
 * The pipeline's order (src/pipeline/runner.ts) with fake models: the ASR engine is stopped before the LLM is
 * loaded, every model is stopped when a stage fails, an LLM failure keeps the transcript, and each run is
 * a version of the note.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AsrEngine } from "../../src/core/asr.js";
import type { LLMProvider } from "../../src/core/llm.js";
import { defaultConfig, type Config } from "../../src/core/config.js";
import type { PipelineEvent } from "../../src/core/pipeline-events.js";
import { DEFAULT_DEPS, resummarizePipeline, runPipeline, type PipelineDeps, type RunInput } from "../../src/pipeline/runner.js";
import { shownTranscript, updateShown } from "../../src/domain/output/markdown.js";
import { readNoteJsonFile } from "../../src/core/schema/note.js";
import type { MeetingSpeaker, Segment } from "../../src/core/types.js";

let tmp: string;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pipeline-stages-"));
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

const SUMMARY = {
  title: "Họp thử project",
  todos: [{ owner: "Nam", task: "gửi báo cáo SLA", time: "00:00:01" }],
  sections: [{ heading: "Ngân sách", points: [{ text: "Chốt giữ budget", time: "00:00:01" }] }],
};

/** What the fake echo cancelling returns. */
const CLEAN = new Float32Array(16000 * 3);

function setup(
  o: {
    llm?: "local" | "api" | "none";
    llmLabel?: string;
    summaryFails?: boolean;
    loadFails?: boolean;
    asrFails?: boolean;
    /** Seconds of speech on the computer's side; 0 = nobody there, no segment either. */
    themSec?: number;
    /** The mic has the speakers in it; "fails" = cancelling throws. */
    echo?: boolean | "fails";
  } = {},
) {
  const order: string[] = [];
  /** Tracks whose voices were told apart, per run. */
  const split: string[][] = [];
  /** Tracks that kept what near-live transcribed. */
  const kept: string[] = [];
  const cfg: Config = defaultConfig();
  cfg.paths.outputDir = tmp;
  cfg.paths.glossaryFiles = [path.join(tmp, "glossary.json")];
  cfg.paths.lexiconFiles = [path.join(tmp, "lexicon.json")];
  cfg.dataset.enabled = false;
  const engine: AsrEngine = {
    label: "fake-asr",
    start: async () => void order.push("asr:start"),
    stop: async () => void order.push("asr:stop"),
    transcribe: async () => [],
  };
  const llm: LLMProvider = {
    name: "fake",
    label: o.llmLabel ?? "local:fake",
    stages: { refine: false },
    ...(o.llm === "api"
      ? {}
      : {
          start: async () => {
            order.push("llm:start");
            if (o.loadFails) throw new Error("out of RAM");
          },
          stop: async () => void order.push("llm:stop"),
        }),
    json: (async () => {
      order.push("llm:json");
      if (o.summaryFails) throw new Error("rate limited");
      return SUMMARY;
    }) as LLMProvider["json"],
    text: async () => {
      throw new Error("not used");
    },
  };
  const deps: PipelineDeps = {
    ...DEFAULT_DEPS,
    createAsrEngine: async () => engine,
    vadModel: () => "/vad.onnx",
    loadAudio: async () => ({ samples: new Float32Array(16000 * 3), sampleRate: 16000 }),
    cancelEcho: async (_c, mic, _them, opt) => {
      order.push("echo");
      if (o.echo === "fails") throw new Error("not downloaded");
      if (!o.echo) return null;
      opt?.onProgress?.(1, 1);
      return { pcm: { ...mic, samples: CLEAN }, sec: 60 };
    },
    transcribeTrack: async (track, pcm, asr, opts) => {
      order.push(`transcribe:${track}${pcm.samples === CLEAN ? ":clean" : ""}`);
      if (opts.covered) kept.push(track);
      if (o.asrFails) throw new Error("whisper crashed");
      // Like the real loop: the engine is asked only for speech outside what near-live covered.
      if (!opts.covered) await asr.transcribe(Buffer.alloc(0));
      const s: Segment = { id: `${track}-0`, track, start: 0.5, end: 2.5, text: "cái project này SLA đang trễ" };
      const speechSec = track === "them" ? (o.themSec ?? 20) : 20;
      return {
        track,
        segments: speechSec ? [s] : [],
        dropped: [],
        stats: { audioSec: 30, speechSec, chunks: 1, retries: 0, asrSec: 0.1 },
      };
    },
    identifySpeakers: async (_c, tracks, segments) => {
      order.push("speakers");
      split.push(tracks.map((t) => (t.pcm.samples === CLEAN ? `${t.track}:clean` : t.track)));
      const nam: MeetingSpeaker = {
        id: "S1",
        track: "them",
        label: "Người mới 1",
        name: "Nam",
        voiceId: "v1",
        similarity: 0.9,
        sec: 2,
        clip: null,
        centroid: [],
      };
      return { speakers: [nam], segments: segments.map((s) => ({ ...s, speaker: "S1" })) };
    },
    resolveLlm: () => (o.llm === "none" ? { kind: "none", reason: "no key" } : { kind: "local", label: llm.label, modelPath: "/m.gguf" }),
    createProvider: () => llm,
  };
  const events: PipelineEvent[] = [];
  const logs: string[] = [];
  const input: RunInput = {
    tracks: [{ track: "them", file: path.join(tmp, "them.opus") }],
    terms: ["project", "SLA"],
    out: path.join(tmp, "m.md"),
  };
  const run = (extra: Partial<RunInput> = {}) =>
    runPipeline(
      cfg,
      { ...input, ...extra },
      (m) => logs.push(m),
      (e) => events.push(e),
      deps,
    );
  const resummarize = () =>
    resummarizePipeline(
      cfg,
      input,
      shownTranscript(readNoteJsonFile(path.join(tmp, "m.note.json"))),
      (m) => logs.push(m),
      (e) => events.push(e),
      deps,
    );
  return { run, resummarize, order, split, kept, events, logs, cfg };
}

describe("runPipeline stage order", () => {
  it("ASR engine stopped before the LLM loads; LLM unloaded at the end; note written", async () => {
    const { run, order, events } = setup();
    const r = await run();
    expect(order).toEqual(["asr:start", "transcribe:them", "asr:stop", "speakers", "llm:start", "llm:json", "llm:stop"]);
    expect(events.map((e) => e.t)).toEqual(["asr", "speakers", "lexicon", "llm-load", "summary", "note"]);
    expect(r).toMatchObject({ note: path.join(tmp, "m.md"), autoTitle: "Họp thử project", corrections: { layer3: 0, layer4: 0 } });
    const note = readNoteJsonFile(path.join(tmp, "m.note.json"));
    expect(note).toMatchObject({ title: "Họp thử project", llmModel: "local:fake", layers: { refine: false, summary: true } });
    expect(note.segments[0]).toMatchObject({ speaker: "S1", text: "cái project này SLA đang trễ" });
    expect(fs.readFileSync(path.join(tmp, "m.md"), "utf8")).toContain("(Nam) gửi báo cáo SLA");
    expect(JSON.parse(fs.readFileSync(path.join(tmp, "m.run.json"), "utf8")).timings).toHaveProperty("asr_them");
  });

  it("near-live covered everything: the engine is never loaded", async () => {
    const { run, order } = setup({ llm: "none" });
    const live = {
      segments: [{ id: "L0", track: "them" as const, start: 0, end: 1, text: "đã có" }],
      covered: [[0, 3]] as [number, number][],
    };
    await run({ live: { them: live as never } });
    expect(order).toEqual(["transcribe:them", "asr:stop", "speakers"]);
    const note = readNoteJsonFile(path.join(tmp, "m.note.json"));
    expect(note.segments.map((x) => x.text)).toEqual(["đã có", "cái project này SLA đang trễ"]);
  });

  it("an ASR failure still stops the engine and never touches the LLM", async () => {
    const { run, order } = setup({ asrFails: true });
    await expect(run()).rejects.toThrow(/whisper crashed/);
    expect(order).toEqual(["asr:start", "transcribe:them", "asr:stop"]);
    expect(fs.existsSync(path.join(tmp, "m.md"))).toBe(false);
  });
});

describe("several people on one mic", () => {
  const tracks: RunInput["tracks"] = [
    { track: "me", file: "/me.opus" },
    { track: "them", file: "/them.opus" },
  ];
  const warned = () => readNoteJsonFile(path.join(tmp, "m.note.json")).warnings.some((w) => /headphones/.test(w));

  it("a meeting in one room (nobody on the computer's side): the mic is split, no word about headphones", async () => {
    const { run, split } = setup({ themSec: 0 });
    await run({ tracks });
    expect(split).toEqual([["me", "them"]]);
    expect(warned()).toBe(false);
  });

  it("in a call the mic is the user, unless they say it is shared", async () => {
    const { run, split } = setup({ echo: "fails" });
    await run({ tracks });
    await run({ tracks, sharedMic: true });
    expect(split).toEqual([["them"], ["me", "them"]]);
    expect(warned()).toBe(true);
  });

  it("the user's no counts in a room too; so does voice identification turned off", async () => {
    const { run, split, cfg } = setup({ themSec: 0 });
    await run({ tracks, sharedMic: false });
    expect(split).toEqual([["them"]]);
    cfg.speakers.enabled = false;
    await run({ tracks, sharedMic: true });
    expect(split).toHaveLength(1);
  });
});

describe("a voice without a name", () => {
  it("is called in the language of the notes, and again when they are summarized in the other one", async () => {
    const { run, resummarize, cfg } = setup();
    const label = () => readNoteJsonFile(path.join(tmp, "m.note.json")).speakers?.[0]?.label;
    cfg.llm.summaryLanguage = "en";
    await run();
    expect(label()).toBe("Speaker 1");
    cfg.llm.summaryLanguage = "vi";
    await resummarize();
    expect(label()).toBe("Người mới 1");
  });
});

describe("where the note goes when no path is given", () => {
  it("two runs in the same minute: two notes, the first one untouched", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-30T23:36:05") });
    try {
      const { run, cfg } = setup();
      cfg.dataset.enabled = true;
      cfg.dataset.copyAudio = false;
      cfg.paths.datasetDir = path.join(tmp, "dataset");
      const a = await run({ out: undefined, title: "Cuộc họp A" });
      const before = fs.readFileSync(a.note, "utf8");
      vi.setSystemTime(new Date("2026-12-30T23:36:40"));
      const b = await run({ out: undefined, title: "Cuộc họp B" });
      expect(b.dataset).toBe(`${a.dataset}-2`);
      expect([a.note, b.note].map((f) => path.basename(f))).toEqual(["2026-12-30-2336-them.md", "2026-12-30-2336-them-2.md"]);
      expect(fs.readFileSync(a.note, "utf8")).toBe(before);
      expect(readNoteJsonFile(b.note.replace(/\.md$/, ".note.json"))).toMatchObject({ title: "Cuộc họp B", summaries: [{}] });
    } finally {
      vi.useRealTimers();
    }
  });

  it("two runs at the same time: two notes", async () => {
    const [a, b] = await Promise.all(["A", "B"].map((title) => setup().run({ out: undefined, title })));
    expect(a!.note).not.toBe(b!.note);
    expect([a!, b!].map((r) => readNoteJsonFile(r.note.replace(/\.md$/, ".note.json")).title)).toEqual(["A", "B"]);
  });

  it("a failed run leaves nothing in the notes folder", async () => {
    await expect(setup({ asrFails: true }).run({ out: undefined })).rejects.toThrow(/whisper crashed/);
    expect(fs.readdirSync(tmp).filter((f) => f.endsWith(".run.json") || f.endsWith(".md"))).toEqual([]);
  });
});

describe("a summary the user edited", () => {
  it("summarizing again with the same model keeps it beside the new one, and says so", async () => {
    const { run, resummarize } = setup();
    await run();
    const file = path.join(tmp, "m.note.json");
    const note = readNoteJsonFile(file);
    updateShown(note, { summary: "## Việc cần làm\n- [ ] của tôi", edited: true });
    fs.writeFileSync(file, JSON.stringify(note));
    await resummarize();
    await resummarize(); // the unedited one is replaced as before
    const after = readNoteJsonFile(file);
    expect(after.summaries.map((v) => [!!v.edited, v.summary?.includes("của tôi")])).toEqual([
      [true, true],
      [false, false],
    ]);
    expect(after.activeSummary).toBe(1);
    expect(after.warnings.join(" ")).toMatch(/you edited is still there/);
  });
});

describe("the LLM never costs the transcript", () => {
  it("no LLM: transcript note with the reason", async () => {
    const { run, order } = setup({ llm: "none" });
    await run();
    expect(order).not.toContain("llm:start");
    const note = readNoteJsonFile(path.join(tmp, "m.note.json"));
    expect(note.summary).toBeNull();
    expect(note.warnings.join(" ")).toMatch(/No LLM.*no key/);
    expect(note.segments).toHaveLength(1);
  });

  it("a local model that fails to load: warning, transcript kept", async () => {
    const { run } = setup({ loadFails: true });
    await run();
    const note = readNoteJsonFile(path.join(tmp, "m.note.json"));
    expect(note.warnings.join(" ")).toMatch(/Could not load the local LLM: out of RAM/);
    expect(note).toMatchObject({ summary: null, layers: { summary: false } });
    expect(note.llmModel ?? null).toBeNull(); // the model that failed to load is not credited
  });

  it("a summary failure: warning, model still unloaded, transcript kept", async () => {
    const { run, order } = setup({ summaryFails: true });
    await run();
    expect(order.at(-1)).toBe("llm:stop");
    const note = readNoteJsonFile(path.join(tmp, "m.note.json"));
    expect(note.warnings.join(" ")).toMatch(/Could not create the summary: rate limited/);
    expect(note.segments).toHaveLength(1);
  });

  it("an API provider (nothing to load) runs the same stages without start/stop", async () => {
    const { run, order } = setup({ llm: "api" });
    await run();
    expect(order).toEqual(["asr:start", "transcribe:them", "asr:stop", "speakers", "llm:json"]);
  });
});

describe("note versions across runs", () => {
  it("another model adds a version; a run without summary keeps the earlier title", async () => {
    await setup({ llmLabel: "local:a" }).run();
    await setup({ llmLabel: "local:b" }).run();
    let note = readNoteJsonFile(path.join(tmp, "m.note.json"));
    expect(note.summaries!.map((v) => v.llmModel)).toEqual(["local:a", "local:b"]);
    await setup({ llm: "none" }).run();
    note = readNoteJsonFile(path.join(tmp, "m.note.json"));
    expect(note.title).toBe("Họp thử project");
    expect(note.warnings.join(" ")).toMatch(/did not produce a summary/);
  });
});

describe("summary only (Tóm tắt lại)", () => {
  it("no ASR, no speakers: the transcript of the version shown becomes a new version with the new summary", async () => {
    await setup({ llmLabel: "local:a" }).run();
    const first = readNoteJsonFile(path.join(tmp, "m.note.json"));
    const clips = path.join(tmp, "m.voices", first.summaries![0]!.clips!);
    fs.mkdirSync(clips, { recursive: true });
    fs.writeFileSync(path.join(clips, "S1.wav"), "");

    const b = setup({ llmLabel: "local:b" });
    await b.resummarize();
    expect(b.order).toEqual(["llm:start", "llm:json", "llm:stop"]);
    let note = readNoteJsonFile(path.join(tmp, "m.note.json"));
    expect(note.summaries!.map((v) => v.llmModel)).toEqual(["local:a", "local:b"]);
    expect(note.segments).toEqual(first.segments);
    expect(note.speakers).toEqual(first.speakers);
    expect(note.asrModel).toBe(first.asrModel);
    expect(note.summaries![1]!.clips).toBe(first.summaries![0]!.clips);

    // Same model again: its version is replaced, the voice samples both shared stay.
    await setup({ llmLabel: "local:a" }).resummarize();
    note = readNoteJsonFile(path.join(tmp, "m.note.json"));
    expect(note.summaries!.map((v) => v.llmModel)).toEqual(["local:b", "local:a"]);
    expect(fs.existsSync(path.join(clips, "S1.wav"))).toBe(true);
  });

  it("an LLM failure keeps the transcript and the earlier summary", async () => {
    await setup({ llmLabel: "local:a" }).run();
    await setup({ llmLabel: "local:b", summaryFails: true }).resummarize();
    const note = readNoteJsonFile(path.join(tmp, "m.note.json"));
    expect(note.summaries!.map((v) => v.llmModel)).toEqual(["local:a", "local:b"]);
    expect(note.summaries![0]!.summary).not.toBeNull();
    expect(note.segments[0]).toMatchObject({ text: "cái project này SLA đang trễ" });
  });
});

describe("the speakers in the mic (no headphones)", () => {
  const both = () => ["me", "them"].map((track) => ({ track: track as "me" | "them", file: path.join(tmp, `${track}.opus`) }));
  const live = (): RunInput["live"] => {
    const one = { segments: [], covered: [{ start: 0, end: 30 }], redo: [], stale: 0 };
    return { me: one, them: one };
  };
  const note = () => readNoteJsonFile(path.join(tmp, "m.note.json"));

  it("are taken out before the engine starts; the mic is transcribed again, the other side keeps near-live", async () => {
    const s = setup({ llm: "none", echo: true });
    await s.run({ tracks: both(), live: live() });
    expect(s.order.slice(0, 4)).toEqual(["echo", "transcribe:me:clean", "asr:start", "transcribe:them"]);
    expect(s.kept).toEqual(["them"]);
    expect(s.events.map((e) => e.t).slice(0, 3)).toEqual(["echo", "echo", "asr"]);
    expect(note().layers.echo).toBe("removed");
    expect(note().warnings.join()).toContain("was removed");
  });

  it("none found: near-live is kept for both, and the note says nothing about headphones", async () => {
    const s = setup({ llm: "none" });
    await s.run({ tracks: both(), live: live() });
    expect(s.order.slice(0, 3)).toEqual(["echo", "transcribe:me", "transcribe:them"]);
    expect(s.kept).toEqual(["me", "them"]);
    expect(note().layers.echo).toBe("none");
    expect(note().warnings.join()).not.toMatch(/headphones/);
  });

  it("a failure is not fatal: the mic as recorded, with the headphones warning", async () => {
    const s = setup({ llm: "none", echo: "fails" });
    await s.run({ tracks: both(), live: live() });
    expect(s.kept).toEqual(["me", "them"]);
    expect(note().layers.echo).toBeUndefined();
    expect(note().warnings.join()).toMatch(/Without headphones/);
    expect(s.logs.join("\n")).toContain("echo failed: not downloaded");
  });

  it("voices on a shared mic are told apart on the cleaned mic", async () => {
    const s = setup({ llm: "none", echo: true });
    await s.run({ tracks: both(), sharedMic: true });
    expect(s.split).toEqual([["me:clean", "them"]]);
  });

  it("is not looked for in one file, nor when turned off", async () => {
    const s = setup({ llm: "none", echo: true });
    await s.run();
    s.cfg.echo.enabled = false;
    await s.run({ tracks: both() });
    expect(s.order).not.toContain("echo");
  });

  it("summarized again, the note still knows", async () => {
    const s = setup({ echo: true });
    await s.run({ tracks: both() });
    await s.resummarize();
    expect(note().layers.echo).toBe("removed");
  });
});
