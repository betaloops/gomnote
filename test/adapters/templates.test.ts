/** templates.json: the user's own summary templates (src/adapters/storage/templates.ts, src/core/schema/templates.ts). */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { TemplateRepo } from "../../src/adapters/storage/templates.js";
import { normalizeTemplate } from "../../src/domain/prompts/templates.js";

describe("templates.json", () => {
  it("round-trips, skips a broken template, missing file = none, unreadable = error", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "templates-"));
    try {
      const file = path.join(dir, "templates.json");
      const repo = new TemplateRepo(file);
      expect(repo.load()).toEqual([]);
      const t = normalizeTemplate({ name: "A", sections: [{ heading: "B", guide: "c" }] }, "tabc1234");
      repo.save([t]);
      expect(repo.load()).toEqual([t]);
      const data = JSON.parse(fs.readFileSync(file, "utf8"));
      data.templates.push({ id: "T-Bad", name: "bad id" }, { id: "tdef5678", name: "" });
      fs.writeFileSync(file, JSON.stringify(data));
      expect(repo.load()).toEqual([t]);
      fs.writeFileSync(file, "{ not json");
      expect(() => repo.load()).toThrow();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("templates.json: edits of built-ins", () => {
  it("keeps a built-in's id (not general, not an unknown one), one each", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "templates-"));
    try {
      const file = path.join(dir, "templates.json");
      const t = (id: string) => ({ id, name: id, hint: "", sections: [], rules: "" });
      fs.writeFileSync(file, JSON.stringify({ version: 1, templates: [t("daily"), t("general"), t("nope"), t("daily")] }));
      expect(new TemplateRepo(file).load().map((x) => x.id)).toEqual(["daily"]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
