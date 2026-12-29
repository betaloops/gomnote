/**
 * Where each part of a recording lies in meeting time.
 *
 * Interrupted (a crash): the meeting went on meanwhile, so the gap counts and is silence in the joined file.
 * Stopped by the user and continued later (a lunch break): the break is not part of the meeting, so the next part
 * starts where the last one ended. Only then a part has an `offsetMs`.
 */
import type { RecordingPart } from "../../core/data.js";

/** Meeting time (ms) at which part `n` starts. */
export function partOffsetMs(parts: readonly RecordingPart[], n: number): number {
  const p = parts.find((x) => x.n === n);
  if (!p) throw new Error(`no part ${n}`);
  return p.offsetMs ?? p.startEpochMs - parts[0]!.startEpochMs;
}

/** The part that continues `parts` at `now`; `stopped`: the user had stopped the recording. */
export function nextPart(parts: readonly RecordingPart[], now: number, stopped: boolean): RecordingPart {
  const last = parts.at(-1);
  if (!last) return { n: 0, startEpochMs: now };
  const n = Math.max(...parts.map((p) => p.n)) + 1;
  const end = stopped ? (last.endEpochMs ?? last.startEpochMs) : now;
  const offsetMs = partOffsetMs(parts, last.n) + Math.max(0, end - last.startEpochMs);
  const wall = now - parts[0]!.startEpochMs;
  return { n, startEpochMs: now, ...(offsetMs === wall ? {} : { offsetMs }) };
}
