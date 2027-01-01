/**
 * Use cases on meetings (src/app/meeting-service.ts) and the start-up steps (src/app/startup.ts): the rules
 * that depend on what the app is doing (recording, processing), on real session folders.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { APP } from "../../src/core/app.js";
import { emptyStats, type SessionMeta } from "../../src/core/data.js";
import { FolderRepo } from "../../src/adapters/storage/folders.js";
import { writeMyNotes } from "../../src/app/meetings.js";
import { readSession, writeSession } from "../../src/adapters/storage/sessions.js";
import type { AppState } from "../../src/electron/ipc/views.js";
import { FolderService } from "../../src/app/folders.js";
import { MeetingService } from "../../src/app/meeting-service.js";
import { closeCrashed, crashedSessions, recoverInterrupted } from "../../src/app/startup.js";
import { Store } from "../../src/app/store.js";
import { VoiceRepo } from "../../src/adapters/storage/voices.js";
import { noteJson } from "../../src/domain/output/markdown.js";
import { emptyStore, enroll } from "../../src/domain/speaker/voices.js";

const state = (): AppState => ({
  appName: "X",
  appVersion: "1.0.0",
  system: "",
  recording: null,
  stopped: null,
  busy: null,
  processing: null,
  queue: [],
  llm: { kind: "none", label: "" },
  asr: { cloud: false, name: "" },
  ownModels: { text: {}, speech: {} },
  settingsRev: 0,
  lastError: null,
  profileName: "",
  profileAbout: "",
  language: "en",
  folders: [],
  templates: [],
  meetingDetect: { enabled: true, error: null, webError: null, holding: [], web: true, webPermission: true },
  onboarding: false,
  download: null,
  modelsLater: 0,
  queueWait: null,
  termsPending: 0,
  update: null,
  general: { login: null, update: null, icons: null },
  account: null,
  features: null,
  sync: null,
});

let tmp: string;
let root: string;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "meeting-service-"));
  root = path.join(tmp, "rec");
  fs.mkdirSync(root);
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

function session(id: string, patch: Partial<SessionMeta> = {}): string {
  const dir = path.join(root, id);
  fs.mkdirSync(dir);
  writeSession(dir, {
    version: 1,
    app: APP.id,
    id,
    createdAt: `2026-12-07T10:0${id.length % 10}:00.000Z`,
    status: "done",
    terms: [],
    parts: [{ n: 0, startEpochMs: 0, endEpochMs: 60_000 }],
    warnings: [],
    align: { me: emptyStats(), them: emptyStats() },
    ...patch,
  });
  return dir;
}

function setup(said = "chào") {
  const store = new Store(state());
  const foldersFile = path.join(tmp, "folders.json");
  new FolderRepo(foldersFile).save([{ id: "fops001", name: "Vận hành" }]);
  const folders = new FolderService(() => foldersFile, store);
  folders.load();
  const rec = { id: "", dir: "", terms: ["iPhone"], setTitle: vi.fn(), setFolder: vi.fn(), setTerms: vi.fn(), setLocalOnly: vi.fn() };
  const recording = { session: null as typeof rec | null, start: vi.fn(async () => ({ ok: true })) };
  const queue = { enqueue: vi.fn(), remove: vi.fn() };
  const changed = vi.fn();
  const sync = {
    mark: vi.fn(() => null),
    hasDevice: vi.fn((id: string) => id !== "removed"),
    edited: vi.fn(),
    isSynced: vi.fn((uid?: string) => uid === "synced"),
    wasSynced: vi.fn(() => false),
    deleting: vi.fn(),
    deletedHere: vi.fn(),
    syncAgain: vi.fn(async (): Promise<string | null> => null),
  };
  const svc = new MeetingService({
    root: () => root,
    store,
    recording: recording as never,
    queue,
    folders,
    ai: { llmInfo: () => ({ kind: "api", label: "claude-sonnet-5-5" }) } as never,
    cli: { job: vi.fn() },
    voices: () => new VoiceRepo(path.join(tmp, "voices.json"), "m"),
    changed,
    sync,
    computerName: "Máy A",
    liveTranscript: () => [{ id: "L0", track: "them", start: 0, end: 1, text: said } as never],
  });
  const startRecording = (id: string, dir: string) => {
    rec.id = id;
    rec.dir = dir;
    recording.session = rec;
    store.state.recording = { id } as AppState["recording"];
  };
  return { svc, store, rec, recording, queue, changed, sync, startRecording, foldersFile };
}

describe("MeetingService", () => {
  it("first notes: the template of what was said, unless the meeting or its folder has one; not stored as a choice", () => {
    const a = session("a", { status: "stopped" });
    session("own", { status: "stopped", template: "general" });
    session("in", { status: "stopped", folder: "fops001" });
    const { svc } = setup("Tuần này báo cáo số liệu, tuần trước KPI đạt, tuần sau giữ tiến độ, họp tuần tới chốt ưu tiên.");
    expect(svc.view("a")?.autoTemplate).toBe("weekly");
    expect(svc.runTemplate("a")).toBe("weekly");
    expect(svc.firstNotes("a")).toBe(true);
    expect(readSession(a).template).toBeUndefined();

    expect(svc.view("own")?.autoTemplate).toBeNull();
    expect(svc.runTemplate("own")).toBe("general");

    expect(svc.runTemplate("in")).toBe("weekly");
    expect(svc.setFolderTemplate("fops001", "client").ok).toBe(true);
    expect(svc.view("in")?.autoTemplate).toBeNull();
    expect(svc.runTemplate("in")).toBe("client");

    expect(setup().svc.runTemplate("a")).toBe("general");
  });

  it("reprocess: refused while recording; otherwise back to stopped and queued fresh", () => {
    const a = session("a", { status: "failed", error: "boom" });
    const { svc, queue, changed, startRecording } = setup();
    startRecording("a", a);
    expect(svc.reprocess("a")).toBe(false);
    expect(queue.enqueue).not.toHaveBeenCalled();

    const b = session("b", { status: "failed", error: "boom" });
    expect(svc.reprocess("b")).toBe(true);
    expect(readSession(b)).toMatchObject({ status: "stopped" });
    expect(readSession(b).error).toBeUndefined();
    expect(queue.enqueue).toHaveBeenCalledWith("b", { mode: "fresh" });
    expect(changed).toHaveBeenCalled();
  });

  it("pdfPage: the parts chosen, with the profile's name; refused when there is nothing to print", () => {
    const { svc, store } = setup();
    session("empty");
    expect(svc.pdfPage("empty", { summary: true, transcript: true, notes: true })).toMatchObject({ ok: false });
    expect(svc.pdfPage("gone", { summary: true, transcript: true, notes: true })).toMatchObject({ ok: false });

    const note = path.join(tmp, "n.md");
    const meta = {
      title: "Họp a/b: tuần 1",
      date: new Date(0),
      durationSec: 60,
      sources: [],
      asrModel: "x",
      promptTerms: [],
      warnings: [],
    };
    const layers = { prompt: false, lexicon: false, refine: false, summary: true };
    const segments = [{ id: "s1", track: "me" as const, start: 0, end: 5, text: "Xin chào." }];
    const j = noteJson({ ...meta, layers }, "## Việc cần làm\n- [ ] (Tôi) Gửi file [00:00:01]", segments);
    fs.writeFileSync(note, "# x\n");
    fs.writeFileSync(path.join(tmp, "n.note.json"), JSON.stringify(j));
    session("full", { note, title: meta.title });
    store.state.profileName = "Vũ";
    const r = svc.pdfPage("full", { summary: true, transcript: false, notes: false });
    if (!r.ok) throw new Error(r.error);
    expect(r.page.name).toBe("Họp a-b- tuần 1");
    expect(r.page.html).toContain("<b>(Vũ)</b> Gửi file</li>");
    expect(r.page.html).not.toContain("Xin chào.");
    expect(r.page.footer).toContain("totalPages");
    expect(svc.pdfPage("full", { summary: false, transcript: false, notes: true })).toMatchObject({ ok: false });
  });

  it("a stopped meeting: its live transcript is shown, it can be continued, its first notes use that transcript", async () => {
    const dir = session("a", { status: "stopped" });
    const { svc, store, queue, recording } = setup();
    expect(svc.view("a")).toMatchObject({ canContinue: false }); // no audio here
    fs.writeFileSync(path.join(dir, "me.opus"), "");
    const m = svc.view("a")!;
    expect(m.canContinue).toBe(true);
    expect(m.segments.map((s) => s.text)).toEqual(["chào"]);
    expect(await svc.continueRecording("a")).toEqual({ ok: true });
    expect(recording.start).toHaveBeenCalledWith({ resumeDir: dir });
    store.state.stopped = "a";
    expect(svc.firstNotes("a")).toBe(true);
    expect(queue.enqueue).toHaveBeenCalledWith("a", { mode: "normal" });
    expect(store.state.stopped).toBeNull();
    store.state.queue = ["a"];
    expect(svc.view("a")!.canContinue).toBe(false);
    expect(await svc.continueRecording("a")).toMatchObject({ ok: false });
    expect(recording.start).toHaveBeenCalledTimes(1);
  });

  it("first notes that failed are made from scratch; a finished meeting cannot be continued", () => {
    session("bb", { status: "failed", error: "boom" });
    fs.writeFileSync(path.join(session("ccc"), "me.opus"), "");
    const { svc, queue } = setup();
    expect(svc.firstNotes("bb")).toBe(true);
    expect(queue.enqueue).toHaveBeenCalledWith("bb", { mode: "fresh" });
    expect(svc.view("ccc")!.canContinue).toBe(false);
  });

  it("reprocess summary only: needs a note", () => {
    session("b", { status: "failed", error: "boom" });
    const { svc, queue } = setup();
    expect(svc.reprocess("b", "summary")).toBe(false);
    expect(queue.enqueue).not.toHaveBeenCalled();
  });

  it("reprocessPlan: nothing to ask before the first note", () => {
    session("a", { status: "stopped" });
    expect(setup().svc.reprocessPlan("a")).toBeNull();
  });

  it("reprocessPlan: replaces only the version of the same model and template; the folder's template counts", () => {
    const note = path.join(tmp, "a.md");
    fs.writeFileSync(note, "# a");
    const version = (template?: string) => ({
      llmModel: "claude-sonnet-5-5",
      createdAt: "",
      summary: "## Việc cần làm",
      title: null,
      ...(template ? { template } : {}),
    });
    fs.writeFileSync(
      note.replace(/\.md$/, ".note.json"),
      JSON.stringify({
        version: 1,
        title: "a",
        date: "",
        durationSec: 60,
        asrModel: "x",
        llmModel: "claude-sonnet-5-5",
        layers: { prompt: false, lexicon: false, refine: false, summary: true },
        warnings: [],
        summary: "## Việc cần làm",
        segments: [],
        summaries: [version(), version("daily")],
        activeSummary: 1,
      }),
    );
    session("a", { note, folder: "fops001" });
    const { svc } = setup();
    expect(svc.reprocessPlan("a")).toMatchObject({ template: "general", replaces: true });
    expect(svc.reprocessPlan("a", "daily")).toMatchObject({ template: "daily", replaces: true });
    expect(svc.reprocessPlan("a", "review")).toMatchObject({ template: "review", replaces: false });
    // The folder's default, for a meeting without its own; the meeting's own wins.
    expect(svc.setFolderTemplate("fops001", "daily").ok).toBe(true);
    expect(svc.reprocessPlan("a")).toMatchObject({ template: "daily", replaces: true });
    expect(svc.setTemplate("a", "nope").ok).toBe(false);
    expect(svc.setTemplate("a", "review").ok).toBe(true);
    expect(readSession(path.join(root, "a")).template).toBe("review");
    expect(svc.reprocessPlan("a")).toMatchObject({ template: "review", replaces: false });
  });

  it("a template suggestion is listed until dismissed, then never again", () => {
    session("a", { templateSuggest: { id: "daily", from: "recurring" } });
    const { svc } = setup();
    expect(svc.get("a")?.templateSuggest).toEqual({ id: "daily", from: "recurring" });
    expect(svc.dismissTemplateSuggest("a").ok).toBe(true);
    expect(svc.get("a")?.templateSuggest).toBeNull();
    expect(readSession(path.join(root, "a")).templateSuggest).toEqual({ id: "daily", from: "recurring", dismissed: true });
  });

  it("rename: the meeting being recorded through the recorder, others in session.json", () => {
    const a = session("a");
    const b = session("b");
    const { svc, rec, startRecording } = setup();
    startRecording("a", a);
    svc.rename("a", "  Họp dự án  ");
    expect(rec.setTitle).toHaveBeenCalledWith("Họp dự án");
    expect(readSession(a).title).toBeUndefined();
    svc.rename("b", "x".repeat(300));
    expect(readSession(b).title).toHaveLength(200);
  });

  it("naming a speaker is refused while the meeting is processed; trash too, and while recording", () => {
    const a = session("a");
    const { svc, store, startRecording } = setup();
    store.state.processing = { id: "a" } as AppState["processing"];
    expect(svc.nameSpeaker("a", "S1", "Lan")).toEqual({ ok: false, error: "The meeting is being processed." });
    expect(svc.canTrash("a")).toBe(false);
    store.state.processing = null;
    expect(svc.canTrash("a")).toBe(true);
    startRecording("a", a);
    expect(svc.canTrash("a")).toBe(false);
  });

  it("no voice sample while recording (playback would be captured, quy tắc #2)", () => {
    const a = session("a");
    const { svc, startRecording } = setup();
    startRecording("a", a);
    expect(svc.speakerClip("a", "S1")).toBeNull();
  });

  it("setFolder: unknown folder refused; the recording meeting through the recorder (terms untouched); others in session.json", () => {
    const a = session("a");
    const b = session("b");
    const { svc, rec, startRecording } = setup();
    expect(svc.setFolder("b", "nope")).toEqual({ ok: false, error: "Folder not found (just deleted?)." });
    expect(svc.setFolder("b", "fops001")).toEqual({ ok: true });
    expect(readSession(b).folder).toBe("fops001");
    expect(svc.setFolder("b", null)).toEqual({ ok: true });
    expect(readSession(b).folder).toBeUndefined();
    startRecording("a", a);
    svc.setFolder("a", "fops001");
    expect(rec.setFolder).toHaveBeenCalledWith("fops001");
    expect(rec.setTerms).not.toHaveBeenCalled(); // a folder brings no terms
    expect(readSession(a).folder).toBeUndefined();
  });

  it("deleteFolder: its meetings go back to unfiled; the one recording through the recorder", () => {
    const a = session("a", { folder: "fops001" });
    const b = session("b", { folder: "fops001" });
    const c = session("c");
    const { svc, rec, store, startRecording, foldersFile } = setup();
    startRecording("a", a);
    expect(svc.inFolder("fops001")).toBe(2);
    expect(svc.deleteFolder("fops001")).toBe(true);
    expect(store.state.folders).toEqual([]);
    expect(JSON.parse(fs.readFileSync(foldersFile, "utf8")).folders).toEqual([]);
    expect(rec.setFolder).toHaveBeenCalledWith(undefined);
    expect(readSession(a).folder).toBe("fops001"); // the recorder writes it
    expect(readSession(b).folder).toBeUndefined();
    expect(readSession(c).folder).toBeUndefined();
    expect(svc.deleteFolder("fops001")).toBe(false);
  });

  it("voices: an unreadable voices.json is never saved over", () => {
    const { svc } = setup();
    fs.writeFileSync(path.join(tmp, "voices.json"), "{oops");
    expect(svc.listVoices()).toEqual([]);
    expect(() => svc.deleteVoice("v1")).toThrow();
    expect(fs.readFileSync(path.join(tmp, "voices.json"), "utf8")).toBe("{oops");
    expect(() => svc.editContact("v1", { title: "x" })).toThrow();
    expect(fs.readFileSync(path.join(tmp, "voices.json"), "utf8")).toBe("{oops");
  });

  it("contacts: list A→Z with title; edit name/title; a name already taken is refused", () => {
    const repo = new VoiceRepo(path.join(tmp, "voices.json"), "m");
    const store = emptyStore("m");
    const lan = enroll(store, "Lan", [1, 0], 10);
    enroll(store, "An", [0, 1], 10);
    repo.save(store);
    const { svc, changed, sync } = setup();
    expect(svc.listContacts().map((c) => [c.name, c.title])).toEqual([
      ["An", ""],
      ["Lan", ""],
    ]);
    expect(svc.editContact(lan.id, { title: "Trưởng phòng" })).toEqual({ ok: true, renamed: 0 });
    expect(changed).not.toHaveBeenCalled(); // a title alone changes no note
    expect(svc.editContact(lan.id, { name: "an" })).toEqual({ ok: false, error: "Another contact is already named “an”." });
    expect(svc.editContact(lan.id, { name: "Lan Phạm" })).toEqual({ ok: true, renamed: 0 });
    expect(changed).toHaveBeenCalled();
    expect(svc.listVoices().find((v) => v.id === lan.id)).toMatchObject({ name: "Lan Phạm", title: "Trưởng phòng" });
    expect(svc.editContact("nope", { title: "x" })).toEqual({ ok: false, error: "Contact not found." });
    expect([svc.deleteVoice("nope"), svc.deleteVoice(lan.id)]).toEqual([false, true]);
    expect(sync.edited).toHaveBeenCalledTimes(3); // title, name, deleted: sync sends them
  });
});

const [UA, UB, UC] = ["a", "b", "c"].map((x) => `${x.repeat(8)}-0000-4000-8000-000000000000`) as [string, string, string];

describe("sync", () => {
  it("trash: sync knows before the first file goes; a file that stays behind is not a deletion", async () => {
    const { svc, sync, queue } = setup();
    const a = session("a", { uid: UA });
    const order: string[] = [];
    sync.deleting.mockImplementation(() => order.push("deleting"));
    sync.deletedHere.mockImplementation((_, done) => order.push(`done ${done}`));
    const move = async (f: string) => {
      order.push("move");
      if (order.length < 3) throw new Error("in use");
      fs.rmSync(f, { recursive: true });
    };
    await expect(svc.trash("a", move)).rejects.toThrow("in use");
    expect(fs.existsSync(a)).toBe(true);
    expect(queue.remove).not.toHaveBeenCalled();
    await svc.trash("a", move);
    expect(order).toEqual(["deleting", "move", "done false", "deleting", "move", "done true"]);
    expect(queue.remove).toHaveBeenCalledWith("a");
  });

  it("keep only here: where the recording is, or anywhere once its computer is no longer in the list", async () => {
    const { svc, sync, rec, startRecording } = setup();
    const a = session("a", { uid: UA });
    session("bb", { uid: UB, recordedOn: { id: "other", name: "Máy B" } });
    const c = session("ccc", { uid: UC, recordedOn: { id: "removed", name: "Máy C" } });
    expect(["a", "bb", "ccc"].map((id) => svc.get(id)!.canKeep)).toEqual([true, false, true]);
    expect(await svc.setLocalOnly("bb", true)).toMatchObject({ ok: false });
    for (const id of ["a", "ccc"]) expect(await svc.setLocalOnly(id, true)).toEqual({ ok: true });
    expect([a, c].map((d) => readSession(d).localOnly)).toEqual([true, true]);
    expect(sync.syncAgain).not.toHaveBeenCalled();
    // Undone: said in its session.json, and to sync.
    expect(await svc.setLocalOnly("a", false)).toEqual({ ok: true });
    expect(readSession(a).localOnly).toBeUndefined();
    expect(sync.syncAgain).toHaveBeenCalledWith(UA);
    // While recording, session.json belongs to the recorder.
    startRecording("a", a);
    await svc.setLocalOnly("a", true);
    expect(rec.setLocalOnly).toHaveBeenCalledWith(true);
    expect(readSession(a).localOnly).toBeUndefined();
  });

  it("a shared mic: said by the user, else read from the notes; refused while recording", () => {
    const { svc, startRecording } = setup();
    const dir = session("a");
    expect(svc.get("a")!.sharedMic).toBe(false);
    expect(svc.setSharedMic("a", true)).toEqual({ ok: true });
    expect(readSession(dir).sharedMic).toBe(true);
    expect(svc.get("a")!.sharedMic).toBe(true);
    startRecording("a", dir);
    expect(svc.setSharedMic("a", false)).toMatchObject({ ok: false });
    expect(readSession(dir).sharedMic).toBe(true);
  });

  it("notes from another computer that came in while typing are kept, with what was typed", () => {
    const { svc } = setup();
    session("a", { uid: UA });
    expect(svc.saveMyNotes("a", "một\nhai", "")).toBe("một\nhai");
    // Meanwhile sync wrote a line of another computer.
    writeMyNotes(root, "a", "không\nmột\nhai");
    expect(svc.saveMyNotes("a", "một\nhai\nba", "một\nhai")).toBe("không\nmột\nhai\nba");
    expect(svc.get("a")!.myNotes).toBe("không\nmột\nhai\nba");
    // The same line on both sides: both, and whose is whose.
    writeMyNotes(root, "a", "không\nmột\nhai\nba bốn");
    const both = svc.saveMyNotes("a", "không\nmột\nhai\nba năm", "không\nmột\nhai\nba");
    expect(both).toMatch(/^không\nmột\nhai\nba bốn\n— Máy A, .+ —\nba năm$/);
  });

  it("blank lines typed in empty notes are not taken for a change made elsewhere", () => {
    const { svc } = setup();
    session("a", { uid: UA });
    expect(svc.saveMyNotes("a", "\n", "")).toBe("\n");
    expect(svc.saveMyNotes("a", "\nx", "\n")).toBe("\nx");
    expect(svc.saveMyNotes("a", "", "\nx")).toBe("");
  });

  it("the notes cannot be made again where the recording is not", () => {
    const { svc, queue } = setup();
    session("a", { uid: UA, recordedOn: { id: "other", name: "Máy B" } });
    expect(svc.reprocess("a")).toBe(false);
    expect(queue.enqueue).not.toHaveBeenCalled();
  });
});

describe("startup", () => {
  it("recoverInterrupted: 'processing' at start → done with a note, stopped without", () => {
    const note = path.join(tmp, "a.md");
    fs.writeFileSync(note, "# a\n");
    const a = session("a", { status: "processing", note });
    const b = session("b", { status: "processing", error: "x" });
    const log = vi.fn();
    recoverInterrupted(root, log);
    expect(readSession(a).status).toBe("done");
    expect(readSession(b)).toMatchObject({ status: "stopped" });
    expect(readSession(b).error).toBeUndefined();
    expect(log).toHaveBeenCalledTimes(2);
  });

  it("crashed sessions: listed; closing one stops it, and queues it when asked", () => {
    const a = session("a", { status: "recording", title: "Họp" });
    session("b");
    const found = crashedSessions(root);
    expect(found).toEqual([{ dir: a, id: "a", title: "Họp" }]);
    const enqueue = vi.fn();
    closeCrashed(found[0]!, { process: true, enqueue });
    expect(readSession(a).status).toBe("stopped");
    expect(enqueue).toHaveBeenCalledWith("a");
  });
});
