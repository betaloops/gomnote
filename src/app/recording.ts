/**
 * The recording: one at a time. A RecordingSession (files, session.json) fed by a RecorderSource (the hidden
 * capture window, or audio-mock), plus its near-live worker. The window sees it as AppState.recording / busy.
 * Stopping only stops: the meeting waits, for as long as it takes, until the user continues it (a new part of the same
 * meeting) or has its notes made (app/meeting-service.ts).
 * It also stops by itself when the disk is full: nothing can be recorded then, and the user must know during the meeting.
 */
import type { MeetingLanguage } from "../core/asr.js";
import { t } from "../core/i18n/index.js";
import type { RecorderMessage, RecorderSource } from "../core/recorder.js";
import { existingAncestor, freeDiskBytes } from "../adapters/download.js";
import { RecordingSession } from "../adapters/recorder/session.js";
import { updateSession } from "../adapters/storage/sessions.js";
import type { LiveWorker } from "./live.js";
import type { Store } from "./store.js";

const MB = 1024 * 1024;
/** Free space a recording needs to start: hours of audio (both tracks ~30 MB an hour) and some for everything else. */
export const DISK_START = 200 * MB;
/** Below this while recording: a warning. */
export const DISK_LOW = 500 * MB;
/** Below this it stops, while there is still room to close the files and for session.json. */
export const DISK_STOP = 50 * MB;

export interface RecordingDeps {
  store: Store;
  live: Pick<LiveWorker, "start" | "stop"> & { load?: LiveWorker["load"] };
  /** Where sessions go (cfg.paths.recordingsDir). */
  root: () => string;
  /** Language of a new meeting (cfg.asr.language); the meeting keeps it. */
  language?: () => MeetingLanguage;
  makeSource: () => RecorderSource;
  /** Ask macOS for the microphone if not granted yet (no-op for audio-mock). */
  askMic: () => Promise<void>;
  levels: (me: number, them: number) => void;
  meetingsChanged: () => void;
  /** Recording started / stopped some way: the detection popup asking for it goes away. */
  started: () => void;
  stopped: () => void;
  /** It stopped by itself, or not everything could be saved: `message` tells the user. */
  cutShort?: (id: string, message: string) => void;
  /** Free bytes on the volume of a folder. Default: statfs. */
  freeBytes?: (dir: string) => number;
  /** Template to suggest for a meeting starting at `startMs` (earlier meetings at the same time); null = none. */
  suggestTemplate?: (startMs: number) => string | null;
  log: (m: string) => void;
  /** Tray timer redraw. */
  tickMs?: number;
  /** How often the free space is looked at while recording. */
  diskMs?: number;
}

const diskFull = () => t("The disk is full. What was recorded is kept: free up some space, then continue the recording.");

function cutShortBy(e: Error): string {
  if (["ENOSPC", "EDQUOT"].includes((e as NodeJS.ErrnoException).code ?? "")) return diskFull();
  return t("The recording could not be written ({error}). What was recorded until then is kept.", { error: e.message });
}

export class RecordingController {
  private rec: RecordingSession | null = null;
  private source: RecorderSource | null = null;
  private tick: NodeJS.Timeout | null = null;
  private disk: NodeJS.Timeout | null = null;

  constructor(private readonly d: RecordingDeps) {}

  private get state() {
    return this.d.store.state;
  }

  /** The session being recorded (title, folder and terms of a live meeting go through it). */
  get session(): RecordingSession | null {
    return this.rec;
  }

  /** A message from the capture window. */
  onMessage(msg: RecorderMessage, pcm?: Float32Array): void {
    this.rec?.onMessage(msg, pcm);
  }

