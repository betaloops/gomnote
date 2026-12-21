/**
 * Term suggestions for the glossary: after the summary, while the LLM
 * is still loaded, the model picks new glossary terms from the meeting. They go to a review queue in the
 * app; nothing is added by itself (a misheard transcript would teach the glossary the mistake).
 *
 * The model only CHOOSES among candidates found in code, never reads the whole meeting again:
 *  1. candidates (deterministic): words of the final transcript in plain Latin letters that cannot be a
 *     Vietnamese syllable ("campaign", "TikTok") or are written in capitals ("SEO"), said ≥ 2 times, not
 *     in the glossary nor in the user's ignore list; each with 1–2 quotes. Small input, also for Qwen.
 *  2. the model keeps the real terms (may join neighbours into a phrase, fix capitals).
 *  3. code checks every answer: its letters must occur in the transcript ≥ 2 times, and it must be new.
 *
 * Tested on 3 real meetings with Qwen3.5-9B: about half the answers worth adding; phrases said once
 * (device names) and a mishearing of a library term ("SoTalk" while "SkyTalk" is in the glossary) were the noise.
 * Hence the count ≥ 2 on the whole answer (candidates already need it, a joined phrase did not) and `nearTerm`,
 * which the review queue uses to ask "Có phải SkyTalk?" instead of offering the mishearing as a new term.
 */
import { z } from "zod";
import type { LLMProvider } from "../../core/llm.js";
import type { TermHint } from "../../core/data.js";
import type { Segment } from "../../core/types.js";
import { levenshtein, norm, stripDiacritics, words } from "./normalize.js";
import { type PromptContext, withContext } from "../prompts/context.js";
import { termsSystem, termsUser } from "../prompts/terms.js";

export interface Candidate {
  word: string;
  count: number;
  quotes: { at: number; text: string }[];
}

const MAX_HINTS = 10;
/** Times a suggested term must be said in the meeting (whole answer, also a phrase the model joined). */
export const MIN_HINT_COUNT = 2;

export const TERMS_SYSTEM = termsSystem(MAX_HINTS);
export { termsUser } from "../prompts/terms.js";
const MAX_QUOTE = 160;

/** A word in plain Latin letters could still be Vietnamese without its marks ("anh", "set", "team"). */
const VIET_SYLLABLE = /^(ngh|ng|nh|ch|gh|gi|kh|ph|qu|th|tr|[bcdghklmnprstvx])?[aeiouy]{1,3}(ch|ng|nh|[cmnpt])?$/;

export function maybeVietnamese(word: string): boolean {
  return VIET_SYLLABLE.test(word.toLowerCase());
}

/** Folded key of a term: no marks, no case, no spaces/punctuation ("Ad Set" = "adset"). */
export const termKey = (s: string) => norm(s).replace(/ /g, "");

/** Glossary terms and every word of them: a candidate that is one of these is known already. */
export function knownWords(terms: string[]): Set<string> {
  const out = new Set<string>();
  for (const t of terms) {
    out.add(termKey(t));
    for (const w of norm(t).split(" ")) if (w) out.add(w);
  }
  return out;
}

/** The sentence, cut to ~160 characters around `word`. */
export function cut(text: string, word: string): string {
  const t = text.replace(/\s+/g, " ").trim();
  if (t.length <= MAX_QUOTE) return t;
  const i = Math.max(0, t.toLowerCase().indexOf(word.toLowerCase()) - 60);
  const s = t.slice(i, i + MAX_QUOTE);
  return `${i > 0 ? "…" : ""}${s}${i + MAX_QUOTE < t.length ? "…" : ""}`;
}

