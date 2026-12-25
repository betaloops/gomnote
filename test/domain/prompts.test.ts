/**
 * The contracts between the prompts (src/domain/prompts/) and the code that reads the replies. Editing the words is
 * free; these say when an edit breaks what code expects:
 *  - a JSON prompt names only fields its schema has, and names every field the model has to fill;
 *  - OUTLINE_SYSTEM's line form is what parseTopics reads; PART_SYSTEM's marks are what markedLines reads.
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";
import * as summary from "../../src/domain/prompts/summary.js";
import { refineLine, refineMessage, REFINE_SYSTEM } from "../../src/domain/prompts/refine.js";
import { termsSystem, termsUser } from "../../src/domain/prompts/terms.js";
import {
  CONTEXT_NOTES_RULE,
  CONTEXT_PREVIOUS_RULE,
  CONTEXT_SYSTEM,
  CONTEXT_TEMPLATE_RULE,
  contextUser,
} from "../../src/domain/prompts/meeting.js";
import { ContextOutput, ContextTemplateOutput } from "../../src/domain/lang/meeting-context.js";
import { checkMessage, checkSystem, SHORTEN_SYSTEM, shortenMessage } from "../../src/domain/prompts/line.js";
import { CheckPointOutput, CheckTodoOutput, ShortenOutput } from "../../src/domain/summarize/line.js";
import { SummaryOutput, TopicOutput } from "../../src/domain/summarize/note.js";
import { RefineOutput } from "../../src/domain/lang/refine.js";
import { TermsOutput } from "../../src/domain/lang/term-hints.js";
import { markedLines, parseTopics } from "../../src/domain/summarize/summarize.js";
import { BUILT_IN_TEMPLATES } from "../../src/domain/prompts/templates.js";

/** Every property name of a schema, at any depth. */
function schemaKeys(schema: z.ZodType): Set<string> {
  const keys = new Set<string>();
  const walk = (node: unknown): void => {
    if (!node || typeof node !== "object") return;
    const n = node as Record<string, unknown>;
    if (n.properties && typeof n.properties === "object")
      for (const [k, v] of Object.entries(n.properties)) {
        keys.add(k);
        walk(v);
      }
    for (const v of Object.values(n)) if (typeof v === "object") walk(v);
  };
  walk(z.toJSONSchema(schema));
  return keys;
}

/**
 * Field names a prompt refers to, in the forms the prompts use: "name:" opening a line (or a "- " item),
 * "{ a, b }" groups, and JSON keys ("segments", {"id","text"}). Only ASCII identifiers: Vietnamese words are not fields.
 */
function fieldRefs(text: string): Set<string> {
  const refs = new Set<string>();
  for (const m of text.matchAll(/^[ \t]*(?:-[ \t]+)?([a-z][A-Za-z]*):/gm)) refs.add(m[1]!);
  for (const m of text.matchAll(/\{\s*([a-z][A-Za-z]*(?:\s*,\s*[a-z][A-Za-z]*)+)\s*\}/g))
    for (const k of m[1]!.split(",")) refs.add(k.trim());
  // JSON: "key": … and {"a","b"}. A quoted word in prose ("project",) is not a key.
  for (const m of text.matchAll(/"([a-z][A-Za-z]*)"\s*:/g)) refs.add(m[1]!);
  for (const m of text.matchAll(/\{\s*("[a-z][A-Za-z]*"(?:\s*,\s*"[a-z][A-Za-z]*")+)\s*\}/g))
    for (const k of m[1]!.split(",")) refs.add(k.trim().slice(1, -1));
  return refs;
}

