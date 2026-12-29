/**
 * Summary over the cleaned transcript. Runs only after whisper is unloaded.
 * The template is code (open source); only the transcript is data. Every word sent to the LLM is in
 * ../prompts/summary.ts; this file decides which passes run and joins their results.
 */
import type { MeetingLanguage } from "../../core/asr.js";
import type { Effort, LLMProvider } from "../../core/llm.js";
import type { MeetingSpeaker, Segment } from "../../core/types.js";
import type { SummaryTemplate } from "../../core/data.js";
import { formatTime, whoSaid } from "../output/markdown.js";
import type { SummaryStep } from "../../core/pipeline-events.js";
import {
  OUTLINE_SYSTEM,
  PART_SYSTEM,
  TOPIC_SYSTEM,
  combineMessage,
  notesBlock,
  outlineMessage,
  partMessage,
  partNotes,
  summarySystem,
  topicMessage,
  transcriptMessage,
} from "../prompts/summary.js";
import { type PromptContext, withContext } from "../prompts/context.js";
import { NOTE_WORDS, type NoteWords, writtenIn } from "../prompts/language.js";
import { templateIn } from "../prompts/templates.js";
import {
  type MeetingNote,
  type NoteTodo,
  TopicOutput,
  addTopic,
  applyRules,
  fitTemplate,
  items,
  noteTimes,
  renderNote,
  SummaryOutput,
} from "./note.js";

/** "Tôi" / "Họ" as the notes will call them. */
function speaker(s: Segment, speakers: MeetingSpeaker[] | undefined, words: NoteWords): string {
  const who = whoSaid(s, speakers);
  return who === NOTE_WORDS.vi.me ? words.me : who === NOTE_WORDS.vi.them ? words.them : who;
}

function transcriptForLLM(segments: Segment[], speakers: MeetingSpeaker[] | undefined, words: NoteWords): string {
  return segments.map((s) => `[${formatTime(s.start)}] ${speaker(s, speakers, words)}: ${s.text}`).join("\n");
}

export {
  OUTLINE_SYSTEM,
  PART_SYSTEM,
  SUMMARY_SYSTEM,
  TOPIC_SYSTEM,
  NOTES_REMINDER,
  USER_NOTES_MAX,
  notesBlock,
  summarySystem,
} from "../prompts/summary.js";

export interface Topic {
  start: number;
  end: number;
  name: string;
  keywords: string[];
}

const hms = (t: string) => t.split(":").reduce((a, x) => a * 60 + Number(x), 0);

/** "[00:09:32–00:10:14] Diễn giả và tiệc — diễn giả, tiệc, Đà Nẵng" lines of the outline pass. */
export function parseTopics(outline: string): Topic[] {
  const TS = String.raw`\d{1,2}:\d{2}(?::\d{2})?`;
  const re = new RegExp(String.raw`^\s*(?:[-*#]+\s*)?\[(${TS})\s*[–-]\s*(${TS})\]\s*(.+?)\s*$`);
  const split = (x: string) =>
    x
      .split(/[,;]/)
      .map((k) => k.trim().replace(/^["“]|["”]$/g, ""))
      .filter(Boolean);
  const out: Topic[] = [];
  for (const line of outline.split("\n")) {
    const m = re.exec(line.replace(/\*\*/g, ""));
    if (!m) continue;
    // "<name> — <keywords>"; the model sometimes writes only the keywords: then they name it too.
    const parts = m[3]!.split(/\s+[—–]\s+|\s-\s/);
    const name = parts.length > 1 ? parts[0]!.trim() : split(m[3]!).slice(0, 3).join(", ");
    const keywords = split(parts.length > 1 ? parts.slice(1).join(", ") : m[3]!);
    if (keywords.length) out.push({ start: hms(m[1]!), end: hms(m[2]!), name, keywords });
  }
  return out;
}

/**
 * Topics of the outline the note does not cover. Each idea of the note carries a transcript
 * timestamp, so a topic is covered when a timestamp of the note falls inside its time range
 * (±5s). Keywords were tried first and failed both ways: shared words ("chụp hình") hid a
 * missing topic, and paraphrase ("Độ dài video" → "kéo dài") flagged a present one.
 * Topics under 30s are not checked (greetings, goodbyes).
 */
