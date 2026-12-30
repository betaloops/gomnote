/**
 * Which LLM to use (llm.provider). Resolution never loads a model: the pipeline
 * calls start() only after whisper is unloaded (RAM sequencing).
 */
import { modelGate } from "../models/ram.js";
import fs from "node:fs";
import path from "node:path";
import { CUSTOM, customHost, onThisComputer } from "../../core/custom.js";
import type { Config } from "../../core/config.js";
import { findModel, modelName } from "../models/registry.js";
import { AnthropicProvider } from "./anthropic/anthropic.js";
import { API_PROVIDER_IDS, API_PROVIDERS, apiModel, setApiModel, type ApiProviderId } from "./apis.js";
import { RELAY_ENV } from "../../core/cloud.js";
import { CloudLlmProvider, cloudLabel } from "./cloud/cloud.js";
import { ClaudeCodeProvider, findClaude } from "./claude-code/claude-code.js";
import { LlamaLocalProvider } from "./llama-local/llama-local.js";
import { chatModels, listModels, OpenAICompatProvider } from "./openai/openai.js";
import Anthropic from "@anthropic-ai/sdk";
import type { LLMProvider } from "../../core/llm.js";
import { APP } from "../../core/app.js";
import { t as tr } from "../../core/i18n/index.js";

export type LlmChoice =
  | { kind: ApiProviderId; label: string }
  | { kind: "local"; label: string; modelPath: string }
  | { kind: "claude-code"; label: string; command: string }
  | { kind: "cloud"; label: string; relay: string }
  | { kind: "custom"; label: string; baseUrl: string }
  | { kind: "none"; reason: string };

function localModelPath(cfg: Config): string {
  const m = findModel(cfg.llm.local.model);
  return m ? path.join(cfg.paths.modelsDir, m.file) : path.resolve(cfg.llm.local.model);
}

/** Why the local model cannot run (null = ready). */
export function localMissing(cfg: Config): string | null {
  if (!fs.existsSync(cfg.paths.llamaServer)) return tr("llama-server is not built (npm run setup:llama)");
  if (!fs.existsSync(localModelPath(cfg))) return tr("the model {model} is not downloaded", { model: modelName(cfg.llm.local.model) });
  return null;
}

function claudeMissing(cfg: Config): string {
  const c = cfg.llm.claudeCode.command;
  return c ? tr("Claude Code is not found at {path}", { path: c }) : tr("Claude Code is not installed (the claude command is not found)");
}

/** The LLM runs off this machine (no RAM to share with whisper): usable while recording (app/live-context.ts). */
export function isRemoteLlm(c: LlmChoice): boolean {
  return c.kind === "custom" ? !onThisComputer(c.baseUrl) : c.kind !== "local" && c.kind !== "none";
}

/** Use model `m` with the chosen provider (CLI --llm-model); false: that provider has no model to choose here. */
export function setChoiceModel(cfg: Config, kind: LlmChoice["kind"], m: string): boolean {
  if (kind === "claude-code") {
    cfg.llm.claudeCode.model = m;
    return true;
  }
  if (kind === "cloud") {
    cfg.llm.cloud.model = m;
    return true;
  }
  if (kind === "custom") {
    cfg.llm.custom.model = m;
    return true;
  }
  if (kind === "anthropic" || kind === "openai") {
    setApiModel(cfg, kind, m);
    return true;
  }
  return false;
}

