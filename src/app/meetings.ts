/**
 * Meetings as the app UI sees them: recorder sessions (session.json) joined
 * with their notes (<note>.note.json, or the .md for notes written before the
 * JSON twin existed). Plain Node — no Electron — so it is unit-testable.
 */
import fs from "node:fs";
import path from "node:path";
import {
  activeSummaryIndex,
  parseNoteMarkdown,
  replaceSpeakerName,
  selectSummaryVersion,
  shownTranscript,
  speakerName,
  summaryVersions,
  versionTemplate,
  transcriptIndex,
  updateShown,
} from "../domain/output/markdown.js";
import { NoteRepo } from "../adapters/storage/notes.js";
import type { NoteJson, ProcessingRun, SessionMeta, SessionStatus } from "../core/data.js";
import type { WarnCode } from "../core/recorder.js";
import type { SyncMark } from "../electron/ipc/views.js";
import { mergeText } from "../domain/sync/merge.js";
import { transcriptDiff, type TranscriptDiff } from "../domain/output/diff.js";
import { editSummary, lineIn, lineOver, type SummaryEdit } from "../domain/output/summary-edit.js";
import { listTodos, setTodo } from "../domain/output/todos.js";
import { mostSpoken, sessionLanguage } from "../domain/lang/meeting-language.js";
import { noteLanguage } from "../domain/prompts/language.js";
import { enroll, normalizeName } from "../domain/speaker/voices.js";
import type { VoiceRepo } from "../adapters/storage/voices.js";
import { sessionAudioFile, trackParts } from "../adapters/recorder/join.js";
import { TRACKS } from "../adapters/recorder/session.js";
import {
  hasSession,
  isSessionId,
  readSession,
  readUserNotes,
  SessionRepo,
  updateSession,
  writeUserNotes,
} from "../adapters/storage/sessions.js";
import type { MeetingSpeaker, Track } from "../core/types.js";
import { lang, t } from "../core/i18n/index.js";
import { builtInTemplate, GENERAL_TEMPLATE } from "../domain/prompts/templates.js";

/** Notes are read and edited by path (session.json `note`): no notes folder needed. */
const notes = new NoteRepo();

export interface MeetingItem {
  id: string;
  title: string;
  /** Nobody named it yet, neither the user nor a summary: `title` is only its date and time. */
  untitled: boolean;
  createdAt: string;
  durationSec: number;
  status: SessionStatus;
  /** The meeting's own terms (session.json `terms`), priority order. */
  terms: string[];
  /** Folder id (domain/folders/folders.ts); null = "Chưa phân loại" (also for an id whose folder was deleted). */
  folder: string | null;
  /** Summary template the user chose for this meeting (session.json `template`); null = the folder's, else general. */
  template: string | null;
  /** Template the app suggests (session.json `templateSuggest`, not dismissed); the window shows it while `template` is unset. */
  templateSuggest: { id: string; from: "recurring" | "context" } | null;
  hasNote: boolean;
  error?: string;
  /** Action items of the summary (null without summary or without items). */
  todos: { done: number; total: number } | null;
  /** Name of the computer that has the recording; null = this one (or none has it). */
  recordedOn: string | null;
  localOnly: boolean;
  /** What sync has to say about this meeting; null = nothing. */
  sync: SyncMark | null;
}

/** What sync knows about meetings (sync-engine.ts, sync.ts). */
export interface SyncLook {
  mark: (m: { dir: string; meta: SessionMeta }) => SyncMark | null;
  /** Is that computer still in the account's list? null = not known. */
  hasDevice: (id: string) => boolean | null;
}
const NO_SYNC: SyncLook = { mark: () => null, hasDevice: () => null };

