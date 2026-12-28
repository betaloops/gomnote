/**
 * Engine and provider descriptions (adapters/asr/engine.ts ASR_ENGINE_DEFS, adapters/llm/index.ts, core/llm.ts stages):
 * what the pipeline, the live worker and the app may know about an engine, so none of them checks its id.
 */
import { describe, expect, it } from "vitest";
import { ASR_ENGINE_DEFS, asrEngineDef, asrModels, describeAsr, isAsrEngine } from "../../src/adapters/asr/engine.js";
import { ASR_ENGINES } from "../../src/core/asr.js";
import { defaultConfig, loadConfig, type Config } from "../../src/core/config.js";
import { API_PROVIDER_IDS, apiModel, setApiModel } from "../../src/adapters/llm/apis.js";
import { createProvider } from "../../src/adapters/llm/index.js";
import { DataFileError } from "../../src/core/errors.js";

const cfgWith = (f: (c: Config) => void): Config => {
  const c = defaultConfig();
  f(c);
  return c;
};

describe("ASR engine descriptions", () => {
  it("every engine id has one, and the config accepts exactly those ids", () => {
    expect(Object.keys(ASR_ENGINE_DEFS).sort()).toEqual([...ASR_ENGINES].sort());
    for (const id of ASR_ENGINES) expect(loadConfig(undefined, { asr: { engine: id } }).asr.engine).toBe(id);
    expect(() => loadConfig(undefined, { asr: { engine: "kaldi" as never } })).toThrow(DataFileError);
    expect(isAsrEngine("soniox")).toBe(true);
    expect(isAsrEngine("kaldi")).toBe(false);
    expect(() => asrEngineDef(cfgWith((c) => (c.asr.engine = "kaldi" as never)))).toThrow(/Unknown asr.engine "kaldi"/);
  });

  it("say which engines send audio out", () => {
    const cloud = Object.fromEntries(ASR_ENGINES.map((id) => [id, describeAsr(cfgWith((c) => (c.asr.engine = id))).cloud]));
    expect(cloud).toEqual({ "whisper-local": false, "openai-compatible": true, soniox: true, hosted: true });
  });

  it("say whether tầng 1 reaches the engine (Soniox: only with useGlossary), with the reason the run log gives", () => {
    for (const id of ["whisper-local", "openai-compatible"] as const) {
      expect(ASR_ENGINE_DEFS[id].promptUse(cfgWith((c) => (c.asr.engine = id)))).toEqual({ sent: true });
    }
    const soniox = (useGlossary: boolean) => ASR_ENGINE_DEFS.soniox.promptUse(cfgWith((c) => (c.asr.soniox.useGlossary = useGlossary)));
    expect(soniox(false)).toEqual({ sent: false, why: "Soniox, asr.soniox.useGlossary=false" });
    expect(soniox(true)).toEqual({ sent: true });
  });

  it("log their fixed context only when there is some", () => {
    const lines = (f: (c: Config) => void) => ASR_ENGINE_DEFS.soniox.logLines!(cfgWith(f));
    expect(lines(() => {})).toEqual([]);
    expect(lines((c) => (c.asr.soniox.terms = ["SkyTalk"]))).toEqual(["soniox context (config): general [], terms [SkyTalk]"]);
    expect(ASR_ENGINE_DEFS["whisper-local"].logLines).toBeUndefined();
  });

  it("only Soniox with asr.soniox.realtime replaces near-live chunks while recording", () => {
    const rt = (id: (typeof ASR_ENGINES)[number], realtime = true) => {
      const c = cfgWith((x) => {
        x.asr.engine = id;
        x.asr.soniox.realtime = realtime;
      });
      return asrEngineDef(c).realtime?.(c) ?? false;
    };
    expect(rt("whisper-local")).toBe(false);
    expect(rt("openai-compatible")).toBe(false);
    expect(rt("soniox", false)).toBe(false);
    expect(rt("soniox", true)).toBe(true);
  });

  it("local models: whisper needs its model, cloud engines none", () => {
    const models = (id: (typeof ASR_ENGINES)[number]) => asrModels(cfgWith((x) => (x.asr.engine = id)));
    expect(models("whisper-local")).toEqual([defaultConfig().asr.model]);
    expect(models("openai-compatible")).toEqual([]);
    expect(models("soniox")).toEqual([]);
  });
});

describe("LLM providers", () => {
  it("API providers: one factory each, default stages (tầng 4 on, one-pass summary)", () => {
    for (const kind of API_PROVIDER_IDS) {
      const p = createProvider(defaultConfig(), { kind, label: "x" }, { OPENAI_API_KEY: "k" })!;
      expect(p.name).toBe(kind);
      expect(p.stages).toBeUndefined();
      expect(p.start).toBeUndefined();
    }
  });

  it("the local model says how the pipeline uses it, from config", () => {
    const local = (f: (c: Config) => void) => createProvider(cfgWith(f), { kind: "local", label: "local:x", modelPath: "/nope.gguf" })!;
    expect(local(() => {}).stages).toEqual({ refine: false, outline: { effort: "medium" } });
    expect(
      local((c) => {
        c.llm.local.refine = true;
        c.llm.local.outline = false;
      }).stages,
    ).toEqual({ refine: true });
    expect(createProvider(defaultConfig(), { kind: "none", reason: "r" })).toBeNull();
  });

  it("--llm-model lands where each API provider reads its model", () => {
    for (const p of API_PROVIDER_IDS) {
      const c = defaultConfig();
      setApiModel(c, p, `model-for-${p}`);
      expect(apiModel(c, p)).toBe(`model-for-${p}`);
    }
  });
});
