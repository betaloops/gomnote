import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createFolder, deleteFolder, isFolderId, normalizeFolderName, renameFolder } from "../../src/domain/folders/folders.js";
import { FolderRepo } from "../../src/adapters/storage/folders.js";
import type { Folder } from "../../src/core/data.js";
import { getMeeting, listMeetings, setMeetingFolder } from "../../src/app/meetings.js";
import { RecordingSession } from "../../src/adapters/recorder/session.js";
import { readSession, SessionRepo } from "../../src/adapters/storage/sessions.js";

let tmp: string;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "folders-test-"));
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe("folder list", () => {
  it("creates folders with an id", () => {
    const list: Folder[] = [];
    const a = createFolder(list, "  Vận hành  ");
    const b = createFolder(list, "Sales");
    expect(isFolderId(a.id)).toBe(true);
    expect(a).toEqual({ id: a.id, name: "Vận hành" });
    expect(b.id).not.toBe(a.id);
    expect(list.map((f) => f.name)).toEqual(["Vận hành", "Sales"]);
  });

  it("refuses empty, too long and duplicate names (case-insensitive, Vietnamese)", () => {
    const list: Folder[] = [];
    createFolder(list, "Vận hành");
    expect(() => createFolder(list, "   ")).toThrow(/empty/);
    expect(() => createFolder(list, "x".repeat(61))).toThrow(/60/);
    expect(() => createFolder(list, "VẬN HÀNH")).toThrow(/already exists/);
    expect(normalizeFolderName("a\n\tb")).toBe("a b");
  });

  it("renames (not onto another folder's name), deletes", () => {
    const list: Folder[] = [];
    const a = createFolder(list, "Vận hành");
    createFolder(list, "Sales");
    expect(() => renameFolder(list, a.id, "sales")).toThrow(/already exists/);
    renameFolder(list, a.id, "Vận hành VN");
    expect(list[0]!.name).toBe("Vận hành VN");
    renameFolder(list, a.id, "vận hành vn"); // its own name, other case: fine
    deleteFolder(list, a.id);
    expect(list.map((f) => f.name)).toEqual(["Sales"]);
    expect(() => deleteFolder(list, a.id)).toThrow(/not found/);
  });

  it("round-trips through folders.json and drops broken entries", () => {
    const file = path.join(tmp, "folders.json");
    expect(new FolderRepo(file).load()).toEqual([]);
    const list: Folder[] = [];
    createFolder(list, "Vận hành");
    new FolderRepo(file).save(list);
    expect(new FolderRepo(file).load()).toEqual(list);
    // Field lạ (`color`, `tags`) không làm hỏng file: vẫn đọc được, bị bỏ qua.
    fs.writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        folders: [...list, { id: "../x", name: "bad" }, { id: "fabcdef12", name: "Ok", color: 99, tags: ["a b", "web"] }],
      }),
    );
    const back = new FolderRepo(file).load();
    expect(back.map((f) => f.name)).toEqual(["Vận hành", "Ok"]);
    expect(back[1]).toEqual({ id: "fabcdef12", name: "Ok" });
    // A file that cannot be read is an error, not "no folders" (the next save would overwrite it).
    fs.writeFileSync(file, "{oops");
    expect(() => new FolderRepo(file).load()).toThrow(/invalid JSON/);
  });
});

describe("meetings in folders", () => {
  const session = (o: { folder?: string; terms?: string[]; now: number }) => {
    const rec = RecordingSession.create(tmp, { terms: o.terms ?? [], folder: o.folder, now: o.now, fsync: false });
    rec.stop(o.now + 60_000);
    return rec;
  };

  it("keeps the folder in session.json and shows it in the list", () => {
    const a = session({ folder: "fabc123", terms: ["project"], now: Date.UTC(2026, 11, 1, 9) });
    const b = session({ now: Date.UTC(2026, 11, 1, 10) });
    expect(readSession(a.dir).folder).toBe("fabc123");
    expect("folder" in readSession(b.dir)).toBe(false);
    const list = listMeetings(tmp);
    expect(list.find((m) => m.id === a.id)?.folder).toBe("fabc123");
    expect(list.find((m) => m.id === b.id)?.folder).toBeNull();
  });

  it("moves a meeting without touching the rest of session.json", () => {
    const a = session({ terms: ["project"], now: Date.UTC(2026, 11, 1, 9) });
    const before = readSession(a.dir);
    setMeetingFolder(tmp, a.id, "fabc123");
    expect(getMeeting(tmp, a.id)).toMatchObject({ folder: "fabc123", terms: ["project"] });
    setMeetingFolder(tmp, a.id, null);
    const after = readSession(a.dir);
    expect(after.folder).toBeUndefined();
    expect(after.parts).toEqual(before.parts);
    expect(after.status).toBe(before.status);
  });

  it("deleting a folder sends its meetings to 'Chưa phân loại', skipping the one being recorded", () => {
    const a = session({ folder: "fabc123", now: Date.UTC(2026, 11, 1, 9) });
    const b = session({ folder: "fabc123", now: Date.UTC(2026, 11, 1, 10) });
    const c = session({ folder: "fother1", now: Date.UTC(2026, 11, 1, 11) });
    expect(new SessionRepo(tmp).unfile("fabc123", b.id)).toEqual([a.id]);
    expect(readSession(a.dir).folder).toBeUndefined();
    expect(readSession(b.dir).folder).toBe("fabc123");
    expect(readSession(c.dir).folder).toBe("fother1");
  });

  it("the recorder changes folder and terms through its own copy of session.json", () => {
    const rec = RecordingSession.create(tmp, { terms: ["project"], now: Date.UTC(2026, 11, 1, 9), fsync: false });
    rec.setFolder("fabc123");
    rec.setTerms(["team building"]);
    rec.stop(Date.UTC(2026, 11, 1, 9, 1));
    expect(readSession(rec.dir)).toMatchObject({ folder: "fabc123", terms: ["team building"], status: "stopped" });
  });
});
