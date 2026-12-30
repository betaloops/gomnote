/** "Custom": a service by its base URL, for text and for speech: app/ai-settings.ts, core/custom.ts, adapters/custom-service.ts. */
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createProvider, isRemoteLlm, resolveLlm, setChoiceModel } from "../../src/adapters/llm/index.js";
import { AiSettingsService, type AiSettingsDeps } from "../../src/app/ai-settings.js";
import { normalizeBaseUrl } from "../../src/app/settings.js";
import { defaultConfig, loadConfig } from "../../src/core/config.js";
import { CUSTOM, customHost, onLocalNetwork, onThisComputer } from "../../src/core/custom.js";

const CUSTOM_KEY_ENV = CUSTOM.text.keyEnv;
const SPEECH_KEY_ENV = CUSTOM.speech.keyEnv;

let tmp: string;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "custom-"));
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

const cipher = {
  isEncryptionAvailable: () => true,
  encryptString: (s: string) => Buffer.from(`enc:${s}`),
  decryptString: (b: Buffer) => b.toString().replace(/^enc:/, ""),
};
const make = (o: Partial<AiSettingsDeps> = {}) => {
  const cfg = defaultConfig();
  cfg.llm.provider = "local";
  const configFile = path.join(tmp, "config.json");
  const secretsFile = path.join(tmp, "secrets.json");
  const s = new AiSettingsService({
    cfg,
    configFile,
    secretsFile,
    cipher,
    ready: () => true,
    env: {},
    lang: () => "en",
    changed: () => {},
    ...o,
  });
  return { s, cfg, configFile, secretsFile };
};

describe("the address", () => {
  it("is taken as documented, or as the endpoint itself", () => {
    expect(normalizeBaseUrl(" https://openrouter.ai/api/v1/ ")).toBe("https://openrouter.ai/api/v1");
    expect(normalizeBaseUrl("https://api.groq.com/openai/v1/chat/completions")).toBe("https://api.groq.com/openai/v1");
    expect(customHost("https://api.groq.com/openai/v1")).toBe("groq.com");
  });

  it("http only on this computer or the local network; no key in it", () => {
    for (const ok of [
      "http://localhost:1234/v1",
      "http://127.0.0.1:1/v1",
      "http://[::1]:1/v1",
      "http://192.168.1.9:8000/v1",
      "http://172.20.0.2/v1",
      "http://mac.local/v1",
    ])
      expect(onLocalNetwork(normalizeBaseUrl(ok)), ok).toBe(true);
    for (const bad of ["http://example.com/v1", "http://172.32.0.1/v1", "http://127.0.0.1.example.com/v1", "http://10.evil.com/v1"])
      expect(() => normalizeBaseUrl(bad), bad).toThrow(/https/);
    expect(() => normalizeBaseUrl("https://user:pw@x.com/v1")).toThrow(/key/);
    expect(() => normalizeBaseUrl("https://x.com/v1?key=1")).toThrow(/key/);
    for (const bad of ["", "openrouter.ai", "file:///etc/passwd"]) expect(() => normalizeBaseUrl(bad), bad).toThrow();
  });

  it("this computer is not the network", () => {
    expect(onThisComputer("http://localhost:11434/v1")).toBe(true);
    expect(onThisComputer("http://192.168.1.9/v1")).toBe(false);
  });
});

