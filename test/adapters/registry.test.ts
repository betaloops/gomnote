import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MODELS, modelDtw, modelLabel, pullModel, resolveModelPath } from "../../src/adapters/models/registry.js";

let tmp = "";
afterEach(() => tmp && fs.rmSync(tmp, { recursive: true, force: true }));

describe("custom whisper model (fine-tune) via license manifest", () => {
  it("resolves, takes its DTW preset and label from the manifest", () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hn-reg-"));
    const f = path.join(tmp, "ggml-phowhisper-large.bin");
    fs.writeFileSync(f, "x");
    expect(() => resolveModelPath(f, tmp)).toThrow(/license manifest/);
    fs.writeFileSync(`${f}.license.json`, JSON.stringify({ license: "BSD-3-Clause", source: "VinAI", dtw: "large.v2" }));
    expect(resolveModelPath(f, tmp)).toBe(f);
    expect(modelDtw(f)).toBe("large.v2");
    expect(modelLabel(f)).toBe("phowhisper-large");
    fs.writeFileSync(`${f}.license.json`, JSON.stringify({ license: "CC-BY-NC-4.0" }));
    expect(() => resolveModelPath(f, tmp)).toThrow(/whitelist/);
  });
  it("registry models keep their own preset", () => {
    expect(modelDtw("large-v3")).toBe("large.v3");
    expect(modelLabel("large-v3")).toBe("large-v3");
  });
});

describe("pullModel: progress, resume, verify", () => {
  const body = Buffer.from("0123456789".repeat(1000)); // 10 kB
  const entry = {
    id: "test-tiny",
    name: "Test Tiny",
    kind: "vad" as const,
    file: "tiny.bin",
    url: "https://example.invalid/tiny.bin",
    sha256: crypto.createHash("sha256").update(body).digest("hex"),
    bytes: body.length,
    license: "MIT",
    source: "test",
  };
  beforeEach(() => {
    MODELS.push(entry);
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hn-pull-"));
  });
  afterEach(() => {
    MODELS.splice(MODELS.indexOf(entry), 1);
  });
  const quiet = () => {};
  const big = () => 1e12;
  /** Fake server: honours Range unless told not to; records the Range header it saw. */
  const server = (o: { range?: boolean; data?: Buffer } = {}) => {
    const seen: (string | null)[] = [];
    const fetch = (async (_url: string, init?: RequestInit) => {
      const range = new Headers(init?.headers).get("range");
      seen.push(range);
      const data = o.data ?? body;
      const from = range && o.range !== false ? Number(/bytes=(\d+)-/.exec(range)![1]) : 0;
      return new Response(data.subarray(from), { status: from ? 206 : 200 });
    }) as typeof globalThis.fetch;
    return { fetch, seen };
  };

  it("downloads, reports progress up to the size, and leaves only the verified file", async () => {
    const s = server();
    const seen: number[] = [];
    const p = await pullModel("test-tiny", tmp, { log: quiet, fetch: s.fetch, freeBytes: big, onProgress: (d) => seen.push(d) });
    expect(fs.readFileSync(p)).toEqual(body);
    expect(fs.existsSync(`${p}.part`)).toBe(false);
    expect(seen.at(-1)).toBe(body.length);
    expect(s.seen).toEqual([null]);
  });

  it("resumes a part with a Range request", async () => {
    fs.writeFileSync(path.join(tmp, "tiny.bin.part"), body.subarray(0, 4000));
    const s = server();
    const p = await pullModel("test-tiny", tmp, { log: quiet, fetch: s.fetch, freeBytes: big });
    expect(s.seen).toEqual(["bytes=4000-"]);
    expect(fs.readFileSync(p)).toEqual(body);
  });

  it("starts over when the server ignores Range", async () => {
    fs.writeFileSync(path.join(tmp, "tiny.bin.part"), body.subarray(0, 4000));
    const p = await pullModel("test-tiny", tmp, { log: quiet, fetch: server({ range: false }).fetch, freeBytes: big });
    expect(fs.readFileSync(p)).toEqual(body);
  });

  it("refuses a damaged file and drops the part", async () => {
    const bad = Buffer.from(body);
    bad[10] = 0;
    await expect(pullModel("test-tiny", tmp, { log: quiet, fetch: server({ data: bad }).fetch, freeBytes: big })).rejects.toThrow(
      /SHA-256/,
    );
    expect(fs.readdirSync(tmp)).toEqual([]);
  });

  it("refuses when the disk is too full", async () => {
    await expect(pullModel("test-tiny", tmp, { log: quiet, fetch: server().fetch, freeBytes: () => 1000 })).rejects.toThrow(/disk space/);
  });

  it("keeps the part when aborted, so the next pull resumes", async () => {
    const ctrl = new AbortController();
    const fetch = (async () => {
      let sent = false;
      const stream = new ReadableStream<Uint8Array>({
        pull(c) {
          if (!sent) {
            sent = true;
            c.enqueue(body.subarray(0, 3000));
            setTimeout(() => ctrl.abort(), 10);
          }
          // then hang until aborted
          return new Promise(() => {});
        },
      });
      return new Response(stream, { status: 200 });
    }) as unknown as typeof globalThis.fetch;
    await expect(pullModel("test-tiny", tmp, { log: quiet, fetch, freeBytes: big, signal: ctrl.signal })).rejects.toThrow();
    expect(fs.statSync(path.join(tmp, "tiny.bin.part")).size).toBe(3000);
    const s = server();
    await pullModel("test-tiny", tmp, { log: quiet, fetch: s.fetch, freeBytes: big });
    expect(s.seen).toEqual(["bytes=3000-"]);
  });
});