export interface MeetingDetail extends MeetingItem {
  notePath: string | null;
  summary: string | null;
  segments: NoteJson["segments"];
  /** Voices found on multi-speaker tracks; unnamed ones ask the user for a name. */
  speakers: SpeakerView[];
  /** Warnings written into the note (pipeline). */
  noteWarnings: string[];
  /** The sound of the speakers was taken out of the mic before transcribing. */
  echoRemoved: boolean;
  /** Capture warnings recorded during the session. */
  captureWarnings: WarnCode[];
  asrModel: string | null;
  llmModel: string | null;
  /**
   * Versions of the note, one per LLM model and template plus those the user edited, oldest first; `activeSummary` is the one shown in
   * summary/segments/speakers. `ownTranscript` false: recorded before transcripts were kept per
   * version, so the newest transcript is shown with it.
   */
  summaries: {
    llmModel: string | null;
    createdAt: string;
    hasSummary: boolean;
    ownTranscript: boolean;
    /** Template of that run ("general" before templates) and its name then (null: a built-in, named by the app). */
    template: string;
    templateName: string | null;
    /** The user changed its lines. */
    edited: boolean;
  }[];
  activeSummary: number;
  /** Lines of the summary can be edited (not in notes from before note.json). */
  canEdit: boolean;
  /** Recorded tracks that can be played back (me + them, or one mixed track for an imported file); [] = none. */
  audio: PlayTrack[];
  /** "Keep only on this computer" can be chosen here: the recording is here, or its computer is no longer in the list. */
  canKeep: boolean;
  /** Several people talk into the mic: as the user said, else as the voices in these notes show. */
  sharedMic: boolean;
  /** The user's own notes ("Ghi chú của tôi", `notes.md` in the session folder); "" = none. */
  myNotes: string;
  /** Steps of the last time the notes were made (session.json `run`); null = none kept. */
  run: ProcessingRun | null;
  /** The context guessed while recording; null = none guessed or picked. */
  context: { about: string | null; auto: boolean; options: { about: string; score: number }[]; heard: string[] } | null;
}

export type PlayTrack = Track;

export interface SpeakerView {
  id: string;
  /** Name, or "Người mới N" while unnamed. */
  display: string;
  named: boolean;
  /** Named automatically from a saved voice (not by the user in this meeting). */
  auto: boolean;
  similarity: number | null;
  sec: number;
  hasClip: boolean;
}

/** Meeting ids are session ids (adapters/storage/sessions.ts): folder names we generate. */
export const isMeetingId = isSessionId;

export function meetingDir(root: string, id: string): string {
  return new SessionRepo(root).dir(id);
}

export function durationSec(meta: SessionMeta, now = Date.now()): number {
  let ms = 0;
  for (const p of meta.parts) {
    const end = p.endEpochMs ?? (meta.status === "recording" ? now : p.startEpochMs);
    ms += Math.max(0, end - p.startEpochMs);
  }
  return Math.round(ms / 1000);
}

/** Title of a meeting the user has not named (shown only, never saved): in the UI language. */
export function defaultTitle(createdAt: string): string {
  const d = new Date(createdAt);
  const p = (n: number) => String(n).padStart(2, "0");
  const date =
    lang() === "vi" ? `${p(d.getDate())}/${p(d.getMonth() + 1)}` : d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  return t("Meeting {time}, {date}", { time: `${p(d.getHours())}:${p(d.getMinutes())}`, date });
}

const readNoteJson = (note: string | undefined): NoteJson | null =>
  notes.tryRead(note, (e) => console.warn(`note not shown: ${e.message}`));

function todoCount(summary: string | null | undefined): MeetingItem["todos"] {
  const t = summary ? listTodos(summary) : [];
  return t.length ? { done: t.filter((x) => x.done).length, total: t.length } : null;
}

/** The list reads every note's action items: cached by file mtime (note.json can be 100+ KB). */
const todoCache = new Map<string, { mtimeMs: number; todos: MeetingItem["todos"] }>();
function noteTodos(note: string | undefined): MeetingItem["todos"] {
  if (!note) return null;
  const json = notes.jsonPath(note);
  const file = fs.existsSync(json) ? json : note;
  let mtimeMs: number;
  try {
    mtimeMs = fs.statSync(file).mtimeMs;
  } catch {
    return null;
  }
  const hit = todoCache.get(file);
  if (hit && hit.mtimeMs === mtimeMs) return hit.todos;
  const summary = file === json ? readNoteJson(note)?.summary : parseNoteMarkdown(fs.readFileSync(note, "utf8")).summary;
  const todos = todoCount(summary);
  todoCache.set(file, { mtimeMs, todos });
  return todos;
}

