/** Who may use the project's own LLM, in the app: the relay, the models, the settings. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { RELAY_ENV } from "../../src/adapters/llm/cloud/cloud.js";
import { AiSettingsService } from "../../src/app/ai-settings.js";
import { CloudLlm } from "../../src/app/cloud-llm.js";
import type { CloudModel, FeatureState } from "../../src/core/cloud.js";
import { defaultConfig } from "../../src/core/config.js";
import { HttpError } from "../../src/core/errors.js";

const MODELS: CloudModel[] = [
  { id: "claude-opus-5-6", name: "Claude Opus 5.6" },
  { id: "gpt-6.2-sol", name: "GPT-6.2 Sol" },
];

function setup(feature: FeatureState = "locked") {
  const account = { features: { sync: "locked" as FeatureState, llm: feature }, call: <T>(run: (t: string) => Promise<T>) => run("t") };
  const server = { models: MODELS as CloudModel[] | Error, asked: 0 };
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
  const saved = () => (fs.existsSync(configFile) ? JSON.parse(fs.readFileSync(configFile, "utf8")).llm : undefined);
  return { llm, ai, set, cfg, saved, server, relays, changes: () => changes };
}

describe("without Pro", () => {
  it("cannot be chosen, asks the server nothing, no address for children", async () => {
    for (const f of ["locked", "expired"] as const) {
      const s = setup();
      await s.set(f);
      expect(() => s.ai.setProvider("cloud")).toThrow();
      expect(s.ai.setCloudModel("gpt-6.2-sol").ok).toBe(false);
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
    expect(s.ai.settings().cloud).toEqual({ model: "claude-opus-5-6", models: MODELS, gone: false });
    expect(s.ai.setCloudModel("gpt-6.2-sol").ok).toBe(true);
    expect(s.ai.setCloudModel("gpt-x").ok).toBe(false);
    expect(s.ai.setProvider("cloud").effective).toEqual({ kind: "cloud", label: "gomnote:gpt-6.2-sol" });
    expect(s.saved()).toEqual({ provider: "cloud", cloud: { model: "gpt-6.2-sol" } });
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
    expect(s.ai.settings().cloud).toMatchObject({ model: "claude-opus-5-6", gone: true });
    expect(s.cfg.llm.cloud.model).toBe("claude-opus-5-6");
  });

  it("offline: still usable, asks for the models again later; a list that is fresh is not asked for", async () => {
    const s = setup();
    s.server.models = new HttpError(503, "x");
    await s.set("available");
    expect(s.ai.settings().cloud).toEqual({
      model: "claude-opus-5-6",
      models: [{ id: "claude-opus-5-6", name: "claude-opus-5-6" }],
      gone: false,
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
