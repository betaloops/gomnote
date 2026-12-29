/**
 * App settings for the AI provider and the ASR engine (thuần Node, có test): `llm.provider`, the
 * model of each API provider and `asr.engine` live in the user's config.json (the file the app
 * passes to the CLI with --config); API keys (Anthropic, OpenAI, Soniox) live encrypted
 * in secrets.json (Electron safeStorage: Keychain on macOS, DPAPI on Windows), never in config.json, and reach the CLI
 * only through the child's environment (API_PROVIDERS[p].env, `asr.soniox.apiKeyEnv`).
 */
import fs from "node:fs";
import path from "node:path";
import { MEETING_LANGUAGES, type MeetingLanguage } from "../core/asr.js";
import { SUMMARY_LANGUAGES, type SummaryLanguage } from "../core/llm.js";
import type { OwnKind } from "../core/cloud.js";
import type { Config } from "../core/config.js";
import type { SyncKind } from "../core/schema/sync.js";
import { apiModelPath, type ApiProviderId } from "../adapters/llm/apis.js";
import { t } from "../core/i18n/index.js";
import { ABOUT_MAX } from "../domain/prompts/context.js";
import { replaceFile } from "../adapters/storage/replace.js";

export type Provider = Config["llm"]["provider"];
/**
 * Providers the app offers, local first (no "auto" in the app; local is
 * the default on first launch). `auto` stays a CLI/config value; the app turns it into `local`.
 */
const PROVIDERS: readonly Provider[] = ["local", "anthropic", "openai", "claude-code", "cloud"];

/** The provider the app shows and saves: `auto` (the CLI default) becomes `local`. */
export function appProvider(p: Provider): Provider {
  return p === "auto" ? "local" : p;
}

export function isProvider(v: unknown): v is Provider {
  return typeof v === "string" && (PROVIDERS as readonly string[]).includes(v);
}

