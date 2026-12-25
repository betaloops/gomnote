/**
 * Claude Code as an LLM provider: each call runs the user's own `claude -p`, signed in with their Claude plan
 * (docs/decisions/0008-llm-swappable.md). One process per call, the user prompt on stdin, the answer from
 * `--output-format json` (`structured_output` when a schema is given, `result` otherwise).
 *
 * Isolated, because the transcript is untrusted text and the user's Claude Code is set up for their own work:
 * - `--tools ""`: no tool at all, so nothing said in a meeting can make it run a command or read a file;
 * - `--setting-sources ""`, `--strict-mcp-config`: none of the user's settings, hooks, plugins or MCP servers
 *   (a hook or an MCP server would see the transcript);
 * - `--system-prompt`: ours replaces Claude Code's own, and no CLAUDE.md is read from the (empty, temporary) cwd;
 * - `--no-session-persistence`: no copy of the transcript in Claude Code's session history;
 * - ANTHROPIC_API_KEY is removed from its environment, so it uses the user's sign-in, not a key the app holds.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import type { Effort, LLMProvider } from "../../../core/llm.js";
import { RELAY_ENV } from "../cloud/cloud.js";

/**
 * Models the app offers, full ids as the Anthropic API names them (`claude --model` takes them as they are), so a note says
 * which model wrote it and the column compares with the same model on the API. Any other through config.
 */
export const CLAUDE_CODE_MODELS = ["claude-opus-5-6", "claude-opus-5-5", "claude-sonnet-5-5"];
/** The one with the "Recommended" label and its own column in Settings → AI models; also the config default. */
export const CLAUDE_CODE_RECOMMENDED = "claude-opus-5-6";

/** How to install it and sign in (Settings → AI models, when it is not found). */
export const CLAUDE_CODE_SETUP_URL = "https://code.claude.com/docs/en/setup";

export interface ClaudeCodeOptions {
  /** Path of the `claude` executable (findClaude). */
  command: string;
  /** What `claude --model` takes: a full model id ("claude-opus-5-6") or an alias. */
  model: string;
  timeoutMs: number;
  /** Base environment; secrets for other providers are filtered out (childEnv). */
  env?: NodeJS.ProcessEnv;
}

/**
 * Variables never passed on: API keys (ANTHROPIC_API_KEY would bill the key instead of the plan; the others are
 * the app's secrets for other services, and so is the way to the project's own LLM); the rest make it think it runs inside another Claude Code.
 * CLAUDE_CODE_OAUTH_TOKEN (a sign-in made with `claude setup-token`) is kept.
 */
const DROP_ENV = [RELAY_ENV, "ANTHROPIC_AUTH_TOKEN", "CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "CLAUDE_CODE_SSE_PORT"];

/**
 * The name PATH has in `env`: Windows calls it "Path", and a copy of process.env (`{ ...process.env }`) is a plain object, no
 * longer blind to case. A second one named PATH would win over it.
 */
const pathName = (env: NodeJS.ProcessEnv): string => Object.keys(env).find((k) => k.toUpperCase() === "PATH") ?? "PATH";

export function childEnv(base: NodeJS.ProcessEnv, command: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(base)) if (!k.endsWith("_API_KEY") && !DROP_ENV.includes(k)) env[k] = v;
  // An app opened from Finder has a bare PATH; an npm install of Claude Code may need `node` from the same folder.
  const dir = path.dirname(command);
  const name = pathName(env);
  env[name] = env[name] ? `${dir}${path.delimiter}${env[name]}` : dir;
  return env;
}

/** `claude -p --output-format json` result; only the fields used. */
const ResultSchema = z.object({
  type: z.literal("result"),
  is_error: z.boolean().optional(),
  subtype: z.string().optional(),
  result: z.string().optional(),
  structured_output: z.unknown().optional(),
  stop_reason: z.string().nullable().optional(),
});
type Result = z.infer<typeof ResultSchema>;

