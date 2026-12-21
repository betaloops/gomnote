/**
 * Summary templates (docs/design/summary-templates.md): the general template is the measured prompt byte for byte,
 * a structured template's prompt names its groups and rules, and fitTemplate puts the model's groups in the template's
 * shape without losing any point.
 */
import { describe, expect, it } from "vitest";
import { OTHER_HEADING, SUMMARY_SYSTEM, summarySystem } from "../../src/domain/prompts/summary.js";
import {
  BUILT_IN_TEMPLATES,
  builtInTemplate,
  GENERAL_TEMPLATE,
  isOwnTemplateId,
  normalizeTemplate,
  resolveTemplate,
  TEMPLATE_LIMITS,
} from "../../src/domain/prompts/templates.js";
import { fitTemplate, RESTORED_DECISIONS, type MeetingNote } from "../../src/domain/summarize/note.js";
import { addSummaryVersion } from "../../src/domain/output/markdown.js";
import type { SummaryTemplate, SummaryVersion } from "../../src/core/data.js";
import type { LLMProvider } from "../../src/core/llm.js";
import { summarize } from "../../src/domain/summarize/summarize.js";

const tpl = (id: string) => builtInTemplate(id)!;
const note = (...sections: [string, ...string[]][]): MeetingNote => ({
  title: "t",
  todos: [],
  sections: sections.map(([heading, ...texts]) => ({ heading, points: texts.map((text) => ({ text, t: null })) })),
});
const shape = (n: MeetingNote) => n.sections.map((s) => [s.heading, ...s.points.map((p) => p.text)]);

describe("template prompts", () => {
  it("general = the measured prompt, with and without notes, and a lab prompt still wins", () => {
    const g = tpl(GENERAL_TEMPLATE);
    expect(summarySystem(false, "", g)).toBe(SUMMARY_SYSTEM);
    expect(summarySystem(true, "", g)).toBe(summarySystem(true));
    expect(summarySystem(false, "Prompt riêng", tpl("daily"))).toBe("Prompt riêng");
  });

  it("a structured template names each group in order, the repeating slot, Khác, and its rules; todos rules stay", () => {
    const s = summarySystem(false, "", tpl("daily"));
    const at = (x: string) => s.indexOf(x);
    expect(at("Một nhóm cho mỗi người báo cáo")).toBeGreaterThan(0);
    expect(at('heading "Vướng mắc cần xử lý"')).toBeGreaterThan(at("Một nhóm cho mỗi người báo cáo"));
    expect(at(`heading "${OTHER_HEADING}"`)).toBeGreaterThan(at('heading "Vướng mắc cần xử lý"'));
    expect(s).toContain("Luật riêng của loại cuộc họp này");
    expect(s).toContain("KHÔNG GHI THÀNH VIỆC RIÊNG"); // the todos rules, unchanged
    expect(s).not.toContain("heading đặt tên theo nội dung"); // the free groups are gone
    // No "Khác" offered when the template has none.
    expect(summarySystem(false, "", tpl("interview-hiring"))).not.toContain(`heading "${OTHER_HEADING}"`);
  });

  it("a template with rules but no groups keeps the free groups and adds the rules", () => {
    const own: SummaryTemplate = { id: "x", name: "x", hint: "", sections: [], rules: "- Ghi rõ ngân sách." };
    const s = summarySystem(false, "", own);
    expect(s.startsWith(SUMMARY_SYSTEM.slice(0, SUMMARY_SYSTEM.indexOf("NGẮN GỌN")))).toBe(true);
    expect(s.endsWith("- Ghi rõ ngân sách.")).toBe(true);
  });

  it("built-ins: unique ids, general first, every group has a heading and a guide", () => {
    expect(BUILT_IN_TEMPLATES[0]!.id).toBe(GENERAL_TEMPLATE);
    expect(new Set(BUILT_IN_TEMPLATES.map((t) => t.id)).size).toBe(BUILT_IN_TEMPLATES.length);
    for (const t of BUILT_IN_TEMPLATES) for (const g of t.sections) expect(g.heading && g.guide, `${t.id}`).toBeTruthy();
  });
});

