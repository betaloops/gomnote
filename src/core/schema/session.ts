/**
 * session.json (core/data.ts SessionMeta): one per recording folder, rewritten by the recorder,
 * the CLI and the app. Loose objects: unknown fields survive a read-modify-write (data-file.ts).
 */
import { z } from "zod";
import { MEETING_LANGUAGES } from "../asr.js";
import { emptyStats } from "../data.js";
import type { SessionMeta } from "../data.js";
import { migrate, parseWith, type Migration } from "./data-file.js";

const SESSION_VERSION = 1;

/** Steps from older session.json versions (none yet: version 1 is the only one ever written). */
const SESSION_MIGRATIONS: Migration[] = [];

const alignStats = z.looseObject({
  pads: z.number(),
  padSamples: z.number(),
  drops: z.number(),
  dropSamples: z.number(),
});

const termHint = z.looseObject({
  term: z.string(),
  at: z.number(),
  quote: z.string(),
  count: z.number(),
  live: z.boolean().optional(),
});

export const SessionSchema = z.looseObject({
  version: z.literal(SESSION_VERSION),
  // Diagnostics only: missing ones are filled in rather than hiding the meeting (SessionRepo.list skips bad files).
  app: z.string().default(""),
  id: z.string().min(1),
  // A bad uid must not hide the meeting: dropped here, a new one is given at the next app start (app/startup.ts).
  uid: z.uuid().optional().catch(undefined),
  createdAt: z.string().min(1),
  status: z.enum(["recording", "stopped", "processing", "done", "failed"]),
  language: z.enum(MEETING_LANGUAGES).optional(),
  terms: z.array(z.string()).optional(),
  folder: z.string().optional(),
  template: z.string().optional(),
  templateSuggest: z
    .object({ id: z.string(), from: z.enum(["recurring", "context"]), dismissed: z.boolean().optional() })
    .optional()
    .catch(undefined),
  title: z.string().optional(),
  about: z.string().optional(),
  aboutAuto: z.boolean().optional(),
  aboutOptions: z.array(z.object({ about: z.string(), score: z.number() })).optional(),
  heardTerms: z.array(z.string()).optional(),
  autoTitle: z.string().optional(),
  termHints: z.array(termHint).optional(),
  parts: z.array(
    z.looseObject({
      n: z.number().int().nonnegative(),
      startEpochMs: z.number(),
      endEpochMs: z.number().optional(),
      offsetMs: z.number().nonnegative().optional(),
    }),
  ),
  warnings: z
    .array(z.looseObject({ code: z.enum(["no-system-audio", "device-changed", "no-mic"]), part: z.number(), ms: z.number() }))
    .default([]),
  align: z.looseObject({ me: alignStats, them: alignStats }).default(() => ({ me: { ...emptyStats() }, them: { ...emptyStats() } })),
  note: z.string().optional(),
  error: z.string().optional(),
  run: z
    .looseObject({
      mode: z.enum(["normal", "fresh", "summary"]),
      startedAt: z.number(),
      endedAt: z.number(),
      ok: z.boolean(),
      steps: z.array(
        z.looseObject({
          key: z.string(),
          title: z.string(),
          detail: z.string().optional(),
          state: z.enum(["running", "done", "failed"]),
          startedAt: z.number(),
          endedAt: z.number().optional(),
        }),
      ),
    })
    .optional()
    // Display only: a bad `run` must not hide the meeting.
    .catch(undefined),
  source: z.string().optional(),
  recordedOn: z.looseObject({ id: z.string(), name: z.string() }).optional().catch(undefined),
  // Not `.catch`: a value that cannot be read must not turn into "may be sent".
  localOnly: z.boolean().optional(),
  sharedMic: z.boolean().optional().catch(undefined),
});

// Compile-time: what the schema accepts is a SessionMeta (a required field added to SessionMeta and not
// here fails). Optional fields not named here are still kept (loose), only not checked.
const _accepts: SessionMeta = {} as z.infer<typeof SessionSchema>;
void _accepts;

/** Raw session.json content (already JSON.parse'd) → a checked, current-version SessionMeta. */
export function parseSession(raw: unknown, file: string): SessionMeta {
  return parseWith(SessionSchema, migrate(raw, SESSION_VERSION, SESSION_MIGRATIONS, file), file) as SessionMeta;
}
