/**
 * Cài đặt → Mô hình AI / Nhận dạng giọng nói: which LLM and ASR engine the next note uses, their models,
 * and the API keys saved in the app (Keychain-encrypted in secrets.json, one field each; settings.ts KeyStore).
 * Keys reach the CLI only through `childEnv()` (CLAUDE.md: never on the command line, never in config.json).
 * Provider/model/engine choices are written to config.json and applied to the running config.
 */
import { APP } from "../core/app.js";
import { MEETING_LANGUAGES } from "../core/asr.js";
import { describeAsr } from "../adapters/asr/engine.js";
import type { Config } from "../core/config.js";
import { t } from "../core/i18n/index.js";
import { API_PROVIDER_IDS, API_PROVIDERS, apiModel, isApiProvider, setApiModel, type ApiProviderId } from "../adapters/llm/apis.js";
import { listApiModels, localMissing, resolveLlm } from "../adapters/llm/index.js";
import { RELAY_ENV } from "../adapters/llm/cloud/cloud.js";
import { CLAUDE_CODE_MODELS, CLAUDE_CODE_RECOMMENDED, findClaude } from "../adapters/llm/claude-code/claude-code.js";
import { HttpError } from "../core/errors.js";
import type { AiSettings, ApiSettings, AppState, AsrView } from "../electron/ipc/views.js";
import type { CloudLlm } from "./cloud-llm.js";
import { speechPicks } from "./model-picks.js";
import { llmCostPerHour, PRICES_AS_OF, sonioxCostPerHour } from "./model-prices.js";
import {
  isAppAsrEngine,
  isMeetingLanguage,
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
  /** The project's own LLM, for accounts with Pro; null in a build without a server. */
  cloudLlm?: () => Pick<CloudLlm, "available" | "models" | "relayUrl"> | null;
  /** Something the window shows changed (effective LLM, ASR). */
  changed: (v: { llm: AppState["llm"]; asr: AsrView }) => void;
  /** Tests: what "Kiểm tra" asks the provider. Default: its models endpoint. */
  listModels?: (p: ApiProviderId, key: string) => Promise<string[]>;
  fetch?: typeof fetch;
}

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

  /** Which LLM the next note will use; kind "none" carries the reason. */
  llmInfo(): AppState["llm"] {
    try {
      const c = resolveLlm(this.cfg, this.childEnv());
      return c.kind === "none" ? { kind: "none", label: c.reason } : { kind: c.kind, label: c.label };
    } catch (e) {
      return { kind: "none", label: (e as Error).message };
    }
  }

  /** The next note's LLM is (or would be, once downloaded) the local one: its model must be on this computer. */
  usesLocalLlm(): boolean {
    const p = this.cfg.llm.provider;
    if (p === "local") return true;
    if (p !== "auto") return false;
    const env = this.childEnv();
    return !API_PROVIDER_IDS.some((id) => env[API_PROVIDERS[id].env]);
  }

  asrView(): AsrView {
    const a = describeAsr(this.cfg);
    return { cloud: a.cloud, name: a.name };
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
      const models = [...new Set([model, ...API_PROVIDERS[p].suggested])];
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
        models: [...new Set([cfg.llm.claudeCode.model, ...CLAUDE_CODE_MODELS])],
        recommended: CLAUDE_CODE_RECOMMENDED,
        command: findClaude(cfg.llm.claudeCode.command, this.d.env),
      },
      cloud: this.cloudModels(),
      effective: this.llmInfo(),
      asr: {
        engine: cfg.asr.engine,
        language: cfg.asr.language,
        languages: [...MEETING_LANGUAGES],
        picks: speechPicks(cfg.asr.language),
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
    const { model } = this.cfg.llm.cloud;
    const gone = c.models.length > 0 && !c.models.some((m) => m.id === model);
    return { model, models: gone || !c.models.length ? [{ id: model, name: model }, ...c.models] : c.models, gone };
  }

  private changed(): void {
    this.d.changed({ llm: this.llmInfo(), asr: this.asrView() });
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

  setProvider(p: unknown): AiSettings {
    if (!isProvider(p)) throw new Error("bad provider");
    if (p === "cloud" && !this.d.cloudLlm?.()?.available) throw new Error("not available for this account");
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
      this.savedKeys[p] = k;
      // The chosen provider lost its key: back to the local model, so notes keep being made.
      if (this.cfg.llm.provider === p && !this.anyKey(p)) {
        writeProvider(this.d.configFile, "local");
        this.cfg.llm.provider = "local";
      }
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

  /** A model of the project's own LLM. The window shows a lock instead, so without Pro nothing gets here. */
  setCloudModel(raw: unknown): Result {
    return this.attempt(() => {
      const m = normalizeModelId(raw);
      const c = this.d.cloudLlm?.();
      if (!c?.available) throw new Error(t("This is a Pro feature."));
      if (c.models.length && !c.models.some((x) => x.id === m))
        throw new Error(t("{name} no longer offers the model {model}", { name: APP.name, model: m }));
      writeCloudModel(this.d.configFile, m);
      this.cfg.llm.cloud.model = m;
    });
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
          ? t("The key is invalid or has been revoked.")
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
   * good one, and the caller switches to the cloud model only after this succeeded.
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

  setAsrEngine(e: unknown): AiSettings {
    if (!isAppAsrEngine(e)) throw new Error("bad asr engine");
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

  setSonioxKey(raw: unknown): Result {
    return this.attempt(() => {
      const k = raw == null || raw === "" ? null : normalizeSonioxKey(String(raw));
      this.sonioxStore.set(k);
      this.savedSoniox = k;
      if (this.cfg.asr.engine === "soniox" && !k && !this.d.env[this.cfg.asr.soniox.apiKeyEnv]) {
        writeAsrEngine(this.d.configFile, "whisper-local");
        this.cfg.asr.engine = "whisper-local";
      }
    });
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
      if (r.status === 401) return { ok: false, error: t("The key is invalid or has been revoked.") };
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
