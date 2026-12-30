/**
 * Cloud LLM over the OpenAI Chat Completions API (llm.provider "openai"). Plain fetch, no SDK.
 * `max_completion_tokens`, `reasoning_effort` low…max (GPT-6), JSON via
 * `response_format: json_schema` (not strict: zod validates afterwards).
 *
 * Older models reject some of these (gpt-4o: no reasoning_effort, smaller output limit). A 400
 * that names a parameter drops that parameter and sends again, so any model in the list works.
 * The key comes from the environment only (API_PROVIDERS[p].env), like ANTHROPIC_API_KEY.
 * Also used for the services the user adds by address (core/custom.ts); those on a private server may need no key.
 */
import { z } from "zod";
import type { Effort, LLMProvider, LlmUsage } from "../../../core/llm.js";
import { parseJsonReply, readChatStream, type ChatResult } from "../sse.js";
import { t as tr } from "../../../core/i18n/index.js";
import { HttpError } from "../../../core/errors.js";

export interface OpenAICompatOptions {
  /** Shown in errors: "OpenAI", or the user's name for the service. */
  name: string;
  baseUrl: string;
  model: string;
  /** "" = none is sent. */
  apiKey: string;
  timeoutMs: number;
  /**
   * The service may not hold the model to the JSON schema (OpenRouter: it depends on who runs the model): ask for `strict`, and give the
   * schema in the prompt too.
   */
  looseJson?: boolean;
  /** Test hook. */
  fetch?: typeof fetch;
  retryDelayMs?: number;
}

/** Retries per request on 429 / 5xx / network errors. */
const ATTEMPTS = 3;
const TEXT_MAX_TOKENS = 64_000;
const JSON_MAX_TOKENS = 32_000;

/** Times a JSON answer is asked for when it cannot be used: the next one may come from another machine. */
const JSON_ATTEMPTS = 3;

const jsonFormat = (schema: unknown, strict: boolean) => ({ type: "json_schema", json_schema: { name: "output", schema, strict } });

/** For the log: who did the work, when the service says so. */
const by = (r: ChatResult): string => (r.provider ? ` (${r.provider})` : "");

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
    headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
    signal: AbortSignal.timeout(15_000),
  });
  if (!r.ok) throw new HttpError(r.status, `HTTP ${r.status}: ${(await r.text()).slice(0, 300)}`);
  const j = (await r.json()) as { data?: { id: string }[] };
  return (j.data ?? []).map((m) => m.id);
}

export class OpenAICompatProvider implements LLMProvider {
  readonly name = "openai";
  readonly label: string;
  log?: (m: string) => void;
  onUsage?: (u: LlmUsage) => void;
  private readonly f: typeof fetch;
  /** `strict` JSON is asked for until the model turns it down (it allows fewer kinds of schema). */
  private strict: boolean;

  constructor(private readonly o: OpenAICompatOptions) {
    this.label = o.model;
    this.f = o.fetch ?? fetch;
    this.strict = !!o.looseJson;
  }

