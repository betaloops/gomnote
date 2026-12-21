/**
 * Tentative speaker names while recording, from saved voices.
 *
 *   "them" audio (as the live worker reads it) → AudioRing + Silero probabilities
 *   live segment → VAD speech inside it → 1.5 s windows → CAM++ → mean → best saved voice
 *
 * Each segment is judged on its own: no clustering (that needs the whole meeting, and labels
 * would jump between chunks). So it can only name people already in voices.json; anyone else
 * stays "Họ" until the post-meeting pipeline clusters the meeting and names it properly.
 *
 * The name is a hint for the app (Segment.hint). It never goes to live.jsonl, the note or the
 * voice store: voices.json is only read (reloaded when it changes, e.g. a voice named in the
 * app during the recording).
 *
 * The "me" track is the user and is never looked at.
 * The pure parts (AudioRing, speechInSpan, pickVoice) are unit-tested; the tagger adds models.
 */
import fs from "node:fs";
import type { Config } from "../../core/config.js";
import { resolveModelPath } from "../models/registry.js";
import type { RecorderTrack } from "../../core/recorder.js";
import { probsToRegions, type SpeechRegion, type VadOptions } from "../../domain/vad/regions.js";
import { cosine, l2norm } from "../../domain/speaker/vector.js";
import type { Voice } from "../../core/data.js";
import type { Segment, SpeakerHint } from "../../core/types.js";
import { SileroStream, VAD_FRAME_SEC } from "../vad/silero.js";
import { speakerWindows } from "./diarize.js";
import { SpeakerEmbedder } from "./embed.js";
import { VoiceRepo } from "../storage/voices.js";

const RATE = 16000;
const FRAME = Math.round(VAD_FRAME_SEC * RATE);
/** A long segment is judged on this many windows at most (spread over it): ~19 ms each. */
const MAX_WINDOWS = 24;

/**
 * The last `keepSec` of a track: audio and VAD probabilities, addressed by track sample
 * (0 = start of the part file). Pure.
 */
export class AudioRing {
  private chunks: Float32Array[] = [];
  /** Track sample of chunks[0][0]. */
  private startSample = 0;
  /** Samples pushed in total = track sample after the newest one. */
  total = 0;
  /** VAD probability per 512-sample frame; probs[0] is frame `firstFrame`. */
  private probs: number[] = [];
  private firstFrame = 0;

  constructor(private readonly keepSamples: number) {}

  push(pcm: Float32Array): void {
    if (!pcm.length) return;
    this.chunks.push(pcm);
    this.total += pcm.length;
    let held = this.total - this.startSample;
    while (this.chunks.length > 1 && held - this.chunks[0]!.length >= this.keepSamples) {
      const c = this.chunks.shift()!;
      this.startSample += c.length;
      held -= c.length;
    }
    const dropFrames = Math.floor(this.startSample / FRAME) - this.firstFrame;
    if (dropFrames > 0) {
      this.probs.splice(0, dropFrames);
      this.firstFrame += dropFrames;
    }
  }

  /** Probabilities of the frames after the ones already pushed (the VAD runs over the same audio). */
  pushProbs(p: ArrayLike<number>): void {
    for (let i = 0; i < p.length; i++) this.probs.push(p[i]!);
  }

  /** Audio [from, to) in track samples, or null when part of it is gone or not here yet. */
  audio(from: number, to: number): Float32Array | null {
    if (from < this.startSample || to > this.total || to <= from) return null;
    const out = new Float32Array(to - from);
    let at = this.startSample;
    for (const c of this.chunks) {
      const a = Math.max(from, at);
      const b = Math.min(to, at + c.length);
      if (b > a) out.set(c.subarray(a - at, b - at), a - from);
      at += c.length;
      if (at >= to) break;
    }
    return out;
  }

  /** Probabilities of frames [from, to) (clamped to what is held), and the first frame's index. */
  frames(from: number, to: number): { first: number; probs: number[] } {
    const a = Math.max(from, this.firstFrame);
    const b = Math.min(to, this.firstFrame + this.probs.length);
    return { first: a, probs: b > a ? this.probs.slice(a - this.firstFrame, b - this.firstFrame) : [] };
  }
}

/**
 * Speech regions inside [start, end) (track seconds), from frame probabilities that begin at
 * `firstSec` and reach a little past both ends (so the VAD's padding and hangover see context).
 */
export function speechInSpan(probs: number[], firstSec: number, vad: VadOptions, start: number, end: number): SpeechRegion[] {
  return probsToRegions(probs, VAD_FRAME_SEC, vad, probs.length * VAD_FRAME_SEC)
    .map((r) => ({ start: Math.max(start, firstSec + r.start), end: Math.min(end, firstSec + r.end) }))
    .filter((r) => r.end > r.start);
}

/**
 * The saved voice this embedding is: the best one at or above `threshold` and ahead of the
 * second best by `margin` (two close voices = not sure = no name). Null otherwise.
 */
export function pickVoice(
  embedding: ArrayLike<number>,
  voices: Voice[],
  o: { threshold: number; margin: number },
): { voice: Voice; similarity: number; next: number | null } | null {
  let best: Voice | null = null;
  let s1 = -Infinity;
  let s2 = -Infinity;
  for (const v of voices) {
    const s = cosine(embedding, v.centroid);
    if (s > s1) {
      s2 = s1;
      s1 = s;
      best = v;
    } else if (s > s2) s2 = s;
  }
  if (!best || s1 < o.threshold || s1 - s2 < o.margin) return null;
  return { voice: best, similarity: s1, next: Number.isFinite(s2) ? s2 : null };
}

