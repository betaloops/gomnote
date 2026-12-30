import { APP } from "../../core/app.js";
import type { MeetingSpeaker, Segment, Track } from "../../core/types.js";
import { t as tr } from "../../core/i18n/index.js";
import type { NoteJson, NoteLayers, NoteSegment, SummaryVersion } from "../../core/data.js";

export function formatTime(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return [h, m, s % 60].map((n) => String(n).padStart(2, "0")).join(":");
}

function speakerLabel(t: Track): string {
  return t === "me" ? "Tôi" : t === "them" ? "Họ" : "—";
}

type SpeakerRef = Pick<MeetingSpeaker, "id" | "label" | "name">;

/** Name of a meeting speaker: the given name, else the fixed label ("Người mới N", in English notes "Speaker N"). */
export function speakerName(sp: Pick<MeetingSpeaker, "label" | "name">): string {
  return sp.name ?? sp.label;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Replace a speaker's old name in summary text, whole words only ("Người mới 1" ≠ "Người mới 12"). */
export function replaceSpeakerName(text: string, from: string, to: string): string {
  if (!from || from === to) return text;
  return text.replace(new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(from)}(?![\\p{L}\\p{N}])`, "gu"), to);
}

/** Who said a segment: an identified speaker's name, else Tôi / Họ / —. */
export function whoSaid(s: { track: Track; speaker?: string }, speakers?: SpeakerRef[]): string {
  const sp = s.speaker ? speakers?.find((x) => x.id === s.speaker) : undefined;
  return sp ? speakerName(sp) : speakerLabel(s.track);
}

export interface NoteMeta {
  title: string;
  date: Date;
  durationSec: number;
  sources: string[];
  asrModel: string;
  layers: NoteLayers;
  promptTerms: string[];
  llmModel?: string;
  warnings: string[];
  /** Voices identified on multi-speaker tracks (adapters/speaker/diarize.ts). */
  speakers?: MeetingSpeaker[];
  /**
   * "Ghi chú của tôi" (the session's notes.md), as typed, between the summary and the transcript.
   * Not kept in note.json: notes.md is the source, the .md is rendered again when it changes.
   */
  myNotes?: string;
}

/** Heading of the user's notes in the .md (parseNoteMarkdown stops the summary there). */
const MY_NOTES_HEADING = "## Ghi chú của tôi";

export function renderNote(meta: NoteMeta, summary: string | null, segments: Segment[]): string {
  const yaml = [
    "---",
    `title: ${JSON.stringify(meta.title)}`,
    `date: ${meta.date.toISOString()}`,
    `duration: ${formatTime(meta.durationSec)}`,
    `sources: ${JSON.stringify(meta.sources)}`,
    `asr_model: ${meta.asrModel}`,
    `llm_model: ${meta.llmModel ?? "none"}`,
    `layers: { prompt: ${meta.layers.prompt}, lexicon: ${meta.layers.lexicon}, refine: ${meta.layers.refine}, summary: ${meta.layers.summary} }`,
    `prompt_terms: ${JSON.stringify(meta.promptTerms)}`,
    "---",
  ].join("\n");

  const parts = [yaml, "", `# ${meta.title}`, ""];
  if (meta.warnings.length) {
    parts.push(...meta.warnings.map((w) => `> ⚠️ ${w}`), "");
  }
  parts.push(summary ?? "_Chưa có tóm tắt (chạy không có LLM)._", "");
  const mine = meta.myNotes?.trim();
  if (mine) parts.push(MY_NOTES_HEADING, "", mine, "");
  parts.push("## Transcript", "");
  for (const s of segments) {
    const who = s.track === "mixed" && !s.speaker ? "" : `**${whoSaid(s, meta.speakers)}:** `;
    parts.push(`- \`${formatTime(s.start)}\` ${who}${s.text}`);
  }
  parts.push("", `<sub>${APP.name}</sub>`, "");
  return parts.join("\n");
}

type VersionSource = Pick<
  NoteJson,
  "summary" | "llmModel" | "date" | "summaries" | "activeSummary" | "segments" | "speakers" | "asrModel" | "warnings" | "layers"
>;

/**
 * Versions of a note. The newest version without a transcript of its own gets the note's transcript:
 * it is that run's.
 */
export function summaryVersions(j: VersionSource): SummaryVersion[] {
  const own = () => ({
    segments: j.segments,
    speakers: j.speakers ?? [],
    asrModel: j.asrModel,
    warnings: j.warnings,
    layers: j.layers,
    clips: "",
  });
  const last = j.summaries.length - 1;
  return j.summaries.map((v, i) => (i === last && !v.segments ? { ...v, ...own() } : v));
}

/** Index of the version shown (the last one if unset or out of range). */
export function activeSummaryIndex(j: VersionSource): number {
  const n = summaryVersions(j).length;
  const a = j.activeSummary;
  return Number.isInteger(a) && a! >= 0 && a! < n ? a! : n - 1;
}

/** The version whose transcript goes with version `i`: itself, or the newest one that kept its transcript. */
export function transcriptIndex(versions: SummaryVersion[], i: number): number {
  if (versions[i]?.segments) return i;
  for (let k = versions.length - 1; k >= 0; k--) if (versions[k]!.segments) return k;
  return i;
}

/** Template id of a version: versions made before templates are "general". */
export const versionTemplate = (v: Pick<SummaryVersion, "template">): string => v.template || "general";

/**
 * A new run joins the versions and becomes the one shown. It replaces the version of the same
 * model and template ("Tóm tắt lại" with another template keeps the other one), unless the user edited
 * that one: their words are never replaced. A run without summary is kept only while it is the newest (it
 * replaces such a run too).
 */
export function addSummaryVersion(
  versions: SummaryVersion[],
  v: SummaryVersion,
): { summaries: SummaryVersion[]; active: number; dropped: SummaryVersion[] } {
  const same = (x: SummaryVersion) => !x.edited && x.llmModel === v.llmModel && versionTemplate(x) === versionTemplate(v);
  const kept = versions.filter((x) => x.summary !== null && !(v.summary !== null && same(x)));
  return { summaries: [...kept, v], active: kept.length, dropped: versions.filter((x) => !kept.includes(x)) };
}

/**
 * The transcript of the version shown, to summarize again without ASR ("Tóm tắt lại", summary only).
 * `terms` / `clips` belong to the version that holds it; absent in older notes.
 */
export function shownTranscript(j: NoteJson): {
  segments: NoteSegment[];
  speakers: MeetingSpeaker[];
  asrModel: string;
  layers: NoteLayers;
  promptTerms: string[];
  durationSec: number;
  sources: string[];
  terms?: string[];
  clips?: string;
} {
  const versions = summaryVersions(j);
  const t = versions[transcriptIndex(versions, activeSummaryIndex(j))];
  return {
    segments: t?.segments ?? j.segments,
    speakers: t?.speakers ?? j.speakers ?? [],
    asrModel: t?.asrModel ?? j.asrModel,
    layers: t?.layers ?? j.layers,
    promptTerms: j.promptTerms ?? [],
    durationSec: j.durationSec,
    sources: j.sources ?? [],
    ...(t?.terms ? { terms: t.terms } : {}),
    ...(t?.clips !== undefined ? { clips: t.clips } : {}),
  };
}

/** Show version `index`: summary and transcript fields become its copies. Throws if there is no such version. */
export function selectSummaryVersion(j: NoteJson, index: number): SummaryVersion {
  const versions = summaryVersions(j);
  const v = versions[index];
  if (!v) throw new Error(tr("Version not found (did the notes just change?)."));
  const t = versions[transcriptIndex(versions, index)]!;
  j.summaries = versions;
  j.activeSummary = index;
  j.summary = v.summary;
  j.llmModel = v.llmModel;
  j.segments = t.segments ?? j.segments;
  j.speakers = t.speakers ?? [];
  j.asrModel = t.asrModel ?? j.asrModel;
  // Warnings are about a run: a version showing another run's transcript does not take them over.
  j.warnings = t === v ? (v.warnings ?? []) : [];
  j.layers = { ...(t.layers ?? j.layers), summary: v.summary !== null };
  return v;
}

/**
 * Change the version shown (tick an item, edit a line, name a speaker): the top-level copy and the version
 * stay equal. Speakers belong to the version that holds the transcript shown.
 */
export function updateShown(j: NoteJson, patch: { summary?: string | null; edited?: boolean; speakers?: MeetingSpeaker[] }): void {
  const versions = summaryVersions(j);
  const i = activeSummaryIndex(j);
  if (patch.summary !== undefined) {
    versions[i] = { ...versions[i]!, summary: patch.summary };
    j.summary = patch.summary;
  }
  if (patch.edited !== undefined) {
    const { edited: _, ...v } = versions[i]!;
    versions[i] = patch.edited ? { ...v, edited: true } : v;
  }
  if (patch.speakers) {
    const k = transcriptIndex(versions, i);
    versions[k] = { ...versions[k]!, speakers: patch.speakers };
    j.speakers = patch.speakers;
  }
  j.summaries = versions;
  j.activeSummary = i;
}

/** A note with one version: this run. The pipeline then merges it with the versions already there. */
export function noteJson(meta: NoteMeta, summary: string | null, segments: Segment[]): NoteJson {
  const j: Omit<NoteJson, "summaries"> = {
    version: 1,
    title: meta.title,
    date: meta.date.toISOString(),
    durationSec: meta.durationSec,
    asrModel: meta.asrModel,
    llmModel: meta.llmModel ?? null,
    layers: meta.layers,
    warnings: meta.warnings,
    summary,
    segments: segments.map((s) => ({
      id: s.id,
      track: s.track,
      start: s.start,
      end: s.end,
      text: s.text,
      ...(s.speaker ? { speaker: s.speaker } : {}),
      ...(s.doubt?.length ? { doubt: s.doubt } : {}),
      ...(s.wt?.length ? { wt: s.wt } : {}),
    })),
    speakers: meta.speakers ?? [],
    sources: meta.sources,
    promptTerms: meta.promptTerms,
  };
  const version: SummaryVersion = {
    llmModel: j.llmModel,
    createdAt: j.date,
    summary,
    title: null,
    segments: j.segments,
    speakers: j.speakers ?? [],
    asrModel: j.asrModel,
    warnings: j.warnings,
    layers: j.layers,
    clips: "",
  };
  return { ...j, summaries: [version] };
}

/** The .md note again from its JSON twin (after the user names a speaker), with the user's notes if any. */
export function renderNoteFromJson(j: NoteJson, myNotes?: string): string {
  const meta: NoteMeta = {
    title: j.title,
    date: new Date(j.date),
    durationSec: j.durationSec,
    sources: j.sources ?? [],
    asrModel: j.asrModel,
    layers: j.layers,
    promptTerms: j.promptTerms ?? [],
    llmModel: j.llmModel ?? undefined,
    warnings: j.warnings,
    speakers: j.speakers,
    myNotes,
  };
  return renderNote(meta, j.summary, j.segments);
}

const SPEAKER: Record<string, Track> = { Tôi: "me", Họ: "them" };

/** Fallback for notes written before <note>.note.json existed: parse our own .md format. */
export function parseNoteMarkdown(md: string): Pick<NoteJson, "title" | "summary" | "segments" | "warnings"> {
  const body = md.replace(/^---\n[\s\S]*?\n---\n/, "");
  const title = /^# (.+)$/m.exec(body)?.[1] ?? "";
  const tIdx = body.indexOf("\n## Transcript");
  const head0 = tIdx >= 0 ? body.slice(0, tIdx) : body;
  // The user's notes sit between summary and transcript: not part of the summary.
  const nIdx = head0.indexOf(`\n${MY_NOTES_HEADING}\n`);
  const head = nIdx >= 0 ? head0.slice(0, nIdx) : head0;
  const warnings = [...head.matchAll(/^> ⚠️ (.+)$/gm)].map((m) => m[1]!);
  let summary: string | null = head
    .replace(/^# .+$/m, "")
    .replace(/^> ⚠️ .+$/gm, "")
    .trim();
  if (!summary || /^_Chưa có tóm tắt/.test(summary)) summary = null;
  const segments: NoteJson["segments"] = [];
  const re = /^- `(\d\d):(\d\d):(\d\d)` (?:\*\*(Tôi|Họ):\*\* )?(.*)$/gm;
  const tail = tIdx >= 0 ? body.slice(tIdx) : "";
  for (const m of tail.matchAll(re)) {
    const start = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
    segments.push({ id: `md-${segments.length}`, track: m[4] ? SPEAKER[m[4]]! : "mixed", start, end: start, text: m[5]! });
  }
  return { title, summary, segments, warnings };
}
