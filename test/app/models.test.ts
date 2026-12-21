/**
 * Cài đặt → Models (src/app/models.ts): downloads in line with progress pushed, cancel, delete rules
 * (chosen, running, required), choosing a model writes config.json. The automatic downloads: what the
 * setup needs and in which order, models the user cancelled, waiting while recording, retrying after a
 * lost network, the overall progress.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { defaultConfig, loadConfig, type Config } from "../../src/core/config.js";
import { ModelManager, neededModels, retryableDownloadError, type ModelsDeps } from "../../src/app/models.js";
import { HttpError } from "../../src/core/errors.js";
import { findModel, type PullOptions } from "../../src/adapters/models/registry.js";
import type { ModelsView } from "../../src/electron/ipc/views.js";

let tmp = "";
let cfg: Config;
let pushed: ModelsView[];
let settingsChanged: number;
/** Fake downloads: each pull waits until the test settles it. */
let pulls: { id: string; o: PullOptions; done: () => void; fail: (e: Error) => void }[];

const file = (id: string) => path.join(cfg.paths.modelsDir, findModel(id)!.file);
const install = (id: string) => {
  fs.mkdirSync(cfg.paths.modelsDir, { recursive: true });
  fs.writeFileSync(file(id), "x");
};
const item = (v: ModelsView, id: string) => v.items.find((i) => i.id === id)!;

function manager(extra: Partial<ModelsDeps> = {}): ModelManager {
  return new ModelManager({
    ...extra,
    cfg,
    configFile: path.join(tmp, "config.json"),
    changed: (v) => pushed.push(v),
    settingsChanged: () => settingsChanged++,
    freeBytes: () => 1e12,
    pull: (id, _dir, o = {}) =>
      new Promise<string>((resolve, reject) => {
        const p = {
          id,
          o,
          done: () => {
            install(id);
            resolve(file(id));
          },
          fail: reject,
        };
        o.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        pulls.push(p);
      }),
  });
}

