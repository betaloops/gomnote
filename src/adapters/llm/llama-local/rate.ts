/**
 * Speed valve for the local LLM. On a loaded machine (swap 13 of 14 GB, load ~25)
 * Qwen3-8B fell from ~20 to ~1 token/s and a summary call ran into the 15-minute timeout with
 * nothing to show. This stops a request early and says why, in two phases:
 * - prompt: no token yet after promptGraceMs + promptTokens / minPromptTokPerSec;
 * - generation: once windowMs has passed since the first token, fewer than minTokPerSec over
 *   the last windowMs. Thinking tokens count: they are generated like any other.
 * Pure (time is passed in), so it is unit-tested; llama-local.ts drives it.
 */
import { SlowLlmError } from "../../../core/errors.js";

export interface RateValveOptions {
  /** Generation floor in tokens/s; 0 = off. Normal on M1: 15–24. */
  minTokPerSec: number;
  /** Prompt-reading floor in tokens/s; 0 = off. Normal on M1: hundreds. */
  minPromptTokPerSec: number;
  promptGraceMs: number;
  windowMs: number;
}

export const RATE_DEFAULTS: RateValveOptions = { minTokPerSec: 3, minPromptTokPerSec: 20, promptGraceMs: 30_000, windowMs: 60_000 };

export class RateValve {
  private first: number | null = null;
  private stamps: number[] = [];

  constructor(
    private readonly o: RateValveOptions,
    private readonly promptTokens: number,
    private readonly t0: number,
  ) {}

  token(now: number, n = 1): void {
    this.first ??= now;
    for (let i = 0; i < n; i++) this.stamps.push(now);
    const from = now - this.o.windowMs;
    let k = 0;
    while (k < this.stamps.length && this.stamps[k]! < from) k++;
    if (k) this.stamps.splice(0, k);
  }

  /** The error to stop with, or null while the speed is fine. */
  check(now: number): SlowLlmError | null {
    if (this.first === null) {
      if (!this.o.minPromptTokPerSec) return null;
      const allowed = this.o.promptGraceMs + (this.promptTokens / this.o.minPromptTokPerSec) * 1000;
      const elapsed = now - this.t0;
      return elapsed > allowed ? new SlowLlmError("prompt", this.promptTokens / (elapsed / 1000), this.o.minPromptTokPerSec) : null;
    }
    if (!this.o.minTokPerSec || now - this.first < this.o.windowMs) return null;
    const recent = this.stamps.filter((t) => t >= now - this.o.windowMs).length;
    const rate = recent / (this.o.windowMs / 1000);
    return rate < this.o.minTokPerSec ? new SlowLlmError("generation", rate, this.o.minTokPerSec) : null;
  }
}
