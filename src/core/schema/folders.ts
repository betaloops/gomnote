/**
 * folders.json (domain/folders/folders.ts): the app's folders, rewritten by the app on every change.
 * A file that cannot be read as a whole (bad JSON, newer version, no folder list) is an error, and the
 * app leaves it alone instead of reading "no folders" and overwriting it on the next change. A single
 * folder that is broken (bad id, no name) is dropped: it cannot be used anyway.
 */
import { z } from "zod";
import type { Folder } from "../data.js";
import { migrate, parseWith, readJsonFile, type Migration } from "./data-file.js";

const FOLDERS_VERSION = 1;
const FOLDERS_MIGRATIONS: Migration[] = [];

export function isFolderId(id: unknown): id is string {
  return typeof id === "string" && /^f[0-9a-z]{6,24}$/.test(id);
}

export const FolderSchema = z.looseObject({
  id: z.string().refine(isFolderId, "not a folder id"),
  name: z.string().refine((s) => s.trim() !== "", "empty"),
  template: z.string().optional(),
});

const FoldersFileSchema = z.looseObject({
  version: z.literal(FOLDERS_VERSION),
  folders: z.array(z.unknown()),
});

const _accepts: Folder = {} as z.infer<typeof FolderSchema>;
void _accepts;

/** folders.json as it is, its folders not checked one by one; null when there is no file. Unreadable or invalid → DataFileError. */
export function readFoldersRoot(file: string): (Record<string, unknown> & { folders: unknown[] }) | null {
  let raw: unknown;
  try {
    raw = readJsonFile(file);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
  return parseWith(FoldersFileSchema, migrate(raw, FOLDERS_VERSION, FOLDERS_MIGRATIONS, file), file);
}

/** folders.json → folders; a missing file has none. Unreadable or invalid → DataFileError. */
export function readFoldersFile(file: string): Folder[] {
  return (readFoldersRoot(file)?.folders ?? []).flatMap((x) => {
    const r = FolderSchema.safeParse(x);
    return r.success ? [{ id: r.data.id, name: r.data.name, ...(r.data.template ? { template: r.data.template } : {}) }] : [];
  });
}
