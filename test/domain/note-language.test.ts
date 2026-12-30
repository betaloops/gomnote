/** The language the summary is written in: chosen from the transcript, in the prompts, in what code writes and reads back. */
import { describe, expect, it } from "vitest";
import type { LLMProvider } from "../../src/core/llm.js";
import type { Segment } from "../../src/core/types.js";
import { mostSpoken, summaryLanguage } from "../../src/domain/lang/meeting-language.js";
import { pdfDoc } from "../../src/domain/output/pdf.js";
import { editSummary } from "../../src/domain/output/summary-edit.js";
import { contextBlock } from "../../src/domain/prompts/context.js";
import { IN_ENGLISH, labelsIn, NOTE_WORDS, noteLanguage, writtenIn } from "../../src/domain/prompts/language.js";
import * as prompts from "../../src/domain/prompts/summary.js";
import { BUILT_IN_TEMPLATES, builtInTemplate, HEADINGS_EN, templateIn } from "../../src/domain/prompts/templates.js";
import { shortenLine } from "../../src/domain/summarize/line.js";
import { fitTemplate, renderNote } from "../../src/domain/summarize/note.js";
import { markedLines, restoreMarked, summarize } from "../../src/domain/summarize/summarize.js";

const seg = (text: string, i = 0, track: Segment["track"] = "them"): Segment => ({
  id: String(i),
  track,
  start: i * 10,
  end: i * 10 + 9,
  text,
});

const VI = "Dạ em nghĩ là mình nên chờ thêm số liệu của tuần này rồi hãy quyết định, chứ bây giờ thì vẫn còn sớm quá ạ.";
const EN = "So the campaign is running fine and we should move the rest of the budget to next week before we decide anything else.";
const MIXED =
  "Ok team mình start meeting nhé, deadline của project này là Friday, bạn Nam check lại budget rồi follow up với client, " +
  "mình sẽ review landing page, conversion rate giảm, cần optimize ads campaign và update dashboard cho sếp.";

describe("the language spoken most", () => {
  it("follows the words of the transcript, not the setting", () => {
    expect(mostSpoken([seg(VI)], "en")).toBe("vi");
    expect(mostSpoken([seg(EN)], "vi")).toBe("en");
    expect(mostSpoken([seg(VI), seg(EN), seg(EN), seg(EN)], "vi")).toBe("en");
    expect(mostSpoken([seg(VI), seg(VI), seg(EN)], "en")).toBe("vi");
  });

  it("Vietnamese full of English terms is Vietnamese, marks typed as separate characters too", () => {
    expect(mostSpoken([seg(MIXED)], "en")).toBe("vi");
    expect(mostSpoken([seg(VI.normalize("NFD"))], "en")).toBe("vi");
  });

  it("too short to tell: the meeting's own language", () => {
    expect(mostSpoken([seg("Hello, can you hear me?")], "vi")).toBe("vi");
    expect(mostSpoken([], "en")).toBe("en");
  });

  it("a language chosen in Settings wins", () => {
    expect(summaryLanguage("auto", "en")).toBe("en");
    expect(summaryLanguage("vi", "en")).toBe("vi");
    expect(summaryLanguage("en", "vi")).toBe("en");
  });
});

describe("prompts for English notes", () => {
  const all = [
    prompts.summarySystem(true),
    prompts.PART_SYSTEM,
    prompts.NOTES_REMINDER,
    ...BUILT_IN_TEMPLATES.map((t) => prompts.summarySystem(true, "", t)),
  ].join("\n");

  it("every phrase to swap is still in a prompt; Vietnamese notes swap none", () => {
    for (const [vi] of IN_ENGLISH) expect(all, vi).toContain(vi);
    expect(writtenIn(all, "vi")).toBe(all);
  });

  it("nothing asks for Vietnamese any more; the marks code reads stay", () => {
    const en = writtenIn(all, "en");
    expect(en).not.toContain("Viết tiếng Việt");
    expect(en).toContain('"Me" là người ghi âm');
    expect(markedLines(writtenIn(prompts.PART_SYSTEM, "en").replaceAll("[hh:mm:ss]", "[00:00:05]")).map((m) => m.kind)).toEqual([
      "CHỐT",
      "VIỆC",
    ]);
  });

  it("a voice without a name has the label the prompt speaks of, in either direction; a name stays", () => {
    const say = (l: string[], to: "vi" | "en") =>
      labelsIn(
        l.map((label) => ({ label })),
        to,
      ).map((s) => s.label);
    expect(say(["Người mới 1", "Người mới 12", "Lan", "Speaker Lan"], "en")).toEqual(["Speaker 1", "Speaker 12", "Lan", "Speaker Lan"]);
    expect(say(["Speaker 1", "Người mới 2"], "vi")).toEqual(["Người mới 1", "Người mới 2"]);
    expect(writtenIn(all, "en") + contextBlock({ language: "en", write: "en" })).not.toContain("Người mới");
    expect(writtenIn(all, "en")).toContain('"Speaker <số>" là một người cụ thể');
  });

  it("the last block says which language was heard and which to write", () => {
    expect(contextBlock({ language: "vi", write: "vi" })).toBe("");
    expect(contextBlock({ language: "vi", write: "en" })).toContain("TIẾNG ANH");
    expect(contextBlock({ language: "vi", write: "en" })).not.toContain("transcript là tiếng Anh");
    expect(contextBlock({ language: "en", write: "vi" })).toMatch(/transcript là tiếng Anh.*vẫn viết bằng tiếng Việt/);
    // Tầng 4 writes no notes.
    expect(contextBlock({ language: "en" })).not.toMatch(/biên bản/);
  });

  it("built-in templates: every fixed heading has its English one; a heading the user wrote stays", () => {
    for (const t of BUILT_IN_TEMPLATES)
      for (const s of t.sections.filter((x) => !x.each && /[^\x00-\x7f]/.test(x.heading)))
        expect(HEADINGS_EN, s.heading).toHaveProperty(s.heading);
    const daily = builtInTemplate("daily")!;
    expect(templateIn(daily, "vi")).toBe(daily);
    expect(templateIn(daily, "en").sections.map((s) => s.heading)).toEqual(["người báo cáo", "Blockers to resolve"]);
    const own = { ...daily, id: "tabc123456" };
    expect(templateIn(own, "en")).toBe(own);
  });
});

