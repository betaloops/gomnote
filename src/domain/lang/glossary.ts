/**
 * Glossary + tầng 1 (prompt biasing).
 *
 * Whisper's text context is 448 tokens and initial_prompt can use ~224 of them,
 * so we cannot stuff 500 terms in. We pick terms for THIS meeting (by topic tag
 * + priority) and phrase them as a natural Vietnamese sentence, not a bare list.
 */
import type { GlossaryFile, GlossaryTag, GlossaryTerm } from "../../core/data.js";

export interface Glossary {
  /** Sentence template; `{terms}` is replaced by "a, b, c và d". */
  promptTemplate: string;
  terms: GlossaryTerm[];
  /** Listed tags (merged by name, later files win per field), then tags only terms mention. */
  tags: GlossaryTag[];
}

/**
 * Merge glossary files' content in order (adapters/storage/glossary.ts GlossaryRepo reads them).
 * A term in a later file replaces the earlier entry whole (tags included): that is how the private
 * overlay moves a seed term between tags.
 */
export function mergeGlossary(files: GlossaryFile[]): Glossary {
  let promptTemplate = "Cuộc họp về {terms}.";
  const byTerm = new Map<string, GlossaryTerm>();
  // "core" always exists (terms for every meeting), even in an empty glossary: the app adds terms to it.
  const tags = new Map<string, GlossaryTag>([["core", { name: "core", label: "Chung" }]]);
  for (const data of files) {
    if (data.promptTemplate) promptTemplate = data.promptTemplate;
    for (const t of data.terms) byTerm.set(t.term.toLowerCase(), t);
    for (const t of data.tags ?? []) {
      if (!t.name) continue;
      const prev = tags.get(t.name);
      tags.set(t.name, { ...prev, ...t });
    }
  }
  // Tag bị xoá: bỏ khỏi danh sách tag và khỏi tags của mọi thuật ngữ (thuật ngữ chỉ thuộc nó không còn được chọn).
  const gone = new Set([...tags.values()].filter((t) => t.deleted).map((t) => t.name));
  const terms = [...byTerm.values()].map((t) => (t.tags.some((x) => gone.has(x)) ? { ...t, tags: t.tags.filter((x) => !gone.has(x)) } : t));
  for (const t of terms) for (const name of t.tags) if (!tags.has(name)) tags.set(name, { name });
  return { promptTemplate, terms, tags: [...tags.values()].filter((t) => !t.deleted) };
}

/**
 * Terms for this session: every term tagged "core", plus terms matching any
 * requested topic, plus explicit extras. Sorted by priority (desc), stable.
 */
export function selectTerms(g: Glossary, topics: string[], extra: string[] = []): string[] {
  const want = new Set(topics.map((t) => t.toLowerCase()));
  const all = want.has("all");
  const picked = g.terms
    .filter((t) => all || t.tags.includes("core") || t.tags.some((tag) => want.has(tag.toLowerCase())))
    .sort((a, b) => b.priority - a.priority)
    .map((t) => t.term);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const t of [...extra, ...picked]) {
    const k = t.toLowerCase();
    if (!seen.has(k)) {
      seen.add(k);
      out.push(t);
    }
  }
  return out;
}

/** Case-insensitive term key (what makes two spellings the same term in a meeting's list). */
const keyOf = (t: string) => t.trim().toLowerCase();

/** Priority of a term a meeting holds: the glossary's, else 100 (typed for this meeting: most specific, first in the prompt). */
export const MEETING_TERM_PRIORITY = 100;

/**
 * A meeting's term list (session.json `terms`): deduplicated (case-insensitive, first spelling
 * wins), ordered by priority (glossary priority, else MEETING_TERM_PRIORITY), stable. The order is what
 * tầng 1 fills the whisper prompt with, so the pipeline needs no glossary to use it.
 */