export function candidates(segments: Segment[], known: Set<string>, ignore: Set<string>, max = 60, minCount = 2): Candidate[] {
  const by = new Map<string, { spellings: Map<string, number>; segs: Segment[] }>();
  for (const s of segments) {
    const seen = new Set<string>();
    for (const w of words(s.text)) {
      const raw = w.raw.replace(/['’-]+$/, "");
      if (!/^[A-Za-z][A-Za-z0-9]*$/.test(raw) || raw.length < 2) continue;
      const caps = raw.length <= 6 && raw === raw.toUpperCase() && /[A-Z]{2}/.test(raw);
      if (!caps && maybeVietnamese(raw)) continue;
      const key = raw.toLowerCase();
      if (known.has(key) || ignore.has(key)) continue;
      const e = by.get(key) ?? { spellings: new Map<string, number>(), segs: [] as Segment[] };
      e.spellings.set(raw, (e.spellings.get(raw) ?? 0) + 1);
      if (!seen.has(key)) e.segs.push(s);
      seen.add(key);
      by.set(key, e);
    }
  }
  return [...by.values()]
    .map((e) => {
      const word = [...e.spellings.entries()].sort((a, b) => b[1] - a[1])[0]![0];
      return {
        word,
        count: [...e.spellings.values()].reduce((a, b) => a + b, 0),
        quotes: e.segs.slice(0, 2).map((s) => ({ at: s.start, text: cut(s.text, word) })),
      };
    })
    .filter((c) => c.count >= minCount)
    .sort((a, b) => b.count - a.count || a.word.localeCompare(b.word))
    .slice(0, max);
}

/** What the term pass returns. */
export const TermsOutput = z.object({
  terms: z.array(z.object({ term: z.string() })),
});

/** The model's answer, checked: in the transcript, new, not ignored; first quote attached. */
export function checkTerms(answer: { term: string }[], segments: Segment[], known: Set<string>, ignore: Set<string>): TermHint[] {
  const said = termCounter(segments);
  const out: TermHint[] = [];
  for (const a of answer) {
    const term = a.term.replace(/\s+/g, " ").trim();
    const key = termKey(term);
    if (!term || term.length > 60 || /[{}]/.test(term) || key.length < 2) continue;
    if (known.has(key) || ignore.has(key) || out.some((x) => termKey(x.term) === key)) continue;
    const { count, first } = said(term);
    if (!first) continue; // not said in this meeting: invented or "corrected" by the model
    if (count < MIN_HINT_COUNT) continue; // said once: mostly noise
    out.push({ term, at: first.start, quote: cut(first.text, term.split(" ")[0]!), count });
    if (out.length >= MAX_HINTS) break;
  }
  return out;
}

/**
 * How often `term` is said in `segments` (whole consecutive words, spaces and case aside) and the first segment
 * that says it. A word with Vietnamese marks never spells a term written without them: folded, "đi" is "DI"
 * (×43 in a real meeting), like "rồi" = "ROI" in tầng 3. The segments are split once.
 */
export function termCounter(segments: Segment[]): (term: string) => { count: number; first: Segment | null } {
  const split = segments.map((s) => words(s.text));
  const plain = (raw: string) => stripDiacritics(raw) === raw;
  const all = split.map((ws) => ws.map((x) => x.n));
  const plainOnly = split.map((ws) => ws.map((x) => (plain(x.raw) ? x.n : "\u0000")));
  return (term) => {
    const key = termKey(term);
    const keyed = plain(term) ? plainOnly : all;
    let count = 0;
    let first: Segment | null = null;
    for (let i = 0; i < keyed.length; i++) {
      const n = key ? saysTerm(keyed[i]!, key) : 0;
      if (n && !first) first = segments[i]!;
      count += n;
    }
    return { count, first };
  };
}

/** Hints of a new run, plus those of the meeting's live suggestions (`live`) the run did not find again. */
export function mergeTermHints(prev: TermHint[] | undefined, next: TermHint[]): TermHint[] {
  const have = new Set(next.map((h) => termKey(h.term)));
  return [...next, ...(prev ?? []).filter((h) => h.live && !have.has(termKey(h.term)))];
}

/**
 * Times whole consecutive words of a sentence spell the term (spaces and case aside): "Tik Tok" says "TikTok",
 * but "CSA thì" does not say "CSAT" (matching on the joined text would).
 */
function saysTerm(words: string[], key: string): number {
  let n = 0;
  for (let i = 0; i < words.length; i++) {
    let acc = "";
    for (let j = i; j < words.length && j < i + 6; j++) {
      acc += words[j];
      if (acc === key) {
        n++;
        i = j;
        break;
      }
      if (acc.length >= key.length || !key.startsWith(acc)) break;
    }
  }
  return n;
}

/** Edit distance a suggested term may be from a library term to look like a mishearing of it (by the longer key). */
function nearDistance(len: number): number {
  if (len < 5) return 0; // CPA / CPE / CPC: different terms, one letter apart
  if (len < 7) return 1;
  return 2;
}

/**
 * The library term a suggested term most likely is, misheard ("SoTalk" → "SkyTalk"), or null. Compares folded
 * keys (no marks, case, spaces); the same key is not "near" (it is the term). Short keys never match.
 */
export function nearTerm(term: string, library: string[]): string | null {
  const key = termKey(term);
  let best: { term: string; d: number } | null = null;
  for (const t of library) {
    const k = termKey(t);
    if (!k || k === key) continue;
    const max = nearDistance(Math.max(k.length, key.length));
    if (!max) continue;
    const d = levenshtein(key, k, max);
    if (d <= max && (!best || d < best.d)) best = { term: t, d };
  }
  return best?.term ?? null;
}

export interface SuggestOptions {
  /** Every glossary term (any tag): never suggested again. */
  glossaryTerms: string[];
  /** Terms the user dismissed (glossary overlay `ignore`). */
  ignore: string[];
  effort?: Parameters<LLMProvider["json"]>[0]["effort"];
  /** Who the user is and what the meeting is about (prompts/context.ts), added to the system prompt. */
  context?: PromptContext;
}

/** Terms to offer from this meeting ([] when no candidate: no LLM call). */
export async function suggestTerms(
  segments: Segment[],
  llm: LLMProvider,
  o: SuggestOptions,
  log: (m: string) => void = () => {},
): Promise<TermHint[]> {
  const known = knownWords(o.glossaryTerms);
  const ignore = new Set(o.ignore.map(termKey));
  const cands = candidates(segments, known, ignore);
  log(
    `terms: ${cands.length} candidate(s)${
      cands.length
        ? `: ${cands
            .slice(0, 12)
            .map((c) => c.word)
            .join(", ")}${cands.length > 12 ? ", …" : ""}`
        : ""
    }`,
  );
  if (!cands.length) return [];
  const r = await llm.json({
    system: withContext(TERMS_SYSTEM, o.context),
    user: termsUser(cands),
    schema: TermsOutput,
    effort: o.effort ?? "medium",
  });
  // A term must be one the glossary does not have yet: check the whole term against glossary terms, not single words.
  const knownTerms = new Set(o.glossaryTerms.map(termKey));
  const hints = checkTerms(r.terms, segments, knownTerms, ignore);
  log(
    `terms: ${hints.length ? hints.map((h) => h.term).join(", ") : "none"}${r.terms.length > hints.length ? ` (${r.terms.length - hints.length} dropped)` : ""}`,
  );
  return hints;
}
