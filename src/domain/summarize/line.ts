/**
 * The LLM on ONE line of the summary (docs/design/notes.md "AI on one line"): check it against the transcript, or make it
 * shorter. It only proposes: the user takes it or not. What the model says is checked here: a correction must point to
 * sentences that are in the transcript, and those are shown as the transcript has them. Pure, no I/O.
 */
import { z } from "zod";
import type { MeetingLanguage } from "../../core/asr.js";
import type { LLMProvider } from "../../core/llm.js";
import type { MeetingSpeaker, Segment } from "../../core/types.js";
import { lcsPairs } from "../output/diff.js";
import { formatTime, whoSaid } from "../output/markdown.js";
import { plainMarks } from "../output/marks.js";
import { type SummaryLine, summaryLine } from "../output/summary-edit.js";
import { type PromptContext, withContext } from "../prompts/context.js";
import { NOTE_WORDS } from "../prompts/language.js";
import { checkMessage, checkSystem, LINE_IN_ENGLISH, SHORTEN_SYSTEM, shortenMessage } from "../prompts/line.js";
import { itemKey, items, parseTime } from "./note.js";

export type LineAsk = "check" | "shorten";

/** Field order is the order of writing: the sentences first, then what follows from them. */
export const CheckPointOutput = z.object({
  times: z.array(z.string()),
  reason: z.string(),
  verdict: z.enum(["ok", "fix", "not_said"]),
  text: z.string(),
});
export const CheckTodoOutput = z.object({
  times: z.array(z.string()),
  reason: z.string(),
  verdict: z.enum(["ok", "fix", "not_said", "not_task"]),
  owner: z.string(),
  text: z.string(),
});
export const ShortenOutput = z.object({ text: z.string() });

export interface DiffPart {
  k: "same" | "del" | "add";
  s: string;
}

export interface LineProposal {
  ask: LineAsk;
  /**
   * `same`: nothing to change; `change`: take `text` instead; `not-said`: the transcript does not have it; `not-task`: said, but
   * nobody has to do it; `unsure`: the model wants a change but names no sentence of the transcript for it.
   */
  verdict: "same" | "change" | "not-said" | "not-task" | "unsure";
  /** `change`: the new words, as an edit of the line takes them (its timestamps stay on it). */
  text: string;
  diff: DiffPart[];
  reason: string;
  /** Sentences of the transcript it rests on. */
  evidence: { t: number; who: string; text: string }[];
  /** Only parts of a long transcript were read. */
  partial: boolean;
  /** `shorten`: numbers of the line that the short one lost. */
  lost: string[];
}

export interface LineSource {
  /** The line it is under: "chưa gồm VAT" alone does not say of what. */
  over?: string | null;
  segments: Segment[];
  speakers?: MeetingSpeaker[];
  /** "Ghi chú của tôi". */
  notes?: string;
  context?: PromptContext;
  /** Language of the reason (the window's). */
  english?: boolean;
  /** Language of the summary the line is from; unset = Vietnamese. */
  written?: MeetingLanguage;
}

/**
 * Transcript sent with one line (characters): ~25 minutes of meeting, ~9k tokens. The local model reads that in ~40 s on
 * an M1; a longer meeting is cut to the parts that concern the line.
 */
export const EXCERPT_CHARS = 24_000;
/** Around a timestamp of the line: what led to it and what was said after. */
const BEFORE_SEC = 120;
const AFTER_SEC = 180;
/** Around a sentence that shares words with the line. */
const NEAR_SEGS = 2;
const EVIDENCE_MAX = 3;
const QUOTE_MAX = 240;

const words = (s: string) => [
  ...new Set(
    itemKey(s)
      .split(" ")
      .filter((w) => w.length > 1),
  ),
];

/**
 * The segments to read for a line, in order. All of them when they fit; else those around its timestamps, then those that
 * share its rarest words anywhere in the meeting (a date agreed at minute 5 may be changed at minute 50), up to `max`.
 */
