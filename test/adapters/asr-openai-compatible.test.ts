/**
 * The cloud ASR adapter (src/adapters/asr/openai-compatible/): an OpenAI-style /audio/transcriptions call
 * against a fake server. What goes out (fields, key) and what comes back (segments, errors).
 */
import { afterEach, describe, expect, it } from "vitest";
import { OpenAICompatibleEngine } from "../../src/adapters/asr/openai-compatible/openai-compatible.js";
import { defaultConfig } from "../../src/core/config.js";
import { type FakeServer, fakeServer, sendJson } from "../helpers/http.js";

const KEY_ENV = "GOMNOTE_TEST_ASR_KEY";
let server: FakeServer | null = null;
afterEach(async () => {
  await server?.close();
  server = null;
  delete process.env[KEY_ENV];
});

function engine(baseUrl: string, apiKeyEnv = KEY_ENV) {
  return new OpenAICompatibleEngine({ baseUrl, model: "whisper-x", language: "vi", apiKeyEnv, timeoutMs: 5000 });
}

/** The value of one multipart field (the body is small and ASCII apart from the WAV bytes). */
function field(body: string, name: string): string | undefined {
  const m = new RegExp(`name="${name.replace(/[[\]]/g, "\\$&")}"\\r\\n\\r\\n([^\\r]*)\\r\\n`).exec(body);
  return m?.[1];
}

describe("OpenAICompatibleEngine", () => {
  it("posts the chunk as multipart verbose_json with language, prompt and temperature; Bearer key", async () => {
    server = await fakeServer((_req, res) =>
      sendJson(res, 200, {
        segments: [
          { start: 0, end: 2.5, text: " cái project này", avg_logprob: -0.2, no_speech_prob: 0.01 },
          { start: 2.5, end: 4, text: " SLA đang cao" },
        ],
      }),
    );
    process.env[KEY_ENV] = "sk-asr";
    const e = engine(`${server.url}/v1/`);
    await e.start();
    const segs = await e.transcribe(Buffer.from("RIFFfake-wav"), { prompt: "Họp về project", temperature: 0.4 });

    expect(segs).toEqual([
      { start: 0, end: 2.5, text: " cái project này", avgLogprob: -0.2, noSpeechProb: 0.01, words: undefined },
      { start: 2.5, end: 4, text: " SLA đang cao", avgLogprob: undefined, noSpeechProb: undefined, words: undefined },
    ]);
    const req = server.requests[0]!;
    expect(req.method).toBe("POST");
    expect(req.url).toBe("/v1/audio/transcriptions"); // trailing slash of baseUrl dropped
    expect(req.headers.authorization).toBe("Bearer sk-asr");
    expect(req.headers["content-type"]).toMatch(/^multipart\/form-data; boundary=/);
    expect(field(req.body, "model")).toBe("whisper-x");
    expect(field(req.body, "language")).toBe("vi");
    expect(field(req.body, "response_format")).toBe("verbose_json");
    expect(field(req.body, "timestamp_granularities[]")).toBe("segment");
    expect(field(req.body, "temperature")).toBe("0.4");
    expect(field(req.body, "prompt")).toBe("Họp về project");
    expect(req.body).toContain('filename="chunk.wav"');
    expect(req.body).toContain("RIFFfake-wav");
  });

  it("no prompt field without a prompt; temperature 0 by default; no key env = no Authorization", async () => {
    server = await fakeServer((_req, res) => sendJson(res, 200, { segments: [] }));
    const e = engine(server.url, "");
    await e.start();
    expect(await e.transcribe(Buffer.from("x"))).toEqual([]);
    const req = server.requests[0]!;
    expect(field(req.body, "prompt")).toBeUndefined();
    expect(field(req.body, "temperature")).toBe("0");
    expect(req.headers.authorization).toBeUndefined();
  });

  it("start fails fast when the key's environment variable is not set (before any audio)", async () => {
    await expect(engine("http://127.0.0.1:9").start()).rejects.toThrow(`environment variable ${KEY_ENV} is not set`);
  });

  it("HTTP errors carry the status and the start of the body", async () => {
    server = await fakeServer((_req, res) => sendJson(res, 413, { error: "file too large" }));
    process.env[KEY_ENV] = "k";
    await expect(engine(server.url).transcribe(Buffer.from("x"))).rejects.toThrow(/HTTP 413: .*file too large/);
  });

  it("an endpoint answering plain text (no segment timestamps) is refused", async () => {
    server = await fakeServer((_req, res) => sendJson(res, 200, { text: "xin chào" }));
    process.env[KEY_ENV] = "k";
    await expect(engine(server.url).transcribe(Buffer.from("x"))).rejects.toThrow("returned no segments");
  });

  it("fromConfig needs a base URL; the label names model and host", () => {
    const cfg = defaultConfig();
    cfg.asr.cloud.baseUrl = "";
    expect(() => OpenAICompatibleEngine.fromConfig(cfg)).toThrow("asr.cloud.baseUrl");
    cfg.asr.cloud.baseUrl = "https://asr.example.com/v1";
    cfg.asr.cloud.model = "m";
    expect(OpenAICompatibleEngine.fromConfig(cfg).label).toBe("openai-compatible:m@asr.example.com");
  });
});
