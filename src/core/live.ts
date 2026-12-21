/** Near-live worker ↔ app: the events it prints and its options. */
import type { AsrInfo } from "./asr.js";
import type { RecorderTrack } from "./recorder.js";
import type { Segment } from "./types.js";

/** What the worker prints on stdout, one JSON object per line (the app reads these). */
export type LiveEvent =
  | { t: "segments"; segments: Segment[]; latencyMs: number }
  | { t: "state"; mode: LiveMode; reason?: string; latencyMs?: number; recoversAt?: number; asr?: AsrInfo }
  | { t: "lag"; latencyMs: number }
  /** Real-time only: tentative text of a track, replacing the previous one ("" = none). */
  | { t: "partial"; track: RecorderTrack; start: number; text: string };

export interface LiveOptions {
  part?: number;
  pollMs?: number;
  flushSilenceSec?: number;
  thresholdMs?: number;
  recoverMs?: number;
  /** Lag samples while a chunk is waiting or in flight. */
  lagSampleMs?: number;
}

/** "realtime": the Soniox stream (pipeline/live/soniox-rt.ts), which does not use this valve. */
export type LiveMode = "near-live" | "degraded" | "realtime";
