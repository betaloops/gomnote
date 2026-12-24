/**
 * The project's own LLM (llm.provider "cloud", docs/design/cloud-llm.md): the server asks Anthropic or OpenAI with the
 * project's keys, for accounts with Pro. This process has no account: it asks the app over the relay on 127.0.0.1 named in
 * RELAY_ENV (adapters/cloud/llm-relay.ts), and the app adds the account's token.
 */
import { z } from "zod";
import { APP } from "../../../core/app.js";
import { HttpError } from "../../../core/errors.js";
import { t as tr } from "../../../core/i18n/index.js";
import type { Effort, LLMProvider } from "../../../core/llm.js";
import { cloudErrorSchema, llmLineSchema } from "../../../core/schema/cloud.js";
import { parseJsonReply } from "../sse.js";

/** Address of the relay, its secret included. Set by the app for its own children only. */
export const RELAY_ENV = `${APP.envPrefix}_LLM_RELAY`;

const PREFIX = `${APP.id}:`;
/** In the note, so "Summarize again" knows this version from the one the user's own key made. */
export const cloudLabel = (model: string): string => PREFIX + model;

export interface CloudLlmOptions {
  relay: string;
  model: string;
  timeoutMs: number;
  /** Test hooks. */
  retryDelayMs?: number;
  idleMs?: number;
}

const ATTEMPTS = 3;
/** The server writes a line every 10 s while the model thinks: longer silence means nobody is there. */
const IDLE_MS = 60_000;

interface Answer {
  text: string;
  stop: string;
}

/** Trying again changes nothing. */
class FinalError extends Error {}

export class CloudLlmProvider implements LLMProvider {
  readonly name = "cloud";
  readonly label: string;

  constructor(private readonly o: CloudLlmOptions) {
    this.label = cloudLabel(o.model);
  }

  private async ask(req: { system: string; user: string; effort: Effort; schema?: object }): Promise<Answer> {
    const { system, user, effort, schema } = req;
    const body = JSON.stringify({ model: this.o.model, system, user, effort, schema });
    const total = AbortSignal.timeout(this.o.timeoutMs);
    let last: unknown;
    for (let i = 0; i < ATTEMPTS; i++) {
      // The server limits requests per minute, and a provider says "busy" for a while.
      if (i) await new Promise((r) => setTimeout(r, (this.o.retryDelayMs ?? 5000) * 2 ** (i - 1)));
      try {
        return await this.once(body, total);
      } catch (e) {
        if (total.aborted)
          throw new Error(tr("{name} did not answer within {n} s", { name: APP.name, n: Math.round(this.o.timeoutMs / 1000) }));
        if (e instanceof FinalError) throw e;
        last = e;
      }
    }
    throw last;
  }

  private async once(body: string, total: AbortSignal): Promise<Answer> {
    const silent = new AbortController();
    const idle = () => setTimeout(() => silent.abort(), this.o.idleMs ?? IDLE_MS);
    let timer = idle();
    let rest = "";
    try {
      const res = await fetch(`${this.o.relay}/complete`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
        signal: AbortSignal.any([total, silent.signal]),
      });
      if (!res.ok || !res.body) {
        const e = cloudErrorSchema.safeParse(await res.json().catch(() => null));
        throw this.failure(res.status, e.success ? e.data.error.code : "");
      }
      const dec = new TextDecoder();
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        clearTimeout(timer);
        timer = idle();
        const lines = (rest + dec.decode(chunk, { stream: true })).split("\n");
        rest = lines.pop()!;
        for (const l of lines) {
          const line = llmLineSchema.safeParse(JSON.parse(l || "null"));
          if (!line.success) continue; // still at work, or something a newer server says
          if (line.data.t === "done") return line.data;
          throw this.failure(line.data.retry ? 503 : 400, line.data.code);
        }
      }
      throw new Error(tr("The connection to {name} broke off", { name: APP.name }));
    } catch (e) {
      if (silent.signal.aborted) throw new Error(tr("The connection to {name} broke off", { name: APP.name }));
      throw e;
    } finally {
      clearTimeout(timer);
    }
  }

  private failure(status: number, code: string): Error {
    const name = APP.name;
    if (code === "feature_required") return new FinalError(tr("your account does not include {name} AI (Pro)", { name }));
    if (status === 401) return new FinalError(tr("you are signed out of your {name} account", { name }));
    if (code === "model_unavailable") return new FinalError(tr("{name} no longer offers the model {model}", { name, model: this.o.model }));
    // The month's amount is used up, of this account or of all: later attempts say the same.
    if (code === "quota_exceeded")
      return new FinalError(tr("your account has reached this month's limit of {name} AI; it works again next month", { name }));
    if (code === "llm_paused") return new FinalError(tr("{name} AI is paused for everyone until next month", { name }));
    if (code === "too_large") return new FinalError(tr("the meeting is too long for {name} AI", { name }));
    if (code === "offline") return new HttpError(status, tr("could not reach {name}", { name }));
    const text = `${name}: ${tr("the model did not answer")} (${code || `HTTP ${status}`})`;
    return status === 429 || status >= 500 ? new HttpError(status, text) : new FinalError(text);
  }

  async json<T extends z.ZodType>(req: { system: string; user: string; schema: T; effort: Effort }): Promise<z.infer<T>> {
    const { $schema: _, ...schema } = z.toJSONSchema(req.schema);
    const r = await this.ask({ ...req, schema });
    if (r.stop === "refusal") throw new Error("LLM refused the request");
    if (r.stop === "schema") throw new Error("LLM returned output that does not match the schema");
    if (r.stop === "length") throw new Error("LLM output truncated (max_tokens)");
    let parsed: unknown;
    try {
      parsed = parseJsonReply(r.text);
    } catch {
      throw new Error("LLM returned invalid JSON");
    }
    const v = req.schema.safeParse(parsed);
    if (!v.success) throw new Error("LLM returned output that does not match the schema");
    return v.data as z.infer<T>;
  }

  async text(req: { system: string; user: string; effort: Effort }): Promise<string> {
    const r = await this.ask({ system: req.system, user: req.user, effort: req.effort });
    if (r.stop === "refusal") throw new Error("LLM refused the request");
    if (r.stop === "length") return `${r.text}\n\n> ⚠️ ${tr("The summary was cut off: it hit the length limit.")}`;
    return r.text;
  }
}