export function orderTerms(terms: string[], g: Glossary): string[] {
  const prio = new Map(g.terms.map((t) => [keyOf(t.term), t.priority]));
  const seen = new Set<string>();
  const out: { term: string; p: number; i: number }[] = [];
  for (const raw of terms) {
    const term = raw.replace(/\s+/g, " ").trim();
    const k = keyOf(term);
    if (!k || seen.has(k)) continue;
    seen.add(k);
    out.push({ term, p: prio.get(k) ?? MEETING_TERM_PRIORITY, i: out.length });
  }
  return out.sort((a, b) => b.p - a.p || a.i - b.i).map((x) => x.term);
}

/** Terms of a meeting: its own, or the "core" terms when it has none yet. */
export function meetingTerms(meta: { terms?: string[] }, g: Glossary): string[] {
  return Array.isArray(meta.terms) ? meta.terms : orderTerms(selectTerms(g, []), g);
}

/**
 * ESTIMATE of whisper (GPT-2 byte-level BPE, multilingual) token count.
 * Deliberately pessimistic for Vietnamese: words with diacritics cost ~1 token
 * per 2 UTF-8 bytes; ASCII words ~1 per 4 chars + 1. Not exact — the budget
 * keeps a margin below the 224-token limit for that reason.
 */
export function estimateWhisperTokens(text: string): number {
  let n = 0;
  for (const w of text.split(/\s+/).filter(Boolean)) {
    const core = w.replace(/[.,;:!?()"']/g, "");
    n += w.length - core.length; // punctuation
    if (!core) continue;
    const bytes = Buffer.byteLength(core, "utf8");
    n += bytes === core.length ? Math.ceil(core.length / 4) + 1 : Math.ceil(bytes / 2);
  }
  return n;
}

function joinVi(terms: string[], and = "và"): string {
  if (terms.length <= 1) return terms.join("");
  return `${terms.slice(0, -1).join(", ")} ${and} ${terms[terms.length - 1]}`;
}

/** Build the initial_prompt sentence, adding terms in priority order until the budget is hit. */
/** Terms after the meeting's context sentence ("Bàn về …"): a few, as measured (lab #4: 4 well-chosen terms). */
export const TOPIC_MAX_TERMS = 6;

/**
 * Tầng 1 from the meeting's context sentence (session.json `about`, guessed from the first minutes): the sentence,
 * then "Bàn về" + the first meeting terms it does not already say, within the budget. Measured in gomnote-lab #4
 * (one clip): a context sentence instead of the long term list −8 WER points, a few terms after it −5 more.
 * The sentence is cut at a word to fit the budget (whisper would keep only the end of a longer prompt).
 */
export function buildTopicPrompt(
  about: string,
  terms: string[],
  tokenBudget: number,
  maxTerms = TOPIC_MAX_TERMS,
): { prompt: string; used: string[] } {
  let head = about
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[.。;,:\s]+$/u, "");
  if (!head) return { prompt: "", used: [] };
  while (estimateWhisperTokens(`${head}.`) > tokenBudget && head.includes(" ")) head = head.slice(0, head.lastIndexOf(" "));
  const says = (t: string) =>
    new RegExp(`(?<![\\p{L}\\p{N}])${t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "iu").test(head);
  const used: string[] = terms.filter(says);
  const extra: string[] = [];
  for (const t of terms) {
    if (extra.length >= maxTerms || says(t)) continue;
    if (estimateWhisperTokens(`${head}. Bàn về ${joinVi([...extra, t])}.`) > tokenBudget) break;
    extra.push(t);
  }
  return { prompt: extra.length ? `${head}. Bàn về ${joinVi(extra)}.` : `${head}.`, used: [...used, ...extra] };
}

/** `and`: the word before the last term, in the template's language. */
export function buildPrompt(template: string, terms: string[], tokenBudget: number, and = "và"): { prompt: string; used: string[] } {
  const used: string[] = [];
  for (const t of terms) {
    const candidate = template.replace("{terms}", joinVi([...used, t], and));
    if (estimateWhisperTokens(candidate) > tokenBudget) break;
    used.push(t);
  }
  return { prompt: used.length ? template.replace("{terms}", joinVi(used, and)) : "", used };
}
