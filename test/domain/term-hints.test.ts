import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { LLMProvider } from "../../src/core/llm.js";
import type { TermHint } from "../../src/core/data.js";
import {
  candidates,
  checkTerms,
  knownWords,
  maybeVietnamese,
  nearTerm,
  suggestTerms,
  TERMS_SYSTEM,
  termKey,
  termsUser,
} from "../../src/domain/lang/term-hints.js";
import { GlossaryRepo, LexiconRepo } from "../../src/adapters/storage/glossary.js";
import { acceptTerm, confirmVariant, dismissTerm, termQueue } from "../../src/app/term-queue.js";
import { RecordingSession } from "../../src/adapters/recorder/session.js";
import { readSession, updateSession } from "../../src/adapters/storage/sessions.js";
import type { Segment } from "../../src/core/types.js";

const seg = (start: number, text: string): Segment => ({ id: String(start), track: "them", start, end: start + 5, text });
const meeting = [
  seg(10, "Bên SkyTalk đang chạy project mới, SLA hơi gắt."),
  seg(20, "Ok anh, em sẽ check lại SkyTalk với team."),
  seg(30, "Cái Pipeline thì để tuần sau, tracking dashboard chưa xong."),
  seg(40, "Pipeline cần tracking dashboard trước team building, SOP thì ổn rồi, SOP ổn."),
  seg(50, "Anh Nam gửi file nha. Nam ơi."),
];

describe("candidates", () => {
  it("knows words that could be Vietnamese without marks", () => {
    for (const w of ["anh", "team", "set", "nghieng", "chuyen", "Nam"]) expect(maybeVietnamese(w)).toBe(true);
    for (const w of ["project", "SkyTalk", "building", "tracking", "dashboard", "MVP", "SLA"]) expect(maybeVietnamese(w)).toBe(false);
  });

  it("plain-Latin words said twice, not known, not ignored; capitals count even if they look Vietnamese", () => {
    const c = candidates(meeting, knownWords(["team building", "project"]), new Set(["ok"]));
    const words = c.map((x) => x.word);
    expect(words).toEqual(expect.arrayContaining(["SkyTalk", "Pipeline", "tracking", "dashboard", "SOP"]));
    for (const w of ["project", "building", "team", "Nam", "anh", "Ok", "SLA"]) expect(words).not.toContain(w);
    const a = c.find((x) => x.word === "SkyTalk")!;
    expect(a.count).toBe(2);
    expect(a.quotes.map((q) => q.at)).toEqual([10, 20]);
    expect(c.find((x) => x.word === "SOP")!.quotes).toHaveLength(1); // twice in one sentence: one quote
  });

  it("the prompt names no term, the user message lists the candidates", () => {
    for (const w of ["SkyTalk", "project", "SLA", "SOP"]) expect(TERMS_SYSTEM.includes(w)).toBe(false);
    const u = termsUser(candidates(meeting, new Set(), new Set()));
    expect(u).toContain("SkyTalk | 2 | “Bên SkyTalk đang chạy project mới, SLA hơi gắt.” [00:00:10]");
    expect(u).not.toContain("<tags>");
  });
});

