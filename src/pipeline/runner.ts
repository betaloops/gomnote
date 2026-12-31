/**
 * Step-1 pipeline: audio file(s) → .md. The order of the stages is here, and only here:
 *
 *   echo        the speakers' sound taken out of the mic (no headphones)            pipeline/stages/echo.ts
 *   prompt      [1] tầng 1: prompt sentence from the meeting's terms                pipeline/stages/prompt.ts
 *   ASR phase   [2] decode → Silero VAD → chunks (25–30 s) → ASR (language=vi)      pipeline/stages/asr.ts
 *               ── engine stopped in `finally` (whisper frees ~3.9 GB) ──
 *   speakers    CAM++ voices on multi-speaker tracks (a shared mic too)             pipeline/stages/text.ts
 *   lexicon     [3] tầng 3: deterministic corrections                               pipeline/stages/text.ts
 *   LLM phase   [4] tầng 4 refine → summary → term hints                            pipeline/stages/llm.ts
 *               ── provider stopped in `finally` (a local model is unloaded) ──
 *   word times, ticks carried over, note versions, files                            pipeline/stages/text.ts, note.ts
 *
 * `resummarizePipeline` ("Tóm tắt lại", app + CLI `run --session --summary-only`): the transcript of the version
 * shown, LLM phase, FINISH stages; no ASR, no speakers, no lexicon. A new version of the note, as after a full run.
 *
 * `summarizeTranscript` runs only the summary on a transcript that exists (CLI `summarize`, for gomnote-lab):
 * the same LLM phase (load → summary → unload), no ASR, nothing written.
 *
 * RAM sequencing is structural: each model lives only inside its phase function, and the LLM phase
 * starts after the ASR phase has returned (ADR 0006, docs/decisions/0006-ram-sequential.md).
 * Each stage reads and writes the run's context (pipeline/stage.ts); none calls another.
 */
import fs from "node:fs";
import path from "node:path";
import { loadAudio } from "../adapters/audio/decode.js";
import { createAsrEngine, describeAsr } from "../adapters/asr/engine.js";
import { cancelEcho } from "../adapters/echo/cancel.js";
import { transcribeTrack, type TrackResult } from "./transcribe.js";
import type { Config } from "../core/config.js";
import type { MeetingSpeaker, Segment, Track } from "../core/types.js";
import { DatasetLogger } from "../adapters/dataset/logger.js";
import type { SummaryTemplate, TermHint } from "../core/data.js";
import type { MeetingNote } from "../domain/summarize/note.js";
import type { shownTranscript } from "../domain/output/markdown.js";
import { createProvider, resolveLlm } from "../adapters/llm/index.js";
import { resolveModelPath } from "../adapters/models/registry.js";
import { noEmit, type Emit } from "../core/pipeline-events.js";
import { asrPhase } from "./stages/asr.js";
import { echoStage } from "./stages/echo.js";
import type { PipelineDeps, RunContext, RunInput, Stage } from "./stage.js";
import { llmPhase, refineStage, summaryStage, termHintsStage } from "./stages/llm.js";
import { carryTicksStage, writeNoteStage } from "./stages/note.js";
import { promptStage } from "./stages/prompt.js";
import { lexiconStage, setWordsAside, speakerLabelsStage, speakersStage, wordTimesStage } from "./stages/text.js";
import { identifySpeakers } from "../adapters/speaker/diarize.js";
import { NoteRepo } from "../adapters/storage/notes.js";
import { stamp } from "../adapters/storage/sessions.js";

export type { PipelineDeps, RunInput } from "./stage.js";
export { appPrompt, sessionPrompt } from "./stages/prompt.js";

export interface RunReport {
  note: string;
  timings: Record<string, number>;
  stats: TrackResult["stats"][];
  promptTerms: string[];
  prompt: string;
  corrections: { layer3: number; layer4: number; layer4Rejected: number };
  dataset?: string;
  /** Title the summary model proposed (null without LLM or when it gave none), used or not. */
  autoTitle: string | null;
  /** New glossary terms suggested for review; null = not run this time (keep the previous ones). */
  termHints: TermHint[] | null;
}

/** Between the two model phases (no model loaded). */
const AFTER_ASR: Stage[] = [speakersStage, speakerLabelsStage, setWordsAside, lexiconStage];
/** Inside the LLM phase, with the provider loaded. */
const WITH_LLM = [refineStage, summaryStage, termHintsStage];
/** After every model is gone. */
const FINISH: Stage[] = [wordTimesStage, carryTicksStage, writeNoteStage];

export const DEFAULT_DEPS: PipelineDeps = {
  createAsrEngine,
  vadModel: (cfg) => resolveModelPath("silero-vad", cfg.paths.modelsDir),
  loadAudio,
  cancelEcho,
  transcribeTrack,
  identifySpeakers,
  resolveLlm: (cfg) => resolveLlm(cfg),
  createProvider,
};

