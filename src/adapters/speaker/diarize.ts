/**
 * Who spoke when, and who that is.
 *
 *   VAD regions → 1.5 s windows (hop 0.75 s) → CAM++ embedding per window
 *   → clustering (one cluster = one voice) → match clusters to named voices (voices.json)
 *   → each transcript segment is cut where the speaker changes (word timing, splitBySpeaker);
 *     a segment without usable word timing takes the speaker with most window overlap.
 *
 * Runs after ASR (whisper unloaded) and before the LLM, so the summary sees names.
 * Only tracks with several people: "them", "mixed", and "me" when people share the mic (pipeline/stages/text.ts sharedMic).
 * The pure parts (windows, assignment, clip choice) are unit-tested; the driver only adds
 * the model.
 */
import fs from "node:fs";
import path from "node:path";
import { encodeWavPcm16 } from "../audio/wav.js";
import type { Config } from "../../core/config.js";
import { resolveModelPath } from "../models/registry.js";
import type { MeetingSpeaker, Pcm, Segment, Track } from "../../core/types.js";
import { runVad } from "../vad/silero.js";
import type { SpeechRegion } from "../../domain/vad/regions.js";
import { cosine, l2norm } from "../../domain/speaker/vector.js";
import { clusterEmbeddings } from "../../domain/speaker/cluster.js";
import { SpeakerEmbedder } from "./embed.js";
import { matchVoices } from "../../domain/speaker/voices.js";
import { VoiceRepo } from "../storage/voices.js";
import { doubtsIn } from "../../domain/asr/confidence.js";

export interface Span {
  start: number;
  end: number;
}

/** Embedding windows inside speech regions. Regions shorter than `minSec` are skipped. */
export function speakerWindows(regions: SpeechRegion[], windowSec: number, hopSec: number, minSec = 1.0): Span[] {
  const out: Span[] = [];
  for (const r of regions) {
    const d = r.end - r.start;
    if (d < minSec) continue;
    if (d <= windowSec) {
      out.push({ start: r.start, end: r.end });
      continue;
    }
    let s = r.start;
    for (; s + windowSec < r.end - 1e-6; s += hopSec) out.push({ start: s, end: s + windowSec });
    out.push({ start: r.end - windowSec, end: r.end });
  }
  return out;
}

/**
 * Speaker index per segment: most overlap with that speaker's windows; a segment that
 * overlaps no window (short reply, "dạ") takes the nearest window in time.
 */
export function assignByOverlap(segments: Span[], windows: Span[], labels: number[]): number[] {
  return segments.map((seg) => {
    const votes = new Map<number, number>();
    let nearest = -1;
    let nearestGap = Infinity;
    for (let i = 0; i < windows.length; i++) {
      const w = windows[i]!;
      const o = Math.min(w.end, seg.end) - Math.max(w.start, seg.start);
      if (o > 0) votes.set(labels[i]!, (votes.get(labels[i]!) ?? 0) + o);
      const gap = Math.max(0, w.start - seg.end, seg.start - w.end);
      if (gap < nearestGap) {
        nearestGap = gap;
        nearest = i;
      }
    }
    if (votes.size) return [...votes.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]![0];
    return nearest >= 0 ? labels[nearest]! : -1;
  });
}

/**
 * A sample to listen to: the run of consecutive windows of this speaker that is long and
 * close to its centroid (clearly this person, no one else), at most `maxSec`.
 */
export function pickClip(windows: Span[], labels: number[], speaker: number, sims: number[], maxSec = 6): Span | null {
  let best: { span: Span; score: number } | null = null;
  let i = 0;
  while (i < windows.length) {
    if (labels[i] !== speaker) {
      i++;
      continue;
    }
    let j = i;
    let simSum = sims[i]!;
    while (j + 1 < windows.length && labels[j + 1] === speaker && windows[j + 1]!.start <= windows[j]!.end + 0.05) {
      j++;
      simSum += sims[j]!;
    }
    const span = { start: windows[i]!.start, end: Math.min(windows[j]!.end, windows[i]!.start + maxSec) };
    const score = (simSum / (j - i + 1)) * (span.end - span.start);
    if (!best || score > best.score) best = { span, score };
    i = j + 1;
  }
  return best?.span ?? null;
}

