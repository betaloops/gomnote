/**
 * A meeting's files as sync sees them (docs/design/sync.md): find them, tell whether they changed, read, write. Everything
 * goes through the repos. Synchronous on purpose: between checking that nothing changed and writing, nothing else in the
 * app can run. Which meeting may be touched now is the engine's question (sync-engine.ts).
 */
import fs from "node:fs";
import path from "node:path";
import type { NoteJson, SessionMeta } from "../core/data.js";
import { DataFileError } from "../core/errors.js";
import type { Built, MeetingFiles } from "../domain/sync/parts.js";
import { trackParts } from "../adapters/recorder/join.js";
import { NoteRepo } from "../adapters/storage/notes.js";
import { hasSession, readSession, readUserNotes, SessionRepo, stamp, writeSession, writeUserNotes } from "../adapters/storage/sessions.js";
import { TRACKS } from "../adapters/recorder/session.js";

export interface Found {
  dir: string;
  meta: SessionMeta;
}

const notes = new NoteRepo();

/** Meetings here by `uid`. Not self-tests, nor meetings from before `uid` (they get one at the next start). */
export function findMeetings(root: string): Map<string, Found[]> {
  const out = new Map<string, Found[]>();
  for (const s of new SessionRepo(root).list()) {
    if (!s.meta.uid || s.meta.title === "selftest") continue;
    out.set(s.meta.uid, [...(out.get(s.meta.uid) ?? []), s]);
  }
  return out;
}

/** As it is now; null = its folder is gone. */
export const findAgain = (f: Found): Found | null => (hasSession(f.dir) ? { dir: f.dir, meta: readSession(f.dir) } : null);

export function hasRecording(f: Found): boolean {
  if (f.meta.source) return fs.existsSync(path.join(f.dir, f.meta.source));
  return TRACKS.some((t) => trackParts(f.dir, t).length > 0);
}

/** Time and size of the files that hold what is synced. */
export function signature(f: Found): string {
  const of = (file: string) => {
    const s = fs.statSync(file, { throwIfNoEntry: false });
    return s ? `${s.mtimeMs}/${s.size}` : "-";
  };
  const { note } = f.meta;
  return [path.join(f.dir, "session.json"), path.join(f.dir, "notes.md"), ...(note ? [notes.jsonPath(note)] : [])].map(of).join(" ");
}

/** The note's JSON exists. */
export const hasNote = (f: Found): boolean => !!f.meta.note && fs.existsSync(notes.jsonPath(f.meta.note));

/** `sig` is from before reading. A note.json that cannot be read throws its DataFileError; one that is gone is null. */
export function readMeeting(f: Found): MeetingFiles & { sig: string } {
  const sig = signature(f);
  let note: NoteJson | null = null;
  if (f.meta.note) {
    try {
      note = notes.read(f.meta.note);
    } catch (e) {
      if (e instanceof DataFileError || (e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
  }
  return { meta: f.meta, note, mine: readUserNotes(f.dir), sig };
}

/** A folder name and note name nobody uses yet, as for a recording made at `at`. */
export function freeId(root: string, notesDir: string, at: string): string {
  const repo = new NoteRepo(notesDir);
  const base = stamp(new Date(Date.parse(at) || 0));
  for (let i = 1; ; i++) {
    const id = i === 1 ? base : `${base}-${i}`;
    if (!fs.existsSync(path.join(root, id)) && !repo.files(repo.pathFor(id)).length) return id;
  }
}

/** Writes a meeting. `f` null = new: a crash in between leaves a meeting whose note is missing, which is then fetched again. */
export function writeMeeting(f: Found | null, b: Built, o: { root: string; notesDir: string; mineChanged: boolean }): Found {
  const dir = f?.dir ?? path.join(o.root, b.meta.id);
  const md = f?.meta.note ?? new NoteRepo(o.notesDir).pathFor(b.meta.id);
  if (!f) {
    fs.mkdirSync(dir, { recursive: true });
    writeSession(dir, b.meta);
  }
  fs.mkdirSync(path.dirname(md), { recursive: true });
  if (o.mineChanged) writeUserNotes(dir, b.mine);
  notes.save(md, b.note, b.mine);
  const meta = { ...b.meta, note: md };
  writeSession(dir, meta);
  for (const v of b.dropped) if (!b.note.summaries.some((k) => k.clips === v.clips)) notes.removeClips(md, v);
  return { dir, meta };
}

/** Files of a meeting, for the Trash. `except`: a meeting that uses the same note files. */
export function filesOf(f: Found, except?: Found): string[] {
  const own = f.meta.note && f.meta.note !== except?.meta.note ? notes.files(f.meta.note) : [];
  return [...own, f.dir];
}

/** A folder put back from the Trash while its name was taken gets another one ("… 2"): back to its id once that is free. */
export function renameToId(root: string, f: Found): Found {
  const want = path.join(root, f.meta.id);
  if (path.resolve(want) === path.resolve(f.dir) || fs.existsSync(want)) return f;
  fs.renameSync(f.dir, want);
  // `note` is stored relative to the folder: same parent, so it still fits.
  return { ...f, dir: want };
}
