import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getMeeting, meetingDir, nameSpeaker, renameContactInNotes, speakerClipFile, voiceClip } from "../../src/app/meetings.js";
import { noteJson, renderNote, replaceSpeakerName, whoSaid, type NoteMeta } from "../../src/domain/output/markdown.js";
import { NoteRepo } from "../../src/adapters/storage/notes.js";
import { RecordingSession } from "../../src/adapters/recorder/session.js";
import { updateSession } from "../../src/adapters/storage/sessions.js";
import { clusterEmbeddings } from "../../src/domain/speaker/cluster.js";
import { assignByOverlap, meWhenAlone, pickClip, speakerWindows, splitBySpeaker, timedWords } from "../../src/adapters/speaker/diarize.js";
import { joinSentences, joinSplitWords } from "../../src/pipeline/transcribe.js";
import { cosine } from "../../src/domain/speaker/vector.js";
import { FBANK_BINS, fbank, fbankFrames } from "../../src/domain/speaker/fbank.js";
import { editVoice, emptyStore, enroll, matchVoices } from "../../src/domain/speaker/voices.js";
import { VoiceRepo } from "../../src/adapters/storage/voices.js";
import type { MeetingSpeaker, Segment } from "../../src/core/types.js";

const notes = new NoteRepo();

let tmp: string;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "speaker-test-"));
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

/** Deterministic PRNG so the synthetic embeddings are the same on every run. */
function rng(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 2 ** 32 - 0.5;
  };
}
const unit = (v: number[]) => {
  const n = Math.hypot(...v);
  return v.map((x) => x / n);
};

describe("fbank", () => {
  it("frames like Kaldi (25 ms / 10 ms, snip edges)", () => {
    expect(fbankFrames(399)).toBe(0);
    expect(fbankFrames(400)).toBe(1);
    expect(fbankFrames(16000)).toBe(98);
  });

  it("puts a pure tone in the right mel bin and removes the mean over time", () => {
    const tone = (hz: number) => Float32Array.from({ length: 16000 }, (_, i) => 0.5 * Math.sin((2 * Math.PI * hz * i) / 16000));
    const peak = (hz: number) => {
      // Mean-normalised features hide a constant tone, so compare against silence-padded audio.
      const x = new Float32Array(32000);
      x.set(tone(hz), 16000);
      const { data, frames } = fbank(x);
      const row = data.subarray((frames - 10) * FBANK_BINS, (frames - 9) * FBANK_BINS);
      return row.indexOf(Math.max(...row));
    };
    expect(peak(300)).toBeLessThan(peak(1000));
    expect(peak(1000)).toBeLessThan(peak(4000));
    const { data, frames } = fbank(tone(440));
    for (let m = 0; m < FBANK_BINS; m += 17) {
      let s = 0;
      for (let f = 0; f < frames; f++) s += data[f * FBANK_BINS + m]!;
      expect(Math.abs(s / frames)).toBeLessThan(1e-3);
    }
  });
});

describe("clusterEmbeddings", () => {
  const r = rng(7);
  const centers = [0, 1, 2].map(() => unit(Array.from({ length: 64 }, r)));
  const around = (c: number[], noise: number) => unit(c.map((x) => x + noise * r()));

  it("finds the speakers and labels them in order of first appearance", () => {
    const seq = [1, 1, 0, 0, 2, 1, 0, 2, 2, 1, 0, 0];
    const embs = seq.map((k) => around(centers[k]!, 0.15));
    const labels = clusterEmbeddings(
      embs,
      seq.map(() => 1),
      { threshold: 0.6, minSec: 0 },
    );
    expect(labels).toEqual([0, 0, 1, 1, 2, 0, 1, 2, 2, 0, 1, 1]);
  });

  it("folds clusters with too little speech into the nearest one", () => {
    const seq = [0, 0, 0, 0, 1, 1, 1, 1, 2];
    const embs = seq.map((k) => around(centers[k]!, 0.1));
    const labels = clusterEmbeddings(
      embs,
      seq.map(() => 1),
      { threshold: 0.6, minSec: 3 },
    );
    expect(new Set(labels).size).toBe(2);
  });

  it("handles no input", () => {
    expect(clusterEmbeddings([], [], { threshold: 0.6, minSec: 0 })).toEqual([]);
  });
});

