/**
 * AsrEngine adapter: an OpenAI-style `POST {baseUrl}/audio/transcriptions` endpoint. In the app it is the speech model "Custom"
 * (core/custom.ts); by hand in config.json, `asr.cloud`. Asked for `verbose_json` with segments; a model that only gives the text is
 * taken too, its chunk is then one segment.
 *
 * PRIVACY: this sends meeting audio to that address. Off by default; only used
 * when `asr.engine` is set to "openai-compatible".
 */
import type { Config } from "../../../core/config.js";
import { CUSTOM, customHost } from "../../../core/custom.js";
import { HttpError } from "../../../core/errors.js";
import { t as tr } from "../../../core/i18n/index.js";
import { decodeWav, encodeWavPcm16 } from "../../audio/wav.js";
import { fromVerboseJson, type VerboseJsonSegment } from "../engine.js";
import type { AsrEngine, AsrRequest, AsrSegment } from "../../../core/asr.js";

export interface OpenAICompatibleOptions {
  baseUrl: string;
  model: string;
  language: string;
  /** Read from this environment variable; empty name = `apiKey`. */
  apiKeyEnv: string;
  /** Empty = no Authorization header. */
  apiKey?: string;
  timeoutMs: number;
  /** Requests per chunk when the service is busy or out of reach. Default 4. */
  attempts?: number;
  /** Test hook. */
  retryDelayMs?: number;
}

const ATTEMPTS = 4;
/** The longest wait a service may ask for (Retry-After): near-live has to be able to stop. */
const MAX_WAIT_MS = 20_000;

export class OpenAICompatibleEngine implements AsrEngine {
  /** The model turned `verbose_json` down: not asked for again. */
  private textOnly = false;

  static fromConfig(cfg: Config, env: NodeJS.ProcessEnv = process.env): OpenAICompatibleEngine {
    const c = cfg.asr.cloud;
    if (!c.baseUrl) throw new Error('asr.engine "openai-compatible" needs asr.cloud.baseUrl in the config file');
    return new OpenAICompatibleEngine({
      baseUrl: c.baseUrl,
      model: c.model,
      language: cfg.asr.language,
      apiKeyEnv: c.apiKeyEnv,
      apiKey: env[CUSTOM.speech.keyEnv],
      timeoutMs: c.timeoutMs,
    });
  }

  constructor(private readonly o: OpenAICompatibleOptions) {}

  get label(): string {
    return `openai-compatible:${this.o.model}@${new URL(this.o.baseUrl).host}`;
  }

  private headers(): Record<string, string> {
    if (!this.o.apiKeyEnv) return this.o.apiKey ? { Authorization: `Bearer ${this.o.apiKey}` } : {};
    const key = process.env[this.o.apiKeyEnv];
    if (!key) throw new Error(`asr.cloud.apiKeyEnv: environment variable ${this.o.apiKeyEnv} is not set`);
    return { Authorization: `Bearer ${key}` };
  }

  async start(): Promise<void> {
    this.headers(); // fail fast on a missing key, before any audio is processed
  }

  async transcribe(wav: Buffer, req: AsrRequest = {}): Promise<AsrSegment[]> {
    if (this.textOnly) return this.send(wav, req);
    try {
      return await this.send(wav, req);
    } catch (e) {
      if (!(e instanceof HttpError && (e.status === 400 || e.status === 422))) throw e;
      // Perhaps only the format was wrong (OpenAI's gpt-4o-transcribe knows no verbose_json).
      this.textOnly = true;
      try {
        return await this.send(wav, req);
      } catch {
        this.textOnly = false;
        throw e;
      }
    }
  }

  private async send(wav: Buffer, req: AsrRequest): Promise<AsrSegment[]> {
    const form = new FormData();
    form.append("file", new Blob([new Uint8Array(wav)], { type: "audio/wav" }), "chunk.wav");
    form.append("model", this.o.model);
    form.append("language", this.o.language);
    form.append("response_format", this.textOnly ? "json" : "verbose_json");
    if (!this.textOnly) form.append("timestamp_granularities[]", "segment");
    form.append("temperature", String(req.temperature ?? 0));
    if (req.prompt) form.append("prompt", req.prompt);
    const j = (await (await this.post(form)).json()) as { segments?: VerboseJsonSegment[]; text?: string };
    if (j.segments?.length) return fromVerboseJson(spaced(j.segments));
    if (!j.segments && typeof j.text !== "string")
      throw new Error(tr("{name} returned no transcript", { name: customHost(this.o.baseUrl) }));
    const text = j.text?.trim();
    if (!text) return [];
    const { samples, sampleRate } = decodeWav(wav);
    return [{ start: 0, end: samples.length / sampleRate, text }];
  }

  private async post(body: FormData): Promise<Response> {
    const name = customHost(this.o.baseUrl);
    const last = this.o.attempts ?? ATTEMPTS;
    for (let i = 1; ; i++) {
      let wait = (this.o.retryDelayMs ?? 2000) * 2 ** (i - 1);
      let failed: Error;
      try {
        const r = await fetch(`${this.o.baseUrl.replace(/\/+$/, "")}/audio/transcriptions`, {
          method: "POST",
          headers: this.headers(),
          body,
          signal: AbortSignal.timeout(this.o.timeoutMs),
        });
        if (r.ok) return r;
        const text = (await r.text()).slice(0, 500);
        const why =
          r.status === 401
            ? tr("the key is invalid or has been revoked")
            : r.status === 402
              ? tr("the account is out of credit")
              : r.status === 404
                ? tr("no model {model}", { model: this.o.model })
                : `HTTP ${r.status}`;
        failed = new HttpError(r.status, `${name}: ${why}: ${text}`);
        if (r.status !== 429 && r.status < 500) throw failed;
        wait = Math.min(Math.max(wait, Number(r.headers.get("retry-after")) * 1000 || 0), MAX_WAIT_MS);
      } catch (e) {
        // A TypeError is fetch's word for "no connection"; the reason is in its cause.
        if (!(e instanceof TypeError)) throw e;
        failed = new Error(`${name}: ${(e.cause as Error | undefined)?.message || e.message}`);
      }
      if (i >= last) throw failed;
      await new Promise((r) => setTimeout(r, wait));
    }
  }

  async stop(): Promise<void> {
    /* nothing held locally */
  }
}

/**
 * Whisper starts a segment with a space unless it goes on inside a word, and the pipeline glues on what has none
 * (joinSplitWords). Services that trim their segments would have their words glued together.
 */
function spaced(segments: VerboseJsonSegment[]): VerboseJsonSegment[] {
  return segments.some((s) => /^\s/.test(s.text)) ? segments : segments.map((s) => ({ ...s, text: ` ${s.text}` }));
}

/** One request with two seconds of a quiet tone, nothing of a meeting: whether address, key and model work together. */
export async function trySpeechModel(o: Pick<OpenAICompatibleOptions, "baseUrl" | "model" | "language" | "apiKey" | "timeoutMs">) {
  const tone = Float32Array.from({ length: 32_000 }, (_, i) => 0.05 * Math.sin((2 * Math.PI * 220 * i) / 16_000));
  await new OpenAICompatibleEngine({ ...o, apiKeyEnv: "", attempts: 1 }).transcribe(encodeWavPcm16(tone, 16_000));
}
