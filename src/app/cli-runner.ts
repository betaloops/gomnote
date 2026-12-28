/**
 * The CLI in child processes, run by Electron's own Node (`ELECTRON_RUN_AS_NODE`): no system node
 * needed, same ABI for onnxruntime. Three kinds of job:
 *   - `job`: short, no model, no API key (export-audio); last output line becomes the error text.
 *   - `pipeline`: `run --session` (step 1; `--summary-only` for "Tóm tắt lại"; `--template`), progress as JSON lines on fd 3 (pipeline-events.ts).
 *   - `live`: the near-live worker next to a recording, events as JSON lines on stdout.
 * API keys travel only in the environment (`childEnv`), never on the command line or in a file.
 */
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { APP } from "../core/app.js";
import { EVENTS_FD_VAR, eventLineReader, type PipelineEvent } from "../core/pipeline-events.js";
import type { LiveEvent } from "../core/live.js";
import type { RunMode } from "./queue.js";

export interface CliOptions {
  /** The Node to run the CLI with (Electron's binary in the app). */
  execPath: string;
  /** dist/cli/index.js */
  cliEntry: string;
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

export class CliRunner {
  constructor(private readonly o: CliOptions) {}

  private withConfig(args: string[]): string[] {
    const c = this.o.configFile();
    return c ? [...args, "--config", c] : args;
  }

  /** A short CLI job; output appended to `logPath`. */
  job(args: string[], logPath: string): Promise<{ code: number; lastLine: string }> {
    return new Promise((resolve) => {
      const logFile = fs.createWriteStream(logPath, { flags: "a" });
      this.o.log(`cli: ${args.join(" ")}`);
      const child = spawn(this.o.execPath, [this.o.cliEntry, ...args], {
        env: { ...this.o.plainEnv(), ELECTRON_RUN_AS_NODE: "1" },
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
      let tail = "";
      const onData = (d: Buffer) => {
        logFile.write(d);
        tail = (tail + d.toString("utf8")).slice(-2000);
      };
      child.stdout.on("data", onData);
      child.stderr.on("data", onData);
      const lastLine = () =>
        tail
          .trim()
          .split("\n")
          .pop()
          ?.replace(/^\[\d\d:\d\d:\d\d\] /, "")
          .replace(/^Error: /, "")
          .slice(0, 300) ?? "";
      child.on("exit", (code) => {
        logFile.end();
        resolve({ code: code ?? 1, lastLine: lastLine() });
      });
      child.on("error", (e) => {
        logFile.end();
        resolve({ code: 1, lastLine: e.message });
      });
    });
  }

  /** `run --session <dir> -o <note>`: log to <dir>/pipeline.log, progress events to `onEvent`. Resolves with the exit code. */
  pipeline(
    dir: string,
    note: string,
    o: { mode?: RunMode; template?: string; onEvent?: (e: PipelineEvent) => void } = {},
  ): Promise<number> {
    return new Promise((resolve) => {
      const logFile = fs.createWriteStream(path.join(dir, "pipeline.log"), { flags: "a" });
      const flag = o.mode === "fresh" ? ["--no-live"] : o.mode === "summary" ? ["--summary-only"] : [];
      // The template the app resolved (the meeting's, else its folder's): the CLI does not read folders.json.
      if (o.template) flag.push("--template", o.template);
      const own = this.o.templatesFile?.();
      if (o.template && own) flag.push("--templates", own);
      flag.push(...(this.o.flags?.("run") ?? []));
      const args = this.withConfig([this.o.cliEntry, "run", "--session", dir, "-o", note, ...flag]);
      this.o.log(`pipeline: ${args.slice(1).join(" ")}`);
      const child = spawn(this.o.execPath, args, {
        env: { ...this.o.childEnv(), ELECTRON_RUN_AS_NODE: "1", [`${APP.envPrefix}_${EVENTS_FD_VAR}`]: "3" },
        // fd 3: progress events as JSON lines (pipeline-events.ts); stdout/stderr: the human log.
        stdio: ["ignore", "pipe", "pipe", "pipe"],
        windowsHide: true,
      });
      const onData = (d: Buffer) => logFile.write(d);
      if (o.onEvent) child.stdio[3]?.on("data", eventLineReader(o.onEvent));
      child.stdout?.on("data", onData);
      child.stderr?.on("data", onData);
      child.on("exit", (code) => {
        logFile.end();
        this.o.log(`pipeline exit ${code}`);
        resolve(code ?? 1);
      });
      child.on("error", (e) => {
        this.o.log(`pipeline spawn error: ${e.message}`);
        resolve(1);
      });
    });
  }

  /**
   * The near-live worker of a recording part. Its stderr goes to <dir>/live.log; stdin stays open and
   * closes when the app goes away, so the worker never outlives it.
   */
  live(dir: string, part: number, h: { onEvent: (e: LiveEvent) => void; onExit: (child: ChildProcess) => void }): ChildProcess {
    const args = this.withConfig([this.o.cliEntry, "live", "--session", dir, "--part", String(part), ...(this.o.flags?.("live") ?? [])]);
    const logFile = fs.createWriteStream(path.join(dir, "live.log"), { flags: "a" });
    const child = spawn(this.o.execPath, args, {
      env: { ...this.o.childEnv(), ELECTRON_RUN_AS_NODE: "1" },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    this.o.log(`live: started (pid ${child.pid})`);
    let buf = "";
    child.stdout!.on("data", (d: Buffer) => {
      buf += d.toString("utf8");
      let i: number;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        let e: LiveEvent;
        try {
          e = JSON.parse(line) as LiveEvent;
        } catch {
          continue; // not ours
        }
        try {
          h.onEvent(e);
        } catch (err) {
          this.o.log(`live: event ${e.t}: ${(err as Error).message}`);
        }
      }
    });
    child.stderr!.on("data", (d: Buffer) => logFile.write(d));
    child.on("exit", (code, sig) => {
      logFile.end();
      this.o.log(`live: exited (${code ?? sig})`);
      h.onExit(child);
    });
    return child;
  }
}