describe("checking the model's answer", () => {
  it("keeps terms said in the meeting (phrases too), drops invented, known, ignored", () => {
    const r = checkTerms(
      [
        { term: "Tracking Dashboard" },
        { term: "Skytalk" },
        { term: "TikTok" }, // never said
        { term: "team building" }, // known
        { term: "SOP" },
        { term: "Pipeline" },
        { term: "dashboard" },
        { term: "skytalk" }, // duplicate
      ],
      meeting,
      new Set([termKey("team building")]),
      new Set([termKey("sop")]),
    );
    expect(r.map((h) => [h.term, h.count])).toEqual([
      ["Tracking Dashboard", 2],
      ["Skytalk", 2],
      ["Pipeline", 2],
      ["dashboard", 2],
    ]);
    expect(r[0]).toMatchObject({ at: 30, quote: "Cái Pipeline thì để tuần sau, tracking dashboard chưa xong." });
    // Whole words only: "SOP thì" is not "SOPT", "SkyTalk đang" is not "SkyTalkd…".
    expect(checkTerms([{ term: "SOPT" }, { term: "Sky Talk" }], meeting, new Set(), new Set()).map((h) => h.term)).toEqual(["Sky Talk"]);
    expect(checkTerms([{ term: "Skytalkd" }, { term: "talk" }], meeting, new Set(), new Set())).toEqual([]);
  });

  it("drops terms said once, also a phrase the model joined from words said more often", () => {
    const r = checkTerms(
      [
        { term: "Anh Nam" }, // once
        { term: "Nam" }, // twice
        { term: "SOP" }, // twice in one sentence: counts 2
        { term: "Pipeline cần tracking" }, // once
      ],
      meeting,
      new Set(),
      new Set(),
    );
    expect(r.map((h) => [h.term, h.count])).toEqual([
      ["Nam", 2],
      ["SOP", 2],
    ]);
  });

  it("a word with Vietnamese marks never counts as a term without them (“đi” is not “DI”)", () => {
    const talk = [seg(0, "Em đi về tổng hợp, DI thì để sau."), seg(5, "Rồi đi tiếp nhé, đi đi."), seg(9, "Bên DI gửi rồi.")];
    expect(checkTerms([{ term: "DI" }], talk, new Set(), new Set()).map((h) => h.count)).toEqual([2]);
    expect(checkTerms([{ term: "ROI" }], talk, new Set(), new Set())).toEqual([]);
  });

  it("finds the library term a suggestion is a mishearing of, never for short keys", () => {
    const lib = ["SkyTalk", "SLA", "team building", "onboarding", "go live"];
    expect(nearTerm("SoTalk", lib)).toBe("SkyTalk");
    expect(nearTerm("Sky Talks", lib)).toBe("SkyTalk");
    expect(nearTerm("team buildings", lib)).toBe("team building");
    expect(nearTerm("onbording", lib)).toBe("onboarding");
    expect(nearTerm("SLO", lib)).toBeNull(); // 3 letters: a different term
    expect(nearTerm("go life", lib)).toBe("go live"); // 6 letters: one edit
    expect(nearTerm("SoTalk", ["SkyTalk", "SoTalks"])).toBe("SoTalks"); // closest wins
    expect(nearTerm("SkyTalk", lib)).toBeNull(); // the term itself
    expect(nearTerm("TikTok", lib)).toBeNull();
    expect(nearTerm("backlog", lib)).toBeNull();
  });

  it("asks the model only when there are candidates", async () => {
    let calls = 0;
    const llm: LLMProvider = {
      name: "fake",
      label: "fake",
      text: async () => "",
      json: async (r) => {
        calls++;
        expect(r.system).toBe(TERMS_SYSTEM);
        return { terms: [{ term: "SkyTalk" }] } as never;
      },
    };
    expect(await suggestTerms([seg(0, "Ừ, anh em mình làm tiếp nhé.")], llm, { glossaryTerms: [], ignore: [] })).toEqual([]);
    expect(calls).toBe(0);
    const r = await suggestTerms(meeting, llm, { glossaryTerms: ["project"], ignore: [] });
    expect(calls).toBe(1);
    expect(r.map((h) => h.term)).toEqual(["SkyTalk"]);
  });
});

