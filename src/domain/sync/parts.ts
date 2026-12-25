/**
 * A meeting's files ↔ the parts that are sent (docs/design/sync.md "Objects"). Pure. What is written from parts gives the
 * same parts when read again: otherwise two computers would send each other changes forever.
 */
import { APP } from "../../core/app.js";
import { emptyStats, type NoteJson, type SessionMeta, type SummaryVersion } from "../../core/data.js";
import {
  PART_SCHEMA,
  type Contents,
  type InfoPart,
  type SummaryPart,
  type TranscriptPart,
  type VoicePart,
} from "../../core/schema/sync.js";
import type { MeetingSpeaker } from "../../core/types.js";
import { activeSummaryIndex, selectSummaryVersion, summaryVersions } from "../output/markdown.js";
import { byAge } from "./merge.js";

export interface MeetingFiles {
  meta: SessionMeta;
  /** null = no note.json. */
  note: NoteJson | null;
  /** notes.md */
  mine: string;
}

const PART_ID = /^[A-Za-z0-9_.-]{1,80}$/;

/** Ids of a note's versions. Older notes have none: made from `createdAt`, so every computer makes the same. */
export function versionIds(versions: readonly Pick<SummaryVersion, "id" | "createdAt">[]): string[] {
  const used = new Set<string>();
  return versions.map((v) => {
    const own = v.id && PART_ID.test(v.id) ? v.id : (Date.parse(v.createdAt) || 0).toString(36);
    let id = own;
    for (let i = 2; used.has(id); i++) id = `${own}-${i}`;
    used.add(id);
    return id;
  });
}

const seconds = (meta: SessionMeta) =>
  Math.round(meta.parts.reduce((ms, p) => ms + Math.max(0, (p.endEpochMs ?? p.startEpochMs) - p.startEpochMs), 0) / 1000);

/** Without transcripts of versions in `sent`: they never change. */
export function toContents(f: MeetingFiles, o: { computer: { id: string; name: string }; sent?: (version: string) => boolean }): Contents {
  const { meta, note } = f;
  const out: Contents = { mine: { schema: PART_SCHEMA, text: f.mine } };
  const info = {
    schema: PART_SCHEMA,
    title: meta.title ?? null,
    autoTitle: meta.autoTitle ?? null,
    createdAt: meta.createdAt,
    durationSec: seconds(meta),
    language: meta.language ?? null,
    folder: meta.folder ?? null,
    template: meta.template ?? null,
    terms: meta.terms ?? null,
    about: meta.about ?? null,
    aboutAuto: meta.aboutAuto ?? false,
    aboutOptions: meta.aboutOptions ?? null,
    heardTerms: meta.heardTerms ?? null,
    computer: meta.recordedOn ?? o.computer,
  };
  // Without its note file, nothing is said about what is in it: that is not an edit.
  if (!note) return { ...out, info: info as unknown as InfoPart };
  const versions = summaryVersions(note);
  const ids = versionIds(versions);
  const voices: VoicePart["versions"] = {};
  versions.forEach((v, i) => {
    const id = ids[i]!;
    out[`summary/${id}`] = {
      schema: PART_SCHEMA,
      llmModel: v.llmModel,
      createdAt: v.createdAt,
      title: v.title,
      summary: v.summary,
      template: v.template ?? null,
      templateName: v.templateName ?? null,
      ...(v.edited ? { edited: true } : {}),
      speakers: v.speakers?.map(({ centroid: _c, voiceId: _v, similarity: _s, ...rest }) => rest) ?? null,
    };
    if (v.segments && !o.sent?.(id))
      out[`transcript/${id}`] = {
        schema: PART_SCHEMA,
        segments: v.segments as TranscriptPart["segments"],
        asrModel: v.asrModel ?? null,
        layers: (v.layers as TranscriptPart["layers"] | undefined) ?? null,
        terms: v.terms ?? null,
      };
    const known = v.speakers?.filter((s) => s.centroid.length);
    if (known?.length)
      voices[id] = Object.fromEntries(known.map((s) => [s.id, { voiceId: s.voiceId, similarity: s.similarity, centroid: s.centroid }]));
  });
  out.voice = { schema: PART_SCHEMA, versions: voices };
  out.info = {
    ...info,
    noteTitle: note.title,
    noteDate: note.date,
    noteDurationSec: note.durationSec,
    promptTerms: note.promptTerms ?? null,
    versions: versions
      .map((v, i) => ({
        id: ids[i]!,
        createdAt: v.createdAt,
        llmModel: v.llmModel,
        template: v.template ?? null,
        summarized: v.summary !== null,
        transcript: !!v.segments,
        ...(v.edited ? { edited: true } : {}),
      }))
      .sort(byAge),
    active: ids[activeSummaryIndex(note)]!,
  };
  return out;
}

/** Versions `info` lists but this computer could not get: not removed here, only not shown (`Built.skipped`). */
export function withSkipped(ours: Contents, base: InfoPart | undefined, skipped: readonly string[]): Contents {
  if (!skipped.length || !base || !ours.info?.versions) return ours;
  const missing = base.versions.filter((v) => skipped.includes(v.id) && !ours.info!.versions.some((x) => x.id === v.id));
  if (!missing.length) return ours;
  const active = missing.some((v) => v.id === base.active) ? base.active : ours.info.active;
  return { ...ours, info: { ...ours.info, versions: [...ours.info.versions, ...missing].sort(byAge), active } };
}