function item(
  m: { dir: string; meta: SessionMeta },
  note: { title?: string; summary?: string | null } | null,
  sync: SyncLook,
): MeetingItem {
  const { meta } = m;
  const named = meta.title || meta.autoTitle || note?.title;
  return {
    id: meta.id,
    title: named || defaultTitle(meta.createdAt),
    untitled: !named,
    createdAt: meta.createdAt,
    durationSec: durationSec(meta),
    status: meta.status,
    terms: Array.isArray(meta.terms) ? meta.terms : [],
    folder: meta.folder ?? null,
    template: meta.template ?? null,
    templateSuggest:
      meta.templateSuggest && !meta.templateSuggest.dismissed ? { id: meta.templateSuggest.id, from: meta.templateSuggest.from } : null,
    hasNote: !!meta.note && fs.existsSync(meta.note),
    error: meta.error,
    todos: note ? todoCount(note.summary) : noteTodos(meta.note),
    recordedOn: meta.recordedOn?.name ?? null,
    localOnly: !!meta.localOnly,
    sync: sync.mark(m),
  };
}

/**
 * A note whose recorded path is gone but whose file is in the current notes folder: the notes folder was moved or
 * renamed (paths.outputDir). Points session.json.note at it again; returns how many.
 * Run at app start, before any recording (while recording, session.json belongs to the recorder).
 */
export function relinkNotes(root: string, outputDir: string): number {
  let n = 0;
  for (const { dir, meta } of new SessionRepo(root).list()) {
    if (!meta.note || fs.existsSync(meta.note)) continue;
    const moved = path.join(outputDir, path.basename(meta.note));
    if (path.resolve(moved) === path.resolve(meta.note) || !fs.existsSync(moved)) continue;
    updateSession(dir, { note: moved });
    n++;
  }
  return n;
}

/** Newest first. Self-test sessions are not meetings. */
export function listMeetings(root: string, sync = NO_SYNC): MeetingItem[] {
  return new SessionRepo(root)
    .list()
    .filter((s) => s.meta.title !== "selftest")
    .map((s) => item(s, null, sync));
}

export function getMeeting(root: string, id: string, sync = NO_SYNC): MeetingDetail | null {
  const dir = meetingDir(root, id);
  if (!hasSession(dir)) return null;
  const meta = readSession(dir);
  let note: Pick<NoteJson, "title" | "summary" | "segments" | "warnings"> & Partial<NoteJson> = readNoteJson(meta.note) ?? {
    title: "",
    summary: null,
    segments: [],
    warnings: [],
  };
  const json = note.version ? (note as NoteJson) : null;
  if (!note.segments.length && meta.note && fs.existsSync(meta.note) && !fs.existsSync(notes.jsonPath(meta.note))) {
    note = parseNoteMarkdown(fs.readFileSync(meta.note, "utf8"));
  }
  const clips = meta.note ? shownClipDir(meta.note, json) : null;
  return {
    ...item({ dir, meta }, note, sync),
    notePath: meta.note && fs.existsSync(meta.note) ? meta.note : null,
    summary: note.summary,
    segments: note.segments,
    speakers: (note.speakers ?? []).map((sp) => ({
      id: sp.id,
      display: speakerName(sp),
      named: !!sp.name,
      auto: !!sp.name && sp.label === sp.name,
      similarity: sp.similarity,
      sec: sp.sec,
      hasClip: !!clips && fs.existsSync(path.join(clips, `${sp.id}.wav`)),
    })),
    noteWarnings: note.warnings,
    echoRemoved: note.layers?.echo === "removed",
    captureWarnings: [...new Set(meta.warnings.map((w) => w.code))],
    asrModel: note.asrModel ?? null,
    llmModel: note.llmModel ?? null,
    ...versionInfo(json, note.summary),
    canEdit: !!json && note.summary !== null,
    audio: playTracks(dir, meta),
    canKeep: !!meta.uid && (!meta.recordedOn || sync.hasDevice(meta.recordedOn.id) === false),
    sharedMic: meta.sharedMic ?? note.segments.some((s) => s.track === "me" && !!s.speaker),
    myNotes: readUserNotes(dir),
    run: meta.run ?? null,
    context: contextOf(meta),
  };
}

