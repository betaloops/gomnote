/**
 * ASR engine interface. The pipeline only ever talks to this.
 *
 * Every engine is an HTTP endpoint: audio (one VAD chunk, 16 kHz mono WAV)
 * goes out as a multipart POST, JSON segments come back. Local engines run as
 * a server on 127.0.0.1 with a random port; cloud engines are a remote URL.
 * Switching engine = switching `asr.engine` in config (benchmarking 4 engines
 * must never need a refactor).
 *
 * Adapters (ASR_ENGINE_DEFS at the end says what the rest of the code may know about each):
 *   whisper-local      whisper.cpp `whisper-server` child process (default)
 *   openai-compatible  any `/audio/transcriptions` endpoint (OpenAI-style), "Custom" in the app (core/custom.ts).
 *                      Sends audio off the machine, unless the address is on it.
 *   soniox             Soniox async API (vi + en hints, glossary as context terms).
 *                      Sends audio off the machine.
 *   hosted             the project's own service, for accounts with Pro (docs/design/cloud-llm.md).
 *                      Sends audio off the machine.
 */
import type { Config } from "../../core/config.js";
import { ownModelName } from "../../core/cloud.js";
import { customHost, onThisComputer } from "../../core/custom.js";
import { modelLabel } from "../models/registry.js";
import { ASR_ENGINES, type AsrSegment, type AsrEngine, type AsrSessionContext, type AsrEngineId, type AsrInfo } from "../../core/asr.js";

/** Raw segment shape shared by whisper-server and OpenAI verbose_json. */
export interface VerboseJsonSegment {
  start: number;
  end: number;
  text: string;
  avg_logprob?: number;
  no_speech_prob?: number;
  // t_dtw: centiseconds, -1 without DTW. probability: whisper-server's token.p (absent from OpenAI).
  words?: { word: string; start?: number; end?: number; t_dtw?: number; probability?: number }[];
}

export function fromVerboseJson(segments: VerboseJsonSegment[] | undefined): AsrSegment[] {
  return (segments ?? []).map((s) => ({
    start: s.start,
    end: s.end,
    text: s.text,
    avgLogprob: s.avg_logprob,
    noSpeechProb: s.no_speech_prob,
    words: s.words?.every((w) => typeof w.start === "number" && typeof w.end === "number")
      ? s.words.map((w) => ({
          text: w.word,
          ...(w.t_dtw != null && w.t_dtw >= 0 ? { start: w.t_dtw / 100, end: w.t_dtw / 100 } : { start: w.start!, end: w.end! }),
          ...(typeof w.probability === "number" ? { p: w.probability } : {}),
        }))
      : undefined,
  }));
}

/**
 * Everything the rest of the code may know about an engine. The pipeline, the live worker and the app
 * ask this, never `asr.engine === "<id>"`: adding an engine = an adapter + one entry in ASR_ENGINE_DEFS.
 */
export interface AsrEngineDef {
  describe(cfg: Config): Omit<AsrInfo, "engine">;
  /** Whether tầng 1 (prompt sentence + session terms) reaches the engine; `why` goes to the run log when not. */
  promptUse(cfg: Config): { sent: true } | { sent: false; why: string };
  /** Engine settings worth a line in the run log (fixed context from config…). */
  logLines?(cfg: Config): string[];
  create(cfg: Config, ctx: AsrSessionContext): Promise<AsrEngine>;
  /**
   * True when the engine streams while recording instead of near-live chunks (the runner is in pipeline/live/,
   * worker.ts REALTIME). Absent or false = near-live.
   */
  realtime?(cfg: Config): boolean;
  /** Registry models (adapters/models/registry.ts) the engine needs on this machine; none for a cloud engine. */
  models?(cfg: Config): string[];
}

export const ASR_ENGINE_DEFS: Record<AsrEngineId, AsrEngineDef> = {
  "whisper-local": {
    describe: (cfg) => ({ cloud: false, name: `Whisper ${modelLabel(cfg.asr.model)}` }),
    promptUse: () => ({ sent: true }),
    models: (cfg) => [cfg.asr.model],
    create: async (cfg) => (await import("./whisper-local/whisper-local.js")).WhisperLocalEngine.fromConfig(cfg),
  },
  "openai-compatible": {
    describe: (cfg) => {
      const { baseUrl } = cfg.asr.cloud;
      return { cloud: !onThisComputer(baseUrl), name: customHost(baseUrl) || "OpenAI-compatible" };
    },
    promptUse: () => ({ sent: true }),
    create: async (cfg) => (await import("./openai-compatible/openai-compatible.js")).OpenAICompatibleEngine.fromConfig(cfg),
  },
  soniox: {
    describe: () => ({ cloud: true, name: "Soniox" }),
    // Off by default (config.ts asr.soniox.useGlossary): Soniox pulls look-alike speech onto listed terms.
    promptUse: (cfg) => (cfg.asr.soniox.useGlossary ? { sent: true } : { sent: false, why: "Soniox, asr.soniox.useGlossary=false" }),
    logLines: (cfg) => {
      const c = cfg.asr.soniox;
      if (!c.general.length && !c.terms.length) return [];
      return [
        `soniox context (config): general [${c.general.map((x) => `${x.key}=${x.value}`).join("; ")}], terms [${c.terms.join(", ")}]`,
      ];
    },
    create: async (cfg, ctx) => (await import("./soniox/soniox.js")).SonioxEngine.fromConfig(cfg, ctx),
    realtime: (cfg) => cfg.asr.soniox.realtime,
  },
  hosted: {
    describe: (cfg) => ({ cloud: true, name: ownModelName("speech", cfg.asr.hosted.model) }),
    // Always sent; the server drops it when the model behind the version does better without.
    promptUse: () => ({ sent: true }),
    create: async (cfg) => (await import("./hosted/hosted.js")).HostedEngine.fromConfig(cfg),
  },
};

export function isAsrEngine(v: unknown): v is AsrEngineId {
  return typeof v === "string" && (ASR_ENGINES as readonly string[]).includes(v);
}

/** The configured engine's description; throws on an id this build does not have. */
export function asrEngineDef(cfg: Config): AsrEngineDef {
  const id = cfg.asr.engine;
  if (!isAsrEngine(id)) throw new Error(`Unknown asr.engine "${String(id)}" (expected ${ASR_ENGINES.join(" | ")})`);
  return ASR_ENGINE_DEFS[id];
}

export function describeAsr(cfg: Config): AsrInfo {
  return { engine: cfg.asr.engine, ...asrEngineDef(cfg).describe(cfg) };
}

/** Registry models the configured engine needs locally (for downloads). */
export function asrModels(cfg: Config): string[] {
  return asrEngineDef(cfg).models?.(cfg) ?? [];
}

export async function createAsrEngine(cfg: Config, ctx: AsrSessionContext = {}): Promise<AsrEngine> {
  return asrEngineDef(cfg).create(cfg, ctx);
}