describe("review queue", () => {
  let tmp: string;
  let files: string[];
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "term-queue-"));
    files = [path.resolve("test/fixtures/glossary.json"), path.join(tmp, "data", "glossary.json")];
  });
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const hint = (term: string, at = 10): TermHint => ({ term, at, quote: `… ${term} …`, count: 2 });
  const session = (minute: number, termHints: TermHint[], title?: string) => {
    const rec = RecordingSession.create(path.join(tmp, "rec"), {
      terms: ["project"],
      now: Date.UTC(2026, 11, 1, 9, minute),
      fsync: false,
    });
    rec.stop(Date.UTC(2026, 11, 1, 9, minute, 1)); // 1s: a longer session encodes minutes of silence (slow under load)
    updateSession(rec.dir, { termHints, ...(title ? { title } : {}) });
    return rec;
  };

  it("merges meetings by term, most suggested first; terms in the glossary or ignored drop out", () => {
    const a = session(0, [hint("SkyTalk"), hint("SLA"), hint("Pipeline")], "Họp A");
    const b = session(5, [hint("Skytalk", 30), hint("Pipeline")]);
    session(10, [hint("SkyTalk")]);
    const q = termQueue(path.join(tmp, "rec"), files);
    expect(q.map((x) => x.term)).toEqual(["SkyTalk", "Pipeline"]); // SLA is a library term
    expect(q[0]!.meetings.map((m) => m.id)).toContain(a.id);
    expect(q[0]!.meetings.find((m) => m.id === a.id)!.title).toBe("Họp A");
    new GlossaryRepo(files).ignore("pipeline");
    expect(termQueue(path.join(tmp, "rec"), files).map((x) => x.term)).toEqual(["SkyTalk"]);
    expect(readSession(b.dir).termHints).toHaveLength(2); // the meeting still has it; the queue filters
  });

  it("accepting adds the spelling the user typed and clears the term from every meeting", () => {
    const a = session(0, [hint("Skytalk"), hint("Pipeline")]);
    const b = session(5, [hint("SkyTalk")]);
    const root = path.join(tmp, "rec");
    expect(acceptTerm(root, files, termKey("SkyTalk"), " SkyTalk ")).toBe("SkyTalk");
    expect(new GlossaryRepo(files).terms()).toContain("SkyTalk");
    expect(readSession(a.dir).termHints!.map((h) => h.term)).toEqual(["Pipeline"]);
    expect("termHints" in readSession(b.dir)).toBe(false);
    // …and to the meetings that suggested it, so their next run uses it (a meeting holds its own terms).
    expect(readSession(a.dir).terms).toEqual(["project", "SkyTalk"]); // the library's priority now
    expect(readSession(b.dir).terms).toEqual(["project", "SkyTalk"]);
    // Already in the library: not an error, it just leaves the queue.
    session(10, [hint("SkyTalk")]);
    expect(() => acceptTerm(root, files, termKey("SkyTalk"), "SkyTalk")).not.toThrow();
    expect(termQueue(root, files).map((x) => x.term)).toEqual(["Pipeline"]);
  });

  it("dismissing writes the ignore list into the overlay, keeping its other fields", () => {
    fs.mkdirSync(path.dirname(files[1]!), { recursive: true });
    fs.writeFileSync(files[1]!, JSON.stringify({ version: 1, _comment: "riêng", terms: [] }));
    const a = session(0, [hint("Pipeline")]);
    dismissTerm(path.join(tmp, "rec"), files, termKey("Pipeline"), "Pipeline");
    dismissTerm(path.join(tmp, "rec"), files, termKey("Pipeline"), "pipeline");
    expect(new GlossaryRepo(files).ignored()).toEqual(["Pipeline"]);
    expect(JSON.parse(fs.readFileSync(files[1]!, "utf8"))._comment).toBe("riêng");
    expect("termHints" in readSession(a.dir)).toBe(false);
  });

  it("flags a queued term that looks like a library term, against the glossary as it is now", () => {
    session(0, [hint("SoTalk"), hint("Pipeline")]);
    const root = path.join(tmp, "rec");
    expect(termQueue(root, files).map((x) => [x.term, x.like])).toEqual([
      ["SoTalk", null],
      ["Pipeline", null],
    ]);
    new GlossaryRepo(files).addTerm("SkyTalk");
    expect(termQueue(root, files).find((x) => x.term === "SoTalk")!.like).toBe("SkyTalk");
  });

  it("confirming “Có phải SkyTalk?” adds a lexicon variant, the term to the meetings, and ignores the mishearing", () => {
    new GlossaryRepo(files).addTerm("SkyTalk");
    const lex = [path.resolve("test/fixtures/lexicon.json"), path.join(tmp, "data", "lexicon.json")];
    fs.writeFileSync(
      lex.at(-1)!,
      JSON.stringify({ version: 1, _comment: "riêng", entries: [{ term: "frontend", variants: ["phun len"] }] }),
    );
    const a = session(0, [hint("SoTalk"), hint("Pipeline")]);
    const root = path.join(tmp, "rec");
    confirmVariant(root, files, lex, termKey("SoTalk"), "SoTalk", "skytalk");
    const file = JSON.parse(fs.readFileSync(lex.at(-1)!, "utf8"));
    expect(file._comment).toBe("riêng");
    expect(file.entries).toEqual([
      { term: "frontend", variants: ["phun len"] },
      { term: "SkyTalk", variants: ["SoTalk"] },
    ]);
    expect(readSession(a.dir).terms).toEqual(["project", "SkyTalk"]);
    expect(readSession(a.dir).termHints!.map((h) => h.term)).toEqual(["Pipeline"]);
    expect(new GlossaryRepo(files).ignored()).toEqual(["SoTalk"]);
    // Twice, or a variant the seed has already: nothing more written.
    new LexiconRepo(lex).addVariant("SkyTalk", "sotalk");
    new LexiconRepo(lex).addVariant("project", "prô dếch");
    expect(JSON.parse(fs.readFileSync(lex.at(-1)!, "utf8")).entries).toHaveLength(2);
    // Gone from the library meanwhile: an error, nothing written.
    expect(() => confirmVariant(root, files, lex, termKey("Pipeline"), "Pipeline", "Pipelines")).toThrow(/not in the library/);
  });

  it("never overwrites a broken lexicon file", () => {
    const lex = [path.join(tmp, "data", "lexicon.json")];
    fs.mkdirSync(path.dirname(lex[0]!), { recursive: true });
    fs.writeFileSync(lex[0]!, "{ hỏng");
    expect(() => new LexiconRepo(lex).addVariant("SkyTalk", "SoTalk")).toThrow();
    expect(fs.readFileSync(lex[0]!, "utf8")).toBe("{ hỏng");
  });
});
