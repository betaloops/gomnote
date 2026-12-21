/**
 * Keeps each track's file position equal to meeting time.
 *
 * With desktopCapturer there is no aggregate device (CLAUDE.md, known pitfall #1): mic
 * and loopback are independent streams. Every pcm message carries `ms`, the
 * meeting time of its first sample. We compare that with the number of samples
 * already written and:
 *   - pad silence when the stream is behind (startup, pause, device change,
 *     sleep, a slow clock),
 *   - drop samples when it is ahead (a fast clock).
 * Small jitter below the tolerance is left alone so steady capture never gets
 * chopped.
 */

import { emptyStats } from "../../core/data.js";

/**
 * Decide how to place a chunk of `n` samples whose first sample belongs at
 * meeting time `ms`, given `written` samples already in the file.
 * Returns silence to pad before it and samples to drop from its start.
 */
export function alignChunk(
  ms: number,
  n: number,
  written: number,
  o: { rate: number; toleranceMs: number },
): { pad: number; drop: number } {
  const expected = Math.round((ms * o.rate) / 1000);
  const tol = Math.round((o.toleranceMs * o.rate) / 1000);
  const diff = expected - written;
  if (diff > tol) return { pad: diff, drop: 0 };
  if (diff < -tol) return { pad: 0, drop: Math.min(n, -diff) };
  return { pad: 0, drop: 0 };
}

export interface AlignedSink {
  samples: number;
  write(pcm: Float32Array): void;
  writeSilence(n: number): void;
}

/** Apply alignChunk to a writer and keep statistics (saved in session.json). */
export class TrackAligner {
  readonly stats = emptyStats();
  constructor(
    private readonly sink: AlignedSink,
    private readonly o: { rate: number; toleranceMs: number } = { rate: 16000, toleranceMs: 150 },
  ) {}

  push(ms: number, pcm: Float32Array): void {
    const { pad, drop } = alignChunk(ms, pcm.length, this.sink.samples, this.o);
    // The very first pad is startup latency, not drift; count it anyway — it is cheap to read.
    if (pad > 0) {
      this.sink.writeSilence(pad);
      this.stats.pads++;
      this.stats.padSamples += pad;
    }
    if (drop > 0) {
      this.stats.drops++;
      this.stats.dropSamples += drop;
      if (drop >= pcm.length) return;
      pcm = pcm.subarray(drop);
    }
    this.sink.write(pcm);
  }

  /** Pad up to meeting time `ms` (used at stop so both tracks end together). */
  padTo(ms: number): void {
    const expected = Math.round((ms * this.o.rate) / 1000);
    const pad = expected - this.sink.samples;
    if (pad > 0) this.sink.writeSilence(pad);
  }
}
