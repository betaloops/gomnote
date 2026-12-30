/** The ASR engine interface and its data (adapters/asr/engine.ts says what each engine is). The pipeline only ever talks to AsrEngine. */

export interface AsrSegment {
  /** Seconds, relative to the start of the submitted chunk. */
  start: number;
  end: number;
  text: string;
  avgLogprob?: number;
  noSpeechProb?: number;
  /** Per-token timing when the engine gives it (whisper-server verbose_json). Text keeps its leading space. */
  words?: { text: string; start: number; end: number; p?: number }[];
}

export interface AsrRequest {
  /** Tầng 1 initial prompt. */
  prompt?: string;
  /** 0 normally; the loop-retry uses 0.4 (known pitfall #3). */
  temperature?: number;
}

export interface AsrEngine {
  /** e.g. "whisper-local:large-v3", recorded in the note and run.json. */
  readonly label: string;
  /** Load the model / check the endpoint. Called once per run. */
  start(): Promise<void>;
  transcribe(wav: Buffer, req?: AsrRequest): Promise<AsrSegment[]>;
  /** Free everything (a local engine's RAM must be back before the LLM stage). */
  stop(): Promise<void>;
  /**
   * Same audio → same text, temperature ignored: the loop/hallucination retry (known pitfall #3/#4)
   * would only pay for the same answer twice, so it is skipped. Read after a chunk: an engine may learn it with the first answer.
   */
  readonly deterministic?: boolean;
  /**
   * Every segment comes with word times, so one that spans a collapsed silence can be split (splitAtGaps). Absent = not promised:
   * the pipeline then never puts speech from far-apart moments in one chunk.
   */
  readonly wordTimes?: boolean;
}

/** Per-run context for engines that take it as data rather than in a prompt (Soniox `context.terms`). */
export interface AsrSessionContext {
  /** The session's glossary terms (tầng 1), all of them: not cut to whisper's prompt budget. */
  terms?: string[];
}

/** Engine ids, in the order the docs list them. `asr.engine` (config type and schema) is one of these. */
/** Meeting languages speech recognition can be forced to; "vi" includes English terms mixed in. Never auto-detected (ADR 0004). */
export const MEETING_LANGUAGES = ["vi", "en"] as const;
export type MeetingLanguage = (typeof MEETING_LANGUAGES)[number];

export const ASR_ENGINES = ["whisper-local", "openai-compatible", "soniox", "hosted"] as const;

export type AsrEngineId = (typeof ASR_ENGINES)[number];

/**
 * How to talk about the configured engine (logs, app text): local engines load a model on this
 * Mac, cloud engines connect and send audio out. Never hard-code "whisper" / "trên máy" in
 * user-facing text; read it from here.
 */
export interface AsrInfo {
  engine: AsrEngineId;
  cloud: boolean;
  /** "Whisper large-v3", "Soniox", or the endpoint host. */
  name: string;
}
