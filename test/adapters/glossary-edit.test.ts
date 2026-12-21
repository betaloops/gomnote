import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { USER_TERM_PRIORITY, GlossaryRepo } from "../../src/adapters/storage/glossary.js";
import { selectTerms } from "../../src/domain/lang/glossary.js";
import { TermExistsError } from "../../src/core/errors.js";

let tmp: string;
let files: string[];
const seed = path.resolve("test/fixtures/glossary.json");
const overlay = () => files[1]!;
const read = () =>
  JSON.parse(fs.readFileSync(overlay(), "utf8")) as Record<string, unknown> & {
    terms: { term: string; tags: string[]; priority: number }[];
  };

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "gloss-edit-"));
  files = [seed, path.join(tmp, "data", "glossary.json")];
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

const privateOverlay = () => {
  fs.mkdirSync(path.dirname(overlay()), { recursive: true });
  fs.writeFileSync(
    overlay(),
    `{
  "version": 1,
  "_comment": "Thuật ngữ riêng của team.",
  "terms": [
    { "term": "onboarding", "tags": ["core"], "priority": 97 },
    { "term": "QA", "tags": ["core"], "priority": 58 }
  ]
}
`,
  );
};

describe("glossary edits (one list, no groups)", () => {
  it("adds a term to the user's file, keeping its other fields, one line per term", () => {
    privateOverlay();
    expect(new GlossaryRepo(files).addTerm("  SkyTalk  ")).toBe("SkyTalk");
    const o = read();
    expect(o._comment).toBe("Thuật ngữ riêng của team.");
    expect(o.terms.find((t) => t.term === "onboarding")).toEqual({ term: "onboarding", tags: ["core"], priority: 97 });
    expect(o.terms.find((t) => t.term === "SkyTalk")).toEqual({ term: "SkyTalk", tags: ["core"], priority: USER_TERM_PRIORITY });
    expect(fs.readFileSync(overlay(), "utf8")).toContain(`    { "term": "SkyTalk", "tags": ["core"], "priority": ${USER_TERM_PRIORITY} }`);
    expect(new GlossaryRepo(files).terms()).toContain("SkyTalk");
  });

  it("refuses a term already there (any case, also a seed term), an empty one and { }", () => {
    new GlossaryRepo(files).addTerm("SkyTalk");
    expect(() => new GlossaryRepo(files).addTerm("skytalk")).toThrow(TermExistsError);
    expect(() => new GlossaryRepo(files).addTerm("sla")).toThrow(/already in the library/);
    expect(() => new GlossaryRepo(files).addTerm("   ")).toThrow(/empty/);
    expect(() => new GlossaryRepo(files).addTerm("{terms}")).toThrow();
  });

  it("deletes the user's terms; a seed term cannot be deleted", () => {
    privateOverlay();
    new GlossaryRepo(files).addTerm("SkyTalk");
    new GlossaryRepo(files).deleteTerm("skytalk");
    expect(read().terms.map((t) => t.term)).toEqual(["onboarding", "QA"]);
    expect(() => new GlossaryRepo(files).deleteTerm("SkyTalk")).toThrow(/not in the library/);
    expect(() => new GlossaryRepo(files).deleteTerm("SLA")).toThrow(/comes with the app/);
  });
});

describe("app-only glossary (no seed)", () => {
  it("starts empty and the user builds it", () => {
    const only = [path.join(tmp, "data", "glossary.json")];
    expect(new GlossaryRepo(only).terms()).toEqual([]);
    new GlossaryRepo(only).addTerm("KPI");
    new GlossaryRepo(only).addTerm("CSAT");
    expect(new GlossaryRepo(only).terms()).toEqual(["KPI", "CSAT"]);
    new GlossaryRepo(only).deleteTerm("CSAT");
    expect(new GlossaryRepo(only).load().terms.map((t) => t.term)).toEqual(["KPI"]);
  });
});

describe("starter terms on first start", () => {
  const starter = path.resolve("data/glossary.starter.json");

  it("writes the starter terms once, when the user has no glossary", () => {
    const only = [path.join(tmp, "data", "glossary.json")];
    expect(new GlossaryRepo(only).ensureStarter(starter)).toBe(true);
    const core = selectTerms(new GlossaryRepo(only).load(), []);
    expect(core).toContain("deadline");
    expect(core.length).toBeGreaterThanOrEqual(5);
    // Starter terms give way to the user's own (priority 90) in the prompt budget.
    expect(new GlossaryRepo(only).load().terms.every((t) => t.priority < USER_TERM_PRIORITY)).toBe(true);

    // The user deletes one: it is not written back on the next start.
    new GlossaryRepo(only).deleteTerm("deadline");
    expect(new GlossaryRepo(only).ensureStarter(starter)).toBe(false);
    expect(new GlossaryRepo(only).terms()).not.toContain("deadline");
  });

  it("never touches an existing glossary, even an empty one", () => {
    const only = [path.join(tmp, "data", "glossary.json")];
    fs.mkdirSync(path.dirname(only[0]!), { recursive: true });
    fs.writeFileSync(only[0]!, `{ "version": 1, "terms": [] }\n`);
    expect(new GlossaryRepo(only).ensureStarter(starter)).toBe(false);
    expect(new GlossaryRepo(only).load().terms).toEqual([]);
  });
});