  async start(o: { title?: string; folder?: string; resumeDir?: string } = {}): Promise<{ ok: boolean; id?: string; error?: string }> {
    const s = this.state;
    if (s.recording || s.busy) return { ok: false, error: t("A meeting is already being recorded.") };
    s.busy = "starting";
    s.lastError = null;
    this.d.store.changed();
    try {
      const free = this.free();
      if (free !== null && free < DISK_START)
        throw new Error(t("the disk is almost full ({mb} MB left). Free up some space first.", { mb: Math.floor(free / MB) }));
      await this.d.askMic();
      const folder = o.folder && s.folders.some((f) => f.id === o.folder) ? o.folder : undefined;
      const rec = o.resumeDir
        ? RecordingSession.resume(o.resumeDir)
        : RecordingSession.create(this.d.root(), { terms: [], language: this.d.language?.(), title: o.title?.trim() || undefined, folder });
      this.rec = rec;
      const id = rec.id;
      s.stopped = null;
      if (o.resumeDir) this.d.live.load?.(rec.dir); // before the window hears of the recording and asks for it
      if (!o.resumeDir) this.suggestTemplate(rec);
      s.recording = { id, startedAt: rec.startEpochMs - rec.offsetMs, warnings: [], live: { mode: "off" } };
      this.d.started();
      rec.onWarn = (code) => {
        if (s.recording && !s.recording.warnings.includes(code)) s.recording.warnings.push(code);
        this.d.log(`warn: ${code}`);
        this.d.store.changed();
      };
      rec.onFail = (e) => {
        this.d.log(`recording cannot be written: ${e.message}`);
        if (!s.busy) void this.finish(); // starting or stopping: whoever is at it looks at rec.failure
      };
      rec.onLevel = (me, them) => this.d.levels(me, them);
      this.source = this.d.makeSource();
      this.d.log(`recording → ${rec.dir} (part ${rec.part}, source ${this.source.label})`);
      this.d.store.changed(); // the window opens the meeting now (busy: "starting"): opening the devices takes over a second
      await this.source.start(rec, rec.startEpochMs);
      if (rec.failure) throw rec.failure;
      this.d.live.start(rec.dir, rec.part);
      this.tick = setInterval(() => this.d.store.changed(), this.d.tickMs ?? 1000);
      this.disk = setInterval(() => this.checkDisk(), this.d.diskMs ?? 10_000);
      s.busy = null;
      this.checkDisk();
      this.d.store.changed();
      this.d.meetingsChanged();
      return { ok: true, id };
    } catch (e) {
      const msg = (e as Error).message;
      this.d.log(`start failed: ${msg}`);
      s.lastError = t("Could not start recording: {error}", { error: msg });
      void this.source?.stop().catch(() => {});
      this.source = null;
      void this.d.live.stop();
      if (this.rec) {
        // A meeting that could not be continued still has what was recorded before.
        if (o.resumeDir) s.stopped = this.rec.id;
        try {
          this.rec.stop();
          if (!o.resumeDir) updateSession(this.rec.dir, { status: "failed", error: msg });
        } catch (err) {
          this.d.log(`session.json: ${(err as Error).message}`);
        }
        this.rec = null;
      }
      s.recording = null;
      s.busy = null;
      this.d.store.changed();
      this.d.meetingsChanged();
      return { ok: false, error: msg };
    }
  }

  /** A recurring meeting: suggest the template chosen for it before (never applied by itself). Never throws. */
  private suggestTemplate(rec: RecordingSession): void {
    try {
      const id = this.d.suggestTemplate?.(rec.startEpochMs);
      if (!id) return;
      rec.setTemplateSuggest({ id, from: "recurring" });
      this.d.log(`template suggested: ${id} (recurring)`);
    } catch (e) {
      this.d.log(`template suggestion: ${(e as Error).message}`);
    }
  }

  /** Free bytes where the recordings go; null = the system does not say. */
  private free(): number | null {
    try {
      return (this.d.freeBytes ?? freeDiskBytes)(existingAncestor(this.d.root()));
    } catch {
      return null;
    }
  }

  private checkDisk(): void {
    const s = this.state;
    const free = this.free();
    if (free === null || !s.recording || s.busy) return;
    if (free < DISK_STOP) {
      this.d.log(`disk: ${Math.floor(free / MB)} MB left, stopping`);
      void this.finish(diskFull());
      return;
    }
    const warned = s.recording.warnings.includes("low-disk");
    if (free < DISK_LOW === warned) return;
    s.recording.warnings = warned ? s.recording.warnings.filter((w) => w !== "low-disk") : [...s.recording.warnings, "low-disk"];
    this.d.log(`disk: ${Math.floor(free / MB)} MB left`);
    this.d.store.changed();
  }

  /**
   * session.json still says "recording", so the meeting can neither be continued nor have notes: written as soon as there is
   * room. The app closed before that: the next launch asks about it, like after a crash.
   */
  private saveLater(rec: RecordingSession): void {
    const timer = setInterval(() => {
      try {
        rec.saveStopped();
      } catch {
        return; // still no room
      }
      clearInterval(timer);
      this.d.log(`saved ${rec.id}`);
      this.d.meetingsChanged();
    }, this.d.diskMs ?? 10_000);
  }

  /** Resolves with the session folder, or null when nothing was being recorded. */
  stop(): Promise<string | null> {
    return this.finish();
  }

  /** `reason`: what to tell the user, when it was not them who stopped it. Whatever fails, the app can record again afterwards. */
  private async finish(reason?: string): Promise<string | null> {
    const s = this.state;
    const rec = this.rec;
    if (!s.recording || !rec || s.busy) return null;
    s.busy = "stopping";
    this.d.store.changed();
    try {
      await this.source?.stop();
    } catch (e) {
      this.d.log(`capture stop: ${(e as Error).message}`);
    }
    this.source = null;
    let message = reason;
    try {
      const meta = rec.stop();
      this.d.log(`stopped ${meta.id}: align ${JSON.stringify(meta.align)}`);
      if (rec.failure) message ??= cutShortBy(rec.failure);
    } catch (e) {
      this.d.log(`session.json: ${(e as Error).message}`);
      message = cutShortBy(rec.failure ?? (e as Error));
      this.saveLater(rec);
    }
    try {
      await this.d.live.stop();
    } catch (e) {
      this.d.log(`live stop: ${(e as Error).message}`);
    }
    this.rec = null;
    for (const timer of [this.tick, this.disk]) if (timer) clearInterval(timer);
    this.tick = this.disk = null;
    s.recording = null;
    s.stopped = rec.id;
    s.busy = null;
    if (message) s.lastError = message;
    this.d.stopped();
    this.d.store.changed();
    this.d.meetingsChanged();
    if (message) this.d.cutShort?.(rec.id, message);
    return rec.dir;
  }
}
