import { describe, expect, it } from "vitest";
import { z } from "zod";
import { chatModels, OpenAICompatProvider, rejectedParam } from "../../src/adapters/llm/openai/openai.js";
import { parseJsonReply } from "../../src/adapters/llm/sse.js";

/** SSE body as the APIs stream it: one delta per event, split at odd byte boundaries. */
function sse(parts: string[], finish = "stop"): Response {
  const events = [
    ...parts.map((p) => `data: ${JSON.stringify({ choices: [{ delta: { content: p } }] })}\n\n`),
    `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: "nghĩ…" }, finish_reason: finish }] })}\n\n`,
    "data: [DONE]\n\n",
  ].join("");
  const bytes = new TextEncoder().encode(events);
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      for (let i = 0; i < bytes.length; i += 7) c.enqueue(bytes.slice(i, i + 7));
      c.close();
    },
  });
  return new Response(body, { status: 200 });
}

function provider(replies: (() => Response)[]) {
  const bodies: Record<string, unknown>[] = [];
  const urls: string[] = [];
  const headers: Record<string, string>[] = [];
  const f = (async (url: string, init: RequestInit) => {
    urls.push(url);
    headers.push(init.headers as Record<string, string>);
    bodies.push(JSON.parse(String(init.body)));
    const r = replies.shift();
    if (!r) throw new Error("unexpected call");
    return r();
  }) as unknown as typeof fetch;
  const p = new OpenAICompatProvider({
    name: "OpenAI",
    baseUrl: "https://api.example.com/v1/",
    model: "m-1",
    apiKey: "sk-test",
    timeoutMs: 5000,
    fetch: f,
    retryDelayMs: 1,
  });
  return { p, bodies, urls, headers };
}

const Out = z.object({ segments: z.array(z.object({ id: z.string(), text: z.string() })) });

describe("OpenAICompatProvider", () => {
  it("streams text, Bearer key, OpenAI parameter names, reasoning not in the answer", async () => {
    const { p, bodies, urls, headers } = provider([() => sse(["## Việc ", "cần làm"])]);
    expect(await p.text({ system: "S", user: "U", effort: "high" })).toBe("## Việc cần làm");
    expect(urls[0]).toBe("https://api.example.com/v1/chat/completions");
    expect(headers[0]!.Authorization).toBe("Bearer sk-test");
    expect(bodies[0]).toMatchObject({ model: "m-1", stream: true, reasoning_effort: "high", max_completion_tokens: 64000 });
    expect(bodies[0]).not.toHaveProperty("max_tokens");
    expect(p.label).toBe("m-1");
  });
  it("json: json_schema response format, validated by zod", async () => {
    const { p, bodies } = provider([() => sse(['{"segments":[{"id":"a","text":"project"}]}'])]);
    expect(await p.json({ system: "S", user: "U", schema: Out, effort: "medium" })).toEqual({ segments: [{ id: "a", text: "project" }] });
    expect((bodies[0]!.response_format as { type: string }).type).toBe("json_schema");
  });
  it("json: a fenced reply still parses", async () => {
    const { p, bodies } = provider([() => sse(["```json\n", '{"segments":[]}', "\n```"])]);
    expect(await p.json({ system: "S", user: "U", schema: Out, effort: "medium" })).toEqual({ segments: [] });
    expect(bodies[0]).toMatchObject({ reasoning_effort: "medium", max_completion_tokens: 32000 });
  });
  it("a 400 naming a parameter drops it and sends again (older models)", async () => {
    const { p, bodies } = provider([
      () =>
        new Response(
          JSON.stringify({ error: { message: "Unsupported parameter: 'reasoning_effort' is not supported with this model." } }),
          { status: 400 },
        ),
      () => sse(["ok"]),
    ]);
    expect(await p.text({ system: "S", user: "U", effort: "high" })).toBe("ok");
    expect(bodies[0]).toHaveProperty("reasoning_effort");
    expect(bodies[1]).not.toHaveProperty("reasoning_effort");
  });
  it("retries 429 / 5xx, not 401", async () => {
    const busy = () => new Response("busy", { status: 429 });
    const ok = provider([busy, () => new Response("x", { status: 503 }), () => sse(["xong"])]);
    expect(await ok.p.text({ system: "S", user: "U", effort: "high" })).toBe("xong");
    const bad = provider([() => new Response("no", { status: 401 })]);
    await expect(bad.p.text({ system: "S", user: "U", effort: "high" })).rejects.toThrow(/key is invalid/);
    const broke = provider([busy, busy, busy]);
    await expect(broke.p.text({ system: "S", user: "U", effort: "high" })).rejects.toThrow(/429/);
  });
  it("marks a truncated summary", async () => {
    const { p } = provider([() => sse(["## A"], "length")]);
    expect(await p.text({ system: "S", user: "U", effort: "high" })).toMatch(/^## A\n\n> ⚠️/);
  });
});

describe("helpers", () => {
  it("finds the rejected parameter only if we sent it", () => {
    expect(rejectedParam("'max_completion_tokens' is not supported with this model", { max_completion_tokens: 1 })).toBe(
      "max_completion_tokens",
    );
    expect(rejectedParam("'reasoning_effort' is not supported", { max_completion_tokens: 1 })).toBeNull();
  });
  it("keeps chat models from a /models list", () => {
    expect(chatModels(["gpt-6.2-sol", "text-embedding-3-large", "whisper-1", "gpt-6-luna", "tts-1", "gpt-6.2-sol"])).toEqual([
      "gpt-6-luna",
      "gpt-6.2-sol",
    ]);
  });
  it("parses JSON wrapped in prose", () => {
    expect(parseJsonReply('Đây: {"a":1} xong')).toEqual({ a: 1 });
  });
});
