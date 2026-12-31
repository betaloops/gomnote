/**
 * AsrEngine adapter: the project's own speech recognition (docs/design/cloud-llm.md), for accounts with Pro. One VAD chunk per
 * request, through the app's relay on 127.0.0.1 (adapters/cloud/llm-relay.ts), which adds the account's token.
 * The server says which model does the work behind each version, not the app, and does not tell.
 *
 * PRIVACY: sends meeting audio to the project's server, which passes it on and keeps none. Only when chosen (`asr.engine: "hosted"`).
 */
import { APP } from "../../../core/app.js";
import type { AsrEngine, AsrRequest, AsrSegment, MeetingLanguage } from "../../../core/asr.js";
import { ownModelName, RELAY_ENV } from "../../../core/cloud.js";
import type { Config } from "../../../core/config.js";
import { t as tr } from "../../../core/i18n/index.js";
import { cloudErrorSchema, speechSchema } from "../../../core/schema/cloud.js";
import { cloudFailure, FinalError } from "../../cloud/failure.js";

export interface HostedOptions {
  /** null = started without the app, or the account may not use it. */
  relay: string | null;
  model: string;
  language: MeetingLanguage;
  timeoutMs: number;
  /** Test hook. */
  retryDelayMs?: number;
}

const ATTEMPTS = 4;
/** It will not work again soon. */
const HELP = ["quota_exceeded", "daily_quota_exceeded", "llm_paused", "speech_unavailable"];

export class HostedEngine implements AsrEngine {
  /** Known with the first answer: it depends on the model behind the version. */
  deterministic = false;

  static fromConfig(cfg: Config, env: NodeJS.ProcessEnv = process.env): HostedEngine {
    return new HostedEngine({ relay: env[RELAY_ENV] ?? null, language: cfg.asr.language, ...cfg.asr.hosted });
  }

  constructor(private readonly o: HostedOptions) {}

  get label(): string {
    return `hosted:${this.o.model}`;
  }

  private relay(): string {
    if (!this.o.relay) throw new Error(tr("{app} AI needs an account with Pro, signed in in the app", { app: APP.name }));
    return this.o.relay;
  }

  async start(): Promise<void> {
    this.relay(); // before any audio is processed
  }

  async transcribe(wav: Buffer, req: AsrRequest = {}): Promise<AsrSegment[]> {
    let last: unknown;
    for (let i = 0; i < ATTEMPTS; i++) {
      if (i) await new Promise((r) => setTimeout(r, (this.o.retryDelayMs ?? 2000) * 2 ** (i - 1)));
      try {
        return await this.once(wav, req);
      } catch (e) {
        if (e instanceof FinalError) throw e;
        last = e;
      }
    }
    throw last;
  }

  private async once(wav: Buffer, req: AsrRequest): Promise<AsrSegment[]> {
    const form = new FormData();
    form.append("file", new Blob([new Uint8Array(wav)], { type: "audio/wav" }), "chunk.wav");
    form.append("model", this.o.model);
    form.append("language", this.o.language);
    form.append("temperature", String(req.temperature ?? 0));
    if (req.prompt) form.append("prompt", req.prompt);
    const res = await fetch(`${this.relay()}/transcribe`, { method: "POST", body: form, signal: AbortSignal.timeout(this.o.timeoutMs) });
    const data: unknown = await res.json().catch(() => null);
    if (!res.ok) {
      const parsed = cloudErrorSchema.safeParse(data);
      const code = parsed.success ? parsed.data.error.code : "";
      const e = cloudFailure(res.status, code, {
        model: ownModelName("speech", this.o.model),
        tooLong: `${APP.name}: ${tr("the model did not answer")} (too_large)`,
      });
      // Without a transcript there is nothing: say what works today.
      if (HELP.includes(code))
        throw new FinalError(
          `${e.message}. ${tr("Choose a speech model on this computer in Settings → AI models, then create the notes again.")}`,
        );
      throw e;
    }
    const a = speechSchema.parse(data);
    this.deterministic = a.repeatable;
    return a.segments;
  }

  async stop(): Promise<void> {
    /* nothing held locally */
  }
}
