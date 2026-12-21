/**
 * Term suggestions while recording (bước 2 mục "Thuật ngữ"): from the live transcript and the user's
 * notes, terms worth adding to THIS meeting, so the next near-live chunk has them in the whisper prompt.
 * No LLM (none may run during a meeting, RAM rule): candidates found in code, then compared with the library.
 *
 * The comparison is what keeps a misheard transcript from teaching the prompt its mistake:
 *   known    a library term the meeting does not have, said (spelt right, or a tầng 3 variant of it, counted with
 *            a lexicon built from the whole library) ≥ 2 times, or typed in the notes once
 *   similar  a new word close to a library term ("SoTalk" ~ "SkyTalk", term-hints.ts nearTerm; two edits apart
 *            only when the word is name-like, else "connect" ~ "content"): the LIBRARY term is offered, never
 *            whisper's spelling. Lexicon variants ("CPI" of "CPE") count as their term, never as new words.
 *   new      a word in no library: candidates() (plain Latin that cannot be Vietnamese, or capitals), said
 *            ≥ 2 times in ≥ 2 sentences, with a capital past its first letter (iPhone, GDPR, HR). Without that rule
 *            3 real meetings offered mostly everyday English ("order", "offer", "Ok", "model"): whisper
 *            writes those right already, a prompt does not help them, and no LLM is there to sort them out.
 * Ignored terms (glossary `ignore`) and those dismissed in this meeting are not offered; nothing is added without
 * the user ("Đúng"), except library terms heard for sure (app/live-terms.ts). Pure and ~ms: rerun on every live update.
 *
 * Only known and similar ones may go into the prompt (`usable`). Measured in gomnote-lab (#2, #3): new
 * terms put in the prompt are whisper's own unsure spellings fed back, and it repeats them ("iPhone SE 2" → "K52M,
 * K5T2", "CSR" → "CSA"). New ones are shown for the review queue after the meeting only; short library terms
 * (≤ SHORT_KEY letters) are not offered at all.
 */
import type { LexiconEntry } from "../../core/data.js";
import type { Segment } from "../../core/types.js";
import { Lexicon } from "./lexicon.js";
import { levenshtein } from "./normalize.js";
import { candidates, cut, knownWords, nearTerm, termCounter, termKey } from "./term-hints.js";

export type LiveTermKind = "known" | "similar" | "new";

/** May "Đúng" put it into this meeting's prompt? Not a new term (lab #2, #3: the prompt then repeats whisper's mistakes). */
export const usable = (kind: LiveTermKind) => kind !== "new";

export interface LiveTermHint {
  /** termKey of what is offered: what "Đúng" / "Không" name. For `similar`, the key of the word heard. */
  key: string;
  kind: LiveTermKind;
  /** What "Đúng" adds to the meeting: the library spelling (known, similar) or the word heard (new). */
  term: string;
  /** similar: how the transcript spells it. */
  heard?: string;
  /** Times said (0: only in the notes). */
  count: number;
  /** First sentence with it ("" when only in the notes) and its meeting time (s). */
  quote: string;
  at: number;
  /** Typed in "Ghi chú của tôi". */
  inNotes: boolean;
}

export interface LiveTermsInput {
  segments: Segment[];
  /** "Ghi chú của tôi" as saved. */
  notes: string;
  /** Every library (glossary) term. */
  library: string[];
  /** Tầng 3 entries (all lexicon files): misheard library terms count as said. */
  lexicon: LexiconEntry[];
  /** The meeting's terms now. */
  meetingTerms: string[];
  /** Glossary `ignore` list (never suggested). */
  ignore: string[];
  /** Keys dismissed in this meeting. */
  dismissed: Iterable<string>;
}

/** Times a transcript term must be said (notes: once is enough, the user typed it). */
export const LIVE_MIN_COUNT = 2;
const MAX_HINTS = 6;
/**
 * Library terms this short (folded) are never suggested while recording: in the prompt they pull near-sounding words
 * ("CSR" → "CSA", "Chat" → "CSAT", lab #3). Tầng 3 still gets them after the meeting
 * (meeting-context.ts libraryTermsSaid).
 */
export const SHORT_KEY = 4;
/** A capital past the first letter: a product name or an acronym, not a word starting a sentence. */
const NAME_LIKE = /[A-Z]/;
const RANK: Record<LiveTermKind, number> = { known: 0, similar: 1, new: 2 };

