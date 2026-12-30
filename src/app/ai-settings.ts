/**
 * Settings → AI models: which speech service and LLM the next note uses, their models, and the API keys saved in the
 * app (Keychain-encrypted in secrets.json, one field each; settings.ts KeyStore).
 * Keys reach the CLI only through `childEnv()` (CLAUDE.md: never on the command line, never in config.json).
 * Provider/model/engine choices are written to config.json and applied to the running config.
 *
 * A cloud service can be chosen before its key is there. Until then the model on this computer does its work
 * (`standIn`): everything that runs something uses `running()` / `cliFlags()`, not the config itself. config.json keeps the choice.
 */
import { APP } from "../core/app.js";
import { MEETING_LANGUAGES } from "../core/asr.js";
import { SUMMARY_LANGUAGES } from "../core/llm.js";
import { describeAsr, isAsrEngine } from "../adapters/asr/engine.js";
import { trySpeechModel } from "../adapters/asr/openai-compatible/openai-compatible.js";
import type { Config } from "../core/config.js";
import { t } from "../core/i18n/index.js";
import { type OwnKind, ownModelName, RELAY_ENV } from "../core/cloud.js";
import { CUSTOM, customHost, onThisComputer } from "../core/custom.js";
import { API_PROVIDER_IDS, API_PROVIDERS, apiModel, isApiProvider, setApiModel, type ApiProviderId } from "../adapters/llm/apis.js";
import { customModels } from "../adapters/custom-service.js";
import { customProvider, listApiModels, localMissing, resolveLlm } from "../adapters/llm/index.js";
import { CLAUDE_CODE_MODELS, findClaude } from "../adapters/llm/claude-code/claude-code.js";
import { HttpError } from "../core/errors.js";
import type { AiSettings, ApiSettings, AppState, AsrView } from "../electron/ipc/views.js";
import type { CloudLlm } from "./cloud-llm.js";
import { speechModels, textModels } from "./model-picks.js";
import { llmCostPerHour, PRICES_AS_OF, sonioxCostPerHour } from "./model-prices.js";
import {
  type CustomChoice,
  dropSpeechKeyEnv,
  isMeetingLanguage,
  isSummaryLanguage,
  isProvider,
  KeyStore,
  keyHint,
  normalizeBaseUrl,
  normalizeCustomKey,
  normalizeKey,
  normalizeModelId,
  normalizeSonioxKey,
  writeApiModel,
  writeClaudeCodeModel,
  writeCloudModel,
  writeCustom,
  writeAsrEngine,
  writeMeetingLanguage,
  writeSummaryLanguage,
  writeProvider,
  type Cipher,
} from "./settings.js";

export interface AiSettingsDeps {
  cfg: Config;
  /** config.json the choices are written to. */
  configFile: string;
  /** secrets.json */
  secretsFile: string;
  cipher: Cipher;
  /** Keys can be read (Electron's safeStorage needs `ready`). */
  ready: () => boolean;
  /** The shell environment (keys from there count when none is saved). */
  env: NodeJS.ProcessEnv;
  /** UI language, handed to children. */
  lang: () => string;
  /** The project's own models, for accounts with Pro; null in a build without a server. */
  cloudLlm?: () => Pick<CloudLlm, "available" | "models" | "speechModels" | "relayUrl"> | null;
  /** Something the window shows changed (effective LLM, ASR, how the project's own models are called). */
  changed: (v: Pick<AppState, "llm" | "asr" | "ownModels">) => void;
  /** The user saved (`removed` false) or removed a key in the app: sync sends it. */
  keyChanged?: (id: string, removed: boolean) => void;
  /** Tests: what "Kiểm tra" asks the provider. Default: its models endpoint. */
  listModels?: (p: ApiProviderId, key: string) => Promise<string[]>;
  fetch?: typeof fetch;
}

