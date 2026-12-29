/**
 * Soniox real-time WebSocket API: the protocol, nothing about a recording. The live worker that streams a
 * recording through it (tail of the opus files, VAD gate, live.jsonl, app events) is pipeline/live/soniox-rt.ts.
 *
 *   open → first frame = stream config (JSON) → audio frames (s16le, binary) … → "" (end of audio)
 *   ← { tokens: final (never change) + non-final (replaced on every message), final_audio_proc_ms, finished? }
 *
 * `RtTranscript` turns the token messages of one connection into segments: final tokens close at a sentence end or an
 * endpoint (`<end>`, a pause), ~2–5 s after speech; non-final tokens are the tentative text.
 */
import type { Config } from "../../../core/config.js";
import { sonioxContext, tokensToSegments, type SonioxToken } from "./soniox.js";

export const RT_SAMPLE_RATE = 16000;
/** A message carries at most ~2 MB of audio; stay well under it. */
const MAX_FRAME_BYTES = 256 * 1024;
/** No audio for this long (the capture is being reopened): send a keepalive, or Soniox closes the stream. */
export const RT_KEEPALIVE_MS = 5000;
const SENTENCE_END = /[.?!…]["”')\]]?$/;
/** Close a segment without punctuation once its finals span this long. */
const MAX_PENDING_SEC = 15;

export interface RtToken extends SonioxToken {
  is_final?: boolean;
}

/** One server message (fields this code reads). */
export interface RtMessage {
  tokens?: RtToken[];
  final_audio_proc_ms?: number;
  total_audio_proc_ms?: number;
  finished?: boolean;
  error_code?: number;
  error_type?: string;
  error_message?: string;
}

const isMarker = (t: RtToken) => t.text === "<end>" || t.text === "<fin>";

/** The API key from the environment (the app passes it to its children); undefined = not set. */
export function sonioxRtKey(cfg: Config): string | undefined {
  return process.env[cfg.asr.soniox.apiKeyEnv] || undefined;
}

/** A socket to the real-time endpoint, authenticated. */
export function openRtSocket(url: string, key: string): WebSocket {
  return new WebSocket(url, { headers: { Authorization: `Bearer ${key}` } } as unknown as string[]);
}

/** First frame of a stream. `glossary`: session terms and prompt sentence (tầng 1), when they are sent. */
export function rtStreamConfig(cfg: Config, glossary?: { terms: string[]; text: string }): Record<string, unknown> {
  const c = cfg.asr.soniox;
  const context = sonioxContext({ general: c.general, extraTerms: c.terms, glossaryTerms: glossary?.terms ?? [], text: glossary?.text });
  return {
    model: c.rtModel,
    audio_format: "pcm_s16le",
    sample_rate: RT_SAMPLE_RATE,
    num_channels: 1,
    language_hints: c.languageHints,
    enable_endpoint_detection: true,
    ...(context ? { context } : {}),
  };
}

/** A server message, or null when it is not JSON. */
export function parseRtMessage(data: unknown): RtMessage | null {
  try {
    return JSON.parse(String(data)) as RtMessage;
  } catch {
    return null;
  }
}

/** Audio in frames under the size limit. */
export function sendRtAudio(ws: WebSocket, b: Buffer): void {
  for (let i = 0; i < b.length; i += MAX_FRAME_BYTES) ws.send(b.subarray(i, i + MAX_FRAME_BYTES));
}

export function sendRtKeepalive(ws: WebSocket): void {
  ws.send(JSON.stringify({ type: "keepalive" }));
}

/** End of audio: Soniox sends the last finals, then `finished`. */
export function sendRtEnd(ws: WebSocket): void {
  ws.send("");
}

/** Float32 [-1, 1] → s16le. */
export function toPcm16(f: Float32Array): Buffer {
  const b = Buffer.alloc(f.length * 2);
  for (let i = 0; i < f.length; i++) b.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(f[i]! * 32767))), i * 2);
  return b;
}

/**
 * Pure token bookkeeping for one connection. Times out are track seconds (baseSec + ms/1000).
 */
export class RtTranscript {
  /** Final tokens not yet closed into a segment. */
  private finals: RtToken[] = [];
  private nonFinal: RtToken[] = [];
  /** Track second up to which segments were emitted (covered for the pipeline). */
  coveredSec: number;

  constructor(readonly baseSec: number) {
    this.coveredSec = baseSec;
  }

  /**
   * One server message. Returns the segments to close now and the covered range they span.
   * `final_audio_proc_ms` is how far Soniox has finalized: after an endpoint everything up to
   * it is covered, even the silence after the last word.
   */
  push(
    tokens: RtToken[],
    finalAudioMs?: number,
  ): { segments: ReturnType<typeof tokensToSegments>; covered?: { start: number; end: number } } {
    this.nonFinal = tokens.filter((t) => !t.is_final);
    // An endpoint closes everything final before it, punctuated or not.
    let cut = -1;
    for (const t of tokens) {
      if (!t.is_final) continue;
      if (isMarker(t)) cut = this.finals.length - 1;
      else this.finals.push(t);
    }
    const endpoint = cut >= 0 && cut === this.finals.length - 1 && !this.nonFinal.length;
    // Otherwise: after the last sentence end, or all of it after a long run without punctuation.
    for (let i = this.finals.length - 1; i > cut; i--) {
      if (SENTENCE_END.test(this.finals[i]!.text.trim())) {
        cut = i;
        break;
      }
    }
    const f = this.finals;
    if (cut < f.length - 1 && f.length && (f[f.length - 1]!.end_ms - f[cut + 1]!.start_ms) / 1000 >= MAX_PENDING_SEC) cut = f.length - 1;
    return this.close(cut, endpoint ? finalAudioMs : undefined);
  }

  /** End of stream: close every final token; covered up to what Soniox finalized. */
  flush(finalAudioMs?: number): ReturnType<RtTranscript["push"]> {
    this.nonFinal = [];
    return this.close(this.finals.length - 1, finalAudioMs);
  }

  private close(cut: number, coverToMs?: number): ReturnType<RtTranscript["push"]> {
    const take = cut >= 0 ? this.finals.splice(0, cut + 1) : [];
    const segments = tokensToSegments(take).map((s) => ({
      ...s,
      start: this.baseSec + s.start,
      end: this.baseSec + s.end,
      words: s.words?.map((w) => ({ ...w, start: this.baseSec + w.start, end: this.baseSec + w.end })),
    }));
    let end = this.coveredSec;
    if (segments.length) end = Math.max(end, segments[segments.length - 1]!.end);
    if (coverToMs !== undefined) end = Math.max(end, this.baseSec + coverToMs / 1000);
    // Never cover audio whose finals are still pending.
    if (this.finals.length) end = Math.min(end, this.baseSec + this.finals[0]!.start_ms / 1000);
    if (end <= this.coveredSec && !segments.length) return { segments };
    const covered = { start: this.coveredSec, end: Math.max(end, this.coveredSec) };
    this.coveredSec = covered.end;
    return { segments, covered };
  }

  /** Tentative text: finals not yet in a segment + the current non-finals. Null when nothing is pending. */
  partial(): { start: number; text: string } | null {
    const toks = [...this.finals, ...this.nonFinal].filter((t) => !isMarker(t) && !t.is_audio_event);
    const text = toks
      .map((t) => t.text)
      .join("")
      .trim();
    if (!text) return null;
    return { start: this.baseSec + toks[0]!.start_ms / 1000, text };
  }
}
