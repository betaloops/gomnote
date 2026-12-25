/** Merging a meeting changed on two computers, and a meeting's files ↔ the parts that are sent. */
import { describe, expect, it } from "vitest";
import { emptyStats, type NoteJson, type SessionMeta, type SummaryVersion } from "../../src/core/data.js";
import { parsePart, NewerPartError, type Contents } from "../../src/core/schema/sync.js";
import type { MeetingSpeaker } from "../../src/core/types.js";
import { listTodos } from "../../src/domain/output/todos.js";
import { updateShown, selectSummaryVersion } from "../../src/domain/output/markdown.js";
import { mergeMeeting, mergeText, same } from "../../src/domain/sync/merge.js";
import { toContents, toFiles, versionIds, withSkipped, type MeetingFiles } from "../../src/domain/sync/parts.js";

const A = { id: "dev-a", name: "A" };
const layers = { prompt: true, lexicon: true, refine: true, summary: true };
const speaker = (id: string, name: string | null): MeetingSpeaker => ({
  id,
  track: "them",
  label: `Người mới ${id.slice(1)}`,
  name,
  voiceId: name ? `v-${name}` : null,
  similarity: 0.5,
  sec: 10,
  clip: { start: 1, end: 2 },
  centroid: [0.1, 0.2],
});
const version = (id: string, at: string, o: Partial<SummaryVersion> = {}): SummaryVersion => ({
  id,
  llmModel: "local:q",
  createdAt: `2026-01-0${at}T10:00:00.000Z`,
  summary: "## Việc cần làm\n- [ ] (Người mới 1) gửi báo giá\n- [ ] (Người mới 2) đặt phòng",
  title: `Title ${id}`,
  segments: [{ id: "s1", track: "them", start: 0, end: 2, text: `text ${id}`, speaker: "S1" }],
  speakers: [speaker("S1", null), speaker("S2", null)],
  asrModel: "whisper-local:large-v3",
  warnings: ["local only"],
  layers,
  clips: id,
  terms: ["KPI"],
  ...o,
});
function meeting(versions = [version("v1", "1")], meta: Partial<SessionMeta> = {}): MeetingFiles {
  const note = {
    version: 1,
    title: "Title v1",
    date: "2026-01-01T09:00:00.000Z",
    durationSec: 60,
    asrModel: "",
    llmModel: null,
    layers,
    warnings: [],
    summary: null,
    segments: [],
    sources: ["/Users/someone/rec/me.opus"],
    promptTerms: ["KPI"],
    summaries: versions,
  } as NoteJson;
  selectSummaryVersion(note, versions.length - 1);
  return {
    meta: {
      version: 1,
      app: "x",
      id: "2026-01-01-1600",
      uid: "u",
      createdAt: "2026-01-01T09:00:00.000Z",
      status: "done",
      language: "vi",
      terms: ["KPI", "budget"],
      autoTitle: "Title v1",
      parts: [{ n: 0, startEpochMs: 1000, endEpochMs: 61_400 }],
      warnings: [],
      align: { me: emptyStats(), them: emptyStats() },
      ...meta,
    },
    note,
    mine: "một\nhai\nba",
  };
}
const contents = (f: MeetingFiles) => toContents(f, { computer: A });
const files = (c: Contents, here: MeetingFiles | null = null) => {
  const b = toFiles(c, here, { id: "2026-01-01-1600", uid: "u", device: "dev-b" });
  if (!b) throw new Error("nothing to show");
  return b;
};
/** One computer's edit of the shown version. */
function edit(f: MeetingFiles, run: (n: NoteJson, m: SessionMeta) => void): Contents {
  const c = structuredClone(f);
  run(c.note!, c.meta);
  return contents(c);
}
const tick = (i: number) => (n: NoteJson) => {
  let k = -1;
  updateShown(n, { summary: n.summary!.replace(/\[ \]/g, (m) => (++k === i ? "[x]" : m)) });
};
const name = (id: string, to: string) => (n: NoteJson) => {
  const s = n.speakers!.find((x) => x.id === id)!;
  const summary = n.summary!.replaceAll(s.name ?? s.label, to);
  updateShown(n, { speakers: n.speakers!.map((x) => (x.id === id ? { ...x, name: to, voiceId: `v-${to}` } : x)), summary });
};
const done = (c: Contents, v = "v1") => listTodos(c[`summary/${v}`]!.summary!).map((t) => t.done);

