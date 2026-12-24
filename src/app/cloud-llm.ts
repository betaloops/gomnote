/**
 * The project's own LLM (docs/design/cloud-llm.md), as the app uses it: whether the account may, which models there are, and
 * the relay its children go through. The account's token never leaves this process.
 */
import type { CloudClient, CloudModel, FeatureState } from "../core/cloud.js";
import type { LlmRelay } from "../adapters/cloud/llm-relay.js";
import type { AccountService } from "./account.js";

/** The list of models is asked for again after this long. */
const FRESH_MS = 3600_000;

export interface CloudLlmDeps {
  account: Pick<AccountService, "call" | "features">;
  client: Pick<CloudClient, "llmModels" | "completeLlm">;
  listen: (
    complete: (request: string, signal: AbortSignal) => Promise<ReadableStream<Uint8Array>>,
    log: (m: string) => void,
  ) => Promise<LlmRelay>;
  /** The feature opened or closed, or the models are others. */
  onChange: () => void;
  log: (m: string) => void;
}

export class CloudLlm {
  private relay: LlmRelay | null = null;
  private list: CloudModel[] = [];
  private loadedAt = 0;
  private loading: Promise<void> | null = null;
  private was: FeatureState | null = null;

  constructor(private readonly d: CloudLlmDeps) {}

  get available(): boolean {
    return this.d.account.features.llm === "available";
  }

  /** What the server offers, the default one first; empty = not known yet. */
  get models(): CloudModel[] {
    return this.list;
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
        (request, signal) => this.d.account.call((t) => this.d.client.completeLlm(t, request, signal)),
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
        const list = await this.d.account.call((t) => this.d.client.llmModels(t));
        const changed = JSON.stringify(list) !== JSON.stringify(this.list);
        this.list = list;
        this.loadedAt = Date.now();
        if (changed) this.d.onChange();
      } catch (e) {
        this.d.log(`llm: models not loaded: ${(e as Error).message}`);
      } finally {
        this.loading = null;
      }
    })();
    return this.loading;
  }

  stop(): void {
    this.relay?.close();
    this.relay = null;
  }
}