export function claudeArgs(o: { system: string; model: string; effort: Effort; schema?: object }): string[] {
  return [
    "-p",
    "--output-format",
    "json",
    "--model",
    o.model,
    "--effort",
    o.effort,
    "--system-prompt",
    o.system,
    "--tools",
    "",
    "--setting-sources",
    "",
    "--strict-mcp-config",
    "--no-session-persistence",
    ...(o.schema ? ["--json-schema", JSON.stringify(o.schema)] : []),
  ];
}

/** The answer, or a readable error: Claude Code's own message (sign-in, usage limit, unknown model) when it gave one. */
export function parseResult(stdout: string, stderr: string, code: number | null): Result {
  let parsed: Result | null = null;
  try {
    const v = ResultSchema.safeParse(JSON.parse(stdout.trim()));
    if (v.success) parsed = v.data;
  } catch {
    // not JSON: older/newer CLI, or it failed before answering
  }
  if (!parsed) {
    const why = (stderr.trim() || stdout.trim()).split("\n").slice(-3).join(" ").slice(0, 400);
    const old = /unknown option|unrecognized/i.test(why) ? " (update Claude Code: claude update)" : "";
    throw new Error(`Claude Code failed (exit ${code})${why ? `: ${why}` : ""}${old}`);
  }
  if (parsed.is_error || (parsed.subtype && parsed.subtype !== "success")) {
    throw new Error(`Claude Code: ${parsed.result?.trim() || parsed.subtype || "error"}`);
  }
  if (parsed.stop_reason === "refusal") throw new Error("LLM refused the request");
  if (parsed.stop_reason === "schema_enforcement_failed") throw new Error("LLM returned output that does not match the schema");
  if (parsed.stop_reason === "max_tokens") throw new Error("LLM output truncated (max_tokens)");
  return parsed;
}

export class ClaudeCodeProvider implements LLMProvider {
  readonly name = "claude-code";
  readonly label: string;
  private cwd: string | null = null;

  constructor(private readonly o: ClaudeCodeOptions) {
    this.label = `claude-code:${o.model}`;
  }

  /** An empty folder to run in: no CLAUDE.md or project settings to pick up. Removed by stop(). */
  async start(): Promise<void> {
    this.cwd ??= fs.mkdtempSync(path.join(os.tmpdir(), "gomnote-claude-"));
  }

  async stop(): Promise<void> {
    if (this.cwd) fs.rmSync(this.cwd, { recursive: true, force: true });
    this.cwd = null;
  }

  async json<T extends z.ZodType>(req: { system: string; user: string; schema: T; effort: Effort }): Promise<z.infer<T>> {
    // Without "$schema": Claude Code rejects zod's draft 2020-12 URI ("no schema with key or ref").
    const { $schema: _, ...schema } = z.toJSONSchema(req.schema);
    const r = await this.run(req, schema);
    let out: unknown = r.structured_output;
    if (out === undefined) {
      try {
        out = JSON.parse(r.result ?? "");
      } catch {
        throw new Error("LLM returned invalid JSON");
      }
    }
    const v = req.schema.safeParse(out);
    if (!v.success) throw new Error("LLM returned output that does not match the schema");
    return v.data as z.infer<T>;
  }

  async text(req: { system: string; user: string; effort: Effort }): Promise<string> {
    return (await this.run(req)).result ?? "";
  }

  private async run(req: { system: string; user: string; effort: Effort }, schema?: object): Promise<Result> {
    // Without start() (a caller outside the pipeline), a folder for this call only.
    const own = this.cwd ? null : fs.mkdtempSync(path.join(os.tmpdir(), "gomnote-claude-"));
    try {
      return await this.spawnOnce(req, schema, (own ?? this.cwd) as string);
    } finally {
      if (own) fs.rmSync(own, { recursive: true, force: true });
    }
  }

