/**
 * Review queue of suggested glossary terms: the `termHints` of every meeting (session.json, written by the pipeline
 * and by the live suggestions), merged by term. A term already in the glossary or in the ignore list drops out by
 * itself (the user may have added it by hand). Accepting adds it to the library (GlossaryRepo.addTerm) and to the
 * terms of the meetings that suggested it (their next run uses it);
 * dismissing puts it on the ignore list. Either way it leaves every meeting's hints.
 *
 * Plain Node (no Electron): unit-testable.
 */
import { GlossaryRepo, LexiconRepo } from "../adapters/storage/glossary.js";
import { TermExistsError } from "../core/errors.js";
import { t as tr } from "../core/i18n/index.js";
import { nearTerm, termKey } from "../domain/lang/term-hints.js";
import { meetingTerms, orderTerms } from "../domain/lang/glossary.js";
import { updateSession, SessionRepo } from "../adapters/storage/sessions.js";

export interface QueuedTerm {
  /** termKey: what accept / dismiss name. */
  key: string;
  term: string;
  /**
   * Library term it looks like a mishearing of ("SoTalk" → "SkyTalk"), against the glossary as it is now; null = none.
   * The app asks "Có phải SkyTalk?": confirming makes it a tầng 3 variant (confirmVariant).
   */
  like: string | null;
  /** Meetings that suggested it, newest first, with the first sentence that has it. */
  meetings: { id: string; title: string; at: number; quote: string }[];
}

const MAX_QUEUE = 100;

/** `skip`: the session being recorded (its session.json belongs to the recorder; it has no hints anyway). */
export function termQueue(root: string, files: string[], skip?: string): QueuedTerm[] {
  const library = new GlossaryRepo(files).terms();
  const known = new Set([...library, ...new GlossaryRepo(files).ignored()].map(termKey));
  const by = new Map<string, QueuedTerm>();
  for (const { meta } of new SessionRepo(root).list()) {
    if (meta.id === skip || !Array.isArray(meta.termHints)) continue;
    for (const h of meta.termHints) {
      const key = typeof h?.term === "string" ? termKey(h.term) : "";
      if (!key || known.has(key)) continue;
      const e = by.get(key) ?? {
        key,
        term: h.term,
        like: nearTerm(h.term, library),
        meetings: [],
      };
      if (e.meetings.some((m) => m.id === meta.id)) continue;
      e.meetings.push({ id: meta.id, title: meta.title || meta.autoTitle || meta.id, at: Number(h.at) || 0, quote: String(h.quote ?? "") });
      by.set(key, e);
    }
  }
  return [...by.values()]
    .sort((a, b) => b.meetings.length - a.meetings.length || b.meetings[0]!.id.localeCompare(a.meetings[0]!.id))
    .slice(0, MAX_QUEUE);
}

/** Remove a term from every meeting's hints. Returns the ids changed. */
function clearTermHint(root: string, key: string, skip?: string): string[] {
  const out: string[] = [];
  for (const { dir, meta } of new SessionRepo(root).list()) {
    if (meta.id === skip || !meta.termHints?.some((h) => termKey(h.term) === key)) continue;
    const left = meta.termHints.filter((h) => termKey(h.term) !== key);
    updateSession(dir, { termHints: left.length ? left : undefined });
    out.push(meta.id);
  }
  return out;
}

/** Add `term` to the own terms of the meetings whose hints have `key`. */
function addToHintedMeetings(root: string, files: string[], key: string, term: string, skip?: string): void {
  const g = new GlossaryRepo(files).load();
  for (const { dir, meta } of new SessionRepo(root).list()) {
    if (meta.id === skip || !meta.termHints?.some((h) => termKey(h.term) === key)) continue;
    const now = meetingTerms(meta, g);
    if (now.some((x) => termKey(x) === termKey(term))) continue;
    updateSession(dir, { terms: orderTerms([...now, term], g) });
  }
}

/**
 * Add a queued term to the library, spelled as the user wrote it (they may fix the model's spelling), and to the
 * meetings that suggested it. Already in the library: fine, it just leaves the queue. Returns the term as stored.
 */
export function acceptTerm(root: string, files: string[], key: string, spelled: unknown, skip?: string): string {
  let term: string;
  try {
    term = new GlossaryRepo(files).addTerm(spelled);
  } catch (e) {
    if (!(e instanceof TermExistsError)) throw e;
    term = String(spelled).trim();
  }
  addToHintedMeetings(root, files, key, term, skip);
  clearTermHint(root, key, skip);
  if (termKey(term) !== key) clearTermHint(root, termKey(term), skip);
  return term;
}

export function dismissTerm(root: string, files: string[], key: string, term: unknown, skip?: string): void {
  new GlossaryRepo(files).ignore(term);
  clearTermHint(root, key, skip);
}

/**
 * "Có phải SkyTalk?" → yes: the queued term is how whisper misheard library term `like`. It becomes a variant of
 * `like` in the user's lexicon (tầng 3 fixes it from now on), `like` joins the terms of the meetings that suggested
 * it (their next run fixes them too), and the mishearing goes on the ignore list (never suggested again).
 */
export function confirmVariant(
  root: string,
  files: string[],
  lexiconFiles: string[],
  key: string,
  heard: unknown,
  like: string,
  skip?: string,
): void {
  const term = new GlossaryRepo(files).terms().find((t) => termKey(t) === termKey(like));
  if (!term) throw new Error(tr("“{term}” is not in the library any more.", { term: like }));
  new LexiconRepo(lexiconFiles).addVariant(term, heard);
  addToHintedMeetings(root, files, key, term, skip);
  dismissTerm(root, files, key, heard, skip);
}