describe("resolveTemplate", () => {
  it("the meeting's, else the folder's, else general; an unknown id falls through", () => {
    expect(resolveTemplate(["daily", "review"]).id).toBe("daily");
    expect(resolveTemplate([undefined, "review"]).id).toBe("review");
    expect(resolveTemplate(["deleted", "review"]).id).toBe("review");
    expect(resolveTemplate([undefined, undefined]).id).toBe(GENERAL_TEMPLATE);
  });
});

describe("fitTemplate", () => {
  it("general: the note as it is", () => {
    const n = note(["b", "1"], ["a", "2"]);
    expect(fitTemplate(n, tpl(GENERAL_TEMPLATE))).toBe(n);
    expect(fitTemplate(n, undefined)).toBe(n);
  });

  it("fixed groups in the template's order; a shorter or longer name is the same group; twice = once", () => {
    const n = note(
      ["Phát triển và định hướng", "p1"],
      ["Cập nhật công việc", "c1"],
      ["khó khăn", "k1"], // whole-word start of "Khó khăn và cần hỗ trợ"
      ["Cập nhật công việc", "c2"],
    );
    expect(shape(fitTemplate(n, tpl("one-on-one")))).toEqual([
      ["Cập nhật công việc", "c1", "c2"],
      ["Khó khăn và cần hỗ trợ", "k1"],
      ["Phát triển và định hướng", "p1"],
    ]);
  });

  it("a repeating slot keeps one group per person, in the model's order, at its place; Khác and restored decisions last", () => {
    const n = note(
      ["Vướng mắc", "v1"],
      ["Lan", "Đã làm: a"],
      [RESTORED_DECISIONS, "Chốt: x"],
      ["Minh", "Sẽ làm: b"],
      [OTHER_HEADING, "o1"],
    );
    expect(shape(fitTemplate(n, tpl("daily")))).toEqual([
      ["Lan", "Đã làm: a"],
      ["Minh", "Sẽ làm: b"],
      ["Vướng mắc cần xử lý", "v1"],
      [OTHER_HEADING, "Chốt: x", "o1"],
    ]);
  });

  it("no repeating slot: a group the template lacks goes to Khác, never dropped (even when the template has no Khác)", () => {
    const n = note(["Thông tin ứng viên", "a"], ["Chuyện lạ", "b"]);
    expect(shape(fitTemplate(n, tpl("client")))).toEqual([[OTHER_HEADING, "a", "b"]]);
    expect(shape(fitTemplate(note(["Lương", "b"], ["Câu hỏi của ứng viên", "q"]), tpl("interview-hiring")))).toEqual([
      ["Lương", "b"], // the hiring template repeats per question: an unknown heading is one of them
      ["Câu hỏi của ứng viên", "q"],
    ]);
  });
});

describe("versions per (model, template)", () => {
  const v = (llmModel: string, template?: string): SummaryVersion => ({
    llmModel,
    createdAt: "",
    summary: `## ${llmModel} ${template ?? ""}`,
    title: null,
    ...(template ? { template } : {}),
  });

  it("another template keeps the earlier version; the same model and template replaces it; no template = general", () => {
    let r = addSummaryVersion([v("m")], v("m", "daily"));
    expect(r.summaries.map((x) => x.template ?? "general")).toEqual(["general", "daily"]);
    r = addSummaryVersion(r.summaries, v("m", "daily"));
    expect(r.summaries).toHaveLength(2);
    r = addSummaryVersion(r.summaries, v("m", "general"));
    expect(r.summaries.map((x) => x.template ?? "general")).toEqual(["daily", "general"]);
    expect(r.dropped.map((x) => x.template ?? "general")).toEqual(["general"]);
  });
});