/** The guessed context of a meeting, for the meeting view; null when nothing was guessed or picked. */
export function contextOf(meta: SessionMeta): MeetingDetail["context"] {
  const options = meta.aboutOptions ?? [];
  const about = meta.about?.trim() || null;
  if (!options.length && !about) return null;
  return { about, auto: !!meta.aboutAuto, options, heard: meta.heardTerms ?? [] };
}

/** Keep the steps of the last run with the meeting (app/queue.ts); a meeting gone meanwhile is skipped. */
export function saveMeetingRun(root: string, id: string, run: ProcessingRun): void {
  if (!hasSession(meetingDir(root, id))) return;
  new SessionRepo(root).update(id, { run });
}

/** Cap on what the app saves (a typed note, not a document store). The summary gets at most USER_NOTES_MAX of it. */
const MY_NOTES_MAX = 200_000;

/**
 * Save the user's notes (atomic: temp file + rename). Empty = remove the file. `was`: the text the edit started from; if the
 * file has another one by now (it came from another computer), both edits are kept. Returns what was saved.
 */
export function writeMyNotes(root: string, id: string, text: string, was?: { text: string; label: string }): string {
  const dir = meetingDir(root, id);
  if (!hasSession(dir)) throw new Error(`no meeting ${id}`);
  const now = was ? readUserNotes(dir) : "";
  const moved = was && now !== was.text.slice(0, MY_NOTES_MAX) && (now || was.text.trim());
  const t = (moved ? mergeText(was.text, text, now, was.label) : text).slice(0, MY_NOTES_MAX);
  writeUserNotes(dir, t);
  // The .md carries the notes too ("## Ghi chú của tôi"). While the note is being made, the CLI renders it
  // again at the end if the notes changed meanwhile.
  const meta = readSession(dir);
  if (meta.note && fs.existsSync(meta.note)) notes.rewriteMarkdown(meta.note, t);
  return t;
}

/** Tracks with audio on disk (cheap: no join here, playbackFile does that on first play). */
function playTracks(dir: string, meta: SessionMeta): PlayTrack[] {
  if (meta.source) return fs.existsSync(path.join(dir, meta.source)) ? ["mixed"] : [];
  return TRACKS.filter((t) => trackParts(dir, t).length > 0);
}

export function isPlayTrack(t: unknown): t is PlayTrack {
  return t === "me" || t === "them" || t === "mixed";
}

/** File to play for one track of a meeting, in meeting time (see sessionAudioFile). */
export function playbackFile(root: string, id: string, track: PlayTrack): string | null {
  const dir = meetingDir(root, id);
  return hasSession(dir) ? sessionAudioFile(dir, track) : null;
}

function versionInfo(json: NoteJson | null, summary: string | null): Pick<MeetingDetail, "summaries" | "activeSummary"> {
  // Notes parsed from an old .md: one version, nothing more known.
  if (!json)
    return {
      summaries: [
        {
          llmModel: null,
          createdAt: "",
          hasSummary: !!summary,
          ownTranscript: true,
          template: GENERAL_TEMPLATE,
          templateName: null,
          edited: false,
        },
      ],
      activeSummary: 0,
    };
  const vs = summaryVersions(json);
  return {
    summaries: vs.map((v) => ({
      llmModel: v.llmModel,
      createdAt: v.createdAt,
      hasSummary: v.summary !== null,
      ownTranscript: !!v.segments,
      template: versionTemplate(v),
      // A built-in is named in the UI language now; a user's template by the name it had.
      templateName: builtInTemplate(versionTemplate(v)) ? null : (v.templateName ?? null),
      edited: !!v.edited,
    })),
    activeSummary: activeSummaryIndex(json),
  };
}

