/**
 * Notes on disk (the note repository). One meeting's note is a family of files in the notes folder:
 *
 *   <name>.md          the note people open (Obsidian, Notion import): summary, "Ghi chú của tôi", transcript
 *   <name>.note.json   its structured twin (core/data.ts NoteJson, core/schema/note.ts), what the app reads
 *   <name>.voices/     voice samples per version (<id>/S<n>.wav; older notes: loose in the folder)
 *   <name>.run.json    run log of the last pipeline run
 *
 * session.json `note` points at the .md (stored relative to the session folder, absolute once read:
 * adapters/storage/sessions.ts): a note is addressed by its absolute path, which may be outside
 * the notes folder of this run (a moved folder is relinked at start, app/startup.ts). Rendering is
 * domain/output/markdown.ts; this module only reads and writes.
 */
import fs from "node:fs";
import path from "node:path";
import type { NoteJson, SummaryVersion } from "../../core/data.js";
import { readNoteJsonFile } from "../../core/schema/note.js";
import { DataFileError } from "../../core/errors.js";
import { renderNoteFromJson } from "../../domain/output/markdown.js";
import { replaceFile } from "./replace.js";

/** Never half a file: written beside it, then moved over it. */
function replace(file: string, text: string): void {
  fs.writeFileSync(`${file}.tmp`, text);
  replaceFile(`${file}.tmp`, file);
}

const runLogPath = (md: string) => md.replace(/\.md$/, ".run.json");

export class NoteRepo {
  /**
   * `dir`: the notes folder (config paths.outputDir), where new notes go. Reading and editing a note need
   * only its path, so callers that never place a note leave it out.
   */
  constructor(readonly dir?: string) {}

  /** Where the note of session `id` is written. */
  pathFor(id: string): string {
    if (!this.dir) throw new Error("NoteRepo: no notes folder");
    return path.join(this.dir, `${id}.md`);
  }

  /**
   * A new note's path, for a run that belongs to no session: never one that is taken (`<name>-2.md`…). Taken at once by
   * an empty run.json, which the run overwrites at its end: another run started meanwhile gets the next name.
   */
  claimPath(name: string): string {
    for (let n = 1; ; n++) {
      const md = this.pathFor(n === 1 ? name : `${name}-${n}`);
      if (this.files(md).length) continue;
      fs.mkdirSync(path.dirname(md), { recursive: true });
      try {
        fs.writeFileSync(runLogPath(md), "", { flag: "wx" });
        return md;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      }
    }
  }

  /** The run failed: its name is free again, unless it wrote something. */
  releasePath(md: string): void {
    const f = runLogPath(md);
    if (fs.existsSync(f) && fs.statSync(f).size === 0) fs.rmSync(f);
  }

  /** Where a session's note goes: the file it already has (a new run is a version of it), else one named after the session. */
  pathForSession(meta: { id: string; note?: string }): string {
    return meta.note && fs.existsSync(meta.note) ? meta.note : this.pathFor(meta.id);
  }

  jsonPath(md: string): string {
    return `${md.replace(/\.md$/, "")}.note.json`;
  }

  /** WAV samples of a note's speakers (for listening before naming): <note>.voices/<id>.wav */
  clipDir(md: string): string {
    return `${md.replace(/\.md$/, "")}.voices`;
  }

  /** Voice samples of a version's run, or null when that run's samples were not kept. */
  versionClipDir(md: string, v: SummaryVersion | undefined): string | null {
    return v?.clips === undefined ? null : path.join(this.clipDir(md), v.clips);
  }

  /** Voice samples of a version that was replaced. "" = samples of an older note, loose in the folder. */
  removeClips(md: string, v: SummaryVersion): void {
    const dir = this.versionClipDir(md, v);
    if (!dir) return;
    if (v.clips) {
      fs.rmSync(dir, { recursive: true, force: true });
      return;
    }
    for (const f of fs.existsSync(dir) ? fs.readdirSync(dir) : []) if (f.endsWith(".wav")) fs.rmSync(path.join(dir, f), { force: true });
  }

  /** The note's JSON twin, checked (core/schema/note.ts). Missing or invalid → throws (DataFileError names the field). */
  read(md: string): NoteJson {
    return readNoteJsonFile(this.jsonPath(md));
  }

  /** Like `read`, but a missing or invalid file is null (`onInvalid` hears why, when the file exists but is not valid). */
  tryRead(md: string | undefined, onInvalid?: (e: DataFileError) => void): NoteJson | null {
    if (!md) return null;
    try {
      return this.read(md);
    } catch (e) {
      if (e instanceof DataFileError) onInvalid?.(e);
      return null;
    }
  }

  writeJson(md: string, j: NoteJson): void {
    replace(this.jsonPath(md), JSON.stringify(j, null, 2));
  }

  /** After an edit of note.json (speaker named, item ticked, version chosen): both files, the .md only when renderable. */
  save(md: string, j: NoteJson, myNotes: string): void {
    this.writeJson(md, j);
    if (j.sources) replace(md, renderNoteFromJson(j, myNotes));
  }

  /**
   * Write the .md again from note.json (user's notes changed, or changed while the note was being made).
   * False when there is nothing to render from (no note.json, or one written before `sources` existed).
   */
  rewriteMarkdown(md: string, myNotes: string): boolean {
    const jsonPath = this.jsonPath(md);
    if (!fs.existsSync(jsonPath)) return false;
    const j = readNoteJsonFile(jsonPath);
    if (!j.sources) return false;
    replace(md, renderNoteFromJson(j, myNotes));
    return true;
  }

  /** Files of a note that exist (for moving a meeting to the Trash). */
  files(md: string): string[] {
    return [md, this.jsonPath(md), md.replace(/\.md$/, ".run.json"), this.clipDir(md)].filter((f) => fs.existsSync(f));
  }
}
