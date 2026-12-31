/**
 * Cài đặt → Model AI: the models this computer has, downloading (with progress, cancel, resume), deleting, and
 * choosing the whisper model and the local LLM. Downloads run in this process, one at a time; the others
 * wait in line. A stopped download keeps its `.part` and the next one resumes it (registry.ts pullModel).
 *
 * The models the setup needs download by themselves (ensure()) once the user agreed to it in the onboarding (begin()): at
 * launch, when the settings change. Put off there (postpone()): they wait until Download is pressed. Small ones first, then whisper, then the local LLM.
 * The small ones every recording needs (`required`, 40 MB together) are never asked about nor put off, and show only when they fail. While a meeting
 * is recorded the download waits (pause/resume): the call keeps the bandwidth. A lost network is
 * retried by itself; a model the user cancels is "held" (app-state.json) and left alone until they
 * press Download. summary() is the one progress line the rest of the app shows.
 *
 * Choosing a model that is not on this computer downloads it. As long as what is in use works, that stays in use and
 * the new one takes over when it is there (`wanted`, kept in app-state.json); otherwise it is the choice at once.
 *
 * Deleting is refused for a model that is chosen (choose another first), loaded by a running job (the
 * RAM lock names it), or needed by every run (VAD, speaker embedding, echo). Deleted files are removed, not put
 * in the Trash: freeing gigabytes is the point.
 */
import fs from "node:fs";
import path from "node:path";
import type { Config } from "../core/config.js";
import { t } from "../core/i18n/index.js";
import { asrModels } from "../adapters/asr/engine.js";
import { heldModel, ramNeed } from "../adapters/models/ram.js";
import { freeDiskBytes } from "../adapters/download.js";
import { findModel, MODELS, modelName, pullModel, type ModelEntry } from "../adapters/models/registry.js";
import { HttpError } from "../core/errors.js";
import type { DownloadSummary, ModelItem, ModelsView, Result } from "../electron/ipc/views.js";
import { writeLocalModel } from "./settings.js";

export interface ModelsDeps {
  cfg: Config;
  /** config.json the choices are written to. */
  configFile: string;
  /** The list changed (state, progress): push it to the window. */
  changed: (v: ModelsView) => void;
  /** A model was installed or chosen: what the next note uses may have changed. */
  settingsChanged: () => void;
  /** A model was chosen: its task runs on this computer from now on (engine / provider). */
  use?: (kind: ChoosableKind) => void;
  /** This task runs on a cloud service now, and that works. */
  cloud?: (kind: ChoosableKind) => boolean;
  /** Models that take over once downloaded (app-state.json). */
  wanted?: { read: () => Wanted; write: (w: Wanted) => void };
  /** Registry ids this setup needs, in download order (neededModels). */
  needed?: () => string[];
  /** Models the user stopped on purpose (app-state.json): ensure() leaves them alone until Download is pressed. */
  held?: { read: () => string[]; write: (ids: string[]) => void };
  /** The user put the downloads off (app-state.json): ensure() starts nothing until begin(), accept() or a Download button. */
  later?: { read: () => boolean; write: (on: boolean) => void };
  log?: (m: string) => void;
  /** Tests: the download itself, the free disk space, the clock, the waits before a retry. */
  pull?: typeof pullModel;
  freeBytes?: (dir: string) => number;
  now?: () => number;
  retryMs?: readonly number[];
}

export type ChoosableKind = "whisper" | "llm";
export type Wanted = Partial<Record<ChoosableKind, string>>;
type WithModels = Result & { models: ModelsView };

/** Progress pushes at most this often (a download reports every network chunk). */
const PUSH_MS = 250;
/** Waits before trying a download again after the network failed; the last one repeats. */
const RETRY_MS = [5_000, 15_000, 30_000, 60_000] as const;
/** Speed (for the time left) = bytes over this window. */
const SPEED_WINDOW_MS = 15_000;
/** Below this much measured time the speed is a guess: no time left shown. */
const SPEED_MIN_MS = 3_000;

