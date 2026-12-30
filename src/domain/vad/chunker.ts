/**
 * VAD-bounded chunking for whisper.
 *
 * - Chunks close on a VAD boundary once they reach targetSec (25 s), and never
 *   exceed maxSec (30 s = whisper's window). Fixed-time cuts break words (known pitfall #7).
 * - Long silences between speech regions are collapsed to maxInnerGapSec, so a
 *   chunk is dense with speech: short/silent chunks make whisper hallucinate (known pitfall #4).
 *   Each chunk keeps a piece map to convert whisper timestamps back to meeting time.
 *   With maxJoinGapSec, a longer silence ends the chunk: for engines without word times.
 * - A single utterance longer than maxSec is force-cut at the lowest-VAD-probability
 *   frame in [targetSec, maxSec-overlap], with `forceCutOverlapSec` of overlap; the
 *   duplicate words are removed later by text-level overlap merging.
 */
import type { SpeechRegion } from "./regions.js";

export interface ChunkOptions {
  targetSec: number;
  maxSec: number;
  forceCutOverlapSec: number;
  maxInnerGapSec: number;
  /** A silence longer than this ends the chunk instead of being collapsed. Absent = no limit. */
  maxJoinGapSec?: number;
}

export interface Piece {
  srcStart: number;
  srcEnd: number;
  /** Offset of this piece inside the chunk audio. */
  dstStart: number;
}

export interface Chunk {
  index: number;
  pieces: Piece[];
  dstDuration: number;
  /** >0 when this chunk begins with audio already sent at the end of the previous chunk. */
  overlapPrevSec: number;
}

interface Region extends SpeechRegion {
  overlapPrevSec: number;
}

/** Split regions longer than maxSec at low-probability frames. */
function splitLongRegions(regions: SpeechRegion[], probs: ArrayLike<number>, frameSec: number, opt: ChunkOptions): Region[] {
  const out: Region[] = [];
  for (const r of regions) {
    let start = r.start;
    let overlap = 0;
    while (r.end - start > opt.maxSec) {
      const lo = start + opt.targetSec;
      const hi = start + opt.maxSec - opt.forceCutOverlapSec;
      let best = hi;
      let bestP = Infinity;
      for (let f = Math.ceil(lo / frameSec); f * frameSec <= hi && f < probs.length; f++) {
        const p = probs[f]!;
        if (p < bestP) {
          bestP = p;
          best = f * frameSec;
        }
      }
      out.push({ start, end: best + opt.forceCutOverlapSec / 2, overlapPrevSec: overlap });
      start = best - opt.forceCutOverlapSec / 2;
      overlap = opt.forceCutOverlapSec;
    }
    out.push({ start, end: r.end, overlapPrevSec: overlap });
  }
  return out;
}

export function buildChunks(regions: SpeechRegion[], probs: ArrayLike<number>, frameSec: number, opt: ChunkOptions): Chunk[] {
  const split = splitLongRegions(regions, probs, frameSec, opt);
  const chunks: Chunk[] = [];
  let cur: Chunk | null = null;
  let lastSrcEnd = 0;

  const close = () => {
    if (cur?.pieces.length) chunks.push(cur);
    cur = null;
  };

  for (const r of split) {
    const len = r.end - r.start;
    if (cur) {
      const c: Chunk = cur;
      const realGap = Math.max(0, r.start - lastSrcEnd);
      const gap = Math.min(realGap, opt.maxInnerGapSec);
      const fits = c.dstDuration + gap + len <= opt.maxSec;
      const far = realGap > (opt.maxJoinGapSec ?? Infinity);
      if (!fits || far || c.dstDuration >= opt.targetSec || r.overlapPrevSec > 0) close();
    }
    if (!cur) {
      cur = { index: chunks.length, pieces: [], dstDuration: 0, overlapPrevSec: r.overlapPrevSec };
      cur.pieces.push({ srcStart: r.start, srcEnd: r.end, dstStart: 0 });
      cur.dstDuration = len;
    } else {
      const c: Chunk = cur;
      const realGap = Math.max(0, r.start - lastSrcEnd);
      const last = c.pieces[c.pieces.length - 1]!;
      if (realGap <= opt.maxInnerGapSec) {
        // keep the real (short) gap audio: extend the previous piece
        last.srcEnd = r.end;
        c.dstDuration = last.dstStart + (last.srcEnd - last.srcStart);
      } else {
        const dstStart = c.dstDuration + opt.maxInnerGapSec; // inserted digital silence
        c.pieces.push({ srcStart: r.start, srcEnd: r.end, dstStart });
        c.dstDuration = dstStart + len;
      }
    }
    lastSrcEnd = r.end;
  }
  close();
  return chunks;
}

/** Index of the piece a chunk-audio time belongs to (a collapsed gap belongs to the next piece, as in mapTime). */
export function pieceIndex(chunk: Chunk, tDst: number): number {
  for (let i = 0; i < chunk.pieces.length; i++) {
    const p = chunk.pieces[i]!;
    if (tDst <= p.dstStart + (p.srcEnd - p.srcStart)) return i;
  }
  return Math.max(0, chunk.pieces.length - 1);
}

/** Map a time inside chunk audio back to meeting time. Times inside an inserted gap snap to the next piece. */
export function mapTime(chunk: Chunk, tDst: number): number {
  let prev: Piece | undefined;
  for (const p of chunk.pieces) {
    const pEnd = p.dstStart + (p.srcEnd - p.srcStart);
    if (tDst < p.dstStart) return p.srcStart; // in a collapsed gap
    if (tDst <= pEnd) return p.srcStart + (tDst - p.dstStart);
    prev = p;
  }
  return prev ? prev.srcEnd : 0;
}

/**
 * Render chunk audio: pieces copied from source, collapsed gaps as zeros.
 * `offsetSec`: track time of samples[0] (near-live keeps only the recent audio).
 */
export function renderChunk(samples: Float32Array, chunk: Chunk, sampleRate = 16000, offsetSec = 0): Float32Array {
  const out = new Float32Array(Math.ceil(chunk.dstDuration * sampleRate));
  const off = Math.round(offsetSec * sampleRate);
  for (const p of chunk.pieces) {
    const a = Math.max(0, Math.floor(p.srcStart * sampleRate) - off);
    const b = Math.min(samples.length, Math.ceil(p.srcEnd * sampleRate) - off);
    const o = Math.floor(p.dstStart * sampleRate);
    out.set(samples.subarray(a, Math.min(b, a + out.length - o)), o);
  }
  return out;
}
