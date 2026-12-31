/** Shared pipeline types. Times are seconds from the start of the meeting. */

export type Track = "me" | "them" | "mixed";

/** Mono float32 PCM at 16 kHz. */
export interface Pcm {
  samples: Float32Array;
  sampleRate: 16000;
}

export interface Segment {
  /** Stable id across all layers — the alignment key for the dataset. */
  id: string;
  track: Track;
  start: number;
  end: number;
  text: string;
  /** Set by the hallucination filter / ASR quality checks. */
  flags?: string[];
  avgLogprob?: number;
  noSpeechProb?: number;
  /** MeetingSpeaker.id from voice identification (speaker/); absent on the "me" track unless people share the mic. */
  speaker?: string;
  /**
   * Live transcript only: a tentative name for who said it (adapters/speaker/live.ts). Sent to the app,
   * never written to live.jsonl or a note: the post-meeting pipeline names speakers itself.
   */
  hint?: SpeakerHint;
  /**
   * Whisper tokens with their time (meeting seconds, DTW: one time per token = its start).
   * Joined, they give `text`. Only lives between ASR and the speaker step (split at speaker
   * changes); stripped before the lexicon, dataset and notes.
   */
  words?: WordTime[];
  /**
   * Words the ASR engine was unsure of (probability < DOUBT_KEEP, domain/asr/confidence.ts), in text
   * order. Kept as word text, not offsets, so they survive layers that rewrite text: a word a
   * later layer replaced is simply no longer found (doubtRanges).
   */
  doubt?: Doubt[];
  /**
   * When each word of `text` is spoken: one start time (meeting seconds) per whitespace-separated
   * token, in order. Set last, on the final text (domain/output/word-times.ts); the player highlights by it.
   */
  wt?: number[];
}

/** Where a live tentative name comes from: a saved voice (CAM++ against voices.json). */
export interface SpeakerHint {
  name: string;
  source: "voice";
  /** Cosine to the saved voice. */
  similarity: number;
}

export interface WordTime {
  /** Raw token text, leading space included (" campaign"). */
  text: string;
  start: number;
  /** Engine probability of this token (whisper `probability`, Soniox `confidence`). */
  p?: number;
}

/** A word the engine was unsure of: its letters/digits as in the text ("pên"), and probability 0–1. */
export interface Doubt {
  w: string;
  p: number;
}

/**
 * One voice in one meeting, found by clustering speaker embeddings (adapters/speaker/diarize.ts).
 * Stored in <note>.note.json; the name comes from a known voice (voices.json) or the user.
 */
export interface MeetingSpeaker {
  /** "S1", "S2"… in order of first appearance. */
  id: string;
  track: Track;
  /** Shown while the speaker has no name: "Người mới 1", in English notes "Speaker 1" (fixed, so text using it can be renamed). */
  label: string;
  name: string | null;
  /** voices.json id this speaker matched or was named as. */
  voiceId: string | null;
  /** Cosine to the closest known voice (null: no voices yet). */
  similarity: number | null;
  /** Seconds of speech attributed to this speaker. */
  sec: number;
  /** Meeting-time range of a clean sample to listen to before naming. */
  clip: { start: number; end: number } | null;
  /** L2-normalised mean embedding (enrolled into voices.json when the user names the speaker). */
  centroid: number[];
}

export interface Correction {
  segmentId: string;
  layer: 3 | 4;
  from: string;
  to: string;
}

export interface Transcript {
  segments: Segment[];
  corrections: Correction[];
}