/**
 * Registry models this setup needs, in the order they should download: the small ones every recording
 * needs first, then speech recognition (the transcript), then the local LLM (only needed after the
 * meeting). Custom models (paths) are not downloadable and not listed.
 */
export function neededModels(cfg: Config, o: { localLlm: boolean }): string[] {
  const ids = [
    ...MODELS.filter((m) => m.required).map((m) => m.id),
    cfg.speakers.model,
    ...asrModels(cfg),
    ...(o.localLlm ? [cfg.llm.local.model] : []),
  ];
  return [...new Set(ids)].filter((id) => findModel(id));
}

/** Worth trying again by itself: the network, or the server for a moment. Not: disk full, damaged file, 404. */
export function retryableDownloadError(e: unknown): boolean {
  if (e instanceof HttpError) return e.status === 429 || e.status >= 500;
  const err = e as { message?: string; code?: string; cause?: { code?: string } };
  const code = err.code ?? err.cause?.code ?? "";
  if (/^(ECONN|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|EPIPE|UND_ERR)/.test(code)) return true;
  return /fetch failed|terminated|socket|other side closed|network/i.test(err.message ?? "");
}

/** Needed by every recording and light: downloads by itself, without a word (40 MB together). */
const isSmall = (id: string): boolean => !!findModel(id)?.required;

function sizeOf(p: string): number {
  try {
    return fs.statSync(p).size;
  } catch {
    return 0;
  }
}

/** The models folder may not exist yet: measure the volume it will be on. */
function existingAncestor(dir: string): string {
  let d = path.resolve(dir);
  while (!fs.existsSync(d) && path.dirname(d) !== d) d = path.dirname(d);
  return d;
}

export class ModelManager {
  private active: { id: string; done: number; ctrl: AbortController } | null = null;
  private readonly queue: string[] = [];
  private readonly errors = new Map<string, string>();
  /** Network failure: the model at the head of the line is tried again at `at`. */
  private retry: { id: string; at: number; attempt: number } | null = null;
  private pausedBy: "recording" | null = null;
  private running = false;
  private wake: (() => void) | null = null;
  /** The current line: bytes of every model put in it since it was last empty, and of those finished. */
  private batch = { total: 0, finished: 0 };
  /** (time, bytes done in the line) over the last seconds: the speed. */
  private samples: { t: number; b: number }[] = [];
  private lastPush = 0;
  private pushTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly wanted: Wanted;
  /** Resolves when the current download (and the line behind it) is done or paused. Tests wait on it. */
  idle: Promise<void> = Promise.resolve();

  constructor(private readonly d: ModelsDeps) {
    this.wanted = { ...d.wanted?.read() };
  }

  private get cfg(): Config {
    return this.d.cfg;
  }

  private get dir(): string {
    return this.cfg.paths.modelsDir;
  }

  private now(): number {
    return (this.d.now ?? Date.now)();
  }

  private file(m: ModelEntry): string {
    return path.join(this.dir, m.file);
  }

  private installed(id: string): boolean {
    const m = findModel(id);
    return !!m && fs.existsSync(this.file(m));
  }

  private inLine(id: string): boolean {
    return this.active?.id === id || this.queue.includes(id);
  }

  private selected(m: ModelEntry): boolean {
    return (m.kind === "whisper" && this.cfg.asr.model === m.id) || (m.kind === "llm" && this.cfg.llm.local.model === m.id);
  }

