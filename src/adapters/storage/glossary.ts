/**
 * Glossary and lexicon files on disk (the glossary repository): GlossaryRepo / LexiconRepo read and merge them
 * (merging is domain/lang/glossary.ts mergeGlossary, domain/lang/lexicon.ts mergeLexicon); the rest edits them.
 *
 * Editing the glossary from the app: one list of terms, no groups (the meeting's terms are found
 * in what is said, so the library needs no sorting). Terms added in the app are tagged "core" (the file format and the
 * CLI's `--topic` keep tags). Only the LAST glossary file is written. The app has a single file
 * (`~/Library/Application Support/<id>/data/glossary.json`, no seed in the repo), so it is the whole glossary.
 *
 * The file keeps the format GlossaryRepo.load reads, so the pipeline, the near-live worker and the CLI
 * see edits with no change. With more than one file (tests), earlier files act as a read-only base:
 * a term in the last file replaces the base's entry whole; a base term cannot be deleted.
 *
 * Unit-tested. Fields of the file this module does not know (`_comment`, …) are kept.
 */
import fs from "node:fs";
import path from "node:path";
import { readGlossaryFile, readLexiconFile, readLexiconRoot } from "../../core/schema/glossary.js";
import { mergeGlossary, type Glossary } from "../../domain/lang/glossary.js";
import { mergeLexicon } from "../../domain/lang/lexicon.js";
import type { GlossaryFile, LexiconEntry } from "../../core/data.js";
import { t as tr } from "../../core/i18n/index.js";
import { TermExistsError } from "../../core/errors.js";
import { APP } from "../../core/app.js";
import { replaceFile } from "./replace.js";

/** Priority of a term added in the app: above most seed topic terms (the user chose it on purpose), below the top core ones. */
export const USER_TERM_PRIORITY = 90;
const MAX_TERM = 60;

// ───────────────────────── input checks ─────────────────────────

const overlayOf = (files: string[]) => {
  const f = files[files.length - 1];
  if (!f) throw new Error(tr("No glossary file is configured."));
  return f;
};

const clean = (raw: unknown) =>
  String(raw ?? "")
    .replace(/\s+/g, " ")
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .trim();

function normalizeTerm(raw: unknown): string {
  const t = clean(raw);
  if (!t) throw new Error(tr("The term is empty."));
  if (t.length > MAX_TERM) throw new Error(tr("The term is longer than {n} characters.", { n: MAX_TERM }));
  if (/[{}]/.test(t)) throw new Error(tr("A term must not contain { }."));
  return t;
}

// ───────────────────────── overlay file ─────────────────────────

type Overlay = GlossaryFile & Record<string, unknown>;
type LexiconRoot = Record<string, unknown> & { entries: LexiconEntry[] };

function readOverlay(file: string): Overlay {
  if (!fs.existsSync(file)) return { version: 1, terms: [] };
  return readGlossaryFile(file);
}

/** One line per term / tag, like the seed: the file stays easy to read and to diff by hand. */
function serialize(o: Overlay): string {
  const val = (v: unknown): string => (Array.isArray(v) ? `[${v.map((x) => JSON.stringify(x)).join(", ")}]` : JSON.stringify(v));
  const obj = (x: object) =>
    `{ ${Object.entries(x)
      .filter(([, v]) => v !== undefined)
      .map(([k, v]) => `${JSON.stringify(k)}: ${val(v)}`)
      .join(", ")} }`;
  const fields = Object.entries(o)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) =>
      Array.isArray(v) && v.every((x) => x && typeof x === "object" && !Array.isArray(x))
        ? v.length
          ? `  ${JSON.stringify(k)}: [\n${v.map((x) => `    ${obj(x as object)}`).join(",\n")}\n  ]`
          : `  ${JSON.stringify(k)}: []`
        : `  ${JSON.stringify(k)}: ${JSON.stringify(v)}`,
    );
  return `{\n${fields.join(",\n")}\n}\n`;
}

