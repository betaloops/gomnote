/**
 * Session folders on disk (the session repository):
 *
 *   <recordingsDir>/<YYYY-MM-DD-HHmm>/
 *     session.json        status, parts, warnings, drift stats, terms (core/schema/session.ts)
 *     me.opus  them.opus  part 0
 *     me.1.opus …         part N after a crash-restart (stitched by `join`)
 *     notes.md            "Ghi chú của tôi"
 *     source.*            imported meetings: the original audio, one mixed track
 *
 * While recording, session.json belongs to the RecordingSession (adapters/recorder/session.ts).
 *
 * The functions work on one session folder (the recorder, the pipeline and the CLI are given a folder);
 * SessionRepo is the recordings folder as a whole, addressed by session id (the app).
 */
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { MeetingLanguage } from "../../core/asr.js";
import { APP } from "../../core/app.js";
import { emptyStats, type SessionMeta } from "../../core/data.js";
import type { RecorderTrack } from "../../core/recorder.js";
import { parseWith, readJsonFile } from "../../core/schema/data-file.js";
import { parseSession, SessionSchema } from "../../core/schema/session.js";
import { replaceFile } from "./replace.js";

export function partFile(dir: string, track: RecorderTrack, n: number): string {
  return path.join(dir, n === 0 ? `${track}.opus` : `${track}.${n}.opus`);
}

/**
 * Read and check session.json (core/schema/session.ts): a bad file is a DataFileError naming the field.
 * `note` is relative to the session folder on disk and absolute in memory: only this function and writeSession
 * know the stored form. An absolute path on disk (older files) is taken as it is.
 */
export function readSession(dir: string): SessionMeta {
  const file = path.join(dir, "session.json");
  const meta = parseSession(readJsonFile(file), file);
  if (meta.note) meta.note = path.resolve(dir, meta.note);
  return meta;
}

/** Checked before writing too: a bug must not leave a session.json that no reader accepts. */
export function writeSession(dir: string, meta: SessionMeta): void {
  const file = path.join(dir, "session.json");
  parseWith(SessionSchema, meta, file);
  const stored = meta.note ? { ...meta, note: path.relative(dir, meta.note) } : meta;
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(stored, null, 2));
  replaceFile(`${file}.tmp`, file);
}

/** "Ghi chú của tôi": the user's notes, own file in the session folder (session.json belongs to the recorder). */
const USER_NOTES_FILE = "notes.md";

/** The session's user notes; "" when none. */
export function readUserNotes(dir: string): string {
  try {
    return fs.readFileSync(path.join(dir, USER_NOTES_FILE), "utf8");
  } catch {
    return "";
  }
}

/** Save the user's notes (atomic: temp file + rename). Blank = remove the file. */
export function writeUserNotes(dir: string, text: string): void {
  const file = path.join(dir, USER_NOTES_FILE);
  if (!text.trim()) fs.rmSync(file, { force: true });
  else {
    fs.writeFileSync(`${file}.tmp`, text);
    replaceFile(`${file}.tmp`, file);
  }
}

/** A session folder exists at `dir` (it has a session.json). */
export function hasSession(dir: string): boolean {
  return fs.existsSync(path.join(dir, "session.json"));
}

export function updateSession(dir: string, patch: Partial<SessionMeta>): SessionMeta {
  const meta = { ...readSession(dir), ...patch };
  writeSession(dir, meta);
  return meta;
}

/** Folder name of a session started at `d`: YYYY-MM-DD-HHmm, local time. */
export function stamp(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}

/** Session ids are folder names we generate (YYYY-MM-DD-HHmm[-n]); anything else is refused. */
export function isSessionId(id: unknown): id is string {
  return typeof id === "string" && /^[0-9A-Za-z][0-9A-Za-z_-]{0,63}$/.test(id);
}

/** The recordings folder: one session folder per meeting, by id. */
export class SessionRepo {
  constructor(readonly root: string) {}

  /** Folder of session `id` (it may not exist). A malformed id throws. */
  dir(id: string): string {
    if (!isSessionId(id)) throw new Error(`bad meeting id: ${String(id)}`);
    return path.join(this.root, id);
  }

  has(id: string): boolean {
    return hasSession(this.dir(id));
  }

  read(id: string): SessionMeta {
    return readSession(this.dir(id));
  }

  write(id: string, meta: SessionMeta): void {
    writeSession(this.dir(id), meta);
  }

  update(id: string, patch: Partial<SessionMeta>): SessionMeta {
    return updateSession(this.dir(id), patch);
  }

  userNotes(id: string): string {
    return readUserNotes(this.dir(id));
  }

  setUserNotes(id: string, text: string): void {
    writeUserNotes(this.dir(id), text);
  }

  /** Every session, newest first. An unreadable session.json leaves that meeting out (logged). */
  list(): { dir: string; meta: SessionMeta }[] {
    const root = this.root;
    if (!fs.existsSync(root)) return [];
    const out: { dir: string; meta: SessionMeta }[] = [];
    for (const name of fs.readdirSync(root)) {
      const dir = path.join(root, name);
      if (!fs.existsSync(path.join(dir, "session.json"))) continue;
      try {
        out.push({ dir, meta: readSession(dir) });
      } catch (e) {
        // Unreadable or invalid session.json: the meeting is left out of the list, so say which and why.
        console.warn(`skipping session ${name}: ${(e as Error).message}`);
      }
    }
    return out.sort((a, b) => b.meta.createdAt.localeCompare(a.meta.createdAt));
  }

  /**
   * Sessions written before `uid` existed get one; writing them also makes their `note` path relative. Returns how
   * many. At app start only: while recording, session.json belongs to the recorder.
   */
  addMissingUids(): number {
    const old = this.list().filter((s) => !s.meta.uid);
    for (const { dir } of old) updateSession(dir, { uid: randomUUID() });
    return old.length;
  }

  /**
   * Meetings of a deleted folder go back to "Chưa phân loại" (nothing is deleted). `skip`: the session being
   * recorded, whose session.json the recorder owns (it is changed through it). Returns the ids changed.
   */
  unfile(folderId: string, skip?: string): string[] {
    const out: string[] = [];
    for (const { dir, meta } of this.list()) {
      if (meta.folder !== folderId || meta.id === skip) continue;
      updateSession(dir, { folder: undefined });
      out.push(meta.id);
    }
    return out;
  }

  /** A session folder for an existing audio file (one mixed track, copied in). Returns the folder. */
  importFile(file: string, o: { durationSec: number; language?: MeetingLanguage; title?: string; terms: string[]; now?: number }): string {
    const root = this.root;
    const now = o.now ?? Date.now();
    fs.mkdirSync(root, { recursive: true });
    let id = stamp(new Date(now));
    for (let i = 2; fs.existsSync(path.join(root, id)); i++) id = `${stamp(new Date(now))}-${i}`;
    const dir = path.join(root, id);
    fs.mkdirSync(dir);
    const source = `source${path.extname(file).toLowerCase()}`;
    fs.copyFileSync(file, path.join(dir, source));
    writeSession(dir, {
      version: 1,
      app: APP.id,
      id,
      uid: randomUUID(),
      createdAt: new Date(now).toISOString(),
      status: "stopped",
      ...(o.language ? { language: o.language } : {}),
      terms: o.terms,
      title: o.title,
      parts: [{ n: 0, startEpochMs: now, endEpochMs: now + Math.round(o.durationSec * 1000) }],
      warnings: [],
      align: { me: emptyStats(), them: emptyStats() },
      source,
    });
    return dir;
  }
}
