/**
 * The term files: glossary.json (domain/lang/glossary.ts, tầng 1) and lexicon.json / data/lexicon/*.json
 * (domain/lang/lexicon.ts, tầng 3). Edited by hand as well as by code, so the errors name the field
 * ("terms.12.priority: expected number"). Loose objects: notes such as `_comment` survive the app's
 * rewrites (adapters/storage/glossary.ts).
 */
import { z } from "zod";
import type { GlossaryFile } from "../data.js";
import type { LexiconEntry } from "../data.js";
import { migrate, parseWith, readJsonFile, type Migration } from "./data-file.js";

const GLOSSARY_VERSION = 1;
const GLOSSARY_MIGRATIONS: Migration[] = [];
const LEXICON_VERSION = 1;
const LEXICON_MIGRATIONS: Migration[] = [];

const term = z.string().refine((s) => s.trim() !== "", "empty");
export const GlossaryTermSchema = z.looseObject({ term, tags: z.array(z.string()), priority: z.number() });
export const GlossaryTagSchema = z.looseObject({ name: z.string(), label: z.string().optional(), deleted: z.boolean().optional() });
export const LexiconEntrySchema = z.looseObject({ term, variants: z.array(z.string()), exact: z.boolean().optional() });

const GlossaryFileSchema = z.looseObject({
  version: z.literal(GLOSSARY_VERSION),
  promptTemplate: z.string().optional(),
  terms: z.array(GlossaryTermSchema),
  // A tag without a usable name is skipped by GlossaryRepo.load, as before: not worth failing the file.
  tags: z.array(GlossaryTagSchema).optional(),
});

const LexiconFileSchema = z.looseObject({
  version: z.literal(LEXICON_VERSION),
  entries: z.array(LexiconEntrySchema),
});

const _glossary: GlossaryFile = {} as z.infer<typeof GlossaryFileSchema>;
const _lexicon: LexiconEntry[] = [] as z.infer<typeof LexiconFileSchema>["entries"];
void _glossary;
void _lexicon;

/** Checked content of a glossary file, unknown fields kept. Missing file → ENOENT (callers skip it). */
export function readGlossaryFile(file: string): GlossaryFile & Record<string, unknown> {
  return parseWith(GlossaryFileSchema, migrate(readJsonFile(file), GLOSSARY_VERSION, GLOSSARY_MIGRATIONS, file), file) as GlossaryFile &
    Record<string, unknown>;
}

/** The same for a lexicon file. */
export function readLexiconRoot(file: string): Record<string, unknown> & { entries: LexiconEntry[] } {
  return parseWith(LexiconFileSchema, migrate(readJsonFile(file), LEXICON_VERSION, LEXICON_MIGRATIONS, file), file);
}

export const readLexiconFile = (file: string): LexiconEntry[] => readLexiconRoot(file).entries;