  list(): ModelsView {
    const held = heldModel(this.cfg.paths.runDir);
    let used = 0;
    const items = MODELS.map((m): ModelItem => {
      const installed = fs.existsSync(this.file(m));
      const partial = sizeOf(`${this.file(m)}.part`);
      used += (installed ? sizeOf(this.file(m)) : 0) + partial;
      const dl = this.active?.id === m.id ? this.active : null;
      return {
        id: m.id,
        name: m.name,
        kind: m.kind,
        bytes: m.bytes,
        ramBytes: ramNeed(m, { contextSize: this.cfg.llm.local.contextSize }),
        recommended: !!m.recommended,
        legacy: !!m.legacy,
        required: !!m.required,
        state: dl ? "downloading" : this.queue.includes(m.id) ? "queued" : installed ? "installed" : "missing",
        partial,
        progress: dl ? { done: dl.done, total: m.bytes } : null,
        selected: this.selected(m),
        inUse: held === m.file,
        error: this.errors.get(m.id) ?? null,
        retryAt: this.retry?.id === m.id ? this.retry.at : null,
      };
    });
    let freeBytes: number | null = null;
    try {
      freeBytes = (this.d.freeBytes ?? freeDiskBytes)(existingAncestor(this.dir));
    } catch {
      /* unknown */
    }
    return {
      items,
      dir: this.dir,
      usedBytes: used,
      freeBytes,
      whisper: { ref: this.cfg.asr.model, name: modelName(this.cfg.asr.model) },
      llm: { ref: this.cfg.llm.local.model, name: modelName(this.cfg.llm.local.model) },
      wanted: { whisper: this.wanted.whisper ?? null, llm: this.wanted.llm ?? null },
      paused: this.pausedBy,
    };
  }

  /** Bytes in the line so far: finished models, the one downloading, stopped parts of those waiting. */
  private lineDone(): number {
    let b = this.batch.finished + (this.active?.done ?? 0);
    for (const id of this.queue) {
      const m = findModel(id);
      if (m) b += Math.min(m.bytes, sizeOf(`${this.file(m)}.part`));
    }
    return b;
  }

  private sample(): void {
    const t = this.now();
    this.samples.push({ t, b: this.lineDone() });
    while (this.samples.length > 2 && t - this.samples[1]!.t > SPEED_WINDOW_MS) this.samples.shift();
  }

  /** What to download by itself: the models this setup needs, then the ones chosen to take over. */
  private lineup(): string[] {
    return [...new Set([...(this.d.needed?.() ?? []), ...Object.values(this.wanted)])];
  }

  /** Overall progress for the sidebar, the onboarding, the Dock and the tray; null = nothing to show. */
  summary(): DownloadSummary | null {
    const head = this.active?.id ?? this.queue[0];
    if (head && [head, ...this.queue].every(isSmall)) return null;
    if (!head) {
      // Line empty: show a needed model that failed (disk full, damaged file…) until it is dealt with.
      const failed = this.lineup().find((id) => this.errors.has(id) && !this.installed(id));
      const m = failed ? findModel(failed) : undefined;
      if (!m) return null;
      const part = Math.min(m.bytes, sizeOf(`${this.file(m)}.part`));
      return {
        state: "failed",
        done: part,
        total: m.bytes,
        pct: Math.floor((part / m.bytes) * 100),
        current: m.name,
        left: 1,
        etaSec: null,
        retryAt: null,
        error: this.errors.get(m.id) ?? null,
      };
    }
    const total = Math.max(this.batch.total, 1);
    const done = Math.min(this.lineDone(), total);
    let etaSec: number | null = null;
    const first = this.samples[0];
    const last = this.samples.at(-1);
    if (!this.pausedBy && !this.retry && first && last && last.t - first.t >= SPEED_MIN_MS && last.b > first.b) {
      etaSec = Math.round((total - done) / ((last.b - first.b) / ((last.t - first.t) / 1000)));
    }
    const retrying = !this.active && this.retry?.id === head;
    return {
      state: this.pausedBy ? "paused" : retrying ? "retrying" : "downloading",
      done,
      total,
      pct: Math.floor((done / total) * 100),
      current: modelName(head),
      left: this.queue.length + (this.active ? 1 : 0),
      etaSec,
      retryAt: retrying ? this.retry!.at : null,
      error: retrying ? (this.errors.get(head) ?? null) : null,
    };
  }

  /**
   * Names of the models the next note needs that are still in the download line (downloading, waiting,
   * paused, retrying): the processing queue waits for them. A missing model not in line does not hold it
   * (the run fails and says which model is missing, as before).
   */
  pendingNeeded(ids = this.d.needed?.() ?? []): string[] {
    return ids.filter((id) => this.inLine(id)).map(modelName);
  }

