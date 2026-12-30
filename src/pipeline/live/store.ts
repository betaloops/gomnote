/**
 * live.jsonl in the session folder: what the near-live worker produced. Append-only, one JSON
 * object per line, so a crash loses at most the line being written.
 *
 *   {"t":"chunk","track":"them","part":0,"start":12.3,"end":38.1,"capturedAt":…,"doneAt":…,
 *    "latencyMs":…,"segments":[…]}            times in meeting seconds (part offset applied)
 *   {"t":"state","mode":"degraded","reason":"latency","at":…,"latencyMs":…}
 *   {"t":"prompt","at":…,"prompt":"Cuộc họp về …","used":[…]}   the whisper prompt from the next chunk on (at start
 *                                              and whenever the meeting's terms change, e.g. a live suggestion used)
 *
 * After the meeting the pipeline keeps these segments and transcribes only the speech outside
 * the chunks' [start, end] ranges (time skipped while degraded, the tail at stop, …).
 *
 * Weak chunks are the exception: VAD heard real speech but almost none of it survived (seen
 * once: a 29s chunk came back empty, the batch pass found ~95 words there). Their
 * segments are dropped and their range is not counted as covered, so the batch pass redoes
 * them with its own chunk boundaries. Diagnostic fields (speechSec, retry, empty, dropped)
 * say why a chunk came back thin; older files lack them.
 *
 * Chunks made before the meeting's context was known are redone the same way (`readLive` option `stale`): the context is guessed from ~4 minutes on, and the prompt with it was worth 9–10 WER
 * points on the lab clip (#7). A chunk's prompt is the last "prompt" line before it: the worker writes them in order
 * (prompt when it changes, then the chunks transcribed with it).
 */
import fs from "node:fs";
import path from "node:path";
import { filterSegments } from "../../domain/asr/hallucination.js";
import type { Segment, Track } from "../../core/types.js";
import type { LiveMode } from "../../core/live.js";
import type { RetryReason } from "../transcribe.js";

const LIVE_FILE = "live.jsonl";

export type LiveLine =
  | {
      t: "chunk";
      track: Track;
      part: number;
      start: number;
      end: number;
      capturedAt: number;
      doneAt: number;
      latencyMs: number;
      segments: Segment[];
      /** VAD speech in the chunk. Missing in older files: end − start is used instead. */
      speechSec?: number;
      retry?: RetryReason;
      /** Nothing kept: the engine returned no segment, or the filter dropped them all. */
      empty?: "no-output" | "filtered";
      /** What the hallucination filter dropped (text cut to 200 chars). */
      dropped?: { start: number; end: number; text: string; flags: string[] }[];
    }
  | { t: "state"; mode: LiveMode; reason?: string; at: number; latencyMs?: number; recoversAt?: number }
  /** Prompt the chunks after `at` were sent with, and the terms it holds (lab: what a term added mid-meeting changed). */
  | { t: "prompt"; at: number; prompt: string; used: string[] };

export function appendLive(dir: string, line: LiveLine): void {
  fs.appendFileSync(path.join(dir, LIVE_FILE), `${JSON.stringify(line)}\n`);
}

export interface LiveTrack {
  segments: Segment[];
  covered: { start: number; end: number }[];
  /** Weak chunks (and stale ones): not covered, the batch pass transcribes them again. */
  redo: { start: number; end: number }[];
  /** How many of `redo` are stale: made with a prompt the final note should not keep (option `stale`). */
  stale: number;
}

/** Stale chunks are redone only this far into the meeting: a context typed late must not mean a whole new ASR pass. */
export const STALE_REDO_MAX_SEC = 900;

/**
 * Chunks transcribed before `about` (the meeting's context, typed or guessed) was in the prompt, within the first
 * STALE_REDO_MAX_SEC: their prompt does not hold it. Undefined (nothing stale) without a context.
 */
export function beforeContext(about: string | undefined): ((prompt: string, start: number) => boolean) | undefined {
  const a = about?.trim();
  if (!a) return undefined;
  return (prompt, start) => start < STALE_REDO_MAX_SEC && !prompt.includes(a);
}

type ChunkLine = Extract<LiveLine, { t: "chunk" }>;

/**
 * Real speech (≥ 4s) of which the kept segments cover < 25%. On a real meeting (249
 * chunks) only the empty 29s chunk is below this; the next lowest (44%) had as many words as
 * the batch pass.
 */
export function weakChunk(l: ChunkLine, o = { minSpeechSec: 4, minCover: 0.25 }): boolean {
  const speech = l.speechSec ?? l.end - l.start;
  if (speech < o.minSpeechSec) return false;
  const kept = l.segments.reduce((a, s) => a + Math.max(0, Math.min(s.end, l.end) - Math.max(s.start, l.start)), 0);
  return kept < speech * o.minCover;
}

/** Segments and covered ranges per track; empty when the meeting had no near-live output. */
export function readLive(
  dir: string,
  o: { stale?: (prompt: string, start: number) => boolean } = {},
): { tracks: Partial<Record<Track, LiveTrack>>; lines: LiveLine[] } {
  const file = path.join(dir, LIVE_FILE);
  const tracks: Partial<Record<Track, LiveTrack>> = {};
  const lines: LiveLine[] = [];
  if (!fs.existsSync(file)) return { tracks, lines };
  let prompt = "";
  for (const raw of fs.readFileSync(file, "utf8").split("\n")) {
    if (!raw.trim()) continue;
    let l: LiveLine;
    try {
      l = JSON.parse(raw) as LiveLine;
    } catch {
      continue; // torn last line after a crash
    }
    lines.push(l);
    if (l.t === "prompt") prompt = l.prompt;
    if (l.t !== "chunk") continue;
    // Filter again: phrases added to the hallucination list since the meeting apply to it too
    // (seen: an outro over the first 20s was only caught after the fact).
    l.segments = filterSegments(l.segments, prompt).kept;
    const t = (tracks[l.track] ??= { segments: [], covered: [], redo: [], stale: 0 });
    const stale = !!o.stale?.(prompt, l.start);
    if (stale || weakChunk(l)) {
      t.redo.push({ start: l.start, end: l.end });
      if (stale) t.stale++;
      continue;
    }
    t.segments.push(...l.segments);
    t.covered.push({ start: l.start, end: l.end });
  }
  return { tracks, lines };
}

/** Latency summary for the session log. */
export function liveStats(lines: LiveLine[]): { chunks: number; p50Ms: number; p95Ms: number; maxMs: number; degraded: number } {
  const lat = lines.flatMap((l) => (l.t === "chunk" ? [l.latencyMs] : [])).sort((a, b) => a - b);
  const q = (p: number) => (lat.length ? lat[Math.min(lat.length - 1, Math.floor(p * lat.length))]! : 0);
  return {
    chunks: lat.length,
    p50Ms: q(0.5),
    p95Ms: q(0.95),
    maxMs: lat.length ? lat[lat.length - 1]! : 0,
    degraded: lines.filter((l) => l.t === "state" && l.mode === "degraded").length,
  };
}
