/**
 * The meeting's context without the user typing it (users rarely type a good one).
 * Two parts, both into the whisper prompt (tầng 1, glossary.ts buildTopicPrompt):
 *  - saidTerms: terms heard so far, found in code (no LLM): the meeting's own terms and library terms, spelt right or as
 *    a known mishearing (tầng 3 variant), and "similar" words close to a library term. Only LIBRARY spellings come out:
 *    whisper's own unsure spellings fed back make it repeat them (lab #2, #3).
 *  - an LLM guess of the topics from the first minutes (`CONTEXT_SYSTEM`), checked by checkContext: its terms only
 *    from saidTerms, and its topic only from Vietnamese words and names said often enough, known, or typed in the notes.
 * The sentence is always the same template: "Cuộc họp {topic}. Bàn về {terms}." (a fixed form: the wording alone
 * moved WER by up to 9 points, lab #5, #6).
 *
 * The model answers in structured JSON: up to CONTEXT_OPTIONS topics with a score each (the app uses the best and lets
 * the user pick another), and the heard terms it finds the meeting is about, scored too.
 *
 * Pure: the LLM call is the caller's (CLI `live-context` for gomnote-lab, app/live-context.ts).
 */
import { z } from "zod";
import type { LexiconEntry } from "../../core/data.js";
import type { LLMProvider } from "../../core/llm.js";
import {
  CONTEXT_NOTES_RULE,
  CONTEXT_PREVIOUS_RULE,
  CONTEXT_SYSTEM,
  CONTEXT_TEMPLATE_RULE,
  contextUser,
  type TemplateChoice,
} from "../prompts/meeting.js";
import { withContext } from "../prompts/context.js";
import type { Segment } from "../../core/types.js";
import { stripDiacritics } from "./normalize.js";
import { Lexicon } from "./lexicon.js";
import { liveTermHints } from "./live-terms.js";
import { termCounter, termKey } from "./term-hints.js";

/**
 * The model's answer (structured JSON): up to CONTEXT_OPTIONS topics, each with how sure the
 * model is (0–1), and the heard terms the meeting really is about, each scored the same way.
 */
export const ContextOutput = z.object({
  contexts: z.array(z.object({ topic: z.string(), score: z.number() })),
  terms: z.array(z.object({ term: z.string(), score: z.number() })),
  sure: z.boolean(),
});
export type ContextGuess = z.infer<typeof ContextOutput>;

/** With a list of templates (the app; not gomnote-lab): also which one fits, "" = none (CONTEXT_TEMPLATE_RULE). */
export const ContextTemplateOutput = ContextOutput.extend({ template: z.string() });

/** Topics offered to the user while recording; the best one is used until they pick another. */
export const CONTEXT_OPTIONS = 3;

export interface SaidTerm {
  term: string;
  /** Times heard (spelt right + known mishearings; similar: the word heard). */
  count: number;
  /** meeting = one of the meeting's terms; known = a library term the meeting lacks; similar = heard close to one. */
  from: "meeting" | "known" | "similar";
}

/** A similar word must be heard this often before its library term is trusted (a near miss can be another word). */
export const SIMILAR_MIN = 3;
/** A capital past the first letter (or a digit): a name or a code. */
const MARKED = /[A-Z0-9]/;
/** The prompt asks for 6–10 words; a bit over is kept, a paragraph is not. */
const TOPIC_MAX_WORDS = 14;
/** Times a name in the topic must be said (in the transcript) when it is not a term: once is often a mishearing. */
const TOPIC_NAME_MIN = 2;
/** Characters of the user's notes the guess reads (a pasted document is not sent whole). */
const NOTES_MAX = 4000;

export interface SaidInput {
  segments: Segment[];
  library: string[];
  lexicon: LexiconEntry[];
  meetingTerms: string[];
  ignore: string[];
  /** Keys of terms the user said no to in this meeting (LiveTermSuggester): not offered again. */
  dismissed?: Iterable<string>;
}

/** Times each of `terms` is heard as a tầng 3 variant (misheard), by termKey. */
function misheardCounts(segments: Segment[], lexicon: LexiconEntry[], terms: string[]): Map<string, number> {
  const lex = new Lexicon(lexicon, terms);
  const out = new Map<string, number>();
  for (const s of segments)
    for (const c of lex.correctText(s.text).changes) {
      const k = termKey(c.to);
      if (termKey(c.from) !== k) out.set(k, (out.get(k) ?? 0) + 1);
    }
  return out;
}

