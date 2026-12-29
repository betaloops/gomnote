/** Meetings on two computers, in temp folders, through a server that can fail in every way (test/helpers/sync-server.ts). */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SyncEngine, type SyncKeys } from "../../src/app/sync-engine.js";
import { SyncedKeys } from "../../src/app/sync-keys.js";
import { MemorySlot } from "../../src/app/account.js";
import { findMeetings } from "../../src/app/sync-files.js";
import {
  type MeetingDetail,
  editMeetingSummary,
  getMeeting,
  listMeetings,
  nameSpeaker,
  setMeetingTodo,
  writeMyNotes,
} from "../../src/app/meetings.js";
import { NoteRepo } from "../../src/adapters/storage/notes.js";
import { readSession, readUserNotes, updateSession, writeSession } from "../../src/adapters/storage/sessions.js";
import { FolderRepo } from "../../src/adapters/storage/folders.js";
import { GlossaryRepo, LexiconRepo } from "../../src/adapters/storage/glossary.js";
import { TemplateRepo } from "../../src/adapters/storage/templates.js";
import { VoiceRepo } from "../../src/adapters/storage/voices.js";
import { emptyStats, type NoteJson, type SessionMeta, type SummaryVersion } from "../../src/core/data.js";
import type { FeatureState } from "../../src/core/cloud.js";
import { SYNC_KINDS, type SyncKind } from "../../src/core/schema/sync.js";
import { enroll } from "../../src/domain/speaker/voices.js";
import { selectSummaryVersion } from "../../src/domain/output/markdown.js";
import { encodePart } from "../../src/adapters/cloud/parts.js";
import { offline, refuse, SyncServer } from "../helpers/sync-server.js";

