/**
 * folders.json in app support (the folder repository; core/schema/folders.ts checks it). What folders are:
 * domain/folders/folders.ts. Deleting a folder unfiles its meetings: SessionRepo.unfile.
 */
import fs from "node:fs";
import path from "node:path";
import type { Folder } from "../../core/data.js";
import { readFoldersFile, readFoldersRoot } from "../../core/schema/folders.js";
import { replaceFile } from "./replace.js";

export interface FoldersFile {
  version: 1;
  folders: Folder[];
}

export class FolderRepo {
  constructor(readonly file: string) {}

  /**
   * Folders in folders.json; none when the file does not exist. A file that cannot be read throws
   * DataFileError: callers that save must not go on (that would overwrite the user's folders).
   */
  load(): Folder[] {
    return readFoldersFile(this.file);
  }

  save(folders: Folder[]): void {
    this.saveRoot({ version: 1, folders });
  }

  /** The whole file, for sync; null when there is none. */
  root = (): Record<string, unknown> | null => readFoldersRoot(this.file);

  saveRoot(body: FoldersFile & Record<string, unknown>): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(`${this.file}.tmp`, JSON.stringify(body, null, 2));
    replaceFile(`${this.file}.tmp`, this.file);
  }
}
