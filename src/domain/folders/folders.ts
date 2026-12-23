/**
 * Folders of meetings: one per team / department. A meeting sits in
 * at most one folder (session.json `folder` = folder id). The folder's name is a hint for the context guess; it does
 * not choose terms (the meeting's terms are found in what is said).
 *
 * Pure, unit-tested; folders.json on disk: adapters/storage/folders.ts.
 */
import crypto from "node:crypto";
import { t as tr } from "../../core/i18n/index.js";
import { isFolderId } from "../../core/schema/folders.js";
import type { Folder } from "../../core/data.js";

export const MAX_NAME = 60;
export { isFolderId };

export function normalizeFolderName(raw: unknown): string {
  const n = String(raw ?? "")
    .replace(/\s+/g, " ")
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .trim();
  if (!n) throw new Error(tr("The folder name is empty."));
  if (n.length > MAX_NAME) throw new Error(tr("The folder name is longer than {n} characters.", { n: MAX_NAME }));
  return n;
}

/** Two folders must not have names that are the same here. */
export const sameName = (a: string, b: string) => a.toLocaleLowerCase("vi") === b.toLocaleLowerCase("vi");

/** New folder at the end. */
export function createFolder(folders: Folder[], rawName: string): Folder {
  const name = normalizeFolderName(rawName);
  if (folders.some((f) => sameName(f.name, name))) throw new Error(tr("A folder named “{name}” already exists.", { name }));
  const folder: Folder = { id: `f${crypto.randomBytes(5).toString("hex")}`, name };
  folders.push(folder);
  return folder;
}

function find(folders: Folder[], id: string): Folder {
  const f = folders.find((x) => x.id === id);
  if (!f) throw new Error(tr("Folder not found (just deleted?)."));
  return f;
}

export function renameFolder(folders: Folder[], id: string, rawName: string): Folder {
  const f = find(folders, id);
  const name = normalizeFolderName(rawName);
  if (folders.some((x) => x.id !== id && sameName(x.name, name))) throw new Error(tr("A folder named “{name}” already exists.", { name }));
  f.name = name;
  return f;
}

/** Removes the folder from the list; its meetings are not touched here (see adapters/storage/sessions.ts SessionRepo.unfile). */
export function deleteFolder(folders: Folder[], id: string): Folder {
  const f = find(folders, id);
  folders.splice(folders.indexOf(f), 1);
  return f;
}

/** The folder's default summary template (domain/prompts/templates.ts); null or "general" = none. */
export function setFolderTemplate(folders: Folder[], id: string, template: string | null): Folder {
  const f = find(folders, id);
  if (!template || template === "general") delete f.template;
  else f.template = template;
  return f;
}