describe("diarize helpers", () => {
  it("windows speech regions, skipping very short ones and covering the tail", () => {
    const w = speakerWindows(
      [
        { start: 0, end: 0.6 },
        { start: 1, end: 2.2 },
        { start: 3, end: 6 },
      ],
      1.5,
      0.75,
    );
    expect(w).toEqual([
      { start: 1, end: 2.2 },
      { start: 3, end: 4.5 },
      { start: 3.75, end: 5.25 },
      { start: 4.5, end: 6 },
    ]);
  });

  it("gives each segment the speaker with most overlap, else the nearest window", () => {
    const windows = [
      { start: 0, end: 1.5 },
      { start: 0.75, end: 2.25 },
      { start: 5, end: 6.5 },
    ];
    const labels = [0, 0, 1];
    expect(
      assignByOverlap(
        [
          { start: 0.2, end: 2 },
          { start: 5.5, end: 6 },
          { start: 7, end: 7.4 },
        ],
        windows,
        labels,
      ),
    ).toEqual([0, 1, 1]);
    expect(assignByOverlap([{ start: 0, end: 1 }], [], [])).toEqual([-1]);
  });

  it("picks a long, clean run of the speaker as the sample, capped", () => {
    const windows = [0, 0.75, 1.5, 2.25, 10, 10.75].map((s) => ({ start: s, end: s + 1.5 }));
    const labels = [0, 0, 0, 0, 0, 1];
    const sims = [0.9, 0.9, 0.9, 0.9, 0.95, 0.9];
    expect(pickClip(windows, labels, 0, sims, 3)).toEqual({ start: 0, end: 3 });
    expect(pickClip(windows, labels, 1, sims)).toEqual({ start: 10.75, end: 12.25 });
    expect(pickClip(windows, labels, 2, sims)).toBeNull();
  });
});

