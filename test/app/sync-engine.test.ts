/** Meetings on two computers, in temp folders, through a server that can fail in every way (test/helpers/sync-server.ts). */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SyncEngine, type SyncKeys } from "../../src/app/sync-engine.js";
import { findMeetings } from "../../src/app/sync-files.js";
import { type MeetingDetail, getMeeting, listMeetings, nameSpeaker, setMeetingTodo, writeMyNotes } from "../../src/app/meetings.js";
import { NoteRepo } from "../../src/adapters/storage/notes.js";
import { readSession, readUserNotes, updateSession, writeSession } from "../../src/adapters/storage/sessions.js";
import { VoiceRepo } from "../../src/adapters/storage/voices.js";
import { emptyStats, type NoteJson, type SessionMeta, type SummaryVersion } from "../../src/core/data.js";
import type { FeatureState } from "../../src/core/cloud.js";
import { selectSummaryVersion } from "../../src/domain/output/markdown.js";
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

const all: { engine: SyncEngine }[] = [];
function computer(name: string, o: { feature?: FeatureState } = {}) {
  const base = path.join(tmp, name);
  const [root, notesDir, trash] = ["rec", "notes", "trash"].map((x) => path.join(base, x)) as [string, string, string];
  for (const d of [root, notesDir, trash]) fs.mkdirSync(d, { recursive: true });
  const toTrash = (f: string) => {
    fs.rmSync(path.join(trash, path.basename(f)), { recursive: true, force: true });
    fs.renameSync(f, path.join(trash, path.basename(f)));
  };
  const c = {
    name,
    root,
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
    features: { sync: o.feature ?? ("available" as FeatureState) },
    busy: new Set<string>(),
    editing: null as string | null,
    notices: [] as string[],
    logs: [] as string[],
    voices: new VoiceRepo(path.join(base, "voices.json"), "m"),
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
  it("no answer, broken off, restarted in the middle: at every single request, nothing is lost or doubled", async () => {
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
      let versions = 0;
      let deleted = false;
      const fail = (_c: string, _d: boolean) => {
        if (rnd(12) === 0) offline();
      };
      for (let i = 0; i < 25; i++) {
        const c = cs[rnd(3)]!;
        const here = c.ids().length > 0;
        const op = here ? rnd(13) : 9 + rnd(4);
        const say = (s: string) => history.push(`${c.name}: ${s}`);
        if (op < 2) {
          const line = `${c.name}-${i}`;
          typed.push(line);
          const old = c.get().myNotes;
          c.mine(rnd(2) ? `${old}${old && "\n"}${line}` : `${line}\n${old}`);
          say(`types ${line}`);
        } else if (op === 2) {
          c.tick(rnd(2), rnd(3) > 0);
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
          n.summaries = [...n.summaries.filter((x) => x.llmModel !== v.llmModel), v];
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
        } else {
          server.fault = rnd(2) ? fail : null;
          await Promise.all([c.sync(), rnd(2) ? cs[rnd(3)]!.sync() : null]);
          say(`syncs${server.fault ? " badly" : ""} ${JSON.stringify(c.engine.status!.problem)}`);
          server.fault = null;
        }
      }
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
      const have = cs.filter((c) => c.ids().length);
      expect([0, 3], why()).toContain(have.length);
      if (!deleted) expect(have, why()).toHaveLength(3);
      for (const c of have) {
        expect(c.ids(), why()).toHaveLength(1);
        expect(c.uid(), why()).toBe(uid);
        expect(shown(c), why()).toEqual(shown(have[0]!));
        const lines = c.get().myNotes.split("\n");
        for (const l of typed) {
          if (!deleted) expect(lines, `${l}: ${why()}`).toContain(l);
          expect(lines.filter((x) => x === l).length, `${l}: ${why()}`).toBeLessThan(2);
        }
      }
      for (const c of all.splice(0)) c.engine.stop();
      for (const c of cs) fs.rmSync(path.join(tmp, c.name), { recursive: true, force: true });
    }
  });
});
