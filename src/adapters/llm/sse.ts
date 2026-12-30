/**
 * Reader for a streamed OpenAI-style chat completion (server-sent events), shared by
 * llama-local and openai-compat. Streaming matters: without it no response header arrives
 * until generation ends, and fetch gives up after 300 s.
 */

export interface ChatDelta {
  content?: string | null;
  /** llama-server puts the model's thinking here; never part of the answer. */
  reasoning_content?: string | null;
  /** The same at OpenRouter. */
  reasoning?: string | null;
}

/** "length" = the answer hit the output limit. */
export interface ChatResult {
  content: string;
  finishReason: string | null;
  /** Who did the work behind a service that resells models (OpenRouter), when it says so. */
  provider?: string;
  /** Tokens (thinking included in `out`) and US dollars, when the service sends them. */
  usage?: { in: number; out: number; cost?: number };
}

export async function readChatStream(
  body: ReadableStream<Uint8Array>,
  source: string,
  onDelta?: (d: ChatDelta) => void,
): Promise<ChatResult> {
  let content = "";
  let finishReason: string | null = null;
  let provider: string | undefined;
  let usage: ChatResult["usage"];
  let buf = "";
  const dec = new TextDecoder();
  const line = (raw: string) => {
    const l = raw.trim();
    if (!l.startsWith("data:")) return;
    const data = l.slice(5).trim();
    if (!data || data === "[DONE]") return;
    const j = JSON.parse(data) as {
      choices?: { delta?: ChatDelta; finish_reason?: string | null }[];
      error?: { message?: string };
      provider?: string;
      usage?: { prompt_tokens?: number; completion_tokens?: number; cost?: number } | null;
    };
    provider ??= j.provider;
    const u = j.usage;
    if (u) usage = { in: u.prompt_tokens ?? 0, out: u.completion_tokens ?? 0, ...(typeof u.cost === "number" ? { cost: u.cost } : {}) };
    if (j.error) throw new Error(`${source}: ${j.error.message ?? "error"}`);
    const c = j.choices?.[0];
    if (c?.delta) onDelta?.(c.delta);
    if (c?.delta?.content) content += c.delta.content;
    if (c?.finish_reason) finishReason = c.finish_reason;
  };
  for await (const chunk of body as unknown as AsyncIterable<Uint8Array>) {
    buf += dec.decode(chunk, { stream: true });
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      line(buf.slice(0, nl));
      buf = buf.slice(nl + 1);
    }
  }
  line(buf + dec.decode());
  return { content, finishReason, ...(provider ? { provider } : {}), ...(usage ? { usage } : {}) };
}

/** JSON from a model reply that may wrap it in a ```json fence or a sentence, or start with its thinking (servers that do not part the two). */
export function parseJsonReply(text: string): unknown {
  const t = text.replace(/^[\s\S]*<\/think>/, "").trim();
  try {
    return JSON.parse(t);
  } catch {
    /* try the fenced / embedded object below */
  }
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(t);
  if (fence) return JSON.parse(fence[1]!);
  const a = t.indexOf("{");
  const b = t.lastIndexOf("}");
  if (a >= 0 && b > a) return JSON.parse(t.slice(a, b + 1));
  throw new Error("no JSON object in the reply");
}
