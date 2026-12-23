/**
 * The Anthropic provider (src/adapters/llm/anthropic/) through the real SDK, pointed at a fake server
 * (ANTHROPIC_BASE_URL, a fake key): nothing leaves the machine. What goes out (model, effort, the fallback
 * beta, system/user) and how stop reasons come back (refusal, truncation).
 */
import type http from "node:http";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { AnthropicProvider } from "../../src/adapters/llm/anthropic/anthropic.js";
import { type FakeServer, fakeServer } from "../helpers/http.js";

const ENV = ["ANTHROPIC_BASE_URL", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"] as const;
let saved: Record<string, string | undefined> = {};
let server: FakeServer | null = null;
beforeEach(() => {
  saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
});
afterEach(async () => {
  for (const k of ENV) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  await server?.close();
  server = null;
});

function message(text: string, stopReason = "end_turn") {
  return {
    id: "msg_1",
    type: "message",
    role: "assistant",
    model: "claude-test",
    content: [{ type: "text", text }],
    stop_reason: stopReason,
    stop_sequence: null,
    usage: { input_tokens: 10, output_tokens: 5 },
  };
}

/** The Messages streaming events for one text answer, split in two deltas. */
function streamMessage(res: http.ServerResponse, text: string, stopReason = "end_turn") {
  const half = Math.ceil(text.length / 2);
  const events: [string, unknown][] = [
    ["message_start", { type: "message_start", message: { ...message("", stopReason), content: [], stop_reason: null } }],
    ["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }],
    ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: text.slice(0, half) } }],
    ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: text.slice(half) } }],
    ["content_block_stop", { type: "content_block_stop", index: 0 }],
    ["message_delta", { type: "message_delta", delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: 5 } }],
    ["message_stop", { type: "message_stop" }],
  ];
  res.writeHead(200, { "content-type": "text/event-stream" });
  for (const [event, data] of events) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  res.end();
}

async function provider(handler: Parameters<typeof fakeServer>[0]) {
  server = await fakeServer(handler);
  process.env.ANTHROPIC_BASE_URL = server.url;
  process.env.ANTHROPIC_API_KEY = "sk-ant-test";
  delete process.env.ANTHROPIC_AUTH_TOKEN;
  return new AnthropicProvider("claude-test");
}

const Out = z.object({ title: z.string(), items: z.array(z.string()) });

describe("AnthropicProvider", () => {
  it("text: streams the answer; model, effort, system, user and the fallback beta go out", async () => {
    const p = await provider((_req, res) => streamMessage(res, "## Việc cần làm\n- [ ] Lan gửi report"));
    expect(await p.text({ system: "S", user: "U", effort: "high" })).toBe("## Việc cần làm\n- [ ] Lan gửi report");
    expect(p.label).toBe("claude-test");
    const req = server!.requests[0]!;
    expect(req.url).toMatch(/^\/v1\/messages/);
    expect(req.headers.authorization).toBe("Bearer sk-ant-test");
    expect(String(req.headers["anthropic-beta"])).toContain("server-side-fallback-2026-07-01");
    const body = JSON.parse(req.body);
    expect(body).toMatchObject({
      model: "claude-test",
      stream: true,
      max_tokens: 64000,
      fallbacks: "default",
      system: "S",
      output_config: { effort: "high" },
      messages: [{ role: "user", content: "U" }],
    });
  });

  it("text: a truncated answer is kept, with a visible note", async () => {
    const p = await provider((_req, res) => streamMessage(res, "## Chủ đề 1", "max_tokens"));
    const out = await p.text({ system: "S", user: "U", effort: "high" });
    expect(out.startsWith("## Chủ đề 1\n\n> ⚠️ ")).toBe(true);
    expect(out).toContain("cut off");
  });

  it("text: a refusal is an error", async () => {
    const p = await provider((_req, res) => streamMessage(res, "", "refusal"));
    await expect(p.text({ system: "S", user: "U", effort: "high" })).rejects.toThrow("refused");
  });

  it("json: streamed structured output with the schema, parsed and checked", async () => {
    const p = await provider((_req, res) => streamMessage(res, JSON.stringify({ title: "Họp dự án", items: ["a"] })));
    expect(await p.json({ system: "S", user: "U", schema: Out, effort: "medium" })).toEqual({ title: "Họp dự án", items: ["a"] });
    const body = JSON.parse(server!.requests[0]!.body);
    expect(body).toMatchObject({ model: "claude-test", stream: true, max_tokens: 64000, output_config: { effort: "medium" } });
    expect(body.output_config.format).toMatchObject({ type: "json_schema" });
  });

  it("json: an answer the API could not fit to the schema is an error, even when it parses", async () => {
    const p = await provider((_req, res) => streamMessage(res, JSON.stringify({ title: "Họp", items: [] }), "schema_enforcement_failed"));
    await expect(p.json({ system: "S", user: "U", schema: Out, effort: "medium" })).rejects.toThrow("does not match the schema");
  });

  it("json: invalid JSON and JSON of the wrong shape are errors", async () => {
    let text = "không phải JSON";
    const p = await provider((_req, res) => streamMessage(res, text));
    await expect(p.json({ system: "S", user: "U", schema: Out, effort: "low" })).rejects.toThrow("invalid JSON");
    text = JSON.stringify({ title: 1 });
    await expect(p.json({ system: "S", user: "U", schema: Out, effort: "low" })).rejects.toThrow("does not match the schema");
  });

  it("json: refusal and truncation are errors (a cut JSON is never half-used)", async () => {
    let stop = "refusal";
    const p = await provider((_req, res) => streamMessage(res, stop === "refusal" ? "" : '{"title":"x","it', stop));
    await expect(p.json({ system: "S", user: "U", schema: Out, effort: "low" })).rejects.toThrow("refused");
    stop = "max_tokens";
    await expect(p.json({ system: "S", user: "U", schema: Out, effort: "low" })).rejects.toThrow("truncated");
  });
});