/** `emit`: progress for the app (pipeline-events.ts); `log` stays the human log. `deps`: tests only. */
export async function runPipeline(
  cfg: Config,
  input: RunInput,
  log: (m: string) => void,
  emit: Emit = noEmit,
  deps: PipelineDeps = DEFAULT_DEPS,
): Promise<RunReport> {
  if (input.out) return fullRun(cfg, input, log, emit, deps);
  const notes = new NoteRepo(cfg.paths.outputDir);
  const out = notes.claimPath(runName(input, new Date()));
  try {
    return await fullRun(cfg, { ...input, out }, log, emit, deps);
  } catch (e) {
    notes.releasePath(out);
    throw e;
  }
}

async function fullRun(cfg: Config, input: RunInput, log: (m: string) => void, emit: Emit, deps: PipelineDeps): Promise<RunReport> {
  const ctx = newContext(cfg, input, log, emit, deps);
  await echoStage(ctx);
  const asr = describeAsr(cfg);
  emit({ t: "asr", cloud: asr.cloud, name: asr.name });

  promptStage(ctx);
  await asrPhase(ctx);
  for (const stage of AFTER_ASR) await stage(ctx);
  await llmPhase(ctx, WITH_LLM);
  ctx.dataset?.stage("final", ctx.segments);
  ctx.dataset?.corrections(ctx.corrections);
  emit({ t: "note" });
  for (const stage of FINISH) await stage(ctx);

  return report(ctx);
}

/** The transcript a summary-only run starts from: the note's version shown (domain/output/markdown.ts shownTranscript). */
export type NoteTranscript = ReturnType<typeof shownTranscript>;

/**
 * Summarize a note again from its transcript (no ASR: seconds to minutes instead of the whole recording again).
 * Tầng 4 runs only when that transcript was not proofread yet (made without an LLM); the user's notes, terms and
 * profile are read as they are now. Becomes a version of the note like a full run (same model: replaces it).
 */
export async function resummarizePipeline(
  cfg: Config,
  input: RunInput,
  from: NoteTranscript,
  log: (m: string) => void,
  emit: Emit = noEmit,
  deps: PipelineDeps = DEFAULT_DEPS,
): Promise<RunReport> {
  const c: Config = { ...cfg, layers: { ...cfg.layers, lexicon: from.layers.lexicon }, dataset: { ...cfg.dataset, enabled: false } };
  const ctx = newContext(c, input, log, emit, deps);
  ctx.segments = from.segments.map(({ wt, ...s }) => {
    // Word times become raw words again: tầng 4 may rewrite the text, wordTimesStage aligns them back.
    const tokens = s.text.match(/\S+/g) ?? [];
    if (wt?.length === tokens.length)
      ctx.rawWords.set(
        s.id,
        tokens.map((text, i) => ({ text: ` ${text}`, start: wt[i]! })),
      );
    return s;
  });
  ctx.speakers = from.speakers;
  ctx.asrLabel = from.asrModel;
  ctx.durationSec = from.durationSec;
  ctx.sessionTerms = from.terms ?? input.terms;
  ctx.used = from.promptTerms;
  ctx.promptSent = from.layers.prompt;
  ctx.clips = from.clips;
  ctx.refineOn = from.layers.refine;
  ctx.echo = from.layers.echo;
  log(`summary only: ${ctx.segments.length} segments from the note (${from.asrModel})${ctx.refineOn ? "" : ", not proofread yet"}`);
  speakerLabelsStage(ctx);
  await llmPhase(ctx, ctx.refineOn ? [summaryStage, termHintsStage] : WITH_LLM);
  emit({ t: "note" });
  for (const stage of FINISH) await stage(ctx);
  return report(ctx);
}

/** A transcript to summarize (CLI `summarize`): what a note.json holds. */
export interface SummarizeInput {
  segments: Segment[];
  speakers?: MeetingSpeaker[];
  /** "Ghi chú của tôi", as the summary of a session reads it. */
  userNotes?: string;
  /** Summary template; unset = general. */
  template?: SummaryTemplate;
}

export interface SummarizeReport {
  title: string | null;
  /** null = no summary (no LLM, or it failed: see warnings). */
  markdown: string | null;
  /** The same summary as data: title, todos { owner, text, t }, sections { heading, points }. */
  note: MeetingNote | null;
  llmLabel: string | null;
  timings: Record<string, number>;
  warnings: string[];
}

/**
 * Only the summary, from an existing transcript: the LLM phase of `runPipeline` with only its summary stage
 * (tầng 4 and term hints off), so the provider is loaded, used and unloaded exactly as after a recording.
 */
