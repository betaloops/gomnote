/**
 * Summary templates as the app uses them (docs/design/summary-templates.md): which template a meeting's notes are made
 * with (its own choice, else its folder's, else "general"), and the list the window shows. The CLI only knows the
 * meeting's own choice (session.json `template`), so the app passes the one it resolved as `--template`.
 */
import { t } from "../core/i18n/index.js";
import { readSession } from "../adapters/storage/sessions.js";
import { TemplateRepo } from "../adapters/storage/templates.js";
import type { Folder, SessionMeta, SummaryTemplate } from "../core/data.js";
import { setFolderTemplate } from "../domain/folders/folders.js";
import {
  BUILT_IN_TEMPLATES,
  builtInTemplate,
  GENERAL_TEMPLATE,
  isEditableBuiltIn,
  normalizeTemplate,
  resolveTemplate,
  TEMPLATE_LIMITS,
} from "../domain/prompts/templates.js";
import { recurringTemplate } from "../domain/summarize/template-suggest.js";
import type { FolderService } from "./folders.js";
import { listMeetings } from "./meetings.js";
import type { Store } from "./store.js";

/** Template to suggest for a meeting starting at `startMs`: the one chosen for the earlier meetings at that time. */
export function recurringSuggestion(root: string, startMs: number, own: readonly SummaryTemplate[] = []): string | null {
  const past = listMeetings(root)
    .filter((m) => m.template && knownTemplate(m.template, own))
    .map((m) => ({ startMs: Date.parse(m.createdAt), template: m.template }));
  return recurringTemplate(startMs, past);
}

/** What the window shows of a template: names and hints in the UI language. */
export interface TemplateItem {
  id: string;
  name: string;
  hint: string;
  builtIn: boolean;
  /** A built-in the user edited (their version is used; "Khôi phục mặc định" goes back). */
  edited?: boolean;
  /** The built-in may be edited (all but "general"). */
  editable?: boolean;
  /** Its sections in order (the list shows what a template gives); none = grouped by topic. */
  sections: { heading: string; each: boolean }[];
}

/**
 * Built-in names and hints in the UI language. Literal keys (the i18n check reads calls of t with a literal); each equals the
 * built-in's own `name` / `hint` (test/app/templates.test.ts).
 */
export const BUILT_IN_LABELS: Record<string, () => { name: string; hint: string }> = {
  general: () => ({ name: t("General"), hint: t("Any meeting: groups by topic.") }),
  daily: () => ({
    name: t("Daily stand-up"),
    hint: t("Short daily meeting: each person says what they did, will do, and what blocks them."),
  }),
  weekly: () => ({
    name: t("Weekly team meeting"),
    hint: t("Recurring team or operations meeting: each team or person reports, then shared decisions."),
  }),
  "one-on-one": () => ({
    name: t("1:1"),
    hint: t("Two people, usually a manager and a team member: progress, problems, feedback, growth."),
  }),
  review: () => ({
    name: t("Review / feedback"),
    hint: t("Reviewing work (a video, a design, a page, a plan): what to keep, change or drop."),
  }),
  brainstorm: () => ({ name: t("Brainstorm"), hint: t("Looking for ideas: which ideas came up and which were picked.") }),
  client: () => ({
    name: t("Client meeting"),
    hint: t("With a client or partner: what they ask for, how they react, what both sides agreed."),
  }),
  "interview-hiring": () => ({
    name: t("Job interview"),
    hint: t("Interviewing a candidate: their background and answers, without judging them."),
  }),
  "interview-user": () => ({
    name: t("User interview"),
    hint: t("Talking with a user or customer to learn their needs, habits and problems."),
  }),
};

const sectionsOf = (x: SummaryTemplate) => x.sections.map((s) => ({ heading: s.heading, each: !!s.each }));

export function templateList(own: readonly SummaryTemplate[] = []): TemplateItem[] {
  return [
    ...BUILT_IN_TEMPLATES.map((x) => {
      const mine = own.find((o) => o.id === x.id);
      const label = mine ? { name: mine.name, hint: mine.hint } : (BUILT_IN_LABELS[x.id]?.() ?? { name: x.name, hint: x.hint });
      const sections = sectionsOf(mine ?? x);
      return { id: x.id, ...label, builtIn: true, editable: isEditableBuiltIn(x.id), sections, ...(mine ? { edited: true } : {}) };
    }),
    ...own
      .filter((x) => !builtInTemplate(x.id))
      .map((x) => ({ id: x.id, name: x.name, hint: x.hint, builtIn: false, sections: sectionsOf(x) })),
  ];
}

/** The template a meeting's notes are made with now. */
export function meetingTemplate(
  meta: Pick<SessionMeta, "template" | "folder">,
  folders: readonly Folder[],
  own: readonly SummaryTemplate[] = [],
): SummaryTemplate {
  const folder = folders.find((f) => f.id === meta.folder);
  return resolveTemplate([meta.template, folder?.template], own);
}

