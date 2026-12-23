/**
 * The parts of the synced library (docs/design/sync.md "Objects"): folders, terms, transcription fixes, summary templates,
 * contacts. Each is its file (without `version`) with everything optional filled in, so that "none" and "removed" can be
 * told from "not known to this app". An entry the app could not use makes the whole part unreadable: it would look deleted.
 */
import { z } from "zod";
import { FolderSchema } from "./folders.js";
import { GlossaryTagSchema, GlossaryTermSchema, LexiconEntrySchema } from "./glossary.js";
import { TemplateSchema } from "./templates.js";
import { VoiceSchema } from "./voices.js";

const folder = FolderSchema.extend({ template: z.string().default("") });
export type FolderEntry = z.infer<typeof folder>;

export type TermEntry = z.infer<typeof GlossaryTermSchema>;
export type FixEntry = z.infer<typeof LexiconEntrySchema>;

const template = TemplateSchema.extend({ other: z.boolean().default(true) });
export type TemplateEntry = z.infer<typeof template>;

const voice = VoiceSchema.extend({ title: z.string().default("") });
export type VoiceEntry = z.infer<typeof voice>;

export const LIBRARY_SCHEMAS = {
  folders: z.looseObject({ folders: z.array(folder) }),
  terms: z.looseObject({
    terms: z.array(GlossaryTermSchema),
    tags: z.array(GlossaryTagSchema).default([]),
    /** Suggestions the user dismissed. */
    ignore: z.array(z.string()).default([]),
  }),
  fixes: z.looseObject({ entries: z.array(LexiconEntrySchema) }),
  templates: z.looseObject({ templates: z.array(template) }),
  /** One part per embedding model: `voices/<model>`. */
  voices: z.looseObject({ voices: z.array(voice) }),
};
type Parts = { [K in keyof typeof LIBRARY_SCHEMAS]: z.infer<(typeof LIBRARY_SCHEMAS)[K]> };
export type FoldersPart = Parts["folders"];
export type TermsPart = Parts["terms"];
export type FixesPart = Parts["fixes"];
export type TemplatesPart = Parts["templates"];
export type VoicesPart = Parts["voices"];
export type LibraryPart = Parts[keyof Parts];
