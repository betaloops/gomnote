/**
 * The summary as data: the model fills a JSON
 * schema, code checks it (rules) and writes the markdown. The form the app reads ("## Việc cần làm", `- [ ] (<Tên>)
 * <việc> [hh:mm:ss]`, then "## <nhóm>" sections) is made here only, so a model cannot get it wrong; what models
 * get wrong in free text ("## ##", a pronoun as owner, "(không rõ)", timestamps in round
 * brackets or ranges, topic bullets repeating an action item) is a rule on fields. Pure, no I/O.
 */
import { z } from "zod";
import type { MeetingLanguage } from "../../core/asr.js";
import type { SummaryTemplate } from "../../core/data.js";
import { formatTime } from "../output/markdown.js";
import { isTodoHeading, NOTE_WORDS } from "../prompts/language.js";

/** A time the model gives: "hh:mm:ss" from the transcript, or "" when the idea needs none. */
const Time = z.string();
const Point = z.object({ text: z.string(), time: Time });
const Todo = z.object({ owner: z.string(), task: z.string(), time: Time });
/** A main point with what explains it; `details` may be left out. */
const MainPoint = Point.extend({ details: z.array(Point).optional() });
const Section = z.object({ heading: z.string(), points: z.array(MainPoint) });

/** What the writing pass returns. Field order is the order of writing. */
export const SummaryOutput = z.object({ title: z.string(), todos: z.array(Todo), sections: z.array(Section) });
export type SummaryOutput = z.infer<typeof SummaryOutput>;

/** What the pass for one missing topic returns. Nothing worth noting = both lists empty. */
export const TopicOutput = z.object({ points: z.array(Point), todos: z.array(Todo) });
export type TopicOutput = z.infer<typeof TopicOutput>;

export interface NotePoint {
  text: string;
  /** Seconds into the meeting; null = no timestamp. */
  t: number | null;
  /** Points under it: one level, none of their own. */
  details?: NotePoint[];
}
export interface NoteTodo extends NotePoint {
  /** Who takes it; "" when the transcript does not say. */
  owner: string;
}
export interface NoteSection {
  heading: string;
  points: NotePoint[];
}
/** The summary after the rules: what the markdown is written from. */
export interface MeetingNote {
  title: string | null;
  todos: NoteTodo[];
  sections: NoteSection[];
}

/** The words code writes into Vietnamese notes; English ones: NOTE_WORDS.en. */
export const TODO_HEADING = NOTE_WORDS.vi.todos;
export const RESTORED_DECISIONS = NOTE_WORDS.vi.restored;
export const NO_TODOS = NOTE_WORDS.vi.noTodos;

const TS = String.raw`(\d{1,2}):(\d{2})(?::(\d{2}))?`;
/** A timestamp written into the text: "[00:01:57]", "(00:01:57)", "[00:01:57–00:02:06]", "(a–b)". */
const TS_IN_TEXT = new RegExp(String.raw`\s*[[(]\s*${TS}(?:\s*[–-]\s*\d{1,2}:\d{2}(?::\d{2})?)?\s*[\])]`, "g");

/** "hh:mm:ss" / "mm:ss" (a range = its start) → seconds; null when absent or past the end of the meeting. */
export function parseTime(s: string, duration = Infinity): number | null {
  const m = new RegExp(TS).exec(s);
  if (!m) return null;
  const sec = m[3] === undefined ? Number(m[1]) * 60 + Number(m[2]) : Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
  // A time the transcript does not reach was made up (or misread): no link rather than a wrong one.
  return sec <= duration + 5 ? sec : null;
}

