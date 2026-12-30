/**
 * Tầng 2 — ASR over VAD chunks, per track. Engine-agnostic (adapters/asr/engine.ts).
 */
import { encodeWavPcm16 } from "../adapters/audio/wav.js";
import { buildChunks, mapTime, pieceIndex, renderChunk, type Chunk, type ChunkOptions } from "../domain/vad/chunker.js";
import { runVad } from "../adapters/vad/silero.js";
import type { VadOptions } from "../domain/vad/regions.js";
import type { AsrEngine, AsrSegment } from "../core/asr.js";
import { filterSegments, overlapWords, type FilterResult } from "../domain/asr/hallucination.js";
import { doubtsOf, joinDoubts } from "../domain/asr/confidence.js";
import type { Pcm, Segment, Track } from "../core/types.js";

export interface TrackResult {
  track: Track;
  segments: Segment[];
  dropped: Segment[];
  stats: { audioSec: number; speechSec: number; chunks: number; retries: number; asrSec: number };
}

/**
 * Whisper sometimes puts a segment boundary inside a word: "… tăng ngân s" | "ách, CPA …".
 * A segment that starts a new word begins with a space; one that continues the
 * previous word does not. Move that leading fragment back onto the previous segment.
 * Works on raw engine text, before trimming.
 */
export function joinSplitWords(raw: AsrSegment[]): AsrSegment[] {
  const out = raw.map((s) => ({ ...s }));
  for (let i = 1; i < out.length; i++) {
    const prev = out[i - 1]!;
    const cur = out[i]!;
    if (!/\p{L}$/u.test(prev.text) || !/^\p{L}/u.test(cur.text)) continue;
    const m = /^\S+/.exec(cur.text)!;
    prev.text += m[0];
    cur.text = cur.text.slice(m[0].length);
    // Move the fragment's tokens along; if they do not add up to it, the timing is dropped.
    let k = 0;
    let acc = "";
    while (cur.words && k < cur.words.length && acc.length < m[0].length) acc += cur.words[k++]!.text;
    if (prev.words && cur.words && acc === m[0]) {
      prev.words = [...prev.words, ...cur.words.slice(0, k)];
      cur.words = cur.words.slice(k);
    } else {
      prev.words = undefined;
      cur.words = undefined;
    }
  }
  return out.filter((s) => s.text.trim());
}

/**
 * Pieces of a chunk are separated by collapsed silences: in meeting time they can be
 * a minute apart. Whisper may still emit one segment across such a gap, and its start
 * time then belongs to the first piece. Split such segments by word timing, so each
 * part lands at the time it was said. Segments without word timing are left as is.
 */
const MIN_GROUP_WORDS = 2;

