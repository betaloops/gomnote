/** The project's own speech recognition from the engine in the CLI through the app's relay to a stand-in for the server. */
import { afterEach, describe, expect, it } from "vitest";
import { createAsrEngine, describeAsr } from "../../src/adapters/asr/engine.js";
import { HostedEngine } from "../../src/adapters/asr/hosted/hosted.js";
import { encodeWavPcm16 } from "../../src/adapters/audio/wav.js";
import { HttpCloudClient } from "../../src/adapters/cloud/client.js";
import { listenForLlm } from "../../src/adapters/cloud/llm-relay.js";
import { RELAY_ENV } from "../../src/core/cloud.js";
import { defaultConfig } from "../../src/core/config.js";
import { type Handler, fakeServer, sendJson } from "../helpers/http.js";

const open: { close: () => unknown }[] = [];
afterEach(async () => {
  for (const o of open.splice(0)) await o.close();
});

const SEGMENTS = [{ start: 0, end: 1, text: " Chào", avgLogprob: -0.1, words: [{ text: " Chào", start: 0, end: 1, p: 0.9 }] }];
const heard: Handler = (_, res) => sendJson(res, 200, { segments: SEGMENTS, repeatable: true, later: 1 });
const refuse =
  (status: number, code: string): Handler =>
  (_, res) =>
    sendJson(res, status, { error: { code, message: "x" } });
const WAV = encodeWavPcm16(new Float32Array(16_000).fill(0.5), 16_000);

async function setup(...answers: Handler[]) {
  const server = await fakeServer((q, res) => (answers.length > 1 ? answers.shift()! : answers[0]!)(q, res));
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
  const asr = new HostedEngine({ relay: relay.url, model: "fast", language: "vi", timeoutMs: 5000, retryDelayMs: 1 });
  return { server, relay, asr, logs, client };
}

describe("HostedEngine through the relay", () => {
  it("one form with the audio, the app's token added, the answer as segments", async () => {
    const { server, asr, relay } = await setup(heard);
    await asr.start();
    expect(asr.deterministic).toBe(false);
    expect(await asr.transcribe(WAV, { prompt: "Cuộc họp về KPI.", temperature: 0.4 })).toEqual(SEGMENTS);
    expect(asr.deterministic).toBe(true);
    const q = server.requests[0]!;
    expect([q.method, q.url, q.headers.authorization]).toEqual(["POST", "/v1/speech/transcribe", "Bearer token"]);
    expect(q.headers["content-type"]).toMatch(/^multipart\/form-data; boundary=/);
    for (const s of ['name="model"\r\n\r\nfast', 'name="language"\r\n\r\nvi', 'name="temperature"\r\n\r\n0.4', "Cuộc họp về KPI.", "RIFF"])
      expect(q.body).toContain(s);
    expect(JSON.stringify(q.headers)).not.toContain(relay.url.split("/").at(-1));
    expect(asr.label).toBe("hosted:fast");
  });

  it("busy: tried again; anything else is said once, and what to do when it will not work again soon", async () => {
    for (const bad of [refuse(503, "speech_busy"), refuse(429, "rate_limited"), refuse(500, "internal")]) {
      const { server, asr } = await setup(bad, heard);
      expect(await asr.transcribe(WAV)).toEqual(SEGMENTS);
      expect(server.requests).toHaveLength(2);
    }
    for (const [status, code, why] of [
      [403, "feature_required", /Pro/],
      [401, "unauthorized", /signed out/],
      [404, "model_unavailable", /Gomnote Voice Fast/],
      [429, "quota_exceeded", /this month's limit.*on this computer/],
      [429, "daily_quota_exceeded", /today's limit.*on this computer/],
      [503, "llm_paused", /paused.*on this computer/],
      [503, "speech_unavailable", /speech_unavailable.*on this computer/],
      [422, "speech_rejected", /speech_rejected/],
    ] as const) {
      const { server, asr } = await setup(refuse(status, code));
      await expect(asr.transcribe(WAV), code).rejects.toThrow(why);
      expect(server.requests, code).toHaveLength(1);
    }
    const { server, asr } = await setup(refuse(503, "speech_busy"));
    await expect(asr.transcribe(WAV)).rejects.toThrow(/speech_busy/);
    expect(server.requests).toHaveLength(4);
  });

  it("offline, or an answer that is none: an error; nothing said is logged", async () => {
    const { server, asr, logs } = await setup(heard);
    await server.close();
    await expect(asr.transcribe(WAV, { prompt: "Bí mật" })).rejects.toThrow(/could not reach/);
    expect(logs.join()).not.toContain("Bí mật");
    const odd = await setup((_, res) => sendJson(res, 200, { segments: "?" }));
    await expect(odd.asr.transcribe(WAV)).rejects.toThrow();
  });

  it("only with the app's relay, and named after us", async () => {
    const cfg = defaultConfig();
    cfg.asr.engine = "hosted";
    expect(describeAsr(cfg)).toEqual({ engine: "hosted", cloud: true, name: "Gomnote Voice Max" });
    const engine = await createAsrEngine(cfg);
    expect(engine.label).toBe("hosted:max");
    await expect(HostedEngine.fromConfig(cfg, {}).start()).rejects.toThrow(/Pro/);
    await HostedEngine.fromConfig(cfg, { [RELAY_ENV]: "http://127.0.0.1:1/x" }).start();
  });
});

it("the versions; a server from before has none", async () => {
  const { client } = await setup(
    (_, res) => sendJson(res, 200, { models: [{ id: "max", name: "Gomnote Voice Max" }] }),
    refuse(404, "not_found"),
  );
  expect(await client.speechModels("t")).toEqual([{ id: "max", name: "Gomnote Voice Max" }]);
  expect(await client.speechModels("t")).toEqual([]);
});
