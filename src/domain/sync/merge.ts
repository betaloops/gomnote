/**
 * Two computers changed the same meeting (docs/design/sync.md "Two computers changed the same part"). Pure.
 *
 * `base`: what both last agreed on; `theirs`: what is on the server; `ours`: what is here. `ours` is sent after the merge,
 * so it is the later one. Without a base (first sync, or the local state was lost) nothing of either side is dropped.
 */
import type { Contents, InfoPart, MinePart, SummaryPart, VersionEntry, VoicePart } from "../../core/schema/sync.js";
import { lcsPairs } from "../output/diff.js";
import { replaceSpeakerName, speakerName } from "../output/markdown.js";
import { listTodos, setTodo } from "../output/todos.js";

/** Same content; key order and missing vs null do not count. */
export function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a == null || b == null) return a == null && b == null;
  if (typeof a !== "object" || typeof b !== "object" || Array.isArray(a) !== Array.isArray(b)) return false;
  const [x, y] = [a as Record<string, unknown>, b as Record<string, unknown>];
  if (Array.isArray(a) && a.length !== (b as unknown[]).length) return false;
  for (const k of new Set([...Object.keys(x), ...Object.keys(y)])) if (!same(x[k], y[k])) return false;
  return true;
}

const empty = (v: unknown) => v == null || v === "" || (Array.isArray(v) && !v.length);

/** One value. `base` undefined = no base: the account's value wins, unless it has none. */
export function pick<T>(base: { v: T } | undefined, ours: T, theirs: T): T {
  if (ours === undefined) return theirs;
  if (theirs === undefined) return ours;
  if (!base) return empty(theirs) ? ours : theirs;
  return same(ours, base.v) ? theirs : ours;
}

/** Field by field. Fields this app does not know are only in `theirs`, and stay. */
export function mergeFields<T extends object>(base: T | undefined, ours: T, theirs: T): T {
  const out = { ...theirs } as Record<string, unknown>;
  for (const [k, v] of Object.entries(ours))
    out[k] = pick(base && { v: (base as Record<string, unknown>)[k] }, v, (theirs as Record<string, unknown>)[k]);
  return out as T;
}

/** A list of words: what either side added is in, what either side removed is out. */
export function mergeList<L extends string[] | null>(base: string[] | null | undefined, ours: L, theirs: L): L {
  if (!ours || !theirs || same(ours, base)) return theirs ?? ours;
  if (same(theirs, base)) return ours;
  const was = new Set(base ?? []);
  const [o, t] = [new Set(ours), new Set(theirs)];
  return [...ours.filter((x) => t.has(x) || !was.has(x)), ...theirs.filter((x) => !o.has(x) && !was.has(x))] as L;
}

export const versionKey = (v: Pick<VersionEntry, "llmModel" | "template">) => JSON.stringify([v.llmModel, v.template ?? "general"]);

/** The order every computer lists versions in. Those without a transcript of their own are the oldest. */
export const byAge = (a: VersionEntry, b: VersionEntry) =>
  Number(a.transcript) - Number(b.transcript) || a.createdAt.localeCompare(b.createdAt) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

function mergeVersions(base: VersionEntry[] | undefined, ours: VersionEntry[], theirs: VersionEntry[]): VersionEntry[] {
  const ids = (l: VersionEntry[] | undefined) => new Set(l?.map((v) => v.id));
  const [b, o, t] = [ids(base), ids(ours), ids(theirs)];
  const added = ours.filter((v) => !b.has(v.id) && !t.has(v.id));
  // Edited here while the other computer replaced it: the edits stay, as a version of their own.
  const saved = ours.filter((v) => v.edited && b.has(v.id) && !t.has(v.id));
  const editedHere = new Set(ours.flatMap((v) => (v.edited ? [v.id] : [])));
  // Summarized again on both, same model and template: the later one replaces the other, as it does on one computer.
  const replaced = (v: VersionEntry) =>
    !!base &&
    !v.edited &&
    !b.has(v.id) &&
    !o.has(v.id) &&
    added.some((x) => versionKey(x) === versionKey(v) && (x.summarized || !v.summarized));
  // In the base and gone on one side: replaced there. Not one the user edited.
  const kept = theirs
    .filter((v) => (o.has(v.id) || !b.has(v.id) || v.edited) && !replaced(v))
    .map((v) => (editedHere.has(v.id) ? { ...v, edited: true } : v));
  const all = [...kept, ...added, ...saved].sort(byAge);
  return all.length ? all : ours;
}

function mergeInfo(base: InfoPart | undefined, ours: InfoPart, theirs: InfoPart): InfoPart {
  const m = mergeFields(base, ours, theirs);
  m.terms = mergeList(base?.terms, ours.terms, theirs.terms);
  if (ours.versions && theirs.versions) m.versions = mergeVersions(base?.versions, ours.versions, theirs.versions);
  if (m.versions && !m.versions.some((v) => v.id === m.active)) m.active = m.versions[m.versions.length - 1]?.id ?? m.active;
  return m;
}