export interface SplitOptions {
  /** A part shorter than this (seconds) is not trusted and joins its neighbour. */
  minPartSec: number;
  /** Likewise for a part with fewer words. */
  minPartWords: number;
}

interface TimedWord {
  text: string;
  start: number;
  end: number;
}

/**
 * The segment's words with a time span each, or null when the tokens do not add up to the
 * text (a layer rewrote it, a loop was collapsed, a token holds half a UTF-8 character).
 * A token without a leading space continues the word before it; a whitespace-only token
 * is the space before the next word. A word ends where the next one starts (DTW gives one
 * time per token).
 */
export function timedWords(seg: Segment): TimedWord[] | null {
  if (!seg.words?.length) return null;
  const joined = seg.words.map((w) => w.text).join("");
  if (joined.includes("\uFFFD") || joined.replace(/\s+/g, " ").trim() !== seg.text.replace(/\s+/g, " ").trim()) return null;
  const out: { text: string; start: number }[] = [];
  let pending = "";
  let t = seg.start;
  for (const w of seg.words) {
    if (!w.text.trim()) {
      pending += w.text;
      continue;
    }
    t = Math.min(Math.max(w.start, t, seg.start), seg.end); // DTW times can step back a little
    if (!out.length || /^\s/.test(pending + w.text)) out.push({ text: pending + w.text, start: t });
    else out[out.length - 1]!.text += pending + w.text;
    pending = "";
  }
  if (!out.length) return null;
  out[0]!.start = seg.start;
  return out.map((w, i) => ({ ...w, end: i + 1 < out.length ? out[i + 1]!.start : seg.end }));
}

/**
 * Cut a segment where the speaker changes. Whisper keeps a reply and the sentence before it
 * in one segment ("…gửi file trước thứ sáu nhé. Dạ vâng em gửi luôn"), and a whole segment
 * then went to whoever spoke more of it.
 *
 * Each word takes the window whose centre is nearest (among windows overlapping it): windows
 * overlap by half, so this resolves a change to about a quarter window. Then parts that are
 * too short to trust, or that no window covers, join their longer neighbour. Returns null
 * when the segment has no usable word timing or no window at all; the caller falls back to
 * assignByOverlap.
 */
export function splitBySpeaker(seg: Segment, windows: Span[], labels: number[], o: SplitOptions): { seg: Segment; label: number }[] | null {
  const words = timedWords(seg);
  if (!words) return null;
  const centre = windows.map((w) => (w.start + w.end) / 2);
  const wordLabel = words.map((w) => {
    const mid = (w.start + w.end) / 2;
    let best = -1;
    let gap = Infinity;
    for (let i = 0; i < windows.length; i++) {
      if (windows[i]!.end <= w.start || windows[i]!.start >= w.end) continue;
      const g = Math.abs(centre[i]! - mid);
      if (g < gap) {
        gap = g;
        best = labels[i]!;
      }
    }
    return best;
  });
  // Runs of one label.
  type Run = { label: number; from: number; to: number };
  let runs: Run[] = [];
  wordLabel.forEach((l, i) => {
    const last = runs[runs.length - 1];
    if (last && last.label === l) last.to = i;
    else runs.push({ label: l, from: i, to: i });
  });
  const sec = (r: Run) => words[r.to]!.end - words[r.from]!.start;
  const weak = (r: Run) => r.label < 0 || sec(r) < o.minPartSec || r.to - r.from + 1 < o.minPartWords;
  while (runs.length > 1) {
    // The weakest run first: unknown before short, then the shortest.
    let k = -1;
    for (let i = 0; i < runs.length; i++) {
      if (!weak(runs[i]!)) continue;
      if (k < 0) {
        k = i;
        continue;
      }
      const unknown = runs[i]!.label < 0;
      const kUnknown = runs[k]!.label < 0;
      if ((unknown && !kUnknown) || (unknown === kUnknown && sec(runs[i]!) < sec(runs[k]!))) k = i;
    }
    if (k < 0) break;
    const left = runs[k - 1];
    const right = runs[k + 1];
    const into = !left ? right! : !right ? left : left.label >= 0 && (right.label < 0 || sec(left) >= sec(right)) ? left : right;
    if (into === left) left.to = runs[k]!.to;
    else right!.from = runs[k]!.from;
    runs.splice(k, 1);
    // Neighbours that now share a label become one run.
    runs = runs.reduce<Run[]>((acc, r) => {
      const last = acc[acc.length - 1];
      if (last && last.label === r.label) last.to = r.to;
      else acc.push({ ...r });
      return acc;
    }, []);
  }
  if (runs.length === 1) return runs[0]!.label < 0 ? null : [{ seg, label: runs[0]!.label }];
  // Character offset of each word in the joined text, so each part keeps its own doubts.
  const full = words.map((w) => w.text).join("");
  const at: number[] = [];
  let n = 0;
  for (const w of words) {
    at.push(n);
    n += w.text.length;
  }
  return runs.map((r, i) => {
    const doubt = doubtsIn(full, seg.doubt, at[r.from]!, at[r.to]! + words[r.to]!.text.length);
    return {
      label: r.label,
      seg: {
        ...seg,
        id: i === 0 ? seg.id : `${seg.id}.${i}`,
        start: i === 0 ? seg.start : words[r.from]!.start,
        end: i + 1 < runs.length ? words[runs[i + 1]!.from]!.start : seg.end,
        text: words
          .slice(r.from, r.to + 1)
          .map((w) => w.text)
          .join("")
          .trim(),
        // The part's own words, so the note can still time them (domain/output/word-times.ts).
        words: words.slice(r.from, r.to + 1).map((w) => ({ text: w.text, start: w.start })),
        doubt,
      },
    };
  });
}

