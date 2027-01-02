/**
 * The use cases of src/app/ (and the tray template of src/electron/main/), without Electron: each takes its
 * dependencies (store, child processes, windows, file locations) from the caller.
 */
import { fork } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { APP } from "../../src/core/app.js";
import { defaultConfig } from "../../src/core/config.js";
import type { DetectEvent } from "../../src/domain/meeting-detect/detector.js";
import type { MicWatchHandlers } from "../../src/adapters/meeting-detect/watch.js";
import type { RecorderSource } from "../../src/core/recorder.js";
import { readSession } from "../../src/adapters/storage/sessions.js";
import type { AppState } from "../../src/electron/ipc/views.js";
import type { ProcessingRun } from "../../src/core/data.js";
import { AiSettingsService } from "../../src/app/ai-settings.js";
import { CliRunner, type CliProcess } from "../../src/app/cli-runner.js";
import { MeetingDetectController, type Watch } from "../../src/app/meeting-detect.js";
import { LiveWorker, type WorkerProcess } from "../../src/app/live.js";
import { clock, trayMenuTemplate, trayTitle } from "../../src/electron/main/menus.js";
import { BOUNDS_V, cornerBounds, PrefsFile, windowBounds } from "../../src/app/prefs.js";
import { ProcessingQueue } from "../../src/app/queue.js";
import { RecordingController } from "../../src/app/recording.js";
import { Store } from "../../src/app/store.js";
import type { Prompt } from "../../src/domain/meeting-detect/prompt.js";

const initial = (): AppState => ({
  appName: "X",
  appVersion: "1.0.0",
  system: "",
  recording: null,
  stopped: null,
  busy: null,
  processing: null,
  queue: [],
  llm: { kind: "none", label: "" },
  asr: { cloud: false, name: "" },
  ownModels: { text: {}, speech: {} },
  settingsRev: 0,
  lastError: null,
  profileName: "",
  profileAbout: "",
  language: "en",
  folders: [],
  templates: [],
  meetingDetect: { enabled: true, error: null, webError: null, holding: [], web: true, webPermission: true },
  onboarding: false,
  download: null,
  modelsLater: 0,
  queueWait: null,
  termsPending: 0,
  update: null,
  general: { login: null, update: null, icons: null },
  account: null,
  features: null,
  sync: null,
});

/** A store that counts pushes. */
const counted = () => {
  const store = new Store(initial());
  const pushes: AppState[] = [];
  store.subscribe((s) => pushes.push(structuredClone(s)));
  return { store, pushes };
};