describe("cutting segments at speaker changes", () => {
  // "…gửi file trước thứ sáu nhé." by speaker 0 (0–4 s), "Dạ vâng em gửi luôn" by speaker 1 (4–6 s).
  const tok = (pairs: [string, number][]) => pairs.map(([text, start]) => ({ text, start }));
  const seg: Segment = {
    id: "them-0003-00",
    track: "them",
    start: 0,
    end: 6,
    text: "Anh gửi file trước thứ sáu nhé. Dạ vâng em gửi luôn",
    words: tok([
      [" Anh", 0],
      [" gửi", 0.5],
      [" file", 1],
      [" trước", 1.4],
      [" thứ", 2.2],
      [" sá", 2.8],
      ["u", 3.0],
      [" nhé", 3.3],
      [".", 3.6],
      [" ", 4.1],
      ["Dạ", 4.1],
      [" vâng", 4.5],
      [" em", 4.9],
      [" gửi", 5.2],
      [" luôn", 5.6],
    ]),
  };
  const windows = [0, 0.75, 1.5, 2.25, 3, 3.75, 4.5].map((s) => ({ start: s, end: s + 1.5 }));
  const opt = { minPartSec: 1, minPartWords: 2 };

  it("groups tokens into timed words, only when they add up to the text", () => {
    const w = timedWords(seg)!;
    expect(w.map((x) => x.text)).toEqual([
      " Anh",
      " gửi",
      " file",
      " trước",
      " thứ",
      " sáu",
      " nhé.",
      " Dạ",
      " vâng",
      " em",
      " gửi",
      " luôn",
    ]);
    expect(w[7]).toEqual({ text: " Dạ", start: 4.1, end: 4.5 });
    expect(timedWords({ ...seg, text: "Anh gửi file trước thứ sáu nhé." })).toBeNull();
    expect(timedWords({ ...seg, words: undefined })).toBeNull();
  });

  it("cuts where the window labels change, times and ids included", () => {
    const parts = splitBySpeaker(seg, windows, [0, 0, 0, 0, 0, 1, 1], opt)!;
    expect(parts.map((p) => [p.label, p.seg.id, p.seg.start, p.seg.end, p.seg.text])).toEqual([
      [0, "them-0003-00", 0, 4.1, "Anh gửi file trước thứ sáu nhé."],
      [1, "them-0003-00.1", 4.1, 6, "Dạ vâng em gửi luôn"],
    ]);
    // Each part keeps its own words (the note times them for the player).
    expect(timedWords(parts[1]!.seg)!.map((w) => [w.text, w.start])).toEqual([
      [" Dạ", 4.1],
      [" vâng", 4.5],
      [" em", 4.9],
      [" gửi", 5.2],
      [" luôn", 5.6],
    ]);
    expect(timedWords(parts[0]!.seg)!.map((w) => w.start)).toEqual([0, 0.5, 1, 1.4, 2.2, 2.8, 3.3]);
  });

  it("does not trust a short part or a part no window covers", () => {
    // One window of speaker 1 around 2 s: one 0.6 s word inside speaker 0's sentence.
    expect(splitBySpeaker(seg, windows, [0, 0, 1, 0, 0, 0, 0], opt)!.map((p) => p.label)).toEqual([0]);
    // Only the first half is covered: the uncovered tail goes with it.
    expect(splitBySpeaker(seg, windows.slice(0, 3), [0, 0, 0], opt)!.map((p) => p.label)).toEqual([0]);
    expect(splitBySpeaker(seg, [], [], opt)).toBeNull();
  });

  it("keeps token timing through joinSplitWords and joinSentences", () => {
    const raw = [
      {
        start: 0,
        end: 1,
        text: " ngân s",
        words: [
          { text: " ngân", start: 0, end: 0 },
          { text: " s", start: 0.5, end: 0.5 },
        ],
      },
      {
        start: 1,
        end: 2,
        text: "ách tăng",
        words: [
          { text: "ách", start: 1, end: 1 },
          { text: " tăng", start: 1.5, end: 1.5 },
        ],
      },
    ];
    const j = joinSplitWords(raw);
    expect(j.map((s) => [s.text, s.words!.map((w) => w.text).join("")])).toEqual([
      [" ngân sách", " ngân sách"],
      [" tăng", " tăng"],
    ]);
    const segs: Segment[] = [
      {
        id: "a",
        track: "them",
        start: 0,
        end: 1,
        text: "Anh gửi",
        words: tok([
          [" Anh", 0],
          [" gửi", 0.5],
        ]),
      },
      {
        id: "b",
        track: "them",
        start: 1,
        end: 2,
        text: "file nhé.",
        words: tok([
          [" file", 1],
          [" nhé", 1.5],
          [".", 1.8],
        ]),
      },
    ];
    const js = joinSentences(segs);
    expect(js).toHaveLength(1);
    expect(timedWords(js[0]!)!.map((w) => w.text)).toEqual([" Anh", " gửi", " file", " nhé."]);
  });
});

describe("the user's own mic", () => {
  const sp = (id: string, track: "me" | "them") =>
    ({ id, track, label: "", name: null, voiceId: null, similarity: null, sec: 20, clip: null, centroid: [] }) as MeetingSpeaker;
  const seg = (id: string, track: "me" | "them", speaker: string) => ({ id, track, start: 0, end: 1, text: "a", speaker });

  it("one voice alone stays Me; the voices of a call are not touched", () => {
    const them = seg("b", "them", "S2");
    const r = meWhenAlone([sp("S1", "me"), sp("S2", "them")], [seg("a", "me", "S1"), them]);
    expect(r.speakers.map((s) => s.id)).toEqual(["S2"]);
    expect(r.segments).toEqual([{ id: "a", track: "me", start: 0, end: 1, text: "a" }, them]);
  });

  it("two voices are told apart", () => {
    const speakers = [sp("S1", "me"), sp("S2", "me")];
    const segments = [seg("a", "me", "S1"), seg("b", "me", "S2")];
    expect(meWhenAlone(speakers, segments)).toEqual({ speakers, segments });
  });
});