describe("the English note", () => {
  const reply = {
    title: "Budget: next week",
    todos: [
      { owner: "Me", task: "Send the report", time: "00:00:10" },
      { owner: "(unclear)", task: "Check the budget (deadline: unclear)", time: "" },
    ],
    sections: [
      { heading: "Blockers to resolve", points: [{ text: "No data yet", time: "00:00:00" }] },
      { heading: "Lan", points: [{ text: "Done: report", time: "00:00:10" }] },
    ],
  };
  const fake = (answer: unknown) => {
    const calls: { system: string; user: string }[] = [];
    const llm: LLMProvider = {
      name: "local",
      label: "fake",
      json: (async (r) => {
        calls.push(r);
        return answer;
      }) as LLMProvider["json"],
      text: async () => "",
    };
    return { llm, calls };
  };

  it("headings, labels, the template's groups and the empty owner", async () => {
    const { llm, calls } = fake(reply);
    const r = await summarize([seg(EN, 0), seg(EN, 1, "me")], llm, "high", () => {}, {
      context: { language: "en", write: "en" },
      template: builtInTemplate("daily")!,
      userNotes: "tell the boss",
    });
    expect(r.markdown).toBe(
      [
        "## Action items",
        "- [ ] (Me) Send the report [00:00:10]",
        "- [ ] Check the budget",
        "",
        "## Lan",
        "- Done: report [00:00:10]",
        "",
        "## Blockers to resolve",
        "- No data yet [00:00:00]",
      ].join("\n"),
    );
    expect(calls[0]!.user).toContain("[00:00:10] Me: So the");
    expect(calls[0]!.user).toContain("[00:00:00] Them: So the");
    expect(calls[0]!.user).toContain("(from my notes)");
    expect(calls[0]!.system).toContain('heading "Other"');
    expect(calls[0]!.system).not.toMatch(/"Tôi"|"Khác"|theo ghi chú\)/);
  });

  it("no tasks, leftovers and restored decisions in English", () => {
    const empty = { title: null, todos: [], sections: [] };
    expect(renderNote(empty, "en")).toBe("## Action items\n- No action items.");
    const lost = markedLines("- CHỐT: Ship on Friday [00:01:00]");
    expect(renderNote(restoreMarked(empty, lost, "en"), "en")).toContain("## Other decisions\n- Decided: Ship on Friday [00:01:00]");
    const n = { ...empty, sections: [{ heading: "Parking", points: [{ text: "x", t: null }] }] };
    expect(fitTemplate(n, templateIn(builtInTemplate("client")!, "en"), "en").sections[0]!.heading).toBe("Other");
  });

  it("edits find its action items and write in its language", () => {
    const md = "## Action items\n- [ ] (Me) Send it [00:00:10]\n\n## Budget\n- Up 10% [00:00:20]";
    expect(noteLanguage(md)).toBe("en");
    expect(noteLanguage("## Việc cần làm\n- Không có việc cụ thể.\n\n## Action items review\n- x")).toBe("vi");
    // The heading renamed: its words tell.
    expect(noteLanguage(`## To do\n- [ ] ${EN}`)).toBe("en");
    expect(noteLanguage(`## To do\n${NOTE_WORDS.en.noTodos}`)).toBe("en");
    expect(noteLanguage(`## To do\n- [ ] ${VI}`)).toBe("vi");
    const gone = editSummary(md, { op: "delete", line: 1, was: "- [ ] (Me) Send it [00:00:10]" }).summary;
    expect(gone).toContain(`## Action items\n${NOTE_WORDS.en.noTodos}`);
    expect(editSummary(gone, { op: "todo", text: "Call Lan" }).summary).toContain("## Action items\n- [ ] Call Lan");
    expect(editSummary(md, { op: "convert", line: 4, was: "- Up 10% [00:00:20]" }).to).toBe("Action items");
  });

  it("one line made shorter stays in English", async () => {
    const { llm, calls } = fake({ text: "Send it" });
    const r = await shortenLine(llm, "- [ ] (Me) Please send it to everybody", { language: "en" }, "en");
    expect(r.text).toBe("(Me) Send it");
    expect(calls[0]!.system).toContain("không dịch sang tiếng Việt");
    expect(calls[0]!.system).not.toContain("vẫn viết bằng tiếng Việt");
  });

  it("the PDF names the user", () => {
    const m = {
      title: "x",
      createdAt: 0,
      durationSec: 60,
      summary: "## Action items\n- [ ] (Me) Send it",
      myNotes: "",
      segments: [],
      speakers: [],
    };
    expect(pdfDoc(m as never, { summary: true, notes: false, transcript: false }, "Lan").summary).toContain("(Lan) Send it");
  });
});