/** How long a model tried for the first time may take over a few words; a server on this computer may have to load the model first. */
const TRY_MODEL_MS = 90_000;

/** Services whose key the app saves (not the custom one: it stays on this computer); the names are also used by sync (docs/design/sync.md "API keys"): never changed. */
export const KEY_IDS: readonly string[] = [...API_PROVIDER_IDS, "soniox"];

const OTHER: Record<OwnKind, OwnKind> = { text: "speech", speech: "text" };

type Result = { ok: boolean; error?: string; settings: AiSettings };

export class AiSettingsService {
  private readonly keyStores: Record<ApiProviderId, KeyStore>;
  private readonly savedKeys: Partial<Record<ApiProviderId, string | null>> = {};
  private readonly sonioxStore: KeyStore;
  private savedSoniox: string | null | undefined;
  private readonly customStores: Record<OwnKind, KeyStore>;
  private readonly savedCustom: Partial<Record<OwnKind, string | null>> = {};

  constructor(private readonly d: AiSettingsDeps) {
    this.keyStores = Object.fromEntries(
      API_PROVIDER_IDS.map((p) => [p, new KeyStore(d.secretsFile, d.cipher, API_PROVIDERS[p].keyField)]),
    ) as Record<ApiProviderId, KeyStore>;
    this.sonioxStore = new KeyStore(d.secretsFile, d.cipher, "sonioxApiKey");
    const customStore = (kind: OwnKind) => new KeyStore(d.secretsFile, d.cipher, CUSTOM[kind].keyField);
    this.customStores = { text: customStore("text"), speech: customStore("speech") };
  }

  private get cfg(): Config {
    return this.d.cfg;
  }

  appKey(p: ApiProviderId): string | null {
    if (!this.d.ready()) return null;
    if (this.savedKeys[p] === undefined) this.savedKeys[p] = this.keyStores[p].get();
    return this.savedKeys[p] ?? null;
  }

  /** Key the CLI will see for this provider: the app's, else the shell's. */
  anyKey(p: ApiProviderId): string | undefined {
    return this.appKey(p) ?? this.d.env[API_PROVIDERS[p].env];
  }

  sonioxKey(): string | null {
    if (!this.d.ready()) return null;
    if (this.savedSoniox === undefined) this.savedSoniox = this.sonioxStore.get();
    return this.savedSoniox;
  }

  private customKey(kind: OwnKind): string | null {
    if (!this.d.ready()) return null;
    if (this.savedCustom[kind] === undefined) this.savedCustom[kind] = this.customStores[kind].get();
    return this.savedCustom[kind] ?? null;
  }

  /**
   * Environment for CLI children (pipeline, near-live worker): keys saved in the app win over
   * ones from the shell. Keys travel only this way, never on the command line or in config.json.
   */
  childEnv(): NodeJS.ProcessEnv {
    const env = { ...this.d.env };
    for (const p of API_PROVIDER_IDS) {
      const k = this.appKey(p);
      if (k) env[API_PROVIDERS[p].env] = k;
    }
    const sk = this.sonioxKey();
    if (sk) env[this.cfg.asr.soniox.apiKeyEnv] = sk;
    // Only the one saved with the address: the shell's may be for another service.
    for (const kind of ["text", "speech"] as const) {
      const ck = this.customKey(kind);
      if (ck) env[CUSTOM[kind].keyEnv] = ck;
      else delete env[CUSTOM[kind].keyEnv];
    }
    const relay = this.d.cloudLlm?.()?.relayUrl;
    if (relay) env[RELAY_ENV] = relay;
    else delete env[RELAY_ENV];
    env[`${APP.envPrefix}_UI_LANG`] = this.d.lang(); // errors and note warnings in the UI language (cli/index.ts)
    return env;
  }

