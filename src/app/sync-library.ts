/**
 * The library as sync sees it (docs/design/sync.md "Objects"): folders.json, glossary.json, lexicon.json, templates.json and
 * voices.json, read and written as wholes through their repos. Synchronous on purpose, like sync-files.ts: from reading a
 * file to writing it nothing else in the app can change it.
 */
import type { FolderRepo } from "../adapters/storage/folders.js";
import type { GlossaryRepo, LexiconRepo } from "../adapters/storage/glossary.js";
import { SessionRepo, updateSession } from "../adapters/storage/sessions.js";
import type { TemplateRepo } from "../adapters/storage/templates.js";
import type { VoiceRepo } from "../adapters/storage/voices.js";
import { PART_SCHEMA, parsePart } from "../core/schema/sync.js";
import type { FixesPart, FoldersPart, LibraryPart, TemplatesPart, TermsPart, VoicesPart } from "../core/schema/sync-library.js";
import { usableTemplates } from "../domain/prompts/templates.js";
import { isEmptyLibrary, mergeLibrary, type MergeOptions } from "../domain/sync/library.js";
import { same } from "../domain/sync/merge.js";
import { repointContacts } from "./meetings.js";

/** The item on the server that holds the library. */
export const LIBRARY = "library";

/** Kind of part → its main list. */
const LIST = { folders: "folders", terms: "terms", fixes: "entries", templates: "templates", voices: "voices" } as const;
const kind = (name: string) => name.split("/")[0] as keyof typeof LIST;
const part = (name: string, o: object) => parsePart(name, { ...o, schema: PART_SCHEMA }) as LibraryPart;

export interface LibraryDeps {
  folders: FolderRepo;
  templates: TemplateRepo;
  glossary: GlossaryRepo;
  lexicon: LexiconRepo;
  voices: VoiceRepo;
  /** The terms a new installation starts with. */
  starter: () => MergeOptions["starter"];
}

export class Library {
  constructor(
    private readonly d: LibraryDeps,
    private readonly o: { root: string; computer: string; busy: (id: string) => boolean },
  ) {}

  get parts(): string[] {
    return ["folders", "terms", "fixes", "templates", `voices/${this.d.voices.model}`];
  }

  /** Null = there is no file: nothing is known, so nothing was deleted. One that cannot be read throws. */
  private read(name: string): LibraryPart | null {
    const { folders, glossary, lexicon, templates, voices } = this.d;
    const repo = { folders, terms: glossary, fixes: lexicon, templates, voices }[kind(name)];
    const root = repo.root() as Record<string, unknown> | null;
    if (!root) return null;
    // Writing would replace the contacts of another embedding model.
    if (kind(name) === "voices" && root.model !== voices.model) throw new Error(`${voices.file}: voices of another model`);
    const { version: _, ...rest } = root;
    return part(name, rest);
  }

  /** Why this list cannot be synced now; null = it can. */
  broken(name: string): string | null {
    try {
      this.read(name);
      return null;
    } catch (e) {
      return (e as Error).message;
    }
  }

  /** Did the user put anything into it? A broken file: yes. */
  get isUsed(): boolean {
    return this.parts.some((name) => {
      if (this.broken(name)) return true;
      const p = this.read(name);
      return !!p && !this.isEmpty(name, p);
    });
  }

  private isEmpty = (name: string, p: LibraryPart): boolean => isEmptyLibrary(name, p, this.d.starter());

  /**
   * One list: what is here and what the server has (`theirs`, null = nothing) become one, here. `send`: the server does not
   * have it like that. Null = later: a folder or contact becomes another one, and a meeting that may name it is in use.
   */
  merge(
    name: string,
    base: LibraryPart | null,
    theirs: LibraryPart | null,
  ): { merged: LibraryPart; written: boolean; send: boolean } | null {
    const file = this.read(name);
    const here = file ? this.withUnusable(name, file, base) : part(name, { [LIST[kind(name)]]: [] });
    const { merged, moved } = mergeLibrary(name, file && base, here, theirs, { computer: this.o.computer, starter: this.d.starter() });
    const send = theirs ? !same(merged, theirs) : !!file && !this.isEmpty(name, merged);
    if (same(merged, here)) return { merged, written: false, send };
    if (moved.size && new SessionRepo(this.o.root).list().some((s) => this.o.busy(s.meta.id))) return null;
    // The meetings first: if the app is closed in between, the same merge is made again.
    if (name === "folders") this.moveMeetings(moved);
    if (kind(name) === "voices") this.renameInNotes(here as VoicesPart, merged as VoicesPart, moved);
    this.write(name, merged);
    return { merged, written: true, send };
  }

  /** Edits of built-in templates this version does not have: the app leaves them out when it saves, which is no deletion. */
  private withUnusable(name: string, here: LibraryPart, base: LibraryPart | null): LibraryPart {
    if (name !== "templates" || !base) return here;
    const { templates } = here as TemplatesPart;
    const lost = (base as TemplatesPart).templates.filter((x) => !usableTemplates([x]).length && !templates.some((y) => y.id === x.id));
    return lost.length ? { ...here, templates: [...templates, ...lost] } : here;
  }

  private write(name: string, p: LibraryPart): void {
    const { schema: _, ...rest } = p as LibraryPart & { schema?: number };
    const root = { version: 1 as const, ...rest };
    const repos = this.d;
    switch (kind(name)) {
      case "folders":
        repos.folders.saveRoot({ ...root, folders: (p as FoldersPart).folders.map((f) => without(f, "template")) });
        break;
      case "terms":
        repos.glossary.saveRoot({ ...without(root, "tags", "ignore"), terms: (p as TermsPart).terms });
        break;
      case "fixes":
        repos.lexicon.saveRoot({ ...root, entries: (p as FixesPart).entries });
        break;
      case "templates": {
        const templates = (p as TemplatesPart).templates.map(({ other, ...x }) => (other ? x : { ...x, other }));
        repos.templates.saveRoot({ ...root, templates });
        break;
      }
      case "voices":
        repos.voices.save({ ...root, model: repos.voices.model, voices: (p as VoicesPart).voices.map((v) => without(v, "title")) });
    }
  }

  private moveMeetings(moved: Map<string, string>): void {
    if (!moved.size) return;
    for (const { dir, meta } of new SessionRepo(this.o.root).list()) {
      const folder = moved.get(meta.folder ?? "");
      if (folder) updateSession(dir, { folder });
    }
  }

  /** Contacts that became another one, or have another name now. */
  private renameInNotes(before: VoicesPart, after: VoicesPart, moved: Map<string, string>): void {
    const to = new Map<string, { id: string; name: string }>();
    for (const v of before.voices) {
      const now = after.voices.find((x) => x.id === (moved.get(v.id) ?? v.id));
      if (now && (now.id !== v.id || now.name !== v.name)) to.set(v.id, now);
    }
    if (to.size) repointContacts(this.o.root, to, this.o.busy);
  }
}

/** Without those of the fields that are empty: the files leave them out. */
function without<T extends object>(o: T, ...fields: string[]): T {
  return Object.fromEntries(Object.entries(o).filter(([k, v]) => !fields.includes(k) || (v as { length: number }).length)) as T;
}