/** Terms heard so far, most heard first. Meeting terms: once is enough (already the meeting's). */
export function saidTerms(i: SaidInput): SaidTerm[] {
  const said = termCounter(i.segments);
  const misheard = misheardCounts(i.segments, i.lexicon, i.meetingTerms);
  const out: SaidTerm[] = [];
  for (const term of i.meetingTerms) {
    const count = said(term).count + (misheard.get(termKey(term)) ?? 0);
    if (count) out.push({ term, count, from: "meeting" });
  }
  const hints = liveTermHints({ ...i, notes: "", dismissed: i.dismissed ?? [] });
  for (const h of hints) {
    if (h.kind === "known") out.push({ term: h.term, count: h.count, from: "known" });
    else if (h.kind === "similar" && h.count >= SIMILAR_MIN) out.push({ term: h.term, count: h.count, from: "similar" });
  }
  const seen = new Set<string>();
  return out.filter((t) => !seen.has(termKey(t.term)) && seen.add(termKey(t.term))).sort((a, b) => b.count - a.count);
}

/** A library term said this often (spelt right or misheard) is the meeting's for tầng 3 after the meeting. */
export const LIBRARY_SAID_MIN = 2;

/**
 * Library terms said in the whole meeting, spelt right or as a tầng 3 variant, at least LIBRARY_SAID_MIN times, in
 * library order. After the meeting they join its terms for tầng 3 and 4 (pipeline/stages/text.ts lexiconStage): the
 * library has no groups, so nothing else brings a term the live suggestions did not add (short ones
 * are never added live, lab #3), nor any term to a meeting imported from a file.
 */
export function libraryTermsSaid(segments: Segment[], library: string[], lexicon: LexiconEntry[], min = LIBRARY_SAID_MIN): string[] {
  const said = termCounter(segments);
  const misheard = misheardCounts(segments, lexicon, library);
  return library.filter((t) => said(t).count + (misheard.get(termKey(t)) ?? 0) >= min);
}

/** Prompt terms in order: those heard (most first), then the meeting's others (buildTopicPrompt keeps the first few). */
export function promptTermOrder(said: SaidTerm[], meetingTerms: string[], first: string[] = []): string[] {
  const out: string[] = [];
  const have = new Set<string>();
  for (const t of [...first, ...said.map((s) => s.term), ...meetingTerms]) {
    const k = termKey(t);
    if (!k || have.has(k)) continue;
    have.add(k);
    out.push(t);
  }
  return out;
}

export interface ContextOption {
  /** "Cuộc họp {topic}". */
  about: string;
  /** The model's own 0–1 (clamped): not a WER, there is no reference during a meeting. */
  score: number;
}

export interface CheckedContext {
  /** Usable topics, best first (at most CONTEXT_OPTIONS); empty when the model is unsure or none passed. */
  options: ContextOption[];
  /** The guess's terms that are heard terms, in the heard terms' spelling, best score first. */
  terms: string[];
  /** Why topics were not used (one line each). */
  rejected: string[];
}

const clamp01 = (n: number) => (Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0);

/**
 * The model's guess, checked: terms only from `said` (its spelling); the model unsure → no topic; each topic dropped
 * when too long, or a marked word (Latin, capital, digit) in it is neither a heard term, nor said TOPIC_NAME_MIN times,
 * nor in the user's `notes` (typed, so not a mishearing).
 */
export function checkContext(g: ContextGuess, said: SaidTerm[], segments: Segment[], notes = ""): CheckedContext {
  const byKey = new Map(said.map((s) => [termKey(s.term), s.term]));
  const terms = [
    ...new Set(
      [...g.terms]
        .sort((a, b) => clamp01(b.score) - clamp01(a.score))
        .map((t) => byKey.get(termKey(t.term)))
        .filter((t): t is string => !!t),
    ),
  ];
  if (!g.sure) return { options: [], terms, rejected: ["unsure"] };
  const options: ContextOption[] = [];
  const rejected: string[] = [];
  const heard = termCounter(segments);
  const noted = termCounter([{ id: "notes", track: "me", start: 0, end: 0, text: notes }]);
  const backed = (word: string) => heard(word).count >= TOPIC_NAME_MIN || noted(word).count > 0;
  for (const c of [...g.contexts].sort((a, b) => clamp01(b.score) - clamp01(a.score))) {
    const r = checkTopic(c.topic, byKey, backed);
    if (typeof r !== "string") rejected.push(`${c.topic}: ${r.rejected}`);
    else if (!options.some((o) => o.about.toLowerCase() === r.toLowerCase())) options.push({ about: r, score: clamp01(c.score) });
    if (options.length >= CONTEXT_OPTIONS) break;
  }
  return { options, terms, rejected };
}