  /** Needed models missing from this computer (in line or not). */
  missingNeeded(ids = this.d.needed?.() ?? []): string[] {
    return ids.filter((id) => !this.installed(id));
  }

  /** Bytes still to download for these models (stopped parts subtracted). */
  pendingBytes(ids = this.d.needed?.() ?? []): number {
    return this.missingNeeded(ids).reduce((sum, id) => {
      const m = findModel(id)!;
      return sum + Math.max(0, m.bytes - sizeOf(`${this.file(m)}.part`));
    }, 0);
  }

  /** What the user is asked about: the large models this setup needs that are missing and not stopped by the user. */
  private wantedNow(): string[] {
    const held = this.held();
    return this.missingNeeded().filter((id) => !held.includes(id) && !isSmall(id));
  }

  /** A large model this setup needs is in the download line. */
  downloadingLarge(): boolean {
    return (this.d.needed?.() ?? []).some((id) => !isSmall(id) && this.inLine(id));
  }

  /** Bytes the user put off downloading; 0 = nothing was put off. */
  laterBytes(): number {
    return this.postponed() ? this.pendingBytes(this.wantedNow()) : 0;
  }

  postponed(): boolean {
    return !!this.d.later?.read();
  }

  /** Nothing left to ask about: every large model needed is here, or the user stopped it. */
  settled(): boolean {
    return !this.wantedNow().length;
  }

  /** The user agreed to download what this setup needs. `localLlm` false: without the local LLM, even if it is the one chosen. */
  begin(o: { localLlm: boolean }): ModelsView {
    this.hold(o.localLlm);
    return this.accept();
  }

  /** The same, leaving the models the user stopped alone. */
  accept(): ModelsView {
    if (this.postponed()) this.d.later?.write(false);
    const v = this.ensure();
    this.push();
    return v;
  }

  /** "Not now" in the onboarding: the small ones download all the same. Downloads already running go on. */
  postpone(o: { localLlm: boolean }): ModelsView {
    if (!this.downloadingLarge() && !this.settled()) {
      this.hold(o.localLlm);
      if (!this.settled()) this.d.later?.write(true);
    }
    const v = this.ensure();
    this.push();
    return v;
  }

  private hold(localLlm: boolean): void {
    const llm = this.cfg.llm.local.model;
    for (const id of this.d.needed?.() ?? []) this.setHeld(id, id === llm && !localLlm);
  }

  private push(): void {
    if (this.pushTimer) clearTimeout(this.pushTimer);
    this.pushTimer = null;
    this.lastPush = Date.now();
    this.d.changed(this.list());
  }

  private pushSoon(): void {
    if (this.pushTimer) return;
    const wait = PUSH_MS - (Date.now() - this.lastPush);
    if (wait <= 0) this.push();
    else this.pushTimer = setTimeout(() => this.push(), wait);
  }

  private entry(id: unknown): ModelEntry {
    const m = typeof id === "string" ? findModel(id) : undefined;
    if (!m) throw new Error("unknown model");
    return m;
  }

  private held(): string[] {
    return this.d.held?.read() ?? [];
  }

  private setHeld(id: string, on: boolean): void {
    const h = this.held().filter((x) => x !== id);
    if (on) h.push(id);
    this.d.held?.write(h);
  }

  /** Put a model at the end of the line (nothing if installed or already in it). */
  private enqueue(m: ModelEntry): void {
    if (this.inLine(m.id) || fs.existsSync(this.file(m))) return;
    this.errors.delete(m.id);
    if (!this.active && !this.queue.length) this.batch = { total: 0, finished: 0 };
    this.batch.total += m.bytes;
    this.queue.push(m.id);
  }

  private start(): void {
    if (this.running || this.pausedBy || !this.queue.length) return;
    this.running = true;
    this.idle = this.pump().finally(() => {
      this.running = false;
    });
  }