/** At most `max` windows, evenly spread (a long monologue does not need all of them). */
export function spread<T>(xs: T[], max: number): T[] {
  if (xs.length <= max) return xs;
  return Array.from({ length: max }, (_, i) => xs[Math.floor((i * xs.length) / max)]!);
}

export class LiveVoiceTagger {
  private ring: AudioRing;
  private embedder: SpeakerEmbedder | null = null;
  private voices: Voice[] = [];
  private voicesMtime = -1;
  private named = 0;
  private looked = 0;
  private byName = new Map<string, number>();

  private constructor(
    private readonly cfg: Config,
    private readonly vad: SileroStream,
    private readonly offsetSec: number,
    private readonly log: (m: string) => void,
    keepSec: number,
  ) {
    this.ring = new AudioRing(keepSec * RATE);
  }

  /**
   * Null when turned off or the models are missing (then the live transcript says "Họ" as
   * before). `offsetSec` = meeting time of the part's t=0. `keepSec` covers the worst latency
   * a segment can arrive with (near-live degrades past 3 min).
   */
  static async create(cfg: Config, offsetSec: number, log: (m: string) => void, keepSec = 300): Promise<LiveVoiceTagger | null> {
    if (!cfg.speakers.enabled || !cfg.speakers.live.enabled) return null;
    try {
      resolveModelPath(cfg.speakers.model, cfg.paths.modelsDir);
      const vad = await SileroStream.create(resolveModelPath("silero-vad", cfg.paths.modelsDir));
      return new LiveVoiceTagger(cfg, vad, offsetSec, log, keepSec);
    } catch (e) {
      log(`live: speaker names off: ${(e as Error).message}`);
      return null;
    }
  }

  /** Every bit of audio the worker reads from a track, in order. Only "them" is kept. */
  async push(track: RecorderTrack, pcm: Float32Array): Promise<void> {
    if (track !== "them" || !pcm.length) return;
    this.ring.push(pcm);
    this.ring.pushProbs(await this.vad.push(pcm));
  }

  /** The same segments, those of "them" with a `hint` when a saved voice is clear. */
  async tag(segments: Segment[]): Promise<Segment[]> {
    if (!segments.some((s) => s.track === "them")) return segments;
    this.reloadVoices();
    if (!this.voices.length) return segments;
    const out: Segment[] = [];
    for (const s of segments) {
      if (s.track !== "them") {
        out.push(s);
        continue;
      }
      const hint = await this.hintFor(s).catch((e: Error) => {
        this.log(`live: speaker embed failed: ${e.message}`);
        return null;
      });
      out.push(hint ? { ...s, hint } : s);
    }
    return out;
  }

  private reloadVoices(): void {
    let mtime = 0;
    try {
      mtime = fs.statSync(this.cfg.paths.voicesFile).mtimeMs;
    } catch {
      /* no store yet */
    }
    if (mtime === this.voicesMtime) return;
    this.voicesMtime = mtime;
    this.voices = new VoiceRepo(this.cfg.paths.voicesFile, this.cfg.speakers.model).load().voices;
    this.log(`live: ${this.voices.length} saved voice(s) for speaker names`);
  }

  private async hintFor(s: Segment): Promise<SpeakerHint | null> {
    const sc = this.cfg.speakers;
    const start = s.start - this.offsetSec;
    const end = s.end - this.offsetSec;
    // Frames a second beyond each end: context for the VAD's padding and hangover.
    const f = this.ring.frames(Math.floor((start - 1) / VAD_FRAME_SEC), Math.ceil((end + 1) / VAD_FRAME_SEC));
    if (!f.probs.length) return null;
    const regions = speechInSpan(f.probs, f.first * VAD_FRAME_SEC, this.cfg.vad, start, end);
    const speech = regions.reduce((a, r) => a + r.end - r.start, 0);
    if (speech < sc.live.minSpeechSec) return null;
    const windows = spread(speakerWindows(regions, sc.windowSec, sc.hopSec), MAX_WINDOWS);
    if (!windows.length) return null;
    this.looked++;
    this.embedder ??= await SpeakerEmbedder.create(resolveModelPath(sc.model, this.cfg.paths.modelsDir));
    const sum = new Float32Array(192);
    let n = 0;
    for (const w of windows) {
      const pcm = this.ring.audio(Math.round(w.start * RATE), Math.round(w.end * RATE));
      if (!pcm) continue; // fell out of the ring (very late segment)
      const e = await this.embedder.embed(pcm);
      for (let i = 0; i < sum.length; i++) sum[i] = sum[i]! + e[i]!;
      n++;
    }
    if (!n) return null;
    const m = pickVoice(l2norm(sum), this.voices, sc.live);
    if (!m) return null;
    this.named++;
    this.byName.set(m.voice.name, (this.byName.get(m.voice.name) ?? 0) + 1);
    return { name: m.voice.name, source: "voice", similarity: Math.round(m.similarity * 1000) / 1000 };
  }

  async release(): Promise<void> {
    if (this.looked) {
      const who = [...this.byName].map(([k, v]) => `${k} ${v}`).join(", ");
      this.log(`live: speaker names: ${this.named}/${this.looked} segment(s) named${who ? ` (${who})` : ""}`);
    }
    await this.vad.release();
    await this.embedder?.release();
  }
}
