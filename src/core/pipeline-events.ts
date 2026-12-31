/**
 * Machine-readable progress of `cli run`, for the app.
 *
 * The CLI's log lines are for people (and gomnote-lab, which reads them as a black box): free text,
 * reworded at will. Progress for the UI goes on its own channel, one message per event, when the app runs
 * the CLI (cli/host.ts). From a terminal nothing is sent.
 *
 * Same idea as the recorder protocol (core/recorder.ts): a typed contract between processes.
 * Compatibility: consumers ignore events whose `t` they do not know, and fields they do not know;
 * a change that breaks an existing event bumps PIPELINE_EVENTS_VERSION (sent first, in `hello`).
 */
import type { Track } from "./types.js";

export const PIPELINE_EVENTS_VERSION = 1;

export type SummaryStep = "generate" | "outline" | "from-outline" | "part" | "combine" | "missing-topic";

export type PipelineEvent =
  | { t: "hello"; v: number }
  /** The ASR engine is being loaded (local) or connected to (cloud). */
  | { t: "asr"; cloud: boolean; name: string }
  /** The mic is checked for the sound of the speakers (`total` 0), then cleaned: `done` of `total` minutes. */
  | { t: "echo"; done: number; total: number }
  /** Chunks of one track: `done` of `total` transcribed (0 when the track starts). */
  | { t: "transcribe"; track: Track; done: number; total: number }
  | { t: "speakers" }
  /** Tầng 3. */
  | { t: "lexicon" }
  /** Tầng 4: `done` of `total` segments proofread. */
  | { t: "refine"; done: number; total: number }
  /** A local LLM is being loaded. */
  | { t: "llm-load" }
  /** `done`/`total`: parts of a long meeting (step "part"). */
  | { t: "summary"; step: SummaryStep; done?: number; total?: number }
  /** Every model is unloaded: word times, then the .md / .note.json are written. */
  | { t: "note" };

export type Emit = (e: PipelineEvent) => void;

export const noEmit: Emit = () => {};

/** The emitter over a channel to the app; without one (a terminal) it does nothing. */
export function emitterTo(send: ((e: PipelineEvent) => void) | null): Emit {
  if (!send) return noEmit;
  send({ t: "hello", v: PIPELINE_EVENTS_VERSION });
  return send;
}

const KINDS = new Set<PipelineEvent["t"]>([
  "hello",
  "echo",
  "asr",
  "transcribe",
  "speakers",
  "lexicon",
  "refine",
  "llm-load",
  "summary",
  "note",
]);

/** A message from the CLI → an event, or null (another shape, unknown kind: ignored, see header). */
export function parsePipelineEvent(m: unknown): PipelineEvent | null {
  const t = (m as { t?: unknown } | null | undefined)?.t;
  return typeof t === "string" && KINDS.has(t as PipelineEvent["t"]) ? (m as PipelineEvent) : null;
}