  /**
   * Chosen, but it cannot run before the user connects it: the local model stands in. Of the project's own models only the one for
   * speech, without Pro or when the server does not have it: a note without a summary says why, one without a transcript is nothing
   * (docs/design/cloud-llm.md).
   */
  standIn(): { asr: boolean; llm: boolean } {
    const { asr, llm } = this.cfg;
    const own = this.d.cloudLlm?.();
    return {
      asr:
        asr.engine === "hosted"
          ? !own?.available || (own.speechModels !== null && !own.speechModels.some((m) => m.id === asr.hosted.model))
          : asr.engine === "openai-compatible"
            ? !(asr.cloud.baseUrl && asr.cloud.model) || (!!asr.cloud.apiKeyEnv && !this.d.env[asr.cloud.apiKeyEnv])
            : asr.engine === "soniox" && !this.sonioxKey() && !this.d.env[asr.soniox.apiKeyEnv],
      llm: isApiProvider(llm.provider)
        ? !this.anyKey(llm.provider)
        : (llm.provider === "claude-code" && !this.claude()) || (llm.provider === "custom" && !(llm.custom.baseUrl && llm.custom.model)),
    };
  }

  /** The config the next recording and note run with: the user's, with the local model where the chosen service is not connected. */
  running(): Config {
    const { asr, llm } = this.standIn();
    if (!asr && !llm) return this.cfg;
    return {
      ...this.cfg,
      asr: asr ? { ...this.cfg.asr, engine: "whisper-local" } : this.cfg.asr,
      llm: llm ? { ...this.cfg.llm, provider: "local" } : this.cfg.llm,
    };
  }

  /** The same for a CLI child, which reads config.json itself. `live` has no LLM. */
  cliFlags(command: "run" | "live"): string[] {
    const { asr, llm } = this.standIn();
    return [...(asr ? ["--engine", "whisper-local"] : []), ...(llm && command === "run" ? ["--llm", "local"] : [])];
  }

  /** Where Claude Code is on this computer; null = not found. */
  private claude(): string | null {
    return findClaude(this.cfg.llm.claudeCode.command, this.d.env);
  }

  /** Which LLM the next note will use; kind "none" carries the reason. */
  llmInfo(): AppState["llm"] {
    try {
      const c = resolveLlm(this.running(), this.childEnv());
      return c.kind === "none" ? { kind: "none", label: c.reason } : { kind: c.kind, label: c.label };
    } catch (e) {
      return { kind: "none", label: (e as Error).message };
    }
  }

  /** The LLM of `cfg` is (or would be, once downloaded) the local one: its model must be on this computer. */
  usesLocalLlm(cfg = this.cfg): boolean {
    const p = cfg.llm.provider;
    if (p === "local") return true;
    if (p !== "auto") return false;
    const env = this.childEnv();
    return !API_PROVIDER_IDS.some((id) => env[API_PROVIDERS[id].env]);
  }

  asrView(): AsrView {
    const cfg = this.running();
    const a = describeAsr(cfg);
    return { cloud: a.cloud, name: a.engine === "hosted" ? (this.ownModels().speech[cfg.asr.hosted.model] ?? a.name) : a.name };
  }

  /** How the versions of the project's own models are called: what the server says, else the names this build knows. */
  ownModels(): AppState["ownModels"] {
    const own = this.d.cloudLlm?.();
    const names = (kind: OwnKind, list: readonly { id: string; name: string }[]) =>
      Object.fromEntries([...["max", "fast"].map((id) => [id, ownModelName(kind, id)]), ...list.map((m) => [m.id, m.name])]);
    return { text: names("text", own?.models ?? []), speech: names("speech", own?.speechModels ?? []) };
  }