describe("files ↔ parts", () => {
  it("what is written gives the same parts again, on a new computer and on the one that recorded", () => {
    for (const f of [
      meeting(),
      meeting([version("v1", "1"), version("v2", "2", { template: "daily", templateName: "Daily", llmModel: "x" })], {
        title: "Mine",
        folder: "f1",
      }),
      meeting([
        version("v1", "1", { segments: undefined, speakers: undefined, asrModel: undefined, layers: undefined }),
        version("v2", "2"),
      ]),
      meeting([version("v1", "1", { summary: null, title: null })], {
        about: "x",
        aboutAuto: true,
        aboutOptions: [{ about: "x", score: 1 }],
      }),
    ]) {
      const c = contents(f);
      expect(contents(files(c))).toEqual(c);
      expect(contents(files(c, f))).toEqual(c);
      for (const [k, v] of Object.entries(c)) expect(parsePart(k, JSON.parse(JSON.stringify(v)))).toEqual(v);
    }
  });

  it("local paths, warnings and voice samples are not sent, and stay where they are", () => {
    const f = meeting();
    const c = contents(f);
    expect(JSON.stringify(c)).not.toMatch(/someone|local only|clips/);
    const kept = files(c, f);
    expect(kept.note.sources).toEqual(f.note!.sources);
    expect(kept.note.summaries[0]).toMatchObject({ clips: "v1", warnings: ["local only"] });
    expect(kept.meta.parts).toEqual(f.meta.parts);
    const got = files(c);
    expect(got.note.sources).toEqual([]);
    expect(got.meta).toMatchObject({ status: "done", recordedOn: A });
    expect(got.note.speakers![0]!.centroid).toEqual([0.1, 0.2]);
  });

  it("voice data is in its own part only", () => {
    const { voice, ...rest } = contents(meeting());
    expect(JSON.stringify(voice)).toContain("0.1");
    expect(JSON.stringify(rest)).not.toMatch(/centroid|voiceId|similarity/);
  });

  it("versions without an id get the same one everywhere", () => {
    const at = "2026-01-01T10:00:00.000Z";
    const ids = versionIds([{ createdAt: at }, { createdAt: at }, { id: "ok", createdAt: at }, { id: "a/b", createdAt: "?" }]);
    expect(ids).toEqual([Date.parse(at).toString(36), `${Date.parse(at).toString(36)}-2`, "ok", "0"]);
  });

  it("a version whose content is missing is not shown, and not taken for one removed here", () => {
    const c = contents(meeting([version("v1", "1"), version("v2", "2", { llmModel: "x" })]));
    delete c["transcript/v2"];
    const f = files(c);
    expect([f.skipped, f.note.summaries.map((v) => v.id)]).toEqual([["v2"], ["v1"]]);
    expect(withSkipped(contents(f), c.info, f.skipped).info).toEqual(c.info);
    delete c["summary/v1"];
    expect(toFiles(c, null, { id: "x", uid: "u", device: "d" })).toBeNull();
  });

  it("content of a newer app is told apart from broken content", () => {
    expect(() => parsePart("mine", { schema: 2, text: 1 })).toThrow(NewerPartError);
    expect(() => parsePart("mine", { schema: 1, text: 1 })).not.toThrow(NewerPartError);
    expect(() => parsePart("mine", { schema: 1, text: 1 })).toThrow();
    expect(() => parsePart("future", { schema: 1 })).toThrow();
  });
});