/** Voice samples of the transcript shown (each version's run wrote its own). */
function shownClipDir(notePath: string, json: NoteJson | null): string {
  if (!json) return notes.clipDir(notePath);
  const vs = summaryVersions(json);
  return notes.versionClipDir(notePath, vs[transcriptIndex(vs, activeSummaryIndex(json))]) ?? notes.clipDir(notePath);
}

/**
 * Show version `index` of a meeting (its summary and transcript): note.json, the .md and the title the model gave
 * (session.json autoTitle; a title the user typed still wins) follow the chosen version.
 */
export function selectMeetingSummary(root: string, id: string, index: number): void {
  if (!Number.isInteger(index) || index < 0) throw new Error("bad summary index");
  const dir = meetingDir(root, id);
  const meta = readSession(dir);
  const note = readNoteJson(meta.note);
  if (!meta.note || !note) throw new Error(t("The meeting has no notes yet."));
  const v = selectSummaryVersion(note, index);
  notes.save(meta.note, note, readUserNotes(dir));
  if (v.title) updateSession(dir, { autoTitle: v.title });
}

/**
 * Where the transcript shown differs from the transcript of version `other` (marks on the
 * segments shown). Both versions must have kept their own transcript.
 */
export function compareMeetingTranscript(root: string, id: string, other: number): TranscriptDiff {
  if (!Number.isInteger(other) || other < 0) throw new Error("bad version index");
  const meta = new SessionRepo(root).read(id);
  const note = readNoteJson(meta.note);
  if (!note) throw new Error(t("The meeting has no notes yet."));
  const vs = summaryVersions(note);
  const shown = vs[activeSummaryIndex(note)];
  const o = vs[other];
  if (!o) throw new Error(t("Version not found (did the notes just change?)."));
  if (!shown?.segments || !o.segments)
    throw new Error(t("This version predates per-version transcripts: it has no transcript of its own to compare."));
  return transcriptDiff(note.segments, o.segments);
}

function isSpeakerId(id: unknown): id is string {
  return typeof id === "string" && /^S\d{1,3}$/.test(id);
}

/** WAV sample of one speaker of a meeting, or null. */
export function speakerClipFile(root: string, id: string, speakerId: string): string | null {
  if (!isSpeakerId(speakerId)) return null;
  const meta = new SessionRepo(root).read(id);
  if (!meta.note) return null;
  const f = path.join(shownClipDir(meta.note, readNoteJson(meta.note)), `${speakerId}.wav`);
  return fs.existsSync(f) ? f : null;
}

/** Where a saved voice (Danh bạ) can be heard: a sample file and the meeting it was said in. */
export interface VoiceClip {
  file: string;
  title: string;
  createdAt: string;
}

/**
 * The newest sample of a saved voice: its shown version names a speaker with that voice and kept a sample. The one who
 * speaks longest when a meeting has the voice twice. Null = none left (meetings deleted, samples not kept). Reads notes
 * newest first until one fits, so only on a click.
 */
export function voiceClip(root: string, voiceId: string): VoiceClip | null {
  for (const m of new SessionRepo(root).list()) {
    const { meta } = m;
    const note = readNoteJson(meta.note);
    if (!meta.note || !note) continue;
    const hits = (note.speakers ?? []).filter((sp) => sp.voiceId === voiceId).sort((a, b) => b.sec - a.sec);
    for (const sp of hits) {
      const file = speakerClipFile(root, meta.id, sp.id);
      if (file) return { file, title: item(m, note, NO_SYNC).title, createdAt: meta.createdAt };
    }
  }
  return null;
}

/**
 * The user names a speaker of a meeting: the voice is saved (or merged into the voice of
 * that name) so later meetings recognise it, and this meeting's note — transcript labels,
 * summary text, .md — switches to the name.
 */
