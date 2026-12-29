/**
 * The recording: one at a time. A RecordingSession (files, session.json) fed by a RecorderSource (the hidden
 * capture window, or audio-mock), plus its near-live worker. The window sees it as AppState.recording / busy.
 * Stopping only stops: the meeting waits, for as long as it takes, until the user continues it (a new part of the same
 * meeting) or has its notes made (app/meeting-service.ts).
 */
import type { MeetingLanguage } from "../core/asr.js";
import { t } from "../core/i18n/index.js";
import type { RecorderMessage, RecorderSource } from "../core/recorder.js";
import { RecordingSession } from "../adapters/recorder/session.js";
import { updateSession } from "../adapters/storage/sessions.js";
import type { LiveWorker } from "./live.js";
import type { Store } from "./store.js";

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
  /** Template to suggest for a meeting starting at `startMs` (earlier meetings at the same time); null = none. */
  suggestTemplate?: (startMs: number) => string | null;
  log: (m: string) => void;
  /** Tray timer redraw. */
  tickMs?: number;
}

export class RecordingController {
  private rec: RecordingSession | null = null;
  private source: RecorderSource | null = null;
  private tick: NodeJS.Timeout | null = null;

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
      rec.onLevel = (me, them) => this.d.levels(me, them);
      this.source = this.d.makeSource();
      this.d.log(`recording → ${rec.dir} (part ${rec.part}, source ${this.source.label})`);
      await this.source.start(rec, rec.startEpochMs);
      this.d.live.start(rec.dir, rec.part);
      this.tick = setInterval(() => this.d.store.changed(), this.d.tickMs ?? 1000);
      s.busy = null;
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
        this.rec.stop();
        // A meeting that could not be continued still has what was recorded before.
        if (o.resumeDir) s.stopped = this.rec.id;
        else updateSession(this.rec.dir, { status: "failed", error: msg });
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

  /** Resolves with the session folder, or null when nothing was being recorded. */
  async stop(): Promise<string | null> {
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
    const meta = rec.stop();
    await this.d.live.stop();
    this.d.log(`stopped ${meta.id}: align ${JSON.stringify(meta.align)}`);
    this.rec = null;
    if (this.tick) clearInterval(this.tick);
    this.tick = null;
    s.recording = null;
    s.stopped = meta.id;
    s.busy = null;
    this.d.stopped();
    this.d.store.changed();
    this.d.meetingsChanged();
    return rec.dir;
  }
}
