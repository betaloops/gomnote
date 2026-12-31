/**
 * The local LLM (src/adapters/llm/llama-local/) against a fake llama-server (test/fixtures/fake-llama-server.mjs)
 * started the way the real one is: child process, random port, /health. What the adapter launches and sends
 * (flags, thinking per effort, sampling presets, grammar), what it does with the answer, and that the RAM
 * lease is released only once the process is gone.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { LlamaLocalProvider, type LlamaLocalOptions } from "../../src/adapters/llm/llama-local/llama-local.js";
import type { ModelLease } from "../../src/adapters/models/ram.js";

const BIN = path.resolve(import.meta.dirname, "../fixtures/fake-llama-server.mjs");
const OPTS: LlamaLocalOptions = {
  contextSize: 8192,
  maxOutputTokens: 1000,
  threads: 4,
  timeoutMs: 10_000,
  thinking: true,
  thinkingTokens: 2000,
  minTokPerSec: 0,
};

let tmp: string;
let logFile: string;
let provider: LlamaLocalProvider | null = null;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "llama-local-"));
  logFile = path.join(tmp, "log.jsonl");
  process.env.FAKE_LLAMA_LOG = logFile;
  delete process.env.FAKE_LLAMA_MODE;
});
afterEach(async () => {
  await provider?.stop();
  provider = null;
  delete process.env.FAKE_LLAMA_LOG;
  delete process.env.FAKE_LLAMA_MODE;
  fs.rmSync(tmp, { recursive: true, force: true });
});

function lines(): { argv?: string[]; chat?: Record<string, unknown> }[] {
  return fs.existsSync(logFile)
    ? fs
        .readFileSync(logFile, "utf8")
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l))
    : [];
}
const chats = () => lines().flatMap((l) => (l.chat ? [l.chat] : []));

function make(opts: Partial<LlamaLocalOptions> = {}) {
  provider = new LlamaLocalProvider(BIN, "/models/qwen.gguf", "local:qwen", { ...OPTS, ...opts });
  const lease = { released: 0 };
  provider.reserveRam = () => ({ release: () => void lease.released++, server: () => {} }) satisfies ModelLease;
  return { p: provider, lease };
}

describe("LlamaLocalProvider", () => {
  it("starts llama-server with the model, context, one slot, Metal, threads and a local port", async () => {
    const { p } = make();
    await p.start(10_000);
    const argv = lines()[0]!.argv!;
    const flag = (f: string) => argv[argv.indexOf(f) + 1];
    expect(flag("-m")).toBe("/models/qwen.gguf");
    expect(flag("-c")).toBe("8192");
    expect(flag("-np")).toBe("1");
    expect(flag("-ngl")).toBe("999");
    expect(flag("-t")).toBe("4");
    expect(flag("--host")).toBe("127.0.0.1");
    expect(Number(flag("--port"))).toBeGreaterThan(0);
    expect(argv).toContain("--jinja");
  });

  it("waits while /health says the model is loading", async () => {
    process.env.FAKE_LLAMA_MODE = "slow-health";
    const { p } = make();
    await p.start(10_000);
    expect(await p.text({ system: "S", user: "SAY:sẵn sàng", effort: "low" })).toBe("sẵn sàng");
  });

  it("thinking only for effort ≥ high, always sent explicitly; sampling preset and output budget follow it", async () => {
    const { p } = make();
    await p.start(10_000);
    expect(await p.text({ system: "S", user: "SAY:## Việc cần làm", effort: "high" })).toBe("## Việc cần làm");
    await p.text({ system: "S", user: "SAY:x", effort: "medium" });
    const [high, medium] = chats();
    // The answer's budget plus the thinking's (1000 + 2000); the short prompt leaves the context room for both.
    expect(high).toMatchObject({
      stream: true,
      max_tokens: 3000,
      chat_template_kwargs: { enable_thinking: true },
      temperature: 0.6,
      top_p: 0.95,
    });
    expect(medium).toMatchObject({ max_tokens: 1000, chat_template_kwargs: { enable_thinking: false }, temperature: 0.3, top_p: 0.8 });
    expect(high!.messages).toEqual([
      { role: "system", content: "S" },
      { role: "user", content: "SAY:## Việc cần làm" },
    ]);
  });

  it("thinking off in the config: never thinks; the input budget keeps room for one answer only", () => {
    expect(make({ thinking: false }).p.maxInputTokens).toBe(8192 - 1000);
    expect(make({ thinking: true }).p.maxInputTokens).toBe(8192 - 2000);
  });

  it("text: an empty think block is dropped; a cut answer is kept with a note", async () => {
    process.env.FAKE_LLAMA_MODE = "think";
    const { p } = make();
    await p.start(10_000);
    expect(await p.text({ system: "S", user: "SAY:biên bản", effort: "low" })).toBe("biên bản");
    await p.stop();
    process.env.FAKE_LLAMA_MODE = "length";
    await p.start(10_000);
    const out = await p.text({ system: "S", user: "SAY:## Chủ đề", effort: "low" });
    expect(out.startsWith("## Chủ đề\n\n> ⚠️ ")).toBe(true);
  });

  it("json: grammar from the zod schema; checked against it; invalid or cut JSON is an error", async () => {
    const Out = z.object({ segments: z.array(z.object({ id: z.string(), text: z.string() })) });
    const { p } = make();
    await p.start(10_000);
    const ok = { segments: [{ id: "a", text: "project" }] };
    expect(await p.json({ system: "S", user: `SAY:${JSON.stringify(ok)}`, schema: Out, effort: "medium" })).toEqual(ok);
    expect(chats()[0]).toMatchObject({ response_format: { type: "json_schema", json_schema: { name: "output" } } });
    expect((chats()[0]!.response_format as { json_schema: { schema: unknown } }).json_schema.schema).toMatchObject({ type: "object" });
    await expect(p.json({ system: "S", user: "SAY:{không", schema: Out, effort: "medium" })).rejects.toThrow("invalid JSON");
    await expect(p.json({ system: "S", user: 'SAY:{"segments":1}', schema: Out, effort: "medium" })).rejects.toThrow("does not match");
    await p.stop();
    process.env.FAKE_LLAMA_MODE = "length";
    await p.start(10_000);
    await expect(p.json({ system: "S", user: "SAY:{}", schema: Out, effort: "medium" })).rejects.toThrow("truncated");
  });

  it("a request may use the context the prompt leaves free, never more", async () => {
    const { p } = make();
    await p.start(10_000);
    // The fake tokenizer counts whitespace-separated words: this prompt leaves less free than
    // answer + thinking (1000 + 2000) want, so the request asks only for what is actually there.
    await p.text({ system: "S", user: `${"từ ".repeat(6000)}SAY:x`, effort: "high" });
    expect(chats()[0]).toMatchObject({ max_tokens: 8192 - 6002 - 256 });
  });

  it("thinking that never reaches an answer is cut at its budget and the answer written without it", async () => {
    const Out = z.object({ title: z.string() });
    process.env.FAKE_LLAMA_MODE = "think-forever";
    const { p } = make({ thinkingTokens: 20 });
    const said: string[] = [];
    p.log = (m) => void said.push(m);
    await p.start(10_000);
    expect(await p.json({ system: "S", user: 'SAY:{"title":"Họp tuần"}', schema: Out, effort: "high" })).toEqual({ title: "Họp tuần" });
    const [first, second] = chats();
    expect(first).toMatchObject({ chat_template_kwargs: { enable_thinking: true } });
    expect(second).toMatchObject({ chat_template_kwargs: { enable_thinking: false }, max_tokens: 1000 });
    expect(said).toHaveLength(1);
    // text() takes the same way out: the part notes of a long meeting are written, not lost.
    expect(await p.text({ system: "S", user: "SAY:## Chủ đề", effort: "high" })).toBe("## Chủ đề");
  });

  it("json: a cut answer with no thinking to drop is still an error", async () => {
    const Out = z.object({ title: z.string() });
    process.env.FAKE_LLAMA_MODE = "length";
    const { p } = make();
    await p.start(10_000);
    // The thinking has its own budget, so a length finish means the answer ran long: nothing to redo.
    await expect(p.json({ system: "S", user: 'SAY:{"title":"x"}', schema: Out, effort: "high" })).rejects.toThrow("truncated");
    expect(chats()).toHaveLength(1);
  });

  it("countTokens asks the server's tokenizer", async () => {
    const { p } = make();
    await p.start(10_000);
    expect(await p.countTokens("một hai ba bốn")).toBe(4);
  });

  it("RAM lease: taken at start, released only after the process exited; stop twice is harmless", async () => {
    const { p, lease } = make();
    await p.start(10_000);
    expect(lease.released).toBe(0);
    await p.stop();
    expect(lease.released).toBe(1);
    await p.stop();
    expect(lease.released).toBe(1);
    await expect(p.text({ system: "S", user: "x", effort: "low" })).rejects.toThrow("not started");
  });

  it("a server that dies while loading: the error carries its stderr, and the lease is released", async () => {
    process.env.FAKE_LLAMA_MODE = "crash";
    const { p, lease } = make();
    await expect(p.start(10_000)).rejects.toThrow(/exited \(3\) during startup:[\s\S]*failed to load model/);
    expect(lease.released).toBe(1);
  });

  it("a missing binary is reported with the setup command, before any RAM is reserved", async () => {
    provider = new LlamaLocalProvider(path.join(os.tmpdir(), "no-such-llama-server"), "/m.gguf", "local:x", OPTS);
    let reserved = 0;
    provider.reserveRam = () => {
      reserved++;
      return { release() {}, server() {} } satisfies ModelLease;
    };
    await expect(provider.start()).rejects.toThrow("npm run setup:llama");
    expect(reserved).toBe(0);
  });
});
