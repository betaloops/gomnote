import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  appProvider,
  isAppAsrEngine,
  isProvider,
  KeyStore,
  keyHint,
  normalizeKey,
  normalizeModelId,
  normalizeProfileAbout,
  normalizeProfileName,
  normalizeSonioxKey,
  writeApiModel,
  writeAsrEngine,
  writeProfileName,
  writeProvider,
  type Cipher,
} from "../../src/app/settings.js";
import { ProfileService } from "../../src/app/profile.js";
import { Store } from "../../src/app/store.js";
import { loadConfig } from "../../src/core/config.js";
import type { AppState } from "../../src/electron/ipc/views.js";

let tmp: string;
beforeEach(() => (tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hn-settings-"))));
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

/** Reversible stand-in for safeStorage; never stores the plain text. */
const fake = (available = true): Cipher => ({
  isEncryptionAvailable: () => available,
  encryptString: (s) => Buffer.from([...Buffer.from(s)].map((b) => b ^ 0x5a)),
  decryptString: (b) => Buffer.from([...b].map((x) => x ^ 0x5a)).toString(),
});

describe("writeProvider", () => {
  it("sets llm.provider and keeps the rest of config.json", () => {
    const f = path.join(tmp, "config.json");
    fs.writeFileSync(f, JSON.stringify({ asr: { model: "small" }, llm: { model: "x", local: { outline: false } } }));
    writeProvider(f, "local");
    expect(JSON.parse(fs.readFileSync(f, "utf8"))).toEqual({
      asr: { model: "small" },
      llm: { model: "x", local: { outline: false }, provider: "local" },
    });
    expect(loadConfig(f).llm.provider).toBe("local");
  });
  it("creates the file when missing", () => {
    const f = path.join(tmp, "sub", "config.json");
    writeProvider(f, "anthropic");
    expect(loadConfig(f).llm.provider).toBe("anthropic");
  });
  it("validates provider names", () => {
    expect(isProvider("auto")).toBe(false); // the app offers no "auto"
    expect(isProvider("local")).toBe(true);
    expect(appProvider("auto")).toBe("local");
    expect(appProvider("openai")).toBe("openai");
    expect(isProvider("openai")).toBe(true);
    expect(isProvider("gemini")).toBe(false);
  });
});

describe("KeyStore", () => {
  const key = "sk-ant-api03-abcdefghijklmnop-wxyz";
  it("round-trips the key encrypted, 0600, and removes it", () => {
    const f = path.join(tmp, "secrets.json");
    const ks = new KeyStore(f, fake());
    expect(ks.get()).toBeNull();
    ks.set(key);
    expect(fs.readFileSync(f, "utf8")).not.toContain("sk-ant");
    expect(fs.statSync(f).mode & 0o777).toBe(0o600);
    expect(new KeyStore(f, fake()).get()).toBe(key);
    ks.set(null);
    expect(ks.get()).toBeNull();
  });
  it("refuses to store in clear when encryption is unavailable", () => {
    const ks = new KeyStore(path.join(tmp, "secrets.json"), fake(false));
    expect(() => ks.set(key)).toThrow(/keychain/i);
  });
  it("an unreadable file means no key", () => {
    const f = path.join(tmp, "secrets.json");
    fs.writeFileSync(f, "{not json");
    expect(new KeyStore(f, fake()).get()).toBeNull();
  });
});

describe("key helpers", () => {
  it("normalizes pasted keys and rejects wrong shapes", () => {
    expect(normalizeKey('  "sk-ant-abc123"\n')).toBe("sk-ant-abc123");
    expect(() => normalizeKey("sk-proj-123")).toThrow(/sk-ant-/);
    expect(() => normalizeKey("sk-ant-a b")).toThrow(/spaces/);
    expect(() => normalizeKey("  ")).toThrow(/empty/);
  });
  it("hints without revealing the key", () => {
    expect(keyHint("sk-ant-api03-secretsecret-a1b2")).toBe("sk-ant-…a1b2");
  });
});

describe("Soniox settings", () => {
  it("writeAsrEngine sets asr.engine and keeps the rest", () => {
    const f = path.join(tmp, "config.json");
    fs.writeFileSync(f, JSON.stringify({ asr: { model: "small" }, llm: { provider: "local" } }));
    writeAsrEngine(f, "soniox");
    expect(JSON.parse(fs.readFileSync(f, "utf8"))).toEqual({ asr: { model: "small", engine: "soniox" }, llm: { provider: "local" } });
    expect(loadConfig(f).asr.engine).toBe("soniox");
    expect(isAppAsrEngine("soniox")).toBe(true);
    expect(isAppAsrEngine("openai-compatible")).toBe(false);
  });
  it("two keys share secrets.json without touching each other", () => {
    const f = path.join(tmp, "secrets.json");
    const anthropic = new KeyStore(f, fake());
    const soniox = new KeyStore(f, fake(), "sonioxApiKey");
    anthropic.set("sk-ant-api03-aaaaaaaaaaaa");
    soniox.set("soniox-key-0123456789abcdef");
    expect(anthropic.get()).toBe("sk-ant-api03-aaaaaaaaaaaa");
    expect(soniox.get()).toBe("soniox-key-0123456789abcdef");
    soniox.set(null);
    expect(soniox.get()).toBeNull();
    expect(anthropic.get()).toBe("sk-ant-api03-aaaaaaaaaaaa");
  });
  it("normalizes Soniox keys", () => {
    expect(normalizeSonioxKey(' "0123456789abcdefXYZ"\n')).toBe("0123456789abcdefXYZ");
    expect(() => normalizeSonioxKey("sk-ant-api03-xxxxxxxxxxxx")).toThrow(/Anthropic/);
    expect(() => normalizeSonioxKey("abc")).toThrow(/too short/);
    expect(keyHint("0123456789abcdefWXYZ", 0)).toBe("…WXYZ");
  });
});

describe("profile name", () => {
  it("writeProfileName sets profile.name and keeps the rest", () => {
    const f = path.join(tmp, "config.json");
    fs.writeFileSync(f, JSON.stringify({ llm: { provider: "local" } }));
    writeProfileName(f, normalizeProfileName("  Minh   Anh \n"));
    expect(JSON.parse(fs.readFileSync(f, "utf8"))).toEqual({ llm: { provider: "local" }, profile: { name: "Minh Anh" } });
    expect(loadConfig(f).profile.name).toBe("Minh Anh");
    expect(loadConfig().profile.name).toBe("");
    expect(normalizeProfileName("")).toBe("");
    expect(() => normalizeProfileName("x".repeat(61))).toThrow(/too long/);
  });
});

describe("API model choice", () => {
  it("writes the model where each provider reads it, keeping the rest", () => {
    const f = path.join(tmp, "config.json");
    fs.writeFileSync(f, JSON.stringify({ llm: { provider: "openai", openai: { timeoutMs: 1000 } } }));
    writeApiModel(f, "openai", "gpt-6-luna");
    writeApiModel(f, "anthropic", "claude-sonnet-5-5");
    const cfg = loadConfig(f);
    expect(cfg.llm.openai).toMatchObject({ model: "gpt-6-luna", timeoutMs: 1000, baseUrl: "https://api.openai.com/v1" });
    expect(cfg.llm.model).toBe("claude-sonnet-5-5");
    expect(cfg.llm.provider).toBe("openai");
  });
  it("checks model ids", () => {
    expect(normalizeModelId(" gpt-6.2-sol ")).toBe("gpt-6.2-sol");
    expect(() => normalizeModelId("")).toThrow(/empty/);
    expect(() => normalizeModelId("gpt 6")).toThrow();
  });
});

describe("normalizeKey per provider", () => {
  it("OpenAI: sk-, not an Anthropic key", () => {
    expect(normalizeKey(" sk-proj-abcdefghijklmnopqrstuvwxyz ", "openai")).toBe("sk-proj-abcdefghijklmnopqrstuvwxyz");
    expect(() => normalizeKey("sk-ant-api03-abcdefghijklmnop", "openai")).toThrow(/Anthropic/);
    expect(() => normalizeKey("abc0123456789abcdef0123", "openai")).toThrow(/sk-/);
    expect(() => normalizeKey("sk-short", "openai")).toThrow(/too short/);
  });
  it("stores each provider's key in its own field", () => {
    const f = path.join(tmp, "secrets.json");
    new KeyStore(f, fake(), "openaiApiKey").set("sk-proj-aaaaaaaaaaaaaaaaaaaa");
    new KeyStore(f, fake(), "anthropicApiKey").set("sk-ant-bbbbbbbbbbbbbbbbbbbb");
    expect(new KeyStore(f, fake(), "openaiApiKey").get()).toBe("sk-proj-aaaaaaaaaaaaaaaaaaaa");
    expect(new KeyStore(f, fake()).get()).toBe("sk-ant-bbbbbbbbbbbbbbbbbbbb");
    expect(new KeyStore(f, fake(), "sonioxApiKey").get()).toBeNull();
  });
});

describe("normalizeProfileAbout", () => {
  it("trims, collapses blank lines, refuses more than ABOUT_MAX", () => {
    expect(normalizeProfileAbout("  Team  kế toán\r\n\r\n\r\nthuế  ")).toBe("Team kế toán\nthuế");
    expect(normalizeProfileAbout(undefined)).toBe("");
    expect(() => normalizeProfileAbout("x".repeat(601))).toThrow();
  });
});

describe("ProfileService", () => {
  it("saves to config.json, the config and the state; too long saves nothing", () => {
    const f = path.join(tmp, "config.json");
    const cfg = { profile: { name: "", about: "" } };
    const store = new Store({ profileName: "", profileAbout: "" } as AppState);
    const p = new ProfileService({ cfg, configFile: f, store });
    expect(p.set({ name: "  Minh  Anh ", about: "a\r\n\r\nb" })).toEqual({ name: "Minh Anh", about: "a\nb" });
    expect(loadConfig(f).profile).toEqual({ name: "Minh Anh", about: "a\nb" });
    expect(p.value).toEqual(cfg.profile);
    expect(store.state).toMatchObject({ profileName: "Minh Anh", profileAbout: "a\nb" });
    expect(() => p.set({ name: "X", about: "x".repeat(601) })).toThrow();
    expect(p.value.name).toBe("Minh Anh");
  });
});