/** Cheap, side-effect-free: used by the pipeline and by the app to show what will run. */
export function resolveLlm(cfg: Config, env: NodeJS.ProcessEnv = process.env): LlmChoice {
  const p = cfg.llm.provider;
  // An explicit "anthropic" without a key still goes to the SDK (it has other credential sources).
  if (p === "anthropic") return { kind: "anthropic", label: apiModel(cfg, "anthropic") };
  if (p === "claude-code") {
    // Only when chosen ("auto" never picks it). Not installed → no summary, the transcript survives (like a missing key).
    const command = findClaude(cfg.llm.claudeCode.command, env);
    if (!command) return { kind: "none", reason: claudeMissing(cfg) };
    return { kind: "claude-code", label: `claude-code:${cfg.llm.claudeCode.model}`, command };
  }
  if (p === "cloud") {
    // Only when chosen, and only from the app: it sets the variable while the account may use this (app/cloud-llm.ts).
    const relay = env[RELAY_ENV];
    if (!relay) return { kind: "none", reason: tr("{app} AI needs an account with Pro, signed in in the app", { app: APP.name }) };
    return { kind: "cloud", label: cloudLabel(cfg.llm.cloud.model), relay };
  }
  if (p === "custom") {
    // Only when chosen. No key is fine: a server on this computer rarely has one.
    const { baseUrl, model } = cfg.llm.custom;
    if (!baseUrl) return { kind: "none", reason: tr("the custom service has no base URL yet") };
    if (!model) return { kind: "none", reason: tr("no model is chosen for {host} yet", { host: customHost(baseUrl) }) };
    return { kind: "custom", label: model, baseUrl };
  }
  if (p === "openai") {
    // Not a throw: this runs after ASR, and the transcript must survive a missing key.
    if (!env[API_PROVIDERS[p].env]) return { kind: "none", reason: tr("{env} is not set", { env: API_PROVIDERS[p].env }) };
    return { kind: p, label: apiModel(cfg, p) };
  }
  if (p === "auto") {
    const withKey = API_PROVIDER_IDS.find((id) => env[API_PROVIDERS[id].env]);
    if (withKey) return { kind: withKey, label: apiModel(cfg, withKey) };
  }
  const missing = localMissing(cfg);
  // Not a throw either: a computer may have only the speech model (app/onboarding.ts, plan "speech").
  if (p === "local" && missing) return { kind: "none", reason: missing };
  if (missing) return { kind: "none", reason: tr("no API key, and {reason}", { reason: missing }) };
  return { kind: "local", label: `local:${cfg.llm.local.model}`, modelPath: localModelPath(cfg) };
}

/** One factory per API provider (apis.ts): adding a provider = an adapter, a row in API_PROVIDERS and one here. */
const API_FACTORIES: Record<ApiProviderId, (cfg: Config, env: NodeJS.ProcessEnv) => LLMProvider> = {
  anthropic: (cfg, env) => new AnthropicProvider(apiModel(cfg, "anthropic"), env[API_PROVIDERS.anthropic.env]),
  openai: (cfg, env) => {
    const c = cfg.llm.openai;
    return new OpenAICompatProvider({
      name: API_PROVIDERS.openai.name,
      baseUrl: c.baseUrl,
      model: c.model,
      apiKey: env[API_PROVIDERS.openai.env] ?? "",
      timeoutMs: c.timeoutMs,
    });
  },
};

/** Stages as for the API models: layer 4 on, the summary in one pass. */
export const customProvider = (baseUrl: string, model: string, apiKey: string, timeoutMs: number): LLMProvider =>
  new OpenAICompatProvider({ name: customHost(baseUrl), baseUrl, model, apiKey, timeoutMs, looseJson: true });

export function createProvider(cfg: Config, choice: LlmChoice, env: NodeJS.ProcessEnv = process.env): LLMProvider | null {
  if (choice.kind === "none") return null;
  if (choice.kind === "claude-code") {
    const c = cfg.llm.claudeCode;
    // Tầng 4 on and the summary in one pass: the defaults, as for the API models.
    return new ClaudeCodeProvider({ command: choice.command, model: c.model, timeoutMs: c.timeoutMs, env });
  }
  if (choice.kind === "cloud") return new CloudLlmProvider({ relay: choice.relay, ...cfg.llm.cloud });
  if (choice.kind === "custom")
    return customProvider(choice.baseUrl, cfg.llm.custom.model, env[CUSTOM.text.keyEnv] ?? "", cfg.llm.custom.timeoutMs);
  if (choice.kind !== "local") return API_FACTORIES[choice.kind](cfg, env);
  const m = findModel(cfg.llm.local.model);
  if (m && m.kind !== "llm") throw new Error(`${cfg.llm.local.model} is not an LLM model`);
  const p = new LlamaLocalProvider(cfg.paths.llamaServer, choice.modelPath, choice.label, cfg.llm.local);
  p.reserveRam = modelGate(cfg, "llm", cfg.llm.local.model, choice.modelPath);
  // How the pipeline uses this model (provider.ts ProviderStages); API providers keep the defaults.
  const l = cfg.llm.local;
  p.stages = { refine: l.refine, ...(l.outline ? { outline: { effort: l.outlineEffort } } : {}) };
  return p;
}

/** Models the provider offers for this key (GET /models; "Kiểm tra key" in the app). Chat models only for OpenAI. */
export async function listApiModels(cfg: Config, p: ApiProviderId, key: string): Promise<string[]> {
  if (p === "anthropic") {
    const page = await new Anthropic({ apiKey: key, maxRetries: 0, timeout: 15_000 }).models.list({ limit: 100 });
    return page.data.map((m) => m.id);
  }
  return chatModels(await listModels(cfg.llm.openai.baseUrl, key));
}
