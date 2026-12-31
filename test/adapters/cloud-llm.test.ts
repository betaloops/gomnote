/** The project's own LLM from the provider in the CLI through the app's relay to a stand-in for the server. */
import type http from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { HttpCloudClient } from "../../src/adapters/cloud/client.js";
import { listenForLlm } from "../../src/adapters/cloud/llm-relay.js";
import { childEnv } from "../../src/adapters/llm/claude-code/claude-code.js";
import { CloudLlmProvider } from "../../src/adapters/llm/cloud/cloud.js";
import { createProvider, isRemoteLlm, resolveLlm } from "../../src/adapters/llm/index.js";
import { RELAY_ENV } from "../../src/core/cloud.js";
import { defaultConfig } from "../../src/core/config.js";
import { type FakeServer, type Handler, fakeServer, sendJson } from "../helpers/http.js";

const open: { close: () => unknown }[] = [];
afterEach(async () => {
  for (const o of open.splice(0)) await o.close();
});

const done = (text: string, stop = "end") => ({ t: "done", text, stop, model: "m" });
const lines = (res: http.ServerResponse, ...all: object[]) => {
  res.writeHead(200, { "Content-Type": "application/x-ndjson" });
  for (const l of all) res.write(`${JSON.stringify(l)}\n`);
};
const send =
  (...all: object[]): Handler =>
  (_, res) => {
    lines(res, ...all);
    res.end();
  };
const refuse =
  (status: number, code: string): Handler =>
  (_, res) =>
    sendJson(res, status, { error: { code, message: "x" } });

/** Each request takes the next answer; the last one stays. */
async function setup(...answers: Handler[]) {
  const server: FakeServer = await fakeServer((q, res) => (answers.length > 1 ? answers.shift()! : answers[0]!)(q, res));
  const logs: string[] = [];
  const client = new HttpCloudClient(server.url, { version: "1" });
  const relay = await listenForLlm(
    {
      complete: (r, signal) => client.completeLlm("token", r, signal),
      transcribe: (form, signal) => client.transcribe("token", form, signal),
    },
    (m) => logs.push(m),
  );
  open.push(relay, server);
  const llm = new CloudLlmProvider({ relay: relay.url, model: "max", timeoutMs: 5000, retryDelayMs: 1, idleMs: 300 });
  return { server, relay, llm, logs };
}
const TEXT = { system: "S", user: "Nội dung họp", effort: "high" as const };
const Out = z.object({ title: z.string() });