export async function summarizeTranscript(
  cfg: Config,
  input: SummarizeInput,
  log: (m: string) => void,
  emit: Emit = noEmit,
  deps: PipelineDeps = DEFAULT_DEPS,
): Promise<SummarizeReport> {
  const c: Config = { ...cfg, layers: { ...cfg.layers, refine: false, summarize: true }, dataset: { ...cfg.dataset, enabled: false } };
  const ctx = newContext(c, { tracks: [], terms: [], userNotes: input.userNotes, template: input.template }, log, emit, deps);
  ctx.segments = input.segments;
  ctx.speakers = input.speakers ?? [];
  speakerLabelsStage(ctx);
  await llmPhase(ctx, [summaryStage]);
  return {
    title: ctx.autoTitle,
    markdown: ctx.summary,
    note: ctx.summaryNote,
    llmLabel: ctx.llmLabel ?? null,
    timings: ctx.timings,
    warnings: ctx.warnings,
  };
}

const TRACKS: readonly Track[] = ["me", "them", "mixed"];

/**
 * The transcript file of `summarize`: a note.json (its segments + speakers), `{ segments, speakers? }`, or a bare
 * array of segments. A segment needs start, end, text; track defaults to "mixed", id to its index.
 */
export function transcriptInput(raw: unknown): Pick<SummarizeInput, "segments" | "speakers"> {
  const o = Array.isArray(raw) ? { segments: raw } : raw;
  if (!o || typeof o !== "object" || !Array.isArray((o as { segments?: unknown }).segments))
    throw new Error("transcript: expected a note.json, { segments: [...] } or an array of segments");
  const segments = (o as { segments: unknown[] }).segments.map((x, i): Segment => {
    const s = x as Record<string, unknown>;
    if (typeof s?.start !== "number" || typeof s.end !== "number" || typeof s.text !== "string")
      throw new Error(`transcript: segment ${i} needs numeric start/end and text`);
    const track = TRACKS.includes(s.track as Track) ? (s.track as Track) : "mixed";
    return {
      id: typeof s.id === "string" ? s.id : `s${i}`,
      track,
      start: s.start,
      end: s.end,
      text: s.text,
      ...(typeof s.speaker === "string" ? { speaker: s.speaker } : {}),
    };
  });
  const sp = (o as { speakers?: unknown }).speakers;
  const speakers = Array.isArray(sp)
    ? sp
        .filter((x): x is Record<string, unknown> => !!x && typeof x === "object" && typeof (x as { id?: unknown }).id === "string")
        .map(
          (x): MeetingSpeaker => ({
            id: x.id as string,
            track: TRACKS.includes(x.track as Track) ? (x.track as Track) : "them",
            label: typeof x.label === "string" ? x.label : (x.id as string),
            name: typeof x.name === "string" ? x.name : null,
            voiceId: null,
            similarity: null,
            sec: typeof x.sec === "number" ? x.sec : 0,
            clip: null,
            centroid: [],
          }),
        )
    : undefined;
  return { segments: segments.sort((a, b) => a.start - b.start), ...(speakers ? { speakers } : {}) };
}

/** Only the minute and "me" or the file's name, so it is not unique: whoever names a file after it checks. */
function runName(input: RunInput, started: Date): string {
  const first = input.tracks[0]?.file ?? "summary";
  return `${stamp(started)}-${path.basename(first, path.extname(first))}`;
}

function newContext(cfg: Config, input: RunInput, log: (m: string) => void, emit: Emit, deps: PipelineDeps): RunContext {
  const started = new Date();
  const sessionId = runName(input, started);
  return {
    cfg,
    input,
    log,
    emit,
    deps,
    started,
    timings: {},
    dataset: cfg.dataset.enabled ? new DatasetLogger(cfg.paths.datasetDir, sessionId) : null,
    out: input.out ?? new NoteRepo(cfg.paths.outputDir).pathFor(sessionId),
    versionId: started.getTime().toString(36),
    clips: started.getTime().toString(36),
    sessionTerms: [],
    prompt: "",
    used: [],
    promptSent: false,
    mic: null,
    echo: undefined,
    asrLabel: "",
    results: [],
    multi: [],
    durationSec: 0,
    segments: [],
    corrections: [],
    warnings: [],
    speakers: [],
    rawWords: new Map(),
    llmLabel: undefined,
    refineOn: false,
    rejected: 0,
    summary: null,
    summaryNote: null,
    autoTitle: null,
    termHints: null,
  };
}

/** run.json next to the note (and meta.json in the dataset): config + what this run did. */
function report(ctx: RunContext): RunReport {
  const r: RunReport = {
    note: ctx.out,
    timings: ctx.timings,
    stats: ctx.results.map((x) => x.stats),
    promptTerms: ctx.promptSent ? ctx.used : [],
    prompt: ctx.prompt,
    corrections: {
      layer3: ctx.corrections.filter((c) => c.layer === 3).length,
      layer4: ctx.corrections.filter((c) => c.layer === 4).length,
      layer4Rejected: ctx.rejected,
    },
    dataset: ctx.dataset?.dir,
    autoTitle: ctx.autoTitle,
    termHints: ctx.termHints,
  };
  fs.writeFileSync(ctx.out.replace(/\.md$/, ".run.json"), JSON.stringify({ config: ctx.cfg, ...r }, null, 2));
  ctx.dataset?.write("meta.json", { config: ctx.cfg, ...r });
  return r;
}
