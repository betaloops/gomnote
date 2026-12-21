/**
 * templates.json in app support: the user's own summary templates and their edits of built-ins (same id) (core/schema/templates.ts checks it). What a template
 * is: core/data.ts SummaryTemplate; how one is checked: domain/prompts/templates.ts normalizeTemplate.
 */
import fs from "node:fs";
import path from "node:path";
import type { SummaryTemplate } from "../../core/data.js";
import { readTemplatesFile } from "../../core/schema/templates.js";
import { usableTemplates } from "../../domain/prompts/templates.js";

export class TemplateRepo {
  constructor(readonly file: string) {}

  /** The user's templates; none when the file does not exist. Unreadable → DataFileError (callers must not save). */
  load(): SummaryTemplate[] {
    return usableTemplates(readTemplatesFile(this.file));
  }

  save(templates: SummaryTemplate[]): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(`${this.file}.tmp`, JSON.stringify({ version: 1, templates }, null, 2));
    fs.renameSync(`${this.file}.tmp`, this.file);
  }
}
