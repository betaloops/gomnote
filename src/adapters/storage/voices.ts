/**
 * voices.json on disk (the voice repository): ~/Library/Application Support/gomnote/data/voices.json, 0600.
 * What it holds and why: domain/speaker/voices.ts.
 */
import fs from "node:fs";
import path from "node:path";
import type { VoiceStore } from "../../core/data.js";
import { readVoiceFile } from "../../core/schema/voices.js";
import { emptyStore } from "../../domain/speaker/voices.js";
import { replaceFile } from "./replace.js";

export class VoiceRepo {
  /** `model`: the speaker-embedding model; voices of another model do not count. */
  constructor(
    readonly file: string,
    readonly model: string,
  ) {}

  /**
   * The store for this model; no file, or a store written by another embedding model, reads as empty. A file
   * that cannot be read (core/schema/voices.ts) reads as empty too: matching and the list go on.
   */
  load(): VoiceStore {
    try {
      return this.loadForWrite();
    } catch {
      return emptyStore(this.model);
    }
  }

  /** Like load, but a file that cannot be read throws its DataFileError: the user's voices are never saved over. */
  loadForWrite(): VoiceStore {
    const s = readVoiceFile(this.file);
    return s && s.model === this.model ? s : emptyStore(this.model);
  }

  /** The whole file, whatever its model, for sync; null when there is none. */
  root = (): VoiceStore | null => readVoiceFile(this.file);

  save(store: VoiceStore): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(`${this.file}.tmp`, `${JSON.stringify(store)}\n`, { mode: 0o600 });
    replaceFile(`${this.file}.tmp`, this.file);
  }
}
