/**
 * One recording session = one folder (layout: adapters/storage/sessions.ts).
 *
 * The session is the RecorderSink: whatever produces RecorderMessages
 * (in-process desktopCapturer today, a native helper later) feeds it.
 */
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { MeetingLanguage } from "../../core/asr.js";
import { APP } from "../../core/app.js";
import { sessionLanguage } from "../../domain/lang/meeting-language.js";
import { TrackAligner } from "../../domain/recorder/aligner.js";
import { nextPart, partOffsetMs } from "../../domain/recorder/parts.js";
import { emptyStats, type SessionMeta } from "../../core/data.js";
import type { RecorderMessage, RecorderSink, RecorderTrack, WarnCode } from "../../core/recorder.js";
import { closeOpenParts } from "./join.js";
import { OpusTrackWriter, SAMPLE_RATE, TAG } from "./opus-writer.js";
import { partFile, readSession, writeSession, stamp } from "../storage/sessions.js";

export const TRACKS: RecorderTrack[] = ["me", "them"];

export class RecordingSession implements RecorderSink {
  readonly part: number;
  readonly startEpochMs: number;
  /** Meeting time (ms) at which this part starts: 0 for a new meeting. */
  readonly offsetMs: number;
  private meta: SessionMeta;
  private writers: Record<RecorderTrack, OpusTrackWriter>;
  private aligners: Record<RecorderTrack, TrackAligner>;
  private stopped = false;
  private lastWarn = new Map<WarnCode, number>();

  onLevel?: (me: number, them: number) => void;
  onWarn?: (code: WarnCode) => void;

  /** New session folder. */
  static create(
    root: string,
    o: { terms: string[]; language?: MeetingLanguage; title?: string; folder?: string; now?: number; fsync?: boolean },
  ): RecordingSession {
    const now = o.now ?? Date.now();
    fs.mkdirSync(root, { recursive: true });
    let id = stamp(new Date(now));
    for (let i = 2; fs.existsSync(path.join(root, id)); i++) id = `${stamp(new Date(now))}-${i}`;
    const dir = path.join(root, id);
    fs.mkdirSync(dir);
    const meta: SessionMeta = {
      version: 1,
      app: APP.id,
      id,
      uid: randomUUID(),
      createdAt: new Date(now).toISOString(),
      status: "recording",
      ...(o.language ? { language: o.language } : {}),
      terms: o.terms,
      ...(o.folder ? { folder: o.folder } : {}),
      title: o.title,
      parts: [],
      warnings: [],
      align: { me: emptyStats(), them: emptyStats() },
    };
    return new RecordingSession(dir, meta, now, o.fsync);
  }

  /** Continue a stopped or interrupted session in a new part (me.N.opus). A break after a stop is left out (domain/recorder/parts.ts). */
  static resume(dir: string, o: { now?: number; fsync?: boolean } = {}): RecordingSession {
    const meta = readSession(dir);
    const stopped = meta.status !== "recording";
    meta.parts = closeOpenParts(dir, meta.parts);
    meta.status = "recording";
    return new RecordingSession(dir, meta, o.now ?? Date.now(), o.fsync, stopped);
  }

  private constructor(
    readonly dir: string,
    meta: SessionMeta,
    now: number,
    fsync?: boolean,
    stopped = false,
  ) {
    this.meta = meta;
    const part = nextPart(meta.parts, now, stopped);
    meta.parts.push(part);
    this.part = part.n;
    this.startEpochMs = now;
    this.offsetMs = partOffsetMs(meta.parts, part.n);
    const mk = (track: RecorderTrack) =>
      new OpusTrackWriter(
        partFile(dir, track, this.part),
        { [TAG.start]: String(now), [TAG.track]: track, [TAG.part]: String(this.part) },
        { fsync },
      );
    this.writers = { me: mk("me"), them: mk("them") };
    const rate = { rate: SAMPLE_RATE, toleranceMs: 150 };
    this.aligners = { me: new TrackAligner(this.writers.me, rate), them: new TrackAligner(this.writers.them, rate) };
    writeSession(dir, meta);
  }

  get id(): string {
    return this.meta.id;
  }

  get language(): MeetingLanguage {
    return sessionLanguage(this.meta);
  }

