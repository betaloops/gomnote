import http from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { defaultConfig } from "../../src/core/config.js";
import { createAsrEngine } from "../../src/adapters/asr/engine.js";
import { freePort, whisperInferenceForm } from "../../src/adapters/asr/whisper-local/whisper-local.js";

describe("whisper-local request", () => {
  it("sends beam_size=5 and no_language_probabilities=true with language forced to vi", () => {
    const cfg = defaultConfig();
    const f = whisperInferenceForm(
      Buffer.alloc(44),
      { threads: 4, language: cfg.asr.language, beamSize: cfg.asr.beamSize },
      { prompt: "p" },
    );
    expect(f.get("beam_size")).toBe("5");
    expect(f.get("no_language_probabilities")).toBe("true");
    expect(f.get("max_len")).toBe("10000");
    expect(f.get("language")).toBe("vi");
    expect(f.get("response_format")).toBe("verbose_json");
    expect(f.get("prompt")).toBe("p");
  });

  it("picks a random free port on 127.0.0.1", async () => {
    const a = await freePort();
    expect(a).toBeGreaterThan(1023);
    expect(a).not.toBe(8178);
  });
});

describe("engine selection by config", () => {
  let server: http.Server | null = null;
  afterEach(() => server?.close());

  it("openai-compatible adapter: same interface, segments mapped, key from the named env var", async () => {
    const seen: { auth?: string; body?: string; url?: string } = {};
    server = http.createServer((req, res) => {
      seen.auth = req.headers.authorization;
      seen.url = req.url;
      let body = "";
      req.on("data", (d) => (body += d));
      req.on("end", () => {
        seen.body = body;
        res.setHeader("content-type", "application/json");
        res.end(
          JSON.stringify({ text: "x", segments: [{ start: 0.5, end: 2, text: " project SLA", avg_logprob: -0.2, no_speech_prob: 0.01 }] }),
        );
      });
    });
    const port = await freePort();
    await new Promise<void>((r) => server!.listen(port, "127.0.0.1", r));

    process.env.TEST_ASR_KEY = "k-123";
    const cfg = defaultConfig();
    cfg.asr.engine = "openai-compatible";
    cfg.asr.cloud = { baseUrl: `http://127.0.0.1:${port}/v1`, model: "whisper-x", models: [], apiKeyEnv: "TEST_ASR_KEY", timeoutMs: 5000 };
    const engine = await createAsrEngine(cfg);
    await engine.start();
    const segs = await engine.transcribe(Buffer.alloc(44), { prompt: "Cuộc họp về project", temperature: 0.4 });
    await engine.stop();

    expect(engine.label).toBe(`openai-compatible:whisper-x@127.0.0.1:${port}`);
    expect(seen.url).toBe("/v1/audio/transcriptions");
    expect(seen.auth).toBe("Bearer k-123");
    for (const field of ['name="model"', "whisper-x", 'name="language"', "vi", "verbose_json", "Cuộc họp về project", "0.4"]) {
      expect(seen.body).toContain(field);
    }
    expect(segs).toEqual([{ start: 0.5, end: 2, text: " project SLA", avgLogprob: -0.2, noSpeechProb: 0.01 }]);
  });

  it("fails fast when the cloud key is missing, before any audio is sent", async () => {
    const cfg = defaultConfig();
    cfg.asr.engine = "openai-compatible";
    cfg.asr.cloud = { baseUrl: "http://127.0.0.1:9/v1", model: "m", models: [], apiKeyEnv: "NOT_SET_ANYWHERE_XYZ", timeoutMs: 1000 };
    const engine = await createAsrEngine(cfg);
    await expect(engine.start()).rejects.toThrow(/NOT_SET_ANYWHERE_XYZ/);
  });
});

