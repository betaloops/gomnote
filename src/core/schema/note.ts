/**
 * <note>.note.json (core/data.ts NoteJson): the structured twin of the .md, rewritten by the
 * pipeline and the app (ticks, speaker names, version choice). Loose objects: unknown fields survive.
 *
 * `wt`, `doubt`, `speakers` and `sources` are optional: a run without that data leaves them out.
 */
import { z } from "zod";
import type { NoteJson } from "../data.js";
import { migrate, parseWith, readJsonFile, type Migration } from "./data-file.js";

export const NOTE_VERSION = 1;

/** Steps from older note.json versions (none yet: version 1 is the only one ever written). */
const NOTE_MIGRATIONS: Migration[] = [];

export const track = z.enum(["me", "them", "mixed"]);

export const layers = z.looseObject({
  prompt: z.boolean(),
  lexicon: z.boolean(),
  refine: z.boolean(),
  summary: z.boolean(),
  echo: z.enum(["none", "removed"]).optional().catch(undefined),
});

export const segment = z.looseObject({
  id: z.string(),
  track,
  start: z.number(),
  end: z.number(),
  text: z.string(),
  speaker: z.string().optional(),
  doubt: z.array(z.looseObject({ w: z.string(), p: z.number() })).optional(),
  wt: z.array(z.number()).optional(),
});

const speaker = z.looseObject({
  id: z.string(),
  track,
  label: z.string(),
  name: z.string().nullable(),
  voiceId: z.string().nullable(),
  similarity: z.number().nullable(),
  sec: z.number(),
  clip: z.looseObject({ start: z.number(), end: z.number() }).nullable(),
  centroid: z.array(z.number()),
});

const version = z.looseObject({
  id: z.string().optional(),
  llmModel: z.string().nullable(),
  createdAt: z.string(),
  summary: z.string().nullable(),
  title: z.string().nullable(),
  segments: z.array(segment).optional(),
  speakers: z.array(speaker).optional(),
  asrModel: z.string().optional(),
  warnings: z.array(z.string()).optional(),
  layers: layers.optional(),
  clips: z.string().optional(),
  terms: z.array(z.string()).optional(),
  template: z.string().optional(),
  templateName: z.string().optional(),
  edited: z.boolean().optional(),
});

const NoteJsonSchema = z.looseObject({
  version: z.literal(NOTE_VERSION),
  title: z.string(),
  date: z.string(),
  durationSec: z.number(),
  asrModel: z.string(),
  llmModel: z.string().nullable(),
  layers,
  warnings: z.array(z.string()),
  summary: z.string().nullable(),
  segments: z.array(segment),
  speakers: z.array(speaker).optional(),
  sources: z.array(z.string()).optional(),
  promptTerms: z.array(z.string()).optional(),
  summaries: z.array(version).min(1),
  activeSummary: z.number().int().optional(),
});

// Compile-time: what the schema accepts is a NoteJson (see core/schema/session.ts).
const _accepts: NoteJson = {} as z.infer<typeof NoteJsonSchema>;
void _accepts;

/** Raw note.json content → a checked, current-version NoteJson. */
function parseNoteJson(raw: unknown, file: string): NoteJson {
  return parseWith(NoteJsonSchema, migrate(raw, NOTE_VERSION, NOTE_MIGRATIONS, file), file) as NoteJson;
}

/** Read and check a note.json file. Missing file → the fs error; bad content → DataFileError. */
export function readNoteJsonFile(file: string): NoteJson {
  return parseNoteJson(readJsonFile(file), file);
}
