/**
 * Claude Code as an LLM (src/adapters/llm/claude-code/) against a fake `claude` (test/fixtures/fake-claude.mjs):
 * what it runs (isolation flags, empty cwd, no API keys in its environment), what it does with the answer,
 * and how it is found and chosen (resolveLlm: only when chosen, never by "auto").
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ClaudeCodeProvider, childEnv, claudeVersion, findClaude } from "../../src/adapters/llm/claude-code/claude-code.js";
import { createProvider, isRemoteLlm, resolveLlm, setChoiceModel } from "../../src/adapters/llm/index.js";
import { defaultConfig } from "../../src/core/config.js";

const BIN = path.resolve(import.meta.dirname, "../fixtures/fake-claude.mjs");
const Echo = z.object({ echo: z.string() });

let tmp: string;
let logFile: string;
const made: ClaudeCodeProvider[] = [];
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "claude-code-"));
  logFile = path.join(tmp, "log.jsonl");
});
afterEach(async () => {
  for (const p of made.splice(0)) await p.stop();
  fs.rmSync(tmp, { recursive: true, force: true });
});

function make(mode = "ok", extraEnv: NodeJS.ProcessEnv = {}, timeoutMs = 10_000) {
  const provider = new ClaudeCodeProvider({
    command: BIN,
    model: "claude-opus-5-5",
    timeoutMs,
    env: { ...process.env, FAKE_CLAUDE_LOG: logFile, FAKE_CLAUDE_MODE: mode, ...extraEnv },
  });
  made.push(provider);
  return provider;
}
const calls = () =>
  fs
    .readFileSync(logFile, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l) as { argv: string[]; cwd: string; env: Record<string, string | null>; stdin: string });
const flag = (argv: string[], f: string) => argv[argv.indexOf(f) + 1];

describe("ClaudeCodeProvider", () => {
  it("json: the transcript on stdin, our system prompt, the schema, effort and model; isolated", async () => {
    const p = make();
    await p.start();
    expect(await p.json({ system: "SYS", user: "đét lai thứ 6", schema: Echo, effort: "high" })).toEqual({ echo: "đét lai thứ 6" });
    const [c] = calls();
    expect(c!.stdin).toBe("đét lai thứ 6");
    expect(c!.argv).not.toContain("đét lai thứ 6"); // never on the command line
    expect(flag(c!.argv, "--system-prompt")).toBe("SYS");
    expect(flag(c!.argv, "--model")).toBe("claude-opus-5-5");
    expect(flag(c!.argv, "--effort")).toBe("high");
    expect(flag(c!.argv, "--output-format")).toBe("json");
    const schema = JSON.parse(flag(c!.argv, "--json-schema")!);
    expect(schema).toMatchObject({ type: "object", properties: { echo: { type: "string" } } });
    expect(schema).not.toHaveProperty("$schema"); // the real CLI rejects zod's 2020-12 URI
    // No tools, none of the user's settings/hooks/MCP servers, no session history.
    expect(flag(c!.argv, "--tools")).toBe("");
    expect(flag(c!.argv, "--setting-sources")).toBe("");
    expect(c!.argv).toContain("--strict-mcp-config");
    expect(c!.argv).toContain("--no-session-persistence");
    // An empty folder made for it, removed by stop().
    expect(fs.realpathSync(c!.cwd)).not.toBe(fs.realpathSync(process.cwd()));
    expect(fs.readdirSync(c!.cwd)).toEqual([]);
    await p.stop();
    expect(fs.existsSync(c!.cwd)).toBe(false);
  });

  it("uses the user's sign-in: no API key reaches it (the plan, not a key, pays); the OAuth token from setup-token does", async () => {
    const p = make("ok", {
      ANTHROPIC_API_KEY: "sk-ant",
      OPENAI_API_KEY: "sk-oa",
      SONIOX_API_KEY: "sx",
      CLAUDECODE: "1",
      CLAUDE_CODE_OAUTH_TOKEN: "oat",
      FAKE_CLAUDE_ENV: "ANTHROPIC_API_KEY,OPENAI_API_KEY,SONIOX_API_KEY,CLAUDECODE,CLAUDE_CODE_OAUTH_TOKEN",
    });
    await p.text({ system: "S", user: "u", effort: "low" });
    expect(calls()[0]!.env).toEqual({
      ANTHROPIC_API_KEY: null,
      OPENAI_API_KEY: null,
      SONIOX_API_KEY: null,
      CLAUDECODE: null,
      CLAUDE_CODE_OAUTH_TOKEN: "oat",
    });
  });

  it("childEnv puts claude's own folder first on PATH (an app opened from Finder has a bare PATH)", () => {
    expect(childEnv({ PATH: "/usr/bin" }, "/opt/x/bin/claude").PATH).toBe(`/opt/x/bin${path.delimiter}/usr/bin`);
  });

  it("childEnv keeps the PATH Windows calls Path, without a second one", () => {
    const env = childEnv({ Path: "/usr/bin" }, "/opt/x/bin/claude");
    expect(env).toEqual({ Path: `/opt/x/bin${path.delimiter}/usr/bin` });
  });

  it("text: `result`, no schema flag; without start(), a folder for that call only, removed after", async () => {
    expect(await make().text({ system: "S", user: "xin chào", effort: "medium" })).toBe("TEXT:xin chào");
    expect(calls()[0]!.argv).not.toContain("--json-schema");
    expect(fs.existsSync(calls()[0]!.cwd)).toBe(false);
  });

  it("json from `result` when there is no structured_output; schema mismatch is an error", async () => {
    expect(await make("result-json").json({ system: "S", user: "a", schema: Echo, effort: "low" })).toEqual({ echo: "a" });
    await expect(make("result-json").json({ system: "S", user: "a", schema: z.object({ n: z.number() }), effort: "low" })).rejects.toThrow(
      /does not match the schema/,
    );
  });

  it("Claude Code's own message on failure (usage limit, sign-in), not a parse error", async () => {
    await expect(make("error").text({ system: "S", user: "u", effort: "low" })).rejects.toThrow(
      "Claude Code: You've hit your usage limit · resets 5pm",
    );
    await expect(make("garbage").text({ system: "S", user: "u", effort: "low" })).rejects.toThrow(/exit 2.*Please run \/login/);
    await expect(make("refusal").text({ system: "S", user: "u", effort: "low" })).rejects.toThrow(/refused/);
  });

  it("gives up after timeoutMs", async () => {
    await expect(make("hang", {}, 300).text({ system: "S", user: "u", effort: "low" })).rejects.toThrow(/did not answer/);
  });

  it("a command that does not exist: a clear error", async () => {
    const provider = new ClaudeCodeProvider({ command: path.join(tmp, "nope"), model: "sonnet", timeoutMs: 5000 });
    await expect(provider.text({ system: "S", user: "u", effort: "low" })).rejects.toThrow(/could not start/);
  });
});

describe("finding and choosing Claude Code", () => {
  it("findClaude: the configured path if it exists, else the newest install found (PATH, nvm, the usual places)", () => {
    expect(findClaude(BIN, {})).toBe(BIN);
    expect(findClaude(path.join(tmp, "nope"), {})).toBeNull();
    if (process.platform === "win32") return; // symlinks; the lookup itself is the same
    // An npm install: the binary under the package, linked from a bin folder. Versions above any real install on this
    // machine (/opt/homebrew, /usr/local are looked at too).
    const install = (bin: string, version: string) => {
      const dir = path.join(tmp, "lib", version);
      fs.mkdirSync(path.join(dir, "bin"), { recursive: true });
      fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "@anthropic-ai/claude-code", version }));
      fs.writeFileSync(path.join(dir, "bin", "claude"), "");
      fs.mkdirSync(bin, { recursive: true });
      fs.symlinkSync(path.join(dir, "bin", "claude"), path.join(bin, "claude"));
      return path.join(bin, "claude");
    };
    const home = path.join(tmp, "home");
    const onPath = install(path.join(tmp, "path-bin"), "900.0.0");
    expect(claudeVersion(onPath)).toEqual([900, 0, 0]);
    expect(findClaude("", { PATH: path.dirname(onPath), HOME: home })).toBe(onPath);
    // Not on PATH (an app opened from Finder): found under nvm.
    const nvm = install(path.join(home, ".nvm", "versions", "node", "v24.0.0", "bin"), "901.0.0");
    expect(findClaude("", { PATH: "", HOME: home })).toBe(nvm);
    // Both: the newer wins over PATH order (a stale install first on PATH).
    expect(findClaude("", { PATH: path.dirname(onPath), HOME: home })).toBe(nvm);
    // The native installer names each version's file after it.
    const native = path.join(tmp, "versions", "2.2.0");
    fs.mkdirSync(path.dirname(native));
    fs.writeFileSync(native, "");
    expect(claudeVersion(native)).toEqual([2, 2, 0]);
  });

  it("resolveLlm: only when chosen; not installed → none with the reason (the transcript survives)", () => {
    const cfg = defaultConfig();
    cfg.llm.provider = "claude-code";
    cfg.llm.claudeCode.command = BIN;
    expect(resolveLlm(cfg, {})).toEqual({ kind: "claude-code", label: "claude-code:claude-opus-5-6", command: BIN });
    cfg.llm.claudeCode.command = path.join(tmp, "nope");
    const none = resolveLlm(cfg, {});
    expect(none.kind).toBe("none");
    expect(none.kind === "none" && none.reason).toMatch(/not found/);
    // "auto" never picks it, even when it is installed.
    cfg.llm.provider = "auto";
    cfg.llm.claudeCode.command = BIN;
    expect(resolveLlm(cfg, { ANTHROPIC_API_KEY: "k" }).kind).toBe("anthropic");
  });

  it("--llm-model sets the Claude Code model; the provider runs off this machine (usable while recording)", () => {
    const cfg = defaultConfig();
    cfg.llm.provider = "claude-code";
    cfg.llm.claudeCode.command = BIN;
    const choice = resolveLlm(cfg, {});
    expect(setChoiceModel(cfg, choice.kind, "claude-sonnet-5-5")).toBe(true);
    expect(createProvider(cfg, choice, {})?.label).toBe("claude-code:claude-sonnet-5-5");
    expect(isRemoteLlm(choice)).toBe(true);
    expect(isRemoteLlm({ kind: "local", label: "x", modelPath: "x" })).toBe(false);
    expect(setChoiceModel(cfg, "local", "x")).toBe(false);
  });
});
