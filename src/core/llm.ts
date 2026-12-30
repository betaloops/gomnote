/**
 * Swappable LLM interface: Anthropic API (anthropic.ts) or a local model behind
 * llama-server (llama-local.ts). Callers construct and start a provider only
 * AFTER the whisper server is stopped (RAM sequencing), and stop it in `finally`.
 */
import type { z } from "zod";

/** Language of the summary (config llm.summaryLanguage): "auto" = the one the transcript is mostly in. */
export const SUMMARY_LANGUAGES = ["auto", "vi", "en"] as const;
export type SummaryLanguage = (typeof SUMMARY_LANGUAGES)[number];

export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

/**
 * How the pipeline uses a provider; it asks this instead of checking which provider it is.
 * Unset fields: tầng 4 on, summary in one pass (what the API models do).
 */
export interface ProviderStages {
  /** Tầng 4 (refine). Off for a small local model that makes more wrong edits than right ones (config.ts llm.local.refine). */
  refine?: boolean;
  /** Summary in passes, an outline of the topics first at this effort: small models drop topics in one pass. */
  outline?: { effort: Effort };
}

/** What one request used, as the service counted it. */
export interface LlmUsage {
  inTokens: number;
  /** Thinking included. */
  outTokens: number;
  /** US dollars, when the service says so (OpenRouter). */
  cost?: number;
  /** Who did the work behind a service that resells models. */
  by?: string;
}

export interface LLMProvider {
  readonly name: string;
  /** Model label written into the note, e.g. "claude-opus-5-5" or "local:qwen3.5-9b". */
  readonly label: string;
  readonly stages?: ProviderStages;
  /** Where the provider writes a line about a call it had to redo; set by the pipeline (stages/llm.ts). */
  log?: (m: string) => void;
  /** Told once per request, a cut answer that is asked for again included. Set only by `summarize --trace`; not every provider tells. */
  onUsage?: (u: LlmUsage) => void;
  /** Load the model (local providers). */
  start?(): Promise<void>;
  /** Unload it. Safe to call more than once. */
  stop?(): Promise<void>;
  /**
   * Input budget in tokens for providers with a small context window. Unset = large
   * enough for any meeting; callers split long inputs when it is set (summarize.ts).
   */
  readonly maxInputTokens?: number;
  countTokens?(text: string): Promise<number>;
  /** Structured JSON output validated against a zod schema. */
  json<T extends z.ZodType>(req: { system: string; user: string; schema: T; effort: Effort }): Promise<z.infer<T>>;
  /** Free-form text (markdown) output, streamed under the hood. */
  text(req: { system: string; user: string; effort: Effort }): Promise<string>;
}
