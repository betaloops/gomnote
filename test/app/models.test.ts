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
import { ModelManager, neededModels, retryableDownloadError, type ModelsDeps, type Wanted } from "../../src/app/models.js";
import { HttpError } from "../../src/core/errors.js";
import type { DownloadOptions } from "../../src/adapters/download.js";
import { findModel } from "../../src/adapters/models/registry.js";
import type { ModelsView } from "../../src/electron/ipc/views.js";

let tmp = "";
let cfg: Config;
let pushed: ModelsView[];
let settingsChanged: number;
/** Fake downloads: each pull waits until the test settles it. */
let pulls: { id: string; o: DownloadOptions; done: () => void; fail: (e: Error) => void }[];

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

  it("choosing writes config.json and applies to the running config", () => {
    install("large-v3");
    install("large-v3-turbo");
    const m = manager();
    expect(() => m.select("llm", "large-v3-turbo")).toThrow(/kind/);
    const r = m.select("whisper", "large-v3-turbo");
    expect(r.ok).toBe(true);
    expect(cfg.asr.model).toBe("large-v3-turbo");
    expect(loadConfig(path.join(tmp, "config.json")).asr.model).toBe("large-v3-turbo");
    expect(item(r.models, "large-v3-turbo").selected).toBe(true);
    // The model chosen before is no longer protected.
    expect(m.remove("large-v3").ok).toBe(true);
  });

  describe("choosing a model that is not on this computer", () => {
    const setup = (extra: Partial<ModelsDeps> = {}) => {
      let wanted: Wanted = {};
      const used: string[] = [];
      const m = manager({
        needed: () => [cfg.asr.model],
        wanted: { read: () => wanted, write: (w) => (wanted = w) },
        use: (kind) => used.push(kind),
        ...extra,
      });
      return { m, used, wanted: () => wanted };
    };

    it("downloads it, keeps the one in use until then, and switches by itself", async () => {
      install("large-v3");
      const { m, used, wanted } = setup();
      const v = m.select("whisper", "large-v3-turbo").models;
      expect(v.wanted).toEqual({ whisper: "large-v3-turbo", llm: null });
      expect(item(v, "large-v3").selected).toBe(true);
      expect([wanted(), used]).toEqual([{ whisper: "large-v3-turbo" }, []]);
      pulls[0]!.done();
      await m.idle;
      expect(cfg.asr.model).toBe("large-v3-turbo");
      expect(loadConfig(path.join(tmp, "config.json")).asr.model).toBe("large-v3-turbo");
      expect([m.list().wanted.whisper, wanted(), used]).toEqual([null, {}, ["whisper"]]);
    });

    it("goes on after a restart; cancelled or replaced by another choice, it does not take over", async () => {
      install("large-v3");
      const { m, wanted } = setup();
      m.select("whisper", "large-v3-turbo");
      const again = setup({ wanted: { read: wanted, write: () => {} } }).m;
      expect(again.ensure().wanted.whisper).toBe("large-v3-turbo");
      expect(item(again.list(), "large-v3-turbo").state).toBe("downloading");
      again.cancel("large-v3-turbo");
      expect(again.list().wanted.whisper).toBeNull();

      m.select("whisper", "small"); // changed their mind: only that one is still downloaded
      await tick();
      expect(m.list().wanted.whisper).toBe("small");
      expect(item(m.list(), "large-v3-turbo").state).toBe("missing");
      m.forget("whisper"); // a cloud service was chosen
      await m.idle;
      expect([m.list().wanted.whisper, item(m.list(), "small").state, cfg.asr.model]).toEqual([null, "missing", "large-v3"]);
    });

    it("is the choice at once when what is chosen cannot run either; a connected cloud service can", async () => {
      const { m, used } = setup();
      m.ensure();
      expect(item(m.list(), "large-v3").state).toBe("downloading");
      m.select("whisper", "large-v3-turbo");
      await tick();
      expect([cfg.asr.model, used, m.list().wanted.whisper]).toEqual(["large-v3-turbo", ["whisper"], null]);
      expect(
        m
          .list()
          .items.filter((i) => i.state !== "missing")
          .map((i) => i.id),
      ).toEqual(["large-v3-turbo"]);
      const cloud = setup({ cloud: () => true }).m;
      expect(cloud.select("llm", "qwen3.5-9b").models.wanted.llm).toBe("qwen3.5-9b");
    });
  });
});

