/**
 * Local LLM: llama.cpp `llama-server` as a child process on 127.0.0.1 with a
 * random port, spoken to over its OpenAI-compatible HTTP API (same pattern as
 * whisper-local). Started only after whisper is unloaded; stop() kills it.
 *
 * RAM on 16 GB (Qwen3.5-9B Q4_K_M, the default): ~5.7 GB weights
 * + ~0.5 GB KV cache at 16k context, because only 8 of its 32 layers are attention
 * layers (the rest are DeltaNet).
 * Whisper (~3.9 GB) is never loaded at the same time.
 */
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import { z } from "zod";
import type { ModelLease } from "../../models/ram.js";
import { freePort } from "../../models/free-port.js";
import type { Effort, LLMProvider, ProviderStages } from "../../../core/llm.js";
import { RATE_DEFAULTS, RateValve } from "./rate.js";
import type { SlowLlmError } from "../../../core/errors.js";
import { readChatStream, type ChatResult } from "../sse.js";
import { t as tr } from "../../../core/i18n/index.js";

/** The thinking passed `thinkingTokens` without reaching the answer; `chatOrRedo` catches it. */
class ThinkingOverran extends Error {}

export interface LlamaLocalOptions {
  /** Context window in tokens (input + output). */
  contextSize: number;
  /** Tokens reserved for the answer; the rest is the input budget. */
  maxOutputTokens: number;
  threads: number;
  /** Request timeout; local generation is slow (~15–20 tok/s on M1). */
  timeoutMs: number;
  /**
   * Let the model think before answering when effort is "high" or above (the summary).
   * Thinking tokens come on top of the answer: up to `thinkingTokens` more.
   */
  thinking: boolean;
  /** Tokens the thinking may use on top of `maxOutputTokens`; see `requestTokens`. */
  thinkingTokens: number;
  /** Speed valve (rate.ts): stop early below these tokens/s; 0 = off. */
  minTokPerSec?: number;
  minPromptTokPerSec?: number;
}

export class LlamaLocalProvider implements LLMProvider {
  readonly name = "local";
  private proc: ChildProcess | null = null;
  private lease: ModelLease | null = null;
  /** RAM gate (adapters/models/ram.ts), called right before the model is loaded. */
  reserveRam?: () => ModelLease;
  /** Set from config by the factory (adapters/llm/index.ts): tầng 4 and the outline pass for this model. */
  stages?: ProviderStages;
  /** Set by the pipeline (stages/llm.ts): a line for pipeline.log when a call had to be redone. */
  log?: (m: string) => void;
  private port = 0;
  private stderrTail: string[] = [];

  constructor(
    private readonly bin: string,
    private readonly modelPath: string,
    readonly label: string,
    private readonly opts: LlamaLocalOptions,
  ) {}

  /** Conservative: leaves room for a thinking pass as well as the answer. */
  get maxInputTokens(): number {
    return this.opts.contextSize - this.outputTokens(this.opts.thinking);
  }

  /**
   * Room `maxInputTokens` holds back for the answer — the *planning* reserve, not the limit of a
   * request: a prompt smaller than that limit leaves more of the context free, and `requestTokens`
   * hands that room to the thinking. Kept at 2x so a 50-minute meeting still fits one pass.
   */
  private outputTokens(thinking: boolean): number {
    return thinking ? 2 * this.opts.maxOutputTokens : this.opts.maxOutputTokens;
  }

  /**
   * max_tokens for one request: the answer's budget, plus the thinking's when it may think, and
   * never more than the context actually has free. llama-server counts thinking AND the answer
   * against this one number, so a fixed reserve for the answer (8192) would be both too
   * small and in the wrong place — the prompt of the 2026-12-09 meeting took 7777 tokens of
   * 32768, leaving ~25k unused while the request was capped at 8k. `thinkingTokens` is enforced
   * on its own in `chat` as well, so this is only the backstop; the answer keeps its own room.
   */
  private requestTokens(thinking: boolean, promptTokens: number): number {
    // The chat template's own tokens are not in promptTokens; a round number covers them.
    const free = this.opts.contextSize - promptTokens - 256;
    const want = this.opts.maxOutputTokens + (thinking ? this.opts.thinkingTokens : 0);
    return Math.max(1, Math.min(free, want));
  }

