import { describe, expect, it } from "vitest";
import { z } from "zod";
import { chatModels, OpenAICompatProvider, rejectedParam } from "../../src/adapters/llm/openai/openai.js";
import { parseJsonReply } from "../../src/adapters/llm/sse.js";

/** SSE body as the APIs stream it: one delta per event, split at odd byte boundaries. */
function sse(parts: string[], finish = "stop", last?: object): Response {
  const events = [
    ...parts.map((p) => `data: ${JSON.stringify({ choices: [{ delta: { content: p } }] })}\n\n`),
    `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: "nghĩ…" }, finish_reason: finish }] })}\n\n`,
    ...(last ? [`data: ${JSON.stringify({ choices: [], ...last })}\n\n`] : []),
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

function provider(replies: (() => Response)[], o: { looseJson?: boolean } = {}) {
  const bodies: Record<string, unknown>[] = [];
  const urls: string[] = [];
  const logged: string[] = [];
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
    ...o,
  });
  p.log = (m) => logged.push(m);
  return { p, bodies, urls, headers, logged };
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
  it("onUsage: every request counts, also a cut one; usage is asked for only when somebody listens", async () => {
    const cut = { provider: "X", usage: { prompt_tokens: 100, completion_tokens: 32000, cost: 0.02 } };
    const { p, bodies } = provider([
      () => sse([], "length", cut),
      () => sse(['{"segments":[]}'], "stop", { usage: { prompt_tokens: 100, completion_tokens: 50 } }),
    ]);
    const used: unknown[] = [];
    p.onUsage = (u) => used.push(u);
    await p.json({ system: "S", user: "U", schema: Out, effort: "high" });
    expect(used).toEqual([
      { inTokens: 100, outTokens: 32000, cost: 0.02, by: "X" },
      { inTokens: 100, outTokens: 50 },
    ]);
    expect(bodies[0]).toMatchObject({ stream_options: { include_usage: true } });
    const quiet = provider([() => sse(["ok"])]);
    await quiet.p.text({ system: "S", user: "U", effort: "high" });
    expect(quiet.bodies[0]).not.toHaveProperty("stream_options");
  });
  it("json that cannot be used is asked for again, and the log shows it", async () => {
    const { p, bodies, logged } = provider([() => sse(["Xin lỗi, "]), () => sse(['{"other":1}']), () => sse(['{"segments":[]}'])]);
    expect(await p.json({ system: "S", user: "U", schema: Out, effort: "high" })).toEqual({ segments: [] });
    expect(bodies.map((b) => b.reasoning_effort)).toEqual(["high", "high", "high"]);
    expect(logged[0]).toMatch(/^m-1: .*JSON.* \(finish stop, answer 9 chars: Xin lỗi,\); again$/);
    const slow = provider([() => sse([], "length"), () => sse(["no"]), () => sse(['{"segments":[]}'])]);
    await slow.p.json({ system: "S", user: "U", schema: Out, effort: "high" });
    expect(slow.bodies.map((b) => b.reasoning_effort)).toEqual(["high", "low", "low"]);
    const bad = provider(Array.from({ length: 3 }, () => () => sse([])));
    await expect(bad.p.json({ system: "S", user: "U", schema: Out, effort: "high" })).rejects.toThrow(/invalid JSON/);
    expect(bad.logged.at(-1)).toMatch(/empty\)$/);
  });
  it("a service that may not enforce the schema: strict, with the schema in the prompt; strict refused = without, from then on", async () => {
    const refused = () => new Response(JSON.stringify({ error: { message: "Invalid schema for response_format" } }), { status: 400 });
    const ok = () => sse(['{"segments":[]}']);
    const { p, bodies } = provider([refused, ok, ok], { looseJson: true });
    for (let i = 0; i < 2; i++) await p.json({ system: "S", user: "U", schema: Out, effort: "high" });
    const strict = bodies.map((b) => (b.response_format as { json_schema: { strict: boolean } }).json_schema.strict);
    expect(strict).toEqual([true, false, false]);
    expect((bodies[0]!.messages as { content: string }[])[0]!.content).toMatch(/^S\n\n[\s\S]*"segments"/);
  });
  it("json cut off while thinking: again with less thinking, then none", async () => {
    const { p, bodies, logged } = provider([() => sse([], "length"), () => sse(['{"segm'], "length"), () => sse(['{"segments":[]}'])]);
    expect(await p.json({ system: "S", user: "U", schema: Out, effort: "high" })).toEqual({ segments: [] });
    expect(bodies.map((b) => b.reasoning_effort)).toEqual(["high", "low", "none"]);
    expect(logged).toHaveLength(2);
    expect(logged[0]).toMatch(/m-1 cut off at 32000 tokens, effort high \(thinking 5 chars, answer 0 chars\); again with effort low/);
  });
  it("json still cut off without thinking: says so", async () => {
    const { p, bodies } = provider(Array.from({ length: 3 }, () => () => sse([], "length")));
    await expect(p.json({ system: "S", user: "U", schema: Out, effort: "high" })).rejects.toThrow(
      /m-1 spent its whole output limit thinking/,
    );
    expect(bodies).toHaveLength(3);
  });
  it("json cut off by an endless answer: thinking less would not help", async () => {
    const { p, bodies } = provider([() => sse(["x".repeat(40_000)], "length")]);
    await expect(p.json({ system: "S", user: "U", schema: Out, effort: "high" })).rejects.toThrow(/hit the output limit/);
    expect(bodies).toHaveLength(1);
  });
  it("text with nothing but thinking: again; with something: kept, and marked", async () => {
    const { p, bodies } = provider([() => sse([], "length"), () => sse(["## A"], "length")]);
    expect(await p.text({ system: "S", user: "U", effort: "low" })).toMatch(/^## A\n\n> ⚠️/);
    expect(bodies.map((b) => b.reasoning_effort)).toEqual(["low", "none"]);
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