describe("summarize with a template", () => {
  const seg = { id: "0", track: "them" as const, start: 0, end: 60, text: "đoạn" };
  const fake = (reply: unknown) => {
    const systems: string[] = [];
    const p: LLMProvider = {
      name: "anthropic",
      label: "fake",
      json: (async (r) => {
        systems.push(r.system);
        return reply;
      }) as LLMProvider["json"],
      text: async () => "",
    };
    return { p, systems };
  };

  it("the writing pass gets the template's prompt; the note comes back in its shape", async () => {
    const { p, systems } = fake({
      title: "Giao ban",
      todos: [],
      sections: [
        { heading: "Vướng mắc cần xử lý", points: [{ text: "Chờ duyệt", time: "00:00:30" }] },
        { heading: "Lan", points: [{ text: "Đã làm: báo cáo", time: "00:00:05" }] },
      ],
    });
    const r = await summarize([seg], p, "high", () => {}, { template: tpl("daily") });
    expect(systems[0]).toBe(summarySystem(false, "", tpl("daily")));
    expect(r.note.sections.map((x) => x.heading)).toEqual(["Lan", "Vướng mắc cần xử lý"]);
    expect(r.markdown.indexOf("## Lan")).toBeLessThan(r.markdown.indexOf("## Vướng mắc cần xử lý"));
  });

  it("a lab prompt (llm.summarySystem) replaces the template: groups left as the model wrote them", async () => {
    const { p, systems } = fake({
      title: "",
      todos: [],
      sections: [
        { heading: "Vướng mắc cần xử lý", points: [{ text: "x", time: "" }] },
        { heading: "Lan", points: [{ text: "y", time: "" }] },
      ],
    });
    const r = await summarize([seg], p, "high", () => {}, { template: tpl("daily"), system: "Prompt riêng" });
    expect(systems[0]).toBe("Prompt riêng");
    expect(r.note.sections.map((x) => x.heading)).toEqual(["Vướng mắc cần xử lý", "Lan"]);
  });
});

describe("the user's own templates (normalizeTemplate)", () => {
  const raw = {
    name: "  Review   dự án ",
    hint: "Khi review <b>số</b> dự án",
    sections: [
      { heading: '"Số liệu"', guide: "SLA, OKR, chi phí.", each: false },
      { heading: "", guide: "" }, // an empty row left in the editor
      { heading: "dự án", guide: "dự án đó chạy thế nào.", each: true },
      { heading: "Quyết định", guide: "" },
    ],
    rules: "- Ghi đúng con số.\r\n\r\n\r\n- Không làm tròn.\u0007",
    other: false,
  };

  it("cleans what was typed: spaces, tags, quotes, empty rows, blank lines", () => {
    const t = normalizeTemplate(raw, "tabc1234");
    expect(t).toEqual({
      id: "tabc1234",
      name: "Review dự án",
      hint: "Khi review b số /b dự án",
      sections: [
        { heading: "Số liệu", guide: "SLA, OKR, chi phí." },
        { heading: "dự án", guide: "dự án đó chạy thế nào.", each: true },
        { heading: "Quyết định", guide: "những gì cuộc họp bàn về nhóm này." },
      ],
      rules: "- Ghi đúng con số.\n\n- Không làm tròn.",
      other: false,
    });
  });

  it("a new one gets an own id; no groups = free groups (no `other`)", () => {
    const t = normalizeTemplate({ name: "Chỉ luật", rules: "- Ngắn." });
    expect(isOwnTemplateId(t.id)).toBe(true);
    expect(builtInTemplate(t.id)).toBeNull();
    expect(t).not.toHaveProperty("other");
    expect(summarySystem(false, "", t)).toContain("- Ngắn.");
  });

  it("refuses what the prompt cannot use", () => {
    expect(() => normalizeTemplate({ name: " " })).toThrow("needs a name");
    expect(() => normalizeTemplate({ name: "x", sections: [{ guide: "g" }] })).toThrow("needs a title");
    expect(() =>
      normalizeTemplate({
        name: "x",
        sections: [
          { heading: "a", each: true },
          { heading: "b", each: true },
        ],
      }),
    ).toThrow("Only one section");
    expect(() => normalizeTemplate({ name: "x", sections: [{ heading: "Số liệu" }, { heading: "số LIỆU" }] })).toThrow("same title");
    const many = Array.from({ length: TEMPLATE_LIMITS.sections + 1 }, (_, i) => ({ heading: `n${i}` }));
    expect(() => normalizeTemplate({ name: "x", sections: many })).toThrow("at most");
  });

  it("is resolved before the built-ins and shapes the prompt like one", () => {
    const t = normalizeTemplate(raw, "tabc1234");
    expect(resolveTemplate(["tabc1234"], [t]).id).toBe("tabc1234");
    expect(resolveTemplate(["tgone123", "daily"], [t]).id).toBe("daily");
    const p = summarySystem(false, "", t);
    expect(p).toContain('heading "Số liệu": SLA, OKR, chi phí.');
    expect(p).toContain("Một nhóm cho mỗi dự án");
    expect(p).not.toContain(`heading "${OTHER_HEADING}"`);
  });
});