export function missingTopics(topics: Topic[], note: MeetingNote): Topic[] {
  const marks = noteTimes(note);
  return topics.filter((t) => t.end - t.start >= 30 && !marks.some((x) => x >= t.start - 5 && x <= t.end + 5));
}

export interface Summary {
  /** Title proposed by the model; null when it gave none. */
  title: string | null;
  /** Markdown body, starting at "## Việc cần làm" ("## Action items" in English), written from `note` (renderNote). */
  markdown: string;
  /** The summary as data, after the rules (note.ts). */
  note: MeetingNote;
}

function summaryOf(note: MeetingNote, template: SummaryTemplate | undefined, language: MeetingLanguage): Summary {
  const n = fitTemplate(note, template, language);
  return { title: n.title, markdown: renderNote(n, language), note: n };
}

export interface SummarizeOptions {
  /** Two passes: an outline of every topic first, then the note from transcript + outline. */
  outline?: boolean;
  /** Effort of the outline pass (default: the summary's). */
  outlineEffort?: Effort;
  /** Identified voices: segments are labelled with their names instead of "Họ". */
  speakers?: MeetingSpeaker[];
  /** "Ghi chú của tôi" (notes.md): given to the pass that writes the note (not outline/part/topic passes). */
  userNotes?: string;
  /** System prompt of the writing pass instead of SUMMARY_SYSTEM (config llm.summarySystem); "" / unset = built-in. */
  system?: string;
  /** Summary template (prompts/templates.ts): the groups of the note and rules of this kind of meeting; unset = general. */
  template?: SummaryTemplate;
  /**
   * Who the user is, the language spoken and the language to write in (prompts/context.ts), added to every pass's system
   * prompt. `write` unset = Vietnamese.
   */
  context?: PromptContext;
  /** Which pass is running (pipeline-events.ts); `done`/`total` for the parts of a long meeting. */
  onStep?: (step: SummaryStep, done?: number, total?: number) => void;
}

/** Tokens kept free for the outline next to the transcript in pass 2. */
const OUTLINE_RESERVE = 2000;

/**
 * One call when the transcript fits the provider's context (two with `outline`: outline, then
 * note). Otherwise (local model, long meeting): notes per part, then the summary from the notes;
 * the part notes already are the first pass, so no outline is added there.
 */