export interface Built extends MeetingFiles {
  note: NoteJson;
  /** Versions `info` lists whose content is missing: not shown. */
  skipped: string[];
  /** Versions that were here and are no longer listed. */
  dropped: SummaryVersion[];
}

/** null values are fields a file leaves out. */
const some = <T extends object>(o: T) =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && v !== undefined)) as { [K in keyof T]?: NonNullable<T[K]> };

function speakersOf(id: string, s: SummaryPart, voice: VoicePart | undefined, old: MeetingSpeaker[] | undefined): MeetingSpeaker[] | null {
  return (
    s.speakers?.map((p) => {
      const v = voice?.versions[id]?.[p.id];
      const o = old?.find((x) => x.id === p.id);
      return {
        ...o,
        ...p,
        voiceId: v ? v.voiceId : (o?.voiceId ?? null),
        similarity: v ? v.similarity : (o?.similarity ?? null),
        centroid: v?.centroid ?? o?.centroid ?? [],
      };
    }) ?? null
  );
}

/**
 * The files of a meeting from its parts. `here`: what this computer has of it (voice samples, warnings and everything else
 * that is not synced stays); null = a new one, whose folder is `id`. Null when no version is complete.
 */
export function toFiles(c: Contents, here: MeetingFiles | null, o: { id: string; uid: string; device: string }): Built | null {
  const info = c.info;
  if (!info) return null;
  const old = here?.note ? summaryVersions(here.note) : [];
  const oldIds = versionIds(old);
  const skipped: string[] = [];
  const versions: SummaryVersion[] = [];
  const shown: string[] = [];
  for (const e of info.versions) {
    const s = c[`summary/${e.id}`];
    const was = old[oldIds.indexOf(e.id)];
    const t = c[`transcript/${e.id}`];
    if (!s || (e.transcript && !t && !was?.segments)) {
      skipped.push(e.id);
      continue;
    }
    const { template: _t, templateName: _n, edited: _e, ...rest } = was ?? ({} as Partial<SummaryVersion>);
    const speakers = speakersOf(e.id, s, c.voice, was?.speakers);
    shown.push(e.id);
    versions.push({
      ...rest,
      id: e.id,
      llmModel: s.llmModel,
      createdAt: s.createdAt,
      summary: s.summary,
      title: s.title,
      ...(speakers ? { speakers } : {}),
      ...(t && !was?.segments
        ? { segments: t.segments, warnings: [], ...some({ asrModel: t.asrModel, layers: t.layers, terms: t.terms }) }
        : {}),
      ...some({ template: s.template, templateName: s.templateName }),
      ...(s.edited || e.edited ? { edited: true } : {}),
    } as SummaryVersion);
  }
  if (!versions.length) return null;
  const last = versions[versions.length - 1]!;
  const note: NoteJson = {
    ...(here?.note ?? {
      version: 1,
      asrModel: last.asrModel ?? "",
      layers: last.layers ?? { prompt: false, lexicon: false, refine: false, summary: false },
      warnings: [],
      segments: [],
      llmModel: null,
      summary: null,
      // Local paths are never sent; an empty list still lets the .md be written.
      sources: [],
    }),
    title: info.noteTitle,
    date: info.noteDate,
    durationSec: info.noteDurationSec,
    summaries: versions,
  };
  if (info.promptTerms) note.promptTerms = info.promptTerms;
  else delete note.promptTerms;
  const active = shown.indexOf(info.active);
  selectSummaryVersion(note, active < 0 ? versions.length - 1 : active);

  const start = Date.parse(info.createdAt) || 0;
  const meta: SessionMeta = {
    ...(here?.meta ?? {
      version: 1,
      app: APP.id,
      id: o.id,
      uid: o.uid,
      status: "done",
      parts: [],
      warnings: [],
      align: { me: emptyStats(), them: emptyStats() },
      // Its own recording that is gone (only the notes were had back) is not "on another computer".
      ...(info.computer.id === o.device ? {} : { recordedOn: info.computer }),
    }),
    createdAt: info.createdAt,
  };
  // Without the recording, all there is to know about it is how long it was.
  if (!here || meta.recordedOn) meta.parts = [{ n: 0, startEpochMs: start, endEpochMs: start + info.durationSec * 1000 }];
  const fields = {
    title: info.title,
    autoTitle: info.autoTitle,
    language: info.language,
    folder: info.folder,
    template: info.template,
    terms: info.terms,
    about: info.about,
    aboutAuto: info.aboutAuto || null,
    aboutOptions: info.aboutOptions,
    heardTerms: info.heardTerms,
  };
  for (const k of Object.keys(fields) as (keyof typeof fields)[]) delete meta[k];
  Object.assign(meta, some(fields));
  return {
    meta,
    note,
    mine: c.mine?.text ?? here?.mine ?? "",
    skipped,
    dropped: old.filter((_, i) => !info.versions.some((e) => e.id === oldIds[i])),
  };
}

/** Its name in lists. */
export const titleOf = (i: InfoPart): string => i.title || i.autoTitle || i.noteTitle;