  /** Start (or line up) a download the user asked for. Already installed, downloading or waiting: nothing changes. */
  download(id: unknown): ModelsView {
    const m = this.entry(id);
    // The downloads were put off, and now one is asked for: what every meeting needs comes along, the LLM only if it is the one.
    if (this.postponed() && !isSmall(m.id)) this.begin({ localLlm: m.kind === "llm" });
    this.setHeld(m.id, false);
    if (this.retry?.id === m.id) this.retry.at = this.now(); // pressed while waiting to retry: now
    this.errors.delete(m.id);
    this.enqueue(m);
    this.wake?.();
    this.start();
    this.push();
    return this.list();
  }

  /**
   * Line up the models this setup needs (after the onboarding, at launch, when the settings change),
   * in order. Models the user stopped are left alone; a failed one is tried again. Put off = only the small ones.
   */
  ensure(ids = this.lineup()): ModelsView {
    // Put there by something else meanwhile (the CLI): takes over now.
    for (const kind of ["whisper", "llm"] as const) {
      const id = this.wanted[kind];
      if (id && this.installed(id)) this.choose(kind, id);
    }
    if (this.postponed() && this.settled()) this.d.later?.write(false); // the settings changed, or the CLI downloaded them
    const putOff = this.postponed();
    const held = this.held();
    let added = false;
    for (const id of ids) {
      const m = findModel(id);
      if (!m || (!isSmall(id) && (putOff || held.includes(id))) || this.inLine(id) || fs.existsSync(this.file(m))) continue;
      this.enqueue(m);
      added = true;
    }
    if (added) {
      this.d.log?.(`models: downloading ${this.queue.join(", ")}`);
      this.start();
      this.push();
    }
    return this.list();
  }

  /** A meeting is being recorded: stop the download (its part stays) so the call keeps the bandwidth. */
  pause(reason: "recording"): void {
    if (this.pausedBy) return;
    this.pausedBy = reason;
    this.samples = [];
    if (this.active) {
      this.queue.unshift(this.active.id);
      this.active.ctrl.abort();
    }
    this.wake?.();
    this.push();
  }

  resume(): void {
    if (!this.pausedBy) return;
    this.pausedBy = null;
    this.samples = [];
    this.start();
    this.push();
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((res) => {
      const timer = setTimeout(done, ms);
      const self = this;
      function done() {
        clearTimeout(timer);
        self.wake = null;
        res();
      }
      this.wake = done;
    });
  }

  private async pump(): Promise<void> {
    while (this.queue.length && !this.pausedBy) {
      const id = this.queue[0]!;
      const r = this.retry?.id === id ? this.retry : null;
      if (r && r.at > this.now()) {
        this.push();
        await this.sleep(r.at - this.now());
        continue;
      }
      this.queue.shift();
      const ctrl = new AbortController();
      const a = { id, done: 0, ctrl };
      this.active = a;
      this.push();
      let started = -1;
      try {
        await (this.d.pull ?? pullModel)(id, this.dir, {
          log: this.d.log,
          signal: ctrl.signal,
          onProgress: (done) => {
            if (started < 0) started = done;
            a.done = done;
            this.sample();
            this.pushSoon();
          },
        });
        this.batch.finished += findModel(id)?.bytes ?? 0;
        if (this.retry?.id === id) this.retry = null;
        this.errors.delete(id);
        for (const kind of ["whisper", "llm"] as const) if (this.wanted[kind] === id) this.choose(kind, id);
        this.d.settingsChanged();
      } catch (e) {
        if (!ctrl.signal.aborted) {
          const msg = (e as Error).message;
          this.d.log?.(`models: ${id}: ${msg}`);
          if (retryableDownloadError(e)) {
            // Progress made = the network came back for a while: start the waits over.
            const attempt = r && !(a.done > started && started >= 0) ? r.attempt + 1 : 0;
            const waits = this.d.retryMs ?? RETRY_MS;
            this.retry = { id, at: this.now() + waits[Math.min(attempt, waits.length - 1)]!, attempt };
            this.errors.set(id, t("No connection to the download server. Trying again by itself."));
            this.queue.unshift(id);
            this.samples = [];
          } else {
            if (this.retry?.id === id) this.retry = null;
            this.errors.set(id, msg);
            this.batch.total -= findModel(id)?.bytes ?? 0;
          }
        }
      } finally {
        this.active = null;
      }
    }
    if (!this.queue.length) this.samples = [];
    this.push();
  }