export async function summarize(
  segments: Segment[],
  llm: LLMProvider,
  effort: Effort,
  log: (m: string) => void = () => {},
  opts: SummarizeOptions = {},
): Promise<Summary> {
  const language = opts.context?.write ?? "vi";
  const words = NOTE_WORDS[language];
  const wrap = (segs: Segment[]) => transcriptMessage(transcriptForLLM(segs, opts.speakers, words));
  const user = wrap(segments);
  const mine = writtenIn(notesBlock(opts.userNotes), language);
  const ctxOf = (s: string) => withContext(writtenIn(s, language), opts.context);
  // A prompt of the lab's own replaces the template too: its groups are not the template's to fit.
  const template = opts.system?.trim() || !opts.template ? undefined : templateIn(opts.template, language);
  const system = ctxOf(summarySystem(!!mine, opts.system, template, words.other));
  if (language !== "vi") log(`summary: written in ${language}`);
  if (template?.sections.length || template?.rules.trim()) log(`summary: template ${template.id}`);
  // A topic the note left out goes to "Khác" when the template fixes the groups (its name is not one of them).
  const topicHeading = (name: string) => (template?.sections.length ? words.other : name);
  const duration = segments.reduce((m, s) => Math.max(m, s.end), 0);
  // Appended to whatever the writing pass reads: the user's notes.
  if (mine) log(`summary: with the user's notes (${mine.length} chars)`);
  const write = async (u: string): Promise<MeetingNote> =>
    applyRules(await llm.json({ system, user: u + mine, schema: SummaryOutput, effort }), { duration });
  // One topic the note left out, written alone from its slice of the transcript.
  const writeTopic = async (note: MeetingNote, t: Topic): Promise<MeetingNote> => {
    const slice = segments.filter((x) => x.end >= t.start - 5 && x.start <= t.end + 5);
    if (!slice.length) return note;
    log(`summary: missing topic "${t.name}"`);
    opts.onStep?.("missing-topic");
    const reply = await llm.json({
      system: ctxOf(TOPIC_SYSTEM),
      user: topicMessage(t.name, wrap(slice)),
      schema: TopicOutput,
      effort: opts.outlineEffort ?? effort,
    });
    return addTopic(note, topicHeading(t.name), items(reply, duration));
  };
  const budget = llm.maxInputTokens && llm.countTokens ? llm.maxInputTokens - (await llm.countTokens(system + mine)) - 256 : Infinity;
  const need = budget === Infinity ? 0 : await llm.countTokens!(user);
  // How the summary is built and why (read by gomnote-lab): "plan one|outline|parts=N (…)".
  const sizes = budget === Infinity ? "no context limit" : `transcript ${need} tokens, budget ${budget}`;
  if (opts.outline && need + OUTLINE_RESERVE <= budget) {
    log(`summary: plan outline (${sizes})`);
    log("summary: outline");
    opts.onStep?.("outline");
    const outline = (await llm.text({ system: ctxOf(OUTLINE_SYSTEM), user, effort: opts.outlineEffort ?? effort })).trim();
    log("summary: writing from outline");
    opts.onStep?.("from-outline");
    let note = await write(outlineMessage(user, outline));
    // Pass 3: the small model still drops whole topics it was given; find them in code and
    // write each one alone from its slice of the transcript (few, short calls).
    for (const t of missingTopics(parseTopics(outline), note).slice(0, 4)) note = await writeTopic(note, t);
    return summaryOf(note, template, language);
  }
  if (need <= budget) {
    log(`summary: plan one (${sizes})`);
    return summaryOf(await write(user), template, language);
  }

  // Split by an even share of tokens, cutting between segments. 15% headroom: the per-part
  // estimate assumes tokens are spread evenly over characters.
  const parts = Math.ceil(need / (budget * 0.85));
  const perPart = user.length / parts;
  const groups: Segment[][] = [[]];
  let chars = 0;
  for (const s of segments) {
    const len = transcriptForLLM([s], opts.speakers, words).length + 1;
    if (chars + len > perPart && groups[groups.length - 1]!.length) {
      groups.push([]);
      chars = 0;
    }
    groups[groups.length - 1]!.push(s);
    chars += len;
  }
  log(`summary: plan parts=${groups.length} (${sizes})`);
  const notes: string[] = [];
  const topics: Topic[] = [];
  for (const [i, g] of groups.entries()) {
    log(`summary: part ${i + 1}/${groups.length}`);
    opts.onStep?.("part", i + 1, groups.length);
    const part = partMessage(i + 1, groups.length, wrap(g));
    const n = await llm.text({ system: ctxOf(PART_SYSTEM), user: part, effort });
    notes.push(partNotes(i + 1, formatTime(g[0]!.start), formatTime(g[g.length - 1]!.end), n.trim()));
    // Topics of this part, from its transcript: checked against the final note below.
    if (opts.outline)
      topics.push(...parseTopics(await llm.text({ system: ctxOf(OUTLINE_SYSTEM), user: part, effort: opts.outlineEffort ?? effort })));
  }
  log("summary: combining parts");
  opts.onStep?.("combine");
  let note = await write(combineMessage(notes));

  // Topics the combined note left out: written alone from their transcript slice (as pass 3).
  for (const t of missingTopics(topics, note).slice(0, 6)) note = await writeTopic(note, t);

  // Tasks and decisions the part notes marked but the combined note dropped: added in code.
  const lost = missingMarked(markedLines(notes.join("\n")), note);
  if (lost.length)
    log(
      `summary: restored ${lost.filter((m) => m.kind === "VIỆC").length} task(s), ${lost.filter((m) => m.kind === "CHỐT").length} decision(s) from the part notes`,
    );
  return summaryOf(restoreMarked(note, lost, language), template, language);
}

/** A "VIỆC:" (task) or "CHỐT:" (decision) line of the part notes, with its timestamp. */
export interface Marked {
  kind: "VIỆC" | "CHỐT";
  text: string;
  t: number;
}