/** A service with one good key and one model; `lists`: it has a /models; `speechList`: like OpenRouter, one more for speech. */
async function fake(o: { key?: string; lists?: boolean; speechList?: unknown[] } = {}) {
  const seen: { url?: string; auth?: string; model?: string }[] = [];
  const server = http.createServer((q, a) => {
    let body = "";
    q.on("data", (d) => (body += d));
    q.on("end", () => {
      const form = q.headers["content-type"]?.startsWith("multipart/");
      const model = form ? /name="model"\r\n\r\n([^\r]*)/.exec(body)?.[1] : (JSON.parse(body || "{}") as { model?: string }).model;
      seen.push({ url: q.url, auth: q.headers.authorization, model });
      const say = (status: number, text: string, type = "application/json") => a.writeHead(status, { "content-type": type }).end(text);
      if (q.url === "/web/models") return say(200, "<html>", "text/html");
      // Like OpenRouter: anybody may list the models.
      if (q.url === "/v1/models" && o.lists !== false) return say(200, JSON.stringify({ data: [{ id: "good" }, { id: "other" }] }));
      if (q.url === "/v1/audio/transcriptions/models" && o.speechList) return say(200, JSON.stringify({ data: o.speechList }));
      const speech = q.url === "/v1/audio/transcriptions";
      if (!speech && q.url !== "/v1/chat/completions") return say(404, "{}");
      if (o.key && q.headers.authorization !== `Bearer ${o.key}`) return say(401, "{}");
      if (!model) return say(400, "{}");
      if (model === "bad") return say(404, "{}");
      if (speech) return say(200, JSON.stringify({ text: "", segments: [] }));
      return say(200, 'data: {"choices":[{"delta":{"content":"OK"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', "text/event-stream");
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  servers.push(server);
  const at = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { seen, at, baseUrl: `http://${at}/v1` };
}
const servers: http.Server[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
});

describe("setting it up", () => {
  it("chosen first: the model on this computer works until there are an address and a model", async () => {
    const { baseUrl, at } = await fake({ key: "sk-good-1234" });
    const { s, configFile, secretsFile } = make();
    expect(s.setProvider("custom")).toMatchObject({
      provider: "custom",
      standIn: { llm: true },
      custom: { text: { baseUrl: "", host: "" } },
    });
    expect(s.cliFlags("run")).toEqual(["--llm", "local"]);

    const r = await s.connectCustom("text", { baseUrl: `${baseUrl}/`, key: "sk-good-1234" });
    expect(r).toMatchObject({
      ok: true,
      settings: { standIn: { llm: true }, custom: { text: { baseUrl, host: at, key: "…1234", model: "", onThisComputer: true } } },
    });
    expect(await s.customModels("text")).toEqual(["good", "other"]);

    expect(await s.setCustomModel("text", "good")).toMatchObject({
      ok: true,
      settings: { standIn: { llm: false }, effective: { kind: "custom", label: "good" } },
    });
    expect(s.cliFlags("run")).toEqual([]);
    expect(s.childEnv()[CUSTOM_KEY_ENV]).toBe("sk-good-1234");
    for (const f of [configFile, secretsFile]) expect(fs.readFileSync(f, "utf8")).not.toContain("sk-good");
    expect(loadConfig(configFile).llm).toMatchObject({ provider: "custom", custom: { baseUrl, model: "good", models: ["good"] } });
  });

  it("not an API, or nothing there: not saved", async () => {
    const { at } = await fake();
    const { s, configFile } = make();
    for (const baseUrl of [`http://${at}/web`, `http://${at}`])
      expect((await s.connectCustom("text", { baseUrl, key: "" })).error, baseUrl).toMatch(/v1/);
    expect((await s.connectCustom("text", { baseUrl: "http://127.0.0.1:1/v1", key: "" })).ok).toBe(false);
    expect(fs.existsSync(configFile)).toBe(false);
  });

  it("a service that does not list its models is fine, and checks the key", async () => {
    const { baseUrl } = await fake({ lists: false, key: "k1" });
    const { s } = make();
    expect((await s.connectCustom("text", { baseUrl, key: "nope" })).error).toMatch(/invalid/);
    expect(await s.connectCustom("text", { baseUrl, key: "k1" })).toMatchObject({ ok: true });
    expect(await s.customModels("text")).toEqual([]);
  });

  it("a wrong key or model shows when the model is named, and changes nothing", async () => {
    const { baseUrl, seen } = await fake({ key: "right" });
    const { s, cfg } = make();
    await s.connectCustom("text", { baseUrl, key: "wrong" });
    expect((await s.setCustomModel("text", "good")).error).toMatch(/invalid/);
    // The same address again: only the key is new.
    await s.connectCustom("text", { baseUrl, key: "right" });
    expect((await s.setCustomModel("text", "bad")).error).toMatch(/no model bad/);
    expect(cfg.llm.custom.model).toBe("");
    expect((await s.setCustomModel("text", "two words")).ok).toBe(false);
    await s.setCustomModel("text", "good");
    await s.setCustomModel("text", "other");
    const n = seen.length;
    expect(await s.setCustomModel("text", "good")).toMatchObject({
      ok: true,
      settings: { custom: { text: { model: "good", models: ["good", "other"] } } },
    });
    expect(seen.length).toBe(n); // used before: not tried again
  });

  it("an empty key keeps the saved one, but never takes it to another address", async () => {
    const [a, b] = [await fake(), await fake()];
    const { s } = make({ env: { [CUSTOM_KEY_ENV]: "from-the-shell" } });
    await s.connectCustom("text", { baseUrl: a.baseUrl, key: "for-a-only" });
    await s.setCustomModel("text", "good");
    await s.connectCustom("text", { baseUrl: a.baseUrl, key: "" });
    expect(s.childEnv()[CUSTOM_KEY_ENV]).toBe("for-a-only");
    expect(await s.connectCustom("text", { baseUrl: b.baseUrl, key: "" })).toMatchObject({
      ok: true,
      settings: { custom: { text: { key: null, model: "", models: [] } } },
    });
    expect(s.childEnv()[CUSTOM_KEY_ENV]).toBeUndefined();
    await s.setCustomModel("text", "good");
    expect(b.seen.every((x) => x.auth === undefined)).toBe(true);
  });

  it("removed: address, key and models go; the choice stays", async () => {
    const { baseUrl } = await fake();
    const { s, configFile, secretsFile } = make();
    s.setProvider("custom");
    await s.connectCustom("text", { baseUrl, key: "abc" });
    await s.setCustomModel("text", "good");
    expect(s.removeCustom("text")).toMatchObject({
      ok: true,
      settings: { provider: "custom", standIn: { llm: true }, custom: { text: { baseUrl: "", key: null, models: [] } } },
    });
    expect(JSON.parse(fs.readFileSync(secretsFile, "utf8"))).toEqual({});
    expect(loadConfig(configFile).llm.custom).toMatchObject({ baseUrl: "", model: "", models: [] });
  });
});

describe("for speech", () => {
  it("chosen first: whisper on this computer works until there are an address and a model", async () => {
    const { baseUrl, at, seen } = await fake({ key: "sk-good-1234" });
    const { s, cfg, configFile, secretsFile } = make();
    expect(s.setAsrEngine("openai-compatible")).toMatchObject({ standIn: { asr: true, llm: false }, custom: { speech: { baseUrl: "" } } });
    expect(s.cliFlags("live")).toEqual(["--engine", "whisper-local"]);
    // The address of the endpoint works too.
    expect(await s.connectCustom("speech", { baseUrl: `${baseUrl}/audio/transcriptions`, key: "sk-good-1234" })).toMatchObject({
      ok: true,
    });
    expect((await s.setCustomModel("speech", "bad")).error).toMatch(/no model bad/);
    expect(await s.setCustomModel("speech", "good")).toMatchObject({
      ok: true,
      settings: {
        standIn: { asr: false },
        custom: { speech: { host: at, model: "good", models: ["good"], shared: false }, text: { baseUrl: "" } },
      },
    });
    expect(seen.at(-1)).toEqual({ url: "/v1/audio/transcriptions", auth: "Bearer sk-good-1234", model: "good" });
    expect(s.cliFlags("live")).toEqual([]);
    expect(s.asrView()).toEqual({ cloud: false, name: at }); // a server on this computer
    expect(s.childEnv()[SPEECH_KEY_ENV]).toBe("sk-good-1234");
    expect(s.childEnv()[CUSTOM_KEY_ENV]).toBeUndefined();
    for (const f of [configFile, secretsFile]) expect(fs.readFileSync(f, "utf8")).not.toContain("sk-good");
    expect(loadConfig(configFile).asr).toMatchObject({ engine: "openai-compatible", cloud: { baseUrl, model: "good", models: ["good"] } });
    expect(cfg.llm.provider).toBe("local");
  });

  it("offers only models that transcribe, and of those that say so only the ones that give times", async () => {
    const formats = (...values: string[]) => [{ type: "transcription", supported_parameters: { response_format: { values } } }];
    const own = await fake({
      speechList: [
        { id: "a/times", output_modalities: formats("json", "verbose_json") },
        { id: "b/text-only", output_modalities: formats("json") },
        { id: "c/unknown" },
      ],
    });
    const { s } = make();
    await s.connectCustom("speech", { baseUrl: own.baseUrl, key: "" });
    expect(await s.customModels("speech")).toEqual(["a/times", "c/unknown"]);

    const { baseUrl } = await fake(); // one list for all: "good" and "other" do not sound like speech
    await s.connectCustom("speech", { baseUrl, key: "" });
    expect(await s.customModels("speech")).toEqual([]);
  });

  it("no list at all: an empty request tells whether the address is right", async () => {
    const { baseUrl } = await fake({ lists: false, key: "k1" });
    const { s } = make();
    expect((await s.connectCustom("speech", { baseUrl, key: "nope" })).error).toMatch(/invalid/);
    expect(await s.connectCustom("speech", { baseUrl, key: "k1" })).toMatchObject({ ok: true });
  });

  it("a config written by hand keeps working, its key from the variable it names", async () => {
    const { baseUrl, seen } = await fake({ key: "from-env" });
    const { s, cfg, configFile } = make({ env: { MY_KEY: "from-env" } });
    cfg.asr.engine = "openai-compatible";
    Object.assign(cfg.asr.cloud, { baseUrl, model: "mine", apiKeyEnv: "MY_KEY" });
    expect(s.settings()).toMatchObject({ standIn: { asr: false }, custom: { speech: { model: "mine", models: ["mine"], key: "…-env" } } });
    expect(await s.setCustomModel("speech", "good")).toMatchObject({ ok: true });
    expect(seen.at(-1)?.auth).toBe("Bearer from-env");
    // The text model does not take over a key that is not the app's.
    expect(s.setProvider("custom").custom.text.baseUrl).toBe("");
    // A key typed in the app replaces it.
    cfg.asr.cloud.apiKeyEnv = "GONE";
    expect(s.standIn().asr).toBe(true);
    expect(await s.connectCustom("speech", { baseUrl, key: "from-env" })).toMatchObject({
      ok: true,
      settings: { standIn: { asr: false } },
    });
    expect(loadConfig(configFile).asr.cloud.apiKeyEnv).toBe("");
  });
});

describe("one service for both", () => {
  const both = async () => {
    const a = await fake();
    const m = make();
    m.s.setProvider("custom");
    await m.s.connectCustom("text", { baseUrl: a.baseUrl, key: "key-1" });
    await m.s.setCustomModel("text", "good");
    m.s.setAsrEngine("openai-compatible");
    return { ...m, a };
  };

  it("choosing Custom for the second takes over address and key: only a model is left to pick", async () => {
    const { s, a } = await both();
    expect(s.settings()).toMatchObject({
      standIn: { asr: true, llm: false },
      custom: {
        speech: { baseUrl: a.baseUrl, key: "…ey-1", model: "", models: [], shared: true },
        text: { model: "good", shared: true },
      },
    });
    await s.setCustomModel("speech", "whisper");
    expect(a.seen.at(-1)).toEqual({ url: "/v1/audio/transcriptions", auth: "Bearer key-1", model: "whisper" });
    expect(s.standIn()).toEqual({ asr: false, llm: false });
    // Choosing it again changes nothing.
    s.setAsrEngine("soniox");
    expect(s.setAsrEngine("openai-compatible").custom.speech.model).toBe("whisper");
  });

  it("a new key counts for both, the models stay", async () => {
    const { s, a } = await both();
    await s.connectCustom("speech", { baseUrl: a.baseUrl, key: "key-2" });
    expect(s.childEnv()).toMatchObject({ [CUSTOM_KEY_ENV]: "key-2", [SPEECH_KEY_ENV]: "key-2" });
    expect(s.settings().custom.text.model).toBe("good");
  });

  it("another address is only for the one it was given to, and gets no key of the other", async () => {
    const { s, a } = await both();
    const b = await fake();
    await s.connectCustom("speech", { baseUrl: b.baseUrl, key: "" });
    expect(s.settings().custom).toMatchObject({
      speech: { baseUrl: b.baseUrl, key: null, shared: false },
      text: { baseUrl: a.baseUrl, key: "…ey-1", model: "good", shared: false },
    });
    expect(b.seen.every((x) => x.auth === undefined)).toBe(true);
    await s.connectCustom("speech", { baseUrl: b.baseUrl, key: "for-b" });
    expect(s.childEnv()).toMatchObject({ [CUSTOM_KEY_ENV]: "key-1", [SPEECH_KEY_ENV]: "for-b" });
    // Back to the shared one ("Use … here too"): its key comes along.
    await s.connectCustom("speech", { baseUrl: a.baseUrl, key: "" });
    expect(s.childEnv()[SPEECH_KEY_ENV]).toBe("key-1");
  });

  it("removed from one, the other keeps it", async () => {
    const { s, a } = await both();
    expect(s.removeCustom("text")).toMatchObject({
      settings: { standIn: { llm: true }, custom: { text: { baseUrl: "", key: null }, speech: { baseUrl: a.baseUrl, key: "…ey-1" } } },
    });
  });
});

describe("using it", () => {
  const withService = (baseUrl: string, model = "m") => {
    const cfg = defaultConfig();
    cfg.llm.provider = "custom";
    Object.assign(cfg.llm.custom, { baseUrl, model, models: [model] });
    return cfg;
  };

  it("on this computer it shares the memory with whisper: not used while recording", () => {
    expect(isRemoteLlm(resolveLlm(withService("http://localhost:11434/v1"), {}))).toBe(false);
    expect(isRemoteLlm(resolveLlm(withService("https://openrouter.ai/api/v1"), {}))).toBe(true);
  });

  it("without address or model: no summary, with the reason; --llm-model names one", () => {
    expect(resolveLlm(withService(""), {})).toMatchObject({ kind: "none", reason: expect.stringMatching(/base URL/) });
    expect(resolveLlm(withService("https://openrouter.ai/api/v1", ""), {})).toMatchObject({
      kind: "none",
      reason: expect.stringMatching(/openrouter\.ai/),
    });
    const cfg = withService("https://x.com/v1");
    expect(setChoiceModel(cfg, "custom", "n")).toBe(true);
    expect(resolveLlm(cfg, {})).toMatchObject({ kind: "custom", label: "n" });
  });

  it("the key goes in the header; without one there is no header", async () => {
    const { baseUrl, seen } = await fake();
    const cfg = withService(baseUrl);
    for (const env of [{ [CUSTOM_KEY_ENV]: "k" }, {}])
      expect(await createProvider(cfg, resolveLlm(cfg, env), env)!.text({ system: "s", user: "u", effort: "low" })).toBe("OK");
    expect(seen).toEqual([
      { url: "/v1/chat/completions", auth: "Bearer k", model: "m" },
      { url: "/v1/chat/completions", auth: undefined, model: "m" },
    ]);
  });
});