function writeAtomic(file: string, text: string, mode?: number): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.tmp`, text, mode === undefined ? undefined : { mode });
  replaceFile(`${file}.tmp`, file);
}

function readJson(file: string): Record<string, unknown> {
  if (!fs.existsSync(file)) return {};
  const v = JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error(`${file}: không phải object JSON`);
  return v as Record<string, unknown>;
}

/** Set `<section>.<key>` in config.json, keeping every other key the user wrote there. */
function writeSetting(configFile: string, section: string, key: string, value: unknown): void {
  const cfg = readJson(configFile);
  const cur = cfg[section];
  const obj = cur && typeof cur === "object" && !Array.isArray(cur) ? (cur as Record<string, unknown>) : {};
  cfg[section] = { ...obj, [key]: value };
  writeAtomic(configFile, `${JSON.stringify(cfg, null, 2)}\n`);
}

/** Set a nested key (`["llm","openai","model"]`), keeping everything else in config.json. */
function writeSettingPath(configFile: string, keys: string[], value: unknown): void {
  const cfg = readJson(configFile);
  let obj: Record<string, unknown> = cfg;
  for (const k of keys.slice(0, -1)) {
    const cur = obj[k];
    obj = obj[k] = cur && typeof cur === "object" && !Array.isArray(cur) ? { ...(cur as Record<string, unknown>) } : {};
  }
  obj[keys.at(-1)!] = value;
  writeAtomic(configFile, `${JSON.stringify(cfg, null, 2)}\n`);
}

export function writeProvider(configFile: string, provider: Provider): void {
  writeSetting(configFile, "llm", "provider", provider);
}

/** A model id as the provider's API names it: one token, no spaces. */
export function normalizeModelId(raw: unknown): string {
  const m = String(raw ?? "").trim();
  if (!m) throw new Error(t("The model name is empty."));
  if (!/^[\w.:/@-]{1,100}$/.test(m)) throw new Error(t("A model name may only contain letters, digits and . _ - : / @"));
  return m;
}

export function writeApiModel(configFile: string, p: ApiProviderId, model: string): void {
  writeSettingPath(configFile, apiModelPath(p), model);
}

/** Model for Claude Code (`claude --model`): an alias such as "sonnet" or a full model id. */
export function writeClaudeCodeModel(configFile: string, model: string): void {
  writeSettingPath(configFile, ["llm", "claudeCode", "model"], model);
}

/** A version of the project's own models: an id the server offers. */
export function writeCloudModel(configFile: string, kind: OwnKind, model: string): void {
  writeSettingPath(configFile, kind === "text" ? ["llm", "cloud", "model"] : ["asr", "hosted", "model"], model);
}

/** Cài đặt → Model AI: the whisper model (`asr.model`) or the local LLM (`llm.local.model`), a registry id. */
export function writeLocalModel(configFile: string, kind: "whisper" | "llm", id: string): void {
  writeSettingPath(configFile, kind === "whisper" ? ["asr", "model"] : ["llm", "local", "model"], id);
}

/** The user's name (Cài đặt → Hồ sơ): one line, trimmed; "" clears it. */
export function normalizeProfileName(raw: unknown): string {
  const n = String(raw ?? "")
    .replace(/\s+/g, " ")
    .trim();
  if (n.length > 60) throw new Error(t("The name is too long (60 characters at most)."));
  return n;
}

export function writeProfileName(configFile: string, name: string): void {
  writeSetting(configFile, "profile", "name", name);
}

/** "About you and your work" (Cài đặt → Hồ sơ, profile.about): trimmed, blank lines collapsed; "" clears it. */
export function normalizeProfileAbout(raw: unknown): string {
  const a = String(raw ?? "")
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{2,}/g, "\n")
    .trim();
  if (a.length > ABOUT_MAX) throw new Error(t("Too long ({max} characters at most).", { max: ABOUT_MAX }));
  return a;
}

export function writeProfileAbout(configFile: string, about: string): void {
  writeSetting(configFile, "profile", "about", about);
}

/** Engines the app offers; "openai-compatible" needs a hand-written asr.cloud, so config.json only. */
export type AppAsrEngine = "whisper-local" | "soniox" | "hosted";
const APP_ASR_ENGINES: readonly AppAsrEngine[] = ["whisper-local", "soniox", "hosted"];

export function isAppAsrEngine(v: unknown): v is AppAsrEngine {
  return typeof v === "string" && (APP_ASR_ENGINES as readonly string[]).includes(v);
}

export function writeAsrEngine(configFile: string, engine: AppAsrEngine): void {
  writeSetting(configFile, "asr", "engine", engine);
}

export function isMeetingLanguage(v: unknown): v is MeetingLanguage {
  return typeof v === "string" && (MEETING_LANGUAGES as readonly string[]).includes(v);
}

/** Cài đặt → Model AI: the language new meetings are transcribed in. */
export function writeMeetingLanguage(configFile: string, language: MeetingLanguage): void {
  writeSetting(configFile, "asr", "language", language);
}

export function isSummaryLanguage(v: unknown): v is SummaryLanguage {
  return typeof v === "string" && (SUMMARY_LANGUAGES as readonly string[]).includes(v);
}

/** Cài đặt → Model AI: the language summaries are written in. */
export function writeSummaryLanguage(configFile: string, language: SummaryLanguage): void {
  writeSetting(configFile, "llm", "summaryLanguage", language);
}

/** What encrypts the key: Electron's safeStorage in the app, a fake in tests. */
export interface Cipher {
  isEncryptionAvailable(): boolean;
  encryptString(s: string): Buffer;
  decryptString(b: Buffer): string;
}

/** One API key in secrets.json, under `field`; several stores share the file. */
export class KeyStore {
  constructor(
    private readonly file: string,
    private readonly cipher: Cipher,
    private readonly field = "anthropicApiKey",
  ) {}

  get(): string | null {
    try {
      const v = readJson(this.file)[this.field];
      if (typeof v !== "string" || !v) return null;
      return this.cipher.decryptString(Buffer.from(v, "base64")) || null;
    } catch {
      return null; // unreadable (other user, Keychain reset): as if no key
    }
  }

  /** There is one, but it cannot be decrypted, or the file cannot be read: not the same as none. */
  get unreadable(): boolean {
    try {
      return !!readJson(this.file)[this.field] && this.get() === null;
    } catch {
      return true;
    }
  }

  /** null removes the key. Refuses to store it in clear when encryption is unavailable. */
  set(key: string | null): void {
    const data = readJson(this.file);
    if (key) {
      if (!this.cipher.isEncryptionAvailable()) throw new Error(t("The system keychain is not available; the key cannot be saved."));
      data[this.field] = this.cipher.encryptString(key).toString("base64");
    } else {
      delete data[this.field];
    }
    writeAtomic(this.file, `${JSON.stringify(data, null, 2)}\n`, 0o600);
  }
}

/** Basic shape check of a pasted key; the API is the real judge (testKey). */
export function normalizeKey(raw: string, p: ApiProviderId = "anthropic"): string {
  const k = raw.trim().replace(/^["']|["']$/g, "");
  if (!k) throw new Error(t("The key is empty."));
  if (/\s/.test(k)) throw new Error(t("The key must not contain spaces."));
  if (p === "anthropic") {
    if (!k.startsWith("sk-ant-")) throw new Error(t("Anthropic keys start with “sk-ant-”."));
    return k;
  }
  if (k.startsWith("sk-ant-")) throw new Error(t("This is an Anthropic key, not an OpenAI key."));
  if (!k.startsWith("sk-")) throw new Error(t("OpenAI keys start with “sk-”."));
  if (k.length < 20) throw new Error(t("The key is too short."));
  return k;
}

/** Soniox keys have no documented prefix: only the shape is checked here. */
export function normalizeSonioxKey(raw: string): string {
  const k = raw.trim().replace(/^["']|["']$/g, "");
  if (!k) throw new Error(t("The key is empty."));
  if (/\s/.test(k)) throw new Error(t("The key must not contain spaces."));
  if (k.startsWith("sk-ant-")) throw new Error(t("This is an Anthropic key, not a Soniox key."));
  if (k.length < 16) throw new Error(t("The key is too short."));
  return k;
}

/** "sk-ant-…a1b2": enough to recognize, not to use. Keys without a known prefix show only the end. */
export function keyHint(key: string, prefix = 7): string {
  return prefix ? `${key.slice(0, prefix)}…${key.slice(-4)}` : `…${key.slice(-4)}`;
}

/** Cài đặt → Tuỳ chọn → Nhận diện cuộc họp (src/{domain,adapters}/meeting-detect/): one switch, apps and browsers. */
export function writeMeetingDetect(configFile: string, enabled: boolean): void {
  writeSetting(configFile, "meetingDetect", "enabled", enabled);
}

/** Cài đặt → Đồng bộ: one kind of data, on this computer. */
export function writeSyncKind(configFile: string, kind: SyncKind, on: boolean): void {
  writeSetting(configFile, "sync", kind, on);
}

/** Cài đặt → Tuỳ chọn → Ngôn ngữ giao diện (src/core/i18n/). */
export function writeUiLanguage(configFile: string, language: Config["ui"]["language"]): void {
  writeSetting(configFile, "ui", "language", language);
}
