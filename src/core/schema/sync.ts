/**
 * What is synced (docs/design/sync.md "Objects"): the JSON inside each encrypted part, and the app's own state about it.
 * The parts are on the server for years: fields may be added, never renamed. Loose objects: what a newer app added is kept.
 */
import { z } from "zod";
import { MEETING_LANGUAGES } from "../asr.js";
import { layers, segment, track } from "./note.js";
import { LIBRARY_SCHEMAS } from "./sync-library.js";

/** Raised only when an older app would misread the content. */
export const PART_SCHEMA = 1;

const text = z.string().nullable();
const terms = z.array(z.string()).nullable();

/** One version of the notes, in the meeting's `info`. */
const versionEntry = z.looseObject({
  id: z.string().min(1),
  createdAt: z.string(),
  llmModel: text,
  /** null = general. */
  template: text,
  summarized: z.boolean(),
  /** Has a `transcript/<id>` part. False only for versions from before each kept its own. */
  transcript: z.boolean(),
  /** The user changed its lines: another run never replaces it. */
  edited: z.boolean().optional(),
});
export type VersionEntry = z.infer<typeof versionEntry>;

const info = z.looseObject({
  title: text,
  autoTitle: text,
  createdAt: z.string().min(1),
  durationSec: z.number().nonnegative(),
  language: z.enum(MEETING_LANGUAGES).nullable(),
  folder: text,
  template: text,
  terms,
  about: text,
  aboutAuto: z.boolean(),
  aboutOptions: z.array(z.object({ about: z.string(), score: z.number() })).nullable(),
  heardTerms: terms,
  /** The computer that has the recording. */
  computer: z.looseObject({ id: z.string(), name: z.string() }),
  /** Fields of note.json that are not a version's. */
  noteTitle: z.string(),
  noteDate: z.string(),
  noteDurationSec: z.number(),
  promptTerms: terms,
  versions: z.array(versionEntry),
  /** The version shown. */
  active: z.string(),
});
export type InfoPart = z.infer<typeof info>;

const transcript = z.looseObject({
  segments: z.array(segment),
  asrModel: text,
  layers: layers.nullable(),
  terms,
});
export type TranscriptPart = z.infer<typeof transcript>;

const person = z.looseObject({
  id: z.string(),
  track,
  label: z.string(),
  name: text,
  sec: z.number(),
  clip: z.looseObject({ start: z.number(), end: z.number() }).nullable(),
});
const summary = z.looseObject({
  llmModel: text,
  createdAt: z.string(),
  title: text,
  summary: text,
  template: text,
  templateName: text,
  /** As in the version's entry. */
  edited: z.boolean().optional(),
  /** null = from before voices were identified. */
  speakers: z.array(person).nullable(),
});
export type SummaryPart = z.infer<typeof summary>;

const mine = z.looseObject({ text: z.string() });
export type MinePart = z.infer<typeof mine>;

const speakerVoice = z.looseObject({ voiceId: text, similarity: z.number().nullable(), centroid: z.array(z.number()) });
/** version id → speaker id → voice. */
const voice = z.looseObject({ versions: z.record(z.string(), z.record(z.string(), speakerVoice)) });
export type VoicePart = z.infer<typeof voice>;

/** Parts of a meeting by name: `info`, `mine`, `voice`, `summary/<version>`, `transcript/<version>`. */
export type Contents = {
  info?: InfoPart;
  mine?: MinePart;
  voice?: VoicePart;
  [summary: `summary/${string}`]: SummaryPart | undefined;
  [transcript: `transcript/${string}`]: TranscriptPart | undefined;
};
export type PartName = keyof Contents & string;

/** Part of the library item that holds the API keys. Never in a file of `sync/`, which is not encrypted (SyncStore.saveBase). */
export const API_KEYS = "keys";
const keys = z.looseObject({ keys: z.record(z.string(), z.string().regex(/^\S+$/).max(1000)) });
export type KeysPart = z.infer<typeof keys>;

/** What the user can leave out on a computer (config `sync`). Everything else goes with the meetings. */
export const SYNC_KINDS = ["mine", "terms", "templates", "contacts", "keys"] as const;
export type SyncKind = (typeof SYNC_KINDS)[number];

