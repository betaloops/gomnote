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

export class DatasetLogger {
  readonly dir: string;

  constructor(root: string, sessionId: string) {
    this.dir = path.join(root, sessionId);
    fs.mkdirSync(this.dir, { recursive: true });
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