  settings(): AiSettings {
    const cfg = this.cfg;
    const sk = this.sonioxKey();
    const envSk = this.d.env[cfg.asr.soniox.apiKeyEnv];
    const api = (p: ApiProviderId): ApiSettings => {
      const k = this.appKey(p);
      const envKey = this.d.env[API_PROVIDERS[p].env];
      const pre = p === "anthropic" ? 7 : 3;
      const model = apiModel(cfg, p);
      const models = [...new Set([...API_PROVIDERS[p].suggested, model])];
      return {
        name: API_PROVIDERS[p].name,
        env: API_PROVIDERS[p].env,
        console: API_PROVIDERS[p].console,
        key: k
          ? { source: "app", hint: keyHint(k, pre) }
          : envKey
            ? { source: "env", hint: keyHint(envKey, pre) }
            : { source: null, hint: null },
        model,
        models,
        costPerHour: Object.fromEntries(
          models.flatMap((m) => {
            const usd = llmCostPerHour(cfg, p, m);
            return usd === undefined ? [] : [[m, usd]];
          }),
        ),
      };
    };
    return {
      provider: cfg.llm.provider,
      pricesAsOf: PRICES_AS_OF,
      apis: Object.fromEntries(API_PROVIDER_IDS.map((p) => [p, api(p)])) as Record<ApiProviderId, ApiSettings>,
      local: { model: cfg.llm.local.model, missing: localMissing(cfg) },
      claudeCode: {
        model: cfg.llm.claudeCode.model,
        models: [...new Set([...CLAUDE_CODE_MODELS, cfg.llm.claudeCode.model])],
        command: this.claude(),
      },
      custom: { text: this.customView("text"), speech: this.customView("speech") },
      textModels: textModels(),
      cloud: this.cloudModels(),
      standIn: this.standIn(),
      effective: this.llmInfo(),
      summaryLanguage: cfg.llm.summaryLanguage,
      summaryLanguages: [...SUMMARY_LANGUAGES],
      asr: {
        engine: cfg.asr.engine,
        language: cfg.asr.language,
        languages: [...MEETING_LANGUAGES],
        models: speechModels(cfg.asr.language, cfg.asr.soniox),
        sonioxTerms: cfg.asr.soniox.useGlossary,
        sonioxRealtime: cfg.asr.soniox.realtime,
        whisperModel: cfg.asr.model,
        sonioxModel: cfg.asr.soniox.model,
        sonioxCost: sonioxCostPerHour(cfg),
        sonioxKey: sk
          ? { source: "app", hint: keyHint(sk, 0) }
          : envSk
            ? { source: "env", hint: keyHint(envSk, 0) }
            : { source: null, hint: null },
      },
    };
  }

  private cloudModels(): AiSettings["cloud"] {
    const c = this.d.cloudLlm?.();
    if (!c) return null;
    const names = this.ownModels();
    const of = (kind: OwnKind, model: string, offered: readonly { id: string; name: string }[], known: boolean) => {
      const there = offered.some((m) => m.id === model);
      return {
        model,
        models: there ? [...offered] : [{ id: model, name: names[kind][model] ?? model }, ...offered],
        gone: known && !there,
      };
    };
    return {
      text: of("text", this.cfg.llm.cloud.model, c.models, c.models.length > 0),
      speech: of("speech", this.cfg.asr.hosted.model, c.speechModels ?? [], c.speechModels !== null),
      noSpeech: c.speechModels?.length === 0,
    };
  }

  private changed(): void {
    this.d.changed({ llm: this.llmInfo(), asr: this.asrView(), ownModels: this.ownModels() });
  }

  /** Something outside these settings changed what runs (a model downloaded or chosen: app/models.ts). */
  refresh(): void {
    this.changed();
  }

  private attempt(f: () => void): Result {
    try {
      f();
    } catch (e) {
      return { ok: false, error: (e as Error).message, settings: this.settings() };
    }
    this.changed();
    return { ok: true, settings: this.settings() };
  }

