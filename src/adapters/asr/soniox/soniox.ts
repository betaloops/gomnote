/**
 * AsrEngine adapter: Soniox async API (https://docs.soniox.com), one VAD chunk per request:
 *   POST /files (multipart "file") → POST /transcriptions {model, file_id, language_hints, context}
 *   → poll GET /transcriptions/{id} → GET /transcriptions/{id}/transcript → DELETE both.
 *
 * Why it is here: Soniox is a single multilingual model, so Vietnamese with English terms
 * mid-sentence is its normal case, not a decoder fighting `language=vi`.
 * - Language: `language_hints` (default vi + en), never a forced language.
 * - Tầng 1: off by default (`asr.soniox.useGlossary`, Soniox pulls look-alike speech onto
 *   listed terms). When on: the session glossary in `context.terms` (up to ~10k chars, the
 *   whole list, not whisper's 224-token cut), the prompt sentence in `context.text`.
 *   `asr.soniox.general` / `asr.soniox.terms` (fixed facts / terms from config, for lab
 *   experiments) are sent whenever set, glossary or not: `sonioxContext`.
 * - Timing: tokens carry start_ms/end_ms; they become per-word timings (`AsrSegment.words`)
 *   so splitAtGaps and the speaker split work as with whisper + DTW.
 *
 * PRIVACY: sends meeting audio to Soniox. Off by default (`asr.engine: "soniox"`). The file
 * and the transcription are deleted after every chunk (Soniox would keep them 30 days).
 */
import { HttpError } from "../../../core/errors.js";
import { setTimeout as sleep } from "node:timers/promises";
import type { Config } from "../../../core/config.js";
import type { AsrEngine, AsrRequest, AsrSegment, AsrSessionContext } from "../../../core/asr.js";

export interface SonioxOptions {
  baseUrl: string;
  model: string;
  languageHints: string[];
  apiKeyEnv: string;
  timeoutMs: number;
  pollMs: number;
  terms: string[];
  useGlossary: boolean;
  general: SonioxGeneral[];
  /** Fixed terms from config (`asr.soniox.terms`); `terms` above are the session glossary. */
  extraTerms: string[];
}

/** Soniox `context.general` entry: a short fact ("domain" → the user's field). */
export interface SonioxGeneral {
  key: string;
  value: string;
}

/** Transcript token (GET /transcriptions/{id}/transcript). */
export interface SonioxToken {
  text: string;
  start_ms: number;
  end_ms: number;
  confidence?: number;
  is_audio_event?: boolean | null;
  translation_status?: string | null;
}

interface Transcription {
  id: string;
  status: "queued" | "processing" | "completed" | "error";
  error_type?: string | null;
  error_message?: string | null;
}