export function nameSpeaker(root: string, id: string, speakerId: string, rawName: string, voices: VoiceRepo): void {
  const name = normalizeName(rawName);
  if (!name) throw new Error(t("The name is empty."));
  if (!isSpeakerId(speakerId)) throw new Error("bad speaker id");
  const dir = meetingDir(root, id);
  const meta = readSession(dir);
  if (!meta.note) throw new Error(t("The meeting has no notes yet."));
  const note = notes.read(meta.note);
  const sp = note.speakers?.find((x) => x.id === speakerId);
  if (!sp) throw new Error(t("Speaker not found."));
  const before = speakerName(sp);
  if (sp.centroid.length) {
    const store = voices.loadForWrite();
    const voice = enroll(store, name, sp.centroid, sp.sec);
    voices.save(store);
    sp.name = voice.name;
    sp.voiceId = voice.id;
  } else sp.name = name; // synced without its voice (docs/design/sync.md): nothing to recognise later
  // Only the version shown: other versions are other runs, whose "Người mới N" may be someone else.
  // They recognise the voice when run again.
  updateShown(note, {
    speakers: note.speakers,
    ...(note.summary ? { summary: replaceSpeakerName(note.summary, before, sp.name) } : {}),
  });
  notes.save(meta.note, note, readUserNotes(dir));
}

/**
 * A contact was renamed: every note whose shown version names a speaker with that voice switches to the new
 * name, like naming the speaker there (transcript labels, summary text, .md). `skip`: meetings whose files
 * belong to the recorder or the pipeline right now. Returns how many notes changed.
 */
export function renameContactInNotes(root: string, voiceId: string, name: string, skip: (id: string) => boolean): number {
  return repointContacts(root, new Map([[voiceId, { id: voiceId, name }]]), skip);
}

/** The same for several contacts, which may also have become another contact (sync): voice id → the contact it is now. */
export function repointContacts(root: string, to: Map<string, { id: string; name: string }>, skip: (id: string) => boolean): number {
  let n = 0;
  for (const { dir, meta } of new SessionRepo(root).list()) {
    if (!meta.note || skip(meta.id)) continue;
    const note = readNoteJson(meta.note);
    if (!note) continue;
    const now = (sp: MeetingSpeaker) => (sp.voiceId ? to.get(sp.voiceId) : undefined);
    const hits = (note.speakers ?? []).filter((sp) => now(sp) && (now(sp)!.id !== sp.voiceId || now(sp)!.name !== sp.name));
    let summary = note.summary;
    for (const sp of hits) {
      const before = speakerName(sp);
      const { id, name } = now(sp)!;
      Object.assign(sp, { voiceId: id, name });
      if (summary) summary = replaceSpeakerName(summary, before, name);
    }
    if (hits.length) updateShown(note, { speakers: note.speakers, ...(summary !== note.summary ? { summary } : {}) });
    // The other versions keep the names of their run.
    const others = note.summaries.flatMap((v) => v.speakers ?? []).filter((sp) => now(sp) && now(sp)!.id !== sp.voiceId);
    for (const sp of others) sp.voiceId = now(sp)!.id;
    if (!hits.length && !others.length) continue;
    notes.save(meta.note, note, readUserNotes(dir));
    n++;
  }
  return n;
}

/**
 * Tick (or untick) action item `index` of a meeting's summary: note.json and the .md both change,
 * so the file opened elsewhere (Obsidian, Notion import) shows the same state. Notes from before
 * note.json existed are edited in the .md directly (summary part only, above the transcript).
 */
