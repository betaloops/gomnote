/**
 * Schema of the merged runtime config (src/core/config.ts: defaults ← config.json ← CLI flags).
 *
 * `interface Config` in config.ts stays the documented source (every field's why is written there);
 * this schema checks values at run time. The two cannot drift: `_sameShape` below fails to compile
 * when a field is added, removed or retyped on one side only.
 *
 * config.json is not versioned (the app writes single keys into it, settings.ts): a field that changes
 * meaning gets an idempotent rewrite of the raw file, run on every load (CONFIG_FIXES).
 */
import { z } from "zod";
import type { Config } from "../config.js";
import { ASR_ENGINES, MEETING_LANGUAGES } from "../asr.js";
import { SUMMARY_LANGUAGES } from "../llm.js";

const effort = z.enum(["low", "medium", "high", "xhigh", "max"]);
const nonNeg = z.number().nonnegative();
const pos = z.number().positive();
const int = z.number().int();
const ms = z.number().int().nonnegative();

export const ConfigSchema = z.object({
  paths: z.object({
    modelsDir: z.string(),
    whisperServer: z.string(),
    llamaServer: z.string(),
    glossaryFiles: z.array(z.string()),
    glossaryStarter: z.string(),
    lexiconFiles: z.array(z.string()),
    outputDir: z.string(),
    datasetDir: z.string(),
    recordingsDir: z.string(),
    runDir: z.string(),
    voicesFile: z.string(),
    micWatch: z.string(),
  }),
  echo: z.object({ enabled: z.boolean(), minPeak: pos, aboveNoiseDb: z.number(), cutDb: pos }),
  speakers: z.object({
    enabled: z.boolean(),
    model: z.string(),
    windowSec: pos,
    hopSec: pos,
    clusterThreshold: z.number().min(-1).max(1),
    matchThreshold: z.number().min(-1).max(1),
    minSpeakerSec: nonNeg,
    splitMinSec: nonNeg,
    splitMinWords: int.nonnegative(),
    live: z.object({
      enabled: z.boolean(),
      threshold: z.number().min(-1).max(1),
      margin: nonNeg,
      minSpeechSec: nonNeg,
    }),
  }),
  live: z.object({
    enabled: z.boolean(),
    thresholdMs: ms,
    recoverMs: ms,
    flushSilenceSec: nonNeg,
    termHints: z.boolean(),
    autoContext: z.boolean(),
  }),
  ram: z.object({ reserveMb: nonNeg }),
  asr: z.object({
    engine: z.enum(ASR_ENGINES),
    model: z.string().min(1),
    // A fixed list by design (ADR 0004): whisper must never auto-detect.
    language: z.enum(MEETING_LANGUAGES),
    // Mìn #2: ggml spinning threads make whisper 5–200× slower above 4.
    threads: int.min(1).max(4, "asr.threads > 4: ggml spinning threads make whisper 5–200× slower. Keep ≤ 4."),
    usePrompt: z.boolean(),
    promptTokenBudget: int.positive(),
    promptText: z.string(),
    beamSize: int.min(1),
    cloud: z.object({
      baseUrl: z.string(),
      model: z.string(),
      models: z.array(z.string()),
      apiKeyEnv: z.string(),
      timeoutMs: ms,
    }),
    hosted: z.object({ model: z.string(), timeoutMs: ms }),
    soniox: z.object({
      baseUrl: z.string(),
      model: z.string(),
      languageHints: z.array(z.string()),
      apiKeyEnv: z.string(),
      timeoutMs: ms,
      pollMs: ms,
      realtime: z.boolean(),
      rtUrl: z.string(),
      rtModel: z.string(),
      rtMaxLagSec: nonNeg,
      rtIdleCloseMeSec: nonNeg,
      useGlossary: z.boolean(),
      general: z.array(z.object({ key: z.string(), value: z.string() })),
      terms: z.array(z.string()),
    }),
  }),
  vad: z.object({
    threshold: z.number().min(0).max(1),
    redemptionMs: ms,
    minSpeechMs: ms,
    speechPadMs: ms,
  }),
  chunk: z.object({
    targetSec: pos,
    maxSec: pos,
    forceCutOverlapSec: nonNeg,
    maxInnerGapSec: nonNeg,
  }),
  layers: z.object({
    lexicon: z.boolean(),
    refine: z.boolean(),
    summarize: z.boolean(),
  }),
  llm: z.object({
    provider: z.enum(["auto", "anthropic", "openai", "local", "claude-code", "cloud", "custom"]),
    model: z.string(),
    openai: z.object({ baseUrl: z.string(), model: z.string(), timeoutMs: ms }),
    claudeCode: z.object({ command: z.string(), model: z.string(), timeoutMs: ms }),
    cloud: z.object({ model: z.string(), timeoutMs: ms }),
    custom: z.object({ baseUrl: z.string(), model: z.string(), models: z.array(z.string()), timeoutMs: ms }),
    local: z.object({
      model: z.string(),
      contextSize: int.positive(),
      maxOutputTokens: int.positive(),
      threads: int.min(1),
      timeoutMs: ms,
      thinking: z.boolean(),
      thinkingTokens: int.positive(),
      refine: z.boolean(),
      outline: z.boolean(),
      outlineEffort: effort,
      minTokPerSec: nonNeg,
      minPromptTokPerSec: nonNeg,
    }),
    refineEffort: effort,
    summaryEffort: effort,
    summaryLanguage: z.enum(SUMMARY_LANGUAGES),
    termHints: z.boolean(),
    refineWindow: int.positive(),
    refineContext: int.nonnegative(),
    refineSystem: z.string(),
    summarySystem: z.string(),
  }),
  meetingDetect: z.object({
    enabled: z.boolean(),
    minSec: nonNeg,
    endGraceSec: nonNeg,
    apps: z.array(z.object({ name: z.string(), bundle: z.string() })),
    browsers: z.array(z.object({ name: z.string(), mic: z.string(), app: z.string() })),
    webMeetings: z.array(
      z.object({
        name: z.string(),
        url: z.string().refine(validRegex, "not a valid regular expression"),
      }),
    ),
  }),
  ui: z.object({ language: z.enum(["vi", "en", "system"]), dock: z.boolean(), menuBar: z.boolean() }),
  sync: z.object({ mine: z.boolean(), terms: z.boolean(), templates: z.boolean(), contacts: z.boolean(), keys: z.boolean() }),
  profile: z.object({ name: z.string(), about: z.string() }),
  update: z.object({ check: z.boolean(), install: z.boolean(), restart: z.boolean() }),
  dataset: z.object({ enabled: z.boolean(), copyAudio: z.boolean() }),
});

function validRegex(s: string): boolean {
  try {
    new RegExp(s);
    return true;
  } catch {
    return false;
  }
}

// Compile-time: the schema and `interface Config` describe the same thing.
type Same<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
const _sameShape: Same<z.infer<typeof ConfigSchema>, Config> = true;
void _sameShape;

/** One idempotent fix of a config.json field, applied to the raw file object before merging. */
export interface ConfigFix {
  what: string;
  apply(raw: Record<string, unknown>): void;
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

export const CONFIG_FIXES: ConfigFix[] = [
  {
    what: "llm.cloud.model named a model of a provider before the project's own models had versions: back to the default one",
    apply: ({ llm }) => {
      const cloud = isObject(llm) ? llm.cloud : undefined;
      if (isObject(cloud) && /^(claude|gpt)-/.test(String(cloud.model))) delete cloud.model;
    },
  },
];

/** Apply CONFIG_FIXES to a parsed config.json (mutates and returns it). */
export function fixConfigFile(raw: Record<string, unknown>): Record<string, unknown> {
  for (const f of CONFIG_FIXES) f.apply(raw);
  return raw;
}
