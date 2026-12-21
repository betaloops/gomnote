/**
 * Near-live safety valve (CLAUDE.md, additional architecture decision #3). Judged on latency, not RTF:
 * latency = when a chunk's transcript is done − when its last audio was captured.
 *
 * - Degrade when two consecutive samples are both over thresholdMs (3 min) and the second is
 *   higher than the first (still growing). The worker then stops transcribing during the
 *   meeting and frees whisper; what it skipped is transcribed after the meeting.
 * - Recover after recoverMs (10 min) in the degraded state without an incident (an incident
 *   while degraded, such as a refused model load, restarts the timer).
 * Pure: time is passed in.
 */

import type { LiveMode } from "../../core/live.js";

export interface ValveOptions {
  thresholdMs: number;
  recoverMs: number;
}

export class LatencyValve {
  mode: LiveMode = "near-live";
  private prev: number | null = null;
  private since = 0;

  constructor(private readonly o: ValveOptions = { thresholdMs: 180_000, recoverMs: 600_000 }) {}

  /** A latency sample. Returns true when this sample trips the valve. */
  sample(latencyMs: number, now: number): boolean {
    if (this.mode !== "near-live") return false;
    const prev = this.prev;
    this.prev = latencyMs;
    if (prev !== null && prev > this.o.thresholdMs && latencyMs > this.o.thresholdMs && latencyMs > prev) {
      this.degrade(now);
      return true;
    }
    return false;
  }

  /** Degrade for another reason (model refused to load, engine crashed). */
  degrade(now: number): void {
    this.mode = "degraded";
    this.since = now;
    this.prev = null;
  }

  /** Something went wrong while degraded: the 10 incident-free minutes start again. */
  incident(now: number): void {
    if (this.mode === "degraded") this.since = now;
  }

  /** Returns true when the degraded state is reset (near-live resumes). */
  tick(now: number): boolean {
    if (this.mode === "degraded" && now - this.since >= this.o.recoverMs) {
      this.mode = "near-live";
      this.prev = null;
      return true;
    }
    return false;
  }

  /** ms until recovery (0 when not degraded). */
  recoversInMs(now: number): number {
    return this.mode === "degraded" ? Math.max(0, this.o.recoverMs - (now - this.since)) : 0;
  }
}