describe("voice store", () => {
  const a = unit([1, 0.1, 0, 0]);
  const b = unit([0, 1, 0.1, 0]);

  it("enrolls, merges the same name (case-insensitive) and matches one-to-one above the threshold", () => {
    const s = emptyStore("campplus");
    const lan = enroll(s, " Lan ", a, 30);
    expect(lan.name).toBe("Lan");
    enroll(s, "lan", unit([1, 0.3, 0, 0]), 30);
    expect(s.voices).toHaveLength(1);
    expect(s.voices[0]!.sec).toBe(60);
    expect(cosine(s.voices[0]!.centroid, a)).toBeGreaterThan(0.97);
    enroll(s, "Tùng", b, 40);

    const m = matchVoices([unit([1, 0.15, 0, 0]), unit([0.8, 0.5, 0, 0]), unit([0, 0, 0, 1])], s.voices, 0.7);
    expect(m[0]!.voice?.name).toBe("Lan"); // the closer of the two Lan-like speakers takes "Lan"
    expect(m[1]!.voice).toBeNull(); // a voice is used once per meeting
    expect(m[2]!.voice).toBeNull();
    expect(m[2]!.similarity).toBeLessThan(0.7);
  });

  it("saves 0600 and ignores a store written by another embedding model", () => {
    const f = path.join(tmp, "data", "voices.json");
    const s = emptyStore("campplus");
    enroll(s, "Lan", a, 10);
    new VoiceRepo(f, "campplus").save(s);
    expect(fs.statSync(f).mode & 0o777).toBe(0o600);
    expect(new VoiceRepo(f, "campplus").load().voices).toHaveLength(1);
    expect(new VoiceRepo(f, "other-model").load().voices).toEqual([]);
    expect(new VoiceRepo(path.join(tmp, "missing.json"), "campplus").load().voices).toEqual([]);
  });

  it("edits a contact: name (never one another contact has) and title; the voice stays", () => {
    const s = emptyStore("campplus");
    const lan = enroll(s, "Lan", a, 30);
    enroll(s, "Tùng", b, 40);
    const centroid = [...lan.centroid];
    expect(editVoice(s, lan.id, { name: "  Lan   Nguyễn ", title: " Trưởng nhóm  dự án " })).toMatchObject({
      ok: true,
      renamedFrom: "Lan",
    });
    expect(lan).toMatchObject({ name: "Lan Nguyễn", title: "Trưởng nhóm dự án", centroid, sec: 30 });
    expect(editVoice(s, lan.id, { name: "lan nguyễn" })).toMatchObject({ ok: true, renamedFrom: "Lan Nguyễn" }); // case only
    expect(editVoice(s, lan.id, { name: "TÙNG" })).toEqual({ ok: false, error: "taken" });
    expect(editVoice(s, lan.id, { name: "  " })).toEqual({ ok: false, error: "empty" });
    expect(editVoice(s, "nope", { title: "x" })).toEqual({ ok: false, error: "missing" });
    expect(editVoice(s, lan.id, { title: " " })).toMatchObject({ ok: true, renamedFrom: null });
    expect(lan.title).toBeUndefined();
  });
});

