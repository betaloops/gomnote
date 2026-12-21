/**
 * AsrEngine adapter: an OpenAI-style `POST {baseUrl}/audio/transcriptions`
 * endpoint returning `verbose_json` with segments. Covers hosted Whisper-style
 * APIs for benchmarking against the local engine.
 *
 * PRIVACY: this sends meeting audio off the machine. Off by default; only used
 * when `asr.engine` is set to "openai-compatible".
 */
import type { Config } from "../../../core/config.js";
import { fromVerboseJson, type VerboseJsonSegment } from "../engine.js";
import type { AsrEngine, AsrRequest, AsrSegment } from "../../../core/asr.js";

export interface OpenAICompatibleOptions {
  baseUrl: string;
  model: string;
  language: string;
  /** Read from this environment variable; empty name = no Authorization header. */
  apiKeyEnv: string;
  timeoutMs: number;
}

export class OpenAICompatibleEngine implements AsrEngine {
  static fromConfig(cfg: Config): OpenAICompatibleEngine {
    const c = cfg.asr.cloud;
    if (!c.baseUrl) throw new Error('asr.engine "openai-compatible" needs asr.cloud.baseUrl in the config file');
    return new OpenAICompatibleEngine({
      baseUrl: c.baseUrl,
      model: c.model,
      language: cfg.asr.language,
      apiKeyEnv: c.apiKeyEnv,
      timeoutMs: c.timeoutMs,
    });
  }

  constructor(private readonly o: OpenAICompatibleOptions) {}

  get label(): string {
    return `openai-compatible:${this.o.model}@${new URL(this.o.baseUrl).host}`;
  }

  private headers(): Record<string, string> {
    if (!this.o.apiKeyEnv) return {};
    const key = process.env[this.o.apiKeyEnv];
    if (!key) throw new Error(`asr.cloud.apiKeyEnv: environment variable ${this.o.apiKeyEnv} is not set`);
    return { Authorization: `Bearer ${key}` };
  }

  async start(): Promise<void> {
    this.headers(); // fail fast on a missing key, before any audio is processed
  }

  async transcribe(wav: Buffer, req: AsrRequest = {}): Promise<AsrSegment[]> {
    const form = new FormData();
    form.append("file", new Blob([new Uint8Array(wav)], { type: "audio/wav" }), "chunk.wav");
    form.append("model", this.o.model);
    form.append("language", this.o.language);
    form.append("response_format", "verbose_json");
    form.append("timestamp_granularities[]", "segment");
    form.append("temperature", String(req.temperature ?? 0));
    if (req.prompt) form.append("prompt", req.prompt);
    const url = `${this.o.baseUrl.replace(/\/+$/, "")}/audio/transcriptions`;
    const r = await fetch(url, {
      method: "POST",
      headers: this.headers(),
      body: form,
      signal: AbortSignal.timeout(this.o.timeoutMs),
    });
    if (!r.ok) throw new Error(`ASR ${url} HTTP ${r.status}: ${(await r.text()).slice(0, 500)}`);
    const j = (await r.json()) as { segments?: VerboseJsonSegment[]; text?: string };
    if (!j.segments && j.text) {
      throw new Error("ASR endpoint returned no segments (needs verbose_json with segment timestamps)");
    }
    return fromVerboseJson(j.segments);
  }

  async stop(): Promise<void> {
    /* nothing held locally */
  }
}
