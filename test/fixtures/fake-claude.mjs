#!/usr/bin/env node
/**
 * Stand-in for Claude Code's `claude -p --output-format json` (test/adapters/claude-code.test.ts). Logs argv, cwd,
 * the environment variables the test asks about and stdin as one JSON line to $FAKE_CLAUDE_LOG.
 * $FAKE_CLAUDE_MODE picks the answer:
 *   ok (default)  success; `structured_output` = {"echo": stdin} when --json-schema is given, `result` = "TEXT:" + stdin
 *   result-json   success with no `structured_output`, the JSON only in `result`
 *   error         is_error with Claude Code's message (exit 1), as for a usage limit or an unknown model
 *   garbage       not JSON on stdout, a message on stderr (exit 2)
 *   refusal       success with stop_reason "refusal"
 *   hang          never answers (the adapter's timeout)
 */
import fs from "node:fs";

const mode = process.env.FAKE_CLAUDE_MODE ?? "ok";
const argv = process.argv.slice(2);
let stdin = "";
process.stdin.on("data", (c) => (stdin += c));
process.stdin.on("end", () => {
  const env = Object.fromEntries(
    (process.env.FAKE_CLAUDE_ENV ?? "")
      .split(",")
      .filter(Boolean)
      .map((k) => [k, process.env[k] ?? null]),
  );
  if (process.env.FAKE_CLAUDE_LOG)
    fs.appendFileSync(process.env.FAKE_CLAUDE_LOG, `${JSON.stringify({ argv, cwd: process.cwd(), env, stdin })}\n`);
  const schema = argv.includes("--json-schema");
  const out = (o) =>
    process.stdout.write(JSON.stringify({ type: "result", subtype: "success", is_error: false, stop_reason: "end_turn", ...o }));
  switch (mode) {
    case "hang":
      setInterval(() => {}, 1000);
      return;
    case "error":
      out({ is_error: true, result: "You've hit your usage limit · resets 5pm" });
      process.exitCode = 1;
      return;
    case "garbage":
      process.stdout.write("not json");
      process.stderr.write("Invalid API key · Please run /login\n");
      process.exitCode = 2;
      return;
    case "refusal":
      out({ stop_reason: "refusal", result: "" });
      return;
    case "result-json":
      out({ result: JSON.stringify({ echo: stdin }) });
      return;
    default:
      out(schema ? { result: "", structured_output: { echo: stdin } } : { result: `TEXT:${stdin}` });
  }
});
