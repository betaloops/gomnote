/** Who may use the project's own models, in the app: the relay, the versions, the settings, what stands in. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { AiSettingsService } from "../../src/app/ai-settings.js";
import { CloudLlm } from "../../src/app/cloud-llm.js";
import { type CloudModel, type FeatureState, RELAY_ENV } from "../../src/core/cloud.js";
import { defaultConfig, loadConfig } from "../../src/core/config.js";
import { HttpError } from "../../src/core/errors.js";

const MODELS: CloudModel[] = [
  { id: "max", name: "Gomnote Max" },
  { id: "fast", name: "Gomnote Fast" },
];
const VOICES: CloudModel[] = [
  { id: "max", name: "Gomnote Voice Max" },
  { id: "fast", name: "Gomnote Voice Fast" },
];

function setup(feature: FeatureState = "locked") {
  const account = { features: { sync: "locked" as FeatureState, llm: feature }, call: <T>(run: (t: string) => Promise<T>) => run("t") };
  const server = { models: MODELS as CloudModel[] | Error, voices: VOICES, asked: 0 };
  const relays: { url: string; closed: boolean }[] = [];
  let changes = 0;
  const llm = new CloudLlm({
    account,
    client: {
      llmModels: async () => {
        server.asked++;
        if (server.models instanceof Error) throw server.models;
        return server.models;
      },
      completeLlm: async () => new ReadableStream(),
      speechModels: async () => server.voices,
      transcribe: async () => ({}),
    },
    listen: async () => {
      const r = { url: `http://127.0.0.1/${relays.length}`, closed: false };
      relays.push(r);
      return {
        url: r.url,
        close: () => {
          r.closed = true;
        },
      };
    },
    onChange: () => changes++,
    log: () => {},
    noSpeechMs: 20,
  });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cloud-llm-"));
  const configFile = path.join(dir, "config.json");
  const cfg = defaultConfig();
  cfg.llm.provider = "local";
  const ai = new AiSettingsService({
    ...{ cfg, configFile, secretsFile: path.join(dir, "secrets.json"), ready: () => false, env: {}, lang: () => "en", changed: () => {} },
    cipher: { isEncryptionAvailable: () => false, encryptString: () => Buffer.alloc(0), decryptString: () => "" },
    cloudLlm: () => llm,
  });
  const set = async (f: FeatureState) => {
    account.features.llm = f;
    llm.accountChanged();
    await new Promise((r) => setTimeout(r, 5));
  };
  const engine = () => (fs.existsSync(configFile) ? JSON.parse(fs.readFileSync(configFile, "utf8")).asr : undefined);
  const saved = () => (fs.existsSync(configFile) ? JSON.parse(fs.readFileSync(configFile, "utf8")).llm : undefined);
  return { llm, ai, set, cfg, saved, engine, server, relays, changes: () => changes };
}

describe("without Pro", () => {
  it("cannot be chosen, asks the server nothing, no address for children", async () => {
    for (const f of ["locked", "expired"] as const) {
      const s = setup();
      await s.set(f);
      expect(() => s.ai.setProvider("cloud")).toThrow();
      expect(() => s.ai.setAsrEngine("hosted")).toThrow();
      for (const kind of ["text", "speech"] as const) expect(s.ai.setCloudModel(kind, "fast").ok).toBe(false);
      expect(s.engine()).toBeUndefined();
      expect(s.saved()).toBeUndefined();
      expect(s.cfg.llm.provider).toBe("local");
      expect(s.ai.childEnv()).not.toHaveProperty(RELAY_ENV);
      expect([s.relays.length, s.server.asked]).toEqual([0, 0]);
    }
  });

  it("the choices with the user's own key, on this computer or through Claude Code stay open", () => {
    const { ai } = setup();
    for (const p of ["anthropic", "openai", "claude-code", "local"] as const) expect(ai.setProvider(p).provider).toBe(p);
  });
});

describe("with Pro", () => {
  it("offers the server's models and runs through the relay", async () => {
    const s = setup();
    await s.set("available");
    expect(s.ai.settings().cloud).toEqual({
      text: { model: "max", models: MODELS, gone: false },
      speech: { model: "max", models: VOICES, gone: false },
      noSpeech: false,
    });
    expect(s.ai.setCloudModel("text", "fast").ok).toBe(true);
    expect(s.ai.setCloudModel("text", "gpt-x").ok).toBe(false);
    expect(s.ai.setProvider("cloud").effective).toEqual({ kind: "cloud", label: "gomnote:fast" });
    expect(s.saved()).toEqual({ provider: "cloud", cloud: { model: "fast" } });
    expect(s.ai.childEnv()[RELAY_ENV]).toBe(s.relays[0]!.url);
  });

  it("ends: the relay closes, the choice stays and says why there is no summary; comes back by itself", async () => {
    const s = setup();
    await s.set("available");
    s.ai.setProvider("cloud");
    await s.set("expired");
    expect(s.relays[0]!.closed).toBe(true);
    expect(s.ai.childEnv()).not.toHaveProperty(RELAY_ENV);
    expect(s.ai.settings()).toMatchObject({ provider: "cloud", effective: { kind: "none", label: expect.stringMatching(/Pro/) } });
    await s.set("available");
    expect(s.ai.llmInfo().kind).toBe("cloud");
  });

  it("the model in use is not offered any more: said, not replaced", async () => {
    const s = setup();
    s.server.models = [MODELS[1]!];
    await s.set("available");
    expect(s.ai.settings().cloud?.text).toMatchObject({ model: "max", gone: true });
    expect(s.cfg.llm.cloud.model).toBe("max");
  });

  it("offline: still usable, asks for the models again later; a list that is fresh is not asked for", async () => {
    const s = setup();
    s.server.models = new HttpError(503, "x");
    await s.set("available");
    expect(s.ai.settings().cloud).toEqual({
      text: { model: "max", models: [MODELS[0]], gone: false },
      speech: { model: "max", models: [VOICES[0]], gone: false },
      noSpeech: false,
    });
    s.server.models = MODELS;
    await s.llm.load();
    await s.llm.load();
    expect(s.server.asked).toBe(2);
    expect(s.llm.models).toEqual(MODELS);
  });

  it("the hourly check of the account changes nothing when the feature did not", async () => {
    const s = setup();
    await s.set("available");
    const before = s.changes();
    await s.set("available");
    expect(s.changes()).toBe(before);
    expect(s.relays).toHaveLength(1);
  });
});

describe("chosen in the onboarding before Pro", () => {
  it("waits: Whisper stands in, no summary and why; both work once Pro is there", async () => {
    const s = setup();
    await s.set("locked");
    expect(() => s.ai.setProvider("cloud")).toThrow();
    expect(() => s.ai.setAsrEngine("hosted")).toThrow();
    s.ai.setProvider("cloud", { beforePro: true });
    s.ai.setAsrEngine("hosted", { beforePro: true });
    expect(s.ai.settings()).toMatchObject({
      provider: "cloud",
      asr: { engine: "hosted" },
      standIn: { asr: true },
      effective: { kind: "none" },
    });
    await s.set("available");
    expect(s.ai.settings()).toMatchObject({ standIn: { asr: false, llm: false }, effective: { kind: "cloud" } });
  });
});

describe("speech recognition", () => {
  it("chosen, its version too, and it runs by itself", async () => {
    const s = setup();
    await s.set("available");
    expect(s.ai.setAsrEngine("hosted")).toMatchObject({ asr: { engine: "hosted" }, standIn: { asr: false } });
    expect(s.ai.asrView()).toEqual({ cloud: true, name: "Gomnote Voice Max" });
    expect(s.ai.setCloudModel("speech", "fast").ok).toBe(true);
    expect(s.engine()).toEqual({ engine: "hosted", hosted: { model: "fast" } });
    expect(s.ai.asrView().name).toBe("Gomnote Voice Fast");
    expect(s.ai.cliFlags("live")).toEqual([]);
    expect(s.cfg.llm.provider).toBe("local"); // the other one is a choice of its own
  });

  it("Pro ends, or the server has none: the model on this computer stands in, the choice stays", async () => {
    const s = setup();
    await s.set("available");
    s.ai.setAsrEngine("hosted");
    await s.set("expired");
    expect(s.ai.cliFlags("run")).toEqual(["--engine", "whisper-local"]);
    expect(s.ai.asrView().cloud).toBe(false);
    s.server.voices = [];
    await s.set("available");
    expect(s.ai.settings()).toMatchObject({
      asr: { engine: "hosted" },
      standIn: { asr: true },
      cloud: { noSpeech: true, speech: { gone: true } },
    });
    await s.set("locked");
    s.server.voices = VOICES;
    await s.set("available");
    expect(s.ai.standIn().asr).toBe(false);
  });

  it("can be chosen while the server has none, and takes over by itself once it does", async () => {
    const s = setup();
    s.server.voices = [];
    await s.set("available");
    expect(s.ai.setAsrEngine("hosted")).toMatchObject({ asr: { engine: "hosted" }, standIn: { asr: true } });
    const before = s.changes();
    s.server.voices = VOICES;
    await new Promise((r) => setTimeout(r, 60));
    expect(s.ai.standIn().asr).toBe(false);
    expect(s.changes()).toBe(before + 1);
    const { asked } = s.server;
    await new Promise((r) => setTimeout(r, 60));
    expect(s.server.asked).toBe(asked); // no more than needed
  });
});

describe("names", () => {
  it("the server's, else the ones this build knows", async () => {
    const s = setup();
    expect(s.ai.ownModels().text).toEqual({ max: "Gomnote Max", fast: "Gomnote Fast" });
    s.server.models = [{ id: "max", name: "Gomnote Ultra" }];
    await s.set("available");
    expect(s.ai.ownModels()).toEqual({
      text: { max: "Gomnote Ultra", fast: "Gomnote Fast" },
      speech: { max: "Gomnote Voice Max", fast: "Gomnote Voice Fast" },
    });
  });

  it("a config from before the versions: the default one", () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "cloud-llm-")), "config.json");
    for (const [saved, now] of [
      ["claude-sonnet-5-5", "max"],
      ["gpt-6.2-sol", "max"],
      ["fast", "fast"],
    ] as const) {
      fs.writeFileSync(file, JSON.stringify({ llm: { provider: "cloud", cloud: { model: saved } } }));
      expect(loadConfig(file).llm).toMatchObject({ provider: "cloud", cloud: { model: now } });
    }
  });
});
