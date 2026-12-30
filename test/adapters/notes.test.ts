/** Where a note is written (src/adapters/storage/notes.ts): two meetings never share a file. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NoteRepo } from "../../src/adapters/storage/notes.js";

let tmp: string;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "notes-"));
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe("NoteRepo.pathForSession", () => {
  it("named after the session, so two sessions made into notes in the same minute stay apart", () => {
    const repo = new NoteRepo(tmp);
    expect(repo.pathForSession({ id: "2026-12-30-0930" })).toBe(path.join(tmp, "2026-12-30-0930.md"));
    expect(repo.pathForSession({ id: "2026-12-29-1400" })).toBe(path.join(tmp, "2026-12-29-1400.md"));
  });

  it("a session that has a note keeps it, whatever its name; one whose file is gone gets its own name", () => {
    const repo = new NoteRepo(tmp);
    const old = path.join(tmp, "2026-12-30-2336-me.md");
    expect(repo.pathForSession({ id: "2026-12-30-0930", note: old })).toBe(path.join(tmp, "2026-12-30-0930.md"));
    fs.writeFileSync(old, "# note");
    expect(repo.pathForSession({ id: "2026-12-30-0930", note: old })).toBe(old);
  });
});

describe("NoteRepo.claimPath", () => {
  it("skips a name when any file of its note is there", () => {
    const repo = new NoteRepo(tmp);
    fs.writeFileSync(path.join(tmp, "a.md"), "");
    fs.writeFileSync(path.join(tmp, "a-2.note.json"), "{}");
    expect(repo.claimPath("a")).toBe(path.join(tmp, "a-3.md"));
  });

  it("a claimed name is taken before the note is written, and free again when the run failed", () => {
    const repo = new NoteRepo(path.join(tmp, "new"));
    const first = repo.claimPath("b");
    expect(path.basename(repo.claimPath("b"))).toBe("b-2.md");
    repo.releasePath(first);
    expect(repo.claimPath("b")).toBe(first);
  });
});
