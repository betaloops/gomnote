/**
 * Near-live chunk planning (pure, unit-tested). Given the VAD probabilities of a track so far,
 * decide which chunks are final and can be sent to whisper now, without ever cutting a chunk
 * the batch chunker would have cut differently once more audio arrives:
 *
 * - A speech region is closed once VAD has stayed below threshold for redemptionMs after it.
 *   The last region may still be open (the speaker is talking): it is not sent yet.
 * - Closed regions are grouped by the same buildChunks as the batch pipeline. Every chunk but
 *   the last is final (grouping is greedy, later audio only changes the last chunk). The last
 *   one is sent when it is full (≥ targetSec) or the track has been silent for flushSilenceSec.
 * - An open region longer than maxSec is force-cut exactly as in batch (lowest VAD frame).
 */
import { buildChunks, type Chunk, type ChunkOptions } from "../vad/chunker.js";
import { probsToRegions, type SpeechRegion, type VadOptions } from "../vad/regions.js";

export interface LivePlanOptions {
  vad: VadOptions;
  chunk: ChunkOptions;
  /** Send a short last chunk once the track has been silent this long (keeps latency bounded). */
  flushSilenceSec: number;
}

export interface LivePlan {
  chunks: Chunk[];
  /** Everything before this (seconds, track time) is planned; the next plan starts here. */
  committedSec: number;
}

export function planLive(probs: ArrayLike<number>, frameSec: number, committedSec: number, o: LivePlanOptions): LivePlan {
  const nowSec = probs.length * frameSec;
  const f0 = Math.floor(committedSec / frameSec + 1e-9);
  const base = f0 * frameSec;
  const sub = Array.prototype.slice.call(probs, f0) as number[];
  const regions: SpeechRegion[] = probsToRegions(sub, frameSec, o.vad, nowSec - base)
    .map((r) => ({ start: Math.max(committedSec, r.start + base), end: r.end + base }))
    .filter((r) => r.end > r.start);

  if (!regions.length) {
    // Nothing but silence: move on so the planned window (and the audio kept for it) stays small.
    const hold = (o.vad.redemptionMs + o.vad.speechPadMs) / 1000 + 1;
    return { chunks: [], committedSec: Math.max(committedSec, nowSec - hold) };
  }

  const last = regions[regions.length - 1]!;
  const open = nowSec - last.end < (o.vad.redemptionMs + o.vad.speechPadMs) / 1000 + frameSec;
  const input = open ? regions.slice(0, -1) : regions;
  // A long open utterance: plan it up to now so it can be force-cut like in batch.
  const tail = open && nowSec - last.start > o.chunk.maxSec;
  if (tail) input.push({ start: last.start, end: nowSec });
  if (!input.length) return { chunks: [], committedSec };

  const chunks = buildChunks(input, probs, frameSec, o.chunk);
  const lastChunk = chunks[chunks.length - 1]!;
  const lastEnd = (c: Chunk) => c.pieces[c.pieces.length - 1]!.srcEnd;
  const sendLast = !tail && (lastChunk.dstDuration >= o.chunk.targetSec || (!open && nowSec - lastEnd(lastChunk) >= o.flushSilenceSec));
  const send = sendLast ? chunks : chunks.slice(0, -1);
  if (!send.length) return { chunks: [], committedSec };
  return { chunks: send, committedSec: lastEnd(send[send.length - 1]!) };
}
