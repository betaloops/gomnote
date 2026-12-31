/**
 * Machine-readable progress of `cli run`, for the app.
 *
 * The CLI's log lines are for people (and gomnote-lab, which reads them as a black box): free text,
 * reworded at will. Progress for the UI goes on its own channel as JSON lines, one event per line,
 * written to the file descriptor named by `<PREFIX>_EVENTS_FD` (the app passes 3). Without that
 * variable nothing is written, so running from a terminal is unchanged.
 * `npm run cli` (tsx) runs the script in a child process that does not inherit fd 3: test the channel
 * with `node dist/cli/index.js … 3>events.jsonl`, the way the app runs it.
 *
 * Same idea as the recorder protocol (core/recorder.ts): a typed contract between processes.
 * Compatibility: consumers ignore events whose `t` they do not know, and fields they do not know;
 * a change that breaks an existing event bumps PIPELINE_EVENTS_VERSION (sent first, in `hello`).
 */
import fs from "node:fs";
import { StringDecoder } from "node:string_decoder";
import { env } from "./app.js";
import type { Track } from "./types.js";

export const PIPELINE_EVENTS_VERSION = 1;

/** Name of the variable (after the app prefix) that holds the events file descriptor. */
export const EVENTS_FD_VAR = "EVENTS_FD";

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

/**
 * The emitter for this process: writes to the fd from `<PREFIX>_EVENTS_FD`, or does nothing.
 * Synchronous writes: events are few, and none is lost if the process exits right after.
 * A broken pipe (the app went away) must never fail the run: the error is dropped and writing stops.
 */
export function emitterFromEnv(): Emit {
  const raw = env(EVENTS_FD_VAR);
  const fd = raw ? Number(raw) : NaN;
  if (!Number.isInteger(fd) || fd < 3) return noEmit;
  let open = true;
  const emit: Emit = (e) => {
    if (!open) return;
    try {
      fs.writeSync(fd, `${JSON.stringify(e)}\n`);
    } catch {
      open = false;
    }
  };
  emit({ t: "hello", v: PIPELINE_EVENTS_VERSION });
  return emit;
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

/** One line of the channel → an event, or null (blank, not JSON, unknown kind: ignored, see header). */
export function parsePipelineEvent(line: string): PipelineEvent | null {
  const s = line.trim();
  if (!s.startsWith("{")) return null;
  try {
    const v = JSON.parse(s) as { t?: unknown };
    return typeof v.t === "string" && KINDS.has(v.t as PipelineEvent["t"]) ? (v as PipelineEvent) : null;
  } catch {
    return null;
  }
}

/** Splits a byte stream into lines and hands each parsed event to `on`. */
export function eventLineReader(on: (e: PipelineEvent) => void): (chunk: Buffer | string) => void {
  const utf8 = new StringDecoder("utf8"); // a multi-byte character may be cut between chunks
  let buf = "";
  return (chunk) => {
    buf += typeof chunk === "string" ? chunk : utf8.write(chunk);
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const e = parsePipelineEvent(buf.slice(0, nl));
      buf = buf.slice(nl + 1);
      if (e) on(e);
    }
  };
}