const KIND_OF: Record<string, SyncKind> = {
  mine: "mine",
  terms: "terms",
  fixes: "terms",
  templates: "templates",
  voices: "contacts",
  // The voices in a meeting are as biometric as the contacts they belong to.
  voice: "contacts",
  [API_KEYS]: "keys",
};
/** The choice that decides about part `name`; null = always synced. */
export const syncKindOf = (name: string): SyncKind | null => KIND_OF[name.split("/")[0]!] ?? null;

const SCHEMAS: Record<string, z.ZodType> = { info, mine, voice, summary, transcript, ...LIBRARY_SCHEMAS, [API_KEYS]: keys };

/** Written by a newer app in a way this one cannot read: left alone, never sent back. */
export class NewerPartError extends Error {}

/** The content of part `name`, checked. */
export function parsePart(name: string, raw: unknown): unknown {
  const v = (raw as { schema?: unknown } | null)?.schema;
  if (typeof v === "number" && v > PART_SCHEMA) throw new NewerPartError(`${name}: format ${v}`);
  const schema = SCHEMAS[name.split("/")[0]!];
  if (!schema || v !== PART_SCHEMA) throw new Error(`${name}: unknown content`);
  return schema.parse(raw);
}

// ───────────────────────── what this computer knows ─────────────────────────

const partState = z.object({
  /** Newest revision on the server. */
  rev: z.number(),
  seq: z.number(),
  key: z.number(),
  device: z.string(),
  /** Revision the files here contain; 0 = none. Negative = that one could not be read: never replaced from here. */
  have: z.number(),
});

/** Why a meeting (or a list of the library) is not synced though it should be. */
const PROBLEMS = ["too-large", "newer", "unreadable", "broken", "kept"] as const;
export type SyncProblem = (typeof PROBLEMS)[number];

export const itemStateSchema = z.object({
  /** Its folder here, when it is here. */
  dir: z.string().nullable().default(null),
  /** Time and size of its files when they last were the same as on the server; "" = compare. */
  sig: z.string().default(""),
  /** For "Recently deleted". */
  title: z.string().default(""),
  createdAt: z.string().default(""),
  /** Latest change on the server; 0 = it does not know the meeting. */
  seq: z.number().default(0),
  parts: z.record(z.string(), partState).default({}),
  deletedAt: z.string().nullable().default(null),
  purged: z.boolean().default(false),
  keptBy: z.string().nullable().default(null),
  /** Deleted here, not sent yet. */
  deleting: z.boolean().default(false),
  /** Its files here went to the Trash. */
  removed: z.boolean().default(false),
  /** The server confirmed "Keep only on this computer". */
  kept: z.boolean().default(false),
  /** Versions `info` lists whose content could not be had: not missing because of an edit here. */
  skipped: z.array(z.string()).default([]),
  /** A write in the base file has no answer yet. */
  frozen: z.boolean().default(false),
  problem: z.enum(PROBLEMS).nullable().default(null),
});
export type ItemState = z.infer<typeof itemStateSchema>;

export const syncStateSchema = z.object({
  version: z.literal(1),
  epoch: z.string(),
  seq: z.number(),
  /** Meetings of another account that were here when sync was turned on; `library` = its folders, terms, contacts… too. */
  excluded: z.array(z.string()).default([]),
  /** Sync was ended here (not: signed out). What is deleted meanwhile is deleted only here. */
  off: z.boolean().default(false),
  /** Kinds (SYNC_KINDS) left out in the last pass: once one is synced again, every meeting is compared. */
  leftOut: z.array(z.string()).default([]),
});
export type SyncState = z.infer<typeof syncStateSchema>;

/** Last content both sides had (the base for merging), and the write without an answer. */
export const baseSchema = z.object({
  parts: z.record(z.string(), z.unknown()).default({}),
  write: z
    .object({ part: z.string(), base: z.number(), key: z.number(), epoch: z.string(), writeId: z.string(), content: z.unknown() })
    .nullable()
    .default(null),
});
export type SyncBase = z.infer<typeof baseSchema>;
