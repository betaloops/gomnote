/**
 * Reading the JSON files the app keeps on disk (config.json, session.json, <note>.note.json, folders.json,
 * voices.json, glossary.json, lexicon.json): every read goes through a zod schema, and versioned files
 * through a migration chain, in one place per file.
 *
 * Rules for the schemas in this folder:
 * - Files the app rewrites (session.json, note.json) use loose objects: fields the schema does not name
 *   are kept as they are, so a read-modify-write never drops data a newer/older build wrote.
 * - A file from a newer build (version above what this build knows) is an error, not a guess.
 * - A file the app rewrites but cannot read is reported and never saved over (folders, voices).
 * - Migrations are pure functions on the raw object, one per version step, tested; old shapes that
 *   readers still accept on their own (e.g. note.json before `summaries`) need no step.
 */
import fs from "node:fs";
import { APP } from "../app.js";
import type { z } from "zod";
import { t as tr } from "../i18n/index.js";
import { DataFileError } from "../errors.js";

function formatIssues(err: z.ZodError): string[] {
  return err.issues.map((i) => `${i.path.length ? i.path.join(".") : "(root)"}: ${i.message}`);
}

/** Validate `raw` against `schema`, or throw a DataFileError naming `file` and the bad fields. */
export function parseWith<S extends z.ZodType>(schema: S, raw: unknown, file: string): z.infer<S> {
  const r = schema.safeParse(raw);
  if (!r.success) throw new DataFileError(file, formatIssues(r.error));
  return r.data;
}

/** JSON.parse of a file; bad JSON → DataFileError (fs errors such as ENOENT pass through). */
export function readJsonFile(file: string): unknown {
  const text = fs.readFileSync(file, "utf8");
  try {
    return JSON.parse(text) as unknown;
  } catch (e) {
    throw new DataFileError(file, [`invalid JSON (${(e as Error).message})`]);
  }
}

/** One step of a versioned file: turns a version-`from` object into a version-`from + 1` one. */
export interface Migration {
  from: number;
  /** What changed, for the changelog and tests. */
  what: string;
  up(raw: Record<string, unknown>): Record<string, unknown>;
}

/**
 * Bring a versioned file to `current`. A missing version counts as 1 (every file so far started there).
 * Throws when the file is newer than this build, or a step is missing.
 */
export function migrate(raw: unknown, current: number, steps: Migration[], file: string): unknown {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new DataFileError(file, ["(root): expected an object"]);
  let obj = raw as Record<string, unknown>;
  let v = obj.version === undefined ? 1 : obj.version;
  if (typeof v !== "number" || !Number.isInteger(v) || v < 1)
    throw new DataFileError(file, [`version: not a version number (${JSON.stringify(v)})`]);
  if (v > current) {
    throw new DataFileError(file, [
      tr("written by a newer version of {app} (file version {v}, this build reads up to {max}); update the app", {
        app: APP.name,
        v,
        max: current,
      }),
    ]);
  }
  while (v < current) {
    const step = steps.find((s) => s.from === v);
    if (!step) throw new DataFileError(file, [`version: no migration from ${v}`]);
    obj = { ...step.up(obj), version: v + 1 };
    v += 1;
  }
  return obj;
}
