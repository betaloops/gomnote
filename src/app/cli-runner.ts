/**
 * The CLI in child processes: Electron utility processes (`fork`, given by electron/main.ts), so no system node is needed and
 * onnxruntime has the same ABI. Not Electron as plain Node (`ELECTRON_RUN_AS_NODE`): the installed app has that switched off
 * (scripts/fuses.mjs), or any program could run its own code with the app's microphone permission.
 * Three kinds of job:
 *   - `job`: short, no model, no API key (export-audio); last output line becomes the error text.
 *   - `pipeline`: `run --session` (step 1; `--summary-only` for "Tóm tắt lại"; `--template`), progress as messages (pipeline-events.ts).
 *   - `live`: the near-live worker next to a recording, events as messages (core/live.ts).
 * API keys travel only in the environment (`childEnv`), never on the command line or in a file.
 * A child dies with the app, at once: a model server it leaves is ended by `reapModelServer` (adapters/models/ram.ts).
 */
import fs from "node:fs";
import path from "node:path";
import { parsePipelineEvent, type PipelineEvent } from "../core/pipeline-events.js";
import type { LiveEvent } from "../core/live.js";
import type { WorkerProcess } from "./live.js";
import type { RunMode } from "./queue.js";

/** What is used of Electron's UtilityProcess (tests pass a Node child process). */
export interface CliProcess {
  /** Undefined before it has started and after it has ended. */
  readonly pid?: number | undefined;
  readonly stdout: NodeJS.ReadableStream | null;
  readonly stderr: NodeJS.ReadableStream | null;
  on(ev: "message", fn: (m: unknown) => void): unknown;
  on(ev: "exit", fn: (code: number) => void): unknown;
  postMessage(m: unknown): void;
  kill(): boolean;
}

export interface CliOptions {
  /** Starts the CLI entry with these arguments; stdout and stderr are pipes. */
  fork: (args: string[], env: NodeJS.ProcessEnv) => CliProcess;
  /** config.json the CLI should read, if there is one. */
  configFile: () => string | undefined;
  /** The user's templates.json, if there is one (the CLI reads it for `--template <own id>`). */
  templatesFile?: () => string | undefined;
  /** Environment with API keys (pipeline, live worker). */
  childEnv: () => NodeJS.ProcessEnv;
  /** Flags over config.json: the local model while the chosen service is not connected (AiSettingsService.cliFlags). */
  flags?: (command: "run" | "live") => string[];
  /** Environment without keys (short jobs): process env + UI language. */
  plainEnv: () => NodeJS.ProcessEnv;
  log: (m: string) => void;
}

/** Output still under way when `exit` comes is waited for, this long at most. */
const DRAIN_MS = 2000;

export class CliRunner {
  private readonly running = new Set<CliProcess>();

  constructor(private readonly o: CliOptions) {}

  /** The children running now (the app is quitting: their model servers go with them). */
  pids(): number[] {
    return [...this.running].flatMap((c) => c.pid ?? []);
  }

  private withConfig(args: string[]): string[] {
    const c = this.o.configFile();
    return c ? [...args, "--config", c] : args;
  }

  /** Starts a child whose output is appended to `logPath`. `done`: its exit code, once all of its output is in. */
  private start(
    args: string[],
    env: NodeJS.ProcessEnv,
    logPath: string,
    h: { onOutput?: (d: Buffer) => void; onMessage?: (m: unknown) => void } = {},
  ): { child: CliProcess; done: Promise<number> } {
    const logFile = fs.createWriteStream(logPath, { flags: "a" });
    const child = this.o.fork(args, env);
    this.running.add(child);
    const ended = [child.stdout, child.stderr].map(
      (s) =>
        new Promise<void>((r) => {
          if (!s) return r();
          s.on("data", (d: Buffer) => {
            logFile.write(d);
            h.onOutput?.(d);
          });
          s.on("end", r);
        }),
    );
    if (h.onMessage) child.on("message", h.onMessage);
    const done = new Promise<number>((resolve) => {
      child.on("exit", (code) => {
        this.running.delete(child);
        let t: NodeJS.Timeout | undefined;
        const late = new Promise<void>((r) => {
          t = setTimeout(r, DRAIN_MS);
        });
        void Promise.race([Promise.all(ended), late]).then(() => {
          clearTimeout(t);
          logFile.end(() => resolve(code ?? 1));
        });
      });
    });
    return { child, done };
  }

  /** A short CLI job; output appended to `logPath`. */
  async job(args: string[], logPath: string): Promise<{ code: number; lastLine: string }> {
    this.o.log(`cli: ${args.join(" ")}`);
    let tail = "";
    const { done } = this.start(args, this.o.plainEnv(), logPath, {
      onOutput: (d) => {
        tail = (tail + d.toString("utf8")).slice(-2000);
      },
    });
    const code = await done;
    const lastLine =
      tail
        .trim()
        .split("\n")
        .pop()
        ?.replace(/^\[\d\d:\d\d:\d\d\] /, "")
        .replace(/^Error: /, "")
        .slice(0, 300) ?? "";
    return { code, lastLine };
  }

  /** `run --session <dir> -o <note>`: log to <dir>/pipeline.log, progress events to `onEvent`. Resolves with the exit code. */
  async pipeline(
    dir: string,
    note: string,
    o: { mode?: RunMode; template?: string; onEvent?: (e: PipelineEvent) => void } = {},
  ): Promise<number> {
    const flag = o.mode === "fresh" ? ["--no-live"] : o.mode === "summary" ? ["--summary-only"] : [];
    // The template the app resolved (the meeting's, else its folder's): the CLI does not read folders.json.
    if (o.template) flag.push("--template", o.template);
    const own = this.o.templatesFile?.();
    if (o.template && own) flag.push("--templates", own);
    flag.push(...(this.o.flags?.("run") ?? []));
    const args = this.withConfig(["run", "--session", dir, "-o", note, ...flag]);
    this.o.log(`pipeline: ${args.join(" ")}`);
    const { done } = this.start(args, this.o.childEnv(), path.join(dir, "pipeline.log"), {
      onMessage: (m) => {
        const e = parsePipelineEvent(m);
        if (e) o.onEvent?.(e);
      },
    });
    const code = await done;
    this.o.log(`pipeline exit ${code}`);
    return code;
  }

  /** The near-live worker of a recording part. Its output goes to <dir>/live.log. */
  live(dir: string, part: number, h: { onEvent: (e: LiveEvent) => void; onExit: (worker: WorkerProcess) => void }): WorkerProcess {
    const args = this.withConfig(["live", "--session", dir, "--part", String(part), ...(this.o.flags?.("live") ?? [])]);
    const { child, done } = this.start(args, this.o.childEnv(), path.join(dir, "live.log"), {
      onMessage: (m) => {
        const e = m as LiveEvent;
        try {
          h.onEvent(e);
        } catch (err) {
          this.o.log(`live: event ${e?.t}: ${(err as Error).message}`);
        }
      },
    });
    this.o.log("live: started");
    const worker: WorkerProcess = {
      exited: done.then((code) => {
        this.o.log(`live: exited (${code})`);
        h.onExit(worker);
      }),
      // A message, not `kill`: that one ends the process by force after 2 s, too soon to unload whisper.
      stop: () => child.postMessage({ t: "stop" }),
      kill: () => void child.kill(),
    };
    return worker;
  }
}
