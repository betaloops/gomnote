/**
 * Shapes of the data files (session.json, note.json parts, voices.json, glossary/lexicon, folders.json).
 * Only types and their trivial constructors: the schemas in core/schema/ check files against these.
 */
import type { MeetingLanguage } from "./asr.js";
import type { RecorderTrack, WarnCode } from "./recorder.js";
import type { Doubt, MeetingSpeaker, Track } from "./types.js";

/** Pad/drop counts of one track (session.json `align`; domain/recorder/aligner.ts). */
export interface AlignStats {
  pads: number;
  padSamples: number;
  drops: number;
  dropSamples: number;
}

export function emptyStats(): AlignStats {
  return { pads: 0, padSamples: 0, drops: 0, dropSamples: 0 };
}

/** One suggested term, as session.json `termHints` keeps it. */
export interface TermHint {
  term: string;
  /** Meeting time (s) of the first sentence that has it, and that sentence (cut to ~160 chars). */
  at: number;
  quote: string;
  /** Times it is said (whole words). */
  count: number;
  /**
   * From the suggestions shown while recording (domain/lang/live-terms.ts), used or left unanswered: a new run
   * of the pipeline keeps it (mergeTermHints) instead of rewriting it away.
   */
  live?: boolean;
}

/** One stretch of recording (me.N.opus, them.N.opus). `offsetMs`: domain/recorder/parts.ts. */
export interface RecordingPart {
  n: number;
  startEpochMs: number;
  endEpochMs?: number;
  /** Meeting time it starts at, when that is not the clock's: a break the user took before it is left out. */
  offsetMs?: number;
}

export type SessionStatus = "recording" | "stopped" | "processing" | "done" | "failed";

export interface SessionMeta {
  version: 1;
  app: string;
  /** Folder name in recordings/: the meeting on this machine. Two machines can have the same one. */
  id: string;
  /** UUID for life, the same on every machine (docs/design/data-files.md). Unset only in files older than it, until the next app start. */
  uid?: string;
  createdAt: string;
  status: SessionStatus;
  /** Language the meeting is transcribed in, set when it is created (config asr.language then). Unset = "vi". */
  language?: MeetingLanguage;
  /**
   * The meeting's own terms (tầng 1 + 3), ordered by priority (domain/lang/glossary.ts orderTerms). Filled from term
   * groups (glossary tags) and edited per meeting; later edits of a group do not change it. Unset = the "core"
   * terms (domain/lang/glossary.ts meetingTerms).
   */
  terms?: string[];
  /** App folder (team / department) id, see domain/folders/folders.ts; unset = "Chưa phân loại". */
  folder?: string;
  /** Summary template the user chose for this meeting (domain/prompts/templates.ts); unset = the folder's, else "general". */
  template?: string;
  /**
   * Template the app suggests for this meeting (docs/design/summary-templates.md "Template suggestion"): same weekday and time as
   * earlier meetings that chose one (`recurring`), or the meeting-context guess while recording (`context`). Never
   * applied by itself; `dismissed`: the user closed it, nothing is suggested again for this meeting.
   */
  templateSuggest?: { id: string; from: "recurring" | "context"; dismissed?: boolean };
  title?: string;
  /**
   * The meeting's context sentence ("Cuộc họp review tiến độ dự án khách hàng ABC"): heads the whisper prompt (tầng 1).
   * Guessed from the transcript and the notes while recording (app/live-context.ts), one of `aboutOptions`; CLI `--about` for the lab.
   */
  about?: string;
  /** `about` is the best guess, used without the user (they picked none yet). Unset: the user's pick, or none. */
  aboutAuto?: boolean;
  /** The guessed contexts offered while recording, best first; `about` is one of them (or unset: "none of these"). */
  aboutOptions?: { about: string; score: number }[];
  /**
   * Terms heard in the meeting, most telling first (set with the guessed context, then as terms are added): they open
   * the "Bàn về …" part of the whisper prompt (meeting-context.ts promptTermOrder), the meeting's other terms after.
   */
  heardTerms?: string[];
  /** Title the summary model proposed. Shown only while `title` (the user's) is unset; regenerated with the note. */
  autoTitle?: string;
  /**
   * New glossary terms the model found in this meeting (domain/lang/term-hints.ts), waiting for the user's review
   * (Cài đặt → Thuật ngữ). Accepting or dismissing a term removes it from every meeting. Rewritten by each run.
   */
  termHints?: TermHint[];
  parts: RecordingPart[];
  warnings: { code: WarnCode; part: number; ms: number }[];
  align: Record<RecorderTrack, AlignStats>;
  /** The .md note: absolute here, relative to the session folder on disk (adapters/storage/sessions.ts). */
  note?: string;
  error?: string;
  /** The last time the notes were made (app/queue.ts): its steps, shown in the meeting ("Các bước đã làm"). */
  run?: ProcessingRun;
  /**
   * Imported meeting (cli `import`): file name of the source audio inside the session
   * folder. One mixed track; no me/them opus files.
   */
  source?: string;
  /** Synced from another computer, which has the recording (docs/design/sync.md): none here. Unset = recorded here. */
  recordedOn?: { id: string; name: string };
  /** "Keep only on this computer": never sent to the server. */
  localOnly?: boolean;
  /**
   * Several people talk into this computer's mic: the "me" track is split by voice too. `false` = never. Unset = the
   * pipeline finds out (pipeline/stages/text.ts sharedMic).
   */
  sharedMic?: boolean;
}

/** One step of making notes, as the app showed it (app/stage.ts); `title`/`detail` in the UI language of that run. */
export interface ProcessingStep {
  key: string;
  title: string;
  detail?: string;
  state: "running" | "done" | "failed";
  startedAt: number;
  endedAt?: number;
}

