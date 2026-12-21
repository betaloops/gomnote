import { describe, expect, it } from "vitest";
import { RtTranscript, toPcm16, type RtToken } from "../../src/adapters/asr/soniox/realtime.js";
import { rtGuard, SpeechGate } from "../../src/pipeline/live/soniox-rt.js";

const tok = (text: string, start: number, end: number, is_final = true): RtToken => ({ text, start_ms: start, end_ms: end, is_final });

describe("RtTranscript (Soniox real-time tokens)", () => {
  it("non-finals are tentative and replaced; finals close into a segment at a sentence end", () => {
    const rt = new RtTranscript(10); // connection started at track second 10
    expect(rt.push([tok("Cái", 0, 200, false), tok(" cam", 200, 400, false)]).segments).toEqual([]);
    expect(rt.partial()).toEqual({ start: 10, text: "Cái cam" });
    // Next message: the old non-finals are gone, replaced by finals + new non-finals.
    const r = rt.push([tok("Cái", 0, 200), tok(" project", 200, 700), tok(".", 700, 720), tok(" Pause", 900, 1200, false)]);
    expect(r.segments.map((s) => s.text)).toEqual(["Cái project."]);
    expect(r.segments[0]).toMatchObject({ start: 10, end: 10.72 });
    expect(r.segments[0]!.words![1]).toEqual({ text: " project.", start: 10.2, end: 10.72 });
    expect(r.covered).toEqual({ start: 10, end: 10.72 });
    expect(rt.partial()).toEqual({ start: 10.9, text: "Pause" });
  });

  it("an endpoint closes unpunctuated finals and covers the silence Soniox finalized", () => {
    const rt = new RtTranscript(0);
    rt.push([tok("ok", 0, 300), tok(" vậy", 300, 600)]);
    expect(rt.partial()?.text).toBe("ok vậy");
    const r = rt.push([tok("<end>", 600, 600)], 2500);
    expect(r.segments.map((s) => s.text)).toEqual(["ok vậy"]);
    expect(r.covered).toEqual({ start: 0, end: 2.5 });
    expect(rt.partial()).toBeNull();
    // Coverage continues from there: no hole, no overlap.
    const r2 = rt.push([tok("Rồi", 3000, 3300), tok(".", 3300, 3320)]);
    expect(r2.covered).toEqual({ start: 2.5, end: 3.32 });
  });

  it("an endpoint with new speech already pending closes what came before it, covers only up to that speech", () => {
    const rt = new RtTranscript(0);
    const r = rt.push([tok("dạ", 0, 300), tok("<end>", 300, 300), tok(" anh", 1000, 1200), tok(" ơi", 1200, 1400, false)], 1250);
    expect(r.segments.map((s) => s.text)).toEqual(["dạ"]);
    expect(r.covered!.end).toBeLessThanOrEqual(1); // " anh" (final, not yet closed) starts at 1.0
    expect(rt.partial()?.text).toBe("anh ơi");
  });

  it("a long run without punctuation is closed after 15s", () => {
    const rt = new RtTranscript(0);
    const words = Array.from({ length: 40 }, (_, i) => tok(` từ${i}`, i * 400, i * 400 + 300));
    const r = rt.push(words);
    expect(r.segments).toHaveLength(1);
    expect(rt.partial()).toBeNull();
  });

  it("flush at the end of the stream closes everything", () => {
    const rt = new RtTranscript(5);
    rt.push([tok("xong", 0, 300), tok(" rồi", 300, 500, false)]);
    const r = rt.flush(800);
    expect(r.segments.map((s) => s.text)).toEqual(["xong"]);
    expect(r.covered).toEqual({ start: 5, end: 5.8 });
  });

  it("float → s16le with clipping", () => {
    const b = toPcm16(new Float32Array([0, 1, -1, 2]));
    expect([b.readInt16LE(0), b.readInt16LE(2), b.readInt16LE(4), b.readInt16LE(6)]).toEqual([0, 32767, -32767, 32767]);
  });
});

describe("SpeechGate (track 'me' opens its stream on speech, closes after silence)", () => {
  const mk = () => new SpeechGate({ threshold: 0.5, minSpeechSec: 0.25, idleSec: 30, frameSec: 0.032 });
  const frames = (sec: number, p: number) => new Array(Math.round(sec / 0.032)).fill(p);

  it("stays closed on silence and on blips shorter than minSpeech", () => {
    const g = mk();
    g.push(frames(10, 0.1));
    expect(g.wantsOpen()).toBe(false);
    g.push(frames(0.16, 0.9)); // a cough
    g.push(frames(1, 0.1));
    expect(g.wantsOpen()).toBe(false);
  });

  it("opens on sustained speech, stays open through pauses shorter than idleSec, closes after", () => {
    const g = mk();
    g.push(frames(5, 0.1));
    g.push(frames(2, 0.9));
    expect(g.wantsOpen()).toBe(true);
    expect(g.lastSpeechSec).toBeCloseTo(7, 1);
    g.push(frames(20, 0.1));
    expect(g.wantsOpen()).toBe(true);
    g.push(frames(11, 0.1));
    expect(g.wantsOpen()).toBe(false);
  });
});

describe("rtGuard (real-time stream: backlog and restart)", () => {
  it("a read of more than max(rtMaxLagSec, 10s) is a backlog, not live audio", () => {
    expect(rtGuard.backlog(1, 30)).toBe(false); // a page a second
    expect(rtGuard.backlog(30, 30)).toBe(false);
    expect(rtGuard.backlog(113, 30)).toBe(true); // the recorder padded a gap at once
    expect(rtGuard.backlog(8, 0)).toBe(false); // rtMaxLagSec 0: a worker hiccup still is not a backlog
    expect(rtGuard.backlog(11, 0)).toBe(true);
  });

  it("restarts only a stream open long enough to be behind", () => {
    expect(rtGuard.restart(113, 1, 30)).toBe(false); // just opened: the 38-restart loop (rtGuard)
    expect(rtGuard.restart(31, 30, 30)).toBe(true);
    expect(rtGuard.restart(20, 300, 30)).toBe(false);
  });
});