describe("the same meeting changed on two computers", () => {
  const f = meeting();
  const base = contents(f);
  /** Merges both ways round; what does not depend on the order must be equal. */
  const both = (x: Contents, y: Contents) => {
    const a = mergeMeeting(base, x, y, "L");
    const b = mergeMeeting(base, y, x, "L");
    return { a, b };
  };

  it("one side only: that side, exactly", () => {
    const x = edit(f, (n, m) => {
      tick(0)(n);
      name("S1", "An")(n);
      m.title = "New";
      m.terms = ["KPI"];
    });
    const { a, b } = both(x, base);
    expect(same(a, x)).toBe(true);
    expect(same(b, x)).toBe(true);
  });

  it("different ticks, names and fields: all are kept", () => {
    const x = edit(f, (n, m) => {
      tick(0)(n);
      name("S1", "An")(n);
      m.title = "New";
      m.terms = ["KPI", "budget", "SLA"];
    });
    const y = edit(f, (n, m) => {
      tick(1)(n);
      name("S2", "Bình")(n);
      m.folder = "f2";
      m.terms = ["budget"];
    });
    const { a, b } = both(x, y);
    expect(a.info).toMatchObject({ title: "New", folder: "f2" });
    expect([...a.info!.terms!].sort()).toEqual(["SLA", "budget"]);
    expect(done(a)).toEqual([true, true]);
    const s = a["summary/v1"]!;
    expect(s.speakers!.map((p) => p.name)).toEqual(["An", "Bình"]);
    expect(s.summary).toContain("(An) gửi");
    expect(s.summary).toContain("(Bình) đặt");
    expect(a.voice!.versions.v1).toMatchObject({ S1: { voiceId: "v-An" }, S2: { voiceId: "v-Bình" } });
    expect(b["summary/v1"]).toEqual(s);
  });

  it("the same thing changed twice: the one sent later", () => {
    const x = edit(f, (n, m) => {
      name("S1", "An")(n);
      m.title = "X";
    });
    const y = edit(f, (n, m) => {
      name("S1", "Yến")(n);
      m.title = "Y";
    });
    const { a, b } = both(x, y);
    expect([a.info!.title, a["summary/v1"]!.speakers![0]!.name, b.info!.title]).toEqual(["X", "An", "Y"]);
    expect(a["summary/v1"]!.summary).toContain("(An) gửi");
    expect(a["summary/v1"]!.summary).not.toContain("Yến");
  });

  it("a tick taken off here, another one set there", () => {
    const f1 = meeting();
    tick(0)(f1.note!);
    const b1 = contents(f1);
    const off = edit(f1, (n) => updateShown(n, { summary: n.summary!.replace("[x]", "[ ]") }));
    expect(done(mergeMeeting(b1, off, edit(f1, tick(0)), "L"))).toEqual([false, true]);
  });

  it("summarized again on both: another model is added, the same one is replaced by the later", () => {
    const more = (v: SummaryVersion) => (n: NoteJson) => {
      n.summaries = [...n.summaries.filter((x) => x.llmModel !== v.llmModel), v];
      selectSummaryVersion(n, n.summaries.length - 1);
    };
    const x = edit(f, more(version("vx", "3", { llmModel: "x" })));
    const y = edit(f, more(version("vy", "4", { llmModel: "y" })));
    expect(mergeMeeting(base, x, y, "L").info).toMatchObject({ active: "vx", versions: [{ id: "v1" }, { id: "vx" }, { id: "vy" }] });

    const x2 = edit(f, more(version("vx", "3")));
    const y2 = edit(f, more(version("vy", "4")));
    const m = mergeMeeting(base, x2, y2, "L");
    expect(m.info).toMatchObject({ active: "vx", versions: [{ id: "vx" }] });
    expect(
      Object.keys(m)
        .filter((k) => k.includes("/"))
        .sort(),
    ).toEqual(["summary/vx", "transcript/vx"]);
    expect(Object.keys(m.voice!.versions)).toEqual(["vx"]);
  });

  describe("lines the user edited", () => {
    const say = (from: string, to: string) => (n: NoteJson) => updateShown(n, { summary: n.summary!.replace(from, to), edited: true });
    const text = (c: Contents) => c["summary/v1"]!.summary!.split("\n").slice(1);

    it("different lines on two computers: both, with a tick set on either", () => {
      const x = edit(f, (n) => {
        say("gửi báo giá", "gửi báo giá mới")(n);
        tick(1)(n);
      });
      const y = edit(f, say("(Người mới 2) đặt phòng", "(Người mới 2) đặt phòng\n- [ ] mua nước"));
      const { a, b } = both(x, y);
      const want = ["- [ ] (Người mới 1) gửi báo giá mới", "- [x] (Người mới 2) đặt phòng", "- [ ] mua nước"];
      expect([text(a), text(b)]).toEqual([want, want]);
      expect([a["summary/v1"]!.edited, a.info!.versions![0]!.edited]).toEqual([true, true]);
      expect(files(a, f).note.summaries[0]!.edited).toBe(true);
    });

    it("the same line twice: both are kept, no label in between; a renamed speaker is not an edit", () => {
      const x = edit(f, say("gửi báo giá", "gửi báo giá A"));
      const y = edit(f, (n) => {
        say("gửi báo giá", "gửi báo giá B")(n);
        name("S1", "An")(n);
      });
      expect(text(mergeMeeting(base, x, y, "L"))).toEqual([
        "- [ ] (An) gửi báo giá B",
        "- [ ] (An) gửi báo giá A",
        "- [ ] (Người mới 2) đặt phòng",
      ]);
      const renamed = edit(f, name("S1", "An"));
      expect(text(mergeMeeting(base, x, renamed, "L"))).toEqual(["- [ ] (An) gửi báo giá A", "- [ ] (Người mới 2) đặt phòng"]);
    });

    const lines =
      (...l: string[]) =>
      (n: NoteJson) =>
        updateShown(n, { summary: ["## Việc cần làm", ...l].join("\n"), edited: true });
    it("a line moved on both computers, to two places: once, with its tick; other lines stay", () => {
      const base = edit(f, lines("- [ ] A", "- [ ] B", "- [ ] C", "- [ ] D"));
      const x = edit(f, lines("- [ ] B", "- [x] A", "- [ ] C", "- [ ] D"));
      const y = edit(f, lines("- [ ] B", "- [ ] C", "- [ ] D", "- [ ] A"));
      const m = mergeMeeting(base, x, y, "L")["summary/v1"]!.summary!.split("\n").slice(1);
      expect([...m].sort()).toEqual(["- [ ] B", "- [ ] C", "- [ ] D", "- [x] A"]);
    });

    it("a line moved on one, another edited on the other: both", () => {
      const base = edit(f, lines("- [ ] A", "- [ ] B", "- [ ] C"));
      const m = mergeMeeting(base, edit(f, lines("- [ ] C", "- [ ] A", "- [ ] B")), edit(f, lines("- [ ] A", "- [ ] B2", "- [ ] C")), "L");
      expect(m["summary/v1"]!.summary!.split("\n").slice(1)).toEqual(["- [ ] C", "- [ ] A", "- [ ] B2"]);
    });

    it("edited on one computer, summarized again on the other: the edited version stays beside the new one", () => {
      const again = edit(f, (n) => {
        n.summaries = [version("v9", "5")];
        selectSummaryVersion(n, 0);
      });
      const x = edit(f, say("gửi báo giá", "gọi khách"));
      for (const m of [mergeMeeting(base, x, again, "L"), mergeMeeting(base, again, x, "L")]) {
        expect(m.info!.versions!.map((v) => v.id)).toEqual(["v1", "v9"]);
        expect(text(m)[0]).toContain("gọi khách");
      }
    });
  });

  it("the voices of a version arrive before `info` lists it: they stay", () => {
    const two = contents(meeting([version("v1", "1"), version("v2", "2", { llmModel: "x" })]));
    expect(Object.keys(mergeMeeting(base, base, { ...base, voice: two.voice }, "L").voice!.versions)).toEqual(["v1", "v2"]);
  });

  it("what a newer app added stays through an edit here", () => {
    const newer = structuredClone(base);
    Object.assign(newer.info!, { mood: "good" });
    Object.assign(newer["summary/v1"]!.speakers![0]!, { mood: "good" });
    Object.assign(newer["summary/v1"]!, { mood: "good" });
    const x = edit(f, (n, m) => {
      tick(0)(n);
      m.title = "X";
    });
    const m = mergeMeeting(newer, x, newer, "L");
    expect(m.info).toMatchObject({ title: "X", mood: "good" });
    expect(m["summary/v1"]).toMatchObject({ mood: "good", speakers: [{ mood: "good" }, {}] });
    expect(done(m)).toEqual([true, false]);
  });

  it("without its note file, nothing of the note counts as removed", () => {
    const m = mergeMeeting(base, contents({ ...f, note: null }), base, "L");
    expect(same(m, base)).toBe(true);
  });

  it("first sync: the account's fields, a tick on either side, every version", () => {
    const x = edit(f, (n, m) => {
      tick(0)(n);
      m.title = "X";
      m.folder = "fx";
      n.summaries.push(version("vx", "3"));
    });
    const y = edit(f, (n, m) => {
      tick(1)(n);
      m.title = "Y";
    });
    const m = mergeMeeting(null, x, y, "L");
    expect(m.info).toMatchObject({ title: "Y", folder: "fx", versions: [{ id: "v1" }, { id: "vx" }] });
    expect(done(m)).toEqual([true, true]);
  });
});

