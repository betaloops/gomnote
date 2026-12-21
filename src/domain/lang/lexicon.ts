/**
 * Tầng 3 — deterministic phonetic correction ("cam pên" → "campaign").
 *
 * - Data lives in JSON files loaded at runtime (repo ships a seed; the full
 *   table is private). Never hardcode entries in source.
 * - Only terms in THIS session's glossary are eligible, so we do not rewrite
 *   ordinary Vietnamese words that happen to sound similar.
 * - Matching: strip diacritics + lowercase, compare word windows (n-1..n+1
 *   words, joined without spaces) with a length-dependent Levenshtein bound.
 * - Pure and synchronous: 0 ms, unit-testable.
 */
import { levenshtein, norm, stripDiacritics, words } from "./normalize.js";
import type { Correction, Segment } from "../../core/types.js";
import type { LexiconEntry } from "../../core/data.js";

/** Merge lexicon files' entries in order: variants of the same term add up (adapters/storage/glossary.ts LexiconRepo reads them). */
export function mergeLexicon(files: LexiconEntry[][]): LexiconEntry[] {
  const byTerm = new Map<string, LexiconEntry>();
  for (const entries of files) {
    for (const e of entries) {
      const k = e.term.toLowerCase();
      const prev = byTerm.get(k);
      byTerm.set(k, prev ? { ...e, variants: [...new Set([...prev.variants, ...e.variants])] } : e);
    }
  }
  return [...byTerm.values()];
}

/**
 * Max edit distance allowed for a normalized form of this length.
 * Short forms are exact-only: at ≤6 chars one edit already turns ordinary
 * Vietnamese into a term ("dep lai" ≈ "det lai" → "deadline"). Cover short
 * mis-hearings by adding them as explicit variants in the data file instead.
 */
export function maxDistance(len: number): number {
  if (len <= 6) return 0;
  if (len <= 10) return 1;
  return 2;
}

interface Pattern {
  term: string;
  joined: string;
  nWords: number;
  exact: boolean;
  /**
   * The term's own spelling (not a variant from the data). It must not match words that carry
   * Vietnamese diacritics: normalized, "rồi" is "roi" = "ROI", and every "rồi" became "ROI".
   * A word with diacritics is Vietnamese, not a misspelt English term. Variants in the data
   * ("rô ai") are written with diacritics on purpose and keep matching.
   */
  self: boolean;
}

/** True when the word has Vietnamese diacritics or đ (i.e. it is not plain ASCII-Latin). */
const hasDiacritics = (raw: string) => stripDiacritics(raw) !== raw;

export class Lexicon {
  private patterns: Pattern[];

  constructor(entries: LexiconEntry[], sessionTerms: string[]) {
    const allowed = new Set(sessionTerms.map((t) => t.toLowerCase()));
    this.patterns = [];
    for (const e of entries) {
      if (!allowed.has(e.term.toLowerCase())) continue;
      for (const v of [e.term, ...e.variants]) {
        const parts = norm(v).split(" ").filter(Boolean);
        if (!parts.length) continue;
        this.patterns.push({
          term: e.term,
          joined: parts.join(""),
          nWords: parts.length,
          exact: !!e.exact,
          self: v === e.term && !hasDiacritics(e.term),
        });
      }
    }
  }

  get size(): number {
    return this.patterns.length;
  }

  /** Returns corrected text and the list of replacements made. */
  correctText(text: string): { text: string; changes: { from: string; to: string }[] } {
    const ws = words(text);
    type Match = { i: number; len: number; term: string; dist: number };
    const matches: Match[] = [];
    for (let i = 0; i < ws.length; i++) {
      for (const p of this.patterns) {
        const bound = p.exact ? 0 : maxDistance(p.joined.length);
        const dist = (a: number, b: number) =>
          levenshtein(
            ws
              .slice(a, b)
              .map((w) => w.n)
              .join(""),
            p.joined,
            bound,
          );
        for (let len = Math.max(1, p.nWords - 1); len <= p.nWords + 1 && i + len <= ws.length; len++) {
          const d = dist(i, i + len);
          if (d > bound) continue;
          if (p.self && ws.slice(i, i + len).some((w) => hasDiacritics(w.raw))) continue;
          // An edge word that contributes nothing to the match must not be swallowed:
          // "2 QA, landing page" ≈ "landing page" at distance 2 would delete "QA".
          // The tighter window is found on its own.
          if (len > 1 && (dist(i + 1, i + len) <= d || dist(i, i + len - 1) <= d)) continue;
          matches.push({ i, len, term: p.term, dist: d });
        }
      }
    }
    // Leftmost first; then longest window; then smallest distance.
    matches.sort((a, b) => a.i - b.i || b.len - a.len || a.dist - b.dist);
    const chosen: Match[] = [];
    let nextFree = 0;
    for (const m of matches) {
      if (m.i < nextFree) continue;
      chosen.push(m);
      nextFree = m.i + m.len;
    }
    if (!chosen.length) return { text, changes: [] };

    let out = "";
    let cursor = 0;
    const changes: { from: string; to: string }[] = [];
    for (const m of chosen) {
      const a = ws[m.i]!.start;
      const b = ws[m.i + m.len - 1]!.end;
      const from = text.slice(a, b);
      out += text.slice(cursor, a);
      if (from === m.term || from.toLowerCase() === m.term.toLowerCase()) {
        out += from; // already correct — do not touch casing
      } else {
        out += m.term;
        changes.push({ from, to: m.term });
      }
      cursor = b;
    }
    out += text.slice(cursor);
    return { text: out, changes };
  }

  apply(segments: Segment[]): { segments: Segment[]; corrections: Correction[] } {
    const corrections: Correction[] = [];
    const out = segments.map((s) => {
      const r = this.correctText(s.text);
      for (const c of r.changes) corrections.push({ segmentId: s.id, layer: 3, ...c });
      return r.changes.length ? { ...s, text: r.text } : s;
    });
    return { segments: out, corrections };
  }
}