/** Text of a point or task: no list marks, no bold, no timestamps (the time field holds it); first timestamp kept. */
function cleanText(raw: string): { text: string; t: string | null } {
  let s = raw.replace(/\*\*/g, "").replace(/\r?\n+/g, " ");
  s = s.replace(/^\s*(?:[-*•]\s+)?(?:\[[ xX]\]\s+)?/, "");
  const first = new RegExp(String.raw`[[(]\s*${TS}`).exec(s);
  s = s.replace(TS_IN_TEXT, "");
  // "(hạn: không rõ)": an unknown deadline is left out, as the prompt says.
  s = s.replace(/\s*[(（]\s*(?:hạn|deadline)\s*[:：]\s*(?:không rõ|chưa rõ|chưa có|unclear|unknown)\s*[)）]/giu, "");
  s = s.replace(/\s{2,}/g, " ").trim();
  return { text: s, t: first ? first[0].replace(/^[[(]\s*/, "") : null };
}

const PRONOUN = /^(?:em|anh|chị|chi|bạn|mình|ad|cậu|tớ|i|you|he|she|we|they)$/i;
const UNKNOWN = /^\(?\s*(?:không rõ|chưa rõ|chưa có|n\/a|unknown|unclear|unassigned)\s*\)?$/i;
/** "Em gửi file…" → the pronoun names nobody. A capitalized word after it is a name ("Anh Nam"). */
const LEADING_PRONOUN = /^(?:[Ee]m|[Aa]nh|[Cc]hị|[Bb]ạn|[Mm]ình|[Aa]d|[Cc]ậu|[Tt]ớ)\s*[:,–-]?\s+(?=\p{Ll})/u;
const LEADING_UNKNOWN = /^\((?:không rõ|unclear)\)\s*[:,–-]?\s*/iu;

/** Owner of a task: a name, or "" for a pronoun / "(không rõ)". The brackets are added when writing, not kept. */
function cleanOwner(raw: string): string {
  const s = raw
    .replace(/\*\*/g, "")
    .replace(/[:：,]\s*$/, "")
    .trim()
    .replace(/^\(\s*(.*?)\s*\)$/u, "$1")
    .trim();
  return PRONOUN.test(s) || UNKNOWN.test(s) ? "" : s;
}

const upperFirst = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Words of an item, for comparison: no case, marks or punctuation. */
export const itemKey = (s: string) =>
  s
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .toLowerCase();

function point(p: { text: string; time: string }, duration: number): NotePoint | null {
  const c = cleanText(p.text);
  if (!c.text) return null;
  return { text: c.text, t: parseTime(p.time, duration) ?? (c.t ? parseTime(c.t, duration) : null) };
}

type RawPoint = { text: string; time: string; details?: { text: string; time: string }[] };

/** A main point and its details. A detail that only repeats it goes; details of an empty point stand alone. */
function mainPoint(p: RawPoint, duration: number): NotePoint[] {
  const main = point(p, duration);
  const details = (p.details ?? []).map((d) => point(d, duration)).filter((d): d is NotePoint => !!d);
  if (!main) return details;
  const own = details.filter((d) => itemKey(d.text) !== itemKey(main.text));
  return [own.length ? { ...main, details: own } : main];
}

/** The point and those under it. */
const withDetails = (p: NotePoint): NotePoint[] => [p, ...(p.details ?? [])];

function todo(x: { owner: string; task: string; time: string }, duration: number): NoteTodo | null {
  const p = point({ text: x.task, time: x.time }, duration);
  if (!p) return null;
  let owner = cleanOwner(x.owner);
  let text = p.text;
  if (!owner) {
    // The owner written into the task instead: a pronoun or "(không rõ)" there names nobody either.
    const lead = LEADING_UNKNOWN.exec(text) ?? LEADING_PRONOUN.exec(text);
    if (lead) text = upperFirst(text.slice(lead[0].length));
  } else if (itemKey(text).startsWith(`${itemKey(owner)} `)) {
    // "Lan" + "Lan gửi report": the name once (renderNote writes it in brackets). The task may bracket it too.
    const lead = new RegExp(String.raw`^\(?\s*${owner.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\s*\)?[\s:,–-]*`, "iu").exec(text);
    if (lead) text = upperFirst(text.slice(lead[0].length));
  }
  owner = owner.replace(/\s+/g, " ");
  return text ? { owner, text, t: p.t } : null;
}

/** Points and tasks of one pass, by the same rules (the writing pass, a missing topic). */
export function items(
  out: { points?: RawPoint[]; todos?: { owner: string; task: string; time: string }[] },
  duration = Infinity,
): { points: NotePoint[]; todos: NoteTodo[] } {
  return {
    points: (out.points ?? []).flatMap((p) => mainPoint(p, duration)),
    todos: (out.todos ?? []).map((x) => todo(x, duration)).filter((x): x is NoteTodo => !!x),
  };
}

function cleanTitle(raw: string): string | null {
  const t = raw
    .replace(/\*\*/g, "")
    .replace(/^\s*(?:TIÊU ĐỀ|tiêu đề|title)\s*[:：]\s*/i, "")
    .replace(/^#+\s*/, "")
    .trim()
    .replace(/^["“”'«]+|["“”'»]+$/g, "")
    .replace(/[.。]+$/, "")
    .trim()
    .slice(0, 120);
  return t || null;
}

/** "## ## Video", "<Lịch quay>" → "Video", "Lịch quay". */
const cleanHeading = (s: string) =>
  s
    .replace(/\*\*/g, "")
    .replace(/^[\s#]+/, "")
    .replace(/^<\s*|\s*>$/g, "")
    .trim();

/**
 * The rules on what the model returned. `duration`: end of the transcript (a later timestamp is dropped).
 */
export function applyRules(out: SummaryOutput, o: { duration?: number } = {}): MeetingNote {
  const duration = o.duration ?? Infinity;
  const todos = items({ todos: out.todos }, duration).todos;
  const sections: NoteSection[] = [];
  for (const s of out.sections) {
    const heading = cleanHeading(s.heading);
    const { points } = items({ points: s.points }, duration);
    // A section named like the action list: its points are actions the model put in the wrong place.
    if (isTodoHeading(heading)) {
      // A task is one line: its details follow the colon.
      todos.push(
        ...points.map(({ text, t, details }) => ({
          owner: "",
          text: details ? `${text.replace(/[\s.:;]+$/, "")}: ${details.map((d) => d.text).join("; ")}` : text,
          t,
        })),
      );
      continue;
    }
    if (!heading) continue;
    // The same heading twice: one section, as the prompt asks (gom theo logic).
    const same = sections.find((x) => itemKey(x.heading) === itemKey(heading));
    if (same) same.points.push(...points);
    else sections.push({ heading, points });
  }
  // Each task once; a topic point that only repeats a task goes (Qwen3-8B wrote the list again as a topic).
  const seen = new Set<string>();
  const kept = todos.filter((x) => {
    const k = itemKey(`${x.owner} ${x.text}`);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  const taskKeys = new Set(kept.flatMap((x) => [itemKey(x.text), itemKey(`${x.owner} ${x.text}`)]));
  const isTask = (p: NotePoint) => taskKeys.has(itemKey(p.text));
  for (const s of sections)
    s.points = s.points.flatMap((p) => {
      const { details, ...main } = p;
      const own = details?.filter((d) => !isTask(d)) ?? [];
      // What explains a task is not in the task: it stays, under its words.
      if (!own.length) return isTask(p) ? [] : [main];
      return [{ ...main, details: own }];
    });
  return { title: cleanTitle(out.title), todos: kept, sections: sections.filter((s) => s.points.length) };
}

/** "Vướng mắc" and "Vướng mắc cần xử lý" name the same group: one starts the other, whole words. */
function sameGroup(a: string, b: string): boolean {
  const x = itemKey(a);
  const y = itemKey(b);
  return x === y || (!!x && !!y && (x.startsWith(`${y} `) || y.startsWith(`${x} `)));
}

/**
 * The note's sections in its template's shape (docs/design/summary-templates.md): the template's groups in its order,
 * a fixed group once (points of groups the model wrote twice or under a longer/shorter name joined), the groups of a
 * repeating slot ("one per person") in the model's order at that slot, and anything else last under "Khác" — content
 * is never dropped for not fitting. A template without groups leaves the note as it is.
 */
export function fitTemplate(n: MeetingNote, t: SummaryTemplate | undefined, language: MeetingLanguage = "vi"): MeetingNote {
  if (!t?.sections.length) return n;
  const slots: NoteSection[][] = t.sections.map(() => []);
  const other: NotePoint[] = [];
  const words = NOTE_WORDS[language];
  const each = t.sections.findIndex((x) => x.each);
  for (const s of n.sections) {
    const fixed = t.sections.findIndex((x) => !x.each && sameGroup(x.heading, s.heading));
    if (fixed >= 0) {
      const slot = slots[fixed]!;
      if (slot.length) slot[0]!.points.push(...s.points);
      else slot.push({ heading: t.sections[fixed]!.heading, points: [...s.points] });
    } else if (each >= 0 && !sameGroup(s.heading, words.other) && !sameGroup(s.heading, words.restored))
      slots[each]!.push({ ...s, points: [...s.points] });
    else other.push(...s.points);
  }
  const sections = slots.flat().filter((s) => s.points.length);
  if (other.length) sections.push({ heading: words.other, points: other });
  return { ...n, sections };
}

/** Every timestamp of the note (tasks and points). */
export function noteTimes(n: MeetingNote, which: "all" | "todos" = "all"): number[] {
  const list: NotePoint[] = which === "todos" ? n.todos : [...n.todos, ...n.sections.flatMap((s) => s.points.flatMap(withDetails))];
  return list.map((p) => p.t).filter((t): t is number => t !== null);
}

/** A topic written alone: its tasks join the action list, its points become a "## <name>" section. */
export function addTopic(n: MeetingNote, name: string, add: { points: NotePoint[]; todos: NoteTodo[] }): MeetingNote {
  const out: MeetingNote = { ...n, todos: [...n.todos, ...add.todos], sections: [...n.sections] };
  if (add.points.length) {
    const heading = cleanHeading(name);
    const same = out.sections.findIndex((s) => itemKey(s.heading) === itemKey(heading));
    if (same >= 0) out.sections[same] = { ...out.sections[same]!, points: [...out.sections[same]!.points, ...add.points] };
    else out.sections.push({ heading, points: add.points });
  }
  return out;
}

/**
 * The markdown the app reads (todos.ts, the note view): "## Việc cần làm" first, then the sections.
 * `- [ ] (<Tên>) <việc> [hh:mm:ss]`; a point's details are indented under it; no task = one plain line, which is not a checkbox.
 * The owner in brackets so a glance down the list tells who takes what (renderer markdown.ts reads it back).
 */
export function renderNote(n: MeetingNote, language: MeetingLanguage = "vi"): string {
  const words = NOTE_WORDS[language];
  const at = (t: number | null) => (t === null ? "" : ` [${formatTime(t)}]`);
  const todos = n.todos.length ? n.todos.map((x) => `- [ ] ${x.owner ? `(${x.owner}) ` : ""}${x.text}${at(x.t)}`) : [words.noTodos];
  const lines = (p: NotePoint) => withDetails(p).map((x, i) => `${i ? "  " : ""}- ${x.text}${at(x.t)}`);
  const sections = n.sections.flatMap((s) => ["", `## ${s.heading}`, ...s.points.flatMap(lines)]);
  return [`## ${words.todos}`, ...todos, ...sections].join("\n");
}