describe("CloudLlmProvider through the relay", () => {
  it("text: the request, the app's token, lines it does not know skipped", async () => {
    const { server, llm, relay } = await setup(send({ t: "wait" }, { t: "later" }, done("Xong ạ")));
    expect(await llm.text(TEXT)).toBe("Xong ạ");
    const q = server.requests[0]!;
    expect([q.method, q.url, q.headers.authorization]).toEqual(["POST", "/v1/llm/complete", "Bearer token"]);
    expect(JSON.parse(q.body)).toEqual({ model: "max", ...TEXT });
    expect(JSON.stringify(q)).not.toContain(relay.url.split("/").at(-1));
    expect(llm.label).toBe("gomnote:max");
  });

  it("json: sends the schema, checks the answer", async () => {
    const { server, llm } = await setup(send(done('{"title":"Họp"}')), send(done('{"x":1}')), send(done("không phải JSON")));
    expect(await llm.json({ ...TEXT, schema: Out })).toEqual({ title: "Họp" });
    expect(JSON.parse(server.requests[0]!.body).schema).toEqual({
      ...{ type: "object", properties: { title: { type: "string" } }, required: ["title"], additionalProperties: false },
    });
    await expect(llm.json({ ...TEXT, schema: Out })).rejects.toThrow(/schema/);
    await expect(llm.json({ ...TEXT, schema: Out })).rejects.toThrow(/JSON/);
    expect(server.requests).toHaveLength(3);
  });

  it("how it stopped: refused, does not fit the schema, cut off", async () => {
    const { llm } = await setup(
      send(done("", "refusal")),
      send(done("", "schema")),
      send(done("{", "length")),
      send(done("Một nửa", "length")),
    );
    await expect(llm.text(TEXT)).rejects.toThrow(/refused/);
    await expect(llm.json({ ...TEXT, schema: Out })).rejects.toThrow(/schema/);
    await expect(llm.json({ ...TEXT, schema: Out })).rejects.toThrow(/truncated/);
    expect(await llm.text(TEXT)).toMatch(/^Một nửa\n\n> ⚠️/);
  });

  it("busy, broken off, silent: tried again", async () => {
    const error = { t: "error", code: "llm_busy", message: "x", retry: true };
    for (const bad of [send(error), send({ t: "wait" }), refuse(429, "rate_limited"), ((_, res) => lines(res, { t: "wait" })) as Handler]) {
      const { server, llm } = await setup(bad, send(done("ok")));
      expect(await llm.text(TEXT)).toBe("ok");
      expect(server.requests).toHaveLength(2);
    }
    const { server, llm } = await setup(send(error));
    await expect(llm.text(TEXT)).rejects.toThrow(/llm_busy/);
    expect(server.requests).toHaveLength(3);
  });

  it("no Pro, signed out, no such model, limit reached, unavailable: said once, not tried again", async () => {
    for (const [bad, why] of [
      [refuse(403, "feature_required"), /Pro/],
      [refuse(401, "unauthorized"), /signed out/],
      [refuse(404, "model_unavailable"), /Gomnote Max/],
      [refuse(413, "too_large"), /too long/],
      [refuse(429, "quota_exceeded"), /this month's limit/],
      [refuse(429, "daily_quota_exceeded"), /today's limit/],
      [refuse(503, "llm_paused"), /paused for everyone/],
      [send({ t: "error", code: "llm_unavailable", message: "x", retry: false }), /llm_unavailable/],
    ] as const) {
      const { server, llm } = await setup(bad);
      await expect(llm.text(TEXT)).rejects.toThrow(why);
      expect(server.requests).toHaveLength(1);
    }
  });

  it("offline: says so", async () => {
    const { server, llm } = await setup(send(done("x")));
    await server.close();
    await expect(llm.text(TEXT)).rejects.toThrow(/could not reach/);
  });
});

describe("the relay", () => {
  it("answers only to its secret, and logs no prompt", async () => {
    const { server, relay, logs } = await setup(refuse(500, "internal"));
    const { origin } = new URL(relay.url);
    for (const [method, url] of [
      ["POST", `${origin}/complete`],
      ["POST", `${origin}/wrong/complete`],
      ["POST", relay.url],
      ["GET", `${relay.url}/complete`],
    ] as const)
      expect((await fetch(url, { method, body: method === "POST" ? "{}" : undefined })).status, url).toBe(404);
    expect(server.requests).toEqual([]);
    expect((await fetch(`${relay.url}/complete`, { method: "POST", body: "Nội dung họp" })).status).toBe(500);
    expect(logs).toHaveLength(1);
    expect(logs[0]).not.toContain("Nội dung");
  });

  it("the caller goes away: the request to the server ends too", async () => {
    let ended!: () => void;
    const closed = new Promise<void>((r) => {
      ended = r;
    });
    const { server, relay } = await setup((_, res) => {
      res.on("close", ended);
      lines(res, { t: "wait" });
    });
    const stop = new AbortController();
    const r = await fetch(`${relay.url}/complete`, { method: "POST", body: "{}", signal: stop.signal });
    expect(r.status).toBe(200);
    stop.abort();
    await closed;
    expect(server.requests).toHaveLength(1);
  });
});

describe("resolveLlm", () => {
  const cfg = defaultConfig();
  cfg.llm.provider = "cloud";
  const relay = "http://127.0.0.1:1/s";

  it("only with the app's relay; without it a reason, never an error or another model", () => {
    expect(resolveLlm(cfg, { [RELAY_ENV]: relay })).toEqual({ kind: "cloud", label: "gomnote:max", relay });
    expect(resolveLlm(cfg, { ANTHROPIC_API_KEY: "k" })).toMatchObject({ kind: "none", reason: expect.stringMatching(/Pro/) });
    expect(isRemoteLlm({ kind: "cloud", label: "x", relay: "x" })).toBe(true);
    expect(createProvider(cfg, resolveLlm(cfg, { [RELAY_ENV]: relay }))).toBeInstanceOf(CloudLlmProvider);
  });

  it("auto never picks it; Claude Code never gets the address", () => {
    const auto = defaultConfig();
    auto.paths.llamaServer = "/nonexistent";
    expect(resolveLlm(auto, { [RELAY_ENV]: relay }).kind).toBe("none");
    expect(childEnv({ [RELAY_ENV]: relay, HOME: "/h" }, "/bin/claude")).not.toHaveProperty(RELAY_ENV);
  });
});
