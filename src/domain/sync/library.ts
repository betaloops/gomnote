/**
 * Two computers changed the library: folders, terms, fixes, templates, contacts (docs/design/sync.md "Two computers changed
 * the same part"). Pure. Lists merge entry by entry; an entry removed on one side and changed on the other stays.
 * `base`, `ours`, `theirs` as in merge.ts.
 */
import crypto from "node:crypto";
import type {
  FixEntry,
  FixesPart,
  FolderEntry,
  FoldersPart,
  LibraryPart,
  TemplateEntry,
  TemplatesPart,
  TermEntry,
  TermsPart,
  VoiceEntry,
  VoicesPart,
} from "../../core/schema/sync-library.js";
import { MAX_NAME, sameName } from "../folders/folders.js";
import { TEMPLATE_LIMITS } from "../prompts/templates.js";
import { nameKey } from "../speaker/voices.js";
import { mergeFields, mergeList, pick, same } from "./merge.js";

export interface LibraryMerge {
  merged: LibraryPart;
  /** Folders or contacts that became another one: old id → new id. The meetings here still name the old ones. */
  moved: Map<string, string>;
}

export interface MergeOptions {
  /** This computer's name, for what has to be kept twice. */
  computer: string;
  /** The terms a new installation starts with. */
  starter: readonly { term: string; tags: string[]; priority: number }[];
}

type Keyed<E> = { key: (e: E) => string; both: (base: E | undefined, ours: E, theirs: E) => E };

/** Their order, then what was added here; ours when only we changed something. */
function mergeEntries<E>(base: E[] | undefined, ours: E[], theirs: E[], { key, both }: Keyed<E>): E[] {
  if (base && same(ours, base)) return theirs;
  const index = (l: E[] | undefined) => new Map((l ?? []).map((e) => [key(e), e]));
  const [b, o, t] = [index(base), index(ours), index(theirs)];
  /** Not in the other list: new, or changed since it was removed there. */
  const stays = (k: string, e: E) => !b.has(k) || !same(b.get(k), e);
  // One by one: fields this app does not know are only in theirs.
  if (base && same(theirs, base)) return ours.map((e) => (t.has(key(e)) ? both(b.get(key(e)), e, t.get(key(e))!) : e));
  const out: E[] = [];
  for (const [k, e] of t) {
    const mine = o.get(k);
    if (mine) out.push(same(mine, e) ? e : both(b.get(k), mine, e));
    else if (stays(k, e)) out.push(e);
  }
  for (const [k, e] of o) if (!t.has(k) && stays(k, e)) out.push(e);
  return out;
}

const lower = (s: string) => s.trim().toLowerCase();

// ── folders ──

const FOLDER: Keyed<FolderEntry> = { key: (f) => f.id, both: mergeFields };

/** `known`: folders the other computers know by their id. */
function uniqueFolders(list: FolderEntry[], known: Set<string>, moved: Map<string, string>): FolderEntry[] {
  const out: FolderEntry[] = [];
  for (const f of list) {
    const twin = out.find((x) => sameName(x.name, f.name));
    if (!twin) out.push(f);
    else if (!known.has(f.id)) {
      moved.set(f.id, twin.id);
      out[out.indexOf(twin)] = { ...f, ...twin, template: twin.template || f.template };
    } else {
      // Two folders with meetings on every computer got one name: both stay, told apart.
      const name = (n: number) => `${f.name.slice(0, MAX_NAME - ` (${n})`.length)} (${n})`;
      let n = 2;
      while ([...out, ...list].some((x) => sameName(x.name, name(n)))) n++;
      out.push({ ...f, name: name(n) });
    }
  }
  return out;
}

// ── terms, fixes ──

const TERM: Keyed<TermEntry> = {
  key: (t) => lower(t.term),
  both: (b, o, t) => ({ ...mergeFields(b, o, t), tags: mergeList(b?.tags, o.tags, t.tags) }),
};
const TAG: Keyed<TermsPart["tags"][number]> = { key: (t) => t.name, both: mergeFields };
const WORD: Keyed<string> = { key: lower, both: (b, o, t) => pick(b === undefined ? undefined : { v: b }, o, t) };
const FIX: Keyed<FixEntry> = {
  key: (e) => lower(e.term),
  both: (b, o, t) => ({ ...mergeFields(b, o, t), variants: mergeList(b?.variants, o.variants, t.variants) }),
};

/** Without the starter terms the user never touched and the account does not have: they may have been deleted elsewhere. */
function withoutStarter(ours: TermsPart, theirs: TermsPart, starter: MergeOptions["starter"]): TermsPart {
  const has = new Set(theirs.terms.map(TERM.key));
  const untouched = (x: TermEntry) => starter.some((s) => s.term === x.term && s.priority === x.priority && same(s.tags, x.tags));
  return { ...ours, terms: ours.terms.filter((x) => has.has(TERM.key(x)) || !untouched(x)) };
}

// ── templates ──

