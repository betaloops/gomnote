/**
 * folders.json, voices.json, glossary.json, lexicon.json through their schemas (src/core/schema/): errors name
 * the file and the field, newer files are refused, and a file the app rewrites is never saved over when
 * it could not be read.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FolderService } from "../../src/app/folders.js";
import { Store } from "../../src/app/store.js";
import type { AppState } from "../../src/electron/ipc/views.js";
import { GlossaryRepo, LexiconRepo } from "../../src/adapters/storage/glossary.js";
import { lexiconPacks } from "../../src/core/config.js";
import { DataFileError } from "../../src/core/errors.js";
import { readGlossaryFile, readLexiconFile } from "../../src/core/schema/glossary.js";
import { emptyStore, enroll } from "../../src/domain/speaker/voices.js";
import { VoiceRepo } from "../../src/adapters/storage/voices.js";

let tmp: string;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "data-files-"));
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

const root = path.resolve(import.meta.dirname, "../..");
const write = (name: string, v: unknown) => {
  const f = path.join(tmp, name);
  fs.writeFileSync(f, typeof v === "string" ? v : JSON.stringify(v));
  return f;
};

describe("files in the repo", () => {
  it("the shipped term files and the test glossary read", () => {
    const packs = lexiconPacks(path.join(root, "data/lexicon"));
    expect(packs.length).toBeGreaterThan(0);
    for (const f of packs) expect(readLexiconFile(f).length).toBeGreaterThan(0);
    expect(readGlossaryFile(path.join(root, "data/glossary.starter.json")).terms.length).toBeGreaterThan(0);
    expect(readGlossaryFile(path.join(root, "test/fixtures/glossary.json")).terms.length).toBeGreaterThan(0);
  });
});

describe("glossary / lexicon", () => {
  it("names the bad field instead of failing somewhere later", () => {
    const f = write("glossary.json", {
      version: 1,
      terms: [
        { term: "SLA", tags: ["du-an"], priority: 80 },
        { term: "ROI", tags: "du-an", priority: "high" },
      ],
    });
    expect(() => new GlossaryRepo([f]).load()).toThrow(DataFileError);
    expect(() => new GlossaryRepo([f]).load()).toThrow(/terms\.1\.tags.*terms\.1\.priority|terms\.1\.priority.*terms\.1\.tags/s);
    const l = write("lexicon.json", { version: 1, entries: [{ term: "project", variants: "prô dếch" }] });
    expect(() => new LexiconRepo([l]).load()).toThrow(/entries\.0\.variants/);
  });

  it("refuses a file from a newer build, skips a missing one", () => {
    const f = write("glossary.json", { version: 2, terms: [] });
    expect(() => new GlossaryRepo([f]).load()).toThrow(/newer version/);
    expect(new GlossaryRepo([path.join(tmp, "none.json")]).load().tags.map((t) => t.name)).toEqual(["core"]);
  });

  it("keeps notes the user wrote in the file when the app adds a term", () => {
    const f = write("glossary.json", {
      version: 1,
      _comment: "sửa tay",
      terms: [{ term: "SLA", tags: ["du-an"], priority: 80, note: "x" }],
    });
    new GlossaryRepo([f]).addTerm("OKR");
    const back = JSON.parse(fs.readFileSync(f, "utf8"));
    expect(back._comment).toBe("sửa tay");
    expect(back.terms.find((t: { term: string }) => t.term === "SLA").note).toBe("x");
    expect(back.terms.map((t: { term: string }) => t.term)).toContain("OKR");
  });
});

describe("folders.json", () => {
  it("an unreadable file shows no folders and is not saved over", () => {
    const f = write("folders.json", "{oops");
    // FolderService only touches `folders`.
    const store = new Store({ folders: [] } as unknown as AppState);
    const svc = new FolderService(() => f, store);
    svc.load();
    expect(store.state.folders).toEqual([]);
    const r = svc.edit((list) => list.push({ id: "fabcdef1", name: "X" }));
    expect(r.ok).toBe(false);
    expect(fs.readFileSync(f, "utf8")).toBe("{oops");
  });
});

describe("voices.json", () => {
  const voice = () => {
    const s = emptyStore("campplus");
    enroll(s, "Nam", [0.6, 0.8], 30);
    return s;
  };

  it("round-trips; another model's store reads as empty", () => {
    const f = path.join(tmp, "voices.json");
    expect(new VoiceRepo(f, "campplus").load().voices).toEqual([]);
    new VoiceRepo(f, "campplus").save(voice());
    expect(new VoiceRepo(f, "campplus").load().voices.map((v) => v.name)).toEqual(["Nam"]);
    expect(new VoiceRepo(f, "other").load().voices).toEqual([]);
  });

  it("a broken file: matching goes on without voices, saving refuses", () => {
    const f = write("voices.json", { version: 1, model: "campplus", voices: [{ id: "v1", name: "Nam", centroid: "?" }] });
    expect(new VoiceRepo(f, "campplus").load().voices).toEqual([]);
    expect(() => new VoiceRepo(f, "campplus").loadForWrite()).toThrow(/voices\.0\.centroid/);
  });
});