  private async chat(
    system: string,
    user: string,
    effort: Effort | "none",
    maxTokens: number,
    extra: Record<string, unknown>,
  ): Promise<ChatResult & { thought: number }> {
    const body: Record<string, unknown> = {
      model: this.o.model,
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
      stream: true,
      max_completion_tokens: maxTokens,
      reasoning_effort: effort,
      ...(this.onUsage && { stream_options: { include_usage: true } }),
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
            if (p === "response_format" && this.strict) {
              this.strict = false;
              body[p] = jsonFormat((body[p] as ReturnType<typeof jsonFormat>).json_schema.schema, false);
              continue;
            }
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

  private note(m: string): void {
    this.log?.(`${this.o.model}${m}`);
  }

  private async once(body: Record<string, unknown>, signal: AbortSignal): Promise<ChatResult & { thought: number }> {
    const r = await this.f(`${this.o.baseUrl.replace(/\/+$/, "")}/chat/completions`, {
      method: "POST",
      signal,
      headers: { "content-type": "application/json", ...(this.o.apiKey && { Authorization: `Bearer ${this.o.apiKey}` }) },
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
    let thought = 0;
    const answer = await readChatStream(r.body, this.o.name, (d) => (thought += (d.reasoning ?? d.reasoning_content ?? "").length));
    const { usage: u, provider } = answer;
    if (u)
      this.onUsage?.({
        inTokens: u.in,
        outTokens: u.out,
        ...(u.cost !== undefined && { cost: u.cost }),
        ...(provider && { by: provider }),
      });
    return { ...answer, thought };
  }

  /**
   * One answer. Thinking counts against the same output limit: seen with qwen4-35b-a3b on a 66-minute meeting, cut at 32,000 tokens
   * without a summary. So a cut answer (`cut`) is asked for again with less thinking, then with none.
   */
  private async answer(
    req: { system: string; user: string; effort: Effort | "none" },
    maxTokens: number,
    extra: Record<string, unknown>,
    cut: (r: ChatResult) => boolean,
  ): Promise<ChatResult & { effort: Effort | "none" }> {
    const efforts: (Effort | "none")[] = req.effort === "none" ? ["none"] : [...new Set([req.effort, "low", "none"] as const)];
    for (const [i, effort] of efforts.entries()) {
      const r = await this.chat(req.system, req.user, effort, maxTokens, extra);
      if (r.finishReason !== "length" || !cut(r)) return { ...r, effort };
      // Less than a character per token: the rest was thinking, also where the service does not show it.
      const thinking = r.content.length < maxTokens;
      const next = thinking ? efforts[i + 1] : undefined;
      this.note(
        `${by(r)} cut off at ${maxTokens} tokens, effort ${effort} (thinking ${r.thought} chars, answer ${r.content.length} chars)${next ? `; again with effort ${next}` : ""}`,
      );
      if (next) continue;
      throw new Error(
        thinking
          ? tr("{model} spent its whole output limit thinking and never finished the answer. Choose another model.", {
              model: this.o.model,
            })
          : tr("The answer of {model} hit the output limit ({n} tokens). Try again, or choose another model.", {
              model: this.o.model,
              n: maxTokens,
            }),
      );
    }
    throw new Error("unreachable");
  }

  async json<T extends z.ZodType>(req: { system: string; user: string; schema: T; effort: Effort }): Promise<z.infer<T>> {
    const schema = z.toJSONSchema(req.schema);
    const system = this.o.looseJson
      ? `${req.system}\n\nReply with one JSON object that follows this JSON schema, and nothing else (no text around it, no code fence):\n${JSON.stringify(schema)}`
      : req.system;
    let effort: Effort | "none" = req.effort;
    for (let i = 1; ; i++) {
      const format = { response_format: jsonFormat(schema, this.strict) };
      const r = await this.answer({ system, user: req.user, effort }, JSON_MAX_TOKENS, format, () => true); // half a JSON object is of no use
      effort = r.effort; // what was too much thinking once is not tried again
      if (r.finishReason === "content_filter") throw new Error(tr("{name} refused the content", { name: this.o.name }));
      let parsed: unknown;
      let bad: Error | null = null;
      try {
        parsed = parseJsonReply(r.content);
      } catch {
        bad = new Error(tr("{name} returned invalid JSON", { name: this.o.name }));
      }
      if (!bad) {
        const v = req.schema.safeParse(parsed);
        if (v.success) return v.data as z.infer<T>;
        bad = new Error("LLM returned output that does not match the schema");
      }
      const text = r.content.replace(/\s+/g, " ").trim();
      const shown = text.length > 240 ? `${text.slice(0, 120)} … ${text.slice(-120)}` : text;
      const again = i < JSON_ATTEMPTS;
      this.note(
        `${by(r)}: ${bad.message} (finish ${r.finishReason}, answer ${r.content.length} chars: ${shown || "empty"})${again ? "; again" : ""}`,
      );
      if (!again) throw bad;
    }
  }

  async text(req: { system: string; user: string; effort: Effort }): Promise<string> {
    const r = await this.answer(req, TEXT_MAX_TOKENS, {}, (x) => !x.content.trim());
    if (r.finishReason === "content_filter" && !r.content) throw new Error(tr("{name} refused the content", { name: this.o.name }));
    if (r.finishReason === "length") return `${r.content}\n\n> ⚠️ ${tr("The summary was cut off: it hit the length limit.")}`;
    return r.content;
  }
}