/** One topic: "Cuộc họp {topic}", or why not. */
function checkTopic(raw: string, byKey: Map<string, string>, backed: (word: string) => boolean): string | { rejected: string } {
  let topic = raw
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^(?:cuộc\s+)?họp\s+/iu, "")
    .replace(/[.。;,:\s]+$/u, "");
  if (!topic) return { rejected: "empty" };
  // Too long: keep the clauses before a comma that fit; none fit = not a topic.
  let ws = topic.split(" ");
  if (ws.length > TOPIC_MAX_WORDS) {
    const head = ws.slice(0, TOPIC_MAX_WORDS).join(" ");
    const cut = head.lastIndexOf(",");
    if (cut < 0) return { rejected: "too long" };
    topic = head.slice(0, cut);
    ws = topic.split(" ");
  }
  for (const [n, w] of ws.entries()) {
    const bare = w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
    if (!bare || stripDiacritics(bare) !== bare) continue; // a word with marks is Vietnamese
    // The topic's first letter is a capital anyway: "Review" is "review".
    const word = n === 0 ? bare[0]!.toLowerCase() + bare.slice(1) : bare;
    const named = MARKED.test(word.slice(1)) || /[0-9]/.test(word) || /^[A-Z]/.test(word);
    // Plain words ("video", "review") are the model's summary, fine even when not said as such.
    if (!named) continue;
    const key = termKey(word);
    if ([...byKey.keys()].some((k) => k === key || k.includes(key))) continue;
    // Names and codes ("YEP", "K52M"): said TOPIC_NAME_MIN times, a single one is often a mishearing fed back.
    if (!backed(word)) return { rejected: `"${bare}" not backed by the transcript` };
  }
  // "Cuộc họp review …": the topic's first letter in lower case, unless it starts an acronym ("AI", "QA").
  const head = /^\p{Lu}\p{Lu}/u.test(topic) ? topic : topic[0]!.toLowerCase() + topic.slice(1);
  return `Cuộc họp ${head}`;
}

/** The segments up to `atSec` of meeting time, as the guess sees them (the live transcript then). */
export const upTo = (segments: Segment[], atSec: number) => segments.filter((s) => s.end <= atSec);

/**
 * Ask the model what the meeting is about (one call, effort low) and check its answer. `profile`: the user's own
 * words about their work (Cài đặt → Hồ sơ), as for every prompt. `notes`: what they typed in this meeting. `previous`:
 * the options of an earlier guess, none picked: one still right comes back word for word (a reworded prompt moves WER).
 */
export async function guessContext(
  llm: LLMProvider,
  i: {
    segments: Segment[];
    said: SaidTerm[];
    folder?: string;
    profile?: string;
    templates?: readonly TemplateChoice[];
    notes?: string;
    previous?: readonly ContextOption[];
  },
): Promise<{ guess: ContextGuess; checked: CheckedContext; template: string | null }> {
  const lines = i.segments.map((s) => ({ at: s.start, text: s.text }));
  const terms = i.said.map(({ term, count }) => ({ term, count }));
  const tpl = i.templates?.filter((t) => t.id !== "general") ?? [];
  const notes = (i.notes ?? "").trim().slice(0, NOTES_MAX);
  const previous = (i.previous ?? []).map((o) => ({ topic: o.about.replace(/^Cuộc họp /u, ""), score: o.score }));
  const more = { notes, previous };
  const rules = (notes ? CONTEXT_NOTES_RULE : "") + (previous.length ? CONTEXT_PREVIOUS_RULE : "");
  if (!tpl.length) {
    const guess = await llm.json({
      system: withContext(CONTEXT_SYSTEM + rules, { about: i.profile }),
      user: contextUser(lines, terms, i.folder ?? "", undefined, more),
      schema: ContextOutput,
      effort: "low",
    });
    return { guess, checked: checkContext(guess, i.said, i.segments, notes), template: null };
  }
  const guess = await llm.json({
    system: withContext(CONTEXT_SYSTEM + CONTEXT_TEMPLATE_RULE + rules, { about: i.profile }),
    user: contextUser(lines, terms, i.folder ?? "", tpl, more),
    schema: ContextTemplateOutput,
    effort: "low",
  });
  const checked = checkContext(guess, i.said, i.segments, notes);
  return { guess, checked, template: checkTemplate(guess.template, guess.sure, tpl) };
}

/** The template the model picked: one of the list, and only when it is sure what the meeting is (else no suggestion). */
export function checkTemplate(raw: string, sure: boolean, templates: readonly TemplateChoice[]): string | null {
  const id = raw.trim();
  if (!sure || !id || id === "general") return null;
  return templates.some((t) => t.id === id) ? id : null;
}