/** Context limit is ~10,000 characters; keep a margin for the prompt text. */
const MAX_TERMS_CHARS = 8000;
const SENTENCE_END = /[.?!…]["”')\]]?$/;
/** A pause this long between words starts a new segment (chunks collapse silences to 1 s). */
const SEGMENT_GAP_SEC = 1.5;
/** Retries per HTTP call on 429 / 5xx / network errors. */
const ATTEMPTS = 3;

/**
 * Tokens → whisper-shaped segments. A word starts at a token with a leading space (Soniox
 * convention), or a letter right after sentence punctuation; sub-word pieces ("fan" "tastic")
 * and punctuation stay on their word. Word texts keep their leading space, like whisper's.
 * A segment ends at a sentence end or a long pause. Exported for tests.
 */
export function tokensToSegments(tokens: SonioxToken[]): AsrSegment[] {
  type Word = { text: string; start: number; end: number; p?: number };
  const words: Word[] = [];
  let prev = "";
  for (const t of tokens) {
    if (t.is_audio_event || t.translation_status === "translation") continue;
    if (!t.text) continue;
    const start = t.start_ms / 1000;
    const end = t.end_ms / 1000;
    const startsWord = !words.length || /^\s/.test(t.text) || (/[.?!…,;:]$/.test(prev) && /^\p{L}/u.test(t.text));
    // A word is as sure as its least sure piece; punctuation pieces do not count (domain/asr/confidence.ts).
    const p = typeof t.confidence === "number" && /[\p{L}\p{N}]/u.test(t.text) ? t.confidence : undefined;
    if (startsWord)
      words.push({ text: words.length && !/^\s/.test(t.text) ? ` ${t.text}` : t.text, start, end, ...(p !== undefined ? { p } : {}) });
    else {
      const w = words[words.length - 1]!;
      w.text += t.text;
      w.end = Math.max(w.end, end);
      if (p !== undefined) w.p = Math.min(w.p ?? 1, p);
    }
    prev = t.text;
  }

  const out: AsrSegment[] = [];
  let cur: Word[] = [];
  const flush = () => {
    if (!cur.length) return;
    const text = cur.map((w) => w.text).join("");
    if (text.trim()) out.push({ start: cur[0]!.start, end: cur[cur.length - 1]!.end, text, words: cur });
    cur = [];
  };
  for (const w of words) {
    const last = cur[cur.length - 1];
    if (last && w.start - last.end >= SEGMENT_GAP_SEC) flush();
    cur.push(w);
    if (SENTENCE_END.test(w.text.trim())) flush();
  }
  flush();
  return out;
}

/** Glossary terms that fit the context budget, in order (the selection is already ranked). */
function contextTerms(terms: string[], maxChars = MAX_TERMS_CHARS): string[] {
  const out: string[] = [];
  let n = 0;
  for (const t of new Set(terms.map((x) => x.trim()).filter(Boolean))) {
    if (n + t.length + 2 > maxChars) break;
    out.push(t);
    n += t.length + 2;
  }
  return out;
}

/**
 * Soniox `context` (https://docs.soniox.com/stt/concepts/context). `general` and `extraTerms`
 * come from config and are sent as given; `glossaryTerms` / `text` only when the caller has
 * tầng 1 on (useGlossary). Terms: config ones first, then the glossary, de-duplicated, within
 * the character budget. Empty entries are dropped; nothing to send → undefined.
 */
export function sonioxContext(o: {
  general?: SonioxGeneral[];
  extraTerms?: string[];
  glossaryTerms?: string[];
  text?: string;
}): Record<string, unknown> | undefined {
  const general = (o.general ?? [])
    .map((g) => ({ key: String(g?.key ?? "").trim(), value: String(g?.value ?? "").trim() }))
    .filter((g) => g.key && g.value);
  const terms = contextTerms([...(o.extraTerms ?? []), ...(o.glossaryTerms ?? [])]);
  const text = o.text?.trim();
  const context: Record<string, unknown> = {};
  if (general.length) context.general = general;
  if (terms.length) context.terms = terms;
  if (text) context.text = text;
  return Object.keys(context).length ? context : undefined;
}

export class SonioxEngine implements AsrEngine {
  readonly deterministic = true;
  readonly wordTimes = true;

  static fromConfig(cfg: Config, ctx: AsrSessionContext = {}): SonioxEngine {
    const c = cfg.asr.soniox;
    return new SonioxEngine({ ...c, terms: ctx.terms ?? [], extraTerms: c.terms });
  }

  constructor(private readonly o: SonioxOptions) {}

  get label(): string {
    return `soniox:${this.o.model}`;
  }

  private key(): string {
    const k = process.env[this.o.apiKeyEnv];
    if (!k) throw new Error(`Soniox: environment variable ${this.o.apiKeyEnv} is not set (API key)`);
    return k;
  }

  private url(p: string): string {
    return `${this.o.baseUrl.replace(/\/+$/, "")}${p}`;
  }

  /** One HTTP call, retried on 429 / 5xx / network errors. Returns parsed JSON (null for 204). */
  private async call<T>(method: string, p: string, body: FormData | object | undefined, signal: AbortSignal): Promise<T> {
    let lastErr: unknown;
    for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
      try {
        const isForm = body instanceof FormData;
        const r = await fetch(this.url(p), {
          method,
          headers: { Authorization: `Bearer ${this.key()}`, ...(body && !isForm ? { "content-type": "application/json" } : {}) },
          body: body === undefined ? undefined : body instanceof FormData ? body : JSON.stringify(body),
          signal,
        });
        if (r.ok) return (r.status === 204 ? null : await r.json()) as T;
        const text = (await r.text()).slice(0, 500);
        const err = new HttpError(r.status, `Soniox ${method} ${p} HTTP ${r.status}: ${text}`);
        if (r.status !== 429 && r.status < 500) throw err;
        lastErr = err;
      } catch (e) {
        if (e instanceof HttpError && e.status !== 429 && e.status < 500) throw e;
        if (signal.aborted) throw e;
        lastErr = e;
      }
      if (attempt < ATTEMPTS) await sleep(1000 * 2 ** (attempt - 1), undefined, { signal });
    }
    throw lastErr;
  }

  async start(): Promise<void> {
    this.key(); // fail fast on a missing key, before any audio is processed
  }

  async transcribe(wav: Buffer, req: AsrRequest = {}): Promise<AsrSegment[]> {
    const signal = AbortSignal.timeout(this.o.timeoutMs);
    let fileId: string | undefined;
    let txId: string | undefined;
    try {
      const form = new FormData();
      form.append("file", new Blob([new Uint8Array(wav)], { type: "audio/wav" }), "chunk.wav");
      fileId = (await this.call<{ id: string }>("POST", "/files", form, signal)).id;

      const g = this.o.useGlossary;
      const context = sonioxContext({
        general: this.o.general,
        extraTerms: this.o.extraTerms,
        glossaryTerms: g ? this.o.terms : [],
        text: g ? req.prompt : undefined,
      });
      const tx = await this.call<Transcription>(
        "POST",
        "/transcriptions",
        {
          model: this.o.model,
          file_id: fileId,
          language_hints: this.o.languageHints,
          ...(context ? { context } : {}),
        },
        signal,
      );
      txId = tx.id;

      let st = tx;
      while (st.status === "queued" || st.status === "processing") {
        await sleep(this.o.pollMs, undefined, { signal });
        st = await this.call<Transcription>("GET", `/transcriptions/${txId}`, undefined, signal);
      }
      if (st.status !== "completed") {
        throw new Error(`Soniox transcription failed: ${st.error_type ?? st.status}: ${st.error_message ?? ""}`);
      }
      const t = await this.call<{ tokens?: SonioxToken[] }>("GET", `/transcriptions/${txId}/transcript`, undefined, signal);
      return tokensToSegments(t.tokens ?? []);
    } finally {
      await this.cleanup(txId, fileId);
    }
  }

  /** Best effort: nothing of the meeting should stay on Soniox longer than the request. */
  private async cleanup(txId?: string, fileId?: string): Promise<void> {
    const del = async (p: string) => {
      try {
        const r = await fetch(this.url(p), {
          method: "DELETE",
          headers: { Authorization: `Bearer ${this.key()}` },
          signal: AbortSignal.timeout(10_000),
        });
        return r.status;
      } catch {
        return 0;
      }
    };
    // A transcription still processing refuses deletion (409); deleting its file makes it fail, then it can go.
    const first = txId ? await del(`/transcriptions/${txId}`) : 204;
    if (fileId) await del(`/files/${fileId}`);
    if (txId && first === 409) {
      await sleep(1000);
      await del(`/transcriptions/${txId}`);
    }
  }

  async stop(): Promise<void> {
    /* nothing held locally */
  }
}
