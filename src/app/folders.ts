/**
 * Folders (teams / departments) as the app holds them: folders.json (../adapters/storage/folders.ts, ../domain/folders/folders.ts) mirrored in
 * AppState.folders. Every change: load, apply, save, push to the window.
 */
import { FolderRepo } from "../adapters/storage/folders.js";
import type { Folder } from "../core/data.js";
import type { Store } from "./store.js";

export class FolderService {
  constructor(
    private readonly file: () => string,
    private readonly store: Store,
    /** The user changed something: sync sends it. */
    private readonly edited: () => void = () => {},
  ) {}

  /**
   * Read folders.json into the state (no push). An unreadable file shows no folders and is left as it is:
   * `edit` fails with the file's error instead of saving over it.
   */
  load(): void {
    try {
      this.store.state.folders = new FolderRepo(this.file()).load();
    } catch (e) {
      console.error(`folders: ${(e as Error).message}`);
      this.store.state.folders = [];
    }
  }

  get list(): Folder[] {
    return this.store.state.folders;
  }

  has(id: string | null | undefined): boolean {
    return !!id && this.list.some((f) => f.id === id);
  }

  /** Change the folder list. Errors come back as { ok: false }, nothing saved. */
  edit<R>(f: (folders: Folder[]) => R): { ok: true; value: R } | { ok: false; error: string } {
    let folders: Folder[];
    let value: R;
    try {
      folders = new FolderRepo(this.file()).load();
      value = f(folders);
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
    new FolderRepo(this.file()).save(folders);
    this.store.state.folders = folders;
    this.store.changed();
    this.edited();
    return { ok: true, value };
  }
}
