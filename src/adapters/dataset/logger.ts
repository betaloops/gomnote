/**
 * Dataset logging (on by default, `--no-dataset` to disable).
 *
 * Saves, per session, audio + transcript at each stage, aligned by segment id
 * and timestamps:
 *   raw.json      — whisper output after hallucination filter (tầng 2)
 *   lexicon.json  — after tầng 3
 *   final.json    — after tầng 4
 *   corrections.json, dropped.json, meta.json
 * The diff raw → final is the label pair for fine-tuning later.
 *
 * LOCAL ONLY. This folder contains other people's voices: never upload it,
 * never commit it. Participants must be informed that the meeting is recorded.
 */
import fs from "node:fs";
import path from "node:path";
import type { Correction, Segment } from "../../core/types.js";

/** One folder per run: the name holds only the minute and the file's name, so a second run gets `<name>-2`. */
function newDir(root: string, name: string): string {
  fs.mkdirSync(root, { recursive: true });
  for (let n = 1; ; n++) {
    const dir = path.join(root, n === 1 ? name : `${name}-${n}`);
    try {
      fs.mkdirSync(dir);
      return dir;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
  }
}

export class DatasetLogger {
  readonly dir: string;

  constructor(root: string, sessionId: string) {
    this.dir = newDir(root, sessionId);
  }

  addAudio(src: string, name: string, copy: boolean): void {
    if (copy) fs.copyFileSync(src, path.join(this.dir, name));
    else this.write(`${name}.ref.json`, { path: path.resolve(src) });
  }

  stage(name: "raw" | "lexicon" | "final", segments: Segment[]): void {
    this.write(
      `${name}.json`,
      segments.map(({ id, track, start, end, text, flags }) => ({ id, track, start, end, text, flags })),
    );
  }

  corrections(c: Correction[]): void {
    this.write("corrections.json", c);
  }

  write(file: string, data: unknown): void {
    fs.writeFileSync(path.join(this.dir, file), JSON.stringify(data, null, 2));
  }
}