/** One template is one text: where both sides wrote something else, theirs stays and ours becomes a template of its own. */
const template = (copies: TemplateEntry[], computer: string): Keyed<TemplateEntry> => ({
  key: (t) => t.id,
  both: (b, o, t) => {
    const differs = (x: TemplateEntry, y: TemplateEntry | undefined, k: string) => !same(x[k], y?.[k]);
    const clash = Object.keys(o).some((k) => differs(o, t, k) && (!b || (differs(o, b, k) && differs(t, b, k))));
    if (!clash) return mergeFields(b, o, t);
    const id = `t${crypto.createHash("sha256").update(JSON.stringify(o)).digest("hex").slice(0, 10)}`;
    const tail = ` (${computer})`.slice(0, TEMPLATE_LIMITS.name / 2);
    copies.push({ ...o, id, name: `${o.name.slice(0, TEMPLATE_LIMITS.name - tail.length)}${tail}` });
    return t;
  },
});

// ── contacts ──

/** The voice made from more speech. */
const longer = (a: VoiceEntry, b: VoiceEntry) => {
  const { centroid, sec, updatedAt } = a.sec > b.sec ? a : b;
  return { centroid, sec, updatedAt };
};
const VOICE: Keyed<VoiceEntry> = {
  key: (v) => v.id,
  both: (b, o, t) => {
    const heard = (x: VoiceEntry, y: VoiceEntry | undefined) => !!y && same(x.centroid, y.centroid) && x.sec === y.sec;
    return { ...mergeFields(b, o, t), ...(heard(o, b) ? longer(t, t) : heard(t, b) ? longer(o, o) : longer(o, t)) };
  },
};

function uniqueContacts(list: VoiceEntry[], moved: Map<string, string>): VoiceEntry[] {
  const out: VoiceEntry[] = [];
  for (const v of list) {
    const i = out.findIndex((x) => nameKey(x.name) === nameKey(v.name));
    if (i < 0) {
      out.push(v);
      continue;
    }
    const twin = out[i]!;
    moved.set(v.id, twin.id);
    out[i] = { ...v, ...twin, title: twin.title || v.title, ...longer(v, twin) };
  }
  return out;
}

// ── all of them ──

/** `base` null = never agreed: nothing of either side is dropped. `theirs` null = the server has nothing yet. */
export function mergeLibrary(
  name: string,
  base: LibraryPart | null,
  ours: LibraryPart,
  theirs: LibraryPart | null,
  opts: MergeOptions,
): LibraryMerge {
  const moved = new Map<string, string>();
  if (!theirs) return { merged: ours, moved };
  const root = <T extends LibraryPart>(o: T) => {
    const [b, t] = [(base ?? undefined) as T | undefined, theirs as T];
    return { b, o, t, all: mergeFields(b, o, t) };
  };
  switch (name.split("/")[0]) {
    case "folders": {
      const { b, o, t, all } = root(ours as FoldersPart);
      const list = mergeEntries(b?.folders, o.folders, t.folders, FOLDER);
      return { merged: { ...all, folders: uniqueFolders(list, new Set(t.folders.map((f) => f.id)), moved) }, moved };
    }
    case "terms": {
      const { b, o, t, all } = root(base ? (ours as TermsPart) : withoutStarter(ours as TermsPart, theirs as TermsPart, opts.starter));
      const merged: TermsPart = {
        ...all,
        terms: mergeEntries(b?.terms, o.terms, t.terms, TERM),
        tags: mergeEntries(b?.tags, o.tags, t.tags, TAG),
        ignore: mergeEntries(b?.ignore, o.ignore, t.ignore, WORD),
      };
      return { merged, moved };
    }
    case "fixes": {
      const { b, o, t, all } = root(ours as FixesPart);
      return { merged: { ...all, entries: mergeEntries(b?.entries, o.entries, t.entries, FIX) }, moved };
    }
    case "templates": {
      const { b, o, t, all } = root(ours as TemplatesPart);
      const copies: TemplateEntry[] = [];
      const list = mergeEntries(b?.templates, o.templates, t.templates, template(copies, opts.computer));
      const added = copies.filter((c) => !list.some((x) => x.id === c.id));
      return { merged: { ...all, templates: [...list, ...added] }, moved };
    }
    case "voices": {
      const { b, o, t, all } = root(ours as VoicesPart);
      return { merged: { ...all, voices: uniqueContacts(mergeEntries(b?.voices, o.voices, t.voices, VOICE), moved) }, moved };
    }
    default:
      throw new Error(`${name}: not a part of the library`);
  }
}

/** As on a new installation: not worth sending, and nothing to ask about. A starter term that is missing was deleted by the user. */
export function isEmptyLibrary(name: string, part: LibraryPart, starter: MergeOptions["starter"]): boolean {
  if (name !== "terms") return !Object.values(part).some((v) => Array.isArray(v) && v.length);
  const p = part as TermsPart;
  const own = withoutStarter(p, { ...p, terms: [] }, starter).terms.length;
  return !own && p.terms.length === starter.length && !p.tags.length && !p.ignore.length;
}