export function liveTermHints(i: LiveTermsInput): LiveTermHint[] {
  const inMeeting = new Set(i.meetingTerms.map(termKey));
  const skip = new Set([...i.ignore.map(termKey), ...i.dismissed]);
  const out = new Map<string, LiveTermHint>();
  const add = (h: LiveTermHint) => {
    if (skip.has(h.key) || out.has(h.key)) return;
    out.set(h.key, h);
  };

  // known: library terms the meeting lacks, but not short ones (see SHORT_KEY).
  const lacking = i.library.filter((t) => !inMeeting.has(termKey(t)) && termKey(t).length > SHORT_KEY);
  const said = termCounter(i.segments);
  const noteSaid = termCounter([{ id: "notes", track: "me", start: 0, end: 0, text: i.notes }]);
  const misheard = new Map<string, { n: number; seg: Segment }>();
  if (lacking.length && i.segments.length) {
    const lex = new Lexicon(i.lexicon, lacking);
    for (const s of i.segments) {
      for (const c of lex.correctText(s.text).changes) {
        const k = termKey(c.to);
        const e = misheard.get(k);
        if (e) e.n++;
        else misheard.set(k, { n: 1, seg: s });
      }
    }
  }
  for (const term of lacking) {
    const key = termKey(term);
    const direct = said(term);
    const wrong = misheard.get(key);
    const count = direct.count + (wrong?.n ?? 0);
    const inNotes = !!i.notes && noteSaid(term).count > 0;
    if (count < LIVE_MIN_COUNT && !inNotes) continue;
    const first = direct.first ?? wrong?.seg ?? null;
    add({ key, kind: "known", term, count, quote: first ? cut(first.text, term.split(" ")[0]!) : "", at: first?.start ?? 0, inNotes });
  }

  // similar / new: words of no library.
  // Lexicon variants are known mishearings ("CPI" of "CPE"), never new terms: counted under their term above.
  const known = knownWords([...i.library, ...i.meetingTerms, ...i.lexicon.flatMap((e) => e.variants)]);
  for (const c of candidates(i.segments, known, new Set(skip), 60, LIVE_MIN_COUNT)) {
    if (c.quotes.length < 2) continue; // said in one sentence only
    const q = c.quotes[0]!;
    // Two edits apart only for a name-like word ("SoTalk" ~ "SkyTalk"): "connect" ~ "content" is an ordinary word.
    const near = nearTerm(c.word, i.library);
    const like = near && (NAME_LIKE.test(c.word.slice(1)) || levenshtein(termKey(c.word), termKey(near)) <= 1) ? near : null;
    if (!like && !NAME_LIKE.test(c.word.slice(1))) continue;
    if (like) {
      if (inMeeting.has(termKey(like))) continue; // already in the prompt and still heard so: not for the prompt to fix
      if (out.has(termKey(like))) continue; // offered as "known" already
      add({ key: termKey(c.word), kind: "similar", term: like, heard: c.word, count: c.count, quote: q.text, at: q.at, inNotes: false });
    } else {
      add({ key: termKey(c.word), kind: "new", term: c.word, count: c.count, quote: q.text, at: q.at, inNotes: false });
    }
  }

  return [...out.values()]
    .sort((a, b) => Number(b.inNotes) - Number(a.inNotes) || RANK[a.kind] - RANK[b.kind] || b.count - a.count || a.at - b.at)
    .slice(0, MAX_HINTS);
}

/** One term the simulated user used, and when (meeting seconds). */
export interface SimulatedUse {
  at: number;
  kind: LiveTermKind;
  term: string;
  heard?: string;
  count: number;
}

/**
 * Replay a meeting's transcript through the live suggestions as a user who presses "Đúng" on every suggestion
 * (known, similar: into the meeting; new: to the review queue), as the recording screen shows them (`show`, 3), checked every `stepSec` of meeting time (the live transcript arrives in
 * 25–30 s chunks). For gomnote-lab (cli `live-terms`): which terms a mid-meeting prompt would get, and from when.
 * `meetingTerms` grows with each use, as in the app.
 */
export function simulateLiveTerms(
  i: Omit<LiveTermsInput, "dismissed">,
  o: { stepSec?: number; show?: number } = {},
): { used: SimulatedUse[]; terms: string[] } {
  const step = o.stepSec ?? 30;
  const show = o.show ?? 3;
  const segs = [...i.segments].sort((a, b) => a.end - b.end);
  const terms = [...i.meetingTerms];
  const used: SimulatedUse[] = [];
  const later = new Set<string>();
  const last = segs.length ? segs[segs.length - 1]!.end : 0;
  for (let t = step; t < last + step; t += step) {
    const heard = segs.filter((s) => s.end <= t);
    const shown = liveTermHints({ ...i, segments: heard, meetingTerms: terms, dismissed: later }).slice(0, show);
    for (const h of shown.filter((x) => !usable(x.kind))) later.add(h.key); // "Đúng" on a new term: off the screen, to the queue
    for (const h of shown.filter((x) => usable(x.kind))) {
      used.push({ at: t, kind: h.kind, term: h.term, ...(h.heard ? { heard: h.heard } : {}), count: h.count });
      terms.push(h.term);
    }
  }
  return { used, terms };
}