  /**
   * Connected or not: without its key, or Claude Code, the local model stands in. The project's own needs Pro, except from the
   * onboarding (`beforePro`): it says so there, and the choice waits as it does when Pro ends.
   */
  setProvider(p: unknown, o: { beforePro?: boolean } = {}): AiSettings {
    if (!isProvider(p)) throw new Error("bad provider");
    if (p === "cloud" && !this.mayChooseOwn(o)) throw new Error("not available for this account");
    if (p === "custom") this.shareCustom("text");
    writeProvider(this.d.configFile, p);
    this.cfg.llm.provider = p;
    this.changed();
    return this.settings();
  }

  setKey(p: unknown, raw: unknown): Result {
    if (!isApiProvider(p)) throw new Error("bad provider");
    return this.attempt(() => {
      const k = raw == null || raw === "" ? null : normalizeKey(String(raw), p);
      this.keyStores[p].set(k);
      this.savedKeys[p] = k; // the choice stays without its key (standIn)
      this.d.keyChanged?.(p, !k);
    });
  }

  setModel(p: unknown, raw: unknown): Result {
    if (!isApiProvider(p)) throw new Error("bad provider");
    return this.attempt(() => {
      const m = normalizeModelId(raw);
      writeApiModel(this.d.configFile, p, m);
      setApiModel(this.cfg, p, m);
    });
  }

  setClaudeCodeModel(raw: unknown): Result {
    return this.attempt(() => {
      const m = normalizeModelId(raw);
      writeClaudeCodeModel(this.d.configFile, m);
      this.cfg.llm.claudeCode.model = m;
    });
  }

  private custom = (kind: OwnKind) => (kind === "text" ? this.cfg.llm.custom : this.cfg.asr.cloud);

  /** A key from the environment, which a config written by hand names (asr.cloud.apiKeyEnv); the app only uses it. */
  private customEnv = (kind: OwnKind): string => (kind === "speech" ? this.cfg.asr.cloud.apiKeyEnv : "");

  private customKeyInUse(kind: OwnKind): string | null {
    const env = this.customEnv(kind);
    return env ? (this.d.env[env] ?? null) : this.customKey(kind);
  }

  private saveCustom(kind: OwnKind, c: CustomChoice): void {
    writeCustom(this.d.configFile, kind, c);
    Object.assign(this.custom(kind), c);
  }

  private saveCustomKey(kind: OwnKind, key: string | null): void {
    this.customStores[kind].set(key);
    this.savedCustom[kind] = key;
    if (!this.customEnv(kind)) return;
    dropSpeechKeyEnv(this.d.configFile);
    this.cfg.asr.cloud.apiKeyEnv = "";
  }

  /** "Custom" chosen for one task while the other already has its service: the same one, so that only a model is left to pick. */
  private shareCustom(kind: OwnKind): void {
    const from = OTHER[kind];
    const { baseUrl } = this.custom(from);
    if (this.custom(kind).baseUrl || !baseUrl || this.customEnv(from)) return;
    this.saveCustomKey(kind, this.customKey(from));
    this.saveCustom(kind, { baseUrl, model: "", models: [] });
  }

  /**
   * "Custom": the address and key, saved when the service answers there. Another address starts without models. Without a key typed, the
   * one saved for that very address counts, also when it was given for the other task; no other key ever does, it would go to the wrong place.
   * A key typed for the address that both tasks use is the new one of both.
   */
  async connectCustom(kind: OwnKind, o: { baseUrl: string; key: string }): Promise<Result> {
    const other = OTHER[kind];
    let baseUrl: string;
    let typed: string | null;
    try {
      baseUrl = normalizeBaseUrl(o.baseUrl);
      typed = normalizeCustomKey(o.key);
    } catch (e) {
      return { ok: false, error: (e as Error).message, settings: this.settings() };
    }
    const same = baseUrl === this.custom(kind).baseUrl;
    const key = typed ?? (same ? this.customKeyInUse(kind) : baseUrl === this.custom(other).baseUrl ? this.customKey(other) : null);
    try {
      await customModels(kind, baseUrl, key ?? "");
    } catch (e) {
      const error =
        e instanceof SyntaxError || (e instanceof HttpError && e.status === 404)
          ? t("No API at this address. Check the base URL: it often ends in /v1.")
          : this.keyError(e, customHost(baseUrl));
      return { ok: false, error, settings: this.settings() };
    }
    return this.attempt(() => {
      if (typed || !same) this.saveCustomKey(kind, key);
      if (!same) this.saveCustom(kind, { baseUrl, model: "", models: [] });
      if (typed && baseUrl === this.custom(other).baseUrl) this.saveCustomKey(other, typed);
    });
  }

