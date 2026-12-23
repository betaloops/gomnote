/**
 * Cloud LLM providers the app offers (llm.provider). One table so the pipeline, the CLI and
 * the app agree on names, key variables and where each provider's model id lives in config.
 */
import type { Config } from "../../core/config.js";

export type ApiProviderId = "anthropic" | "openai";

export interface ApiProviderInfo {
  /** Shown in the app and in warnings. */
  name: string;
  /** Environment variable the CLI reads the key from (the app sets it on its children). */
  env: string;
  /** Field in secrets.json (app/settings.ts KeyStore). */
  keyField: string;
  /** Where to get a key, shown under the key field. */
  console: string;
  /**
   * The models the app offers, few on purpose (the provider lists dozens); any other one through "Enter another name…".
   * Each needs a price in app/model-prices.ts.
   */
  suggested: string[];
}

/** Order = "auto" preference when several keys are present. */
export const API_PROVIDERS: Record<ApiProviderId, ApiProviderInfo> = {
  anthropic: {
    name: "Anthropic",
    env: "ANTHROPIC_API_KEY",
    keyField: "anthropicApiKey",
    console: "console.anthropic.com",
    suggested: ["claude-sonnet-5-5", "claude-opus-5-6", "claude-opus-5-5", "claude-haiku-5-5"],
  },
  openai: {
    name: "OpenAI",
    env: "OPENAI_API_KEY",
    keyField: "openaiApiKey",
    console: "platform.openai.com",
    suggested: ["gpt-6.2-astra", "gpt-6.2-sol", "gpt-6-luna"],
  },
};

export const API_PROVIDER_IDS = Object.keys(API_PROVIDERS) as ApiProviderId[];

export function isApiProvider(v: unknown): v is ApiProviderId {
  return typeof v === "string" && v in API_PROVIDERS;
}

/** Model id the provider uses. Anthropic keeps `llm.model` (older config files). */
export function apiModel(cfg: Config, p: ApiProviderId): string {
  return p === "anthropic" ? cfg.llm.model : cfg.llm[p].model;
}

/** Use model `m` with provider `p` (CLI --llm-model). */
export function setApiModel(cfg: Config, p: ApiProviderId, m: string): void {
  if (p === "anthropic") cfg.llm.model = m;
  else cfg.llm[p].model = m;
}

/** Path of that model id in config.json, for the app's writer. */
export function apiModelPath(p: ApiProviderId): string[] {
  return p === "anthropic" ? ["llm", "model"] : ["llm", p, "model"];
}