  get folder(): string | undefined {
    return this.meta.folder;
  }

  get terms(): string[] {
    return this.meta.terms ?? [];
  }

  onMessage(msg: RecorderMessage, pcm?: Float32Array): void {
    if (this.stopped) return;
    switch (msg.t) {
      case "pcm":
        if (!pcm) return;
        this.aligners[msg.track].push(msg.ms, pcm);
        return;
      case "level":
        this.onLevel?.(msg.me, msg.them);
        return;
      case "warn": {
        const now = Date.now();
        const last = this.lastWarn.get(msg.code) ?? 0;
        this.lastWarn.set(msg.code, now);
        if (now - last < 10_000) return; // same warning repeating
        this.meta.warnings.push({ code: msg.code, part: this.part, ms: now - this.startEpochMs });
        writeSession(this.dir, this.meta);
        this.onWarn?.(msg.code);
        return;
      }
    }
  }

  /** The session owns session.json while recording; renames go through it. */
  setTitle(title: string | undefined): void {
    this.meta.title = title;
    writeSession(this.dir, this.meta);
  }

  /** Folder and terms, like the title. The live worker re-reads the terms from session.json (pipeline/live/terms.ts). */
  setFolder(folder: string | undefined): void {
    this.meta.folder = folder;
    writeSession(this.dir, this.meta);
  }

  /** Summary template the user chose (session.json `template`, read when the notes are made); undefined = none. */
  setTemplate(template: string | undefined): void {
    this.meta.template = template;
    writeSession(this.dir, this.meta);
  }

  get template(): string | undefined {
    return this.meta.template;
  }

  /** "Keep only on this computer" (session.json `localOnly`). */
  setLocalOnly(on: boolean): void {
    this.meta.localOnly = on || undefined;
    writeSession(this.dir, this.meta);
  }

  /** The template suggested for this meeting (SessionMeta.templateSuggest); undefined clears it. */
  setTemplateSuggest(s: SessionMeta["templateSuggest"]): void {
    this.meta.templateSuggest = s;
    writeSession(this.dir, this.meta);
  }

  get templateSuggest(): SessionMeta["templateSuggest"] {
    return this.meta.templateSuggest;
  }

  /**
   * The meeting's context sentence (`about`): the live worker re-reads it with the terms. `auto`: the best guess, used
   * without the user. `options`: the guesses offered (unchanged when omitted).
   */
  setAbout(about: string | undefined, auto = false, options?: { about: string; score: number }[]): void {
    this.meta.about = about;
    if (auto && about) this.meta.aboutAuto = true;
    else delete this.meta.aboutAuto;
    if (options) this.meta.aboutOptions = options.length ? options : undefined;
    writeSession(this.dir, this.meta);
  }

  get aboutOptions(): { about: string; score: number }[] {
    return this.meta.aboutOptions ?? [];
  }

  get about(): string {
    return this.meta.about ?? "";
  }

  get aboutAuto(): boolean {
    return !!this.meta.aboutAuto;
  }

  /** Terms heard, first in the prompt's "Bàn về …" (SessionMeta.heardTerms). */
  setHeardTerms(terms: string[]): void {
    if (terms.length) this.meta.heardTerms = terms;
    else delete this.meta.heardTerms;
    writeSession(this.dir, this.meta);
  }

  get heardTerms(): string[] {
    return this.meta.heardTerms ?? [];
  }

  setTerms(terms: string[]): void {
    this.meta.terms = terms;
    writeSession(this.dir, this.meta);
  }

  /** Close both files at the same meeting time and mark the session stopped. */
  stop(now = Date.now()): SessionMeta {
    if (this.stopped) return this.meta;
    this.stopped = true;
    const ms = now - this.startEpochMs;
    for (const t of TRACKS) {
      this.aligners[t].padTo(ms);
      this.writers[t].close();
      const a = this.meta.align[t];
      const s = this.aligners[t].stats;
      a.pads += s.pads;
      a.padSamples += s.padSamples;
      a.drops += s.drops;
      a.dropSamples += s.dropSamples;
    }
    const p = this.meta.parts.find((x) => x.n === this.part)!;
    p.endEpochMs = now;
    this.meta.status = "stopped";
    writeSession(this.dir, this.meta);
    return this.meta;
  }
}