const TS_RE = /\[(\d{1,2}:\d{2}(?::\d{2})?)\]/;

/** Marked lines of the part notes; a line without a timestamp cannot be checked and is skipped. Exported for tests. */
export function markedLines(notes: string): Marked[] {
  const out: Marked[] = [];
  const seen = new Set<string>();
  for (const raw of notes.split("\n")) {
    const line = raw.replace(/\*\*/g, "");
    const m = /(VIỆC|CHỐT)\s*[:：]\s*(.+)$/u.exec(line);
    const ts = TS_RE.exec(line);
    if (!m || !ts) continue;
    const text = m[2]!
      .replace(new RegExp(TS_RE.source, "g"), "")
      .replace(/\s+/g, " ")
      .replace(/[\s.;,]+$/, "")
      .trim();
    const key = `${m[1]}|${text.toLowerCase()}`;
    if (!text || seen.has(key)) continue;
    seen.add(key);
    out.push({ kind: m[1] as Marked["kind"], text, t: hms(ts[1]!) });
  }
  return out;
}

/** Two-word phrases of a text (lowercase, marks kept: Vietnamese syllables differ by them). */
function phrases(s: string): Set<string> {
  const w = s
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
  return new Set(w.slice(1).map((x, i) => `${w[i]} ${x}`));
}

/**
 * Whether a task's wording is inside another: at least 2 of its two-word phrases, and a fifth of them.
 * A merged task ("Hoàn tất video: thu lại lời đọc, chọn nhạc mở đầu") keeps the key phrases of its steps.
 */
function sameTask(step: Set<string>, task: Set<string>): boolean {
  let shared = 0;
  for (const p of step) if (task.has(p)) shared++;
  return shared >= 2 && shared * 5 >= step.size;
}

/**
 * Marked lines the note does not cover. A decision: any timestamp of the note within ±tol seconds (the wording changes).
 * A task: an action item within ±tol, or one whose words hold it. The prompt merges the steps of one task into one
 * item with one time, so the other steps are covered by words. Lost tasks that repeat one another are
 * restored once.
 */
export function missingMarked(marked: Marked[], note: MeetingNote, tol = 15): Marked[] {
  const todoMarks = noteTimes(note, "todos");
  const allMarks = noteTimes(note);
  const tasks = note.todos.map((x) => phrases(`${x.owner} ${x.text}`));
  const out: Marked[] = [];
  for (const m of marked) {
    if ((m.kind === "VIỆC" ? todoMarks : allMarks).some((x) => Math.abs(x - m.t) <= tol)) continue;
    if (m.kind === "VIỆC") {
      const own = phrases(m.text);
      if (tasks.some((t) => sameTask(own, t))) continue;
      tasks.push(own);
    }
    out.push(m);
  }
  return out;
}

/** Tasks into the action list; each decision after the topic point nearest in time. Exported for tests. */
export function restoreMarked(note: MeetingNote, lost: Marked[], language: MeetingLanguage = "vi"): MeetingNote {
  const words = NOTE_WORDS[language];
  const tasks: NoteTodo[] = lost.filter((m) => m.kind === "VIỆC").map((m) => ({ owner: "", text: m.text, t: m.t }));
  const out: MeetingNote = {
    ...note,
    todos: [...note.todos, ...tasks],
    sections: note.sections.map((s) => ({ ...s, points: [...s.points] })),
  };
  for (const d of lost.filter((m) => m.kind === "CHỐT")) {
    const point = { text: `${words.decided}: ${d.text}`, t: d.t };
    let best: [number, number] | null = null;
    let bestDist = Infinity;
    for (const [si, s] of out.sections.entries())
      for (const [pi, p] of s.points.entries()) {
        for (const { t } of [p, ...(p.details ?? [])]) {
          if (t === null || Math.abs(t - d.t) >= bestDist) continue;
          best = [si, pi];
          bestDist = Math.abs(t - d.t);
        }
      }
    if (best) out.sections[best[0]]!.points.splice(best[1] + 1, 0, point);
    else {
      const other = out.sections.find((s) => s.heading === words.restored);
      if (other) other.points.push(point);
      else out.sections.push({ heading: words.restored, points: [point] });
    }
  }
  return out;
}
