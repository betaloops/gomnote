/**
 * The project's own models (docs/design/cloud-llm.md), for text and for speech, as the app uses them: whether the account may (one
 * feature, "llm", for both), which versions there are, and the relay its children go through. The account's token never leaves this process.
 */
import type { CloudClient, CloudModel, FeatureState } from "../core/cloud.js";
import type { LlmRelay, RelayTo } from "../adapters/cloud/llm-relay.js";
import type { AccountService } from "./account.js";

/** The list of models is asked for again after this long. */
const FRESH_MS = 3600_000;
/** Without speech recognition there (yet) it can be chosen all the same, and notes may wait for it: asked again by itself, this often. */
const NO_SPEECH_MS = 10 * 60_000;

export interface CloudLlmDeps {
  account: Pick<AccountService, "call" | "features">;
  client: Pick<CloudClient, "llmModels" | "completeLlm" | "speechModels" | "transcribe">;
  listen: (to: RelayTo, log: (m: string) => void) => Promise<LlmRelay>;
  /** The feature opened or closed, or the models are others. */
  onChange: () => void;
  log: (m: string) => void;
  /** Tests: NO_SPEECH_MS. */
  noSpeechMs?: number;
}

export class CloudLlm {
  private relay: LlmRelay | null = null;
  private list: CloudModel[] = [];
  private voices: CloudModel[] | null = null;
  private loadedAt = 0;
  private loading: Promise<void> | null = null;
  private was: FeatureState | null = null;
  private again: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly d: CloudLlmDeps) {}

  get available(): boolean {
    return this.d.account.features.llm === "available";
  }

  /** What the server offers, the default one first; empty = not known yet. */
  get models(): CloudModel[] {
    return this.list;
  }

  /** The same for speech recognition; null = not known yet, empty = the server has none. */
  get speechModels(): CloudModel[] | null {
    return this.voices;
  }

  /** For the environment of a child; null = the account may not use it (or the relay is not up yet). */
  get relayUrl(): string | null {
    return this.available ? (this.relay?.url ?? null) : null;
  }

  /** Signed in or out, or the features changed. */
  accountChanged(): void {
    const now = this.d.account.features.llm;
    if (now === this.was) return;
    this.was = now;
    this.d.onChange();
    if (now === "available") void this.start();
    else {
      this.stop();
      this.list = [];
      this.voices = null;
      this.loadedAt = 0;
    }
  }

  private async start(): Promise<void> {
    await Promise.all([this.listen(), this.load()]);
  }

  private async listen(): Promise<void> {
    if (this.relay) return;
    try {
      const relay = await this.d.listen(
        {
          complete: (request, signal) => this.d.account.call((t) => this.d.client.completeLlm(t, request, signal)),
          transcribe: (form, signal) => this.d.account.call((t) => this.d.client.transcribe(t, form, signal)),
        },
        this.d.log,
      );
      if (this.relay || !this.available) return relay.close();
      this.relay = relay;
      this.d.onChange();
    } catch (e) {
      this.d.log(`llm: no relay: ${(e as Error).message}`);
    }
  }

  /** The models, when they are not known or an hour old. Never throws: offline, the last list stays. */
  load(): Promise<void> {
    if (!this.available || Date.now() - this.loadedAt < FRESH_MS) return Promise.resolve();
    this.loading ??= (async () => {
      try {
        const { client } = this.d;
        const [list, voices] = await this.d.account.call((t) => Promise.all([client.llmModels(t), client.speechModels(t)]));
        const changed = JSON.stringify([list, voices]) !== JSON.stringify([this.list, this.voices]);
        this.list = list;
        this.voices = voices;
        this.loadedAt = Date.now();
        if (changed) this.d.onChange();
      } catch (e) {
        this.d.log(`llm: models not loaded: ${(e as Error).message}`);
      } finally {
        this.loading = null;
        this.askAgain();
      }
    })();
    return this.loading;
  }

  private askAgain(): void {
    if (this.again) clearTimeout(this.again);
    this.again = null;
    if (!this.available || this.voices?.length !== 0) return;
    this.again = setTimeout(() => {
      this.loadedAt = 0;
      void this.load();
    }, this.d.noSpeechMs ?? NO_SPEECH_MS);
    this.again.unref();
  }

  stop(): void {
    if (this.again) clearTimeout(this.again);
    this.again = null;
    this.relay?.close();
    this.relay = null;
  }
}