/** Sentence end: . ? ! … : optionally followed by a closing quote/bracket. */
const SENTENCE_END = /[.?!…:]["”')\]]?$/;

/**
 * whisper-server wraps segments at 60 characters (see whisper-local MAX_LEN), so a
 * sentence arrives in pieces. Join a piece onto the previous one while that one has
 * not ended its sentence and they are close in meeting time (never across a long silence).
 */
export function joinSentences(segs: Segment[], o = { maxGapSec: 1.5, maxChars: 400 }): Segment[] {
  const out: Segment[] = [];
  for (const s of segs) {
    const prev = out[out.length - 1];
    if (
      prev &&
      prev.track === s.track &&
      !SENTENCE_END.test(prev.text) &&
      s.start - prev.end <= o.maxGapSec &&
      prev.text.length + s.text.length < o.maxChars
    ) {
      out[out.length - 1] = {
        ...prev,
        end: Math.max(prev.end, s.end),
        text: /^[,.;:?!…]/.test(s.text) ? prev.text + s.text : `${prev.text} ${s.text}`,
        words: prev.words && s.words ? [...prev.words, ...s.words] : undefined,
        doubt: joinDoubts(prev, s),
      };
    } else out.push({ ...s });
  }
  return out;
}

export function splitAtGaps(raw: AsrSegment[], chunk: Chunk): AsrSegment[] {
  if (chunk.pieces.length < 2) return raw;
  const out: AsrSegment[] = [];
  for (const s of raw) {
    // A whitespace-only token is the space before the next word (whisper splits " ảnh"
    // into " " + "ảnh"): carry it onto that word, never drop it ("hìnhảnh").
    const words: NonNullable<AsrSegment["words"]> = [];
    let pending = "";
    for (const w of s.words ?? []) {
      if (!w.text.trim()) {
        pending += w.text;
        continue;
      }
      words.push(pending ? { ...w, text: pending + w.text } : w);
      pending = "";
    }
    if (!words.length) {
      out.push(s);
      continue;
    }
    // Group consecutive words by piece. A token without a leading space continues a word: same group.
    const groups: (typeof words)[] = [];
    let curPiece = -1;
    for (const w of words) {
      const p = /^\s/.test(w.text) || !groups.length ? pieceIndex(chunk, (w.start + w.end) / 2) : curPiece;
      if (p !== curPiece || !groups.length) groups.push([]);
      groups[groups.length - 1]!.push(w);
      curPiece = p;
    }
    // The first word or two of a segment often gets an early time (seen with DTW too):
    // a group of ≤ MIN_GROUP_WORDS words is not trusted and joins its neighbour.
    const nWords = (g: typeof words) => g.filter((w, i) => i === 0 || /^\s/.test(w.text)).length;
    for (let i = 0; i < groups.length && groups.length > 1; ) {
      if (nWords(groups[i]!) > MIN_GROUP_WORDS) {
        i++;
        continue;
      }
      if (i + 1 < groups.length) {
        const t = groups[i + 1]![0]!.start;
        groups[i + 1] = [...groups[i]!.map((w) => ({ ...w, start: t, end: t })), ...groups[i + 1]!];
      } else groups[i - 1] = [...groups[i - 1]!, ...groups[i]!];
      groups.splice(i, 1);
    }
    // Not split: keep whisper's own text. Token texts can hold half a UTF-8 character
    // ("dư�" + "�i"), so a text rebuilt from them is only used when it is intact.
    if (groups.length === 1) {
      out.push({ ...s, start: groups[0]![0]!.start }); // the time still comes from the words
      continue;
    }
    if (words.some((w) => w.text.includes("\uFFFD"))) {
      out.push(s);
      continue;
    }
    // DTW gives one time per token (its start), so a part ends where the next one starts.
    groups.forEach((g, i) => {
      const end = i + 1 < groups.length ? groups[i + 1]![0]!.start : s.end;
      out.push({ ...s, start: g[0]!.start, end: Math.max(end, g[0]!.start), text: g.map((w) => w.text).join(""), words: g });
    });
  }
  return out;
}

/** Why a chunk was sent twice (known pitfall #3/#4). */
export type RetryReason = "loop" | "hallucination" | "sparse";

export interface ChunkResult {
  kept: Segment[];
  dropped: Segment[];
  retried: boolean;
  retryReason?: RetryReason;
  /** Seconds of speech VAD heard in the chunk. */
  speechSec: number;
  /** Segments the engine returned for the result that was kept (before the filter). */
  engineSegments: number;
}

/** Seconds of speech in the chunk (VAD), and of what survived the filter. */
export const speechSec = (chunk: Chunk) => chunk.pieces.reduce((a, p) => a + (p.srcEnd - p.srcStart), 0);
const keptSec = (f: FilterResult) => f.kept.reduce((a, s) => a + Math.max(0, s.end - s.start), 0);

/**
 * Whisper drifted into a known outro ("Hãy subscribe cho kênh…") over REAL speech: VAD heard
 * ≥ 4s of speech, the filter dropped a known hallucination, and what is left covers less than
 * half of the speech. Seen on the 17-min sample: ~70s of meeting lost at 06:03–06:39, while
 * another model heard speech there. Exported for tests.
 */
export function hallucinatedOverSpeech(chunk: Chunk, f: FilterResult): boolean {
  const speech = speechSec(chunk);
  if (speech < 4) return false;
  if (!f.dropped.some((s) => s.flags?.includes("known-hallucination") || s.flags?.includes("prompt-echo"))) return false;
  return keptSec(f) < speech * 0.5;
}

const wordCount = (f: FilterResult) => f.kept.reduce((a, s) => a + s.text.split(/\s+/).filter(Boolean).length, 0);

/** Speech this long with fewer words per second than this is suspect. Normal is ~3.2 (docs/design/asr.md, "Too few words"). */
const SPARSE_MIN_SPEECH_SEC = 8;
const SPARSE_WORDS_PER_SEC = 1.8;
/** How many times the words a retry must bring to replace the first result: slightly more words were often worse ones. */
const SPARSE_WIN = 1.5;

/**
 * Whisper shortened the speech, or skipped most of it, without a known phrase to give it away: 29s of speech came back
 * as one sentence of five words, with a segment that covers all of it. Exported for tests.
 */
export function tooFewWords(chunk: Chunk, f: FilterResult): boolean {
  const speech = speechSec(chunk);
  return speech >= SPARSE_MIN_SPEECH_SEC && wordCount(f) < speech * SPARSE_WORDS_PER_SEC;
}

/**
 * One chunk through the engine: split at collapsed gaps, map to meeting time, hallucination
 * filter (+ one retry on loops, on a hallucination over speech or on too few words), force-cut overlap removal,
 * sentence joining.
 * Shared by the batch pipeline and the near-live worker, so both give the same text.
 */
export async function transcribeChunk(
  track: Track,
  chunk: Chunk,
  audio: Float32Array,
  engine: AsrEngine,
  o: { prompt: string; prev?: Segment; idPrefix?: string; timeOffsetSec?: number },
): Promise<ChunkResult> {
  const wav = encodeWavPcm16(audio, 16000);
  const raw = await engine.transcribe(wav, { prompt: o.prompt });
  const off = o.timeOffsetSec ?? 0;
  const toSeg = (r: AsrSegment[]) =>
    joinSplitWords(splitAtGaps(r, chunk)).map((s, i): Segment => {
      const doubt = doubtsOf(s.words);
      return {
        id: `${track}-${o.idPrefix ?? ""}${String(chunk.index).padStart(4, "0")}-${String(i).padStart(2, "0")}`,
        track,
        start: off + mapTime(chunk, s.start),
        end: off + mapTime(chunk, s.end),
        text: s.text.trim(),
        avgLogprob: s.avgLogprob,
        noSpeechProb: s.noSpeechProb,
        words: s.words?.map((w) => ({ text: w.text, start: off + mapTime(chunk, w.start), ...(w.p !== undefined ? { p: w.p } : {}) })),
        ...(doubt ? { doubt } : {}),
      };
    });
  let engineSegments = raw.length;
  let f = filterSegments(toSeg(raw), o.prompt);
  let retried = false;

  const reason: RetryReason | null = f.looped
    ? "loop"
    : hallucinatedOverSpeech(chunk, f)
      ? "hallucination"
      : tooFewWords(chunk, f)
        ? "sparse"
        : null;
  if (reason && !engine.deterministic) {
    // Mìn #3/#4: decoding drifted (a loop, a YouTube outro over real speech, speech left out). Retry once:
    // no prompt (prompts can seed both), T=0.4. A hallucination retry wins only if it keeps
    // more speech, a sparse one only with clearly more words; otherwise the first result stands.
    retried = true;
    const retry = await engine.transcribe(wav, { temperature: 0.4 });
    const f2 = filterSegments(toSeg(retry));
    const better = reason === "loop" || (reason === "sparse" ? wordCount(f2) > wordCount(f) * SPARSE_WIN : keptSec(f2) > keptSec(f));
    if (!f2.looped && better) {
      f = f2;
      engineSegments = retry.length;
    }
  }

  // Force-cut overlap: drop words of this chunk that duplicate the end of the previous one.
  if (chunk.overlapPrevSec > 0 && f.kept.length && o.prev) {
    const first = f.kept[0]!;
    const k = overlapWords(o.prev.text, first.text);
    if (k > 0) {
      const rest = first.text.split(/\s+/).slice(k).join(" ");
      if (rest)
        f.kept[0] = { ...first, text: rest, words: undefined }; // tokens no longer match the text
      else f.kept.shift();
    }
  }
  return {
    kept: joinSentences(f.kept),
    dropped: f.dropped,
    retried,
    retryReason: retried ? reason! : undefined,
    speechSec: speechSec(chunk),
    engineSegments,
  };
}

/**
 * Speech regions minus time already transcribed (near-live). Leftover slivers shorter than
 * minSec are dropped: whisper hallucinates on tiny chunks (known pitfall #4), and a sliver next to a
 * covered range is almost always the same speech seen by a slightly different VAD pass.
 */
export function subtractCovered(
  regions: { start: number; end: number }[],
  covered: { start: number; end: number }[],
  minSec = 1,
): { start: number; end: number }[] {
  const cov = [...covered].sort((a, b) => a.start - b.start);
  const out: { start: number; end: number }[] = [];
  for (const r of regions) {
    let parts = [{ ...r }];
    for (const c of cov) {
      parts = parts.flatMap((p) => {
        if (c.end <= p.start || c.start >= p.end) return [p];
        const keep: { start: number; end: number }[] = [];
        if (c.start > p.start) keep.push({ start: p.start, end: c.start });
        if (c.end < p.end) keep.push({ start: c.end, end: p.end });
        return keep;
      });
    }
    out.push(...parts.filter((p) => p.end - p.start >= minSec));
  }
  return out;
}

/**
 * Without word times a segment across a collapsed silence cannot be split, and its text lands at the first moment. What
 * near-live left over is scattered over the meeting: a sentence said at 33:08 was put at 06:56. Same
 * limit as near-live, which sends its chunk after this much silence (live.flushSilenceSec).
 */
const MAX_JOIN_GAP_SEC = 8;

export async function transcribeTrack(
  track: Track,
  pcm: Pcm,
  engine: AsrEngine,
  o: {
    vadModel: string;
    vad: VadOptions;
    chunk: ChunkOptions;
    prompt: string;
    covered?: { start: number; end: number }[];
    /** Chunks done of the total: once at 0, then after every chunk (pipeline-events.ts). */
    onProgress?: (done: number, total: number) => void;
  },
  log: (m: string) => void,
): Promise<TrackResult> {
  const audioSec = pcm.samples.length / pcm.sampleRate;
  const vad = await runVad(pcm, o.vadModel, o.vad);
  const regions = o.covered?.length ? subtractCovered(vad.regions, o.covered) : vad.regions;
  const chunkOpt = engine.wordTimes ? o.chunk : { ...o.chunk, maxJoinGapSec: MAX_JOIN_GAP_SEC };
  const chunks = buildChunks(regions, vad.probs, vad.frameSec, chunkOpt);
  const speechSec = vad.regions.reduce((a, r) => a + (r.end - r.start), 0);
  const todo = regions.reduce((a, r) => a + (r.end - r.start), 0);
  log(
    `[${track}] ${audioSec.toFixed(0)}s audio, ${speechSec.toFixed(0)}s speech` +
      (o.covered?.length ? ` (${(speechSec - todo).toFixed(0)}s already transcribed near-live)` : "") +
      `, ${chunks.length} chunks`,
  );
  o.onProgress?.(0, chunks.length);

  const segments: Segment[] = [];
  const dropped: Segment[] = [];
  let retries = 0;
  const t0 = Date.now();

  for (const chunk of chunks) {
    const r = await transcribeChunk(track, chunk, renderChunk(pcm.samples, chunk), engine, {
      prompt: o.prompt,
      prev: segments[segments.length - 1],
    });
    if (r.retried) {
      retries++;
      log(`[${track}] chunk ${chunk.index + 1} at ${chunk.pieces[0]!.srcStart.toFixed(0)}s sent twice: ${r.retryReason}`);
    }
    segments.push(...r.kept);
    dropped.push(...r.dropped);
    const done = chunk.index + 1;
    o.onProgress?.(done, chunks.length);
    if (done % 5 === 0 || done === chunks.length) {
      const el = (Date.now() - t0) / 1000;
      log(`[${track}] chunk ${done}/${chunks.length} — ${el.toFixed(0)}s elapsed`);
    }
  }

  return {
    track,
    segments,
    dropped,
    stats: { audioSec, speechSec, chunks: chunks.length, retries, asrSec: (Date.now() - t0) / 1000 },
  };
}
