import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { subtractCovered } from "../../src/pipeline/transcribe.js";
import { OpusTailDecoder } from "../../src/adapters/audio/opus-tail.js";
import { appendLive, STALE_REDO_MAX_SEC, beforeContext, readLive, weakChunk } from "../../src/pipeline/live/store.js";
import { OpusTrackWriter } from "../../src/adapters/recorder/opus-writer.js";

const tone = (sec: number) => {
  const s = new Float32Array(Math.round(sec * 16000));
  for (let i = 0; i < s.length; i++) s[i] = 0.3 * Math.sin((2 * Math.PI * 300 * i) / 16000);
  return s;
};

describe("OpusTailDecoder (file still being written)", () => {
  it("reads only complete pages, and in the end everything, at 16 kHz", () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "tail-")), "them.opus");
    const w = new OpusTrackWriter(file, {}, { fsync: false });
    const tail = new OpusTailDecoder(file);
    let got = 0;
    for (let i = 0; i < 5; i++) {
      w.write(tone(1.3));
      got += tail.read().length; // a page is flushed per second of audio
    }
    expect(got).toBeGreaterThan(16000 * 4);
    // a torn page at the end (writer mid-write) is left for later, not mis-parsed
    const full = fs.readFileSync(file);
    fs.appendFileSync(file, full.subarray(0, 40));
    expect(() => tail.read()).not.toThrow();
    fs.writeFileSync(file, full);
    w.close();
    got += tail.read().length;
    expect(Math.abs(got / 16000 - 6.5)).toBeLessThan(0.05);
    tail.close();
  });
});

describe("subtractCovered", () => {
  it("transcribes only speech outside the near-live chunks, dropping slivers", () => {
    const regions = [
      { start: 0, end: 10 },
      { start: 12, end: 40 },
      { start: 50, end: 60 },
    ];
    const covered = [
      { start: 0.2, end: 30 },
      { start: 30.5, end: 39.6 },
    ];
    expect(subtractCovered(regions, covered)).toEqual([{ start: 50, end: 60 }]);
    expect(subtractCovered(regions, [{ start: 0, end: 20 }])).toEqual([
      { start: 20, end: 40 },
      { start: 50, end: 60 },
    ]);
  });
});

describe("live.jsonl", () => {
  it("collects segments and covered ranges per track; a torn last line is ignored", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "live-"));
    const seg = { id: "them-L0-0000-00", track: "them" as const, start: 1, end: 26, text: "a" };
    appendLive(dir, { t: "state", mode: "near-live", at: 0 });
    appendLive(dir, {
      t: "chunk",
      track: "them",
      part: 0,
      start: 0.5,
      end: 28,
      capturedAt: 0,
      doneAt: 9000,
      latencyMs: 9000,
      segments: [seg],
    });
    fs.appendFileSync(path.join(dir, "live.jsonl"), '{"t":"chunk","tr');
    const r = readLive(dir);
    expect(r.tracks.them).toEqual({ segments: [seg], covered: [{ start: 0.5, end: 28 }], redo: [], stale: 0 });
    expect(r.tracks.me).toBeUndefined();
  });

  it("chunks made before the context was in the prompt are redone (first STALE_REDO_MAX_SEC only)", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "live-"));
    const base = { t: "chunk" as const, track: "them" as const, part: 0, capturedAt: 0, doneAt: 0, latencyMs: 0 };
    const chunk = (start: number) => ({
      ...base,
      start,
      end: start + 25,
      segments: [{ id: `s${start}`, track: "them" as const, start, end: start + 20, text: "x" }],
    });
    const about = "Cuộc họp review video";
    appendLive(dir, { t: "prompt", at: 0, prompt: "Cuộc họp về project.", used: [] });
    appendLive(dir, chunk(0));
    appendLive(dir, { ...chunk(0), track: "me" });
    appendLive(dir, { t: "prompt", at: 1, prompt: `${about}. Bàn về project.`, used: [] });
    appendLive(dir, chunk(240));
    appendLive(dir, { t: "prompt", at: 2, prompt: `${about}. Bàn về project và SLA.`, used: [] }); // a term added later: not stale
    appendLive(dir, chunk(300));
    const r = readLive(dir, { stale: beforeContext(about) });
    expect(r.tracks.them!.redo).toEqual([{ start: 0, end: 25 }]);
    expect(r.tracks.them!.stale).toBe(1);
    expect(r.tracks.me!.redo).toEqual([{ start: 0, end: 25 }]);
    expect(r.tracks.them!.covered.map((c) => c.start)).toEqual([240, 300]);
    // No context: nothing stale. Past STALE_REDO_MAX_SEC: kept even without it.
    expect(beforeContext("  ")).toBeUndefined();
    expect(readLive(dir).tracks.them!.stale).toBe(0);
    expect(beforeContext(about)!("Cuộc họp về x.", STALE_REDO_MAX_SEC + 1)).toBe(false);
  });

  it("a weak chunk (real speech, almost nothing kept) is left for the batch pass", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "live-"));
    const base = { t: "chunk" as const, track: "them" as const, part: 0, capturedAt: 0, doneAt: 0, latencyMs: 0 };
    const seg = (start: number, end: number) => ({ id: `them-L0-${start}`, track: "them" as const, start, end, text: "x" });
    // Seen 2026-11-30: 29s chunk came back empty, the batch pass found ~95 words there.
    appendLive(dir, { ...base, start: 2426, end: 2455, segments: [], empty: "filtered", speechSec: 25 });
    appendLive(dir, { ...base, start: 2455, end: 2471, segments: [seg(2455, 2464)] });
    const r = readLive(dir);
    expect(r.tracks.them!.redo).toEqual([{ start: 2426, end: 2455 }]);
    expect(r.tracks.them!.covered).toEqual([{ start: 2455, end: 2471 }]);
    expect(r.tracks.them!.segments.map((s) => s.start)).toEqual([2455]);
  });

  it("stored segments are filtered again on read; a chunk left empty by that is redone", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "live-"));
    const base = { t: "chunk" as const, track: "them" as const, part: 0, capturedAt: 0, doneAt: 0, latencyMs: 0 };
    const text = "Các bạn có thể nhớ like và share video này để ủng hộ kênh của mình nhé!";
    appendLive(dir, { ...base, start: 4.2, end: 24.3, segments: [{ id: "a", track: "them", start: 4.5, end: 24.25, text }] });
    const r = readLive(dir);
    expect(r.tracks.them!.segments).toEqual([]);
    expect(r.tracks.them!.redo).toEqual([{ start: 4.2, end: 24.3 }]);
  });

  it("weakChunk: short chunks and 44%-covered chunks stay; speechSec wins over the range", () => {
    const base = { t: "chunk" as const, track: "them" as const, part: 0, capturedAt: 0, doneAt: 0, latencyMs: 0 };
    const seg = (start: number, end: number) => ({ id: "s", track: "them" as const, start, end, text: "x" });
    expect(weakChunk({ ...base, start: 143, end: 144.7, segments: [] })).toBe(false);
    expect(weakChunk({ ...base, start: 803, end: 823, segments: [seg(803, 811.8)] })).toBe(false);
    expect(weakChunk({ ...base, start: 0, end: 30, segments: [seg(0, 5)] })).toBe(true);
    // 30s range but only 6s of speech: 5s kept is enough
    expect(weakChunk({ ...base, start: 0, end: 30, speechSec: 6, segments: [seg(0, 5)] })).toBe(false);
    // a segment running past the chunk counts only inside it
    expect(weakChunk({ ...base, start: 10, end: 40, segments: [seg(0, 12)] })).toBe(true);
  });
});
