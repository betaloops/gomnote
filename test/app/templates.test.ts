/** Summary templates in the app (src/app/templates.ts): which one a meeting uses, and their names in the UI language. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BUILT_IN_LABELS, knownTemplate, meetingTemplate, templateList, TemplateService } from "../../src/app/templates.js";
import { FolderService } from "../../src/app/folders.js";
import { Store } from "../../src/app/store.js";
import { FolderRepo } from "../../src/adapters/storage/folders.js";
import type { AppState } from "../../src/electron/ipc/views.js";
import { BUILT_IN_TEMPLATES, builtInShown, normalizeTemplate } from "../../src/domain/prompts/templates.js";
import { setFolderTemplate } from "../../src/domain/folders/folders.js";
import { readFoldersFile } from "../../src/core/schema/folders.js";
import { setLang } from "../../src/core/i18n/index.js";

afterEach(() => setLang("en"));

describe("templates in the app", () => {
  it("every built-in has a label, in English its own name and hint", () => {
    for (const t of BUILT_IN_TEMPLATES) expect(BUILT_IN_LABELS[t.id]?.(), t.id).toEqual({ name: t.name, hint: t.hint });
    expect(Object.keys(BUILT_IN_LABELS).sort()).toEqual(BUILT_IN_TEMPLATES.map((t) => t.id).sort());
  });

  it("the list is in the UI language, general first", () => {
    setLang("vi");
    const l = templateList();
    expect(l[0]).toMatchObject({ id: "general", name: "Chung", builtIn: true });
    expect(l.find((x) => x.id === "interview-user")?.name).toBe("Phỏng vấn người dùng");
  });

  it("built-ins in an English window: no Vietnamese in the list or the editor, and they can be saved as shown", () => {
    const VIETNAMESE = /[À-ỹ]/u;
    expect(JSON.stringify(templateList())).not.toMatch(VIETNAMESE);
    for (const t of BUILT_IN_TEMPLATES.filter((x) => x.sections.length)) {
      const shown = builtInShown(t, "en");
      expect(JSON.stringify(shown), t.id).not.toMatch(VIETNAMESE);
      expect(shown.sections.map((s) => !!s.each)).toEqual(t.sections.map((s) => !!s.each));
      expect(shown.rules.match(/^- /gm)?.length, t.id).toBe(t.rules.match(/^- /gm)?.length);
      expect(new Set(shown.sections.map((s) => s.guide)).size).toBe(t.sections.length);
      expect(normalizeTemplate(shown, t.id).sections, t.id).toEqual(shown.sections);
      expect(builtInShown(t, "vi")).toBe(t);
    }
  });

  it("a meeting's own template, else its folder's, else general", () => {
    const folders = [{ id: "fabcdef", name: "Team", template: "weekly" }];
    expect(meetingTemplate({ template: "daily", folder: "fabcdef" }, folders).id).toBe("daily");
    expect(meetingTemplate({ folder: "fabcdef" }, folders).id).toBe("weekly");
    expect(meetingTemplate({ template: "general", folder: "fabcdef" }, folders).id).toBe("general");
    expect(meetingTemplate({}, folders).id).toBe("general");
  });

  it("only known templates are stored", () => {
    expect(knownTemplate(null)).toBe(true);
    expect(knownTemplate("review")).toBe(true);
    expect(knownTemplate("nope")).toBe(false);
  });
});

describe("folder default template", () => {
  let dir = "";
  afterEach(() => dir && fs.rmSync(dir, { recursive: true, force: true }));

  it("is set, cleared by general, and survives folders.json", () => {
    const folders = [{ id: "fabcdef", name: "Team" }];
    setFolderTemplate(folders, "fabcdef", "daily");
    expect(folders[0]).toEqual({ id: "fabcdef", name: "Team", template: "daily" });
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "gomnote-tpl-"));
    const file = path.join(dir, "folders.json");
    fs.writeFileSync(file, JSON.stringify({ version: 1, folders }));
    expect(readFoldersFile(file)).toEqual(folders);
    setFolderTemplate(folders, "fabcdef", "general");
    expect(folders[0]).toEqual({ id: "fabcdef", name: "Team" });
  });
});

describe("TemplateService (the user's own templates)", () => {
  let tmp: string;
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  function setup() {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tpl-service-"));
    const store = new Store({ folders: [], templates: [] } as unknown as AppState);
    const foldersFile = path.join(tmp, "folders.json");
    new FolderRepo(foldersFile).save([{ id: "fops001", name: "Vận hành" }]);
    const folders = new FolderService(() => foldersFile, store);
    folders.load();
    const file = path.join(tmp, "templates.json");
    const edited = vi.fn();
    const svc = new TemplateService(() => file, store, folders, edited);
    svc.load();
    return { edited, store, folders, foldersFile, file, svc };
  }
  const form = { name: "Review dự án", hint: "", sections: [{ heading: "Số liệu", guide: "SLA", each: false }], rules: "", other: true };

  it("tells sync when a template was saved or deleted, not when it was refused", () => {
    const { edited, svc } = setup();
    const r = svc.save(form, null);
    svc.save({ ...form, name: "" }, null);
    if (r.ok) svc.delete(r.id);
    expect(edited).toHaveBeenCalledTimes(2);
  });

  it("saves a new template, lists it after the built-ins, edits it in place", () => {
    const { store, svc } = setup();
    const r = svc.save(form, null);
    if (!r.ok) throw new Error(r.error);
    expect(store.state.templates.at(-1)).toEqual({
      id: r.id,
      name: "Review dự án",
      hint: "",
      builtIn: false,
      sections: [{ heading: "Số liệu", each: false }],
    });
    expect(svc.save({ ...form, name: "Review sprint" }, r.id).ok).toBe(true);
    expect(svc.own).toHaveLength(1);
    expect(svc.own[0]?.name).toBe("Review sprint");
    expect(knownTemplate(r.id, svc.own)).toBe(true);
    expect(svc.save(form, "tgone123")).toMatchObject({ ok: false });
    expect(svc.save({ ...form, name: "" }, null)).toEqual({ ok: false, error: "The template needs a name." });
    expect(svc.own).toHaveLength(1);
  });

  it("a built-in opens as a copy to save as one's own", () => {
    const { svc } = setup();
    const d = svc.draft("daily", true);
    expect(d).toMatchObject({ id: null, name: "Daily stand-up (copy)" });
    expect(d?.sections[0]).toMatchObject({ heading: "person reporting", each: true });
    setLang("vi");
    expect(svc.draft("daily", true)?.sections[0]).toMatchObject({ heading: "người báo cáo", each: true });
    setLang("en");
    expect(svc.draft("nope")).toBeNull();
  });

  it("deleting one sends its folders back to general; a meeting that chose it falls back to its folder's", () => {
    const { svc, folders } = setup();
    const r = svc.save(form, null);
    if (!r.ok) throw new Error(r.error);
    folders.edit((l) => setFolderTemplate(l, "fops001", r.id));
    expect(meetingTemplate({ template: r.id, folder: "fops001" }, folders.list, svc.own).id).toBe(r.id);
    expect(svc.delete(r.id)).toEqual({ ok: true });
    expect(folders.list[0]?.template).toBeUndefined();
    expect(meetingTemplate({ template: r.id, folder: "fops001" }, folders.list, svc.own).id).toBe("general");
    expect(svc.delete(r.id)).toMatchObject({ ok: false });
  });

  it("an unreadable templates.json is never saved over", () => {
    const { svc, file } = setup();
    fs.writeFileSync(file, "{ broken");
    svc.load();
    expect(svc.own).toEqual([]);
    expect(svc.save(form, null).ok).toBe(false);
    expect(fs.readFileSync(file, "utf8")).toBe("{ broken");
  });
});

describe("TemplateService: editing a built-in", () => {
  let tmp: string;
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  it("the user's version keeps the id and replaces it everywhere; restore brings the app's back; general only copies", () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tpl-builtin-"));
    const store = new Store({ folders: [], templates: [] } as unknown as AppState);
    const foldersFile = path.join(tmp, "folders.json");
    new FolderRepo(foldersFile).save([{ id: "fops001", name: "Vận hành", template: "daily" }]);
    const folders = new FolderService(() => foldersFile, store);
    folders.load();
    const svc = new TemplateService(() => path.join(tmp, "templates.json"), store, folders);
    svc.load();

    const d = svc.draft("daily");
    expect(d).toMatchObject({ id: "daily", name: "Daily stand-up" });
    const r = svc.save({ ...d!, name: "Giao ban sáng", rules: "- Ghi giờ bắt đầu." }, "daily");
    expect(r).toEqual({ ok: true, id: "daily" });
    expect(store.state.templates.find((x) => x.id === "daily")).toMatchObject({ name: "Giao ban sáng", builtIn: true, edited: true });
    expect(store.state.templates.filter((x) => !x.builtIn)).toEqual([]);
    expect(meetingTemplate({ folder: "fops001" }, folders.list, svc.own).rules).toBe("- Ghi giờ bắt đầu.");
    expect(svc.draft("daily")).toMatchObject({ id: "daily", name: "Giao ban sáng" });

    expect(svc.delete("daily")).toEqual({ ok: true });
    expect(folders.list[0]?.template).toBe("daily"); // restore keeps the folder's choice
    expect(meetingTemplate({ folder: "fops001" }, folders.list, svc.own).name).toBe("Daily stand-up");
    expect(store.state.templates.find((x) => x.id === "daily")?.edited).toBeUndefined();

    expect(svc.draft("general")).toBeNull();
    expect(svc.draft("general", true)).toMatchObject({ id: null, name: "General (copy)" });
    expect(svc.save({ name: "x" }, "general")).toMatchObject({ ok: false });
  });
});