let tmp: string;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "main-ctl-"));
});
afterEach(() => {
  vi.useRealTimers();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("Store", () => {
  it("tells every subscriber, until unsubscribed", () => {
    const s = new Store(initial());
    let a = 0;
    let b = 0;
    const off = s.subscribe(() => a++);
    s.subscribe(() => b++);
    s.changed();
    off();
    s.changed();
    expect([a, b]).toEqual([1, 2]);
  });
});

describe("prefs (app-state.json) and window bounds", () => {
  it("merges writes, and dev runs never write", () => {
    const f = path.join(tmp, "sub", "app-state.json");
    const p = new PrefsFile(f, false);
    expect(p.read()).toEqual({});
    p.write({ onboarding: "pending" });
    p.write({ systemAudioAsked: true });
    expect(p.read()).toEqual({ onboarding: "pending", systemAudioAsked: true });
    new PrefsFile(f, true).write({ onboarding: "done" });
    expect(p.read().onboarding).toBe("pending");
  });

  const screens = { workAreaOf: () => ({ x: 0, y: 25, width: 1440, height: 875 }), primary: { x: 0, y: 25, width: 1440, height: 875 } };
  it("restores saved bounds still on a screen, clipped to it", () => {
    const bounds = { x: 100, y: 100, width: 2000, height: 700 };
    expect(windowBounds({ bounds, boundsV: BOUNDS_V }, screens)).toEqual({ x: 100, y: 100, width: 1440, height: 700 });
  });
  it("drops bounds off screen, from an older layout, or in dev runs", () => {
    const def = { width: 956, height: 683 }; // 78% of 875, ×1.4
    expect(windowBounds({ bounds: { x: 5000, y: 100, width: 900, height: 600 }, boundsV: BOUNDS_V }, screens)).toEqual(def);
    expect(windowBounds({ bounds: { x: 100, y: 100, width: 900, height: 600 }, boundsV: 1 }, screens)).toEqual(def);
    expect(windowBounds({ bounds: { x: 100, y: 100, width: 900, height: 600 }, boundsV: BOUNDS_V }, screens, false)).toEqual(def);
  });
  it("signing in: small at the top right of that screen, never larger than it", () => {
    expect(cornerBounds({ x: -1440, y: 25, width: 1440, height: 875 })).toEqual({ x: -356, y: 41, width: 340, height: 480 });
    expect(cornerBounds({ x: 0, y: 0, width: 300, height: 400 })).toEqual({ x: 0, y: 0, width: 300, height: 400 });
  });
});

describe("tray", () => {
  it("shows the recording timer, processing; the mark only without an icon image", () => {
    const s = initial();
    expect(trayTitle(s, true).title).toBe("");
    expect(trayTitle(s, false).title).toBe(" ◎");
    s.processing = { id: "m", stage: "", phase: null, steps: [] };
    expect(trayTitle(s, true)).toMatchObject({ title: " …" });
    expect(trayTitle(s, true).tooltip).toMatch(/processing/);
    s.recording = { id: "m", startedAt: 0, warnings: [], live: { mode: "off" } };
    expect(trayTitle(s, true, 65_000).title).toBe(" ● 01:05");
    expect(trayTitle(s, true, 3_725_000).title).toBe(" ● 1:02:05");
    expect(clock(59_999)).toBe("00:59");
  });

  it("offers stop while recording, start otherwise (not while busy)", () => {
    const noop = () => {};
    const a = {
      show: noop,
      newRecording: noop,
      stop: noop,
      continueRecording: noop,
      createNotes: noop,
      quit: noop,
      settings: noop,
      models: noop,
      welcome: noop,
      openNotes: noop,
      openRecordings: noop,
      update: noop,
    };
    const s = initial();
    s.busy = "starting";
    const idle = trayMenuTemplate(s, a);
    expect(idle[2]).toMatchObject({ label: "Start recording", enabled: false });
    s.busy = null;
    // The meeting just stopped: go on with it, or make its notes; a new one can be started too.
    s.stopped = "m";
    expect(
      trayMenuTemplate(s, a)
        .slice(2, 5)
        .map((x) => x.label),
    ).toEqual(["Continue recording", "Create notes", "Start recording"]);
    s.recording = { id: "m", startedAt: 0, warnings: [], live: { mode: "off" } };
    const rec = trayMenuTemplate(s, a);
    expect(rec[2]).toMatchObject({ label: "Stop recording", enabled: true });
    expect(rec.some((x) => x.label === "Create notes")).toBe(false);
    // Model downloads: one line under "Open", opening Cài đặt → Models.
    s.download = {
      state: "paused",
      done: 1,
      total: 10,
      pct: 10,
      current: "Whisper Large v3",
      left: 2,
      etaSec: null,
      retryAt: null,
      error: null,
    };
    const dl = trayMenuTemplate(s, a);
    expect(dl[1]).toMatchObject({ label: "Model download paused while recording", click: noop });
    expect(dl[3]).toMatchObject({ label: "Stop recording" });
    // A newer version: one line after the downloads, opening its page.
    s.update = { version: "0.2.0", notes: "", ready: false, restartAt: null };
    const up = trayMenuTemplate(s, a);
    expect(up[2]).toMatchObject({ label: "New version 0.2.0 available…", click: noop });
    // Already downloaded: restarts into it, but not during a recording or while notes are made.
    s.update.ready = true;
    expect(s.recording).toBeTruthy();
    expect(trayMenuTemplate(s, a)[2]).toMatchObject({ label: "Restart to update to 0.2.0", enabled: false });
    s.recording = null;
    s.processing = null;
    s.queue = [];
    expect(trayMenuTemplate(s, a)[2]).toMatchObject({ label: "Restart to update to 0.2.0", enabled: true, click: noop });
  });
});

describe("ProcessingQueue", () => {
  it("runs one meeting at a time, in order, with stages and results", async () => {
    const { store, pushes } = counted();
    const order: string[] = [];
    const done: [string, boolean][] = [];
    let running = 0;
    let maxRunning = 0;
    const runs: [string, ProcessingRun][] = [];
    const q = new ProcessingQueue({
      store,
      run: async (id, o) => {
        running++;
        maxRunning = Math.max(maxRunning, running);
        order.push(`${id}${o.mode === "fresh" ? "*" : o.mode === "summary" ? "~" : ""}`);
        o.event({ t: "asr", cloud: true, name: `asr ${id}` });
        o.event({ t: "transcribe", track: "me", done: 1, total: 2 });
        await new Promise((r) => setTimeout(r, 5));
        running--;
        return id === "b" ? 1 : 0;
      },
      saveRun: (id, run) => runs.push([id, run]),
      mayRun: () => true,
      done: (id, ok) => done.push([id, ok]),
      meetingsChanged: () => {},
      stopping: () => false,
    });
    q.enqueue("a");
    q.enqueue("b", { mode: "fresh" });
    q.enqueue("b"); // already waiting
    q.enqueue("c", { mode: "summary" });
    await q.whenIdle();
    expect(order).toEqual(["a", "b*", "c~"]);
    expect(maxRunning).toBe(1);
    expect(done).toEqual([
      ["a", true],
      ["b", false],
      ["c", true],
    ]);
    expect(pushes.some((s) => s.processing?.stage === "Connecting to asr a…")).toBe(true);
    expect(runs.map(([id, r]) => [id, r.mode, r.ok, r.steps.map((x) => `${x.key}:${x.state}`).join()])).toEqual([
      ["a", "normal", true, "asr:done,transcribe-me:done"],
      ["b", "fresh", false, "asr:done,transcribe-me:failed"],
      ["c", "summary", true, "asr:done,transcribe-me:done"],
    ]);
    expect(store.state).toMatchObject({ queue: [], processing: null });
  });

  it("waits while whisper belongs to the recording, and drops meetings moved to the Trash", async () => {
    const { store } = counted();
    let may = false;
    const ran: string[] = [];
    const q = new ProcessingQueue({
      store,
      run: async (id) => {
        ran.push(id);
        return 0;
      },
      mayRun: () => may,
      done: () => {},
      meetingsChanged: () => {},
      stopping: () => false,
      waitMs: 5,
    });
    q.enqueue("a");
    q.enqueue("b");
    await new Promise((r) => setTimeout(r, 20));
    expect(ran).toEqual([]);
    q.remove("a");
    may = true;
    await q.whenIdle();
    expect(ran).toEqual(["b"]);
  });

  it("waits for a model the note needs that is still downloading, and says so", async () => {
    const { store } = counted();
    let wait: string | null = "waiting for Qwen3.5 9B to download";
    const ran: string[] = [];
    const q = new ProcessingQueue({
      store,
      run: async (id) => {
        ran.push(id);
        return 0;
      },
      mayRun: () => true,
      waitFor: () => wait,
      done: () => {},
      meetingsChanged: () => {},
      stopping: () => false,
      waitMs: 5,
    });
    q.enqueue("a");
    await new Promise((r) => setTimeout(r, 20));
    expect(ran).toEqual([]);
    expect(store.state.queueWait).toBe("waiting for Qwen3.5 9B to download");
    wait = null;
    await q.whenIdle();
    expect(ran).toEqual(["a"]);
    expect(store.state.queueWait).toBeNull();
  });

  it("a runner that throws counts as a failed note, the queue goes on", async () => {
    const { store } = counted();
    const done: [string, boolean][] = [];
    const q = new ProcessingQueue({
      store,
      run: async (id) => {
        if (id === "a") throw new Error("spawn");
        return 0;
      },
      mayRun: () => true,
      done: (id, ok) => done.push([id, ok]),
      meetingsChanged: () => {},
      stopping: () => false,
    });
    q.enqueue("a");
    q.enqueue("b");
    await q.whenIdle();
    expect(done).toEqual([
      ["a", false],
      ["b", true],
    ]);
  });
});

class FakeProc implements WorkerProcess {
  asked: string[] = [];
  exit!: () => void;
  readonly exited = new Promise<void>((r) => {
    this.exit = r;
  });
  /** `deaf`: does not end when asked to. */
  constructor(private readonly deaf = false) {}
  stop(): void {
    this.asked.push("stop");
    if (!this.deaf) setTimeout(() => this.exit(), 1);
  }
  kill(): void {
    this.asked.push("kill");
    this.exit();
  }
}

const recordingState = (): AppState["recording"] => ({ id: "m", startedAt: 0, warnings: [], live: { mode: "off" } });

describe("LiveWorker", () => {
  const make = (enabled = true, missingModels = false, deaf = false) => {
    const { store, pushes } = counted();
    store.state.recording = recordingState();
    const sent: unknown[] = [];
    const procs: FakeProc[] = [];
    const w = new LiveWorker({
      store,
      enabled: () => enabled,
      missingModels: () => missingModels,
      spawn: (_dir, _part, h) => {
        const p = new FakeProc(deaf);
        procs.push(p);
        void p.exited.then(() => h.onExit(p));
        return p;
      },
      sendSegments: (s) => sent.push(["live", s]),
      sendPartial: (p) => sent.push(["partial", p]),
      earlier: (dir) => [{ id: dir, track: "them", start: 0, end: 1, text: "trước" } as never],
      log: () => {},
      killAfterMs: 20,
    });
    return { w, store, pushes, sent, procs };
  };

  it("off in config: says so, spawns nothing", () => {
    const { w, store, procs } = make(false);
    w.start("/d", 1);
    expect(procs).toEqual([]);
    expect(store.state.recording!.live).toEqual({ mode: "off", reason: "live.enabled=false" });
  });

  it("speech recognition not downloaded yet: no worker, the window says the transcript comes later", () => {
    const { w, store, procs } = make(true, true);
    w.start("/d", 1);
    expect(procs).toEqual([]);
    expect(store.state.recording!.live).toEqual({ mode: "off", reason: "models" });
  });

  it("keeps segments and tentative text for the window, and the worker's status", () => {
    const { w, store, pushes, sent } = make();
    w.start("/d", 1);
    const seg = { id: "1", track: "them", start: 0, end: 1, text: "chào" } as never;
    w.onEvent({ t: "segments", segments: [seg], latencyMs: 900 });
    w.onEvent({ t: "partial", track: "me", start: 2, text: "đang" });
    const pushesBeforeEmpty = pushes.length;
    w.onEvent({ t: "partial", track: "me", start: 2, text: "" });
    expect(pushes.length).toBe(pushesBeforeEmpty); // partials go straight to the window
    w.onEvent({ t: "state", mode: "realtime", asr: { cloud: true, name: "Soniox" } } as never);
    expect(w.segments).toEqual([seg]);
    expect(w.partials).toEqual({});
    expect(store.state.recording!.live).toEqual({
      mode: "realtime",
      reason: undefined,
      latencyMs: 900,
      recoversAt: undefined,
      asr: { cloud: true, name: "Soniox" },
    });
    expect(sent.map((x) => (x as unknown[])[0])).toEqual(["live", "partial", "partial"]);
  });

  it("a continued meeting: its transcript so far, then what is said from here on", () => {
    const { w } = make();
    w.load("/d");
    w.start("/d", 1);
    w.onEvent({ t: "segments", segments: [{ id: "2", track: "me", start: 5, end: 6, text: "sau" } as never], latencyMs: 1 });
    expect(w.segments.map((s) => s.text)).toEqual(["trước", "sau"]);
  });

  it("a worker that dies shows as off; stop asks it to end and waits", async () => {
    const { w, store, procs } = make();
    w.start("/d", 1);
    procs[0]!.exit();
    await procs[0]!.exited;
    await Promise.resolve();
    expect(store.state.recording!.live).toEqual({ mode: "off", reason: "worker exited" });
    w.start("/d", 2);
    store.state.recording!.live = { mode: "near-live" };
    await w.stop();
    expect(procs[1]!.asked).toEqual(["stop"]);
    // Its exit after stop is not "worker exited": it was asked to go.
    expect(store.state.recording!.live.mode).toBe("near-live");
  });

  it("a worker that does not end when asked is ended by force", async () => {
    const { w, procs } = make(true, false, true);
    w.start("/d", 1);
    await w.stop();
    expect(procs[0]!.asked).toEqual(["stop", "kill"]);
  });

  it("stop forgets the meeting's text: the next recording's window never gets it before start()", async () => {
    const { w } = make();
    w.start("/a", 0);
    w.onEvent({ t: "segments", segments: [{ id: "1", track: "them", start: 0, end: 1, text: "cũ" } as never], latencyMs: 1 });
    w.onEvent({ t: "partial", track: "me", start: 2, text: "đang" });
    await w.stop();
    expect(w.segments).toEqual([]);
    expect(w.partials).toEqual({});
  });
});

describe("RecordingController", () => {
  const source = (o: { fail?: boolean } = {}) => {
    const s = { label: "fake", started: 0, stopped: 0 } as RecorderSource & { started: number; stopped: number };
    s.start = async () => {
      s.started++;
      if (o.fail) throw new Error("no capture");
    };
    s.stop = async () => {
      s.stopped++;
    };
    return s;
  };

  const make = (src = source(), o: { free?: () => number; diskMs?: number } = {}) => {
    const { store } = counted();
    store.state.folders = [{ id: "f1", name: "Vận hành" }];
    const calls: string[] = [];
    const c = new RecordingController({
      store,
      live: { start: (_d, part) => calls.push(`live:${part}`), stop: async () => void calls.push("live:stop") },
      root: () => tmp,
      makeSource: () => src,
      askMic: async () => {},
      levels: () => {},
      meetingsChanged: () => {},
      started: () => calls.push("started"),
      stopped: () => calls.push("stopped"),
      cutShort: (id, message) => calls.push(`cut:${id}:${message}`),
      freeBytes: () => o.free?.() ?? 1e12,
      log: () => {},
      tickMs: 60_000,
      diskMs: o.diskMs ?? 60_000,
    });
    return { c, store, calls, src };
  };

  it("start → session on disk, state, live worker; stop → waits, nothing is made of it", async () => {
    const { c, store, calls, src } = make();
    const r = await c.start({ title: " Họp ", folder: "f1" });
    expect(r.ok).toBe(true);
    const dir = c.session!.dir;
    expect(readSession(dir)).toMatchObject({ title: "Họp", folder: "f1", terms: [], status: "recording" }); // terms come from what is said
    expect(store.state.recording).toMatchObject({ id: r.id });
    expect(store.state.busy).toBeNull();
    expect(await c.start()).toMatchObject({ ok: false });
    expect(await c.stop()).toBe(dir);
    expect(src).toMatchObject({ started: 1, stopped: 1 });
    expect(calls).toEqual(["started", "live:0", "live:stop", "stopped"]);
    expect(store.state).toMatchObject({ recording: null, stopped: r.id });
    expect(readSession(dir).status).toBe("stopped");
    expect(await c.stop()).toBeNull();
  });

  it("the window hears of the meeting before the devices are open, and that they are not open yet", async () => {
    const src = source();
    let open = () => {};
    src.start = () => new Promise<void>((r) => (open = r));
    const { c, store } = make(src);
    const seen: { id?: string; busy: AppState["busy"] }[] = [];
    store.subscribe((s) => seen.push({ id: s.recording?.id, busy: s.busy }));
    const started = c.start();
    await vi.waitFor(() => expect(seen.at(-1)).toEqual({ id: c.session?.id, busy: "starting" }));
    expect(seen.at(-1)!.id).toBeTruthy();
    expect(await c.stop()).toBeNull(); // not while it starts
    open();
    const { id } = await started;
    expect(seen.at(-1)).toEqual({ id, busy: null });
    await c.stop();
  });

  it("an unknown folder is dropped", async () => {
    const { c } = make();
    await c.start({ folder: "gone" });
    expect(readSession(c.session!.dir).folder).toBeUndefined();
    await c.stop();
  });

  it("continued after a stop: the same meeting, a new part, the clock where it was", async () => {
    const { c, store, calls } = make();
    const r = await c.start({ title: "Họp" });
    const dir = (await c.stop())!;
    const again = await c.start({ resumeDir: dir });
    expect(again).toEqual({ ok: true, id: r.id });
    expect(store.state.stopped).toBeNull();
    expect(calls).toContain("live:1");
    const { parts } = readSession(dir);
    expect(store.state.recording!.startedAt).toBe(parts[1]!.startEpochMs - c.session!.offsetMs);
    expect(c.session!.offsetMs).toBe(parts[0]!.endEpochMs! - parts[0]!.startEpochMs);
    await c.stop();
  });

  it("a stopped meeting that cannot be continued stays stopped", async () => {
    const { c, store } = make();
    const r = await c.start();
    const dir = (await c.stop())!;
    const { c: broken, store: other } = make(source({ fail: true }));
    expect(await broken.start({ resumeDir: dir })).toMatchObject({ ok: false });
    expect(readSession(dir).status).toBe("stopped");
    expect(readSession(dir).error).toBeUndefined();
    expect(other.state.stopped).toBe(r.id);
    expect(store.state.stopped).toBe(r.id);
  });

  it("a source that cannot start: session marked failed, error shown, nothing left running", async () => {
    const { c, store, calls } = make(source({ fail: true }));
    const r = await c.start();
    expect(r).toEqual({ ok: false, error: "no capture" });
    expect(store.state).toMatchObject({ recording: null, busy: null });
    expect(store.state.lastError).toMatch(/no capture/);
    expect(c.session).toBeNull();
    const [dir] = fs.readdirSync(tmp);
    expect(readSession(path.join(tmp, dir!))).toMatchObject({ status: "failed", error: "no capture" });
    expect(calls).toContain("live:stop");
  });

  describe("disk full", () => {
    afterEach(() => vi.restoreAllMocks());
    const MB = 1024 * 1024;
    const full = () => Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC" });
    const second = (c: RecordingController, s: number) => {
      for (const track of ["me", "them"] as const)
        c.onMessage({ t: "pcm", track, ms: s * 1000, n: 16000 }, new Float32Array(16000).fill(0.1));
    };

    it("does not start with almost no space, and says how much there is", async () => {
      const { c, store, src } = make(source(), { free: () => 100 * MB });
      expect(await c.start()).toMatchObject({ ok: false });
      expect(store.state.lastError).toMatch(/100 MB/);
      expect(store.state).toMatchObject({ recording: null, busy: null });
      expect(src.started).toBe(0);
      expect(fs.readdirSync(tmp)).toEqual([]);
    });

    it("warns while space is low, no longer once there is some, and stops before there is none", async () => {
      let free = 300 * MB;
      const { c, store, calls } = make(source(), { free: () => free, diskMs: 5 });
      const r = await c.start();
      const dir = c.session!.dir;
      expect(store.state.recording!.warnings).toEqual(["low-disk"]);
      free = 900 * MB;
      await vi.waitFor(() => expect(store.state.recording!.warnings).toEqual([]));
      free = 10 * MB;
      await vi.waitFor(() => expect(store.state).toMatchObject({ recording: null, busy: null, stopped: r.id }));
      expect(calls.at(-1)).toMatch(new RegExp(`^cut:${r.id}:The disk is full`));
      expect(readSession(dir)).toMatchObject({ status: "stopped", warnings: [] });
    });

    it("a write that fails stops the recording, keeps what was there, and the app records again", async () => {
      const { c, store, calls } = make();
      const r = await c.start();
      const dir = c.session!.dir;
      for (let s = 0; s < 3; s++) second(c, s);
      const write = vi.spyOn(fs, "writeSync").mockImplementation(() => {
        throw full();
      });
      second(c, 3);
      second(c, 4); // still coming in while it stops
      await vi.waitFor(() => expect(store.state).toMatchObject({ recording: null, busy: null, stopped: r.id }));
      expect(calls.filter((x) => x.startsWith("cut:"))).toEqual([expect.stringContaining("The disk is full")]);
      const { status, parts } = readSession(dir);
      expect(status).toBe("stopped");
      const sec = (parts[0]!.endEpochMs! - parts[0]!.startEpochMs) / 1000;
      expect(sec).toBeGreaterThan(1.9); // at most the last second is lost
      expect(sec).toBeLessThanOrEqual(3);
      write.mockRestore();
      expect(await c.start({ resumeDir: dir })).toEqual({ ok: true, id: r.id });
      expect(await c.stop()).toBe(dir);
    });

    it("session.json cannot be written at the end: not stuck, the user is told, and it is saved once there is room", async () => {
      const { c, store, calls } = make(source(), { diskMs: 5 });
      const r = await c.start();
      const dir = c.session!.dir;
      const write = vi.spyOn(fs, "writeFileSync").mockImplementation(() => {
        throw full();
      });
      await c.stop();
      expect(store.state).toMatchObject({ recording: null, busy: null });
      expect(calls.at(-1)).toMatch(/The disk is full/);
      expect(readSession(dir).status).toBe("recording");
      write.mockRestore();
      await vi.waitFor(() => expect(readSession(dir).status).toBe("stopped"));
      expect(await c.start({ resumeDir: dir })).toEqual({ ok: true, id: r.id });
      await c.stop();
    });
  });
});

describe("MeetingDetectController", () => {
  const make = (o: { quiet?: boolean } = {}) => {
    const { store } = counted();
    const shown: (Prompt | null)[] = [];
    const calls: string[] = [];
    const watches: { h: MicWatchHandlers; stopped: boolean; holding: { app: string; since: number; confirmed: boolean }[] }[] = [];
    const cfg = defaultConfig();
    const tabs: Record<string, { ok: true; urls: string[] } | { ok: false; denied: boolean; error: string }> = {};
    const d = new MeetingDetectController({
      store,
      config: () => cfg.meetingDetect,
      webPermission: true,
      micWatchBin: () => "/nope",
      createWatch: (_bin, _opts, h) => {
        const w = { h, stopped: false, holding: [] as { app: string; since: number; confirmed: boolean }[] };
        watches.push(w);
        const watch: Watch = { detector: { holding: () => w.holding }, start: () => {}, stop: () => void (w.stopped = true) };
        return watch;
      },
      readTabs: async (id) => tabs[id] ?? { ok: true, urls: [] },
      appRunning: async (id) => id in tabs,
      ui: { show: (p) => shown.push(p), hide: () => shown.push(null) },
      quiet: !!o.quiet,
      record: () => calls.push("record"),
      stopRecording: () => calls.push("stop"),
      log: () => {},
    });
    return { d, store, shown, calls, watches, cfg, tabs };
  };
  const ev = (type: DetectEvent["type"], app = "Microsoft Teams") => ({ type, app, since: 0 }) as DetectEvent;

  it("asks to record when a call starts; the answer goes to the callbacks", () => {
    const { d, shown, calls, watches } = make();
    d.start();
    watches[0]!.h.onEvent(ev("start"));
    expect(d.prompt).toEqual({ kind: "start", app: "Microsoft Teams" });
    d.answer("record");
    expect(calls).toEqual(["record"]);
    expect(shown.at(-1)).toBeNull();
    d.answer("record"); // nothing on screen any more
    expect(calls).toEqual(["record"]);
  });

  it("asks to stop when the call ends while recording; a recording stopped otherwise hides it", () => {
    const { d, store, calls, watches } = make();
    d.start();
    store.state.recording = recordingState();
    watches[0]!.h.onEvent(ev("end"));
    expect(d.prompt?.kind).toBe("stop");
    d.recordingStarted(); // not its question
    expect(d.prompt?.kind).toBe("stop");
    d.recordingStopped();
    expect(d.prompt).toBeNull();
    watches[0]!.h.onEvent(ev("end"));
    d.answer("stop");
    expect(calls).toEqual(["stop"]);
  });

  it("dev runs detect but never ask; a replaced watch is ignored; helper errors show in Cài đặt", () => {
    const quiet = make({ quiet: true });
    quiet.d.start();
    quiet.watches[0]!.h.onEvent(ev("start"));
    expect(quiet.d.prompt).toBeNull();

    const { d, store, watches } = make();
    d.start();
    d.start();
    expect(watches[0]!.stopped).toBe(true);
    watches[0]!.h.onEvent(ev("start"));
    watches[0]!.h.onError("old");
    expect(d.prompt).toBeNull();
    expect(store.state.meetingDetect.error).toBeNull();
    watches[1]!.holding = [{ app: "Zoom", since: 1, confirmed: true }];
    watches[1]!.h.onChange();
    expect(store.state.meetingDetect.holding).toEqual([{ app: "Zoom", since: 1, confirmed: true }]);
    watches[1]!.h.onError("helper missing");
    expect(store.state.meetingDetect).toMatchObject({ enabled: true, error: "helper missing", holding: [] });
  });

  it("the switch: off stops; on asks the browsers first and keeps a denial", async () => {
    const { d, store, watches, cfg, tabs } = make();
    const chrome = cfg.meetingDetect.browsers.find((b) => b.name.includes("Chrome"))!;
    tabs[chrome.app] = { ok: false, denied: true, error: "-1743" };
    await d.setEnabled(true);
    expect(watches).toHaveLength(1);
    expect(store.state.meetingDetect.webError).toMatch(/Automation/);
    expect((await d.browserAccess()).find((b) => b.browser === chrome.name)).toEqual({ browser: chrome.name, ok: false, denied: true });
    await d.setEnabled(false);
    expect(watches[0]!.stopped).toBe(true);
    expect(store.state.meetingDetect).toEqual({ enabled: false, error: null, webError: null, holding: [], web: true, webPermission: true });
  });
});

describe("AiSettingsService", () => {
  /** Reversible stand-in for safeStorage. */
  const cipher = {
    isEncryptionAvailable: () => true,
    encryptString: (s: string) => Buffer.from(`enc:${s}`),
    decryptString: (b: Buffer) => b.toString().replace(/^enc:/, ""),
  };
  const make = (env: NodeJS.ProcessEnv = {}, listModels?: (p: string, k: string) => Promise<string[]>) => {
    const cfg = defaultConfig();
    cfg.paths.llamaServer = path.join(tmp, "none");
    cfg.llm.provider = "local";
    const changes: unknown[] = [];
    const s = new AiSettingsService({
      cfg,
      configFile: path.join(tmp, "config.json"),
      secretsFile: path.join(tmp, "secrets.json"),
      cipher,
      ready: () => true,
      env,
      lang: () => "vi",
      changed: (v) => changes.push(v),
      listModels,
    });
    return { s, cfg, changes };
  };

  it("keys saved in the app win over the shell's, reach children by env only, and stay encrypted on disk", () => {
    const { s, cfg } = make({ OPENAI_API_KEY: "sk-shell-0000000000000000" });
    expect(s.settings().apis.openai.key.source).toBe("env");
    const r = s.setKey("openai", "sk-app-11111111111111111111");
    expect(r.ok).toBe(true);
    expect(s.settings().apis.openai.key.source).toBe("app");
    const env = s.childEnv();
    expect(env.OPENAI_API_KEY).toBe("sk-app-11111111111111111111");
    expect(env[`${APP.envPrefix}_UI_LANG`]).toBe("vi");
    expect(fs.readFileSync(path.join(tmp, "secrets.json"), "utf8")).not.toContain("sk-app-1111");
    expect(fs.existsSync(path.join(tmp, "config.json"))).toBe(false); // keys never go to config
    s.setSonioxKey("a".repeat(64));
    expect(s.childEnv()[cfg.asr.soniox.apiKeyEnv]).toBe("a".repeat(64));
    expect(s.setKey("openai", "")).toMatchObject({ ok: true });
    expect(s.childEnv().OPENAI_API_KEY).toBe("sk-shell-0000000000000000");
  });

  it("sync: only keys saved in the app; the ones it brings are used at once and encrypted on disk", () => {
    const { s, changes } = make({ OPENAI_API_KEY: "sk-shell-0000000000000000" });
    expect(s.storedKeys()).toEqual({ keys: {}, unreadable: [] });
    s.setSonioxKey("a".repeat(64));
    const n = changes.length;
    s.takeKeys({ anthropic: "sk-ant-22222222" });
    expect(changes.length).toBe(n + 1);
    expect(s.appKey("anthropic")).toBe("sk-ant-22222222");
    expect(s.sonioxKey()).toBeNull();
    expect(s.storedKeys()).toEqual({ keys: { anthropic: "sk-ant-22222222" }, unreadable: [] });
    const file = path.join(tmp, "secrets.json");
    expect(fs.readFileSync(file, "utf8")).not.toContain("sk-ant-2");
    fs.writeFileSync(file, "{broken");
    expect(s.storedKeys()).toEqual({ keys: {}, unreadable: ["anthropic", "openai", "soniox"] });
  });

  it("refuses bad arguments; a bad key is an error result, not a throw", () => {
    const { s } = make();
    expect(() => s.setProvider("gemini")).toThrow(/bad provider/);
    expect(() => s.setKey("gemini", "x")).toThrow(/bad provider/);
    expect(() => s.setAsrEngine("kaldi")).toThrow(/bad asr engine/);
    expect(s.setKey("openai", "not a key")).toMatchObject({ ok: false });
  });

  it("provider, model and engine go to config.json and to the running config, and the window hears of it", () => {
    const { s, cfg, changes } = make();
    s.setProvider("openai");
    expect(s.setModel("openai", "gpt-x")).toMatchObject({ ok: true });
    s.setAsrEngine("soniox");
    expect(cfg.llm.provider).toBe("openai");
    expect(cfg.llm.openai.model).toBe("gpt-x");
    expect(cfg.asr.engine).toBe("soniox");
    const file = JSON.parse(fs.readFileSync(path.join(tmp, "config.json"), "utf8"));
    expect(file).toMatchObject({ llm: { provider: "openai", openai: { model: "gpt-x" } }, asr: { engine: "soniox" } });
    // No key for either yet: the choice is kept, and the models on this computer do the work.
    expect(changes.at(-1)).toMatchObject({
      llm: { kind: "none", label: expect.stringMatching(/llama-server|not downloaded/) },
      asr: { cloud: false },
    });
  });

  it("summary language: Auto until chosen, saved and applied to the running config", () => {
    const { s, cfg } = make();
    expect(s.settings()).toMatchObject({ summaryLanguage: "auto", summaryLanguages: ["auto", "vi", "en"] });
    expect(s.setSummaryLanguage("en").summaryLanguage).toBe("en");
    expect(cfg.llm.summaryLanguage).toBe("en");
    expect(JSON.parse(fs.readFileSync(path.join(tmp, "config.json"), "utf8"))).toMatchObject({ llm: { summaryLanguage: "en" } });
    expect(() => s.setSummaryLanguage("fr")).toThrow(/bad summary language/);
  });

  it("meeting language: saved, applied to the running config, and it decides the model recommended", () => {
    const { s, cfg } = make();
    expect(s.settings().asr).toMatchObject({ language: "vi", languages: ["vi", "en"] });
    expect(s.settings().asr.models["large-v3"]?.recommended).toBe(true);
    expect(s.setMeetingLanguage("en").asr.models["large-v3-turbo"]?.recommended).toBe(true);
    expect(cfg.asr.language).toBe("en");
    expect(JSON.parse(fs.readFileSync(path.join(tmp, "config.json"), "utf8"))).toEqual({ asr: { language: "en" } });
    expect(() => s.setMeetingLanguage("auto")).toThrow(/bad meeting language/);
  });

  it("connectKey: a key is saved only after the service accepts it; removing the key in use keeps the choice", async () => {
    let answer: () => Promise<string[]> = async () => {
      throw Object.assign(new Error("nope"), { status: 401 });
    };
    const { s, cfg } = make({}, () => answer());
    const key = "sk-ant-api03-xxxxxxxxxxxx";
    expect(await s.connectKey("anthropic", "nonsense")).toMatchObject({ ok: false });
    expect(await s.connectKey("anthropic", key)).toMatchObject({ ok: false, error: expect.stringMatching(/invalid or has been revoked/) });
    expect(s.appKey("anthropic")).toBeNull();
    answer = async () => ["claude-x"];
    expect(await s.connectKey("anthropic", key)).toMatchObject({ ok: true });
    expect(s.settings().apis.anthropic).toMatchObject({ key: { source: "app" } });
    expect(cfg.llm.provider).toBe("local"); // connecting does not switch by itself
    answer = async () => {
      throw Object.assign(new Error("nope"), { status: 401 });
    };
    await s.connectKey("anthropic", "sk-ant-api03-yyyyyyyyyyyy");
    expect(s.appKey("anthropic")).toBe(key); // a wrong key never replaces a good one
    s.setProvider("anthropic");
    expect(s.settings().standIn.llm).toBe(false);
    expect(s.setKey("anthropic", null).settings).toMatchObject({ provider: "anthropic", standIn: { llm: true } });
    expect(JSON.parse(fs.readFileSync(path.join(tmp, "config.json"), "utf8")).llm.provider).toBe("anthropic");
    s.setSonioxKey("a".repeat(64));
    s.setAsrEngine("soniox");
    expect(s.asrView().cloud).toBe(true);
    expect(s.setSonioxKey(null).settings).toMatchObject({ asr: { engine: "soniox" }, standIn: { asr: true } });
    await expect(s.connectKey("gemini", "x")).rejects.toThrow(/bad provider/);
  });

  it("pasteKey: an empty clipboard says so, anything else is checked like a typed key", async () => {
    const { s } = make({}, async () => []);
    expect(await s.pasteKey("openai", " \n")).toMatchObject({ ok: false, error: expect.stringMatching(/Nothing to paste/) });
    expect(await s.pasteKey("openai", "sk-app-11111111111111111111\n")).toMatchObject({ ok: true });
    expect(s.settings().apis.openai.key.source).toBe("app");
  });

  it("chosen but not connected: the local model stands in, for this process and for the CLI; config.json keeps the choice", () => {
    const { s, cfg } = make();
    expect(s.standIn()).toEqual({ asr: false, llm: false });
    expect(s.running()).toBe(cfg);
    s.setProvider("openai");
    s.setAsrEngine("soniox");
    expect(s.standIn()).toEqual({ asr: true, llm: true });
    expect(s.running()).toMatchObject({ asr: { engine: "whisper-local" }, llm: { provider: "local" } });
    expect(cfg).toMatchObject({ asr: { engine: "soniox" }, llm: { provider: "openai" } });
    expect(s.cliFlags("run")).toEqual(["--engine", "whisper-local", "--llm", "local"]);
    expect(s.cliFlags("live")).toEqual(["--engine", "whisper-local"]);
    // Its models are not the choice's: nothing downloads several GB by itself for a stand-in.
    expect(s.usesLocalLlm()).toBe(false);
    expect(s.usesLocalLlm(s.running())).toBe(true);
    s.setKey("openai", "sk-app-11111111111111111111");
    s.setSonioxKey("a".repeat(64));
    expect(s.standIn()).toEqual({ asr: false, llm: false });
    expect(s.cliFlags("run")).toEqual([]);
  });

  it("Claude (their plan) and the Anthropic API are two services: neither takes over from the other, each keeps its model", () => {
    const { s, cfg } = make();
    const command = path.join(tmp, "claude");
    fs.writeFileSync(command, "", { mode: 0o755 });
    cfg.llm.claudeCode.command = command;
    // Claude Code on this computer does not connect the API, and the key does not connect Claude.
    s.setProvider("anthropic");
    expect(s.standIn().llm).toBe(true);
    s.setModel("anthropic", "claude-sonnet-5-5");
    expect(s.setProvider("claude-code")).toMatchObject({ standIn: { llm: false }, claudeCode: { model: "claude-opus-5-6", command } });
    s.setKey("anthropic", "sk-ant-api03-xxxxxxxxxxxx");
    // Gone from this computer: the local model stands in, never the key, which costs money.
    fs.rmSync(command);
    expect(s.settings()).toMatchObject({ provider: "claude-code", standIn: { llm: true }, claudeCode: { command: null } });
    expect(s.running().llm.provider).toBe("local");
    s.setProvider("anthropic");
    s.setKey("anthropic", null);
    expect(s.settings()).toMatchObject({ provider: "anthropic", apis: { anthropic: { model: "claude-sonnet-5-5" } } });
  });

  it("Kiểm tra: adds no models to the list, warns when the chosen one is missing, explains HTTP errors", async () => {
    let answer: () => Promise<string[]> = async () => ["claude-opus-5-6", "claude-x"];
    const { s } = make({ ANTHROPIC_API_KEY: "sk-ant-api03-xxxxxxxxxxxx" }, () => answer());
    expect(await s.testKey("anthropic")).toMatchObject({ ok: true });
    expect(s.settings().apis.anthropic.models).toEqual(["claude-opus-5-6", "claude-opus-5-5", "claude-sonnet-5-5"]);
    answer = async () => ["claude-x"];
    expect((await s.testKey("anthropic")).error).toMatch(/does not list the model claude-opus-5-6/);
    answer = async () => {
      throw Object.assign(new Error("nope"), { status: 401 });
    };
    expect((await s.testKey("anthropic")).error).toMatch(/invalid or has been revoked/);
    expect((await s.testKey("openai")).error).toBe("No key yet.");
  });
});

describe("CliRunner", () => {
  /** A stand-in CLI: prints its arguments and sends events. A Node child stands in for Electron's utility process. */
  const fakeCli = () => {
    const f = path.join(tmp, "cli.mjs");
    fs.writeFileSync(
      f,
      `const args = process.argv.slice(2);
console.log("args " + JSON.stringify(args) + " key=" + (process.env.K ?? ""));
if (args[0] === "run") {
  process.send({ t: "hello", v: 1 });
  process.send("noise");
  process.send({ t: "speakers" }, () => process.exit(0));
} else if (args[0] === "live") {
  process.send({ t: "lag", latencyMs: 5 });
  console.error("worker log line");
  process.on("message", (m) => process.send({ t: "lag", latencyMs: m.t === "stop" ? 7 : 0 }, () => process.exit(0)));
} else {
  console.log("[12:00:00] Error: no audio in session");
  process.exit(3);
}
`,
    );
    return f;
  };
  const runner = (config?: string, flags?: string[]) => {
    const logs: string[] = [];
    const r = new CliRunner({
      fork: (args, env) => {
        const c = fork(fakeCli(), args, { env, stdio: ["ignore", "pipe", "pipe", "ipc"] });
        return Object.assign(c, { postMessage: (m: unknown) => void c.send(m as object) }) as unknown as CliProcess;
      },
      configFile: () => config,
      childEnv: () => ({ ...process.env, K: "secret" }),
      flags: flags && (() => flags),
      plainEnv: () => ({ ...process.env }),
      log: (m) => logs.push(m),
    });
    return { r, logs };
  };

  it("pipeline: arguments, keys by env, progress events as messages, log to pipeline.log", async () => {
    const { r } = runner(path.join(tmp, "config.json"));
    const events: unknown[] = [];
    expect(await r.pipeline(tmp, "/out/x.md", { mode: "fresh", onEvent: (e) => events.push(e) })).toBe(0);
    expect(events).toEqual([{ t: "hello", v: 1 }, { t: "speakers" }]);
    const log = fs.readFileSync(path.join(tmp, "pipeline.log"), "utf8");
    expect(log).toContain(
      JSON.stringify(["run", "--session", tmp, "-o", "/out/x.md", "--no-live", "--config", path.join(tmp, "config.json")]),
    );
    expect(log).toContain("key=secret");
  });

  it("pipeline: flags over config.json, for a model standing in", async () => {
    const { r } = runner(undefined, ["--llm", "local"]);
    await r.pipeline(tmp, "/out/x.md");
    expect(fs.readFileSync(path.join(tmp, "pipeline.log"), "utf8")).toContain(
      JSON.stringify(["run", "--session", tmp, "-o", "/out/x.md", "--llm", "local"]),
    );
  });

  it("job: no keys, the last output line is the error text", async () => {
    const { r } = runner();
    const res = await r.job(["export-audio", "--session", tmp], path.join(tmp, "job.log"));
    expect(res).toEqual({ code: 3, lastLine: "no audio in session" });
    expect(fs.readFileSync(path.join(tmp, "job.log"), "utf8")).toContain("key=\n");
  });

  it("live: events as messages, output to live.log, asked to stop by a message, exit reported", async () => {
    const { r } = runner();
    const events: { latencyMs?: number }[] = [];
    let exits = 0;
    const w = r.live(tmp, 2, {
      onEvent: (e) => {
        events.push(e as { latencyMs?: number });
        if (events.length === 1) {
          expect(r.pids()).toHaveLength(1);
          w.stop();
        }
      },
      onExit: () => exits++,
    });
    await w.exited;
    expect(events.map((e) => e.latencyMs)).toEqual([5, 7]);
    expect(exits).toBe(1);
    expect(r.pids()).toEqual([]);
    expect(fs.readFileSync(path.join(tmp, "live.log"), "utf8")).toContain("worker log line");
  });
});
