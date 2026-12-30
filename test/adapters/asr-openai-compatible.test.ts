/**
 * The cloud ASR adapter (src/adapters/asr/openai-compatible/): an OpenAI-style /audio/transcriptions call
 * against a fake server. What goes out (fields, key) and what comes back (segments, errors).
 */
import { afterEach, describe, expect, it } from "vitest";
import { OpenAICompatibleEngine } from "../../src/adapters/asr/openai-compatible/openai-compatible.js";
import { encodeWavPcm16 } from "../../src/adapters/audio/wav.js";
import { defaultConfig } from "../../src/core/config.js";
import { CUSTOM } from "../../src/core/custom.js";
import { joinSplitWords } from "../../src/pipeline/transcribe.js";
import { type FakeServer, fakeServer, sendJson } from "../helpers/http.js";

const KEY_ENV = "GOMNOTE_TEST_ASR_KEY";
let server: FakeServer | null = null;
afterEach(async () => {
  await server?.close();
  server = null;
  delete process.env[KEY_ENV];
});

function engine(baseUrl: string, apiKeyEnv = KEY_ENV) {
  return new OpenAICompatibleEngine({ baseUrl, model: "whisper-x", language: "vi", apiKeyEnv, timeoutMs: 5000, retryDelayMs: 1 });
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

  it("only the text, no segments: the whole chunk is one", async () => {
    server = await fakeServer((_req, res) => sendJson(res, 200, { text: " xin chào " }));
    const wav = encodeWavPcm16(new Float32Array(24_000), 16_000);
    expect(await engine(server.url, "").transcribe(wav)).toEqual([{ start: 0, end: 1.5, text: "xin chào" }]);
  });

  it("silence is an empty transcript; an answer that is none is an error", async () => {
    let answer: unknown = { text: "", segments: [] };
    server = await fakeServer((_req, res) => sendJson(res, 200, answer));
    const e = engine(server.url, "");
    expect(await e.transcribe(Buffer.from("x"))).toEqual([]);
    answer = { hello: 1 };
    await expect(e.transcribe(Buffer.from("x"))).rejects.toThrow(/no transcript/);
  });

  it("a model without verbose_json is asked for json instead, from then on", async () => {
    server = await fakeServer((req, res) =>
      field(req.body, "response_format") === "json" ? sendJson(res, 200, { text: "a" }) : sendJson(res, 400, { error: "response_format" }),
    );
    const e = engine(server.url, "");
    const wav = encodeWavPcm16(new Float32Array(16_000), 16_000);
    for (let i = 0; i < 2; i++) expect(await e.transcribe(wav)).toHaveLength(1);
    expect(server.requests.map((r) => field(r.body, "response_format"))).toEqual(["verbose_json", "json", "json"]);
    expect(field(server.requests[1]!.body, "timestamp_granularities[]")).toBeUndefined();
  });

  it("refused in both formats: the first reason is told", async () => {
    let n = 0;
    server = await fakeServer((_req, res) => sendJson(res, 400, { error: `reason ${++n}` }));
    await expect(engine(server.url, "").transcribe(Buffer.from("x"))).rejects.toThrow(/reason 1/);
  });

  it("trimmed segments keep their words apart (joinSplitWords glues on what has no space)", async () => {
    server = await fakeServer((_req, res) =>
      sendJson(res, 200, {
        segments: [
          { start: 0, end: 1, text: "của" },
          { start: 1, end: 2, text: "tôi" },
        ],
      }),
    );
    const segs = await engine(server.url, "").transcribe(Buffer.from("x"));
    expect(joinSplitWords(segs).map((s) => s.text)).toEqual([" của", " tôi"]);
  });

  it("busy or out of reach: tried again, four times at most", async () => {
    let n = 0;
    server = await fakeServer((_req, res) => (++n < 3 ? sendJson(res, n === 1 ? 429 : 503, {}) : sendJson(res, 200, { text: "" })));
    expect(await engine(server.url, "").transcribe(Buffer.from("x"))).toEqual([]);
    expect(n).toBe(3);
    n = -10;
    await expect(engine(server.url, "").transcribe(Buffer.from("x"))).rejects.toThrow(/HTTP 503/);
    expect(n).toBe(-6);
    await expect(engine("http://127.0.0.1:1", "").transcribe(Buffer.from("x"))).rejects.toThrow(/ECONNREFUSED|bad port/);
  });

  it("fromConfig needs a base URL; the label names model and host", () => {
    const cfg = defaultConfig();
    cfg.asr.cloud.baseUrl = "";
    expect(() => OpenAICompatibleEngine.fromConfig(cfg)).toThrow("asr.cloud.baseUrl");
    cfg.asr.cloud.baseUrl = "https://asr.example.com/v1";
    cfg.asr.cloud.model = "m";
    expect(OpenAICompatibleEngine.fromConfig(cfg).label).toBe("openai-compatible:m@asr.example.com");
  });

  it("the key saved in the app comes in its own variable, unless the config names one", async () => {
    server = await fakeServer((_req, res) => sendJson(res, 200, { segments: [] }));
    const cfg = defaultConfig();
    cfg.asr.cloud.baseUrl = server.url;
    const env = { [CUSTOM.speech.keyEnv]: "from-app" };
    await OpenAICompatibleEngine.fromConfig(cfg, env).transcribe(Buffer.from("x"));
    cfg.asr.cloud.apiKeyEnv = KEY_ENV;
    process.env[KEY_ENV] = "named";
    await OpenAICompatibleEngine.fromConfig(cfg, env).transcribe(Buffer.from("x"));
    expect(server.requests.map((r) => r.headers.authorization)).toEqual(["Bearer from-app", "Bearer named"]);
  });
});