describe("My notes", () => {
  const L = "— A, 10:00 —";
  const m = (b: string | null, o: string, t: string) => mergeText(b, o, t, L).split("\n").join("|");
  it.each([
    ["different places", "1\n2\n3\n4", "1a\n2\n3\n4", "1\n2\n3\n4b", "1a|2|3|4b"],
    ["lines next to each other", "1\n2\n3", "1a\n2\n3", "1\n2b\n3", "1a|2b|3"],
    ["both added at the end", "1", "1\nours", "1\ntheirs", `1|theirs|${L}|ours`],
    ["the same line", "1\n2\n3", "1\n2 ours\n3", "1\n2 theirs\n3", `1|2 theirs|${L}|2 ours|3`],
    ["both wrote into an empty box", "", "1\nours\n3", "1\ntheirs\n3", `1|theirs|${L}|ours|3`],
    ["the same change twice", "1\n2", "1\n2\nx", "1\n2\nx", "1|2|x"],
    ["removed here, edited there", "1\n2\n3", "1\n3", "1\n2 theirs\n3", "1|2 theirs|3"],
    ["removed there, untouched here", "1\n2\n3", "1\n2\n3", "1\n3", "1|3"],
    ["merged before, sent again", "1", "1\ntheirs\nours", "1\ntheirs", "1|theirs|ours"],
    ["emptied here", "1", "", "1", ""],
    ["emptied here, edited there", "1", "", "1\n2", "1|2"],
  ])("%s", (_n, b, o, t, want) => expect(m(b, o, t)).toBe(want));

  it("no base: common lines once, all others kept", () => {
    expect(m(null, "a\nx\nb", "a\ny\nb\nc")).toBe("a|y|x|b|c");
    expect(m(null, "", "a")).toBe("a");
    expect(m(null, "a", " ")).toBe("a");
  });

  it("no line typed on either side is ever lost, and merging again changes nothing", () => {
    let seed = 7;
    const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    let k = 0;
    const change = (l: string[], who: string) => {
      const out = [...l];
      for (let i = rnd(4); i >= 0; i--) {
        const at = rnd(out.length + 1);
        if (rnd(3) === 0) out.splice(at, 1);
        else out.splice(at, rnd(2), `${who}${++k}`);
      }
      return out;
    };
    for (let i = 0; i < 3000; i++) {
      const base = Array.from({ length: rnd(7) }, (_, j) => `b${j}`);
      const [o, t] = [change(base, "o"), change(base, "t")];
      const r = mergeText(rnd(5) ? base.join("\n") : null, o.join("\n"), t.join("\n"), L);
      const lines = new Set(r.split("\n"));
      for (const x of [...o, ...t]) if (!x.startsWith("b")) expect(lines, `${base} / ${o} / ${t} → ${r}`).toContain(x);
      expect(mergeText(t.join("\n"), r, t.join("\n"), L)).toBe(r);
    }
  });
});