  /** Names to suggest; none when the service does not say. */
  async customModels(kind: OwnKind): Promise<string[]> {
    const { baseUrl } = this.custom(kind);
    return baseUrl ? customModels(kind, baseUrl, this.customKeyInUse(kind) ?? "").catch(() => []) : [];
  }

  /**
   * A name used for the first time has to answer a short question, or to listen to a short tone (nothing of a meeting): only that
   * tells whether key and model work, OpenRouter for one lists its models to anybody.
   */
  async setCustomModel(kind: OwnKind, raw: unknown): Promise<Result> {
    const { baseUrl, models } = this.custom(kind);
    let model: string;
    try {
      model = normalizeModelId(raw);
      if (!models.includes(model)) await this.tryCustomModel(kind, baseUrl, model);
    } catch (e) {
      return { ok: false, error: (e as Error).message.split("\n")[0]!.slice(0, 300), settings: this.settings() };
    }
    const now = this.custom(kind);
    if (now.baseUrl !== baseUrl) return { ok: false, error: t("The base URL changed meanwhile."), settings: this.settings() };
    return this.attempt(() => this.saveCustom(kind, { baseUrl, model, models: [...new Set([...now.models, model])] }));
  }

  private async tryCustomModel(kind: OwnKind, baseUrl: string, model: string): Promise<void> {
    const apiKey = this.customKeyInUse(kind) ?? "";
    if (kind === "speech") return trySpeechModel({ baseUrl, model, apiKey, language: this.cfg.asr.language, timeoutMs: TRY_MODEL_MS });
    await customProvider(baseUrl, model, apiKey, TRY_MODEL_MS).text({
      system: "Answer in one word.",
      user: "Reply with OK.",
      effort: "low",
    });
  }

  /** The address, its key and models, for this task only. The choice stays, as when a key is removed (standIn). */
  removeCustom(kind: OwnKind): Result {
    return this.attempt(() => {
      this.saveCustomKey(kind, null);
      this.saveCustom(kind, { baseUrl: "", model: "", models: [] });
    });
  }

  private customView(kind: OwnKind): AiSettings["custom"][OwnKind] {
    const { baseUrl, model, models } = this.custom(kind);
    const key = this.customKeyInUse(kind);
    return {
      baseUrl,
      host: customHost(baseUrl),
      model,
      models: [...new Set([...models, ...(model ? [model] : [])])],
      key: key && keyHint(key, 0),
      onThisComputer: onThisComputer(baseUrl),
      shared: !!baseUrl && baseUrl === this.custom(OTHER[kind]).baseUrl,
    };
  }

  /** A version of the project's own models. The window shows a lock instead, so without Pro nothing gets here. */
  setCloudModel(kind: OwnKind, raw: unknown): Result {
    return this.attempt(() => {
      const m = normalizeModelId(raw);
      const c = this.d.cloudLlm?.();
      if (!c?.available) throw new Error(t("This is a Pro feature."));
      const offered = kind === "text" ? c.models : (c.speechModels ?? []);
      if (offered.length && !offered.some((x) => x.id === m))
        throw new Error(t("{name} no longer offers the model {model}", { name: APP.name, model: ownModelName(kind, m) }));
      writeCloudModel(this.d.configFile, kind, m);
      if (kind === "text") this.cfg.llm.cloud.model = m;
      else this.cfg.asr.hosted.model = m;
    });
  }

