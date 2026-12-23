/**
 * templates.json (the user's own summary templates, docs/design/summary-templates.md), rewritten by the app on every
 * change. Like folders.json: a file that cannot be read as a whole is an error and is never saved over; a single
 * template that is broken (bad id, no name) is dropped. A template with a built-in's id is the user's edit of it.
 */
import { z } from "zod";
import type { SummaryTemplate } from "../data.js";
import { migrate, parseWith, readJsonFile, type Migration } from "./data-file.js";

const TEMPLATES_VERSION = 1;
const TEMPLATES_MIGRATIONS: Migration[] = [];

const SectionSchema = z.looseObject({ heading: z.string().min(1), guide: z.string(), each: z.boolean().optional() });

export const TemplateSchema = z.looseObject({
  // A user's own (t + random) or a built-in's id: the user's edit of that built-in (adapters/storage/templates.ts keeps
  // only ids of real built-ins).
  id: z.string().regex(/^(?:t[0-9a-z]{6,24}|[a-z][a-z-]{1,30})$/),
  name: z.string().refine((s) => s.trim() !== "", "empty"),
  hint: z.string().default(""),
  sections: z.array(SectionSchema).default([]),
  rules: z.string().default(""),
  other: z.boolean().optional(),
});

const TemplatesFileSchema = z.looseObject({
  version: z.literal(TEMPLATES_VERSION),
  templates: z.array(z.unknown()),
});

/** templates.json as it is, its templates not checked one by one; null when there is no file. Unreadable or invalid → DataFileError. */
export function readTemplatesRoot(file: string): (Record<string, unknown> & { templates: unknown[] }) | null {
  let raw: unknown;
  try {
    raw = readJsonFile(file);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
  return parseWith(TemplatesFileSchema, migrate(raw, TEMPLATES_VERSION, TEMPLATES_MIGRATIONS, file), file);
}

/** templates.json → the user's templates; a missing file has none. Unreadable or invalid → DataFileError. */
export function readTemplatesFile(file: string): SummaryTemplate[] {
  return (readTemplatesRoot(file)?.templates ?? []).flatMap((x) => {
    const r = TemplateSchema.safeParse(x);
    if (!r.success) return [];
    const { id, name, hint, sections, rules, other } = r.data;
    return [
      {
        id,
        name,
        hint,
        sections: sections.map((s) => ({ heading: s.heading, guide: s.guide, ...(s.each ? { each: true } : {}) })),
        rules,
        ...(other !== undefined ? { other } : {}),
      },
    ];
  });
}