  /**
   * Chat, falling back to one pass without thinking if the thinking overran its budget.
   *
   * The chat template forces `<think>` open when enable_thinking is true, so the model must write
   * its way out with `</think>` before the answer (and the JSON grammar) begins — and it does not
   * always get there. Measured on the 2026-12-09 meeting (18 min), the writing pass produced
   * 7867 reasoning tokens and **0 answer tokens** in 469 s at a budget of 8192, then did the same
   * for all 12288 tokens in 679 s when given more: the chain simply does not converge, while the
   * same pass on a same-sized meeting (2026-12-07) finished on ~6.5k. Waiting it out costs the
   * whole summary, so the thinking is cut at its own budget and the answer written without it:
   * worse than a thought-through note, far better than none, and it took 47 s on that meeting.
   */
  private async chatOrRedo(system: string, user: string, thinking: boolean, extra: Record<string, unknown>): Promise<ChatResult> {
    try {
      return await this.chat(system, user, thinking, extra);
    } catch (e) {
      if (!(e instanceof ThinkingOverran)) throw e;
      this.log?.(tr("the local model's thinking filled the budget; writing the answer without thinking"));
      return this.chat(system, user, false, extra);
    }
  }

  private thinks(effort: Effort): boolean {
    return this.opts.thinking && (effort === "high" || effort === "xhigh" || effort === "max");
  }