  /** "Paste": `text` is what the clipboard has (the window itself never reads it). */
  async pasteKey(p: unknown, text: string): Promise<Result> {
    if (text.trim()) return this.connectKey(p, text);
    return { ok: false, error: t("Nothing to paste yet: copy the key, then try again."), settings: this.settings() };
  }

  private keyError(e: unknown, name: string): string {
    const status = e instanceof HttpError ? e.status : (e as { status?: number }).status;
    return status === 401
      ? t("The key is invalid or has been revoked. Try copying the whole key again.")
      : status === 403
        ? t("The key is not allowed to use the API.")
        : status === 402
          ? t("Your {name} account is out of credit.", { name })
          : t("Could not check: {error}", { error: (e as Error).message.split("\n")[0]! });
  }

  /** Asks the provider whether the key works (lists its models, no transcript sent). */
  private async checkApiKey(p: ApiProviderId, k: string): Promise<{ ids: string[] } | { error: string }> {
    try {
      return { ids: await (this.d.listModels ? this.d.listModels(p, k) : listApiModels(this.cfg, p, k)) };
    } catch (e) {
      return { error: this.keyError(e, API_PROVIDERS[p].name) };
    }
  }

  /** "Kiểm tra": the key in use. The list it returns only tells whether the chosen model is in it. */
  async testKey(p: unknown): Promise<Result> {
    if (!isApiProvider(p)) throw new Error("bad provider");
    const k = this.anyKey(p);
    const name = API_PROVIDERS[p].name;
    if (!k) return { ok: false, error: t("No key yet."), settings: this.settings() };
    const r = await this.checkApiKey(p, k);
    if ("error" in r) return { ok: false, error: r.error, settings: this.settings() };
    const model = apiModel(this.cfg, p);
    const warn =
      r.ids.length && !r.ids.includes(model)
        ? ` ${t("{name} does not list the model {model}; pick another model from the list.", { name, model })}`
        : "";
    this.changed();
    return { ok: !warn, error: warn ? `${t("The key works.")}${warn}` : undefined, settings: this.settings() };
  }

  /**
   * A key typed in the app: checked with the service first, saved only when it works. A wrong key never replaces a
   * good one. What is chosen does not change.
   */
  async connectKey(p: unknown, raw: unknown): Promise<Result> {
    if (p !== "soniox" && !isApiProvider(p)) throw new Error("bad provider");
    const fail = (error: string): Result => ({ ok: false, error, settings: this.settings() });
    let k: string;
    try {
      k = p === "soniox" ? normalizeSonioxKey(String(raw ?? "")) : normalizeKey(String(raw ?? ""), p);
    } catch (e) {
      return fail((e as Error).message);
    }
    if (p === "soniox") {
      const r = await this.checkSonioxKey(k);
      return r.ok ? this.setSonioxKey(k) : fail(r.error ?? t("The key does not work."));
    }
    const r = await this.checkApiKey(p, k);
    if ("error" in r) return fail(r.error);
    const saved = this.setKey(p, k);
    if (!saved.ok) return saved;
    return { ok: true, settings: this.settings() };
  }

  private mayChooseOwn(o: { beforePro?: boolean }): boolean {
    const own = this.d.cloudLlm?.();
    return !!own && (own.available || !!o.beforePro);
  }

  setAsrEngine(e: unknown, o: { beforePro?: boolean } = {}): AiSettings {
    if (!isAsrEngine(e)) throw new Error("bad asr engine");
    if (e === "hosted" && !this.mayChooseOwn(o)) throw new Error("not available for this account");
    if (e === "openai-compatible") this.shareCustom("speech");
    writeAsrEngine(this.d.configFile, e);
    this.cfg.asr.engine = e;
    this.changed();
    return this.settings();
  }