/**
 * The user changed lines of the same version on both computers: line by line, as in "My notes" but without a label (it would
 * be read as part of the summary). The same line changed twice: both are kept. A line's tick: whichever side changed it.
 */
function mergeLines(base: string | null, ours: string, theirs: string): string {
  const untick = (s: string) => s.replace(/^(\s*[-*•]\s+)\[[xX]\]/gm, "$1[ ]");
  const [B, O, T] = [base === null ? null : untick(base), untick(ours), untick(theirs)];
  const text = settle(mergeText(B, O, T, null), B, O, T);
  const ticks = (s: string | null) => new Map((s === null ? [] : listTodos(s)).map((x) => [x.text, x.done]));
  const [b, o, t] = [ticks(base), ticks(ours), ticks(theirs)];
  let out = text;
  for (const { index, text: item } of listTodos(text)) {
    const [mine, other, was] = [o.get(item), t.get(item), b.get(item)];
    const done =
      mine === undefined || other === undefined ? (mine ?? other) : was === undefined ? mine || other : mine === was ? other : mine;
    if (done) out = setTodo(out, index, true);
  }
  return out;
}

/**
 * A moved line is a removal and an addition to the merge, so it can come out twice, or bring back the old words of a neighbour
 * the other side changed. Each list line stays as often as both sides together left it; the first one stays.
 */
function settle(text: string, base: string | null, ours: string, theirs: string): string {
  const count = (s: string) => {
    const n = new Map<string, number>();
    for (const l of s.split("\n")) n.set(l, (n.get(l) ?? 0) + 1);
    return (l: string) => n.get(l) ?? 0;
  };
  const [b, o, t] = [count(base ?? ""), count(ours), count(theirs)];
  const seen = new Map<string, number>();
  const kept = text.split("\n").filter((l) => {
    if (!/^\s*[-*•]\s/.test(l)) return true;
    const n = (seen.get(l) ?? 0) + 1;
    seen.set(l, n);
    return n <= (b(l) ? o(l) + t(l) - b(l) : Math.max(o(l), t(l)));
  });
  return kept.join("\n");
}

/** Ticks and speaker names one by one; lines only when the user edited them. */
function mergeSummary(base: SummaryPart | undefined, ours: SummaryPart, theirs: SummaryPart): SummaryPart {
  const find = (p: SummaryPart | undefined, id: string) => p?.speakers?.find((s) => s.id === id);
  let text = theirs.summary;
  // The same names in all three, so that a renamed speaker is not taken for an edited line.
  let mineText = ours.summary;
  let baseText = base?.summary ?? null;
  const untouched = !!base && same(theirs, base);
  const edited = ours.edited || theirs.edited ? { edited: true } : {};
  const speakers =
    theirs.speakers?.map((t) => {
      const o = find(ours, t.id);
      if (!o) return t;
      const b = base && { v: find(base, t.id)?.name ?? null };
      const name = pick(b, o.name, t.name);
      const now = speakerName({ ...t, name });
      if (text !== null) text = replaceSpeakerName(text, speakerName(t), now);
      if (mineText !== null) mineText = replaceSpeakerName(mineText, speakerName(o), now);
      const was = find(base, t.id);
      if (baseText !== null && was) baseText = replaceSpeakerName(baseText, speakerName(was), now);
      return { ...t, name };
    }) ?? ours.speakers;
  if (untouched) return { ...theirs, ...edited, summary: ours.summary, speakers };
  if (text === null || mineText === null) return { ...theirs, ...edited, summary: text ?? ours.summary, speakers };
  if (ours.edited || theirs.edited) return { ...theirs, ...edited, summary: mergeLines(baseText, mineText, text), speakers };
  const [o, t, b] = [listTodos(mineText), listTodos(text), base?.summary ? listTodos(base.summary) : undefined];
  if (o.length === t.length) {
    for (const { index, done } of t) {
      const mine = o[index]!.done;
      const want = b ? (mine === b[index]?.done ? done : mine) : mine || done;
      if (want !== done) text = setTodo(text, index, want);
    }
  }
  return { ...theirs, summary: text, speakers };
}

function mergeVoice(base: VoicePart | undefined, ours: VoicePart, theirs: VoicePart): VoicePart {
  const versions = { ...theirs.versions };
  for (const [v, speakers] of Object.entries(ours.versions)) {
    const out = { ...versions[v] };
    for (const [s, voice] of Object.entries(speakers)) {
      const b = base && { v: base.versions[v]?.[s]?.voiceId ?? null };
      out[s] = out[s] ? { ...out[s], voiceId: pick(b, voice.voiceId, out[s].voiceId) } : voice;
    }
    versions[v] = out;
  }
  return { ...theirs, versions };
}

const blank = (l: string[]) => l.every((x) => !x.trim());

