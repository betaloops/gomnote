/**
 * Use cases on meetings, with the rules that depend on what the app is doing: the meeting being recorded
 * (its session.json belongs to the recorder) or processed, the processing queue, the window to refresh.
 * Reading and editing the files themselves is ./meetings.ts. No Electron: electron/main/ipc-handlers.ts asks
 * the user (dialogs) and calls these.
 */
import fs from "node:fs";
import path from "node:path";
import type { SummaryTemplate } from "../core/data.js";
import { t } from "../core/i18n/index.js";
import type { TranscriptDiff } from "../domain/output/diff.js";
import type { SummaryEdit } from "../domain/output/summary-edit.js";
import { defaultPdfTemplate, pdfDoc, pdfEmpty, pdfHtml, pdfLine, type PdfParts, type PdfTemplate } from "../domain/output/pdf.js";
import { deleteFolder, setFolderTemplate } from "../domain/folders/folders.js";
import { conflictLabel } from "../domain/sync/merge.js";
import { clearTemplate, fittingTemplates } from "../domain/summarize/template-match.js";
import { GENERAL_TEMPLATE } from "../domain/prompts/templates.js";
import { knownTemplate, meetingTemplate } from "./templates.js";
import { deleteVoice, editVoice } from "../domain/speaker/voices.js";
import { hasSession, readSession, SessionRepo, updateSession } from "../adapters/storage/sessions.js";
import type { VoiceRepo } from "../adapters/storage/voices.js";
import type { AiSettingsService } from "./ai-settings.js";
import type { CliRunner } from "./cli-runner.js";
import type { FolderService } from "./folders.js";
import {
  compareMeetingTranscript,
  renameContactInNotes,
  getMeeting,
  listMeetings,
  meetingFiles,
  nameSpeaker,
  renameMeeting,
  selectMeetingSummary,
  setMeetingFolder,
  setMeetingTemplate,
  dismissTemplateSuggest,
  editMeetingSummary,
  setMeetingTodo,
  undoMeetingSummary,
  type SummaryUndo,
  speakerClipFile,
  voiceClip,
  writeMyNotes,
  type MeetingDetail,
  type MeetingItem,
  type SyncLook,
} from "./meetings.js";
import { NOTES_MS, type SyncEngine } from "./sync-engine.js";
import type { ProcessingQueue, RunMode } from "./queue.js";
import type { RecordingController } from "./recording.js";
import type { Store } from "./store.js";

export interface MeetingServiceDeps {
  root: () => string;
  store: Store;
  recording: Pick<RecordingController, "session"> & Partial<Pick<RecordingController, "start">>;
  /** The transcript made while recording (app/live-transcript.ts), shown until there are notes. */
  liveTranscript?: (dir: string) => MeetingDetail["segments"];
  queue: Pick<ProcessingQueue, "enqueue" | "remove">;
  folders: Pick<FolderService, "has" | "list" | "edit">;
  ai: Pick<AiSettingsService, "llmInfo">;
  cli: Pick<CliRunner, "job">;
  voices: () => VoiceRepo;
  /** The user's own summary templates (none when left out). */
  templates?: () => readonly SummaryTemplate[];
  /** The meeting list or a meeting changed on disk: the window reloads it. */
  changed: () => void;
  /** Sync between the user's computers; left out = this build has none. */
  sync?: MeetingSync | null;
  computerName?: string;
}

/** What meetings need of sync (sync-engine.ts, sync.ts). */
export interface MeetingSync
  extends SyncLook,
    Pick<SyncEngine, "edited" | "isSynced" | "wasSynced" | "deleting" | "deletedHere" | "syncAgain"> {}

export type Outcome = { ok: true } | { ok: false; error: string };

/** A saved voice as the app shows it. */
export interface VoiceInfo {
  id: string;
  name: string;
  /** Job title; "" = none. */
  title: string;
  sec: number;
  updatedAt: string;
}