/** What is said to the model (system + instructions around the data) about one schema. */
const CASES: { name: string; text: string; schema: z.ZodType; unnamed?: string[] }[] = [
  {
    name: "summary (all rules, every message form)",
    text: [summary.summarySystem(true), summary.outlineMessage("", ""), summary.combineMessage([]), summary.topicMessage("", "")].join(
      "\n",
    ),
    schema: SummaryOutput,
  },
  // Each template's groups and rules (prompts/templates.ts) are part of the summary prompt.
  ...BUILT_IN_TEMPLATES.map((t) => ({
    name: `summary, template ${t.id}`,
    text: summary.summarySystem(true, "", t),
    schema: SummaryOutput,
  })),
  { name: "missing topic", text: summary.TOPIC_SYSTEM, schema: TopicOutput },
  { name: "tầng 4", text: `${REFINE_SYSTEM}\n${refineMessage(["x"], [])}`, schema: RefineOutput },
  // The list and its item are "THUẬT NGỮ" in the prompt: it never spells the keys terms/term, and has not needed to.
  { name: "terms", text: `${termsSystem(10)}\n${termsUser([])}`, schema: TermsOutput, unnamed: ["terms", "term"] },
  {
    name: "check one line, action item",
    text: `${checkSystem(true)}\n${checkMessage({ todo: true, owner: "", text: "x" }, "y", "z")}`,
    schema: CheckTodoOutput,
  },
  {
    name: "check one line, point",
    text: `${checkSystem(false, true)}\n${checkMessage({ todo: false, owner: "", text: "x" }, "y")}`,
    schema: CheckPointOutput,
  },
  { name: "one line shorter", text: `${SHORTEN_SYSTEM}\n${shortenMessage("x")}`, schema: ShortenOutput },
  { name: "meeting context", text: `${CONTEXT_SYSTEM}\n${contextUser([], [], "")}`, schema: ContextOutput },
  {
    name: "meeting context with notes and earlier options",
    text: `${CONTEXT_SYSTEM}${CONTEXT_NOTES_RULE}${CONTEXT_PREVIOUS_RULE}\n${contextUser([], [], "", undefined, { notes: "x", previous: [{ topic: "y", score: 0.5 }] })}`,
    schema: ContextOutput,
  },
  {
    name: "meeting context with templates",
    text: `${CONTEXT_SYSTEM}${CONTEXT_TEMPLATE_RULE}\n${contextUser([], [], "", [{ id: "daily", name: "Daily", hint: "h" }])}`,
    schema: ContextTemplateOutput,
  },
];

describe("JSON prompts and their schema", () => {
  for (const c of CASES) {
    it(`${c.name}: names only fields of the schema`, () => {
      const keys = schemaKeys(c.schema);
      expect([...fieldRefs(c.text)].filter((r) => !keys.has(r))).toEqual([]);
    });
    it(`${c.name}: names every field of the schema`, () => {
      const said = fieldRefs(c.text);
      const words = new Set(c.text.match(/[A-Za-z]+/g));
      const missing = [...schemaKeys(c.schema)].filter((k) => !said.has(k) && !words.has(k) && !c.unnamed?.includes(k));
      expect(missing).toEqual([]);
    });
  }

  it("the check sees a field the schema lacks", () => {
    expect([...fieldRefs("deadline: hạn chót\n{ owner, due }")].sort()).toEqual(["deadline", "due", "owner"]);
    expect(fieldRefs('Trả về {"segments":[{"id","text"}]}')).toEqual(new Set(["segments", "id", "text"]));
    // Vietnamese words and prose are not fields.
    expect(fieldRefs("Người nói: Tôi\nGhi chú tay: x\n- Ghi ĐÚNG CHIỀU Ý: y")).toEqual(new Set());
  });
});

describe("text prompts and their parsers", () => {
  it("OUTLINE_SYSTEM's line form, filled in, is read by parseTopics", () => {
    const form = summary.OUTLINE_SYSTEM.split("\n").find((l) => l.includes("hh:mm:ss–hh:mm:ss"));
    expect(form).toBeDefined();
    const filled = form!
      .replace("hh:mm:ss–hh:mm:ss", "00:01:00–00:02:00")
      .replace(/<tên chủ đề>/, "Lịch quay")
      .replace(/<[^>]+>/, "thứ 3, Tùng");
    expect(parseTopics(filled)).toEqual([{ start: 60, end: 120, name: "Lịch quay", keywords: ["thứ 3", "Tùng"] }]);
  });

  it("PART_SYSTEM's VIỆC:/CHỐT: lines, filled in, are read by markedLines; the combining message names them", () => {
    // The output form lines (with a timestamp), not the rules that explain them.
    const lines = summary.PART_SYSTEM.split("\n").filter((l) => /^- (VIỆC|CHỐT):.*\[hh:mm:ss\]/.test(l));
    expect(lines).toHaveLength(2);
    const filled = lines.map((l) => l.replace(/<[^>]+>/g, "x").replace("[hh:mm:ss]", "[00:00:05]")).join("\n");
    expect(markedLines(filled).map((m) => m.kind)).toEqual(["CHỐT", "VIỆC"]);
    expect(summary.combineMessage([])).toContain('"VIỆC:"');
    expect(summary.combineMessage([])).toContain('"CHỐT:"');
  });

  it("a tầng-4 line carries the id the reply must echo", () => {
    expect(refineLine("EDIT", "s7", "prô dếch")).toBe("[EDIT] id=s7 | prô dếch");
  });
});