/** Lines both have once, all others kept; where both have others in one place, `label` marks where ours start. */
function union(ours: string[], theirs: string[], label: string | null): string[] {
  const out: string[] = [];
  let [oi, ti] = [0, 0];
  const common = lcsPairs(ours, theirs).filter(([i]) => ours[i]!.trim());
  for (const [i, j] of [...common, [ours.length, theirs.length] as [number, number]]) {
    const [o, t] = [ours.slice(oi, i), theirs.slice(ti, j)];
    if (blank(o)) out.push(...t);
    else if (blank(t)) out.push(...o);
    else out.push(...t, ...(label === null ? [] : [label]), ...o);
    if (i < ours.length) out.push(ours[i]!);
    [oi, ti] = [i + 1, j + 1];
  }
  return out;
}

/** The same lines changed on both sides. An edit wins over a removal. */
function bothTexts(base: string[], ours: string[], theirs: string[], label: string | null): string[] {
  // Neighbouring lines, one changed here and the next one there.
  if (base.length === ours.length && base.length === theirs.length && base.every((x, i) => ours[i] === x || theirs[i] === x))
    return base.map((x, i) => (ours[i] === x ? theirs[i]! : ours[i]!));
  return union(ours, theirs, label);
}

/** Written above what `computer` had where both changed the same place. */
export const conflictLabel = (computer: string, at = new Date()): string => `— ${computer}, ${at.toLocaleString("sv-SE").slice(0, 16)} —`;

/** "My notes", line by line. Without a base: lines both have once, all others kept. `label` null: nothing marks a conflict. */
export function mergeText(base: string | null, ours: string, theirs: string, label: string | null): string {
  if (ours === theirs) return ours;
  if (base !== null && ours === base) return theirs;
  if (base !== null && theirs === base) return ours;
  // Emptied on one side, written on the other: the text.
  if (!ours.trim()) return theirs;
  if (!theirs.trim()) return ours;
  const [o, t] = [ours.split("\n"), theirs.split("\n")];
  if (base === null) return union(o, t, null).join("\n");
  const b = base.split("\n");
  const out: string[] = [];
  /** Lines all three have, and what is between them. */
  const inTheirs = new Map(lcsPairs(b, t));
  const anchors = lcsPairs(b, o).flatMap(([i, j]) => (inTheirs.has(i) ? [[i, j, inTheirs.get(i)!] as const] : []));
  let [bi, oi, ti] = [0, 0, 0];
  for (const [x, y, z] of [...anchors, [b.length, o.length, t.length] as const]) {
    const [B, O, T] = [b.slice(bi, x), o.slice(oi, y), t.slice(ti, z)];
    if (same(O, T) || same(T, B)) out.push(...O);
    else if (same(O, B)) out.push(...T);
    else out.push(...bothTexts(B, O, T, label));
    if (y < o.length) out.push(o[y]!);
    [bi, oi, ti] = [x + 1, y + 1, z + 1];
  }
  return out.join("\n");
}

function mergePart(name: string, base: unknown, ours: unknown, theirs: unknown, label: string): unknown {
  if (theirs === undefined || same(ours, theirs)) return ours === undefined ? theirs : { ...(theirs as object), ...(ours as object) };
  if (ours === undefined) return theirs;
  switch (name.split("/")[0]) {
    case "info":
      return mergeInfo(base as InfoPart | undefined, ours as InfoPart, theirs as InfoPart);
    case "mine": {
      const text = mergeText((base as MinePart | undefined)?.text ?? null, (ours as MinePart).text, (theirs as MinePart).text, label);
      return { ...(theirs as MinePart), text };
    }
    case "voice":
      return mergeVoice(base as VoicePart | undefined, ours as VoicePart, theirs as VoicePart);
    case "summary":
      return mergeSummary(base as SummaryPart | undefined, ours as SummaryPart, theirs as SummaryPart);
    default:
      return theirs; // a transcript never changes
  }
}

/**
 * All parts of a meeting. `theirs` may hold only some of them; `label` heads our text where both changed the same lines of
 * "My notes". Parts of versions that are no longer listed are left out.
 */
export function mergeMeeting(base: Contents | null, ours: Contents, theirs: Contents, label: string): Contents {
  const out: Record<string, unknown> = {};
  for (const name of new Set([...Object.keys(ours), ...Object.keys(theirs)])) {
    const k = name as keyof Contents;
    const v = mergePart(name, base?.[k], ours[k], theirs[k], label);
    if (v !== undefined) out[name] = v;
  }
  const listed = new Set((out.info as InfoPart | undefined)?.versions?.map((v) => v.id));
  // Not those it never listed: `info` is sent last, so their voices can be here before it.
  const gone = [base, theirs].flatMap((c) => c?.info?.versions?.map((v) => v.id) ?? []).filter((id) => !listed.has(id));
  if (gone.length && out.voice) {
    const v = out.voice as VoicePart;
    out.voice = { ...v, versions: Object.fromEntries(Object.entries(v.versions).filter(([id]) => !gone.includes(id))) };
  }
  for (const name of Object.keys(out)) {
    const version = name.split("/")[1];
    if (version && (out.info as InfoPart | undefined)?.versions && !listed.has(version)) delete out[name];
  }
  return out as Contents;
}