const KEY = Buffer.alloc(32, 7).toString("base64");
const notes = new NoteRepo();
let tmp: string;
let server: SyncServer;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sync-"));
  server = new SyncServer();
});
afterEach(() => {
  for (const c of all.splice(0)) c.engine.stop();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const version = (id: string, o: Partial<SummaryVersion> = {}): SummaryVersion => ({
  id,
  llmModel: "local:q",
  createdAt: "2026-01-01T10:00:00.000Z",
  summary: "## Việc cần làm\n- [ ] (Người mới 1) gửi báo giá\n- [ ] (Tôi) đặt phòng",
  title: "Tiêu đề AI",
  segments: [
    { id: "a", track: "me", start: 0, end: 2, text: "xin chào" },
    { id: "b", track: "them", start: 2, end: 4, text: `câu ${id}`, speaker: "S1" },
  ],
  speakers: [
    {
      id: "S1",
      track: "them",
      label: "Người mới 1",
      name: null,
      voiceId: null,
      similarity: null,
      sec: 9,
      clip: null,
      centroid: [0.6, 0.8],
    },
  ],
  asrModel: "whisper-local:large-v3",
  warnings: [],
  layers: { prompt: true, lexicon: true, refine: true, summary: true },
  clips: id,
  ...o,
});

/** As a new installation has it. */
const STARTER = [
  { term: "KPI", tags: ["core"], priority: 70 },
  { term: "deadline", tags: ["core"], priority: 68 },
];

const all: { engine: SyncEngine }[] = [];
function computer(name: string, o: { feature?: FeatureState } = {}) {
  const base = path.join(tmp, name);
  const [root, notesDir, trash] = ["rec", "notes", "trash"].map((x) => path.join(base, x)) as [string, string, string];
  for (const d of [root, notesDir, trash]) fs.mkdirSync(d, { recursive: true });
  const toTrash = (f: string) => {
    fs.rmSync(path.join(trash, path.basename(f)), { recursive: true, force: true });
    fs.renameSync(f, path.join(trash, path.basename(f)));
  };
  const file = (f: string) => path.join(base, f);
  const lib = {
    folders: new FolderRepo(file("folders.json")),
    templates: new TemplateRepo(file("templates.json")),
    glossary: new GlossaryRepo([file("glossary.json")]),
    lexicon: new LexiconRepo([path.resolve("data/lexicon/general.json"), file("lexicon.json")]),
    voices: new VoiceRepo(file("voices.json"), "m"),
    starter: () => STARTER,
  };
  lib.glossary.saveRoot({ version: 1, terms: STARTER });
  const slot = new MemorySlot();
  const synced = new SyncedKeys({
    slot,
    known: ["anthropic", "openai", "soniox"],
    read: () => ({ keys: { ...c.apiKeys }, unreadable: c.unreadable }),
    write: (keys) => {
      c.apiKeys = keys;
    },
    active: () => !!c.keys && !c.leftOut.has("keys"),
  });
  const c = {
    name,
    root,
    lib,
    /** API keys saved in the app, and those the keychain does not open. */
    apiKeys: {} as Record<string, string>,
    unreadable: [] as string[],
    /** The user saves or removes one. */
    apiKey(id: string, key: string | null) {
      const { [id]: _, ...rest } = c.apiKeys;
      c.apiKeys = key ? { ...rest, [id]: key } : rest;
      if (!key) synced.removed(id);
    },
    /** secrets.json is gone. */
    loseSecrets() {
      c.apiKeys = {};
      slot.set(null);
    },
    file,
    libraryChanges: 0,
    folder(id: string, name: string | null, template?: string) {
      const l = lib.folders.load().filter((f) => f.id !== id);
      if (name) l.push({ id, name, ...(template ? { template } : {}) });
      lib.folders.save(l);
    },
    contact: (name: string, sec: number, id: string = crypto.randomUUID()) => {
      const s = lib.voices.load();
      const v = { id, name, centroid: [0.6, 0.8], sec, createdAt: "2026-01-01", updatedAt: `${sec}` };
      lib.voices.save({ ...s, voices: [...s.voices.filter((x) => x.id !== id), v] });
      return id;
    },
    /** Everything in the library, for comparing. */
    library: () => ({
      folders: lib.folders.load(),
      templates: lib.templates.load(),
      terms: lib.glossary.root(),
      fixes: lib.lexicon.root(),
      contacts: lib.voices.load().voices,
    }),
    notesDir,
    trash,
    keys: {
      origin: "x",
      userId: "u",
      workspaceId: "w",
      epoch: "e1",
      deviceId: `dev-${name}`,
      workspaceKeys: { 1: KEY },
    } as SyncKeys | null,
    features: { sync: o.feature ?? ("available" as FeatureState), llm: "locked" as FeatureState },
    busy: new Set<string>(),
    /** What the user turned off in Settings → Sync. */
    leftOut: new Set<SyncKind>(),
    editing: null as string | null,
    notices: [] as string[],
    logs: [] as string[],
    voices: lib.voices,
    recheck: () => {},
    changes: 0,
    engine: null as unknown as SyncEngine,
    /** A new start of the app: nothing in memory. */
    restart() {
      c.engine?.stop();
      c.engine = new SyncEngine({
        account: { features: c.features, call: (run) => run(c.keys!.deviceId) },
        client: server.client,
        keys: () => c.keys,
        recheck: async () => c.recheck(),
        home: path.join(base, "sync"),
        root: () => root,
        notesDir: () => notesDir,
        library: lib,
        apiKeys: synced,
        syncs: (k) => !c.leftOut.has(k),
        libraryChanged: () => void c.libraryChanges++,
        computerName: name,
        appVersion: "1.0.0",
        busy: (id) => c.busy.has(id),
        editing: () => c.editing,
        trash: async (f) => toTrash(f),
        changed: () => void c.changes++,
        onStatus: () => {},
        notice: (t) => c.notices.push(t),
        log: (m) => c.logs.push(m),
        sleep: async () => {},
      });
    },
    sync: async (): Promise<string | null> => {
      await c.engine.run();
      return c.engine.status!.problem;
    },
    /** "Turn off sync", or what else ends it here; the answer turns it on again. */
    off(wiped = false) {
      const { keys } = c;
      c.engine.leaving(wiped);
      c.keys = null;
      c.engine.start();
      return (now: Partial<SyncKeys> = {}) => {
        c.keys = { ...keys!, ...now };
      };
    },
    /** A meeting recorded and processed here. */
    record(id = "2026-01-01-1600", v = [version("v1")], meta: object = {}) {
      const dir = path.join(root, id);
      fs.mkdirSync(dir);
      const md = path.join(notesDir, `${id}.md`);
      const note = {
        version: 1,
        title: "Tiêu đề AI",
        date: "2026-01-01T09:00:00.000Z",
        durationSec: 60,
        asrModel: "",
        llmModel: null,
        layers: v[0]!.layers!,
        warnings: [],
        summary: null,
        segments: [],
        sources: [path.join(dir, "me.opus")],
        promptTerms: [],
        summaries: v,
      } as NoteJson;
      selectSummaryVersion(note, v.length - 1);
      notes.save(md, note, "");
      fs.writeFileSync(path.join(dir, "me.opus"), "audio");
      writeSession(dir, {
        version: 1,
        app: "x",
        id,
        uid: crypto.randomUUID(),
        createdAt: "2026-01-01T09:00:00.000Z",
        status: "done",
        language: "vi",
        terms: ["KPI"],
        autoTitle: "Tiêu đề AI",
        parts: [{ n: 0, startEpochMs: 0, endEpochMs: 60_000 }],
        warnings: [],
        align: { me: emptyStats(), them: emptyStats() },
        note: md,
        ...meta,
      });
      return id;
    },
    ids: (): string[] => listMeetings(root).map((m) => m.id),
    dir: (id?: string): string => path.join(root, id ?? c.ids()[0]!),
    get: (id?: string): MeetingDetail => getMeeting(root, id ?? c.ids()[0]!)!,
    meta: (id?: string): SessionMeta => readSession(c.dir(id)),
    uid: (id?: string): string => c.meta(id).uid!,
    note: (id?: string): NoteJson => notes.read(c.meta(id).note!),
    mine: (text: string, id?: string): string => writeMyNotes(root, id ?? c.ids()[0]!, text),
    tick: (i: number, on = true) => setMeetingTodo(root, c.ids()[0]!, i, on),
    /** Lines of the summary changed by the user. */
    edit: (e: Parameters<typeof editMeetingSummary>[2]) => editMeetingSummary(root, c.ids()[0]!, e),
    done: (): boolean[] => [...c.get().summary!.matchAll(/\[([ x])\]/g)].map((m) => m[1] === "x"),
    mark: (): string | null => c.engine.mark([...findMeetings(root).values()][0]![0]!),
    /** What the user does with "Move to Trash…". */
    remove(id: string = c.ids()[0]!): string {
      const uid = c.uid(id);
      const md = c.meta(id).note!;
      c.engine.deleting(uid);
      for (const f of [c.dir(id), ...notes.files(md)]) toTrash(f);
      c.engine.deletedHere(uid, true);
      return uid;
    },
    trashed: () => fs.readdirSync(trash).sort(),
  };
  c.restart();
  all.push(c);
  return c;
}
/** Recorded on A, and on B too. */
async function pair() {
  const [a, b] = [computer("A"), computer("B")];
  a.record();
  expect([await a.sync(), await b.sync()]).toEqual([null, null]);
  return { a, b };
}
/** Until nobody has anything to say any more. */
async function settle(...cs: ReturnType<typeof computer>[]) {
  for (let i = 0; i < 3; i++) for (const c of cs) await c.sync();
  server.calls = [];
  for (const c of cs) await c.sync();
  // They agree: only "what changed" is asked.
  expect(server.calls.filter((x) => !x.endsWith("changes"))).toEqual([]);
}
/** What both show of the same meeting. */
const shown = (c: ReturnType<typeof computer>) => {
  const { id: _, canKeep: _k, notePath: _n, audio: _a, recordedOn: _r, noteWarnings: _w, speakers, ...rest } = c.get();
  return { ...rest, speakers: speakers.map(({ hasClip: _c, ...s }) => s) };
};

describe("sending and receiving", () => {
  it("the meeting is the same on the other computer, without the recording and without local paths", async () => {
    const { a, b } = await pair();
    expect(shown(b)).toEqual(shown(a));
    expect(b.get()).toMatchObject({ audio: [], recordedOn: "A" });
    expect(a.get().recordedOn).toBeNull();
    expect(b.meta().uid).toBe(a.uid());
    const md = fs.readFileSync(b.meta().note!, "utf8");
    expect(md).toContain("câu v1");
    expect(md).not.toContain(tmp);
    await settle(a, b);
    // `info` last: before it, the meeting is not complete.
    const puts = server.parts.get(a.uid())!;
    expect(Math.max(...[...puts.values()].map((p) => p.seq))).toBe(puts.get("info")!.seq);
  });

  it("the server can read nothing", async () => {
    const { a } = await pair();
    a.mine("bí mật của tôi");
    await a.sync();
    for (const s of ["bí mật", "báo giá", "xin chào", "Tiêu đề", "KPI"]) {
      expect(server.dump()).not.toContain(s);
      expect(server.dump()).not.toContain(Buffer.from(s).toString("latin1"));
    }
  });

  it("edits on both sides meet: ticks, a name, My notes, a title, a folder", async () => {
    const { a, b } = await pair();
    a.mine("một\nhai");
    await a.sync();
    await b.sync();
    a.tick(0);
    a.mine("một A\nhai");
    updateSession(a.dir(), { title: "Tên mới" });
    b.tick(1);
    nameSpeaker(b.root, b.ids()[0]!, "S1", "Lan", b.voices);
    b.mine("một\nhai\nba");
    updateSession(b.dir(), { folder: "f1" });
    await settle(a, b);
    for (const c of [a, b]) {
      expect(c.done()).toEqual([true, true]);
      expect(c.get()).toMatchObject({ title: "Tên mới", folder: "f1", myNotes: "một A\nhai\nba" });
      expect(c.get().speakers[0]!.display).toBe("Lan");
      expect(c.get().summary).toContain("(Lan) gửi");
      expect(fs.readFileSync(c.meta().note!, "utf8")).toMatch(/Lan[\s\S]*một A/);
    }
    expect(shown(b)).toEqual(shown(a));
    expect(a.note().sources).toHaveLength(1);
    expect(a.note().summaries[0]!.clips).toBe("v1");
  });

  it("the same line of My notes: both texts, on both computers, once", async () => {
    const { a, b } = await pair();
    a.mine("x");
    await settle(a, b);
    a.mine("x từ A");
    b.mine("x từ B");
    await settle(a, b);
    const text = a.get().myNotes;
    expect(text).toMatch(/^x từ A\n— B, \d{4}-\d\d-\d\d \d\d:\d\d —\nx từ B$/);
    expect(b.get().myNotes).toBe(text);
  });

  it("summarized again on one, with another model on the other", async () => {
    const { a, b } = await pair();
    const add = (c: typeof a, v: SummaryVersion) => {
      const n = c.note();
      n.summaries = [...n.summaries.filter((x) => x.llmModel !== v.llmModel), v];
      selectSummaryVersion(n, n.summaries.length - 1);
      notes.save(c.meta().note!, n, "");
    };
    fs.mkdirSync(path.join(notes.clipDir(a.meta().note!), "v1"), { recursive: true });
    add(b, version("v2", { createdAt: "2026-01-02T10:00:00.000Z" })); // replaces v1
    add(a, version("v3", { createdAt: "2026-01-03T10:00:00.000Z", llmModel: "x" }));
    await settle(a, b);
    for (const c of [a, b]) expect(c.note().summaries.map((v) => v.id)).toEqual(["v2", "v3"]);
    expect(shown(b)).toEqual(shown(a));
    expect(fs.existsSync(path.join(notes.clipDir(a.meta().note!), "v1"))).toBe(false);
  });

  it("a line edited on one, summarized again on the other with the same model: both versions, on both computers", async () => {
    const { a, b } = await pair();
    const was = a.get().summary!.split("\n")[2]!;
    a.edit({ op: "text", line: 2, was, text: "(Tôi) đặt phòng lớn" });
    const n = b.note();
    n.summaries = [version("v2", { createdAt: "2026-01-02T10:00:00.000Z" })]; // replaces v1
    selectSummaryVersion(n, 0);
    notes.save(b.meta().note!, n, "");
    await b.sync(); // b's is there first: v1 is gone on the server
    await settle(a, b);
    for (const c of [a, b]) {
      expect(c.note().summaries.map((v) => [v.id, !!v.edited, v.segments?.length])).toEqual([
        ["v1", true, 2],
        ["v2", false, 2],
      ]);
      expect(c.note().summaries[0]!.summary).toContain("- [ ] (Tôi) đặt phòng lớn");
    }
    expect(shown(b)).toEqual(shown(a));
  });

  it("many meetings, small pages and small answers: all arrive, in few requests", async () => {
    const [a, b] = [computer("A"), computer("B")];
    for (let i = 0; i < 30; i++) a.record(`2026-01-01-16${10 + i}`, [version("v1")], { title: `m${i}` });
    server.page = 7;
    await a.sync();
    server.maxAnswer = 3000;
    server.calls = [];
    expect(await b.sync()).toBeNull();
    expect(
      listMeetings(b.root)
        .map((m) => m.title)
        .sort(),
    ).toEqual(
      listMeetings(a.root)
        .map((m) => m.title)
        .sort(),
    );
    // One folder name each, although all were made at the same minute.
    expect(new Set(b.ids()).size).toBe(30);
    server.maxAnswer = 1e7;
    const c = computer("C");
    server.calls = [];
    await c.sync();
    expect(server.calls.filter((x) => x.includes("fetch"))).toHaveLength(4);
    await settle(a, b, c);
  });

  it("not sent: no notes yet, being recorded or processed, a self-test", async () => {
    const a = computer("A");
    a.record("2026-01-01-1601", [version("v1")], { note: undefined, status: "stopped" });
    a.record("2026-01-01-1602", [version("v1")], { title: "selftest" });
    a.busy.add(a.record("2026-01-01-1603"));
    await a.sync();
    expect(server.parts.size).toBe(0);
    a.busy.clear();
    await a.sync();
    expect(server.parts.size).toBe(1);
  });

  it("the user is typing in My notes: the incoming text waits, everything else does not", async () => {
    const { a, b } = await pair();
    a.mine("từ A");
    a.tick(0);
    b.editing = b.ids()[0]!;
    b.mine("đang gõ");
    await a.sync();
    await b.sync();
    expect(b.get().myNotes).toBe("đang gõ");
    expect(b.done()).toEqual([true, false]);
    b.editing = null;
    await settle(b, a);
    expect(a.get().myNotes).toMatch(/^từ A\n— B.*—\nđang gõ$/);
  });
});

describe("when something goes wrong", () => {
  it("no answer, broken off, restarted in the middle: at every single request, nothing is lost or doubled", {
    timeout: 30_000,
  }, async () => {
    for (const done of [false, true]) {
      for (let at = 1; at < 40; at++) {
        server = new SyncServer();
        const [a, b] = [computer(`A${done}${at}`), computer(`B${done}${at}`)];
        a.record();
        await a.sync();
        await b.sync();
        a.mine("một\nA");
        b.mine("một\nB");
        a.tick(0);
        b.tick(1);
        let n = 0;
        server.fault = (_c, d) => {
          if (d === done && ++n === at) offline();
        };
        for (let i = 0; i < 4; i++) {
          for (const c of [a, b]) {
            if (await c.sync()) {
              // Edited again before the write whose answer was lost is sent once more.
              c.mine(`${c.get().myNotes}\nthêm ${c.name[0]}`);
              c.restart();
            }
          }
        }
        const hit = n >= at;
        server.fault = null;
        await settle(a, b);
        const lines = a.get().myNotes.split("\n");
        expect(b.get().myNotes).toBe(a.get().myNotes);
        for (const l of ["một", "A", "B"])
          expect(
            lines.filter((x) => x === l),
            `${done} ${at}: ${lines}`,
          ).toHaveLength(1);
        for (const l of lines.filter((x) => x.startsWith("thêm"))) expect(lines.filter((x) => x === l)).toHaveLength(1);
        expect([a.done(), b.done()]).toEqual([
          [true, true],
          [true, true],
        ]);
        expect([a.ids(), b.ids()].map((x) => x.length)).toEqual([1, 1]);
        if (!hit) break;
        for (const c of all.splice(0)) c.engine.stop();
      }
    }
  });

  it("offline: said once the pass failed, the edited meeting is marked, later all is well", async () => {
    const { a, b } = await pair();
    server.fault = offline;
    a.tick(0);
    a.changes = 0;
    expect(await a.sync()).toMatch(/cannot be reached/);
    expect(a.mark()).toBe("unsent");
    expect(a.changes).toBe(1); // the window shows the mark
    server.fault = null;
    expect(await a.sync()).toBeNull();
    expect(a.changes).toBe(2);
    expect(a.mark()).toBeNull();
    await b.sync();
    expect(b.done()).toEqual([true, false]);
  });

  it("the local state is lost: nothing is deleted, doubled or undone", async () => {
    const { a, b } = await pair();
    a.mine("một\nhai");
    a.tick(0);
    await settle(a, b);
    fs.rmSync(path.join(tmp, "B", "sync"), { recursive: true });
    b.restart();
    b.tick(1);
    b.mine("một\nhai\nba");
    await settle(b, a);
    expect(b.ids()).toHaveLength(1);
    expect(a.done()).toEqual([true, true]);
    expect(a.get().myNotes).toBe("một\nhai\nba");
  });

  it("one meeting's files are gone: they come back; the note files only: they too", async () => {
    const { a, b } = await pair();
    b.tick(0);
    await settle(a, b);
    fs.rmSync(b.dir(), { recursive: true });
    await b.sync();
    expect(b.done()).toEqual([true, false]);
    fs.rmSync(a.meta().note!);
    fs.rmSync(notes.jsonPath(a.meta().note!));
    await a.sync();
    expect(a.done()).toEqual([true, false]);
    expect(a.get().audio).toEqual(["me"]);
    await settle(a, b);
    expect(a.trashed()).toEqual([]);
  });

  it("the whole folder is gone: sync pauses and says which, nothing is fetched or deleted", async () => {
    const { a, b } = await pair();
    fs.renameSync(b.root, `${b.root}-moved`);
    server.calls = [];
    expect(await b.sync()).toContain(b.root);
    expect(server.calls).toEqual(["dev-B: changes"]);
    expect(fs.existsSync(b.root)).toBe(false);
    fs.renameSync(`${b.root}-moved`, b.root);
    fs.renameSync(b.notesDir, `${b.notesDir}-moved`);
    expect(await b.sync()).toContain(b.notesDir);
    fs.renameSync(`${b.notesDir}-moved`, b.notesDir);
    expect(await b.sync()).toBeNull();
    await settle(a, b);
  });

  it("a file that cannot be read is neither sent nor replaced, and marked; the others sync", async () => {
    const { a, b } = await pair();
    const file = notes.jsonPath(b.meta().note!);
    const good = fs.readFileSync(file, "utf8");
    fs.writeFileSync(file, "{ broken");
    a.tick(0);
    a.record("2026-01-02-0900", [version("v1")], { createdAt: "2026-01-02T09:00:00.000Z" });
    await a.sync();
    expect(await b.sync()).toBeNull();
    expect(fs.readFileSync(file, "utf8")).toBe("{ broken");
    expect(b.ids()).toHaveLength(2);
    expect(b.engine.mark(findMeetings(b.root).get(b.uid("2026-01-01-1600"))![0]!)).toBe("broken");
    fs.writeFileSync(file, good);
    await settle(b, a);
    expect(a.get("2026-01-01-1600").summary).toContain("[x]");
    // session.json broken: the meeting is not in the list, and not fetched a second time.
    fs.writeFileSync(path.join(b.dir("2026-01-01-1600"), "session.json"), "{");
    await b.sync();
    expect(fs.readdirSync(b.root)).toHaveLength(2);
  });

  it("the file changed while the server answered: merged again, not overwritten", async () => {
    const { a, b } = await pair();
    a.mine("từ A");
    await a.sync();
    let once = true;
    server.fault = (call, done) => {
      if (done && once && call.startsWith("fetch")) {
        once = false;
        b.mine("từ B");
      }
    };
    await b.sync();
    expect(b.get().myNotes).toMatch(/^từ A\n.*\ntừ B$/);
  });

  it("content of a newer app, or that cannot be decrypted: left alone, never sent over", async () => {
    const { a, b } = await pair();
    a.tick(0);
    await a.sync();
    const p = server.parts.get(a.uid())!.get("summary/v1")!;
    const good = p.content;
    p.content = Buffer.concat([good.subarray(0, -1), Uint8Array.of(good[good.length - 1]! ^ 1)]);
    expect(await b.sync()).toBeNull();
    expect(b.mark()).toBe("unreadable");
    b.tick(1);
    b.mine("vẫn gửi được");
    await b.sync();
    await b.sync();
    expect(p.revision).toBe(2);
    expect(server.parts.get(a.uid())!.get("summary/v1")!.revision).toBe(2);
    await a.sync();
    expect(a.get().myNotes).toBe("vẫn gửi được");
    // After the app is started again it is tried once more.
    p.content = good;
    b.restart();
    await settle(b, a);
    expect(a.done()).toEqual([true, true]);
  });

  it("two parts swapped by the server are refused", async () => {
    const a = computer("A");
    a.record("2026-01-01-1601");
    a.record("2026-01-01-1602", [version("v1")], { title: "other" });
    await a.sync();
    const [x, y] = [...server.parts.values()].map((m) => m.get("info")!);
    [x!.content, y!.content] = [y!.content, x!.content];
    const b = computer("B");
    await b.sync();
    expect(b.ids()).toEqual([]);
  });

  it("out of space, or Pro ended: receiving goes on, the edit stays marked", async () => {
    const { a, b } = await pair();
    a.tick(0);
    await a.sync();
    server.full = true;
    b.mine("của B");
    expect(await b.sync()).toMatch(/space/);
    expect(b.done()).toEqual([true, false]);
    expect(b.mark()).toBe("unsent");
    server.full = false;
    b.features.sync = "expired";
    a.tick(1);
    await a.sync();
    server.calls = [];
    expect(await b.sync()).toMatch(/ended/);
    expect(server.calls.some((x) => x.includes("put"))).toBe(false);
    expect(b.done()).toEqual([true, true]);
    b.features.sync = "available";
    server.fault = (c) => {
      if (c.startsWith("put")) throw refuse(403, "feature_required");
    };
    expect(await b.sync()).toMatch(/ended/);
    server.fault = null;
    await settle(b, a);
    expect(a.get().myNotes).toBe("của B");
  });

  it("this app is too old to write: it stops and says so", async () => {
    const { a, b } = await pair();
    a.tick(0);
    await a.sync();
    server.minApp = "1.1.0";
    expect(await b.sync()).toMatch(/newer version/);
    expect(b.done()).toEqual([false, false]);
  });

  it("started over: everything is compared again, then sent", async () => {
    const { a, b } = await pair();
    b.mine("chỉ ở B");
    server.wipe("e2");
    const next = (c: typeof a) => {
      c.recheck = () => (c.keys = { ...c.keys!, epoch: "e2" });
    };
    next(a);
    next(b);
    await settle(a, b);
    expect(server.parts.size).toBe(1);
    expect(a.get().myNotes).toBe("chỉ ở B");
    expect([a.ids(), b.ids()].map((x) => x.length)).toEqual([1, 1]);
  });

  it("the answer to an edit is lost, then the meeting is deleted elsewhere: sending it again does not bring it back", async () => {
    const { a, b } = await pair();
    b.mine("một");
    server.fault = (call, done) => {
      if (call === "put mine" && done) offline();
    };
    await b.sync();
    server.fault = null;
    await a.sync();
    expect(a.get().myNotes).toBe("một");
    a.remove();
    await a.sync();
    await settle(b, a);
    expect([a.ids(), b.ids()]).toEqual([[], []]);
    expect(b.engine.deleted()).toHaveLength(1);
  });

  describe("sync ended on this computer", () => {
    it("on again: edits of both sides meet, a deletion elsewhere arrives, nothing is doubled", async () => {
      const { a, b } = await pair();
      const on = b.off();
      expect(b.engine.status).toBeNull();
      a.tick(0);
      b.mine("viết lúc tắt");
      server.calls = [];
      await b.engine.run();
      expect(server.calls).toEqual([]);
      on();
      await settle(b, a);
      expect(a.get().myNotes).toBe("viết lúc tắt");
      expect(b.done()[0]).toBe(true);
      expect([a.ids(), b.ids()].map((x) => x.length)).toEqual([1, 1]);
      const again = b.off();
      a.remove();
      await a.sync();
      again();
      await settle(b, a);
      expect(b.ids()).toEqual([]);
    });

    it("deleted here while off: only here, and it comes back", async () => {
      const { a, b } = await pair();
      const on = b.off();
      const uid = b.uid();
      expect([b.engine.isSynced(uid), b.engine.wasSynced(uid)]).toEqual([false, true]);
      b.remove();
      b.restart();
      on();
      await settle(b, a);
      expect(shown(b)).toEqual(shown(a));
      expect([b.engine.isSynced(uid), b.engine.wasSynced(uid)]).toEqual([true, false]);
      // Signed out is not off: what is deleted then is deleted everywhere.
      const { keys } = b;
      b.keys = null;
      expect(b.engine.isSynced(uid)).toBe(true);
      b.remove();
      b.keys = keys;
      await settle(b, a);
      expect(a.ids()).toEqual([]);
    });

    it("in the middle of a pass: it stops, and turning it on again finishes", async () => {
      const { a, b } = await pair();
      const mine = () => server.parts.get(a.uid())!.get("mine")!.revision;
      const before = mine();
      a.mine("một");
      let on: (() => void) | null = null;
      server.fault = (call, done) => {
        if (call === "put mine" && done) on ??= a.off();
      };
      await a.engine.run();
      server.fault = null;
      on!();
      await settle(a, b);
      expect(b.get().myNotes).toBe("một");
      expect(mine()).toBe(before + 1); // sent again as the same write
    });

    it("everything was deleted meanwhile: on again, it is sent anew; what was deleted here stays deleted", async () => {
      const { a, b } = await pair();
      a.record("2026-01-02-0900");
      await settle(a, b);
      const [onA, onB] = [a.off(true), b.off(true)];
      server.wipe("e2");
      const gone = a.remove("2026-01-02-0900");
      expect(a.engine.wasSynced(gone)).toBe(false);
      onA({ epoch: "e2" });
      await a.sync();
      expect([...server.parts.keys()]).toEqual([a.uid()]);
      // B still had it: a copy the user did not delete there.
      onB({ epoch: "e2" });
      await settle(b, a);
      expect([a.ids().length, b.ids().length]).toEqual([2, 2]);
    });

    it("kept only on another computer meanwhile: the recording here never goes to the Trash", async () => {
      const { a, b } = await pair();
      const on = a.off();
      const { uid } = b.meta();
      updateSession(b.dir(), { localOnly: true });
      await b.sync();
      expect(server.items.get(uid!)!.keptBy).toBe("dev-B");
      on();
      await a.sync();
      expect(a.trashed()).toEqual([]);
      expect(a.mark()).toBe("kept");
      expect(fs.existsSync(path.join(a.dir(), "me.opus"))).toBe(true);
      // The other copy is deleted, then "Sync this meeting" here: it goes to the server again, and comes back there.
      b.remove();
      await b.sync();
      expect(await a.engine.syncAgain(uid!)).toBeNull();
      await settle(a, b);
      expect([a.mark(), b.mark(), b.meta().localOnly]).toEqual([null, null, undefined]);
      expect(shown(b)).toEqual(shown(a));
      expect(server.parts.get(uid!)!.has("info")).toBe(true);
    });
  });

  it("signed out while the server answers: nothing is written", async () => {
    const { a, b } = await pair();
    a.tick(0);
    await a.sync();
    const keys = b.keys;
    server.fault = (call, done) => {
      if (done && call.startsWith("fetch")) b.keys = null;
    };
    await b.engine.run();
    expect(b.done()).toEqual([false, false]);
    server.fault = null;
    b.keys = keys;
    await b.sync();
    expect(b.done()).toEqual([true, false]);
  });
});

describe("deleting", () => {
  it("deleted on one: in the Trash on the other, the recording too; restored: the notes are back on both", async () => {
    const { a, b } = await pair();
    await settle(a, b);
    const uid = b.remove();
    await b.sync();
    await a.sync();
    expect(a.ids()).toEqual([]);
    expect(a.trashed()).toEqual(["2026-01-01-1600", "2026-01-01-1600.md", "2026-01-01-1600.note.json"]);
    expect(fs.existsSync(path.join(a.trash, "2026-01-01-1600", "me.opus"))).toBe(true);
    for (const c of [a, b]) expect(c.engine.deleted()).toMatchObject([{ uid, title: "Tiêu đề AI" }]);
    // A computer set up later can restore it too.
    const c = computer("C");
    await c.sync();
    expect(c.engine.deleted()).toMatchObject([{ uid, title: "Tiêu đề AI" }]);
    expect(await c.engine.restore(uid)).toBeNull();
    await settle(a, b, c);
    for (const x of [a, b, c]) expect(x.get().summary).toContain("báo giá");
    // Its own recording is in its own Trash: not "on another computer".
    expect(a.get()).toMatchObject({ audio: [], recordedOn: null });
    expect(b.engine.deleted()).toEqual([]);
  });

  it("deleted while offline, or signed out: sent later, not fetched again", async () => {
    const { a, b } = await pair();
    server.fault = offline;
    const keys = b.keys;
    b.keys = null;
    b.remove();
    b.keys = keys;
    b.restart();
    await b.sync();
    server.fault = null;
    await b.sync();
    expect(b.ids()).toEqual([]);
    await a.sync();
    expect(a.ids()).toEqual([]);
  });

  it("deleted here, edited there: the edit wins, whichever arrives first", async () => {
    for (const first of ["edit", "deletion"]) {
      server = new SyncServer();
      const [a, b] = [computer(`A-${first}`), computer(`B-${first}`)];
      a.record();
      await a.sync();
      await b.sync();
      a.remove();
      b.mine("còn cần");
      for (const c of first === "edit" ? [b, a] : [a, b]) await c.sync();
      await settle(a, b);
      for (const c of [a, b]) expect(c.get().myNotes).toBe("còn cần");
      expect(a.get().audio).toEqual([]);
      expect(a.notices).toHaveLength(first === "edit" ? 1 : 0);
    }
  });

  it("a computer that was off for months: deleted there too, or sent again as a whole when it was edited", async () => {
    const { a, b } = await pair();
    a.remove();
    await a.sync();
    server.purge();
    b.tick(0);
    await settle(b, a);
    expect(a.done()).toEqual([true, false]);
    a.remove();
    await a.sync();
    server.purge();
    await b.sync();
    expect(b.ids()).toEqual([]);
    expect(await b.engine.restore([...findUid(server)][0]!)).toMatch(/no longer/);
  });
  const findUid = (s: SyncServer) => s.items.keys();

  it("its folder is put back from the Trash: the meeting is back everywhere, with the recording here", async () => {
    const { a, b } = await pair();
    a.remove();
    await settle(a, b);
    expect(b.ids()).toEqual([]);
    fs.renameSync(path.join(a.trash, "2026-01-01-1600"), path.join(a.root, "2026-01-01-1600"));
    await settle(a, b);
    expect(a.get()).toMatchObject({ audio: ["me"], summary: expect.stringContaining("báo giá") });
    expect(b.get()).toMatchObject({ recordedOn: "A", title: "Tiêu đề AI" });
  });

  it("restored, then its folder put back too: one meeting, with the recording and what was edited meanwhile", async () => {
    const { a, b } = await pair();
    const uid = a.remove();
    await a.sync();
    await a.engine.restore(uid);
    a.mine("sau khi khôi phục");
    await settle(a, b);
    fs.renameSync(path.join(a.trash, "2026-01-01-1600"), path.join(a.root, "2026-01-01-1600 2"));
    await settle(a, b);
    expect(fs.readdirSync(a.root)).toEqual(["2026-01-01-1600"]);
    expect(a.get()).toMatchObject({ audio: ["me"], myNotes: "sau khi khôi phục" });
    expect(a.done()).toEqual([false, false]);
  });

  it("the app quits between asking and the Trash: the deletion is finished later", async () => {
    const { a, b } = await pair();
    a.engine.deleting(a.uid());
    a.restart();
    await settle(a, b);
    expect([a.ids(), b.ids()]).toEqual([[], []]);
    expect(a.trashed()).toHaveLength(3);
  });

  it("the files could not be moved: the meeting stays, everywhere", async () => {
    const { a, b } = await pair();
    a.engine.deleting(a.uid());
    await a.sync();
    a.engine.deletedHere(a.uid(), false);
    await settle(a, b);
    expect([a.ids(), b.ids()].map((x) => x.length)).toEqual([1, 1]);
  });
});

describe("keep only on this computer", () => {
  const keep = (c: ReturnType<typeof computer>, on = true) => updateSession(c.dir(), { localOnly: on || undefined });

  it("set before it was ever sent: the server never hears of it", async () => {
    const a = computer("A");
    a.record("2026-01-01-1600", [version("v1")], { localOnly: true });
    await settle(a);
    a.tick(0);
    await a.sync();
    expect([server.parts.size, server.items.size]).toEqual([0, 0]);
    expect(a.mark()).toBe("local-only");
    keep(a, false);
    await a.sync();
    expect(server.parts.size).toBe(1);
  });

  it("already synced: gone from the server at once, in the Trash on the others; undone: back", async () => {
    const { a, b } = await pair();
    keep(a);
    server.fault = offline;
    await a.sync();
    expect(a.mark()).toBe("keeping");
    server.fault = null;
    await settle(a, b);
    expect(a.mark()).toBe("local-only");
    expect(server.parts.get(a.uid())).toBeUndefined();
    expect(b.ids()).toEqual([]);
    expect(b.trashed()).toHaveLength(3);
    expect(b.engine.deleted()).toEqual([]);
    a.tick(0);
    await a.sync();
    expect(server.parts.get(a.uid())).toBeUndefined();
    keep(a, false);
    await settle(a, b);
    expect(b.done()).toEqual([true, false]);
  });

  it("kept and synced again while another computer was sending a new version: that version arrives as a whole", async () => {
    const { a, b } = await pair();
    const other = computer("C");
    other.record("2026-01-05-0900");
    await other.sync(); // something else on the server, not to be asked for again
    await b.sync();
    const n = b.note();
    n.summaries = [...n.summaries, version("v2", { createdAt: "2026-01-02T10:00:00.000Z", llmModel: "x" })];
    selectSummaryVersion(n, 1);
    notes.save(b.meta("2026-01-01-1600").note!, n, "");
    let sent = "";
    server.fault = (call, done) => {
      if (done && call.startsWith("put")) sent = call;
      else if (sent) offline();
    };
    await b.sync();
    server.fault = null;
    expect(sent).toBe("put transcript/v2");
    const uid = a.uid("2026-01-01-1600");
    updateSession(a.dir("2026-01-01-1600"), { localOnly: true });
    await a.sync();
    expect(server.parts.has(uid)).toBe(false);
    updateSession(a.dir("2026-01-01-1600"), { localOnly: undefined });
    await a.sync();
    server.calls = [];
    await b.sync();
    expect(server.calls.filter((x) => x.includes("fetch")).length).toBeLessThan(4);
    await settle(b, a);
    expect(a.note("2026-01-01-1600").summaries.map((v) => [v.id, v.segments?.length])).toEqual([
      ["v1", 2],
      ["v2", 2],
    ]);
  });

  it("another computer with unsent edits keeps its copy and says so", async () => {
    const { a, b } = await pair();
    keep(a);
    await a.sync();
    b.mine("chưa gửi");
    await settle(b, a);
    expect(b.get().myNotes).toBe("chưa gửi");
    expect(b.mark()).toBe("kept");
    expect(b.trashed()).toEqual([]);
    keep(a, false);
    await settle(a, b);
    expect(a.get().myNotes).toBe("chưa gửi");
    expect([a.mark(), b.mark()]).toEqual([null, null]);
  });

  it("edits already on the server come first", async () => {
    const { a, b } = await pair();
    b.mine("của B");
    await b.sync();
    keep(a);
    await settle(a, b);
    expect(a.get().myNotes).toBe("của B");
    expect(b.ids()).toEqual([]);
  });

  it("the synced data is deleted and started over: still not sent", async () => {
    const { a } = await pair();
    keep(a);
    await a.sync();
    server.wipe("e2");
    a.keys = { ...a.keys!, epoch: "e2" };
    await settle(a);
    expect(server.items.size).toBe(0);
    expect(a.meta().localOnly).toBe(true);
  });

  it("the local state is lost: still kept", async () => {
    const { a } = await pair();
    keep(a);
    await a.sync();
    updateSession(a.dir(), { localOnly: undefined });
    fs.rmSync(path.join(tmp, "A", "sync"), { recursive: true });
    a.restart();
    await settle(a);
    expect(a.meta().localOnly).toBe(true);
  });
});

describe("folders, terms, fixes, templates, contacts", () => {
  const F1 = "faaaaaa";
  const F2 = "fbbbbbb";
  const names = (c: ReturnType<typeof computer>) => c.library().folders.map((f) => f.name);
  const terms = (c: ReturnType<typeof computer>) => c.lib.glossary.terms();
  const tpl = (id: string, rules: string) => ({ id, name: "Mẫu", hint: "", sections: [], rules });

  it("all of it is the same on the other computer, also what is removed; encrypted, and only once something changed", async () => {
    const [a, b] = [computer("A"), computer("B")];
    a.folder(F1, "Dự án mật", "daily");
    a.lib.glossary.addTerm("Skytalk");
    a.lib.glossary.deleteTerm("KPI");
    a.lib.glossary.ignore("bỏ qua");
    a.lib.lexicon.addVariant("Skytalk", "sờ cai tóc");
    a.lib.templates.save([tpl("daily", "luật riêng")]);
    a.contact("Lan Bí Mật", 30);
    await settle(a, b);
    expect(b.library()).toEqual(a.library());
    expect(terms(b)).toEqual(["deadline", "Skytalk"]);
    expect(b.libraryChanges).toBeGreaterThan(0);
    expect(fs.statSync(b.file("voices.json")).mode & 0o777).toBe(0o600);
    for (const s of ["Dự án", "Skytalk", "luật", "Lan", "bỏ qua"]) expect(server.dump()).not.toContain(Buffer.from(s).toString("latin1"));

    b.folder(F1, null);
    b.lib.voices.save({ ...b.lib.voices.load(), voices: [] });
    b.lib.templates.save([]);
    b.lib.glossary.unignore("bỏ qua");
    await settle(b, a);
    expect(a.library()).toEqual(b.library());
    expect(a.library()).toMatchObject({ folders: [], contacts: [], templates: [] });
    // Nothing of the user's is on a third one: it only takes.
    const c = computer("C");
    server.calls = [];
    await c.sync();
    expect(server.calls.filter((x) => x.includes("put"))).toEqual([]);
    expect(terms(c)).toEqual(["deadline", "Skytalk"]);
  });

  it("a computer with nothing of its own sends nothing", async () => {
    const a = computer("A");
    await a.sync();
    expect(server.parts.size).toBe(0);
    expect(fs.existsSync(a.file("folders.json"))).toBe(false);
  });

  it("edits on both meet, a meeting keeps its folder", async () => {
    const [a, b] = [computer("A"), computer("B")];
    a.folder(F1, "Nhóm A");
    a.record(undefined, undefined, { folder: F1 });
    await settle(a, b);
    expect([b.meta().folder, names(b)]).toEqual([F1, ["Nhóm A"]]);
    a.folder(F2, "Nhóm B");
    b.folder(F1, "Nhóm A mới");
    a.lib.glossary.addTerm("từ A");
    b.lib.glossary.addTerm("từ B");
    await settle(a, b);
    expect(b.library()).toEqual(a.library());
    expect(names(a).sort()).toEqual(["Nhóm A mới", "Nhóm B"]);
    expect(terms(a)).toEqual(expect.arrayContaining(["từ A", "từ B"]));
  });

  it("both had data before: one folder and one contact per name, the meetings and notes point to it", async () => {
    const [a, b] = [computer("A"), computer("B")];
    a.folder(F1, "Kinh doanh");
    b.folder(F2, "kinh doanh");
    a.contact("Lan", 10, "a-lan");
    b.record("2026-01-02-0900", undefined, { folder: F2 });
    nameSpeaker(b.root, b.ids()[0]!, "S1", "Lan", b.voices);
    const old = b.note().speakers![0]!.voiceId;
    await a.sync();
    b.busy.add(b.ids()[0]!); // being recorded into the folder: its session.json is not ours
    await b.sync();
    expect([names(b), b.meta().folder]).toEqual([["kinh doanh"], F2]);
    b.busy.clear();
    await settle(b, a);
    for (const c of [a, b]) {
      expect([names(c), c.meta().folder]).toEqual([["Kinh doanh"], F1]);
      expect(c.library().contacts.map((v) => [v.id, v.name])).toEqual([["a-lan", "Lan"]]);
      expect([c.note().speakers![0]!.voiceId, old === "a-lan"]).toEqual(["a-lan", false]);
      expect(c.note().summaries[0]!.speakers![0]!.voiceId).toBe("a-lan");
    }
  });

  it("a contact renamed on one: the notes kept only on the other say it too", async () => {
    const [a, b] = [computer("A"), computer("B")];
    b.record();
    nameSpeaker(b.root, b.ids()[0]!, "S1", "Lan", b.voices);
    updateSession(b.dir(), { localOnly: true });
    await settle(b, a);
    const v = a.lib.voices.load();
    v.voices[0]!.name = "Lan Anh";
    a.lib.voices.save(v);
    await settle(a, b);
    expect(b.get().speakers[0]!.display).toBe("Lan Anh");
    expect(b.get().summary).toContain("(Lan Anh)");
  });

  it("no answer, broken off, restarted: at every single request, nothing is lost or doubled", { timeout: 30_000 }, async () => {
    for (let at = 0; at < 40; at++) {
      for (const done of [false, true]) {
        server = new SyncServer();
        const [a, b] = [computer(`A${at}${done}`), computer(`B${at}${done}`)];
        a.folder(F1, "A");
        a.contact("Lan", 5, "x");
        b.folder(F2, "a");
        b.contact("lan", 9, "y");
        b.lib.glossary.addTerm("từ B");
        await a.sync();
        let n = 0;
        server.fault = (_c, d) => {
          if (d === done && n++ === at) offline();
        };
        await b.sync();
        const hit = n > at;
        server.fault = null;
        b.lib.glossary.addTerm("sau đó");
        b.restart();
        await settle(b, a);
        expect(b.library()).toEqual(a.library());
        expect(a.library()).toMatchObject({ folders: [{ id: F1, name: "A" }], contacts: [{ id: "x", name: "Lan", sec: 9 }] });
        expect(terms(a)).toEqual(["KPI", "deadline", "từ B", "sau đó"]);
        if (!hit && done) return;
      }
    }
    throw new Error("never ran to the end");
  });

  it("a file is gone or the local state is lost: nothing is deleted", async () => {
    const [a, b] = [computer("A"), computer("B")];
    a.folder(F1, "A");
    a.contact("Lan", 5);
    a.lib.glossary.deleteTerm("KPI");
    await settle(a, b);
    expect(terms(b)).toEqual(["deadline"]);
    const was = a.library();
    fs.rmSync(b.file("folders.json"));
    fs.rmSync(b.file("voices.json"));
    fs.rmSync(b.file("glossary.json"));
    await settle(b, a);
    expect([a.library(), b.library()]).toEqual([was, was]);
    fs.rmSync(b.file("sync"), { recursive: true });
    b.restart();
    b.folder(F2, "B");
    await settle(b, a);
    expect(names(a)).toEqual(["A", "B"]);
  });

  it("a file that cannot be read is neither sent nor replaced, and said; the rest syncs", async () => {
    const [a, b] = [computer("A"), computer("B")];
    a.folder(F1, "A");
    await settle(a, b);
    for (const broken of ["{", JSON.stringify({ version: 1, folders: [{ id: F1, name: "" }] })]) {
      fs.writeFileSync(b.file("folders.json"), broken);
      a.folder(F2, `A${broken.length}`);
      a.lib.glossary.addTerm(`t${broken.length}`);
      await a.sync();
      expect(await b.sync()).toMatch(/cannot be read/);
      expect(fs.readFileSync(b.file("folders.json"), "utf8")).toBe(broken);
      expect(terms(b)).toContain(`t${broken.length}`);
    }
    fs.rmSync(b.file("folders.json"));
    expect(await b.sync()).toBeNull();
    await settle(a, b);
    expect(b.library()).toEqual(a.library());
    expect(names(a)).toHaveLength(2);
  });

  it("written by a newer app: left alone here and there, read after an update", async () => {
    const [a, b] = [computer("A"), computer("B")];
    a.folder(F1, "A");
    await settle(a, b);
    const p = server.parts.get("library")!.get("folders")!;
    const put = async (content: object) => {
      const at = { workspaceId: "w", item: "library", part: "folders", revision: p.revision + 1 };
      const key = Buffer.from(KEY, "base64");
      Object.assign(p, { revision: at.revision, seq: ++server.seq, writeId: "n", content: await encodePart(key, at, content) });
    };
    await put({ schema: 2, folders: "?" });
    b.folder(F2, "B");
    b.lib.glossary.addTerm("x");
    expect(await b.sync()).toMatch(/newer version/);
    expect(await b.sync()).toMatch(/newer version/);
    expect([names(b), p.writeId]).toEqual([["A", "B"], "n"]);
    await a.sync();
    expect(terms(a)).toContain("x");
    // An update reads it.
    await put({ schema: 1, folders: [{ id: F1, name: "mới", color: "red" }] });
    b.restart();
    await settle(b, a);
    expect(names(a)).toEqual(["mới", "B"]);
    b.folder(F1, "sửa");
    await settle(b, a);
    expect(a.lib.folders.root()).toMatchObject({ folders: expect.arrayContaining([{ id: F1, name: "sửa", color: "red" }]) });
  });

  it("the server has nothing any more: sent again as a whole", async () => {
    const [a, b] = [computer("A"), computer("B")];
    a.folder(F1, "A");
    await settle(a, b);
    server.wipe("e2");
    a.keys = { ...a.keys!, epoch: "e2" };
    b.keys = { ...b.keys!, epoch: "e2" };
    a.folder(F1, null);
    a.folder(F2, "A2");
    await settle(b, a);
    // Without a common past nothing is dropped.
    expect(names(a).sort()).toEqual(["A", "A2"]);
    expect(b.library()).toEqual(a.library());
  });

  it("Pro ended: what others changed arrives, own edits are not sent", async () => {
    const [a, b] = [computer("A"), computer("B", { feature: "available" })];
    a.folder(F1, "A");
    await settle(a, b);
    b.features.sync = "expired";
    a.folder(F1, "A2");
    b.folder(F2, "B");
    await a.sync();
    expect(await b.sync()).toMatch(/has ended/);
    expect(names(b).sort()).toEqual(["A2", "B"]);
    await a.sync();
    expect(names(a)).toEqual(["A2"]);
    b.features.sync = "available";
    await settle(b, a);
    expect(names(a)).toEqual(["A2", "B"]);
  });

  it("another account: neither sent nor mixed before the user says so", async () => {
    const a = computer("A");
    a.folder(F1, "của tài khoản 1");
    await a.sync();
    server = new SyncServer();
    const b = computer("B");
    b.folder(F2, "của tài khoản 2");
    await b.sync();
    a.keys = { ...a.keys!, userId: "u2" };
    a.restart();
    await a.sync();
    await a.sync();
    expect(names(a)).toEqual(["của tài khoản 1"]);
    expect(a.engine.status).toMatchObject({ excluded: 0, libraryExcluded: true });
    a.engine.include();
    await settle(a, b);
    expect(a.engine.status).toMatchObject({ libraryExcluded: false });
    expect(names(b)).toEqual(["của tài khoản 2", "của tài khoản 1"]);
  });
});

describe("API keys", () => {
  const two = async () => {
    const [a, b] = [computer("A"), computer("B")];
    a.apiKey("anthropic", "sk-ant-bimat-1");
    await settle(a, b);
    expect(b.apiKeys).toEqual({ anthropic: "sk-ant-bimat-1" });
    return { a, b };
  };

  it("arrive on the other computer; replaced or removed there, here too", async () => {
    const { a, b } = await two();
    b.apiKey("anthropic", "sk-ant-bimat-2");
    b.apiKey("soniox", "sx");
    await settle(b, a);
    expect(a.apiKeys).toEqual({ anthropic: "sk-ant-bimat-2", soniox: "sx" });
    a.apiKey("anthropic", null);
    await settle(a, b);
    expect(b.apiKeys).toEqual({ soniox: "sx" });
  });

  it("are readable neither on the server nor in any file of sync, also when an answer is lost", async () => {
    const { a, b } = await two();
    a.apiKey("anthropic", "sk-ant-bimat-2");
    server.fault = (call, done) => {
      if (done && call.startsWith("put")) offline();
    };
    await a.sync();
    server.fault = null;
    const files = [a, b].flatMap((c) =>
      fs
        .readdirSync(path.join(tmp, c.name, "sync"), { recursive: true, withFileTypes: true })
        .filter((f) => f.isFile())
        .map((f) => fs.readFileSync(path.join(f.parentPath, f.name), "utf8")),
    );
    expect(files.length).toBeGreaterThan(2);
    for (const text of [server.dump(), ...files, ...a.logs, ...b.logs]) expect(text).not.toContain("bimat");
    await settle(a, b);
    expect([a.apiKeys, b.apiKeys]).toEqual([{ anthropic: "sk-ant-bimat-2" }, { anthropic: "sk-ant-bimat-2" }]);
  });

  it("sent without an answer, then removed or replaced: the user's last word counts", async () => {
    for (const last of [null, "sk-ant-3"]) {
      server = new SyncServer();
      const [a, b] = [computer(`A${last}`), computer(`B${last}`)];
      a.apiKey("anthropic", "sk-ant-2");
      server.fault = (call, done) => {
        if (done && call.startsWith("put")) offline();
      };
      await a.sync();
      server.fault = null;
      a.apiKey("anthropic", last);
      await settle(a, b);
      for (const c of [a, b]) expect(c.apiKeys).toEqual(last ? { anthropic: last } : {});
    }
  });

  it("missing for another reason than the user removing them: nothing is removed elsewhere", async () => {
    const { a, b } = await two();
    b.loseSecrets();
    await settle(b, a);
    expect([a.apiKeys, b.apiKeys]).toEqual([{ anthropic: "sk-ant-bimat-1" }, { anthropic: "sk-ant-bimat-1" }]);
    b.apiKeys = {};
    b.unreadable = ["anthropic"];
    await settle(b, a);
    expect(a.apiKeys).toEqual({ anthropic: "sk-ant-bimat-1" });
  });

  it("removed while they do not sync here: only here, and back when they do again; replaced: the new one goes on", async () => {
    const { a, b } = await two();
    b.leftOut.add("keys");
    b.apiKey("anthropic", null);
    await settle(b, a);
    expect([a.apiKeys, b.apiKeys]).toEqual([{ anthropic: "sk-ant-bimat-1" }, {}]);
    b.leftOut.clear();
    await settle(b, a);
    expect(b.apiKeys).toEqual({ anthropic: "sk-ant-bimat-1" });
    const on = b.off();
    b.apiKey("anthropic", "sk-ant-bimat-2");
    on();
    await settle(b, a);
    expect(a.apiKeys).toEqual({ anthropic: "sk-ant-bimat-2" });
  });

  it("another account turns sync on here: not sent to it before the user says so", async () => {
    const { a } = await two();
    a.keys = { ...a.keys!, userId: "u2" };
    server = new SyncServer();
    a.restart();
    await a.sync();
    expect(a.engine.status).toMatchObject({ libraryExcluded: true });
    expect(server.parts.get("library")?.has("keys") ?? false).toBe(false);
    a.engine.include();
    await a.sync();
    expect(server.parts.get("library")!.has("keys")).toBe(true);
  });

  it("without access any more: they still arrive, and are not sent", async () => {
    const { a, b } = await two();
    b.features.sync = "expired";
    a.apiKey("anthropic", "sk-ant-bimat-2");
    b.apiKey("openai", "sk-b");
    await a.sync();
    await b.sync();
    await a.sync();
    expect(b.apiKeys).toEqual({ anthropic: "sk-ant-bimat-2", openai: "sk-b" });
    expect(a.apiKeys).toEqual({ anthropic: "sk-ant-bimat-2" });
  });
});

describe("choosing what syncs", () => {
  /** Names of the parts on the server, without versions. */
  const sent = () => new Set([...server.parts.values()].flatMap((m) => [...m.keys()].map((p) => p.split("/")[0])));
  const fill = (c: ReturnType<typeof computer>) => {
    c.lib.glossary.addTerm("Skytalk");
    c.lib.lexicon.addVariant("Skytalk", "sờ cai tóc");
    c.lib.templates.save([{ id: "daily", name: "Mẫu", hint: "", sections: [], rules: "luật" }]);
    c.contact("Lan", 30);
    c.apiKey("openai", "sk-1");
    c.record();
    c.mine("ghi chú riêng");
  };

  it("left out from the start: never sent, not even the voices in a meeting; the rest is", async () => {
    const parts: Record<SyncKind, string[]> = {
      mine: ["mine"],
      terms: ["terms", "fixes"],
      templates: ["templates"],
      contacts: ["voices", "voice"],
      keys: ["keys"],
    };
    const all = Object.values(parts).flat();
    for (const kind of SYNC_KINDS) {
      server = new SyncServer();
      const a = computer(`A-${kind}`);
      a.leftOut.add(kind);
      fill(a);
      await settle(a);
      expect(sent()).toEqual(new Set(["info", "summary", "transcript", ...all.filter((p) => !parts[kind].includes(p))]));
      expect(a.mark()).toBeNull();
    }
  });

  it("everything left out: the meetings still arrive, without it", async () => {
    const [a, b] = [computer("A"), computer("B")];
    for (const k of SYNC_KINDS) b.leftOut.add(k);
    fill(a);
    await settle(a, b);
    expect(b.get().summary).toBe(a.get().summary);
    expect(b.get().myNotes).toBe("");
    expect(b.library()).toMatchObject({ contacts: [], templates: [] });
    expect(b.lib.glossary.terms()).not.toContain("Skytalk");
    expect(b.apiKeys).toEqual({});
    // Turned on: all of it comes.
    b.leftOut.clear();
    await settle(b, a);
    expect(shown(b)).toEqual(shown(a));
    expect(a.get().myNotes).toBe("ghi chú riêng");
    expect(b.library()).toEqual(a.library());
    expect(b.note().summaries![0]!.speakers![0]!.centroid).toEqual([0.6, 0.8]);
  });

  it("turned off for a while, edited on both: neither sees the other's, then they meet", async () => {
    const { a, b } = await pair();
    a.mine("chung");
    await settle(a, b);
    a.leftOut.add("mine").add("contacts");
    a.mine("chung\ntừ A");
    a.contact("Lan", 30);
    b.mine("từ B\nchung");
    b.contact("Minh", 30);
    a.tick(0);
    await settle(a, b);
    expect([a.get().myNotes, b.get().myNotes]).toEqual(["chung\ntừ A", "từ B\nchung"]);
    expect(b.done()).toEqual([true, false]);
    a.restart();
    await settle(a, b);
    a.leftOut.clear();
    await settle(a, b);
    for (const c of [a, b]) {
      expect(c.get().myNotes).toBe("từ B\nchung\ntừ A");
      expect(
        c
          .library()
          .contacts.map((v) => v.name)
          .sort(),
      ).toEqual(["Lan", "Minh"]);
    }
  });

  it("turned off in the middle of a pass, or while an answer was lost: not sent from then on", async () => {
    for (const lost of [false, true]) {
      server = new SyncServer();
      const a = computer(`A-${lost}`);
      fill(a);
      server.fault = (call, done) => {
        if (lost && call.includes("mine") && !done) offline();
        if (!lost && call.includes("summary") && done) a.leftOut.add("mine");
      };
      await a.sync();
      a.leftOut.add("mine");
      server.fault = null;
      await settle(a);
      expect(sent().has("mine")).toBe(false);
      expect(sent().has("info")).toBe(true);
      a.leftOut.clear();
      await settle(a);
      expect(sent().has("mine")).toBe(true);
    }
  });

  it("deleted on another computer: in the Trash here too, with the notes that were not synced", async () => {
    const [a, b] = [computer("A"), computer("B")];
    b.leftOut.add("mine");
    a.record();
    await settle(a, b);
    b.mine("chỉ ở B");
    a.remove();
    await settle(a, b);
    expect(b.ids()).toEqual([]);
    expect(b.trashed().length).toBeGreaterThan(0);
  });

  it("edited elsewhere in a part left out here: deleting here still deletes", async () => {
    const [a, b] = [computer("A"), computer("B")];
    b.leftOut.add("mine");
    a.record();
    await settle(a, b);
    a.mine("sửa ở A");
    await settle(a, b);
    b.remove();
    await settle(b, a);
    expect([a.ids(), b.ids(), b.notices]).toEqual([[], [], []]);
  });
});

describe("another account on the same computer", () => {
  it("its meetings are not sent before the user says so; new ones are", async () => {
    const { a } = await pair();
    server = new SyncServer();
    a.keys = { ...a.keys!, userId: "u2", workspaceId: "w2" };
    a.restart();
    await a.sync();
    expect(server.items.size).toBe(0);
    expect([a.mark(), a.engine.status!.excluded]).toEqual(["excluded", 1]);
    a.record("2026-01-05-0900", [version("v1")], { createdAt: "2026-01-05T09:00:00.000Z" });
    await a.sync();
    expect(server.items.size).toBe(1);
    a.engine.include();
    await a.sync();
    expect(server.items.size).toBe(2);
  });
});

it("a copied app home: one meeting, the account's side wins, nothing goes back and forth", async () => {
  const a = computer("A");
  a.record();
  const b = computer("B");
  fs.cpSync(a.root, b.root, { recursive: true });
  fs.cpSync(a.notesDir, b.notesDir, { recursive: true });
  a.tick(0);
  updateSession(a.dir(), { title: "của A" });
  b.tick(1);
  updateSession(b.dir(), { title: "của B" });
  await settle(a, b);
  for (const c of [a, b]) {
    expect(c.ids()).toHaveLength(1);
    expect(c.done()).toEqual([true, true]);
    expect(c.get()).toMatchObject({ title: "của A", audio: ["me"] });
  }
  expect(readUserNotes(a.dir())).toBe("");
});

/** Anything in any order on three computers, with a server that fails now and then: in the end all agree and no text is lost. */
describe("anything in any order", () => {
  const RUNS = Number(process.env.SYNC_RUNS ?? 40);
  const FROM = Number(process.env.SYNC_FROM ?? 1);
  it(`${RUNS} random histories`, { timeout: 600_000 }, async () => {
    for (let run = FROM; run < FROM + RUNS; run++) {
      let seed = run * 7919 + 1;
      const rnd = (n: number) => {
        seed = (seed * 48271) % 2147483647;
        return Math.floor((seed / 2147483647) * n);
      };
      server = new SyncServer();
      const cs = ["A", "B", "C"].map((n) => computer(`${n}${run}`));
      cs[0]!.record();
      const uid = cs[0]!.uid();
      const history: string[] = [];
      const typed: string[] = [];
      /** Words typed into lines of the summary, and not deleted by anyone. */
      const lines = new Set<string>();
      let versions = 0;
      let deleted = false;
      /** Turned off: how to turn it on again. */
      const on = new Map<string, () => void>();
      const fail = (_c: string, _d: boolean) => {
        if (rnd(12) === 0) offline();
      };
      /** Added anywhere and never removed by anyone: must be everywhere in the end. */
      const kept = { terms: new Set<string>(), contacts: new Set<string>() };
      const editLibrary = (c: ReturnType<typeof computer>, i: number) => {
        const op = rnd(8);
        const [name, n] = [["Nhóm", "Đội", "Dự án"][rnd(3)]!, rnd(3)];
        const folders = c.lib.folders.load();
        const free = !folders.some((f) => f.name === name);
        if (op === 0 && free) c.folder(`f${String(i).padStart(3, "0")}${c.name.toLowerCase().padStart(6, "0")}`, name);
        else if (op === 1 && folders[n]) c.folder(folders[n].id, free ? name : folders[n].name, rnd(2) ? "daily" : undefined);
        else if (op === 2 && folders[n]) {
          c.folder(folders[n].id, null);
        } else if (op === 3) {
          const term = `từ ${c.name} ${i}`;
          c.lib.glossary.addTerm(term);
          kept.terms.add(term);
        } else if (op === 4) {
          const all = c.lib.glossary.terms();
          const term = all[rnd(all.length)];
          if (term) c.lib.glossary.deleteTerm(term);
          kept.terms.delete(term ?? "");
        } else if (op === 5) c.lib.lexicon.addVariant("deadline", `nghe ${i}`);
        else if (op === 6) c.lib.templates.save([{ id: "daily", name: "D", hint: "", sections: [], rules: `luật ${c.name} ${i}` }]);
        else if (op === 7) {
          const s = c.lib.voices.load();
          const who = `Người ${rnd(3)}`;
          enroll(s, who, [rnd(9) + 1, rnd(9)], 5 + rnd(50));
          c.lib.voices.save(s);
          kept.contacts.add(who);
        } else return;
        history.push(`${c.name}: library ${op}`);
      };
      for (let i = 0; i < 25; i++) {
        const c = cs[rnd(3)]!;
        const here = c.ids().length > 0;
        if (rnd(3) === 0) editLibrary(c, i);
        if (rnd(6) === 0) {
          const kind = SYNC_KINDS[rnd(SYNC_KINDS.length)]!;
          if (!c.leftOut.delete(kind)) c.leftOut.add(kind);
          history.push(`${c.name}: ${c.leftOut.has(kind) ? "leaves out" : "syncs"} ${kind}`);
        }
        const op = here ? rnd(14) : 9 + rnd(5);
        const say = (s: string) => history.push(`${c.name}: ${s}`);
        if (here && rnd(3) === 0) {
          const all = c.get().summary!.split("\n");
          const line = 1 + rnd(all.length - 1);
          const [at, word] = [{ line, was: all[line]! }, `<${c.name}/${i}>`];
          const own = [...lines].filter((w) => at.was.includes(w));
          const others = all.flatMap((l, k) => (k !== line && l.startsWith("- ") ? [k] : []));
          if (others.length && rnd(3) === 0) {
            const k = others[rnd(others.length)]!;
            c.edit({ op: "move", ...at, to: { line: k, was: all[k]!, side: rnd(2) ? "before" : "after" } });
            say(`moves line ${line} to ${k}`);
          } else if (own.length && rnd(3) === 0) {
            c.edit({ op: "delete", ...at });
            for (const w of own) lines.delete(w);
            say(`deletes the line of ${own.join()}`);
          } else {
            const text = at.was.replace(/^- (\[.\] )?/, "");
            c.edit(rnd(2) ? { op: "text", ...at, text: `${text} ${word}` } : { op: "below", ...at, text: word });
            lines.add(word);
            say(`edits line ${line}: ${word}`);
          }
        }
        if (op < 2) {
          const line = `${c.name}-${i}`;
          typed.push(line);
          const old = c.get().myNotes;
          c.mine(rnd(2) ? `${old}${old && "\n"}${line}` : `${line}\n${old}`);
          say(`types ${line}`);
        } else if (op === 2) {
          const n = c.done().length;
          if (n) c.tick(rnd(n), rnd(3) > 0);
          say("ticks");
        } else if (op === 3) {
          updateSession(c.dir(), { title: `t${i}` });
          say(`title t${i}`);
        } else if (op === 4) {
          nameSpeaker(c.root, c.ids()[0]!, "S1", `Tên ${i}`, c.voices);
          say(`names ${i}`);
        } else if (op === 5) {
          const n = c.note();
          const v = version(`r${++versions}`, { createdAt: new Date(Date.UTC(2026, 1, 1, 0, i)).toISOString(), llmModel: `m${rnd(2)}` });
          n.summaries = [...n.summaries.filter((x) => x.edited || x.llmModel !== v.llmModel), v];
          selectSummaryVersion(n, n.summaries.length - 1);
          notes.save(c.meta().note!, n, c.get().myNotes);
          say(`summarizes again ${v.id}`);
        } else if (op === 6 && rnd(2)) {
          c.remove();
          deleted = true;
          say("deletes");
        } else if (op === 7 && rnd(2)) {
          const on = !c.meta().localOnly;
          updateSession(c.dir(), { localOnly: on || undefined });
          if (on) deleted = true; // other copies may go to the Trash
          say(on ? "keeps" : "releases");
        } else if (op === 8 && rnd(3) === 0) {
          fs.rmSync(path.join(tmp, c.name, "sync"), { recursive: true, force: true });
          c.restart();
          say("loses its state");
        } else if (op === 9) {
          c.restart();
          say("restarts");
        } else if (op === 13 && on.has(c.name)) {
          on.get(c.name)!();
          on.delete(c.name);
          say("on again");
        } else if (op === 13) {
          // Also in the middle of a pass.
          let calls = rnd(8);
          const off = () => {
            if (!on.has(c.name)) on.set(c.name, c.off());
          };
          server.fault = (_call, _done, device) => {
            if (device === `dev-${c.name}` && calls-- === 0) off();
          };
          if (rnd(2)) await c.engine.run();
          server.fault = null;
          off();
          say("off");
        } else {
          server.fault = rnd(2) ? fail : null;
          await Promise.all([c.engine.run(), rnd(2) ? cs[rnd(3)]!.engine.run() : null]);
          say(`syncs${server.fault ? " badly" : ""} ${JSON.stringify(c.engine.status?.problem)}`);
          server.fault = null;
        }
      }
      for (const turnOn of on.values()) turnOn();
      for (const c of cs) c.leftOut.clear();
      const why = () => `run ${run}\n${history.join("\n")}\n${cs.map((c) => c.logs.join("\n")).join("\n--\n")}`;
      // "Keep only…" is undone everywhere: then nothing keeps them from agreeing.
      for (let k = 0; k < 3; k++) {
        for (const c of cs) if (c.ids().length && c.meta().localOnly) updateSession(c.dir(), { localOnly: undefined });
        for (const c of cs) {
          await c.sync();
          if (c.ids().length && c.mark() === "kept") expect(await c.engine.syncAgain(uid)).toBeNull();
        }
      }
      try {
        await settle(...cs);
      } catch (e) {
        throw new Error(`${why()}\n${(e as Error).message}`);
      }
      for (const c of cs) {
        expect(c.library(), why()).toEqual(cs[0]!.library());
        const { folders, contacts } = c.library();
        expect(new Set(folders.map((f) => f.name.toLowerCase())).size, why()).toBe(folders.length);
        expect(new Set(contacts.map((v) => v.name)).size, why()).toBe(contacts.length);
        expect(c.lib.glossary.terms(), why()).toEqual(expect.arrayContaining([...kept.terms]));
        expect(
          contacts.map((v) => v.name),
          why(),
        ).toEqual(expect.arrayContaining([...kept.contacts].filter((n) => n.startsWith("Người"))));
      }
      const have = cs.filter((c) => c.ids().length);
      expect([0, 3], why()).toContain(have.length);
      if (!deleted) expect(have, why()).toHaveLength(3);
      for (const c of have) {
        expect(c.ids(), why()).toHaveLength(1);
        expect(c.uid(), why()).toBe(uid);
        expect(shown(c), why()).toEqual(shown(have[0]!));
        const all = c
          .note()
          .summaries.map((v) => v.summary)
          .join("\n");
        if (!deleted) for (const w of lines) expect(all, `${w}: ${why()}`).toContain(w);
        const mine = c.get().myNotes.split("\n");
        for (const l of typed) {
          if (!deleted) expect(mine, `${l}: ${why()}`).toContain(l);
          expect(mine.filter((x) => x === l).length, `${l}: ${why()}`).toBeLessThan(2);
        }
      }
      for (const c of all.splice(0)) c.engine.stop();
      for (const c of cs) fs.rmSync(path.join(tmp, c.name), { recursive: true, force: true });
    }
  });
});