const tick = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hn-models-"));
  cfg = defaultConfig();
  cfg.paths.modelsDir = path.join(tmp, "models");
  cfg.paths.runDir = path.join(tmp, "run");
  pushed = [];
  settingsChanged = 0;
  pulls = [];
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe("ModelManager", () => {
  it("lists every registry model with its name, state and the chosen ones", () => {
    install("large-v3");
    const v = manager().list();
    expect(item(v, "large-v3")).toMatchObject({ name: "Whisper Large v3", state: "installed", selected: true, recommended: true });
    expect(item(v, "qwen3.5-9b")).toMatchObject({ state: "missing", selected: true });
    expect(v.items.every((x) => !x.legacy)).toBe(true);
    expect(item(v, "silero-vad").required).toBe(true);
    expect(v.whisper).toEqual({ ref: "large-v3", name: "Whisper Large v3" });
  });

  it("downloads one at a time, the rest wait in line, progress is pushed", async () => {
    const m = manager();
    m.download("small");
    const v = m.download("large-v3-turbo");
    expect(item(v, "small").state).toBe("downloading");
    expect(item(v, "large-v3-turbo").state).toBe("queued");
    expect(pulls.map((p) => p.id)).toEqual(["small"]);
    pulls[0]!.o.onProgress?.(100, 1000);
    expect(item(m.list(), "small").progress).toEqual({ done: 100, total: findModel("small")!.bytes });
    pulls[0]!.done();
    await tick();
    expect(item(m.list(), "small").state).toBe("installed");
    expect(pulls.map((p) => p.id)).toEqual(["small", "large-v3-turbo"]);
    expect(settingsChanged).toBe(1);
    pulls[1]!.done();
    await m.idle;
    expect(item(pushed.at(-1)!, "large-v3-turbo").state).toBe("installed");
  });

  it("cancel stops the download without an error; a failure shows on the model", async () => {
    const m = manager();
    m.download("small");
    m.cancel("small");
    await m.idle;
    expect(item(m.list(), "small")).toMatchObject({ state: "missing", error: null });
    m.download("small");
    pulls[1]!.fail(new Error("Download failed: HTTP 404"));
    await m.idle;
    expect(item(m.list(), "small")).toMatchObject({ state: "missing", error: "Download failed: HTTP 404" });
    // A lost network is retried by itself; cancelling ends the waiting, without an error.
    m.download("small");
    pulls[2]!.fail(new Error("fetch failed"));
    await tick();
    expect(item(m.list(), "small").error).toMatch(/connection/);
    m.cancel("small");
    await m.idle;
    expect(item(m.list(), "small")).toMatchObject({ state: "missing", error: null, retryAt: null });
  });

  it("refuses to delete the chosen model, a required one, or one a job has loaded", () => {
    for (const id of ["large-v3", "silero-vad", "small"]) install(id);
    const m = manager();
    expect(m.remove("large-v3")).toMatchObject({ ok: false, error: expect.stringMatching(/Choose another model first/) });
    expect(m.remove("silero-vad")).toMatchObject({ ok: false, error: expect.stringMatching(/cannot be deleted/) });
    fs.mkdirSync(cfg.paths.runDir, { recursive: true });
    fs.writeFileSync(path.join(cfg.paths.runDir, "model.lock"), JSON.stringify({ pid: process.pid, model: "ggml-small.bin" }));
    expect(item(m.list(), "small").inUse).toBe(true);
    expect(m.remove("small")).toMatchObject({ ok: false, error: expect.stringMatching(/running right now/) });
    fs.rmSync(path.join(cfg.paths.runDir, "model.lock"));
    expect(m.remove("small").ok).toBe(true);
    expect(fs.existsSync(file("small"))).toBe(false);
  });

  it("deletes a stopped download's part too", () => {
    install("small");
    fs.writeFileSync(`${file("large-v3-turbo")}.part`, "xx");
    const m = manager();
    expect(item(m.list(), "large-v3-turbo").partial).toBe(2);
    expect(m.remove("large-v3-turbo").ok).toBe(true);
    expect(fs.existsSync(`${file("large-v3-turbo")}.part`)).toBe(false);
  });

  it("choosing writes config.json and applies to the running config; a missing model is refused", () => {
    install("large-v3");
    install("large-v3-turbo");
    const m = manager();
    expect(m.select("whisper", "small")).toMatchObject({ ok: false, error: expect.stringMatching(/Download Whisper Small first/) });
    expect(() => m.select("llm", "large-v3-turbo")).toThrow(/kind/);
    const r = m.select("whisper", "large-v3-turbo");
    expect(r.ok).toBe(true);
    expect(cfg.asr.model).toBe("large-v3-turbo");
    expect(loadConfig(path.join(tmp, "config.json")).asr.model).toBe("large-v3-turbo");
    expect(item(r.models, "large-v3-turbo").selected).toBe(true);
    // The model chosen before is no longer protected.
    expect(m.remove("large-v3").ok).toBe(true);
  });
});

