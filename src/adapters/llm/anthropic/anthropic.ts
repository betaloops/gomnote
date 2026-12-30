import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import type { z } from "zod";
import type { Effort, LLMProvider, LlmUsage } from "../../../core/llm.js";
import { t as tr } from "../../../core/i18n/index.js";

/**
 * Anthropic provider. Credentials come from the environment (ANTHROPIC_API_KEY
 * or an `ant auth login` profile) — never from config files in the repo.
 *
 * Server-side refusal fallback is enabled ("default" routing), so a rare
 * classifier decline on meeting content is retried on a fallback model
 * instead of failing the whole note.
 */
const FALLBACK_BETA = "server-side-fallback-2026-07-01";

export class AnthropicProvider implements LLMProvider {
  readonly name = "anthropic";
  readonly label: string;
  onUsage?: (u: LlmUsage) => void;
  private client: Anthropic;

  /** `apiKey`: from the env given to createProvider (the app's main process keeps keys out of process.env); unset = the SDK's own lookup. */
  constructor(
    private readonly model: string,
    apiKey?: string,
  ) {
    this.label = model;
    this.client = new Anthropic(apiKey ? { apiKey } : {});
  }

  private used({ usage: u }: Anthropic.Beta.BetaMessage): void {
    const cached = (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0);
    this.onUsage?.({ inTokens: u.input_tokens + cached, outTokens: u.output_tokens });
  }

  async json<T extends z.ZodType>(req: { system: string; user: string; schema: T; effort: Effort }): Promise<z.infer<T>> {
    // Streamed with the text call's limit since the summary is JSON too: a meeting's note plus
    // thinking does not fit 16k, and a non-streamed call that large is refused by the SDK.
    // Without the helper's `parse`: given one, the stream parses the text itself when it ends, before stop_reason
    // is checked below (a refusal or a cut answer became "Failed to parse structured output").
    const { type, schema } = betaZodOutputFormat(req.schema);
    const format = { type, schema };
    const stream = this.client.beta.messages.stream({
      model: this.model,
      max_tokens: 64000,
      betas: [FALLBACK_BETA],
      fallbacks: "default",
      system: req.system,
      output_config: { effort: req.effort, format },
      messages: [{ role: "user", content: req.user }],
    });
    const res = await stream.finalMessage();
    this.used(res);
    if (res.stop_reason === "refusal") throw new Error("LLM refused the request");
    // Opus 5.6 and later; not in this SDK version's types.
    if ((res.stop_reason as string) === "schema_enforcement_failed") throw new Error("LLM returned output that does not match the schema");
    if (res.stop_reason === "max_tokens") throw new Error("LLM output truncated (max_tokens)");
    const text = res.content
      .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")
      .map((b) => b.text)
      .join("");
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error("LLM returned invalid JSON");
    }
    const v = req.schema.safeParse(parsed);
    if (!v.success) throw new Error("LLM returned output that does not match the schema");
    return v.data as z.infer<T>;
  }

  async text(req: { system: string; user: string; effort: Effort }): Promise<string> {
    const stream = this.client.beta.messages.stream({
      model: this.model,
      max_tokens: 64000,
      betas: [FALLBACK_BETA],
      fallbacks: "default",
      system: req.system,
      output_config: { effort: req.effort },
      messages: [{ role: "user", content: req.user }],
    });
    const msg = await stream.finalMessage();
    this.used(msg);
    if (msg.stop_reason === "refusal") throw new Error("LLM refused the request");
    const out = msg.content
      .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")
      .map((b) => b.text)
      .join("");
    if (msg.stop_reason === "max_tokens") return `${out}\n\n> ⚠️ ${tr("The summary was cut off: it hit the length limit.")}`;
    return out;
  }
}