function writeOverlay(file: string, o: Overlay): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.tmp`, serialize(o));
  replaceFile(`${file}.tmp`, file);
}

/**
 * First start: a user with no glossary file gets the starter terms (a few words every team says), written into their
 * own file so they can edit or delete them like any other. Never again once the file exists, even if the user emptied
 * it. Returns whether it wrote the file.
 */
function ensureGlossary(files: string[], starterFile: string): boolean {
  const file = overlayOf(files);
  if (fs.existsSync(file) || !fs.existsSync(starterFile)) return false;
  const s = readOverlay(starterFile);
  writeOverlay(file, {
    version: 1,
    _comment: `Glossary của ${APP.name}: thuật ngữ thêm trong app (mục Thuật ngữ).`,
    terms: s.terms.map((t) => ({ term: t.term, tags: [...t.tags], priority: t.priority })),
  });
  return true;
}

// ───────────────────────── edits ─────────────────────────

/** Add a term to the library. Already there (any spelling case) → TermExistsError. Returns the term as saved. */
function addTerm(files: string[], rawTerm: unknown): string {
  const term = normalizeTerm(rawTerm);
  const key = term.toLowerCase();
  const cur = loadGlossary(files).terms.find((x) => x.term.toLowerCase() === key);
  if (cur) throw new TermExistsError(tr("“{term}” is already in the library.", { term: cur.term }));
  const file = overlayOf(files);
  const o = readOverlay(file);
  o.terms = o.terms.filter((x) => x.term.toLowerCase() !== key);
  o.terms.push({ term, tags: ["core"], priority: USER_TERM_PRIORITY });
  writeOverlay(file, o);
  return term;
}

/** Delete a term from the library (the user's file). A term of a read-only base file cannot be deleted. */
function deleteTerm(files: string[], rawTerm: unknown): void {
  const key = clean(rawTerm).toLowerCase();
  if (!loadGlossary(files).terms.some((x) => x.term.toLowerCase() === key)) throw new Error(tr("The term is not in the library."));
  if (loadGlossary(files.slice(0, -1)).terms.some((x) => x.term.toLowerCase() === key))
    throw new Error(tr("This term comes with the app and cannot be deleted."));
  const file = overlayOf(files);
  const o = readOverlay(file);
  o.terms = o.terms.filter((x) => x.term.toLowerCase() !== key);
  writeOverlay(file, o);
}

// ───────────────────────── suggested terms (bước 4) ─────────────────────────

/**
 * Terms the user dismissed from the suggestion queue: overlay field `ignore` (one list, any tag). The
 * pipeline never suggests them again. Only in the overlay; GlossaryRepo.load does not read it.
 */
function ignoredTerms(files: string[]): string[] {
  const f = files[files.length - 1];
  if (!f || !fs.existsSync(f)) return [];
  try {
    const o = readOverlay(f);
    return Array.isArray(o.ignore) ? o.ignore.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function ignoreTerm(files: string[], rawTerm: unknown): void {
  const term = normalizeTerm(rawTerm);
  const file = overlayOf(files);
  const o = readOverlay(file);
  const list = Array.isArray(o.ignore) ? (o.ignore as unknown[]).filter((x): x is string => typeof x === "string") : [];
  if (list.some((x) => x.toLowerCase() === term.toLowerCase())) return;
  o.ignore = [...list, term];
  writeOverlay(file, o);
}

/** Take a term off the ignore list: the pipeline may suggest it again. Not on the list: nothing to do. */
function unignoreTerm(files: string[], rawTerm: unknown): void {
  const key = clean(rawTerm).toLowerCase();
  const file = overlayOf(files);
  if (!key || !fs.existsSync(file)) return;
  const o = readOverlay(file);
  const list = Array.isArray(o.ignore) ? (o.ignore as unknown[]).filter((x): x is string => typeof x === "string") : [];
  const left = list.filter((x) => x.toLowerCase() !== key);
  if (left.length === list.length) return;
  if (left.length) o.ignore = left;
  else delete o.ignore;
  writeOverlay(file, o);
}

/** Every term of the merged glossary (any tag). */
function glossaryTerms(files: string[]): string[] {
  return loadGlossary(files).terms.map((t) => t.term);
}

/** Load and merge glossary files in order. Missing files are skipped (private overlays are optional). */
function loadGlossary(files: string[]): Glossary {
  return mergeGlossary(files.filter((f) => fs.existsSync(f)).map(readGlossaryFile));
}

/** Load and merge lexicon files (tầng 3) in order. Missing files are skipped. */
function loadLexicon(files: string[]): LexiconEntry[] {
  return mergeLexicon(files.filter((f) => fs.existsSync(f)).map(readLexiconFile));
}

/** The glossary files (later files override earlier ones; edits go to the last). See the module comment. */
export class GlossaryRepo {
  constructor(readonly files: string[]) {}

  /** Load and merge the files in order. Missing files are skipped. */
  load(): Glossary {
    return loadGlossary(this.files);
  }

  /** First start: the starter terms into a glossary that does not exist yet. True when written. */
  ensureStarter(starterFile: string): boolean {
    return ensureGlossary(this.files, starterFile);
  }

  /** Add a term; returns it as saved. Already there → TermExistsError. */
  addTerm(rawTerm: unknown): string {
    return addTerm(this.files, rawTerm);
  }

  /** Delete a term from the library. */
  deleteTerm(rawTerm: unknown): void {
    deleteTerm(this.files, rawTerm);
  }

  /** Every term of the glossary, any tag. */
  terms(): string[] {
    return glossaryTerms(this.files);
  }

  /** Terms the user dismissed (never suggested again). */
  ignored(): string[] {
    return ignoredTerms(this.files);
  }

  /** Never suggest this term again. */
  ignore(rawTerm: unknown): void {
    ignoreTerm(this.files, rawTerm);
  }

  /** Suggest this term again (off the ignore list). */
  unignore(rawTerm: unknown): void {
    unignoreTerm(this.files, rawTerm);
  }

  /** The user's file as a whole, for sync; null when there is none. */
  root(): Overlay | null {
    const f = overlayOf(this.files);
    return fs.existsSync(f) ? readGlossaryFile(f) : null;
  }

  saveRoot(o: Overlay): void {
    writeOverlay(overlayOf(this.files), o);
  }
}

/**
 * Add a mishearing to a term's variants in the LAST lexicon file (the user's, `data/lexicon.json`): tầng 3 then
 * fixes it in meetings that have the term. From the review queue's "Có phải …?". The file keeps its
 * other fields and entries; an entry for the term is created there when only the seed has one (merging adds up
 * variants). Already a variant (any case): nothing written.
 */
function addLexiconVariant(files: string[], rawTerm: unknown, rawVariant: unknown): void {
  const term = normalizeTerm(rawTerm);
  const variant = normalizeTerm(rawVariant);
  if (variant.toLowerCase() === term.toLowerCase()) return;
  const merged = loadLexicon(files).find((e) => e.term.toLowerCase() === term.toLowerCase());
  if (merged?.variants.some((v) => v.toLowerCase() === variant.toLowerCase())) return;
  const file = userLexicon(files);
  const o: LexiconRoot = fs.existsSync(file) ? readLexiconRoot(file) : { version: 1, entries: [] }; // a broken file throws: never overwritten
  const e = o.entries.find((x) => x.term.toLowerCase() === term.toLowerCase());
  if (e) e.variants.push(variant);
  else o.entries.push({ term: merged?.term ?? term, variants: [variant] });
  writeLexicon(file, o);
}

function userLexicon(files: string[]): string {
  const file = files[files.length - 1];
  if (!file) throw new Error(tr("No lexicon file is configured."));
  return file;
}

function writeLexicon(file: string, o: LexiconRoot): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.tmp`, `${JSON.stringify(o, null, 2)}\n`);
  replaceFile(`${file}.tmp`, file);
}

/** Lexicon files (tầng 3): later files add variants; edits go to the last. */
export class LexiconRepo {
  constructor(readonly files: string[]) {}

  /** Load and merge the files in order. Missing files are skipped. */
  load(): LexiconEntry[] {
    return loadLexicon(this.files);
  }

  /** `variant` is how whisper writes `term`: tầng 3 replaces it. */
  addVariant(term: unknown, variant: unknown): void {
    addLexiconVariant(this.files, term, variant);
  }

  /** The user's file as a whole, for sync; null when there is none. */
  root(): LexiconRoot | null {
    const f = userLexicon(this.files);
    return fs.existsSync(f) ? readLexiconRoot(f) : null;
  }

  saveRoot(o: LexiconRoot): void {
    writeLexicon(userLexicon(this.files), o);
  }
}