export function lineExcerpt(segments: Segment[], line: SummaryLine, size: (s: Segment) => number, max = EXCERPT_CHARS): Segment[] {
  if (segments.reduce((n, s) => n + size(s), 0) <= max) return segments;
  const taken = new Set<number>();
  let used = 0;
  const take = (i: number, limit: number): void => {
    const s = segments[i];
    if (!s || taken.has(i) || used + size(s) > limit) return;
    taken.add(i);
    used += size(s);
  };
  // Nearest first. A part of the room is left for the rest of the meeting.
  const off = (s: Segment) =>
    Math.min(...line.times.map((t) => (s.end < t ? (t - s.end) / BEFORE_SEC : s.start > t ? (s.start - t) / AFTER_SEC : 0)));
  if (line.times.length) {
    const near = segments.map((s, i) => ({ i, far: off(s) })).filter((x) => x.far <= 1);
    for (const x of near.sort((a, b) => a.far - b.far)) take(x.i, max * 0.6);
  }
  const said = segments.map((s) => new Set(words(s.text)));
  const weight = new Map(
    words(line.text).map((w) => {
      const n = said.reduce((k, x) => k + (x.has(w) ? 1 : 0), 0);
      // A word in a quarter of the sentences says nothing about this line.
      return [w, n && n <= Math.max(2, segments.length / 4) ? Math.log(segments.length / n) + 0.1 : 0];
    }),
  );
  const hits = said.map((x, i) => ({ i, score: [...weight].reduce((n, [w, k]) => n + (x.has(w) ? k : 0), 0) })).filter((x) => x.score > 0);
  for (const { i } of hits.sort((a, b) => b.score - a.score || a.i - b.i)) {
    take(i, max);
    for (let d = 1; d <= NEAR_SEGS; d++) for (const j of [i - d, i + d]) take(j, max);
  }
  return segments.filter((_, i) => taken.has(i));
}

/** Words of both lines in one row. */
export function wordDiff(before: string, after: string): DiffPart[] {
  const a = before.split(/\s+/).filter(Boolean);
  const b = after.split(/\s+/).filter(Boolean);
  const out: DiffPart[] = [];
  const add = (k: DiffPart["k"], list: string[]) => {
    if (!list.length) return;
    const last = out[out.length - 1];
    if (last?.k === k) last.s += ` ${list.join(" ")}`;
    else out.push({ k, s: list.join(" ") });
  };
  let i = 0;
  let j = 0;
  for (const [x, y] of [...lcsPairs(a, b), [a.length, b.length] as [number, number]]) {
    add("del", a.slice(i, x));
    add("add", b.slice(j, y));
    if (x < a.length) add("same", [a[x]!]);
    i = x + 1;
    j = y + 1;
  }
  return out;
}

/** "(Lan) Gửi báo giá": who, and what. Only an action item has an owner. */
function split(line: SummaryLine): { owner: string; text: string } {
  const m = line.todo ? /^\(((?:[^()]|\([^()]*\))+)\)\s*(.+)$/u.exec(line.text) : null;
  return m ? { owner: m[1]!.trim(), text: m[2]! } : { owner: "", text: line.text };
}

/** The line stays in the language of its summary. */
const lineSystem = (system: string, written: MeetingLanguage = "vi", context?: PromptContext) =>
  written === "en" ? withContext(system + LINE_IN_ENGLISH, context) : withContext(system, { ...context, write: "vi" });

/** An owner named as the transcript does, in the words of the line's summary. */
const ownerIn = (owner: string, written: MeetingLanguage = "vi") => (owner === NOTE_WORDS.vi.me ? NOTE_WORDS[written].me : owner);

const join = (owner: string, text: string) => (owner ? `(${owner}) ${text}` : text);

