import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { defaultConfig } from "../../src/core/config.js";
import { getMeeting, writeMyNotes } from "../../src/app/meetings.js";
import { LiveTerms } from "../../src/pipeline/live/terms.js";
import { RecordingSession } from "../../src/adapters/recorder/session.js";

let tmp: string;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "live-terms-"));
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

function cfgWith(glossary: string) {
  const cfg = defaultConfig();
  cfg.paths.glossaryFiles = [glossary];
  cfg.paths.lexiconFiles = [];
  return cfg;
}

describe("LiveTerms: terms edited while recording reach the live worker", () => {
  it("rebuilds the prompt and lexicon when the session's terms change, not when a group changes", () => {
    const glossary = path.join(tmp, "glossary.json");
    fs.copyFileSync(path.join(import.meta.dirname, "../fixtures/glossary.json"), glossary);
    const rec = RecordingSession.create(path.join(tmp, "rec"), { terms: [], fsync: false });
    const logs: string[] = [];
    const t = new LiveTerms(cfgWith(glossary), rec.dir, (m) => logs.push(m), 0);
    expect(t.sessionTerms).toEqual([]);
    expect(t.refresh()).toBe(false); // nothing changed

    rec.setTerms(["SkyTalk", "go live"]); // the app: a group or a term on the live screen
    expect(t.refresh()).toBe(true);
    expect(t.sessionTerms).toEqual(["SkyTalk", "go live"]);
    expect(t.prompt).toContain("go live");
    expect(logs.at(-1)).toMatch(/2 term\(s\)/);

    // A term added to a group during the meeting: the meeting holds its own copy, so nothing new.
    const g = JSON.parse(fs.readFileSync(glossary, "utf8"));
    g.terms.push({ term: "Nova Mobile", tags: ["du-an"], priority: 99 });
    fs.writeFileSync(glossary, JSON.stringify(g));
    fs.utimesSync(glossary, new Date(), new Date(Date.now() + 5000)); // mtime surely moves
    t.refresh();
    expect(t.sessionTerms).not.toContain("Nova Mobile");

    // "Bối cảnh" typed on the live screen: the next chunk's prompt starts with it.
    rec.setAbout("Họp review dự án cho SkyTalk");
    expect(t.refresh()).toBe(true);
    expect(t.prompt).toBe("Họp review dự án cho SkyTalk. Bàn về go live.");
    rec.stop();
  });

  it("a session without its own terms uses the 'core' terms", () => {
    const glossary = path.join(tmp, "glossary.json");
    fs.copyFileSync(path.join(import.meta.dirname, "../fixtures/glossary.json"), glossary);
    const rec = RecordingSession.create(path.join(tmp, "rec"), { terms: [], fsync: false });
    rec.stop();
    const meta = JSON.parse(fs.readFileSync(path.join(rec.dir, "session.json"), "utf8"));
    delete meta.terms;
    fs.writeFileSync(path.join(rec.dir, "session.json"), JSON.stringify(meta));
    const terms = new LiveTerms(cfgWith(glossary), rec.dir).sessionTerms;
    expect(terms).toEqual(expect.arrayContaining(["project", "KPI"]));
    expect(terms).not.toContain("go live");
  });

  it("checks at most every `everyMs` and keeps the terms when session.json cannot be read", () => {
    const glossary = path.join(tmp, "glossary.json");
    fs.copyFileSync(path.join(import.meta.dirname, "../fixtures/glossary.json"), glossary);
    const rec = RecordingSession.create(path.join(tmp, "rec"), { terms: ["project"], fsync: false });
    const t = new LiveTerms(cfgWith(glossary), rec.dir, () => {}, 2000);
    const before = t.prompt;
    rec.setTerms([]);
    expect(t.refresh(1)).toBe(false); // within 2s of the last check (checkedAt starts at 0)
    fs.writeFileSync(path.join(rec.dir, "session.json"), "{broken");
    expect(t.refresh(10_000)).toBe(false);
    expect(t.prompt).toBe(before);
  });
});

describe("my notes (notes.md)", () => {
  it("saves, reads back with the meeting, and removes the file when emptied", () => {
    const root = path.join(tmp, "rec");
    const rec = RecordingSession.create(root, { terms: [], fsync: false });
    expect(getMeeting(root, rec.id)!.myNotes).toBe("");
    writeMyNotes(root, rec.id, "- chốt budget Q1\n- hỏi lại SLA");
    expect(getMeeting(root, rec.id)!.myNotes).toBe("- chốt budget Q1\n- hỏi lại SLA");
    // The recorder keeps writing session.json: the notes live in their own file.
    rec.setTitle("Họp dự án");
    expect(getMeeting(root, rec.id)!.myNotes).toContain("budget");
    writeMyNotes(root, rec.id, "  \n");
    expect(fs.existsSync(path.join(rec.dir, "notes.md"))).toBe(false);
    expect(getMeeting(root, rec.id)!.myNotes).toBe("");
    expect(() => writeMyNotes(root, "2026-01-01-0000-nope", "x")).toThrow();
    rec.stop();
  });
});
