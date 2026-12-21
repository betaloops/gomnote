/**
 * Cloud LLM over the OpenAI Chat Completions API (llm.provider "openai"). Plain fetch, no SDK.
 * `max_completion_tokens`, `reasoning_effort` low…max (GPT-6), JSON via
 * `response_format: json_schema` (not strict: zod validates afterwards).
 *
 * Older models reject some of these (gpt-4o: no reasoning_effort, smaller output limit). A 400
 * that names a parameter drops that parameter and sends again, so any model in the list works.
 * The key comes from the environment only (API_PROVIDERS[p].env), like ANTHROPIC_API_KEY.
 */
import { z } from "zod";
import type { Effort, LLMProvider } from "../../../core/llm.js";
import { parseJsonReply, readChatStream, type ChatResult } from "../sse.js";
import { t as tr } from "../../../core/i18n/index.js";
import { HttpError } from "../../../core/errors.js";

export interface OpenAICompatOptions {
  /** Shown in errors: "OpenAI". */
  name: string;
  baseUrl: string;
  model: string;
  apiKey: string;
  timeoutMs: number;
  /** Test hook. */
  fetch?: typeof fetch;
  retryDelayMs?: number;
}

/** Retries per request on 429 / 5xx / network errors. */
const ATTEMPTS = 3;
const TEXT_MAX_TOKENS = 64_000;
const JSON_MAX_TOKENS = 32_000;

/** Parameters an older model may refuse, dropped one by one on a 400 that names them. */
const DROPPABLE = ["reasoning_effort", "max_completion_tokens", "response_format"] as const;

/** The parameter a 400 complains about, if it is one we can drop. */
export function rejectedParam(message: string, body: Record<string, unknown>): string | null {
  for (const p of DROPPABLE) if (p in body && message.includes(p)) return p;
  return null;
}

/** Chat models in a GET /models list (OpenAI also lists embeddings, audio, images…). */
export function chatModels(ids: string[]): string[] {
  const skip = /embed|whisper|tts|dall-e|image|moderation|audio|realtime|transcribe|search|davinci|babbage|sora|computer-use|codex/i;
  return [...new Set(ids.filter((id) => !skip.test(id)))].sort();
}

/** GET {baseUrl}/models → ids (Bearer key). Used by the app to test a key. */
export async function listModels(baseUrl: string, apiKey: string, f: typeof fetch = fetch): Promise<string[]> {
  const r = await f(`${baseUrl.replace(/\/+$/, "")}/models`, {
    headers: { Authorization: `Bearer ${apiKey}` },
    signal: AbortSignal.timeout(15_000),
  });
  if (!r.ok) throw new HttpError(r.status, `HTTP ${r.status}: ${(await r.text()).slice(0, 300)}`);
  const j = (await r.json()) as { data?: { id: string }[] };
  return (j.data ?? []).map((m) => m.id);
}

export class OpenAICompatProvider implements LLMProvider {
  readonly name = "openai";
  readonly label: string;
  private readonly f: typeof fetch;

  constructor(private readonly o: OpenAICompatOptions) {
    this.label = o.model;
    this.f = o.fetch ?? fetch;
  }

  private async chat(system: string, user: string, effort: Effort, maxTokens: number, extra: Record<string, unknown>): Promise<ChatResult> {
    const body: Record<string, unknown> = {
      model: this.o.model,
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
      stream: true,
      max_completion_tokens: maxTokens,
      reasoning_effort: effort,
      ...extra,
    };
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), this.o.timeoutMs);
    let lastErr: unknown;
    let attempt = 0;
    try {
      while (attempt < ATTEMPTS) {
        try {
          return await this.once(body, ac.signal);
        } catch (e) {
          if (ac.signal.aborted)
            throw new Error(tr("{name} did not answer within {n} s", { name: this.o.name, n: Math.round(this.o.timeoutMs / 1000) }));
          if (e instanceof HttpError && e.status === 400) {
            const p = rejectedParam(e.message, body);
            if (!p) throw e;
            delete body[p]; // older model: send again without it (does not count as a retry)
            continue;
          }
          if (e instanceof HttpError && e.status !== 429 && e.status < 500) throw e;
          lastErr = e;
          attempt++;
          if (attempt < ATTEMPTS) await new Promise((res) => setTimeout(res, (this.o.retryDelayMs ?? 1000) * 2 ** (attempt - 1)));
        }
      }
      throw lastErr;
    } finally {
      clearTimeout(timer);
    }
  }

  private async once(body: Record<string, unknown>, signal: AbortSignal): Promise<ChatResult> {
    const r = await this.f(`${this.o.baseUrl.replace(/\/+$/, "")}/chat/completions`, {
      method: "POST",
      signal,
      headers: { "content-type": "application/json", Authorization: `Bearer ${this.o.apiKey}` },
      body: JSON.stringify(body),
    });
    if (!r.ok || !r.body) {
      const text = (await r.text()).slice(0, 500);
      const why =
        r.status === 401
          ? tr("the key is invalid or has been revoked")
          : r.status === 402
            ? tr("the account is out of credit")
            : r.status === 404
              ? tr("no model {model}", { model: this.o.model })
              : `HTTP ${r.status}`;
      throw new HttpError(r.status, `${this.o.name}: ${why}: ${text}`);
    }
    return readChatStream(r.body, this.o.name);
  }

  async json<T extends z.ZodType>(req: { system: string; user: string; schema: T; effort: Effort }): Promise<z.infer<T>> {
    const schema = z.toJSONSchema(req.schema);
    const r = await this.chat(req.system, req.user, req.effort, JSON_MAX_TOKENS, {
      response_format: { type: "json_schema", json_schema: { name: "output", schema, strict: false } },
    });
    if (r.finishReason === "length") throw new Error("LLM output truncated (max_tokens)");
    if (r.finishReason === "content_filter") throw new Error(tr("{name} refused the content", { name: this.o.name }));
    let parsed: unknown;
    try {
      parsed = parseJsonReply(r.content);
    } catch {
      throw new Error(tr("{name} returned invalid JSON", { name: this.o.name }));
    }
    const v = req.schema.safeParse(parsed);
    if (!v.success) throw new Error("LLM returned output that does not match the schema");
    return v.data as z.infer<T>;
  }

  async text(req: { system: string; user: string; effort: Effort }): Promise<string> {
    const r = await this.chat(req.system, req.user, req.effort, TEXT_MAX_TOKENS, {});
    if (r.finishReason === "content_filter" && !r.content) throw new Error(tr("{name} refused the content", { name: this.o.name }));
    if (r.finishReason === "length") return `${r.content}\n\n> ⚠️ ${tr("The summary was cut off: it hit the length limit.")}`;
    return r.content;
  }
}
