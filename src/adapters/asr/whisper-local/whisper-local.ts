/**
 * AsrEngine adapter: whisper.cpp `whisper-server` (MIT) as a child process,
 * listening on 127.0.0.1 with a random free port.
 *
 * The model is loaded once for the whole run. stop() kills the process, which
 * is how we guarantee whisper's ~3.9 GB is returned BEFORE the LLM stage starts
 * (16 GB RAM budget: whisper and LLM never resident at the same time).
 */
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { Config } from "../../../core/config.js";
import { modelGate, type ModelLease } from "../../models/ram.js";
import { modelDtw, resolveModelPath } from "../../models/registry.js";
import { fromVerboseJson, type VerboseJsonSegment } from "../engine.js";
import type { AsrEngine, AsrRequest, AsrSegment } from "../../../core/asr.js";

export interface WhisperLocalOptions {
  threads: number;
  language: string;
  /** Beam search width; >1 switches whisper.cpp from greedy to beam search. */
  beamSize: number;
  /** DTW alignment-heads preset (adapters/models/registry.ts); unset = plain token times. */
  dtw?: string;
  /** RAM gate (adapters/models/ram.ts), called right before the model is loaded. */
  reserveRam?: () => ModelLease;
}

/** A free TCP port on 127.0.0.1 (the OS picks it). */
export { freePort } from "../../models/free-port.js";
import { freePort } from "../../models/free-port.js";

/**
 * verbose_json turns token timestamps on, and with them whisper-server wraps segments
 * at max_len (default 60) characters on token boundaries: mid-word ("trạng" | "thái") and
 * even mid-character, where the server replaces each half with U+FFFD and the bytes are
 * lost ("dư�" | "�i"). It also cuts hallucination phrases in two, so the filter misses the
 * tail. Effectively off. Measured on a 17-min meeting: the decoded words are the same
 * (2677 vs 2671; the differences are exactly those breakages). joinSplitWords and
 * joinSentences stay as a safety net for whisper's own segment boundaries.
 */
export const MAX_LEN = 10_000;

/** Multipart body for whisper-server POST /inference. Exported for tests. */

export function whisperInferenceForm(wav: Buffer, opts: WhisperLocalOptions, o: AsrRequest = {}): FormData {
  const form = new FormData();
  form.append("file", new Blob([new Uint8Array(wav)], { type: "audio/wav" }), "chunk.wav");
  form.append("response_format", "verbose_json");
  form.append("language", opts.language);
  form.append("beam_size", String(opts.beamSize));
  // Language is forced (vi). Without this, verbose_json runs whisper_lang_auto_detect:
  // one more encoder pass per request, only to report probabilities we ignore.
  form.append("no_language_probabilities", "true");
  form.append("max_len", String(MAX_LEN)); // see MAX_LEN
  form.append("temperature", String(o.temperature ?? 0));
  form.append("temperature_inc", "0.2");
  if (o.prompt) form.append("prompt", o.prompt);
  return form;
}

export class WhisperLocalEngine implements AsrEngine {
  readonly wordTimes = true;
  private proc: ChildProcess | null = null;
  private port = 0;
  private stderrTail: string[] = [];
  private lease: ModelLease | null = null;

  static fromConfig(cfg: Config): WhisperLocalEngine {
    const modelPath = resolveModelPath(cfg.asr.model, cfg.paths.modelsDir);
    return new WhisperLocalEngine(cfg.paths.whisperServer, modelPath, {
      threads: cfg.asr.threads,
      language: cfg.asr.language,
      beamSize: cfg.asr.beamSize,
      dtw: modelDtw(cfg.asr.model),
      reserveRam: modelGate(cfg, "whisper", cfg.asr.model, modelPath),
    });
  }

  constructor(
    private readonly bin: string,
    private readonly modelPath: string,
    private readonly opts: WhisperLocalOptions,
  ) {
    if (opts.threads > 4) throw new Error("whisper threads must be ≤ 4 (ggml spinning-thread slowdown).");
  }

  get label(): string {
    const m = path.basename(this.modelPath).replace(/^ggml-|\.bin$/g, "");
    return `whisper-local:${m}`;
  }

  get url(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  async start(timeoutMs = 180_000): Promise<void> {
    if (!fs.existsSync(this.bin)) {
      throw new Error(`whisper-server not found at ${this.bin}. Run: npm run setup:whisper`);
    }
    this.lease = this.opts.reserveRam?.() ?? null; // throws RamError: refuse before loading anything
    try {
      await this.spawnServer(timeoutMs);
    } catch (e) {
      await this.stop();
      throw e;
    }
  }

  private async spawnServer(timeoutMs: number): Promise<void> {
    this.port = await freePort();
    // Server-side defaults; the same values are also sent per request.
    const args = [
      "-m",
      this.modelPath,
      "-t",
      String(this.opts.threads),
      "-l",
      this.opts.language,
      "-bs",
      String(this.opts.beamSize),
      "-nlp", // no language probabilities: language is forced, skip the extra encoder pass
      "-ml",
      String(MAX_LEN), // see MAX_LEN
      // DTW word times (much better than plain token times; splitAtGaps relies on them).
      // whisper.cpp computes DTW only with flash attention off: ~25% slower ASR on M1.
      ...(this.opts.dtw ? ["-dtw", this.opts.dtw, "-nfa"] : []),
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
      this.proc!.once("exit", (code) =>
        reject(new Error(`whisper-server exited (${code}) during startup:\n${this.stderrTail.join("\n")}`)),
      ),
    );
    const deadline = Date.now() + timeoutMs;
    const ready = (async () => {
      while (Date.now() < deadline) {
        try {
          const r = await fetch(`${this.url}/health`);
          if (r.ok) return;
        } catch {
          /* not listening yet */
        }
        await new Promise((res) => setTimeout(res, 250));
      }
      throw new Error("whisper-server did not become healthy in time");
    })();
    await Promise.race([ready, exited]);
  }

  async transcribe(wav: Buffer, o: AsrRequest = {}): Promise<AsrSegment[]> {
    const form = whisperInferenceForm(wav, this.opts, o);
    const r = await fetch(`${this.url}/inference`, { method: "POST", body: form });
    if (!r.ok) throw new Error(`whisper-server HTTP ${r.status}: ${await r.text()}`);
    const j = (await r.json()) as { segments?: VerboseJsonSegment[]; error?: string };
    if (j.error) throw new Error(`whisper-server: ${j.error}`);
    return fromVerboseJson(j.segments);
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
}