describe("automatic model downloads", () => {
  const LOCAL = ["silero-vad", "campplus", "large-v3", "qwen3.5-9b"];

  it("needs the small ones first, then whisper, then the local LLM; nothing an engine does not use", () => {
    expect(neededModels(cfg, { localLlm: true })).toEqual(LOCAL);
    expect(neededModels(cfg, { localLlm: false })).toEqual(["silero-vad", "campplus", "large-v3"]);
    cfg.asr.engine = "soniox";
    expect(neededModels(cfg, { localLlm: false })).toEqual(["silero-vad", "campplus"]);
    cfg.asr.engine = "whisper-local";
    cfg.asr.model = "/somewhere/custom.bin"; // a custom model is not downloadable
    expect(neededModels(cfg, { localLlm: false })).toEqual(["silero-vad", "campplus"]);
  });

  it("ensure lines up what is missing, in order, and leaves alone what the user cancelled", async () => {
    install("campplus");
    let held: string[] = [];
    const m = manager({ needed: () => LOCAL, held: { read: () => held, write: (ids) => (held = ids) } });
    m.ensure();
    expect(pulls.map((p) => p.id)).toEqual(["silero-vad"]);
    expect(item(m.list(), "large-v3").state).toBe("queued");
    m.cancel("qwen3.5-9b");
    expect(held).toEqual(["qwen3.5-9b"]);
    m.ensure(); // e.g. next launch: the cancelled one stays out
    pulls[0]!.done();
    await tick();
    expect(pulls.map((p) => p.id)).toEqual(["silero-vad", "large-v3"]);
    pulls[1]!.done();
    await m.idle;
    expect(item(m.list(), "qwen3.5-9b").state).toBe("missing");
    expect(m.summary()).toBeNull();
    // Download pressed: no longer held.
    m.download("qwen3.5-9b");
    expect(held).toEqual([]);
  });

  it("pauses while recording (the part stays, no error) and resumes the same model first", async () => {
    const m = manager({ needed: () => LOCAL });
    m.ensure();
    pulls[0]!.done();
    await tick();
    expect(pulls.at(-1)!.id).toBe("campplus");
    m.pause("recording");
    await m.idle;
    expect(m.list().paused).toBe("recording");
    expect(item(m.list(), "campplus")).toMatchObject({ state: "queued", error: null });
    expect(m.summary()).toMatchObject({ state: "paused", current: "CAM++ (speaker voices)", left: 3 });
    expect(m.pendingNeeded()).toEqual(["CAM++ (speaker voices)", "Whisper Large v3", "Qwen3.5 9B"]);
    m.resume();
    expect(pulls.at(-1)!.id).toBe("campplus");
    expect(pulls).toHaveLength(3);
  });

  it("retries a lost network by itself, and shows a failure that needs the user", async () => {
    const m = manager({ needed: () => ["small", "large-v3-turbo"], retryMs: [5] });
    m.ensure();
    pulls[0]!.fail(Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND" } }));
    await tick();
    expect(m.summary()).toMatchObject({ state: "retrying", current: "Whisper Small" });
    expect(item(m.list(), "small")).toMatchObject({ state: "queued", error: expect.stringMatching(/Trying again/) });
    await new Promise((r) => setTimeout(r, 20));
    expect(pulls.map((p) => p.id)).toEqual(["small", "small"]);
    pulls[1]!.done();
    await tick();
    expect(item(m.list(), "small")).toMatchObject({ state: "installed", error: null, retryAt: null });
    pulls[2]!.fail(new Error("Not enough disk space for Whisper Large v3 Turbo"));
    await m.idle;
    expect(m.summary()).toMatchObject({ state: "failed", current: "Whisper Large v3 Turbo", error: expect.stringMatching(/disk/) });
    expect(m.pendingNeeded()).toEqual([]); // the notes do not wait for a model that is not coming
    m.ensure(); // "Try again"
    expect(pulls.at(-1)!.id).toBe("large-v3-turbo");
  });

  it("overall progress and time left from the recent speed", async () => {
    let now = 0;
    const m = manager({ needed: () => ["small", "large-v3-turbo"], now: () => now });
    m.ensure();
    const total = findModel("small")!.bytes + findModel("large-v3-turbo")!.bytes;
    expect(m.summary()).toMatchObject({ state: "downloading", done: 0, total, pct: 0, etaSec: null, left: 2 });
    pulls[0]!.o.onProgress?.(0, 0);
    now = 10_000;
    pulls[0]!.o.onProgress?.(100e6, 0); // 10 MB/s
    const s = m.summary()!;
    expect(s.done).toBe(100e6);
    expect(s.etaSec).toBe(Math.round((total - 100e6) / 10e6));
  });

  it("knows which errors are worth retrying", () => {
    expect(retryableDownloadError(new HttpError(503, "x"))).toBe(true);
    expect(retryableDownloadError(new HttpError(429, "x"))).toBe(true);
    expect(retryableDownloadError(new HttpError(404, "x"))).toBe(false);
    expect(retryableDownloadError(Object.assign(new Error("read"), { code: "ECONNRESET" }))).toBe(true);
    expect(retryableDownloadError(new TypeError("terminated"))).toBe(true);
    expect(retryableDownloadError(new Error("Whisper Small: the downloaded file is damaged (SHA-256 mismatch). Try again."))).toBe(false);
  });
});