/**
 * One voice alone on the mic is the user: it stays "Me", without a speaker. Only from two voices on is the mic shared.
 */
export function meWhenAlone(speakers: MeetingSpeaker[], segments: Segment[]): SpeakerResult {
  const mine = speakers.filter((s) => s.track === "me");
  if (mine.length !== 1) return { speakers, segments };
  return {
    speakers: speakers.filter((s) => s !== mine[0]),
    segments: segments.map((s) => {
      if (s.speaker !== mine[0]!.id) return s;
      const { speaker: _, ...rest } = s;
      return rest;
    }),
  };
}

export interface SpeakerResult {
  speakers: MeetingSpeaker[];
  /** Segments with `speaker` set, cut at speaker changes (new objects; others untouched). */
  segments: Segment[];
}

/**
 * Cluster, match and assign. `tracks` are the multi-speaker tracks with their decoded audio.
 * Writes one WAV sample per speaker into `clipDir` (<id>.wav).
 */
export async function identifySpeakers(
  cfg: Config,
  tracks: { track: Track; pcm: Pcm }[],
  segments: Segment[],
  clipDir: string,
  log: (m: string) => void,
): Promise<SpeakerResult> {
  const sc = cfg.speakers;
  const modelPath = resolveModelPath(sc.model, cfg.paths.modelsDir);
  const vadModel = resolveModelPath("silero-vad", cfg.paths.modelsDir);
  const store = new VoiceRepo(cfg.paths.voicesFile, sc.model).load();
  fs.rmSync(clipDir, { recursive: true, force: true }); // samples of an earlier run of this note
  const embedder = await SpeakerEmbedder.create(modelPath);
  const speakers: MeetingSpeaker[] = [];
  /** Replacement for each segment of a multi-speaker track: its parts, each with a speaker. */
  const bySeg = new Map<string, Segment[]>();
  const split = { minPartSec: sc.splitMinSec, minPartWords: sc.splitMinWords };
  try {
    for (const { track, pcm } of tracks) {
      const vad = await runVad(pcm, vadModel, cfg.vad);
      const windows = speakerWindows(vad.regions, sc.windowSec, sc.hopSec);
      if (!windows.length) continue;
      const embs: Float32Array[] = [];
      for (const w of windows) {
        embs.push(await embedder.embed(pcm.samples.subarray(Math.round(w.start * 16000), Math.round(w.end * 16000))));
      }
      const weights = windows.map((w, i) => (i + 1 < windows.length ? Math.min(w.end, windows[i + 1]!.start) : w.end) - w.start);
      const labels = clusterEmbeddings(embs, weights, { threshold: sc.clusterThreshold, minSec: sc.minSpeakerSec });
      const k = labels.length ? Math.max(...labels) + 1 : 0;
      const centroids: Float32Array[] = [];
      const secs: number[] = [];
      for (let c = 0; c < k; c++) {
        const sum = new Float32Array(embs[0]!.length);
        let sec = 0;
        labels.forEach((l, i) => {
          if (l !== c) return;
          for (let d = 0; d < sum.length; d++) sum[d] = sum[d]! + embs[i]![d]!;
          sec += weights[i]!;
        });
        centroids.push(l2norm(sum));
        secs.push(sec);
      }
      const matches = matchVoices(centroids, store.voices, sc.matchThreshold);
      const sims = embs.map((e, i) => cosine(e, centroids[labels[i]!]!));
      const ids: string[] = [];
      for (let c = 0; c < k; c++) {
        const id = `S${speakers.length + 1}`;
        ids.push(id);
        const m = matches[c]!;
        speakers.push({
          id,
          track,
          label: "",
          name: m.voice?.name ?? null,
          voiceId: m.voice?.id ?? null,
          similarity: m.similarity === null ? null : Math.round(m.similarity * 1000) / 1000,
          sec: Math.round(secs[c]!),
          clip: pickClip(windows, labels, c, sims),
          centroid: Array.from(centroids[c]!, (x) => Math.round(x * 1e6) / 1e6),
        });
      }
      const trackSegs = segments.filter((s) => s.track === track);
      const assigned = assignByOverlap(trackSegs, windows, labels);
      let cuts = 0;
      let untimed = 0;
      trackSegs.forEach((s, i) => {
        const parts = splitBySpeaker(s, windows, labels, split);
        if (parts) {
          cuts += parts.length - 1;
          bySeg.set(
            s.id,
            parts.map((p) => ({ ...p.seg, speaker: ids[p.label]! })),
          );
        } else {
          if (!timedWords(s)) untimed++;
          if (assigned[i]! >= 0) bySeg.set(s.id, [{ ...s, speaker: ids[assigned[i]!]! }]);
        }
      });
      log(
        `speakers [${track}]: ${windows.length} windows → ${k} voice(s): ` +
          speakers
            .filter((s) => s.track === track)
            .map((s) => `${s.id} ${s.sec}s${s.name ? ` = ${s.name}` : ""}${s.similarity !== null ? ` (${s.similarity.toFixed(2)})` : ""}`)
            .join(", ") +
          `; ${cuts} cut(s) at speaker changes` +
          (untimed ? `, ${untimed}/${trackSegs.length} segment(s) without word timing` : ""),
      );
      // Samples to listen to before naming.
      fs.mkdirSync(clipDir, { recursive: true });
      for (const sp of speakers.filter((s) => s.track === track && s.clip)) {
        const a = Math.round(sp.clip!.start * 16000);
        const b = Math.round(sp.clip!.end * 16000);
        fs.writeFileSync(path.join(clipDir, `${sp.id}.wav`), encodeWavPcm16(pcm.samples.slice(a, b), 16000));
      }
    }
  } finally {
    await embedder.release();
  }
  // Drop speakers no segment ended up with (their windows lost every vote).
  const used = new Set([...bySeg.values()].flatMap((parts) => parts.map((p) => p.speaker!)));
  const r = meWhenAlone(
    speakers.filter((s) => used.has(s.id)),
    segments.flatMap((s) => bySeg.get(s.id) ?? [s]),
  );
  for (const s of speakers) if (!r.speakers.includes(s)) fs.rmSync(path.join(clipDir, `${s.id}.wav`), { force: true });
  // Fixed labels for the unnamed ones: "Người mới 1", "Người mới 2"… (named ones keep a label too).
  let n = 0;
  for (const sp of r.speakers) sp.label = sp.name ? sp.name : `Người mới ${++n}`;
  return r;
}
