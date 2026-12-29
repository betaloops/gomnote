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
import { describeAsr } from "../adapters/asr/engine.js";
import type { Config } from "../core/config.js";
import { t } from "../core/i18n/index.js";
import { type OwnKind, ownModelName, RELAY_ENV } from "../core/cloud.js";
import { API_PROVIDER_IDS, API_PROVIDERS, apiModel, isApiProvider, setApiModel, type ApiProviderId } from "../adapters/llm/apis.js";
import { listApiModels, localMissing, resolveLlm } from "../adapters/llm/index.js";
import { CLAUDE_CODE_MODELS, findClaude } from "../adapters/llm/claude-code/claude-code.js";
import { HttpError } from "../core/errors.js";
import type { AiSettings, ApiSettings, AppState, AsrView } from "../electron/ipc/views.js";
import type { CloudLlm } from "./cloud-llm.js";
import { speechModels, textModels } from "./model-picks.js";
import { llmCostPerHour, PRICES_AS_OF, sonioxCostPerHour } from "./model-prices.js";
import {
  isAppAsrEngine,
  isMeetingLanguage,
  isSummaryLanguage,
  isProvider,
  KeyStore,
  keyHint,
  normalizeKey,
  normalizeModelId,
  normalizeSonioxKey,
  writeApiModel,
  writeClaudeCodeModel,
  writeCloudModel,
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

/** Services whose key the app saves; the names are also used by sync (docs/design/sync.md "API keys"): never changed. */
export const KEY_IDS: readonly string[] = [...API_PROVIDER_IDS, "soniox"];

type Result = { ok: boolean; error?: string; settings: AiSettings };

export class AiSettingsService {
  private readonly keyStores: Record<ApiProviderId, KeyStore>;
  private readonly savedKeys: Partial<Record<ApiProviderId, string | null>> = {};
  private readonly sonioxStore: KeyStore;
  private savedSoniox: string | null | undefined;

  constructor(private readonly d: AiSettingsDeps) {
    this.keyStores = Object.fromEntries(
      API_PROVIDER_IDS.map((p) => [p, new KeyStore(d.secretsFile, d.cipher, API_PROVIDERS[p].keyField)]),
    ) as Record<ApiProviderId, KeyStore>;
    this.sonioxStore = new KeyStore(d.secretsFile, d.cipher, "sonioxApiKey");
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
          : asr.engine === "soniox" && !this.sonioxKey() && !this.d.env[asr.soniox.apiKeyEnv],
      llm: isApiProvider(llm.provider) ? !this.anyKey(llm.provider) : llm.provider === "claude-code" && !this.claude(),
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

  /** Asks the provider whether the key works (lists its models, no transcript sent). */
  private async checkApiKey(p: ApiProviderId, k: string): Promise<{ ids: string[] } | { error: string }> {
    try {
      return { ids: await (this.d.listModels ? this.d.listModels(p, k) : listApiModels(this.cfg, p, k)) };
    } catch (e) {
      const status = e instanceof HttpError ? e.status : (e as { status?: number }).status;
      const name = API_PROVIDERS[p].name;
      const error =
        status === 401
          ? t("The key is invalid or has been revoked. Try copying the whole key again.")
          : status === 403
            ? t("The key is not allowed to use the API.")
            : status === 402
              ? t("Your {name} account is out of credit.", { name })
              : t("Could not check: {error}", { error: (e as Error).message.split("\n")[0]! });
      return { error };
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
    if (!isAppAsrEngine(e)) throw new Error("bad asr engine");
    if (e === "hosted" && !this.mayChooseOwn(o)) throw new Error("not available for this account");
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