describe("soniox adapter", () => {
  let server: http.Server | null = null;
  afterEach(() => server?.close());

  it("tokens → segments with word timings; words start at a leading space, pieces and punctuation stay on their word", async () => {
    const { tokensToSegments } = await import("../../src/adapters/asr/soniox/soniox.js");
    const segs = tokensToSegments([
      { text: "Cái", start_ms: 0, end_ms: 200 },
      { text: " pro", start_ms: 200, end_ms: 400 },
      { text: "ject", start_ms: 400, end_ms: 700 },
      { text: " SLA", start_ms: 800, end_ms: 1100 },
      { text: ".", start_ms: 1100, end_ms: 1150 },
      { text: "[laughter]", start_ms: 1200, end_ms: 1500, is_audio_event: true },
      { text: "Chốt", start_ms: 1600, end_ms: 1900 },
      { text: " go", start_ms: 1900, end_ms: 2000 },
      { text: " live", start_ms: 5000, end_ms: 5300 },
    ]);
    expect(segs.map((s) => s.text)).toEqual(["Cái project SLA.", " Chốt go", " live"]);
    expect(segs[0]!.words).toEqual([
      { text: "Cái", start: 0, end: 0.2 },
      { text: " project", start: 0.2, end: 0.7 },
      { text: " SLA.", start: 0.8, end: 1.15 },
    ]);
    expect(segs[1]).toMatchObject({ start: 1.6, end: 2 });
    expect(segs[2]).toMatchObject({ start: 5, end: 5.3 });
  });

  it("upload → transcribe (vi+en hints, glossary as context) → poll → transcript → delete both", async () => {
    const calls: string[] = [];
    let created: Record<string, unknown> = {};
    let auth = "";
    let polls = 0;
    server = http.createServer((req, res) => {
      const key = `${req.method} ${req.url}`;
      calls.push(key);
      auth = req.headers.authorization ?? "";
      let body = "";
      req.on("data", (d) => (body += d));
      req.on("end", () => {
        const json = (code: number, v: unknown) => {
          res.statusCode = code;
          res.setHeader("content-type", "application/json");
          res.end(JSON.stringify(v));
        };
        if (key === "POST /v1/files") return json(201, { id: "f1" });
        if (key === "POST /v1/transcriptions") {
          created = JSON.parse(body);
          return json(201, { id: "t1", status: "queued" });
        }
        if (key === "GET /v1/transcriptions/t1") return json(200, { id: "t1", status: ++polls < 2 ? "processing" : "completed" });
        if (key === "GET /v1/transcriptions/t1/transcript")
          return json(200, {
            id: "t1",
            text: "x",
            tokens: [
              { text: "Chạy", start_ms: 0, end_ms: 300 },
              { text: " UAT", start_ms: 300, end_ms: 600 },
            ],
          });
        if (req.method === "DELETE") {
          res.statusCode = 204;
          return res.end();
        }
        json(404, {});
      });
    });
    const port = await freePort();
    await new Promise<void>((r) => server!.listen(port, "127.0.0.1", r));

    process.env.TEST_SONIOX_KEY = "s-1";
    const cfg = defaultConfig();
    cfg.asr.engine = "soniox";
    cfg.asr.soniox = {
      ...cfg.asr.soniox,
      baseUrl: `http://127.0.0.1:${port}/v1`,
      apiKeyEnv: "TEST_SONIOX_KEY",
      pollMs: 10,
      useGlossary: true,
    };
    const engine = await createAsrEngine(cfg, { terms: ["project", "SLA", "project"] });
    await engine.start();
    const segs = await engine.transcribe(Buffer.alloc(44), { prompt: "Cuộc họp về project" });

    expect(engine.label).toBe("soniox:stt-async-v6");
    expect(engine.deterministic).toBe(true);
    expect(auth).toBe("Bearer s-1");
    expect(created).toEqual({
      model: "stt-async-v6",
      file_id: "f1",
      language_hints: ["vi", "en"],
      context: { terms: ["project", "SLA"], text: "Cuộc họp về project" },
    });
    expect(segs).toEqual([
      {
        start: 0,
        end: 0.6,
        text: "Chạy UAT",
        words: [
          { text: "Chạy", start: 0, end: 0.3 },
          { text: " UAT", start: 0.3, end: 0.6 },
        ],
      },
    ]);
    expect(calls.filter((c) => c.startsWith("DELETE"))).toEqual(["DELETE /v1/transcriptions/t1", "DELETE /v1/files/f1"]);

    // Default (useGlossary off): no context at all, even with session terms and a prompt.
    cfg.asr.soniox = { ...cfg.asr.soniox, useGlossary: false };
    expect(defaultConfig().asr.soniox.useGlossary).toBe(false);
    const plain = await createAsrEngine(cfg, { terms: ["project"] });
    await plain.transcribe(Buffer.alloc(44), { prompt: "Cuộc họp về project" });
    expect(created).toEqual({ model: "stt-async-v6", file_id: "f1", language_hints: ["vi", "en"] });

    // Config general/terms: sent even with useGlossary off (lab A/B), glossary terms still not.
    cfg.asr.soniox = {
      ...cfg.asr.soniox,
      general: [
        { key: "domain", value: "vận hành" },
        { key: " ", value: "x" },
      ],
      terms: ["SkyTalk"],
    };
    const ctx = await createAsrEngine(cfg, { terms: ["project"] });
    await ctx.transcribe(Buffer.alloc(44), { prompt: "Cuộc họp về project" });
    expect(created.context).toEqual({ general: [{ key: "domain", value: "vận hành" }], terms: ["SkyTalk"] });
  });

  it("sonioxContext: config terms first, glossary after, de-duplicated; nothing → undefined", async () => {
    const { sonioxContext } = await import("../../src/adapters/asr/soniox/soniox.js");
    expect(sonioxContext({})).toBeUndefined();
    expect(sonioxContext({ general: [], extraTerms: [" "], text: " " })).toBeUndefined();
    expect(sonioxContext({ extraTerms: ["SkyTalk", "SLA"], glossaryTerms: ["SLA", "go live"], text: "Họp" })).toEqual({
      terms: ["SkyTalk", "SLA", "go live"],
      text: "Họp",
    });
  });

  it("fails fast without a key", async () => {
    const cfg = defaultConfig();
    cfg.asr.engine = "soniox";
    cfg.asr.soniox = { ...cfg.asr.soniox, apiKeyEnv: "NOT_SET_SONIOX_XYZ" };
    await expect((await createAsrEngine(cfg)).start()).rejects.toThrow(/NOT_SET_SONIOX_XYZ/);
  });
});

describe("describeAsr (what the app and logs call the engine)", () => {
  it("local whisper vs cloud engines", async () => {
    const { describeAsr } = await import("../../src/adapters/asr/engine.js");
    const cfg = defaultConfig();
    expect(describeAsr(cfg)).toEqual({ engine: "whisper-local", cloud: false, name: "Whisper large-v3" });
    cfg.asr.engine = "soniox";
    expect(describeAsr(cfg)).toEqual({ engine: "soniox", cloud: true, name: "Soniox" });
    cfg.asr.engine = "openai-compatible";
    cfg.asr.cloud.baseUrl = "https://api.example.com/v1";
    expect(describeAsr(cfg)).toMatchObject({ cloud: true, name: "example.com" });
    cfg.asr.cloud.baseUrl = "http://localhost:8000/v1";
    expect(describeAsr(cfg)).toMatchObject({ cloud: false, name: "localhost:8000" });
  });
});