  /** From the next meeting on: a meeting keeps the language it was recorded in (session.json). */
  setMeetingLanguage(l: unknown): AiSettings {
    if (!isMeetingLanguage(l)) throw new Error("bad meeting language");
    writeMeetingLanguage(this.d.configFile, l);
    this.cfg.asr.language = l;
    this.changed();
    return this.settings();
  }

  /** From the next summary on, "Summarize again" of an old meeting included. */
  setSummaryLanguage(l: unknown): AiSettings {
    if (!isSummaryLanguage(l)) throw new Error("bad summary language");
    writeSummaryLanguage(this.d.configFile, l);
    this.cfg.llm.summaryLanguage = l;
    this.changed();
    return this.settings();
  }

  setSonioxKey(raw: unknown): Result {
    return this.attempt(() => {
      const k = raw == null || raw === "" ? null : normalizeSonioxKey(String(raw));
      this.sonioxStore.set(k);
      this.savedSoniox = k;
      this.d.keyChanged?.("soniox", !k);
    });
  }

  private storeOf = (id: string): KeyStore => (isApiProvider(id) ? this.keyStores[id] : this.sonioxStore);

  /** For sync: the keys saved in the app, never one from the shell. */
  storedKeys(): { keys: Record<string, string>; unreadable: string[] } {
    if (!this.d.ready()) throw new Error("the keychain is not ready");
    const keys = KEY_IDS.flatMap((id) => {
      const k = this.storeOf(id).get();
      return k ? [[id, k] as const] : [];
    });
    return { keys: Object.fromEntries(keys), unreadable: KEY_IDS.filter((id) => this.storeOf(id).unreadable) };
  }

  /** From sync: all of them; a service that is missing has none any more. What is chosen does not change. */
  takeKeys(keys: Record<string, string>): void {
    for (const id of KEY_IDS) {
      const k = keys[id] ?? null;
      const store = this.storeOf(id);
      if (store.get() !== k) store.set(k);
      if (isApiProvider(id)) this.savedKeys[id] = k;
      else this.savedSoniox = k;
    }
    this.changed();
  }

  /** "Kiểm tra": the Soniox key in use. */
  async testSonioxKey(): Promise<{ ok: boolean; error?: string }> {
    const k = this.sonioxKey() ?? this.d.env[this.cfg.asr.soniox.apiKeyEnv];
    return k ? this.checkSonioxKey(k) : { ok: false, error: t("No key yet.") };
  }

  /** Asks Soniox whether the key works (lists models, no audio sent). */
  private async checkSonioxKey(k: string): Promise<{ ok: boolean; error?: string }> {
    const s = this.cfg.asr.soniox;
    try {
      const r = await (this.d.fetch ?? fetch)(`${s.baseUrl.replace(/\/+$/, "")}/models`, {
        headers: { Authorization: `Bearer ${k}` },
        signal: AbortSignal.timeout(15_000),
      });
      if (r.status === 401) return { ok: false, error: t("The key is invalid or has been revoked. Try copying the whole key again.") };
      if (!r.ok) return { ok: false, error: t("Soniox returned HTTP {status}.", { status: r.status }) };
      const j = (await r.json()) as { models?: { id: string; languages?: { code: string }[] }[] };
      const m = j.models?.find((x) => x.id === s.model);
      if (j.models && !m) return { ok: false, error: t("The key works, but the model {model} is not available.", { model: s.model }) };
      const lang = this.cfg.asr.language;
      if (m?.languages && !m.languages.some((l) => l.code === lang))
        return {
          ok: false,
          error:
            lang === "vi"
              ? t("The model {model} does not support Vietnamese.", { model: m.id })
              : t("The model {model} does not support English.", { model: m.id }),
        };
      return { ok: true };
    } catch (e) {
      return { ok: false, error: t("Could not check: {error}", { error: (e as Error).message.split("\n")[0]! }) };
    }
  }
}