describe("automatic model downloads", () => {
  const LOCAL = ["silero-vad", "campplus", "large-v3", "qwen3.5-9b"];
  const SMALL = ["silero-vad", "campplus", "dtln-aec-1", "dtln-aec-2"];

  it("needs the small ones first, then whisper, then the local LLM; nothing an engine does not use", () => {
    expect(neededModels(cfg, { localLlm: true })).toEqual([...SMALL, "large-v3", "qwen3.5-9b"]);
    expect(neededModels(cfg, { localLlm: false })).toEqual([...SMALL, "large-v3"]);
    cfg.asr.engine = "soniox";
    expect(neededModels(cfg, { localLlm: false })).toEqual(SMALL);
    cfg.asr.engine = "whisper-local";
    cfg.asr.model = "/somewhere/custom.bin"; // a custom model is not downloadable
    expect(neededModels(cfg, { localLlm: false })).toEqual(SMALL);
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

  describe("put off in the onboarding", () => {
    let held: string[];
    let later: boolean;
    const asked = () =>
      manager({
        needed: () => LOCAL,
        held: { read: () => held, write: (ids) => (held = ids) },
        later: { read: () => later, write: (on) => (later = on) },
      });
    const bytes = (ids: string[]) => ids.reduce((n, id) => n + findModel(id)!.bytes, 0);
    beforeEach(() => {
      held = [];
      later = false;
    });

    it("downloads only the small ones, unseen, also on the next launch, until Download on the home page", async () => {
      const m = asked();
      m.postpone({ localLlm: true });
      expect(m.laterBytes()).toBe(bytes(LOCAL.slice(2)));
      expect(m.pendingNeeded()).toEqual(["Silero VAD", "CAM++ (speaker voices)"]);
      expect([m.summary(), m.downloadingLarge()]).toEqual([null, false]);
      m.postpone({ localLlm: true }); // back a step, and "Later" again
      expect(later).toBe(true);
      pulls[0]!.done();
      await tick();
      pulls[1]!.done();
      await m.idle;
      expect(pulls.map((p) => p.id)).toEqual(["silero-vad", "campplus"]);
      expect(
        asked()
          .ensure()
          .items.filter((i) => i.state === "downloading" || i.state === "queued"),
      ).toEqual([]);
      expect(later).toBe(true);
      m.accept();
      expect(pulls.map((p) => p.id)).toEqual(["silero-vad", "campplus", "large-v3"]);
      expect(m.pendingNeeded()).toHaveLength(2);
      expect(later).toBe(false);
      expect(m.laterBytes()).toBe(0);
    });

    it("without the local LLM: offers and downloads only the rest", () => {
      const m = asked();
      m.postpone({ localLlm: false });
      expect(m.laterBytes()).toBe(bytes(["large-v3"]));
      m.accept();
      expect(m.pendingNeeded()).not.toContain("Qwen3.5 9B");
      expect(m.pendingNeeded()).toHaveLength(3);
      // Changed their mind: everything on this computer.
      m.begin({ localLlm: true });
      expect(m.pendingNeeded()).toContain("Qwen3.5 9B");
      expect(held).toEqual([]);
    });

    it("one model downloaded from Settings brings what every meeting needs", () => {
      const m = asked();
      m.postpone({ localLlm: true });
      m.download("large-v3");
      expect(later).toBe(false);
      expect(m.pendingNeeded()).toEqual(["Silero VAD", "CAM++ (speaker voices)", "Whisper Large v3"]);
    });

    it("a small one that failed is shown, and Download brings only that one", async () => {
      const m = asked();
      m.postpone({ localLlm: true });
      pulls[0]!.fail(new Error("damaged"));
      await tick();
      pulls[1]!.done();
      await m.idle;
      expect(m.summary()).toMatchObject({ state: "failed", current: "Silero VAD" });
      m.download("silero-vad");
      expect(m.pendingNeeded()).toEqual(["Silero VAD"]);
      expect(later).toBe(true);
    });

    it("does not stop downloads already running, nor bring back a model the user stopped", () => {
      const m = asked();
      m.ensure();
      m.postpone({ localLlm: true });
      expect(later).toBe(false);
      expect(m.pendingNeeded()).toHaveLength(4);
      for (const id of LOCAL.slice(0, 3)) install(id);
      held = ["qwen3.5-9b"];
      const settled = asked();
      expect(settled.settled()).toBe(true);
      settled.postpone({ localLlm: true });
      expect(later).toBe(false);
      expect(held).toEqual(["qwen3.5-9b"]);
    });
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