  private get url(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  async start(timeoutMs = 180_000): Promise<void> {
    if (this.proc) return;
    if (!fs.existsSync(this.bin)) throw new Error(`llama-server not found at ${this.bin}. Run: npm run setup:llama`);
    this.lease = this.reserveRam?.() ?? null; // throws RamError: refuse before loading anything
    this.port = await freePort();
    const args = [
      "-m",
      this.modelPath,
      "-c",
      String(this.opts.contextSize),
      "-np",
      "1", // one slot: the whole context for our single request
      "-ngl",
      "999", // all layers on the GPU (Metal; Windows: Vulkan, ignored by a CPU build)
      "-t",
      String(this.opts.threads),
      "--jinja", // model's own chat template (needed for chat_template_kwargs below)
      "--no-webui",
      "--host",
      "127.0.0.1",
      "--port",
      String(this.port),
    ];
    this.proc = spawn(this.bin, args, { stdio: ["ignore", "ignore", "pipe"], windowsHide: true });
    this.proc.stderr?.setEncoding("utf8");
    this.proc.stderr?.on("data", (d: string) => {
      this.stderrTail.push(...d.split("\n"));
      if (this.stderrTail.length > 40) this.stderrTail.splice(0, this.stderrTail.length - 40);
    });
    const exited = new Promise<never>((_, reject) =>
      this.proc!.once("exit", (code) => reject(new Error(`llama-server exited (${code}) during startup:\n${this.stderrTail.join("\n")}`))),
    );
    const ready = (async () => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        try {
          // 503 while the model is loading, 200 once ready.
          if ((await fetch(`${this.url}/health`)).ok) return;
        } catch {
          /* not listening yet */
        }
        await new Promise((res) => setTimeout(res, 300));
      }
      throw new Error("llama-server did not become healthy in time");
    })();
    try {
      await Promise.race([ready, exited]);
    } catch (e) {
      await this.stop();
      throw e;
    }
  }

  async stop(): Promise<void> {
    const p = this.proc;
    this.proc = null;
    if (p && p.exitCode === null && p.signalCode === null) {
      await new Promise<void>((res) => {
        const t = setTimeout(() => p.kill("SIGKILL"), 5000);
        p.once("exit", () => {
          clearTimeout(t);
          res();
        });
        p.kill("SIGTERM");
      });
    }
    // Only once the process is gone is its memory back.
    this.lease?.release();
    this.lease = null;
  }

  async countTokens(text: string): Promise<number> {
    const r = await fetch(`${this.url}/tokenize`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content: text }),
    });
    if (!r.ok) throw new Error(`llama-server /tokenize HTTP ${r.status}`);
    return ((await r.json()) as { tokens: unknown[] }).tokens.length;
  }

  /** Streamed chat completion (sse.ts). */
  private async chat(system: string, user: string, thinking: boolean, extra: Record<string, unknown>): Promise<ChatResult> {
    if (!this.proc) throw new Error("local LLM not started");
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), this.opts.timeoutMs);
    // Prompt size for the valve; the chat template adds a few tokens, which the grace covers.
    const promptTokens = await this.countTokens(`${system}\n${user}`).catch(() => Math.ceil((system.length + user.length) / 3));
    const valve = new RateValve(
      {
        ...RATE_DEFAULTS,
        minTokPerSec: this.opts.minTokPerSec ?? RATE_DEFAULTS.minTokPerSec,
        minPromptTokPerSec: this.opts.minPromptTokPerSec ?? RATE_DEFAULTS.minPromptTokPerSec,
      },
      promptTokens,
      Date.now(),
    );
    let slow: SlowLlmError | null = null;
    // Reasoning tokens so far; past thinkingTokens the chain is not converging (chatOrRedo).
    let thought = 0;
    let overThought = false;
    // Checked on a timer too: while the prompt is read no chunk arrives to wake the loop.
    const tick = setInterval(() => {
      slow ??= valve.check(Date.now());
      if (slow) ac.abort();
    }, 2000);
    try {
      const r = await fetch(`${this.url}/v1/chat/completions`, {
        method: "POST",
        signal: ac.signal,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          messages: [
            { role: "system", content: system },
            { role: "user", content: user },
          ],
          stream: true,
          max_tokens: this.requestTokens(thinking, promptTokens),
          // Thinking costs minutes at ~15–20 tok/s: only for the summary (effort ≥ high),
          // where it finds decisions and keeps facts straight. The answer arrives in `content`;
          // llama-server puts the reasoning in `reasoning_content`, which we ignore.
          // Always sent explicitly, because the flag's default is not stable across builds of the
          // same model: Qwen's own Qwen3.5 template thinks unless told false, the Unsloth GGUF we
          // ship does the opposite (checked 2026-12-07). Dropping the kwarg would silently cost the
          // summary its thinking, which is where it finds the decisions.
          chat_template_kwargs: { enable_thinking: thinking },
          // Qwen3.5's "precise" preset for thinking (0.6/0.95/20, no presence penalty); its general
          // preset (1.0, presence_penalty 1.5) punishes repeating the names and terms a minute must
          // repeat. Non-thinking stays cooler than the card's 0.7 for transcription work.
          ...(thinking ? { temperature: 0.6, top_p: 0.95, top_k: 20 } : { temperature: 0.3, top_p: 0.8, top_k: 20 }),
          ...extra,
        }),
      });
      if (!r.ok || !r.body) throw new Error(`llama-server HTTP ${r.status}: ${(await r.text()).slice(0, 500)}`);
      // One streamed chunk ≈ one token; thinking counts for the valve, the answer is `content`.
      return await readChatStream(r.body, "llama-server", (d) => {
        if (d.content || d.reasoning_content) valve.token(Date.now());
        if (d.reasoning_content && thinking && ++thought > this.opts.thinkingTokens) {
          overThought = true;
          ac.abort();
        }
      });
    } catch (e) {
      if (overThought) throw new ThinkingOverran();
      if (slow) throw slow;
      if (ac.signal.aborted) throw new Error(`local LLM timed out after ${Math.round(this.opts.timeoutMs / 1000)} s`);
      throw e;
    } finally {
      clearTimeout(timer);
      clearInterval(tick);
    }
  }

  async json<T extends z.ZodType>(req: { system: string; user: string; schema: T; effort: Effort }): Promise<z.infer<T>> {
    // Grammar-constrained decoding: the output is valid JSON of this shape by construction.
    const schema = z.toJSONSchema(req.schema);
    const format = { response_format: { type: "json_schema", json_schema: { name: "output", schema } } };
    const r = await this.chatOrRedo(req.system, req.user, this.thinks(req.effort), format);
    // Half a JSON object is unusable, so a cut answer cannot be kept the way `text` keeps one.
    // The thinking has its own budget (chatOrRedo), so reaching this means the answer itself ran long.
    if (r.finishReason === "length") throw new Error("LLM output truncated (max_tokens)");
    let parsed: unknown;
    try {
      parsed = JSON.parse(r.content);
    } catch {
      throw new Error("local LLM returned invalid JSON");
    }
    const v = req.schema.safeParse(parsed);
    if (!v.success) throw new Error("LLM returned output that does not match the schema");
    return v.data as z.infer<T>;
  }

  async text(req: { system: string; user: string; effort: Effort }): Promise<string> {
    const r = await this.chatOrRedo(req.system, req.user, this.thinks(req.effort), {});
    // Some chat templates leave an empty think block even with thinking off.
    const out = r.content.replace(/^\s*<think>[\s\S]*?<\/think>\s*/, "");
    if (r.finishReason === "length") return `${out}\n\n> ⚠️ ${tr("The summary was cut off: it hit the length limit.")}`;
    return out;
  }
}