describe("speaker names in notes", () => {
  const speakers: MeetingSpeaker[] = [
    {
      id: "S1",
      track: "them",
      label: "Lan",
      name: "Lan",
      voiceId: "v1",
      similarity: 0.91,
      sec: 120,
      clip: { start: 6, end: 9 },
      centroid: unit([1, 0, 0]),
    },
    {
      id: "S2",
      track: "them",
      label: "Người mới 1",
      name: null,
      voiceId: null,
      similarity: 0.3,
      sec: 40,
      clip: { start: 10, end: 12 },
      centroid: unit([0, 1, 0]),
    },
  ];
  const segs: Segment[] = [
    { id: "me-0", track: "me", start: 2, end: 5, text: "Cái project này SLA đang thấp." },
    { id: "them-0", track: "them", start: 6, end: 9, text: "Ừ, dời go live đi.", speaker: "S1" },
    { id: "them-1", track: "them", start: 10, end: 12, text: "Để em làm.", speaker: "S2" },
    { id: "them-2", track: "them", start: 13, end: 14, text: "Ok." },
  ];

  it("labels segments by name, then Người mới N, then Tôi / Họ", () => {
    expect(segs.map((s) => whoSaid(s, speakers))).toEqual(["Tôi", "Lan", "Người mới 1", "Họ"]);
  });

  it("replaces a name as a whole word only", () => {
    expect(replaceSpeakerName("- [ ] Người mới 1 gửi file; Người mới 12 duyệt", "Người mới 1", "Tùng")).toBe(
      "- [ ] Tùng gửi file; Người mới 12 duyệt",
    );
  });

  it("naming a speaker saves the voice and rewrites the note (json, summary, md)", () => {
    const root = path.join(tmp, "rec");
    const s = RecordingSession.create(root, { terms: [], now: Date.parse("2026-11-28T07:00:00Z"), fsync: false });
    s.stop(Date.parse("2026-11-28T07:00:20Z"));
    const md = path.join(tmp, "out", `${s.id}.md`);
    fs.mkdirSync(path.dirname(md));
    const meta: NoteMeta = {
      title: "T",
      date: new Date("2026-11-28T07:00:00Z"),
      durationSec: 20,
      sources: ["/x/them.opus"],
      asrModel: "whisper-local:large-v3",
      layers: { prompt: true, lexicon: true, refine: false, summary: true },
      promptTerms: [],
      warnings: [],
      speakers,
    };
    const summary = "## Việc cần làm\n- [ ] Người mới 1 làm báo cáo [00:00:10]";
    fs.writeFileSync(md, renderNote(meta, summary, segs));
    fs.writeFileSync(notes.jsonPath(md), JSON.stringify(noteJson(meta, summary, segs)));
    fs.mkdirSync(notes.clipDir(md));
    fs.writeFileSync(path.join(notes.clipDir(md), "S2.wav"), "RIFF");
    updateSession(meetingDir(root, s.id), { status: "done", note: md });
    expect(fs.readFileSync(md, "utf8")).toContain("**Người mới 1:** Để em làm.");

    let d = getMeeting(root, s.id)!;
    expect(d.speakers.map((x) => [x.id, x.display, x.named, x.auto, x.hasClip])).toEqual([
      ["S1", "Lan", true, true, false],
      ["S2", "Người mới 1", false, false, true],
    ]);
    expect(speakerClipFile(root, s.id, "S2")).toBe(path.join(notes.clipDir(md), "S2.wav"));
    expect(speakerClipFile(root, s.id, "../x")).toBeNull();

    const voicesFile = path.join(tmp, "voices.json");
    nameSpeaker(root, s.id, "S2", "Tùng", new VoiceRepo(voicesFile, "campplus"));
    d = getMeeting(root, s.id)!;
    expect(d.speakers[1]).toMatchObject({ display: "Tùng", named: true, auto: false });
    expect(d.summary).toBe("## Việc cần làm\n- [ ] Tùng làm báo cáo [00:00:10]");
    expect(fs.readFileSync(md, "utf8")).toContain("**Tùng:** Để em làm.");
    const store = new VoiceRepo(voicesFile, "campplus").load();
    expect(store.voices.map((v) => v.name)).toEqual(["Tùng"]);
    expect(() => nameSpeaker(root, s.id, "S2", "   ", new VoiceRepo(voicesFile, "campplus"))).toThrow();

    // Danh bạ: a voice is heard from its newest meeting with a sample.
    expect(voiceClip(root, store.voices[0]!.id)).toMatchObject({ file: path.join(notes.clipDir(md), "S2.wav"), title: "T" });
    expect(voiceClip(root, "v1")).toBeNull(); // Lan speaks there, without a sample
    expect(voiceClip(root, "nope")).toBeNull();

    // Danh bạ: a rename carried into the notes that name the voice.
    const hoang = store.voices[0]!.id;
    expect(renameContactInNotes(root, hoang, "Tùng Trần", (id) => id === s.id)).toBe(0); // busy meeting: untouched
    expect(renameContactInNotes(root, hoang, "Tùng Trần", () => false)).toBe(1);
    d = getMeeting(root, s.id)!;
    expect(d.speakers.map((x) => x.display)).toEqual(["Lan", "Tùng Trần"]);
    expect(d.summary).toBe("## Việc cần làm\n- [ ] Tùng Trần làm báo cáo [00:00:10]");
    expect(fs.readFileSync(md, "utf8")).toContain("**Tùng Trần:** Để em làm.");
    expect(renameContactInNotes(root, hoang, "Tùng Trần", () => false)).toBe(0); // already that name
  });
});