export function setMeetingTodo(root: string, id: string, index: number, done: boolean, text?: string): void {
  if (!Number.isInteger(index) || index < 0) throw new Error("bad todo index");
  const dir = meetingDir(root, id);
  const meta = readSession(dir);
  if (!meta.note || !fs.existsSync(meta.note)) throw new Error(t("The meeting has no notes yet."));
  const note = readNoteJson(meta.note);
  if (note) {
    if (!note.summary) throw new Error(t("The notes have no summary yet."));
    updateShown(note, { summary: setTodo(note.summary, index, done, text) });
    notes.save(meta.note, note, readUserNotes(dir));
    return;
  }
  const md = fs.readFileSync(meta.note, "utf8");
  const cut = md.indexOf("\n## Transcript");
  const head = cut >= 0 ? md.slice(0, cut) : md;
  fs.writeFileSync(meta.note, setTodo(head, index, done, text) + (cut >= 0 ? md.slice(cut) : ""));
}

/** One line of the summary shown, as it is now, and what the LLM reads about it (app/line-ask.ts). */
export function lineToAsk(root: string, id: string, at: { line: number; was: string }) {
  const dir = meetingDir(root, id);
  const session = readSession(dir);
  const note = readNoteJson(session.note);
  if (!note?.summary) throw new Error(t("The notes have no summary yet."));
  const { segments, speakers } = shownTranscript(note);
  return {
    raw: lineIn(note.summary, at),
    over: lineOver(note.summary, at),
    segments,
    speakers,
    notes: readUserNotes(dir),
    language: mostSpoken(segments, sessionLanguage(session)),
    written: noteLanguage(note.summary),
  };
}

/** What an edit changed, to take it back. */
export interface SummaryUndo {
  before: string;
  after: string;
  /** The version had edits before this one. */
  edited: boolean;
}

/** The user changes one line of the summary shown: note.json and the .md. The version is then theirs: never replaced by a new run. */
export function editMeetingSummary(root: string, id: string, edit: SummaryEdit): SummaryUndo & { to?: string } {
  const dir = meetingDir(root, id);
  const file = readSession(dir).note;
  const note = readNoteJson(file);
  if (!file || !note?.summary) throw new Error(t("The notes have no summary yet."));
  const before = note.summary;
  const r = editSummary(before, edit);
  const edited = !!summaryVersions(note)[activeSummaryIndex(note)]?.edited;
  if (r.summary !== before) {
    updateShown(note, { summary: r.summary, edited: true });
    notes.save(file, note, readUserNotes(dir));
  }
  return { before, after: r.summary, edited, ...(r.to === undefined ? {} : { to: r.to }) };
}

/** Take back the last edit, unless the summary changed since. */
export function undoMeetingSummary(root: string, id: string, u: SummaryUndo): string {
  const dir = meetingDir(root, id);
  const file = readSession(dir).note;
  const note = readNoteJson(file);
  if (!file || !note || note.summary !== u.after) throw new Error(t("The summary has changed since, so this can no longer be undone."));
  updateShown(note, { summary: u.before, edited: u.edited });
  notes.save(file, note, readUserNotes(dir));
  return u.before;
}

export function renameMeeting(root: string, id: string, title: string): void {
  const t = title.trim().slice(0, 200);
  new SessionRepo(root).update(id, { title: t || undefined });
}

/** Move a meeting to a folder (null = "Chưa phân loại"). Not while recording: the recorder owns session.json then. */
export function setMeetingFolder(root: string, id: string, folder: string | null): void {
  new SessionRepo(root).update(id, { folder: folder ?? undefined });
}

/** The user closed the meeting's template suggestion: it stays in session.json as dismissed (never suggested again). */
export function dismissTemplateSuggest(root: string, id: string): void {
  const repo = new SessionRepo(root);
  const s = repo.read(id)?.templateSuggest;
  if (s) repo.update(id, { templateSuggest: { ...s, dismissed: true } });
}

/** The meeting's own summary template (null = none: its folder's, else general). */
export function setMeetingTemplate(root: string, id: string, template: string | null): void {
  new SessionRepo(root).update(id, { template: template ?? undefined });
}

/** Files that belong to a meeting (for moving to the Trash). */
export function meetingFiles(root: string, id: string): string[] {
  const dir = meetingDir(root, id);
  const meta = readSession(dir);
  return [dir, ...(meta.note ? notes.files(meta.note) : [])];
}
