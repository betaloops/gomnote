#!/usr/bin/env node
/**
 * Stand-in for llama.cpp `llama-server` (test/adapters/llama-local.test.ts): same flags, same endpoints
 * (/health, /tokenize, /v1/chat/completions streamed as SSE). Logs argv and each chat request as JSON lines
 * to $FAKE_LLAMA_LOG. $FAKE_LLAMA_MODE picks the answer:
 *   ok (default)   content from the user message after "SAY:", finish "stop"
 *   think          an empty <think></think> block before the answer
 *   length         finish "length"
 *   think-forever  reasoning deltas that never reach an answer, until the client gives up
 *   crash          exits with code 3 before listening (startup failure)
 *   slow-health    /health answers 503 twice before 200 (model loading)
 */
import fs from "node:fs";
import http from "node:http";

const log = (o) => process.env.FAKE_LLAMA_LOG && fs.appendFileSync(process.env.FAKE_LLAMA_LOG, `${JSON.stringify(o)}\n`);
const mode = process.env.FAKE_LLAMA_MODE ?? "ok";
const argv = process.argv.slice(2);
log({ argv });
if (mode === "crash") {
  process.stderr.write("error: failed to load model\n");
  process.exit(3);
}
const port = Number(argv[argv.indexOf("--port") + 1]);
let healthCalls = 0;

http
  .createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      if (req.url === "/health") {
        healthCalls++;
        res.writeHead(mode === "slow-health" && healthCalls < 3 ? 503 : 200).end("{}");
        return;
      }
      if (req.url === "/tokenize") {
        const { content } = JSON.parse(body);
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ tokens: content.split(/\s+/) }));
        return;
      }
      if (req.url === "/v1/chat/completions") {
        const j = JSON.parse(body);
        log({ chat: j });
        const user = j.messages.find((m) => m.role === "user").content;
        let answer = user.includes("SAY:") ? user.slice(user.indexOf("SAY:") + 4) : "ok";
        if (mode === "think") answer = `<think>\n\n</think>\n\n${answer}`;
        const pieces = answer.match(/[\s\S]{1,5}/g) ?? [""];
        res.writeHead(200, { "content-type": "text/event-stream" });
        if (mode === "think-forever" && j.chat_template_kwargs?.enable_thinking === true) {
          const think = setInterval(() => {
            if (!res.write(`data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: "ờ" } }] })}\n\n`)) return;
          }, 1);
          res.on("close", () => clearInterval(think));
          return;
        }
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: "…" } }] })}\n\n`);
        for (const p of pieces) res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: p } }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: mode === "length" ? "length" : "stop" }] })}\n\n`);
        res.end("data: [DONE]\n\n");
        return;
      }
      res.writeHead(404).end();
    });
  })
  .listen(port, "127.0.0.1");
process.on("SIGTERM", () => process.exit(0));