  private async spawnOnce(req: { system: string; user: string; effort: Effort }, schema: object | undefined, cwd: string): Promise<Result> {
    const args = claudeArgs({ system: req.system, model: this.o.model, effort: req.effort, schema });
    const { stdout, stderr, code } = await new Promise<{ stdout: string; stderr: string; code: number | null }>((resolve, reject) => {
      const child = spawn(this.o.command, args, {
        cwd,
        env: childEnv(this.o.env ?? process.env, this.o.command),
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      });
      const out: Buffer[] = [];
      const err: Buffer[] = [];
      const timer = setTimeout(() => {
        child.kill("SIGTERM");
        reject(new Error(`Claude Code did not answer within ${Math.round(this.o.timeoutMs / 60_000)} min`));
      }, this.o.timeoutMs);
      child.stdout.on("data", (b: Buffer) => out.push(b));
      child.stderr.on("data", (b: Buffer) => err.push(b));
      child.on("error", (e) => {
        clearTimeout(timer);
        reject(new Error(`Claude Code could not start (${this.o.command}): ${e.message}`));
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        resolve({ stdout: Buffer.concat(out).toString("utf8"), stderr: Buffer.concat(err).toString("utf8"), code });
      });
      child.stdin.on("error", () => {}); // it exited before reading: the close handler reports why
      child.stdin.end(req.user);
    });
    return parseResult(stdout, stderr, code);
  }
}

/** Where `claude` usually lives: the native installer, Homebrew, an npm global prefix (nvm included). */
function candidates(env: NodeJS.ProcessEnv): string[] {
  const home = env.HOME ?? env.USERPROFILE ?? os.homedir();
  const exe = process.platform === "win32" ? "claude.exe" : "claude";
  const onPath = (env[pathName(env)] ?? "")
    .split(path.delimiter)
    .filter(Boolean)
    .map((d) => path.join(d, exe));
  const nvm = path.join(home, ".nvm", "versions", "node");
  let nvmBins: string[] = [];
  try {
    nvmBins = fs
      .readdirSync(nvm)
      .sort()
      .reverse()
      .map((v) => path.join(nvm, v, "bin", exe));
  } catch {
    // no nvm
  }
  return [
    ...onPath,
    path.join(home, ".local", "bin", exe),
    path.join(home, ".claude", "local", exe),
    "/opt/homebrew/bin/claude",
    "/usr/local/bin/claude",
    path.join(home, ".npm-global", "bin", exe),
    ...nvmBins,
  ];
}

/**
 * Version of an install without running it (findClaude runs on every Settings render): the native installer keeps
 * each version as a file named "2.1.273"; an npm install has the package's package.json above the binary. Null: unknown.
 */
export function claudeVersion(file: string): number[] | null {
  const parse = (v: unknown) => (typeof v === "string" && /^\d+\.\d+\.\d+/.test(v) ? v.split(/[.-]/).slice(0, 3).map(Number) : null);
  let real: string;
  try {
    real = fs.realpathSync(file);
  } catch {
    return null;
  }
  const named = parse(path.basename(real));
  if (named) return named;
  let dir = path.dirname(real);
  for (let i = 0; i < 3; i++, dir = path.dirname(dir)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")) as { name?: string; version?: string };
      if (pkg.name === "@anthropic-ai/claude-code") return parse(pkg.version);
    } catch {
      // no package.json here
    }
  }
  return null;
}

const newer = (a: number[] | null, b: number[] | null): number => {
  if (!a || !b) return (b ? 1 : 0) - (a ? 1 : 0);
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return (b[i] ?? 0) - (a[i] ?? 0);
  return 0;
};

/**
 * The `claude` to run: `command` when set (must exist), else the newest install found (a machine can have a stale
 * one in /opt/homebrew besides the current one under nvm; an app opened from Finder does not see the shell's PATH
 * order); equal or unknown versions keep the PATH-first order. Null: not installed.
 */
export function findClaude(command: string, env: NodeJS.ProcessEnv = process.env): string | null {
  if (command) return fs.existsSync(command) ? command : null;
  const found = [...new Set(candidates(env))].filter((c) => {
    try {
      return fs.statSync(c).isFile();
    } catch {
      return false;
    }
  });
  const ranked = found.map((c) => ({ c, v: claudeVersion(c) })).sort((x, y) => newer(x.v, y.v));
  return ranked[0]?.c ?? null;
}