export interface ProcessingRun {
  mode: "normal" | "fresh" | "summary";
  startedAt: number;
  endedAt: number;
  ok: boolean;
  steps: ProcessingStep[];
}

export interface Voice {
  id: string;
  name: string;
  /** Contact's job title ("Trưởng nhóm dự án"), typed by the user; absent = none. */
  title?: string;
  /** L2-normalised mean embedding. */
  centroid: number[];
  /** Seconds of speech behind the centroid (weight when merging). */
  sec: number;
  createdAt: string;
  updatedAt: string;
}

export interface VoiceStore {
  version: 1;
  /** Embedding model id (adapters/models/registry.ts): vectors of different models are not comparable. */
  model: string;
  voices: Voice[];
}

export interface GlossaryTerm {
  term: string;
  tags: string[];
  /** Higher = picked first when the prompt budget is tight. */
  priority: number;
}

/**
 * A tag of the glossary: `name` is what sessions and `--topic` store; `label` is what
 * the app shows ("Dự án A", "Khách hàng A"). Tags used by terms but not listed here exist too,
 * shown by name. "core" terms go into every meeting.
 */
export interface GlossaryTag {
  name: string;
  label?: string;
  /** Tombstone của overlay: tag bị xoá trong app. File seed không sửa được nên phải đánh dấu ở file sau. */
  deleted?: boolean;
}

export interface GlossaryFile {
  version: 1;
  promptTemplate?: string;
  terms: GlossaryTerm[];
  tags?: GlossaryTag[];
}

export interface LexiconEntry {
  term: string;
  variants: string[];
  /** If true, only exact (normalized) matches — for short or risky variants. */
  exact?: boolean;
}

export interface Folder {
  id: string;
  name: string;
  /** Summary template id for the folder's meetings when a meeting has none of its own; unset = "general". */
  template?: string;
}

/**
 * One group of a summary template (docs/design/summary-templates.md). `heading` is the group's fixed heading; with
 * `each`, the group repeats once per person / item / question and `heading` says what each one is named after.
 */
export interface TemplateSection {
  heading: string;
  /** What goes in the group, for the model. */
  guide: string;
  each?: boolean;
}

/**
 * A summary template: which groups the note's sections are and extra rules for this kind of meeting. Built-in ones are
 * code (domain/prompts/templates.ts); the user's own (phase 3) are the same shape. No sections = free groups ("general").
 */
export interface SummaryTemplate {
  id: string;
  name: string;
  /** When to use it (shown in the app; read by the template suggestion). */
  hint: string;
  sections: TemplateSection[];
  /** Rules for this kind of meeting, after the common ones; "" = none. */
  rules: string;
  /** A "Khác" group for what fits no group (structured templates only). */
  other?: boolean;
}

/** Which language layers a run used (tầng 1 prompt, 3 lexicon, 4 refine) and whether it summarized. */
export interface NoteLayers {
  prompt: boolean;
  lexicon: boolean;
  refine: boolean;
  summary: boolean;
  /** The speakers' sound in the mic: there was none, or it was removed before ASR. Absent: not looked at (or it failed). */
  echo?: "none" | "removed";
}

/** Structured twin of the .md note (`<note>.note.json`), read by the app UI. */
export interface NoteJson {
  version: 1;
  title: string;
  date: string;
  durationSec: number;
  asrModel: string;
  llmModel: string | null;
  layers: NoteLayers;
  warnings: string[];
  /** Summary markdown (## sections, bullets, one table), or null without LLM. */
  summary: string | null;
  /** `doubt`: words the ASR engine was unsure of (domain/asr/confidence.ts); absent in older notes. */
  segments: { id: string; track: Track; start: number; end: number; text: string; speaker?: string; doubt?: Doubt[]; wt?: number[] }[];
  /** Absent in notes written before voice identification. */
  speakers?: MeetingSpeaker[];
  /** For re-rendering the .md from this file (absent in older notes). */
  sources?: string[];
  promptTerms?: string[];
  /**
   * Every run of this meeting worth keeping, one per LLM model and summary template ("Tóm tắt lại" with another
   * model or template adds one; with the same ones replaces it): the summary AND the transcript of that run. The
   * top-level fields are copies of the version shown (`activeSummary`), for readers of the file outside the app.
   */
  summaries: SummaryVersion[];
  activeSummary?: number;
}

export type NoteSegment = NoteJson["segments"][number];

export interface SummaryVersion {
  /** Absent in versions recorded before transcripts were kept per version. */
  id?: string;
  llmModel: string | null;
  createdAt: string;
  /** null: that run made no summary (no LLM, or it failed). */
  summary: string | null;
  /** Title the model proposed with this summary (session.json autoTitle follows the version shown). */
  title: string | null;
  /**
   * That run's transcript, speakers, ASR engine, warnings and layers. Absent in versions recorded
   * before transcripts were kept per version: only their summary is known.
   */
  segments?: NoteSegment[];
  speakers?: MeetingSpeaker[];
  asrModel?: string;
  warnings?: string[];
  layers?: NoteLayers;
  /** Folder of that run's voice samples inside <note>.voices ("" = the folder itself, older notes). */
  clips?: string;
  /** The meeting's terms this run used (tầng 1 + 3), as they were then. Absent in older versions. */
  terms?: string[];
  /**
   * Summary template of this run (id) and its name then (a user's template may be renamed or deleted later).
   * Absent = "general" (versions made before templates). A version is one per (LLM model, template), not counting edited ones.
   */
  template?: string;
  templateName?: string;
  /** The user changed its lines (domain/output/summary-edit.ts): "Tóm tắt lại" never replaces it. */
  edited?: boolean;
}
