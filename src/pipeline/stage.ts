/**
 * What the stages of one run share (./runner.ts runs them in order). Each stage reads what earlier ones
 * left and adds its own part; none calls another. The external pieces (ASR engine, LLM, audio decoding,
 * speaker model) come through `deps`, so a test can run the whole order with fakes.
 */
import type { MeetingNote } from "../domain/summarize/note.js";
import type { loadAudio } from "../adapters/audio/decode.js";
import type { cancelEcho } from "../adapters/echo/cancel.js";
import type { createAsrEngine } from "../adapters/asr/engine.js";
import type { TrackResult, transcribeTrack } from "./transcribe.js";
import type { Config } from "../core/config.js";
import type { DatasetLogger } from "../adapters/dataset/logger.js";
import type { SummaryTemplate, TermHint } from "../core/data.js";
import type { LiveTrack } from "./live/store.js";
import type { createProvider, resolveLlm } from "../adapters/llm/index.js";
import type { Emit } from "../core/pipeline-events.js";
import type { identifySpeakers } from "../adapters/speaker/diarize.js";
import type { Correction, MeetingSpeaker, Pcm, Segment, Track } from "../core/types.js";

export interface RunInput {
  tracks: { track: Track; file: string }[];
  /** The meeting's terms (tầng 1 + 3), priority order: session.json `terms`, or the CLI's --topic/--terms. */
  terms: string[];
  title?: string;
  /** Output .md path; default <outputDir>/<timestamp>-<name>.md */
  out?: string;
  /**
   * Near-live output of this meeting (pipeline/live/store.ts): kept as is; only speech outside
   * the covered ranges is transcribed now.
   */
  live?: Partial<Record<Track, LiveTrack>>;
  /**
   * Title the model gave the previous run (session.json autoTitle): kept with the previous summary
   * when it becomes a version, for notes written before versions recorded their title.
   */
  previousAutoTitle?: string;
  /** "Ghi chú của tôi" of the session (notes.md): read by the summary. */
  userNotes?: string;
  /** The meeting's context sentence (session.json `about`): heads the tầng 1 prompt. */
  about?: string;
  /** Terms heard in the meeting (session.json heardTerms): first in the topic prompt's "Bàn về …". */
  heard?: string[];
  /** Several people talk into the mic (session.json `sharedMic`); unset = found out (stages/text.ts sharedMic). */
  sharedMic?: boolean;
  /** Summary template (domain/prompts/templates.ts resolveTemplate); unset = general. */
  template?: SummaryTemplate;
}

/** The parts of a run that load models, call services or read audio. */
export interface PipelineDeps {
  createAsrEngine: typeof createAsrEngine;
  /** Silero VAD model file (throws when not downloaded). */
  vadModel: (cfg: Config) => string;
  loadAudio: typeof loadAudio;
  cancelEcho: typeof cancelEcho;
  transcribeTrack: typeof transcribeTrack;
  identifySpeakers: typeof identifySpeakers;
  resolveLlm: (cfg: Config) => ReturnType<typeof resolveLlm>;
  createProvider: typeof createProvider;
}

export interface RunContext {
  readonly cfg: Config;
  readonly input: RunInput;
  readonly log: (m: string) => void;
  readonly emit: Emit;
  readonly deps: PipelineDeps;
  readonly started: Date;
  /** Seconds per timed step (run.json `timings`; gomnote-lab reads them). */
  readonly timings: Record<string, number>;
  readonly dataset: DatasetLogger | null;
  /** The .md this run writes. */
  readonly out: string;
  /** This run as a version of the note (domain/output/markdown.ts SummaryVersion); names its voice-sample folder. */
  readonly versionId: string;
  /**
   * Folder of this version's voice samples inside <note>.voices: `versionId` when the speakers stage runs;
   * a summary-only run shares the folder of the transcript it summarizes (undefined = no samples).
   */
  clips: string | undefined;

  // ── tầng 1 (prompt stage) ──
  sessionTerms: string[];
  prompt: string;
  /** Terms the prompt sentence holds. */
  used: string[];
  /** The prompt reached the engine (recorded in the note's layers). */
  promptSent: boolean;

  // ── echo stage ──
  /** The mic as ASR gets it, decoded by the echo stage and emptied once used; null = read the file. */
  mic: Pcm | null;
  /** What the echo stage found (recorded in the note's layers); undefined = not looked at, or it failed. */
  echo: "none" | "removed" | undefined;

  // ── ASR ──
  asrLabel: string;
  results: TrackResult[];
  /** Decoded multi-speaker tracks, kept for voice identification after whisper is gone; emptied after. */
  multi: { track: Track; pcm: Pcm }[];
  durationSec: number;

  // ── text ──
  segments: Segment[];
  corrections: Correction[];
  /** Shown at the top of the note. */
  warnings: string[];
  speakers: MeetingSpeaker[];
  /** Raw word timing by segment id, set aside before later layers rewrite text (aligned again at the end). */
  rawWords: Map<string, { text: string; start: number }[]>;

  // ── LLM ──
  llmLabel: string | undefined;
  /** Tầng 4 ran (recorded in the note's layers). */
  refineOn: boolean;
  /** Tầng 4 edits the validator refused. */
  rejected: number;
  summary: string | null;
  /** The summary as data (domain/summarize/note.ts); `summary` is its markdown. */
  summaryNote: MeetingNote | null;
  autoTitle: string | null;
  termHints: TermHint[] | null;
}

/** Time `f` under `name` in ctx.timings (also when it throws). */
export async function timed<T>(ctx: RunContext, name: string, f: () => Promise<T>): Promise<T> {
  const a = Date.now();
  try {
    return await f();
  } finally {
    ctx.timings[name] = (Date.now() - a) / 1000;
  }
}

/** A step that needs no model of its own. */
export type Stage = (ctx: RunContext) => void | Promise<void>;