export async function checkLine(llm: LLMProvider, raw: string, src: LineSource): Promise<LineProposal> {
  const line = lineOf(raw);
  const was = split(line);
  const row = (s: Segment) => `[${formatTime(s.start)}] ${whoSaid(s, src.speakers)}: ${s.text}`;
  // A small context (local model): room for the prompt, the notes and the answer; ~2 characters a token at worst.
  const room = llm.maxInputTokens ? (llm.maxInputTokens - 3500) * 2 : Infinity;
  const read = lineExcerpt(src.segments, line, (s) => row(s).length + 1, Math.max(4000, Math.min(EXCERPT_CHARS, room)));
  const partial = read.length < src.segments.length;
  const index = new Map(src.segments.map((s, i) => [s, i]));
  const rows = read.map((s, i) => (index.get(s)! > (i ? index.get(read[i - 1]!)! + 1 : 0) ? `[…]\n${row(s)}` : row(s)));

  const ask = {
    system: lineSystem(checkSystem(line.todo, src.english), src.written, src.context),
    user: checkMessage({ todo: line.todo, ...was, over: plainMarks(src.over ?? "") }, rows.join("\n"), src.notes),
    effort: "medium" as const,
  };
  const r = line.todo
    ? await llm.json({ ...ask, schema: CheckTodoOutput })
    : { owner: "", ...(await llm.json({ ...ask, schema: CheckPointOutput })) };

  const evidence = sentences(r.times, read, src.speakers);
  const base = { ask: "check" as const, text: "", diff: [], reason: clean(r.reason), evidence, partial, lost: [] };
  // Without its reason: a small model's may argue against its own verdict. The sentences speak for themselves.
  const same: LineProposal = { ...base, verdict: "same", reason: "" };
  if (r.verdict === "ok") return same;
  if (r.verdict === "not_said") return { ...base, verdict: "not-said", evidence: [] };
  if (r.verdict === "fix") {
    const n = items({ todos: [{ owner: r.owner, task: r.text, time: "" }] }).todos[0];
    // An owner the model left out is not a correction: the line keeps its own.
    const text = n ? join(line.todo ? ownerIn(n.owner, src.written) || was.owner : "", n.text) : "";
    if (!text || itemKey(text) === itemKey(line.text)) return same;
    if (!evidence.length) return { ...base, verdict: "unsure" };
    const diff = wordDiff(line.text, text);
    // A line without a time gets that of the sentence it now rests on.
    return { ...base, verdict: "change", diff, text: line.times.length ? text : `${text} [${formatTime(evidence[0]!.t)}]` };
  }
  // No sentence named: the ones at the line's own time show what was said.
  const own = evidence.length ? evidence : sentences(line.times.map(formatTime), read, src.speakers);
  return { ...base, verdict: own.length ? "not-task" : "unsure", evidence: own };
}

export async function shortenLine(
  llm: LLMProvider,
  raw: string,
  context?: PromptContext,
  written?: MeetingLanguage,
): Promise<LineProposal> {
  const line = lineOf(raw);
  const was = split(line);
  const r = await llm.json({
    system: lineSystem(SHORTEN_SYSTEM, written, context),
    user: shortenMessage(was.text),
    schema: ShortenOutput,
    effort: "low",
  });
  const text = clean(r.text);
  const base = { ask: "shorten" as const, reason: "", evidence: [], partial: false };
  if (!text || text.length >= was.text.length) return { ...base, verdict: "same", text: "", diff: [], lost: [] };
  const left = numbers(text);
  const lost = [...new Set(numbers(was.text).filter((x) => !left.includes(x)))];
  const full = join(was.owner, text);
  return { ...base, verdict: "change", text: full, diff: wordDiff(line.text, full), lost };
}

function lineOf(raw: string): SummaryLine {
  const line = summaryLine(plainMarks(raw));
  if (!line?.text) throw new Error("not a line of the summary");
  return line;
}

const clean = (s: string) => items({ points: [{ text: s, time: "" }] }).points[0]?.text ?? "";
const numbers = (s: string): string[] => s.match(/\d+(?:[.,:/]\d+)*/g) ?? [];

/** The sentences at the times the model gave, only those it was given to read. */
function sentences(times: string[], read: Segment[], speakers?: MeetingSpeaker[]): LineProposal["evidence"] {
  const out = new Map<Segment, LineProposal["evidence"][number]>();
  for (const x of times) {
    const t = parseTime(x);
    if (t === null) continue;
    const s = read.find((y) => Math.floor(y.start) === t) ?? read.find((y) => y.start <= t && t <= y.end);
    if (!s || out.has(s) || out.size === EVIDENCE_MAX) continue;
    const text = s.text.length > QUOTE_MAX ? `${s.text.slice(0, QUOTE_MAX).trimEnd()}…` : s.text;
    out.set(s, { t: s.start, who: whoSaid(s, speakers), text });
  }
  return [...out.values()];
}