/** What "Tóm tắt lại" / "Tạo lại ghi chú" will do, for the question asked first (null: no note yet, nothing to ask). */
export interface ReprocessPlan {
  title: string;
  /** LLM label (`local:<model>` for this computer), or null when no model is available (then `reason`). */
  model: string | null;
  reason: string;
  /** A summary by the same model and template exists and will be replaced. */
  replaces: boolean;
  /** Template id the notes will be made with. */
  template: string;
}

export interface ExportPlan {
  dir: string;
  /** File name without extension, safe for macOS. */
  name: string;
  ext: string;
  /** Imported meeting: its source file is copied as it is. */
  imported: boolean;
}

/** A PDF ready to print (electron/main/pdf.ts). */
export interface PdfPage {
  /** File name without extension. */
  name: string;
  html: string;
  header: string;
  footer: string;
  template: PdfTemplate;
}

/** The title as a file name, safe for macOS and Windows; `id` when nothing is left of it. */
const fileName = (title: string, id: string) =>
  title
    .replace(/[/\\:*?"<>|\u0000-\u001f]+/g, "-")
    .replace(/^[\s.]+|[\s.]+$/g, "")
    .slice(0, 120) || id;

const attempt = (f: () => void): Outcome => {
  try {
    f();
    return { ok: true };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
};

export class MeetingService {
  constructor(private readonly d: MeetingServiceDeps) {}

  /** The last edit of a summary line, for "Undo". */
  private undo: (SummaryUndo & { id: string }) | null = null;

  private get sessions(): SessionRepo {
    return new SessionRepo(this.d.root());
  }

  private get state() {
    return this.d.store.state;
  }

  private isRecording(id: string): boolean {
    return this.state.recording?.id === id;
  }

  /** Its next step was chosen (or it is gone): the tray no longer offers it. */
  private forgetStopped(id: string): void {
    if (this.state.stopped === id) this.state.stopped = null;
  }

  private isProcessing(id: string): boolean {
    return this.state.processing?.id === id;
  }

  list(): MeetingItem[] {
    return listMeetings(this.d.root(), this.d.sync ?? undefined);
  }

  get(id: string): MeetingDetail | null {
    return getMeeting(this.d.root(), id, this.d.sync ?? undefined);
  }

  /** The same for the window, with the templates that fit what was said, and what a stopped meeting can still do. */
  view(id: string): (MeetingDetail & { fitting: string[]; autoTemplate: string | null; canContinue: boolean }) | null {
    const m = this.get(id);
    if (!m) return null;
    const canContinue = this.canContinue(m);
    this.addLiveTranscript(m);
    const folder = this.d.folders.list.find((f) => f.id === m.folder)?.template;
    const look = { ...m, folder, suggested: m.templateSuggest?.id };
    return {
      ...m,
      fitting: this.isRecording(id) ? [] : fittingTemplates(look, this.own()),
      autoTemplate: this.autoTemplate(m),
      canContinue,
    };
  }

  /** Before the notes are made: what was transcribed while recording. */
  private addLiveTranscript(m: MeetingDetail): void {
    if (!m.notePath && !m.segments.length && !this.isRecording(m.id)) m.segments = this.d.liveTranscript?.(this.sessions.dir(m.id)) ?? [];
  }

  /**
   * The template of the first notes when neither the meeting nor its folder has one: the kind of meeting it clearly is by
   * what was said. Not stored as the meeting's choice: later suggestions learn from those (template-suggest.ts).
   */
  private autoTemplate(m: MeetingDetail): string | null {
    if (m.notePath || this.isRecording(m.id) || this.chosenTemplate(m) !== null) return null;
    return clearTemplate(m);
  }

  /** The meeting's own template, else its folder's; null = nobody chose one. */
  private chosenTemplate(m: MeetingDetail): string | null {
    const folder = this.d.folders.list.find((f) => f.id === m.folder)?.template;
    return [m.template, folder].find((x) => x && knownTemplate(x, this.own())) ?? null;
  }

  /** Template id the queue makes the notes with (`run --template`). */
  runTemplate(id: string): string {
    const m = this.get(id);
    if (!m) return GENERAL_TEMPLATE;
    this.addLiveTranscript(m);
    return this.chosenTemplate(m) ?? this.autoTemplate(m) ?? GENERAL_TEMPLATE;
  }

  /** Recorded here, stopped, and nothing made of it yet. Once there are notes the recording is final. */
  private canContinue(m: MeetingDetail): boolean {
    const busy = this.isProcessing(m.id) || this.state.queue.includes(m.id) || this.isRecording(m.id);
    return m.status === "stopped" && !m.notePath && !busy && !m.recordedOn && m.audio.includes("me");
  }

  /** "Ghi tiếp": record on into a stopped meeting. */
  async continueRecording(id: string): Promise<{ ok: boolean; id?: string; error?: string }> {
    const m = this.get(id);
    if (!m || !this.d.recording.start || !this.canContinue(m)) return { ok: false, error: t("This meeting can no longer be continued.") };
    return this.d.recording.start({ resumeDir: this.sessions.dir(id) });
  }

  /**
   * The first notes of a meeting: the transcript made while recording is used, only what it lacks is transcribed. After a
   * failure from scratch, as that transcript may be the cause.
   */
  firstNotes(id: string): boolean {
    return this.reprocess(id, this.get(id)?.status === "failed" ? "fresh" : "normal");
  }

  // ── notes ──

  /** Null when the meeting has no note yet (the first run asks nothing) or is being recorded. */
  /** `template`: the one the user picked for this run; unset = the meeting's now (its own, else its folder's). */
  reprocessPlan(id: string, template?: string): ReprocessPlan | null {
    const m = this.get(id);
    if (!m?.notePath) return null;
    const llm = this.d.ai.llmInfo();
    const model = llm.kind === "none" ? null : llm.label;
    const tpl =
      template ?? meetingTemplate({ template: m.template ?? undefined, folder: m.folder ?? undefined }, this.d.folders.list, this.own()).id;
    const replaces = !!model && m.summaries.some((v) => v.hasSummary && v.llmModel === model && v.template === tpl);
    return { title: m.title, model, reason: llm.label, replaces, template: tpl };
  }

  /**
   * Make the notes again. `fresh` ("Tạo lại ghi chú"): from the recording, ASR included. `summary` ("Tóm tắt lại"):
   * only the summary, from the transcript of the version shown (needs a note). False while it is being recorded.
   */
  reprocess(id: string, mode: RunMode = "fresh"): boolean {
    if (this.isRecording(id)) return false;
    const m = this.get(id);
    if (mode === "summary" && !m?.notePath) return false;
    if (mode !== "summary" && m?.recordedOn && !m.audio.length) return false; // the recording is on another computer
    this.sessions.update(id, { status: "stopped", error: undefined });
    this.forgetStopped(id);
    this.d.queue.enqueue(id, { mode });
    this.d.changed();
    return true;
  }

  rename(id: string, title: string): void {
    const text = title.trim().slice(0, 200);
    const rec = this.d.recording.session;
    if (rec && this.isRecording(id)) rec.setTitle(text || undefined);
    else renameMeeting(this.d.root(), id, text);
    this.d.changed();
  }

  /**
   * "Ghi chú của tôi", saved as the user types; `was` = the text before. Returns what was saved: more than `text` when another
   * computer's edit came in between. No refresh: it would re-render the editor under the caret.
   */
  saveMyNotes(id: string, text: string, was: string): string {
    const saved = writeMyNotes(this.d.root(), id, text, { text: was, label: conflictLabel(this.d.computerName ?? "") });
    this.d.sync?.edited(NOTES_MS);
    return saved;
  }

  nameSpeaker(id: string, speakerId: string, name: string): Outcome {
    if (this.isProcessing(id)) return { ok: false, error: t("The meeting is being processed.") };
    const r = attempt(() => nameSpeaker(this.d.root(), id, speakerId, name, this.d.voices()));
    if (r.ok) this.d.changed();
    return r;
  }

  /** Allowed while the meeting is being (re)processed: the pipeline carries ticks over when it writes. */
  setTodo(id: string, index: number, done: boolean, text?: string): Outcome {
    const r = attempt(() => setMeetingTodo(this.d.root(), id, index, done, text));
    if (r.ok) this.d.sync?.edited();
    return r;
  }

  /**
   * One line of the summary changed by the user; returns the summary as saved. Allowed while the meeting is being
   * (re)processed: the pipeline reads the versions when it writes, and keeps an edited one.
   */
  editSummary(id: string, edit: SummaryEdit): Outcome & { summary?: string; to?: string } {
    try {
      const { to, ...undo } = editMeetingSummary(this.d.root(), id, edit);
      this.undo = { id, ...undo };
      this.d.sync?.edited();
      return { ok: true, summary: undo.after, ...(to === undefined ? {} : { to }) };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  }

  /** Take back the last `editSummary` of this meeting. */
  undoSummary(id: string): Outcome & { summary?: string } {
    const u = this.undo;
    this.undo = null;
    if (u?.id !== id) return { ok: false, error: t("Nothing to undo.") };
    try {
      const summary = undoMeetingSummary(this.d.root(), id, u);
      this.d.sync?.edited();
      return { ok: true, summary };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  }

  /** Which summary version to show (one per LLM model). */
  selectSummary(id: string, index: number): Outcome {
    const r = attempt(() => selectMeetingSummary(this.d.root(), id, index));
    if (r.ok) this.d.changed();
    return r;
  }

  compare(id: string, other: number): { ok: true; diff: TranscriptDiff } | { ok: false; error: string } {
    try {
      return { ok: true, diff: compareMeetingTranscript(this.d.root(), id, other) };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  }

  // ── audio ──

  /** A speaker's voice sample. Null while recording: playback would be captured by loopback (quy tắc #2). */
  speakerClip(id: string, speakerId: string): Uint8Array<ArrayBuffer> | null {
    if (this.state.recording) return null;
    const f = speakerClipFile(this.d.root(), id, speakerId);
    return f ? new Uint8Array(fs.readFileSync(f)) : null;
  }

  /** Danh bạ: the newest sample of a saved voice and its meeting. Null when none is left, and while recording (quy tắc #2). */
  contactClip(voiceId: string): { bytes: Uint8Array<ArrayBuffer>; title: string; createdAt: string } | null {
    if (this.state.recording) return null;
    const c = voiceClip(this.d.root(), voiceId);
    return c ? { bytes: new Uint8Array(fs.readFileSync(c.file)), title: c.title, createdAt: c.createdAt } : null;
  }

  /** What exporting the recording would write, or why it cannot. */
  exportPlan(id: string): { ok: true; plan: ExportPlan } | { ok: false; error: string } {
    if (this.isRecording(id)) return { ok: false, error: t("The meeting is being recorded.") };
    const m = this.get(id);
    if (!m?.audio.length) return { ok: false, error: t("This meeting has no recording.") };
    const dir = this.sessions.dir(id);
    const source = readSession(dir).source;
    return {
      ok: true,
      plan: { dir, name: fileName(m.title, id), ext: source ? path.extname(source).slice(1).toLowerCase() : "m4a", imported: !!source },
    };
  }

  /** The full recording as one file (me + them mixed to .m4a; imported: the source file). ~10s an hour, in the CLI. */
  async exportAudio(plan: ExportPlan, out: string): Promise<{ ok: true; path: string } | { ok: false; error: string }> {
    const res = await this.d.cli.job(["export-audio", "--session", plan.dir, "-o", out], path.join(plan.dir, "pipeline.log"));
    if (res.code !== 0)
      return { ok: false, error: t("Could not export: {error}", { error: res.lastLine || t("error code {code}", { code: res.code }) }) };
    return { ok: true, path: out };
  }

  // ── PDF ──

  /** The meeting as a page to print: the version shown, only the parts chosen. */
  pdfPage(id: string, parts: PdfParts): { ok: true; page: PdfPage } | { ok: false; error: string } {
    const m = this.get(id);
    if (!m) return { ok: false, error: t("There is nothing to export in this meeting.") };
    const speakers = m.speakers.map((s) => ({ id: s.id, label: s.display, name: s.named ? s.display : null }));
    const doc = pdfDoc({ ...m, speakers }, parts, this.state.profileName);
    if (pdfEmpty(doc)) return { ok: false, error: t("There is nothing to export in this meeting.") };
    const template = defaultPdfTemplate();
    return {
      ok: true,
      page: {
        name: fileName(m.title, id),
        html: pdfHtml(doc, template),
        header: pdfLine(template.header, doc, template),
        footer: pdfLine(template.footer, doc, template),
        template,
      },
    };
  }

  // ── trash ──

  /** Not while it is recorded or processed. */
  canTrash(id: string): boolean {
    return !this.isRecording(id) && !this.isProcessing(id);
  }

  /** Files that make up the meeting (session folder, note files). */
  files(id: string): string[] {
    return meetingFiles(this.d.root(), id);
  }

  /** Its files to the Trash; synced, it is deleted on the user's other computers too. */
  async trash(id: string, move: (file: string) => Promise<void>): Promise<void> {
    const dir = this.sessions.dir(id);
    const { uid } = readSession(dir);
    if (uid) this.d.sync?.deleting(uid);
    try {
      for (const f of this.files(id)) await move(f);
    } finally {
      if (uid) this.d.sync?.deletedHere(uid, !hasSession(dir));
      if (!hasSession(dir)) {
        this.d.queue.remove(id);
        this.forgetStopped(id);
      }
      this.d.changed();
    }
  }

  // ── sync ──

  /** The server has it: deleting it, or keeping it only here, takes it from the other computers. */
  isSynced(id: string): boolean {
    return !!this.d.sync?.isSynced(readSession(this.sessions.dir(id)).uid);
  }

  /** The server had it when sync was turned off here: keeping it only here takes effect when it is turned on again. */
  wasSynced(id: string): boolean {
    return !!this.d.sync?.wasSynced(readSession(this.sessions.dir(id)).uid);
  }

  /** "Keep only on this computer" / "Sync this meeting" (also for one that is left out for another reason). */
  async setLocalOnly(id: string, on: boolean): Promise<Outcome> {
    if (on && !this.get(id)?.canKeep) return { ok: false, error: t("Only the computer that has the recording can do this.") };
    const dir = this.sessions.dir(id);
    const { uid, localOnly } = readSession(dir);
    if (!!localOnly !== on) {
      const rec = this.d.recording.session;
      if (rec && this.isRecording(id)) rec.setLocalOnly(on);
      else updateSession(dir, { localOnly: on || undefined });
    }
    const error = !on && uid ? await this.d.sync?.syncAgain(uid) : null;
    this.d.changed();
    return error ? { ok: false, error } : { ok: true };
  }

  /**
   * Several people share this mic (or not): the next notes tell their voices apart (docs/design/speakers.md). Not while the
   * recorder or the pipeline owns session.json.
   */
  setSharedMic(id: string, on: boolean): Outcome {
    if (this.isRecording(id)) return { ok: false, error: t("The meeting is being recorded.") };
    if (this.isProcessing(id)) return { ok: false, error: t("The meeting is being processed.") };
    this.sessions.update(id, { sharedMic: on });
    this.d.changed();
    return { ok: true };
  }

  // ── folders ──

  /** Move a meeting to a folder (null = "Chưa phân loại"). */
  setFolder(id: string, folder: string | null): Outcome {
    if (folder !== null && !this.d.folders.has(folder)) return { ok: false, error: t("Folder not found (just deleted?).") };
    const rec = this.d.recording.session;
    if (rec && this.isRecording(id)) {
      // Recording: the recorder owns session.json.
      rec.setFolder(folder ?? undefined);
    } else setMeetingFolder(this.d.root(), id, folder);
    this.d.changed();
    return { ok: true };
  }

  // ── summary template ──

  private own(): readonly SummaryTemplate[] {
    return this.d.templates?.() ?? [];
  }

  /** The meeting's own summary template (null = the folder's, else general). Used by the next "Tóm tắt lại" / run. */
  setTemplate(id: string, template: string | null): Outcome {
    if (!knownTemplate(template, this.own())) return { ok: false, error: t("This summary template no longer exists.") };
    const rec = this.d.recording.session;
    if (rec && this.isRecording(id)) rec.setTemplate(template ?? undefined);
    else setMeetingTemplate(this.d.root(), id, template);
    this.d.changed();
    return { ok: true };
  }

  /** Close the meeting's template suggestion (it is not offered again for this meeting). */
  dismissTemplateSuggest(id: string): Outcome {
    const rec = this.d.recording.session;
    if (rec && this.isRecording(id)) {
      const s = rec.templateSuggest;
      if (s) rec.setTemplateSuggest({ ...s, dismissed: true });
    } else dismissTemplateSuggest(this.d.root(), id);
    this.d.changed();
    return { ok: true };
  }

  /** A folder's default summary template, for its meetings without one of their own (null = general). */
  setFolderTemplate(folderId: string, template: string | null): Outcome {
    if (!knownTemplate(template, this.own())) return { ok: false, error: t("This summary template no longer exists.") };
    const r = this.d.folders.edit((list) => setFolderTemplate(list, folderId, template));
    return r.ok ? { ok: true } : r;
  }

  inFolder(folderId: string): number {
    return this.list().filter((m) => m.folder === folderId).length;
  }

  /** Delete a folder; its meetings go back to "Chưa phân loại" (none is deleted). */
  deleteFolder(folderId: string): boolean {
    const r = this.d.folders.edit((list) => deleteFolder(list, folderId));
    if (!r.ok) return false;
    // The meeting being recorded: its session.json belongs to the recorder.
    const rec = this.d.recording.session;
    if (rec && readSession(rec.dir).folder === folderId) rec.setFolder(undefined);
    this.sessions.unfile(folderId, rec?.id);
    this.d.changed();
    return true;
  }

  // ── voices ──

  listVoices(): VoiceInfo[] {
    return this.d
      .voices()
      .load()
      .voices.map((x) => ({ id: x.id, name: x.name, title: x.title ?? "", sec: Math.round(x.sec), updatedAt: x.updatedAt }));
  }

  /** Danh bạ: every saved voice as a contact, A→Z. */
  listContacts(): VoiceInfo[] {
    return this.listVoices().sort((a, b) => a.name.localeCompare(b.name, "vi", { sensitivity: "base" }));
  }

  /**
   * Danh bạ: change a contact's name and/or title. A new name also replaces the old one in the notes that name
   * this voice (except a meeting being recorded or processed). An unreadable voices.json throws (never saved over).
   */
  editContact(voiceId: string, patch: { name?: string; title?: string }): Outcome & { renamed?: number } {
    const repo = this.d.voices();
    const store = repo.loadForWrite();
    const r = editVoice(store, voiceId, patch);
    if (!r.ok) {
      const error =
        r.error === "empty"
          ? t("The name is empty.")
          : r.error === "taken"
            ? t("Another contact is already named “{name}”.", { name: patch.name?.trim() ?? "" })
            : t("Contact not found.");
      return { ok: false, error };
    }
    repo.save(store);
    this.d.sync?.edited();
    let renamed = 0;
    if (r.renamedFrom !== null) {
      renamed = renameContactInNotes(this.d.root(), voiceId, r.voice.name, (id) => this.isRecording(id) || this.isProcessing(id));
      this.d.changed();
    }
    return { ok: true, renamed };
  }

  /** False when there is no such voice. An unreadable voices.json throws (never saved over). */
  deleteVoice(voiceId: string): boolean {
    const repo = this.d.voices();
    const store = repo.loadForWrite();
    if (!deleteVoice(store, voiceId)) return false;
    repo.save(store);
    this.d.sync?.edited();
    return true;
  }
}