/** A template id the app may store (session.json, folders.json): a known template, or none for "general". */
export function knownTemplate(id: string | null, own: readonly SummaryTemplate[] = []): boolean {
  return id === null || id === GENERAL_TEMPLATE || BUILT_IN_TEMPLATES.some((x) => x.id === id) || own.some((x) => x.id === id);
}

/** Template id the notes of meeting `dir` are made with now (the app passes it to `run --template`). */
export function templateForRun(dir: string, folders: readonly Folder[], own: readonly SummaryTemplate[] = []): string {
  return meetingTemplate(readSession(dir), folders, own).id;
}

/** A template as the editor in Cài đặt shows it: a user's own, or a built-in to copy from (name in the UI language). */
export interface TemplateDraft {
  id: string | null;
  name: string;
  hint: string;
  sections: { heading: string; guide: string; each: boolean }[];
  rules: string;
  other: boolean;
}

/**
 * The user's own templates (templates.json, ../adapters/storage/templates.ts) and the list the window shows
 * (AppState.templates). Every change: load, apply, save, push to the window. An unreadable file shows no own templates and
 * is left as it is: `save` / `delete` fail with the file's error instead of saving over it.
 */
export class TemplateService {
  own: SummaryTemplate[] = [];

  constructor(
    private readonly file: () => string,
    private readonly store: Store,
    private readonly folders: Pick<FolderService, "edit" | "list">,
    /** The user changed something: sync sends it. */
    private readonly edited: () => void = () => {},
  ) {}

  load(): void {
    try {
      this.own = new TemplateRepo(this.file()).load();
    } catch (e) {
      console.error(`templates: ${(e as Error).message}`);
      this.own = [];
    }
    this.refresh();
  }

  /** The list the window shows, in the UI language (again after a language change). */
  refresh(): void {
    this.store.state.templates = templateList(this.own);
  }

  /** For the editor: a user's template, or a built-in as the start of a copy (id null, name "… (copy)"). */
  draft(id: string, copy = false): TemplateDraft | null {
    const own = this.own.find((x) => x.id === id);
    const b = own ? null : builtInTemplate(id);
    const tpl = own ?? b;
    if (!tpl) return null;
    // A built-in not edited yet: named in the UI language.
    let name = b ? (BUILT_IN_LABELS[b.id]?.().name ?? b.name) : tpl.name;
    const hint = b ? (BUILT_IN_LABELS[b.id]?.().hint ?? b.hint) : tpl.hint;
    if (copy) name = t("{name} (copy)", { name });
    // Editing a built-in keeps its id (the user's version replaces it); "general" can only be copied.
    if (!copy && !own && !isEditableBuiltIn(id)) return null;
    return {
      id: copy ? null : id,
      name,
      hint,
      sections: tpl.sections.map((s) => ({ heading: s.heading, guide: s.guide, each: !!s.each })),
      rules: tpl.rules,
      other: tpl.other !== false,
    };
  }

  /**
   * Save a template from the editor: `id` null = a new one; a built-in's id = the user's version of it. Errors come back
   * as { ok: false }, nothing saved.
   */
  save(raw: unknown, id: string | null): { ok: true; id: string } | { ok: false; error: string } {
    return this.edit((list) => {
      if (id !== null && !isEditableBuiltIn(id) && !list.some((x) => x.id === id))
        throw new Error(t("This summary template no longer exists."));
      if (id === null && list.filter((x) => !builtInTemplate(x.id)).length >= TEMPLATE_LIMITS.count)
        throw new Error(t("At most {n} templates of your own.", { n: TEMPLATE_LIMITS.count }));
      const tpl = normalizeTemplate(raw, id ?? undefined);
      const i = list.findIndex((x) => x.id === tpl.id);
      if (i >= 0) list[i] = tpl;
      else list.push(tpl);
      return tpl.id;
    });
  }

  /**
   * Delete a user's template: folders using it go back to "General"; meetings that chose it fall back to their folder's.
   * For an edited built-in: back to the app's version (folders and meetings keep it).
   */
  delete(id: string): { ok: true } | { ok: false; error: string } {
    const r = this.edit((list) => {
      const i = list.findIndex((x) => x.id === id);
      if (i < 0) throw new Error(t("This summary template no longer exists."));
      list.splice(i, 1);
      return id;
    });
    if (!r.ok) return r;
    if (!builtInTemplate(id) && this.folders.list.some((f) => f.template === id)) {
      this.folders.edit((list) => {
        for (const f of list) if (f.template === id) setFolderTemplate(list, f.id, null);
      });
    }
    return { ok: true };
  }

  private edit(f: (list: SummaryTemplate[]) => string): { ok: true; id: string } | { ok: false; error: string } {
    const repo = new TemplateRepo(this.file());
    let list: SummaryTemplate[];
    let id: string;
    try {
      list = repo.load();
      id = f(list);
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
    repo.save(list);
    this.own = list;
    this.refresh();
    this.store.changed();
    this.edited();
    return { ok: true, id };
  }
}