  /** Stop a download (its part stays, the next download resumes it) or take it out of the line. */
  cancel(id: unknown): ModelsView {
    const m = this.entry(id);
    for (const kind of ["whisper", "llm"] as const) if (this.wanted[kind] === m.id) this.want(kind, null);
    if (this.drop(m)) this.setHeld(m.id, true);
    this.push();
    return this.list();
  }

  /** Out of the download line; its part stays. False: it was not in it. */
  private drop(m: ModelEntry): boolean {
    const i = this.queue.indexOf(m.id);
    const was = i >= 0 || this.active?.id === m.id;
    if (i >= 0) this.queue.splice(i, 1);
    if (this.active?.id === m.id) this.active.ctrl.abort();
    if (this.retry?.id === m.id) {
      this.retry = null;
      this.errors.delete(m.id);
      this.wake?.();
    }
    if (was) this.batch.total -= m.bytes;
    return was;
  }

  private want(kind: ChoosableKind, id: string | null): void {
    if (id) this.wanted[kind] = id;
    else delete this.wanted[kind];
    this.d.wanted?.write({ ...this.wanted });
  }

  /** Something else was chosen for this task: a model on its way to take over is not wanted any more. */
  forget(kind: ChoosableKind): void {
    const id = this.wanted[kind];
    if (!id) return;
    this.want(kind, null);
    this.dropUnneeded(id);
    this.push();
  }

  private dropUnneeded(id: string): void {
    const m = findModel(id);
    if (m && !this.lineup().includes(id)) this.drop(m);
  }

  /** What does this task now can run: a cloud service that is connected, or a model on this computer. */
  private works(kind: ChoosableKind): boolean {
    const ref = kind === "whisper" ? this.cfg.asr.model : this.cfg.llm.local.model;
    return !!this.d.cloud?.(kind) || !findModel(ref) || this.installed(ref);
  }

  remove(id: unknown): WithModels {
    const m = this.entry(id);
    const fail = (error: string): WithModels => ({ ok: false, error, models: this.list() });
    if (m.required) return fail(t("{model} is needed by every recording and cannot be deleted.", { model: m.name }));
    if (this.selected(m)) return fail(t("{model} is the model in use. Choose another model first.", { model: m.name }));
    if (heldModel(this.cfg.paths.runDir) === m.file)
      return fail(t("{model} is running right now. Wait for the job to finish, then delete it.", { model: m.name }));
    if (this.inLine(m.id)) return fail(t("Cancel the download first."));
    fs.rmSync(this.file(m), { force: true });
    fs.rmSync(`${this.file(m)}.part`, { force: true });
    this.errors.delete(m.id);
    this.d.settingsChanged();
    const models = this.list();
    this.d.changed(models);
    return { ok: true, models };
  }

  /** Choose the whisper model or the local LLM, from the next recording / note on. Not on this computer: downloaded first. */
  select(kind: ChoosableKind, id: unknown): WithModels {
    const m = this.entry(id);
    if (m.kind !== kind) throw new Error("wrong model kind");
    const before = this.wanted[kind];
    if (!this.installed(m.id) && this.works(kind)) this.want(kind, m.id);
    else this.choose(kind, m.id);
    if (before && before !== m.id) this.dropUnneeded(before);
    if (!this.installed(m.id)) this.download(m.id);
    this.d.settingsChanged();
    const models = this.list();
    this.d.changed(models);
    return { ok: true, models };
  }

  /** config.json, the running config, and the task moves to this computer. */
  private choose(kind: ChoosableKind, id: string): void {
    if (this.wanted[kind]) this.want(kind, null);
    const before = kind === "whisper" ? this.cfg.asr.model : this.cfg.llm.local.model;
    writeLocalModel(this.d.configFile, kind, id);
    if (kind === "whisper") this.cfg.asr.model = id;
    else this.cfg.llm.local.model = id;
    this.d.use?.(kind);
    if (before !== id) this.dropUnneeded(before);
  }
}
